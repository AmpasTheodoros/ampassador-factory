import { beatsOf, type ScriptContent } from "../script";
import { CONTENT_W, SLOTS, linesNeeded, type ComposerConfig, type ComposerScene } from "./model";

/**
 * Creative quality gates, run before a render (and shown in the storyboard editor). Deterministic. A "block" stops the
 * final render; a "warn" is shown to the person, who decides. Passing them does not make a video publishable: that
 * still takes a person reviewing the stills, the voice and the claims.
 */
export interface GateFinding {
  level: "block" | "warn";
  scene: string | null;
  check: "headline_fit" | "caption_safe" | "legibility" | "diversity" | "evidence" | "disclosure" | "structure" | "voice";
  message: string;
}

export { linesNeeded };
/** minimum on-canvas size of screenshot body text, px at 1080 wide (about 9-10 pt on a phone held at reading distance) */
export const MIN_SCREEN_TEXT_PX = 26;

const numbersIn = (t: string) => (t.match(/\d[\d,.]*/g) ?? []).map((n) => n.replace(/[,.]$/, ""));

function sceneNumbers(s: ComposerScene): string[] {
  const p = s.params;
  const texts = [s.message, ...(p.lines ?? []), p.value ?? "", p.of ?? "", p.caption ?? "", p.before?.value ?? "", p.after?.value ?? "", p.before?.note ?? "", p.after?.note ?? "", ...(p.steps ?? [])];
  const nums = texts.flatMap(numbersIn);
  if (p.total !== undefined) nums.push(String(p.total));
  if (p.lost !== undefined && p.lost > 0) nums.push(String(p.lost));
  if (p.total !== undefined && p.lost !== undefined && p.phase === "lose") nums.push(String(p.total - p.lost));
  return [...new Set(nums)];
}

