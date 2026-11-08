#!/usr/bin/env node
/**
 * Creates TEST users on the STAGING project through the Supabase Auth Admin API (never direct SQL). Needs the project's service-role
 * key in the environment of THIS command only; it is sent to the project's own Auth endpoint and never printed, logged or stored.
 * Generated credentials are written to --out (JSON) and never printed. The service-role key must never be set in the app's env.
 *
 *   SUPABASE_SERVICE_ROLE_KEY=... AAF_STAGING_REF=<ref> node scripts/staging-auth-users.mjs --out <file> [--viewer]
 */
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve as resolvePath } from "node:path";

export async function provisionUsers({ ref, key, kinds, fetchImpl = fetch, suffix = randomBytes(4).toString("hex") }) {
  if (!/^[a-z]{20}$/.test(ref)) throw new Error("AAF_STAGING_REF must be a 20-letter project ref");
  if (/prod/i.test(ref)) throw new Error("refusing: looks like production");
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required (in the environment of this command only)");
  const base = `https://${ref}.supabase.co`;
  const made = {};
  for (const kind of kinds) {
    const email = `aaf-staging-${kind}-${suffix}@example.com`;
    const password = randomBytes(18).toString("hex");
    const res = await fetchImpl(`${base}/auth/v1/admin/users`, {
      method: "POST",
      headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { purpose: "aaf staging test user" } }),
    });
    if (!res.ok) throw new Error(`Auth Admin refused to create the ${kind} user (HTTP ${res.status})`);
    const body = await res.json();
    made[kind] = { email, password, id: body.id };
  }
  return made;
}

async function main() {
  const out = process.argv[process.argv.indexOf("--out") + 1];
  if (!process.argv.includes("--out") || !out || out.startsWith("--"))
    throw new Error("--out <file> is required (credentials are never printed)");
  const kinds = process.argv.includes("--viewer") ? ["a", "b", "viewer"] : ["a", "b"];
  const made = await provisionUsers({ ref: process.env.AAF_STAGING_REF ?? "", key: process.env.SUPABASE_SERVICE_ROLE_KEY, kinds });
  fs.writeFileSync(out, JSON.stringify(made, null, 2), { mode: 0o600 });
  process.stdout.write(
    `created ${Object.keys(made).length} confirmed test users via Auth Admin; credentials written to the file you named (not printed).\n`,
  );
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolvePath(process.argv[1]))
  await main().catch((e) => ((process.exitCode = 1), process.stderr.write(`${e.message}\n`)));
