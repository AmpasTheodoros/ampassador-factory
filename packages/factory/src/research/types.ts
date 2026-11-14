import { z } from "zod";
import { createHash } from "node:crypto";

/**
 * Content Intelligence: shared types. Observations come from a named source with a provider run (or a person's import)
 * and an observation time. Metrics that a source did not return are ABSENT (unknown), never zero.
 */

export const RESEARCH_PLATFORMS = ["instagram", "tiktok", "youtube", "linkedin", "x", "other"] as const;
export type ResearchPlatform = (typeof RESEARCH_PLATFORMS)[number];
export const LIVE_SOURCES = ["apify_instagram", "apify_tiktok"] as const;
export type LiveSource = (typeof LIVE_SOURCES)[number];
export const METRIC_KEYS = ["views", "likes", "comments", "shares", "saves"] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];
export type Metrics = Partial<Record<MetricKey, number>>;

const list = (max: number, len = 80) => z.array(z.string().trim().min(1).max(len)).max(max);
export const ResearchConfigInput = z.object({
  name: z.string().trim().min(1).max(80),
  market: z.string().trim().min(2).max(120),
  audience: z.string().trim().min(2).max(160),
  countries: list(10, 40),
  languages: list(5, 10),
  platforms: z.array(z.enum(RESEARCH_PLATFORMS)).max(6),
  competitors: list(15, 80),
  keywords: list(15, 60),
  topics: z.array(z.string().trim().min(2).max(60)).min(1).max(8),
  periodDays: z.number().int().min(1).max(365),
  budgetUsd: z.number().min(0).max(50),
  maxItems: z.number().int().min(1).max(200),
  permittedUseConfirmed: z.boolean(),
});
export type ResearchConfigInput = z.infer<typeof ResearchConfigInput>;

/** A normalised market observation, before storage. */
export interface ObservedItem {
  platform: ResearchPlatform;
  externalId: string;
  sourceUrl: string | null;
  authorHandle: string | null;
  authorFollowers: number | null;
  caption: string;
  hashtags: string[];
  format: "video" | "image" | "carousel" | "unknown";
  durationSec: number | null;
  publishedAt: string | null;
  language: string | null;
  metrics: Metrics;
  /** public comments that came with the item (text only; commenter identities are dropped here) */
  comments: { text: string; at: string | null }[];
}

/** A customer question candidate, before extraction and privacy filtering. */
export interface RawQuestion {
  text: string;
  origin: "comment" | "inbox" | "manual";
  sourceUrl: string | null;
  sourceLabel: string;
  askedAt: string | null;
  language?: string | null;
  itemExternalId?: string | null;
  /** set by the person who curated a manual line; wins over the keyword classifier */
  kind?: "question" | "objection" | "frustration" | "need" | null;
}

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const num = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === "") return undefined;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[, ]/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};
export const isoOrNull = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
export const httpUrl = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return /^https?:\/\/[^\s]+$/i.test(s) ? s.slice(0, 600) : null;
};
/** Keeps only metric keys whose values are real non-negative numbers. */
export function cleanMetrics(m: Partial<Record<MetricKey, unknown>>): Metrics {
  const out: Metrics = {};
  for (const k of METRIC_KEYS) {
    const v = num(m[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}
