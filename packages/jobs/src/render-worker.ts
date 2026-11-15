/**
 * Dedicated render worker (docs/content-factory.md). Run on a machine with ffmpeg, never inside a web request:
 *
 *   DATABASE_URL=... AAF_RENDER_WORKSPACE_ID=<uuid> AAF_MEDIA_BACKEND=supabase AAF_STORAGE_URL=https://<ref>.supabase.co
 *   AAF_STORAGE_SECRET_KEY=... AAF_MEDIA_DIR=C:/aaf-render-scratch pnpm --filter @aaf/jobs render-worker
 *
 * Narrow by construction: it connects as the app's database role and acts only as the workspace-pinned service role of
 * ONE workspace; it claims only `factory.render` jobs (the shared queue, claims filtered by type); it executes the fixed
 * renderer on stored project data; it has no network port and accepts no command. Long work runs OUTSIDE any database
 * transaction: claim -> render, upload, verify (heartbeat between steps: renew lease, progress, cancel check) -> record.
 */
import { DomainError } from "@aaf/core";
import { PgDatabase, Store, type Database } from "@aaf/database";
import {
  FactoryStore,
  RENDER_JOB,
  configureMediaTools,
  prepareRender,
  produceRender,
  completeRender,
  failRender,
  ffmpegAvailable,
  chromePath,
  configureThree,
  threeAvailable,
  probeWebGL,
  configureChrome,
  voices,
  type MediaStore,
} from "@aaf/factory";
import * as Q from "./queue";
import { mediaRoot, mediaStore } from "./factory";
import { writeWorkerPresence, type WorkerCapabilities } from "./render-health";

const log = (...a: unknown[]) => process.stdout.write(a.map(String).join(" ") + String.fromCharCode(10));
class Cancelled extends Error {}
class LeaseLost extends Error {}

export type RenderJobResult = "none" | "done" | "skipped" | "failed" | "retry" | "cancelled" | "lease_lost";

/** Claims and processes at most one render job of one workspace. */
export async function processRenderJob(
  database: Database,
  ws: string,
  workerId: string,
  media: MediaStore,
  scratch: string,
  o: {
    leaseMs?: number;
    backoffBaseMs?: number;
    now?: () => Date;
    /** reports this worker as rendering `renderId` (presence row); called with the claim and each heartbeat */
    presence?: (s: Store, renderId: string) => Promise<void>;
    /** ElevenLabs key from the worker boot environment (Visual Composer narration) */
    elevenLabsKey?: string;
  } = {},
): Promise<RenderJobResult> {
  const leaseMs = o.leaseMs ?? 120_000;
  const now = o.now ?? (() => new Date());
  const backoff = o.backoffBaseMs ?? 30_000;
  const svc = <T>(fn: (s: Store) => Promise<T>) =>
    database.run({ kind: "service", workspaceId: ws, reason: `render:${workerId}` }, (q) => fn(new Store(q)));
  const job = await svc(async (s) => {
    await Q.sweep(s.db, ws, now());
    return Q.claimNext(s.db, ws, workerId, leaseMs, now(), [RENDER_JOB]);
  });
  if (!job) return "none";
  const renderId = String(job.input["renderId"] ?? "");

  let plan;
  try {
    plan = await svc((s) => prepareRender(new FactoryStore(s.db), ws, renderId, scratch, Math.ceil(leaseMs / 1000)));
  } catch (e) {
    const permanent = e instanceof DomainError && e.code.startsWith("permanent");
    await svc((s) => Q.failAttempt(s.db, ws, job, (e as Error).message, permanent, backoff, now()));
    return "failed";
  }
  if (!plan) {
    // finished already, or another live worker owns it: never render the same version twice
    await svc((s) => Q.succeed(s.db, ws, job.id, { skipped: true, renderId }, now()));
    return "skipped";
  }
  const heartbeat = async (pct: number, note: string) => {
    const r = await svc(async (s) => {
      if (!(await Q.renewLease(s.db, ws, job.id, workerId, leaseMs, now()))) return "lost";
      await new FactoryStore(s.db).heartbeatRender(ws, renderId);
      await o.presence?.(s, renderId);
      await Q.setProgress(s.db, ws, job.id, pct, note);
      return (await Q.isCancelRequested(s.db, ws, job.id)) ? "cancel" : "ok";
    });
    if (r === "lost") throw new LeaseLost("lease lost");
    if (r === "cancel") throw new Cancelled("cancelled");
  };
  try {
    await heartbeat(2, "claimed");
    const p = await produceRender(plan, media, heartbeat, { elevenLabsKey: o.elevenLabsKey });
    await svc(async (s) => {
      if (!(await Q.renewLease(s.db, ws, job.id, workerId, leaseMs, now()))) throw new LeaseLost("lease lost before recording");
      await completeRender(new FactoryStore(s.db), plan, p);
      await Q.succeed(s.db, ws, job.id, { renderId, sha256: p.sha256, bytes: p.bytes, storage: p.backend }, now());
      await s.audit(ws, `job:${RENDER_JOB}`, "job.succeeded", "job", job.id, { renderId, sha256: p.sha256 });
    });
    return "done";
  } catch (e) {
    if (e instanceof LeaseLost) return "lease_lost"; // another worker owns it now; record nothing
    if (e instanceof Cancelled) {
      await svc(async (s) => {
        await new FactoryStore(s.db).cancelRender(ws, renderId);
        await Q.markCancelled(s.db, ws, job.id, now());
      });
      return "cancelled";
    }
    const msg = (e as Error).message;
    const transient = e instanceof DomainError && e.code === "upload_failed";
    if (transient && job.attempts < job.maxAttempts) {
      await svc(async (s) => {
        await new FactoryStore(s.db).requeueRender(ws, renderId, msg);
        await Q.failAttempt(s.db, ws, job, msg, false, backoff, now());
      });
      return "retry";
    }
    await svc(async (s) => {
      await failRender(new FactoryStore(s.db), ws, renderId, plan.projectId, msg);
      await Q.failAttempt(s.db, ws, job, msg, true, backoff, now());
    });
    return "failed";
  }
}

