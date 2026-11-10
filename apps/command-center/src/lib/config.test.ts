import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EnvSchema, isProd, productionProblems, authProviderName, getEnv, relationshipAiAllowed, type Env } from "./config";

const env = (o: Record<string, string | undefined>): Env => EnvSchema.parse({ ...o });
const PROD_OK = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://aaf_app:x@pooler.supabase.com:6543/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
  AAF_APP_ORIGIN: "https://cc.example.com",
};

describe("production configuration guard", () => {
  it("a complete production config has no problems", () => {
    expect(productionProblems(env(PROD_OK))).toEqual([]);
    expect(isProd(env(PROD_OK))).toBe(true);
  });
  it("missing pieces are named (by variable, never value)", () => {
    const p = productionProblems(env({ NODE_ENV: "production" }));
    expect(p.map((x) => x.key).sort()).toEqual([
      "AAF_APP_ORIGIN",
      "DATABASE_URL",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      "NEXT_PUBLIC_SUPABASE_URL",
    ]);
    expect(JSON.stringify(p)).not.toContain("postgres://");
  });
  it("the browser key must be a publishable key, and the CA must be PEM text that works without a filesystem", () => {
    const keys = (o: Record<string, string>) => productionProblems(env({ ...PROD_OK, ...o })).map((x) => x.key);
    expect(keys({ NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "something-else" })).toContain("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
    const pooler = { DATABASE_URL: "postgres://aaf_app.r:x@aws-0-us-east-1.pooler.supabase.com:6543/postgres" };
    expect(keys(pooler)).toContain("DATABASE_SSL_CA");
    expect(keys({ ...pooler, DATABASE_SSL_CA: "/home/me/ca.crt" })).toContain("DATABASE_SSL_CA");
    expect(keys({ ...pooler, DATABASE_SSL_CA: "-----BEGIN CERTIFICATE-----\nA\n-----BEGIN PRIVATE KEY-----" })).toContain(
      "DATABASE_SSL_CA",
    );
    expect(keys({ ...pooler, DATABASE_SSL_CA: "-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----" })).toEqual([]);
    expect(env({ DATABASE_SSL_CA: "a\\nb" }).DATABASE_SSL_CA).toBe("a\nb");
  });
  it("relationship records reach the model only with an explicit yes; synthetic fixtures always may", () => {
    expect(EnvSchema.parse({}).AAF_RELATIONSHIP_AI).toBe("off");
    expect(relationshipAiAllowed({ AAF_RELATIONSHIP_AI: "off" }, false)).toBe(false);
    expect(relationshipAiAllowed({ AAF_RELATIONSHIP_AI: "on" }, false)).toBe(true);
    expect(relationshipAiAllowed({ AAF_RELATIONSHIP_AI: "off" }, true)).toBe(true);
    expect(() => EnvSchema.parse({ AAF_RELATIONSHIP_AI: "yes" })).toThrow();
  });
  it("the follow-up action checks the switch before reading a record for generation", () => {
    const src = readFileSync(join(__dirname, "actions.ts"), "utf8");
    const body = src.slice(
      src.indexOf("export async function generateFollowUpAction"),
      src.indexOf("export async function editFollowUpAction"),
    );
    expect(body.indexOf("relationshipAiAllowed(")).toBeGreaterThan(0);
    expect(body.indexOf("relationshipAiAllowed(")).toBeLessThan(body.indexOf("getRelationshipBrief("));
  });
  it("a Production deployment refuses the staging project; a Preview may use it", () => {
    const staging = { ...PROD_OK, NEXT_PUBLIC_SUPABASE_URL: "https://qyxfzzaeubobzzkrfbug.supabase.co" };
    expect(productionProblems(env({ ...staging, VERCEL_ENV: "production" })).map((x) => x.key)).toEqual(["NEXT_PUBLIC_SUPABASE_URL"]);
    expect(productionProblems(env({ ...staging, VERCEL_ENV: "preview" }))).toEqual([]);
  });
  it("a local model runtime is refused on Vercel", () => {
    const local = { ...PROD_OK, AAF_LLM_BASE_URL: "http://127.0.0.1:11434/v1", AAF_LLM_MODEL: "m", AAF_LLM_LOCATION: "local" };
    expect(productionProblems(env({ ...local, VERCEL_ENV: "preview" })).map((x) => x.key)).toContain("AAF_LLM_LOCATION");
    expect(productionProblems(env(local)).map((x) => x.key)).not.toContain("AAF_LLM_LOCATION");
  });
  it("the development auth provider is forbidden in production", () => {
    expect(productionProblems(env({ ...PROD_OK, AAF_AUTH_PROVIDER: "local" })).map((x) => x.key)).toContain("AAF_AUTH_PROVIDER");
    expect(authProviderName(env({ NODE_ENV: "production", AAF_AUTH_PROVIDER: "local" }))).toBe("none");
  });
  it("without Supabase config: production is closed, development uses the local provider", () => {
    expect(authProviderName(env({ NODE_ENV: "production" }))).toBe("none");
    expect(authProviderName(env({ NODE_ENV: "development" }))).toBe("local");
    expect(authProviderName(env(PROD_OK))).toBe("supabase");
  });
  it("the test-only e2e mode is not production, is reported as a problem, and is refused on Vercel", () => {
    const e = env({ NODE_ENV: "production", AAF_RUNTIME_MODE: "e2e" });
    expect(isProd(e)).toBe(false);
    expect(productionProblems(e).map((x) => x.key)).toContain("AAF_RUNTIME_MODE");
    expect(() => isProd(env({ NODE_ENV: "production", AAF_RUNTIME_MODE: "e2e", VERCEL_ENV: "production" }))).toThrow(/forbidden on Vercel/);
  });
  it("trigger driver requires its secret; invalid values fail by name only", () => {
    expect(productionProblems(env({ ...PROD_OK, AAF_JOB_DRIVER: "trigger" })).map((x) => x.key)).toContain("TRIGGER_SECRET_KEY");
    expect(() =>
      getEnv({ NODE_ENV: "production", DATABASE_POOL_MAX: "9999", AAF_LLM_BASE_URL: "not a url" } as unknown as NodeJS.ProcessEnv),
    ).toThrow(/DATABASE_POOL_MAX, AAF_LLM_BASE_URL/);
  });
});
