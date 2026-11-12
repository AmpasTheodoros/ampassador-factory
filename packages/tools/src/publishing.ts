import { z } from "zod";
import { DomainError, payloadHash } from "@aaf/core";
import type { ToolDef } from "./gateway";

export const PUBLISH_TOOL = "publish.schedule_post";
export const PUBLISHING_CONNECTOR = "publishing";
export const PUBLISHING_SCOPE = "publishing.schedule";
/** The approved-content tool whose succeeded approvals are the only source of a post. */
export const CONTENT_SOURCE_TOOL = "content.prepare_post";

export const SchedulePayload = z.object({
  publicationId: z.uuid(),
  sourceApprovalId: z.uuid(),
  /** payload hash of the approved content version; scheduling refuses if the source changed */
  contentHash: z.string().min(16),
  provider: z.enum(["buffer", "mock"]),
  providerChannelId: z.string().min(1).max(200),
  channelName: z.string().min(1).max(200),
  network: z.string().regex(/^[a-z_]{2,32}$/),
  text: z.string().min(1).max(25_000),
  /** absolute UTC instant */
  dueAt: z.iso.datetime(),
  /** the zone the time was chosen in, for display */
  timezone: z.string().min(1).max(64),
});
export type SchedulePayload = z.infer<typeof SchedulePayload>;

const errKind = (e: unknown): string | undefined =>
  e && typeof e === "object" && "kind" in e && typeof (e as { kind: unknown }).kind === "string" ? (e as { kind: string }).kind : undefined;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Schedules ONE approved post on ONE channel at ONE time through the workspace's publishing provider.
 * - Approval is always double-confirmed and covers this exact payload (text, channel, time, source version).
 * - Before any request it re-checks that the source approval is still the succeeded content version it was built from,
 *   and that the publication is still waiting for exactly this approval.
 * - Buffer has no idempotency key, so it first looks for an identical post on the channel and adopts it.
 * - A create whose outcome is unclear becomes `unknown_outcome` (the gateway never retries it); nothing is resent
 *   until a person reconciles it.
 */
export const publishSchedulePost: ToolDef<SchedulePayload> = {
  toolId: PUBLISH_TOOL,
  description: "Schedule one approved post on one connected channel at a fixed time through the publishing provider.",
  connector: PUBLISHING_CONNECTOR,
  requiredScopes: [PUBLISHING_SCOPE],
  riskTier: "external_communication",
  idempotency: "key_required",
  rateLimitPerMin: 10,
  approvalPolicy: "always_double",
  inputSchema: SchedulePayload,
  outputSchema: z.object({ providerPostId: z.string(), providerStatus: z.string(), adopted: z.boolean() }),
  timeoutMs: 45_000,
  retry: { max: 1, backoffMs: 1_000 },
  auditFields: ["publicationId", "provider", "providerChannelId", "network", "dueAt"],
  summarize: (i) =>
    `Schedule on ${i.network === "twitter" ? "X" : i.network} (${i.channelName}) for ${i.dueAt}: "${i.text.slice(0, 60)}${i.text.length > 60 ? "..." : ""}"`,
  async execute(ctx, i) {
    const ws = ctx.workspaceId;
    const store = ctx.store;
    const pub = ctx.services.publisher;
    if (!pub || pub.provider !== i.provider)
      throw new DomainError("permanent", `The ${i.provider} publishing provider is not configured for this workspace`);

    // the content must still be exactly the approved version
    const src = await store.getApproval(ws, i.sourceApprovalId);
    if (!src || src["toolId"] !== CONTENT_SOURCE_TOOL || src["status"] !== "succeeded")
      throw new DomainError("permanent", "The source post is no longer an approved, released content version");
    if (
      src["payloadHash"] !== i.contentHash ||
      payloadHash(src["payload"]) !== i.contentHash ||
      (src["payload"] as { text?: string }).text !== i.text
    )
      throw new DomainError("permanent", "The source post changed after this publishing request was made");

    // the publication must be waiting for exactly this approval
    const row = await store.getPublication(ws, i.publicationId);
    if (!row || row["publishApprovalId"] !== ctx.idempotencyKey || row["text"] !== i.text || row["sourceApprovalId"] !== i.sourceApprovalId)
      throw new DomainError("permanent", "The publication does not match this approval");
    const claimed = await store.transitionPublication(ws, i.publicationId, ["awaiting_approval", "error"], "scheduling", {
      providerError: null,
    });
    if (!claimed) throw new DomainError("permanent", `The publication is ${row["status"]}, not waiting to be scheduled`);

    const q = { channelId: i.providerChannelId, text: i.text, dueAt: i.dueAt };
    // 1. no idempotency key at the provider: adopt an identical post if one already exists
    let existing;
    try {
      existing = await pub.findPost(q);
    } catch (e) {
      await store.transitionPublication(ws, i.publicationId, ["scheduling"], "error", {
        providerError: `Could not check for an existing post: ${msg(e)}`,
      });
      throw new DomainError("safe_to_retry", `Could not check for an existing post (nothing was sent): ${msg(e)}`);
    }
    if (existing) {
      await store.transitionPublication(ws, i.publicationId, ["scheduling"], existing.state === "sent" ? "sent" : "scheduled", {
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
      await store.transitionPublication(ws, i.publicationId, ["scheduling"], p.state === "sent" ? "sent" : "scheduled", {
        providerPostId: p.providerPostId,
        providerStatus: p.rawStatus,
        providerError: null,
        synced: true,
      });
      return { providerPostId: p.providerPostId, providerStatus: p.rawStatus, adopted: false };
    } catch (e) {
      const kind = errKind(e);
      if (kind === "not_sent" || kind === "rejected") {
        await store.transitionPublication(ws, i.publicationId, ["scheduling"], "error", { providerError: msg(e) });
        throw new DomainError(kind === "rejected" ? "permanent" : "safe_to_retry", msg(e));
      }
      // unknown, or anything unclassified: the post MAY exist. Never resend; a person checks (Sync looks for it).
      await store.transitionPublication(ws, i.publicationId, ["scheduling"], "unknown_outcome", {
        providerError: `Outcome unknown: ${msg(e)}`,
      });
      throw e instanceof Error ? e : new Error(msg(e));
    }
  },
};

export const PUBLISHING_TOOLS: ToolDef[] = [publishSchedulePost];
