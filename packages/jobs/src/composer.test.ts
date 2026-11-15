import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store, openTestHarness, testUsers, type TestHarness } from "@aaf/database";
import {
  FactoryStore,
  createScript,
  lockScript,
  createProject,
  queueRender,
  storyboardState,
  saveStoryboard,
  approveStoryboard,
  setElevenVoice,
  approveVoiceBudget,
  template,
  probe,
  decodesCleanly,
  ffmpegAvailable,
  chromePath,
  RENDER_JOB,
  StyleParams,
  type ScriptBrief,
} from "@aaf/factory";
import { enqueue, runWorkspace, handlersFor, makeBuildServices } from "./index";
import { workerCapabilities } from "./render-worker";

/** Visual Composer through the real database (RLS), queue and in-process render runner. Real Chrome + ffmpeg render. */
let UA = "11111111-0000-4000-8000-0000000000da";
let UB = "22222222-0000-4000-8000-0000000000db";
let h: TestHarness;
let WA: string;
let media: string;
const owner = (u: string) => ({ id: u, role: "owner" });
const asUser = <T>(u: string, fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: u }, (q) => fn(new Store(q)));
const asF = <T>(u: string, fn: (f: FactoryStore, s: Store) => Promise<T>) => asUser(u, (s) => fn(new FactoryStore(s.db), s));
const ENV = () => ({ AAF_MEDIA_DIR: media, AAF_OWNER_NAME: "Theo" });
const BRIEF: ScriptBrief = {
  idea: "Every test passed",
  evidence: "Our importer dropped 12 of 21 lines on its first real run. Every automated test had passed. It was fixed the same day.",
  evidenceSource: "test",
  audience: "operations leads",
  objective: "awareness",
  platform: "linkedin",
  language: "en",
  durationSec: 15,
};
const comp = template("visual_composer")!;
async function project(u: string, ws: string) {
  return asF(u, async (f) => {
    const { id } = await createScript(f, ws, owner(u), BRIEF, "assemble");
    await lockScript(f, ws, owner(u), id);
    return createProject(f, ws, owner(u), { scriptId: id, templateId: "visual_composer", params: comp.defaults, voice: "none" });
  });
}

beforeEach(async () => {
  ({ UA, UB } = testUsers({ UA, UB }));
  h = await openTestHarness();
  WA = await asUser(UA, (s) => s.provisionWorkspace("A"));
  await asUser(UB, (s) => s.provisionWorkspace("B")); // a second workspace, to prove isolation
  media = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-media-"));
});
afterEach(async () => {
  await h.close();
  fs.rmSync(media, { recursive: true, force: true });
});

