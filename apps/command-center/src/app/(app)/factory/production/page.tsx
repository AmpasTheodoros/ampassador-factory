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
  const label = { local: "rendering here", ready: "worker online", busy: "worker busy", offline: "rendering unavailable", unknown: "status unknown" }[
    h.readiness
  ];
  return (
    <Card title="Rendering">
      <div className="space-y-1 text-sm" data-render-health={h.readiness} role={tone === "bad" ? "alert" : undefined}>
        <Badge tone={tone}>{label}</Badge>
        <p className={tone === "bad" ? "c-bad" : ""}>{h.message}</p>
        {h.renderers.length > 0 && <p className="muted text-xs">Can render: {h.renderers.map((r) => RENDERER_LABEL[r] ?? r).join("; ")}</p>}
        {h.stalled > 0 && (
          <p className="c-warn text-xs">
            {h.stalled} render{h.stalled === 1 ? "" : "s"} stopped reporting progress; a worker takes over after the lease expires.
          </p>
        )}
        {h.workers.length > 0 && (
          <ul className="muted text-xs">
            {h.workers.slice(0, 3).map((w) => (
              <li key={w.workerId}>
                {w.workerId}: {w.online ? w.state : "offline"}, seen {ago(w.lastSeenAt, h.checkedAt)}
                {w.capabilities.voices?.length ? ` · voice ${w.capabilities.voices.join(", ")}` : " · no voice"}
              </li>
            ))}
          </ul>
        )}
        {h.mode === "worker" && (
          <p className="muted text-xs">A worker counts as online if it was seen in the last 45 s.</p>
        )}
      </div>
    </Card>
  );
}

