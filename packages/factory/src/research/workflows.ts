import { DomainError, newId } from "@aaf/core";
import type { ModelRouter } from "@aaf/brain";
import type { Row } from "@aaf/database";
import { FactoryStore } from "../store";
import { createScript, type User } from "../workflows";
import { LANGUAGES, PLATFORMS, type ScriptBrief } from "../script";
import { ResearchStore } from "./store";
import { ACTORS, NORMALIZE, TERMINAL, actorInput, estimateUsd, type ApifyClient } from "./apify";
import { parseItemsImport, parseQuestionsImport } from "./manual";
import { extractQuestions } from "./questions";
import { clusterQuestions, semanticGroups, summarizeClusters } from "./cluster";
import { analyzeSample, performanceLabel, type ItemSignals } from "./signals";
import { assembleOpportunities, strategistOpportunities, STYLE_CHOICES, type EvidenceRef, type OppContext } from "./opportunities";
import { ResearchConfigInput, LIVE_SOURCES, type LiveSource, type ObservedItem, type RawQuestion } from "./types";

/**
 * Content Intelligence workflows. Market research (live or imported) -> questions -> clusters -> opportunities ->
 * weekly plan -> a script in the existing Script Studio. Nothing here publishes or spends on media: scripts go through
 * the existing lock -> production -> approval flow.
 */
const canWrite = (u: User) => ["owner", "admin", "member"].includes(u.role);
const must = (u: User) => {
  if (!canWrite(u)) throw new DomainError("forbidden", "Viewers cannot change research");
};
const by = (u: User) => `user:${u.id}`;
async function config(rs: ResearchStore, ws: string, id: string) {
  const c = await rs.getConfig(ws, id);
  if (!c) throw new DomainError("not_found", "Research configuration not found");
  return c;
}
const strs = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);

export async function saveConfig(rs: ResearchStore, ws: string, u: User, input: ResearchConfigInput, id?: string, brandId?: string | null) {
  must(u);
  const c = ResearchConfigInput.parse(input);
  if (id) {
    if (!(await rs.updateConfig(ws, id, c))) throw new DomainError("not_found", "Research configuration not found");
    return id;
  }
  return rs.insertConfig(ws, c, by(u), brandId);
}

// ---------------------------------------------------------------- own work evidence

export async function addOwnEvidence(
  f: FactoryStore,
  ws: string,
  u: User,
  e: { title: string; text: string; source: string; url?: string | null },
) {
  must(u);
  if (
    e.text
      .trim()
      .split(/(?<=[.!?])\s+/)
      .filter((x) => x.length > 3).length < 2
  )
    throw new DomainError("invalid_input", "Write at least two sentences about the real work");
  return f.addReference(ws, {
    kind: "evidence",
    url: e.url ?? null,
    title: e.title.slice(0, 160) || "Untitled work",
    notes: e.text.slice(0, 2000),
    observations: { source: e.source.slice(0, 200) || "owner note" },
    authorized: true,
    by: by(u),
  });
}
export async function approveOwnEvidence(rs: ResearchStore, ws: string, u: User, id: string) {
  must(u);
  if (!(await rs.approveEvidence(ws, id))) throw new DomainError("bad_state", "Evidence not found or already approved");
}

// ---------------------------------------------------------------- ingestion (shared by live, manual and connected)

export interface IngestResult {
  received: number;
  stored: number;
  duplicates: number;
  skipped: number;
  questions: number;
}

