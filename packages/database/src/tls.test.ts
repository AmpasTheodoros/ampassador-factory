import { describe, it, expect } from "vitest";
import { pgTlsConfig, targetMatchesProject } from "./driver";

describe("pgTlsConfig", () => {
  it("verifies the server on any non-local host and uses the supplied CA", () => {
    const t = pgTlsConfig("postgres://aaf_app.ref:pw@aws-0-eu-west-1.pooler.supabase.com:6543/postgres", { sslCa: "PEM" });
    expect(t.ssl).toEqual({ rejectUnauthorized: true, ca: "PEM" });
  });
  it("still verifies without a CA (never falls back to unverified)", () => {
    expect(pgTlsConfig("postgres://u:p@db.x.supabase.co:5432/postgres", {}).ssl).toEqual({ rejectUnauthorized: true });
  });
  it("removes ssl parameters from the URL: node-postgres lets them override the options (sslmode=require would not verify)", () => {
    const t = pgTlsConfig("postgres://u:p@h.supabase.com:6543/postgres?sslmode=require&sslrootcert=x&application_name=a", { sslCa: "PEM" });
    expect(t.connectionString).not.toMatch(/sslmode|sslrootcert/);
    expect(t.connectionString).toMatch(/application_name=a/);
    expect(t.ssl).toMatchObject({ rejectUnauthorized: true });
  });
  it("local development hosts need no TLS", () => {
    expect(pgTlsConfig("postgres://u:p@127.0.0.1:54322/postgres", {}).ssl).toBeUndefined();
    expect(pgTlsConfig("postgres://u:p@localhost:5432/postgres", {}).ssl).toBeUndefined();
  });

  it("matches the designated project by host (direct) or by user suffix (shared pooler), never by accident", () => {
    expect(targetMatchesProject("postgres://postgres:p@db.abcdefghijklmnop.supabase.co:5432/postgres", "abcdefghijklmnop")).toBe(true);
    expect(
      targetMatchesProject("postgres://postgres.abcdefghijklmnop:p@aws-0-eu-west-1.pooler.supabase.com:5432/postgres", "abcdefghijklmnop"),
    ).toBe(true);
    expect(
      targetMatchesProject("postgres://aaf_app.abcdefghijklmnop:p@aws-0-eu-west-1.pooler.supabase.com:6543/postgres", "abcdefghijklmnop"),
    ).toBe(true);
    // another project on the same pooler host must NOT match
    expect(
      targetMatchesProject("postgres://postgres.zzzzzzzzzzzzzzzz:p@aws-0-eu-west-1.pooler.supabase.com:5432/postgres", "abcdefghijklmnop"),
    ).toBe(false);
    expect(targetMatchesProject("postgres://postgres:p@aws-0-eu-west-1.pooler.supabase.com:5432/postgres", "abcdefghijklmnop")).toBe(false);
    expect(targetMatchesProject("postgres://postgres:p@db.x.supabase.co/postgres", "")).toBe(false);
  });
});
