import { AiSdkProvider, anthropicModel, localModel } from "./ai";
import type { AiTask, Pricing } from "./llm";

export interface ModelEnv {
  /** Server-side only. First-party Anthropic API key; inference goes directly to api.anthropic.com. */
  ANTHROPIC_API_KEY?: string;
  /** Native Anthropic model ids, e.g. "claude-haiku-5-5" (no "anthropic/" prefix). No default model id is hardcoded. */
  AAF_AI_MODEL_CLASSIFY?: string;
  AAF_AI_MODEL_DRAFT?: string;
  AAF_LLM_BASE_URL?: string;
  AAF_LLM_MODEL?: string;
  AAF_LLM_API_KEY?: string;
  AAF_LLM_LOCATION?: "cloud" | "local";
  /** Prices for a remote OpenAI-compatible endpoint only. Anthropic models use ANTHROPIC_PRICES. */
  AAF_AI_PRICE_IN_PER_M?: string | number;
  AAF_AI_PRICE_OUT_PER_M?: string | number;
  /** Ceiling on model spend per UTC day. Never above MAX_DAILY_BUDGET_USD in this release. */
  AAF_AI_DAILY_BUDGET_USD?: string | number;
}

export const MAX_DAILY_BUDGET_USD = 2;

/** Fails safe: anything missing, invalid or above the maximum becomes the maximum. */
export function dailyBudget(env: ModelEnv): number {
  const n = Number(env.AAF_AI_DAILY_BUDGET_USD);
  return env.AAF_AI_DAILY_BUDGET_USD !== undefined && Number.isFinite(n) && n > 0 && n <= MAX_DAILY_BUDGET_USD ? n : MAX_DAILY_BUDGET_USD;
}

/**
 * Anthropic's first-party API prices in USD per million tokens (checked 2026-11-10). Only models listed here can be used:
 * an unlisted model has no trustworthy price, so no provider is built for it. Cache writes are charged at the 1-hour TTL's
 * 2x, the higher of the two, so a cache write can never cost more than was reserved.
 */
export const ANTHROPIC_PRICES: Readonly<Record<string, Pricing>> = {
  "claude-haiku-5-5": {
    eurPerMIn: 0.1,
    eurPerMOut: 0.5,
    estimated: false,
    cacheReadMultiplier: 0.1,
    cacheWriteMultiplier: 2,
    longContext: { aboveInputTokens: 100_000, eurPerMIn: 0.5, eurPerMOut: 2.5 },
  },
};

/** A native Anthropic model id: lowercase, starts with "claude-", no provider prefix or slash. */
export const NATIVE_ANTHROPIC_MODEL = /^claude-[a-z0-9-]+$/;

/** Why the configured Anthropic model cannot be used, or undefined when it can. */
export function anthropicModelProblem(model: string | undefined): string | undefined {
  if (!model) return undefined;
  if (!NATIVE_ANTHROPIC_MODEL.test(model))
    return `"${model}" is not a native Anthropic model id (expected e.g. claude-haiku-5-5, no prefix)`;
  if (!ANTHROPIC_PRICES[model]) return `"${model}" has no official price in ANTHROPIC_PRICES, so its cost could not be bounded`;
  return undefined;
}

function remotePricing(env: ModelEnv): Pricing | undefined {
  const i = Number(env.AAF_AI_PRICE_IN_PER_M);
  const o = Number(env.AAF_AI_PRICE_OUT_PER_M);
  return Number.isFinite(i) &&
    Number.isFinite(o) &&
    env.AAF_AI_PRICE_IN_PER_M !== undefined &&
    env.AAF_AI_PRICE_OUT_PER_M !== undefined &&
    i >= 0 &&
    o >= 0
    ? { eurPerMIn: i, eurPerMOut: o, estimated: false }
    : undefined; // undefined => pessimistic estimated default, so the budget still binds
}

/** Pure function of config. Used identically by the web app and by background workers. `fetchImpl` is a test seam. */
export function providersFromEnv(env: ModelEnv, opts: { fetchImpl?: typeof fetch } = {}): AiSdkProvider[] {
  const out: AiSdkProvider[] = [];
  if (env.ANTHROPIC_API_KEY) {
    const key = env.ANTHROPIC_API_KEY;
    const mk = (id: string, model: string, tasks?: AiTask[]) =>
      new AiSdkProvider({
        id,
        location: "cloud",
        runtime: "api",
        model: anthropicModel(model, key, opts.fetchImpl),
        modelLabel: model,
        tasks,
        pricing: ANTHROPIC_PRICES[model],
        // short drafts and classifications: keep adaptive thinking (and its billed tokens) small
        providerOptions: { anthropic: { effort: "low" } },
      });
    const usable = (m?: string) => (m && !anthropicModelProblem(m) ? m : undefined);
    const c = usable(env.AAF_AI_MODEL_CLASSIFY);
    const d = usable(env.AAF_AI_MODEL_DRAFT);
    if (c && d && c !== d) out.push(mk("anthropic-classify", c, ["classify"]), mk("anthropic-draft", d, ["draft"]));
    else if (c || d) out.push(mk("anthropic", (c ?? d)!));
  }
  if (env.AAF_LLM_BASE_URL && env.AAF_LLM_MODEL) {
    const location = env.AAF_LLM_LOCATION === "local" ? "local" : "cloud";
    out.push(
      new AiSdkProvider({
        id: location === "local" ? "local-openai-compatible" : "openai-compatible",
        location,
        // a remote OpenAI-compatible endpoint is a metered API; only a server on this machine/network is "local"
        runtime: location === "local" ? "local" : "api",
        model: localModel(env.AAF_LLM_BASE_URL, env.AAF_LLM_MODEL, env.AAF_LLM_API_KEY),
        modelLabel: env.AAF_LLM_MODEL,
        pricing: location === "local" ? { eurPerMIn: 0, eurPerMOut: 0, estimated: false } : remotePricing(env),
        timeoutMs: location === "local" ? 60_000 : 20_000,
      }),
    );
  }
  return out;
}
