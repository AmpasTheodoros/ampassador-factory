import { z } from "zod";
import { beatsOf, type ScriptContent } from "../script";

/**
 * Visual Composer: a storyboard of typed, editable scenes rendered by deterministic code (render/composer.ts).
 * The storyboard is planned before rendering (by a person, the deterministic proposer below, or the Claude creative
 * director in director.ts), checked by the quality gates in gates.ts, and must be approved before the final render.
 *
 * Honesty rules built into the model:
 *  - a scene that shows the real product uses a real screenshot (`screenshot`, disclosure "real");
 *  - reconstructed or schematic visuals (rows, compare, process) carry a visible disclosure label;
 *  - every number a scene shows must appear in the script's evidence (checked by the gates).
 */

/** The AAF video design system: one palette, one type scale, one motion vocabulary. Original, not copied. */
export const AAF_DESIGN = {
  ink: "#0c0f14",
  panel: "#151a22",
  line: "#262d3a",
  paper: "#f2eee6",
  muted: "#9aa3b2",
  signal: "#f4b740",
  kept: "#3ddc97",
  lost: "#ff5a4f",
  font: "Segoe UI",
  numeric: "Bahnschrift",
  /** canvas zones (9:16, 1080x1920): content never enters the caption band or the platform UI margins */
  zones: { top: 210, contentBottom: 1270, captionTop: 1330, captionBottom: 1500, sides: 72 },
} as const;

/** Usable text width of the content zone at 1080 px, and the average glyph width per type size (Segoe UI bold ~0.56 em). */
export const CONTENT_W = 1080 - 2 * AAF_DESIGN.zones.sides;
export const GLYPH = 0.56;
/** type sizes the page uses (px) and how many lines each slot may take before it would push into the caption band */
export const SLOTS = { headline: { size: 76, lines: 2 }, kinetic: { size: 100, lines: 2 }, end: { size: 96, lines: 3 }, caption: { size: 40, lines: 2 } };
export function linesNeeded(text: string, size: number, width = CONTENT_W): number {
  const perLine = Math.max(1, Math.floor(width / (size * GLYPH)));
  let lines = 1;
  let cur = 0;
  for (const w of text.replace(/\*/g, "").split(/\s+/).filter(Boolean)) {
    const add = (cur ? 1 : 0) + w.length;
    if (cur + add > perLine) {
      lines++;
      cur = w.length;
    } else cur += add;
  }
  return lines;
}


/** Shortens text word by word until it fits `maxLines` at `size` (ellipsis-free: whole words only). */
export function fitText(text: string, size: number, maxLines: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  while (words.length > 1 && linesNeeded(words.join(" "), size) > maxLines) words.pop();
  return words.join(" ").replace(/[,;:]$/, "");
}

export const SCENE_TYPES = ["kinetic", "rows", "stat", "screenshot", "compare", "process", "endcard"] as const;
export type SceneType = (typeof SCENE_TYPES)[number];
export const SCENE_LABEL: Record<SceneType, string> = {
  kinetic: "Kinetic typography",
  rows: "Animated rows (data)",
  stat: "Animated statistic",
  screenshot: "Real screenshot, cinematic framing",
  compare: "Before / after",
  process: "Process diagram",
  endcard: "End card / CTA",
};

const Crop = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.05).max(1), h: z.number().min(0.05).max(1) });

export const SceneParams = z.object({
  /** kinetic / endcard: lines of text; *word* marks the emphasised word */
  lines: z.array(z.string().trim().min(1).max(60)).max(4).optional(),
  /** kinetic: tone of each line (same length as lines) */
  tones: z.array(z.enum(["paper", "kept", "lost", "signal", "muted"])).max(4).optional(),
  /** rows: how many rows exist, how many disappear, and which phase this scene shows */
  total: z.number().int().min(2).max(40).optional(),
  lost: z.number().int().min(0).max(40).optional(),
  phase: z.enum(["arrive", "lose", "restore"]).optional(),
  rowLabel: z.string().trim().max(24).optional(),
  /** stat */
  value: z.string().trim().max(12).optional(),
  of: z.string().trim().max(12).optional(),
  caption: z.string().trim().max(60).optional(),
  /** screenshot: index into the composer's screens, the crop shown and the part ringed (fractions of the image) */
  screen: z.number().int().min(0).max(11).optional(),
  crop: Crop.optional(),
  focus: Crop.optional(),
  /** compare */
  before: z.object({ title: z.string().max(24), value: z.string().max(12), note: z.string().max(40) }).optional(),
  after: z.object({ title: z.string().max(24), value: z.string().max(12), note: z.string().max(40) }).optional(),
  /** process: 2-4 steps, the active one highlighted */
  steps: z.array(z.string().trim().min(1).max(28)).min(2).max(4).optional(),
  active: z.number().int().min(0).max(3).optional(),
  /** endcard button */
  button: z.string().trim().max(28).optional(),
});
export type SceneParams = z.infer<typeof SceneParams>;

