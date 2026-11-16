import { nativePublishingEnabled, nativeScheduler } from "./native-publishing";
import type { Database, Store } from "@aaf/database";
import { Store as StoreImpl } from "@aaf/database";
import { ToolGateway, BUILTIN_TOOLS, R1_ALLOWED_TOOLS, PUBLISHING_TOOLS, PUBLISH_TOOL, type Services, type Autonomous } from "@aaf/tools";
import {
  ModelRouter,
  providersFromEnv,
  dailyBudget,
  AutonomousBudgetLedger,
  TxBudgetLedger,
  type BrainDeps,
  type ModelEnv,
  type CallEvent,
  type BudgetLedger,
} from "@aaf/brain";
import { videoApproveFinal, VIDEO_TOOL, publicationMediaService, ApifyClient } from "@aaf/factory";
import { mediaStore } from "./factory";
import {
  NetworkRadarAdapter,
  missingConfig,
  BufferPublisher,
  MockPublisher,
  checkDeliveryUrl,
  type Health,
  type Publisher,
} from "@aaf/integrations";
import type { Job } from "./queue";
import type { BrainServices } from "./handlers";

export interface RuntimeEnv extends ModelEnv {
  AAF_OWNER_NAME?: string;
  NETWORKRADAR_MCP_URL?: string;
  NETWORKRADAR_MCP_API_KEY?: string;
  /** The one workspace allowed to use the credential. It maps to a single NetworkRadar owner, so without this every tenant would see that owner's network. */
  AAF_NETWORKRADAR_WORKSPACE_ID?: string;
  /** Buffer API key: acts on the owner's whole Buffer account, so it is used only by AAF_PUBLISHING_WORKSPACE_ID. */
  BUFFER_API_KEY?: string;
  AAF_PUBLISHING_WORKSPACE_ID?: string;
  /** Apify token (Content Intelligence live research): spends on the owner's account, used only by AAF_RESEARCH_WORKSPACE_ID. */
  AAF_APIFY_TOKEN?: string;
  /** ElevenLabs key (Visual Composer narration): metered per character; every render spends only what a person approved. */
  ELEVENLABS_API_KEY?: string;
  AAF_RESEARCH_WORKSPACE_ID?: string;
  /** Content Factory: where rendered media is stored, and whether this process renders ("in_process") or a worker does. */
  AAF_MEDIA_DIR?: string;
  AAF_RENDER_MODE?: string;
  /** "supabase": renders in Supabase Storage (private bucket + public publication copies); otherwise local disk */
  AAF_MEDIA_BACKEND?: string;
  AAF_STORAGE_URL?: string;
  /** server-only storage secret key; never in a NEXT_PUBLIC_ variable */
  AAF_STORAGE_SECRET_KEY?: string;
  AAF_MEDIA_PRIVATE_BUCKET?: string;
  AAF_MEDIA_PUBLIC_BUCKET?: string;
  AAF_MEDIA_SCREENS_BUCKET?: string;
  /** origin used to build local public-media URLs (dev/test backend only) */
  AAF_APP_ORIGIN?: string;
  /** "1" only in the e2e runtime (the app forces "0" elsewhere): an in-process mock provider for every workspace. */
  AAF_PUBLISHER_FIXTURES?: string;
  /** Set by Vercel. Its presence makes the local model runtime ineligible. */
  VERCEL_ENV?: string;
  /** native publishing and the OAuth apps behind it (docs/multi-brand-publishing-2026-11.md) */
  AAF_NATIVE_PUBLISHING?: string;
  AAF_CREDENTIALS_KEY?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_CONFIG_ID?: string;
  THREADS_APP_ID?: string;
  THREADS_APP_SECRET?: string;
  LINKEDIN_CLIENT_ID?: string;
  LINKEDIN_CLIENT_SECRET?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  AAF_BRANDS_WORKSPACE_ID?: string;
  AAF_BRANDS_ALL_WORKSPACES?: string;
}

/** A model server on "this machine" does not exist on a hosted deployment. */
export const localRuntimeAllowed = (env: RuntimeEnv) => !env.VERCEL_ENV;

export const isNetworkRadarWorkspace = (env: RuntimeEnv, ws: string) =>
  !!env.AAF_NETWORKRADAR_WORKSPACE_ID && env.AAF_NETWORKRADAR_WORKSPACE_ID === ws;

export function networkRadarFromEnv(env: RuntimeEnv, ws: string): NetworkRadarAdapter | undefined {
  if (missingConfig(env).length || !isNetworkRadarWorkspace(env, ws)) return undefined;
  try {
    return new NetworkRadarAdapter({ url: env.NETWORKRADAR_MCP_URL!, apiKey: env.NETWORKRADAR_MCP_API_KEY! });
  } catch {
    return undefined; // invalid URL / insecure scheme: stays disconnected, reported by the health check
  }
}

