import { DomainError } from "@aaf/core";
import { cleanMetrics, httpUrl, isoOrNull, num, type LiveSource, type ObservedItem } from "./types";
import { minimize } from "./questions";

/**
 * Apify adapter (verified against docs.apify.com/api/v2 and the actor pages on 2026-11-14):
 *   POST /v2/actors/{user~actor}/runs?maxTotalChargeUsd=&timeout=&waitForFinish=0  -> { data: { id, status, defaultDatasetId } }
 *   GET  /v2/actor-runs/{runId}                                                    -> { data: { status, usageTotalUsd, ... } }
 *   GET  /v2/datasets/{datasetId}/items?clean=1&limit=                             -> [ item, ... ]
 *   POST /v2/actor-runs/{runId}/abort
 * Run statuses: READY RUNNING SUCCEEDED FAILED TIMING-OUT TIMED-OUT ABORTING ABORTED.
 * Both actors are pay-per-event; `maxTotalChargeUsd` caps a run's total charge across pricing models, so the provider
 * itself enforces the per-run budget in addition to the estimate refused here before starting.
 */
export const APIFY_BASE = "https://api.apify.com/v2";

export interface ActorSpec {
  source: LiveSource;
  actor: string; // username~actor-name
  platform: "instagram" | "tiktok";
  /**
   * USD per 1,000 results used for the PRE-RUN estimate. Instagram: $2.70 is the Free-plan price on the actor page
   * (paid plans are cheaper). TikTok: "from $1.70" with extra charged events; $5.00 is a deliberate upper bound.
   * The provider's own reported charge is what gets recorded after the run.
   */
  usdPer1000: number;
  priceNote: string;
}

export const ACTORS: Record<LiveSource, ActorSpec> = {
  apify_instagram: {
    source: "apify_instagram",
    actor: "apify~instagram-scraper",
    platform: "instagram",
    usdPer1000: 2.7,
    priceNote: "Apify Instagram Scraper, pay-per-event, $2.70/1,000 results on the Free plan (actor page, 2026-11-14)",
  },
  apify_tiktok: {
    source: "apify_tiktok",
    actor: "clockworks~tiktok-scraper",
    platform: "tiktok",
    usdPer1000: 5,
    priceNote: "Clockworks TikTok Scraper, pay-per-event, from $1.70/1,000 results; $5.00/1,000 used as an upper estimate",
  },
};

export interface RunRequest {
  topics: string[];
  keywords: string[];
  competitors: string[];
  periodDays: number;
  maxItems: number;
}

