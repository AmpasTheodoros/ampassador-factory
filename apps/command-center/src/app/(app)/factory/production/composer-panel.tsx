import { SCENE_TYPES, SCENE_LABEL, beatsOf, type ComposerConfig, type GateFinding, type ScriptContent, type ElevenConfig } from "@aaf/factory";
import { Badge, Card } from "@/components/ui";
import {
  saveStoryboardAction,
  directStoryboardAction,
  approveStoryboardAction,
  renderComposerAction,
  setVoiceAction,
  approveVoiceBudgetAction,
  previewVoiceAction,
  useStyleScreensAction,
} from "@/lib/composer-actions";

/**
 * Visual Composer: storyboard editor + quality gates + Voice Studio. Plain forms (server actions), no client state.
 * The storyboard is edited scene by scene; the advanced JSON editor covers adding or removing scenes.
 */
export interface VoiceChoice {
  id: string;
  name: string;
  labels: Record<string, string>;
}
export function ComposerPanel(p: {
  projectId: string;
  script: ScriptContent;
  composer: ComposerConfig;
  gates: GateFinding[];
  canWrite: boolean;
  busy: boolean;
  canRender: boolean;
  voice: string;
  eleven: ElevenConfig | undefined;
  voiceApproval: { chars: number } | null | undefined;
  voicesAvailable: VoiceChoice[] | null;
  voiceError: string | null;
  estimate: { total: number; uncached: number; cachedBeats: string[] } | null;
  previewBeat: string | null;
  screenStyles: { id: string; name: string; screens: number }[];
}) {
  const beats = beatsOf(p.script);
  const blocks = p.gates.filter((g) => g.level === "block");
  const warns = p.gates.filter((g) => g.level === "warn");
  const approved = !!p.composer.approvedAt;
  const json = JSON.stringify({ ...p.composer, approvedAt: undefined, approvedBy: undefined }, null, 1);
  const needsBudget = p.voice === "elevenlabs" && (p.estimate?.uncached ?? 0) > (p.voiceApproval?.chars ?? 0);
  return (
    <div id="composer" className="space-y-4">
      <Card
        title="Storyboard (Visual Composer)"
        right={
          <span className="flex gap-1">
            <Badge>{p.composer.origin === "director" ? `planned by ${p.composer.model ?? "Claude"}` : p.composer.origin}</Badge>
            <Badge tone={approved ? "good" : "warn"}>{approved ? "approved" : "not approved"}</Badge>
          </span>
        }
      >
        <p className="muted mb-3 text-sm">
          Each scene is the picture over one line of narration. Use a real screenshot only for claims about the real product; schematic visuals
          carry a visible label. Every number on screen must be in the script&apos;s evidence. Edits clear the approval.
        </p>
        <section aria-label="Quality gates" className="mb-4 rounded-lg border border-[var(--line)] p-3" data-gates={blocks.length ? "blocked" : "clear"}>
          <h3 className="mb-1 text-sm font-semibold">Quality gates</h3>
          {p.gates.length === 0 ? (
            <p className="text-sm">All checks pass: headlines fit, captions stay in their band, screens are legible, every number is in the evidence.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {[...blocks, ...warns].map((g, i) => (
                <li key={i}>
                  <Badge tone={g.level === "block" ? "bad" : "warn"}>{g.level === "block" ? "must fix" : "check"}</Badge>{" "}
                  <span className="muted text-xs">{g.scene ?? "storyboard"} · {g.check.replace("_", " ")}</span> {g.message}
                </li>
              ))}
            </ul>
          )}
          <p className="muted mt-2 text-xs">Passing the gates does not make a video publishable: review the stills, the voice and the claims yourself.</p>
        </section>

        {p.canWrite && (
          <div className="mb-4 flex flex-wrap gap-2">
            <form action={directStoryboardAction}>
              <input type="hidden" name="projectId" value={p.projectId} />
              <button className="btn" type="submit" disabled={p.busy}>
                Propose with Claude (creative director)
              </button>
            </form>
            <form action={approveStoryboardAction}>
              <input type="hidden" name="projectId" value={p.projectId} />
              <button className="btn" type="submit" disabled={approved || blocks.length > 0 || p.busy}>
                Approve storyboard
              </button>
            </form>
            <form action={renderComposerAction}>
              <input type="hidden" name="projectId" value={p.projectId} />
              <input type="hidden" name="mode" value="preview" />
              <button className="btn" type="submit" disabled={p.busy || blocks.length > 0 || !p.canRender || needsBudget}>
                Render preview
              </button>
            </form>
            <form action={renderComposerAction}>
              <input type="hidden" name="projectId" value={p.projectId} />
              <input type="hidden" name="mode" value="final" />
              <button className="btn btn-primary" type="submit" disabled={!approved || p.busy || !p.canRender || needsBudget}>
                Render final
              </button>
            </form>
          </div>
        )}

        <div className="mb-4 text-sm" data-screens={p.composer.screens.length}>
          <p className="mb-1">
            <b>Real screens available to this storyboard:</b> {p.composer.screens.length}{" "}
            {p.composer.screens.length > 0 && <span className="muted text-xs">({p.composer.screens.map((s, i) => `#${i} ${s.width}x${s.height}`).join(", ")})</span>}
          </p>
          {p.canWrite && p.screenStyles.length > 0 && (
            <form action={useStyleScreensAction} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="projectId" value={p.projectId} />
              <label className="text-xs">
                Use screenshots from saved style
                <select name="styleId" className="field mt-1">
                  {p.screenStyles.map((s) => (
                    <option key={s.id} value={s.id}>{`${s.name} (${s.screens} screens)`}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                Body text height in the image (px)
                <input name="textPx" type="number" min={4} max={200} defaultValue={39} className="field mt-1 w-24" />
              </label>
              <button className="btn" type="submit">Use these screens</button>
            </form>
          )}
        </div>

        <form action={saveStoryboardAction} className="space-y-3">
          <input type="hidden" name="projectId" value={p.projectId} />
          <ol className="space-y-3">
            {p.composer.scenes.map((sc, i) => {
              const beat = beats.find((b) => b.id === sc.beat);
              const k = (n: string) => `s${i}_${n}`;
              const mine = p.gates.filter((g) => g.scene === sc.id);
              return (
                <li key={sc.id} data-scene={sc.id} className="rounded-xl border border-[var(--line)] p-3">
                  <div className="mb-2 flex flex-wrap items-baseline gap-2">
                    <Badge>{sc.id}</Badge>
                    <b className="text-sm">{SCENE_LABEL[sc.type]}</b>
                    {sc.disclosure !== "none" && <Badge tone={sc.disclosure === "real" ? "good" : "warn"}>{sc.disclosure}</Badge>}
                    {mine.some((g) => g.level === "block") && <Badge tone="bad">must fix</Badge>}
                  </div>
                  <p className="mb-2 text-sm">
                    <span className="muted text-xs">Narration ({sc.beat}): </span>
                    {beat?.voice ?? <span className="c-bad">no such line</span>}
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="text-xs">
                      Scene type
                      <select name={k("type")} defaultValue={sc.type} className="field mt-1" disabled={!p.canWrite}>
                        {SCENE_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {SCENE_LABEL[t]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="text-xs">
                      Plays over line
                      <select name={k("beat")} defaultValue={sc.beat} className="field mt-1" disabled={!p.canWrite}>
                        {beats.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.id}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="text-xs sm:col-span-2">
                      Main on-screen message (*word* = emphasis)
                      <input name={k("message")} defaultValue={sc.message} maxLength={64} className="field mt-1" disabled={!p.canWrite} />
                    </label>
                    <label className="text-xs">
                      Transition in
                      <select name={k("transition")} defaultValue={sc.transition} className="field mt-1" disabled={!p.canWrite}>
                        {["fade", "cut", "push", "wipe"].map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </select>
                    </label>
                    <label className="text-xs">
                      Motion
                      <select name={k("motion")} defaultValue={sc.motion} className="field mt-1" disabled={!p.canWrite}>
                        {["rise", "slide", "scale", "none"].map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </select>
                    </label>
                    <label className="text-xs">
                      Share of the line&apos;s time
                      <input name={k("weight")} type="number" step="0.1" min="0.2" max="5" defaultValue={sc.weight} className="field mt-1" disabled={!p.canWrite} />
                    </label>
                    <label className="text-xs">
                      Evidence (e1, e2)
                      <input name={k("evidence")} defaultValue={sc.evidence.join(", ")} className="field mt-1" disabled={!p.canWrite} />
                    </label>
                    <label className="text-xs">
                      Label shown on screen
                      <select name={k("disclosure")} defaultValue={sc.disclosure} className="field mt-1" disabled={!p.canWrite}>
                        <option value="none">none</option>
                        <option value="real">real screen</option>
                        <option value="illustrative">illustration of real data</option>
                        <option value="conceptual">concept</option>
                      </select>
                    </label>
                    <label className="text-xs">
                      Label text
                      <input name={k("disclosureText")} defaultValue={sc.disclosureText} maxLength={60} className="field mt-1" disabled={!p.canWrite} />
                    </label>
                    <label className="text-xs sm:col-span-2">
                      Visual concept (plan)
                      <input name={k("concept")} defaultValue={sc.concept} maxLength={240} className="field mt-1" disabled={!p.canWrite} />
                    </label>
                    <label className="text-xs sm:col-span-2">
                      Camera / framing (plan)
                      <input name={k("camera")} defaultValue={sc.camera} maxLength={120} className="field mt-1" disabled={!p.canWrite} />
                    </label>
                    <label className="text-xs sm:col-span-2">
                      Visual settings (lines, counts, screen crop and focus; JSON)
                      <textarea name={k("params")} defaultValue={JSON.stringify(sc.params)} rows={2} className="field mt-1 font-mono text-xs" disabled={!p.canWrite} />
                    </label>
                  </div>
                  {mine.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-xs">
                      {mine.map((g, j) => (
                        <li key={j} className={g.level === "block" ? "c-bad" : "c-warn"}>
                          {g.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-xs">
              Pause between lines (s)
              <input name="beatGap" type="number" step="0.05" min="0" max="1.2" defaultValue={p.composer.beatGap} className="field mt-1" disabled={!p.canWrite} />
            </label>
            <label className="text-xs">
              Music bed
              <select name="music" defaultValue={p.composer.music} className="field mt-1" disabled={!p.canWrite}>
                <option value="soft_pad">soft pad (original, ducked)</option>
                <option value="none">none</option>
              </select>
            </label>
          </div>
          <details>
            <summary className="cursor-pointer text-xs">Advanced: edit the whole storyboard as JSON (add, remove or reorder scenes)</summary>
            <input type="hidden" name="jsonOriginal" value={json} />
            <textarea name="json" defaultValue={json} rows={14} className="field mt-2 font-mono text-xs" disabled={!p.canWrite} />
          </details>
          {p.canWrite && (
            <button className="btn" type="submit">
              Save storyboard
            </button>
          )}
        </form>
      </Card>

      <VoiceStudio {...p} beats={beats} />
    </div>
  );
}

/** Voice Studio: ElevenLabs voice choice, cost estimate and approval, line previews. Visual Composer and SaaS Demo. */
export function VoiceStudio(p: {
  projectId: string;
  canWrite: boolean;
  voice: string;
  eleven: ElevenConfig | undefined;
  voiceApproval: { chars: number } | null | undefined;
  voicesAvailable: VoiceChoice[] | null;
  voiceError: string | null;
  estimate: { total: number; uncached: number; cachedBeats: string[] } | null;
  beats: { id: string; voice: string }[];
  renderButton?: boolean;
  busy?: boolean;
}) {
  const beats = p.beats;
  return (
    <Card title="Voice Studio" right={<Badge>{p.voice === "elevenlabs" ? `ElevenLabs · ${p.eleven?.voiceName || p.eleven?.voiceId || "no voice chosen"}` : p.voice}</Badge>}>
      {p.voiceError && <p className="mb-2 text-sm c-bad">{p.voiceError}</p>}
      {p.voicesAvailable === null ? (
        <p className="muted text-sm">ElevenLabs is not configured on this server (ELEVENLABS_API_KEY). The offline voice or captions-only stay available.</p>
      ) : (
        p.canWrite && (
          <form action={setVoiceAction} className="mb-4 grid gap-2 text-sm sm:grid-cols-2">
            <input type="hidden" name="projectId" value={p.projectId} />
            <label className="text-xs sm:col-span-2">
              Voice
              <select name="voiceId" className="field mt-1" defaultValue={p.eleven ? `${p.eleven.voiceId}|${p.eleven.voiceName}` : undefined}>
                {p.voicesAvailable.map((v) => (
                  <option key={v.id} value={`${v.id}|${v.name}`}>
                    {v.name} {v.labels.accent ? `· ${v.labels.accent}` : ""} {v.labels.gender ? `· ${v.labels.gender}` : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs">
              Model
              <select name="modelId" className="field mt-1" defaultValue={p.eleven?.modelId ?? "eleven_multilingual_v2"}>
                <option value="eleven_multilingual_v2">Multilingual v2 (English, Greek; best quality)</option>
                <option value="eleven_turbo_v2_5">Turbo v2.5 (faster, cheaper)</option>
                <option value="eleven_flash_v2_5">Flash v2.5 (fastest)</option>
              </select>
            </label>
            <label className="text-xs">
              Voice type
              <select name="kind" className="field mt-1" defaultValue={p.eleven?.kind ?? "premade"}>
                <option value="premade">Stock voice</option>
                <option value="cloned">My cloned voice (consent required)</option>
              </select>
            </label>
            <label className="text-xs">
              Speed
              <input name="speed" type="number" step="0.05" min="0.7" max="1.2" defaultValue={p.eleven?.settings.speed ?? 1} className="field mt-1" />
            </label>
            <label className="text-xs">
              Stability (lower = more expressive)
              <input name="stability" type="number" step="0.05" min="0" max="1" defaultValue={p.eleven?.settings.stability ?? 0.5} className="field mt-1" />
            </label>
            <label className="text-xs">
              Style
              <input name="style" type="number" step="0.05" min="0" max="1" defaultValue={p.eleven?.settings.style ?? 0.2} className="field mt-1" />
            </label>
            <label className="text-xs">
              Consent reference (cloned voices)
              <input name="consentRef" defaultValue={p.eleven?.consentRef ?? ""} className="field mt-1" />
            </label>
            <label className="text-xs sm:col-span-2">
              Pronunciation (one per line: written = spoken)
              <textarea
                name="pronunciations"
                rows={2}
                className="field mt-1 font-mono text-xs"
                defaultValue={(p.eleven?.pronunciations ?? []).map((x) => `${x.write} = ${x.say}`).join("\n")}
              />
            </label>
            <button className="btn sm:col-span-2" type="submit">
              Use this voice
            </button>
          </form>
        )
      )}

      {p.voice === "elevenlabs" && p.eleven && (
        <div className="space-y-3 text-sm">
          <p>
            Cost estimate for a full render: <b>{p.estimate?.uncached ?? "?"}</b> new characters of {p.estimate?.total ?? "?"} (lines already voiced
            are cached and free). Approved for the next render: <b>{p.voiceApproval?.chars ?? 0}</b>.
          </p>
          {p.canWrite && (
            <form action={approveVoiceBudgetAction} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="projectId" value={p.projectId} />
              <label className="text-xs">
                Approve characters
                <input name="chars" type="number" min={0} defaultValue={p.estimate?.uncached ?? 0} className="field mt-1 w-32" />
              </label>
              <button className="btn" type="submit">
                Approve voice cost
              </button>
            </form>
          )}
          <ul className="space-y-2">
            {beats.map((b) => {
              const cached = p.estimate?.cachedBeats.includes(b.id);
              return (
                <li key={b.id} className="flex flex-wrap items-center gap-2">
                  <Badge>{b.id}</Badge>
                  <span className="min-w-0 flex-1">{b.voice}</span>
                  {cached ? (
                    <audio controls preload="none" src={`/api/factory/voice-preview/${p.projectId}/${b.id}`} className="h-8" data-preview={b.id} />
                  ) : (
                    p.canWrite && (
                      <form action={previewVoiceAction}>
                        <input type="hidden" name="projectId" value={p.projectId} />
                        <input type="hidden" name="beatId" value={b.id} />
                        <button className="btn text-xs" type="submit">
                          Preview ({[...b.voice].length} characters, paid)
                        </button>
                      </form>
                    )
                  )}
                </li>
              );
            })}
          </ul>
          {p.renderButton && p.canWrite && (
            <form action={renderComposerAction}>
              <input type="hidden" name="projectId" value={p.projectId} />
              <input type="hidden" name="mode" value="final" />
              <button className="btn btn-primary" type="submit" disabled={p.busy || (p.estimate?.uncached ?? 0) > (p.voiceApproval?.chars ?? 0)}>
                Render with this voice
              </button>
            </form>
          )}
          <p className="muted text-xs">
            Nothing is generated without a click: a preview spends exactly the characters on its button; a render spends at most the approved
            characters and fails with the exact count if it needs more. Windows TTS is never used in place of ElevenLabs.
          </p>
        </div>
      )}
    </Card>
  );
}
