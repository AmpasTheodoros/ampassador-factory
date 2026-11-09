#!/usr/bin/env node
/**
 * Preflight for the hosted STAGING project. READ-ONLY: it connects, runs SELECTs, and prints PASS/FAIL lines. It never prints the
 * connection string, the password or the certificate body, and it changes nothing.
 *
 *   TLS only (no database secret needed; use it to check the CA you downloaded from Dashboard > Database settings > SSL Configuration):
 *     AAF_STAGING_REF=<ref> AAF_SSL_CA_FILE=<path to the downloaded .crt> node scripts/staging-preflight.mjs --tls-only
 *
 *   Full (owner connection through the SESSION pooler, port 5432):
 *     DATABASE_ADMIN_URL=... AAF_STAGING_REF=<ref> AAF_SSL_CA_FILE=<path> [AAF_SSL_CA_SHA256=<fingerprint shown in the dashboard>] \
 *       node scripts/staging-preflight.mjs
 *
 * Checks (all must pass, exit 0 only then):
 *   CA file     one certificate, a CA, self-signed, not expired; its SHA-256 fingerprint is printed (and compared with AAF_SSL_CA_SHA256 if set)
 *   TLS         verification ON against that CA only, host name checked against the certificate, and the root of the chain the server
 *               presents has the SAME fingerprint as the file (so the file is what this server actually uses)
 *   Target      the pooler user is postgres.<ref> for the ref you named, session-pooler port, host looks like a Supabase pooler
 *   Database    owner role, database postgres, PostgreSQL 17, no tables in public, no _migrations, no aaf_* roles, 0 auth users
 *
 * --existing replaces the empty-database checks, for a project that is already provisioned and may hold test data:
 *   every applied migration matches the local file by checksum, none is unknown, anything pending is listed in AAF_ALLOWED_PENDING
 *   (comma-separated file names), aaf_app has the right attributes, every application table has RLS on.
 */
import tls from "node:tls";
import net from "node:net";
import fs from "node:fs";
import { X509Certificate, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve as resolvePath, dirname, join } from "node:path";

export const normFp = (s) =>
  String(s)
    .replace(/[^0-9a-f]/gi, "")
    .toUpperCase();
export const prettyFp = (hex) => normFp(hex).match(/.{2}/g)?.join(":") ?? "";

/** Parses the CA file. Returns { problems, fp, subject, notAfter }. */
export function inspectCaPem(pem, expectedFp) {
  const problems = [];
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
  if (blocks.length !== 1) return { problems: [`CA file must contain exactly one certificate (found ${blocks.length})`] };
  let cert;
  try {
    cert = new X509Certificate(blocks[0]);
  } catch {
    return { problems: ["CA file is not a valid X.509 certificate"] };
  }
  if (!cert.ca) problems.push("certificate is not a CA (basicConstraints CA:TRUE missing)");
  if (cert.subject !== cert.issuer) problems.push("certificate is not self-signed (a root CA is expected)");
  if (new Date(cert.validTo) < new Date()) problems.push(`certificate expired ${cert.validTo}`);
  const fp = normFp(cert.fingerprint256);
  if (expectedFp && normFp(expectedFp) !== fp) problems.push("fingerprint does not match AAF_SSL_CA_SHA256");
  return { problems, fp, subject: cert.subject.replace(/\n/g, ", "), notAfter: cert.validTo };
}

/** Is this connection string a session-pooler URL for exactly this project? Returns problems; never includes the URL. */
export function checkTarget(url, ref) {
  const problems = [];
  let u;
  try {
    u = new URL(url);
  } catch {
    return ["DATABASE_ADMIN_URL is not a valid URL"];
  }
  if (!/^[a-z]{20}$/.test(ref)) problems.push("AAF_STAGING_REF must be a 20-letter project ref");
  if (!/^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname))
    problems.push(`host is not a Supabase shared pooler (${u.hostname})`);
  if (u.port !== "5432") problems.push(`port must be 5432 (session pooler), found ${u.port || "default"}`);
  const user = decodeURIComponent(u.username);
  if (user !== `postgres.${ref}`)
    problems.push(`user must be postgres.${ref} (the owner, scoped to this project), found ${user.split(".")[0]}.<...>`);
  if (/prod/i.test(ref) || /prod/i.test(u.hostname)) problems.push("target looks like production");
  return problems;
}