async function ingest(
  rs: ResearchStore,
  ws: string,
  cfg: Row,
  runId: string,
  items: ObservedItem[],
  provenance: Record<string, unknown>,
  extraQuestions: RawQuestion[] = [],
): Promise<IngestResult> {
  const observedAt = new Date().toISOString();
  const period = Number(cfg["periodDays"]);
  const cutoff = Date.now() - period * 86_400_000;
  // outside the research period: not stored (counted as skipped); unknown dates are kept and shown as unknown
  const inPeriod = items.filter((it) => !it.publishedAt || new Date(it.publishedAt).getTime() >= cutoff);
  const signals: ItemSignals[] = analyzeSample(inPeriod, strs(cfg["topics"]));
  let stored = 0,
    dup = 0,
    qs = 0;
  const raw: (RawQuestion & { itemId: string | null })[] = [];
  for (const [i, it] of inPeriod.entries()) {
    const id = await rs.insertItem(ws, String(cfg["id"]), runId, it, signals[i]!, { ...provenance, runId }, observedAt);
    if (id) stored++;
    else dup++;
    const itemId = id ?? (await rs.itemIdByExternal(ws, String(cfg["id"]), it.platform, it.externalId));
    for (const c of it.comments)
      raw.push({
        text: c.text,
        origin: "comment",
        sourceUrl: it.sourceUrl,
        sourceLabel: `${it.platform} comment`,
        askedAt: c.at,
        language: it.language,
        itemId,
      });
  }
  for (const q of extraQuestions) raw.push({ ...q, itemId: null });
  for (const q of extractQuestions(raw))
    if (await rs.insertQuestion(ws, String(cfg["id"]), runId, q, (q as { itemId?: string | null }).itemId ?? null, observedAt)) qs++;
  return { received: items.length, stored, duplicates: dup, skipped: items.length - inPeriod.length, questions: qs };
}

// ---------------------------------------------------------------- live research (Apify)

/**
 * Starts a live run: validates permission, platform and budget (the estimate from the ACTORS price table must fit the
 * per-run budget), records the run BEFORE calling the provider, then starts it with maxTotalChargeUsd = budget so the
 * provider enforces the ceiling too. The caller commits the 'starting' row before calling `launch`.
 */
export async function planLiveRun(rs: ResearchStore, ws: string, u: User, configId: string, source: LiveSource) {
  must(u);
  if (!(LIVE_SOURCES as readonly string[]).includes(source)) throw new DomainError("invalid_input", "Unknown research source");
  const c = await config(rs, ws, configId);
  const spec = ACTORS[source];
  if (!c["permittedUseConfirmed"])
    throw new DomainError("invalid_input", "Confirm that collecting this public data is permitted for your purpose before a live run");
  if (!strs(c["platforms"]).includes(spec.platform))
    throw new DomainError("invalid_input", `${spec.platform} is not one of this configuration's platforms`);
  const budget = Number(c["budgetUsd"]);
  const { input, maxResults } = actorInput(source, {
    topics: strs(c["topics"]),
    keywords: strs(c["keywords"]),
    competitors: strs(c["competitors"]),
    periodDays: Number(c["periodDays"]),
    maxItems: Number(c["maxItems"]),
  });
  const est = estimateUsd(source, maxResults);
  if (!(budget > 0)) throw new DomainError("budget_exceeded", "Set a budget above $0 for live runs");
  if (est > budget)
    throw new DomainError(
      "budget_exceeded",
      `Estimated $${est.toFixed(2)} for up to ${maxResults} results is over the $${budget.toFixed(2)} budget: lower the item count or raise the budget`,
    );
  const runId = await rs.insertRun(ws, {
    configId,
    source,
    mode: "live",
    provider: "apify",
    actor: spec.actor,
    input: { ...input, maxResults },
    budgetUsd: budget,
    estimatedUsd: est,
    costNote: spec.priceNote,
    by: by(u),
  });
  return { runId, actor: spec.actor, input, maxResults, budgetUsd: budget, estimatedUsd: est };
}

/**
 * Calls the provider for a planned run and records its id, or records the refusal. Never throws for a provider
 * failure (a throw would roll the record back): the caller reads `ok`.
 */
export async function launchLiveRun(
  rs: ResearchStore,
  ws: string,
  runId: string,
  client: ApifyClient,
  plan: { actor: string; input: Record<string, unknown>; budgetUsd: number },
): Promise<{ ok: true; providerRunId: string } | { ok: false; error: string }> {
  let r;
  try {
    r = await client.start(plan.actor, plan.input, { maxTotalChargeUsd: plan.budgetUsd, timeoutSecs: 600 });
  } catch (e) {
    const error = (e as Error).message;
    await rs.finishRun(ws, runId, { status: "failed", error, costNote: "the provider did not start a run" });
    return { ok: false, error };
  }
  await rs.markRunStarted(ws, runId, r.id, r.defaultDatasetId);
  return { ok: true, providerRunId: r.id };
}

