import { z } from "zod";

const optStr = z.string().trim().min(1).optional();

export const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  // TEST ONLY. Lets the browser tests run a production build on the embedded database. Refused on Vercel, and /api/ready reports not-ready while set.
  AAF_RUNTIME_MODE: z.enum(["normal", "e2e"]).default("normal"),
  VERCEL_ENV: z.string().optional(),
  // data plane
  DATABASE_URL: optStr, // Supabase pooler URL for the least-privileged login role (aaf_app)
  DATABASE_SSL_CA: optStr.transform((v) => v?.replace(/\\n/g, "\n")), // (hosted env UIs may store newlines as literal \n)
  // PEM of the CA that signed the database server certificate (Supabase: Database settings > SSL Certificate)
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(20).default(3),
  DATABASE_LEDGER_POOL_MAX: z.coerce.number().int().min(1).max(10).default(2), // short budget transactions; separate so request transactions cannot starve them
  AAF_DATA_DIR: z.string().default(".data/pglite"), // embedded database for local dev only; ":memory:" for throwaway
  // auth
  AAF_AUTH_PROVIDER: z.enum(["supabase", "local"]).optional(),
  NEXT_PUBLIC_SUPABASE_URL: z.string().url().optional(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: optStr,
  AAF_DEV_EMAIL: z.string().email().optional(),
  AAF_DEV_PASSWORD: z.string().min(8).optional(),
  AAF_DEV_EMAIL_2: z.string().email().optional(), // second dev user, for tenant-isolation tests
  AAF_DEV_PASSWORD_2: z.string().min(8).optional(),
  AAF_APP_ORIGIN: z.string().url().optional(), // e.g. https://command.example.com ; required in production
  AAF_OWNER_NAME: z.string().default("Theodoros"),
  // models
  AAF_LLM_BASE_URL: z.string().url().optional(),
  AAF_LLM_MODEL: optStr,
  AAF_LLM_API_KEY: optStr,
  AAF_LLM_LOCATION: z.enum(["cloud", "local"]).default("cloud"),
  ANTHROPIC_API_KEY: optStr, // server-side only; inference goes directly to api.anthropic.com
  ELEVENLABS_API_KEY: optStr, // server-side only; Visual Composer narration, spends only approved characters
  AAF_AI_MODEL_CLASSIFY: optStr, // e.g. "anthropic/claude-haiku-4.5" via AI Gateway; no default model id is hardcoded
  AAF_AI_MODEL_DRAFT: optStr,
  AAF_AI_PRICE_IN_PER_M: z.coerce.number().min(0).optional(), // EUR per million input tokens; unset => pessimistic estimate
  AAF_AI_PRICE_OUT_PER_M: z.coerce.number().min(0).optional(),
  AAF_AI_DAILY_BUDGET_USD: z.coerce.number().positive().max(2).default(2), // hard ceiling per UTC day, enforced in the database
  // observability (all optional)
  LANGFUSE_PUBLIC_KEY: optStr,
  LANGFUSE_SECRET_KEY: optStr,
  LANGFUSE_BASEURL: z.string().url().optional(),
  SENTRY_DSN: z.string().url().optional(),
  NEXT_PUBLIC_POSTHOG_KEY: optStr,
  NEXT_PUBLIC_POSTHOG_HOST: z.string().url().optional(),
  // NetworkRadar (read-only adapter)
  NETWORKRADAR_MCP_URL: z.string().url().optional(),
  NETWORKRADAR_MCP_API_KEY: optStr,
  AAF_NETWORKRADAR_WORKSPACE_ID: z.string().uuid().optional(), // the one workspace that may use the credential above
  // Sending a real relationship record to the model needs an explicit, separate yes. Off until the live test is approved.
  AAF_RELATIONSHIP_AI: z.enum(["off", "on"]).default("off"),
  AAF_NETWORKRADAR_FIXTURES: z.enum(["0", "1"]).default("0"), // synthetic data; honoured only in the e2e runtime, which is refused on Vercel
  // Publishing (docs/content-revenue-engine.md). The Buffer key acts on the owner's whole Buffer account, so it is bound to ONE workspace.
  BUFFER_API_KEY: optStr,
  AAF_PUBLISHING_WORKSPACE_ID: z.string().uuid().optional(),
  // Content Intelligence: Apify spends on the owner's account, so only the bound workspace may start live research
  AAF_APIFY_TOKEN: optStr, // server-only
  AAF_RESEARCH_WORKSPACE_ID: z.string().uuid().optional(),
  AAF_PUBLISHER_FIXTURES: z.enum(["0", "1"]).default("0"), // in-process mock provider; honoured only in the e2e runtime
  // Native publishing (docs/multi-brand-publishing-2026-11.md): off unless switched on AND a sealing key exists
  AAF_NATIVE_PUBLISHING: z.enum(["0", "1"]).default("0"),
  AAF_CREDENTIALS_KEY: optStr, // server-only, 32 bytes base64; seals social tokens (never stored in the database)
  META_APP_ID: optStr,
  META_APP_SECRET: optStr, // server-only
  META_CONFIG_ID: optStr,
  THREADS_APP_ID: optStr,
  THREADS_APP_SECRET: optStr, // server-only
  LINKEDIN_CLIENT_ID: optStr,
  LINKEDIN_CLIENT_SECRET: optStr, // server-only
  GOOGLE_OAUTH_CLIENT_ID: optStr,
  GOOGLE_OAUTH_CLIENT_SECRET: optStr, // server-only
  // the owner's brands (Ampassador + Theodoros Ampas) belong to ONE workspace; every other workspace has its own neutral brand
  AAF_BRANDS_WORKSPACE_ID: z.string().uuid().optional(),
  AAF_BRANDS_ALL_WORKSPACES: z.enum(["0", "1"]).default("0"), // local and e2e runtimes only; refused on hosted deployments
  // Content Factory: rendered media root (server filesystem) and where renders run. On Vercel renders always wait for a worker.
  AAF_MEDIA_DIR: optStr,
  AAF_RENDER_MODE: z.enum(["in_process", "worker"]).optional(),
  // Durable media (docs/content-factory.md). "supabase": private bucket for renders + public bucket for provider copies.
  AAF_MEDIA_BACKEND: z.enum(["local", "supabase"]).default("local"),
  AAF_STORAGE_URL: z.string().url().optional(),
  AAF_STORAGE_SECRET_KEY: optStr, // server-only; read by the media route and the publishing job, never sent to a browser
  AAF_MEDIA_PRIVATE_BUCKET: z
    .string()
    .regex(/^[a-z0-9-]{3,63}$/)
    .default("factory-media"),
  AAF_MEDIA_PUBLIC_BUCKET: z
    .string()
    .regex(/^[a-z0-9-]{3,63}$/)
    .default("factory-publication-assets"),
  // SaaS Demo screenshots: private, image types only (the video bucket accepts video/mp4 only)
  AAF_MEDIA_SCREENS_BUCKET: z
    .string()
    .regex(/^[a-z0-9-]{3,63}$/)
    .default("factory-screens"),
  // jobs
  TRIGGER_SECRET_KEY: optStr,
  AAF_JOB_DRIVER: z.enum(["local", "trigger"]).default("local"),
  AAF_TRIAGE_MODE: z.enum(["job", "inline"]).default("job"),
  AAF_CRON_SECRET: optStr, // authorises /api/jobs/tick (scheduler)
});
export type Env = z.infer<typeof EnvSchema>;

