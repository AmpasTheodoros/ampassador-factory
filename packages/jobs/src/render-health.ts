import type { Store } from "@aaf/database";
import { RENDER_JOB } from "@aaf/factory";

/**
 * Render readiness for the Studio (docs/content-factory.md, "Render worker health").
 *
 * The answer comes from two independent sources, so neither can make the page lie on its own:
 *  - presence: each render worker upserts one row in `render_workers` every poll (writeWorkerPresence);
 *  - the queue: queued render jobs and how long the oldest has waited, running renders and their last heartbeat.
 * A worker is "online" only if it was seen within ONLINE_WINDOW_MS. The page never trusts a worker row older than that.
 */
export const ONLINE_WINDOW_MS = 45_000;

export interface WorkerCapabilities {
  ffmpeg: boolean;
  chrome: boolean;
  /** WebGL2 renderer of the render browser (three_cinematic), measured at worker start */
  webgl?: string;
  voices: string[];
  renderers: string[];
  storage: string;
  version: string;
}
export interface WorkerRow {
  workerId: string;
  state: "idle" | "rendering" | "stopping";
  currentRenderId: string | null;
  capabilities: Partial<WorkerCapabilities>;
  startedAt: Date;
  lastSeenAt: Date;
  online: boolean;
}
export type Readiness =
  /** in_process: this server renders itself */
  | "local"
  /** a worker is online and idle */
  | "ready"
  /** every online worker is rendering; new jobs wait their turn */
  | "busy"
  /** no worker seen recently: jobs will wait in the queue */
  | "offline"
  /** presence table missing (migration 0013 not applied): nothing can be said about workers */
  | "unknown";

export interface RenderHealth {
  mode: "in_process" | "worker";
  readiness: Readiness;
  /** one sentence for the page; never claims more than the data shows */
  message: string;
  workers: WorkerRow[];
  queued: number;
  oldestQueuedSec: number | null;
  running: number;
  /** renders marked running whose heartbeat is older than 2 minutes (a crashed or stuck worker) */
  stalled: number;
  /** renderer ids some online worker can run (e.g. ffmpeg_motion, chrome_motion) */
  renderers: string[];
  checkedAt: Date;
}

const ago = (sec: number) => (sec < 90 ? `${Math.round(sec)} s` : sec < 5400 ? `${Math.round(sec / 60)} min` : `${Math.round(sec / 3600)} h`);

export async function renderHealth(
  db: Store["db"],
  ws: string,
  o: { mode: "in_process" | "worker"; now?: Date; localRenderers?: string[] },
): Promise<RenderHealth> {
  const now = o.now ?? new Date();
  const q = (
    await db.query(
      `select
         count(*) filter (where status='queued')::int queued,
         min(created_at) filter (where status='queued') oldest,
         count(*) filter (where status='running')::int running
       from jobs where workspace_id=$1 and type=$2`,
      [ws, RENDER_JOB],
    )
  )[0] as { queued: number; oldest: Date | string | null; running: number };
  const stalled = Number(
    (
      (await db.query(
        `select count(*)::int n from factory_renders where workspace_id=$1 and status='running'
           and coalesce(heartbeat_at, started_at, created_at) < $2`,
        [ws, new Date(now.getTime() - 120_000)],
      )) as { n: number }[]
    )[0]?.n ?? 0,
  );
  const oldestQueuedSec = q.oldest ? Math.max(0, (now.getTime() - new Date(q.oldest).getTime()) / 1000) : null;
  const base = { mode: o.mode, queued: Number(q.queued), oldestQueuedSec, running: Number(q.running), stalled, checkedAt: now };

  if (o.mode === "in_process") {
    return {
      ...base,
      readiness: "local",
      message: "This server renders videos itself (local mode).",
      workers: [],
      renderers: o.localRenderers ?? ["ffmpeg_motion"],
    };
  }

  // check first instead of catching: a failed statement would abort the caller's transaction
  const has = (await db.query<{ ok: boolean }>(`select to_regclass('public.render_workers') is not null ok`))[0]?.ok;
  if (!has)
    return {
      ...base,
      readiness: "unknown",
      message: "Render worker status is unknown: this database has no worker presence table yet (migration 0013).",
      workers: [],
      renderers: [],
    };
  const rows = await db.query(
    `select worker_id, state, current_render_id, capabilities, started_at, last_seen_at
       from render_workers where workspace_id=$1 order by last_seen_at desc limit 10`,
    [ws],
  );
  const workers: WorkerRow[] = rows.map((r) => {
    // the driver returns camelCase keys
    const last = new Date(r["lastSeenAt"] as string);
    return {
      workerId: String(r["workerId"]),
      state: r["state"] as WorkerRow["state"],
      currentRenderId: (r["currentRenderId"] as string | null) ?? null,
      capabilities: (r["capabilities"] as Partial<WorkerCapabilities>) ?? {},
      startedAt: new Date(r["startedAt"] as string),
      lastSeenAt: last,
      online: now.getTime() - last.getTime() <= ONLINE_WINDOW_MS && r["state"] !== "stopping",
    };
  });
  const online = workers.filter((w) => w.online);
  const renderers = [...new Set(online.flatMap((w) => w.capabilities.renderers ?? []))].sort();
  const waiting = base.queued ? ` ${base.queued} video${base.queued === 1 ? "" : "s"} waiting${oldestQueuedSec != null ? `, oldest ${ago(oldestQueuedSec)}` : ""}.` : "";
  if (!online.length) {
    const last = workers[0];
    return {
      ...base,
      readiness: "offline",
      message:
        `Rendering is unavailable: no render worker is online${last ? ` (last seen ${ago((now.getTime() - last.lastSeenAt.getTime()) / 1000)} ago)` : " (none has ever connected)"}. New videos will wait in the queue until one starts.` +
        waiting,
      workers,
      renderers,
    };
  }
  const idle = online.filter((w) => w.state === "idle");
  return {
    ...base,
    readiness: idle.length ? "ready" : "busy",
    message: idle.length
      ? `Render worker online (${idle.length} idle).` + waiting
      : `Render worker online but busy; new videos start when the current one finishes.` + waiting,
    workers,
    renderers,
  };
}

/** Called by a render worker on every poll and around each render. One row per worker; upsert, never delete. */
export async function writeWorkerPresence(
  db: Store["db"],
  ws: string,
  w: { workerId: string; state: WorkerRow["state"]; currentRenderId?: string | null; capabilities: WorkerCapabilities; startedAt: Date; now?: Date },
) {
  await db.query(
    `insert into render_workers (workspace_id, worker_id, state, current_render_id, capabilities, started_at, last_seen_at)
     values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (workspace_id, worker_id) do update
       set state=excluded.state, current_render_id=excluded.current_render_id, capabilities=excluded.capabilities,
           last_seen_at=excluded.last_seen_at`,
    [ws, w.workerId, w.state, w.currentRenderId ?? null, JSON.stringify(w.capabilities), w.startedAt, w.now ?? new Date()],
  );
}
