import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { Store, openTestHarness, testUsers, type TestHarness } from "@aaf/database";
import { ToolGateway, BUILTIN_TOOLS, R1_ALLOWED_TOOLS } from "@aaf/tools";
import {
  AiSdkProvider,
  ModelRouter,
  TxBudgetLedger,
  approveAndRun,
  editFollowUp,
  fixtureBriefs,
  fixtureReader,
  generateFollowUp,
  groundingFacts,
  loadPriorities,
  queueFollowUp,
  reconfirmReasons,
  dailyBudget,
  type BrainDeps,
} from "./index";

const NOW = new Date("2026-11-09T12:00:00Z");
const briefs = fixtureBriefs(NOW);
const ELENA = briefs["fixture-elena"]!;
const firstFact = `fact:${ELENA.facts[0]!.id}`;
const goodBody = "Hi Elena, you asked for the workshop outline after the panel and I still owe it to you. Is it still useful?";
const reply = (o: Record<string, unknown> = {}) =>
  JSON.stringify({ body: goodBody, confidence: 0.7, uncertainties: ["May already be sent"], factsUsed: [firstFact], ...o });

let UA = "11111111-0000-4000-8000-00000000000a";
let UB = "22222222-0000-4000-8000-00000000000b";
let h: TestHarness;
let WA: string, WB: string;
const asUser = <T>(u: string, fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: u }, (q) => fn(new Store(q)));

