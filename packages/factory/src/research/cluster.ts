import { z } from "zod";
import type { ModelRouter } from "@aaf/brain";
import type { ModelInfo } from "../script";

/**
 * Module B, step 2: group questions that ask the same thing. Two groupers, one summary:
 *  - semantic (Claude via the budgeted router): the model only PARTITIONS the ids; it never counts, dates or labels;
 *  - lexical (no model, deterministic, approximate): stop words removed, light stemming, a small synonym table, TF-IDF
 *    weights, greedy merge by cosine similarity to the cluster centroid. Same input, same clusters.
 *
 * Frequency is the count WITHIN THE COLLECTED SAMPLE. Confidence comes from the size and the number of distinct
 * sources, and every cluster carries a sentence saying what the sample is and is not.
 */

export interface ClusterInput {
  id: string;
  text: string;
  kind: string;
  sourceKey: string; // a source URL or label: distinct sources are counted on this
  at: string | null; // asked_at, else observed_at
  language: string | null;
}
export interface QuestionCluster {
  label: string;
  kind: string;
  questionIds: string[];
  representativeIds: string[];
  size: number;
  sampleSize: number;
  sourceCount: number;
  firstAt: string | null;
  lastAt: string | null;
  languages: string[];
  confidence: "low" | "medium" | "high";
  limitations: string;
  method: string;
}

const STOP = new Set(
  (
    "a an the and or but if of to in on at by for with from about as into is are was were be been being do does did doing have has had " +
    "i me my we our you your he she it its they them their this that these those there here what which who whom how why when where " +
    "can could should would will shall may might must not no yes so than then too very just also any some all more most other such only own same " +
    "get got anyone someone something thing things please thanks thank really still even much many one per kind like know want"
  ).split(" "),
);
/** words that mean the same thing for grouping purposes */
const SYN: Record<string, string> = {
  price: "cost",
  pricing: "cost",
  prices: "cost",
  costs: "cost",
  expensive: "cost",
  cheap: "cost",
  fee: "cost",
  fees: "cost",
  budget: "cost",
  pay: "cost",
  paying: "cost",
  month: "month",
  monthly: "month",
  months: "month",
  year: "year",
  yearly: "year",
  annual: "year",
  start: "begin",
  starting: "begin",
  started: "begin",
  beginner: "begin",
  beginners: "begin",
  ai: "ai",
  chatgpt: "ai",
  gpt: "ai",
  llm: "ai",
  claude: "ai",
  automate: "automat",
  automation: "automat",
  automated: "automat",
  automating: "automat",
  minutes: "time",
  hours: "time",
  long: "time",
  fast: "time",
  quick: "time",
  quickly: "time",
  safe: "secur",
  security: "secur",
  secure: "secur",
  privacy: "secur",
  gdpr: "secur",
  tool: "tool",
  tools: "tool",
  app: "tool",
  apps: "tool",
  software: "tool",
  platform: "tool",
};
const stem = (w: string) =>
  w.replace(/(ings|ing|ies|ied|es|ed|s)$/u, (m) => (w.length - m.length >= 4 ? (m === "ies" || m === "ied" ? "y" : "") : m));
