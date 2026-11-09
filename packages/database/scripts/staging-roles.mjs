#!/usr/bin/env node
/**
 * Creates the non-owner application login role (aaf_app) on the STAGING project by running supabase/roles.example.sql over the owner
 * connection (session pooler). Run AFTER `pnpm db:migrate` (the script refuses if the migrations are not applied) and after
 * staging-preflight passed. The generated password is written to --password-out and never printed.
 *
 *   DATABASE_ADMIN_URL=... AAF_STAGING_REF=<ref> AAF_SSL_CA_FILE=<path> node scripts/staging-roles.mjs --password-out <file>
 *
 * --rotate replaces the password of the existing role, sends only a SCRAM verifier (so the password cannot reach server logs), and
 * proves the new password logs in through the transaction pooler. Also needs AAF_STAGING_POOLER_HOST; --password-out is the current file.
 */
import fs from "node:fs";
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve as resolvePath, dirname, join } from "node:path";
import { checkTarget } from "./staging-preflight.mjs";

/** The form PostgreSQL stores: ALTER ROLE accepts it verbatim, so the plain password never leaves this process. */
export function scramVerifier(password, salt = randomBytes(16), iterations = 4096) {
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const stored = createHash("sha256").update(createHmac("sha256", salted).update("Client Key").digest()).digest();
  const server = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${stored.toString("base64")}:${server.toString("base64")}`;
}

async function canLogIn(pg, ref, host, password, ca) {
  const c = new pg.Client({
    host,
    port: 6543,
    database: "postgres",
    user: `aaf_app.${ref}`,
    password,
    ssl: { rejectUnauthorized: true, ca },
    connectionTimeoutMillis: 15000,
  });
  try {
    await c.connect();
    return (await c.query("select current_user u")).rows[0].u === "aaf_app";
  } catch {
    return false;
  } finally {
    await c.end().catch(() => {});
  }
}

async function rotate(client, pg, out, ref, ca) {
  const host = process.env.AAF_STAGING_POOLER_HOST;
  if (!host) throw new Error("AAF_STAGING_POOLER_HOST is required to prove the new password works");
  if (!(await client.query("select 1 from pg_roles where rolname = 'aaf_app'")).rowCount)
    throw new Error("refusing: aaf_app does not exist");
  const previous = fs.existsSync(out) ? fs.readFileSync(out, "utf8").trim() : undefined;
  const password = randomBytes(24).toString("hex");
  const pending = `${out}.new`;
  fs.writeFileSync(pending, password, { mode: 0o600 }); // on disk BEFORE the database changes, so a crash cannot lose it
  await client.query("begin");
  try {
    await client.query(`alter role aaf_app password '${scramVerifier(password)}'`);
    const [r] = (await client.query("select rolsuper, rolbypassrls, rolinherit, rolcanlogin from pg_roles where rolname='aaf_app'")).rows;
    if (r.rolsuper || r.rolbypassrls || r.rolinherit || !r.rolcanlogin) throw new Error("aaf_app has the wrong attributes; rolled back");
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    fs.rmSync(pending, { force: true });
    throw e;
  }
  fs.renameSync(pending, out);
  let ok = false;
  for (let i = 0; i < 12 && !ok; i++) {
    ok = await canLogIn(pg, ref, host, password, ca);
    if (!ok) await new Promise((r) => setTimeout(r, 10000));
  }
  if (!ok) throw new Error("rotated, but the new password did not log in through the transaction pooler within two minutes");
  process.stdout.write("aaf_app password rotated. New password logs in through the transaction pooler with verified TLS.\n");
  if (previous)
    process.stdout.write(`Old password: ${(await canLogIn(pg, ref, host, previous, ca)) ? "STILL ACCEPTED (pooler cache?)" : "refused"}\n`);
}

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
    if (process.argv.includes("--rotate")) return await rotate(client, pg, out, ref, fs.readFileSync(caFile, "utf8"));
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
