import { z } from "zod";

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
});
export type StyleParams = z.infer<typeof StyleParams>;

export interface Template {
  id: "basic_motion" | "saas_demo" | "clay_terracotta" | "animated_data" | "presenter";
  name: string;
  description: string;
  renderer: "ffmpeg_motion" | null;
  /** what it needs before it can render, when it cannot yet */
  blockedBy?: string;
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
    description: "Your real screenshots or screen recordings with zooms, highlights and narration.",
    renderer: null,
    blockedBy: "screenshot/recording upload and the zoom-and-highlight renderer (next milestone); renders nothing until then",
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