/** Checks a running live run; on a terminal status, ingests its dataset once (compare-and-set) and records the provider's cost. */
export async function refreshLiveRun(rs: ResearchStore, ws: string, u: User, runId: string, client: ApifyClient) {
  must(u);
  const run = await rs.getRun(ws, runId);
  if (!run) throw new DomainError("not_found", "Run not found");
  if (run["mode"] !== "live" || run["status"] !== "running" || !run["providerRunId"]) return { status: String(run["status"]) };
  const remote = await client.get(String(run["providerRunId"]));
  const terminal = TERMINAL[remote.status];
  if (!terminal) return { status: "running", provider: remote.status };
  if (!(await rs.claimRunForIngest(ws, runId))) return { status: "ingesting" };
  const cost = {
    costUsd: remote.usageTotalUsd,
    costNote: remote.usageTotalUsd === null ? "the provider did not report a charge" : "charge reported by Apify (usageTotalUsd)",
  };
  if (terminal !== "succeeded" || !remote.defaultDatasetId) {
    await rs.finishRun(ws, runId, { status: terminal, ...cost, error: remote.statusMessage ?? `provider status ${remote.status}` });
    return { status: terminal };
  }
  const cfg = await config(rs, ws, String(run["configId"]));
  const source = String(run["source"]) as LiveSource;
  const maxResults = Number((run["input"] as Record<string, unknown>)?.["maxResults"] ?? cfg["maxItems"]);
  const rows = await client.items(remote.defaultDatasetId, maxResults);
  const items = rows.map(NORMALIZE[source]).filter((x): x is ObservedItem => !!x);
  const res = await ingest(rs, ws, cfg, runId, items, {
    source,
    provider: "apify",
    actor: ACTORS[source].actor,
    providerRunId: String(run["providerRunId"]),
    datasetId: remote.defaultDatasetId,
  });
  await rs.finishRun(ws, runId, {
    status: "succeeded",
    ...cost,
    itemsReceived: rows.length,
    itemsStored: res.stored,
    duplicates: res.duplicates,
    skipped: res.skipped + (rows.length - items.length),
    questionsStored: res.questions,
  });
  return { status: "succeeded", ...res };
}

export async function abortLiveRun(rs: ResearchStore, ws: string, u: User, runId: string, client: ApifyClient) {
  must(u);
  const run = await rs.getRun(ws, runId);
  if (!run || run["status"] !== "running" || !run["providerRunId"])
    throw new DomainError("bad_state", "Only a running live run can be stopped");
  const r = await client.abort(String(run["providerRunId"]));
  await rs.finishRun(ws, runId, {
    status: "aborted",
    costUsd: r.usageTotalUsd,
    costNote: "stopped by a person; charge as reported at that moment",
    error: "stopped by a person",
  });
}

// ---------------------------------------------------------------- manual and connected imports

export async function importItems(rs: ResearchStore, ws: string, u: User, configId: string, text: string, label: string) {
  must(u);
  const cfg = await config(rs, ws, configId);
  const parsed = parseItemsImport(text, Number(cfg["maxItems"]) * 5);
  const runId = await rs.insertRun(ws, {
    configId,
    source: "manual_items",
    mode: "manual",
    input: { format: parsed.format, label: label.slice(0, 120), rows: parsed.items.length + parsed.skipped },
    status: "running",
    costNote: "manual import: no provider was called",
    by: by(u),
  });
  const res = await ingest(rs, ws, cfg, runId, parsed.items, {
    source: "manual_import",
    importedBy: by(u),
    format: parsed.format,
    label: label.slice(0, 120),
  });
  await rs.finishRun(ws, runId, {
    status: "succeeded",
    itemsReceived: res.received + parsed.skipped,
    itemsStored: res.stored,
    duplicates: res.duplicates,
    skipped: res.skipped + parsed.skipped,
    questionsStored: res.questions,
  });
  return { runId, ...res };
}

export async function importQuestions(rs: ResearchStore, ws: string, u: User, configId: string, text: string, label: string) {
  must(u);
  const cfg = await config(rs, ws, configId);
  const raw = parseQuestionsImport(text, label);
  const runId = await rs.insertRun(ws, {
    configId,
    source: "manual_questions",
    mode: "manual",
    input: { label: label.slice(0, 120), lines: raw.length },
    status: "running",
    costNote: "manual import: no provider was called",
    by: by(u),
  });
  const res = await ingest(rs, ws, cfg, runId, [], { source: "manual_import", importedBy: by(u) }, raw);
  await rs.finishRun(ws, runId, {
    status: "succeeded",
    itemsReceived: raw.length,
    questionsStored: res.questions,
    skipped: raw.length - res.questions,
  });
  return { runId, received: raw.length, questions: res.questions };
}

