import { PLATFORMS } from "./platforms";
import { VIDEO_RULES, type VideoRule } from "./video-rules";

/**
 * The seven publishing destinations of the AAF Company OS, as verified on 2026-11-16 against the code that exists:
 * the retired SimplyClone app (`simply-clone` history before 996efaf: LinkedIn, YouTube, Instagram, Facebook, TikTok,
 * X, Threads), its successor tracker (native Facebook Page Reels, Instagram Reels, Threads, LinkedIn video and YouTube
 * Shorts; TikTok through Metricool) and AAF's own Buffer adapter (X, Instagram, TikTok, LinkedIn, Threads). No version
 * of any of them ever implemented a ninth or an eighth platform; nothing here claims one.
 *
 * Every field states what is known, not what a platform might do. `proof` says how far each path has been exercised:
 * "live" = a real post went out through this exact code; "tested" = unit-tested against recorded API shapes, never run
 * against a real account; "none" = not implemented.
 */
export type Destination = "linkedin" | "youtube" | "instagram" | "facebook" | "tiktok" | "x" | "threads";
export const DESTINATIONS: Destination[] = ["linkedin", "instagram", "facebook", "youtube", "tiktok", "x", "threads"];

export type Proof = "live" | "tested" | "none";
export type ContentFormat = "text" | "image" | "carousel" | "short_video" | "long_video";

export interface DestinationSpec {
  id: Destination;
  label: string;
  /** the provider network name (Buffer's service names; X is "twitter" there) */
  network: string;
  formats: Record<ContentFormat, boolean>;
  /** caption/description limit for the main text */
  textLimit: number;
  titleLimit?: number;
  /** a video's own rules (duration, size, aspect), shared with checkVideoForNetwork */
  video?: VideoRule;
  /** how many hashtags fit the platform's norms (not a hard API limit unless noted) */
  hashtags: { max: number; placement: "end" | "inline" | "tags" | "none"; note: string };
  /** paths that can publish to it, with how far each is proven */
  providers: { buffer: Proof; native: Proof };
  /** native API and the permissions a connected account must grant */
  native?: { api: string; scopes: string[]; tokenLife: string; ported: string };
  /** what a person must know before relying on it */
  notes: string[];
}

export const DESTINATION_SPECS: Record<Destination, DestinationSpec> = {
  linkedin: {
    id: "linkedin",
    label: "LinkedIn",
    network: "linkedin",
    formats: { text: true, image: true, carousel: false, short_video: true, long_video: true },
    textLimit: 3_000,
    video: VIDEO_RULES["linkedin"],
    hashtags: { max: 5, placement: "end", note: "three to five at the end; more reads as spam" },
    providers: { buffer: "tested", native: "live" },
    native: {
      api: "LinkedIn Posts API (REST, LinkedIn-Version 202609), Videos API for upload",
      scopes: ["w_member_social", "openid", "profile"],
      tokenLife: "about 60 days; reconnect before expiry (no refresh token for members)",
      ported: "simply-clone src/tracker/social/adapters.ts publishLinkedIn (live: 4 Reels, Oct 2026)",
    },
    notes: ["A member (personal) profile posts with w_member_social; a company Page needs w_organization_social and Page admin rights."],
  },
  instagram: {
    id: "instagram",
    label: "Instagram",
    network: "instagram",
    formats: { text: false, image: true, carousel: true, short_video: true, long_video: false },
    textLimit: PLATFORMS["instagram"]!.textLimit,
    video: VIDEO_RULES["instagram"],
    hashtags: { max: 30, placement: "end", note: "API hard limit 30; five to ten relevant ones work best" },
    providers: { buffer: "tested", native: "live" },
    native: {
      api: "Instagram Graph API (graph.facebook.com v25.0): media container (REELS) then media_publish",
      scopes: ["instagram_basic", "instagram_content_publish", "pages_show_list", "business_management"],
      tokenLife: "long-lived user token about 60 days",
      ported: "simply-clone publishInstagram (live: 5 Reels, Oct 2026)",
    },
    notes: ["Needs an Instagram professional account linked to a Facebook Page.", "The video must be on a public HTTPS URL; Meta fetches it."],
  },
  facebook: {
    id: "facebook",
    label: "Facebook",
    network: "facebook",
    formats: { text: true, image: true, carousel: false, short_video: true, long_video: true },
    textLimit: 2_200,
    video: VIDEO_RULES["facebook"],
    hashtags: { max: 3, placement: "end", note: "hashtags matter little on Facebook" },
    providers: { buffer: "none", native: "live" },
    native: {
      api: "Facebook Graph API v25.0 Page video_reels (start, rupload, finish)",
      scopes: ["pages_manage_posts", "pages_read_engagement", "pages_show_list"],
      tokenLife: "Page token from a long-lived user token does not expire",
      ported: "simply-clone publishFacebook (live: 5 Page Reels, Oct 2026)",
    },
    notes: ["Publishes to a Page, not a personal profile (Meta does not allow profile posting by API).", "Buffer's Facebook support exists but AAF's Buffer adapter has no Facebook metadata: not wired."],
  },
  youtube: {
    id: "youtube",
    label: "YouTube",
    network: "youtube",
    formats: { text: false, image: false, carousel: false, short_video: true, long_video: true },
    textLimit: 5_000,
    titleLimit: 100,
    video: VIDEO_RULES["youtube"],
    hashtags: { max: 3, placement: "tags", note: "tags are a separate field; up to three hashtags show above the title" },
    providers: { buffer: "none", native: "tested" },
    native: {
      api: "YouTube Data API v3 resumable upload (videos.insert)",
      scopes: ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"],
      tokenLife: "refresh token; 7 days while the consent screen is in Testing",
      ported: "simply-clone publishYouTube (unit-tested; no live upload on record)",
    },
    notes: [
      "Until the Google project passes YouTube's API audit, API uploads are locked to private.",
      "containsSyntheticMedia (altered or synthetic content disclosure) must be stated per video.",
    ],
  },
  tiktok: {
    id: "tiktok",
    label: "TikTok",
    network: "tiktok",
    formats: { text: false, image: true, carousel: true, short_video: true, long_video: true },
    textLimit: PLATFORMS["tiktok"]!.textLimit,
    video: VIDEO_RULES["tiktok"],
    hashtags: { max: 5, placement: "inline", note: "three to five, part of the caption" },
    providers: { buffer: "tested", native: "none" },
    notes: [
      "No native TikTok code exists anywhere: SimplyClone scheduled TikTok through Metricool by hand.",
      "The native Content Posting API needs an audited TikTok app; until then Buffer is the only path.",
    ],
  },
  x: {
    id: "x",
    label: "X",
    network: "twitter",
    formats: { text: true, image: true, carousel: false, short_video: true, long_video: false },
    textLimit: 280,
    video: VIDEO_RULES["twitter"],
    hashtags: { max: 2, placement: "inline", note: "one or two, only if they fit" },
    providers: { buffer: "tested", native: "none" },
    notes: ["Native X API posting is a paid tier; not implemented. Buffer is the path.", "X Premium accounts allow 25,000 characters (set per channel by the owner)."],
  },
  threads: {
    id: "threads",
    label: "Threads",
    network: "threads",
    formats: { text: true, image: true, carousel: true, short_video: true, long_video: false },
    textLimit: 500,
    video: undefined,
    hashtags: { max: 1, placement: "inline", note: "Threads links one topic tag per post" },
    providers: { buffer: "tested", native: "tested" },
    native: {
      api: "Threads API (graph.threads.net v1.0): container then threads_publish",
      scopes: ["threads_basic", "threads_content_publish"],
      tokenLife: "long-lived token about 60 days",
      ported: "simply-clone publishThreads (unit-tested; no live post on record)",
    },
    notes: ["The video must be on a public HTTPS URL; Threads fetches it."],
  },
};

