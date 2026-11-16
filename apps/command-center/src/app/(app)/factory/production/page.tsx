import Link from "next/link";
import {
  FactoryStore,
  ScriptContent,
  StyleParams,
  TEMPLATES,
  template,
  voices,
  buildStoryboard,
  beatsOf,
  ffmpegAvailable,
  chromePath,
  threeAvailable,
  localWebGL,
  QUALITY,
  checkStoryboard,
  proposeStoryboard,
  listElevenVoices,
  estimateChars,
  takeHash,
  type CinematicMeta,
  type Quality,
  type Critique,
  type Storyboard,
} from "@aaf/factory";
import { getJob, renderMode, renderHealth, type RenderHealth } from "@aaf/jobs";
import { withApp } from "@/lib/runtime";
import { brandContext } from "@/lib/brands";
import { runtimeEnv } from "@/lib/services";
import { aspectClass, Badge, Card, Empty, StatusBadge, fmt } from "@/components/ui";
import { AutoRefresh } from "@/components/auto-refresh";
import { createProjectAction, rerenderAction, requestVideoApprovalAction } from "@/lib/factory-actions";
import { CinematicPanel } from "./cinematic-panel";
import { ComposerPanel, VoiceStudio, type VoiceChoice } from "./composer-panel";
import nodeFs from "node:fs";
import path from "node:path";
import { mediaRoot } from "@aaf/jobs";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // local in-process renders; hosts use the render worker

