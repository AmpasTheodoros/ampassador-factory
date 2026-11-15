import { z } from "zod";
import { DomainError } from "@aaf/core";
import type { ModelRouter } from "@aaf/brain";
import { beatsOf, type ScriptContent } from "../script";
import { ComposerConfig, ComposerScene, SCENE_TYPES, SCENE_LABEL, SLOTS, CONTENT_W, fitText, type ComposerScreen } from "./model";
import { checkStoryboard, blocking, MIN_SCREEN_TEXT_PX, type GateFinding } from "./gates";

/**
 * AI creative director: after a script is locked, Claude proposes a storyboard (what picture carries each beat).
 * The model only PLANS: its output is validated against the scene schema and the deterministic quality gates, and a
 * plan that shows a number not in the evidence, points at a screen that does not exist, or labels a reconstruction as
 * real is discarded. Rendering stays deterministic code. A person edits and approves the plan before the final render.
 */
const AiScene = z.object({
  type: z.enum(SCENE_TYPES),
  beat: z.string(),
  message: z.string().max(64),
  concept: z.string().max(240),
  camera: z.string().max(120),
  motion: z.enum(["rise", "slide", "scale", "none"]),
  transition: z.enum(["cut", "fade", "push", "wipe"]),
  weight: z.number().min(0.2).max(5),
  evidence: z.array(z.string()).max(6),
  disclosure: z.enum(["real", "illustrative", "conceptual", "none"]),
  disclosureText: z.string().max(60),
  params: z.object({
    lines: z.array(z.string().max(60)).max(4).nullable(),
    total: z.number().int().nullable(),
    lost: z.number().int().nullable(),
    phase: z.enum(["arrive", "lose", "restore"]).nullable(),
    rowLabel: z.string().max(24).nullable(),
    value: z.string().max(12).nullable(),
    of: z.string().max(12).nullable(),
    caption: z.string().max(60).nullable(),
    screen: z.number().int().nullable(),
    before: z.object({ title: z.string().max(24), value: z.string().max(12), note: z.string().max(40) }).nullable(),
    after: z.object({ title: z.string().max(24), value: z.string().max(12), note: z.string().max(40) }).nullable(),
    steps: z.array(z.string().max(28)).max(4).nullable(),
    active: z.number().int().nullable(),
    button: z.string().max(28).nullable(),
  }),
});
const AiStoryboard = z.object({ scenes: z.array(AiScene).min(2).max(12), rationale: z.string().max(600) });

const SYSTEM = `You are the creative director for short vertical business videos (LinkedIn, Reels). You receive a locked
script (beats with spoken words), its evidence, and the real product screenshots available. Propose the picture for
each beat. Rules:
- Do NOT use a screenshot for every line. Use a real screenshot only where the claim is about the real product, as
  supporting evidence, usually once or twice. Prefer kinetic typography for the hook, animated data for numbers, a
  before/after or process diagram for change, and an end card for the call to action.
- Never invent numbers or features. Every number you show must appear in the evidence text. A "rows" scene animates
  real counts (total, lost) and must be labelled disclosure "illustrative" ("Illustration of real counts"); it never
  shows invented row text. A "screenshot" scene must use disclosure "real" and an existing screen index.
- Conceptual visuals (process, compare without real numbers) use disclosure "conceptual".
- One beat may have two scenes (weights split its time). Cover every beat, in order. Headlines: at most 28 characters
  (they must fit two lines); kinetic lines at most 16 characters each, at most 3 lines; *word* marks one emphasised word.
- Do not repeat the spoken sentence as the headline: the headline is the short visual takeaway.
- Scene types: ${SCENE_TYPES.map((t) => `${t} (${SCENE_LABEL[t]})`).join(", ")}.
Return null for params a scene type does not use.`;

