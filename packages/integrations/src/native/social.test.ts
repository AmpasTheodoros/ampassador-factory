import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkedinCommentary, publishInstagram, publishLinkedIn, publishYouTube } from "./adapters";
import { runPublish } from "./runner";
import { publishWindow, type SocialPostSpec, socialPostSpec } from "./spec";
import { MemoryStateStore } from "./state";

/** Ported from simply-clone social.test.ts. The tracker kept state in a file per post; a "new" store over the same post
 * there read the same file. Here one in-memory store per post plays that role, so resume and no-repeat are tested the same. */
const stores = new Map<string, MemoryStateStore>();
class StateStore extends MemoryStateStore {}
const storeFor = (id: string) => {
  if (!stores.has(id)) stores.set(id, new StateStore());
  return stores.get(id)!;
};

const video = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
const sha = createHash("sha256").update(video).digest("hex");

const spec: SocialPostSpec = socialPostSpec.parse({
  id: "test-post",
  videoUrl: "https://files.example.com/v.mp4",
  videoSha256: sha,
  videoBytes: video.byteLength,
  scheduledAt: "2026-10-13T12:30:00+03:00",
  approvedBy: "owner",
  approvedAt: "2026-10-12T20:00:00+03:00",
  platforms: {
    facebook: { description: "fb text" },
    instagram: { caption: "ig text" },
    threads: { text: "threads text" },
    linkedin: { commentary: "li text #startups", title: "t" },
    youtube: { title: "yt title", description: "yt desc", containsSyntheticMedia: true },
  },
});

const creds = {
  facebookPageId: "PAGE",
  facebookPageToken: "pagetok",
  instagramUserId: "IG",
  metaUserToken: "usertok",
  threadsUserId: "TH",
  threadsToken: "thtok",
  linkedinToken: "litok",
  linkedinPersonUrn: "urn:li:person:abc",
  googleClientId: "gid",
  googleClientSecret: "gsecret",
  youtubeRefreshToken: "refresh",
};

type Route = { method?: string; match: RegExp; reply: (url: string, init?: RequestInit) => Response | Promise<Response> };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** Fetch stub that records every call and answers from the first matching route. */
function stubFetch(routes: Route[]) {
  const calls: { method: string; url: string }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    const route = routes.find((r) => (r.method ?? "GET") === method && r.match.test(url));
    if (!route) throw new Error(`unexpected ${method} ${url}`);
    return route.reply(url, init);
  }) as typeof fetch;
  const count = (method: string, re: RegExp) => calls.filter((c) => c.method === method && re.test(c.url)).length;
  return { fetchImpl, calls, count };
}

beforeEach(() => stores.clear());
afterEach(() => stores.clear());

const noWait = async () => {};
const OPEN = new Date("2026-10-13T09:31:00Z");

function ctx(fetchImpl: typeof fetch, store = storeFor(spec.id)) {
  return { fetch: fetchImpl, creds, store, log: () => {}, wait: noWait, pollTimeoutMs: 1000 };
}

describe("linkedinCommentary", () => {
  it("escapes reserved characters and turns hashtags into templates", () => {
    expect(linkedinCommentary("Ποιος πληρώνει; (σοβαρά) @you #startups #λογιστές")).toBe(
      "Ποιος πληρώνει; \\(σοβαρά\\) \\@you {hashtag|\\#|startups} {hashtag|\\#|λογιστές}",
    );
  });
  it("leaves plain text alone", () => {
    expect(linkedinCommentary("Two lines.\nSecond, with a comma.")).toBe("Two lines.\nSecond, with a comma.");
  });
});

describe("socialPostSpec", () => {
  it("rejects a draft that has not been approved", () => {
    expect(socialPostSpec.safeParse({ ...spec, approvedBy: "PENDING" }).success).toBe(false);
  });
  it("rejects a Threads text over 500 characters", () => {
    expect(socialPostSpec.safeParse({ ...spec, platforms: { threads: { text: "α".repeat(501) } } }).success).toBe(false);
  });
});

describe("publishWindow", () => {
  it("is early before, open for 36 h after, and closed after that", () => {
    expect(publishWindow(spec, new Date("2026-10-13T09:29:59Z"))).toBe("early");
    expect(publishWindow(spec, new Date("2026-10-13T09:30:00Z"))).toBe("open");
    expect(publishWindow(spec, new Date("2026-10-14T21:30:00Z"))).toBe("open");
    expect(publishWindow(spec, new Date("2026-10-14T21:30:01Z"))).toBe("closed");
    // The same cron line next year must not post again.
    expect(publishWindow(spec, new Date("2027-10-13T09:30:00Z"))).toBe("closed");
  });
});

