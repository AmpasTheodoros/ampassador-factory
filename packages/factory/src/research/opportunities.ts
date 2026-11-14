import { z } from "zod";
import { DomainError } from "@aaf/core";
import type { ModelRouter } from "@aaf/brain";
import { GENERIC, shortLine, wordCount, type ModelInfo } from "../script";
import { terms } from "./cluster";

/**
 * Module D: the content opportunity engine. Claude (through the budgeted router) is the strategist: it may only cite
 * evidence ids it was given, and everything that can be measured is recomputed here instead of being taken from the
 * model (frequency, confidence, freshness, evidence quality). Ranking never uses absolute views; virality is not a
 * factor. Without a model, opportunities are ASSEMBLED deterministically and labelled so.
 */

export const STYLE_CHOICES = ["basic_motion", "animated_data", "saas_demo"] as const;
export interface CtxCluster {
  id: string;
  label: string;
  kind: string;
  size: number;
  sampleSize: number;
  sourceCount: number;
  confidence: "low" | "medium" | "high";
  lastAt: string | null;
  quotes: { text: string; url: string | null; label: string }[];
}
export interface CtxItem {
  id: string;
  platform: string;
  url: string | null;
  hook: string;
  hookType: string;
  structure: string;
  format: string;
  lengthBucket: string;
  cta: string | null;
  topics: string[];
  performance: string;
  hasMetrics: boolean;
  publishedAt: string | null;
  observedAt: string;
}
export interface CtxInternal {
  id: string;
  title: string;
  text: string;
  source: string;
}
export interface OppContext {
  market: string;
  audience: string;
  topics: string[];
  language: string;
  periodDays: number;
  now: Date;
  clusters: CtxCluster[];
  items: CtxItem[];
  internal: CtxInternal[];
}

export type EvidenceRef =
  | {
      kind: "cluster";
      id: string;
      label: string;
      size: number;
      sampleSize: number;
      sourceCount: number;
      confidence: string;
      quotes: CtxCluster["quotes"];
    }
  | {
      kind: "item";
      id: string;
      platform: string;
      url: string | null;
      hook: string;
      performance: string;
      observedAt: string;
      publishedAt: string | null;
    }
  | { kind: "internal"; id: string; title: string; text: string; source: string };

export interface Opportunity {
  topic: string;
  audience: string;
  problem: string;
  evidence: EvidenceRef[];
  pattern: string;
  angle: string;
  hook: string;
  format: string;
  styleTemplate: (typeof STYLE_CHOICES)[number];
  confidence: "low" | "medium" | "high";
  uncertainty: string;
  commercialReason: string;
  score: number;
  scoreParts: Record<string, number | string>;
}

/**
 * What the model must return. Lengths and ranges are NOT in the schema: provider-side structured output does not
 * enforce maxLength or minimum/maximum, so one slightly long field would void the whole answer. They are enforced
 * below instead (text clipped, judgements clamped to 1-5, at most 7 opportunities).
 */
const Ai = z.object({
  opportunities: z
    .array(
      z.object({
        topic: z.string(),
        audience: z.string(),
        problem: z.string(),
        clusterIds: z.array(z.string()),
        itemIds: z.array(z.string()),
        internalIds: z.array(z.string()),
        pattern: z.string(),
        angle: z.string(),
        hook: z.string(),
        format: z.string(),
        style: z.enum(STYLE_CHOICES),
        commercialReason: z.string(),
        uncertainty: z.string(),
        relevance: z.number(),
        importance: z.number(),
        originality: z.number(),
      }),
    )
    .min(1),
});
type AiOpp = z.infer<typeof Ai>["opportunities"][number];
const judged = (n: number) => Math.min(5, Math.max(1, Math.round(Number.isFinite(n) ? n : 3)));
const clipped = (s: string, n: number) => s.trim().slice(0, n);
/** Applies the limits the provider does not enforce. The hook is only trimmed: its length is checked, never cut. */
export function boundAiOpportunity(o: AiOpp): AiOpp {
  return {
    ...o,
    topic: clipped(o.topic, 120),
    audience: clipped(o.audience, 160),
    problem: clipped(o.problem, 300),
    clusterIds: o.clusterIds.slice(0, 4),
    itemIds: o.itemIds.slice(0, 5),
    internalIds: o.internalIds.slice(0, 3),
    pattern: clipped(o.pattern, 240),
    angle: clipped(o.angle, 300),
    hook: o.hook.trim(),
    format: clipped(o.format, 120),
    commercialReason: clipped(o.commercialReason, 300),
    uncertainty: clipped(o.uncertainty, 300),
    relevance: judged(o.relevance),
    importance: judged(o.importance),
    originality: judged(o.originality),
  };
}