export function terms(t: string): string[] {
  return t
    .toLowerCase()
    .replace(/\[(email|link|someone|phone)\]/g, " ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => SYN[w] ?? SYN[stem(w)] ?? stem(w))
    .filter((w) => w.length > 1);
}

type Vec = Map<string, number>;
const norm = (v: Vec) => Math.sqrt([...v.values()].reduce((a, x) => a + x * x, 0)) || 1;
const cos = (a: Vec, b: Vec) => {
  let d = 0;
  for (const [k, x] of a) d += x * (b.get(k) ?? 0);
  return d / (norm(a) * norm(b));
};
const centroid = (vs: Vec[]) => {
  const c: Vec = new Map();
  for (const v of vs) for (const [k, x] of v) c.set(k, (c.get(k) ?? 0) + x / vs.length);
  return c;
};
function vectors(qs: ClusterInput[]) {
  const docs = [...qs].sort((a, b) => a.id.localeCompare(b.id)).map((q) => ({ q, t: terms(q.text) }));
  const df = new Map<string, number>();
  for (const d of docs) for (const w of new Set(d.t)) df.set(w, (df.get(w) ?? 0) + 1);
  const N = docs.length;
  const vecs = docs.map((d) => {
    const v: Vec = new Map();
    for (const w of d.t) v.set(w, (v.get(w) ?? 0) + Math.log(1 + N / (df.get(w) ?? 1)));
    return v;
  });
  return { docs, vecs };
}

export function confidenceOf(size: number, sources: number): QuestionCluster["confidence"] {
  if (size >= 8 && sources >= 3) return "high";
  if (size >= 4 && sources >= 2) return "medium";
  return "low";
}

/** Lexical grouping: each question joins the most similar cluster centroid above the threshold, else starts one. */
export function lexicalGroups(qs: ClusterInput[], threshold = 0.3): string[][] {
  const { docs, vecs } = vectors(qs);
  const groups: { members: number[]; c: Vec }[] = [];
  for (let i = 0; i < docs.length; i++) {
    let best = -1,
      bestSim = threshold;
    for (const [gi, g] of groups.entries()) {
      const sim = cos(vecs[i]!, g.c);
      if (sim >= bestSim) {
        best = gi;
        bestSim = sim;
      }
    }
    if (best < 0) groups.push({ members: [i], c: new Map(vecs[i]) });
    else {
      const g = groups[best]!;
      g.members.push(i);
      g.c = centroid(g.members.map((m) => vecs[m]!));
    }
  }
  return groups.map((g) => g.members.map((i) => docs[i]!.q.id));
}

// no length limits in the schema (the provider does not enforce them); bounded in code below
const SemanticOut = z.object({ groups: z.array(z.object({ ids: z.array(z.string()) })) });

/**
 * Semantic grouping by Claude (budgeted router). Unknown ids are dropped, an id is kept in its first group only, and
 * questions the model leaves out stay on their own. Returns null when the questions do not fit one prompt.
 */
export async function semanticGroups(
  router: ModelRouter,
  ws: string,
  qs: ClusterInput[],
  maxChars = 7000,
): Promise<{ groups: string[][]; model: ModelInfo } | null> {
  const sorted = [...qs].sort((a, b) => a.id.localeCompare(b.id));
  const lines = sorted.map((q, i) => `Q${i + 1}: ${q.text.slice(0, 160)}`);
  if (!sorted.length || lines.join("\n").length > maxChars) return null;
  const r = await router.structured(
    ws,
    "classify",
    "hybrid",
    {
      system:
        "Group customer questions that ask about the same underlying problem or need, even when worded differently or in different languages. " +
        "Use only the given ids (Q1, Q2, ...), each id at most once. Leave a question out if nothing else asks the same thing. Never invent ids.",
      user: lines.join("\n"),
      maxOutputTokens: 1600,
      timeoutMs: 55_000,
    },
    SemanticOut,
  );
  const byKey = new Map(sorted.map((q, i) => [`Q${i + 1}`, q.id]));
  const used = new Set<string>();
  const groups: string[][] = [];
  for (const g of r.value.groups.slice(0, 80)) {
    const ids = g.ids.map((k) => byKey.get(k.trim())).filter((id): id is string => !!id && !used.has(id));
    ids.forEach((id) => used.add(id));
    if (ids.length) groups.push(ids);
  }
  for (const q of sorted) if (!used.has(q.id)) groups.push([q.id]);
  return {
    groups,
    model: {
      model: r.modelLabel,
      tokensIn: r.tokensIn,
      tokensOut: r.tokensOut,
      costEur: r.costEur,
      reservedEur: r.reservedEur,
      latencyMs: r.latencyMs,
      billing: r.billing,
    },
  };
}

/** Turns groups of ids into clusters with sample-relative frequency, sources, dates, confidence and limitations. */
export function summarizeClusters(
  qs: ClusterInput[],
  groups: string[][],
  method: string,
  sourcesDescription = "the collected sources",
): QuestionCluster[] {
  const { docs, vecs } = vectors(qs);
  const idx = new Map(docs.map((d, i) => [d.q.id, i]));
  const N = docs.length;
  return groups
    .map((ids) => ids.map((id) => idx.get(id)).filter((i): i is number => i !== undefined))
    .filter((members) => members.length > 0)
    .map((members) => {
      const ms = members.map((i) => docs[i]!.q);
      const c = centroid(members.map((i) => vecs[i]!));
      // representatives: the members closest to the centroid (real questions, verbatim after minimisation)
      const reps = [...members].sort((a, b) => cos(vecs[b]!, c) - cos(vecs[a]!, c) || a - b).slice(0, 3);
      const sources = new Set(ms.map((m) => m.sourceKey)).size;
      const dates = ms
        .map((m) => m.at)
        .filter((d): d is string => !!d)
        .sort();
      const kinds = ms.reduce<Record<string, number>>((a, m) => ((a[m.kind] = (a[m.kind] ?? 0) + 1), a), {});
      const kind = Object.entries(kinds).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
      const size = ms.length;
      const limitations = [
        `${size} of ${N} questions collected from ${sourcesDescription}${dates.length ? ` between ${dates[0]!.slice(0, 10)} and ${dates[dates.length - 1]!.slice(0, 10)}` : " (dates unknown)"}, from ${sources} distinct source${sources === 1 ? "" : "s"}.`,
        "A sample, not a measure of the whole market.",
        size < 4 ? "Too few examples to call this recurring." : "",
        sources < 2 ? "All from one source: may reflect one audience or one thread." : "",
      ]
        .filter(Boolean)
        .join(" ");
      return {
        label: docs[reps[0]!]!.q.text.slice(0, 160),
        kind,
        questionIds: ms.map((m) => m.id),
        representativeIds: reps.map((i) => docs[i]!.q.id),
        size,
        sampleSize: N,
        sourceCount: sources,
        firstAt: dates[0] ?? null,
        lastAt: dates[dates.length - 1] ?? null,
        languages: [...new Set(ms.map((m) => m.language).filter((l): l is string => !!l))],
        confidence: confidenceOf(size, sources),
        limitations,
        method,
      } satisfies QuestionCluster;
    })
    .sort((a, b) => b.size - a.size || b.sourceCount - a.sourceCount || a.label.localeCompare(b.label));
}

/** Lexical clustering (no model). */
export function clusterQuestions(qs: ClusterInput[], opts: { threshold?: number; sourcesDescription?: string } = {}): QuestionCluster[] {
  const t = opts.threshold ?? 0.3;
  return summarizeClusters(qs, lexicalGroups(qs, t), `lexical-tfidf@${t}`, opts.sourcesDescription);
}