/** Connect with verification ON against `ca` only; resolve the root fingerprint of the chain the server presents. */
export function probeTls(host, port, ca) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 10000 }, () => s.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]))); // Postgres SSLRequest
    s.on("error", (e) => resolve({ verified: false, error: e.code ?? e.message }));
    s.on("timeout", () => {
      s.destroy();
      resolve({ verified: false, error: "timeout" });
    });
    s.once("data", (d) => {
      if (d.toString() !== "S") return resolve({ verified: false, error: "server does not offer TLS" });
      const t = tls.connect({ socket: s, servername: host, ca, rejectUnauthorized: true }, () => {
        let rootFp;
        for (let c = t.getPeerCertificate(true), seen = new Set(); c && !seen.has(c.fingerprint256); c = c.issuerCertificate) {
          seen.add(c.fingerprint256);
          rootFp = normFp(c.fingerprint256);
          if (c.issuerCertificate === c) break;
        }
        t.end();
        resolve({ verified: true, rootFp, authorized: t.authorized });
      });
      t.on("error", (e) => resolve({ verified: false, error: e.code ?? e.message }));
    });
  });
}

/** Applied vs local migrations (checksums over LF-normalised SQL, as the runner computes them). Returns { problems, pending }. */
export function compareMigrations(local, applied, allowedPending = []) {
  const problems = [];
  const localBy = new Map(local.map((m) => [m.name, m.sum]));
  const appliedNames = new Set(applied.map((m) => m.name));
  for (const a of applied) {
    if (!localBy.has(a.name)) problems.push(`${a.name} is applied but has no local file`);
    else if (a.checksum !== localBy.get(a.name)) problems.push(`${a.name} was modified after being applied`);
  }
  const pending = local.map((m) => m.name).filter((n) => !appliedNames.has(n));
  for (const p of pending) if (!allowedPending.includes(p)) problems.push(`${p} is pending but not in AAF_ALLOWED_PENDING`);
  return { problems, pending };
}

function localMigrations() {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../supabase/migrations");
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({
      name,
      sum: createHash("sha256")
        .update(fs.readFileSync(join(dir, name), "utf8").replace(/\r\n/g, "\n"))
        .digest("hex"),
    }));
}

const results = [];
const check = (ok, name, detail = "") => results.push({ ok, name, detail });

