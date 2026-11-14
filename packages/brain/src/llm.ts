import { DomainError, newId, type DataPolicy } from "@aaf/core";
import type { Store } from "@aaf/database";
import type { ZodType } from "zod";
import type { BudgetLedger, CostKind } from "./budget";

export type AiTask = "classify" | "draft";
/** api: metered remote model. local: OpenAI-compatible server on the operator's machine. The personal CLI is not a router runtime. */
export type AiRuntime = "api" | "local";
export const runtimeOf = (p: { runtime?: AiRuntime; location: "cloud" | "local" }): AiRuntime =>
  p.runtime ?? (p.location === "local" ? "local" : "api");

export interface LlmRequest {
  system: string;
  user: string;
  maxOutputTokens?: number;
  /** per-call ceiling for a longer structured answer; providers otherwise use their own default */
  timeoutMs?: number;
}
export interface LlmResult {
  text: string;
  tokensIn: number;
  tokensOut: number;
  costEur: number;
}
export interface StructuredResult<T> {
  value: T;
  tokensIn: number;
  tokensOut: number;
  costEur: number;
  /** The model id the provider reports it actually served, when it reports one. */
  servedModel?: string;
}

/**
 * Prices per million tokens, in the ledger's unit (the provider's billing currency, USD for Anthropic).
 * The optional fields describe how a provider bills beyond plain input and output.
 */
export interface Pricing {
  eurPerMIn: number;
  eurPerMOut: number;
  /** true when the operator did not configure real prices: a pessimistic default is used so budgets still bind. */
  estimated: boolean;
  /** Multipliers on the input rate for prompt-cache reads and writes (the write multiplier should be the highest TTL's). */
  cacheReadMultiplier?: number;
  cacheWriteMultiplier?: number;
  /** A higher rate card for the whole request once its input exceeds this many tokens. */
  longContext?: { aboveInputTokens: number; eurPerMIn: number; eurPerMOut: number };
}

/**
 * An upper bound on input tokens that holds for any text: a token is never shorter than one UTF-8 byte.
 * Characters/3 underestimates Greek and other non-Latin text. The overhead covers message framing and the output schema.
 */
export const REQUEST_OVERHEAD_TOKENS = 2_000;
export function inputTokenBound(req: { system: string; user: string }): number {
  const enc = new TextEncoder();
  return enc.encode(req.system).length + enc.encode(req.user).length + REQUEST_OVERHEAD_TOKENS;
}

/** Actual cost from reported usage: uncached, cache-read and cache-write input at their own rates, long-context tier applied to the whole request. */
export function costFromUsage(
  price: Pricing,
  u: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number },
): number {
  const read = u.cacheReadTokens ?? 0;
  const write = u.cacheWriteTokens ?? 0;
  const fresh = Math.max(0, u.inputTokens - read - write);
  const long = price.longContext && u.inputTokens > price.longContext.aboveInputTokens ? price.longContext : undefined;
  const inRate = long ? long.eurPerMIn : price.eurPerMIn;
  const outRate = long ? long.eurPerMOut : price.eurPerMOut;
  const cost =
    (fresh * inRate +
      read * inRate * (price.cacheReadMultiplier ?? 1) +
      write * inRate * (price.cacheWriteMultiplier ?? 1) +
      u.outputTokens * outRate) /
    1e6;
  return Math.round(cost * 1e10) / 1e10;
}

export interface LlmProvider {
  id: string;
  /** Human-readable model label for provenance (e.g. the configured model id). */
  modelLabel: string;
  location: "cloud" | "local";
  runtime?: AiRuntime;
  /** Tasks this provider is preferred for; empty/undefined = any. */
  tasks?: AiTask[];
  pricing?: Pricing;
  /** How many times one logical call may be billed (1 + SDK retries). The reservation covers all of them. */
  maxAttempts?: number;
  complete(req: LlmRequest): Promise<LlmResult>;
  structured?<T>(req: LlmRequest, schema: ZodType<T>): Promise<StructuredResult<T>>;
}

export type Routing = "cloud" | "local" | "hybrid";

export interface CallEvent {
  workspaceId: string;
  task: string;
  providerId: string;
  modelLabel: string;
  location: "cloud" | "local";
  runtime: AiRuntime;
  ok: boolean;
  durationMs: number;
  tokensIn: number;
  tokensOut: number;
  costEur: number;
  redacted: boolean;
  error?: string;
}

export interface CostRow {
  provider: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costEur: number;
}

