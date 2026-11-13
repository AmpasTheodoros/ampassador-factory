import {
  SCENES,
  CAMERA_MOVES,
  CAMERA_LABEL,
  LIGHTING,
  LIGHTING_LABEL,
  LENSES,
  DOF,
  QUALITY,
  SUBJECTS,
  DEFAULT_CINEMATIC,
  shotsFor,
  samplesFor,
  estimateRenderSeconds,
  beatsOf,
  type CinematicConfig,
  type Quality,
  type ScriptContent,
  type Storyboard,
} from "@aaf/factory";
import { Badge, Card } from "@/components/ui";
import { approveDirectionAction, cinematicSettingsAction, reviseShotAction } from "@/lib/factory-actions";

const SUBJECT_LABEL: Record<(typeof SUBJECTS)[number], string> = {
  overview: "Whole desk",
  requests: "Incoming requests",
  analysis: "AI reads the request",
  context: "Business context check",
  approval: "Human approval",
  done: "Completed workflow",
};
const mins = (s: number) => (s < 90 ? `about ${Math.round(s)} s` : `about ${Math.round(s / 60)} min`);

export interface ShownRender {
  id: string;
  status: string;
  quality: Quality | null;
  sha256: string | null;
}

/**
 * The Cinematic 3D part of the Production Studio. Every control posts plain values; the server validates them against
 * the schema and the script (packages/factory/src/cinematic.ts). Nothing here can choose a scene that is not reviewed
 * code, or change the style of the project.
 */
