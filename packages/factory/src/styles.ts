import { z } from "zod";
import { CinematicConfig, DEFAULT_CINEMATIC } from "./cinematic";
import { ComposerConfig } from "./composer/model";
import { ElevenConfig } from "./render/elevenlabs";

/**
 * Style Library. A style = a base template + editable dials. Only templates whose renderer exists are "renderable";
 * the others say exactly what they are waiting for, and are never silently rendered with another template.
 */
export const ASPECTS = {
  "9:16": { w: 1080, h: 1920 },
  "1:1": { w: 1080, h: 1080 },
  "4:5": { w: 1080, h: 1350 },
  "16:9": { w: 1920, h: 1080 },
} as const;
export type Aspect = keyof typeof ASPECTS;

const Rect = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0.02).max(1), h: z.number().min(0.02).max(1) });
export const DemoScreen = z.object({
  /** media key of an uploaded screenshot (`<ws>/screens/<sha256>.png`), or a file name in tests */
  key: z.string().min(1).max(200),
  width: z.number().int().min(200).max(8000),
  height: z.number().int().min(200).max(8000),
  /** the part of the screenshot the camera pushes in on and the cursor points at (fractions of the image) */
  focus: Rect.nullable(),
  /** short label next to the focus ring */
  callout: z.string().trim().max(48).nullable(),
});
export type DemoScreen = z.infer<typeof DemoScreen>;

/** The editable, reusable part of the SaaS Demo style. Saved with a brand style like the other dials. */
export const SaasDemoConfig = z.object({
  /** how far the camera pushes in on the focus (1 = no zoom) */
  zoom: z.number().min(1).max(2.6),
  transition: z.enum(["push", "zoom", "fade"]),
  cursor: z.boolean(),
  /** karaoke: the spoken word is highlighted as it is said; line: whole phrase; off */
  subtitles: z.enum(["karaoke", "line", "off"]),
  /** optional music bed: an original generated pad (no licence needed), ducked under the narration */
  music: z.enum(["none", "soft_pad"]),
  musicDb: z.number().min(-32).max(-10),
  /** screenshots in order; scene n shows screen n mod count (the CTA shows an end card) */
  screens: z.array(DemoScreen).max(12),
});
export type SaasDemoConfig = z.infer<typeof SaasDemoConfig>;
export const DEFAULT_DEMO: SaasDemoConfig = {
  zoom: 1.75,
  transition: "push",
  cursor: true,
  subtitles: "karaoke",
  music: "soft_pad",
  musicDb: -22,
  screens: [],
};

export const StyleParams = z.object({
  aspect: z.enum(["9:16", "1:1", "4:5", "16:9"]),
  background: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  surface: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  text: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  font: z.enum(["Arial", "Segoe UI", "Georgia", "Verdana", "Trebuchet MS"]),
  /** 0.8 calm .. 1.3 fast: scales transition speed and how often visuals move */
  pace: z.number().min(0.8).max(1.3),
  /** 1 sparse .. 3 dense: how many supporting elements are drawn */
  density: z.number().int().min(1).max(3),
  captions: z.enum(["bottom", "middle", "off"]),
  /** SaaS Demo only: screenshots, camera, cursor, subtitles and music (other templates ignore it) */
  demo: SaasDemoConfig.optional(),
  /** Cinematic 3D only: scene template, storyboard shots, lens, light, sound and render quality (others ignore it) */
  cinematic: CinematicConfig.optional(),
  /** Visual Composer only: the scene-by-scene storyboard (approved before the final render) */
  composer: ComposerConfig.optional(),
  /** ElevenLabs voice choice (voice "elevenlabs" only) */
  eleven: ElevenConfig.optional(),
  /** characters a person approved for NEW ElevenLabs speech in the next render; consumed by that render */
  voiceApproval: z.object({ chars: z.number().int().min(0).max(20000), at: z.string().max(40), by: z.string().max(80) }).nullable().optional(),
});
export type StyleParams = z.infer<typeof StyleParams>;

export interface Template {
  id: "basic_motion" | "saas_demo" | "cinematic_3d" | "visual_composer" | "clay_terracotta" | "animated_data" | "presenter";
  name: string;
  description: string;
  renderer: "ffmpeg_motion" | "chrome_motion" | "three_cinematic" | "chrome_composer" | null;
  /** what it needs before it can render, when it cannot yet */
  blockedBy?: string;
  /** what a renderable template still needs from the project or worker */
  requires?: string;
  defaults: StyleParams;
}

