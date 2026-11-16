import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { Store, openTestHarness, testUsers, type TestHarness } from "@aaf/database";
import {
  FactoryStore,
  createScript,
  lockScript,
  createProject,
  queueRender,
  reviseScene,
  requestVideoApproval,
  template,
  ffmpegAvailable,
  voices,
  RENDER_JOB,
  SupabaseMediaStore,
  startFakeStorage,
  listAssets,
  type FakeStorage,
  type ScriptBrief,
} from "@aaf/factory";
import { MockPublisher, native } from "@aaf/integrations";
import {
  buildBrainDeps,
  enqueue,
  getJob,
  requestCancel,
  runWorkspace,
  brainHandlers,
  makeBuildServices,
  processRenderJob,
  recordChannels,
  assignChannelBrand,
  runNativePublication,
  processNativeJob,
  requestVideoScheduling,
  syncPublications,
  cleanupPublicationAssets,
  revokePublicationAsset,
} from "./index";
import { renewLease } from "./queue";

/**
 * Durable media through the dedicated render worker, and video publishing from the approved file only. Real PostgreSQL
 * with AAF_TEST_BACKEND=realpg; REAL ffmpeg renders; Supabase Storage replaced by a REST double (startFakeStorage) that
 * enforces the same rules (private bucket needs the key, public bucket does not, no overwrite without upsert).
 */
let UA = "11111111-0000-4000-8000-0000000000ea";
let UB = "22222222-0000-4000-8000-0000000000eb";
let h: TestHarness;
let WA: string, WB: string;
let scratch: string;
let st: FakeStorage;
const SECRET = "test-storage-secret";
const PRIV = "factory-media";
const PUB = "factory-publication-assets";
const NOW = Date.parse("2026-11-12T10:00:00Z");
const owner = (u: string) => ({ id: u, role: "owner" });
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const asUser = <T>(u: string, fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: u }, (q) => fn(new Store(q)));
const asF = <T>(u: string, fn: (f: FactoryStore, s: Store) => Promise<T>) => asUser(u, (s) => fn(new FactoryStore(s.db), s));
const svc = <T>(ws: string, fn: (q: Store["db"]) => Promise<T>) => h.database.run({ kind: "service", workspaceId: ws, reason: "t" }, fn);
const store = () => new SupabaseMediaStore({ url: st.url, secretKey: SECRET, privateBucket: PRIV, publicBucket: PUB });
const PENV = () => ({
  AAF_OWNER_NAME: "Theo",
  AAF_MEDIA_DIR: scratch,
  AAF_MEDIA_BACKEND: "supabase",
  AAF_STORAGE_URL: st.url,
  AAF_STORAGE_SECRET_KEY: SECRET,
  AAF_MEDIA_PRIVATE_BUCKET: PRIV,
  AAF_MEDIA_PUBLIC_BUCKET: PUB,
});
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
const render = (id: string) => asF(UA, (f) => f.getRender(WA, id));

