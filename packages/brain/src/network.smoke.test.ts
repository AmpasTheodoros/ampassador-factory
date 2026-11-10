import { describe, it, expect } from "vitest";
import { Db, Store } from "@aaf/database";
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
 *   API:   AAF_SMOKE_AI=1 with AI_GATEWAY_API_KEY, AAF_AI_MODEL_DRAFT and real prices (AAF_AI_PRICE_IN_PER_M / _OUT_PER_M)
 *   Local: AAF_SMOKE_LOCAL=1 with AAF_LLM_BASE_URL, AAF_LLM_MODEL, AAF_LLM_LOCATION=local
 * Bounded: one follow-up call, 700 output tokens, the real daily-cap ledger with a 0.05 cap, in-memory database. Nothing is sent.
 */
const env = process.env as unknown as ModelEnv;
const NOW = new Date();
const brief = fixtureBriefs(NOW)["fixture-elena"]!;

async function setup(runtime: "api" | "local") {
  const db = await Db.open();
  const store = new Store(db);
  const WS = "aaaaaaaa-0000-4000-8000-0000000000f1";
  await store.ensureWorkspace(WS, "smoke", "00000000-0000-4000-8000-0000000000aa");
  await db.query(`update workspaces set ai_runtime=$2 where id=$1`, [WS, runtime]);
  const cap = Math.min(0.05, dailyBudget(env));
  return { db, store, WS, cap };
}
const costRows = (s: Store, ws: string) =>
  s.db.query<{ provider: string; model: string; kind: string; costEur: number }>(
    `select provider, model, kind, cost_eur::float8 as cost_eur from cost_events where workspace_id=$1`,
    [ws],
  );

describe.skipIf(process.env.AAF_SMOKE_AI !== "1")("real API inference (opt-in)", () => {
  it("one grounded follow-up through the API, reserved and settled under the daily cap", async () => {
    const { db, store, WS, cap } = await setup("api");
    const router = new ModelRouter(store, providersFromEnv(env), { ledger: new TxBudgetLedger(db, cap), localAllowed: false });
    const d = await generateFollowUp({ store, gateway: new ToolGateway(store, BUILTIN_TOOLS), router, ownerName: "Smoke" }, WS, brief);
    const rows = await costRows(store, WS);
    console.log(
      `[smoke:api] model=${d.model.model} runtime=${d.model.runtime} billing=${d.model.billing} latency=${d.model.latencyMs}ms tokens=${d.model.tokensIn}/${d.model.tokensOut} reserved=${d.cost.reserved} actual=${d.cost.actual} cited=${d.cited.map((c) => c.id).join(",")}`,
    );
    expect(d.model).toMatchObject({ runtime: "api", billing: "api_metered", priceEstimated: false });
    expect(d.cited.length).toBeGreaterThan(0);
    expect(d.cost.actual).toBeLessThanOrEqual(d.cost.reserved!);
    expect(rows).toEqual([
      {
        provider: expect.stringContaining("gateway"),
        model: d.model.model,
        kind: "usage_estimate",
        costEur: expect.closeTo(d.cost.actual, 8),
      },
    ]);
    await db.close();
  }, 60_000);
});

describe.skipIf(process.env.AAF_SMOKE_LOCAL !== "1")("real local inference (opt-in)", () => {
  it("one grounded follow-up on the local model: structured, labelled local, and never billed", async () => {
    const { db, store, WS, cap } = await setup("local");
    const router = new ModelRouter(store, providersFromEnv(env), { ledger: new TxBudgetLedger(db, cap), localAllowed: true });
    const d = await generateFollowUp({ store, gateway: new ToolGateway(store, BUILTIN_TOOLS), router, ownerName: "Smoke" }, WS, brief);
    console.log(
      `[smoke:local] model=${d.model.model} runtime=${d.model.runtime} billing=${d.model.billing} latency=${d.model.latencyMs}ms cited=${d.cited.length}`,
    );
    expect(d.model).toMatchObject({ runtime: "local", billing: "local_no_charge", location: "local" });
    expect(d.cost).toEqual({ reserved: undefined, actual: 0 });
    expect(await costRows(store, WS)).toEqual([]); // zero API billing: nothing reserved, nothing recorded
    await db.close();
  }, 180_000);

  it("a call that exceeds its time limit fails as a timeout and is not billed", async () => {
    const { db, store, WS, cap } = await setup("local");
    const slow = new AiSdkProvider({
      id: "local-openai-compatible",
      location: "local",
      runtime: "local",
      model: localModel(process.env.AAF_LLM_BASE_URL!, process.env.AAF_LLM_MODEL!),
      modelLabel: process.env.AAF_LLM_MODEL!,
      timeoutMs: 50,
      maxRetries: 0,
    });
    const router = new ModelRouter(store, [slow], { ledger: new TxBudgetLedger(db, cap), localAllowed: true });
    await expect(
      generateFollowUp({ store, gateway: new ToolGateway(store, BUILTIN_TOOLS), router, ownerName: "Smoke" }, WS, brief),
    ).rejects.toMatchObject({
      code: "llm_timeout",
    });
    expect(await costRows(store, WS)).toEqual([]);
    await db.close();
  }, 60_000);
});
