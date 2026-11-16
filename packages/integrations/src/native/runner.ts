/**
 * Ported from simply-clone src/tracker/social/runner.ts (2026-11-16): publishes every destination of one approved post
 * that is not done yet, keeps each destination's own result (partial success is normal), and leaves `uncertain` ones for
 * a person. credentialsFromEnv is kept for tests and single-account tools; AAF passes per-brand credentials instead.
 */
import { type AdapterContext, googleAccessToken, GRAPH, LINKEDIN, publishFacebook, publishInstagram, publishLinkedIn, publishThreads, publishYouTube, type SocialCredentials, THREADS, UncertainPublishError, YOUTUBE } from "./adapters";
import { type FetchLike, requestJson, safeLogMessage } from "./http";
import { type Platform, PLATFORMS, publishWindow, type SocialPostSpec } from "./spec";
import type { StateStore } from "./state";

export function credentialsFromEnv(env: NodeJS.ProcessEnv): SocialCredentials {
  return {
    facebookPageId: env.FACEBOOK_PAGE_ID,
    facebookPageToken: env.FACEBOOK_PAGE_ACCESS_TOKEN,
    instagramUserId: env.INSTAGRAM_USER_ID,
    metaUserToken: env.META_USER_ACCESS_TOKEN,
    threadsUserId: env.THREADS_USER_ID,
    threadsToken: env.THREADS_ACCESS_TOKEN,
    linkedinToken: env.LINKEDIN_ACCESS_TOKEN,
    linkedinPersonUrn: env.LINKEDIN_PERSON_URN,
    googleClientId: env.GOOGLE_OAUTH_CLIENT_ID,
    googleClientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET,
    youtubeRefreshToken: env.YOUTUBE_REFRESH_TOKEN,
  };
}

export type CheckLine = { item: string; ok: boolean; detail: string };

