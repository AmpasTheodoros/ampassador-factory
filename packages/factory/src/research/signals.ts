import type { Metrics, ObservedItem } from "./types";

/**
 * Module C: content signals, deterministic. What is read from a post is its CAPTION (the spoken hook is not collected:
 * no transcripts are bought), so every text signal says "from caption". Performance is only ever stated RELATIVE to
 * something measured in the same sample, with the sample size; never "viral" from absolute views.
 */

export type HookType = "question" | "number" | "how_to" | "contrarian" | "story" | "list" | "statement" | "none";
export interface ItemSignals {
  hook: string;
  hookType: HookType;
  structure: "tutorial" | "list" | "story" | "comparison" | "opinion" | "unknown";
  cta: string | null;
  topics: string[];
  lengthBucket: "under_15s" | "15_30s" | "30_60s" | "over_60s" | "unknown";
  engagementPerView: number | null;
  engagementPerFollower: number | null;
  /** views divided by the median views of the same creator in THIS sample, when that creator has >= 3 items with views */
  relativeToCreator: { ratio: number; n: number } | null;
  basis: string;
}

const firstLine = (t: string) =>
  (
    t
      .split(/\n/)
      .map((x) => x.trim())
      .find((x) => x.replace(/[#@][\p{L}\p{N}_]+/gu, "").trim().length > 0) ?? ""
  )
    .split(/(?<=[.!?])\s/)[0]!
    .slice(0, 200);

export function hookType(h: string): HookType {
  const s = h.trim().toLowerCase();
  if (!s) return "none";
  if (/^(how (to|i|we)|πώς|comment|wie |cómo)/.test(s)) return "how_to";
  if (/\?\s*$/.test(s) || /^(why|what|who|when|where|which|do|does|is|are|can|should|γιατί|τι|pourquoi|warum|por qué|qué)\b/.test(s))
    return "question";
  if (/^\d+\s+(ways|things|tips|mistakes|steps|reasons|tools)|^top \d+/.test(s)) return "list";
  if (/\b(stop|don't|never|nobody|everyone is wrong|myth|unpopular opinion|you're doing it wrong)\b/.test(s)) return "contrarian";
  if (/\d/.test(s)) return "number";
  if (/^(i|we|my|last (week|year|month)|yesterday)\b/.test(s)) return "story";
  return "statement";
}

function structureOf(caption: string): ItemSignals["structure"] {
  const c = caption.toLowerCase();
  if (/(^|\n)\s*(\d+[.)]|[-•])\s+\S/.test(caption) || /\b\d+\s+(ways|tips|steps|things|mistakes)\b/.test(c)) return "list";
  if (/\bhow to\b|\bstep\b|\btutorial\b|\bguide\b/.test(c)) return "tutorial";
  if (/\bvs\.?\b|\bversus\b|\bbefore and after\b|\binstead of\b/.test(c)) return "comparison";
  if (/\b(i|we) (built|tried|learned|made|started|lost|found)\b|\blast (week|month|year)\b/.test(c)) return "story";
  if (/\b(i think|my take|opinion|hot take|unpopular)\b/.test(c)) return "opinion";
  return "unknown";
}

const CTAS: [RegExp, string][] = [
  [/\bcomment\b|\bdrop (a|an|your)\b|\bσχόλι/i, "comment"],
  [/\blink in (bio|profile)\b/i, "link_in_bio"],
  [/\b(dm|message) me\b|\bsend me\b/i, "dm"],
  [/\bsave (this|it|for later)\b/i, "save"],
  [/\bshare (this|with)\b|\btag (a|someone)\b/i, "share"],
  [/\bfollow (for|me)\b/i, "follow"],
  [/\b(book|sign up|register|download|join)\b/i, "sign_up"],
];
export const ctaOf = (caption: string) => CTAS.find(([r]) => r.test(caption))?.[1] ?? null;

const lengthBucket = (d: number | null): ItemSignals["lengthBucket"] =>
  d === null ? "unknown" : d < 15 ? "under_15s" : d <= 30 ? "15_30s" : d <= 60 ? "30_60s" : "over_60s";

export const engagementOf = (m: Metrics): number | null => {
  const parts = [m.likes, m.comments, m.shares, m.saves].filter((v): v is number => v !== undefined);
  return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Signals for every item of one sample; relative performance is computed within that sample only. */
export function analyzeSample(items: ObservedItem[], topics: string[]): ItemSignals[] {
  const byCreator = new Map<string, number[]>();
  for (const it of items)
    if (it.authorHandle && it.metrics.views !== undefined)
      byCreator.set(it.authorHandle, [...(byCreator.get(it.authorHandle) ?? []), it.metrics.views]);
  const topicTerms = topics.map((t) => ({
    t,
    terms: t
      .toLowerCase()
      .split(/[\s,/]+/)
      .filter((w) => w.length > 2),
  }));
  return items.map((it) => {
    const text = `${it.caption} ${it.hashtags.join(" ")}`.toLowerCase();
    const hook = firstLine(it.caption);
    const eng = engagementOf(it.metrics);
    const views = it.metrics.views;
    const peers = it.authorHandle ? byCreator.get(it.authorHandle) : undefined;
    const med = peers && peers.length >= 3 ? median(peers) : null;
    const basis: string[] = ["text signals from the caption (no transcript)"];
    if (views === undefined) basis.push("views unknown");
    if (it.authorFollowers === null) basis.push("followers unknown");
    return {
      hook,
      hookType: hookType(hook),
      structure: structureOf(it.caption),
      cta: ctaOf(it.caption),
      topics: topicTerms.filter((x) => x.terms.some((w) => text.includes(w))).map((x) => x.t),
      lengthBucket: lengthBucket(it.durationSec),
      engagementPerView: eng !== null && views ? Math.round((eng / views) * 10000) / 10000 : null,
      engagementPerFollower: eng !== null && it.authorFollowers ? Math.round((eng / it.authorFollowers) * 10000) / 10000 : null,
      relativeToCreator: med && views !== undefined && med > 0 ? { ratio: Math.round((views / med) * 100) / 100, n: peers!.length } : null,
      basis: basis.join("; "),
    };
  });
}

/** How a performance number may be described. Never "viral": only relative statements with their basis. */
export function performanceLabel(s: Pick<ItemSignals, "relativeToCreator" | "engagementPerView">): string {
  if (s.relativeToCreator) return `${s.relativeToCreator.ratio}x this creator's median views in the sample (n=${s.relativeToCreator.n})`;
  if (s.engagementPerView !== null) return `${(s.engagementPerView * 100).toFixed(1)}% engagement per view (no creator baseline in sample)`;
  return "performance unknown (metrics missing)";
}
