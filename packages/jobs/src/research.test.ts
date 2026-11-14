import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Store, openTestHarness, testUsers, type TestHarness } from "@aaf/database";
import type { ModelRouter } from "@aaf/brain";
import {
  ACTORS,
  ApifyClient,
  FactoryStore,
  ResearchStore,
  ScriptContent,
  saveConfig,
  addOwnEvidence,
  approveOwnEvidence,
  importItems,
  importQuestions,
  importInbox,
  reclusterQuestions,
  generateOpportunities,
  editOpportunity,
  setOpportunityStatus,
  scriptFromOpportunity,
  planLiveRun,
  launchLiveRun,
  refreshLiveRun,
  abortLiveRun,
  lockScript,
  createProject,
  template,
  type ResearchConfigInput,
  type EvidenceRef,
} from "@aaf/factory";

/**
 * Content Intelligence through the real schema and RLS (PGlite by default; real PostgreSQL with AAF_TEST_BACKEND=realpg).
 * The live source is exercised against a stand-in for the Apify HTTP API that answers with the documented shapes;
 * nothing here contacts Apify. Fixture content is labelled test data and uses example.test URLs.
 */
let UA = "11111111-0000-4000-8000-0000000000ca";
let UB = "22222222-0000-4000-8000-0000000000cb";
let UV = "33333333-0000-4000-8000-0000000000cc";
let h: TestHarness;
let WA: string, WB: string;
const owner = (u: string) => ({ id: u, role: "owner" });
const asUser = <T>(u: string, fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: u }, (q) => fn(new Store(q)));
const asR = <T>(u: string, fn: (rs: ResearchStore, f: FactoryStore, s: Store) => Promise<T>) =>
  asUser(u, (s) => fn(new ResearchStore(s.db), new FactoryStore(s.db), s));

const CONFIG: ResearchConfigInput = {
  name: "Small firms, AI automation",
  market: "AI implementation for small professional firms",
  audience: "owners of 5-20 person firms",
  countries: ["GR", "DE"],
  languages: ["en"],
  platforms: ["instagram", "tiktok"],
  competitors: ["@rival.example"],
  keywords: ["ai agents"],
  topics: ["AI automation", "invoicing"],
  periodDays: 30,
  budgetUsd: 1,
  maxItems: 20,
  permittedUseConfirmed: true,
};
const recent = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
const ITEMS_CSV = [
  "platform,url,author,caption,published_at,views,likes,comments,followers,duration_sec",
  `tiktok,https://www.tiktok.com/@ops.example/video/1,ops.example,"How we cut invoice chasing from 3 hours to 20 minutes. Comment AUTO",${recent(3)},5200,310,22,12000,24`,
  `tiktok,https://www.tiktok.com/@ops.example/video/2,ops.example,3 mistakes firms make with AI automation,${recent(5)},4100,120,9,12000,31`,
  `instagram,https://www.instagram.com/p/T3/,studio.example,"Why does nobody automate invoicing?",${recent(6)},,,14,,`,
  `instagram,https://www.instagram.com/p/T3/,studio.example,"Why does nobody automate invoicing?",${recent(6)},,,14,,`, // duplicate row
  `instagram,https://www.instagram.com/p/OLD/,studio.example,An old post about AI automation,${recent(200)},100,1,0,,`, // outside the period
].join("\n");
const QUESTIONS = [
  "How much does an AI assistant cost per month? | https://forum.example.test/t/101 | " + recent(4),
  "What would it cost per month for a small team? | https://forum.example.test/t/102 | " + recent(8),
  "What is the monthly price of an assistant like this? | https://forum.example.test/t/103 | " + recent(9),
  "Is my client data safe with these AI tools? | https://forum.example.test/t/104 | " + recent(2),
  "What about GDPR and privacy of customer data with AI tools? | https://forum.example.test/t/105 | " + recent(2),
  "How much does an AI assistant cost per month? | https://forum.example.test/t/101 | " + recent(4), // duplicate
  "Thanks, great video!", // not a question: dropped
].join("\n");
const EVIDENCE = {
  title: "Invoice follow-up assistant",
  text: "We built an assistant that drafts invoice follow-ups for a 9 person accounting firm. It costs the client 40 euros a month in model usage. Client data stays in their own mailbox.",
  source: "Client project notes, October 2026",
};

