/**
 * Native publishing adapters, ported from simply-clone src/tracker/social/adapters.ts (2026-11-16). Facebook Page Reels,
 * Instagram Reels and LinkedIn video have published real posts with this code (Oct 2026); Threads and YouTube Shorts are
 * unit-tested only. Credentials are passed in; nothing here reads environment files or another application.
 */
import { createHash } from "node:crypto";
import { type FetchLike, pollUntil, ProviderError, requestJson } from "./http";
import type { Platform, SocialPostSpec } from "./spec";
import type { PlatformState, StateStore } from "./state";

export const GRAPH = "https://graph.facebook.com/v25.0";
export const RUPLOAD = "https://rupload.facebook.com/video-upload/v25.0";
export const THREADS = "https://graph.threads.net/v1.0";
export const LINKEDIN = "https://api.linkedin.com";
export const LINKEDIN_VERSION = "202609";
export const YOUTUBE = "https://www.googleapis.com/youtube/v3";
export const YOUTUBE_UPLOAD = "https://www.googleapis.com/upload/youtube/v3/videos";
export const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";

export type SocialCredentials = {
  facebookPageId?: string;
  facebookPageToken?: string;
  instagramUserId?: string;
  /** Long-lived Meta user token (instagram_content_publish). */
  metaUserToken?: string;
  threadsUserId?: string;
  threadsToken?: string;
  linkedinToken?: string;
  /** urn:li:person:… */
  linkedinPersonUrn?: string;
  /** Google OAuth client (GOOGLE_OAUTH_CLIENT_ID/SECRET) and the channel owner's refresh token. */
  googleClientId?: string;
  googleClientSecret?: string;
  youtubeRefreshToken?: string;
};

export type AdapterContext = {
  fetch: FetchLike;
  creds: SocialCredentials;
  store: StateStore;
  log: (event: string, data?: Record<string, unknown>) => void;
  wait?: (ms: number) => Promise<unknown>;
  pollTimeoutMs?: number;
};

export class UncertainPublishError extends Error {}

function form(params: Record<string, string>): URLSearchParams {
  return new URLSearchParams(params);
}

/** A provider id saved by an earlier step (AAF's stricter types make the "it was just set" assumption explicit). */
function saved(value: string | undefined, name: string): string {
  if (!value) throw new Error(`missing saved ${name}; the earlier step did not record it`);
  return value;
}

function need<T>(value: T | undefined, name: string): T {
  if (!value) throw new Error(`missing credential: ${name}`);
  return value;
}

/** The final publish call was sent before but its answer was lost: never send it twice. */
function guardFinalStep(s: PlatformState, platform: Platform) {
  if (s.step === "publish_sent") {
    throw new UncertainPublishError(`${platform}: a publish call was sent earlier without a recorded answer; check the account before retrying`);
  }
}

// ---------------------------------------------------------------- Facebook Page Reel

