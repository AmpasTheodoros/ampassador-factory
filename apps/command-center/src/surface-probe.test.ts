import { describe, it, expect } from "vitest";
import { probeSurface } from "../scripts/verify-supabase-surface.mjs";

const fake = (routes: Record<string, number>) =>
  (async (u: URL) => ({ status: routes[new URL(u).pathname] ?? 404 })) as unknown as typeof fetch;

describe("verify-supabase-surface", () => {
  it("passes when REST is gone and Auth answers", async () => {
    const r = await probeSurface("http://x", "k", fake({ "/auth/v1/health": 200 }));
    expect(r.every((x: { ok: boolean }) => x.ok)).toBe(true);
  });
  it("fails when the Data API serves anything", async () => {
    const r = await probeSurface("http://x", "k", fake({ "/auth/v1/health": 200, "/rest/v1/": 200 }));
    expect(r.filter((x: { ok: boolean }) => !x.ok).map((x: { name: string }) => x.name)).toEqual(["Data API off: GET /rest/v1/"]);
  });
  it("fails when Auth does not answer (disabling the gateway would lock everyone out)", async () => {
    const r = await probeSurface("http://x", "k", fake({}));
    expect(r.filter((x: { ok: boolean }) => !x.ok).map((x: { name: string }) => x.name)).toEqual(["Auth answers: GET /auth/v1/health"]);
  });
});