export interface RouterOptions {
  /** Atomic reserve/settle budget (preferred). When absent the legacy read-then-call guard + deferCosts is used. */
  ledger?: BudgetLedger;
  /** Hold cost rows in memory so they survive a rolled-back transaction; the host must call flushCosts() afterwards in its own transaction. */
  deferCosts?: boolean;
  /** Called after every model call (success or failure). Must not receive prompt text. */
  onCall?: (e: CallEvent) => void;
  maxInputChars?: number;
  /** false on hosted runtimes (Vercel): a workspace set to "local" is then refused, never redirected to the API. */
  localAllowed?: boolean;
}

/** Mask obvious identifiers before anything may leave for a hosted provider. */
export function redact(s: string): string {
  return s.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]").replace(/\+?\d[\d\s().-]{7,}\d/g, "[phone]");
}

const DEFAULT_PRICE: Pricing = { eurPerMIn: 15, eurPerMOut: 75, estimated: true };

export class ModelRouter {
  private pending: CostRow[] = [];
  constructor(
    private store: Store,
    private providers: LlmProvider[],
    private opts: RouterOptions = {},
  ) {}

  available(): boolean {
    return this.providers.length > 0;
  }
  pendingCosts(): CostRow[] {
    return [...this.pending];
  }
  /** Persist deferred cost rows (call outside the request/job transaction, whether it committed or rolled back). */
  async flushCosts(store: Store): Promise<number> {
    const rows = this.pending.splice(0);
    for (const r of rows)
      await store.addCost(this.wsForFlush ?? "", {
        provider: r.provider,
        model: r.model,
        tokensIn: r.tokensIn,
        tokensOut: r.tokensOut,
        costEur: r.costEur,
      });
    return rows.length;
  }
  private wsForFlush?: string;
  describe() {
    return this.providers.map((p) => ({
      id: p.id,
      model: p.modelLabel,
      location: p.location,
      runtime: runtimeOf(p),
      tasks: p.tasks ?? "any",
      priced: !(p.pricing?.estimated ?? true),
    }));
  }

  private async pick(ws: string, task: string, routing: Routing) {
    const w = await this.store.getWorkspace(ws);
    if (!w) throw new DomainError("not_found", "workspace");
    const policy = w["dataPolicy"] as DataPolicy;
    // Exactly one runtime per workspace, chosen by its owner. A provider of another runtime is never used, not even when the chosen one fails.
    const runtime: AiRuntime = policy === "local_only" ? "local" : ((w["aiRuntime"] as AiRuntime | undefined) ?? "api");
    if (runtime === "local" && this.opts.localAllowed === false)
      throw new DomainError(
        "runtime_not_eligible",
        "This workspace is set to the local model runtime, which is not available in this deployment. Choose the API runtime in Settings.",
      );
    let order = this.providers.filter((p) => runtimeOf(p) === runtime);
    // local_only already chose the runtime; a caller routing hint must not narrow it away
    if (policy !== "local_only" && routing === "local") order = order.filter((p) => p.location === "local");
    else if (policy !== "local_only" && routing === "cloud") order = order.filter((p) => p.location === "cloud");
    // task routing: a provider declared for this task wins over a generic one
    const preferred = order.filter((p) => p.tasks?.includes(task as AiTask));
    const p = (preferred.length ? preferred : order.filter((x) => !x.tasks || x.tasks.length === 0))[0] ?? order[0];
    if (!p)
      throw new DomainError(
        policy === "local_only" ? "local_unavailable" : this.providers.length ? "runtime_unavailable" : "no_provider",
        policy === "local_only"
          ? "local_only policy and no local node available: refusing to use cloud"
          : this.providers.length
            ? `The selected AI runtime "${runtime}" has no configured model here. Nothing was sent to another runtime.`
            : "No LLM provider configured",
      );
    return { w, policy, p, runtime };
  }

  /** Reject before calling if the worst case for this call would exceed the monthly budget. */
  private async guardBudget(ws: string, budget: number, p: LlmProvider, inputTokens: number, maxOut: number) {
    const worst = this.worstCase(p, inputTokens, maxOut);
    const spend = (await this.store.monthSpendEur(ws)) + this.pending.reduce((a, r) => a + r.costEur, 0);
    if (spend >= budget) throw new DomainError("budget_exceeded", `Monthly AI budget reached (${spend.toFixed(2)} EUR)`);
    if (p.location === "cloud" && spend + worst > budget)
      throw new DomainError(
        "budget_exceeded",
        `This call could exceed the monthly AI budget (spent ${spend.toFixed(2)}, worst case +${worst.toFixed(4)} EUR)`,
      );
  }