/** Our own inbox (already in this workspace): question sentences only, contact names and addresses are not read. */
export async function importInbox(rs: ResearchStore, ws: string, u: User, configId: string) {
  must(u);
  const cfg = await config(rs, ws, configId);
  const rows = await rs.inboxTexts(ws);
  const runId = await rs.insertRun(ws, {
    configId,
    source: "inbox",
    mode: "connected",
    input: { messages: rows.length },
    status: "running",
    costNote: "workspace inbox: no provider was called",
    by: by(u),
  });
  const raw: RawQuestion[] = rows.map((r) => ({
    text: String(r.text),
    origin: "inbox",
    sourceUrl: null,
    sourceLabel: "our inbox",
    askedAt: new Date(String(r.createdAt)).toISOString(),
  }));
  const res = await ingest(rs, ws, cfg, runId, [], { source: "inbox" }, raw);
  await rs.finishRun(ws, runId, { status: "succeeded", itemsReceived: rows.length, questionsStored: res.questions });
  return { runId, messages: rows.length, questions: res.questions };
}

// ---------------------------------------------------------------- clusters

/**
 * Re-groups all questions of a configuration. "ai": Claude partitions the ids (falls back to lexical, and says so, when
 * the questions do not fit one prompt); "lexical": deterministic, no model.
 */
export async function reclusterQuestions(
  rs: ResearchStore,
  ws: string,
  u: User,
  configId: string,
  mode: "ai" | "lexical" = "lexical",
  router?: ModelRouter,
) {
  must(u);
  await config(rs, ws, configId);
  const qs = await rs.listQuestions(ws, configId);
  const runs = new Set(qs.map((q) => String(q["origin"])));
  const input = qs.map((q) => ({
    id: String(q["id"]),
    text: String(q["text"]),
    kind: String(q["kind"]),
    sourceKey: String(q["sourceUrl"] ?? q["sourceLabel"]),
    at: q["askedAt"] ? new Date(String(q["askedAt"])).toISOString() : new Date(String(q["observedAt"])).toISOString(),
    language: (q["language"] as string) ?? null,
  }));
  const desc =
    [...runs].map((r) => (r === "comment" ? "public comments" : r === "inbox" ? "our inbox" : "manual imports")).join(", ") || "no sources";
  let clusters = null;
  let model = null;
  if (mode === "ai") {
    if (!router?.available()) throw new DomainError("no_provider", "No model is configured. Use the lexical grouping instead.");
    const sem = await semanticGroups(router, ws, input);
    if (sem) {
      clusters = summarizeClusters(input, sem.groups, `claude-partition:${sem.model.model}`, desc);
      model = sem.model;
    }
  }
  clusters ??= clusterQuestions(input, { sourcesDescription: desc });
  await rs.replaceClusters(ws, configId, clusters);
  return { clusters: clusters.length, method: clusters[0]?.method ?? "none", model, fellBack: mode === "ai" && !model };
}

// ---------------------------------------------------------------- opportunities and the weekly plan

/** Monday of the coming week (UTC), as YYYY-MM-DD. */
export function nextWeekOf(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7));
  return d.toISOString().slice(0, 10);
}