export async function directStoryboard(
  router: ModelRouter | undefined,
  ws: string,
  script: ScriptContent,
  screens: ComposerScreen[],
): Promise<{ composer: ComposerConfig; rationale: string; model: string }> {
  if (!router) throw new DomainError("model_unavailable", "No model is configured: use the deterministic proposal or edit the storyboard by hand");
  const user = JSON.stringify({
    beats: beatsOf(script).map((b) => ({ id: b.id, spoken: b.voice, onScreen: b.onScreen })),
    evidence: script.evidence.map((e) => ({ id: e.id, text: e.text, source: e.source })),
    screens: screens.map((s, i) => ({ index: i, source: s.source, size: `${s.width}x${s.height}` })),
    audience: script.audience,
    platform: script.platform,
  });
  const r = await router.structured(ws, "draft", "hybrid", { system: SYSTEM, user, maxOutputTokens: 4000, timeoutMs: 60_000 }, AiStoryboard);
  const scenes = r.value.scenes.map((s, i) => {
    const p = Object.fromEntries(Object.entries(s.params).filter(([, v]) => v !== null));
    // the model sometimes writes "e1: <text>" where an id belongs: keep only the ids it cites
    const evidence = evidenceIds(s.evidence);
    return repairScene(ComposerScene.parse({ ...s, evidence, id: `v${i + 1}`, params: p }), screens);
  });
  const composer = ComposerConfig.parse({ scenes, screens, origin: "director", model: r.modelLabel ?? null });
  // integrity failures discard the plan; presentation issues stay visible on an unapproved draft for the person to fix
  const fatal = blocking(checkStoryboard(composer, script)).filter((b) => INTEGRITY.includes(b.check));
  if (fatal.length)
    throw new DomainError("model_output_rejected", `The proposed storyboard was discarded (integrity): ${fatal.map((b) => b.message).slice(0, 3).join("; ")}`);
  return { composer, rationale: r.value.rationale, model: String(r.modelLabel ?? "") };
}

const INTEGRITY: GateFinding["check"][] = ["evidence", "structure"];

/** Evidence ids the model cited, from "e1" or "e1: <quoted text>" (unique, at most 6). */
export const evidenceIds = (cited: string[]) => [...new Set(cited.flatMap((e) => e.match(/\be\d{1,2}\b/g) ?? []))].slice(0, 6);

/**
 * Deterministic repair of presentation details (never of facts): headlines and lines are fitted to their type size,
 * a screenshot without a crop gets the widest centred crop that is still legible on a phone, and a reconstruction
 * the model forgot to label is labelled (illustrative when it shows numbers, conceptual otherwise).
 */
export function repairScene(s: ComposerScene, screens: ComposerScreen[]): ComposerScene {
  const p = { ...s.params };
  const message = s.message ? fitText(s.message, SLOTS.headline.size, SLOTS.headline.lines) : "";
  if (s.type === "kinetic" && p.lines) p.lines = p.lines.map((l) => fitText(l, SLOTS.kinetic.size, SLOTS.kinetic.lines));
  if (s.type === "endcard" && p.lines) p.lines = p.lines.slice(0, 3).map((l) => fitText(l, SLOTS.end.size, 1));
  if (s.type === "screenshot" && !p.crop) {
    const sc = screens[p.screen ?? 0];
    if (sc) {
      const w = Math.min(1, (sc.textPx * CONTENT_W) / MIN_SCREEN_TEXT_PX / sc.width) * 0.95;
      const h = Math.min(1, (w * sc.width * (780 / 936)) / sc.height);
      p.crop = { x: +((1 - w) / 2).toFixed(3), y: +((1 - h) / 2).toFixed(3), w: +w.toFixed(3), h: +h.toFixed(3) };
    }
  }
  let disclosure = s.disclosure;
  let disclosureText = s.disclosureText;
  if (["rows", "compare", "process"].includes(s.type) && (disclosure === "none" || disclosure === "real")) {
    const hasNumbers = /\d/.test(JSON.stringify(p));
    disclosure = hasNumbers ? "illustrative" : "conceptual";
    disclosureText = hasNumbers ? "Illustration of real counts" : "Concept";
  }
  if (s.type !== "screenshot" && disclosure === "real") {
    disclosure = "none";
    disclosureText = "";
  }
  if (s.type === "screenshot" && disclosure !== "real") {
    disclosure = "real";
    disclosureText = disclosureText || "Real screen";
  }
  return ComposerScene.parse({ ...s, message, params: p, disclosure, disclosureText });
}
