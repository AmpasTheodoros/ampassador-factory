import Link from "next/link";
import { apifyUnavailable } from "@aaf/jobs";
import {
  ResearchStore,
  ACTORS,
  RESEARCH_PLATFORMS,
  STYLE_CHOICES,
  LANGUAGES,
  PLATFORMS,
  METRIC_KEYS,
  actorInput,
  estimateUsd,
  performanceLabel,
  template,
  type ItemSignals,
  type EvidenceRef,
  type LiveSource,
} from "@aaf/factory";
import type { Row } from "@aaf/database";
import { withApp } from "@/lib/runtime";
import { brandContext } from "@/lib/brands";
import { runtimeEnv } from "@/lib/services";
import { Meter, Badge, Card, Empty, StatusBadge, fmt } from "@/components/ui";
import { Icon, IconTile } from "@/components/icons";
import {
  saveResearchConfigAction,
  addEvidenceAction,
  approveEvidenceAction,
  startLiveRunAction,
  refreshRunAction,
  abortRunAction,
  importItemsAction,
  importQuestionsAction,
  importInboxAction,
  deleteQuestionAction,
  clusterAction,
  generateOpportunitiesAction,
  editOpportunityAction,
  opportunityStatusAction,
  scriptFromOpportunityAction,
} from "@/lib/research-actions";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const strs = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
const CONF_TONE = { high: "good", medium: "warn", low: "bad" } as const;
const SAVED: Record<string, string> = {
  config: "Configuration saved.",
  evidence: "Evidence saved.",
  run: "Live run started at the provider. Check its status below.",
  refreshed: "Run status checked.",
  stopped: "Run stopped.",
  imported: "Import finished. See the run below.",
  removed: "Question removed.",
  clustered: "Questions regrouped.",
  generated: "Opportunities generated.",
  opportunity: "Opportunity updated.",
  plan: "Weekly plan updated.",
};
const usd = (v: unknown) => (v === null || v === undefined ? null : `$${Number(v).toFixed(Number(v) < 0.1 ? 4 : 2)}`);
const tally = (xs: string[]) =>
  Object.entries(xs.reduce<Record<string, number>>((a, x) => ((a[x] = (a[x] ?? 0) + 1), a), {}))
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k.replaceAll("_", " ")} ${n}`)
    .join(" · ");

/** Picks out counts such as "12 of 21 lines" in a record's own text (display only; the words are unchanged). */
function Counts({ text }: { text: string }) {
  const parts = text.split(/(\b\d[\d,.]*\s+of\s+\d[\d,.]*(?:\s+[a-z]+)?)/);
  return <>{parts.map((x, i) => (i % 2 ? <span key={i} className="hl">{x}</span> : x))}</>;
}

export default async function Research({
  searchParams,
}: {
  searchParams: Promise<{ config?: string; error?: string; saved?: string; rejected?: string; edit?: string }>;
}) {
  const sp = await searchParams;
  const d = await withApp(async (app) => {
    const rs = new ResearchStore(app.store.db);
    const configs = await rs.listConfigs(app.workspaceId, String((await brandContext(app)).brand["id"]));
    const cfg = sp.config === "new" ? undefined : (configs.find((c) => c["id"] === sp.config) ?? configs[0]);
    const id = cfg ? String(cfg["id"]) : null;
    return {
      configs,
      cfg,
      evidence: await rs.listEvidence(app.workspaceId),
      runs: id ? await rs.listRuns(app.workspaceId, id) : [],
      items: id ? await rs.listItems(app.workspaceId, id, 200) : [],
      questions: id ? await rs.listQuestions(app.workspaceId, id) : [],
      clusters: id ? await rs.listClusters(app.workspaceId, id) : [],
      opps: id ? await rs.listOpportunities(app.workspaceId, id) : [],
      live: apifyUnavailable(runtimeEnv(), app.workspaceId),
      ai: app.router.available(),
      canWrite: app.role !== "viewer",
    };
  });
  const cfg = d.cfg;
  const configId = cfg ? String(cfg["id"]) : "";
  const editing = !cfg || sp.config === "new" || sp.edit === "1";
  const approved = d.evidence.filter((e) => e["verifiedAt"]);
  const qById = new Map(d.questions.map((q) => [String(q["id"]), q]));
  const latestWeek = d.opps[0] ? String(d.opps[0]["weekOf"]).slice(0, 10) : null;
  const weekOpps = d.opps.filter((o) => String(o["weekOf"]).slice(0, 10) === latestWeek);
  // each generation is a batch; open proposals from an earlier batch of the same week are superseded by the newest one
  // (shown as a count, never deleted), so generating again does not stack duplicates
  const openWeek = weekOpps.filter((o) => o["status"] === "proposed");
  const newestBatch = openWeek.reduce<{ id: string; at: number } | null>((m, o) => {
    const at = new Date(o["createdAt"] as string | Date).getTime() || 0;
    return !m || at > m.at ? { id: String(o["batchId"]), at } : m;
  }, null);
  const proposed = openWeek.filter((o) => !newestBatch || String(o["batchId"]) === newestBatch.id).sort((a, b) => Number(b["score"]) - Number(a["score"]));
  const supersededCount = openWeek.length - proposed.length;
  const plan = weekOpps.filter((o) => ["planned", "scripted"].includes(String(o["status"])));
  const rejected = weekOpps.filter((o) => o["status"] === "rejected");
  const running = d.runs.some((r) => ["starting", "running", "ingesting"].includes(String(r["status"])));
  const sig = (it: Row) => (it["signals"] ?? {}) as ItemSignals;

  return (
    <div className="studio space-y-4">
      {sp.error && (
        <p role="alert" className="rounded-md border border-[var(--bad)] p-3 text-sm text-[var(--bad)]">
          {sp.error}
        </p>
      )}
      {sp.saved && SAVED[sp.saved] && (
        <p role="status" className="rounded-md border border-[var(--accent)] p-3 text-sm">
          {SAVED[sp.saved]}
        </p>
      )}
      {sp.rejected && (
        <p role="status" className="rounded-md border border-[var(--warn)] p-3 text-sm">
          Discarded because they failed validation: {sp.rejected}
        </p>
      )}

      {/* 1. configuration */}
      <Card
        title="1 · Research configuration"
        right={
          d.configs.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {d.configs.map((c) => (
                <Link prefetch={false}
                  key={String(c["id"])}
                  href={`/factory/research?config=${c["id"]}`}
                  className={`rounded px-2 py-1 ${c["id"] === configId ? "bg-[var(--line)]" : ""}`}
                >
                  {String(c["name"])}
                </Link>
              ))}
              {d.canWrite && (
                <Link prefetch={false} href="/factory/research?config=new" className="rounded px-2 py-1">
                  + New
                </Link>
              )}
            </div>
          )
        }
      >
        {cfg && !editing && (
          <div className="space-y-1 text-sm">
            <p>
              <b>{String(cfg["market"])}</b> · for {String(cfg["audience"])}
            </p>
            <dl className="facts pt-2">
              {(
                [
                  ["Topics", strs(cfg["topics"]).join(", ")],
                  ["Keywords", strs(cfg["keywords"]).join(", ") || "none"],
                  ["Competitors/creators", strs(cfg["competitors"]).join(", ") || "none"],
                  ["Platforms", strs(cfg["platforms"]).join(", ") || "none"],
                  ["Countries", strs(cfg["countries"]).join(", ") || "any"],
                  ["Languages", strs(cfg["languages"]).join(", ") || "any"],
                  ["Period", `last ${String(cfg["periodDays"])} days`],
                  ["Budget per live run", usd(cfg["budgetUsd"])],
                  ["Max items per run", String(cfg["maxItems"])],
                  ["Live runs", cfg["permittedUseConfirmed"] ? "permitted use confirmed" : "permitted use NOT confirmed (live runs refused)"],
                ] as const
              ).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            {d.canWrite && (
              <Link prefetch={false} className="text-xs underline" href={`/factory/research?config=${configId}&edit=1`}>
                Edit configuration
              </Link>
            )}
          </div>
        )}
        {editing && !d.canWrite && <Empty>No research is configured yet, and viewers cannot create one.</Empty>}
        {editing && d.canWrite && (
          <form action={saveResearchConfigAction} className="grid gap-2 text-sm md:grid-cols-2">
            {cfg && sp.config !== "new" && <input type="hidden" name="id" value={configId} />}
            {(() => {
              const c = sp.config === "new" ? undefined : cfg;
              const v = (k: string) => (c ? (Array.isArray(c[k]) ? strs(c[k]).join(", ") : String(c[k] ?? "")) : "");
              return (
                <>
                  <label className="text-xs">
                    Name
                    <input
                      name="name"
                      className="field"
                      maxLength={80}
                      defaultValue={v("name")}
                      placeholder="e.g. Small firms, AI automation"
                    />
                  </label>
                  <label className="text-xs">
                    Market / industry
                    <input name="market" className="field" maxLength={120} required defaultValue={v("market")} />
                  </label>
                  <label className="text-xs">
                    Target audience
                    <input name="audience" className="field" maxLength={160} required defaultValue={v("audience")} />
                  </label>
                  <label className="text-xs">
                    Topics (1-8, comma separated)
                    <input name="topics" className="field" required defaultValue={v("topics")} />
                  </label>
                  <label className="text-xs">
                    Keywords / hashtags
                    <input name="keywords" className="field" defaultValue={v("keywords")} />
                  </label>
                  <label className="text-xs">
                    Competitors and creators (handles)
                    <input name="competitors" className="field" defaultValue={v("competitors")} />
                  </label>
                  <label className="text-xs">
                    Countries
                    <input name="countries" className="field" defaultValue={v("countries")} placeholder="GR, DE" />
                  </label>
                  <label className="text-xs">
                    Languages
                    <input name="languages" className="field" defaultValue={v("languages")} placeholder="en, el" />
                  </label>
                  <fieldset className="text-xs">
                    <legend>Platforms</legend>
                    <div className="flex flex-wrap gap-3">
                      {RESEARCH_PLATFORMS.map((p) => (
                        <label key={p} className="flex items-center gap-1">
                          <input
                            type="checkbox"
                            name={`platform_${p}`}
                            value="1"
                            defaultChecked={c ? strs(c["platforms"]).includes(p) : ["instagram", "tiktok"].includes(p)}
                          />
                          {p}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <div className="grid grid-cols-3 gap-2">
                    <label className="text-xs">
                      Period (days)
                      <input
                        name="periodDays"
                        type="number"
                        min={1}
                        max={365}
                        className="field"
                        defaultValue={c ? v("periodDays") : "30"}
                      />
                    </label>
                    <label className="text-xs">
                      Budget per live run (USD)
                      <input
                        name="budgetUsd"
                        type="number"
                        min={0}
                        max={50}
                        step="0.05"
                        className="field"
                        defaultValue={c ? v("budgetUsd") : "0.5"}
                      />
                    </label>
                    <label className="text-xs">
                      Max items per run
                      <input name="maxItems" type="number" min={1} max={200} className="field" defaultValue={c ? v("maxItems") : "30"} />
                    </label>
                  </div>
                  <label className="flex items-start gap-2 text-xs md:col-span-2">
                    <input type="checkbox" name="permittedUse" value="1" defaultChecked={!!c?.["permittedUseConfirmed"]} />
                    <span>
                      I confirm that collecting this publicly available content is permitted for my purpose (platform terms, GDPR legitimate
                      interest). Only public posts are collected; commenter names are never stored; personal identifiers are removed from
                      questions before storage. Required for live runs only.
                    </span>
                  </label>
                  <div className="md:col-span-2">
                    <button className="btn btn-primary">Save configuration</button>
                  </div>
                </>
              );
            })()}
          </form>
        )}
      </Card>

      {cfg && (
        <>
          {/* own work evidence */}
          <Card
            title="Our own work evidence"
            icon="layers"
            sub="Approved records of what we built, measured or learned. Every opportunity needs one."
            right={<Badge tone={approved.length ? "good" : "warn"}>{approved.length} approved</Badge>}
          >
            <div id="evidence" className="grid gap-5 md:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
              <div className="space-y-3 text-sm">
                {d.evidence.length === 0 ? (
                  <Empty>
                    No evidence yet. Opportunities need at least one approved piece of your own work, so the angle is yours and not a copy.
                  </Empty>
                ) : (
                  <ul className="space-y-3">
                    {d.evidence.map((e) => (
                      <li key={String(e["id"])} className="evidence-card" data-approved={e["verifiedAt"] ? "true" : undefined}>
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex min-w-0 items-start gap-3">
                            <IconTile name={e["verifiedAt"] ? "check-circle" : "doc"} />
                            <b className="pt-0.5 text-[1.12rem] font-semibold leading-snug tracking-tight">{String(e["title"])}</b>
                          </div>
                          {e["verifiedAt"] ? (
                            <Badge tone="good">
                              <Icon name="check" size={12} />
                              approved
                            </Badge>
                          ) : d.canWrite ? (
                            <form action={approveEvidenceAction}>
                              <input type="hidden" name="configId" value={configId} />
                              <input type="hidden" name="id" value={String(e["id"])} />
                              <button className="btn btn-sm">Approve</button>
                            </form>
                          ) : (
                            <Badge tone="warn">not approved</Badge>
                          )}
                        </div>
                        <p className="evidence-text mt-3 text-[0.92rem]">
                          <Counts text={String(e["notes"])} />
                        </p>
                        <p className="evidence-source">
                          <Icon name="link" size={15} className="mt-0.5 shrink-0" />
                          <span>
                            <span className="font-medium text-[var(--ink-2)]">Source: </span>
                            {String((e["observations"] as Record<string, string>)?.["source"] ?? "owner note")}
                          </span>
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {d.canWrite && (
                <form action={addEvidenceAction} className="space-y-2 text-sm">
                  <input type="hidden" name="configId" value={configId} />
                  <label className="block text-xs">
                    What you built, measured or learned (title)
                    <input name="title" className="field" maxLength={160} required />
                  </label>
                  <label className="block text-xs">
                    The facts (at least two sentences, only what is true)
                    <textarea name="text" rows={3} className="field" maxLength={2000} required />
                  </label>
                  <label className="block text-xs">
                    Source of the evidence
                    <input name="source" className="field" maxLength={200} placeholder="e.g. client project notes, Oct 2026" />
                  </label>
                  <button className="btn btn-primary">
                    <Icon name="plus" size={15} />
                    Add evidence
                  </button>
                </form>
              )}
            </div>
          </Card>

          {/* 2. runs and costs */}
          <Card title="2 · Research runs and costs">
            <div id="runs" className="space-y-4 text-sm">
              <div className="grid gap-3 md:grid-cols-3">
                <div className="space-y-2 rounded border border-[var(--line)] p-3">
                  <h3 className="font-semibold">Live sources</h3>
                  {d.live ? (
                    <p className="muted text-xs">
                      Live research is off: {d.live} Manual import below runs the complete pipeline without it.
                    </p>
                  ) : (
                    (["apify_instagram", "apify_tiktok"] as LiveSource[]).map((s) => {
                      let est: string;
                      try {
                        const { maxResults } = actorInput(s, {
                          topics: strs(cfg["topics"]),
                          keywords: strs(cfg["keywords"]),
                          competitors: strs(cfg["competitors"]),
                          periodDays: Number(cfg["periodDays"]),
                          maxItems: Number(cfg["maxItems"]),
                        });
                        est = `up to ${maxResults} results, estimated ≤ $${estimateUsd(s, maxResults).toFixed(3)} (budget ${usd(cfg["budgetUsd"])})`;
                      } catch (e) {
                        est = (e as Error).message;
                      }
                      return (
                        <form key={s} action={startLiveRunAction} className="space-y-1">
                          <input type="hidden" name="configId" value={configId} />
                          <input type="hidden" name="source" value={s} />
                          <p className="text-xs">
                            <b>{ACTORS[s].platform}</b> · <span className="muted">{est}</span>
                          </p>
                          {d.canWrite && <button className="btn">Run {ACTORS[s].platform} research</button>}
                        </form>
                      );
                    })
                  )}
                  <p className="muted text-xs">
                    Apify actors: {ACTORS.apify_instagram.actor}, {ACTORS.apify_tiktok.actor}. The budget is sent to the provider as a hard
                    charge ceiling.
                  </p>
                </div>
                {d.canWrite && (
                  <form action={importItemsAction} className="space-y-2 rounded border border-[var(--line)] p-3">
                    <h3 className="font-semibold">Import market content</h3>
                    <input type="hidden" name="configId" value={configId} />
                    <label className="block text-xs" htmlFor="itemsText">
                      CSV (platform,url,author,caption,published_at,views,likes,comments,shares,saves,followers,duration_sec) or an Apify
                      JSON export
                    </label>
                    <textarea id="itemsText" name="items" rows={4} className="field font-mono text-xs" />
                    <input
                      type="file"
                      name="itemsFile"
                      accept=".csv,.json,text/csv,application/json"
                      className="text-xs"
                      aria-label="Market content file"
                    />
                    <input name="label" className="field" placeholder="Where it came from" aria-label="Import label" />
                    <button className="btn">Import content</button>
                  </form>
                )}
                {d.canWrite && (
                  <div className="space-y-2 rounded border border-[var(--line)] p-3">
                    <form action={importQuestionsAction} className="space-y-2">
                      <h3 className="font-semibold">Import customer questions</h3>
                      <input type="hidden" name="configId" value={configId} />
                      <label className="block text-xs" htmlFor="questionsText">
                        One per line: question | source URL | date | source label | kind (question, objection, frustration or need: a line with a kind is always kept; without one, only recognisable questions are)
                      </label>
                      <textarea id="questionsText" name="questions" rows={4} className="field text-xs" />
                      <input name="label" className="field" placeholder="e.g. sales calls, forum threads" aria-label="Questions label" />
                      <button className="btn">Import questions</button>
                    </form>
                    <form action={importInboxAction}>
                      <input type="hidden" name="configId" value={configId} />
                      <button className="btn">Collect questions from our inbox</button>
                    </form>
                  </div>
                )}
              </div>
              {d.runs.length === 0 ? (
                <Empty>No runs yet. Nothing has been collected for this configuration.</Empty>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="muted text-left">
                      <tr>
                        <th className="p-1">Started</th>
                        <th className="p-1">Source</th>
                        <th className="p-1">Status</th>
                        <th className="p-1">Received / stored / duplicates / skipped</th>
                        <th className="p-1">Questions</th>
                        <th className="p-1">Cost</th>
                        <th className="p-1"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.runs.map((r) => (
                        <tr key={String(r["id"])} className="border-t border-[var(--line)] align-top">
                          <td className="p-1">{fmt(r["createdAt"])}</td>
                          <td className="p-1">
                            {String(r["source"]).replaceAll("_", " ")}{" "}
                            <Badge tone={r["mode"] === "live" ? "good" : "neutral"}>
                              {r["mode"] === "live" ? "live provider" : r["mode"] === "manual" ? "manual import" : "our data"}
                            </Badge>
                          </td>
                          <td className="p-1">
                            <StatusBadge s={String(r["status"])} />
                            {r["error"] ? <div className="text-[var(--bad)]">{String(r["error"])}</div> : null}
                          </td>
                          <td className="p-1">
                            {String(r["itemsReceived"])} / {String(r["itemsStored"])} / {String(r["duplicates"])} / {String(r["skipped"])}
                          </td>
                          <td className="p-1">{String(r["questionsStored"])}</td>
                          <td className="p-1">
                            {r["mode"] === "live" ? (
                              <>
                                {usd(r["costUsd"]) ?? "not reported yet"}{" "}
                                <span className="muted">
                                  (estimate {usd(r["estimatedUsd"])}, ceiling {usd(r["budgetUsd"])})
                                </span>
                              </>
                            ) : (
                              <span className="muted">no provider called</span>
                            )}
                            <div className="muted">{String(r["costNote"])}</div>
                          </td>
                          <td className="p-1">
                            {r["mode"] === "live" && r["status"] === "running" && d.canWrite && (
                              <div className="flex gap-1">
                                <form action={refreshRunAction}>
                                  <input type="hidden" name="configId" value={configId} />
                                  <input type="hidden" name="runId" value={String(r["id"])} />
                                  <button className="btn">Check status</button>
                                </form>
                                <form action={abortRunAction}>
                                  <input type="hidden" name="configId" value={configId} />
                                  <input type="hidden" name="runId" value={String(r["id"])} />
                                  <button className="btn btn-danger">Stop</button>
                                </form>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {running && (
                    <p className="muted mt-1 text-xs">
                      A live run is in progress; “Check status” asks the provider and ingests the results once it has finished.
                    </p>
                  )}
                </div>
              )}
            </div>
          </Card>

          {/* 3. market content */}
          <Card title="3 · Market content findings" right={<span className="muted text-xs">{d.items.length} observed posts</span>}>
            {d.items.length === 0 ? (
              <Empty>No market content collected yet. Run a live source or import an export above.</Empty>
            ) : (
              <div className="space-y-2">
                <p className="muted text-xs">
                  Patterns in this sample (n={d.items.length}, read from captions, not transcripts): hooks{" "}
                  {tally(d.items.map((i) => sig(i).hookType ?? "none"))} · structure{" "}
                  {tally(d.items.map((i) => sig(i).structure ?? "unknown"))} · length{" "}
                  {tally(d.items.map((i) => sig(i).lengthBucket ?? "unknown"))} · CTA {tally(d.items.map((i) => sig(i).cta ?? "none"))}.
                  Performance is shown relative to the same creator in this sample, never as “viral”.
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="muted text-left">
                      <tr>
                        <th className="p-1">Post</th>
                        <th className="p-1">Opening hook (caption)</th>
                        <th className="p-1">Signals</th>
                        {METRIC_KEYS.map((k) => (
                          <th key={k} className="p-1">
                            {k}
                          </th>
                        ))}
                        <th className="p-1">Performance</th>
                        <th className="p-1">Provenance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.items.map((it) => {
                        const s = sig(it);
                        const m = (it["metrics"] ?? {}) as Record<string, number>;
                        const pv = (it["provenance"] ?? {}) as Record<string, string>;
                        return (
                          <tr key={String(it["id"])} className="border-t border-[var(--line)] align-top">
                            <td className="p-1">
                              {it["sourceUrl"] ? (
                                <a href={String(it["sourceUrl"])} target="_blank" rel="noreferrer noopener" className="underline">
                                  {String(it["platform"])}
                                </a>
                              ) : (
                                String(it["platform"])
                              )}
                              <div className="muted">@{String(it["authorHandle"] ?? "unknown")}</div>
                              <div className="muted">{it["publishedAt"] ? fmt(it["publishedAt"]) : "date unknown"}</div>
                              <div className="muted">
                                followers {it["authorFollowers"] === null ? "unknown" : Number(it["authorFollowers"]).toLocaleString("en")}
                              </div>
                            </td>
                            <td className="p-1">{s.hook || <span className="muted">no caption</span>}</td>
                            <td className="p-1">
                              {s.hookType} hook · {s.structure} · {String(it["format"])}{" "}
                              {s.lengthBucket !== "unknown" ? `· ${s.lengthBucket.replaceAll("_", " ")}` : ""} · CTA {s.cta ?? "none"}
                              {s.topics?.length ? <div className="muted">topics: {s.topics.join(", ")}</div> : null}
                            </td>
                            {METRIC_KEYS.map((k) => (
                              <td key={k} className="p-1">
                                {m[k] === undefined ? <span className="muted">unknown</span> : m[k]!.toLocaleString("en")}
                              </td>
                            ))}
                            <td className="p-1">
                              {performanceLabel({
                                relativeToCreator: s.relativeToCreator ?? null,
                                engagementPerView: s.engagementPerView ?? null,
                              })}
                            </td>
                            <td className="muted p-1">
                              {pv["source"] === "manual_import"
                                ? `manual import${pv["label"] ? `: ${pv["label"]}` : ""}`
                                : `${pv["provider"] ?? pv["source"]} run ${String(pv["providerRunId"] ?? "").slice(0, 10)}`}
                              <div>observed {fmt(it["observedAt"])}</div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </Card>

          {/* 4. customer question clusters */}
          <Card
            title="4 · Customer question clusters"
            right={
              d.canWrite &&
              d.questions.length > 0 && (
                <div className="flex gap-1">
                  <form action={clusterAction}>
                    <input type="hidden" name="configId" value={configId} />
                    <input type="hidden" name="mode" value="lexical" />
                    <button className="btn">Group (no AI)</button>
                  </form>
                  {d.ai && (
                    <form action={clusterAction}>
                      <input type="hidden" name="configId" value={configId} />
                      <input type="hidden" name="mode" value="ai" />
                      <button className="btn">Group with Claude</button>
                    </form>
                  )}
                </div>
              )
            }
          >
            <div id="questions" className="space-y-3 text-sm">
              {d.questions.length === 0 ? (
                <Empty>
                  No customer questions collected yet. Import them, collect them from the inbox, or run a live source (Instagram comments).
                </Empty>
              ) : d.clusters.length === 0 ? (
                <Empty>{d.questions.length} questions collected but not grouped yet. Group them to see what recurs.</Empty>
              ) : (
                <>
                  <p className="muted text-xs">
                    Frequencies are counts within the {d.questions.length} collected questions, not across the industry. Method:{" "}
                    {String(d.clusters[0]!["method"])}.
                  </p>
                  <ul className="grid gap-3 md:grid-cols-2">
                    {d.clusters.map((c) => (
                      <li key={String(c["id"])} className="enter rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4">
                        <div className="flex items-start justify-between gap-3">
                          <b className="text-[0.95rem] leading-snug">{String(c["label"])}</b>
                          <span className="num shrink-0 text-2xl font-semibold leading-none" aria-hidden>
                            {String(c["size"])}
                            <span className="faint text-sm font-normal">/{String(c["sampleSize"])}</span>
                          </span>
                        </div>
                        <div className="mt-3">
                          <Meter value={Number(c["size"]) / Math.max(1, Number(c["sampleSize"]))} />
                        </div>
                        <div className="mt-3 flex flex-wrap gap-1 text-xs">
                          <Badge>{String(c["kind"])}</Badge>
                          <Badge>
                            {String(c["size"])} of {String(c["sampleSize"])} in sample
                          </Badge>
                          <Badge>{String(c["sourceCount"])} sources</Badge>
                          <Badge tone={CONF_TONE[String(c["confidence"]) as keyof typeof CONF_TONE]}>
                            confidence {String(c["confidence"])}
                          </Badge>
                          {strs(c["languages"]).length > 0 && <Badge>{strs(c["languages"]).join(", ")}</Badge>}
                        </div>
                        <p className="muted mt-1 text-xs">
                          {c["firstAt"] ? `${String(c["firstAt"]).slice(0, 10)} → ${String(c["lastAt"]).slice(0, 10)}` : "dates unknown"} ·{" "}
                          {cfg["market"] as string}
                        </p>
                        <ul className="mt-3 space-y-2 text-[0.82rem]">
                          {strs(c["questionIds"]).map((qid) => {
                            const q = qById.get(qid);
                            if (!q) return null;
                            return (
                              <li key={qid} className="flex items-start justify-between gap-2">
                                <span className="quote">
                                  “{String(q["text"])}” —{" "}
                                  {q["sourceUrl"] ? (
                                    <a className="underline" href={String(q["sourceUrl"])} target="_blank" rel="noreferrer noopener">
                                      {String(q["sourceLabel"])}
                                    </a>
                                  ) : (
                                    <span className="muted">{String(q["sourceLabel"])}</span>
                                  )}
                                </span>
                                {d.canWrite && (
                                  <form action={deleteQuestionAction}>
                                    <input type="hidden" name="configId" value={configId} />
                                    <input type="hidden" name="id" value={qid} />
                                    <button className="muted underline" aria-label="Remove this question">
                                      remove
                                    </button>
                                  </form>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                        <p className="faint mt-3 text-xs">{String(c["limitations"])}</p>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </Card>

          {/* 5. ranked opportunities */}
          <Card
            title="5 · Ranked content opportunities"
            right={
              d.canWrite && (
                <div className="flex gap-1">
                  {d.ai && (
                    <form action={generateOpportunitiesAction}>
                      <input type="hidden" name="configId" value={configId} />
                      <input type="hidden" name="mode" value="ai" />
                      <button className="btn btn-primary">Generate with Claude</button>
                    </form>
                  )}
                  <form action={generateOpportunitiesAction}>
                    <input type="hidden" name="configId" value={configId} />
                    <input type="hidden" name="mode" value="assemble" />
                    <button className="btn">Assemble without AI</button>
                  </form>
                </div>
              )
            }
          >
            <div id="opportunities" className="space-y-3 text-sm">
              {!approved.length && (
                <p className="text-xs text-[var(--warn)]">Approve at least one piece of your own work evidence first.</p>
              )}
              {proposed.length === 0 ? (
                <Empty>
                  {d.opps.length
                    ? "No open proposals for this week: they are planned, scripted or rejected."
                    : "No opportunities yet. They are built from question clusters and market posts plus your approved evidence."}
                </Empty>
              ) : (
                <>
                  <p className="muted text-xs">
                    Week of {latestWeek}. Ranked by audience relevance, problem importance, evidence quality, our ability to add original
                    value and freshness. Absolute views are not a ranking factor.
                  </p>
                  {proposed.map((o, i) => (
                    <Opp
                      key={String(o["id"])}
                      o={o}
                      rank={i + 1}
                      configId={configId}
                      canWrite={d.canWrite}
                      edit={sp.edit === String(o["id"])}
                    />
                  ))}
                </>
              )}
              {supersededCount > 0 && (
                <p className="faint text-xs" data-superseded={supersededCount}>
                  {supersededCount} open proposal{supersededCount === 1 ? "" : "s"} from an earlier generation this week {supersededCount === 1 ? "is" : "are"} hidden;
                  the list above is the newest generation.
                </p>
              )}
              {rejected.length > 0 && (
                <p className="muted text-xs">Rejected this week: {rejected.map((o) => String(o["topic"])).join(" · ")}</p>
              )}
            </div>
          </Card>

          {/* 6. weekly plan + 7. hand-off */}
          <Card
            title={`6 · Weekly plan${latestWeek ? ` (week of ${latestWeek})` : ""}`}
            right={<span className="muted text-xs">{plan.length} of 3-5</span>}
          >
            <div id="plan" className="space-y-3 text-sm">
              {plan.length === 0 ? (
                <Empty>Nothing planned yet. Add 3-5 opportunities to the plan from the list above.</Empty>
              ) : (
                plan.map((o) => (
                  <div key={String(o["id"])} className="rounded border border-[var(--line)] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <b>{String(o["topic"])}</b>{" "}
                        <Badge tone={CONF_TONE[String(o["confidence"]) as keyof typeof CONF_TONE]}>
                          confidence {String(o["confidence"])}
                        </Badge>
                        <p className="text-xs">
                          Hook: “{String(o["hook"])}” · Style: {template(String(o["styleTemplate"]))?.name ?? String(o["styleTemplate"])}
                        </p>
                      </div>
                      {o["status"] === "scripted" ? (
                        <Link prefetch={false} href={`/factory/scripts?id=${o["scriptId"]}`} className="btn">
                          Open script
                        </Link>
                      ) : (
                        d.canWrite && (
                          <form action={opportunityStatusAction}>
                            <input type="hidden" name="configId" value={configId} />
                            <input type="hidden" name="id" value={String(o["id"])} />
                            <input type="hidden" name="status" value="proposed" />
                            <button className="btn">Remove from plan</button>
                          </form>
                        )
                      )}
                    </div>
                    {o["status"] === "planned" && d.canWrite && (
                      <form action={scriptFromOpportunityAction} className="mt-2 flex flex-wrap items-end gap-2 text-xs">
                        <input type="hidden" name="configId" value={configId} />
                        <input type="hidden" name="id" value={String(o["id"])} />
                        <label>
                          Platform
                          <select name="platform" className="field" defaultValue="instagram_reels">
                            {PLATFORMS.map((p) => (
                              <option key={p}>{p}</option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Language
                          <select
                            name="language"
                            className="field"
                            defaultValue={LANGUAGES.includes(strs(cfg["languages"])[0] as "en") ? strs(cfg["languages"])[0] : "en"}
                          >
                            {LANGUAGES.map((l) => (
                              <option key={l}>{l}</option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Seconds
                          <input name="durationSec" type="number" min={10} max={90} defaultValue={30} className="field w-20" />
                        </label>
                        <label>
                          Draft
                          <select name="mode" className="field" defaultValue={d.ai ? "ai" : "assemble"}>
                            {d.ai && <option value="ai">AI draft (Claude, budgeted)</option>}
                            <option value="assemble">Assemble from my evidence (no AI)</option>
                          </select>
                        </label>
                        <button className="btn btn-primary">Create Script</button>
                      </form>
                    )}
                  </div>
                ))
              )}
              <p className="muted text-xs">
                “Create Script” makes a DRAFT in the Script Studio that carries this opportunity's sources as evidence. It still has to be
                locked, produced and approved; nothing is published from here.
              </p>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

function Opp({ o, rank, configId, canWrite, edit }: { o: Row; rank: number; configId: string; canWrite: boolean; edit: boolean }) {
  const ev = (o["evidence"] ?? []) as EvidenceRef[];
  const parts = (o["scoreParts"] ?? {}) as Record<string, number | string>;
  const id = String(o["id"]);
  const score = Number(o["score"]);
  const own = ev.filter((e) => e.kind === "internal").length;
  const voices = ev.filter((e) => e.kind === "cluster").reduce((n, e) => n + (e.kind === "cluster" ? e.quotes.length : 0), 0);
  const posts = ev.filter((e) => e.kind === "item").length;
  return (
    <article id={`o-${id}`} className="enter overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--panel)]" data-rank={rank}>
      <div className="flex flex-wrap items-start gap-4 border-b border-[var(--line)] bg-[var(--panel-2)] px-4 py-3">
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[var(--ink)] text-sm font-bold text-[var(--bg)] num" aria-hidden>
          {rank}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-[0.95rem] font-semibold leading-snug">
            #{rank} {String(o["topic"])}
          </h3>
          <p className="mt-1 text-base font-medium leading-snug text-[var(--ink)]">“{String(o["hook"])}”</p>
        </div>
        <div className="w-full sm:w-44">
          <div className="flex items-baseline justify-between text-xs">
            <span className="eyebrow">Score</span>
            <span className="num font-semibold">{score.toFixed(2)} / 5</span>
          </div>
          <div className="mt-1">
            <Meter value={score / 5} label={`Score ${score.toFixed(2)} of 5`} />
          </div>
          <div className="mt-2 flex flex-wrap gap-1 text-xs">
            <Badge tone={CONF_TONE[String(o["confidence"]) as keyof typeof CONF_TONE]}>confidence {String(o["confidence"])}</Badge>
            <Badge tone={o["origin"] === "ai_strategist" ? "info" : "neutral"}>
              {o["origin"] === "ai_strategist" ? "Claude strategist" : "assembled, no AI"}
            </Badge>
          </div>
        </div>
      </div>
      <div className="px-4 py-3">
        <div className="mb-3 flex flex-wrap gap-2 text-xs">
          <span className="tile px-2 py-1"><b className="num">{own}</b> <span className="muted">own work</span></span>
          <span className="tile px-2 py-1"><b className="num">{voices}</b> <span className="muted">customer voices</span></span>
          <span className="tile px-2 py-1"><b className="num">{posts}</b> <span className="muted">market posts</span></span>
        </div>
        <dl className="grid gap-x-6 gap-y-3 text-sm md:grid-cols-2">
          <div>
            <dt className="eyebrow">Audience</dt>
            <dd className="mt-0.5">{String(o["audience"])}</dd>
          </div>
          <div>
            <dt className="eyebrow">Customer problem</dt>
            <dd className="mt-0.5">{String(o["problem"])}</dd>
          </div>
          <div className="md:col-span-2">
            <dt className="eyebrow">Our unique angle</dt>
            <dd className="quote mt-1">{String(o["angle"])}</dd>
          </div>
          <div>
            <dt className="eyebrow">Format / style</dt>
            <dd className="mt-0.5">
              {String(o["format"])} · {template(String(o["styleTemplate"]))?.name ?? String(o["styleTemplate"])}
            </dd>
          </div>
          <div>
            <dt className="eyebrow">Observed content pattern</dt>
            <dd className="muted mt-0.5">{String(o["pattern"])}</dd>
          </div>
          <div>
            <dt className="eyebrow">Why it matters commercially</dt>
            <dd className="mt-0.5">{String(o["commercialReason"])}</dd>
          </div>
          <div className="md:col-span-2">
            <dt className="eyebrow">Uncertainty</dt>
            <dd className="c-warn mt-0.5">{String(o["uncertainty"])}</dd>
          </div>
        </dl>
      <details className="mt-3 text-xs">
        <summary className="cursor-pointer font-medium">Supporting evidence ({ev.length}) and score</summary>
        <ul className="mt-1 space-y-1">
          {ev.map((e, i) => (
            <li key={i}>
              {e.kind === "cluster" && (
                <>
                  <Badge>questions</Badge> {e.size} of {e.sampleSize} collected, {e.sourceCount} sources, confidence {e.confidence}:{" "}
                  {e.quotes.map((q, j) => (
                    <span key={j}>
                      “{q.text}”{" "}
                      {q.url ? (
                        <a className="underline" href={q.url} target="_blank" rel="noreferrer noopener">
                          source
                        </a>
                      ) : (
                        <span className="muted">({q.label})</span>
                      )}{" "}
                    </span>
                  ))}
                </>
              )}
              {e.kind === "item" && (
                <>
                  <Badge>market post</Badge> {e.platform}: “{e.hook}” · {e.performance} ·{" "}
                  {e.url ? (
                    <a className="underline" href={e.url} target="_blank" rel="noreferrer noopener">
                      link
                    </a>
                  ) : (
                    "no link"
                  )}{" "}
                  · observed {e.observedAt.slice(0, 10)}
                </>
              )}
              {e.kind === "internal" && (
                <>
                  <Badge tone="good">our work</Badge> {e.title} — {e.source}
                </>
              )}
            </li>
          ))}
        </ul>
        <p className="muted mt-1">
          Score parts: relevance {String(parts["relevance"])} · importance {String(parts["importance"])} · evidence quality{" "}
          {String(parts["evidenceQuality"])} · originality {String(parts["originality"])} · freshness {String(parts["freshness"])} (
          {String(parts["judgedBy"])}; virality {String(parts["virality"])}).
        </p>
      </details>
      {canWrite && (
        <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-[var(--line)] pt-3">
          {edit ? (
            <form action={editOpportunityAction} className="flex flex-1 flex-wrap items-end gap-2 text-xs">
              <input type="hidden" name="configId" value={configId} />
              <input type="hidden" name="id" value={id} />
              <label className="flex-1">
                Hook (max 12 words)
                <input name="hook" className="field" defaultValue={String(o["hook"])} maxLength={100} />
              </label>
              <label className="flex-1">
                Angle
                <input name="angle" className="field" defaultValue={String(o["angle"])} maxLength={300} />
              </label>
              <label>
                Style
                <select name="styleTemplate" className="field" defaultValue={String(o["styleTemplate"])}>
                  {STYLE_CHOICES.map((s) => (
                    <option key={s} value={s}>
                      {template(s)?.name ?? s}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn">Save</button>
            </form>
          ) : (
            <Link prefetch={false} className="btn" href={`/factory/research?config=${configId}&edit=${id}#o-${id}`}>
              Edit
            </Link>
          )}
          <form action={opportunityStatusAction}>
            <input type="hidden" name="configId" value={configId} />
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="status" value="planned" />
            <button className="btn btn-primary">Add to weekly plan</button>
          </form>
          <form action={opportunityStatusAction}>
            <input type="hidden" name="configId" value={configId} />
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="status" value="rejected" />
            <button className="btn btn-danger">Reject</button>
          </form>
        </div>
      )}
      </div>
    </article>
  );
}
