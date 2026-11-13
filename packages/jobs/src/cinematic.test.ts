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
  createProject,
  queueRender,
  updateCinematic,
  approveDirection,
  reviseShot,
  requestVideoApproval,
  approvedVideos,
  template,
  probe,
  decodesCleanly,
  ffmpegAvailable,
  chromePath,
  threeAvailable,
  RENDER_JOB,
  LocalMediaStore,
  type ScriptBrief,
} from "@aaf/factory";
import { buildBrainDeps, enqueue, requestCancel, runWorkspace, handlersFor, makeBuildServices, processRenderJob } from "./index";
import { workerCapabilities } from "./render-worker";

/**
 * Cinematic 3D through the real queue, RLS, worker and approvals (PGlite by default; real PostgreSQL with
 * AAF_TEST_BACKEND=realpg). Renders are REAL GPU renders in headless Chrome, never a fake result.
 */
let UA = "11111111-0000-4000-8000-0000000000ca";
let UB = "22222222-0000-4000-8000-0000000000cb";
let h: TestHarness;
let WA: string, WB: string;
let media: string;
const owner = (u: string) => ({ id: u, role: "owner" });
const asUser = <T>(u: string, fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: u }, (q) => fn(new Store(q)));
const asF = <T>(u: string, fn: (f: FactoryStore, s: Store) => Promise<T>) => asUser(u, (s) => fn(new FactoryStore(s.db), s));
const ENV = () => ({ AAF_MEDIA_DIR: media, AAF_OWNER_NAME: "Theo" });
const BRIEF: ScriptBrief = {
  idea: "Requests to done",
  evidence: "Requests arrive every day. A person approves each reply.",
  evidenceSource: "test",
  audience: "operations leads",
  objective: "awareness",
  platform: "instagram_reels",
  language: "en",
  durationSec: 15,
};
const cine = template("cinematic_3d")!;
const runApp = (ws: string) =>
  runWorkspace(h.database, ws, handlersFor(ENV()), {
    workerId: "app",
    backoffBaseMs: 1,
    buildServices: makeBuildServices(h.database, ENV(), { ledger: h.ledgerDatabase }),
  });
const enq = (u: string, ws: string, renderId: string) =>
  asUser(u, (s) =>
    enqueue(s.db, ws, { type: RENDER_JOB, input: { renderId }, idempotencyKey: `render:${renderId}`, createdBy: `user:${u}` }),
  );
const render = (u: string, ws: string, id: string) => asF(u, (f) => f.getRender(ws, id));
const localFile = (key: string) => path.join(media, "private", key);
async function project(u: string, ws: string) {
  return asF(u, async (f) => {
    const { id } = await createScript(f, ws, owner(u), BRIEF, "assemble");
    await lockScript(f, ws, owner(u), id);
    return createProject(f, ws, owner(u), { scriptId: id, templateId: "cinematic_3d", params: cine.defaults, voice: "none" });
  });
}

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

describe("Cinematic 3D: workflow rules (no rendering)", () => {
  it("final needs an approved direction; a look change withdraws it; storyboard edits keep it; other workspaces see nothing", async () => {
    const pid = await project(UA, WA);
    await expect(asF(UA, (f) => queueRender(f, WA, owner(UA), pid, { quality: "final" }))).rejects.toThrow(/Approve the visual direction/);
    // a preview render row records its own quality; a final cannot be approved for publishing until it exists
    const r = await asF(UA, (f) => queueRender(f, WA, owner(UA), pid, { quality: "preview" }));
    const row = (await render(UA, WA, r.id))!;
    expect((row["styleParams"] as { cinematic: { quality: string } }).cinematic.quality).toBe("preview");
    await expect(asF(UA, (f) => queueRender(f, WA, owner(UA), pid, { quality: "stills" }))).rejects.toThrow(/already in progress/); // no duplicate
    // fake-finish it to exercise the gates without a GPU
    await asF(UA, (f) =>
      f.db.query(`update factory_renders set status='succeeded', sha256=repeat('a',64), storage_key='x' where id=$1`, [r.id]),
    );
    await expect(
      asF(UA, (f, s) => requestVideoApproval(buildBrainDeps(s, ENV(), undefined).deps.gateway, f, WA, owner(UA), r.id)),
    ).rejects.toThrow(/Only a final cinematic render/);
    await asF(UA, (f) => approveDirection(f, WA, owner(UA), pid, r.id));
    // storyboard change keeps the direction
    const k1 = await asF(UA, (f) => updateCinematic(f, WA, owner(UA), pid, { shots: [], stillTimes: [2] }));
    expect(k1.lookChanged).toBe(false);
    expect(k1.cinematic.direction?.renderId).toBe(r.id);
    // look change withdraws it, and approving the old preview again is refused (it shows the old look)
    const k2 = await asF(UA, (f) => updateCinematic(f, WA, owner(UA), pid, { lighting: "night_office" }));
    expect(k2).toMatchObject({ lookChanged: true, cinematic: { direction: null } });
    await expect(asF(UA, (f) => approveDirection(f, WA, owner(UA), pid, r.id))).rejects.toThrow(/different lighting/);
    // a request cannot smuggle a direction in through the settings
    const k3 = await asF(UA, (f) =>
      updateCinematic(f, WA, owner(UA), pid, { direction: { renderId: r.id, sha256: "a".repeat(64), by: "x", at: "now" } } as never),
    );
    expect(k3.cinematic.direction).toBeNull();
    // viewers cannot write; another workspace cannot even see the project
    await expect(asF(UA, (f) => updateCinematic(f, WA, { id: UA, role: "viewer" }, pid, { dof: "dreamy" }))).rejects.toThrow(/Viewers/);
    await expect(asF(UB, (f) => updateCinematic(f, WA, owner(UB), pid, { dof: "dreamy" }))).rejects.toThrow();
    expect(await asF(UB, (f) => f.getProject(WB, pid))).toBeUndefined();
  });

  it("the worker advertises three_cinematic only with WebGL", () => {
    expect(workerCapabilities("local", null).renderers).not.toContain("three_cinematic");
    const withGl = workerCapabilities("local", "ANGLE (test)");
    expect(withGl.renderers.includes("three_cinematic")).toBe(ffmpegAvailable() && !!chromePath() && threeAvailable());
  });
});