async function queued(u = UA, ws = WA) {
  return asF(u, async (f, s) => {
    const { id: scriptId } = await createScript(f, ws, owner(u), BRIEF, "assemble");
    await lockScript(f, ws, owner(u), scriptId);
    const projectId = await createProject(f, ws, owner(u), {
      scriptId,
      templateId: "basic_motion",
      params: template("basic_motion")!.defaults,
      voice,
    });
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

beforeEach(async () => {
  ({ UA, UB } = testUsers({ UA, UB }));
  h = await openTestHarness();
  WA = await asUser(UA, (s) => s.provisionWorkspace("A"));
  WB = await asUser(UB, (s) => s.provisionWorkspace("B"));
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-scratch-"));
  st = await startFakeStorage({ secretKey: SECRET, publicBuckets: [PUB], privateBuckets: [PRIV] });
});
afterEach(async () => {
  await st.close();
  await h.close();
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe.skipIf(!ffmpegAvailable())("render worker with durable storage", () => {
  it("claims only render jobs, heartbeats, uploads, verifies, then records; size and sha-256 match the stored object", async () => {
    const q = await queued();
    const other = await asUser(UA, (s) => enqueue(s.db, WA, { type: "w1.triage", input: {}, idempotencyKey: "x", createdBy: "t" }));
    expect(await processRenderJob(h.database, WA, "w1", store(), scratch)).toBe("done");
    const r = (await render(q.renderId))!;
    expect(r).toMatchObject({ status: "succeeded", storageBackend: "supabase", contentType: "video/mp4" });
    expect(r["uploadVerifiedAt"]).toBeTruthy();
    expect(r["heartbeatAt"]).toBeTruthy();
    const obj = st.objects.get(`${PRIV}/${r["storageKey"]}`)!;
    expect(obj.body.length).toBe(Number(r["bytes"]));
    expect(sha(obj.body)).toBe(r["sha256"]);
    expect(String(r["storageKey"])).toMatch(new RegExp(`^${WA}/${q.projectId}/r1/[0-9a-f]{64}\\.mp4$`));
    expect((await asUser(UA, (s) => getJob(s.db, WA, q.jobId)))!).toMatchObject({ status: "succeeded", progress: 100 });
    expect((await asUser(UA, (s) => getJob(s.db, WA, other.jobId)))!.status).toBe("queued"); // not the render worker's job type
    expect((await fetch(`${st.url}/storage/v1/object/public/${PRIV}/${r["storageKey"]}`)).ok).toBe(false); // private stays private
    expect(await processRenderJob(h.database, WA, "w2", store(), scratch)).toBe("none"); // no duplicate render or cost
  });

  it("an interrupted upload (answer lost after the object was stored) is retried and accepted only because the bytes match", async () => {
    const q = await queued();
    st.dropNextUploadAnswer = true;
    expect(await processRenderJob(h.database, WA, "w1", store(), scratch, { backoffBaseMs: 1 })).toBe("retry");
    expect((await render(q.renderId))!["status"]).toBe("queued");
    await new Promise((r) => setTimeout(r, 50));
    expect(await processRenderJob(h.database, WA, "w1", store(), scratch, { backoffBaseMs: 1 })).toBe("done");
    const r = (await render(q.renderId))!;
    expect(sha(st.objects.get(`${PRIV}/${r["storageKey"]}`)!.body)).toBe(r["sha256"]);
  });

  it("storage down: the render is requeued for retry, never marked succeeded without a verified upload", async () => {
    const q = await queued();
    const down = new SupabaseMediaStore({ url: "http://127.0.0.1:9", secretKey: SECRET, privateBucket: PRIV, publicBucket: PUB });
    expect(await processRenderJob(h.database, WA, "w1", down, scratch, { backoffBaseMs: 1 })).toBe("retry");
    expect((await render(q.renderId))!).toMatchObject({ status: "queued", error: expect.stringMatching(/Storage request failed/) });
  });

  it("a cancelled render job is never claimed; nothing is uploaded", async () => {
    const q = await queued();
    await asUser(UA, (s) => requestCancel(s.db, WA, q.jobId, `user:${UA}`));
    expect(await processRenderJob(h.database, WA, "w1", store(), scratch)).toBe("none");
    expect((await asUser(UA, (s) => getJob(s.db, WA, q.jobId)))!.status).toBe("cancelled");
    expect([...st.objects.keys()].filter((k) => k.startsWith(PRIV))).toEqual([]);
  });

  it("a crashed worker's render (stale heartbeat, expired lease) is taken over and completed exactly once", async () => {
    const q = await queued();
    await svc(WA, async (qq) => {
      await qq.query(
        `update jobs set status='running', attempts=1, locked_by='dead', lease_until=now() - interval '1 minute' where id=$1`,
        [q.jobId],
      );
      await qq.query(
        `update factory_renders set status='running', started_at=now() - interval '10 minutes', heartbeat_at=now() - interval '10 minutes' where id=$1`,
        [q.renderId],
      );
    });
    expect(await processRenderJob(h.database, WA, "w2", store(), scratch)).toBe("done");
    expect((await render(q.renderId))!["status"]).toBe("succeeded");
    expect(await svc(WA, (qq) => renewLease(qq, WA, q.jobId, "dead", 60_000, new Date()))).toBe(false); // the dead worker lost it
  });

  it("a render worker pinned to workspace B cannot claim or touch A's render", async () => {
    const q = await queued();
    expect(await processRenderJob(h.database, WB, "wb", store(), scratch)).toBe("none");
    expect((await render(q.renderId))!["status"]).toBe("queued");
  });
});

describe.skipIf(!ffmpegAvailable())("video publishing: provider asset from the approved file only", () => {
  let mock: MockPublisher;
  const deps = (s: Store) => buildBrainDeps(s, PENV(), undefined, undefined, undefined, mock).deps;
  beforeEach(() => {
    mock = new MockPublisher(
      [
        {
          providerChannelId: "mock-ig-1",
          network: "instagram",
          accountKey: "instagram:mock",
          name: "@mock_ig (test)",
          timezone: "Europe/Athens",
          disconnected: false,
        },
      ],
      () => NOW,
    );
    mock.fetchMedia = true;
  });

  async function approvedRender() {
    const q = await queued();
    expect(await processRenderJob(h.database, WA, "w", store(), scratch)).toBe("done");
    const a = await asF(UA, (f, s) => requestVideoApproval(deps(s).gateway, f, WA, owner(UA), q.renderId));
    await asUser(UA, async (s) => {
      await deps(s).gateway.decide(WA, a, "approve", owner(UA));
      expect((await deps(s).gateway.execute(WA, a)).ok).toBe(true);
    });
    const ch = await asUser(UA, async (s) => {
      const c = (await recordChannels(s, WA, "mock", await mock.listChannels(), owner(UA)))[0]!;
      const primary = (await s.listBrands(WA)).find((b) => b["isPrimary"])!;
      await assignChannelBrand(s, WA, c.id, String(primary["id"]), owner(UA));
      return c;
    });
    return { ...q, videoApprovalId: a, channelId: ch.id };
  }
  const request = (x: { videoApprovalId: string; channelId: string }) =>
    asUser(UA, (s) =>
      requestVideoScheduling(
        { ...deps(s), publisher: mock },
        WA,
        owner(UA),
        {
          videoApprovalId: x.videoApprovalId,
          channelId: x.channelId,
          localTime: "2026-11-20T09:30",
          caption: "Three drafts looked perfect. All invented.",
        },
        NOW,
      ),
    );
  async function approveAndRun(approvalId: string) {
    const hash = String((await asUser(UA, (s) => s.getApproval(WA, approvalId)))!["payloadHash"]);
    await asUser(UA, async (s) => {
      await deps(s).gateway.decide(WA, approvalId, "approve", owner(UA), { confirmHash: hash });
      await enqueue(s.db, WA, {
        type: "approval.execute",
        input: { approvalId },
        idempotencyKey: `exec:${approvalId}`,
        createdBy: `user:${UA}`,
      });
    });
    await runWorkspace(h.database, WA, brainHandlers, {
      workerId: "x",
      backoffBaseMs: 1,
      buildServices: makeBuildServices(h.database, PENV(), { ledger: h.ledgerDatabase, publisher: mock }),
    });
  }
  const run = <T>(fn: (s: Store) => Promise<T>) => asUser(UA, fn);

  it("scheduling checks the file against the network's video rules (VIDEO_RULES): an Instagram video under 23 fps is refused", async () => {
    const x = await approvedRender();
    await svc(WA, (q) => q.query(`update factory_renders set probe = jsonb_set(probe, '{fps}', '12') where id=$1`, [x.renderId]));
    await expect(request(x)).rejects.toThrow(/Instagram needs at least 23 fps/);
    await svc(WA, (q) => q.query(`update factory_renders set probe = jsonb_set(probe, '{fps}', '30') where id=$1`, [x.renderId]));
    await expect(request(x)).resolves.toMatchObject({ publicationId: expect.any(String) });
  });

  it("after the double-confirmed approval: a separate public copy of exactly the approved file, fetched by the provider without credentials", async () => {
    const x = await approvedRender();
    const { publicationId, approvalId } = await request(x);
    expect(mock.scheduled).toEqual([]); // requesting sends nothing
    expect([...st.objects.keys()].filter((k) => k.startsWith(PUB))).toEqual([]); // and copies nothing
    await approveAndRun(approvalId);
    expect((await asUser(UA, (s) => s.getPublication(WA, publicationId)))!).toMatchObject({
      status: "scheduled",
      providerPostId: "mock-post-1",
    });
    const [asset] = await asUser(UA, (s) => listAssets(s.db, WA));
    const r1 = (await render(x.renderId))!;
    expect(asset).toMatchObject({ status: "active", sha256: r1["sha256"], bucket: PUB, retainUntil: null });
    expect(String(asset!["objectKey"])).toMatch(/^[0-9a-f]{32}\/[0-9a-f]{16}\.mp4$/); // unguessable; no workspace or project in the path
    expect(mock.scheduled[0]).toMatchObject({ network: "instagram", media: { kind: "video", url: asset!["publicUrl"] } });
    expect(mock.fetched[0]).toMatchObject({ status: 200, sha256: r1["sha256"] }); // fetched WITHOUT credentials
    const anon = await fetch(String(asset!["publicUrl"]));
    expect(sha(new Uint8Array(await anon.arrayBuffer()))).toBe(r1["sha256"]);
    expect((await fetch(`${st.url}/storage/v1/object/public/${PRIV}/${r1["storageKey"]}`)).ok).toBe(false); // original stays private
  });

  it("an edited video invalidates the earlier approval for scheduling", async () => {
    const x = await approvedRender();
    await asF(UA, (f) => reviseScene(f, WA, owner(UA), x.projectId, "s2", { onScreen: "Revised line" }));
    await expect(request(x)).rejects.toThrow(/revised after its approval/);
  });

  it("an unknown outcome keeps the asset whatever its deadline; 'sent' starts a 7-day grace; cleanup then deletes it", async () => {
    const x = await approvedRender();
    const { publicationId, approvalId } = await request(x);
    mock.failNext = "unknown_but_created";
    await approveAndRun(approvalId);
    expect((await asUser(UA, (s) => s.getPublication(WA, publicationId)))!["status"]).toBe("unknown_outcome");
    await asUser(UA, (s) =>
      s.db.query(`update publication_assets set retain_until=now() - interval '1 day' where publication_id=$1`, [publicationId]),
    );
    expect((await cleanupPublicationAssets(run, WA, store())).deleted).toBe(0); // never while the outcome is unknown
    // sync finds the post (adopt), then reads it as sent once due
    await asUser(UA, (s) => syncPublications(s, WA, mock));
    const later = Object.assign(new MockPublisher(mock.channels, () => Date.parse("2026-11-21T00:00:00Z")), { posts: mock.posts });
    await asUser(UA, (s) => syncPublications(s, WA, later));
    expect((await asUser(UA, (s) => s.getPublication(WA, publicationId)))!["status"]).toBe("sent");
    await asUser(UA, (s) => s.db.query(`update publication_assets set retain_until=null where publication_id=$1`, [publicationId]));
    expect((await cleanupPublicationAssets(run, WA, store())).deleted).toBe(0); // grace just started
    const [a1] = await asUser(UA, (s) => listAssets(s.db, WA));
    expect(new Date(String(a1!["retainUntil"])).getTime()).toBeGreaterThan(Date.now() + 6 * 864e5);
    await asUser(UA, (s) =>
      s.db.query(`update publication_assets set retain_until=now() - interval '1 minute' where publication_id=$1`, [publicationId]),
    );
    expect((await cleanupPublicationAssets(run, WA, store())).deleted).toBe(1);
    expect((await fetch(String(a1!["publicUrl"]))).ok).toBe(false);
    expect((await asUser(UA, (s) => listAssets(s.db, WA)))[0]).toMatchObject({ status: "deleted" });
  });

  it("an admin can revoke one asset (its public URL stops working); other workspaces and members cannot", async () => {
    const x = await approvedRender();
    const { approvalId } = await request(x);
    await approveAndRun(approvalId);
    const [a] = await asUser(UA, (s) => listAssets(s.db, WA));
    expect(await asUser(UB, (s) => listAssets(s.db, WA))).toEqual([]);
    await expect(revokePublicationAsset((fn) => asUser(UB, fn), WA, owner(UB), String(a!["id"]), store())).rejects.toThrow(
      /No active asset/,
    );
    await expect(revokePublicationAsset(run, WA, { id: UA, role: "member" }, String(a!["id"]), store())).rejects.toThrow(
      /owner or an admin/,
    );
    await revokePublicationAsset(run, WA, owner(UA), String(a!["id"]), store());
    expect((await fetch(String(a!["publicUrl"]))).ok).toBe(false);
    expect((await asUser(UA, (s) => listAssets(s.db, WA)))[0]).toMatchObject({ status: "revoked" });
  });

  it("the provider refusing the post marks the asset for short retention; nothing is retried", async () => {
    const x = await approvedRender();
    const { publicationId, approvalId } = await request(x);
    mock.failNext = "rejected";
    await approveAndRun(approvalId);
    expect((await asUser(UA, (s) => s.getPublication(WA, publicationId)))!["status"]).toBe("error");
    const [a] = await asUser(UA, (s) => listAssets(s.db, WA));
    expect(a).toMatchObject({ status: "active", reason: "scheduling failed" });
    expect(new Date(String(a!["retainUntil"])).getTime()).toBeLessThan(Date.now() + 2 * 864e5);
    expect(mock.creates).toBe(0);
  });

  // ---------------------------------------------------------------- native publishing (brand-connected accounts)
  const KEY = randomBytes(32);
  const NENV = () => ({ ...PENV(), AAF_NATIVE_PUBLISHING: "1", AAF_CREDENTIALS_KEY: KEY.toString("base64") });
  // A is the owner's workspace: its brands are Ampassador (primary) and Theodoros Ampas (configured, migration 0017)
  const brandOf = async (slug: string) => {
    await asUser(UA, (s) => s.configureOwnerBrands(WA));
    return String((await asUser(UA, (s) => s.listBrands(WA))).find((b) => b["slug"] === slug)!["id"]);
  };
  /** an Instagram professional account connected natively for a brand (tokens sealed to that workspace and channel) */
  const connectInstagram = (brandId: string, accountId: string, name: string) =>
    asUser(UA, (s) =>
      s.upsertNativeAccount(
        WA,
        {
          brandId,
          destination: "instagram",
          network: "instagram",
          accountId,
          accountName: name,
          scopes: ["instagram_content_publish"],
          by: `user:${UA}`,
        },
        (channelId) =>
          native.seal(
            KEY,
            {
              pageId: "p1",
              pageName: "Page",
              pageToken: "page-token",
              userToken: "user-token-SECRET",
              instagramUserId: accountId,
              connectedAt: "2026-11-16T00:00:00Z",
            },
            `${WA}:${channelId}`,
          ),
      ),
    );
  const nativeRequest = (x: { videoApprovalId: string }, channelId: string) =>
    asUser(UA, (s) =>
      requestVideoScheduling(
        { ...buildBrainDeps(s, NENV(), undefined, undefined, undefined, mock).deps, nativeEnabled: true },
        WA,
        owner(UA),
        {
          videoApprovalId: x.videoApprovalId,
          channelId,
          localTime: "2026-11-20T09:30",
          caption: "Three drafts looked perfect. All invented.",
        },
        NOW,
      ),
    );
  async function approveNative(approvalId: string) {
    const hash = String((await asUser(UA, (s) => s.getApproval(WA, approvalId)))!["payloadHash"]);
    await asUser(UA, async (s) => {
      await buildBrainDeps(s, NENV(), undefined, undefined, undefined, mock).deps.gateway.decide(WA, approvalId, "approve", owner(UA), {
        confirmHash: hash,
      });
      await enqueue(s.db, WA, {
        type: "approval.execute",
        input: { approvalId },
        idempotencyKey: `exec:${approvalId}`,
        createdBy: `user:${UA}`,
      });
    });
    await runWorkspace(h.database, WA, brainHandlers, {
      workerId: "n",
      backoffBaseMs: 1,
      buildServices: makeBuildServices(h.database, NENV(), { ledger: h.ledgerDatabase, publisher: mock }),
    });
  }
  /** a recorded Instagram Graph API: container, FINISHED, publish, permalink; `publishFails` loses the publish answer */
  function graph(publishFails = false) {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${u.replace(/\?.*$/, "")}`);
      const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
      if (method === "POST" && u.endsWith("/media")) return j({ id: "C1" });
      if (method === "GET" && u.includes("/C1?")) return j({ status_code: "FINISHED" });
      if (method === "POST" && u.endsWith("/media_publish")) {
        if (publishFails) throw new TypeError("fetch failed: socket hang up");
        return j({ id: "M1" });
      }
      if (method === "GET" && u.includes("/M1?")) return j({ permalink: "https://www.instagram.com/reel/TEST/" });
      return j({ error: { message: "unexpected" } }, 404);
    }) as typeof fetch;
    return { fetchImpl, calls, publishes: () => calls.filter((c) => c.endsWith("/media_publish")).length };
  }
  const https = (u: string) => u.replace(/^http:/, "https:");
  /** the publish worker's step at a given moment: claims a due native job, publishes, records the job */
  const workerAt = (iso: string, g: ReturnType<typeof graph>) =>
    processNativeJob(h.database, WA, "pw", { env: NENV(), fetch: g.fetchImpl, now: () => new Date(iso), publicUrl: https });
  const runDue = (_publicationId: string, g: ReturnType<typeof graph>) => workerAt("2026-11-20T07:31:00Z", g);
  /** the publication runner called directly (a repeated run outside the queue) */
  const runDirect = (publicationId: string, g: ReturnType<typeof graph>) =>
    runNativePublication(
      (fn) => h.database.run({ kind: "service", workspaceId: WA, reason: "t" }, (q) => fn(new Store(q))),
      WA,
      publicationId,
      { env: NENV(), fetch: g.fetchImpl, now: new Date("2026-11-20T07:32:00Z"), publicUrl: https },
    );

  it("native: approved video -> the brand's own Instagram at the due time, exactly once, with the approved caption", async () => {
    const company = await brandOf("ampassador");
    const ch = await connectInstagram(company, "17841400000000001", "@ampassador");
    const x = await approvedRender();
    const { publicationId, approvalId } = await nativeRequest(x, ch.channelId);
    expect(mock.creates).toBe(0);
    await approveNative(approvalId);
    // approval queued AAF's own due-time job and made the public copy; nothing was sent yet
    expect(await asUser(UA, (s) => s.getPublication(WA, publicationId))).toMatchObject({
      status: "scheduled",
      providerStatus: "aaf_scheduled",
      brandId: company,
    });
    const jobs = await svc(WA, (q) =>
      q.query(`select type, run_at, max_attempts from jobs where workspace_id=$1 and type='publish.native'`, [WA]),
    );
    expect(jobs).toHaveLength(1);
    expect(new Date(String(jobs[0]!["runAt"])).toISOString()).toBe("2026-11-20T07:30:00.000Z");
    expect(jobs[0]!["maxAttempts"]).toBe(1);
    // before the due time the worker finds nothing to do
    const early = graph();
    expect(await workerAt("2026-11-20T07:29:00Z", early)).toBe("none");
    expect(early.calls).toEqual([]);
    // at the due time: one container, one publish, the permalink kept
    const g = graph();
    expect(await runDue(publicationId, g)).toBe("sent");
    expect(g.publishes()).toBe(1);
    expect((await asUser(UA, (s) => s.getNativeState(WA, publicationId)))!).toMatchObject({
      status: "published",
      permalink: "https://www.instagram.com/reel/TEST/",
      postId: "M1",
    });
    expect(await asUser(UA, (s) => s.getPublication(WA, publicationId))).toMatchObject({ status: "sent", providerPostId: "M1" });
    // a repeated run (a second tick, a retry, a direct call) posts nothing again
    const g2 = graph();
    expect(await runDue(publicationId, g2)).toBe("none");
    await runDirect(publicationId, g2);
    expect(g2.calls).toEqual([]);
    // signed-in users see the account, never its tokens
    await expect(asUser(UA, (s) => s.db.query(`select sealed from social_credentials where workspace_id=$1`, [WA]))).rejects.toThrow(
      /permission denied/,
    );
    expect((await asUser(UA, (s) => s.listSocialAccounts(WA)))[0]).toMatchObject({
      destination: "instagram",
      accountName: "@ampassador",
      brandSlug: "ampassador",
    });
  });

  it("native: a lost publish answer becomes unknown_outcome and is never resent", async () => {
    const ch = await connectInstagram(await brandOf("ampassador"), "17841400000000002", "@ampassador_2");
    const x = await approvedRender();
    const { publicationId, approvalId } = await nativeRequest(x, ch.channelId);
    await approveNative(approvalId);
    const g = graph(true);
    expect(await runDue(publicationId, g)).toBe("unknown_outcome");
    // the "publish sent" step was committed on its own before the call that got no answer
    expect((await asUser(UA, (s) => s.getNativeState(WA, publicationId)))!).toMatchObject({ status: "uncertain", step: "publish_sent" });
    expect(g.publishes()).toBe(1);
    expect((await asUser(UA, (s) => s.getPublication(WA, publicationId)))!["providerError"]).toMatch(/Outcome unknown/);
    const g2 = graph();
    await runDue(publicationId, g2);
    await runDirect(publicationId, g2);
    expect(g2.publishes()).toBe(0);
  });

  it("native: tokens are bound to their workspace and account; another tenant or another account cannot use them", async () => {
    const ch = await connectInstagram(await brandOf("ampassador"), "17841400000000004", "@ampassador_4");
    // another tenant's signed-in user and its own workspace service role see nothing of A's accounts or tokens
    expect(await asUser(UB, (s) => s.listSocialAccounts(WA))).toEqual([]);
    expect(await svc(WB, (q) => new Store(q).sealedCredentials(WA, ch.channelId))).toBeUndefined();
    // A's own service role reads the sealed blob, which opens only for this workspace AND this channel
    const row = (await svc(WA, (q) => new Store(q).sealedCredentials(WA, ch.channelId)))!;
    const sealed = String(row["sealed"]);
    expect(sealed).not.toContain("user-token-SECRET");
    expect(native.unseal<{ userToken: string }>(KEY, sealed, `${WA}:${ch.channelId}`).userToken).toBe("user-token-SECRET");
    expect(() => native.unseal(KEY, sealed, `${WB}:${ch.channelId}`)).toThrow();
    expect(() => native.unseal(KEY, sealed, `${WA}:00000000-0000-4000-8000-000000000000`)).toThrow();
    expect(() => native.unseal(randomBytes(32), sealed, `${WA}:${ch.channelId}`)).toThrow();
  });

  it("native: one video to Instagram and Facebook is two publications; Facebook failing leaves Instagram published", async () => {
    const company = await brandOf("ampassador");
    const ig = await connectInstagram(company, "17841400000000005", "@ampassador_5");
    const fb = await asUser(UA, (s) =>
      s.upsertNativeAccount(
        WA,
        {
          brandId: company,
          destination: "facebook",
          network: "facebook",
          accountId: "p1",
          accountName: "Ampassador Page",
          scopes: ["pages_manage_posts"],
          by: `user:${UA}`,
        },
        (channelId) =>
          native.seal(
            KEY,
            {
              pageId: "p1",
              pageName: "Page",
              pageToken: "page-token",
              userToken: "u",
              instagramUserId: "17841400000000005",
              connectedAt: "2026-11-16T00:00:00Z",
            },
            `${WA}:${channelId}`,
          ),
      ),
    );
    const x = await approvedRender();
    const a = await nativeRequest(x, ig.channelId);
    const b = await nativeRequest(x, fb.channelId);
    await approveNative(a.approvalId);
    await approveNative(b.approvalId);
    const g = graph(); // answers Instagram; every Facebook call gets a provider error
    const results = [await runDue(a.publicationId, g), await runDue(b.publicationId, g), await runDue(a.publicationId, g)];
    expect(results.slice(0, 2).sort()).toEqual(["error", "sent"]);
    expect(results[2]).toBe("none");
    expect(g.publishes()).toBe(1);
    expect(await asUser(UA, (s) => s.getPublication(WA, a.publicationId))).toMatchObject({ status: "sent", providerPostId: "M1" });
    const failed = (await asUser(UA, (s) => s.getPublication(WA, b.publicationId)))!;
    expect(failed["status"]).toBe("error");
    expect(String(failed["providerError"])).not.toMatch(/page-token|access_token/);
  });

  it("native: the company's video cannot go to the personal brand's account, and an account belongs to one brand", async () => {
    const personal = await brandOf("theodoros-ampas");
    const ch = await connectInstagram(personal, "17841400000000003", "@theodoros");
    const x = await approvedRender(); // made for the primary brand (Ampassador)
    await expect(nativeRequest(x, ch.channelId)).rejects.toThrow(/belongs to another brand/);
    await expect(connectInstagram(await brandOf("ampassador"), "17841400000000003", "@theodoros")).rejects.toThrow(/another brand/);
  });
});
