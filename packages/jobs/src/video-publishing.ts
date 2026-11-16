import { DomainError, newId, payloadHash } from "@aaf/core";
import type { Store } from "@aaf/database";
import { validatePost, zonedToUtc, checkVideoForNetwork, destinationOfNetwork, platformVariant, type Publisher } from "@aaf/integrations";
import { NATIVE_DESTINATIONS } from "./native-publishing";
import { PUBLISH_TOOL, VIDEO_SOURCE_TOOL, type SchedulePayload, type ToolGateway } from "@aaf/tools";
import { FactoryStore, settleAssetRetention, assetsDueForCleanup, markAssetGone, getAsset, type MediaStore } from "@aaf/factory";
import { DEFAULT_TIMEZONE, checkChannelBrand, checkNotLiveElsewhere } from "./publishing";

/**
 * Requests scheduling of an APPROVED, CURRENT Content Factory video with a caption. Creates the publication (pinned to
 * the render id and sha-256) and its double-confirmed approval in the caller's transaction. Nothing is copied or sent
 * here: the provider-facing copy is made only when that approval executes.
 */
export async function requestVideoScheduling(
  d: { store: Store; gateway: ToolGateway; publisher?: Publisher; nativeEnabled?: boolean },
  ws: string,
  user: { id: string; role: string },
  req: { videoApprovalId: string; channelId: string; localTime: string; timezone?: string; caption: string },
  now = Date.now(),
): Promise<{ publicationId: string; approvalId: string }> {
  const { store, gateway, publisher } = d;
  const tz = req.timezone || DEFAULT_TIMEZONE;
  const caption = req.caption.trim();
  const a = await store.getApproval(ws, req.videoApprovalId);
  if (!a || a["toolId"] !== VIDEO_SOURCE_TOOL || a["status"] !== "succeeded")
    throw new DomainError("invalid_input", "Choose an approved final video");
  if (payloadHash(a["payload"]) !== a["payloadHash"])
    throw new DomainError("tamper", "The video approval does not match its recorded hash");
  const v = a["payload"] as { renderId: string; projectId: string; sha256: string };
  const f = new FactoryStore(store.db);
  const project = await f.getProject(ws, v.projectId);
  const render = await f.getRender(ws, v.renderId);
  if (!project || project["currentRenderId"] !== v.renderId || !render || render["sha256"] !== v.sha256 || render["status"] !== "succeeded")
    throw new DomainError("invalid_input", "This video was revised after its approval; approve the current version first");

  const ch = await store.getPublishingChannel(ws, req.channelId);
  if (!ch) throw new DomainError("not_found", "Channel not found");
  const isNative = ch["provider"] === "native";
  if (isNative ? !d.nativeEnabled : !publisher) throw new DomainError("not_configured", "Publishing is not connected for this workspace");
  if (!isNative && ch["provider"] !== publisher!.provider)
    throw new DomainError("invalid_input", "That channel belongs to a provider that is not active here");
  if (!ch["isCanonical"])
    throw new DomainError("invalid_input", "That account is published through another provider (one canonical provider per account)");
  if (ch["disconnected"]) throw new DomainError("invalid_input", "That channel is disconnected at the provider");
  checkChannelBrand(ch, project["brandId"]);
  await checkNotLiveElsewhere(store, ws, req.videoApprovalId, ch);
  const network = String(ch["network"]);
  let dueAt: string;
  try {
    dueAt = zonedToUtc(req.localTime, tz);
  } catch (e) {
    throw new DomainError("invalid_input", (e as Error).message);
  }
  const dest = destinationOfNetwork(network);
  const problems = !caption
    ? ["Write a caption for the video"]
    : isNative
      ? [
          ...(dest && NATIVE_DESTINATIONS.includes(dest) ? [] : [`${network} has no native publishing adapter`]),
          ...(dest ? platformVariant(dest, { text: caption, title: caption.split(/\r?\n/)[0], format: "short_video" }).problems : []),
          ...validatePost("twitter", caption, { dueAt, now, hasMedia: true }).filter((p) => /publish time/.test(p)),
        ]
      : validatePost(network, caption, { premium: !!ch["premium"], dueAt, now, hasMedia: true });
  // the file itself must fit what the network accepts through Buffer (VIDEO_RULES); refused here, not at publish time
  const pr = render["probe"] as {
    durationSec: number;
    width: number;
    height: number;
    fps: number;
    videoCodec: string;
    audioCodec: string | null;
  } | null;
  if (pr) problems.push(...checkVideoForNetwork(network, { ...pr, bytes: Number(render["bytes"]) }));
  if (problems.length) throw new DomainError("invalid_input", problems.join("; "));

  const publicationId = newId();
  await store.insertPublication({
    id: publicationId,
    workspaceId: ws,
    sourceApprovalId: req.videoApprovalId,
    contentHash: String(a["payloadHash"]),
    text: caption,
    channelId: String(ch["id"]),
    dueAt,
    timezone: tz,
    createdBy: `user:${user.id}`,
    brandId: String(project["brandId"]),
    media: { renderId: v.renderId, sha256: v.sha256 },
  });
  const payload: SchedulePayload = {
    publicationId,
    sourceApprovalId: req.videoApprovalId,
    contentHash: String(a["payloadHash"]),
    provider: isNative ? "native" : publisher!.provider,
    providerChannelId: String(ch["providerChannelId"]),
    channelName: String(ch["name"]),
    network,
    text: caption,
    dueAt,
    timezone: tz,
    media: { kind: "video", renderId: v.renderId, sha256: v.sha256, bytes: Number(render["bytes"]) },
  };
  const r = await gateway.invoke({
    workspaceId: ws,
    actor: { id: user.id, kind: "user" },
    toolId: PUBLISH_TOOL,
    input: payload,
    idempotencyKey: `publish:${publicationId}`,
    sourceContext: {
      kind: "publication",
      publicationId,
      delivery: "schedule_via_provider",
      provider: isNative ? "native" : publisher!.provider,
      timezone: tz,
      video: true,
    },
  });
  if (r.status !== "queued_for_approval")
    throw new DomainError(
      r.status === "denied" ? r.code : "unexpected",
      r.status === "denied" ? r.reason : "Scheduling must wait for approval",
    );
  if (
    !(await store.transitionPublication(ws, publicationId, ["awaiting_approval"], "awaiting_approval", { publishApprovalId: r.approvalId }))
  )
    throw new DomainError("bad_state", "Could not link the publication to its approval");
  await store.audit(ws, `user:${user.id}`, "publication.requested", "publication", publicationId, {
    channel: network,
    dueAt,
    approvalId: r.approvalId,
    video: v.sha256,
  });
  return { publicationId, approvalId: r.approvalId };
}

