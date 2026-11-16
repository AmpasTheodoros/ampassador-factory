/**
 * Publish worker: runs due native publications for ONE workspace (the render worker's model, docs/multi-brand-publishing-2026-11.md):
 *
 *   DATABASE_URL=... AAF_PUBLISH_WORKSPACE_ID=<uuid> AAF_NATIVE_PUBLISHING=1 AAF_CREDENTIALS_KEY=<32 bytes base64>
 *   [GOOGLE_OAUTH_CLIENT_ID=... GOOGLE_OAUTH_CLIENT_SECRET=... for YouTube] pnpm --filter @aaf/jobs publish-worker
 *
 * It connects as the app's least-privileged role, acts only as the workspace-pinned service role of that one workspace,
 * claims only `publish.native` jobs whose time has come, and publishes with that workspace's sealed, brand-bound
 * credentials. It has no network port and accepts no command. Stop it and nothing is published.
 */
import { PgDatabase } from "@aaf/database";
import { processNativeJob, nativePublishingEnabled } from "./native-publishing";

const log = (...a: unknown[]) => process.stdout.write(a.map(String).join(" ") + String.fromCharCode(10));

async function main() {
  const url = process.env.DATABASE_URL;
  const ws = process.env.AAF_PUBLISH_WORKSPACE_ID;
  if (!url || !ws) throw new Error("DATABASE_URL and AAF_PUBLISH_WORKSPACE_ID are required");
  const env = process.env as Record<string, string | undefined>;
  if (!nativePublishingEnabled(env)) throw new Error("native publishing is off: set AAF_NATIVE_PUBLISHING=1 and AAF_CREDENTIALS_KEY");
  const database = new PgDatabase({ connectionString: url, max: 2, sslCa: process.env.DATABASE_SSL_CA });
  await database.assertLeastPrivilege();
  const pollMs = Math.max(10_000, Number(process.env.AAF_PUBLISH_POLL_MS) || 30_000);
  const workerId = `publish-${process.pid}`;
  let stop = false;
  process.on("SIGINT", () => (stop = true));
  process.on("SIGTERM", () => (stop = true));
  log(`publish worker ${workerId} for workspace ${ws}, polling every ${pollMs / 1000} s`);
  while (!stop) {
    try {
      const r = await processNativeJob(database, ws, workerId, { env });
      if (r !== "none") log(new Date().toISOString(), "publication", r);
      if (r !== "none") continue; // more may be due
    } catch (e) {
      log(new Date().toISOString(), "error", (e as Error).message);
    }
    await new Promise((res) => setTimeout(res, pollMs));
  }
  await database.close();
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("publish-worker.ts"))
  main().catch((e) => {
    log("publish worker stopped:", (e as Error).message);
    process.exit(1);
  });
