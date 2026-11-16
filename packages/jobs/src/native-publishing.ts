import { DomainError } from "@aaf/core";
import type { Store } from "@aaf/database";
import { native, destinationOfNetwork, type Destination } from "@aaf/integrations";
import { activeAssetFor } from "@aaf/factory";
import { enqueue } from "./queue";

/**
 * Native publishing: AAF publishes an approved, scheduled video at its due time with the brand's own connected account,
 * using the adapters ported from the SimplyClone tracker. Only the destinations with a native adapter qualify:
 * Facebook, Instagram, Threads, LinkedIn and YouTube. Switched on per deployment with AAF_NATIVE_PUBLISHING=1 and a
 * 32-byte AAF_CREDENTIALS_KEY; otherwise the publish tool refuses native channels like any unconfigured provider.
 */
export const NATIVE_DESTINATIONS: Destination[] = ["facebook", "instagram", "threads", "linkedin", "youtube"];
export const NATIVE_JOB = "publish.native";

export function nativePublishingEnabled(env: Record<string, string | undefined>): boolean {
  return env["AAF_NATIVE_PUBLISHING"] === "1" && !!env["AAF_CREDENTIALS_KEY"];
}

/** The scheduler the publish tool calls after approval: one due-time job, one attempt (never resent blindly). */
export function nativeScheduler(store: Store) {
  return {
    async schedule(o: { workspaceId: string; publicationId: string; dueAt: string; by: string }) {
      await enqueue(store.db, o.workspaceId, {
        type: NATIVE_JOB,
        input: { publicationId: o.publicationId },
        idempotencyKey: `native:${o.publicationId}`,
        createdBy: o.by,
        runAt: new Date(o.dueAt),
        maxAttempts: 1,
      });
    },
  };
}

/** The per-publication native state in the database, loaded once and written through before every next call. */
class DbStateStore implements native.StateStore {
  private s: native.PlatformState;
  constructor(
    private store: Store,
    private ws: string,
    private publicationId: string,
    private destination: native.Platform,
    row: Record<string, unknown> | undefined,
  ) {
    this.s = row
      ? {
          status: String(row["status"]) as native.PlatformStatus,
          step: (row["step"] as string | null) ?? undefined,
          ids: (row["ids"] as Record<string, string>) ?? {},
          postId: (row["postId"] as string | null) ?? undefined,
          permalink: (row["permalink"] as string | null) ?? undefined,
          error: (row["error"] as string | null) ?? undefined,
          attempts: Number(row["attempts"] ?? 0),
          updatedAt: String(row["updatedAt"]),
        }
      : { status: "pending", ids: {}, attempts: 0, updatedAt: new Date().toISOString() };
  }
  platform(): native.PlatformState {
    return this.s;
  }
  async update(_p: native.Platform, patch: Partial<native.PlatformState>) {
    Object.assign(this.s, patch, { updatedAt: new Date().toISOString() });
    await this.store.saveNativeState(this.ws, this.publicationId, this.destination, this.s);
    return this.s;
  }
}

type Conn = native.MetaConnection | native.ThreadsConnection | native.LinkedInConnection | native.YouTubeConnection;
const connectionKey = (d: native.Platform) => (d === "facebook" || d === "instagram" ? "meta" : d) as keyof native.Connections;

/**
 * Runs one native publication. Safe to call more than once: a published or uncertain destination is not touched again,
 * an interrupted upload resumes from its saved ids, and an unclear final answer leaves the publication `unknown_outcome`
 * for a person to check, never resent.
 */