  /**
   * Upper bound of what one logical call can cost: every attempt, the input token bound billed at the most expensive
   * input rate that can apply (a cache write, the long-context tier), and the full output budget (thinking included).
   */
  worstCase(p: LlmProvider, inputTokens: number, maxOut: number): number {
    const price = p.pricing ?? DEFAULT_PRICE;
    const long = price.longContext && inputTokens > price.longContext.aboveInputTokens ? price.longContext : undefined;
    const inRate = (long ? long.eurPerMIn : price.eurPerMIn) * Math.max(1, price.cacheWriteMultiplier ?? 1);
    const outRate = long ? long.eurPerMOut : price.eurPerMOut;
    const one = (inputTokens * inRate + maxOut * outRate) / 1e6;
    return Math.ceil(one * (p.maxAttempts ?? 1) * 1e8) / 1e8;
  }

  /** Reserve (ledger) or check (legacy). Returns the reservation id and amount, or undefined on the legacy path. */
  private async admit(
    ws: string,
    w: Record<string, unknown>,
    p: LlmProvider,
    inputTokens: number,
    maxOut: number,
  ): Promise<{ id: string; amount: number } | undefined> {
    if (runtimeOf(p) === "local") return undefined; // runs on the operator's machine: nothing to reserve, nothing billed
    if (!this.opts.ledger) {
      await this.guardBudget(ws, w["monthlyBudgetEur"] as number, p, inputTokens, maxOut);
      return undefined;
    }
    const amount = this.worstCase(p, inputTokens, maxOut);
    const id = newId();
    if (!(await this.opts.ledger.reserve(ws, id, amount)))
      throw new DomainError("budget_exceeded", `The monthly AI budget cannot cover this call (worst case ${amount.toFixed(4)} EUR)`);
    return { id, amount };
  }

  /** Outcomes where inference may have happened and been billed are charged at the reserve; clear pre-inference rejections are released. */
  private async settleFailure(ws: string, p: LlmProvider, resv: { id: string; amount: number } | undefined, e: unknown) {
    if (!resv || !this.opts.ledger) return;
    const code = (e as { code?: string })?.code;
    if (code === "llm_timeout" || code === "llm_invalid_output" || code === "llm_unknown_outcome") {
      await this.opts.ledger.settle(ws, resv.id, {
        provider: p.id,
        model: p.modelLabel,
        tokensIn: 0,
        tokensOut: 0,
        costEur: resv.amount,
        kind: "unconfirmed_charge",
      });
    } else {
      await this.opts.ledger.release(ws, resv.id);
    }
  }
  private async settleSuccess(
    ws: string,
    p: LlmProvider,
    resv: { id: string; amount: number } | undefined,
    r: { tokensIn: number; tokensOut: number; costEur: number; servedModel?: string },
  ) {
    if (!resv || !this.opts.ledger) return;
    const kind: CostKind = p.pricing && !p.pricing.estimated ? "usage_estimate" : "usage_estimate_unpriced";
    await this.opts.ledger.settle(ws, resv.id, {
      provider: p.id,
      model: r.servedModel ?? p.modelLabel,
      tokensIn: r.tokensIn,
      tokensOut: r.tokensOut,
      costEur: r.costEur,
      kind,
    });
  }

  private prep(req: LlmRequest, redacted: boolean): LlmRequest {
    const max = this.opts.maxInputChars ?? 8000;
    const user = req.user.length > max ? req.user.slice(0, max) : req.user;
    return { ...req, user: redacted ? redact(user) : user };
  }

  private async record(
    ws: string,
    task: string,
    p: LlmProvider,
    redacted: boolean,
    started: number,
    r: { tokensIn: number; tokensOut: number; costEur: number } | null,
    err?: unknown,
  ) {
    if (r && !this.opts.ledger && runtimeOf(p) !== "local") {
      if (this.opts.deferCosts) {
        this.wsForFlush = ws;
        this.pending.push({ provider: p.id, model: p.modelLabel, tokensIn: r.tokensIn, tokensOut: r.tokensOut, costEur: r.costEur });
      } else
        await this.store.addCost(ws, {
          provider: p.id,
          model: p.modelLabel,
          tokensIn: r.tokensIn,
          tokensOut: r.tokensOut,
          costEur: r.costEur,
          runId: newId(),
        });
    }
    this.opts.onCall?.({
      workspaceId: ws,
      task,
      providerId: p.id,
      modelLabel: p.modelLabel,
      location: p.location,
      runtime: runtimeOf(p),
      ok: !!r,
      durationMs: Date.now() - started,
      tokensIn: r?.tokensIn ?? 0,
      tokensOut: r?.tokensOut ?? 0,
      costEur: r?.costEur ?? 0,
      redacted,
      error: err ? ((err as { code?: string }).code ?? "error") : undefined,
    });
  }

