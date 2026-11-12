import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { Store, openTestHarness, testUsers, type TestHarness } from "@aaf/database";
import {
  FactoryStore,
  createScript,
  lockScript,
  editScript,
  createProject,
  queueRender,
  reviseScene,
  requestVideoApproval,
  approvedVideos,
  executeRender,
  mediaPath,
  template,
  probe,
  decodesCleanly,
  ffmpegAvailable,
  voices,
  RENDER_JOB,
  LocalMediaStore,
  type ScriptBrief,
} from "@aaf/factory";
import {
  buildBrainDeps,
  enqueue,
  getJob,
  requestCancel,
  runWorkspace,
  brainHandlers,
  handlersFor,
  processRenderJob,
  makeBuildServices,
} from "./index";

/**
 * Content Factory through the real queue, RLS and approvals (PGlite by default; real PostgreSQL with
 * AAF_TEST_BACKEND=realpg). Renders are REAL ffmpeg renders, never a fake result.
 */
let UA = "11111111-0000-4000-8000-0000000000fa";
let UB = "22222222-0000-4000-8000-0000000000fb";
let h: TestHarness;
let WA: string, WB: string;
let media: string;
const owner = (u: string) => ({ id: u, role: "owner" });
const asUser = <T>(u: string, fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: u }, (q) => fn(new Store(q)));
const asF = <T>(u: string, fn: (f: FactoryStore, s: Store) => Promise<T>) => asUser(u, (s) => fn(new FactoryStore(s.db), s));
const ENV = () => ({ AAF_MEDIA_DIR: media, AAF_OWNER_NAME: "Theo" });
const BRIEF: ScriptBrief = {
  idea: "Our AI never drafts from a record that does not exist",
  evidence:
    "I built a check that discards AI follow-ups citing a record that does not exist. In the first week it discarded 3 drafts. The owner approves only drafts with real sources.",
  evidenceSource: "Company OS R2.1",
  audience: "founders",
  objective: "credibility",
  platform: "instagram_reels",
  language: "en",
  durationSec: 20,
};
const voice = voices().some((v) => v.id === "local_windows" && v.available) ? ("local_windows" as const) : ("none" as const);
const basic = template("basic_motion")!;

async function lockedScript(u: string, ws: string) {
  return asF(u, async (f) => {
    const { id } = await createScript(f, ws, owner(u), BRIEF, "assemble");
    await lockScript(f, ws, owner(u), id);
    return id;
  });
}
async function queued(u: string, ws: string) {
  const scriptId = await lockedScript(u, ws);
  return asF(u, async (f, s) => {
    const projectId = await createProject(f, ws, owner(u), { scriptId, templateId: "basic_motion", params: basic.defaults, voice });
    const r = await queueRender(f, ws, owner(u), projectId);
    const job = await enqueue(s.db, ws, {
      type: RENDER_JOB,
      input: { renderId: r.id },
      idempotencyKey: `render:${r.id}`,
      createdBy: `user:${u}`,
    });
    await f.setRenderJob(ws, r.id, job.jobId);
    return { projectId, renderId: r.id, jobId: job.jobId };
  });
}
const runApp = async (ws: string) => {
  const s = await runWorkspace(h.database, ws, handlersFor(ENV()), {
    workerId: "app",
    backoffBaseMs: 1,
    buildServices: makeBuildServices(h.database, ENV(), { ledger: h.ledgerDatabase }),
  });
  return s;
};
const render = (u: string, ws: string, id: string) => asF(u, (f) => f.getRender(ws, id));
const local = () => new LocalMediaStore(media, "http://127.0.0.1:9/api/public-media");
const localFile = (key: string) => path.join(media, "private", key);

beforeEach(async () => {
  ({ UA, UB } = testUsers({ UA, UB }));
  h = await openTestHarness();
  WA = await asUser(UA, (s) => s.provisionWorkspace("A"));
  WB = await asUser(UB, (s) => s.provisionWorkspace("B"));
  media = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-media-"));
});
afterEach(async () => {
  await h.close();
  fs.rmSync(media, { recursive: true, force: true });
});