const SYSTEM = `You are the content strategist for an independent AI implementation partner. From the evidence below, propose short-form video opportunities.
Rules:
- Cite ONLY ids that appear in the evidence (C* = customer question clusters, M* = observed market posts, E* = our own approved work evidence). Never invent ids, numbers, clients, results or quotes.
- Every opportunity must cite at least one C or M id AND at least one E id: the angle must come from OUR work, not from copying a competitor.
- Rank customer problems over trends. A post's view count alone is never a reason; "viral" is not a reason.
- Small clusters (size 1-3) are weak signals: say so in uncertainty.
- hook: one concrete spoken line of at most 12 words, no question like "Did you know".
- pattern: what the observed posts do (hook type, structure, length, CTA) in plain words, or "no market pattern observed" if no M id is cited.
- relevance/importance/originality are your 1-5 judgements of audience relevance, problem importance and our ability to add original value.
- No generic motivation ("unlock potential", "game-changer", "level up").
- Be terse: every text field is one short sentence (problem, angle, pattern, commercialReason, uncertainty under 25 words each).`;

const idOf = (prefix: string, i: number) => `${prefix}${i + 1}`;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The prompt's evidence block, bounded so it fits the router's input ceiling (it truncates silently past 8000 chars). */
export function evidenceBlock(c: OppContext, maxChars = 7200): { text: string; ids: Map<string, EvidenceRef> } {
  const ids = new Map<string, EvidenceRef>();
  const lines: string[] = [];
  const add = (l: string) => {
    if ([...lines, l].join("\n").length <= maxChars) {
      lines.push(l);
      return true;
    }
    return false;
  };
  for (const [i, e] of c.internal.slice(0, 8).entries()) {
    const id = idOf("E", i);
    if (add(`${id} [own work: ${clip(e.source, 60)}] ${clip(e.title, 80)}: ${clip(e.text, 320)}`))
      ids.set(id, { kind: "internal", id: e.id, title: e.title, text: e.text.slice(0, 600), source: e.source });
  }
  for (const [i, q] of c.clusters.slice(0, 12).entries()) {
    const id = idOf("C", i);
    const quotes = q.quotes
      .slice(0, 2)
      .map((x) => `"${clip(x.text, 120)}"`)
      .join(" / ");
    if (
      add(
        `${id} [${q.kind}, ${q.size} of ${q.sampleSize} collected questions, ${q.sourceCount} sources, confidence ${q.confidence}] ${quotes}`,
      )
    )
      ids.set(id, {
        kind: "cluster",
        id: q.id,
        label: q.label,
        size: q.size,
        sampleSize: q.sampleSize,
        sourceCount: q.sourceCount,
        confidence: q.confidence,
        quotes: q.quotes.slice(0, 3),
      });
  }
  for (const [i, it] of c.items.slice(0, 20).entries()) {
    const id = idOf("M", i);
    if (
      add(
        `${id} [${it.platform}, ${it.format}${it.lengthBucket !== "unknown" ? ` ${it.lengthBucket}` : ""}, hook ${it.hookType}, structure ${it.structure}, cta ${it.cta ?? "none"}, ${it.performance}] "${clip(it.hook, 120)}"`,
      )
    )
      ids.set(id, {
        kind: "item",
        id: it.id,
        platform: it.platform,
        url: it.url,
        hook: it.hook,
        performance: it.performance,
        observedAt: it.observedAt,
        publishedAt: it.publishedAt,
      });
  }
  return { text: lines.join("\n"), ids };
}

const CONF = { low: 1, medium: 2, high: 3 } as const;
const CONF_NAME = ["low", "low", "medium", "high"] as const;
const days = (a: Date, iso: string | null) => (iso ? (a.getTime() - new Date(iso).getTime()) / 86_400_000 : Infinity);

/**
 * Scores what CAN be measured from the evidence itself. Weights: relevance .25, importance .25, evidence quality .25,
 * originality .15, freshness .10. Model judgements are labelled as such in scoreParts; views never enter.
 */