/** The Apify client for a workspace, or undefined (live research off: manual import still works). */
export function apifyFromEnv(env: RuntimeEnv, ws: string): ApifyClient | undefined {
  if (!env.AAF_APIFY_TOKEN || env.AAF_RESEARCH_WORKSPACE_ID !== ws) return undefined;
  return new ApifyClient(env.AAF_APIFY_TOKEN);
}
/** Why live research is off for a workspace (shown in the UI), or null when it is on. */
export function apifyUnavailable(env: RuntimeEnv, ws: string): string | null {
  if (!env.AAF_APIFY_TOKEN) return "No Apify token is configured (AAF_APIFY_TOKEN).";
  if (!env.AAF_RESEARCH_WORKSPACE_ID) return "The Apify token is not bound to a workspace (AAF_RESEARCH_WORKSPACE_ID).";
  if (env.AAF_RESEARCH_WORKSPACE_ID !== ws) return "The Apify token is bound to another workspace.";
  return null;
}

const g = globalThis as unknown as { __aafMockPublisher?: MockPublisher };
/** One shared mock per process, so the e2e runtime sees the posts it scheduled across requests. */
export function mockPublisher(): MockPublisher {
  // like Buffer, the mock fetches video media itself without credentials, so tests prove the URL is publicly reachable
  return (g.__aafMockPublisher ??= Object.assign(new MockPublisher(), { fetchMedia: true }));
}

/**
 * The publishing provider for a workspace, or undefined. Buffer only for the bound workspace; the mock only when the
 * host passed AAF_PUBLISHER_FIXTURES=1 (e2e runtime off Vercel). Never both: the mock wins only where Buffer is absent.
 */
export function publisherFromEnv(env: RuntimeEnv, ws: string): Publisher | undefined {
  if (env.BUFFER_API_KEY && env.AAF_PUBLISHING_WORKSPACE_ID === ws) {
    try {
      return new BufferPublisher({ apiKey: env.BUFFER_API_KEY });
    } catch {
      return undefined;
    }
  }
  if (env.AAF_PUBLISHER_FIXTURES === "1" && !env.VERCEL_ENV && !env.BUFFER_API_KEY) return mockPublisher();
  return undefined;
}

export function gatewayServices(
  nr: NetworkRadarAdapter | undefined,
  publisher?: Publisher,
  publicationMedia?: Services["publicationMedia"],
): Services {
  const services: Services = publisher ? { publisher, ...(publicationMedia ? { publicationMedia } : {}) } : {};
  if (!nr) return services;
  return {
    ...services,
    networkradar: {
      async lookupContact(q) {
        const r = await nr.lookupContact(q);
        return { match: r.match, personId: r.personId, recordIds: r.source?.recordIds ?? [], candidates: r.candidates };
      },
    },
  };
}

/** Provider-facing video copies over this process's media store; undefined when the store is misconfigured. */
function publicationMediaFor(store: Store, env: RuntimeEnv): Services["publicationMedia"] {
  try {
    // checked as Buffer fetches it; plain http is accepted only for a localhost copy (local dev and the mock provider)
    return publicationMediaService(store.db, mediaStore(env), (url, bytes) => checkDeliveryUrl(url, { bytes }, { allowHttpLocal: true }));
  } catch {
    return undefined;
  }
}

/** Builds the brain dependencies for ONE transaction. Costs are deferred so they survive rollbacks. */
/**
 * Budget: with a pooled Postgres each reserve/settle is its own transaction (visible to concurrent requests at once, and
 * it survives a rollback of the request). On the single-connection embedded dev database that is impossible, so the
 * ledger runs inside the caller's transaction (still atomic, but lost if that transaction rolls back: dev only).
 */
export interface Dbs {
  database: Database;
  /** separate small pool for autonomous ledger transactions (never shared with request transactions: sharing deadlocks the pool) */ ledger?: Database;
}
export function ledgerFor(dbs: Dbs | undefined, store: Store, dailyCap: number): BudgetLedger | undefined {
  if (!dbs) return undefined;
  if (dbs.ledger) return new AutonomousBudgetLedger(dbs.ledger, dailyCap);
  if (dbs.database.kind === "pg") throw new Error("A pooled Postgres database needs a dedicated ledger pool (Dbs.ledger)");
  return new TxBudgetLedger(store.db, dailyCap);
}

/** Write-ahead recorder for approval execution: its own committed transaction on the dedicated pool, pinned to the workspace. */
export function autonomousFor(dbs: Dbs | undefined): Autonomous | undefined {
  const d = dbs?.ledger;
  if (!d) return undefined;
  return (ws, fn) => d.run({ kind: "service", workspaceId: ws, reason: "approval-execution" }, (q) => fn(new StoreImpl(q)));
}

