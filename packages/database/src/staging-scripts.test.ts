import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// @ts-expect-error plain .mjs script, no declaration file
import { renderRolesSql } from "../scripts/staging-roles.mjs";
// @ts-expect-error plain .mjs script, no declaration file
import { provisionUsers } from "../scripts/staging-auth-users.mjs";

const ROLES_SQL = readFileSync(resolve(__dirname, "../../../supabase/roles.example.sql"), "utf8");
const REF = "abcdefghijklmnopqrst";

describe("staging-roles", () => {
  it("renders roles.example.sql with a quoted password and no leftover placeholder", () => {
    const sql = renderRolesSql(ROLES_SQL, "p'w");
    expect(sql).not.toContain(":app_password");
    expect(sql).toContain("password 'p''w'");
    expect(sql).toMatch(/noinherit/i);
  });
});

describe("staging-auth-users (Auth Admin API, never SQL)", () => {
  it("posts confirmed users to the project's own Auth Admin endpoint with the key only in headers", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ id: `id-${calls.length}` }) };
    }) as unknown as typeof fetch;
    const made = await provisionUsers({ ref: REF, key: "SECRET-KEY", kinds: ["a", "b", "viewer"], fetchImpl: fake, suffix: "x1" });
    expect(Object.keys(made)).toEqual(["a", "b", "viewer"]);
    expect(calls.map((c) => c.url)).toEqual(Array(3).fill(`https://${REF}.supabase.co/auth/v1/admin/users`));
    for (const c of calls) {
      expect(c.init.method).toBe("POST");
      expect(JSON.parse(String(c.init.body))).toMatchObject({ email_confirm: true });
      expect(String(c.init.body)).not.toContain("SECRET-KEY");
      expect((c.init.headers as Record<string, string>).apikey).toBe("SECRET-KEY");
    }
    expect(made.a.email).toBe("aaf-staging-a-x1@example.com");
    expect(made.a.password.length).toBeGreaterThanOrEqual(24);
  });
  it("refuses without a key, with a bad or production-looking ref, and never leaks the key in an error", async () => {
    await expect(provisionUsers({ ref: REF, key: "", kinds: ["a"] })).rejects.toThrow(/SERVICE_ROLE_KEY is required/);
    await expect(provisionUsers({ ref: "short", key: "k", kinds: ["a"] })).rejects.toThrow(/20-letter/);
    await expect(provisionUsers({ ref: "prodprodprodprodprod", key: "k", kinds: ["a"] })).rejects.toThrow(/production/);
    const failing = (async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch;
    const e = await provisionUsers({ ref: REF, key: "SECRET-KEY", kinds: ["a"], fetchImpl: failing }).catch((x: unknown) => x as Error);
    expect(String(e.message)).toMatch(/HTTP 401/);
    expect(String(e.message)).not.toContain("SECRET-KEY");
  });
});