/** Destination for a provider network name (Buffer says "twitter" for X). */
export function destinationOfNetwork(network: string): Destination | undefined {
  return DESTINATIONS.find((d) => DESTINATION_SPECS[d].network === network);
}

/**
 * The provider that publishes a destination: native where a live-proven native adapter exists, otherwise Buffer where
 * Buffer can, otherwise nothing. One canonical provider per account is still enforced per channel in the database.
 */
export function preferredProvider(d: Destination): "native" | "buffer" | null {
  const p = DESTINATION_SPECS[d].providers;
  if (p.native === "live") return "native";
  if (p.buffer !== "none") return "buffer";
  if (p.native !== "none") return "native";
  return null;
}

export interface VariantInput {
  /** the approved base text (never rewritten here) */
  text: string;
  hashtags?: string[];
  /** YouTube title; required there */
  title?: string;
  format: ContentFormat;
}
export interface Variant {
  destination: Destination;
  text: string;
  title?: string;
  tags?: string[];
  problems: string[];
}

const tag = (h: string) => "#" + h.replace(/^#/, "").replace(/[^\p{L}\p{N}_]/gu, "");

/**
 * The platform-specific version of one approved text: hashtags placed the platform's way and limited to its norm, the
 * title where the platform has one. It never shortens or rewrites the approved words: anything that does not fit is
 * reported as a problem for a person to fix, and the variant is approved on its own before it can be scheduled.
 */
export function platformVariant(d: Destination, input: VariantInput): Variant {
  const spec = DESTINATION_SPECS[d];
  const problems: string[] = [];
  if (!spec.formats[input.format]) problems.push(`${spec.label} does not take ${input.format.replace("_", " ")} posts`);
  const base = input.text.trim();
  if (!base) problems.push("The text is empty");
  const tags = (input.hashtags ?? []).map(tag).filter((t) => t.length > 1);
  const kept = tags.slice(0, spec.hashtags.max);
  if (tags.length > kept.length) problems.push(`${spec.label}: ${tags.length} hashtags given, ${spec.hashtags.max} used (${spec.hashtags.note})`);
  let text = base;
  const out: Variant = { destination: d, text, problems };
  if (spec.hashtags.placement === "end" && kept.length) text = `${base}\n\n${kept.join(" ")}`;
  else if (spec.hashtags.placement === "inline" && kept.length) text = `${base} ${kept.join(" ")}`;
  else if (spec.hashtags.placement === "tags") out.tags = kept.map((t) => t.slice(1));
  out.text = text;
  if (spec.titleLimit !== undefined) {
    const title = (input.title ?? "").trim();
    if (!title) problems.push(`${spec.label} needs a title`);
    else if (title.length > spec.titleLimit) problems.push(`${spec.label} titles allow ${spec.titleLimit} characters; this has ${title.length}`);
    out.title = title;
  }
  if (text.length > spec.textLimit) problems.push(`${spec.label} allows ${spec.textLimit} characters; this variant has ${text.length}`);
  return out;
}