export function scoreOpportunity(
  ev: EvidenceRef[],
  judged: { relevance: number; importance: number; originality: number } | null,
  now: Date,
): { score: number; parts: Record<string, number | string>; confidence: Opportunity["confidence"] } {
  const clusters = ev.filter((e): e is Extract<EvidenceRef, { kind: "cluster" }> => e.kind === "cluster");
  const items = ev.filter((e): e is Extract<EvidenceRef, { kind: "item" }> => e.kind === "item");
  const internal = ev.filter((e) => e.kind === "internal");
  const share = clusters.length ? Math.max(...clusters.map((c) => c.size / Math.max(1, c.sampleSize))) : 0;
  const dataImportance = clusters.length ? Math.min(5, 1 + 4 * Math.min(1, share * 5)) : 1;
  const sources = new Set([...clusters.flatMap((c) => c.quotes.map((q) => q.url ?? q.label)), ...items.map((i) => i.url ?? i.id)]).size;
  const bestConf = clusters.length ? Math.max(...clusters.map((c) => CONF[c.confidence as keyof typeof CONF] ?? 1)) : 0;
  const evidenceQuality = Math.min(
    5,
    1 + bestConf + Math.min(1, sources / 4) + (items.length >= 2 ? 0.5 : 0) + (internal.length ? 0.5 : 0),
  );
  const newest = Math.min(...[...items.map((i) => days(now, i.publishedAt ?? i.observedAt))], Infinity);
  const freshness = newest <= 14 ? 5 : newest <= 45 ? 3 : clusters.length ? 3 : 1;
  const relevance = judged?.relevance ?? 3;
  const importance = judged ? (judged.importance + dataImportance) / 2 : dataImportance;
  const originality = internal.length ? (judged?.originality ?? 3) : 1;
  const score =
    Math.round((0.25 * relevance + 0.25 * importance + 0.25 * evidenceQuality + 0.15 * originality + 0.1 * freshness) * 100) / 100;
  // confidence: the best customer-question evidence, lowered when nothing but market posts supports it
  let conf = bestConf || (items.length >= 3 ? 2 : 1);
  if (!internal.length) conf = Math.min(conf, 1);
  return {
    score,
    confidence: CONF_NAME[conf]!,
    parts: {
      relevance,
      importance: Math.round(importance * 100) / 100,
      evidenceQuality: Math.round(evidenceQuality * 100) / 100,
      originality,
      freshness,
      judgedBy: judged ? "relevance/originality and half of importance are the model's 1-5 judgement" : "no model: neutral relevance (3)",
      virality: "not used",
    },
  };
}

function validEvidence(ids: Map<string, EvidenceRef>, cited: string[]): { refs: EvidenceRef[]; unknown: string[] } {
  const refs: EvidenceRef[] = [];
  const unknown: string[] = [];
  for (const id of new Set(cited)) {
    const r = ids.get(id);
    if (r) refs.push(r);
    else unknown.push(id);
  }
  return { refs, unknown };
}

export interface EngineResult {
  opportunities: Opportunity[];
  rejected: { topic: string; reason: string }[];
  origin: "ai_strategist" | "assembled";
  model: ModelInfo | null;
}

const rank = (os: Opportunity[]) => [...os].sort((a, b) => b.score - a.score || a.topic.localeCompare(b.topic));

