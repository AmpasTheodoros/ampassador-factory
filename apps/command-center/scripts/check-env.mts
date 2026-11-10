/**
 * Validates the environment that a deployment WOULD have, before deploying. Names only: values are never printed.
 *
 *   pnpm --filter @aaf/command-center check:env -- preview     (reads process.env, e.g. after `vercel env pull .env.preview`)
 *   node --env-file=.env.preview ... check-env.mts production
 *
 * Exit 0 = acceptable, 1 = problems. Rules come from src/lib/config.ts (the same code the app runs at start-up).
 */
import { EnvSchema, productionProblems, authProviderName } from "../src/lib/config";
import { anthropicModelProblem } from "@aaf/brain";

const target = process.argv[2] === "production" || process.env.VERCEL_ENV === "production" ? "production" : "preview";
const raw = { ...process.env, NODE_ENV: "production", VERCEL_ENV: target } as NodeJS.ProcessEnv;
const parsed = EnvSchema.safeParse(raw);
const problems: string[] = [];

if (!parsed.success) {
  for (const n of new Set(parsed.error.issues.map((i) => String(i.path[0])))) problems.push(`${n}: invalid value`);
} else {
  const e = parsed.data;
  for (const p of productionProblems(e)) problems.push(`${p.key}: ${p.problem}`);
  if (authProviderName(e) !== "supabase") problems.push("auth: Supabase Auth is not configured");
  // credentials that must NEVER be in the app's environment
  for (const forbidden of [
    "DATABASE_ADMIN_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SERVICE_ROLE_KEY",
    "SUPABASE_SECRET_KEY",
    "AAF_DEV_PASSWORD",
    "AAF_DEV_PASSWORD_2",
    "AI_GATEWAY_API_KEY", // inference is direct to Anthropic; a gateway credential has no use here
    "ANTHROPIC_BASE_URL", // the app pins api.anthropic.com; an override would only confuse other tooling
  ])
    if (process.env[forbidden]) problems.push(`${forbidden}: must not be set in the app environment`);
  // the app's database user must be aaf_app, never postgres / the owner
  const url = e.DATABASE_URL ? new URL(e.DATABASE_URL) : undefined;
  if (url) {
    const user = decodeURIComponent(url.username);
    if (!/^aaf_app(\.|$)/.test(user))
      problems.push(`DATABASE_URL: user must be aaf_app (or aaf_app.<project-ref> on the Supabase pooler), found "${user.split(".")[0]}"`);
    // local / test credentials must never reach a hosted environment
    if (/^(localhost|127\.0\.0\.1|\[::1\]|host\.docker\.internal)$/.test(url.hostname))
      problems.push(
        "DATABASE_URL: points at a local database; a preview/production environment needs the hosted staging/production pooler",
      );
    if (/aaf_local|local-admin-only|:postgres@/.test(e.DATABASE_URL ?? ""))
      problems.push("DATABASE_URL: contains a known local/test credential");
    if (url.port !== "6543" && /supabase\./.test(url.hostname))
      problems.push("DATABASE_URL: use the transaction pooler (port 6543) on Supabase");
  }
  if (e.NEXT_PUBLIC_SUPABASE_URL && /localhost|127\.0\.0\.1/.test(e.NEXT_PUBLIC_SUPABASE_URL))
    problems.push("NEXT_PUBLIC_SUPABASE_URL: points at the local stack");
  for (const [k, v] of Object.entries(process.env))
    if (
      k.startsWith("NEXT_PUBLIC_") &&
      (v?.startsWith("sb_secret_") || v?.startsWith("postgres") || v?.startsWith("sk-ant-") || /ANTHROPIC/.test(k))
    )
      problems.push(`${k}: holds a secret; NEXT_PUBLIC_ values reach the browser`);
  if (e.AAF_APP_ORIGIN && !e.AAF_APP_ORIGIN.startsWith("https://")) problems.push("AAF_APP_ORIGIN: must be https");
  if (e.AAF_RUNTIME_MODE === "e2e") problems.push("AAF_RUNTIME_MODE=e2e is test-only");
  if (e.AAF_JOB_DRIVER === "trigger" && !e.TRIGGER_SECRET_KEY) problems.push("TRIGGER_SECRET_KEY: required by AAF_JOB_DRIVER=trigger");
  if ((e.AAF_AI_MODEL_CLASSIFY || e.AAF_AI_MODEL_DRAFT) && !e.ANTHROPIC_API_KEY)
    problems.push("ANTHROPIC_API_KEY: models configured but no key");
  if (e.ANTHROPIC_API_KEY)
    for (const k of ["AAF_AI_MODEL_CLASSIFY", "AAF_AI_MODEL_DRAFT"] as const) {
      const m = anthropicModelProblem(e[k]);
      if (m) problems.push(`${k}: ${m}`);
    }
}

const errors = problems.filter((p) => !p.startsWith("warning "));
for (const p of problems) process.stdout.write(`${p.startsWith("warning ") ? "WARN " : "FAIL "}${p.replace(/^warning /, "")}\n`);
process.stdout.write(errors.length ? `\n${target}: NOT ready (${errors.length} problem(s))\n` : `\n${target}: environment acceptable\n`);
process.exit(errors.length ? 1 : 0);