describe("scripts: versions, lock, immutability", () => {
  it("a locked script cannot change, not even by direct SQL; editing it makes a new version", async () => {
    const id = await lockedScript(UA, WA);
    await expect(asUser(UA, (s) => s.db.query(`update factory_scripts set title='x' where id=$1`, [id]))).rejects.toThrow(
      /locked script cannot be changed/,
    );
    const v2 = await asF(UA, (f) => editScript(f, WA, owner(UA), id, { hook: { voice: "A different hook line here." } }));
    expect(v2).not.toBe(id);
    const rows = await asF(UA, async (f) => [await f.getScript(WA, id), await f.getScript(WA, v2)]);
    expect(rows.map((r) => [r!["version"], r!["status"]])).toEqual([
      [1, "locked"],
      [2, "draft"],
    ]);
  });
  it("a viewer cannot write; a project needs a locked script and a renderable style", async () => {
    await expect(asF(UA, (f) => createScript(f, WA, { id: UA, role: "viewer" }, BRIEF, "assemble"))).rejects.toThrow(/Viewers/);
    const draft = await asF(UA, (f) => createScript(f, WA, owner(UA), BRIEF, "assemble"));
    await expect(
      asF(UA, (f) => createProject(f, WA, owner(UA), { scriptId: draft.id, templateId: "basic_motion", params: basic.defaults, voice })),
    ).rejects.toThrow(/Lock the script/);
    const id = await lockedScript(UA, WA);
    await expect(
      asF(UA, (f) => createProject(f, WA, owner(UA), { scriptId: id, templateId: "presenter", params: basic.defaults, voice })),
    ).rejects.toThrow(/cannot render yet/);
  });
});

describe("render queue: registration, claiming, cancellation, recovery", () => {
  it("a worker without the render handler never claims (or dead-letters) a render job; the render worker does", async () => {
    const q = await queued(UA, WA);
    const sum = await runWorkspace(h.database, WA, brainHandlers, { workerId: "web", backoffBaseMs: 1 });
    expect(sum.ran).toBe(0);
    expect((await asUser(UA, (s) => getJob(s.db, WA, q.jobId)))!.status).toBe("queued");
    expect((await render(UA, WA, q.renderId))!["status"]).toBe("queued");
    if (!ffmpegAvailable()) return;
    const w = await processRenderJob(h.database, WA, "render-test", local(), media);
    expect(w).toBe("done");
    expect((await render(UA, WA, q.renderId))!["status"]).toBe("succeeded");
  });
  it("a cancelled render job does not render", async () => {
    const q = await queued(UA, WA);
    await asUser(UA, (s) => requestCancel(s.db, WA, q.jobId, `user:${UA}`));
    await runApp(WA);
    expect((await asUser(UA, (s) => getJob(s.db, WA, q.jobId)))!.status).toBe("cancelled");
    expect((await render(UA, WA, q.renderId))!["status"]).toBe("queued");
    expect(fs.existsSync(path.join(media, WA))).toBe(false);
  });
  it("a render whose worker died mid-render can be claimed again after the stale timeout; a fresh one cannot", async () => {
    const q = await queued(UA, WA);
    await asF(UA, (f) => f.db.query(`update factory_renders set status='running', started_at=now() where id=$1`, [q.renderId]));
    expect(await asF(UA, (f) => f.claimRender(WA, q.renderId))).toBe(false);
    await asF(UA, (f) => f.db.query(`update factory_renders set started_at=now() - interval '1 hour' where id=$1`, [q.renderId]));
    expect(await asF(UA, (f) => f.claimRender(WA, q.renderId))).toBe(true);
  });
});

