import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Store, openTestHarness, testUsers, type TestHarness } from "@aaf/database";
import {
  ModelRouter,
  TxBudgetLedger,
  providersFromEnv,
  dailyBudget,
  generateFollowUp,
  fixtureBriefs,
  AiSdkProvider,
  localModel,
  type ModelEnv,
} from "./index";
import { ToolGateway, BUILTIN_TOOLS } from "@aaf/tools";

/**
 * OPT-IN real inference smoke for R2.1/R2.2. Synthetic data only (the fixture person "Elena Example").
 *   API:   AAF_SMOKE_AI=1 with ANTHROPIC_API_KEY and AAF_AI_MODEL_DRAFT=claude-haiku-5-5 (official prices are built in)
 *   Local: AAF_SMOKE_LOCAL=1 with AAF_LLM_BASE_URL, AAF_LLM_MODEL, AAF_LLM_LOCATION=local
 * Bounded: one follow-up call, 700 output tokens, the real daily-cap ledger with a 0.05 cap, in-memory database. Nothing is sent.
 * Runs as a signed-in workspace owner, like the app: the budget functions refuse a connection that is not tied to a workspace.
 */
const env = process.env as unknown as ModelEnv;
const brief = fixtureBriefs(new Date())["fixture-elena"]!;
const on = process.env.AAF_SMOKE_AI === "1" || process.env.AAF_SMOKE_LOCAL === "1";

let UA = "11111111-0000-4000-8000-0000000000f1";
let h: TestHarness;
let WS: string;
const asOwner = <T>(fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: UA }, (q) => fn(new Store(q)));
const cap = Math.min(0.05, dailyBudget(env));
const costRows = (s: Store) =>
  s.db.query<{ provider: string; model: string; kind: string; costEur: number }>(
    `select provider, model, kind, cost_eur::float8 as cost_eur from cost_events where workspace_id=$1`,
    [WS],
  );
const deps = (s: Store, router: ModelRouter) => ({ store: s, gateway: new ToolGateway(s, BUILTIN_TOOLS), router, ownerName: "Smoke" });

if (on) {
  beforeEach(async () => {
    ({ UA } = testUsers({ UA }));
    h = await openTestHarness();
    WS = await asOwner((s) => s.provisionWorkspace("smoke"));
  });
  afterEach(async () => h.close());
}

describe.skipIf(process.env.AAF_SMOKE_AI !== "1")("real API inference (opt-in)", () => {
  it("one grounded follow-up through the API, reserved and settled under the daily cap", async () => {
    await asOwner(async (s) => {
      const router = new ModelRouter(s, providersFromEnv(env), { ledger: new TxBudgetLedger(s.db, cap), localAllowed: false });
      const d = await generateFollowUp(deps(s, router), WS, brief);
      const rows = await costRows(s);
      console.log(
        `[smoke:api] model=${d.model.model} runtime=${d.model.runtime} billing=${d.model.billing} latency=${d.model.latencyMs}ms tokens=${d.model.tokensIn}/${d.model.tokensOut} reserved=${d.cost.reserved} actual=${d.cost.actual} cited=${d.cited.map((c) => c.id).join(",")}`,
      );
      expect(d.model).toMatchObject({ runtime: "api", billing: "api_metered", priceEstimated: false });
      expect(d.cited.length).toBeGreaterThan(0);
      expect(d.cost.actual).toBeLessThanOrEqual(d.cost.reserved!);
      expect(rows).toEqual([
        { provider: "anthropic", model: d.model.model, kind: "usage_estimate", costEur: expect.closeTo(d.cost.actual, 8) },
      ]);
    });
  }, 60_000);
});

describe.skipIf(process.env.AAF_SMOKE_LOCAL !== "1")("real local inference (opt-in)", () => {
  beforeEach(async () => {
    await h.admin.exec(`update workspaces set ai_runtime='local' where id='${WS}'`);
  });
  it("one grounded follow-up on the local model: structured, labelled local, and never billed", async () => {
    await asOwner(async (s) => {
      const router = new ModelRouter(s, providersFromEnv(env), { ledger: new TxBudgetLedger(s.db, cap), localAllowed: true });
      const d = await generateFollowUp(deps(s, router), WS, brief);
      console.log(
        `[smoke:local] model=${d.model.model} runtime=${d.model.runtime} billing=${d.model.billing} latency=${d.model.latencyMs}ms cited=${d.cited.length}`,
      );
      expect(d.model).toMatchObject({ runtime: "local", billing: "local_no_charge", location: "local" });
      expect(d.cost).toEqual({ reserved: undefined, actual: 0 });
      expect(await costRows(s)).toEqual([]); // zero API billing: nothing reserved, nothing recorded
    });
  }, 180_000);

  it("a call that exceeds its time limit fails as a timeout and is not billed", async () => {
    await asOwner(async (s) => {
      const slow = new AiSdkProvider({
        id: "local-openai-compatible",
        location: "local",
        runtime: "local",
        model: localModel(process.env.AAF_LLM_BASE_URL!, process.env.AAF_LLM_MODEL!),
        modelLabel: process.env.AAF_LLM_MODEL!,
        timeoutMs: 50,
        maxRetries: 0,
      });
      const router = new ModelRouter(s, [slow], { ledger: new TxBudgetLedger(s.db, cap), localAllowed: true });
      await expect(generateFollowUp(deps(s, router), WS, brief)).rejects.toMatchObject({ code: "llm_timeout" });
      expect(await costRows(s)).toEqual([]);
    });
  }, 60_000);
});
