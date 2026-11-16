import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { timingSafeEqual } from "node:crypto";
import { native } from "@aaf/integrations";
import { nativePublishingEnabled } from "@aaf/jobs";
import { withApp } from "@/lib/runtime";
import { runtimeEnv } from "@/lib/services";

export const dynamic = "force-dynamic";
const OAUTH_COOKIE = "aaf_social_oauth";
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Finishes connecting a social account for the brand chosen when the connection started: exchanges the code, finds the
 * real account (Facebook Page and its linked Instagram account, Threads profile, LinkedIn member, YouTube channel), and
 * stores each as a native channel of that brand with its tokens sealed to that workspace and channel. Nothing publishes.
 */
export async function GET(req: Request, ctx: { params: Promise<{ platform: string }> }) {
  const { platform } = await ctx.params;
  const url = new URL(req.url);
  const env = runtimeEnv() as Record<string, string | undefined>;
  const jar = await cookies();
  const raw = jar.get(OAUTH_COOKIE)?.value;
  jar.delete(OAUTH_COOKIE);
  const done = (q: string) => NextResponse.redirect(new URL(`/brands?${q}`, req.url));
  const fail = (m: string) => done(`error=${encodeURIComponent(m.slice(0, 300))}`);
  if (url.searchParams.get("error")) return fail(`The platform refused the login: ${url.searchParams.get("error_description") ?? url.searchParams.get("error")}`);
  let st: { s: string; p: native.OAuthPlatform; b: string };
  try {
    st = JSON.parse(raw ?? "");
  } catch {
    return fail("The connection expired; start it again from Brands & accounts");
  }
  if (st.p !== platform || !same(st.s, url.searchParams.get("state") ?? "")) return fail("The login did not match the connection that was started");
  if (!nativePublishingEnabled(env)) return fail("Native publishing is off");
  const code = url.searchParams.get("code") ?? "";
  const app = native.oauthApp(st.p, env);
  const redirect = native.redirectUri(native.publicOrigin(req, env["AAF_APP_ORIGIN"]), st.p);
  try {
    const key = native.credentialsKey(env);
    // the tokens come from the platform's own login; the accounts are what the platform says they are
    const accounts: { destination: string; network: string; accountId: string; accountName: string; scopes: string[]; expiresAt?: string; value: unknown }[] = [];
    if (st.p === "meta") {
      const c = await native.completeMeta(fetch, app, redirect, code);
      const scopes = native.OAUTH_SCOPES.meta.split(",");
      accounts.push({ destination: "facebook", network: "facebook", accountId: c.pageId, accountName: c.pageName, scopes, expiresAt: c.expiresAt, value: c });
      if (c.instagramUserId)
        accounts.push({
          destination: "instagram",
          network: "instagram",
          accountId: c.instagramUserId,
          accountName: c.instagramUsername ? `@${c.instagramUsername}` : "Instagram",
          scopes,
          expiresAt: c.expiresAt,
          value: c,
        });
    } else if (st.p === "threads") {
      const c = await native.completeThreads(fetch, app, redirect, code);
      accounts.push({ destination: "threads", network: "threads", accountId: c.userId, accountName: `@${c.username}`, scopes: native.OAUTH_SCOPES.threads.split(","), expiresAt: c.expiresAt, value: c });
    } else if (st.p === "linkedin") {
      const c = await native.completeLinkedIn(fetch, app, redirect, code);
      accounts.push({ destination: "linkedin", network: "linkedin", accountId: c.personUrn, accountName: c.name, scopes: native.OAUTH_SCOPES.linkedin.split(" "), expiresAt: c.expiresAt, value: c });
    } else {
      const c = await native.completeYouTube(fetch, app, redirect, code);
      accounts.push({ destination: "youtube", network: "youtube", accountId: c.channelId, accountName: c.channelTitle, scopes: native.OAUTH_SCOPES.youtube.split(" "), value: c });
    }
    const names = await withApp(
      async (a) => {
        if (!["owner", "admin"].includes(a.role)) throw new Error("Only the owner or an admin can connect accounts");
        if (!(await a.store.getBrand(a.workspaceId, st.b))) throw new Error("That brand is not in this workspace");
        for (const acc of accounts) {
          await a.store.upsertNativeAccount(
            a.workspaceId,
            { brandId: st.b, destination: acc.destination, network: acc.network, accountId: acc.accountId, accountName: acc.accountName, scopes: acc.scopes, expiresAt: acc.expiresAt ?? null, by: `user:${a.user.id}` },
            (channelId) => native.seal(key, acc.value, `${a.workspaceId}:${channelId}`),
          );
          await a.store.audit(a.workspaceId, `user:${a.user.id}`, "social.account_connected", "brand", st.b, { destination: acc.destination, account: acc.accountName });
        }
        return accounts.map((x) => x.accountName).join(", ");
      },
      // a top-level redirect from the platform carries no Origin header; the one-time state cookie is the CSRF check here
    );
    return done(`connected=${encodeURIComponent(names)}`);
  } catch (e) {
    return fail(native.safeLogMessage(e));
  }
}
