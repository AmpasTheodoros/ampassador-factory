import { generateText, Output, type LanguageModel } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createAnthropic } from "@ai-sdk/anthropic";
import { DomainError } from "@aaf/core";
import type { ZodType } from "zod";
import { costFromUsage, type AiTask, type LlmProvider, type LlmRequest, type LlmResult, type Pricing, type StructuredResult } from "./llm";

export interface AiSdkProviderOptions {
  id: string;
  location: "cloud" | "local";
  runtime?: "api" | "local";
  /**
   * A provider-constructed model instance. A bare string is refused: the AI SDK resolves strings through the Vercel AI Gateway,
   * and this app never routes inference through a gateway.
   */
  model: Exclude<LanguageModel, string>;
  /** Passed to the provider, e.g. { anthropic: { effort: "low" } }. */
  providerOptions?: Record<string, Record<string, unknown>>;
  modelLabel: string;
  tasks?: AiTask[];
  pricing?: Pricing;
  timeoutMs?: number;
  maxRetries?: number;
}

const tok = (n: number | undefined) => n ?? 0;

/**
 * Real model access through the Vercel AI SDK. Bounded in time (timeout), retries (maxRetries), output size
 * (maxOutputTokens) and cost (the router checks worst-case spend before calling).
 */
export class AiSdkProvider implements LlmProvider {
  readonly id: string;
  readonly location: "cloud" | "local";
  readonly runtime: "api" | "local";
  readonly modelLabel: string;
  readonly tasks?: AiTask[];
  readonly pricing: Pricing;
  readonly maxAttempts: number;
  constructor(private o: AiSdkProviderOptions) {
    if (typeof (o.model as unknown) === "string")
      throw new Error("A model id string would be resolved through the AI Gateway; pass a provider model instance instead");
    this.id = o.id;
    this.location = o.location;
    this.runtime = o.runtime ?? (o.location === "local" ? "local" : "api");
    this.modelLabel = o.modelLabel;
    this.tasks = o.tasks;
    this.pricing = o.pricing ?? { eurPerMIn: 15, eurPerMOut: 75, estimated: true };
    this.maxAttempts = (o.maxRetries ?? 1) + 1; // every SDK retry can be billed
  }

  private cost(usage: {
    inputTokens?: number;
    outputTokens?: number;
    inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
  }) {
    return costFromUsage(this.pricing, {
      inputTokens: tok(usage.inputTokens),
      outputTokens: tok(usage.outputTokens),
      cacheReadTokens: usage.inputTokenDetails?.cacheReadTokens,
      cacheWriteTokens: usage.inputTokenDetails?.cacheWriteTokens,
    });
  }

  async complete(req: LlmRequest): Promise<LlmResult> {
    try {
      const r = await generateText({
        model: this.o.model,
        system: req.system,
        prompt: req.user,
        maxOutputTokens: req.maxOutputTokens ?? 600,
        timeout: req.timeoutMs ?? this.o.timeoutMs ?? 20_000,
        maxRetries: this.o.maxRetries ?? 1,
        providerOptions: this.o.providerOptions as any,
      });
      return {
        text: r.text,
        tokensIn: tok(r.usage?.inputTokens),
        tokensOut: tok(r.usage?.outputTokens),
        costEur: this.cost(r.usage ?? {}),
      };
    } catch (e) {
      throw wrap(e);
    }
  }

  async structured<T>(req: LlmRequest, schema: ZodType<T>): Promise<StructuredResult<T>> {
    try {
      const r = await generateText({
        model: this.o.model,
        system: req.system,
        prompt: req.user,
        output: Output.object({ schema }),
        maxOutputTokens: req.maxOutputTokens ?? 400,
        timeout: req.timeoutMs ?? this.o.timeoutMs ?? 20_000,
        maxRetries: this.o.maxRetries ?? 1,
        providerOptions: this.o.providerOptions as any,
      });
      // The SDK validates against the schema; we validate again so a provider quirk can never leak an unvalidated value.
      const parsed = schema.safeParse(r.output);
      if (!parsed.success) throw new DomainError("llm_invalid_output", "Model output failed schema validation");
      return {
        value: parsed.data,
        tokensIn: tok(r.usage?.inputTokens),
        tokensOut: tok(r.usage?.outputTokens),
        costEur: this.cost(r.usage ?? {}),
        servedModel: r.response?.modelId,
      };
    } catch (e) {
      throw wrap(e);
    }
  }
}

function wrap(e: unknown): DomainError {
  if (e instanceof DomainError) return e;
  const name = (e as { name?: string })?.name ?? "";
  const msg = (e as Error)?.message ?? String(e);
  if (/timeout|abort/i.test(name + msg)) return new DomainError("llm_timeout", "Model call timed out");
  // No HTTP answer and the connection broke: the provider may have run (and billed) the call.
  if ((e as { statusCode?: number })?.statusCode === undefined && /fetch failed|ECONNRESET|socket|terminated|network/i.test(msg))
    return new DomainError("llm_unknown_outcome", "The connection to the model broke; the call may have been billed");
  if (/NoObjectGenerated|NoOutputGenerated|TypeValidation|JSONParse/i.test(name))
    return new DomainError("llm_invalid_output", "Model returned output that did not match the schema");
  return new DomainError("llm_error", msg.slice(0, 200));
}

/** The only Anthropic endpoint this app calls. Set explicitly, so ANTHROPIC_BASE_URL in the environment cannot redirect it. */
export const ANTHROPIC_API_BASE_URL = "https://api.anthropic.com/v1";

/** First-party Anthropic Messages API, called directly with a server-side key. */
export function anthropicModel(modelId: string, apiKey: string, fetchImpl?: typeof fetch): Exclude<LanguageModel, string> {
  return createAnthropic({ apiKey, baseURL: ANTHROPIC_API_BASE_URL, ...(fetchImpl ? { fetch: fetchImpl } : {}) })(modelId);
}

/** Local OpenAI-compatible server (LM Studio, Ollama's /v1, vLLM, MLX server). Stays on this machine/network. */
export function localModel(baseURL: string, modelId: string, apiKey?: string): Exclude<LanguageModel, string> {
  return createOpenAICompatible({ name: "local", baseURL, apiKey }).chatModel(modelId);
}