beforeEach(async () => {
  ({ UA, UB, UV } = testUsers({ UA, UB, UV }));
  h = await openTestHarness();
  WA = await asUser(UA, (s) => s.provisionWorkspace("A"));
  WB = await asUser(UB, (s) => s.provisionWorkspace("B"));
  await h.admin.query(`insert into memberships values ($1,$2,'viewer')`, [WA, UV]);
});
afterEach(async () => {
  await h.close();
});

async function setup(u = UA, ws = WA) {
  return asR(u, async (rs, f) => {
    const configId = await saveConfig(rs, ws, owner(u), CONFIG);
    const evId = await addOwnEvidence(f, ws, owner(u), EVIDENCE);
    await approveOwnEvidence(rs, ws, owner(u), evId);
    return { configId, evId };
  });
}

describe("manual pipeline (no live provider): import -> cluster -> opportunities -> plan -> script", () => {
  it("normalises, de-duplicates and keeps provenance; nothing claims a provider was used", async () => {
    const { configId } = await setup();
    const r = await asR(UA, (rs) => importItems(rs, WA, owner(UA), configId, ITEMS_CSV, "exported by hand"));
    expect(r).toMatchObject({ received: 5, stored: 3, duplicates: 1, skipped: 1 });
    const again = await asR(UA, (rs) => importItems(rs, WA, owner(UA), configId, ITEMS_CSV, "same file twice"));
    expect(again).toMatchObject({ stored: 0, duplicates: 4 });
    const { items, runs } = await asR(UA, async (rs) => ({
      items: await rs.listItems(WA, configId),
      runs: await rs.listRuns(WA, configId),
    }));
    expect(items).toHaveLength(3);
    const insta = items.find((i) => i["platform"] === "instagram")!;
    expect(insta["metrics"]).toEqual({ comments: 14 }); // views and likes unknown, not 0
    expect(insta["provenance"]).toMatchObject({ source: "manual_import", label: "exported by hand", runId: r.runId });
    expect(insta["observedAt"]).toBeTruthy();
    expect(runs.every((x) => x["mode"] === "manual" && x["provider"] === null && x["costUsd"] === null)).toBe(true);
    expect(String(runs[0]!["costNote"])).toMatch(/no provider was called/);
  });

  it("clusters with sample-relative frequency and produces evidence-backed opportunities that become a usable script", async () => {
    const { configId, evId } = await setup();
    await asR(UA, (rs) => importItems(rs, WA, owner(UA), configId, ITEMS_CSV, "export"));
    const q = await asR(UA, (rs) => importQuestions(rs, WA, owner(UA), configId, QUESTIONS, "forum threads"));
    expect(q).toMatchObject({ received: 7, questions: 5 });
    const rc = await asR(UA, (rs) => reclusterQuestions(rs, WA, owner(UA), configId));
    expect(rc.method).toMatch(/^lexical/);
    const clusters = await asR(UA, (rs) => rs.listClusters(WA, configId));
    const cost = clusters[0]!;
    expect(cost).toMatchObject({ size: 3, sampleSize: 5, sourceCount: 3, confidence: "low" });
    expect(String(cost["limitations"])).toMatch(/3 of 5 questions collected from manual imports/);

    const gen = await asR(UA, (rs) => generateOpportunities(rs, WA, owner(UA), configId, "assemble"));
    expect(gen.origin).toBe("assembled");
    const opps = await asR(UA, (rs) => rs.listOpportunities(WA, configId));
    expect(opps.length).toBeGreaterThanOrEqual(2);
    // claim/evidence accuracy: every cited id exists in this workspace and cluster numbers equal the stored cluster
    const stored = await asR(UA, async (rs) => ({
      clusters: new Map((await rs.listClusters(WA, configId)).map((c) => [String(c["id"]), c])),
      items: new Set((await rs.listItems(WA, configId)).map((i) => String(i["id"]))),
    }));
    for (const o of opps)
      for (const e of o["evidence"] as EvidenceRef[]) {
        if (e.kind === "cluster") expect(e.size).toBe(Number(stored.clusters.get(e.id)!["size"]));
        if (e.kind === "item") expect(stored.items.has(e.id)).toBe(true);
        if (e.kind === "internal") expect(e.id).toBe(evId);
      }

    // choose one, edit its hook, plan it, hand it to the Script Studio
    const top = opps.find((o) => o["rank"] === 1)!;
    const id = String(top["id"]);
    await expect(asR(UA, (rs) => editOpportunity(rs, WA, owner(UA), id, { hook: "x ".repeat(13) }))).rejects.toThrow(/1 to 12 words/);
    await asR(UA, (rs) => editOpportunity(rs, WA, owner(UA), id, { hook: "What our AI assistant really costs per month" }));
    await asR(UA, (rs) => setOpportunityStatus(rs, WA, owner(UA), id, "planned"));
    const scriptId = await asR(UA, (rs, f) =>
      scriptFromOpportunity(rs, f, WA, owner(UA), id, { mode: "assemble", platform: "instagram_reels", language: "en", durationSec: 30 }),
    );
    const script = await asR(UA, (_rs, f) => f.getScript(WA, scriptId));
    expect(script!["researchOpportunityId"]).toBe(id);
    const content = ScriptContent.parse(script!["content"]);
    expect(content.hook.voice).toMatch(/What our AI assistant really costs per month/);
    expect(content.evidence[0]!.text).toMatch(/40 euros a month/);
    expect(
      content.evidence
        .slice(1)
        .map((e) => e.source)
        .join(" "),
    ).toMatch(/https:\/\/forum\.example\.test\/t\/10\d/);
    expect((await asR(UA, (rs) => rs.getOpportunity(WA, id)))!).toMatchObject({ status: "scripted", scriptId });
    await expect(
      asR(UA, (rs, f) =>
        scriptFromOpportunity(rs, f, WA, owner(UA), id, { mode: "assemble", platform: "instagram_reels", language: "en", durationSec: 30 }),
      ),
    ).rejects.toThrow(/already exists/);

    // usable by the existing production workflow: lock, then a Basic Motion project accepts it; a new version keeps the link
    await asR(UA, (_rs, f) => lockScript(f, WA, owner(UA), scriptId));
    const basic = template("basic_motion")!;
    const projectId = await asR(UA, (_rs, f) =>
      createProject(f, WA, owner(UA), { scriptId, templateId: "basic_motion", params: basic.defaults, voice: "none" }),
    );
    expect(projectId).toBeTruthy();
    const v2 = await asR(UA, async (_rs, f) => f.newVersion(WA, (await f.getScript(WA, scriptId))!, content, `user:${UA}`));
    expect((await asR(UA, (_rs, f) => f.getScript(WA, v2)))!["researchOpportunityId"]).toBe(id);
  });

  it("the weekly plan holds at most five; rejected and scripted opportunities are refused for scripting/editing", async () => {
    const { configId } = await setup();
    await asR(UA, (rs) => importQuestions(rs, WA, owner(UA), configId, QUESTIONS, "forum"));
    await asR(UA, (rs) => reclusterQuestions(rs, WA, owner(UA), configId));
    // three batches of the same week
    for (let i = 0; i < 3; i++) await asR(UA, (rs) => generateOpportunities(rs, WA, owner(UA), configId, "assemble"));
    const opps = await asR(UA, (rs) => rs.listOpportunities(WA, configId));
    expect(opps.length).toBeGreaterThanOrEqual(6);
    for (const o of opps.slice(0, 5)) await asR(UA, (rs) => setOpportunityStatus(rs, WA, owner(UA), String(o["id"]), "planned"));
    await expect(asR(UA, (rs) => setOpportunityStatus(rs, WA, owner(UA), String(opps[5]!["id"]), "planned"))).rejects.toThrow(/at most 5/);
    await asR(UA, (rs) => setOpportunityStatus(rs, WA, owner(UA), String(opps[5]!["id"]), "rejected"));
    await expect(
      asR(UA, (rs, f) =>
        scriptFromOpportunity(rs, f, WA, owner(UA), String(opps[5]!["id"]), {
          mode: "assemble",
          platform: "tiktok",
          language: "en",
          durationSec: 30,
        }),
      ),
    ).rejects.toThrow(/rejected/);
  });

  it("refuses opportunities without approved own evidence and without collected data", async () => {
    const configId = await asR(UA, (rs) => saveConfig(rs, WA, owner(UA), CONFIG));
    await asR(UA, (rs) => importQuestions(rs, WA, owner(UA), configId, QUESTIONS, "forum"));
    await asR(UA, (rs) => reclusterQuestions(rs, WA, owner(UA), configId));
    await asR(UA, (_rs, f) => addOwnEvidence(f, WA, owner(UA), EVIDENCE)); // added, not approved
    await expect(asR(UA, (rs) => generateOpportunities(rs, WA, owner(UA), configId, "assemble"))).rejects.toThrow(/approve at least one/);
    const empty = await setup();
    await expect(asR(UA, (rs) => generateOpportunities(rs, WA, owner(UA), empty.configId, "assemble"))).rejects.toThrow(
      /Collect customer questions/,
    );
    await expect(asR(UA, (rs) => generateOpportunities(rs, WA, owner(UA), empty.configId, "ai"))).rejects.toThrow(/No model/);
  });

  it("our own inbox is a connected source: question sentences only, no contact fields", async () => {
    const { configId } = await setup();
    const ev = await h.admin.query<{ id: string }>(
      `insert into source_events(id, workspace_id, source, external_id, type, occurred_at, received_at, correlation_id, payload_version, payload, dedupe_key)
       values (gen_random_uuid(), $1, 'gmail', 'm1', 'email.received', now(), now(), 'c1', 1, '{}', 'gmail:m1') returning id`,
      [WA],
    );
    await h.admin.query(
      `insert into inbox_items(id, workspace_id, event_id, title, summary, contact_name, contact_email) values (gen_random_uuid(), $1, $2, 'Question about pricing', 'Hi, how much would a follow-up assistant cost per month for us? Call me at +30 210 123 4567.', 'Maria P', 'maria@example.test')`,
      [WA, ev[0]!.id],
    );
    const r = await asR(UA, (rs) => importInbox(rs, WA, owner(UA), configId));
    expect(r.questions).toBe(1);
    const qs = await asR(UA, (rs) => rs.listQuestions(WA, configId));
    expect(JSON.stringify(qs)).not.toMatch(/Maria|maria@|210 123/);
    expect(qs[0]).toMatchObject({ origin: "inbox", sourceLabel: "our inbox" });
  });
});