/** The pre-render gates. `script` supplies the beats and the evidence every number must come from. */
export function checkStoryboard(c: ComposerConfig, script: ScriptContent): GateFinding[] {
  const out: GateFinding[] = [];
  const beats = new Map(beatsOf(script).map((b) => [b.id, b]));
  const evidenceText = script.evidence.map((e) => e.text).join(" \n ");
  const evidenceNums = new Set(numbersIn(evidenceText));
  const evidenceIds = new Set(script.evidence.map((e) => e.id));

  // structure: every beat is covered, in order, and no scene points at a missing beat
  for (const s of c.scenes)
    if (!beats.has(s.beat)) out.push({ level: "block", scene: s.id, check: "structure", message: `Scene ${s.id} plays over beat "${s.beat}", which the script does not have` });
  for (const b of beats.keys())
    if (!c.scenes.some((s) => s.beat === b)) out.push({ level: "block", scene: null, check: "structure", message: `No scene covers beat "${b}": its narration would play over nothing` });

  for (const s of c.scenes) {
    const p = s.params;
    // headline / text fit (clipped headlines)
    if (s.message && linesNeeded(s.message, SLOTS.headline.size) > SLOTS.headline.lines)
      out.push({ level: "block", scene: s.id, check: "headline_fit", message: `Headline "${s.message}" needs more than ${SLOTS.headline.lines} lines at ${SLOTS.headline.size}px: shorten it` });
    if (s.type === "kinetic") {
      if (!p.lines?.length) out.push({ level: "block", scene: s.id, check: "structure", message: "Kinetic scene has no lines" });
      for (const l of p.lines ?? [])
        if (linesNeeded(l, SLOTS.kinetic.size) > SLOTS.kinetic.lines)
          out.push({ level: "block", scene: s.id, check: "headline_fit", message: `Kinetic line "${l}" would wrap past ${SLOTS.kinetic.lines} lines: split it into two lines` });
      const rows = (p.lines ?? []).reduce((n, l) => n + linesNeeded(l, SLOTS.kinetic.size), 0);
      if (rows > 4) out.push({ level: "block", scene: s.id, check: "caption_safe", message: `Kinetic text takes ${rows} rows: it would reach the caption band` });
    }
    if (s.type === "endcard" && (p.lines ?? []).reduce((n, l) => n + linesNeeded(l, SLOTS.end.size), 0) > SLOTS.end.lines)
      out.push({ level: "block", scene: s.id, check: "headline_fit", message: "End card text is longer than three lines" });
    // data scenes need consistent numbers
    if (s.type === "rows") {
      if (p.total === undefined) out.push({ level: "block", scene: s.id, check: "structure", message: "Rows scene needs a total" });
      if ((p.lost ?? 0) > (p.total ?? 0)) out.push({ level: "block", scene: s.id, check: "structure", message: "More rows lost than exist" });
    }
    if (s.type === "stat" && !p.value) out.push({ level: "block", scene: s.id, check: "structure", message: "Stat scene has no value" });
    if (s.type === "process" && !(p.steps && p.steps.length >= 2)) out.push({ level: "block", scene: s.id, check: "structure", message: "Process scene needs 2-4 steps" });
    if (s.type === "compare" && !(p.before && p.after)) out.push({ level: "block", scene: s.id, check: "structure", message: "Before/after scene needs both sides" });
    // screenshots: real, and legible on a phone
    if (s.type === "screenshot") {
      const sc = c.screens[p.screen ?? -1];
      if (!sc) out.push({ level: "block", scene: s.id, check: "structure", message: `Screenshot scene points at screen ${p.screen ?? "?"}, which does not exist` });
      else {
        const crop = p.crop ?? { x: 0, y: 0, w: 1, h: 1 };
        const shownPx = (sc.textPx * CONTENT_W) / (crop.w * sc.width);
        if (shownPx < MIN_SCREEN_TEXT_PX)
          out.push({ level: "block", scene: s.id, check: "legibility", message: `Screen text would be about ${Math.round(shownPx)}px on a 1080px frame (minimum ${MIN_SCREEN_TEXT_PX}): crop tighter (width ${Math.floor((sc.textPx * CONTENT_W) / MIN_SCREEN_TEXT_PX)}px of the image at most)` });
      }
      if (s.disclosure !== "real") out.push({ level: "warn", scene: s.id, check: "disclosure", message: "A real screenshot should be labelled as a real screen" });
    }
    // schematic visuals carry a disclosure
    if (["rows", "compare", "process"].includes(s.type) && (s.disclosure === "none" || s.disclosure === "real"))
      out.push({ level: "block", scene: s.id, check: "disclosure", message: `A ${s.type} scene is a reconstruction: label it illustrative (real counts) or conceptual` });
    // "Real screen" is a claim about a screenshot of the product; nothing else may carry it
    if (s.disclosure === "real" && s.type !== "screenshot")
      out.push({ level: "block", scene: s.id, check: "disclosure", message: `Only a screenshot can be labelled "real screen"; a ${s.type} scene is drawn by the composer` });
    if (s.disclosure !== "none" && !s.disclosureText)
      out.push({ level: "warn", scene: s.id, check: "disclosure", message: "Disclosure set but no label text: the default label will be shown" });
    // every number on screen comes from the evidence
    for (const n of sceneNumbers(s))
      if (!evidenceNums.has(n))
        out.push({ level: "block", scene: s.id, check: "evidence", message: `Scene ${s.id} shows ${n}, which is not in the script's evidence` });
    for (const e of s.evidence)
      if (!evidenceIds.has(e)) out.push({ level: "block", scene: s.id, check: "evidence", message: `Scene ${s.id} cites ${e}, which is not in the script's evidence` });
    if (["rows", "stat", "compare", "screenshot"].includes(s.type) && !s.evidence.length)
      out.push({ level: "warn", scene: s.id, check: "evidence", message: `Scene ${s.id} makes a factual point but cites no evidence` });
  }

  // diversity: more than one kind of picture, no long runs of the same type, screenshots support rather than carry
  const types = c.scenes.map((s) => s.type);
  const kinds = new Set(types).size;
  if (c.scenes.length >= 4 && kinds < 3) out.push({ level: "warn", scene: null, check: "diversity", message: `Only ${kinds} kinds of scene: the video will feel repetitive` });
  for (let i = 2; i < types.length; i++)
    if (types[i] === types[i - 1] && types[i] === types[i - 2] && c.scenes[i]!.beat !== c.scenes[i - 2]!.beat)
      out.push({ level: "warn", scene: c.scenes[i]!.id, check: "diversity", message: `Three ${types[i]} scenes in a row across different beats` });
  const shots = types.filter((t) => t === "screenshot").length;
  if (c.scenes.length >= 4 && shots / c.scenes.length > 0.5)
    out.push({ level: "warn", scene: null, check: "diversity", message: "More than half the scenes are screenshots: use them as evidence, not as the whole story" });
  return out;
}

export const blocking = (f: GateFinding[]) => f.filter((x) => x.level === "block");