/** True for a real production runtime. The e2e override is honoured only off Vercel. */
export function isProd(env: Env): boolean {
  if (env.NODE_ENV !== "production") return false;
  if (env.AAF_RUNTIME_MODE === "e2e") {
    if (env.VERCEL_ENV) throw new Error("AAF_RUNTIME_MODE=e2e is forbidden on Vercel");
    return false;
  }
  return true;
}

/** Dedicated staging projects. A Production deployment holding one of these serves nothing. */
const STAGING_PROJECT_REFS = ["qyxfzzaeubobzzkrfbug"];

export interface ConfigProblem {
  key: string;
  problem: string;
}

/** Returns problems by variable NAME only. Values are never echoed. */
export function productionProblems(env: Env): ConfigProblem[] {
  const p: ConfigProblem[] = [];
  if (env.AAF_RUNTIME_MODE === "e2e")
    p.push({ key: "AAF_RUNTIME_MODE", problem: "test-only mode is active: embedded database and development auth are enabled" });
  const need = (k: keyof Env, why: string) => {
    if (!env[k]) p.push({ key: k, problem: `required in production: ${why}` });
  };
  need("DATABASE_URL", "Supabase Postgres pooler URL for the aaf_app role");
  need("NEXT_PUBLIC_SUPABASE_URL", "Supabase Auth");
  need("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "Supabase Auth");
  need("AAF_APP_ORIGIN", "origin allow-list for CSRF checks");
  if (env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY && !env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.startsWith("sb_publishable_"))
    p.push({ key: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", problem: "must be a publishable API key; this value reaches the browser" });
  if (env.DATABASE_URL && /\.pooler\.supabase\.com/.test(env.DATABASE_URL) && !env.DATABASE_SSL_CA)
    need("DATABASE_SSL_CA", "PEM text of the project CA; Node's trust store rejects the Supabase pooler chain");
  if (env.DATABASE_SSL_CA && (!env.DATABASE_SSL_CA.includes("-----BEGIN CERTIFICATE-----") || /PRIVATE KEY/.test(env.DATABASE_SSL_CA)))
    p.push({ key: "DATABASE_SSL_CA", problem: "must be the PEM text of a certificate, with no private key (not a file path)" });
  if (env.VERCEL_ENV === "production")
    for (const [k, v] of [
      ["DATABASE_URL", env.DATABASE_URL],
      ["NEXT_PUBLIC_SUPABASE_URL", env.NEXT_PUBLIC_SUPABASE_URL],
    ] as const)
      if (STAGING_PROJECT_REFS.some((ref) => v?.includes(ref)))
        p.push({ key: k, problem: "a Production deployment must not use the staging project" });
  if (env.VERCEL_ENV && env.AAF_LLM_BASE_URL && env.AAF_LLM_LOCATION === "local")
    p.push({ key: "AAF_LLM_LOCATION", problem: "a local model server does not exist on Vercel; only the API runtime is available there" });
  if (env.AAF_AUTH_PROVIDER === "local")
    p.push({ key: "AAF_AUTH_PROVIDER", problem: "the local development auth provider is forbidden in production" });
  if (env.AAF_JOB_DRIVER === "trigger") need("TRIGGER_SECRET_KEY", "Trigger.dev job driver");
  if (env.AAF_APIFY_TOKEN && !env.AAF_RESEARCH_WORKSPACE_ID)
    p.push({ key: "AAF_RESEARCH_WORKSPACE_ID", problem: "AAF_APIFY_TOKEN is set but bound to no workspace, so live research stays off" });
  if (env.AAF_NATIVE_PUBLISHING === "1" && !env.AAF_CREDENTIALS_KEY)
    p.push({
      key: "AAF_CREDENTIALS_KEY",
      problem: "AAF_NATIVE_PUBLISHING is on but no sealing key is set, so native publishing stays off",
    });
  if (env.AAF_CREDENTIALS_KEY && Buffer.from(env.AAF_CREDENTIALS_KEY, "base64").length !== 32)
    p.push({ key: "AAF_CREDENTIALS_KEY", problem: "must be 32 bytes, base64-encoded" });
  if (env.AAF_BRANDS_ALL_WORKSPACES === "1")
    p.push({
      key: "AAF_BRANDS_ALL_WORKSPACES",
      problem: "gives every workspace the owner's brands; for local and test runtimes only (use AAF_BRANDS_WORKSPACE_ID)",
    });
  if (env.BUFFER_API_KEY && !env.AAF_PUBLISHING_WORKSPACE_ID)
    p.push({ key: "AAF_PUBLISHING_WORKSPACE_ID", problem: "BUFFER_API_KEY is set but bound to no workspace, so publishing stays off" });
  if (env.AAF_MEDIA_BACKEND === "supabase") {
    if (!env.AAF_STORAGE_URL) p.push({ key: "AAF_STORAGE_URL", problem: "required for the supabase media backend" });
    if (!env.AAF_STORAGE_SECRET_KEY)
      p.push({ key: "AAF_STORAGE_SECRET_KEY", problem: "required for the supabase media backend (server-only)" });
    if (env.AAF_MEDIA_PRIVATE_BUCKET === env.AAF_MEDIA_PUBLIC_BUCKET)
      p.push({ key: "AAF_MEDIA_PUBLIC_BUCKET", problem: "must differ from the private bucket" });
  }
  if (Object.keys(process.env).some((k) => k.startsWith("NEXT_PUBLIC_") && /SECRET|PRIVATE/.test(k)))
    p.push({ key: "NEXT_PUBLIC_*", problem: "a storage secret must never be in a NEXT_PUBLIC_ variable (it would reach the browser)" });
  if (env.AAF_PUBLISHER_FIXTURES === "1" && env.AAF_RUNTIME_MODE !== "e2e")
    p.push({ key: "AAF_PUBLISHER_FIXTURES", problem: "the mock publisher exists only in the test runtime" });
  return p;
}

let cached: Env | undefined;
export function getEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  if (raw === process.env && cached) return cached;
  const parsed = EnvSchema.safeParse(raw);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))];
    throw new Error(`Invalid environment variables: ${names.join(", ")}`);
  }
  if (raw === process.env) cached = parsed.data;
  return parsed.data;
}

/**
 * May a relationship record be sent to the model? Synthetic fixtures always may (they go to the labelled fake model);
 * real NetworkRadar data only when AAF_RELATIONSHIP_AI=on.
 */
export function relationshipAiAllowed(env: Pick<Env, "AAF_RELATIONSHIP_AI">, fixture: boolean): boolean {
  return fixture || env.AAF_RELATIONSHIP_AI === "on";
}

export function authProviderName(env: Env): "supabase" | "local" | "none" {
  if (
    env.AAF_AUTH_PROVIDER === "supabase" ||
    (!env.AAF_AUTH_PROVIDER && env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
  ) {
    return env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ? "supabase" : "none";
  }
  if (isProd(env)) return "none";
  return "local";
}