  async complete(
    ws: string,
    routing: Routing,
    req: LlmRequest,
    task = "text",
  ): Promise<LlmResult & { providerId: string; redacted: boolean }> {
    const { w, policy, p } = await this.pick(ws, task, routing);
    const resv = await this.admit(ws, w, p, inputTokenBound(req), req.maxOutputTokens ?? 1024);
    const redacted = p.location === "cloud" && policy !== "cloud_allowed";
    const t = Date.now();
    try {
      const r = await p.complete(this.prep(req, redacted));
      await this.settleSuccess(ws, p, resv, r);
      await this.record(ws, task, p, redacted, t, r);
      return { ...r, providerId: p.id, redacted };
    } catch (e) {
      await this.settleFailure(ws, p, resv, e);
      await this.record(ws, task, p, redacted, t, null, e);
      throw e;
    }
  }

  async structured<T>(
    ws: string,
    task: AiTask,
    routing: Routing,
    req: LlmRequest,
    schema: ZodType<T>,
  ): Promise<
    StructuredResult<T> & {
      providerId: string;
      modelLabel: string;
      location: "cloud" | "local";
      redacted: boolean;
      priceEstimated: boolean;
      /** Worst-case amount held before the call; undefined on the legacy no-ledger path and for local models. */
      reservedEur?: number;
      runtime: AiRuntime;
      billing: "api_metered" | "local_no_charge";
      latencyMs: number;
    }
  > {
    const { w, policy, p } = await this.pick(ws, task, routing);
    if (!p.structured) throw new DomainError("no_structured", `Provider ${p.id} has no structured output`);
    const rt = runtimeOf(p);
    const resv = await this.admit(ws, w, p, inputTokenBound(req), req.maxOutputTokens ?? 400);
    const redacted = p.location === "cloud" && policy !== "cloud_allowed";
    const t = Date.now();
    let r;
    try {
      r = await p.structured(this.prep(req, redacted), schema);
    } catch (e) {
      await this.settleFailure(ws, p, resv, e);
      await this.record(ws, task, p, redacted, t, null, e);
      throw e;
    }
    await this.settleSuccess(ws, p, resv, r);
    await this.record(ws, task, p, redacted, t, r);
    return {
      ...r,
      providerId: p.id,
      modelLabel: r.servedModel ?? p.modelLabel,
      location: p.location,
      redacted,
      priceEstimated: rt === "local" ? false : (p.pricing?.estimated ?? true),
      reservedEur: resv?.amount,
      runtime: rt,
      billing: rt === "local" ? "local_no_charge" : "api_metered",
      latencyMs: Date.now() - t,
      ...(rt === "local" ? { costEur: 0 } : {}),
    };
  }
}

/** Any OpenAI-compatible /chat/completions endpoint, used directly (no SDK). Retained for tests and minimal setups. */
export class OpenAICompatProvider implements LlmProvider {
  readonly modelLabel: string;
  constructor(
    public id: string,
    public location: "cloud" | "local",
    private cfg: { baseUrl: string; model: string; apiKey?: string; eurPer1kIn?: number; eurPer1kOut?: number; fetchImpl?: typeof fetch },
  ) {
    this.modelLabel = cfg.model;
  }
  async complete(req: LlmRequest): Promise<LlmResult> {
    const f = this.cfg.fetchImpl ?? fetch;
    const res = await f(`${this.cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(this.cfg.apiKey ? { authorization: `Bearer ${this.cfg.apiKey}` } : {}) },
      body: JSON.stringify({
        model: this.cfg.model,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
      }),
    });
    if (!res.ok) throw new DomainError("llm_http", `LLM HTTP ${res.status}`);
    const j = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = j.choices?.[0]?.message?.content;
    if (!text) throw new DomainError("llm_empty", "LLM returned no content");
    const tin = j.usage?.prompt_tokens ?? 0;
    const tout = j.usage?.completion_tokens ?? 0;
    return {
      text,
      tokensIn: tin,
      tokensOut: tout,
      costEur: (tin / 1000) * (this.cfg.eurPer1kIn ?? 0) + (tout / 1000) * (this.cfg.eurPer1kOut ?? 0),
    };
  }
}