describe("tenancy", () => {
  it("another workspace can neither read, render nor approve A's script, project, render or video", async () => {
    const q = await queued(UA, WA);
    expect(await asF(UB, (f) => f.listScripts(WA))).toEqual([]);
    expect(await asF(UB, (f) => f.getRender(WA, q.renderId))).toBeUndefined();
    await expect(asF(UB, (f) => queueRender(f, WA, owner(UB), q.projectId))).rejects.toThrow(/not found/);
    // a job in B's workspace naming A's render finds nothing (service role is pinned to B)
    const out = await h.database.run({ kind: "service", workspaceId: WB, reason: "t" }, (qq) =>
      executeRender(new FactoryStore(qq), WB, q.renderId, { media: local(), scratch: media }).catch((e) => ({
        error: (e as Error).message,
      })),
    );
    expect(out).toMatchObject({ error: expect.stringMatching(/not found/) });
    expect(await asUser(UB, (s) => approvedVideos(s, WA))).toEqual([]);
    expect(() => mediaPath(media, "../outside")).toThrow(/Invalid media key/);
  });
});

describe.skipIf(!ffmpegAvailable())("real render -> revise -> approval of the exact file", () => {
  it("renders a real MP4, revises one scene, and approves only the current file by its sha-256", async () => {
    const q = await queued(UA, WA);
    await runApp(WA);
    const r1 = (await render(UA, WA, q.renderId))!;
    expect(r1).toMatchObject({ status: "succeeded", width: 1080, height: 1920 });
    expect(Number(r1["costEur"])).toBe(0); // local render: recorded as 0, with the reason
    expect(String(r1["costNote"])).toMatch(/no provider charge/);
    const file1 = localFile(String(r1["storageKey"]));
    expect(probe(file1)).toMatchObject({ width: 1080, height: 1920, videoCodec: "h264", audioCodec: "aac" });
    expect(decodesCleanly(file1)).toBe(true);
    expect(createHash("sha256").update(fs.readFileSync(file1)).digest("hex")).toBe(r1["sha256"]);

    // approval of render 1
    const a1 = await asF(UA, (f, s) =>
      requestVideoApproval(buildBrainDeps(s, ENV(), undefined).deps.gateway, f, WA, owner(UA), q.renderId),
    );
    await asUser(UA, async (s) => {
      const g = buildBrainDeps(s, ENV(), undefined).deps.gateway;
      await g.decide(WA, a1, "approve", owner(UA));
      expect((await g.execute(WA, a1)).ok).toBe(true);
    });
    expect((await asUser(UA, (s) => approvedVideos(s, WA))).map((v) => [v.renderId, v.current])).toEqual([[q.renderId, true]]);

    // revise one scene -> new script version + new render; the old approval no longer covers the current video
    const r2 = await asF(UA, async (f, s) => {
      const r = await reviseScene(f, WA, owner(UA), q.projectId, "s2", { onScreen: "3 invented drafts caught" });
      await enqueue(s.db, WA, { type: RENDER_JOB, input: { renderId: r.id }, idempotencyKey: `render:${r.id}`, createdBy: `user:${UA}` });
      return r;
    });
    await runApp(WA);
    const row2 = (await render(UA, WA, r2.id))!;
    expect(row2["status"]).toBe("succeeded");
    expect(row2["sha256"]).not.toBe(r1["sha256"]);
    expect(row2["version"]).toBe(2);
    expect(fs.existsSync(file1)).toBe(true); // earlier version kept
    expect((await asUser(UA, (s) => approvedVideos(s, WA))).map((v) => [v.renderId, v.current])).toEqual([[q.renderId, false]]);

    // the approval payload is pinned to the file: if the stored render changed, execution refuses
    const a2 = await asF(UA, (f, s) => requestVideoApproval(buildBrainDeps(s, ENV(), undefined).deps.gateway, f, WA, owner(UA), r2.id));
    await asF(UA, (f) => f.db.query(`update factory_renders set sha256=repeat('0',64) where id=$1`, [r2.id]));
    const res = await asUser(UA, async (s) => {
      const g = buildBrainDeps(s, ENV(), undefined).deps.gateway;
      await g.decide(WA, a2, "approve", owner(UA));
      return g.execute(WA, a2);
    });
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/no longer matches/) });
    void voice;
  });
});