async function main() {
  const ref = process.env.AAF_STAGING_REF ?? "";
  const caFile = process.env.AAF_SSL_CA_FILE;
  const tlsOnly = process.argv.includes("--tls-only");
  const url = process.env.DATABASE_ADMIN_URL;
  if (!caFile || !fs.existsSync(caFile)) {
    check(false, "CA file", "set AAF_SSL_CA_FILE to the certificate downloaded from Dashboard > Database settings > SSL Configuration");
    return finish();
  }
  const pem = fs.readFileSync(caFile, "utf8");
  const ca = inspectCaPem(pem, process.env.AAF_SSL_CA_SHA256);
  check(ca.problems.length === 0, "CA file is a single, valid, self-signed, unexpired root CA", ca.problems.join("; "));
  if (ca.fp) check(true, `CA SHA-256 fingerprint (compare with the dashboard)`, prettyFp(ca.fp));
  if (ca.problems.length) return finish();

  let host = process.env.AAF_STAGING_POOLER_HOST;
  if (!tlsOnly) {
    if (!url) {
      check(false, "owner connection", "DATABASE_ADMIN_URL is not set (the owner connection through the session pooler)");
      return finish();
    }
    const tp = checkTarget(url, ref);
    check(tp.length === 0, `target is the session pooler for project ${ref} as its owner`, tp.join("; "));
    if (tp.length) return finish();
    host = new URL(url).hostname;
  }
  if (!host) {
    check(false, "pooler host", "set AAF_STAGING_POOLER_HOST (from the Connect dialog) for --tls-only");
    return finish();
  }
  for (const port of tlsOnly ? [5432, 6543] : [5432]) {
    const r = await probeTls(host, port, pem);
    check(r.verified, `TLS verified on port ${port} against the supplied CA only (host name checked)`, r.error ?? "");
    if (r.verified)
      check(
        r.rootFp === ca.fp,
        `root of the server's certificate chain on port ${port} is the supplied CA`,
        r.rootFp === ca.fp ? "" : "different root presented",
      );
  }
  if (tlsOnly || results.some((r) => !r.ok)) return finish();

  const { default: pg } = await import("pg");
  const clean = new URL(url);
  for (const k of ["sslmode", "sslrootcert", "ssl"]) clean.searchParams.delete(k);
  const client = new pg.Client({ connectionString: clean.toString(), ssl: { rejectUnauthorized: true, ca: pem } });
  try {
    await client.connect();
  } catch (e) {
    check(false, "owner connection opens (TLS verified)", e.code ?? String(e.message).slice(0, 80));
    return finish();
  }
  try {
    const q = async (sql) => (await client.query(sql)).rows;
    const [{ u, db, v }] = await q("select current_user u, current_database() db, current_setting('server_version') v");
    check(u === "postgres" && db === "postgres", "connected as the owner (postgres) to database postgres", `${u}@${db}`);
    check(/^17\./.test(v), "PostgreSQL 17", v);
    if (process.argv.includes("--existing")) {
      if ((await q("select to_regclass('public._migrations') t"))[0].t === null) {
        check(false, "database is provisioned", "no _migrations table: use the initial preflight");
        return finish();
      }
      const allowed = (process.env.AAF_ALLOWED_PENDING ?? "").split(",").filter(Boolean);
      const cmp = compareMigrations(localMigrations(), await q("select name, checksum from _migrations"), allowed);
      check(cmp.problems.length === 0, "applied migrations match the local files and pending ones are allowed", cmp.problems.join("; "));
      check(true, "pending migrations", cmp.pending.join(", ") || "none");
      const app = await q("select rolsuper, rolbypassrls, rolinherit, rolcanlogin from pg_roles where rolname = 'aaf_app'");
      check(
        app.length === 1 && !app[0].rolsuper && !app[0].rolbypassrls && !app[0].rolinherit && app[0].rolcanlogin,
        "aaf_app is a plain NOINHERIT login role",
      );
      const noRls = await q("select tablename from pg_tables where schemaname='public' and tablename not like '\\_%' and not rowsecurity");
      check(noRls.length === 0, "every application table has RLS enabled", noRls.map((r) => r.tablename).join(", "));
      return finish();
    }
    const tabs = await q("select table_name from information_schema.tables where table_schema='public'");
    check(
      tabs.length === 0,
      "no tables in public (empty database)",
      tabs
        .slice(0, 5)
        .map((r) => r.table_name)
        .join(", "),
    );
    const mig = await q("select to_regclass('public._migrations') t");
    check(mig[0].t === null, "no _migrations table yet");
    const roles = await q("select rolname from pg_roles where rolname like 'aaf\\_%'");
    check(roles.length === 0, "no aaf_* roles yet", roles.map((r) => r.rolname).join(", "));
    const [{ n }] = await q("select count(*)::int n from auth.users");
    check(n === 0, "0 auth users (nothing to disturb)", String(n));
    const sup = await q("select rolsuper from pg_roles where rolname = current_user");
    check(sup[0].rolsuper === false, "the owner is not a superuser (as expected on Supabase)");
  } finally {
    await client.end();
  }
  return finish();
}

function finish() {
  for (const r of results) process.stdout.write(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  [${r.detail}]` : ""}\n`);
  const ok = results.length > 0 && results.every((r) => r.ok);
  process.stdout.write(ok ? "\npreflight: OK\n" : "\npreflight: NOT OK (nothing was changed)\n");
  process.exitCode = ok ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolvePath(process.argv[1])) await main();
