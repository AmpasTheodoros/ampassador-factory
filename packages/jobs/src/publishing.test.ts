import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Store, openTestHarness, testUsers, type TestHarness } from "@aaf/database";
import { MockPublisher, BufferPublisher } from "@aaf/integrations";
import { PUBLISH_TOOL } from "@aaf/tools";
import {
  buildBrainDeps,
  enqueue,
  runWorkspace,
  brainHandlers,
  makeBuildServices,
  publisherFromEnv,
  recordChannels,
  requestScheduling,
  syncPublications,
  closeDeclinedPublications,
  approvedPosts,
  assignChannelBrand,
} from "./index";

/**
 * Phase 1 publishing slice, end to end through the real gateway, approvals, durable execution job and RLS, with the
 * in-process mock provider (Buffer semantics: no idempotency key). Nothing here touches a real network.
 */
let UA = "11111111-0000-4000-8000-0000000000aa";
let UB = "22222222-0000-4000-8000-0000000000bb";
let h: TestHarness;
let WA: string, WB: string;
let mock: MockPublisher;
const NOW = Date.parse("2026-11-12T10:00:00Z");
const ENV = { AAF_OWNER_NAME: "Theo" };
const owner = (u: string) => ({ id: u, role: "owner" });

const asUser = <T>(u: string, fn: (s: Store) => Promise<T>) => h.database.run({ kind: "user", userId: u }, (q) => fn(new Store(q)));
/** null = no provider bound to the workspace */
const deps = (s: Store, publisher: MockPublisher | null = mock) =>
  buildBrainDeps(s, ENV, undefined, undefined, undefined, publisher ?? undefined).deps;
/** the real execution path: approve (decision) -> durable approval.execute job in the workspace-pinned service role */
async function approveAndExecute(ws: string, u: string, approvalId: string, confirmHash?: string) {
  await asUser(u, async (s) => {
    await deps(s).gateway.decide(ws, approvalId, "approve", owner(u), { confirmHash });
    await enqueue(s.db, ws, {
      type: "approval.execute",
      input: { approvalId },
      idempotencyKey: `exec:${approvalId}`,
      createdBy: `user:${u}`,
    });
  });
  await runWorkspace(h.database, ws, brainHandlers, {
    workerId: "w",
    backoffBaseMs: 1,
    buildServices: makeBuildServices(h.database, ENV, { ledger: h.ledgerDatabase, publisher: mock }),
  });
}

/** an approved, released X post (succeeded content.prepare_post) */
async function approvedPost(ws: string, u: string, text = "Shipped the read-only NetworkRadar link today. Details on the blog.") {
  const id = await asUser(u, async (s) => {
    const r = await deps(s).gateway.invoke({
      workspaceId: ws,
      actor: { id: u, kind: "user" },
      toolId: "content.prepare_post",
      input: { channel: "x", format: "text", text },
      sourceContext: { kind: "content_post", brandId: String((await s.listBrands(ws)).find((b) => b["isPrimary"])!["id"]) },
    });
    if (r.status !== "queued_for_approval") throw new Error(r.status);
    return r.approvalId;
  });
  await asUser(u, async (s) => {
    const d = deps(s);
    await d.gateway.decide(ws, id, "approve", owner(u));
    await d.gateway.execute(ws, id, { id: u, kind: "user" });
  });
  return id;
}
async function channelsFor(ws: string, u: string) {
  const list = await mock.listChannels();
  // accounts start unassigned; these tests publish for the primary brand, so the owner assigns them to it first
  return asUser(u, async (s) => {
    const out = await recordChannels(s, ws, "mock", list, owner(u));
    const primary = (await s.listBrands(ws)).find((b) => b["isPrimary"])!;
    for (const c of out) await assignChannelBrand(s, ws, c.id, String(primary["id"]), owner(u));
    return out;
  });
}
const request = (ws: string, u: string, sourceApprovalId: string, channelId: string, localTime = "2026-11-20T09:30") =>
  asUser(u, (s) => requestScheduling({ ...deps(s), publisher: mock }, ws, owner(u), { sourceApprovalId, channelId, localTime }, NOW));