export function buildBrainDeps(
  store: Store,
  env: RuntimeEnv,
  nr: NetworkRadarAdapter | undefined,
  onCall?: (e: CallEvent) => void,
  dbs?: Dbs,
  publisher?: Publisher,
) {
  const ledger = ledgerFor(dbs, store, dailyBudget(env));
  const router = new ModelRouter(
    store,
    providersFromEnv(env),
    ledger
      ? { ledger, onCall, localAllowed: localRuntimeAllowed(env) }
      : { deferCosts: true, onCall, localAllowed: localRuntimeAllowed(env) },
  );
  // native publishing (brand-connected accounts) is its own explicit switch; nothing activates by default
  const nativeOn = nativePublishingEnabled(env as Record<string, string | undefined>);
  const deps: BrainDeps = {
    store,
    gateway: new ToolGateway(store, [...BUILTIN_TOOLS, ...PUBLISHING_TOOLS, videoApproveFinal], {
      services: {
        ...gatewayServices(nr, publisher, publisher || nativeOn ? publicationMediaFor(store, env) : undefined),
        ...(nativeOn ? { nativeScheduler: nativeScheduler(store), publicationMedia: publicationMediaFor(store, env) } : {}),
      },
      autonomous: autonomousFor(dbs),
      // scheduling is executable only where a provider is bound; everywhere else it is refused like any disabled tool
      // the final-video approval only releases a file for publishing (it publishes nothing), so it is always allowed
      allowedTools: new Set([...R1_ALLOWED_TOOLS, VIDEO_TOOL, ...(publisher || nativeOn ? [PUBLISH_TOOL] : [])]),
    }),
    router,
    ownerName: env.AAF_OWNER_NAME ?? "Theodoros",
  };
  return { deps, router };
}

/** Service-role builder for jobs: after the job transaction ends, deferred model spend is flushed in its own transaction. */
export function makeBuildServices(
  database: Database,
  env: RuntimeEnv,
  opts: { nr?: NetworkRadarAdapter; onCall?: (e: CallEvent) => void; ledger?: Database; publisher?: Publisher } = {},
) {
  return (store: Store, job: Job): { services: BrainServices; after: () => Promise<void> } => {
    const nr = opts.nr ?? networkRadarFromEnv(env, job.workspaceId);
    const publisher = opts.publisher ?? publisherFromEnv(env, job.workspaceId);
    const { deps, router } = buildBrainDeps(store, env, nr, opts.onCall, { database, ledger: opts.ledger }, publisher);
    return {
      services: { deps, env: env as Record<string, string | undefined> },
      after: async () => {
        if (router.pendingCosts().length === 0) return;
        await database.run({ kind: "service", workspaceId: job.workspaceId, reason: "cost-flush" }, (q) =>
          router.flushCosts(new StoreImpl(q)).then(() => undefined),
        );
      },
    };
  };
}

/**
 * Keeps the `networkradar` connection row truthful: "connected" only after a real health check proved the
 * read-only contract; otherwise "not_connected" with the exact blocker. Cached to avoid a network call per request.
 */
const cache = new Map<string, { at: number; health: Health }>();
export async function refreshNetworkRadarConnection(
  store: Store,
  ws: string,
  env: RuntimeEnv,
  opts: { ttlMs?: number; nr?: NetworkRadarAdapter } = {},
): Promise<Health> {
  const missing: string[] = missingConfig(env);
  if (!isNetworkRadarWorkspace(env, ws)) missing.push("AAF_NETWORKRADAR_WORKSPACE_ID");
  let h: Health;
  if (missing.length) {
    h = { status: "not_configured", missing };
  } else {
    const key = `${ws}:${env.NETWORKRADAR_MCP_URL}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < (opts.ttlMs ?? 5 * 60_000)) return hit.health;
    let nr = opts.nr;
    let reason = "NETWORKRADAR_MCP_URL is invalid";
    if (!nr) {
      try {
        nr = new NetworkRadarAdapter({ url: env.NETWORKRADAR_MCP_URL!, apiKey: env.NETWORKRADAR_MCP_API_KEY! });
      } catch (e) {
        reason = (e as Error).message; // e.g. "must be a READ-ONLY key", "must be https"
      }
    }
    h = nr ? await nr.health() : { status: "blocked", code: "not_configured", reason };
    cache.set(key, { at: Date.now(), health: h });
  }
  if (h.status === "connected")
    await store.upsertConnection(
      ws,
      "networkradar",
      "connected",
      "Read-only: get_today_actions, search_people, get_person, get_relationship_brief, list_actions, get_network_summary",
      ["networkradar.read"],
    );
  else if (h.status === "blocked") await store.upsertConnection(ws, "networkradar", "not_connected", `Blocked (${h.code}): ${h.reason}`);
  else
    await store.upsertConnection(
      ws,
      "networkradar",
      "not_connected",
      `Not configured: set ${h.missing.join(", ")}. See docs/networkradar-connectivity.md`,
    );
  return h;
}
export function _resetNetworkRadarCache() {
  cache.clear();
}