async function main() {
  const url = process.env.DATABASE_URL;
  const ws = process.env.AAF_RENDER_WORKSPACE_ID;
  if (!url || !ws || !/^[0-9a-f-]{36}$/.test(ws))
    throw new Error("Set DATABASE_URL and AAF_RENDER_WORKSPACE_ID (one workspace per worker)");
  const env = {
    AAF_MEDIA_DIR: process.env.AAF_MEDIA_DIR,
    AAF_MEDIA_BACKEND: process.env.AAF_MEDIA_BACKEND,
    AAF_STORAGE_URL: process.env.AAF_STORAGE_URL,
    AAF_STORAGE_SECRET_KEY: process.env.AAF_STORAGE_SECRET_KEY,
    AAF_MEDIA_PRIVATE_BUCKET: process.env.AAF_MEDIA_PRIVATE_BUCKET,
    AAF_MEDIA_PUBLIC_BUCKET: process.env.AAF_MEDIA_PUBLIC_BUCKET,
    AAF_MEDIA_SCREENS_BUCKET: process.env.AAF_MEDIA_SCREENS_BUCKET,
  };
  configureMediaTools({ ffmpeg: process.env.FFMPEG, ffprobe: process.env.FFPROBE, fontDir: process.env.AAF_FONT_DIR });
  configureChrome(process.env.AAF_CHROME);
  configureThree(process.env.AAF_THREE_DIR);
  const database = new PgDatabase({ connectionString: url, max: 2, sslCa: process.env.DATABASE_SSL_CA });
  const media = mediaStore(env);
  const scratch = mediaRoot(env);
  const workerId = `render-${process.pid}`;
  const pollMs = Math.max(2_000, Number(process.env.AAF_RENDER_POLL_MS) || 5_000);
  let stop = false;
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => (stop = true));
  const startedAt = new Date();
  // WebGL is measured by drawing in the render browser once at start; a worker without it never claims three_cinematic
  const caps: WorkerCapabilities = workerCapabilities(media.backend, chromePath() && threeAvailable() ? await probeWebGL() : null);
  // presence is reporting only: on a database without migration 0013 the worker still renders, it just cannot be seen
  const presenceOn = await database.run({ kind: "service", workspaceId: ws, reason: `render:${workerId}` }, async (q) =>
    Boolean((await q.query<{ ok: boolean }>(`select to_regclass('public.render_workers') is not null ok`))[0]?.ok),
  );
  if (!presenceOn) log("[render-worker] render_workers table missing (migration 0013): the Studio cannot show this worker");
  const presence = async (state: "idle" | "rendering" | "stopping", renderId: string | null = null) => {
    if (!presenceOn) return;
    await database
      .run({ kind: "service", workspaceId: ws, reason: `render:${workerId}` }, (q) =>
        writeWorkerPresence(q, ws, { workerId, state, currentRenderId: renderId, capabilities: caps, startedAt }),
      )
      .catch((e) => log("[render-worker] presence not recorded:", (e as Error).message));
  };
  log(`[render-worker] ${workerId} workspace ${ws} storage ${media.backend} scratch ${scratch} renderers ${caps.renderers.join(",") || "none"}`);
  while (!stop) {
    let r: RenderJobResult = "none";
    try {
      await presence("idle");
      r = await processRenderJob(database, ws, workerId, media, scratch, {
        elevenLabsKey: process.env.ELEVENLABS_API_KEY,
        presence: presenceOn
          ? (s, renderId) => writeWorkerPresence(s.db, ws, { workerId, state: "rendering", currentRenderId: renderId, capabilities: caps, startedAt })
          : undefined,
      });
      if (r !== "none") log(`[render-worker] ${r}`);
    } catch (e) {
      log("[render-worker] error:", (e as Error).message);
    }
    if (r === "none") await new Promise((res) => setTimeout(res, pollMs));
  }
  await presence("stopping").catch(() => undefined);
  await database.close();
}

/** Measured once at start; the Studio shows it and offers only styles some online worker can render. */
export function workerCapabilities(storage: string, webgl: string | null = null): WorkerCapabilities {
  const ff = ffmpegAvailable();
  const chrome = !!chromePath();
  const v = voices({}, {}).filter((x) => x.available && x.id !== "none");
  return {
    ffmpeg: ff,
    chrome,
    voices: [...new Set(v.flatMap((x) => x.languages))],
    renderers: [
      ...(ff ? ["ffmpeg_motion"] : []),
      ...(ff && chrome ? ["chrome_motion", "chrome_composer"] : []),
      ...(ff && chrome && webgl && threeAvailable() ? ["three_cinematic"] : []),
    ],
    webgl: webgl ?? undefined,
    storage,
    version: process.env.AAF_RELEASE ?? "dev",
  };
}

if (process.argv[1] && /render-worker\.(ts|js|mjs)$/.test(process.argv[1])) void main();