export async function publishFacebook(ctx: AdapterContext, spec: SocialPostSpec): Promise<PlatformState> {
  const p = "facebook" as const;
  const pageId = need(ctx.creds.facebookPageId, "FACEBOOK_PAGE_ID");
  const token = need(ctx.creds.facebookPageToken, "FACEBOOK_PAGE_ACCESS_TOKEN");
  const text = need(spec.platforms.facebook, "facebook text").description;
  let s = ctx.store.platform(p);
  guardFinalStep(s, p);

  if (!s.ids.videoId) {
    const { body } = await requestJson<{ video_id: string }>(ctx.fetch, "facebook", `${GRAPH}/${pageId}/video_reels`, {
      method: "POST",
      body: form({ upload_phase: "start", access_token: token }),
    });
    s = await ctx.store.update(p, { status: "in_progress", step: "upload_started", ids: { ...s.ids, videoId: body.video_id } });
    ctx.log("facebook.started", { videoId: body.video_id });
  }
  const videoId = s.ids.videoId;

  if (s.step === "upload_started") {
    await requestJson(ctx.fetch, "facebook", `${RUPLOAD}/${videoId}`, {
      method: "POST",
      headers: { Authorization: `OAuth ${token}`, file_url: spec.videoUrl },
    });
    s = await ctx.store.update(p, { step: "uploaded" });
    ctx.log("facebook.uploaded", { videoId });
  }

  await pollUntil(
    async () => {
      const { body } = await requestJson<{ status?: { video_status?: string; uploading_phase?: { status?: string } } }>(
        ctx.fetch,
        "facebook",
        `${GRAPH}/${videoId}?fields=status&access_token=${encodeURIComponent(token)}`,
      );
      const up = body.status?.uploading_phase?.status;
      if (body.status?.video_status === "error" || up === "error") throw new ProviderError("facebook", 422, "video upload failed on Meta's side");
      return up === "complete" ? true : undefined;
    },
    { intervalMs: 5000, timeoutMs: ctx.pollTimeoutMs ?? 300_000, wait: ctx.wait, what: "Facebook upload" },
  );

  await ctx.store.update(p, { step: "publish_sent" });
  await requestJson(ctx.fetch, "facebook", `${GRAPH}/${pageId}/video_reels`, {
    method: "POST",
    body: form({ access_token: token, video_id: saved(videoId, "Facebook video id"), upload_phase: "finish", video_state: "PUBLISHED", description: text }),
  });
  ctx.log("facebook.published", { videoId });
  return await ctx.store.update(p, { status: "published", step: "done", postId: videoId, permalink: `https://www.facebook.com/reel/${videoId}` });
}

// ---------------------------------------------------------------- Instagram Reel

export async function publishInstagram(ctx: AdapterContext, spec: SocialPostSpec): Promise<PlatformState> {
  const p = "instagram" as const;
  const igId = need(ctx.creds.instagramUserId, "INSTAGRAM_USER_ID");
  const token = need(ctx.creds.metaUserToken, "META_USER_ACCESS_TOKEN");
  const instagram = need(spec.platforms.instagram, "instagram text");
  const caption = instagram.caption;
  let s = ctx.store.platform(p);

  if (!s.ids.containerId) {
    const { body } = await requestJson<{ id: string }>(ctx.fetch, "instagram", `${GRAPH}/${igId}/media`, {
      method: "POST",
      body: form({
        media_type: "REELS", video_url: spec.videoUrl, caption,
        share_to_feed: instagram.kind === "trial" ? "false" : "true", access_token: token,
        ...(instagram.isAiGenerated !== undefined ? { is_ai_generated: String(instagram.isAiGenerated) } : {}),
        ...(instagram.kind === "trial" ? { trial_params: JSON.stringify({ graduation_strategy: instagram.shareTrialAutomatically ? "SS_PERFORMANCE" : "MANUAL" }) } : {}),
      }),
    });
    s = await ctx.store.update(p, { status: "in_progress", step: "container_created", ids: { ...s.ids, containerId: body.id } });
    ctx.log("instagram.container", { containerId: body.id });
  }
  const containerId = s.ids.containerId;

  const statusCode = await pollUntil(
    async () => {
      const { body } = await requestJson<{ status_code?: string; status?: string }>(
        ctx.fetch,
        "instagram",
        `${GRAPH}/${containerId}?fields=status_code,status&access_token=${encodeURIComponent(token)}`,
      );
      const code = body.status_code;
      if (code === "ERROR" || code === "EXPIRED") throw new ProviderError("instagram", 422, `container ${code}: ${body.status ?? ""}`);
      return code === "FINISHED" || code === "PUBLISHED" ? code : undefined;
    },
    { intervalMs: 10_000, timeoutMs: ctx.pollTimeoutMs ?? 600_000, wait: ctx.wait, what: "Instagram processing" },
  );
  if (statusCode === "PUBLISHED") {
    // An earlier run published it and lost the answer: done, never publish twice.
    return await ctx.store.update(p, { status: "published", step: "done" });
  }
  guardFinalStep(s, p);

  await ctx.store.update(p, { step: "publish_sent" });
  const { body } = await requestJson<{ id: string }>(ctx.fetch, "instagram", `${GRAPH}/${igId}/media_publish`, {
    method: "POST",
    body: form({ creation_id: saved(containerId, "container id"), access_token: token }),
  });
  let permalink: string | undefined;
  try {
    permalink = (await requestJson<{ permalink?: string }>(ctx.fetch, "instagram", `${GRAPH}/${body.id}?fields=permalink&access_token=${encodeURIComponent(token)}`)).body.permalink;
  } catch {
    // The post exists; the link is a convenience.
  }
  ctx.log("instagram.published", { mediaId: body.id });
  return await ctx.store.update(p, { status: "published", step: "done", postId: body.id, permalink });
}