// ---------------------------------------------------------------- live source against a stand-in of the documented API

const TT = (id: string, d: number) => ({
  id,
  text: `How we automated invoicing step ${id}`,
  createTimeISO: new Date(Date.now() - d * 86_400_000).toISOString(),
  webVideoUrl: `https://www.tiktok.com/@ops.example/video/${id}`,
  playCount: 1000,
  diggCount: 50,
  commentCount: 5,
  shareCount: 1,
  collectCount: 2,
  authorMeta: { name: "ops.example", fans: 9000 },
  videoMeta: { duration: 25 },
  hashtags: [{ name: "aiautomation" }],
});
let runSeq = 0;
function apify(state: { status: string; usage?: number | null; itemsFail?: boolean; startFail?: number }) {
  const calls: string[] = [];
  const rid = `apify-run-${++runSeq}`;
  const f = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    if (url.includes("/runs?")) {
      if (state.startFail) return new Response(JSON.stringify({ error: { message: "nope" } }), { status: state.startFail });
      return new Response(JSON.stringify({ data: { id: rid, status: "READY", defaultDatasetId: "ds-1" } }), { status: 201 });
    }
    if (url.endsWith("/abort")) return new Response(JSON.stringify({ data: { id: rid, status: "ABORTED", usageTotalUsd: 0.01 } }));
    if (url.includes("/actor-runs/"))
      return new Response(
        JSON.stringify({
          data: {
            id: rid,
            status: state.status,
            defaultDatasetId: "ds-1",
            usageTotalUsd: state.usage ?? null,
            statusMessage: state.status === "FAILED" ? "Actor failed" : null,
          },
        }),
      );
    if (url.includes("/datasets/ds-1/items")) {
      if (state.itemsFail) return new Response("upstream error", { status: 500 });
      return new Response(JSON.stringify([TT("1", 2), TT("2", 3), TT("1", 2), { errorCode: "NOT_FOUND", url: "x" }, TT("9", 120)]));
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { client: new ApifyClient("tok_test", f), calls, rid };
}
async function liveRun(state: Parameters<typeof apify>[0]) {
  const { configId } = await setup();
  const plan = await asR(UA, (rs) => planLiveRun(rs, WA, owner(UA), configId, "apify_tiktok"));
  const a = apify(state);
  await asR(UA, (rs) => launchLiveRun(rs, WA, plan.runId, a.client, plan));
  return { configId, plan, ...a };
}

describe("live source (Apify) with cost ceilings and failures", () => {
  it("records the run before calling the provider, sends the budget as the provider-side ceiling, ingests once, records the provider's charge", async () => {
    const st = { status: "RUNNING", usage: 0.004 as number | null };
    const { configId, plan, client, calls, rid } = await liveRun(st);
    expect(calls[0]).toMatch(/maxTotalChargeUsd=1&/);
    let run = await asR(UA, (rs) => rs.getRun(WA, plan.runId));
    expect(run).toMatchObject({ status: "running", providerRunId: rid, mode: "live", provider: "apify", budgetUsd: "1" });
    expect(await asR(UA, (rs) => refreshLiveRun(rs, WA, owner(UA), plan.runId, client))).toMatchObject({ status: "running" });
    st.status = "SUCCEEDED";
    st.usage = 0.021;
    const res = await asR(UA, (rs) => refreshLiveRun(rs, WA, owner(UA), plan.runId, client));
    expect(res).toMatchObject({ status: "succeeded", stored: 2, duplicates: 1, skipped: 1 });
    run = await asR(UA, (rs) => rs.getRun(WA, plan.runId));
    expect(run).toMatchObject({ status: "succeeded", costUsd: "0.021", itemsReceived: 5, itemsStored: 2, duplicates: 1, skipped: 2 });
    expect(String(run!["costNote"])).toMatch(/reported by Apify/);
    // a second refresh never ingests again
    expect(await asR(UA, (rs) => refreshLiveRun(rs, WA, owner(UA), plan.runId, client))).toEqual({ status: "succeeded" });
    const items = await asR(UA, (rs) => rs.listItems(WA, configId));
    expect(items).toHaveLength(2);
    expect(items[0]!["provenance"]).toMatchObject({
      source: "apify_tiktok",
      provider: "apify",
      actor: ACTORS.apify_tiktok.actor,
      providerRunId: rid,
      datasetId: "ds-1",
    });
  });

  it("a source failure while reading the dataset leaves the run retryable (nothing half-ingested)", async () => {
    const st = { status: "SUCCEEDED", usage: 0.02, itemsFail: true };
    const { configId, plan, client } = await liveRun(st);
    await expect(asR(UA, (rs) => refreshLiveRun(rs, WA, owner(UA), plan.runId, client))).rejects.toThrow(/Apify 500/);
    expect(await asR(UA, (rs) => rs.getRun(WA, plan.runId))).toMatchObject({ status: "running" });
    expect(await asR(UA, (rs) => rs.listItems(WA, configId))).toHaveLength(0);
    st.itemsFail = false;
    expect(await asR(UA, (rs) => refreshLiveRun(rs, WA, owner(UA), plan.runId, client))).toMatchObject({ status: "succeeded", stored: 2 });
  });

  it("provider-side failures are recorded with the reported charge; a refused start records a failed run; abort works", async () => {
    const failed = await liveRun({ status: "FAILED", usage: 0.003 });
    await asR(UA, (rs) => refreshLiveRun(rs, WA, owner(UA), failed.plan.runId, failed.client));
    expect(await asR(UA, (rs) => rs.getRun(WA, failed.plan.runId))).toMatchObject({
      status: "failed",
      costUsd: "0.003",
      error: "Actor failed",
    });

    const { configId } = await setup();
    const plan = await asR(UA, (rs) => planLiveRun(rs, WA, owner(UA), configId, "apify_tiktok"));
    const refused = apify({ status: "READY", startFail: 402 });
    expect(await asR(UA, (rs) => launchLiveRun(rs, WA, plan.runId, refused.client, plan))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/402/),
    });
    expect(await asR(UA, (rs) => rs.getRun(WA, plan.runId))).toMatchObject({ status: "failed", costUsd: null });

    const running = await liveRun({ status: "RUNNING" });
    await asR(UA, (rs) => abortLiveRun(rs, WA, owner(UA), running.plan.runId, running.client));
    expect(await asR(UA, (rs) => rs.getRun(WA, running.plan.runId))).toMatchObject({ status: "aborted", costUsd: "0.01" });
  });

  it("cost ceiling: the estimate is read from the actor price table and a run over budget is refused before any call", async () => {
    const { configId } = await setup();
    const saved = ACTORS.apify_tiktok.usdPer1000;
    try {
      ACTORS.apify_tiktok.usdPer1000 = 100; // 20 results -> $2.00 > $1 budget
      await expect(asR(UA, (rs) => planLiveRun(rs, WA, owner(UA), configId, "apify_tiktok"))).rejects.toThrow(/over the \$1\.00 budget/);
    } finally {
      ACTORS.apify_tiktok.usdPer1000 = saved;
    }
    const ok = await asR(UA, (rs) => planLiveRun(rs, WA, owner(UA), configId, "apify_tiktok"));
    expect(ok.estimatedUsd).toBeCloseTo((ok.maxResults / 1000) * saved, 6);
    expect(ok.maxResults).toBeLessThanOrEqual(CONFIG.maxItems);
    // nothing was started for the refused plan: only the accepted one exists
    expect(await asR(UA, (rs) => rs.listRuns(WA, configId))).toHaveLength(1);
  });

  it("refuses live runs without the permitted-use confirmation, for platforms not configured, or with a zero budget", async () => {
    const id = await asR(UA, (rs) => saveConfig(rs, WA, owner(UA), { ...CONFIG, permittedUseConfirmed: false }));
    await expect(asR(UA, (rs) => planLiveRun(rs, WA, owner(UA), id, "apify_tiktok"))).rejects.toThrow(/permitted/);
    const ig = await asR(UA, (rs) => saveConfig(rs, WA, owner(UA), { ...CONFIG, platforms: ["tiktok"] }));
    await expect(asR(UA, (rs) => planLiveRun(rs, WA, owner(UA), ig, "apify_instagram"))).rejects.toThrow(
      /not one of this configuration's platforms/,
    );
    const zero = await asR(UA, (rs) => saveConfig(rs, WA, owner(UA), { ...CONFIG, budgetUsd: 0 }));
    await expect(asR(UA, (rs) => planLiveRun(rs, WA, owner(UA), zero, "apify_tiktok"))).rejects.toThrow(/above \$0/);
  });
});

