import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

/** Runs the real scripts/check-env.mts in a child process with a controlled environment (no values are ever printed by it). */
const root = resolve(__dirname, "..");
function check(env: Record<string, string>, target = "preview") {
  const r = spawnSync(process.execPath, [resolve(root, "node_modules/tsx/dist/cli.mjs"), "scripts/check-env.mts", target], {
    cwd: root,
    env: { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "", ...env } as unknown as NodeJS.ProcessEnv,
    encoding: "utf8",
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const good = {
  DATABASE_URL: "postgresql://aaf_app.abcdefghijklmnop:s3cr3t-value@aws-0-eu-west-1.pooler.supabase.com:6543/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklmnop.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  DATABASE_SSL_CA: "-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----",
  AAF_APP_ORIGIN: "https://preview.example.vercel.app",
};

describe("check:env: direct Anthropic API", () => {
  const ai = { ...good, ANTHROPIC_API_KEY: "sk-ant-test-not-real", AAF_AI_MODEL_DRAFT: "claude-haiku-5-5" };
  it("accepts a server-side key with a native, priced model id", () => {
    expect(check(ai).status).toBe(0);
  });
  it.each([
    [
      "a gateway-style model id",
      { AAF_AI_MODEL_DRAFT: "anthropic/claude-haiku-5-5" },
      /AAF_AI_MODEL_DRAFT: .*not a native Anthropic model id/,
    ],
    ["a model with no official price", { AAF_AI_MODEL_DRAFT: "claude-unknown-9" }, /AAF_AI_MODEL_DRAFT: .*no official price/],
    ["an AI Gateway credential", { AI_GATEWAY_API_KEY: "x" }, /AI_GATEWAY_API_KEY: must not be set/],
    ["an Anthropic endpoint override", { ANTHROPIC_BASE_URL: "https://elsewhere.example" }, /ANTHROPIC_BASE_URL: must not be set/],
    [
      "an Anthropic key in a browser variable",
      { NEXT_PUBLIC_ANTHROPIC_API_KEY: "sk-ant-test-not-real" },
      /NEXT_PUBLIC_ANTHROPIC_API_KEY: holds a secret/,
    ],
    ["a key under any browser variable name", { NEXT_PUBLIC_X: "sk-ant-test-not-real" }, /NEXT_PUBLIC_X: holds a secret/],
  ])("refuses %s", (_n, extra, why) => {
    const r = check({ ...ai, ...extra });
    expect(r.status).toBe(1);
    expect(r.out).toMatch(why);
    expect(r.out).not.toContain("sk-ant-test-not-real");
  });
  it("models without a key fail the build", () => {
    expect(check({ ...good, AAF_AI_MODEL_DRAFT: "claude-haiku-5-5" }).out).toMatch(/ANTHROPIC_API_KEY: models configured but no key/);
  });
});

describe("check:env (names only, never values)", () => {
  it("accepts a correct hosted configuration", () => {
    const r = check(good);
    expect(r.out).toMatch(/environment acceptable/);
    expect(r.status).toBe(0);
  });
  it("rejects a local database URL and local/test credentials", () => {
    const local = check({ ...good, DATABASE_URL: "postgresql://aaf_app:pw@127.0.0.1:54322/postgres" });
    expect(local.status).toBe(1);
    expect(local.out).toMatch(/points at a local database/);
    const known = check({
      ...good,
      DATABASE_URL: "postgresql://aaf_app.abcdefghijklmnop:aaf_local_only_password@aws-0-eu-west-1.pooler.supabase.com:6543/postgres",
    });
    expect(known.status).toBe(1);
    expect(known.out).toMatch(/known local\/test credential/);
  });
  it("rejects the local Supabase URL, an owner/service credential, and the owner database role", () => {
    expect(check({ ...good, NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" }).out).toMatch(/points at the local stack/);
    expect(check({ ...good, DATABASE_ADMIN_URL: "x" }).out).toMatch(/DATABASE_ADMIN_URL: must not be set/);
    expect(check({ ...good, SUPABASE_SERVICE_ROLE_KEY: "x" }).out).toMatch(/SUPABASE_SERVICE_ROLE_KEY: must not be set/);
    expect(check({ ...good, SUPABASE_SECRET_KEY: "x" }).out).toMatch(/SUPABASE_SECRET_KEY: must not be set/);
    expect(check({ ...good, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_secret_x" }).out).toMatch(
      /NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: holds a secret/,
    );
    expect(check({ ...good, NEXT_PUBLIC_OTHER: "postgresql://x" }).out).toMatch(/NEXT_PUBLIC_OTHER: holds a secret/);
    expect(check({ ...good, AAF_DEV_PASSWORD: "long-enough-value" }).out).toMatch(/AAF_DEV_PASSWORD: must not be set/);
    expect(
      check({ ...good, DATABASE_URL: good.DATABASE_URL.replace("aaf_app.abcdefghijklmnop", "postgres.abcdefghijklmnop") }).out,
    ).toMatch(/user must be aaf_app/);
  });
  it("a Production build with the staging project fails, even if the variables were scoped wrongly", () => {
    const staging = { ...good, NEXT_PUBLIC_SUPABASE_URL: "https://qyxfzzaeubobzzkrfbug.supabase.co" };
    expect(check(staging, "preview").status).toBe(0);
    const r = check(staging, "production");
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/must not use the staging project/);
  });
  it("requires the transaction pooler port and https origin; never prints a secret value", () => {
    const r = check({ ...good, DATABASE_URL: good.DATABASE_URL.replace(":6543", ":5432"), AAF_APP_ORIGIN: "http://x.example" });
    expect(r.out).toMatch(/transaction pooler/);
    expect(r.out).toMatch(/must be https/);
    expect(r.out).not.toContain("s3cr3t-value");
  });
});