// ---------------------------------------------------------------- Threads video

export async function publishThreads(ctx: AdapterContext, spec: SocialPostSpec): Promise<PlatformState> {
  const p = "threads" as const;
  const userId = need(ctx.creds.threadsUserId, "THREADS_USER_ID");
  const token = need(ctx.creds.threadsToken, "THREADS_ACCESS_TOKEN");
  const text = need(spec.platforms.threads, "threads text").text;
  let s = ctx.store.platform(p);

  if (!s.ids.containerId) {
    const { body } = await requestJson<{ id: string }>(ctx.fetch, "threads", `${THREADS}/${userId}/threads`, {
      method: "POST",
      body: form({ media_type: "VIDEO", video_url: spec.videoUrl, text, access_token: token }),
    });
    s = await ctx.store.update(p, { status: "in_progress", step: "container_created", ids: { ...s.ids, containerId: body.id } });
    ctx.log("threads.container", { containerId: body.id });
  }
  const containerId = s.ids.containerId;

  const status = await pollUntil(
    async () => {
      const { body } = await requestJson<{ status?: string; error_message?: string }>(
        ctx.fetch,
        "threads",
        `${THREADS}/${containerId}?fields=status,error_message&access_token=${encodeURIComponent(token)}`,
      );
      if (body.status === "ERROR" || body.status === "EXPIRED") throw new ProviderError("threads", 422, `container ${body.status}: ${body.error_message ?? ""}`);
      return body.status === "FINISHED" || body.status === "PUBLISHED" ? body.status : undefined;
    },
    { intervalMs: 10_000, timeoutMs: ctx.pollTimeoutMs ?? 600_000, wait: ctx.wait, what: "Threads processing" },
  );
  if (status === "PUBLISHED") return await ctx.store.update(p, { status: "published", step: "done" });
  guardFinalStep(s, p);

  await ctx.store.update(p, { step: "publish_sent" });
  const { body } = await requestJson<{ id: string }>(ctx.fetch, "threads", `${THREADS}/${userId}/threads_publish`, {
    method: "POST",
    body: form({ creation_id: saved(containerId, "container id"), access_token: token }),
  });
  let permalink: string | undefined;
  try {
    permalink = (await requestJson<{ permalink?: string }>(ctx.fetch, "threads", `${THREADS}/${body.id}?fields=permalink&access_token=${encodeURIComponent(token)}`)).body.permalink;
  } catch {
    // optional
  }
  ctx.log("threads.published", { mediaId: body.id });
  return await ctx.store.update(p, { status: "published", step: "done", postId: body.id, permalink });
}

// ---------------------------------------------------------------- LinkedIn video post

/** LinkedIn "little text": reserved characters are escaped; trailing #tags become hashtag templates. */
export function linkedinCommentary(text: string): string {
  const escaped = text.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`);
  return escaped.replace(/\\#([\p{L}\p{N}_]+)/gu, (_m, tag: string) => `{hashtag|\\#|${tag}}`);
}

function linkedinHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "LinkedIn-Version": LINKEDIN_VERSION,
    "X-Restli-Protocol-Version": "2.0.0",
    "Content-Type": "application/json",
  };
}