export async function runNativePublication(
  store: Store,
  ws: string,
  publicationId: string,
  deps: {
    env: Record<string, string | undefined>;
    fetch?: native.FetchLike;
    now?: Date;
    loadVideo?: (url: string) => Promise<Uint8Array>;
    /** tests only: a local media double serves http; providers always get an HTTPS URL (the spec refuses anything else) */
    publicUrl?: (url: string) => string;
  },
): Promise<{ status: string; detail: string }> {
  const pub = await store.getPublication(ws, publicationId);
  if (!pub) throw new DomainError("permanent_not_found", "publication not found");
  if (pub["status"] !== "scheduled") return { status: String(pub["status"]), detail: "not waiting to be published natively" };
  const ch = await store.getPublishingChannel(ws, String(pub["channelId"]));
  if (!ch || ch["provider"] !== "native") throw new DomainError("permanent", "not a native channel");
  if (ch["brandId"] !== pub["brandId"]) throw new DomainError("permanent", "cross_brand: the channel belongs to another brand");
  const destination = destinationOfNetwork(String(ch["network"]));
  if (!destination || !NATIVE_DESTINATIONS.includes(destination)) throw new DomainError("permanent", `no native adapter for ${ch["network"]}`);
  const platform = destination as native.Platform;
  if (!pub["mediaRenderId"]) throw new DomainError("permanent", "native publishing covers approved videos only");

  // the brand's own tokens, unsealed only here (bound to this workspace and channel)
  const cred = await store.sealedCredentials(ws, String(ch["id"]));
  if (!cred || cred["brandId"] !== pub["brandId"]) throw new DomainError("permanent", "the account is not connected for this brand");
  const key = native.credentialsKey(deps.env);
  const conn = native.unseal<Conn>(key, String(cred["sealed"]), `${ws}:${ch["id"]}`);
  const creds = native.credentialsFromConnections({ [connectionKey(platform)]: conn } as native.Connections);
  creds.googleClientId = deps.env["GOOGLE_OAUTH_CLIENT_ID"];
  creds.googleClientSecret = deps.env["GOOGLE_OAUTH_CLIENT_SECRET"];

  // the exact approved file, at its provider-facing public URL
  const asset = await activeAssetFor(store.db, ws, publicationId);
  if (!asset) throw new DomainError("permanent", "the public copy of the approved video is missing");
  const approval = pub["publishApprovalId"] ? await store.getApproval(ws, String(pub["publishApprovalId"])) : undefined;
  const text = String(pub["text"]);
  const title = text.split("\n")[0]!.slice(0, 100);
  const spec = native.socialPostSpec.parse({
    id: `pub-${publicationId.slice(0, 8)}`,
    videoUrl: deps.publicUrl ? deps.publicUrl(String(asset["publicUrl"])) : String(asset["publicUrl"]),
    videoSha256: String(pub["mediaSha256"]),
    videoBytes: Number(asset["bytes"]),
    scheduledAt: new Date(String(pub["dueAt"])).toISOString().replace("Z", "+00:00"),
    approvedBy: String(approval?.["decidedBy"] ?? "approval"),
    approvedAt: new Date(String(approval?.["decidedAt"] ?? pub["createdAt"])).toISOString().replace("Z", "+00:00"),
    platforms: {
      [platform]:
        platform === "facebook"
          ? { description: text }
          : platform === "instagram"
            ? { caption: text }
            : platform === "threads"
              ? { text }
              : platform === "linkedin"
                ? { commentary: text }
                : { title, description: text, containsSyntheticMedia: true },
    },
  });

  const state = new DbStateStore(store, ws, publicationId, platform, await store.getNativeState(ws, publicationId));
  const fetchImpl = deps.fetch ?? fetch;
  const r = await native.runPublish(spec, {
    fetch: fetchImpl,
    creds,
    store: state,
    log: () => undefined,
    now: deps.now ?? new Date(),
    only: [platform],
    loadVideo: async () =>
      deps.loadVideo ? deps.loadVideo(spec.videoUrl) : new Uint8Array(await (await fetchImpl(spec.videoUrl)).arrayBuffer()),
  });
  if (r.window !== "open") return { status: "scheduled", detail: `publish window is ${r.window}` };
  const s = state.platform();
  if (s.status === "published") {
    await store.transitionPublication(ws, publicationId, ["scheduled"], "sent", {
      providerPostId: s.postId ?? s.ids["containerId"],
      providerStatus: s.permalink ? `published ${s.permalink}` : "published",
      providerError: null,
      synced: true,
    });
    return { status: "sent", detail: s.permalink ?? "published" };
  }
  if (s.status === "uncertain") {
    await store.transitionPublication(ws, publicationId, ["scheduled"], "unknown_outcome", {
      providerError: `Outcome unknown: ${s.error ?? "the final publish call got no answer"}. Check the account before anything is resent.`,
    });
    return { status: "unknown_outcome", detail: s.error ?? "" };
  }
  await store.transitionPublication(ws, publicationId, ["scheduled"], "error", { providerError: s.error ?? "failed" });
  return { status: "error", detail: s.error ?? "failed" };
}