describe("runPublish", () => {
  it("touches no provider outside the window", async () => {
    const f = stubFetch([]);
    const store = storeFor(spec.id);
    const r = await runPublish(spec, { ...ctx(f.fetchImpl, store), now: new Date("2026-10-13T09:00:00Z"), loadVideo: async () => video });
    expect(r.window).toBe("early");
    expect(f.calls).toHaveLength(0);
  });

  it("publishes Instagram once, and a second run makes no provider call", async () => {
    const f = stubFetch([
      { method: "POST", match: /\/IG\/media$/, reply: () => json({ id: "C1" }) },
      { match: /\/C1\?fields=status_code/, reply: () => json({ status_code: "FINISHED" }) },
      { method: "POST", match: /\/IG\/media_publish$/, reply: () => json({ id: "M1" }) },
      { match: /\/M1\?fields=permalink/, reply: () => json({ permalink: "https://instagram.com/reel/x" }) },
    ]);
    const run = () => runPublish(spec, { ...ctx(f.fetchImpl, storeFor(spec.id)), now: OPEN, only: ["instagram"], loadVideo: async () => video });
    expect((await run()).results.instagram).toBe("published https://instagram.com/reel/x");
    const before = f.calls.length;
    expect((await run()).results.instagram).toBe("published");
    expect(f.calls.length).toBe(before);
    expect(f.count("POST", /media_publish/)).toBe(1);
  });

  it("only runs the platforms asked for", async () => {
    const f = stubFetch([]);
    const r = await runPublish(spec, { ...ctx(f.fetchImpl), now: OPEN, only: [], loadVideo: async () => video });
    expect(r.results).toEqual({});
    expect(f.calls).toHaveLength(0);
  });
});

describe("Instagram resume", () => {
  it.each([true, false, undefined])("passes AI disclosure through without changing older specs (%s)", async (ai) => {
    const post = socialPostSpec.parse({ ...spec, platforms: { instagram: { caption: "approved caption", ...(ai !== undefined ? { isAiGenerated: ai } : {}) } } });
    const f = stubFetch([
      { method: "POST", match: /\/IG\/media$/, reply: (_url, init) => {
        const body = init!.body as URLSearchParams;
        expect(body.get("is_ai_generated")).toBe(ai === undefined ? null : String(ai));
        expect(body.get("caption")).toBe("approved caption");
        expect(body.get("share_to_feed")).toBe("true");
        return json({ id: "CAI" });
      } },
      { match: /\/CAI\?fields=status_code/, reply: () => json({ status_code: "FINISHED" }) },
      { method: "POST", match: /\/IG\/media_publish$/, reply: () => json({ id: "MAI" }) },
      { match: /\/MAI\?fields=permalink/, reply: () => json({}) },
    ]);
    expect((await publishInstagram(ctx(f.fetchImpl), post)).status).toBe("published");
    expect(f.count("POST", /media_publish/)).toBe(1);
  });

  it.each([false, true])("sends Trial strategy and AI label to Meta (automatic: %s)", async (automatic) => {
    const trialSpec = socialPostSpec.parse({ ...spec, platforms: { instagram: { caption: "trial", kind: "trial", isAiGenerated: true, shareTrialAutomatically: automatic } } });
    const f = stubFetch([
      { method: "POST", match: /\/IG\/media$/, reply: (_url, init) => {
        const body = init!.body as URLSearchParams;
        expect(body.get("is_ai_generated")).toBe("true");
        expect(body.get("share_to_feed")).toBe("false");
        expect(JSON.parse(body.get("trial_params")!)).toEqual({ graduation_strategy: automatic ? "SS_PERFORMANCE" : "MANUAL" });
        return json({ id: "CT" });
      } },
      { match: /\/CT\?fields=status_code/, reply: () => json({ status_code: "FINISHED" }) },
      { method: "POST", match: /\/IG\/media_publish$/, reply: () => json({ id: "MT" }) },
      { match: /\/MT\?fields=permalink/, reply: () => json({}) },
    ]);
    expect((await publishInstagram(ctx(f.fetchImpl), trialSpec)).status).toBe("published");
    expect(f.count("POST", /media_publish/)).toBe(1);
  });

  it("reuses the saved container instead of creating a second one", async () => {
    const store = storeFor(spec.id);
    store.update("instagram", { status: "failed", step: "container_created", ids: { containerId: "C9" } });
    const f = stubFetch([
      { match: /\/C9\?fields=status_code/, reply: () => json({ status_code: "FINISHED" }) },
      { method: "POST", match: /\/IG\/media_publish$/, reply: () => json({ id: "M9" }) },
      { match: /\/M9\?fields=permalink/, reply: () => json({}) },
    ]);
    const s = await publishInstagram(ctx(f.fetchImpl, store), spec);
    expect(s.status).toBe("published");
    expect(f.count("POST", /\/IG\/media$/)).toBe(0);
  });

  it("treats a container that is already PUBLISHED as done, without publishing again", async () => {
    const store = storeFor(spec.id);
    store.update("instagram", { step: "publish_sent", ids: { containerId: "C2" } });
    const f = stubFetch([{ match: /\/C2\?fields=status_code/, reply: () => json({ status_code: "PUBLISHED" }) }]);
    const s = await publishInstagram(ctx(f.fetchImpl, store), spec);
    expect(s.status).toBe("published");
    expect(f.count("POST", /media_publish/)).toBe(0);
  });

  it("refuses to resend a publish call whose answer was lost", async () => {
    const store = storeFor(spec.id);
    store.update("instagram", { status: "failed", step: "publish_sent", ids: { containerId: "C4" } });
    const f = stubFetch([{ match: /\/C4\?fields=status_code/, reply: () => json({ status_code: "FINISHED" }) }]);
    await expect(publishInstagram(ctx(f.fetchImpl, store), spec)).rejects.toThrow(/publish call was sent earlier/);
    expect(f.count("POST", /media_publish/)).toBe(0);
  });

  it("marks an unanswered publish call uncertain and never resends it", async () => {
    const f = stubFetch([
      { method: "POST", match: /\/IG\/media$/, reply: () => json({ id: "C3" }) },
      { match: /\/C3\?fields=status_code/, reply: () => json({ status_code: "FINISHED" }) },
      { method: "POST", match: /\/IG\/media_publish$/, reply: () => json({ error: { message: "internal" } }, 500) },
    ]);
    const run = () => runPublish(spec, { ...ctx(f.fetchImpl, storeFor(spec.id)), now: OPEN, only: ["instagram"], loadVideo: async () => video });
    expect((await run()).results.instagram).toMatch(/^uncertain/);
    expect((await run()).results.instagram).toBe("uncertain");
    expect(f.count("POST", /media_publish/)).toBe(1);
  });
});

