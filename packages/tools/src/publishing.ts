import { z } from "zod";
import { DomainError, payloadHash } from "@aaf/core";
import type { ToolDef } from "./gateway";

export const PUBLISH_TOOL = "publish.schedule_post";
export const PUBLISHING_CONNECTOR = "publishing";
export const PUBLISHING_SCOPE = "publishing.schedule";
/** The approved-content tool whose succeeded approvals are the source of a text post. */
export const CONTENT_SOURCE_TOOL = "content.prepare_post";
/** The final-video approval (Content Factory) whose succeeded approvals are the source of a video post. */
export const VIDEO_SOURCE_TOOL = "video.approve_final";

export const SchedulePayload = z.object({
  publicationId: z.uuid(),
  /** the approval the post comes from: a released text post, or an approved final video */
  sourceApprovalId: z.uuid(),
  /** payload hash of the approved source; scheduling refuses if it changed */
  contentHash: z.string().min(16),
  provider: z.enum(["buffer", "mock", "native"]),
  providerChannelId: z.string().min(1).max(200),
  channelName: z.string().min(1).max(200),
  network: z.string().regex(/^[a-z_]{2,32}$/),
  /** post text (for a video: its caption, approved here as part of this exact payload) */
  text: z.string().min(1).max(25_000),
  /** absolute UTC instant */
  dueAt: z.iso.datetime(),
  /** the zone the time was chosen in, for display */
  timezone: z.string().min(1).max(64),
  /** a video post: the exact approved render, by id and sha-256 */
  media: z
    .object({
      kind: z.literal("video"),
      renderId: z.uuid(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      bytes: z.number().int().positive(),
    })
    .optional(),
});
export type SchedulePayload = z.infer<typeof SchedulePayload>;

const errKind = (e: unknown): string | undefined =>
  e && typeof e === "object" && "kind" in e && typeof (e as { kind: unknown }).kind === "string" ? (e as { kind: string }).kind : undefined;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Schedules ONE approved post on ONE channel at ONE time through the workspace's publishing provider.
 * - Approval is always double-confirmed and covers this exact payload (text, channel, time, source version, video hash).
 * - Before any request it re-checks that the source approval is still the succeeded version it was built from, and that
 *   the publication is still waiting for exactly this approval.
 * - A video gets its own provider-facing public copy (publication asset) created only now, after approval; the private
 *   render is never exposed. If the copy cannot be made, nothing has been sent.
 * - Buffer has no idempotency key, so it first looks for an identical post on the channel and adopts it.
 * - A create whose outcome is unclear becomes `unknown_outcome` (the gateway never retries it) and keeps its media
 *   online; nothing is resent until a person reconciles it.
 */
export const publishSchedulePost: ToolDef<SchedulePayload> = {
  toolId: PUBLISH_TOOL,
  description: "Schedule one approved post (text or video) on one connected channel at a fixed time through the publishing provider.",
  connector: PUBLISHING_CONNECTOR,
  requiredScopes: [PUBLISHING_SCOPE],
  riskTier: "external_communication",
  idempotency: "key_required",
  rateLimitPerMin: 10,
  approvalPolicy: "always_double",
  inputSchema: SchedulePayload,
  outputSchema: z.object({ providerPostId: z.string(), providerStatus: z.string(), adopted: z.boolean() }),
  timeoutMs: 120_000,
  retry: { max: 1, backoffMs: 1_000 },
  auditFields: ["publicationId", "provider", "providerChannelId", "network", "dueAt", "media"],
  summarize: (i) =>
    `Schedule ${i.media ? "video" : "post"} on ${i.network === "twitter" ? "X" : i.network} (${i.channelName}) for ${i.dueAt}: "${i.text.slice(0, 60)}${i.text.length > 60 ? "..." : ""}"`,
  async execute(ctx, i) {
    const ws = ctx.workspaceId;
    const store = ctx.store;
    const pub = ctx.services.publisher;
    const native = i.provider === "native" ? ctx.services.nativeScheduler : undefined;
    if (i.provider === "native" ? !native : !pub || pub.provider !== i.provider)
      throw new DomainError("permanent", `The ${i.provider} publishing provider is not configured for this workspace`);

    // the source must still be exactly the approved version
    const src = await store.getApproval(ws, i.sourceApprovalId);
    const want = i.media ? VIDEO_SOURCE_TOOL : CONTENT_SOURCE_TOOL;
    if (!src || src["toolId"] !== want || src["status"] !== "succeeded")
      throw new DomainError("permanent", "The source is no longer an approved, released version");
    if (src["payloadHash"] !== i.contentHash || payloadHash(src["payload"]) !== i.contentHash)
      throw new DomainError("permanent", "The source changed after this publishing request was made");
    if (i.media) {
      const v = src["payload"] as { renderId?: string; sha256?: string };
      if (v.renderId !== i.media.renderId || v.sha256 !== i.media.sha256)
        throw new DomainError("permanent", "The video is not the approved file");
    } else if ((src["payload"] as { text?: string }).text !== i.text)
      throw new DomainError("permanent", "The source post changed after this publishing request was made");

    // the publication must be waiting for exactly this approval
    const row = await store.getPublication(ws, i.publicationId);
    if (!row || row["publishApprovalId"] !== ctx.idempotencyKey || row["text"] !== i.text || row["sourceApprovalId"] !== i.sourceApprovalId)
      throw new DomainError("permanent", "The publication does not match this approval");
    if (i.media && (row["mediaRenderId"] !== i.media.renderId || row["mediaSha256"] !== i.media.sha256))
      throw new DomainError("permanent", "The publication's video does not match this approval");
    const claimed = await store.transitionPublication(ws, i.publicationId, ["awaiting_approval", "error"], "scheduling", {
      providerError: null,
    });
    if (!claimed) throw new DomainError("permanent", `The publication is ${row["status"]}, not waiting to be scheduled`);

    // 0. a video: its own public, provider-facing copy of the exact approved file (nothing sent yet if this fails)
    let media: { kind: "video"; url: string } | undefined;
    if (i.media) {
      if (!ctx.services.publicationMedia) throw new DomainError("permanent", "No media store is configured for publishing videos");
      try {
        const a = await ctx.services.publicationMedia.ensureAsset({
          workspaceId: ws,
          publicationId: i.publicationId,
          renderId: i.media.renderId,
          sha256: i.media.sha256,
          by: `${ctx.actor.kind}:${ctx.actor.id}`,
        });
        media = { kind: "video", url: a.url };
      } catch (e) {
        await store.transitionPublication(ws, i.publicationId, ["scheduling"], "error", {
          providerError: `Could not prepare the video for the provider (nothing was sent): ${msg(e)}`,
        });
        throw new DomainError(
          e instanceof DomainError && e.code.startsWith("permanent") ? "permanent" : "safe_to_retry",
          `Could not prepare the video (nothing was sent): ${msg(e)}`,
        );
      }
    }
    // native: AAF itself publishes at the due time with the brand's connected account. Here only the due-time job is
    // queued (one attempt; an unclear outcome then becomes unknown_outcome and is never resent automatically)
    if (native) {
      try {
        await native.schedule({ workspaceId: ws, publicationId: i.publicationId, dueAt: i.dueAt, by: `${ctx.actor.kind}:${ctx.actor.id}` });
      } catch (e) {
        await store.transitionPublication(ws, i.publicationId, ["scheduling"], "error", { providerError: `Could not queue the publication (nothing was sent): ${msg(e)}` });
        throw new DomainError("safe_to_retry", `Could not queue the publication (nothing was sent): ${msg(e)}`);
      }
      if (i.media) await ctx.services.publicationMedia?.markOutcome({ workspaceId: ws, publicationId: i.publicationId, outcome: "scheduled" });
      await store.transitionPublication(ws, i.publicationId, ["scheduling"], "scheduled", { providerStatus: "aaf_scheduled", providerError: null });
      return { providerPostId: `aaf:${i.publicationId}`, providerStatus: "aaf_scheduled", adopted: false };
    }
    if (!pub) throw new DomainError("permanent", "No publishing provider is configured");

    const done = async (to: "error" | "scheduled" | "sent" | "unknown_outcome", outcome: "failed" | "scheduled" | "unknown") => {
      if (i.media) await ctx.services.publicationMedia?.markOutcome({ workspaceId: ws, publicationId: i.publicationId, outcome });
      return to;
    };

    const q = { channelId: i.providerChannelId, text: i.text, dueAt: i.dueAt, network: i.network, ...(media ? { media } : {}) };
    // 1. no idempotency key at the provider: adopt an identical post if one already exists
    let existing;
    try {
      existing = await pub.findPost({ channelId: q.channelId, text: q.text, dueAt: q.dueAt });
    } catch (e) {
      await store.transitionPublication(ws, i.publicationId, ["scheduling"], "error", {
        providerError: `Could not check for an existing post: ${msg(e)}`,
      });
      throw new DomainError("safe_to_retry", `Could not check for an existing post (nothing was sent): ${msg(e)}`);
    }
    if (existing) {
      const to = await done(existing.state === "sent" ? "sent" : "scheduled", "scheduled");
      await store.transitionPublication(ws, i.publicationId, ["scheduling"], to, {
        providerPostId: existing.providerPostId,
        providerStatus: existing.rawStatus,
        providerError: null,
        synced: true,
      });
      return { providerPostId: existing.providerPostId, providerStatus: existing.rawStatus, adopted: true };
    }

    // 2. create
    try {
      const p = await pub.schedule(q);
      const to = await done(p.state === "sent" ? "sent" : "scheduled", "scheduled");
      await store.transitionPublication(ws, i.publicationId, ["scheduling"], to, {
        providerPostId: p.providerPostId,
        providerStatus: p.rawStatus,
        providerError: null,
        synced: true,
      });
      return { providerPostId: p.providerPostId, providerStatus: p.rawStatus, adopted: false };
    } catch (e) {
      const kind = errKind(e);
      if (kind === "not_sent" || kind === "rejected") {
        await done("error", "failed");
        await store.transitionPublication(ws, i.publicationId, ["scheduling"], "error", { providerError: msg(e) });
        throw new DomainError(kind === "rejected" ? "permanent" : "safe_to_retry", msg(e));
      }
      // unknown, or anything unclassified: the post MAY exist (and may fetch its media later). Never resend, keep the
      // media online; a person checks (Sync looks for the post).
      await done("unknown_outcome", "unknown");
      await store.transitionPublication(ws, i.publicationId, ["scheduling"], "unknown_outcome", {
        providerError: `Outcome unknown: ${msg(e)}`,
      });
      throw e instanceof Error ? e : new Error(msg(e));
    }
  },
};

export const PUBLISHING_TOOLS: ToolDef[] = [publishSchedulePost];
