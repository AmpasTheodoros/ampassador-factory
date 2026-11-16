/**
 * OAuth connect flows, ported from simply-clone src/tracker/social/oauth.ts (2026-11-16): the platform's own login, code
 * exchange, long-lived tokens and account discovery. AAF stores the result sealed per brand (social_credentials).
 */
import { GOOGLE_TOKEN, GRAPH, LINKEDIN, THREADS, YOUTUBE } from "./adapters";
import { type FetchLike, requestJson } from "./http";
import type { LinkedInConnection, MetaConnection, ThreadsConnection, YouTubeConnection } from "./vault";

/**
 * "Connect" login for the publishing accounts. The owner signs in on the
 * platform's own page; the callback swaps the code for long-lived tokens and
 * the ids the publisher needs. Nothing here prints or logs a token.
 */
export type OAuthPlatform = "meta" | "threads" | "linkedin" | "youtube";
export const OAUTH_PLATFORMS: OAuthPlatform[] = ["meta", "threads", "linkedin", "youtube"];

/** Scopes the publisher needs on each platform. */
export const OAUTH_SCOPES: Record<OAuthPlatform, string> = {
  meta: "pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management",
  threads: "threads_basic,threads_content_publish",
  linkedin: "openid profile w_member_social",
  youtube: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
};

export type OAuthApp = { clientId?: string; clientSecret?: string; configId?: string };

export function oauthApp(platform: OAuthPlatform, env: Record<string, string | undefined>): OAuthApp {
  const v = (k: string) => env[k]?.trim() || undefined;
  if (platform === "meta") return { clientId: v("META_APP_ID"), clientSecret: v("META_APP_SECRET"), configId: v("META_CONFIG_ID") };
  if (platform === "threads") return { clientId: v("THREADS_APP_ID"), clientSecret: v("THREADS_APP_SECRET") };
  if (platform === "youtube") return { clientId: v("GOOGLE_OAUTH_CLIENT_ID"), clientSecret: v("GOOGLE_OAUTH_CLIENT_SECRET") };
  return { clientId: v("LINKEDIN_CLIENT_ID"), clientSecret: v("LINKEDIN_CLIENT_SECRET") };
}

/** Which settings are missing for a platform's login, by name. */
export function missingSettings(platform: OAuthPlatform, app: OAuthApp): string[] {
  const names: Record<OAuthPlatform, [string, string]> = {
    meta: ["META_APP_ID", "META_APP_SECRET"],
    threads: ["THREADS_APP_ID", "THREADS_APP_SECRET"],
    linkedin: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
    youtube: ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"],
  };
  const out: string[] = [];
  if (!app.clientId) out.push(names[platform][0]);
  if (!app.clientSecret) out.push(names[platform][1]);
  return out;
}

/**
 * The site's public origin for redirect URLs: TRACKER_PUBLIC_URL when set,
 * else the forwarded host. On Vercel `req.url` is not reliably the public
 * address, and a redirect_uri that differs by one character is refused.
 */
export function publicOrigin(req: Request, configured?: string): string {
  if (configured) return configured.replace(/\/+$/, "");
  const url = new URL(req.url);
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? url.protocol.replace(":", "");
  const host = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? req.headers.get("host") ?? url.host;
  return `${proto}://${host}`;
}

/** Same paths the retired SimplyClone app used, so redirect URLs already registered with Meta and LinkedIn keep working. */
export function redirectUri(origin: string, platform: OAuthPlatform): string {
  return `${origin}/api/social/${platform}/callback`;
}

export function authorizeUrl(platform: OAuthPlatform, app: OAuthApp, redirect: string, state: string): string {
  if (platform === "meta") {
    const p = new URLSearchParams({ client_id: app.clientId ?? "", redirect_uri: redirect, state, response_type: "code" });
    // Facebook Login for Business: permissions come from the configuration; a raw scope is rejected.
    if (app.configId) p.set("config_id", app.configId);
    else p.set("scope", OAUTH_SCOPES.meta);
    return `https://www.facebook.com/v25.0/dialog/oauth?${p}`;
  }
  if (platform === "threads") {
    const p = new URLSearchParams({ client_id: app.clientId ?? "", redirect_uri: redirect, scope: OAUTH_SCOPES.threads, response_type: "code", state });
    return `https://threads.net/oauth/authorize?${p}`;
  }
  if (platform === "youtube") {
    // offline + consent: Google returns a refresh token only then, and the VPS needs one.
    const p = new URLSearchParams({ client_id: app.clientId ?? "", redirect_uri: redirect, response_type: "code", scope: OAUTH_SCOPES.youtube, access_type: "offline", prompt: "consent", include_granted_scopes: "true", state });
    return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
  }
  const p = new URLSearchParams({ response_type: "code", client_id: app.clientId ?? "", redirect_uri: redirect, state, scope: OAUTH_SCOPES.linkedin });
  return `https://www.linkedin.com/oauth/v2/authorization?${p}`;
}

const enc = encodeURIComponent;
const inDays = (seconds: number | undefined) => (seconds ? new Date(Date.now() + seconds * 1000).toISOString() : undefined);

type Page = { id: string; name: string; access_token?: string; instagram_business_account?: { id: string; username?: string } };