export function CinematicPanel({
  projectId,
  script,
  c: raw,
  storyboard,
  shown,
  canWrite,
  busy,
  canRender,
}: {
  projectId: string;
  script: ScriptContent;
  c: CinematicConfig | undefined;
  storyboard: Storyboard | undefined;
  shown: ShownRender | undefined;
  canWrite: boolean;
  busy: boolean;
  canRender: boolean;
}) {
  const c = { ...DEFAULT_CINEMATIC, ...raw };
  const shots = shotsFor(script, c);
  const beats = beatsOf(script);
  const seconds = storyboard?.total ?? 20;
  const est = (q: Quality) =>
    estimateRenderSeconds(
      q === "stills" ? (c.stillTimes.length || shots.length) * QUALITY.stills.holdSec : seconds,
      { quality: q, samples: q === c.quality ? c.samples : null },
      q === "stills" ? c.stillTimes.length || shots.length : undefined,
    );
  const directionOk = !!c.direction;
  const canApproveDirection =
    canWrite && shown?.status === "succeeded" && shown.quality !== null && shown.quality !== "final" && c.direction?.renderId !== shown.id;
  const timing = storyboard?.scenes ?? [];
  return (
    <Card
      title="Cinematic 3D"
      right={<Badge tone={directionOk ? "good" : "warn"}>{directionOk ? "direction approved" : "direction not approved yet"}</Badge>}
    >
      <div className="space-y-3 text-sm" data-cinematic-panel>
        <p className="muted text-xs">
          Scene: <b>{SCENES[c.scene].name}</b>. {SCENES[c.scene].description} Stills and the fast preview are for review; only a final
          cinematic render can be approved for publishing. Times are estimates from speeds measured on the Windows render worker.
        </p>
        {c.direction && (
          <p className="text-xs" data-direction={c.direction.renderId}>
            Visual direction approved on {c.direction.at.slice(0, 16).replace("T", " ")} UTC from file {c.direction.sha256.slice(0, 12)}.
            Changing the scene, lens, lighting, depth of field or second accent withdraws it.
          </p>
        )}
        {canApproveDirection && (
          <form action={approveDirectionAction}>
            <input type="hidden" name="projectId" value={projectId} />
            <input type="hidden" name="renderId" value={shown!.id} />
            <button className="btn btn-primary" type="submit" data-approve-direction>
              Approve this visual direction
            </button>
            <span className="muted ml-2 text-xs">Unlocks the final cinematic render. It approves the look, not a file for publishing.</span>
          </form>
        )}
        {canWrite && (
          <form action={cinematicSettingsAction} className="space-y-3">
            <input type="hidden" name="projectId" value={projectId} />
            <fieldset className="space-y-1">
              <legend className="text-xs font-semibold">Storyboard (one shot per script beat)</legend>
              <table className="w-full text-xs">
                <thead>
                  <tr className="muted text-left">
                    <th className="pr-2">Time</th>
                    <th className="pr-2">Beat</th>
                    <th className="pr-2">What we see</th>
                    <th>Camera move</th>
                  </tr>
                </thead>
                <tbody>
                  {shots.map((s, i) => {
                    const sc = timing.find((x) => x.id === s.beatId);
                    return (
                      <tr key={s.beatId} data-shot={s.beatId}>
                        <td className="pr-2 font-mono">{sc ? `${sc.start.toFixed(1)}-${sc.end.toFixed(1)}s` : "-"}</td>
                        <td className="pr-2" title={beats[i]?.voice}>
                          {s.beatId}: {beats[i]?.onScreen}
                        </td>
                        <td className="pr-2">
                          <select
                            name={`shot_${s.beatId}_subject`}
                            className="field"
                            defaultValue={s.subject}
                            aria-label={`Subject of ${s.beatId}`}
                          >
                            {SUBJECTS.map((x) => (
                              <option key={x} value={x}>
                                {SUBJECT_LABEL[x]}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <select
                            name={`shot_${s.beatId}_camera`}
                            className="field"
                            defaultValue={s.camera}
                            aria-label={`Camera of ${s.beatId}`}
                          >
                            {CAMERA_MOVES.map((x) => (
                              <option key={x} value={x}>
                                {CAMERA_LABEL[x]}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </fieldset>
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="text-xs">
                Lens (whole film)
                <select name="lens" className="field" defaultValue={String(c.lens)}>
                  {LENSES.map((l) => (
                    <option key={l} value={l}>{`${l} mm`}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                Lighting
                <select name="lighting" className="field" defaultValue={c.lighting}>
                  {LIGHTING.map((l) => (
                    <option key={l} value={l}>
                      {LIGHTING_LABEL[l]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                Depth of field
                <select name="dof" className="field" defaultValue={c.dof}>
                  {DOF.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                Music bed (generated, no licence needed)
                <select name="music" className="field" defaultValue={c.music}>
                  <option value="soft_pad">Soft pad</option>
                  <option value="pulse_bed">Pulse</option>
                  <option value="none">None</option>
                </select>
              </label>
              <label className="text-xs">
                Music level (dB)
                <input name="musicDb" type="number" min={-32} max={-10} step={1} className="field" defaultValue={c.musicDb} />
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input type="hidden" name="sfxPresent" value="1" />
                <input type="checkbox" name="sfx" value="1" defaultChecked={c.sfx} /> Sound effect per action
              </label>
              <label className="text-xs">
                Second accent
                <input name="accent2" type="color" className="field h-9" defaultValue={c.accent2} />
              </label>
              <label className="text-xs sm:col-span-2">
                Approval line on the console
                <input name="approverLabel" className="field" maxLength={28} defaultValue={c.approverLabel} />
              </label>
              {[0, 1, 2].map((i) => (
                <label key={i} className="text-xs">
                  Context tile {i + 1}
                  <input name={`ctx${i}`} className="field" maxLength={14} defaultValue={c.contextLabels[i]} />
                </label>
              ))}
              <label className="text-xs sm:col-span-3">
                Still timestamps in seconds (comma separated, up to 8; empty = the middle of each shot)
                <input name="stillTimes" className="field" defaultValue={c.stillTimes.join(", ")} placeholder="1.5, 4.2, 9" />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <button className="btn" type="submit">
                Save storyboard
              </button>
              <button className="btn" type="submit" name="render" value="stills" disabled={busy}>
                Render stills ({mins(est("stills"))})
              </button>
              <button className="btn" type="submit" name="render" value="preview" disabled={busy}>
                Fast preview ({mins(est("preview"))})
              </button>
              <button
                className="btn btn-primary"
                type="submit"
                name="render"
                value="final"
                disabled={busy || !directionOk}
                title={directionOk ? undefined : "Approve the visual direction of a preview first"}
                data-render-final
              >
                Final cinematic ({mins(est("final"))}, {samplesFor({ quality: "final", samples: null })} sub-frames)
              </button>
            </div>
            {!canRender && (
              <p className="c-warn text-xs">No online worker reports Cinematic 3D right now: a render will wait in the queue.</p>
            )}
          </form>
        )}
        {canWrite && (
          <details>
            <summary className="cursor-pointer text-xs underline">Revise one shot and render a new version</summary>
            <form action={reviseShotAction} className="mt-2 grid gap-2 sm:grid-cols-4">
              <input type="hidden" name="projectId" value={projectId} />
              <select name="beatId" className="field" aria-label="Shot">
                {shots.map((s) => (
                  <option key={s.beatId} value={s.beatId}>
                    {s.beatId}: {SUBJECT_LABEL[s.subject]}, {CAMERA_LABEL[s.camera]}
                  </option>
                ))}
              </select>
              <select name="subject" className="field" aria-label="New subject" defaultValue="">
                <option value="">keep subject</option>
                {SUBJECTS.map((x) => (
                  <option key={x} value={x}>
                    {SUBJECT_LABEL[x]}
                  </option>
                ))}
              </select>
              <select name="camera" className="field" aria-label="New camera move" defaultValue="">
                <option value="">keep camera</option>
                {CAMERA_MOVES.map((x) => (
                  <option key={x} value={x}>
                    {CAMERA_LABEL[x]}
                  </option>
                ))}
              </select>
              <select name="quality" className="field" aria-label="Quality" defaultValue={directionOk ? "final" : "preview"}>
                <option value="preview">Fast preview</option>
                <option value="final" disabled={!directionOk}>
                  Final cinematic
                </option>
              </select>
              <button className="btn sm:col-span-4" type="submit" disabled={busy}>
                Revise shot and render
              </button>
              <p className="muted text-xs sm:col-span-4">
                Keeps the script and its narration; the other shots stay as they are. Earlier versions and their approvals are kept.
              </p>
            </form>
          </details>
        )}
      </div>
    </Card>
  );
}