const canRender = ffmpegAvailable() && !!chromePath() && threeAvailable();
describe.skipIf(!canRender)("Cinematic 3D: real renders through the queue", () => {
  it(
    "preview -> direction -> final -> approve the exact file -> revise one shot -> new version, old approval no longer current",
    { timeout: 900_000 },
    async () => {
      const pid = await project(UA, WA);
      // keep the test quick: final at its minimum sub-frames (the real default is measured in docs/cinematic-3d.md)
      await asF(UA, (f) => updateCinematic(f, WA, owner(UA), pid, { samples: null }));
      const p1 = await asF(UA, (f) => queueRender(f, WA, owner(UA), pid, { quality: "preview" }));
      await enq(UA, WA, p1.id);
      await runApp(WA);
      const pr = (await render(UA, WA, p1.id))!;
      expect(pr).toMatchObject({ status: "succeeded", width: 1080, height: 1920 });
      expect(String(pr["costNote"])).toMatch(/WebGL/);
      await asF(UA, (f) => approveDirection(f, WA, owner(UA), pid, p1.id));

      await asF(UA, (f) => updateCinematic(f, WA, owner(UA), pid, { quality: "final", samples: 8 }));
      const f1 = await asF(UA, (f) => queueRender(f, WA, owner(UA), pid, { quality: "final" }));
      await enq(UA, WA, f1.id);
      await runApp(WA);
      const fr = (await render(UA, WA, f1.id))!;
      expect(fr["status"]).toBe("succeeded");
      const file = localFile(String(fr["storageKey"]));
      const pf = probe(file);
      expect(pf).toMatchObject({ width: 1080, height: 1920, videoCodec: "h264", pixFmt: "yuv420p", audioCodec: "aac" });
      expect(Math.abs(pf.durationSec - Number(fr["durationMs"]) / 1000)).toBeLessThan(0.05);
      expect(decodesCleanly(file)).toBe(true);
      expect(createHash("sha256").update(fs.readFileSync(file)).digest("hex")).toBe(fr["sha256"]);
      const meta = (fr["storyboard"] as { cinematic: { quality: string; samples: number; frames: number } }).cinematic;
      expect(meta).toMatchObject({ quality: "final", samples: 8 });
      expect(meta.frames).toBe(Math.round((Number(fr["durationMs"]) / 1000) * 30));

      // approve the exact final file -> it appears for Publishing
      const a1 = await asF(UA, (f, s) => requestVideoApproval(buildBrainDeps(s, ENV(), undefined).deps.gateway, f, WA, owner(UA), f1.id));
      await asUser(UA, async (s) => {
        const g = buildBrainDeps(s, ENV(), undefined).deps.gateway;
        await g.decide(WA, a1, "approve", owner(UA));
        expect((await g.execute(WA, a1)).ok).toBe(true);
      });
      expect((await asUser(UA, (s) => approvedVideos(s, WA))).map((v) => [v.renderId, v.sha256, v.current])).toEqual([
        [f1.id, fr["sha256"], true],
      ]);

      // revise one shot -> new version, same script, earlier file kept, the approval covers only the earlier file
      const r2 = await asF(UA, (f) => reviseShot(f, WA, owner(UA), pid, "s1", { camera: "top_down" }, "final"));
      await enq(UA, WA, r2.id);
      await runApp(WA);
      const row2 = (await render(UA, WA, r2.id))!;
      expect(row2).toMatchObject({ status: "succeeded", version: 3, scriptId: fr["scriptId"] });
      expect(row2["sha256"]).not.toBe(fr["sha256"]);
      expect(fs.existsSync(file)).toBe(true);
      expect((await asUser(UA, (s) => approvedVideos(s, WA))).map((v) => [v.renderId, v.current])).toEqual([[f1.id, false]]);
    },
  );

  it("cancellation during a long render stops the browser and encoder and records nothing", { timeout: 300_000 }, async () => {
    const pid = await project(UA, WA);
    const r = await asF(UA, (f) => queueRender(f, WA, owner(UA), pid, { quality: "preview" }));
    const job = await enq(UA, WA, r.id);
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-scratch-"));
    let beats = 0;
    const out = await processRenderJob(h.database, WA, "w-cancel", new LocalMediaStore(media, "http://127.0.0.1:9/x"), scratch, {
      // the second heartbeat is inside the frame loop: ask to cancel there
      presence: async (s) => {
        if (++beats === 4) await requestCancel(s.db, WA, job.jobId, `user:${UA}`);
      },
    });
    expect(out).toBe("cancelled");
    expect((await render(UA, WA, r.id))!["status"]).toBe("canceled");
    expect(fs.existsSync(path.join(media, "private", WA))).toBe(false); // nothing uploaded
    fs.rmSync(scratch, { recursive: true, force: true });
  });
});
