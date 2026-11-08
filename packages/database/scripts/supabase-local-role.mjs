#!/usr/bin/env node
/**
 * Sets a RANDOM password on the aaf_app role of the LOCAL Supabase CLI stack and prints the resulting connection strings.
 * Refuses any host other than localhost / 127.0.0.1, so it cannot be pointed at a hosted project.
 *   pnpm supabase:local-role                (owner URL defaults to the CLI's local default; override with LOCAL_SUPABASE_ADMIN_URL)
 */
import pg from "pg";
import { randomBytes } from "node:crypto";

const url = process.env.LOCAL_SUPABASE_ADMIN_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost"].includes(host)) {
  process.stderr.write("refusing: this script only runs against the local Supabase stack (127.0.0.1 / localhost)\n");
  process.exit(2);
}
const password = randomBytes(18).toString("hex");
const c = new pg.Client({ connectionString: url });
await c.connect();
try {
  const { rows } = await c.query("select format('alter role aaf_app password %L', $1::text) as q", [password]);
  await c.query(rows[0].q);
} finally {
  await c.end();
}
process.stdout.write(
  [
    "aaf_app password set (random, local stack only; not stored anywhere).",
    `direct : postgresql://aaf_app:${password}@127.0.0.1:54322/postgres`,
    `pooler : postgresql://aaf_app.<project_id from config.toml>:${password}@127.0.0.1:54329/postgres   (the tenant-suffixed form is unverified locally)`,
    "",
  ].join("\n"),
);