/** Read-only readiness check: tokens, account ids and the hosted video. Publishes nothing. */
export async function checkReadiness(fetchImpl: FetchLike, spec: SocialPostSpec, creds: SocialCredentials): Promise<CheckLine[]> {
  const out: CheckLine[] = [];
  const probe = async (item: string, fn: () => Promise<string>) => {
    try {
      out.push({ item, ok: true, detail: await fn() });
    } catch (e) {
      out.push({ item, ok: false, detail: safeLogMessage(e) });
    }
  };

  await probe("video", async () => {
    const res = await fetchImpl(spec.videoUrl, { method: "HEAD", headers: { "User-Agent": "facebookexternalhit/1.1" } });
    if (!res.ok) throw new Error(`HEAD ${res.status}`);
    const len = Number(res.headers.get("content-length"));
    if (len && len !== spec.videoBytes) throw new Error(`size ${len} != approved ${spec.videoBytes}`);
    return `reachable, ${res.headers.get("content-type") ?? "?"}, ${len || "?"} bytes`;
  });
  const p = spec.platforms;
  if (p.facebook) {
    await probe("facebook", async () => {
      if (!creds.facebookPageId || !creds.facebookPageToken) throw new Error("FACEBOOK_PAGE_ID / FACEBOOK_PAGE_ACCESS_TOKEN missing");
      const { body } = await requestJson<{ id: string; name: string }>(fetchImpl, "facebook", `${GRAPH}/${creds.facebookPageId}?fields=id,name&access_token=${encodeURIComponent(creds.facebookPageToken)}`);
      return `page "${body.name}" (${body.id})`;
    });
  }
  if (p.instagram) {
    await probe("instagram", async () => {
      if (!creds.instagramUserId || !creds.metaUserToken) throw new Error("INSTAGRAM_USER_ID / META_USER_ACCESS_TOKEN missing");
      const { body } = await requestJson<{ username: string }>(fetchImpl, "instagram", `${GRAPH}/${creds.instagramUserId}?fields=username&access_token=${encodeURIComponent(creds.metaUserToken)}`);
      return `@${body.username}`;
    });
  }
  if (p.threads) {
    await probe("threads", async () => {
      if (!creds.threadsUserId || !creds.threadsToken) throw new Error("THREADS_USER_ID / THREADS_ACCESS_TOKEN missing");
      const { body } = await requestJson<{ id: string; username: string }>(fetchImpl, "threads", `${THREADS}/me?fields=id,username&access_token=${encodeURIComponent(creds.threadsToken)}`);
      if (body.id !== creds.threadsUserId) throw new Error(`token belongs to ${body.id}, not THREADS_USER_ID`);
      return `@${body.username}`;
    });
  }
  if (p.linkedin) {
    await probe("linkedin", async () => {
      if (!creds.linkedinToken || !creds.linkedinPersonUrn) throw new Error("LINKEDIN_ACCESS_TOKEN / LINKEDIN_PERSON_URN missing");
      const { body } = await requestJson<{ sub: string; name?: string }>(fetchImpl, "linkedin", `${LINKEDIN}/v2/userinfo`, { headers: { Authorization: `Bearer ${creds.linkedinToken}` } });
      if (`urn:li:person:${body.sub}` !== creds.linkedinPersonUrn) throw new Error("token belongs to a different member than LINKEDIN_PERSON_URN");
      return `${body.name ?? "member"} (${creds.linkedinPersonUrn})`;
    });
  }
  if (p.youtube) {
    await probe("youtube", async () => {
      const token = await googleAccessToken(fetchImpl, creds);
      const { body } = await requestJson<{ items?: { id: string; snippet?: { title?: string } }[] }>(fetchImpl, "youtube", `${YOUTUBE}/channels?part=snippet&mine=true`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const ch = body.items?.[0];
      if (!ch) throw new Error("the connected Google account has no YouTube channel");
      return `channel "${ch.snippet?.title ?? ch.id}"`;
    });
  }
  return out;
}

export type RunResult = { window: "early" | "open" | "closed"; results: Partial<Record<Platform, string>> };

/**
 * Publish every platform in the spec that is not already done. Safe to run
 * repeatedly: published platforms are skipped, interrupted ones resume from
 * their saved ids, and `uncertain` ones are left for a person.
 */
export async function runPublish(
  spec: SocialPostSpec,
  ctx: Omit<AdapterContext, "store"> & { store: StateStore; now: Date; loadVideo: () => Promise<Uint8Array>; only?: Platform[] },
): Promise<RunResult> {
  const window = publishWindow(spec, ctx.now);
  const results: RunResult["results"] = {};
  if (window !== "open") {
    ctx.log("social.skipped", { reason: `publish window is ${window}`, scheduledAt: spec.scheduledAt });
    return { window, results };
  }
  for (const platform of PLATFORMS) {
    if (!spec.platforms[platform] || (ctx.only && !ctx.only.includes(platform))) continue;
    const s = ctx.store.platform(platform);
    if (s.status === "published" || s.status === "uncertain") {
      results[platform] = s.status;
      continue;
    }
    await ctx.store.update(platform, { attempts: s.attempts + 1 });
    try {
      const done =
        platform === "facebook"
          ? await publishFacebook(ctx, spec)
          : platform === "instagram"
            ? await publishInstagram(ctx, spec)
            : platform === "threads"
              ? await publishThreads(ctx, spec)
              : platform === "linkedin"
                ? await publishLinkedIn(ctx, spec, await ctx.loadVideo())
                : await publishYouTube(ctx, spec, await ctx.loadVideo());
      results[platform] = `${done.status}${done.permalink ? ` ${done.permalink}` : ""}`;
    } catch (error) {
      const message = safeLogMessage(error);
      const uncertain = error instanceof UncertainPublishError || ctx.store.platform(platform).step === "publish_sent";
      await ctx.store.update(platform, { status: uncertain ? "uncertain" : "failed", error: message });
      ctx.log(`${platform}.${uncertain ? "uncertain" : "failed"}`, { error: message });
      results[platform] = `${uncertain ? "uncertain" : "failed"}: ${message}`;
    }
  }
  return { window, results };
}
