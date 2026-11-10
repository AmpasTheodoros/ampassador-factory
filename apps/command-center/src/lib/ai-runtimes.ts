import "server-only";
import { anthropicModelProblem, dailyBudget } from "@aaf/brain";
import { localRuntimeAllowed } from "@aaf/jobs";
import { runtimeEnv } from "./services";

export type SelectableRuntime = "api" | "local";
export interface RuntimeRow {
  id: SelectableRuntime | "claude_cli_personal";
  label: string;
  billing: string;
  /** Can this deployment use it at all? */
  eligible: boolean;
  /** Is it configured, and (for local) did it answer just now? Only `true` is ever shown as working. */
  state: "ready" | "not_configured" | "not_reachable" | "not_eligible" | "terminal_only";
  detail: string;
  model?: string;
}

/** Asks the configured local server which models it has. Never installs or starts anything. */
async function probeLocal(baseUrl: string): Promise<{ ok: boolean; detail: string }> {
  try {
    const r = await fetch(`${baseUrl.replace(/\/$/, "")}/models`, { signal: AbortSignal.timeout(1500), cache: "no-store" });
    if (!r.ok) return { ok: false, detail: `The local server answered HTTP ${r.status}.` };
    return { ok: true, detail: "The local server answered just now." };
  } catch {
    return {
      ok: false,
      detail: "Nothing answered at the configured address. Start your local model server (for example Ollama or LM Studio).",
    };
  }
}

export async function runtimeRows(): Promise<RuntimeRow[]> {
  const env = runtimeEnv();
  const hosted = !localRuntimeAllowed(env);
  const apiModel = env.AAF_AI_MODEL_DRAFT ?? env.AAF_AI_MODEL_CLASSIFY;
  const modelProblem = anthropicModelProblem(apiModel);
  const api: RuntimeRow = {
    id: "api",
    label: "Cloud API",
    billing: `Anthropic API, called directly and metered per call: reserved before each call, settled after, capped at $${dailyBudget(env).toFixed(2)} per day.`,
    eligible: true,
    state: env.ANTHROPIC_API_KEY && apiModel && !modelProblem ? "ready" : "not_configured",
    detail:
      !env.ANTHROPIC_API_KEY || !apiModel
        ? "Set ANTHROPIC_API_KEY and AAF_AI_MODEL_DRAFT (e.g. claude-haiku-5-5) on the server."
        : (modelProblem ?? "Configured."),
    model: apiModel,
  };
  const localConfigured = !!env.AAF_LLM_BASE_URL && !!env.AAF_LLM_MODEL && env.AAF_LLM_LOCATION === "local";
  let local: RuntimeRow = {
    id: "local",
    label: "Local Model",
    billing: "No API charge: an OpenAI-compatible server on your own machine.",
    eligible: !hosted,
    state: "not_configured",
    detail: "Set AAF_LLM_BASE_URL, AAF_LLM_MODEL and AAF_LLM_LOCATION=local when running the app on your own machine.",
    model: env.AAF_LLM_MODEL,
  };
  if (hosted)
    local = { ...local, state: "not_eligible", detail: "Not available on a hosted deployment: there is no local model server there." };
  else if (localConfigured) {
    const p = await probeLocal(env.AAF_LLM_BASE_URL!);
    local = { ...local, state: p.ok ? "ready" : "not_reachable", detail: p.detail };
  }
  const cli: RuntimeRow = {
    id: "claude_cli_personal",
    label: "Personal CLI",
    billing: "Your own Claude plan and its usage limits. Not a paid API request.",
    eligible: false,
    state: "terminal_only",
    detail:
      "Never runs inside this app. Run `pnpm personal-ai <task> <input.json>` in your terminal, then import the reviewed result below.",
  };
  return [api, local, cli];
}

/** Server-side eligibility. The form only offers what this returns, and the action checks it again. */
export function canSelect(rows: RuntimeRow[], runtime: SelectableRuntime): { ok: true } | { ok: false; reason: string } {
  const row = rows.find((r) => r.id === runtime);
  if (!row) return { ok: false, reason: "Unknown runtime" };
  if (!row.eligible) return { ok: false, reason: row.detail };
  if (row.state === "not_configured") return { ok: false, reason: row.detail };
  return { ok: true };
}