describe("workspace isolation (RLS)", () => {
  it("another workspace cannot read, write into, or plan from this workspace's research", async () => {
    const { configId } = await setup();
    await asR(UA, (rs) => importItems(rs, WA, owner(UA), configId, ITEMS_CSV, "export"));
    await asR(UA, (rs) => importQuestions(rs, WA, owner(UA), configId, QUESTIONS, "forum"));
    await asR(UA, (rs) => reclusterQuestions(rs, WA, owner(UA), configId));
    await asR(UA, (rs) => generateOpportunities(rs, WA, owner(UA), configId, "assemble"));
    // B, even naming A's workspace id directly, sees nothing
    for (const t of [
      "research_configs",
      "research_runs",
      "research_items",
      "research_questions",
      "research_clusters",
      "research_opportunities",
    ])
      expect(await asUser(UB, (s) => s.db.query(`select id from ${t} where workspace_id=$1`, [WA]))).toHaveLength(0);
    expect(await asR(UB, (rs) => rs.getConfig(WA, configId))).toBeUndefined();
    await expect(asR(UB, (rs) => importQuestions(rs, WA, owner(UB), configId, QUESTIONS, "x"))).rejects.toThrow(/not found/);
    await expect(
      asUser(UB, (s) =>
        s.db.query(
          `insert into research_configs(id,workspace_id,name,market,audience,created_by) values (gen_random_uuid(),$1,'x','xx','xx','x')`,
          [WA],
        ),
      ),
    ).rejects.toThrow();
    await expect(
      asUser(UB, (s) => s.db.query(`update research_opportunities set status='rejected' where workspace_id=$1 returning id`, [WA])),
    ).resolves.toHaveLength(0);
    // B's own research does not see A's items when its config has the same content
    const b = await setup(UB, WB);
    const r = await asR(UB, (rs) => importItems(rs, WB, owner(UB), b.configId, ITEMS_CSV, "export"));
    expect(r.stored).toBe(3); // de-duplication is per workspace and config, never across tenants
  });

  it("a viewer can read but not change research", async () => {
    const { configId } = await setup();
    const viewer = { id: UV, role: "viewer" };
    await expect(asR(UV, (rs) => importQuestions(rs, WA, viewer, configId, QUESTIONS, "x"))).rejects.toThrow(/Viewers/);
    // and RLS refuses the write even if the code check were skipped
    await expect(
      asUser(UV, (s) =>
        s.db.query(
          `insert into research_configs(id,workspace_id,name,market,audience,created_by) values (gen_random_uuid(),$1,'x','xx','xx','x')`,
          [WA],
        ),
      ),
    ).rejects.toThrow();
    expect(await asR(UV, (rs) => rs.getConfig(WA, configId))).toBeTruthy();
  });
});

