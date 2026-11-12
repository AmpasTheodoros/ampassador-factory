/**
 * Dedicated render worker (docs/content-factory.md). Run on a machine with ffmpeg, never inside a web request:
 *
 *   DATABASE_URL=... AAF_RENDER_WORKSPACE_ID=<uuid> AAF_MEDIA_DIR=/srv/aaf-media pnpm --filter @aaf/jobs render-worker
 *
 * Narrow by construction: it connects as the app's database role, acts as the workspace-pinned service role for ONE
 * workspace, registers ONLY the render handler (so it never claims or dead-letters any other job type), runs the fixed
 * renderer on stored project data, and exposes no network port. There is no way to send it a command.
 */
import { PgDatabase } from "@aaf/database";
import { RENDER_JOB, configureMediaTools } from "@aaf/factory";
import { runWorkspace } from "./runner";
import { renderHandler } from "./factory";
import { mediaRoot } from "./factory";

const log = (...a: unknown[]) => process.stdout.write(a.map(String).join(" ") + String.fromCharCode(10));

export async function runRenderWorkerOnce(database: import("@aaf/database").Database, ws: string, root: string, workerId: string) {
  return runWorkspace(database, ws, { [RENDER_JOB]: renderHandler(root) }, { workerId, leaseMs: 15 * 60_000, maxJobs: 5 });
}

async function main() {
  const url = process.env.DATABASE_URL;
  const ws = process.env.AAF_RENDER_WORKSPACE_ID;
  if (!url || !ws || !/^[0-9a-f-]{36}$/.test(ws))
    throw new Error("Set DATABASE_URL and AAF_RENDER_WORKSPACE_ID (one workspace per worker)");
  const database = new PgDatabase({ connectionString: url, max: 2, sslCa: process.env.DATABASE_SSL_CA });
  const root = mediaRoot({ AAF_MEDIA_DIR: process.env.AAF_MEDIA_DIR });
  configureMediaTools({ ffmpeg: process.env.FFMPEG, ffprobe: process.env.FFPROBE, fontDir: process.env.AAF_FONT_DIR });
  const workerId = `render-${process.pid}`;
  const pollMs = Math.max(2_000, Number(process.env.AAF_RENDER_POLL_MS) || 5_000);
  let stop = false;
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => (stop = true));
  log(`[render-worker] ${workerId} workspace ${ws} media ${root}`);
  while (!stop) {
    try {
      const s = await runRenderWorkerOnce(database, ws, root, workerId);
      if (s.ran) log(`[render-worker] ran ${s.ran} job(s)`);
    } catch (e) {
      log("[render-worker] error:", (e as Error).message);
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  await database.close?.();
}

if (process.argv[1] && /render-worker\.(ts|js|mjs)$/.test(process.argv[1])) void main();