const t1 = (n: number) => `${n.toFixed(1)}s`;
const ago = (d: Date, now: Date) => {
  const s = Math.max(0, (now.getTime() - d.getTime()) / 1000);
  return s < 90 ? `${Math.round(s)} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};
const RENDERER_LABEL: Record<string, string> = {
  ffmpeg_motion: "Basic Motion, Animated Data",
  chrome_motion: "SaaS Demo",
  chrome_composer: "Visual Composer",
  three_cinematic: "Cinematic 3D",
};

/** Whether videos can be rendered right now, from worker presence and the queue (never assumed). */
function RenderStatus({ h }: { h: RenderHealth }) {
  const tone = h.readiness === "ready" || h.readiness === "local" ? "good" : h.readiness === "busy" ? "warn" : "bad";
  const label = {
    local: "rendering here",
    ready: "worker online",
    busy: "worker busy",
    offline: "rendering unavailable",
    unknown: "status unknown",
  }[h.readiness];
  return (
    <section className="card p-4" aria-label="Rendering">
      <div className="space-y-1.5 text-sm" data-render-health={h.readiness} role={tone === "bad" ? "alert" : undefined}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="eyebrow">Rendering</h2>
          <Badge tone={tone} dot>
            {label}
          </Badge>
        </div>
        <p className={`text-[0.82rem] ${tone === "bad" ? "c-bad" : "muted"}`}>{h.message}</p>
        {h.renderers.length > 0 && (
          <p className="faint text-xs">Can render: {h.renderers.map((r) => RENDERER_LABEL[r] ?? r).join(" · ")}</p>
        )}
        {h.stalled > 0 && (
          <p className="c-warn text-xs">
            {h.stalled} render{h.stalled === 1 ? "" : "s"} stopped reporting progress; a worker takes over after the lease expires.
          </p>
        )}
        {h.workers.length > 0 && (
          <ul className="faint text-xs">
            {h.workers.slice(0, 3).map((w) => (
              <li key={w.workerId}>
                {w.workerId}: {w.online ? w.state : "offline"}, seen {ago(w.lastSeenAt, h.checkedAt)}
                {w.capabilities.voices?.length ? ` · voice ${w.capabilities.voices.join(", ")}` : " · no voice"}
              </li>
            ))}
          </ul>
        )}
        {h.mode === "worker" && <p className="faint text-xs">A worker counts as online if it was seen in the last 45 s.</p>}
      </div>
    </section>
  );
}

/** A labelled block inside the inspector. */
function Panel({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="border-t border-[var(--line)] pt-4 first:border-t-0 first:pt-0" aria-label={title}>
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className="eyebrow">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

export default async function Production({
  searchParams,
}: {
  searchParams: Promise<{
    id?: string;
    script?: string;
    render?: string;
    error?: string;
    look?: string;
    direction?: string;
    saved?: string;
    preview?: string;
  }>;
}) {
  const sp = await searchParams;
  const mode = renderMode(runtimeEnv());
  const ff = mode === "in_process" && ffmpegAvailable();
  // three_cinematic only when the pinned three.js is intact and the browser really has WebGL2 (probed once per process)
  const webgl = ff && chromePath() && threeAvailable() ? await localWebGL() : null;
  const localRenderers =
    mode === "in_process"
      ? [
          ...(ff ? ["ffmpeg_motion"] : []),
          ...(ff && chromePath() ? ["chrome_motion", "chrome_composer"] : []),
          ...(webgl ? ["three_cinematic"] : []),
        ]
      : [];
  const d = await withApp(async (app) => {
    const f = new FactoryStore(app.store.db);
    const brandId = String((await brandContext(app)).brand["id"]);
    const project = sp.id ? await f.getProject(app.workspaceId, sp.id) : undefined;
    const renders = project ? await f.listRenders(app.workspaceId, sp.id!) : [];
    const shown = renders.find((r) => r["id"] === sp.render) ?? renders.find((r) => r["id"] === project?.["currentRenderId"]) ?? renders[0];
    const job = shown?.["jobId"] ? await getJob(app.store.db, app.workspaceId, String(shown["jobId"])) : undefined;
    const approval = shown?.["approvalId"] ? await app.store.getApproval(app.workspaceId, String(shown["approvalId"])) : undefined;
    const allScripts = await app.store.db.query(
      `select id, title, version, lineage_id from factory_scripts where workspace_id=$1 and brand_id=$2 and status='locked' order by created_at desc`,
      [app.workspaceId, brandId],
    );
    return {
      projects: await f.listProjects(app.workspaceId, brandId),
      project,
      script: project ? await f.getScript(app.workspaceId, String(project["scriptId"])) : undefined,
      renders,
      shown,
      job,
      approval,
      locked: allScripts,
      styles: await f.listStyles(app.workspaceId),
      canWrite: app.role !== "viewer",
      health: await renderHealth(app.store.db, app.workspaceId, { mode, localRenderers }),
    };
  });
  const elevenKey = runtimeEnv().ELEVENLABS_API_KEY; // server-only; never rendered
  const vs = voices({ ELEVENLABS_API_KEY: elevenKey }, { onWorker: mode === "worker" });
  const s = d.script ? ScriptContent.parse(d.script["content"]) : undefined;
  const params = d.project ? StyleParams.parse(d.project["styleParams"]) : undefined;
  const sb: Storyboard | undefined = d.shown?.["storyboard"]
    ? (d.shown["storyboard"] as Storyboard)
    : s && params
      ? buildStoryboard(s, params)
      : undefined;
  const notes = (d.shown?.["critique"] as Critique[] | null) ?? [];
  const shownQuality = (d.shown?.["styleParams"] as { cinematic?: { quality?: Quality } } | null)?.cinematic?.quality ?? null;
  const cineMeta = (d.shown?.["storyboard"] as { cinematic?: CinematicMeta } | null)?.cinematic;
  const isCinematic = template(String(d.project?.["templateId"] ?? ""))?.renderer === "three_cinematic";
  const isComposer = template(String(d.project?.["templateId"] ?? ""))?.renderer === "chrome_composer";
  const isSaasEleven =
    template(String(d.project?.["templateId"] ?? ""))?.renderer === "chrome_motion" && String(d.project?.["voice"]) === "elevenlabs";
  const usesVoiceStudio = isComposer || isSaasEleven;
  const composer = isComposer && s && params ? (params.composer ?? proposeStoryboard(s)) : null;
  const gates = composer && s ? checkStoryboard(composer, s) : [];
  let voicesAvailable: VoiceChoice[] | null = null;
  let voiceError: string | null = null;
  if (usesVoiceStudio && elevenKey) {
    try {
      voicesAvailable = (await listElevenVoices(elevenKey)).map((v) => ({ id: v.id, name: v.name, labels: v.labels }));
    } catch (e) {
      voiceError = `Could not list ElevenLabs voices: ${e instanceof Error ? e.message : "error"}`;
      voicesAvailable = [];
    }
  }
  const cacheDir = path.join(mediaRoot(runtimeEnv()), "voice-cache");
  const estimate =
    usesVoiceStudio && s && params?.eleven
      ? {
          ...estimateChars(
            beatsOf(s).map((b) => b.voice),
            params.eleven,
            cacheDir,
          ),
          cachedBeats: beatsOf(s)
            .filter((b) => nodeFs.existsSync(path.join(cacheDir, takeHash(b.voice, params.eleven!) + ".mp3")))
            .map((b) => b.id),
        }
      : null;
  const shownIsCurrent = d.shown && d.shown["id"] === d.project?.["currentRenderId"];
  const inProgress = d.renders.some((r) => ["queued", "running"].includes(String(r["status"])));
  const h = d.health;
  const canRenderNow = h.readiness === "local" || h.readiness === "ready" || h.readiness === "busy";
  /** why a style cannot be chosen, or null. Never substitutes another style. */
  const styleBlock = (templateId: string, params?: StyleParams): string | null => {
    const t = template(templateId);
    if (!t?.renderer) return "not available yet";
    if (t.renderer === "chrome_motion" && !params?.demo?.screens.length) return "add screenshots in Styles first";
    if (canRenderNow && !h.renderers.includes(t.renderer))
      return h.mode === "in_process" ? "this server has no Chrome/Edge" : "no online worker can render it";
    return null;
  };

  const approvalBlock =
    d.shown?.["status"] !== "succeeded" ? (
      <p className="muted text-sm">Approve after a successful render.</p>
    ) : shownQuality && shownQuality !== "final" ? (
      <p className="text-sm" data-final-only>
        This is a {QUALITY[shownQuality].label.toLowerCase()} render, for review only. Render the final cinematic version, then approve that
        exact file.
      </p>
    ) : !shownIsCurrent ? (
      <p className="text-sm">This is an earlier version. Approve the current render instead.</p>
    ) : d.approval ? (
      <div className="space-y-2.5 text-sm">
        <p className="flex flex-wrap items-center gap-2">
          Approval for this exact file: <StatusBadge s={String(d.approval["status"])} />
        </p>
        <div className="flex flex-wrap gap-2">
          <Link prefetch={false} className="btn btn-sm" href={`/approvals?id=${d.approval["id"]}`}>
            Open approval
          </Link>
          {d.approval["status"] === "succeeded" ? (
            <Link prefetch={false} className="btn btn-sm" href="/publishing">
              Ready in Publishing
            </Link>
          ) : null}
        </div>
      </div>
    ) : d.canWrite ? (
      <form action={requestVideoApprovalAction}>
        <input type="hidden" name="projectId" value={String(d.project?.["id"])} />
        <input type="hidden" name="renderId" value={String(d.shown["id"])} />
        <button className="btn btn-primary w-full" type="submit">
          Request final approval
        </button>
        <p className="faint mt-2 text-xs">
          The approval covers this file only (sha-256 below). It releases the video for publishing; it publishes nothing.
        </p>
      </form>
    ) : null;

  return (
    <div className="prod-grid">
      {/* ---- the workspace: stage + inspector, then everything that edits the video */}
      <div className="prod-work space-y-5">
        {sp.error && (
          <p role="alert" className="rounded-xl border border-[var(--bad)] bg-[var(--bad-soft)] px-4 py-3 text-sm c-bad">
            {decodeURIComponent(sp.error)}
          </p>
        )}
        {inProgress && <AutoRefresh />}
        {!d.project || !s ? (
          <section className="stage min-h-[24rem] text-center" aria-label="No video selected">
            <div className="max-w-sm">
              <div className="eyebrow !text-[var(--lime)]">Production</div>
              <p className="mt-3 text-lg font-semibold text-[#f7f7f2]">Choose a locked script, a style and a voice, then generate.</p>
              <p className="mt-2 text-sm text-[#a7b3bd]">Or open a video from the list to review, revise and request its approval.</p>
            </div>
          </section>
        ) : (
          <>
            <section className="card overflow-hidden" aria-label="Video">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-4">
                <div className="min-w-0">
                  <div className="eyebrow">
                    {template(String(d.project["templateId"]))?.name ?? "Video"} · render {d.shown ? `v${d.shown["version"]}` : "-"}
                    {shownQuality ? ` · ${QUALITY[shownQuality].label}` : ""}
                  </div>
                  <h2 className="mt-1 truncate text-[1.15rem] font-semibold tracking-tight">{s.title}</h2>
                </div>
                <div className="flex items-center gap-2">
                  {d.shown ? <StatusBadge s={String(d.shown["status"])} /> : null}
                  {d.shown?.["status"] === "succeeded" && (
                    <a
                      className="btn btn-sm"
                      href={`/api/factory/media/${d.shown["id"]}`}
                      download={`aaf-render-v${d.shown["version"]}.mp4`}
                    >
                      <svg
                        aria-hidden
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M12 4v11m0 0 4.5-4.5M12 15l-4.5-4.5M5 20h14" />
                      </svg>
                      Download MP4
                    </a>
                  )}
                </div>
              </div>

              <div className="grid lg:grid-cols-[minmax(0,1fr)_19rem]">
                <div className="p-4 md:p-5">
                  {d.shown?.["status"] === "succeeded" ? (
                    <div className="stage">
                      <video
                        key={String(d.shown["id"])}
                        data-render={String(d.shown["id"])}
                        data-sha256={String(d.shown["sha256"])}
                        src={`/api/factory/media/${d.shown["id"]}`}
                        controls
                        preload="metadata"
                        playsInline
                        className={`w-full max-w-[300px] ${aspectClass(d.shown["width"], d.shown["height"])} rounded-[14px] bg-black`}
                      />
                    </div>
                  ) : d.shown ? (
                    <div className="stage min-h-[22rem]">
                      <div className="max-w-sm text-center text-sm text-[#dde2e0]">
                        <div className="eyebrow !text-[var(--lime)]">Render v{String(d.shown["version"])}</div>
                        <p className="mt-3 flex flex-wrap items-center justify-center gap-2">
                          <StatusBadge s={String(d.shown["status"])} />
                          {d.job ? (
                            <span>
                              job {d.job.status}, {d.job.progress}%{d.job.progressNote ? ` (${d.job.progressNote})` : ""}, attempt{" "}
                              {d.job.attempts}/{d.job.maxAttempts}
                            </span>
                          ) : null}
                        </p>
                        {d.job ? (
                          <svg className="mx-auto mt-4 block h-1.5 w-56" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden>
                            <rect x="0" y="0" width="100" height="6" rx="3" fill="rgba(247,247,242,0.12)" />
                            <rect x="0" y="0" width={Math.max(2, Math.min(100, d.job.progress))} height="6" rx="3" fill="#dff76a" />
                          </svg>
                        ) : null}
                        {d.shown["status"] === "queued" && mode === "worker" && (
                          <p className="mt-3 text-xs text-[#a7b3bd]">Waiting for the render worker. This page does not render on a host.</p>
                        )}
                        {d.shown["error"] ? <p className="mt-3 text-xs text-[#ff8f86]">{String(d.shown["error"])}</p> : null}
                        {d.job?.error ? <p className="mt-2 text-xs text-[#ff8f86]">{d.job.error}</p> : null}
                        <p className="mt-4">
                          <Link prefetch={false} className="text-xs text-[#f7f7f2] underline" href={`/factory/production?id=${sp.id}`}>
                            Refresh
                          </Link>
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="stage min-h-[22rem] text-sm text-[#a7b3bd]">Not rendered yet.</div>
                  )}
                </div>

                {/* inspector */}
                <aside className="space-y-4 border-t border-[var(--line)] p-5 lg:border-l lg:border-t-0" aria-label="Inspector">
                  <Panel title="Final approval">{approvalBlock}</Panel>
                  {d.shown?.["status"] === "succeeded" && (
                    <Panel title="File">
                      <dl className="kv">
                        <dt>Format</dt>
                        <dd className="num">
                          {String(d.shown["width"])}x{String(d.shown["height"])} · {t1(Number(d.shown["durationMs"]) / 1000)}
                        </dd>
                        <dt>Size</dt>
                        <dd className="num">{(Number(d.shown["bytes"]) / 1e6).toFixed(2)} MB · H.264/AAC</dd>
                        <dt>Style</dt>
                        <dd>{template(String(d.shown["templateId"]))?.name}</dd>
                        <dt>Voice</dt>
                        <dd>{String(d.shown["voice"])}</dd>
                        <dt>Cost</dt>
                        <dd>
                          <span className="num font-medium">€{Number(d.shown["costEur"]).toFixed(2)}</span>{" "}
                          <span className="faint text-xs">{String(d.shown["costNote"])}</span>
                        </dd>
                        {cineMeta && (
                          <>
                            <dt>3D render</dt>
                            <dd data-cinematic-meta={cineMeta.quality}>
                              {QUALITY[cineMeta.quality].label} · {cineMeta.samples} sub-frames
                              {cineMeta.renderScale !== 1 ? ` at ${Math.round(cineMeta.renderScale * 100)}% size, scaled up` : ""} ·{" "}
                              {cineMeta.frames} frames in {cineMeta.renderSeconds} s ({cineMeta.secPerFrame} s/frame) ·{" "}
                              {Math.round(cineMeta.delivery.bitrateKbps / 100) / 10} Mbit/s · master{" "}
                              {(cineMeta.master.bytes / 1e6).toFixed(1)} MB kept on the worker
                              {cineMeta.stillTimes.length ? ` · stills at ${cineMeta.stillTimes.map((x) => `${x}s`).join(", ")}` : ""}
                            </dd>
                          </>
                        )}
                        {(d.shown["reusedBeats"] as string[] | null)?.length ? (
                          <>
                            <dt>Re-used narration</dt>
                            <dd>{(d.shown["reusedBeats"] as string[]).join(", ")}</dd>
                          </>
                        ) : null}
                        <dt>sha-256</dt>
                        <dd className="font-mono text-[0.7rem] leading-relaxed">{String(d.shown["sha256"])}</dd>
                      </dl>
                    </Panel>
                  )}
                  {d.shown?.["status"] === "succeeded" && (
                    <Panel title="Pre-publish review" right={<span className="chip num">{notes.length}</span>}>
                      {notes.length === 0 ? (
                        <p className="text-sm">No issues found by the checks.</p>
                      ) : (
                        <ul className="space-y-2.5 text-[0.82rem]">
                          {notes.map((n, i) => (
                            <li key={i}>
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-[0.7rem] text-[var(--faint)]">{t1(n.at)}</span>
                                <Badge tone={n.severity === "fix" ? "bad" : "warn"}>{n.rule.replaceAll("_", " ")}</Badge>
                              </div>
                              <p className="mt-1">{n.message}</p>
                              <p className="muted">→ {n.suggestion}</p>
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="faint mt-2.5 text-[0.72rem]">
                        Rule-based checks at exact timestamps. Not a virality score or watch-time forecast: no performance data is connected
                        to validate one.
                      </p>
                    </Panel>
                  )}
                </aside>
              </div>

              {/* scenes, as a strip under the stage (the composer has its own storyboard) */}
              {sb && !isComposer && (
                <div className="border-t border-[var(--line)] px-5 py-4" aria-label="Storyboard">
                  <div className="mb-2.5 flex items-center justify-between">
                    <h3 className="eyebrow">Storyboard · {sb.timing === "measured" ? "timed from the narration" : "estimated"}</h3>
                    <span className="faint num font-mono text-[0.7rem]">{t1(sb.total)}</span>
                  </div>
                  <ol className="scene-strip">
                    {sb.scenes.map((sc) => (
                      <li key={sc.id} className="scene" data-scene={sc.id}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[0.68rem] uppercase tracking-wider text-[var(--faint)]">{sc.id}</span>
                          <span className="num font-mono text-[0.68rem] text-[var(--faint)]">
                            {t1(sc.start)}–{t1(sc.end)}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[0.85rem] font-semibold leading-snug">{sc.onScreen}</p>
                        <p className="muted mt-1 line-clamp-3 text-[0.78rem] leading-snug">{sc.voice}</p>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </section>

            {sp.look === "changed" && (
              <p className="text-sm c-warn">
                The look changed, so the approved visual direction was withdrawn. Render and approve a new preview.
              </p>
            )}
            {sp.direction === "approved" && <p className="text-sm">Visual direction approved. The final cinematic render is unlocked.</p>}
            {sp.saved && <p className="text-sm">Storyboard saved.</p>}
            {isCinematic && (
              <CinematicPanel
                projectId={String(d.project["id"])}
                script={s}
                c={params?.cinematic}
                storyboard={sb}
                shown={
                  d.shown
                    ? {
                        id: String(d.shown["id"]),
                        status: String(d.shown["status"]),
                        quality: shownQuality,
                        sha256: d.shown["sha256"] ? String(d.shown["sha256"]) : null,
                      }
                    : undefined
                }
                canWrite={d.canWrite}
                busy={inProgress}
                canRender={h.renderers.includes("three_cinematic")}
              />
            )}

            {isComposer && composer && (
              <ComposerPanel
                projectId={String(d.project["id"])}
                script={s}
                composer={composer}
                gates={gates}
                canWrite={d.canWrite}
                busy={inProgress}
                canRender={h.renderers.includes("chrome_composer") || h.readiness === "offline"}
                voice={String(d.project["voice"])}
                eleven={params?.eleven}
                voiceApproval={params?.voiceApproval}
                voicesAvailable={voicesAvailable}
                voiceError={voiceError}
                estimate={estimate}
                previewBeat={sp.preview ?? null}
                screenStyles={d.styles
                  .map((st) => ({
                    id: String(st["id"]),
                    name: String(st["name"]),
                    screens: StyleParams.parse(st["params"]).demo?.screens.length ?? 0,
                  }))
                  .filter((st) => st.screens > 0)}
              />
            )}

            {isSaasEleven && s && (
              <VoiceStudio
                projectId={String(d.project["id"])}
                canWrite={d.canWrite}
                voice={String(d.project["voice"])}
                eleven={params?.eleven}
                voiceApproval={params?.voiceApproval}
                voicesAvailable={voicesAvailable}
                voiceError={voiceError}
                estimate={estimate}
                beats={beatsOf(s).map((b) => ({ id: b.id, voice: b.voice }))}
                renderButton
                busy={inProgress}
              />
            )}

            <div className="grid gap-5 xl:grid-cols-2">
              {d.canWrite && (
                <Card title="Revise a scene and regenerate" sub="Unchanged scenes keep their narration.">
                  <form action={rerenderAction} className="space-y-3 text-sm">
                    <input type="hidden" name="projectId" value={String(d.project["id"])} />
                    <div className="space-y-1.5">
                      <label className="block text-xs" htmlFor="beatId">
                        Scene
                      </label>
                      <select id="beatId" name="beatId" className="field">
                        {beatsOf(s).map((b) => (
                          <option key={b.id} value={b.id}>{`${b.id}: ${b.onScreen}`}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <label className="block text-xs" htmlFor="rvoice">
                        New spoken line (leave empty to keep)
                      </label>
                      <textarea id="rvoice" name="voice" rows={2} className="field" maxLength={420} />
                    </div>
                    <div className="space-y-1.5">
                      <label className="block text-xs" htmlFor="ronScreen">
                        New on-screen text (leave empty to keep)
                      </label>
                      <input id="ronScreen" name="onScreen" className="field" maxLength={90} />
                    </div>
                    <button className="btn" type="submit">
                      Revise and regenerate
                    </button>
                    <p className="faint text-xs">
                      Creates a new locked script version and a new render. Earlier renders and their approvals stay as they are.
                    </p>
                  </form>
                </Card>
              )}

              <Card title="Render versions" right={<span className="chip num">{d.renders.length}</span>}>
                <ul className="row-list text-sm">
                  {d.renders.map((r) => {
                    const current = r["id"] === d.project!["currentRenderId"];
                    const viewing = r["id"] === d.shown?.["id"];
                    return (
                      <li key={String(r["id"])} data-render-version={String(r["version"])} className="py-2.5 first:pt-0 last:pb-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link prefetch={false}
                            className={`num font-semibold underline-offset-4 hover:underline ${viewing ? "text-[var(--ink)]" : "muted"}`}
                            href={`/factory/production?id=${sp.id}&render=${r["id"]}`}
                            aria-current={viewing ? "true" : undefined}
                          >
                            v{String(r["version"])}
                          </Link>
                          <StatusBadge s={String(r["status"])} />
                          {current && <Badge tone="accent">current</Badge>}
                          {r["approvalId"] ? <Badge>approval requested</Badge> : null}
                        </div>
                        <div className="faint mt-1 font-mono text-[0.7rem]">
                          {fmt(r["createdAt"])} · {r["sha256"] ? String(r["sha256"]).slice(0, 12) : "no file"}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            </div>
          </>
        )}
      </div>

      {/* ---- the rail: rendering health, a new video, the videos */}
      <div className="prod-rail space-y-5">
        <RenderStatus h={h} />
        {d.canWrite && (
          <Card title="New video">
            {d.locked.length === 0 ? (
              <Empty>
                Lock a script first in{" "}
                <Link prefetch={false} className="underline" href="/factory/scripts">
                  Scripts
                </Link>
                .
              </Empty>
            ) : (
              <form action={createProjectAction} className="space-y-3 text-sm">
                <div className="space-y-1.5">
                  <label className="block text-xs" htmlFor="scriptId">
                    Approved (locked) script
                  </label>
                  <select id="scriptId" name="scriptId" className="field" defaultValue={sp.script} required>
                    {d.locked.map((r) => (
                      <option key={String(r["id"])} value={String(r["id"])}>{`${r["title"]} (v${r["version"]})`}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs" htmlFor="style">
                    Style
                  </label>
                  <select id="style" name="style" className="field" defaultValue="t:basic_motion">
                    {TEMPLATES.map((t) => {
                      const why = styleBlock(t.id, t.defaults);
                      return (
                        <option key={t.id} value={`t:${t.id}`} disabled={!!why}>
                          {why ? `${t.name} (${why})` : t.name}
                        </option>
                      );
                    })}
                    {d.styles.map((st) => {
                      const why = styleBlock(String(st["baseTemplate"]), StyleParams.parse(st["params"]));
                      return (
                        <option key={String(st["id"])} value={`s:${st["id"]}`} disabled={!!why}>
                          {`${st["name"]} (saved${why ? `; ${why}` : ""})`}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs" htmlFor="voice">
                    Voice
                  </label>
                  <select
                    id="voice"
                    name="voice"
                    className="field"
                    defaultValue={vs.find((v) => v.available && v.id !== "none")?.id ?? "none"}
                  >
                    {vs.map((v) => (
                      <option key={v.id} value={v.id} disabled={!v.available}>
                        {`${v.label}${v.available ? ` (${v.languages.join(", ")}; ${v.costNote})` : ` (unavailable: ${v.blockedBy})`}`}
                      </option>
                    ))}
                  </select>
                </div>
                <button className="btn btn-primary w-full" type="submit">
                  {canRenderNow ? "Generate video" : "Queue video (no worker online)"}
                </button>
                <p className="faint text-xs">
                  {mode === "in_process"
                    ? "Rendered by this server's local render runner, usually 10-40 seconds (SaaS Demo about 2 minutes). No paid provider is used."
                    : canRenderNow
                      ? "Queued for the render worker; this host does not render."
                      : "Rendering is unavailable right now: the video will wait in the queue until a render worker starts. Nothing is lost."}
                </p>
              </form>
            )}
          </Card>
        )}
        <Card title="Videos" right={<span className="chip num">{d.projects.length}</span>}>
          {d.projects.length === 0 ? (
            <Empty>No videos yet.</Empty>
          ) : (
            <ul className="-mx-2 space-y-0.5">
              {d.projects.map((p) => (
                <li key={String(p["id"])}>
                  <Link prefetch={false}
                    href={`/factory/production?id=${p["id"]}`}
                    aria-current={p["id"] === sp.id ? "true" : undefined}
                    className="row-link px-2.5 py-2.5 text-sm"
                  >
                    <div className="truncate font-medium">{String(p["title"])}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <StatusBadge s={String(p["status"])} />
                      <span className="muted">{template(String(p["templateId"]))?.name}</span>
                      <span className="faint num font-mono text-[0.68rem]">
                        v{String(p["renderVersion"] ?? "-")} · {String(p["id"]).slice(0, 6)}
                      </span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