describe("AI strategist through the router (no network: a stand-in router)", () => {
  it("stores only validated opportunities with the model provenance", async () => {
    const { configId } = await setup();
    await asR(UA, (rs) => importItems(rs, WA, owner(UA), configId, ITEMS_CSV, "export"));
    await asR(UA, (rs) => importQuestions(rs, WA, owner(UA), configId, QUESTIONS, "forum"));
    await asR(UA, (rs) => reclusterQuestions(rs, WA, owner(UA), configId));
    const op = (o: Record<string, unknown>) => ({
      topic: "What AI really costs a small firm",
      audience: "owners",
      problem: "They cannot budget for AI",
      clusterIds: ["C1"],
      itemIds: ["M1"],
      internalIds: ["E1"],
      pattern: "how-to hooks under 30s",
      angle: "Our assistant's real monthly cost",
      hook: "Our AI assistant costs 40 euros a month",
      format: "short video",
      style: "basic_motion",
      commercialReason: "Removes the first objection",
      uncertainty: "One project",
      relevance: 5,
      importance: 4,
      originality: 5,
      ...o,
    });
    const router = {
      available: () => true,
      structured: async () => ({
        value: { opportunities: [op({}), op({ topic: "made up", clusterIds: ["C42"] })] },
        tokensIn: 1200,
        tokensOut: 600,
        costEur: 0.03,
        modelLabel: "stand-in",
        reservedEur: 0.05,
        latencyMs: 9,
        billing: "api_metered",
      }),
    } as unknown as ModelRouter;
    const gen = await asR(UA, (rs) => generateOpportunities(rs, WA, owner(UA), configId, "ai", router));
    expect(gen.rejected).toEqual([{ topic: "made up", reason: "cited evidence that does not exist (C42)" }]);
    const opps = await asR(UA, (rs) => rs.listOpportunities(WA, configId));
    expect(opps).toHaveLength(1);
    expect(opps[0]).toMatchObject({ origin: "ai_strategist", model: { model: "stand-in", costEur: 0.03 } });
  });
});
