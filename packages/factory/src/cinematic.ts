import { z } from "zod";
import { DomainError } from "@aaf/core";
import { beatsOf, type ScriptContent } from "./script";

/**
 * Cinematic 3D Explainer: the configuration of the `three_cinematic` renderer.
 *
 * Everything a person (or a model drafting a storyboard) can change is DATA validated here: which reviewed scene
 * template, one camera move and subject per shot, a lens, a lighting preset, a depth-of-field strength, music and a
 * render quality. No field carries code. The page that draws the film is fixed source in this package
 * (render/cinematic-page.ts); a new scene template becomes available only by adding reviewed code there and its id to
 * SCENES (see docs/cinematic-3d.md, "Adding a scene template").
 *
 * Techniques (re-implemented, not copied, from the reviewed 3D Animator skill): every frame is a pure function of t;
 * quality comes from n sub-frames accumulated in a float buffer (shutter -> motion blur, lens disc -> depth of field,
 * light jitter -> soft shadows, sub-pixel jitter -> anti-aliasing); one lens per film; one eased Bezier per camera move.
 */

/** Reviewed scene templates. Only ids listed here can be rendered. */
export const SCENES = {
  workflow_desk: {
    name: "Workflow desk",
    description:
      "A desk at golden hour: requests land in an inbox, an AI core reads one, checks it against business context, a person approves it, and it lands on the done board.",
    subjects: ["overview", "requests", "analysis", "context", "approval", "done"],
  },
} as const;
export type SceneId = keyof typeof SCENES;
export const SCENE_IDS = Object.keys(SCENES) as [SceneId, ...SceneId[]];

export const SUBJECTS = ["overview", "requests", "analysis", "context", "approval", "done"] as const;
export type Subject = (typeof SUBJECTS)[number];
/** the story stations in order (overview is not a station) */
export const STATIONS = ["requests", "analysis", "context", "approval", "done"] as const;
export type Station = (typeof STATIONS)[number];

export const CAMERA_MOVES = ["push_in", "orbit", "crane_up", "dolly", "top_down", "hero_low"] as const;
export const CAMERA_LABEL: Record<(typeof CAMERA_MOVES)[number], string> = {
  push_in: "Slow push in",
  orbit: "Orbit",
  crane_up: "Crane up",
  dolly: "Lateral dolly",
  top_down: "Top down",
  hero_low: "Low hero push",
};
export const LIGHTING = ["golden_hour", "night_office", "studio_soft"] as const;
export const LIGHTING_LABEL: Record<(typeof LIGHTING)[number], string> = {
  golden_hour: "Golden hour through blinds",
  night_office: "Night office, practical lights",
  studio_soft: "Soft studio key",
};
/** 35 mm-equivalent focal length on the frame's short side; one lens for the whole film */
export const LENSES = [24, 35, 50] as const;
export const DOF = ["subtle", "cinematic", "dreamy"] as const;
/** lens-disc radius in metres per depth-of-field setting (scene units are metres) */
export const DOF_APERTURE: Record<(typeof DOF)[number], number> = { subtle: 0.0025, cinematic: 0.005, dreamy: 0.009 };

/**
 * Render quality. `samples` = sub-frames per output frame; `scale` = render resolution relative to the delivery size
 * (a preview renders at half size and is scaled up); `crf` = x264 quality of the delivery file. Measured on the
 * Windows render worker (AMD Radeon iGPU, D3D11): see docs/cinematic-3d.md for the numbers these defaults came from.
 */
export const QUALITY = {
  stills: { label: "Stills", samples: 16, scale: 1, crf: 18, holdSec: 1.5 },
  preview: { label: "Fast preview", samples: 4, scale: 0.5, crf: 23, holdSec: 0 },
  final: { label: "Final cinematic", samples: 32, scale: 1, crf: 19, holdSec: 0 },
} as const;
export type Quality = keyof typeof QUALITY;
export const QUALITIES = Object.keys(QUALITY) as [Quality, ...Quality[]];
export const SAMPLE_LIMITS: Record<Quality, [number, number]> = { stills: [4, 64], preview: [1, 8], final: [8, 64] };

export const Shot = z.object({
  /** the script beat this shot covers (shots and beats are 1:1, in script order) */
  beatId: z.string().regex(/^[a-z0-9_-]{1,32}$/),
  subject: z.enum(SUBJECTS),
  camera: z.enum(CAMERA_MOVES),
});
export type Shot = z.infer<typeof Shot>;

