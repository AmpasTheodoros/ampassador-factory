import type { Platform } from "./spec";

/**
 * Per-destination publishing state. Ported from simply-clone src/tracker/social/state.ts, where it was a JSON file on
 * the VPS; here it is an interface so AAF keeps it in its database (one row per publication). The rule is unchanged:
 * every provider id is written BEFORE the next call that depends on it, so a repeated run resumes the same upload
 * instead of creating a second post, and a destination whose final publish call was sent but never answered becomes
 * `uncertain` and is never retried automatically.
 */
export type PlatformStatus = "pending" | "in_progress" | "published" | "failed" | "uncertain";

export type PlatformState = {
  status: PlatformStatus;
  /** Last step reached, e.g. "container_created", "publish_sent". */
  step?: string;
  ids: Record<string, string>;
  postId?: string;
  permalink?: string;
  error?: string;
  attempts: number;
  updatedAt: string;
};

export interface StateStore {
  platform(p: Platform): PlatformState;
  /** Must persist before it resolves: the adapters await it and rely on it to never repeat a step. */
  update(p: Platform, patch: Partial<PlatformState>): PlatformState | Promise<PlatformState>;
}

/** In-memory store (tests, and the shape a database store mirrors). */
export class MemoryStateStore implements StateStore {
  platforms: Partial<Record<Platform, PlatformState>> = {};
  platform(p: Platform): PlatformState {
    return (this.platforms[p] ??= { status: "pending", ids: {}, attempts: 0, updatedAt: new Date().toISOString() });
  }
  update(p: Platform, patch: Partial<PlatformState>): PlatformState {
    const s = this.platform(p);
    Object.assign(s, patch, { updatedAt: new Date().toISOString() });
    return s;
  }
}