/** Meta: code → long-lived user token → the Page (and its Instagram account) to publish to. */
export async function completeMeta(f: FetchLike, app: OAuthApp, redirect: string, code: string, pinnedPageId?: string): Promise<MetaConnection> {
  const short = await requestJson<{ access_token: string }>(
    f,
    "meta",
    `${GRAPH}/oauth/access_token?client_id=${enc(app.clientId ?? "")}&redirect_uri=${enc(redirect)}&client_secret=${enc(app.clientSecret ?? "")}&code=${enc(code)}`,
  );
  const long = await requestJson<{ access_token: string; expires_in?: number }>(
    f,
    "meta",
    `${GRAPH}/oauth/access_token?grant_type=fb_exchange_token&client_id=${enc(app.clientId ?? "")}&client_secret=${enc(app.clientSecret ?? "")}&fb_exchange_token=${enc(short.body.access_token)}`,
  );
  const userToken = long.body.access_token;
  const pages = await requestJson<{ data: Page[] }>(
    f,
    "meta",
    `${GRAPH}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username}&access_token=${enc(userToken)}`,
  );
  const page = choosePage(pages.body.data, pinnedPageId);
  if (!page.access_token) throw new Error(`no Page token for "${page.name}": the login did not grant pages_manage_posts on it`);
  return {
    pageId: page.id,
    pageName: page.name,
    pageToken: page.access_token,
    userToken,
    instagramUserId: page.instagram_business_account?.id,
    instagramUsername: page.instagram_business_account?.username,
    connectedAt: new Date().toISOString(),
    expiresAt: inDays(long.body.expires_in),
  };
}

/** The Page to publish to: the pinned one, else the only one, else the only one with Instagram linked. */
export function choosePage(pages: Page[], pinnedPageId?: string): Page {
  if (pinnedPageId) {
    const p = pages.find((x) => x.id === pinnedPageId);
    if (!p) throw new Error("the login did not include the Page set in FACEBOOK_PAGE_ID");
    return p;
  }
  if (pages.length === 1) return pages[0]!;
  const withIg = pages.filter((p) => p.instagram_business_account);
  if (withIg.length === 1) return withIg[0]!;
  if (pages.length === 0) throw new Error("the login did not grant any Facebook Page");
  throw new Error(`several Pages were granted (${pages.map((p) => p.name).join(", ")}); connect again and select only one`);
}

/** Threads: code → short token → 60-day token, plus the account id. */
export async function completeThreads(f: FetchLike, app: OAuthApp, redirect: string, code: string): Promise<ThreadsConnection> {
  const short = await requestJson<{ access_token: string; user_id?: string | number }>(f, "threads", "https://graph.threads.net/oauth/access_token", {
    method: "POST",
    body: new URLSearchParams({ client_id: app.clientId ?? "", client_secret: app.clientSecret ?? "", grant_type: "authorization_code", redirect_uri: redirect, code }),
  });
  const long = await requestJson<{ access_token: string; expires_in?: number }>(
    f,
    "threads",
    `https://graph.threads.net/access_token?grant_type=th_exchange_token&client_secret=${enc(app.clientSecret ?? "")}&access_token=${enc(short.body.access_token)}`,
  );
  const me = await requestJson<{ id: string; username: string }>(f, "threads", `${THREADS}/me?fields=id,username&access_token=${enc(long.body.access_token)}`);
  return { userId: me.body.id, username: me.body.username, token: long.body.access_token, connectedAt: new Date().toISOString(), expiresAt: inDays(long.body.expires_in) };
}

/** LinkedIn: code → member token (about 60 days), plus the member URN. */
export async function completeLinkedIn(f: FetchLike, app: OAuthApp, redirect: string, code: string): Promise<LinkedInConnection> {
  const tok = await requestJson<{ access_token: string; expires_in?: number; scope?: string }>(f, "linkedin", "https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: app.clientId ?? "", client_secret: app.clientSecret ?? "", redirect_uri: redirect }),
  });
  if (tok.body.scope && !tok.body.scope.includes("w_member_social")) throw new Error("the login did not grant w_member_social (posting)");
  const me = await requestJson<{ sub: string; name?: string }>(f, "linkedin", `${LINKEDIN}/v2/userinfo`, { headers: { Authorization: `Bearer ${tok.body.access_token}` } });
  return {
    personUrn: `urn:li:person:${me.body.sub}`,
    name: me.body.name ?? "LinkedIn member",
    token: tok.body.access_token,
    connectedAt: new Date().toISOString(),
    expiresAt: inDays(tok.body.expires_in),
  };
}

/** YouTube: code -> refresh token (kept) + the channel it can upload to. */
export async function completeYouTube(f: FetchLike, app: OAuthApp, redirect: string, code: string): Promise<YouTubeConnection> {
  const tok = await requestJson<{ access_token: string; refresh_token?: string; scope?: string }>(f, "youtube", GOOGLE_TOKEN, {
    method: "POST",
    body: new URLSearchParams({ code, client_id: app.clientId ?? "", client_secret: app.clientSecret ?? "", redirect_uri: redirect, grant_type: "authorization_code" }),
  });
  if (!tok.body.refresh_token) throw new Error("Google returned no refresh token; remove the app under myaccount.google.com/permissions and connect again");
  if (tok.body.scope && !tok.body.scope.includes("youtube.upload")) throw new Error("the login did not grant youtube.upload");
  const ch = await requestJson<{ items?: { id: string; snippet?: { title?: string; customUrl?: string } }[] }>(f, "youtube", `${YOUTUBE}/channels?part=snippet&mine=true`, {
    headers: { Authorization: `Bearer ${tok.body.access_token}` },
  });
  const item = ch.body.items?.[0];
  if (!item) throw new Error("this Google account has no YouTube channel");
  return {
    channelId: item.id,
    channelTitle: item.snippet?.title ?? item.id,
    handle: item.snippet?.customUrl,
    refreshToken: tok.body.refresh_token,
    connectedAt: new Date().toISOString(),
  };
}