export async function opportunityContext(rs: ResearchStore, ws: string, configId: string, now = new Date()): Promise<OppContext> {
  const cfg = await config(rs, ws, configId);
  const qs = new Map((await rs.listQuestions(ws, configId)).map((q) => [String(q["id"]), q]));
  const clusters = (await rs.listClusters(ws, configId)).map((c) => ({
    id: String(c["id"]),
    label: String(c["label"]),
    kind: String(c["kind"]),
    size: Number(c["size"]),
    sampleSize: Number(c["sampleSize"]),
    sourceCount: Number(c["sourceCount"]),
    confidence: String(c["confidence"]) as "low" | "medium" | "high",
    lastAt: c["lastAt"] ? String(c["lastAt"]) : null,
    quotes: strs(c["representativeIds"])
      .map((id) => qs.get(id))
      .filter((q): q is Row => !!q)
      .map((q) => ({ text: String(q["text"]), url: (q["sourceUrl"] as string) ?? null, label: String(q["sourceLabel"]) })),
  }));
  const items = (await rs.listItems(ws, configId, 200)).map((it) => {
    const s = (it["signals"] ?? {}) as ItemSignals;
    const m = (it["metrics"] ?? {}) as Record<string, number>;
    return {
      id: String(it["id"]),
      platform: String(it["platform"]),
      url: (it["sourceUrl"] as string) ?? null,
      hook: s.hook ?? "",
      hookType: s.hookType ?? "none",
      structure: s.structure ?? "unknown",
      format: String(it["format"]),
      lengthBucket: s.lengthBucket ?? "unknown",
      cta: s.cta ?? null,
      topics: s.topics ?? [],
      performance: performanceLabel({ relativeToCreator: s.relativeToCreator ?? null, engagementPerView: s.engagementPerView ?? null }),
      hasMetrics: Object.keys(m).length > 0,
      publishedAt: it["publishedAt"] ? new Date(String(it["publishedAt"])).toISOString() : null,
      observedAt: new Date(String(it["observedAt"])).toISOString(),
    };
  });
  // items that carry a topic match and known metrics first; never ordered by absolute views
  items.sort((a, b) => Number(b.topics.length > 0) - Number(a.topics.length > 0) || Number(b.hasMetrics) - Number(a.hasMetrics));
  const internal = (await rs.listEvidence(ws))
    .filter((e) => e["verifiedAt"])
    .map((e) => ({
      id: String(e["id"]),
      title: String(e["title"]),
      text: String(e["notes"]),
      source: String((e["observations"] as Record<string, string>)?.["source"] ?? "owner note"),
    }));
  return {
    market: String(cfg["market"]),
    audience: String(cfg["audience"]),
    topics: strs(cfg["topics"]),
    language: strs(cfg["languages"])[0] ?? "en",
    periodDays: Number(cfg["periodDays"]),
    now,
    clusters,
    items,
    internal,
  };
}

export async function generateOpportunities(
  rs: ResearchStore,
  ws: string,
  u: User,
  configId: string,
  mode: "ai" | "assemble",
  router?: ModelRouter,
  now = new Date(),
) {
  must(u);
  const ctx = await opportunityContext(rs, ws, configId, now);
  let res;
  if (mode === "ai") {
    if (!router?.available()) throw new DomainError("no_provider", "No model is configured. Use “Assemble without AI” instead.");
    res = await strategistOpportunities(router, ws, ctx, 5);
  } else res = assembleOpportunities(ctx, 5);
  if (!res.opportunities.length)
    throw new DomainError(
      "llm_ungrounded",
      `No opportunity passed validation (${res.rejected.map((r) => r.reason).join("; ") || "none returned"})`,
    );
  const batchId = newId();
  const ids = await rs.insertOpportunities(
    ws,
    configId,
    { batchId, weekOf: nextWeekOf(now), origin: res.origin, model: res.model, by: by(u) },
    res.opportunities,
  );
  return { batchId, ids, rejected: res.rejected, origin: res.origin };
}

export async function editOpportunity(
  rs: ResearchStore,
  ws: string,
  u: User,
  id: string,
  p: { hook?: string; angle?: string; topic?: string; styleTemplate?: string; format?: string },
) {
  must(u);
  const o = await rs.getOpportunity(ws, id);
  if (!o) throw new DomainError("not_found", "Opportunity not found");
  if (o["status"] === "scripted") throw new DomainError("bad_state", "This opportunity already has a script; edit the script instead");
  if (p.styleTemplate && !(STYLE_CHOICES as readonly string[]).includes(p.styleTemplate))
    throw new DomainError("invalid_input", "Unknown style");
  if (p.hook !== undefined && (!p.hook.trim() || p.hook.trim().split(/\s+/).length > 12))
    throw new DomainError("invalid_input", "The hook needs 1 to 12 words");
  await rs.updateOpportunity(ws, id, { ...p, hook: p.hook?.trim().slice(0, 100), by: by(u) });
}

