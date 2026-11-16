import "server-only";
import { createTelemetry, noopTelemetry, type Telemetry } from "@aaf/telemetry";
import {
  LocalDispatcher,
  TriggerDispatcher,
  realTriggerSdk,
  handlersFor,
  makeBuildServices,
  type JobDispatcher,
  type RuntimeEnv,
} from "@aaf/jobs";
import { getEnv } from "./config";
import { getDb } from "./db";

const g = globalThis as unknown as { __aafTel?: Promise<Telemetry> };

export function getTelemetry(): Promise<Telemetry> {
  const env = getEnv();
  return (g.__aafTel ??= createTelemetry(env, env.AAF_APP_ORIGIN ?? "aaf").catch(() => noopTelemetry));
}

export function runtimeEnv(): RuntimeEnv {
  const e = getEnv();
  return {
    ANTHROPIC_API_KEY: e.ANTHROPIC_API_KEY,
    ELEVENLABS_API_KEY: e.ELEVENLABS_API_KEY,
    AAF_AI_MODEL_CLASSIFY: e.AAF_AI_MODEL_CLASSIFY,
    AAF_AI_MODEL_DRAFT: e.AAF_AI_MODEL_DRAFT,
    AAF_LLM_BASE_URL: e.AAF_LLM_BASE_URL,
    AAF_LLM_MODEL: e.AAF_LLM_MODEL,
    AAF_LLM_API_KEY: e.AAF_LLM_API_KEY,
    AAF_LLM_LOCATION: e.AAF_LLM_LOCATION,
    AAF_AI_PRICE_IN_PER_M: e.AAF_AI_PRICE_IN_PER_M,
    AAF_AI_PRICE_OUT_PER_M: e.AAF_AI_PRICE_OUT_PER_M,
    AAF_AI_DAILY_BUDGET_USD: e.AAF_AI_DAILY_BUDGET_USD,
    AAF_OWNER_NAME: e.AAF_OWNER_NAME,
    NETWORKRADAR_MCP_URL: e.NETWORKRADAR_MCP_URL,
    NETWORKRADAR_MCP_API_KEY: e.NETWORKRADAR_MCP_API_KEY,
    AAF_NETWORKRADAR_WORKSPACE_ID: e.AAF_NETWORKRADAR_WORKSPACE_ID,
    BUFFER_API_KEY: e.BUFFER_API_KEY,
    AAF_PUBLISHING_WORKSPACE_ID: e.AAF_PUBLISHING_WORKSPACE_ID,
    AAF_APIFY_TOKEN: e.AAF_APIFY_TOKEN,
    AAF_RESEARCH_WORKSPACE_ID: e.AAF_RESEARCH_WORKSPACE_ID,
    // the mock provider is reachable only in the e2e runtime, which config refuses on Vercel
    AAF_PUBLISHER_FIXTURES: e.AAF_RUNTIME_MODE === "e2e" && !e.VERCEL_ENV ? e.AAF_PUBLISHER_FIXTURES : "0",
    AAF_MEDIA_DIR: e.AAF_MEDIA_DIR,
    AAF_RENDER_MODE: e.AAF_RENDER_MODE,
    AAF_MEDIA_BACKEND: e.AAF_MEDIA_BACKEND,
    AAF_STORAGE_URL: e.AAF_STORAGE_URL,
    AAF_STORAGE_SECRET_KEY: e.AAF_STORAGE_SECRET_KEY,
    AAF_MEDIA_PRIVATE_BUCKET: e.AAF_MEDIA_PRIVATE_BUCKET,
    AAF_MEDIA_PUBLIC_BUCKET: e.AAF_MEDIA_PUBLIC_BUCKET,
    AAF_MEDIA_SCREENS_BUCKET: e.AAF_MEDIA_SCREENS_BUCKET,
    AAF_APP_ORIGIN: e.AAF_APP_ORIGIN,
    VERCEL_ENV: e.VERCEL_ENV,
    AAF_NATIVE_PUBLISHING: e.AAF_NATIVE_PUBLISHING,
    AAF_CREDENTIALS_KEY: e.AAF_CREDENTIALS_KEY,
    META_APP_ID: e.META_APP_ID,
    META_APP_SECRET: e.META_APP_SECRET,
    META_CONFIG_ID: e.META_CONFIG_ID,
    THREADS_APP_ID: e.THREADS_APP_ID,
    THREADS_APP_SECRET: e.THREADS_APP_SECRET,
    LINKEDIN_CLIENT_ID: e.LINKEDIN_CLIENT_ID,
    LINKEDIN_CLIENT_SECRET: e.LINKEDIN_CLIENT_SECRET,
    GOOGLE_OAUTH_CLIENT_ID: e.GOOGLE_OAUTH_CLIENT_ID,
    GOOGLE_OAUTH_CLIENT_SECRET: e.GOOGLE_OAUTH_CLIENT_SECRET,
    AAF_BRANDS_WORKSPACE_ID: e.AAF_BRANDS_WORKSPACE_ID,
    // every workspace gets the owner's brands only off Vercel (local and test runtimes)
    AAF_BRANDS_ALL_WORKSPACES: e.VERCEL_ENV ? "0" : e.AAF_BRANDS_ALL_WORKSPACES, // never on a hosted (Vercel) deployment
  };
}

async function localDispatcher(): Promise<LocalDispatcher<import("@aaf/jobs").BrainServices>> {
  const { database, ledger } = await getDb();
  const tel = await getTelemetry();
  const env = runtimeEnv();
  return new LocalDispatcher(database, handlersFor(env), {
    workerId: `local-${process.pid}`,
    buildServices: makeBuildServices(database, env, {
      ledger,
      onCall: (e) => tel.modelCall({ ...e, model: e.modelLabel, workspaceId: e.workspaceId }),
    }),
  });
}

/**
 * Runs due jobs for a workspace. With the Trigger.dev driver it asks Trigger.dev first; if that fails
 * it falls back to the local engine (claims are leased and enqueue is idempotent, so a double dispatch cannot double-run a job).
 */
export async function dispatchJobs(d: {
  workspaceId: string;
  jobId: string;
  correlationId: string;
}): Promise<{ driver: "local" | "trigger"; fellBack: boolean }> {
  const env = getEnv();
  const tel = await getTelemetry();
  let dispatcher: JobDispatcher | undefined;
  if (env.AAF_JOB_DRIVER === "trigger" && env.TRIGGER_SECRET_KEY) {
    try {
      dispatcher = new TriggerDispatcher(await realTriggerSdk());
      await dispatcher.dispatch(d);
      return { driver: "trigger", fellBack: false };
    } catch (e) {
      tel.error(e, { where: "trigger-dispatch", jobId: d.jobId });
    }
  }
  const local = await localDispatcher();
  await local.dispatch(d);
  return { driver: "local", fellBack: env.AAF_JOB_DRIVER === "trigger" };
}
