import { z } from "zod";

/**
 * One owner-approved social post: a hosted video, the exact text per platform
 * and the time it may go out. Written by hand (or by the Studio later) and
 * In AAF it is built from an approved publication, never written by hand. Ported from simply-clone src/tracker/social/spec.ts.
 */
export const socialPostSpec = z.object({
  id: z.string().regex(/^[a-z0-9-]{3,64}$/),
  /** Public HTTPS URL of the MP4 (Meta and Threads fetch it themselves). */
  videoUrl: z.url({ protocol: /^https$/ }),
  videoSha256: z.string().regex(/^[0-9a-f]{64}$/),
  videoBytes: z.number().int().positive(),
  /** Earliest publish time, ISO 8601 with offset. */
  scheduledAt: z.iso.datetime({ offset: true }),
  /** Who approved the exact text and video, and when. A draft carries "PENDING" and cannot run. */
  approvedBy: z
    .string()
    .min(2)
    .refine((v) => v !== "PENDING", "not approved yet: set approvedBy/approvedAt once the owner approves the exact text"),
  approvedAt: z.iso.datetime({ offset: true }),
  platforms: z
    .object({
      facebook: z.object({ description: z.string().min(1).max(2200) }).optional(),
      instagram: z.object({
        caption: z.string().min(1).max(2200),
        kind: z.enum(["feed", "trial"]).optional(),
        isAiGenerated: z.boolean().optional(),
        shareTrialAutomatically: z.boolean().optional(),
      }).optional(),
      threads: z.object({ text: z.string().min(1).max(500) }).optional(),
      linkedin: z.object({ commentary: z.string().min(1).max(3000), title: z.string().max(200).optional() }).optional(),
      /** YouTube Short (vertical, up to 3 min). containsSyntheticMedia is YouTube's altered/synthetic content disclosure and must be stated. */
      youtube: z
        .object({
          title: z.string().min(1).max(100),
          description: z.string().max(5000).default(""),
          tags: z.array(z.string().min(1).max(100)).max(30).default([]),
          privacyStatus: z.enum(["public", "unlisted", "private"]).default("public"),
          categoryId: z.string().regex(/^\d+$/).default("22"),
          containsSyntheticMedia: z.boolean(),
        })
        .optional(),
    })
    .refine((p) => Object.keys(p).length > 0, "at least one platform"),
});

export type SocialPostSpec = z.infer<typeof socialPostSpec>;
export type Platform = "facebook" | "instagram" | "threads" | "linkedin" | "youtube";
export const PLATFORMS: Platform[] = ["facebook", "instagram", "threads", "linkedin", "youtube"];

/** Hours after scheduledAt during which a run may still publish. A date-based cron line fires again next year; this keeps it inert. */
export const PUBLISH_WINDOW_HOURS = 36;

export function publishWindow(spec: SocialPostSpec, now: Date): "early" | "open" | "closed" {
  const at = Date.parse(spec.scheduledAt);
  if (now.getTime() < at) return "early";
  if (now.getTime() > at + PUBLISH_WINDOW_HOURS * 3_600_000) return "closed";
  return "open";
}
