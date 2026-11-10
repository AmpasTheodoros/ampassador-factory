import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { z } from "zod";
import { Store, openTestHarness, testUsers, type TestHarness } from "@aaf/database";
import {
  ANTHROPIC_PRICES,
  AiSdkProvider,
  ModelRouter,
  TxBudgetLedger,
  anthropicModelProblem,
  costFromUsage,
  inputTokenBound,
  providersFromEnv,
} from "./index";
import { STRIPPED_ENV } from "./personal-cli";

const HAIKU = "claude-haiku-5-5";
const PRICE = ANTHROPIC_PRICES[HAIKU]!;
const Out = z.object({ answer: z.string() });
const ENV = { ANTHROPIC_API_KEY: "sk-ant-test-not-real", AAF_AI_MODEL_DRAFT: HAIKU };

const headerMap = (hs: HeadersInit | undefined) => {
  const out: Record<string, string> = {};
  new Headers(hs).forEach((v, k) => (out[k] = v));
  return out;
};

/** A stand-in for api.anthropic.com that records every request and answers in the Messages API format. */
function fakeAnthropic(usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ url: String(input), headers: headerMap(init?.headers), body });
    const json = JSON.stringify({ answer: "direct" });
    const tools = (body["tools"] as { name: string }[] | undefined) ?? [];
    const content = tools.length
      ? [{ type: "tool_use", id: "toolu_1", name: tools[0]!.name, input: { answer: "direct" } }]
      : [{ type: "text", text: json }];
    return new Response(
      JSON.stringify({
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: HAIKU,
        content,
        stop_reason: tools.length ? "tool_use" : "end_turn",
        stop_sequence: null,
        usage,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  return { calls, fetchImpl };
}

let UA = "11111111-0000-4000-8000-00000000000a";
let UB = "22222222-0000-4000-8000-00000000000b";
let h: TestHarness;
let WA: string;
const asUser = <T>(u: string, fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: u }, (q) => fn(new Store(q)));
const costRows = (s: Store, ws: string) =>
  s.db.query<{ provider: string; model: string; kind: string; costEur: number; tokensIn: number; tokensOut: number }>(
    `select provider, model, kind, cost_eur::float8 as cost_eur, tokens_in, tokens_out from cost_events where workspace_id=$1`,
    [ws],
  );

beforeEach(async () => {
  ({ UA, UB } = testUsers({ UA, UB }));
  h = await openTestHarness();
  WA = await asUser(UA, (s) => s.provisionWorkspace("A"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await h.close();
});

describe("direct Anthropic provider resolution", () => {
  it("a key and a native model id give one Anthropic provider with the official prices", () => {
    const [p, ...rest] = providersFromEnv(ENV);
    expect(rest).toEqual([]);
    expect(p).toMatchObject({ id: "anthropic", modelLabel: HAIKU, runtime: "api", location: "cloud", pricing: PRICE });
    expect(PRICE).toMatchObject({ eurPerMIn: 0.1, eurPerMOut: 0.5, cacheReadMultiplier: 0.1, cacheWriteMultiplier: 2 });
    expect(PRICE.longContext).toEqual({ aboveInputTokens: 100_000, eurPerMIn: 0.5, eurPerMOut: 2.5 });
  });
  it.each([
    ["a gateway-style id", "anthropic/claude-haiku-5-5", /not a native Anthropic model id/],
    ["an id with no official price", "claude-unknown-9", /no official price/],
    ["an uppercase id", "Claude-Haiku-5-5", /not a native Anthropic model id/],
  ])("%s builds no provider and explains why", (_n, model, why) => {
    expect(providersFromEnv({ ...ENV, AAF_AI_MODEL_DRAFT: model })).toEqual([]);
    expect(anthropicModelProblem(model)).toMatch(why);
  });
  it("without a key there is no cloud provider, and a call fails safely before any request", async () => {
    const { calls, fetchImpl } = fakeAnthropic();
    const providers = providersFromEnv({ AAF_AI_MODEL_DRAFT: HAIKU }, { fetchImpl });
    expect(providers).toEqual([]);
    await asUser(UA, async (s) => {
      await expect(new ModelRouter(s, providers).structured(WA, "draft", "hybrid", { system: "s", user: "u" }, Out)).rejects.toMatchObject({
        code: "no_provider",
      });
    });
    expect(calls).toHaveLength(0);
  });
  it("a bare model string is refused: the AI SDK would resolve it through the AI Gateway", () => {
    expect(() => new AiSdkProvider({ id: "x", location: "cloud", model: "anthropic/claude-haiku-5-5" as never, modelLabel: "x" })).toThrow(
      /AI Gateway/,
    );
  });
});

describe("requests go to api.anthropic.com and nowhere else", () => {
  it("one structured call: Messages API endpoint, x-api-key, native model id, low effort; never a gateway host", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://redirect.example/v1"); // must not redirect the app
    vi.stubEnv("AI_GATEWAY_API_KEY", "should-not-be-used");
    const { calls, fetchImpl } = fakeAnthropic();
    await asUser(UA, async (s) => {
      const r = await new ModelRouter(s, providersFromEnv(ENV, { fetchImpl }), { ledger: new TxBudgetLedger(s.db, 2) }).structured(
        WA,
        "draft",
        "hybrid",
        { system: "s", user: "synthetic", maxOutputTokens: 200 },
        Out,
      );
      expect(r).toMatchObject({
        value: { answer: "direct" },
        providerId: "anthropic",
        modelLabel: HAIKU,
        runtime: "api",
        billing: "api_metered",
      });
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(calls[0]!.headers["x-api-key"]).toBe(ENV.ANTHROPIC_API_KEY);
    expect(calls[0]!.body["model"]).toBe(HAIKU);
    expect(JSON.stringify(calls[0]!.body)).toContain('"effort":"low"');
    expect(calls.some((c) => /gateway|vercel/i.test(c.url))).toBe(false);
  });
});

describe("cost: reserved before, settled from reported usage, provenance recorded", () => {
  it("settles the actual cost from usage, under the amount reserved, with provider and served model", async () => {
    const { fetchImpl } = fakeAnthropic({
      input_tokens: 1200,
      output_tokens: 150,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    });
    await asUser(UA, async (s) => {
      const r = await new ModelRouter(s, providersFromEnv(ENV, { fetchImpl }), { ledger: new TxBudgetLedger(s.db, 2) }).structured(
        WA,
        "draft",
        "hybrid",
        { system: "s", user: "synthetic", maxOutputTokens: 700 },
        Out,
      );
      expect(r.costEur).toBeCloseTo((1200 * 0.1 + 150 * 0.5) / 1e6, 10);
      expect(r.reservedEur!).toBeGreaterThan(r.costEur);
      expect(await costRows(s, WA)).toEqual([
        {
          provider: "anthropic",
          model: HAIKU,
          kind: "usage_estimate",
          costEur: expect.closeTo(r.costEur, 10),
          tokensIn: r.tokensIn,
          tokensOut: 150,
        },
      ]);
    });
  });
  it("prices cache reads and writes at their own rates, and the long-context card for the whole request", () => {
    expect(costFromUsage(PRICE, { inputTokens: 10_000, outputTokens: 0, cacheReadTokens: 8_000, cacheWriteTokens: 1_000 })).toBeCloseTo(
      (1_000 * 0.1 + 8_000 * 0.1 * 0.1 + 1_000 * 0.1 * 2) / 1e6,
      12,
    );
    expect(costFromUsage(PRICE, { inputTokens: 150_000, outputTokens: 1_000 })).toBeCloseTo((150_000 * 0.5 + 1_000 * 2.5) / 1e6, 12);
    expect(costFromUsage(PRICE, { inputTokens: 100_000, outputTokens: 1_000 })).toBeCloseTo((100_000 * 0.1 + 1_000 * 0.5) / 1e6, 12);
  });
  it("the reservation never underestimates: non-Latin text, cache writes, the long-context tier and every retry are covered", () => {
    const router = new ModelRouter(undefined as never, []);
    const [p] = providersFromEnv(ENV);
    const greek = "Μετά το introductory call, ο Alberto εξήγησε το Techbridge. ".repeat(100);
    const bound = inputTokenBound({ system: "", user: greek });
    expect(bound).toBeGreaterThanOrEqual(new TextEncoder().encode(greek).length); // >= one token per byte, so >= any tokenizer's count
    expect(bound).toBeGreaterThan(greek.length / 3);
    // even if every input token were a 1-hour cache write and every output token were used, on every attempt
    const worst = router.worstCase(p!, bound, 700);
    const actualMax = costFromUsage(PRICE, { inputTokens: bound, outputTokens: 700, cacheWriteTokens: bound }) * p!.maxAttempts;
    expect(worst).toBeGreaterThanOrEqual(actualMax);
    // past 100K input tokens the long-context card applies to the reservation too
    const longWorst = router.worstCase(p!, 150_000, 700);
    expect(longWorst).toBeGreaterThanOrEqual(
      costFromUsage(PRICE, { inputTokens: 150_000, outputTokens: 700, cacheWriteTokens: 150_000 }) * p!.maxAttempts,
    );
  });
});

describe("runtimes stay independent", () => {
  it("a local model is configured and billed separately from the Anthropic key", () => {
    const ps = providersFromEnv({ ...ENV, AAF_LLM_BASE_URL: "http://127.0.0.1:11434/v1", AAF_LLM_MODEL: "m", AAF_LLM_LOCATION: "local" });
    expect(ps.map((p) => [p.id, p.runtime, p.pricing.eurPerMIn])).toEqual([
      ["anthropic", "api", 0.1],
      ["local-openai-compatible", "local", 0],
    ]);
  });
  it("the personal CLI never receives the API key or an endpoint override", () => {
    for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS"])
      expect(STRIPPED_ENV).toContain(k);
  });
});
