import { DomainError, newId } from "@aaf/core";
import type { Queryable, Row } from "@aaf/database";
import type { PublicationMediaService } from "@aaf/tools";
import type { MediaStore } from "./media";

/**
 * Provider-facing copies of approved videos (publication_assets).
 *
 * Retention (never delete what a provider may still fetch):
 *  - while the publication is awaiting approval, scheduling, scheduled or has an UNKNOWN outcome: kept, no deadline;
 *  - once the provider reports it sent: kept 7 more days (grace for late fetches), then deleted;
 *  - when scheduling failed or was refused: kept 1 day (for diagnosis), then deleted;
 *  - an owner/admin may revoke a copy at any time (the provider will then fail to fetch it).
 */
export const SENT_GRACE_DAYS = 7;
export const FAILED_GRACE_DAYS = 1;
const KEEP = ["awaiting_approval", "scheduling", "scheduled", "unknown_outcome"];

/** The live provider-facing copy of a publication's approved video (null once revoked or deleted). */
export const activeAssetFor = async (q: Queryable, ws: string, publicationId: string): Promise<Row | undefined> =>
  (
    await q.query(`select * from publication_assets where workspace_id=$1 and publication_id=$2 and status='active'`, [ws, publicationId])
  )[0];

/**
 * `verifyUrl` checks the new public copy the way the provider will fetch it (no credentials, no redirect, video/mp4,
 * exact size); any problem removes the copy and stops before the provider is called.
 */
export function publicationMediaService(
  q: Queryable,
  media: MediaStore,
  verifyUrl?: (url: string, bytes: number) => Promise<string[]>,
): PublicationMediaService {
  return {
    async ensureAsset(a) {
      const existing = await activeAssetFor(q, a.workspaceId, a.publicationId);
      if (existing) {
        if (existing["sha256"] !== a.sha256) throw new DomainError("permanent", "This publication already has a different video asset");
        return { url: String(existing["publicUrl"]) }; // a retry after a lost answer reuses the same URL
      }
      const r = (await q.query(`select * from factory_renders where workspace_id=$1 and id=$2`, [a.workspaceId, a.renderId]))[0];
      if (!r || r["status"] !== "succeeded" || r["sha256"] !== a.sha256 || !r["storageKey"])
        throw new DomainError("permanent", "The approved render is not available in storage");
      if (r["storageBackend"] && r["storageBackend"] !== media.backend)
        throw new DomainError(
          "permanent",
          `The render is stored in "${r["storageBackend"]}" but this server publishes from "${media.backend}"`,
        );
      const pub = await media.publish(String(r["storageKey"]), a.sha256, `${a.sha256.slice(0, 16)}.mp4`);
      const problems = verifyUrl ? await verifyUrl(pub.url, pub.bytes) : [];
      if (problems.length) {
        await media.unpublish(pub.bucket, pub.key).catch(() => undefined);
        throw new DomainError("upload_failed", `The provider could not fetch this video: ${problems.join("; ")}`);
      }
      await q.query(
        `insert into publication_assets(id,workspace_id,publication_id,render_id,sha256,bytes,backend,bucket,object_key,public_url,created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [newId(), a.workspaceId, a.publicationId, a.renderId, a.sha256, pub.bytes, media.backend, pub.bucket, pub.key, pub.url, a.by],
      );
      return { url: pub.url };
    },
    async markOutcome(a) {
      if (a.outcome === "failed")
        await q.query(
          `update publication_assets set retain_until=now() + make_interval(days => $3), reason='scheduling failed' where workspace_id=$1 and publication_id=$2 and status='active'`,
          [a.workspaceId, a.publicationId, FAILED_GRACE_DAYS],
        );
      else
        await q.query(
          `update publication_assets set retain_until=null, reason=$3 where workspace_id=$1 and publication_id=$2 and status='active'`,
          [
            a.workspaceId,
            a.publicationId,
            a.outcome === "unknown" ? "outcome unknown: kept until reconciled" : "scheduled: kept until the provider reports the result",
          ],
        );
    },
  };
}

/** After a status sync: start the grace period of assets whose publication outcome is now known. */
export async function settleAssetRetention(q: Queryable, ws: string) {
  await q.query(
    `update publication_assets a set retain_until=now() + make_interval(days => $2), reason='sent: grace for late provider fetches'
     from publications p where a.workspace_id=$1 and p.id=a.publication_id and a.status='active' and a.retain_until is null and p.status='sent'`,
    [ws, SENT_GRACE_DAYS],
  );
  await q.query(
    `update publication_assets a set retain_until=now() + make_interval(days => $2), reason='publication '||p.status
     from publications p where a.workspace_id=$1 and p.id=a.publication_id and a.status='active' and a.retain_until is null and p.status in ('error','rejected','canceled')`,
    [ws, FAILED_GRACE_DAYS],
  );
}

/**
 * Deletes copies whose grace period ended and whose publication can no longer need them. Never touches a publication
 * that is still pending, scheduled or has an unknown outcome, whatever its deadline says.
 */
export async function assetsDueForCleanup(q: Queryable, ws: string): Promise<Row[]> {
  return q.query(
    `select a.* from publication_assets a join publications p on p.id=a.publication_id
     where a.workspace_id=$1 and a.status='active' and a.retain_until is not null and a.retain_until < now() and not (p.status = any($2::text[]))`,
    [ws, KEEP],
  );
}
export async function markAssetGone(q: Queryable, ws: string, id: string, status: "deleted" | "revoked", reason: string) {
  await q.query(
    `update publication_assets set status=$3, reason=$4, deleted_at=case when $3='deleted' then now() else deleted_at end, revoked_at=case when $3='revoked' then now() else revoked_at end
     where workspace_id=$1 and id=$2 and status='active'`,
    [ws, id, status, reason],
  );
}
export async function getAsset(q: Queryable, ws: string, id: string): Promise<Row | undefined> {
  return (await q.query(`select * from publication_assets where workspace_id=$1 and id=$2`, [ws, id]))[0];
}
export async function listAssets(q: Queryable, ws: string): Promise<Row[]> {
  return q.query(`select * from publication_assets where workspace_id=$1 order by created_at desc`, [ws]);
}
