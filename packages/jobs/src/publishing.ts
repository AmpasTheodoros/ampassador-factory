import { DomainError, newId, payloadHash } from "@aaf/core";
import type { Store } from "@aaf/database";
import { CONTENT_CHANNEL_TO_NETWORK, PLATFORMS, validatePost, zonedToUtc, type Publisher } from "@aaf/integrations";
import {
  CONTENT_SOURCE_TOOL,
  PUBLISH_TOOL,
  PUBLISHING_CONNECTOR,
  PUBLISHING_SCOPE,
  type SchedulePayload,
  type ToolGateway,
} from "@aaf/tools";

/**
 * Publishing workflows (docs/content-revenue-engine.md, Phase 1). Deterministic TypeScript only: no model is involved
 * in choosing channels, times or state. Nothing here reaches a social network: scheduling happens only when a person
 * approves the double-confirmed `publish.schedule_post` approval that requestScheduling creates.
 */

export const DEFAULT_TIMEZONE = "Europe/Athens";

/**
 * Records channels read from the provider (read them with publisher.listChannels() OUTSIDE any database transaction).
 * Owner/admin only (RLS enforces it too). The first provider seen for a social account becomes its canonical route.
 */
export async function recordChannels(
  store: Store,
  ws: string,
  provider: Publisher["provider"],
  channels: import("@aaf/integrations").ProviderChannel[],
  user: { id: string; role: string },
) {
  if (!["owner", "admin"].includes(user.role))
    throw new DomainError("forbidden", "Only the owner or an admin can connect publishing channels");
  const out = [];
  for (const c of channels) {
    const r = await store.upsertPublishingChannel(ws, { provider, ...c });
    out.push({ ...c, id: r.id, isCanonical: r.isCanonical });
  }
  await store.upsertConnection(
    ws,
    PUBLISHING_CONNECTOR,
    "connected",
    `${provider === "mock" ? "Mock provider (test runtime)" : "Buffer"}: ${channels.length} channel(s). Scheduling needs a double-confirmed approval per post.`,
    [PUBLISHING_SCOPE],
  );
  await store.audit(ws, `user:${user.id}`, "publishing.channels_discovered", "publishing", provider, { count: channels.length });
  return out;
}

/** Assigns a social account to a brand (null unassigns). Owner/admin only, audited; see Store.setChannelBrand. */
export async function assignChannelBrand(
  store: Store,
  ws: string,
  channelId: string,
  brandId: string | null,
  user: { id: string; role: string },
) {
  if (!["owner", "admin"].includes(user.role))
    throw new DomainError("forbidden", "Only the owner or an admin can assign accounts to brands");
  await store.setChannelBrand(ws, channelId, brandId);
  await store.audit(ws, `user:${user.id}`, "publishing.channel_brand", "publishing_channel", channelId, { brandId });
}

/** Released content posts that can be scheduled: succeeded `content.prepare_post` approvals. */
export async function approvedPosts(store: Store, ws: string) {
  const rows = await store.listApprovals(ws, "succeeded");
  return rows
    .filter((r) => r["toolId"] === CONTENT_SOURCE_TOOL)
    .map((r) => {
      const p = r["payload"] as { channel: string; format: string; text: string };
      return {
        approvalId: String(r["id"]),
        channel: p.channel,
        network: CONTENT_CHANNEL_TO_NETWORK[p.channel],
        format: p.format,
        text: p.text,
        hash: String(r["payloadHash"]),
      };
    });
}

/** The brand rule, stated before the database enforces it: the account must be assigned to the content's own brand. */
export function checkChannelBrand(ch: Record<string, unknown>, contentBrandId: unknown) {
  if (!contentBrandId) throw new DomainError("invalid_input", "This content has no brand; it cannot be scheduled");
  if (!ch["brandId"]) throw new DomainError("invalid_input", "Assign this social account to a brand before scheduling to it");
  if (ch["brandId"] !== contentBrandId)
    throw new DomainError(
      "invalid_input",
      "That account belongs to another brand: a post is published only through its own brand's accounts",
    );
}

/**
 * One approved piece of content goes to one brand's account on one network once. A second live publication of the same
 * approval for the same brand and network through ANOTHER channel (a second account record, a different provider, a
 * Buffer copy of a natively connected account) is refused. Same-channel repeats are refused by publications_one_live.
 */