export default async function Production({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; script?: string; render?: string; error?: string; look?: string; direction?: string; saved?: string; preview?: string }>;
}) {
  const sp = await searchParams;
  const mode = renderMode(runtimeEnv());
  const ff = mode === "in_process" && ffmpegAvailable();
  // three_cinematic only when the pinned three.js is intact and the browser really has WebGL2 (probed once per process)
  const webgl = ff && chromePath() && threeAvailable() ? await localWebGL() : null;
  const localRenderers =
    mode === "in_process" ? [...(ff ? ["ffmpeg_motion"] : []), ...(ff && chromePath() ? ["chrome_motion", "chrome_composer"] : []), ...(webgl ? ["three_cinematic"] : [])] : [];
  const d = await withApp(async (app) => {
    const f = new FactoryStore(app.store.db);
    const project = sp.id ? await f.getProject(app.workspaceId, sp.id) : undefined;
    const renders = project ? await f.listRenders(app.workspaceId, sp.id!) : [];
    const shown = renders.find((r) => r["id"] === sp.render) ?? renders.find((r) => r["id"] === project?.["currentRenderId"]) ?? renders[0];
    const job = shown?.["jobId"] ? await getJob(app.store.db, app.workspaceId, String(shown["jobId"])) : undefined;
    const approval = shown?.["approvalId"] ? await app.store.getApproval(app.workspaceId, String(shown["approvalId"])) : undefined;
    const allScripts = await app.store.db.query(
      `select id, title, version, lineage_id from factory_scripts where workspace_id=$1 and status='locked' order by created_at desc`,
      [app.workspaceId],
    );
    return {
      projects: await f.listProjects(app.workspaceId),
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
  const isSaasEleven = template(String(d.project?.["templateId"] ?? ""))?.renderer === "chrome_motion" && String(d.project?.["voice"]) === "elevenlabs";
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
          ...estimateChars(beatsOf(s).map((b) => b.voice), params.eleven, cacheDir),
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

  return (
    <div className="grid gap-4 lg:grid-cols-[20rem_1fr]">
      <div className="space-y-4">
        <RenderStatus h={h} />
        {d.canWrite && (
          <Card title="New video">
            {d.locked.length === 0 ? (
              <Empty>
                Lock a script first in{" "}
                <Link className="underline" href="/factory/scripts">
                  Scripts
                </Link>
                .
              </Empty>
            ) : (
              <form action={createProjectAction} className="space-y-2 text-sm">
                <label className="block text-xs" htmlFor="scriptId">
                  Approved (locked) script
                </label>
                <select id="scriptId" name="scriptId" className="field" defaultValue={sp.script} required>
                  {d.locked.map((r) => (
                    <option key={String(r["id"])} value={String(r["id"])}>{`${r["title"]} (v${r["version"]})`}</option>
                  ))}
                </select>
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
                <button className="btn btn-primary" type="submit">
                  {canRenderNow ? "Generate video" : "Queue video (no worker online)"}
                </button>
                <p className="muted text-xs">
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
        <Card title="Videos">
          {d.projects.length === 0 ? (
            <Empty>No videos yet.</Empty>
          ) : (
            <ul className="space-y-1">
              {d.projects.map((p) => (
                <li key={String(p["id"])}>
                  <Link
                    href={`/factory/production?id=${p["id"]}`}
                    aria-current={p["id"] === sp.id ? "true" : undefined}
                    className={`block rounded-lg border p-3 text-sm transition-colors ${p["id"] === sp.id ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-transparent hover:border-[var(--line)] hover:bg-[var(--panel-2)]"}`}
                  >
                    <div className="font-medium">{String(p["title"])}</div>
                    <div className="muted flex flex-wrap items-center gap-1 text-xs">
                      <StatusBadge s={String(p["status"])} /> {template(String(p["templateId"]))?.name} · render v
                      {String(p["renderVersion"] ?? "-")}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="space-y-4">
        {sp.error && (
          <p role="alert" className="text-sm c-bad">
            {decodeURIComponent(sp.error)}
          </p>
        )}
        {inProgress && <AutoRefresh />}
        {!d.project || !s ? (
          <Empty>Choose a locked script, a style and a voice, then generate.</Empty>
        ) : (
          <>
            <Card
              title={`${s.title} · render ${d.shown ? `v${d.shown["version"]}` : "-"}${shownQuality ? ` · ${QUALITY[shownQuality].label}` : ""}`}
              right={d.shown ? <StatusBadge s={String(d.shown["status"])} /> : undefined}
            >
              {d.shown?.["status"] === "succeeded" ? (
                <div className="flex flex-wrap gap-4">
                  <video
                    key={String(d.shown["id"])}
                    data-render={String(d.shown["id"])}
                    data-sha256={String(d.shown["sha256"])}
                    src={`/api/factory/media/${d.shown["id"]}`}
                    controls
                    preload="metadata"
                    playsInline
                    className={`w-[270px] ${aspectClass(d.shown["width"], d.shown["height"])} rounded-xl bg-black shadow-lg`}
                  />
                  <dl className="space-y-1 text-xs">
                    <div>
                      <dt className="muted inline">File </dt>
                      <dd className="inline">
                        {String(d.shown["width"])}x{String(d.shown["height"])} · {t1(Number(d.shown["durationMs"]) / 1000)} ·{" "}
                        {(Number(d.shown["bytes"]) / 1e6).toFixed(2)} MB · H.264/AAC
                      </dd>
                    </div>
                    <div>
                      <dt className="muted inline">sha-256 </dt>
                      <dd className="inline break-all font-mono">{String(d.shown["sha256"])}</dd>
                    </div>
                    <div>
                      <dt className="muted inline">Style </dt>
                      <dd className="inline">
                        {template(String(d.shown["templateId"]))?.name} · voice {String(d.shown["voice"])}
                      </dd>
                    </div>
                    <div>
                      <dt className="muted inline">Cost </dt>
                      <dd className="inline">
                        €{Number(d.shown["costEur"]).toFixed(2)} ({String(d.shown["costNote"])})
                      </dd>
                    </div>
                    {cineMeta && (
                      <div data-cinematic-meta={cineMeta.quality}>
                        <dt className="muted inline">3D render </dt>
                        <dd className="inline">
                          {QUALITY[cineMeta.quality].label} · {cineMeta.samples} sub-frames
                          {cineMeta.renderScale !== 1 ? ` at ${Math.round(cineMeta.renderScale * 100)}% size, scaled up` : ""} · {cineMeta.frames} frames
                          in {cineMeta.renderSeconds} s ({cineMeta.secPerFrame} s/frame) · {Math.round(cineMeta.delivery.bitrateKbps / 100) / 10} Mbit/s ·
                          master {(cineMeta.master.bytes / 1e6).toFixed(1)} MB kept on the worker
                          {cineMeta.stillTimes.length ? ` · stills at ${cineMeta.stillTimes.map((x) => `${x}s`).join(", ")}` : ""}
                        </dd>
                      </div>
                    )}
                    {(d.shown["reusedBeats"] as string[] | null)?.length ? (
                      <div>
                        <dt className="muted inline">Re-used narration </dt>
                        <dd className="inline">{(d.shown["reusedBeats"] as string[]).join(", ")}</dd>
                      </div>
                    ) : null}
                    <div className="pt-2">
                      <dt className="sr-only">Download</dt>
                      <dd>
                        <a
                          className="btn"
                          href={`/api/factory/media/${d.shown["id"]}`}
                          download={`aaf-render-v${d.shown["version"]}.mp4`}
                        >
                          Download MP4
                        </a>
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : d.shown ? (
                <div className="text-sm">
                  <p>
                    Render v{String(d.shown["version"])}: <StatusBadge s={String(d.shown["status"])} />
                    {d.job
                      ? ` · job ${d.job.status}, ${d.job.progress}%${d.job.progressNote ? ` (${d.job.progressNote})` : ""}, attempt ${d.job.attempts}/${d.job.maxAttempts}`
                      : ""}
                  </p>
                  {d.shown["status"] === "queued" && mode === "worker" && (
                    <p className="muted text-xs">Waiting for the render worker. This page does not render on a host.</p>
                  )}
                  {d.shown["error"] ? <p className="mt-1 text-xs c-bad">{String(d.shown["error"])}</p> : null}
                  {d.job?.error ? <p className="mt-1 text-xs c-bad">{d.job.error}</p> : null}
                  <p className="mt-1">
                    <Link className="underline text-xs" href={`/factory/production?id=${sp.id}`}>
                      Refresh
                    </Link>
                  </p>
                </div>
              ) : (
                <Empty>Not rendered yet.</Empty>
              )}
            </Card>

            {sp.look === "changed" && <p className="text-sm c-warn">The look changed, so the approved visual direction was withdrawn. Render and approve a new preview.</p>}
            {sp.direction === "approved" && <p className="text-sm">Visual direction approved. The final cinematic render is unlocked.</p>}
            {sp.saved && <p className="text-sm">Storyboard saved.</p>}
            {isCinematic && (
              <CinematicPanel
                projectId={String(d.project["id"])}
                script={s}
                c={params?.cinematic}
                storyboard={sb}
                shown={d.shown ? { id: String(d.shown["id"]), status: String(d.shown["status"]), quality: shownQuality, sha256: d.shown["sha256"] ? String(d.shown["sha256"]) : null } : undefined}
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
                  .map((st) => ({ id: String(st["id"]), name: String(st["name"]), screens: StyleParams.parse(st["params"]).demo?.screens.length ?? 0 }))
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

            {sb && !isComposer && (
              <Card title={`Storyboard (${sb.timing === "measured" ? "timed from the narration" : "estimated"} · ${t1(sb.total)})`}>
                <ol className="space-y-1 text-sm">
                  {sb.scenes.map((sc) => (
                    <li key={sc.id} className="flex gap-2" data-scene={sc.id}>
                      <span className="w-24 shrink-0 font-mono text-xs">
                        {t1(sc.start)}-{t1(sc.end)}
                      </span>
                      <Badge>{sc.id}</Badge>
                      <span>
                        <b>{sc.onScreen}</b> <span className="muted">· {sc.voice}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              </Card>
            )}

            {d.shown?.["status"] === "succeeded" && (
              <Card title="Pre-publish review">
                <p className="muted mb-2 text-xs">
                  Rule-based checks at exact timestamps. Not a virality score or watch-time forecast: no performance data is connected to
                  validate one.
                </p>
                {notes.length === 0 ? (
                  <p className="text-sm">No issues found by the checks.</p>
                ) : (
                  <ul className="space-y-1 text-sm">
                    {notes.map((n, i) => (
                      <li key={i}>
                        <span className="font-mono text-xs">{t1(n.at)}</span>{" "}
                        <Badge tone={n.severity === "fix" ? "bad" : "warn"}>{n.rule.replaceAll("_", " ")}</Badge> {n.message}{" "}
                        <span className="muted">→ {n.suggestion}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            )}

            {d.canWrite && (
              <Card title="Revise a scene and regenerate">
                <form action={rerenderAction} className="space-y-2 text-sm">
                  <input type="hidden" name="projectId" value={String(d.project["id"])} />
                  <label className="block text-xs" htmlFor="beatId">
                    Scene
                  </label>
                  <select id="beatId" name="beatId" className="field">
                    {beatsOf(s).map((b) => (
                      <option key={b.id} value={b.id}>{`${b.id}: ${b.onScreen}`}</option>
                    ))}
                  </select>
                  <label className="block text-xs" htmlFor="rvoice">
                    New spoken line (leave empty to keep)
                  </label>
                  <textarea id="rvoice" name="voice" rows={2} className="field" maxLength={420} />
                  <label className="block text-xs" htmlFor="ronScreen">
                    New on-screen text (leave empty to keep)
                  </label>
                  <input id="ronScreen" name="onScreen" className="field" maxLength={90} />
                  <button className="btn" type="submit">
                    Revise and regenerate
                  </button>
                  <p className="muted text-xs">
                    Creates a new locked script version and a new render; unchanged scenes keep their narration. Earlier renders and their
                    approvals stay as they are.
                  </p>
                </form>
              </Card>
            )}

            <Card title="Final approval">
              {d.shown?.["status"] !== "succeeded" ? (
                <Empty>Approve after a successful render.</Empty>
              ) : shownQuality && shownQuality !== "final" ? (
                <p className="text-sm" data-final-only>
                  This is a {QUALITY[shownQuality].label.toLowerCase()} render, for review only. Render the final cinematic version, then approve that
                  exact file.
                </p>
              ) : !shownIsCurrent ? (
                <p className="text-sm">This is an earlier version. Approve the current render instead.</p>
              ) : d.approval ? (
                <p className="text-sm">
                  Approval for this exact file: <StatusBadge s={String(d.approval["status"])} />{" "}
                  <Link className="underline" href={`/approvals?id=${d.approval["id"]}`}>
                    open
                  </Link>
                  {d.approval["status"] === "succeeded" ? (
                    <>
                      {" "}
                      ·{" "}
                      <Link className="underline" href="/publishing">
                        ready in Publishing
                      </Link>
                    </>
                  ) : null}
                </p>
              ) : d.canWrite ? (
                <form action={requestVideoApprovalAction}>
                  <input type="hidden" name="projectId" value={String(d.project["id"])} />
                  <input type="hidden" name="renderId" value={String(d.shown["id"])} />
                  <button className="btn btn-primary" type="submit">
                    Request final approval
                  </button>
                  <p className="muted mt-1 text-xs">
                    The approval covers this file only (sha-256 above). It releases the video for publishing; it publishes nothing.
                  </p>
                </form>
              ) : null}
            </Card>

            <Card title="Render versions">
              <ul className="space-y-1 text-sm">
                {d.renders.map((r) => (
                  <li key={String(r["id"])} data-render-version={String(r["version"])}>
                    <Link className="underline" href={`/factory/production?id=${sp.id}&render=${r["id"]}`}>
                      v{String(r["version"])}
                    </Link>{" "}
                    <StatusBadge s={String(r["status"])} />{" "}
                    <span className="muted text-xs">
                      {fmt(r["createdAt"])} · {r["sha256"] ? String(r["sha256"]).slice(0, 12) : "no file"}
                      {r["approvalId"] ? " · approval requested" : ""}
                      {r["id"] === d.project!["currentRenderId"] ? " · current" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