const tag = (s: string) =>
  s
    .toLowerCase()
    .replace(/^#/, "")
    .replace(/[^\p{L}\p{N}_]/gu, "");
const handle = (s: string) =>
  s
    .trim()
    .replace(/^@/, "")
    .replace(/^https?:\/\/[^/]+\//, "")
    .replace(/\/.*$/, "");

/**
 * The bounded actor input for one run. Every input is split so that the TOTAL number of results stays at or under
 * maxItems (the estimate and the provider-side cap both assume that). No downloads, no media, no private data.
 */
export function actorInput(source: LiveSource, r: RunRequest): { input: Record<string, unknown>; maxResults: number } {
  const hashtags = [...new Set([...r.topics, ...r.keywords].map(tag).filter((t) => t.length >= 2))].slice(0, 6);
  const profiles = [...new Set(r.competitors.map(handle).filter(Boolean))].slice(0, 6);
  const targets = hashtags.length + profiles.length;
  if (!targets) throw new DomainError("invalid_input", "Add at least one topic, keyword or competitor to research");
  const per = Math.max(1, Math.floor(r.maxItems / targets));
  const maxResults = per * targets;
  if (source === "apify_instagram")
    return {
      maxResults,
      input: {
        directUrls: [
          ...hashtags.map((h) => `https://www.instagram.com/explore/tags/${h}/`),
          ...profiles.map((p) => `https://www.instagram.com/${p}/`),
        ],
        resultsType: "posts",
        resultsLimit: per,
        onlyPostsNewerThan: `${r.periodDays} days`,
        addParentData: false,
      },
    };
  return {
    maxResults,
    input: {
      hashtags,
      profiles,
      resultsPerPage: per,
      profileSorting: "latest",
      // charged add-ons stay off: no video/cover/avatar downloads, no transcripts, no AI summaries, no comments
      shouldDownloadVideos: false,
      shouldDownloadCovers: false,
      shouldDownloadAvatars: false,
      shouldDownloadMusicCovers: false,
      shouldDownloadSlideshowImages: false,
      commentsPerPost: 0,
    },
  };
}

/** Upper estimate in USD for a run of `results` items from this source (consults the ACTORS price table). */
export const estimateUsd = (source: LiveSource, results: number) =>
  Math.round((results / 1000) * ACTORS[source].usdPer1000 * 10000) / 10000;

export type ApifyStatus = "READY" | "RUNNING" | "SUCCEEDED" | "FAILED" | "TIMING-OUT" | "TIMED-OUT" | "ABORTING" | "ABORTED";
export interface ApifyRun {
  id: string;
  status: ApifyStatus;
  defaultDatasetId: string | null;
  usageTotalUsd: number | null;
  statusMessage: string | null;
}

const runOf = (d: Record<string, unknown>): ApifyRun => ({
  id: String(d["id"] ?? ""),
  status: String(d["status"] ?? "READY") as ApifyStatus,
  defaultDatasetId: d["defaultDatasetId"] ? String(d["defaultDatasetId"]) : null,
  usageTotalUsd: num(d["usageTotalUsd"]) ?? null,
  statusMessage: d["statusMessage"] ? String(d["statusMessage"]).slice(0, 300) : null,
});

export class ApifyClient {
  constructor(
    private token: string,
    private fetchImpl: typeof fetch = fetch,
    private base = APIFY_BASE,
  ) {
    if (!token) throw new DomainError("no_provider", "Apify is not configured (AAF_APIFY_TOKEN)");
  }
  private async call(method: string, path: string, body?: unknown) {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new DomainError("provider_unreachable", `Apify could not be reached: ${(e as Error).message.slice(0, 120)}`);
    }
    const text = await res.text();
    if (!res.ok) {
      let m = text.slice(0, 200);
      try {
        m = String((JSON.parse(text) as { error?: { message?: string } }).error?.message ?? m).slice(0, 200);
      } catch {
        /* not json */
      }
      const code = res.status === 401 || res.status === 403 ? "provider_auth" : res.status === 402 ? "provider_budget" : "provider_error";
      throw new DomainError(code, `Apify ${res.status}: ${m}`);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new DomainError("provider_error", "Apify returned a response that is not JSON");
    }
  }
  async start(actor: string, input: Record<string, unknown>, o: { maxTotalChargeUsd: number; timeoutSecs: number }): Promise<ApifyRun> {
    const q = new URLSearchParams({ maxTotalChargeUsd: String(o.maxTotalChargeUsd), timeout: String(o.timeoutSecs), waitForFinish: "0" });
    if (!/^[\w.-]+~[\w.-]+$/.test(actor)) throw new DomainError("invalid_input", "Unknown actor");
    const r = (await this.call("POST", `/actors/${actor}/runs?${q}`, input)) as { data?: Record<string, unknown> };
    if (!r.data?.["id"]) throw new DomainError("provider_error", "Apify did not return a run id");
    return runOf(r.data);
  }
  async get(runId: string): Promise<ApifyRun> {
    const r = (await this.call("GET", `/actor-runs/${encodeURIComponent(runId)}`)) as { data?: Record<string, unknown> };
    if (!r.data) throw new DomainError("provider_error", "Apify returned no run");
    return runOf(r.data);
  }
  async items(datasetId: string, limit: number): Promise<Record<string, unknown>[]> {
    const r = await this.call(
      "GET",
      `/datasets/${encodeURIComponent(datasetId)}/items?clean=1&format=json&limit=${Math.max(1, Math.min(limit, 500))}`,
    );
    if (!Array.isArray(r)) throw new DomainError("provider_error", "Apify dataset items were not a list");
    return r.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  }
  async abort(runId: string): Promise<ApifyRun> {
    const r = (await this.call("POST", `/actor-runs/${encodeURIComponent(runId)}/abort`)) as { data?: Record<string, unknown> };
    return runOf(r.data ?? { id: runId, status: "ABORTED" });
  }
}

export const TERMINAL: Record<string, "succeeded" | "failed" | "aborted" | "timed_out"> = {
  SUCCEEDED: "succeeded",
  FAILED: "failed",
  ABORTED: "aborted",
  "TIMED-OUT": "timed_out",
};

// ---------------------------------------------------------------- normalisers (dataset item -> ObservedItem)

const str = (v: unknown) => (typeof v === "string" ? v : "");
const commentList = (v: unknown): ObservedItem["comments"] =>
  Array.isArray(v)
    ? v
        .map((c) => ({
          text: minimize(str((c as Record<string, unknown>)?.["text"]).slice(0, 600)),
          at: isoOrNull((c as Record<string, unknown>)?.["timestamp"]),
        }))
        .filter((c) => c.text.trim().length > 0)
        .slice(0, 50)
    : [];

/** Apify Instagram Scraper post/reel item. Items carrying `error` (failed inputs) return null. */
export function normalizeInstagram(x: Record<string, unknown>): ObservedItem | null {
  if (x["error"] || x["errorCode"]) return null;
  const id = str(x["id"]) || str(x["shortCode"]);
  if (!id) return null;
  const type = str(x["type"]).toLowerCase();
  const isVideo = type === "video" || str(x["productType"]) === "clips" || x["videoDuration"] !== undefined;
  return {
    platform: "instagram",
    externalId: id,
    sourceUrl: httpUrl(x["url"]) ?? (x["shortCode"] ? `https://www.instagram.com/p/${str(x["shortCode"])}/` : null),
    authorHandle: str(x["ownerUsername"]) || null,
    authorFollowers: null, // not part of post output (only the profile-details output has followersCount)
    caption: str(x["caption"]).slice(0, 4000),
    hashtags: Array.isArray(x["hashtags"]) ? (x["hashtags"] as unknown[]).map(String).slice(0, 40) : [],
    format: isVideo ? "video" : type === "sidecar" ? "carousel" : type === "image" ? "image" : "unknown",
    durationSec: num(x["videoDuration"]) ?? null,
    publishedAt: isoOrNull(x["timestamp"]),
    language: null,
    // likesCount can be hidden by the owner (the scraper then returns -1 or omits it): num() drops negatives -> unknown
    metrics: cleanMetrics({
      views: x["videoPlayCount"] ?? x["videoViewCount"],
      likes: x["likesCount"],
      comments: x["commentsCount"],
    }),
    comments: commentList(x["latestComments"]),
  };
}

/** Clockworks TikTok Scraper video item. Error items (`errorCode`) return null. */
export function normalizeTikTok(x: Record<string, unknown>): ObservedItem | null {
  if (x["errorCode"] || x["error"]) return null;
  const id = str(x["id"]);
  if (!id) return null;
  const author = (x["authorMeta"] ?? {}) as Record<string, unknown>;
  const video = (x["videoMeta"] ?? {}) as Record<string, unknown>;
  return {
    platform: "tiktok",
    externalId: id,
    sourceUrl: httpUrl(x["webVideoUrl"]),
    authorHandle: str(author["name"]) || null,
    authorFollowers: num(author["fans"]) ?? null,
    caption: str(x["text"]).slice(0, 4000),
    hashtags: Array.isArray(x["hashtags"])
      ? (x["hashtags"] as unknown[])
          .map((h) => (typeof h === "string" ? h : str((h as Record<string, unknown>)?.["name"])))
          .filter(Boolean)
          .slice(0, 40)
      : [],
    format: "video",
    durationSec: num(video["duration"]) ?? null,
    publishedAt: isoOrNull(x["createTimeISO"] ?? x["createTime"]),
    language: str(x["textLanguage"]) || null,
    metrics: cleanMetrics({
      views: x["playCount"],
      likes: x["diggCount"],
      comments: x["commentCount"],
      shares: x["shareCount"],
      saves: x["collectCount"],
    }),
    comments: [],
  };
}

export const NORMALIZE: Record<LiveSource, (x: Record<string, unknown>) => ObservedItem | null> = {
  apify_instagram: normalizeInstagram,
  apify_tiktok: normalizeTikTok,
};