export const TEMPLATES: Template[] = [
  {
    id: "basic_motion",
    name: "Basic Motion",
    description: "Narration with animated typography: words slide in per beat, accent bars and a progress line keep the frame moving.",
    renderer: "ffmpeg_motion",
    defaults: {
      aspect: "9:16",
      background: "#0f172a",
      surface: "#1e293b",
      text: "#f8fafc",
      accent: "#38bdf8",
      font: "Arial",
      pace: 1,
      density: 2,
      captions: "bottom",
    },
  },
  {
    id: "animated_data",
    name: "Animated Data",
    description: "Numbers from your evidence count up, bars grow and comparisons split the screen. Best for results and before/after.",
    renderer: "ffmpeg_motion",
    defaults: {
      aspect: "9:16",
      background: "#111827",
      surface: "#1f2937",
      text: "#f9fafb",
      accent: "#22c55e",
      font: "Segoe UI",
      pace: 1.1,
      density: 3,
      captions: "bottom",
    },
  },
  {
    id: "saas_demo",
    name: "SaaS Screen Demo",
    description:
      "Your real product screenshots in a browser frame: the camera pushes in on what matters, a cursor clicks it, a callout names it, headlines animate, subtitles follow the voice word by word, and an optional music bed sits under the narration.",
    renderer: "chrome_motion",
    requires: "Chrome or Edge on the render worker, and at least one uploaded screenshot",
    defaults: {
      aspect: "9:16",
      background: "#0b1020",
      surface: "#ffffff",
      text: "#0b1020",
      accent: "#6366f1",
      font: "Segoe UI",
      pace: 1,
      density: 1,
      captions: "bottom",
    },
  },
  {
    id: "cinematic_3d",
    name: "Cinematic 3D Explainer",
    description:
      "An original 3D scene rendered frame by frame: real camera moves, depth of field, soft light through blinds, motion blur and sound for every action. The first scene shows a business workflow: requests arrive, AI reads one, checks your context, a person approves it, done.",
    renderer: "three_cinematic",
    requires: "a render worker with a GPU, Chrome or Edge, ffmpeg and the pinned three.js build",
    defaults: {
      aspect: "9:16",
      background: "#07090c",
      surface: "#15181c",
      text: "#ffffff",
      accent: "#3de0c8",
      font: "Segoe UI",
      pace: 1,
      density: 2,
      captions: "bottom",
      cinematic: DEFAULT_CINEMATIC,
    },
  },
  {
    id: "visual_composer",
    name: "Visual Composer",
    description:
      "A storyboard of designed scenes instead of one screenshot per line: kinetic type, animated rows and statistics, before/after, process diagrams, real screenshots in cinematic framing and an end card. You (or the Claude creative director) plan it scene by scene, the quality gates check it, and you approve it before the final render.",
    renderer: "chrome_composer",
    requires: "Chrome or Edge and ffmpeg on the render worker; real screenshots only for claims about the product",
    defaults: {
      aspect: "9:16",
      background: "#0c0f14",
      surface: "#151a22",
      text: "#f2eee6",
      accent: "#f4b740",
      font: "Segoe UI",
      pace: 1,
      density: 2,
      captions: "bottom",
    },
  },
  {
    id: "clay_terracotta",
    name: "Clay / Terracotta",
    description: "Warm paper, grid, serif italic key words and a terracotta accent, from the installed local Clay video skill.",
    renderer: null,
    blockedBy:
      "the local Clay skill renders through headless Chrome on the owner's machine; the Company OS render worker does not run it yet",
    defaults: {
      aspect: "9:16",
      background: "#f4ede4",
      surface: "#ffffff",
      text: "#2b2118",
      accent: "#c4623a",
      font: "Georgia",
      pace: 0.9,
      density: 2,
      captions: "bottom",
    },
  },
  {
    id: "presenter",
    name: "Presenter",
    description: "Your avatar or digital twin presents the script (HeyGen path from SimplyClone).",
    renderer: null,
    blockedBy: "a HeyGen API key and a consented avatar for this workspace; not configured",
    defaults: {
      aspect: "9:16",
      background: "#000000",
      surface: "#111111",
      text: "#ffffff",
      accent: "#f59e0b",
      font: "Arial",
      pace: 1,
      density: 1,
      captions: "bottom",
    },
  },
];
export const template = (id: string) => TEMPLATES.find((t) => t.id === id);

/**
 * Custom style blueprint from an authorized reference. The person records what they observed (or confirms what a later
 * analysis proposes); the blueprint keeps the reference URL as provenance only. Nothing from the reference (footage,
 * audio, text or code) is stored or executed.
 */
export const Blueprint = z.object({
  referenceUrl: z.url().max(500).nullable(),
  authorized: z.boolean(),
  cutsPerMinute: z.number().min(0).max(120),
  typography: z.string().max(200),
  layout: z.string().max(200),
  motion: z.string().max(200),
  colorTreatment: z.string().max(200),
  captionPlacement: z.enum(["bottom", "middle", "off"]),
});
export type Blueprint = z.infer<typeof Blueprint>;

/** Maps an observed blueprint onto the dials of a renderable template (deterministic). */
export function paramsFromBlueprint(base: StyleParams, b: Blueprint): StyleParams {
  const pace = Math.min(1.3, Math.max(0.8, 0.8 + (b.cutsPerMinute / 60) * 0.5));
  return StyleParams.parse({
    ...base,
    pace: Math.round(pace * 100) / 100,
    captions: b.captionPlacement,
    density: b.cutsPerMinute > 30 ? 3 : b.cutsPerMinute > 12 ? 2 : 1,
  });
}