type Run = <T>(fn: (s: Store) => Promise<T>) => Promise<T>;

/**
 * Asset housekeeping after a status sync: start grace periods for known outcomes, then delete the copies whose grace
 * ended. Deleting is the external step and runs outside the transactions that select and record.
 */
export async function cleanupPublicationAssets(run: Run, ws: string, media: MediaStore) {
  const due = await run(async (s) => {
    await settleAssetRetention(s.db, ws);
    return assetsDueForCleanup(s.db, ws);
  });
  let deleted = 0;
  for (const a of due) {
    if (a["backend"] !== media.backend) continue;
    await media.unpublish(String(a["bucket"]), String(a["objectKey"]));
    await run((s) => markAssetGone(s.db, ws, String(a["id"]), "deleted", "grace period ended after a known outcome"));
    deleted++;
  }
  return { deleted };
}

/** Owner/admin revocation of one provider asset: the provider can no longer fetch it. */
export async function revokePublicationAsset(run: Run, ws: string, user: { id: string; role: string }, assetId: string, media: MediaStore) {
  if (!["owner", "admin"].includes(user.role)) throw new DomainError("forbidden", "Only the owner or an admin can revoke media");
  const a = await run((s) => getAsset(s.db, ws, assetId));
  if (!a || a["status"] !== "active") throw new DomainError("not_found", "No active asset");
  if (a["backend"] !== media.backend) throw new DomainError("not_configured", "This server cannot reach that asset's storage");
  await media.unpublish(String(a["bucket"]), String(a["objectKey"]));
  await run(async (s) => {
    await markAssetGone(s.db, ws, assetId, "revoked", `revoked by user:${user.id}`);
    await s.audit(ws, `user:${user.id}`, "publication_asset.revoked", "publication_asset", assetId, { publicationId: a["publicationId"] });
  });
}
