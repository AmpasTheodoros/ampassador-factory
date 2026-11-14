import { describe, it, expect } from "vitest";
import { Db, Store } from "@aaf/database";
import { ModelRouter, providersFromEnv } from "@aaf/brain";
import {
  FactoryStore,
  ResearchStore,
  ScriptContent,
  saveConfig,
  addOwnEvidence,
  approveOwnEvidence,
  importItems,
  importQuestions,
  reclusterQuestions,
  generateOpportunities,
  scriptFromOpportunity,
  type EvidenceRef,
} from "@aaf/factory";

/**
 * OPT-IN real-model smoke of Content Intelligence. Skipped unless AAF_SMOKE_AI=1 and a provider is configured through
 * the app's own env variables (ANTHROPIC_API_KEY + AAF_AI_MODEL_DRAFT). Three model calls at most: semantic grouping,
 * the strategist, one script draft; capped by a 0.20 EUR workspace budget. In-memory database, no other network.
 * The research rows are SYNTHETIC test data (example.test hosts): this proves the integration, not market findings.
 */
const on = process.env.AAF_SMOKE_AI === "1";
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!on)("Content Intelligence with the real model (opt-in)", () => {
  it("groups questions semantically, proposes validated opportunities and drafts a script that keeps its sources", async () => {
    const db = await Db.open();
    const store = new Store(db);
    const WS = "aaaaaaaa-0000-4000-8000-0000000000c1";
    await store.ensureWorkspace(WS, "smoke", "00000000-0000-4000-8000-0000000000c1");
    await db.query(`update workspaces set monthly_budget_eur=0.2 where id=$1`, [WS]);
    const router = new ModelRouter(store, providersFromEnv(process.env as never));
    expect(router.available(), "no provider configured in env").toBe(true);
    const rs = new ResearchStore(db);
    const f = new FactoryStore(db);
    const u = { id: "00000000-0000-4000-8000-0000000000c1", role: "owner" };

    const configId = await saveConfig(rs, WS, u, {
      name: "smoke",
      market: "AI implementation for small professional firms",
      audience: "owners of 5-20 person accounting and law firms",
      countries: ["GR"],
      languages: ["en"],
      platforms: ["tiktok", "instagram"],
      competitors: [],
      keywords: ["ai agents"],
      topics: ["AI automation", "invoicing", "client data"],
      periodDays: 30,
      budgetUsd: 0,
      maxItems: 30,
      permittedUseConfirmed: false,
    });
    const ev = await addOwnEvidence(f, WS, u, {
      title: "Invoice follow-up assistant",
      text: "We built an assistant that drafts invoice follow-ups for a 9 person accounting firm. It costs the client 40 euros a month in model usage. Client data stays in their own mailbox and every draft waits for a person to approve it.",
      source: "Client project notes, October 2026",
    });
    await approveOwnEvidence(rs, WS, u, ev);
    await importItems(
      rs,
      WS,
      u,
      configId,
      [
        "platform,url,author,caption,published_at,views,likes,comments,followers,duration_sec",
        `tiktok,https://www.tiktok.com/@ops.example.test/video/1,ops.example.test,"How we cut invoice chasing from 3 hours to 20 minutes. Comment AUTO",${day(3)},5200,310,22,12000,24`,
        `tiktok,https://www.tiktok.com/@ops.example.test/video/2,ops.example.test,3 mistakes firms make with AI automation,${day(5)},4100,120,9,12000,31`,
        `instagram,https://www.instagram.com/p/EXAMPLETEST3/,studio.example.test,Why does nobody automate invoicing?,${day(6)},,,14,,`,
      ].join("\n"),
      "synthetic smoke data",
    );
    await importQuestions(
      rs,
      WS,
      u,
      configId,
      [
        "How much does an AI assistant cost per month? | https://forum.example.test/t/1",
        "What is the monthly price of a tool like this for a small office? | https://forum.example.test/t/2",
        "Is it expensive to run these AI agents every day? | https://forum.example.test/t/3",
        "Is my client data safe with these AI tools? | https://forum.example.test/t/4",
        "Where does the data go when the AI reads our emails? | https://forum.example.test/t/5",
        "Will the AI send emails to clients without asking me? | https://forum.example.test/t/6",
        "How long does it take to set up for a firm of ten people? | https://forum.example.test/t/7",
        "Do I need a developer to maintain this? | https://forum.example.test/t/8",
      ].join("\n"),
      "synthetic smoke data",
    );

    const stage = <T>(name: string, p: Promise<T>) => p.catch((e) => Promise.reject(new Error(`${name}: ${(e as Error).message}`)));
    const rc = await stage("semantic grouping", reclusterQuestions(rs, WS, u, configId, "ai", router));
    expect(rc.method).toMatch(/^claude-partition:/);
    const gen = await stage("strategist", generateOpportunities(rs, WS, u, configId, "ai", router));
    const opps = await rs.listOpportunities(WS, configId);
    // every stored opportunity cites only real evidence and at least one piece of our own work
    for (const o of opps) {
      const e = o["evidence"] as EvidenceRef[];
      expect(e.some((x) => x.kind === "internal")).toBe(true);
      expect(e.some((x) => x.kind !== "internal")).toBe(true);
    }
    expect(opps.length).toBeGreaterThanOrEqual(3);

    const scriptId = await stage(
      "script draft",
      scriptFromOpportunity(
        rs,
        f,
        WS,
        u,
        String(opps[0]!["id"]),
        { mode: "ai", platform: "instagram_reels", language: "en", durationSec: 30 },
        router,
      ),
    );
    const s = ScriptContent.parse((await f.getScript(WS, scriptId))!["content"]);
    expect(s.origin).toBe("ai_draft");
    expect(s.hook.voice.replace(/[.!?]$/, "")).toBe(
      String(opps[0]!["hook"])
        .trim()
        .replace(/[.!?]$/, ""),
    ); // the chosen hook is kept
    expect(s.evidence.length).toBeGreaterThan(1);
    const spend = await store.monthSpendEur(WS);
    console.log(
      `[smoke] clusters=${rc.clusters} (${rc.method}) opportunities=${opps.length} rejected=${JSON.stringify(gen.rejected)} script hook="${s.hook.voice}" evidence=${s.evidence.length} spend=${spend.toFixed(5)} EUR`,
    );
    for (const o of opps) console.log(`[smoke] #${o["rank"]} ${o["score"]} ${o["confidence"]} | ${o["topic"]} | hook: ${o["hook"]}`);
    expect(spend).toBeLessThan(0.2);
    await db.close();
  }, 180_000);
});
