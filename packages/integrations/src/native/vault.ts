import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { SocialCredentials } from "./adapters";

/**
 * Connected-account shapes, ported from simply-clone src/tracker/social/vault.ts (2026-11-16). The tracker kept them as
 * one JSON file in a private Vercel Blob store; AAF keeps each one sealed per brand and channel in its own database
 * (social_credentials, migration 0016), so the Blob read/write functions are not ported. Never sent to the browser.
 */

export type MetaConnection = {
  pageId: string;
  pageName: string;
  pageToken: string;
  userToken: string;
  instagramUserId?: string;
  instagramUsername?: string;
  connectedAt: string;
  expiresAt?: string;
};
export type ThreadsConnection = { userId: string; username: string; token: string; connectedAt: string; expiresAt?: string };
export type LinkedInConnection = { personUrn: string; name: string; token: string; connectedAt: string; expiresAt?: string };

/** Google refresh tokens have no fixed expiry, except while the OAuth consent screen is in "Testing" (then 7 days). */
export type YouTubeConnection = { channelId: string; channelTitle: string; handle?: string; refreshToken: string; connectedAt: string };

export type Connections = { meta?: MetaConnection; threads?: ThreadsConnection; linkedin?: LinkedInConnection; youtube?: YouTubeConnection };

/** What the settings page may show: names and dates, no tokens. */
export type ConnectionSummary = { platform: keyof Connections; account: string; connectedAt: string; expiresAt?: string };

export function summarize(c: Connections): ConnectionSummary[] {
  const out: ConnectionSummary[] = [];
  if (c.meta) {
    const ig = c.meta.instagramUsername ? ` + Instagram @${c.meta.instagramUsername}` : c.meta.instagramUserId ? " + Instagram" : " (no Instagram linked)";
    out.push({ platform: "meta", account: `Facebook Page "${c.meta.pageName}"${ig}`, connectedAt: c.meta.connectedAt, expiresAt: c.meta.expiresAt });
  }
  if (c.threads) out.push({ platform: "threads", account: `@${c.threads.username}`, connectedAt: c.threads.connectedAt, expiresAt: c.threads.expiresAt });
  if (c.linkedin) out.push({ platform: "linkedin", account: c.linkedin.name, connectedAt: c.linkedin.connectedAt, expiresAt: c.linkedin.expiresAt });
  if (c.youtube) out.push({ platform: "youtube", account: `${c.youtube.channelTitle}${c.youtube.handle ? ` (${c.youtube.handle})` : ""}`, connectedAt: c.youtube.connectedAt });
  return out;
}

/** Connected accounts as publisher credentials. */
export function credentialsFromConnections(c: Connections): SocialCredentials {
  return {
    facebookPageId: c.meta?.pageId,
    facebookPageToken: c.meta?.pageToken,
    instagramUserId: c.meta?.instagramUserId,
    metaUserToken: c.meta?.userToken,
    threadsUserId: c.threads?.userId,
    threadsToken: c.threads?.token,
    linkedinToken: c.linkedin?.token,
    linkedinPersonUrn: c.linkedin?.personUrn,
    youtubeRefreshToken: c.youtube?.refreshToken,
  };
}

/** Values set explicitly (e.g. env overrides) win over connected ones. */
export function mergeCredentials(base: SocialCredentials, override: SocialCredentials): SocialCredentials {
  const out = { ...base };
  for (const [k, v] of Object.entries(override) as [keyof SocialCredentials, string | undefined][]) if (v) out[k] = v;
  return out;
}

// ---------------------------------------------------------------- sealing (AAF)

/**
 * AES-256-GCM sealing of a connection's tokens with AAF_CREDENTIALS_KEY (32 bytes, base64). The key lives on the server,
 * the sealed value in the database; neither alone reveals a token. Format: v1.<iv>.<tag>.<ciphertext>, base64url.
 */
export function credentialsKey(env: Record<string, string | undefined>): Buffer {
  const raw = env["AAF_CREDENTIALS_KEY"];
  if (!raw) throw new Error("AAF_CREDENTIALS_KEY is not set: social accounts cannot be connected without it");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("AAF_CREDENTIALS_KEY must be 32 bytes, base64-encoded");
  return key;
}
export function seal(key: Buffer, value: unknown, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}
/** Opens a sealed value. `aad` binds it to its row (workspace, channel): a value copied to another row does not open. */
export function unseal<T>(key: Buffer, sealed: string, aad: string): T {
  const [v, iv, tag, body] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !body) throw new Error("unknown sealed credential format");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8")) as T;
}