export async function checkNotLiveElsewhere(store: Store, ws: string, sourceApprovalId: string, ch: Record<string, unknown>) {
  const twins = await store.db.query<{ name: string; provider: string }>(
    `select c.name, c.provider from publications p join publishing_channels c on c.id = p.channel_id and c.workspace_id = p.workspace_id
      where p.workspace_id = $1 and p.source_approval_id = $2 and p.channel_id <> $3 and c.network = $4 and c.brand_id = $5
        and p.status not in ('rejected', 'error', 'canceled') limit 1`,
    [ws, sourceApprovalId, String(ch["id"]), String(ch["network"]), String(ch["brandId"])],
  );
  if (twins[0])
    throw new DomainError(
      "invalid_input",
      `This content is already scheduled or published for this brand on ${PLATFORMS[String(ch["network"])]?.label ?? String(ch["network"])} (through ${twins[0].name}, ${twins[0].provider}); cancel that one first`,
    );
}

/**
 * Creates a publication and its publishing approval in the caller's transaction (either both exist or neither).
 * Validates: released source version, canonical connected channel of the same network, platform rules, time.
 */
export async function requestScheduling(
  d: { store: Store; gateway: ToolGateway; publisher?: Publisher },
  ws: string,
  user: { id: string; role: string },
  req: { sourceApprovalId: string; channelId: string; localTime: string; timezone?: string },
  now = Date.now(),
): Promise<{ publicationId: string; approvalId: string }> {
  const { store, gateway, publisher } = d;
  if (!publisher) throw new DomainError("not_configured", "Publishing is not connected for this workspace");
  const tz = req.timezone || DEFAULT_TIMEZONE;

  const src = await store.getApproval(ws, req.sourceApprovalId);
  if (!src || src["toolId"] !== CONTENT_SOURCE_TOOL || src["status"] !== "succeeded")
    throw new DomainError("invalid_input", "Choose an approved post (its content approval must have succeeded)");
  const content = src["payload"] as { channel: string; format: string; text: string };
  const hash = String(src["payloadHash"]);
  if (payloadHash(content) !== hash) throw new DomainError("tamper", "The approved post does not match its recorded hash");

  const ch = await store.getPublishingChannel(ws, req.channelId);
  if (!ch) throw new DomainError("not_found", "Channel not found");
  if (ch["provider"] !== publisher.provider)
    throw new DomainError("invalid_input", "That channel belongs to a provider that is not active here");
  if (!ch["isCanonical"])
    throw new DomainError("invalid_input", "That account is published through another provider (one canonical provider per account)");
  if (ch["disconnected"]) throw new DomainError("invalid_input", "That channel is disconnected at the provider");
  checkChannelBrand(ch, src["brandId"]);
  await checkNotLiveElsewhere(store, ws, req.sourceApprovalId, ch);
  const network = String(ch["network"]);
  if (CONTENT_CHANNEL_TO_NETWORK[content.channel] !== network)
    throw new DomainError(
      "invalid_input",
      `This post was approved for ${content.channel}, not for ${PLATFORMS[network]?.label ?? network}`,
    );
  if (content.format !== "text") throw new DomainError("invalid_input", "Only text posts can be scheduled in this phase");

  let dueAt: string;
  try {
    dueAt = zonedToUtc(req.localTime, tz);
  } catch (e) {
    throw new DomainError("invalid_input", (e as Error).message);
  }
  const problems = validatePost(network, content.text, { premium: !!ch["premium"], dueAt, now });
  if (problems.length) throw new DomainError("invalid_input", problems.join("; "));

  const publicationId = newId();
  await store.insertPublication({
    id: publicationId,
    workspaceId: ws,
    sourceApprovalId: req.sourceApprovalId,
    contentHash: hash,
    text: content.text,
    channelId: String(ch["id"]),
    dueAt,
    timezone: tz,
    createdBy: `user:${user.id}`,
    brandId: String(src["brandId"]),
  });
  const payload: SchedulePayload = {
    publicationId,
    sourceApprovalId: req.sourceApprovalId,
    contentHash: hash,
    provider: publisher.provider,
    providerChannelId: String(ch["providerChannelId"]),
    channelName: String(ch["name"]),
    network,
    text: content.text,
    dueAt,
    timezone: tz,
  };
  const r = await gateway.invoke({
    workspaceId: ws,
    actor: { id: user.id, kind: "user" },
    toolId: PUBLISH_TOOL,
    input: payload,
    idempotencyKey: `publish:${publicationId}`,
    sourceContext: { kind: "publication", publicationId, delivery: "schedule_via_provider", provider: publisher.provider, timezone: tz },
  });
  if (r.status !== "queued_for_approval")
    throw new DomainError(
      r.status === "denied" ? r.code : "unexpected",
      r.status === "denied" ? r.reason : "Scheduling must wait for approval",
    );
  const linked = await store.transitionPublication(ws, publicationId, ["awaiting_approval"], "awaiting_approval", {
    publishApprovalId: r.approvalId,
  });
  if (!linked) throw new DomainError("bad_state", "Could not link the publication to its approval");
  await store.audit(ws, `user:${user.id}`, "publication.requested", "publication", publicationId, {
    channel: network,
    dueAt,
    approvalId: r.approvalId,
  });
  return { publicationId, approvalId: r.approvalId };
}

