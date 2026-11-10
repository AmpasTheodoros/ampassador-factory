import { spawn } from "node:child_process";
import { z } from "zod";
import { PERSONAL_TASKS, RUNTIME, type PersonalTask } from "./personal-tasks";

/**
 * PERSONAL, LOCAL-ONLY use of the official Claude Code CLI (`claude -p ... --output-format json`).
 *
 * Not exported from the package index on purpose: the web app never imports this file (an architecture test enforces it),
 * so no HTTP route, Vercel Function or job can run it. It is started by the owner from a terminal, for one allow-listed task,
 * and its result enters the Company OS only through an explicit import that a person reviews in Approvals.
 *
 * - Authentication is whatever the owner's CLI already has. Nothing here reads, stores or forwards credentials.
 * - Variables that would switch the CLI to metered API billing are removed from the child environment.
 * - The CLI runs with no tools and no MCP servers, so the model cannot run commands; its output is data, validated, never executed.
 */

/** Variables that would make the CLI bill an API account instead of the owner's own subscription, or route it elsewhere. */
export const STRIPPED_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "AWS_BEARER_TOKEN_BEDROCK",
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_BEDROCK_BASE_URL",
  "ANTHROPIC_VERTEX_BASE_URL",
  "ANTHROPIC_FOUNDRY_BASE_URL",
  "ANTHROPIC_FOUNDRY_API_KEY",
] as const;

/** The CLI validates --json-schema itself and rejects the draft 2020-12 meta-schema reference, so it is left out. */
export function cliSchema(t: z.ZodType): string {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(t) as Record<string, unknown>;
  return JSON.stringify(rest);
}

export class PersonalCliError extends Error {
  constructor(
    public code:
      "hosted_runtime" | "unknown_task" | "invalid_input" | "spawn_failed" | "timeout" | "cli_error" | "invalid_output" | "rejected_output",
    message: string,
  ) {
    super(message);
    this.name = "PersonalCliError";
  }
}

/** Hosted or serverless environments are refused before anything is spawned. */
export function assertLocalRuntime(env: NodeJS.ProcessEnv) {
  for (const k of ["VERCEL", "VERCEL_ENV", "AWS_LAMBDA_FUNCTION_NAME", "NETLIFY", "K_SERVICE"])
    if (env[k]) throw new PersonalCliError("hosted_runtime", `The personal Claude CLI runs only on your own machine (${k} is set).`);
}

export interface Spawner {
  (
    cmd: string,
    args: string[],
    opts: { env: NodeJS.ProcessEnv; input: string; timeoutMs: number },
  ): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>;
}

export const nodeSpawner: Spawner = (cmd, args, opts) =>
  new Promise((resolve, reject) => {
    // no shell: arguments are passed as an array and cannot be interpreted as commands
    const child = spawn(cmd, args, { env: opts.env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const cap = 2_000_000;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, opts.timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < cap) stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 20_000) stderr += d.toString();
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new PersonalCliError("spawn_failed", `Could not start the Claude CLI: ${e.message.slice(0, 200)}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.end(opts.input);
  });

const CliJson = z
  .object({
    type: z.string().optional(),
    subtype: z.string().optional(),
    is_error: z.boolean().optional(),
    result: z.string().optional(),
    structured_output: z.unknown().optional(),
    duration_ms: z.number().optional(),
    total_cost_usd: z.number().optional(),
    modelUsage: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export interface PersonalResult {
  kind: "aaf_personal_cli_result";
  version: 1;
  task: PersonalTask;
  runtime: typeof RUNTIME;
  provider: "claude-code-cli";
  model: string | null;
  ok: true;
  latencyMs: number;
  billing: { kind: "personal_subscription"; reportedUsd: number | null; note: string };
  createdAt: string;
  input: unknown;
  output: unknown;
}

export async function runPersonalTask(
  task: string,
  rawInput: unknown,
  /** The caller passes the environment explicitly: this module never reads the process environment itself. */
  opts: { env: NodeJS.ProcessEnv; spawner?: Spawner; command?: string; timeoutMs?: number; now?: () => Date },
): Promise<PersonalResult> {
  const env = opts.env;
  assertLocalRuntime(env);
  if (!Object.hasOwn(PERSONAL_TASKS, task))
    throw new PersonalCliError("unknown_task", `Not an allowed personal task: ${task}. Allowed: ${Object.keys(PERSONAL_TASKS).join(", ")}`);
  const spec = PERSONAL_TASKS[task as PersonalTask];
  const parsed = spec.input.safeParse(rawInput);
  if (!parsed.success) throw new PersonalCliError("invalid_input", z.prettifyError(parsed.error).slice(0, 400));
  const childEnv: NodeJS.ProcessEnv = { ...env };
  for (const k of STRIPPED_ENV) delete childEnv[k];
  const schema = cliSchema(spec.output);
  const args = ["-p", "--output-format", "json", "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--json-schema", schema];
  const started = Date.now();
  const prompt = (spec.prompt as (i: any) => string)(parsed.data);
  const r = await (opts.spawner ?? nodeSpawner)(opts.command ?? "claude", args, {
    env: childEnv,
    input: prompt,
    timeoutMs: opts.timeoutMs ?? 180_000,
  });
  if (r.timedOut) throw new PersonalCliError("timeout", "The Claude CLI did not finish in time and was stopped.");
  let j: z.infer<typeof CliJson>;
  try {
    j = CliJson.parse(JSON.parse(r.stdout));
  } catch {
    throw new PersonalCliError(
      r.code === 0 ? "invalid_output" : "cli_error",
      `The CLI did not return its JSON result (exit ${r.code}). ${r.stderr.slice(0, 200)}`,
    );
  }
  if (j.is_error || (j.subtype && j.subtype !== "success"))
    throw new PersonalCliError("cli_error", `The CLI reported an error (${j.subtype ?? "error"}): ${(j.result ?? "").slice(0, 200)}`);
  let candidate: unknown = j.structured_output;
  if (candidate === undefined) {
    try {
      candidate = JSON.parse(j.result ?? "");
    } catch {
      throw new PersonalCliError("invalid_output", "The CLI answer was not the requested JSON.");
    }
  }
  const out = spec.output.safeParse(candidate);
  if (!out.success) throw new PersonalCliError("invalid_output", "The CLI answer did not match the task's output schema.");
  const bad = (spec.check as (i: any, o: any) => string | null)(parsed.data, out.data);
  if (bad) throw new PersonalCliError("rejected_output", `The answer failed a check (${bad}) and was discarded.`);
  const models = Object.keys(j.modelUsage ?? {});
  return {
    kind: "aaf_personal_cli_result",
    version: 1,
    task: task as PersonalTask,
    runtime: RUNTIME,
    provider: "claude-code-cli",
    model: models.length === 1 ? models[0]! : models.length ? models.join(", ") : null,
    ok: true,
    latencyMs: j.duration_ms ?? Date.now() - started,
    billing: {
      kind: "personal_subscription",
      reportedUsd: j.total_cost_usd ?? null,
      note: "Counts against your own Claude plan's usage limits. The CLI's reported dollar figure is informational; no API account was charged by this app.",
    },
    createdAt: (opts.now?.() ?? new Date()).toISOString(),
    input: parsed.data,
    output: out.data,
  };
}