/** proposed -> planned (at most 5 per week) / rejected; planned -> proposed. */
export async function setOpportunityStatus(
  rs: ResearchStore,
  ws: string,
  u: User,
  id: string,
  status: "planned" | "rejected" | "proposed",
) {
  must(u);
  const o = await rs.getOpportunity(ws, id);
  if (!o) throw new DomainError("not_found", "Opportunity not found");
  if (o["status"] === "scripted") throw new DomainError("bad_state", "This opportunity already has a script");
  if (status === "planned") {
    const week = String(o["weekOf"]).slice(0, 10);
    const planned = (await rs.listOpportunities(ws, String(o["configId"]))).filter(
      (x) => ["planned", "scripted"].includes(String(x["status"])) && String(x["weekOf"]).slice(0, 10) === week && x["id"] !== id,
    ).length;
    if (planned >= 5) throw new DomainError("invalid_input", "The weekly plan holds at most 5 videos");
  }
  await rs.updateOpportunity(ws, id, { status, by: by(u) });
}

/**
 * Hand-off to the Script Studio: the opportunity's (possibly edited) hook becomes the idea, our own approved evidence
 * is e1, and every cited customer question and market post becomes evidence e2.. with its URL, so the script keeps its
 * research sources through every version. The script is a DRAFT: it still has to be locked, produced and approved.
 */
export async function scriptFromOpportunity(
  rs: ResearchStore,
  f: FactoryStore,
  ws: string,
  u: User,
  id: string,
  o: { mode: "ai" | "assemble"; platform: ScriptBrief["platform"]; language: ScriptBrief["language"]; durationSec: number; cta?: string },
  router?: ModelRouter,
) {
  must(u);
  const opp = await rs.getOpportunity(ws, id);
  if (!opp) throw new DomainError("not_found", "Opportunity not found");
  if (opp["status"] === "scripted" && opp["scriptId"]) throw new DomainError("bad_state", "A script already exists for this opportunity");
  if (opp["status"] === "rejected") throw new DomainError("bad_state", "This opportunity was rejected");
  if (!(PLATFORMS as readonly string[]).includes(o.platform) || !(LANGUAGES as readonly string[]).includes(o.language))
    throw new DomainError("invalid_input", "Choose a platform and language");
  const ev = (opp["evidence"] ?? []) as EvidenceRef[];
  const own = ev.filter((e): e is Extract<EvidenceRef, { kind: "internal" }> => e.kind === "internal");
  if (!own.length)
    throw new DomainError("invalid_input", "This opportunity cites none of your own evidence, so a script would have nothing true to say");
  // the cited own evidence must still exist and be approved
  const approved = new Set((await rs.listEvidence(ws)).filter((e) => e["verifiedAt"]).map((e) => String(e["id"])));
  const usable = own.filter((e) => approved.has(e.id));
  if (!usable.length) throw new DomainError("invalid_input", "The own-work evidence this opportunity cites is no longer approved");
  const sources: NonNullable<ScriptBrief["sources"]> = [];
  for (const e of ev) {
    if (e.kind === "cluster")
      sources.push({
        id: "",
        text: `Customer ${e.size === 1 ? "question" : `questions (${e.size} of ${e.sampleSize} collected, ${e.sourceCount} sources, confidence ${e.confidence})`}: ${e.quotes.map((q) => `"${q.text}"`).join(" / ")}`,
        source: ([...new Set(e.quotes.map((q) => q.url).filter(Boolean))].join(" ") || e.quotes[0]?.label || "research").slice(0, 200),
      });
    if (e.kind === "item")
      sources.push({
        id: "",
        text: `Observed ${e.platform} post (${e.performance}): "${e.hook}"`,
        source: (e.url ?? `${e.platform} post`).slice(0, 200),
      });
  }
  const brief: ScriptBrief = {
    idea: String(opp["hook"]),
    evidence: usable
      .map((e) => e.text)
      .join(" ")
      .slice(0, 3000),
    evidenceSource: usable
      .map((e) => e.source)
      .join("; ")
      .slice(0, 200),
    audience: String(opp["audience"]).slice(0, 160),
    objective: "credibility",
    platform: o.platform,
    language: o.language,
    durationSec: Math.min(90, Math.max(10, o.durationSec)),
    cta: o.cta,
    hook: String(opp["hook"]),
    sources: sources.slice(0, 11),
  };
  const r = await createScript(f, ws, u, brief, o.mode, router, null, id);
  await rs.updateOpportunity(ws, id, { status: "scripted", scriptId: r.id, by: by(u) });
  return r.id;
}