describe("LinkedIn", () => {
  it("refuses bytes that do not match the approved sha256, before any call", async () => {
    const f = stubFetch([]);
    await expect(publishLinkedIn(ctx(f.fetchImpl), spec, new Uint8Array([9]))).rejects.toThrow(/sha256/);
    expect(f.calls).toHaveLength(0);
  });

  it("uploads, waits for processing and posts with escaped commentary", async () => {
    let posted: Record<string, unknown> | undefined;
    const f = stubFetch([
      {
        method: "POST",
        match: /initializeUpload/,
        reply: () => json({ value: { video: "urn:li:video:V1", uploadToken: "", uploadInstructions: [{ uploadUrl: "https://upload.example/p1", firstByte: 0, lastByte: 9 }] } }),
      },
      { method: "PUT", match: /upload\.example\/p1/, reply: () => new Response(null, { status: 200, headers: { etag: "E1" } }) },
      { method: "POST", match: /finalizeUpload/, reply: () => json({}) },
      { match: /\/rest\/videos\/urn/, reply: () => json({ status: "AVAILABLE" }) },
      {
        method: "POST",
        match: /\/rest\/posts$/,
        reply: (_u, init) => {
          posted = JSON.parse(String(init?.body));
          return json({}, 201, { "x-restli-id": "urn:li:share:S1" });
        },
      },
    ]);
    const s = await publishLinkedIn(ctx(f.fetchImpl), spec, video);
    expect(s.status).toBe("published");
    expect(s.permalink).toBe("https://www.linkedin.com/feed/update/urn:li:share:S1");
    expect(posted?.commentary).toBe("li text {hashtag|\\#|startups}");
    expect(posted?.author).toBe("urn:li:person:abc");
  });
});

describe("StateStore", () => {
  it("keeps provider ids for the same post across runs", () => {
    storeFor(spec.id).update("threads", { step: "container_created", ids: { containerId: "T1" } });
    expect(storeFor(spec.id).platform("threads").ids.containerId).toBe("T1");
  });
});