const seen: string[] = [];
function model(result: string | Error) {
  return new MockLanguageModelV4({
    doGenerate: async (o) => {
      seen.push(JSON.stringify(o.prompt));
      if (result instanceof Error) throw result;
      return {
        content: [{ type: "text" as const, text: result }],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: {
          inputTokens: { total: 1000, noCache: 1000, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 100, text: 100, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}
function depsFor(store: Store, result?: string | Error, cap = 2): BrainDeps {
  const gateway = new ToolGateway(store, BUILTIN_TOOLS, { sleep: async () => {}, allowedTools: R1_ALLOWED_TOOLS });
  if (result === undefined) return { store, gateway, ownerName: "Theo", router: new ModelRouter(store, []) };
  const provider = new AiSdkProvider({
    id: "p",
    location: "cloud",
    model: Object.assign(model(result), { modelId: "mock-draft" }), // what the provider reports it served
    modelLabel: "mock-draft",
    maxRetries: 0,
    pricing: { eurPerMIn: 10, eurPerMOut: 10, estimated: false },
  });
  return { store, gateway, ownerName: "Theo", router: new ModelRouter(store, [provider], { ledger: new TxBudgetLedger(store.db, cap) }) };
}
const costs = (s: Store, ws: string) =>
  s.db.query<{ kind: string; costEur: number }>(`select kind, cost_eur::float8 as cost_eur from cost_events where workspace_id=$1`, [ws]);
const approvals = (s: Store, ws: string) => s.listApprovals(ws);
const queue = (deps: BrainDeps, ws: string, draft: Awaited<ReturnType<typeof generateFollowUp>>) =>
  queueFollowUp(deps, ws, {
    personId: "fixture-elena",
    personName: "Elena Example",
    draft,
    reconfirm: ["check"],
    retrievedAt: NOW.toISOString(),
    userId: UA,
  });

beforeEach(async () => {
  seen.length = 0;
  ({ UA, UB } = testUsers({ UA, UB }));
  h = await openTestHarness();
  WA = await asUser(UA, (s) => s.provisionWorkspace("A"));
  WB = await asUser(UB, (s) => s.provisionWorkspace("B"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await h.close();
});

describe("relationship context", () => {
  it("an old record is flagged for reconfirmation, with the open promise and uncertain fact named", () => {
    const r = reconfirmReasons(ELENA, undefined, NOW);
    expect(r[0]).toMatch(/30 days ago/);
    expect(r.join(" ")).toMatch(/may already be done outside NetworkRadar: "Send Elena the workshop outline"/);
    expect(r.join(" ")).toMatch(/uncertain/);
  });
  it("a recent record with nothing doubtful asks for nothing", () => {
    expect(reconfirmReasons(briefs["fixture-marco"], { id: "a", title: "t", confidence: 0.8 }, NOW)).toEqual([]);
  });
  it("missing data is reported as missing", () => {
    expect(reconfirmReasons(undefined, undefined, NOW)[0]).toMatch(/could be loaded/);
    expect(reconfirmReasons(briefs["fixture-empty"], undefined, NOW)).toContain("No interaction is recorded.");
  });
  it("priorities keep NetworkRadar's order and carry its promises, history and next move unchanged", async () => {
    const { cards } = await loadPriorities(fixtureReader(NOW), NOW);
    expect(cards.map((c) => c.person.name)).toEqual(["Elena Example", "Marco Sample", "Ghost Person"]);
    expect(cards[0]).toMatchObject({
      person: { id: "fixture-elena" },
      promised: [{ what: "Send Elena the workshop outline" }],
      nextMove: { move: "Send Elena the workshop outline" },
    });
    expect(cards[0]!.reconfirm.join(" ")).toMatch(/due .*low \(50%\)|low \(50%\)/);
  });
  it("an action that matches no single person shows no invented history, and does not hide the others", async () => {
    const { cards } = await loadPriorities(fixtureReader(NOW), NOW);
    expect(cards[2]).toMatchObject({ contextError: "person_not_resolved", promised: [], recentHistory: [] });
    expect(cards[2]!.person.id).toBeUndefined();
  });
  it("two records sharing a name are not guessed between", async () => {
    const reader = fixtureReader(NOW);
    const twins = {
      ...reader,
      searchPeople: async () => ({
        data: [
          { id: "x", name: "Elena Example" },
          { id: "y", name: "Elena Example" },
        ],
        source: { system: "t", tool: "t", retrievedAt: "", recordIds: [] },
      }),
    };
    expect((await loadPriorities(twins, NOW)).cards[0]).toMatchObject({ contextError: "person_not_resolved" });
  });
  it("shows at most five", async () => {
    const reader = fixtureReader(NOW);
    const many = {
      ...reader,
      getTodayActions: async () => ({
        data: Array.from({ length: 8 }, (_, i) => ({ id: `a${i}`, title: "t", person: "Nobody" })),
        source: { system: "t", tool: "t", retrievedAt: NOW.toISOString(), recordIds: [] },
      }),
    };
    expect((await loadPriorities(many, NOW)).cards).toHaveLength(5);
  });
});

describe("follow-up generation", () => {
  it("with no model there is no draft, no template and no proposal", async () => {
    await asUser(UA, async (s) => {
      await expect(generateFollowUp(depsFor(s), WA, ELENA)).rejects.toMatchObject({ code: "no_provider" });
      expect(await approvals(s, WA)).toHaveLength(0);
    });
  });
  it("nothing recorded means no call at all, rather than generic outreach", async () => {
    await asUser(UA, async (s) => {
      await expect(generateFollowUp(depsFor(s, reply()), WA, briefs["fixture-empty"]!)).rejects.toMatchObject({ code: "no_grounding" });
      expect(seen).toHaveLength(0);
    });
  });
  it("records what was held before the call and what it cost after, and sends the record fenced as data", async () => {
    await asUser(UA, async (s) => {
      const d = await generateFollowUp(depsFor(s, reply()), WA, ELENA);
      expect(d.body).toBe(goodBody);
      expect(d.cited.map((f) => f.id)).toEqual([firstFact]);
      expect(d.model).toMatchObject({ model: "mock-draft", tokensIn: 1000, tokensOut: 100, priceEstimated: false });
      expect(d.cost.actual).toBeCloseTo(0.011, 6);
      expect(d.cost.reserved!).toBeGreaterThan(d.cost.actual);
      expect(await costs(s, WA)).toEqual([{ kind: "usage_estimate", costEur: expect.closeTo(0.011, 6) }]);
      expect(seen[0]).toContain("<relationship_record");
      expect(seen[0]).toContain("workshop outline");
    });
  });
  it.each([
    ["a citation that does not exist", reply({ factsUsed: ["fact:invented"] }), "llm_ungrounded"],
    ["generic outreach", reply({ body: "Hi Elena, I hope this finds you well and I wanted to touch base with you soon." }), "llm_generic"],
    [
      "a message not addressed to the person",
      reply({ body: "Hello there, I still owe you the workshop outline from our conversation." }),
      "llm_generic",
    ],
    [
      "a link",
      reply({ body: "Hi Elena, here is the workshop outline you asked for: https://example.org/outline thanks." }),
      "llm_draft_rejected",
    ],
  ])("%s is discarded, and the call is still charged", async (_n, out, code) => {
    await asUser(UA, async (s) => {
      await expect(generateFollowUp(depsFor(s, out), WA, ELENA)).rejects.toMatchObject({ code });
      expect(await costs(s, WA)).toHaveLength(1);
    });
  });
  it("every entry offered to the model is real", () => {
    expect(groundingFacts(ELENA).map((f) => f.id)).toEqual(["fact:f1", "fact:f2", "commitment:c1", `history:${ELENA.history[0]!.at}`]);
  });
});

describe("budget and unknown outcomes", () => {
  it.each([
    [undefined, 2],
    ["0.5", 0.5],
    ["2", 2],
    ["50", 2],
    ["0", 2],
    ["nonsense", 2],
  ])("a configured daily budget of %s means %d", (v, want) => {
    expect(dailyBudget({ AAF_AI_DAILY_BUDGET_USD: v })).toBe(want);
  });
  const timeout = Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
  it("a timeout is charged at the amount held, flagged as unconfirmed", async () => {
    await asUser(UA, async (s) => {
      await expect(generateFollowUp(depsFor(s, timeout), WA, ELENA)).rejects.toMatchObject({ code: "llm_timeout" });
      expect((await costs(s, WA))[0]).toMatchObject({ kind: "unconfirmed_charge" });
    });
  });
  it("a broken connection is charged too: the provider may have billed it", async () => {
    await asUser(UA, async (s) => {
      await expect(generateFollowUp(depsFor(s, new Error("fetch failed")), WA, ELENA)).rejects.toMatchObject({
        code: "llm_unknown_outcome",
      });
      expect((await costs(s, WA))[0]).toMatchObject({ kind: "unconfirmed_charge" });
    });
  });
  it("a provider that answered with an error releases the hold", async () => {
    await asUser(UA, async (s) => {
      const e = Object.assign(new Error("bad key"), { statusCode: 401 });
      await expect(generateFollowUp(depsFor(s, e), WA, ELENA)).rejects.toMatchObject({ code: "llm_error" });
      expect(await costs(s, WA)).toHaveLength(0);
    });
  });
  it("the daily cap refuses before the model is called, counting spend already made today", async () => {
    await asUser(UA, async (s) => {
      await generateFollowUp(depsFor(s, reply()), WA, ELENA);
      seen.length = 0;
      await expect(generateFollowUp(depsFor(s, reply(), 0.02), WA, ELENA)).rejects.toMatchObject({ code: "budget_exceeded" });
      expect(seen).toHaveLength(0);
    });
  });
  it("the cap is per workspace", async () => {
    await asUser(UA, (s) => generateFollowUp(depsFor(s, reply()), WA, ELENA));
    await asUser(UB, async (s) => {
      await expect(generateFollowUp(depsFor(s, reply(), 0.05), WB, ELENA)).resolves.toBeDefined();
    });
  });
});

describe("human control", () => {
  const draft = (deps: BrainDeps) => generateFollowUp(deps, WA, ELENA);
  it("a generated follow-up waits for approval and shows its provenance, facts, cost and doubts", async () => {
    await asUser(UA, async (s) => {
      const deps = depsFor(s, reply());
      const id = await queue(deps, WA, await draft(deps));
      const a = (await s.getApproval(WA, id))!;
      expect(a["status"]).toBe("awaiting_approval");
      expect(a["payload"]).toEqual({ personId: "fixture-elena", personName: "Elena Example", body: goodBody });
      expect(a["sourceContext"]).toMatchObject({
        draftSource: "llm",
        model: { model: "mock-draft" },
        confidence: 0.7,
        uncertainties: ["May already be sent"],
        facts: [{ label: "Recorded they asked", value: ELENA.facts[0]!.fact }],
      });
    });
  });
  it("an edit replaces the proposal under a new hash, audited, and is marked as edited", async () => {
    await asUser(UA, async (s) => {
      const deps = depsFor(s, reply());
      const first = await queue(deps, WA, await draft(deps));
      const second = await editFollowUp(deps, WA, first, { id: UA, role: "owner" }, "Hi Elena, my own words.");
      expect((await s.getApproval(WA, first))!["status"]).toBe("rejected");
      const b = (await s.getApproval(WA, second))!;
      expect(b["status"]).toBe("awaiting_approval");
      expect(b["payloadHash"]).not.toBe((await s.getApproval(WA, first))!["payloadHash"]);
      expect(b["sourceContext"]).toMatchObject({ draftSource: "llm_edited", editedFrom: first });
      expect((await s.listAudit(WA, "approval", second)).map((x) => x["action"])).toContain("approval.edited");
    });
  });
  it("a viewer cannot edit", async () => {
    await asUser(UA, async (s) => {
      const deps = depsFor(s, reply());
      const id = await queue(deps, WA, await draft(deps));
      await expect(editFollowUp(deps, WA, id, { id: "v", role: "viewer" }, "changed")).rejects.toThrow();
    });
  });
  it("rejecting closes it", async () => {
    await asUser(UA, async (s) => {
      const deps = depsFor(s, reply());
      const id = await queue(deps, WA, await draft(deps));
      await deps.gateway.decide(WA, id, "reject", { id: UA, role: "owner" }, { note: "no" });
      expect((await s.getApproval(WA, id))!["status"]).toBe("rejected");
    });
  });
  it("approving delivers nothing and makes no network call: it only releases the text and creates a task", async () => {
    const f = vi.fn();
    await asUser(UA, async (s) => {
      const deps = depsFor(s, reply());
      const id = await queue(deps, WA, await draft(deps));
      vi.stubGlobal("fetch", f);
      const r = await approveAndRun(deps, WA, id, { id: UA, role: "owner" });
      expect(r.ok).toBe(true);
      const receipt = (await s.listReceipts(WA, id)).find((x) => x["ok"])!;
      expect(receipt["result"]).toEqual({ delivered: false, channel: "manual_copy", body: goodBody });
      expect((await s.listTasks(WA, "open")).map((t) => t["title"])).toEqual([
        expect.stringContaining("Send the approved follow-up to Elena Example yourself"),
      ]);
    });
    expect(f).not.toHaveBeenCalled();
  });
  it("sending tools stay refused by server policy", async () => {
    await asUser(UA, async (s) => {
      const deps = depsFor(s, reply());
      for (const toolId of ["gmail.send", "gmail.create_draft"]) {
        const r = await deps.gateway.invoke({
          workspaceId: WA,
          actor: { id: UA, kind: "user" },
          toolId,
          input: { to: "x@example.org", subject: "s", body: "b" },
        });
        expect(r).toMatchObject({ status: "denied", code: "not_allowed" });
      }
    });
  });
  it("another workspace cannot read the proposal", async () => {
    const id = await asUser(UA, async (s) => {
      const deps = depsFor(s, reply());
      return queue(deps, WA, await draft(deps));
    });
    await asUser(UB, async (s) => {
      expect(await s.getApproval(WA, id)).toBeUndefined();
      expect(await approvals(s, WA)).toHaveLength(0);
    });
  });
});