export async function publishLinkedIn(ctx: AdapterContext, spec: SocialPostSpec, video: Uint8Array): Promise<PlatformState> {
  const p = "linkedin" as const;
  const token = need(ctx.creds.linkedinToken, "LINKEDIN_ACCESS_TOKEN");
  const owner = need(ctx.creds.linkedinPersonUrn, "LINKEDIN_PERSON_URN");
  const li = need(spec.platforms.linkedin, "linkedin text");
  const headers = linkedinHeaders(token);
  let s = ctx.store.platform(p);
  guardFinalStep(s, p);

  if (createHash("sha256").update(video).digest("hex") !== spec.videoSha256) throw new Error("linkedin: video bytes do not match the approved sha256");

  if (!s.ids.videoUrn) {
    const { body } = await requestJson<{ value: { video: string; uploadToken: string; uploadInstructions: { uploadUrl: string; firstByte: number; lastByte: number }[] } }>(
      ctx.fetch,
      "linkedin",
      `${LINKEDIN}/rest/videos?action=initializeUpload`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ initializeUploadRequest: { owner, fileSizeBytes: video.byteLength, uploadCaptions: false, uploadThumbnail: false } }),
      },
    );
    const parts: string[] = [];
    for (const part of body.value.uploadInstructions) {
      const res = await ctx.fetch(part.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: video.slice(part.firstByte, part.lastByte + 1),
      });
      if (!res.ok) throw new ProviderError("linkedin", res.status, "video part upload failed");
      const etag = res.headers.get("etag");
      if (!etag) throw new ProviderError("linkedin", 502, "video part upload returned no ETag");
      parts.push(etag);
    }
    await requestJson(ctx.fetch, "linkedin", `${LINKEDIN}/rest/videos?action=finalizeUpload`, {
      method: "POST",
      headers,
      body: JSON.stringify({ finalizeUploadRequest: { video: body.value.video, uploadToken: body.value.uploadToken ?? "", uploadedPartIds: parts } }),
    });
    s = await ctx.store.update(p, { status: "in_progress", step: "video_uploaded", ids: { ...s.ids, videoUrn: body.value.video } });
    ctx.log("linkedin.uploaded", { video: body.value.video });
  }
  const videoUrn = s.ids.videoUrn;

  await pollUntil(
    async () => {
      const { body } = await requestJson<{ status?: string; processingFailureReason?: string }>(
        ctx.fetch,
        "linkedin",
        `${LINKEDIN}/rest/videos/${encodeURIComponent(saved(videoUrn, "LinkedIn video URN"))}`,
        { headers },
      );
      if (body.status === "PROCESSING_FAILED") throw new ProviderError("linkedin", 422, `video processing failed: ${body.processingFailureReason ?? ""}`);
      return body.status === "AVAILABLE" ? true : undefined;
    },
    { intervalMs: 10_000, timeoutMs: ctx.pollTimeoutMs ?? 600_000, wait: ctx.wait, what: "LinkedIn video processing" },
  );

  await ctx.store.update(p, { step: "publish_sent" });
  const { headers: resHeaders } = await requestJson(ctx.fetch, "linkedin", `${LINKEDIN}/rest/posts`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      author: owner,
      commentary: linkedinCommentary(li.commentary),
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { title: li.title ?? "", id: videoUrn } },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    }),
  });
  const postUrn = resHeaders.get("x-restli-id") ?? undefined;
  ctx.log("linkedin.published", { post: postUrn });
  return await ctx.store.update(p, {
    status: "published",
    step: "done",
    postId: postUrn,
    permalink: postUrn ? `https://www.linkedin.com/feed/update/${postUrn}` : undefined,
  });
}

// ---------------------------------------------------------------- YouTube Short

/** A fresh access token from the stored refresh token (Google access tokens last about an hour). */
export async function googleAccessToken(f: FetchLike, creds: SocialCredentials): Promise<string> {
  const { body } = await requestJson<{ access_token: string }>(f, "youtube", GOOGLE_TOKEN, {
    method: "POST",
    body: new URLSearchParams({
      client_id: need(creds.googleClientId, "GOOGLE_OAUTH_CLIENT_ID"),
      client_secret: need(creds.googleClientSecret, "GOOGLE_OAUTH_CLIENT_SECRET"),
      refresh_token: need(creds.youtubeRefreshToken, "YouTube connection (refresh token)"),
      grant_type: "refresh_token",
    }),
  });
  return body.access_token;
}

