#!/usr/bin/env node
/**
 * Creates the non-owner application login role (aaf_app) on the STAGING project by running supabase/roles.example.sql over the owner
 * connection (session pooler). Run AFTER `pnpm db:migrate` (the script refuses if the migrations are not applied) and after
 * staging-preflight passed. The generated password is written to --password-out and never printed.
 *
 *   DATABASE_ADMIN_URL=... AAF_STAGING_REF=<ref> AAF_SSL_CA_FILE=<path> node scripts/staging-roles.mjs --password-out <file>
 */
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve as resolvePath, dirname, join } from "node:path";
import { checkTarget } from "./staging-preflight.mjs";

export const renderRolesSql = (template, password) => template.replace(/:app_password/g, `'${String(password).replace(/'/g, "''")}'`);

async function main() {
  const out = process.argv[process.argv.indexOf("--password-out") + 1];
  const ref = process.env.AAF_STAGING_REF ?? "";
  const url = process.env.DATABASE_ADMIN_URL;
  const caFile = process.env.AAF_SSL_CA_FILE;
  if (!process.argv.includes("--password-out") || !out || out.startsWith("--"))
    throw new Error("--password-out <file> is required (the password is never printed)");
  if (!url || !caFile) throw new Error("DATABASE_ADMIN_URL and AAF_SSL_CA_FILE are required");
  const problems = checkTarget(url, ref);
  if (problems.length) throw new Error(`refusing: ${problems.join("; ")}`);
  const { default: pg } = await import("pg");
  const clean = new URL(url);
  for (const k of ["sslmode", "sslrootcert", "ssl"]) clean.searchParams.delete(k);
  const client = new pg.Client({
    connectionString: clean.toString(),
    ssl: { rejectUnauthorized: true, ca: fs.readFileSync(caFile, "utf8") },
  });
  await client.connect();
  try {
    const mig = (await client.query("select to_regclass('public._migrations') t")).rows[0].t;
    if (!mig) throw new Error("refusing: migrations are not applied yet (run pnpm db:migrate first)");
    if ((await client.query("select 1 from pg_roles where rolname = 'aaf_app'")).rowCount)
      throw new Error("refusing: aaf_app already exists");
    const password = randomBytes(24).toString("hex");
    const here = dirname(fileURLToPath(import.meta.url));
    const sql = renderRolesSql(fs.readFileSync(join(here, "../../../supabase/roles.example.sql"), "utf8"), password);
    await client.query("begin");
    try {
      await client.query(sql);
      const [r] = (await client.query("select rolsuper, rolbypassrls, rolinherit, rolcanlogin from pg_roles where rolname='aaf_app'")).rows;
      if (r.rolsuper || r.rolbypassrls || r.rolinherit || !r.rolcanlogin) throw new Error("aaf_app has the wrong attributes; rolled back");
      await client.query("commit");
    } catch (e) {
      await client.query("rollback");
      throw e;
    }
    fs.writeFileSync(out, password, { mode: 0o600 });
    process.stdout.write(
      "aaf_app created (login, not superuser, no BYPASSRLS, NOINHERIT). Password written to the file you named; not printed.\n",
    );
  } finally {
    await client.end();
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolvePath(process.argv[1]))
  await main().catch((e) => ((process.exitCode = 1), process.stderr.write(`${e.message}\n`)));