describe("YouTube", () => {
  const SESSION = "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=U1";
  const token: Route = { method: "POST", match: /oauth2\.googleapis\.com\/token$/, reply: () => json({ access_token: "at" }) };
  const isStatusCheck = (init?: RequestInit) => String((init?.headers as Record<string, string>)?.["Content-Range"]).startsWith("bytes */");
  const done = (id: string) => json({ id, status: { uploadStatus: "uploaded", privacyStatus: "public" } }, 201);

  it("opens a session, uploads once and records the Short", async () => {
    let meta: { snippet?: Record<string, unknown>; status?: Record<string, unknown> } | undefined;
    const f = stubFetch([
      token,
      { method: "POST", match: /uploadType=resumable/, reply: (_u, init) => { meta = JSON.parse(String(init?.body)); return new Response(null, { status: 200, headers: { location: SESSION } }); } },
      { method: "PUT", match: /upload_id=U1/, reply: () => done("Y1") },
    ]);
    const s = await publishYouTube(ctx(f.fetchImpl), spec, video);
    expect(s).toMatchObject({ status: "published", postId: "Y1", permalink: "https://youtube.com/shorts/Y1" });
    expect(meta?.snippet).toMatchObject({ title: "yt title", description: "yt desc", categoryId: "22" });
    expect(meta?.status).toMatchObject({ privacyStatus: "public", containsSyntheticMedia: true, selfDeclaredMadeForKids: false });
    expect(f.count("PUT", /upload_id/)).toBe(1);
  });

  it("asks the saved session first and never uploads a finished video again", async () => {
    const store = storeFor(spec.id);
    store.update("youtube", { status: "failed", step: "uploading", ids: { uploadUrl: SESSION } });
    const f = stubFetch([token, { method: "PUT", match: /upload_id=U1/, reply: (_u, init) => (isStatusCheck(init) ? done("Y2") : json({}, 500)) }]);
    const s = await publishYouTube(ctx(f.fetchImpl, store), spec, video);
    expect(s.postId).toBe("Y2");
    expect(f.count("POST", /uploadType=resumable/)).toBe(0);
    expect(f.count("PUT", /upload_id/)).toBe(1);
  });

  it("resumes a partial upload from the byte the session reports", async () => {
    const store = storeFor(spec.id);
    store.update("youtube", { status: "failed", step: "uploading", ids: { uploadUrl: SESSION } });
    let range: string | undefined;
    const f = stubFetch([
      token,
      {
        method: "PUT",
        match: /upload_id=U1/,
        reply: (_u, init) => {
          if (isStatusCheck(init)) return new Response(null, { status: 308, headers: { range: "bytes=0-4" } });
          range = (init?.headers as Record<string, string>)["Content-Range"];
          return done("Y3");
        },
      },
    ]);
    expect((await publishYouTube(ctx(f.fetchImpl, store), spec, video)).postId).toBe("Y3");
    expect(range).toBe("bytes 5-9/10");
  });

  it("opens a new session when the old one is gone", async () => {
    const store = storeFor(spec.id);
    store.update("youtube", { status: "failed", step: "uploading", ids: { uploadUrl: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=OLD" } });
    const f = stubFetch([
      token,
      { method: "PUT", match: /upload_id=OLD/, reply: () => new Response(null, { status: 404 }) },
      { method: "POST", match: /uploadType=resumable/, reply: () => new Response(null, { status: 200, headers: { location: SESSION } }) },
      { method: "PUT", match: /upload_id=U1/, reply: () => done("Y4") },
    ]);
    expect((await publishYouTube(ctx(f.fetchImpl, store), spec, video)).postId).toBe("Y4");
  });

  it("treats an interrupted upload as retryable, not uncertain", async () => {
    let fail = true;
    const f = stubFetch([
      token,
      { method: "POST", match: /uploadType=resumable/, reply: () => new Response(null, { status: 200, headers: { location: SESSION } }) },
      {
        method: "PUT",
        match: /upload_id=U1/,
        reply: (_u, init) => (isStatusCheck(init) ? new Response(null, { status: 308 }) : fail ? json({ error: { message: "backend" } }, 503) : done("Y5")),
      },
    ]);
    const run = () => runPublish(spec, { ...ctx(f.fetchImpl, storeFor(spec.id)), now: OPEN, only: ["youtube"], loadVideo: async () => video });
    expect((await run()).results.youtube).toMatch(/^failed/);
    fail = false;
    expect((await run()).results.youtube).toBe("published https://youtube.com/shorts/Y5");
    expect(f.count("POST", /uploadType=resumable/)).toBe(1);
  });

  it("refuses bytes that do not match the approved sha256, before any call", async () => {
    const f = stubFetch([]);
    await expect(publishYouTube(ctx(f.fetchImpl), spec, new Uint8Array([1]))).rejects.toThrow(/sha256/);
    expect(f.calls).toHaveLength(0);
  });
});
