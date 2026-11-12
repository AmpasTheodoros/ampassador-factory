import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Store, openTestHarness, testUsers, type TestHarness } from "@aaf/database";
import { RENDER_JOB } from "@aaf/factory";
import { enqueue, renderHealth, writeWorkerPresence, ONLINE_WINDOW_MS, workerCapabilities, type WorkerCapabilities } from "./index";

/**
 * Render readiness shown in the Studio. The page must say "unavailable" when no worker is running, and must not be
 * fooled by an old presence row; workers write presence only for their own workspace; members can read, not write.
 */
let UA = "11111111-0000-4000-8000-0000000000fa";
let UB = "22222222-0000-4000-8000-0000000000fb";
let h: TestHarness;
let WA: string, WB: string;
const NOW = new Date("2026-11-12T12:00:00Z");
const caps: WorkerCapabilities = { ffmpeg: true, chrome: true, voices: ["en"], renderers: ["chrome_motion", "ffmpeg_motion"], storage: "supabase", version: "t" };
const asUser = <T>(u: string, fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: u }, (q) => fn(new Store(q)));
const svc = <T>(ws: string, fn: (q: Store["db"]) => Promise<T>) => h.database.run({ kind: "service", workspaceId: ws, reason: "t" }, fn);
const health = (u = UA, ws = WA, now = NOW) => asUser(u, (s) => renderHealth(s.db, ws, { mode: "worker", now }));
const seen = (ws: string, id: string, at: Date, state: "idle" | "rendering" | "stopping" = "idle") =>
  svc(ws, (q) => writeWorkerPresence(q, ws, { workerId: id, state, capabilities: caps, startedAt: new Date(at.getTime() - 60_000), now: at }));

beforeEach(async () => {
  ({ UA, UB } = testUsers({ UA, UB }));
  h = await openTestHarness();
  WA = await asUser(UA, (s) => s.provisionWorkspace("A"));
  WB = await asUser(UB, (s) => s.provisionWorkspace("B"));
});
afterEach(async () => h.close());

describe("render worker health", () => {
  it("no worker ever connected: rendering is unavailable, and queued videos are counted with their wait", async () => {
    await asUser(UA, (s) => enqueue(s.db, WA, { type: RENDER_JOB, input: { renderId: "x" }, idempotencyKey: "r1", createdBy: "t" }));
    const r = await health(UA, WA, new Date(Date.now() + 120_000));
    expect(r.readiness).toBe("offline");
    expect(r.message).toMatch(/^Rendering is unavailable: no render worker is online \(none has ever connected\)/);
    expect(r.queued).toBe(1);
    expect(r.oldestQueuedSec).toBeGreaterThan(100);
    expect(r.renderers).toEqual([]);
  });

  it("a fresh presence row means ready (with what it can render); an old one is NOT trusted", async () => {
    await seen(WA, "render-1", NOW);
    const ok = await health();
    expect(ok.readiness).toBe("ready");
    expect(ok.renderers).toEqual(["chrome_motion", "ffmpeg_motion"]);
    const late = await health(UA, WA, new Date(NOW.getTime() + ONLINE_WINDOW_MS + 1000));
    expect(late.readiness).toBe("offline");
    expect(late.message).toMatch(/last seen 46 s ago/);
    expect(late.renderers).toEqual([]);
  });

  it("busy while rendering; stopping counts as offline", async () => {
    await seen(WA, "render-1", NOW, "rendering");
    expect((await health()).readiness).toBe("busy");
    await seen(WA, "render-1", NOW, "stopping");
    expect((await health()).readiness).toBe("offline");
  });

  it("tenancy: a worker is visible only in its own workspace and cannot write presence for another", async () => {
    await seen(WB, "render-b", NOW);
    expect((await health()).readiness).toBe("offline");
    expect((await health(UB, WB)).readiness).toBe("ready");
    await expect(
      svc(WA, (q) => writeWorkerPresence(q, WB, { workerId: "evil", state: "idle", capabilities: caps, startedAt: NOW, now: NOW })),
    ).rejects.toThrow();
  });

  it("members can read presence but never write it", async () => {
    await expect(
      asUser(UA, (s) => writeWorkerPresence(s.db, WA, { workerId: "fake", state: "idle", capabilities: caps, startedAt: NOW, now: NOW })),
    ).rejects.toThrow(/permission denied/);
    expect((await health()).readiness).toBe("offline");
  });

  it("in_process mode reports local rendering", async () => {
    const r = await asUser(UA, (s) => renderHealth(s.db, WA, { mode: "in_process", now: NOW }));
    expect(r).toMatchObject({ readiness: "local", workers: [] });
  });

  it("a worker advertises chrome_motion only when it has both ffmpeg and a browser", () => {
    const c = workerCapabilities("local");
    expect(c.renderers.includes("chrome_motion")).toBe(c.ffmpeg && c.chrome);
    expect(c.renderers.includes("ffmpeg_motion")).toBe(c.ffmpeg);
  });
});
