/**
 * Applies supabase/migrations/*.sql to a Postgres/Supabase database.
 *
 *   DATABASE_ADMIN_URL=<owner connection string>  AAF_MIGRATE_EXPECT_HOST=<project ref>  AAF_MIGRATE_ACK=staging  pnpm db:migrate
 *   pnpm db:migrate -- --check     (lists pending migrations, changes nothing)
 *
 * Uses a privileged ADMIN connection (direct connection, not the pooler). The running application never holds this credential:
 * it connects as the least-privileged `aaf_app` role (see supabase/roles.example.sql).
 *
 * Guard rails for anything that is not localhost (all required, nothing is guessed):
 *   AAF_MIGRATE_EXPECT_HOST  substring that MUST appear in the host name (the project ref of the project designated as staging)
 *   AAF_MIGRATE_ACK=staging  explicit acknowledgement that this target is a dedicated staging database
 *   a database that already holds other tables in `public` but has no _migrations table is another application's: refused
 *   port 6543 (transaction pooler) is refused: use the direct connection or the session pooler (5432)
 *   DATABASE_SSL_CA          PEM of the server CA (Supabase: Database settings > SSL Certificate); verification stays on
 */
import pg from "pg";
import { runMigrations, findMigrationsDir } from "../src/db";
import { pgTlsConfig, targetMatchesProject } from "../src/driver";
import { readdirSync } from "node:fs";

const url = process.env.DATABASE_ADMIN_URL;
if (!url) {
  console.error("DATABASE_ADMIN_URL is not set (name only shown; value never printed).");
  process.exit(2);
}
const check = process.argv.includes("--check");
const target = new URL(url);
const isLocal = ["localhost", "127.0.0.1"].includes(target.hostname);
if (!isLocal) {
  const expect = process.env.AAF_MIGRATE_EXPECT_HOST;
  if (!expect || !targetMatchesProject(url, expect) || process.env.AAF_MIGRATE_ACK !== "staging") {
    console.error(
      "refusing: set AAF_MIGRATE_EXPECT_HOST (the staging project ref: in the host, or after the dot in the user name on a pooler) and AAF_MIGRATE_ACK=staging",
    );
    process.exit(2);
  }
  if (/prod/i.test(expect) || /prod/i.test(target.hostname)) {
    console.error("refusing: the target or the expected host looks like production");
    process.exit(2);
  }
  if (target.port === "6543") {
    console.error("refusing: port 6543 is the transaction pooler; run migrations over the direct connection or the session pooler (5432)");
    process.exit(2);
  }
}
const tls = pgTlsConfig(url, { sslCa: process.env.DATABASE_SSL_CA });
const client = new pg.Client({ connectionString: tls.connectionString, ssl: tls.ssl });
await client.connect();
try {
  const tracked = (await client.query("select to_regclass('public._migrations') as t")).rows[0]?.t;
  if (!tracked) {
    const others = (await client.query("select table_name from information_schema.tables where table_schema = 'public' limit 5")).rows;
    if (others.length) {
      console.error(
        `refusing: public already has tables (${others.map((r) => r.table_name).join(", ")}) but no _migrations table: not a dedicated database`,
      );
      process.exit(2);
    }
  }
  const admin = {
    exec: async (sql: string) => void (await client.query(sql)),
    rows: async (sql: string, p?: unknown[]) => (await client.query(sql, p as unknown[])).rows as Record<string, unknown>[],
  };
  if (check) {
    const all = readdirSync(findMigrationsDir())
      .filter((f) => f.endsWith(".sql"))
      .sort();
    let applied: string[] = [];
    try {
      applied = (await admin.rows("select name from _migrations")).map((r) => String(r["name"]));
    } catch {
      /* no table yet */
    }
    const pending = all.filter((f) => !applied.includes(f));
    console.log(pending.length ? `pending: ${pending.join(", ")}` : "up to date");
    process.exit(pending.length ? 1 : 0);
  }
  await client.query("begin");
  try {
    const r = await runMigrations(admin);
    await client.query("commit");
    console.log(r.applied.length ? `applied: ${r.applied.join(", ")}` : "nothing to apply", `(${r.total} migration files)`);
  } catch (e) {
    await client.query("rollback");
    throw e;
  }
} finally {
  await client.end();
}