const pub = (ws: string, u: string, id: string) => asUser(u, (s) => s.getPublication(ws, id));

beforeEach(async () => {
  ({ UA, UB } = testUsers({ UA, UB }));
  h = await openTestHarness();
  WA = await asUser(UA, (s) => s.provisionWorkspace("A"));
  WB = await asUser(UB, (s) => s.provisionWorkspace("B"));
  mock = new MockPublisher(undefined, () => NOW);
});
afterEach(async () => h.close());

describe("publishing: approved post -> channel -> double-confirmed approval -> provider -> status", () => {
  it("schedules exactly once at the chosen Athens time, records the provider id and syncs the real status", async () => {
    const src = await approvedPost(WA, UA);
    const [ch] = await channelsFor(WA, UA);
    expect(ch).toMatchObject({ network: "twitter", isCanonical: true });
    const { publicationId, approvalId } = await request(WA, UA, src, ch!.id);
    expect(mock.creates).toBe(0); // requesting sends nothing
    expect(await pub(WA, UA, publicationId)).toMatchObject({
      status: "awaiting_approval",
      publishApprovalId: approvalId,
      dueAt: "2026-11-20T07:30:00.000Z",
    });

    // approval WITHOUT the second confirmation is refused
    await expect(asUser(UA, (s) => deps(s).gateway.decide(WA, approvalId, "approve", owner(UA)))).rejects.toThrow(/Second confirmation/);
    const hash = String((await asUser(UA, (s) => s.getApproval(WA, approvalId)))!["payloadHash"]);
    await approveAndExecute(WA, UA, approvalId, hash);

    expect(mock.creates).toBe(1);
    const after = await pub(WA, UA, publicationId);
    expect(after).toMatchObject({ status: "scheduled", providerPostId: "mock-post-1", providerStatus: "scheduled" });
    expect((await asUser(UA, (s) => s.getApproval(WA, approvalId)))!["status"]).toBe("succeeded");

    // once due, the provider reports it sent; sync records the real status
    mock = new MockPublisher(mock.channels, () => Date.parse("2026-11-20T08:00:00Z"));
    mock.posts.set("mock-post-1", {
      id: "mock-post-1",
      channelId: "mock-x-1",
      text: String(after!["text"]),
      dueAt: "2026-11-20T07:30:00.000Z",
      status: "scheduled",
    });
    const r = await asUser(UA, (s) => syncPublications(s, WA, mock));
    expect(r).toMatchObject({ checked: 1, updated: 1 });
    expect(await pub(WA, UA, publicationId)).toMatchObject({ status: "sent", providerStatus: "sent" });
  });

  it("the same post cannot be live twice on the same channel", async () => {
    const src = await approvedPost(WA, UA);
    const [ch] = await channelsFor(WA, UA);
    await request(WA, UA, src, ch!.id);
    await expect(request(WA, UA, src, ch!.id, "2026-11-21T09:30")).rejects.toThrow();
  });

  it("validation reads the platform table: 281 characters are refused on standard X, accepted when the owner marks Premium", async () => {
    const src = await approvedPost(WA, UA, "x".repeat(281));
    const [ch] = await channelsFor(WA, UA);
    await expect(request(WA, UA, src, ch!.id)).rejects.toThrow(/X allows 280 characters; this post has 281/);
    await asUser(UA, (s) => s.setChannelPremium(WA, ch!.id, true));
    await expect(request(WA, UA, src, ch!.id)).resolves.toMatchObject({ approvalId: expect.any(String) });
  });

  it("refuses a time in the past, a post approved for another network, and an unapproved source", async () => {
    const src = await approvedPost(WA, UA);
    const [ch] = await channelsFor(WA, UA);
    await expect(request(WA, UA, src, ch!.id, "2026-11-12T09:00")).rejects.toThrow(/at least 5 minutes in the future/);
    const ig = await asUser(UA, async (s) => {
      const r = await deps(s).gateway.invoke({
        workspaceId: WA,
        actor: { id: UA, kind: "user" },
        toolId: "content.prepare_post",
        input: { channel: "instagram", format: "text", text: "hi" },
        sourceContext: { kind: "content_post", brandId: String((await s.listBrands(WA)).find((b) => b["isPrimary"])!["id"]) },
      });
      return r.status === "queued_for_approval" ? r.approvalId : "";
    });
    await expect(request(WA, UA, ig, ch!.id)).rejects.toThrow(/approved post/); // not released yet
    await asUser(UA, async (s) => {
      await deps(s).gateway.decide(WA, ig, "approve", owner(UA));
      await deps(s).gateway.execute(WA, ig);
    });
    await expect(request(WA, UA, ig, ch!.id)).rejects.toThrow(/approved for instagram, not for X/);
  });

  it("Buffer has no idempotency key: an identical post already at the provider is adopted, never created twice", async () => {
    const src = await approvedPost(WA, UA);
    const [ch] = await channelsFor(WA, UA);
    const { publicationId, approvalId } = await request(WA, UA, src, ch!.id);
    const text = String((await pub(WA, UA, publicationId))!["text"]);
    await mock.schedule({ channelId: "mock-x-1", text, dueAt: "2026-11-20T07:30:00.000Z" }); // e.g. a lost earlier answer
    const hash = String((await asUser(UA, (s) => s.getApproval(WA, approvalId)))!["payloadHash"]);
    await approveAndExecute(WA, UA, approvalId, hash);
    expect(mock.creates).toBe(1);
    expect(await pub(WA, UA, publicationId)).toMatchObject({ status: "scheduled", providerPostId: "mock-post-1" });
  });

  it("an unclear provider answer becomes unknown_outcome, is never retried, and sync adopts the post it finds", async () => {
    const src = await approvedPost(WA, UA);
    const [ch] = await channelsFor(WA, UA);
    const { publicationId, approvalId } = await request(WA, UA, src, ch!.id);
    mock.failNext = "unknown_but_created";
    const hash = String((await asUser(UA, (s) => s.getApproval(WA, approvalId)))!["payloadHash"]);
    await approveAndExecute(WA, UA, approvalId, hash);
    expect(mock.creates).toBe(1);
    expect((await asUser(UA, (s) => s.getApproval(WA, approvalId)))!["status"]).toBe("unknown_outcome");
    expect(await pub(WA, UA, publicationId)).toMatchObject({ status: "unknown_outcome" });
    // running the execution job again does nothing (the claim needs status "approved")
    await approveAndExecute(WA, UA, approvalId, hash).catch(() => undefined);
    expect(mock.creates).toBe(1);
    await asUser(UA, (s) => syncPublications(s, WA, mock));
    expect(await pub(WA, UA, publicationId)).toMatchObject({ status: "scheduled", providerPostId: "mock-post-1" });
  });

  it("a provider refusal fails the approval and the publication; nothing is created", async () => {
    const src = await approvedPost(WA, UA);
    const [ch] = await channelsFor(WA, UA);
    const { publicationId, approvalId } = await request(WA, UA, src, ch!.id);
    mock.failNext = "rejected";
    const hash = String((await asUser(UA, (s) => s.getApproval(WA, approvalId)))!["payloadHash"]);
    await approveAndExecute(WA, UA, approvalId, hash);
    expect(mock.creates).toBe(0);
    expect((await asUser(UA, (s) => s.getApproval(WA, approvalId)))!["status"]).toBe("failed");
    expect(await pub(WA, UA, publicationId)).toMatchObject({ status: "error", providerError: expect.stringContaining("mock rejected") });
  });

  it("rejecting the publishing approval closes the publication so the post can be requested again", async () => {
    const src = await approvedPost(WA, UA);
    const [ch] = await channelsFor(WA, UA);
    const { publicationId, approvalId } = await request(WA, UA, src, ch!.id);
    await asUser(UA, async (s) => {
      await deps(s).gateway.decide(WA, approvalId, "reject", owner(UA));
      await closeDeclinedPublications(s, WA);
    });
    expect(await pub(WA, UA, publicationId)).toMatchObject({ status: "rejected" });
    await expect(request(WA, UA, src, ch!.id)).resolves.toMatchObject({ approvalId: expect.any(String) });
    expect(mock.creates).toBe(0);
  });

  it("without a provider the scheduling tool is refused by server policy, even if a request is forged", async () => {
    const src = await approvedPost(WA, UA);
    const [ch] = await channelsFor(WA, UA);
    await expect(
      asUser(UA, (s) =>
        requestScheduling(
          { ...deps(s, null), publisher: undefined },
          WA,
          owner(UA),
          { sourceApprovalId: src, channelId: ch!.id, localTime: "2026-11-20T09:30" },
          NOW,
        ),
      ),
    ).rejects.toThrow(/not connected/);
    const r = await asUser(UA, (s) =>
      deps(s, null).gateway.invoke({ workspaceId: WA, actor: { id: UA, kind: "user" }, toolId: PUBLISH_TOOL, input: {} }),
    );
    expect(r).toMatchObject({ status: "denied", code: "not_allowed" });
  });

  it("tenancy: another workspace can neither see nor use A's channels, posts or publications", async () => {
    const src = await approvedPost(WA, UA);
    const [ch] = await channelsFor(WA, UA);
    const { publicationId } = await request(WA, UA, src, ch!.id);
    expect(await asUser(UB, (s) => s.listPublications(WA))).toEqual([]);
    expect(await asUser(UB, (s) => s.listPublishingChannels(WA))).toEqual([]);
    expect(await asUser(UB, (s) => s.getPublication(WA, publicationId))).toBeUndefined();
    expect(await asUser(UB, (s) => approvedPosts(s, WA))).toEqual([]);
    await expect(
      asUser(UB, (s) =>
        requestScheduling(
          { ...deps(s), publisher: mock },
          WB,
          owner(UB),
          { sourceApprovalId: src, channelId: ch!.id, localTime: "2026-11-20T09:30" },
          NOW,
        ),
      ),
    ).rejects.toThrow();
    // B cannot move A's publication either
    expect(await asUser(UB, (s) => s.transitionPublication(WA, publicationId, ["awaiting_approval"], "canceled"))).toBe(false);
  });

  it("one canonical provider per social account: a second channel for the same account is stored but not canonical", async () => {
    await channelsFor(WA, UA);
    const again = await asUser(UA, (s) =>
      recordChannels(
        s,
        WA,
        "buffer",
        [
          {
            providerChannelId: "buf-1",
            network: "twitter",
            accountKey: "twitter:mock-account",
            name: "@mock via Buffer",
            timezone: null,
            disconnected: false,
          },
        ],
        owner(UA),
      ),
    );
    expect(again[0]).toMatchObject({ isCanonical: false });
  });
});

describe("provider binding", () => {
  it("Buffer is used only by the bound workspace; the mock only when the host enables fixtures and no Buffer key exists", () => {
    const env = { BUFFER_API_KEY: "k", AAF_PUBLISHING_WORKSPACE_ID: "aaaaaaaa-0000-4000-8000-000000000001" };
    expect(publisherFromEnv(env, "aaaaaaaa-0000-4000-8000-000000000001")).toBeInstanceOf(BufferPublisher);
    expect(publisherFromEnv(env, "bbbbbbbb-0000-4000-8000-000000000002")).toBeUndefined();
    expect(publisherFromEnv({ ...env, AAF_PUBLISHER_FIXTURES: "1" }, "bbbbbbbb-0000-4000-8000-000000000002")).toBeUndefined();
    expect(publisherFromEnv({ AAF_PUBLISHER_FIXTURES: "1" }, "x")).toBeInstanceOf(MockPublisher);
    expect(publisherFromEnv({ AAF_PUBLISHER_FIXTURES: "1", VERCEL_ENV: "preview" }, "x")).toBeUndefined();
    expect(publisherFromEnv({}, "x")).toBeUndefined();
  });
});