/** A publication whose approval was rejected or expired is closed, so the same post can be requested again. */
export async function closeDeclinedPublications(store: Store, ws: string): Promise<number> {
  let n = 0;
  for (const p of await store.listPublications(ws)) {
    if (p["status"] !== "awaiting_approval" || !p["publishApprovalId"]) continue;
    const a = await store.getApproval(ws, String(p["publishApprovalId"]));
    if (a && ["rejected", "expired"].includes(String(a["status"])))
      if (
        await store.transitionPublication(ws, String(p["id"]), ["awaiting_approval"], "rejected", {
          providerError: `approval ${a["status"]}`,
        })
      )
        n++;
  }
  return n;
}

export interface SyncTarget {
  id: string;
  kind: "status" | "find";
  status: string;
  providerPostId?: string;
  providerChannelId: string;
  text: string;
  dueAt: string;
}
export type SyncResult =
  { target: SyncTarget; post: import("@aaf/integrations").ProviderPost | null } | { target: SyncTarget; error: string };

/** Step 1 (in a transaction): what to check. Also closes publications whose approval was rejected or expired. */
export async function collectSyncTargets(store: Store, ws: string, provider: string | undefined) {
  const closed = await closeDeclinedPublications(store, ws);
  const targets: SyncTarget[] = [];
  if (provider)
    for (const p of await store.listPublications(ws)) {
      if (p["provider"] !== provider) continue;
      const status = String(p["status"]);
      const ch = await store.getPublishingChannel(ws, String(p["channelId"]));
      const base = {
        id: String(p["id"]),
        status,
        providerChannelId: String(ch?.["providerChannelId"] ?? ""),
        text: String(p["text"]),
        dueAt: String(p["dueAt"]),
      };
      if (status === "scheduled" && p["providerPostId"])
        targets.push({ ...base, kind: "status", providerPostId: String(p["providerPostId"]) });
      else if (status === "unknown_outcome") targets.push({ ...base, kind: "find" });
    }
  return { closed, targets };
}

/** Step 2 (NO database transaction open): read the provider. Read-only at the provider. */
export async function fetchProviderStates(publisher: Publisher, targets: SyncTarget[]): Promise<SyncResult[]> {
  const out: SyncResult[] = [];
  for (const t of targets) {
    try {
      const post =
        t.kind === "status"
          ? await publisher.getPost(t.providerPostId!)
          : await publisher.findPost({ channelId: t.providerChannelId, text: t.text, dueAt: t.dueAt });
      out.push({ target: t, post });
    } catch (e) {
      out.push({ target: t, error: (e as Error).message });
    }
  }
  return out;
}

/**
 * Step 3 (in a transaction): record what the provider reported. Compare-and-set on the status read in step 1, so a
 * publication that changed meanwhile is left alone. An unknown outcome whose post exists is adopted (the approval should
 * then be reconciled as delivered).
 */
export async function applySyncResults(store: Store, ws: string, results: SyncResult[]) {
  const report = { checked: results.length, updated: 0, errors: [] as string[] };
  for (const r of results) {
    const t = r.target;
    if ("error" in r) {
      report.errors.push(`${t.id}: ${r.error}`);
      continue;
    }
    const post = r.post;
    if (t.kind === "status" && post) {
      const to = post.state === "sent" ? "sent" : post.state === "error" ? "error" : "scheduled";
      const ok = await store.transitionPublication(ws, t.id, [t.status], to, {
        providerStatus: post.rawStatus,
        synced: true,
        ...(to === "error" ? { providerError: post.error ?? "error at provider" } : {}),
      });
      if (ok && to !== t.status) report.updated++;
    } else if (t.kind === "find") {
      if (
        post &&
        (await store.transitionPublication(ws, t.id, [t.status], post.state === "sent" ? "sent" : "scheduled", {
          providerPostId: post.providerPostId,
          providerStatus: post.rawStatus,
          providerError: "Found at the provider after an unclear answer; reconcile the approval as delivered",
          synced: true,
        }))
      )
        report.updated++;
      else await store.transitionPublication(ws, t.id, [t.status], t.status, { synced: true });
    }
  }
  return report;
}

/** All three steps on one store (tests and jobs that do not hold a pooled request transaction). */
export async function syncPublications(store: Store, ws: string, publisher: Publisher | undefined) {
  const { closed, targets } = await collectSyncTargets(store, ws, publisher?.provider);
  if (!publisher) return { checked: 0, updated: 0, closed, errors: [] as string[] };
  return { closed, ...(await applySyncResults(store, ws, await fetchProviderStates(publisher, targets))) };
}
