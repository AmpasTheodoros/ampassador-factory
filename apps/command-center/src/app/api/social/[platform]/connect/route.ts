import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { randomBytes } from "node:crypto";
import { native } from "@aaf/integrations";
import { nativePublishingEnabled } from "@aaf/jobs";
import { withApp } from "@/lib/runtime";
import { runtimeEnv } from "@/lib/services";
import { authCookieOptions } from "@/lib/auth/cookie-options";

export const dynamic = "force-dynamic";
const OAUTH_COOKIE = "aaf_social_oauth";

/**
 * Starts connecting a social account FOR ONE BRAND (ported from simply-clone /api/social/{platform}/connect). Owner or
 * admin only. The brand is fixed here and travels in an httpOnly cookie with a one-time state value; the callback
 * refuses anything that does not match it.
 */
export async function GET(req: Request, ctx: { params: Promise<{ platform: string }> }) {
  const { platform } = await ctx.params;
  const env = runtimeEnv() as Record<string, string | undefined>;
  const fail = (m: string) => NextResponse.redirect(new URL(`/brands?error=${encodeURIComponent(m)}`, req.url));
  if (!native.OAUTH_PLATFORMS.includes(platform as native.OAuthPlatform)) return fail("Unknown platform");
  const p = platform as native.OAuthPlatform;
  if (!nativePublishingEnabled(env)) return fail("Native publishing is off: set AAF_NATIVE_PUBLISHING=1 and AAF_CREDENTIALS_KEY on the server");
  const app = native.oauthApp(p, env);
  const missing = native.missingSettings(p, app);
  if (missing.length) return fail(`Set ${missing.join(" and ")} on the server first`);
  const brandId = new URL(req.url).searchParams.get("brand") ?? "";
  const ok = await withApp(async (a) => ["owner", "admin"].includes(a.role) && !!(await a.store.getBrand(a.workspaceId, brandId)));
  if (!ok) return fail("Only the owner or an admin can connect accounts, for one of this workspace's brands");
  const state = randomBytes(24).toString("base64url");
  (await cookies()).set(OAUTH_COOKIE, JSON.stringify({ s: state, p, b: brandId }), {
    ...authCookieOptions(env["AAF_APP_ORIGIN"]),
    path: "/api/social",
    maxAge: 600,
  });
  const origin = native.publicOrigin(req, env["AAF_APP_ORIGIN"]);
  return NextResponse.redirect(native.authorizeUrl(p, app, native.redirectUri(origin, p), state));
}
