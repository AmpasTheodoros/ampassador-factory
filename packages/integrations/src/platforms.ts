/**
 * Platform capability matrix (Phase 1 covers X text; the rest is recorded so later phases validate the same way).
 * Text limits are Buffer's documented limits (developers.buffer.com/guides/character-limits, read 2026-11-12).
 * Media requirements for Instagram and TikTok are our rule (Buffer does not state them explicitly).
 */
export interface PlatformCapability {
  network: string;
  label: string;
  textLimit: number;
  /** a higher limit some accounts have (e.g. X Premium); used only when the owner marked the channel */
  premiumTextLimit?: number;
  textOnlyAllowed: boolean;
  media: string;
  /** what Phase 1 can schedule */
  phase1: boolean;
  /** a vertical video (Content Factory) can be scheduled through the provider */
  video: boolean;
}

export const PLATFORMS: Record<string, PlatformCapability> = {
  twitter: {
    network: "twitter",
    label: "X",
    textLimit: 280,
    premiumTextLimit: 25_000,
    textOnlyAllowed: true,
    media: "up to 4 images or 1 video; threads via metadata",
    phase1: true,
    video: true,
  },
  instagram: {
    network: "instagram",
    label: "Instagram",
    textLimit: 2_196,
    textOnlyAllowed: false,
    media: "image or video required (post, reel, story)",
    phase1: false,
    video: true,
  },
  tiktok: {
    network: "tiktok",
    label: "TikTok",
    textLimit: 2_200,
    textOnlyAllowed: false,
    media: "video required (4,000 characters for photo posts)",
    phase1: false,
    video: true,
  },
  linkedin: {
    network: "linkedin",
    label: "LinkedIn",
    textLimit: 3_000,
    textOnlyAllowed: true,
    media: "optional image, video or document",
    phase1: false,
    video: false,
  },
  threads: { network: "threads", label: "Threads", textLimit: 500, textOnlyAllowed: true, media: "optional", phase1: false, video: false },
};

/** Content channel names used by approved posts -> provider network names. */
export const CONTENT_CHANNEL_TO_NETWORK: Record<string, string> = {
  x: "twitter",
  instagram: "instagram",
  tiktok: "tiktok",
  linkedin: "linkedin",
};

/**
 * X counts most characters as 1 and wide ones (emoji, CJK) as 2. UTF-16 length is a close, slightly conservative
 * approximation: it never under-counts emoji. URLs are not shortened here (X counts them as 23), so a post with long
 * links may be refused here although X would accept it. That errs on the safe side.
 */
export const textLength = (text: string) => text.length;

export function validatePost(
  network: string,
  text: string,
  opts: { premium?: boolean; dueAt?: string; now?: number; hasMedia?: boolean } = {},
): string[] {
  const problems: string[] = [];
  const p = PLATFORMS[network];
  if (!p) return [`${network} is not a supported publishing network`];
  if (opts.hasMedia ? !p.video : !p.phase1)
    problems.push(`${p.label} ${opts.hasMedia ? "video" : "text"} scheduling is not available yet (${p.media})`);
  if (!text.trim()) problems.push("The post text is empty");
  const limit = opts.premium && p.premiumTextLimit ? p.premiumTextLimit : p.textLimit;
  if (textLength(text) > limit) problems.push(`${p.label} allows ${limit} characters; this post has ${textLength(text)}`);
  if (!p.textOnlyAllowed && !opts.hasMedia) problems.push(`${p.label} needs media: ${p.media}`);
  if (opts.dueAt !== undefined) {
    const t = new Date(opts.dueAt).getTime();
    if (Number.isNaN(t)) problems.push("The publish time is not a valid date");
    else if (t < (opts.now ?? Date.now()) + 5 * 60_000) problems.push("The publish time must be at least 5 minutes in the future");
    else if (t > (opts.now ?? Date.now()) + 366 * 24 * 3600_000) problems.push("The publish time is more than a year away");
  }
  return problems;
}

/**
 * Converts a wall-clock time typed in a time zone ("2026-11-20T09:30" in Europe/Athens) to an absolute ISO instant.
 * Uses Intl only (no dependency); handles DST by correcting with the zone offset at the result.
 */
export function zonedToUtc(local: string, timeZone: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) throw new Error("Expected a local time like 2026-11-20T09:30");
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  const offset = (t: number) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
        .formatToParts(new Date(t))
        .map((p) => [p.type, p.value]),
    );
    return Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!) - t;
  };
  let t = asUtc - offset(asUtc);
  t = asUtc - offset(t); // second pass settles DST boundaries
  return new Date(t).toISOString();
}

export function formatInZone(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}