export const ComposerScene = z.object({
  id: z.string().min(1).max(16),
  type: z.enum(SCENE_TYPES),
  /** the script beat whose narration plays over this scene (several scenes may share one beat) */
  beat: z.string().min(1).max(16),
  /** share of the beat's narration time when a beat has several scenes */
  weight: z.number().min(0.2).max(5).default(1),
  /** the main on-screen message (headline); empty for scenes whose visual is the message */
  message: z.string().trim().max(64).default(""),
  layout: z.enum(["center", "top"]).default("top"),
  motion: z.enum(["rise", "slide", "scale", "none"]).default("rise"),
  transition: z.enum(["cut", "fade", "push", "wipe"]).default("fade"),
  /** colour override for the accent of this scene (design-system token) */
  accent: z.enum(["signal", "kept", "lost", "paper"]).default("signal"),
  captions: z.boolean().default(true),
  params: SceneParams.default({}),
  /** evidence ids (e1, e2...) this scene's claim rests on */
  evidence: z.array(z.string().max(8)).max(6).default([]),
  /** shown on screen: "real" = real product screen; "illustrative" = schematic of real counts; "conceptual" = idea, not data */
  disclosure: z.enum(["real", "illustrative", "conceptual", "none"]).default("none"),
  disclosureText: z.string().trim().max(60).default(""),
  /** planning notes (visual concept, camera) shown in the storyboard editor; not rendered */
  concept: z.string().trim().max(240).default(""),
  camera: z.string().trim().max(120).default(""),
});
export type ComposerScene = z.infer<typeof ComposerScene>;

export const ComposerScreen = z.object({
  key: z.string().min(1).max(200),
  width: z.number().int().min(100).max(10000),
  height: z.number().int().min(100).max(10000),
  /** pixel height of body text in the source image (e.g. 13 css px at 3x = 39); used by the legibility gate */
  textPx: z.number().min(4).max(200).default(39),
  /** where the screenshot comes from (shown in the storyboard; "real" screens only) */
  source: z.string().trim().max(160).default(""),
});
export type ComposerScreen = z.infer<typeof ComposerScreen>;

export const ComposerConfig = z.object({
  scenes: z.array(ComposerScene).min(1).max(16),
  screens: z.array(ComposerScreen).max(12).default([]),
  /** pause between beats (seconds): breathing room for the narration */
  beatGap: z.number().min(0).max(1.2).default(0.25),
  music: z.enum(["none", "soft_pad"]).default("soft_pad"),
  musicDb: z.number().min(-32).max(-10).default(-24),
  /** who planned it and whether a person approved it (the final render requires approval) */
  origin: z.enum(["proposed", "director", "edited"]).default("proposed"),
  model: z.string().max(80).nullable().default(null),
  approvedAt: z.string().max(40).nullable().default(null),
  approvedBy: z.string().max(80).nullable().default(null),
});
export type ComposerConfig = z.infer<typeof ComposerConfig>;

/**
 * Deterministic proposal: one scene per beat, choosing a visual from what the beat says (a number -> stat, the hook
 * and the CTA -> kinetic / end card, otherwise alternating real screens and kinetic text). It never invents data:
 * a stat takes the number from the beat's own words, which the script's number check already tied to evidence.
 */
export function proposeStoryboard(script: ScriptContent, screens: ComposerScreen[] = []): ComposerConfig {
  const beats = beatsOf(script);
  let shot = 0;
  const scenes: ComposerScene[] = beats.map((b, i) => {
    const head = fitText(b.onScreen, SLOTS.headline.size, SLOTS.headline.lines).slice(0, 64);
    const kin = fitText(b.onScreen, SLOTS.kinetic.size, SLOTS.kinetic.lines).slice(0, 60);
    const base = { id: `v${i + 1}`, beat: b.id, message: head };
    if (b.visual === "cta")
      return ComposerScene.parse({ ...base, message: "", type: "endcard", params: { lines: [fitText(b.onScreen, SLOTS.end.size, SLOTS.end.lines).slice(0, 60)], button: "Comment below" } });
    if (i === 0) return ComposerScene.parse({ ...base, type: "kinetic", message: "", params: { lines: [kin] } });
    const num = /(\d[\d,.]*%?)/.exec(b.voice)?.[1];
    if (num) return ComposerScene.parse({ ...base, type: "stat", params: { value: num.slice(0, 12), caption: b.onScreen.slice(0, 60) } });
    if (screens.length && i % 2 === 1)
      return ComposerScene.parse({ ...base, type: "screenshot", disclosure: "real", disclosureText: "Real screen", params: { screen: shot++ % screens.length } });
    return ComposerScene.parse({ ...base, type: "kinetic", message: "", params: { lines: [kin] } });
  });
  return ComposerConfig.parse({ scenes, screens, origin: "proposed" });
}
