import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// @ts-expect-error plain .mjs script, no declaration file
import { renderRolesSql, scramVerifier } from "../scripts/staging-roles.mjs";
// @ts-expect-error plain .mjs script, no declaration file
import { provisionUsers } from "../scripts/staging-auth-users.mjs";

describe("aaf_app password rotation", () => {
  it("sends PostgreSQL a SCRAM verifier, never the password", () => {
    // RFC 7677 test vector
    const v = scramVerifier("pencil", Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64"), 4096);
    expect(v).toMatch(/^SCRAM-SHA-256\$4096:W22ZaJ0SNY7soEsUEjb6gQ==\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(v).toContain("WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=");
    expect(v).not.toContain("pencil");
  });
});

const ROLES_SQL = readFileSync(resolve(__dirname, "../../../supabase/roles.example.sql"), "utf8");
const REF = "abcdefghijklmnopqrst";
const KEY = "sb_secret_test-only-value";

describe("committed environment templates", () => {
  const problems = (text: string) => {
    const out: string[] = [];
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!m) continue;
      const [, name, value] = m as unknown as [string, string, string];
      const password = value.match(/:\/\/[^:/\s]+:([^@\s]+)@([^:/\s]+)/);
      if (password && !password[1]!.startsWith("<") && !/^(127\.0\.0\.1|localhost)$/.test(password[2]!))
        out.push(`${name}: password in URL`);
      if (/SERVICE_ROLE|SECRET_KEY|ACCESS_TOKEN/.test(name) && value && !value.startsWith("<")) out.push(`${name}: secret value`);
      if (/\beyJ[\w-]{10,}\.|sb_secret_|sbp_[0-9a-f]{10,}/.test(value)) out.push(`${name}: token`);
    }
    return out;
  };

  it("recognises a real-format connection string, key and token", () => {
    expect(problems("DATABASE_ADMIN_URL=postgresql://postgres.ref:abc123@aws-0-us-east-1.pooler.supabase.com:5432/postgres")).toHaveLength(
      1,
    );
    expect(problems("SUPABASE_SERVICE_ROLE_KEY=abc123")).toHaveLength(1);
    expect(problems("ANYTHING=sb_secret_abc123")).toHaveLength(1);
    expect(problems("DATABASE_ADMIN_URL=postgresql://postgres.<ref>:<password>@<host>:5432/postgres")).toEqual([]);
  });

  it.each([".env.example", "apps/command-center/.env.example"])("%s holds placeholders only", (file) => {
    expect(problems(readFileSync(resolve(__dirname, "../../..", file), "utf8"))).toEqual([]);
  });
});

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
    const made = await provisionUsers({ ref: REF, key: KEY, kinds: ["a", "b", "viewer"], fetchImpl: fake, suffix: "x1" });
    expect(Object.keys(made)).toEqual(["a", "b", "viewer"]);
    expect(calls.map((c) => c.url)).toEqual(Array(3).fill(`https://${REF}.supabase.co/auth/v1/admin/users`));
    for (const c of calls) {
      expect(c.init.method).toBe("POST");
      expect(JSON.parse(String(c.init.body))).toMatchObject({ email_confirm: true });
      expect(String(c.init.body)).not.toContain(KEY);
      expect((c.init.headers as Record<string, string>).apikey).toBe(KEY);
      expect((c.init.headers as Record<string, string>).authorization).toBeUndefined();
    }
    expect(made.a.email).toBe("aaf-staging-a-x1@example.com");
    expect(made.a.password.length).toBeGreaterThanOrEqual(24);
  });
  it("refuses without a key, with a bad or production-looking ref, and never leaks the key in an error", async () => {
    await expect(provisionUsers({ ref: REF, key: "", kinds: ["a"] })).rejects.toThrow(/SUPABASE_SECRET_KEY is required/);
    await expect(provisionUsers({ ref: REF, key: "sb_publishable_x", kinds: ["a"] })).rejects.toThrow(/not a secret API key/);
    await expect(provisionUsers({ ref: REF, key: KEY, url: "https://otherprojectrefxxxx.supabase.co", kinds: ["a"] })).rejects.toThrow(
      /not the project/,
    );
    await expect(provisionUsers({ ref: "short", key: "k", kinds: ["a"] })).rejects.toThrow(/20-letter/);
    await expect(provisionUsers({ ref: "prodprodprodprodprod", key: "k", kinds: ["a"] })).rejects.toThrow(/production/);
    const failing = (async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch;
    const e = await provisionUsers({ ref: REF, key: KEY, kinds: ["a"], fetchImpl: failing }).catch((x: unknown) => x as Error);
    expect(String(e.message)).toMatch(/HTTP 401/);
    expect(String(e.message)).not.toContain(KEY);
  });
});