export async function strategistOpportunities(router: ModelRouter, ws: string, c: OppContext, want = 5): Promise<EngineResult> {
  if (!c.internal.length) throw new DomainError("invalid_input", "Add and approve at least one piece of your own work evidence first");
  if (!c.clusters.length && !c.items.length) throw new DomainError("invalid_input", "Collect market content or customer questions first");
  const { text, ids } = evidenceBlock(c);
  const user = [
    `MARKET: ${c.market}`,
    `AUDIENCE: ${c.audience}`,
    `TOPICS: ${c.topics.join(", ")}`,
    `LANGUAGE OF THE VIDEOS: ${c.language}`,
    `PROPOSE ${want} DISTINCT OPPORTUNITIES FOR NEXT WEEK.`,
    `EVIDENCE (research period ${c.periodDays} days; observed ${c.now.toISOString().slice(0, 10)}):`,
    text,
  ].join("\n");
  const r = await router.structured(ws, "draft", "hybrid", { system: SYSTEM, user, maxOutputTokens: 6000, timeoutMs: 55_000 }, Ai);
  const out: Opportunity[] = [];
  const rejected: EngineResult["rejected"] = [];
  for (const o of r.value.opportunities.slice(0, 7).map(boundAiOpportunity)) {
    const { refs, unknown } = validEvidence(ids, [...o.clusterIds, ...o.itemIds, ...o.internalIds]);
    const reason = unknown.length
      ? `cited evidence that does not exist (${unknown.join(", ")})`
      : !refs.some((e) => e.kind === "internal")
        ? "no own-work evidence cited"
        : !refs.some((e) => e.kind !== "internal")
          ? "no market or customer evidence cited"
          : wordCount(o.hook) > 12
            ? "hook longer than 12 words"
            : GENERIC.test(`${o.hook} ${o.angle}`)
              ? "generic motivational wording"
              : null;
    if (reason) {
      rejected.push({ topic: o.topic, reason });
      continue;
    }
    const s = scoreOpportunity(refs, o, c.now);
    out.push({
      topic: o.topic,
      audience: o.audience || c.audience,
      problem: o.problem,
      evidence: refs,
      pattern: o.pattern,
      angle: o.angle,
      hook: o.hook,
      format: o.format,
      styleTemplate: o.style,
      confidence: s.confidence,
      uncertainty: o.uncertainty,
      commercialReason: o.commercialReason,
      score: s.score,
      scoreParts: s.parts,
    });
  }
  return {
    opportunities: rank(out),
    rejected,
    origin: "ai_strategist",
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

const overlap = (a: string, b: string) => {
  const x = new Set(terms(a));
  return terms(b).filter((w) => x.has(w)).length;
};
const mostCommon = (xs: string[]) =>
  Object.entries(xs.reduce<Record<string, number>>((a, x) => ((a[x] = (a[x] ?? 0) + 1), a), {})).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )[0]?.[0];

/**
 * No model: one opportunity per leading question cluster (largest first), paired with the own-work evidence that shares
 * the most words with it and the observed posts on the same terms. Everything is quoted, nothing is written.
 */
export function assembleOpportunities(c: OppContext, want = 5): EngineResult {
  if (!c.internal.length) throw new DomainError("invalid_input", "Add and approve at least one piece of your own work evidence first");
  if (!c.clusters.length)
    throw new DomainError("invalid_input", "Collect customer questions first (assembling without AI starts from question clusters)");
  const { ids } = evidenceBlock(c, 100_000);
  const byId = (kind: EvidenceRef["kind"], id: string) => [...ids.values()].find((e) => e.kind === kind && e.id === id)!;
  const out: Opportunity[] = [];
  for (const cl of c.clusters.slice(0, want)) {
    const own = [...c.internal]
      .map((e) => ({ e, n: overlap(`${e.title} ${e.text}`, `${cl.label} ${cl.quotes.map((q) => q.text).join(" ")}`) }))
      .sort((a, b) => b.n - a.n)[0]!;
    const matching = c.items.filter((it) => overlap(`${it.hook} ${it.topics.join(" ")}`, cl.label) > 0).slice(0, 3);
    const refs: EvidenceRef[] = [byId("cluster", cl.id), byId("internal", own.e.id), ...matching.map((m) => byId("item", m.id))].filter(
      Boolean,
    );
    const s = scoreOpportunity(refs, null, c.now);
    const pat = matching.length
      ? `Observed posts on this: ${mostCommon(matching.map((m) => m.hookType))} hooks, ${mostCommon(matching.map((m) => m.structure))} structure, ${mostCommon(matching.map((m) => m.lengthBucket))} (n=${matching.length})`
      : "no market pattern observed for this question";
    const hook = shortLine(cl.label.replace(/\?+$/, ""), 70).split(/\s+/).slice(0, 12).join(" ");
    out.push({
      topic: shortLine(cl.label, 100),
      audience: c.audience,
      problem: `${cl.kind === "question" ? "Customers ask" : `Customers express a ${cl.kind}`}: "${shortLine(cl.label, 140)}"`,
      evidence: refs,
      pattern: pat,
      angle: `Answer it from our own work: ${shortLine(own.e.title, 90)}`,
      hook: hook.endsWith("?") ? hook : `${hook}?`,
      format: matching.length
        ? `short ${mostCommon(matching.map((m) => m.format))} (${mostCommon(matching.map((m) => m.lengthBucket))})`
        : "short video, 20-30s",
      styleTemplate: "basic_motion",
      confidence: s.confidence,
      uncertainty: [
        "Assembled without AI: the pairing with your evidence is by shared words and needs your judgement.",
        own.n === 0 ? "No shared words between this question and your evidence: check that the evidence really answers it." : "",
        cl.size < 4 ? `Only ${cl.size} example(s) in the sample.` : "",
      ]
        .filter(Boolean)
        .join(" "),
      commercialReason: `${cl.size} of ${cl.sampleSize} collected questions point here; answering it shows the work to the people asking.`,
      score: s.score,
      scoreParts: s.parts,
    });
  }
  return { opportunities: rank(out), rejected: [], origin: "assembled", model: null };
}