type YouTubeVideo = { id: string; status?: { uploadStatus?: string; privacyStatus?: string; rejectionReason?: string } };

/**
 * Ask a resumable upload session how far it got. 200/201 means the upload
 * finished and the video exists; 308 means it is incomplete (with the bytes
 * received); 404/410 means the session is gone.
 */
async function uploadStatus(f: FetchLike, uploadUrl: string, token: string, size: number): Promise<{ done: YouTubeVideo } | { received: number } | { gone: true }> {
  const res = await f(uploadUrl, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Range": `bytes */${size}`, "Content-Length": "0" } });
  if (res.status === 200 || res.status === 201) return { done: (await res.json()) as YouTubeVideo };
  if (res.status === 308) {
    const range = res.headers.get("range");
    const m = range?.match(/bytes=0-(\d+)/);
    return { received: m ? Number(m[1]) + 1 : 0 };
  }
  if (res.status === 404 || res.status === 410) return { gone: true };
  throw new ProviderError("youtube", res.status, "upload status check failed");
}

export async function publishYouTube(ctx: AdapterContext, spec: SocialPostSpec, video: Uint8Array): Promise<PlatformState> {
  const p = "youtube" as const;
  const yt = need(spec.platforms.youtube, "youtube text");
  let s = ctx.store.platform(p);
  if (createHash("sha256").update(video).digest("hex") !== spec.videoSha256) throw new Error("youtube: video bytes do not match the approved sha256");
  const token = await googleAccessToken(ctx.fetch, ctx.creds);
  const size = video.byteLength;

  const finish = async (v: YouTubeVideo) => {
    if (v.status?.uploadStatus === "rejected" || v.status?.uploadStatus === "failed") {
      throw new ProviderError("youtube", 422, `upload ${v.status.uploadStatus}: ${v.status.rejectionReason ?? ""}`);
    }
    ctx.log("youtube.published", { videoId: v.id, privacy: v.status?.privacyStatus });
    return await ctx.store.update(p, { status: "published", step: "done", postId: v.id, permalink: `https://youtube.com/shorts/${v.id}` });
  };

  // An earlier run opened a session: it alone knows whether the video already exists.
  let offset = 0;
  if (s.ids.uploadUrl) {
    const st = await uploadStatus(ctx.fetch, s.ids.uploadUrl, token, size);
    if ("done" in st) return finish(st.done);
    if ("gone" in st) {
      // A finished upload answers 200/201, so a vanished session never created a video.
      s = await ctx.store.update(p, { step: undefined, ids: {} });
    } else {
      offset = st.received;
    }
  }

  if (!s.ids.uploadUrl) {
    const init = await ctx.fetch(`${YOUTUBE_UPLOAD}?uploadType=resumable&part=snippet,status`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(size),
        "X-Upload-Content-Type": "video/mp4",
      },
      body: JSON.stringify({
        snippet: { title: yt.title, description: yt.description, tags: yt.tags, categoryId: yt.categoryId },
        status: { privacyStatus: yt.privacyStatus, selfDeclaredMadeForKids: false, containsSyntheticMedia: yt.containsSyntheticMedia },
      }),
    });
    const location = init.headers.get("location");
    if (!init.ok || !location) throw new ProviderError("youtube", init.status, `could not open an upload session: ${(await init.text()).slice(0, 200)}`);
    s = await ctx.store.update(p, { status: "in_progress", step: "session_opened", ids: { uploadUrl: location } });
    ctx.log("youtube.session");
  }

  // Not "publish_sent": a lost answer here is settled by asking the session, so a failure is retried, not left uncertain.
  await ctx.store.update(p, { step: "uploading" });
  const res = await ctx.fetch(saved(s.ids.uploadUrl, "YouTube upload session"), {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "video/mp4", "Content-Range": `bytes ${offset}-${size - 1}/${size}` },
    body: video.slice(offset),
  });
  if (res.status === 200 || res.status === 201) return finish((await res.json()) as YouTubeVideo);
  // Not finished: the next run asks the session and resumes; nothing is duplicated.
  throw new ProviderError("youtube", res.status, "upload did not complete; the next run resumes the same session");
}