describe("Visual Composer: storyboard and voice rules", () => {
  it("a new project gets a proposed, unapproved storyboard; final waits for approval; edits clear it; other workspaces see nothing", async () => {
    const pid = await project(UA, WA);
    const st = await asF(UA, (f) => storyboardState(f, WA, pid));
    expect(st.composer.origin).toBe("proposed");
    expect(st.composer.approvedAt).toBeNull();
    expect(st.composer.scenes.map((s) => s.beat)).toEqual(["hook", ...st.script.scenes.map((s) => s.id), "cta"]);
    await expect(asF(UA, (f) => queueRender(f, WA, owner(UA), pid))).rejects.toThrow(/Approve the storyboard/);

    await asF(UA, (f) => approveStoryboard(f, WA, owner(UA), pid));
    expect((await asF(UA, (f) => storyboardState(f, WA, pid))).composer.approvedAt).not.toBeNull();
    // an edit (a number that is not in the evidence) clears the approval, and approving it again is refused
    const edited = { ...st.composer, scenes: st.composer.scenes.map((s, i) => (i === 1 ? { ...s, message: "99 lines lost" } : s)) };
    const gates = await asF(UA, (f) => saveStoryboard(f, WA, owner(UA), pid, edited));
    expect(gates.some((g) => g.level === "block" && /99/.test(g.message))).toBe(true);
    expect((await asF(UA, (f) => storyboardState(f, WA, pid))).composer.approvedAt).toBeNull();
    await expect(asF(UA, (f) => approveStoryboard(f, WA, owner(UA), pid))).rejects.toThrow(/Fix before approving/);
    await expect(asF(UB, (f) => storyboardState(f, WA, pid))).rejects.toThrow(/not found/i);
  });

  it("ElevenLabs needs a chosen voice, consent for a clone, and an explicit character budget that the next render consumes", async () => {
    const pid = await project(UA, WA);
    await expect(asF(UA, (f) => approveVoiceBudget(f, WA, owner(UA), pid, 300))).rejects.toThrow(/Choose an ElevenLabs voice/);
    await expect(asF(UA, (f) => setElevenVoice(f, WA, owner(UA), pid, { voiceId: "20zUtLxCwVzsFDWub4sB", kind: "cloned" }))).rejects.toThrow(/consent/);
    await asF(UA, (f) => setElevenVoice(f, WA, owner(UA), pid, { voiceId: "cjVigY5qzO86Huf0OWal", voiceName: "Eric" }));
    await asF(UA, (f) => approveVoiceBudget(f, WA, owner(UA), pid, 300));
    await asF(UA, (f) => approveStoryboard(f, WA, owner(UA), pid));
    const r = await asF(UA, (f) => queueRender(f, WA, owner(UA), pid));
    const row = (await asF(UA, (f) => f.getRender(WA, r.id)))!;
    expect(String(row["voice"])).toBe("elevenlabs");
    expect(StyleParams.parse(row["styleParams"]).voiceApproval?.chars).toBe(300); // travels with this render
    const p = (await asF(UA, (f) => f.getProject(WA, pid)))!;
    expect(StyleParams.parse(p["styleParams"]).voiceApproval ?? null).toBeNull(); // and is consumed
  });

  it("SaaS Demo projects use the same Voice Studio: voice, budget, and the budget is consumed by the render", async () => {
    const saas = template("saas_demo")!;
    const pid = await asF(UA, async (f) => {
      const { id } = await createScript(f, WA, owner(UA), BRIEF, "assemble");
      await lockScript(f, WA, owner(UA), id);
      const params = { ...saas.defaults, demo: { zoom: 1.5, transition: "push" as const, cursor: true, subtitles: "karaoke" as const, music: "none" as const, musicDb: -22, screens: [{ key: "s.png", width: 1600, height: 1000, focus: null, callout: null }] } };
      return createProject(f, WA, owner(UA), { scriptId: id, templateId: "saas_demo", params, voice: "elevenlabs" });
    });
    await asF(UA, (f) => setElevenVoice(f, WA, owner(UA), pid, { voiceId: "cjVigY5qzO86Huf0OWal", voiceName: "Eric" }));
    await asF(UA, (f) => approveVoiceBudget(f, WA, owner(UA), pid, 120));
    const r = await asF(UA, (f) => queueRender(f, WA, owner(UA), pid));
    expect(StyleParams.parse((await asF(UA, (f) => f.getRender(WA, r.id)))!["styleParams"]).voiceApproval?.chars).toBe(120);
    expect(StyleParams.parse((await asF(UA, (f) => f.getProject(WA, pid)))!["styleParams"]).voiceApproval ?? null).toBeNull();
    // a storyboard action is still refused on a SaaS Demo project
    await expect(asF(UA, (f) => approveStoryboard(f, WA, owner(UA), pid))).rejects.toThrow(/Visual Composer/);
  });

  it("the render worker advertises the composer renderer only with Chrome and ffmpeg", () => {
    const c = workerCapabilities("supabase");
    expect(c.renderers.includes("chrome_composer")).toBe(c.ffmpeg && c.chrome);
  });
});

describe.skipIf(!ffmpegAvailable() || !chromePath())("Visual Composer: real render through the queue", () => {
  it("renders a preview, then the approved final: 1080x1920 H.264/AAC that decodes end to end", async () => {
    const pid = await project(UA, WA);
    const run = () =>
      runWorkspace(h.database, WA, handlersFor(ENV()), { workerId: "app", backoffBaseMs: 1, buildServices: makeBuildServices(h.database, ENV(), { ledger: h.ledgerDatabase }) });
    const enq = (renderId: string) =>
      asUser(UA, (s) => enqueue(s.db, WA, { type: RENDER_JOB, input: { renderId }, idempotencyKey: `render:${renderId}`, createdBy: `user:${UA}` }));
    const pr = await asF(UA, (f) => queueRender(f, WA, owner(UA), pid, { preview: true }));
    await enq(pr.id);
    await run();
    let row = (await asF(UA, (f) => f.getRender(WA, pr.id)))!;
    expect(row["status"]).toBe("succeeded");
    await asF(UA, (f) => approveStoryboard(f, WA, owner(UA), pid));
    const fr = await asF(UA, (f) => queueRender(f, WA, owner(UA), pid));
    await enq(fr.id);
    await run();
    row = (await asF(UA, (f) => f.getRender(WA, fr.id)))!;
    expect(row["status"]).toBe("succeeded");
    const file = path.join(media, "private", String(row["storageKey"]));
    const p = probe(file);
    expect([p.width, p.height, p.videoCodec, p.audioCodec]).toEqual([1080, 1920, "h264", "aac"]);
    expect(decodesCleanly(file)).toBe(true);
  }, 240_000);
});
