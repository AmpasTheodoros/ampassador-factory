import { beatsOf, wordCount, WORDS_PER_SECOND, type ScriptContent, type Beat } from "./script";
import type { StyleParams } from "./styles";

export interface StoryScene extends Beat {
  index: number;
  start: number;
  end: number;
  /** caption chunks with their own times, within the scene */
  captions: { start: number; end: number; text: string }[];
}
export interface Storyboard {
  scenes: StoryScene[];
  total: number;
  timing: "estimated" | "measured";
}

const GAP = 0.25; // breath between beats

/** Splits narration into caption chunks of at most ~4 words / 28 characters, timed by word share. */
export function captionChunks(text: string, start: number, end: number) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  let cur: string[] = [];
  for (const w of words) {
    if (cur.length && (cur.length >= 4 || [...cur, w].join(" ").length > 28)) {
      chunks.push(cur.join(" "));
      cur = [];
    }
    cur.push(w);
    if (/[.!?,;:]$/.test(w) && cur.length >= 2) {
      chunks.push(cur.join(" "));
      cur = [];
    }
  }
  if (cur.length) chunks.push(cur.join(" "));
  const total = words.length || 1;
  let t = start;
  return chunks.map((c) => {
    const d = ((end - start) * c.split(" ").length) / total;
    const out = { start: round(t), end: round(t + d), text: c };
    t += d;
    return out;
  });
}
const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Lays the beats on a timeline. With measured voice durations (seconds per beat, from the rendered narration) the
 * timing is exact; without, it is estimated from word count and labelled so.
 */
export function buildStoryboard(s: ScriptContent, _style: StyleParams, measured?: Record<string, number>): Storyboard {
  let t = 0;
  const scenes = beatsOf(s).map((b, index) => {
    const dur = measured?.[b.id] ?? Math.max(1.6, wordCount(b.voice) / WORDS_PER_SECOND);
    const start = round(t);
    const end = round(t + dur + GAP);
    t = end;
    return { ...b, index, start, end, captions: captionChunks(b.voice, start, start + dur) };
  });
  return { scenes, total: round(t + 0.6), timing: measured ? "measured" : "estimated" };
}

export interface Critique {
  at: number;
  severity: "fix" | "consider";
  rule: "first_3_seconds" | "dead_visual" | "pacing" | "caption_readability" | "missing_payoff" | "cta_placement";
  message: string;
  suggestion: string;
}

/**
 * Pre-publish review. Rule-based checks at exact timestamps. It is NOT a virality score or watch-time forecast: those
 * would need training and validation against real performance data, which this workspace does not have yet.
 */
export function critique(sb: Storyboard, s: ScriptContent, style: StyleParams): Critique[] {
  const out: Critique[] = [];
  const [hook] = sb.scenes;
  const fmt = (n: number) => `${n.toFixed(1)}s`;
  if (hook && hook.end - GAP > 3.2)
    out.push({
      at: hook.start,
      severity: "fix",
      rule: "first_3_seconds",
      message: `The hook is spoken until ${fmt(hook.end - GAP)}; the first 3 seconds end mid-sentence.`,
      suggestion: "Cut the hook to 8 words or fewer so the tension lands before 3s.",
    });
  if (hook && !hook.onScreen.trim())
    out.push({
      at: 0,
      severity: "fix",
      rule: "first_3_seconds",
      message: "No on-screen text during the hook; muted viewers see nothing to stop for.",
      suggestion: "Add a 3-5 word on-screen line to the hook.",
    });
  const maxStill = 5.5 / style.pace;
  for (const sc of sb.scenes)
    if (sc.end - sc.start > maxStill && sc.visual !== "stat" && sc.visual !== "compare")
      out.push({
        at: round(sc.start + maxStill * 0.6),
        severity: "consider",
        rule: "dead_visual",
        message: `Scene "${sc.onScreen || sc.id}" holds one visual for ${fmt(sc.end - sc.start)}.`,
        suggestion: "Split it into two beats or change it to a stat/compare visual.",
      });
  const rates = sb.scenes.map((sc) => wordCount(sc.voice) / Math.max(0.5, sc.end - sc.start - GAP));
  const median = [...rates].sort((a, b) => a - b)[Math.floor(rates.length / 2)] ?? WORDS_PER_SECOND;
  sb.scenes.forEach((sc, i) => {
    if (rates[i]! > median * 1.45)
      out.push({
        at: sc.start,
        severity: "consider",
        rule: "pacing",
        message: `Narration speeds up here (${rates[i]!.toFixed(1)} words/s vs ${median.toFixed(1)} typical).`,
        suggestion: "Trim this line or give it more time.",
      });
  });
  if (style.captions !== "off")
    for (const sc of sb.scenes)
      for (const c of sc.captions)
        if (c.end - c.start < 0.7 && c.text.length > 14)
          out.push({
            at: c.start,
            severity: "consider",
            rule: "caption_readability",
            message: `Caption "${c.text}" is on screen for only ${(c.end - c.start).toFixed(2)}s.`,
            suggestion: "Shorten the line or slow the narration.",
          });
  const hasPayoff = s.scenes.some((b) => b.visual === "stat" || b.visual === "compare" || /\d/.test(b.voice));
  if (!hasPayoff)
    out.push({
      at: sb.scenes[Math.max(1, sb.scenes.length - 2)]?.start ?? 0,
      severity: "consider",
      rule: "missing_payoff",
      message: "No concrete result appears before the CTA (no number, comparison or outcome).",
      suggestion: "Add one scene with a real result from the evidence.",
    });
  const cta = sb.scenes[sb.scenes.length - 1];
  if (cta && cta.visual === "cta") {
    if (cta.start < sb.total * 0.6)
      out.push({
        at: cta.start,
        severity: "consider",
        rule: "cta_placement",
        message: "The CTA arrives before the payoff.",
        suggestion: "Move the CTA to the final beat.",
      });
    if (cta.end - cta.start > 4.5)
      out.push({
        at: cta.start,
        severity: "consider",
        rule: "cta_placement",
        message: `The CTA runs ${fmt(cta.end - cta.start)}.`,
        suggestion: "One short ask of under 4 seconds.",
      });
  }
  return out.sort((a, b) => a.at - b.at);
}
