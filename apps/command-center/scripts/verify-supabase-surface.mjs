#!/usr/bin/env node
/**
 * Probes a Supabase project (local stack or hosted) for the two facts this app depends on. READ-ONLY: GET requests only.
 *
 *   node scripts/verify-supabase-surface.mjs <project url> <anon/publishable key>
 *
 *   1. the Data API is OFF: /rest/v1/ must not serve (any 2xx is a failure) and neither may the public schema be reachable
 *   2. Auth still answers: /auth/v1/health must be 200 (the app signs users in through it)
 *
 * The anon / publishable key is public by design (it ships to browsers). The service-role key is never needed or accepted here.
 * Exit 0 only if both hold. Importable: `probeSurface(base, key, fetch)` returns the results (used by tests).
 */
export async function probeSurface(base, key, fetchImpl = fetch) {
  const headers = { apikey: key, authorization: `Bearer ${key}` };
  const get = async (path) => {
    try {
      const r = await fetchImpl(new URL(path, base), { headers, redirect: "manual" });
      return { status: r.status };
    } catch (e) {
      return { status: 0, error: e.message };
    }
  };
  const out = [];
  for (const path of ["/rest/v1/", "/rest/v1/workspaces?select=id&limit=1", "/rest/v1/rpc/aaf_ws"]) {
    const r = await get(path);
    // 2xx = the REST layer answered. 404/401/403/5xx/refused = it is not serving the schema.
    out.push({ name: `Data API off: GET ${path.split("?")[0]}`, ok: !(r.status >= 200 && r.status < 300), status: r.status });
  }
  const auth = await get("/auth/v1/health");
  out.push({ name: "Auth answers: GET /auth/v1/health", ok: auth.status === 200, status: auth.status });
  return out;
}

if (process.argv[1]?.endsWith("verify-supabase-surface.mjs")) {
  const [, , base, key] = process.argv;
  if (!base?.startsWith("http") || !key) {
    process.stderr.write("usage: verify-supabase-surface.mjs <project url> <anon key>\n");
    process.exit(2);
  }
  const res = await probeSurface(base, key);
  for (const r of res) process.stdout.write(`${r.ok ? "PASS" : "FAIL"}  ${r.name} (HTTP ${r.status || "no response"})\n`);
  process.exit(res.every((r) => r.ok) ? 0 : 1);
}