export const DirectionApproval = z.object({
  renderId: z.uuid(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  by: z.string().max(80),
  at: z.string().max(40),
});

export const CinematicConfig = z.object({
  scene: z.enum(SCENE_IDS),
  /** quality of the NEXT render; each render row keeps the quality it was made with */
  quality: z.enum(QUALITIES),
  /** sub-frames override within SAMPLE_LIMITS[quality]; null = the preset */
  samples: z.number().int().min(1).max(64).nullable(),
  lens: z.union([z.literal(24), z.literal(35), z.literal(50)]),
  lighting: z.enum(LIGHTING),
  dof: z.enum(DOF),
  /** second accent (the first is the style's accent) */
  accent2: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  music: z.enum(["none", "soft_pad", "pulse_bed"]),
  musicDb: z.number().min(-32).max(-10),
  /** one sound effect per visible action, generated in code (no samples, no licence needed) */
  sfx: z.boolean(),
  /** labels drawn on the three business-context tiles */
  contextLabels: z.tuple([z.string().trim().min(1).max(14), z.string().trim().min(1).max(14), z.string().trim().min(1).max(14)]),
  /** line on the approval console after the press */
  approverLabel: z.string().trim().min(1).max(28),
  /** timestamps (seconds) for a stills render; empty = the middle of every shot */
  stillTimes: z.array(z.number().min(0).max(120)).max(8),
  /** empty = one default shot per beat */
  shots: z.array(Shot).max(10),
  /** the preview whose visual direction a person approved; a final render needs it */
  direction: DirectionApproval.nullable(),
});
export type CinematicConfig = z.infer<typeof CinematicConfig>;

export const DEFAULT_CINEMATIC: CinematicConfig = {
  scene: "workflow_desk",
  quality: "preview",
  samples: null,
  lens: 35,
  lighting: "golden_hour",
  dof: "cinematic",
  accent2: "#ffb066",
  music: "soft_pad",
  musicDb: -21,
  sfx: true,
  contextLabels: ["POLICY", "HISTORY", "ACCOUNT"],
  approverLabel: "Approved by a person",
  stillTimes: [],
  shots: [],
  direction: null,
};

export const samplesFor = (c: Pick<CinematicConfig, "quality" | "samples">) => {
  const [lo, hi] = SAMPLE_LIMITS[c.quality];
  return Math.min(hi, Math.max(lo, c.samples ?? QUALITY[c.quality].samples));
};

/** Default storyboard: hook = overview, then one station per scene in story order, CTA on the done board. */
export function defaultShots(script: ScriptContent): Shot[] {
  const beats = beatsOf(script);
  const middle = beats.slice(1, -1);
  const moves: Shot["camera"][] = ["dolly", "push_in", "orbit", "hero_low", "crane_up"];
  return beats.map((b, i) => {
    if (i === 0) return { beatId: b.id, subject: "requests" as const, camera: "push_in" as const };
    if (i === beats.length - 1) return { beatId: b.id, subject: "done" as const, camera: "push_in" as const };
    // spread analysis, context and approval over the middle beats, in story order (done is the CTA's)
    const station = (["analysis", "context", "approval"] as const)[Math.min(2, Math.floor(((i - 1) * 3) / middle.length))]!;
    return { beatId: b.id, subject: station, camera: moves[(i - 1) % moves.length]! };
  });
}

/** The shots this render uses: the saved storyboard when it still matches the script's beats, else the default. */
export function shotsFor(script: ScriptContent, c: CinematicConfig): Shot[] {
  const ids = beatsOf(script).map((b) => b.id);
  const saved = c.shots;
  if (saved.length === ids.length && saved.every((s, i) => s.beatId === ids[i])) return saved;
  const def = defaultShots(script);
  // keep what was chosen for beats that still exist
  return def.map((d) => saved.find((s) => s.beatId === d.beatId) ?? d);
}

/** Validates a config against the script and the limits; throws a clear invalid_input. */
export function checkCinematic(script: ScriptContent, raw: unknown): CinematicConfig {
  const r = CinematicConfig.safeParse(raw);
  if (!r.success)
    throw new DomainError(
      "invalid_input",
      `Cinematic settings are invalid: ${r.error.issues[0]?.path.join(".")} ${r.error.issues[0]?.message}`,
    );
  const c = r.data;
  if (!SCENES[c.scene]) throw new DomainError("invalid_input", "Unknown scene template");
  const ids = new Set(beatsOf(script).map((b) => b.id));
  for (const s of c.shots) if (!ids.has(s.beatId)) throw new DomainError("invalid_input", `Shot for unknown scene ${s.beatId}`);
  if (c.samples !== null) {
    const [lo, hi] = SAMPLE_LIMITS[c.quality];
    if (c.samples < lo || c.samples > hi) throw new DomainError("invalid_input", `${QUALITY[c.quality].label} uses ${lo}-${hi} sub-frames`);
  }
  return c;
}

export interface TimedShot extends Shot {
  index: number;
  start: number;
  end: number;
}
/** A story event: the moment a station's action begins, and how long it plays. */
export interface StoryEvent {
  station: Station;
  at: number;
  dur: number;
}
export type SfxKind = "drop" | "whoosh" | "scan" | "tick" | "stamp" | "chime" | "pop";
export interface SfxCue {
  kind: SfxKind;
  at: number;
  why: string;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Deterministic story timeline from timed shots. Each station's action starts with the first shot that shows it;
 * stations the storyboard never shows still happen (evenly placed before the next shown one) so the story always
 * completes. The page and the sound design both read THIS timeline, so picture and sound cannot drift apart.
 */
export function storyTimeline(shots: TimedShot[], total: number): { events: StoryEvent[]; sfx: SfxCue[] } {
  const firstAt = new Map<Station, number>();
  for (const s of shots) if (s.subject !== "overview" && !firstAt.has(s.subject)) firstAt.set(s.subject, s.start + 0.15);
  const at: number[] = [];
  let prev = -1;
  for (let i = 0; i < STATIONS.length; i++) {
    const st = STATIONS[i]!;
    let t = firstAt.get(st);
    // shown stations must keep story order; one shown out of order counts from where the story is
    if (t !== undefined && t <= prev) t = undefined;
    if (t === undefined) {
      // next shown station after this one
      let nextT = total - 0.8;
      let gap = 1;
      for (let j = i + 1; j < STATIONS.length; j++) {
        const n = firstAt.get(STATIONS[j]!);
        if (n !== undefined && n > prev) {
          nextT = n;
          break;
        }
        gap++;
      }
      const base = i === 0 ? 0.1 : Math.max(prev, 0);
      t = base + (nextT - base) / (gap + 1);
    }
    at.push(r3(Math.max(i === 0 ? 0 : prev + 0.4, t)));
    prev = at[i]!;
  }
  // the requests station plays from the very first frame (the hook must move in frame 1)
  at[0] = 0;
  const events: StoryEvent[] = STATIONS.map((station, i) => ({
    station,
    at: at[i]!,
    dur: r3(Math.max(0.6, Math.min(i + 1 < at.length ? at[i + 1]! - at[i]! : total - at[i]!, 3.2))),
  }));
  const sfx: SfxCue[] = [];
  const ev = (s: Station) => events.find((e) => e.station === s)!;
  // requests: seven cards land one by one
  for (let k = 0; k < CARD_COUNT; k++) sfx.push({ kind: "drop", at: r3(CARD_T0 + CARD_STEP * k), why: `request card ${k + 1} lands` });
  const a = ev("analysis");
  sfx.push({ kind: "pop", at: a.at, why: "AI core wakes" }, { kind: "scan", at: r3(a.at + 0.35), why: "scan beam" });
  for (let k = 0; k < 3; k++) sfx.push({ kind: "tick", at: r3(a.at + 0.9 + k * 0.22), why: `field ${k + 1} read` });
  const c = ev("context");
  sfx.push({ kind: "whoosh", at: r3(c.at - 0.05), why: "card glides to context" });
  for (let k = 0; k < 3; k++) sfx.push({ kind: "tick", at: r3(c.at + 0.55 + k * 0.25), why: `context tile ${k + 1} matches` });
  const p = ev("approval");
  sfx.push(
    { kind: "whoosh", at: r3(p.at - 0.05), why: "card glides to approval" },
    { kind: "stamp", at: r3(p.at + 0.7), why: "person presses approve" },
  );
  const d = ev("done");
  sfx.push(
    { kind: "whoosh", at: r3(d.at - 0.05), why: "card flies to the done board" },
    { kind: "chime", at: r3(d.at + 0.55), why: "workflow complete" },
  );
  // a camera whoosh on each cut that moves fast (orbit, dolly) - air band, audible on phones
  for (const s of shots.slice(1))
    if (s.camera === "orbit" || s.camera === "dolly")
      sfx.push({ kind: "whoosh", at: r3(Math.max(0, s.start - 0.12)), why: `camera ${s.camera}` });
  return { events, sfx: sfx.filter((x) => x.at < total - 0.2).sort((x, y) => x.at - y.at) };
}
/** request cards in the inbox (decor + hero); the page uses the same constants */
export const CARD_COUNT = 7;
export const CARD_T0 = 0.05;
export const CARD_STEP = 0.2;

/** Frame times of a stills render: chosen times, else the middle of each shot. */
export function stillTimesFor(shots: TimedShot[], c: CinematicConfig, total: number): number[] {
  const t = c.stillTimes.length ? c.stillTimes : shots.map((s) => (s.start + s.end) / 2);
  return [...new Set(t.map((x) => r3(Math.min(total - 0.05, Math.max(0, x)))))].slice(0, 8);
}

/**
 * Time estimate shown before a render, from speeds measured on the Windows worker (seconds per output frame at the
 * delivery size). Labelled an estimate everywhere it is shown.
 */
export const MEASURED_SEC_PER_FRAME = { perSample: 0.0185, fixed: 0.105 };
export function estimateRenderSeconds(seconds: number, c: Pick<CinematicConfig, "quality" | "samples">, frames?: number) {
  const q = QUALITY[c.quality];
  const n = samplesFor(c);
  const f = frames ?? Math.round(seconds * 30);
  return Math.round(f * (MEASURED_SEC_PER_FRAME.fixed + MEASURED_SEC_PER_FRAME.perSample * n * q.scale * q.scale) + 20);
}
