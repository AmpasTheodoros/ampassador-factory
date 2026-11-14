import { DomainError } from "@aaf/core";
import { normalizeInstagram, normalizeTikTok } from "./apify";
import {
  RESEARCH_PLATFORMS,
  cleanMetrics,
  httpUrl,
  isoOrNull,
  num,
  sha,
  type ObservedItem,
  type RawQuestion,
  type ResearchPlatform,
} from "./types";

/**
 * Manual reference import: the complete pipeline without a live provider. Accepts
 *  - a JSON array exported from the Apify Instagram or TikTok scraper (detected by its fields), or
 *  - CSV with a header: platform,url,author,caption,published_at,views,likes,comments,shares,saves,followers,duration_sec,format,id
 * Recorded as mode "manual": the UI and provenance never claim a provider was called.
 */

/** RFC-4180-ish CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        f += '"';
        i++;
      } else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(f);
      f = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(f);
      f = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else f += c;
  }
  row.push(f);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

const platformOf = (v: string): ResearchPlatform => {
  const p = v.trim().toLowerCase();
  return (RESEARCH_PLATFORMS as readonly string[]).includes(p) ? (p as ResearchPlatform) : "other";
};
const fromUrl = (u: string | null): ResearchPlatform =>
  !u
    ? "other"
    : /instagram\.com/i.test(u)
      ? "instagram"
      : /tiktok\.com/i.test(u)
        ? "tiktok"
        : /youtu(be\.com|\.be)/i.test(u)
          ? "youtube"
          : /linkedin\.com/i.test(u)
            ? "linkedin"
            : /(x|twitter)\.com/i.test(u)
              ? "x"
              : "other";

function genericItem(r: Record<string, string | undefined>): ObservedItem | null {
  const url = httpUrl(r["url"]);
  const caption = (r["caption"] ?? r["text"] ?? "").slice(0, 4000);
  if (!url && !caption.trim()) return null;
  const platform = r["platform"] ? platformOf(r["platform"]) : fromUrl(url);
  const f = (r["format"] ?? "").toLowerCase();
  return {
    platform,
    externalId: (r["id"] || "").trim() || `url:${sha(url ?? caption).slice(0, 32)}`,
    sourceUrl: url,
    authorHandle: (r["author"] ?? "").trim().replace(/^@/, "") || null,
    authorFollowers: num(r["followers"]) ?? null,
    caption,
    hashtags: [...caption.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1]!).slice(0, 40),
    format: f === "video" || f === "image" || f === "carousel" ? f : platform === "tiktok" ? "video" : "unknown",
    durationSec: num(r["duration_sec"]) ?? null,
    publishedAt: isoOrNull(r["published_at"]),
    language: (r["language"] ?? "").trim() || null,
    metrics: cleanMetrics({ views: r["views"], likes: r["likes"], comments: r["comments"], shares: r["shares"], saves: r["saves"] }),
    comments: [],
  };
}

export interface ParsedImport {
  items: ObservedItem[];
  skipped: number;
  format: "apify_instagram_json" | "apify_tiktok_json" | "generic_json" | "csv";
}

export function parseItemsImport(text: string, maxItems = 500): ParsedImport {
  const t = text.trim();
  if (!t) throw new DomainError("invalid_input", "Paste a CSV or a JSON export");
  if (t.startsWith("[")) {
    let arr: unknown;
    try {
      arr = JSON.parse(t);
    } catch {
      throw new DomainError("invalid_input", "The JSON could not be read");
    }
    if (!Array.isArray(arr)) throw new DomainError("invalid_input", "Expected a JSON array of items");
    const objs = arr.filter((x): x is Record<string, unknown> => !!x && typeof x === "object").slice(0, maxItems);
    const tiktok = objs.some((x) => "webVideoUrl" in x || "authorMeta" in x);
    const insta = !tiktok && objs.some((x) => "shortCode" in x || "ownerUsername" in x);
    const norm = tiktok
      ? normalizeTikTok
      : insta
        ? normalizeInstagram
        : (x: Record<string, unknown>) =>
            genericItem(Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v == null ? undefined : String(v)])));
    const items = objs.map(norm).filter((x): x is ObservedItem => !!x);
    return {
      items,
      skipped: arr.length - items.length,
      format: tiktok ? "apify_tiktok_json" : insta ? "apify_instagram_json" : "generic_json",
    };
  }
  const rows = parseCsv(t);
  if (rows.length < 2) throw new DomainError("invalid_input", "The CSV needs a header row and at least one data row");
  const head = rows[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  if (!head.includes("url") && !head.includes("caption"))
    throw new DomainError("invalid_input", "The CSV header must include at least url or caption");
  const data = rows.slice(1, maxItems + 1);
  const items = data.map((r) => genericItem(Object.fromEntries(head.map((h, i) => [h, r[i]])))).filter((x): x is ObservedItem => !!x);
  return { items, skipped: rows.length - 1 - items.length, format: "csv" };
}

/**
 * Questions, one per line: `question text | https://source.url | 2026-10-02 | source label | kind` (only the text is required;
 * kind is question, objection, frustration or need).
 * A line without a source URL needs a label (e.g. "sales call notes") so the provenance is never blank.
 */
const KINDS = ["question", "objection", "frustration", "need"] as const;
export function parseQuestionsImport(text: string, defaultLabel: string, max = 500): RawQuestion[] {
  const out: RawQuestion[] = [];
  for (const line of text.split(/\r?\n/).slice(0, max)) {
    if (!line.trim()) continue;
    const [q, url, date, label, kind] = line.split("|").map((x) => x.trim());
    if (!q) continue;
    out.push({
      text: q.slice(0, 600),
      origin: "manual",
      sourceUrl: httpUrl(url),
      sourceLabel: (label || defaultLabel || "manual import").slice(0, 120),
      askedAt: isoOrNull(date),
      kind: KINDS.find((k) => k === (kind ?? "").toLowerCase()) ?? null,
    });
  }
  if (!out.length) throw new DomainError("invalid_input", "Paste at least one question (one per line)");
  return out;
}
