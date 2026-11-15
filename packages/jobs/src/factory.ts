import path from "node:path";
import { DomainError } from "@aaf/core";
import { FactoryStore, executeRender, mediaStoreFrom, RENDER_JOB, type MediaStore } from "@aaf/factory";
import { brainHandlers, type BrainServices } from "./handlers";
import type { Handlers } from "./runner";
import type { RuntimeEnv } from "./runtime";

/**
 * Where renders run. "in_process": the app's own job runner renders (local and test runtimes only; refused on Vercel,
 * where a request cannot hold a long render). "worker": render jobs wait in the queue for the dedicated render worker.
 */
export function renderMode(env: RuntimeEnv): "in_process" | "worker" {
  if (env.VERCEL_ENV) return "worker";
  return env.AAF_RENDER_MODE === "worker" ? "worker" : "in_process";
}
/** Worker scratch (and the local media backend's root). Never served directly. */
export const mediaRoot = (env: RuntimeEnv) => path.resolve(/*turbopackIgnore: true*/ env.AAF_MEDIA_DIR || ".aaf-media");

/** The media store for this process: Supabase Storage when configured, else the local disk (dev and tests). */
export function mediaStore(env: RuntimeEnv): MediaStore {
  return mediaStoreFrom({
    backend: env.AAF_MEDIA_BACKEND,
    root: mediaRoot(env),
    publicBase: `${(env.AAF_APP_ORIGIN ?? "http://localhost:3000").replace(/\/$/, "")}/api/public-media`,
    storageUrl: env.AAF_STORAGE_URL,
    secretKey: env.AAF_STORAGE_SECRET_KEY,
    privateBucket: env.AAF_MEDIA_PRIVATE_BUCKET,
    publicBucket: env.AAF_MEDIA_PUBLIC_BUCKET,
    screensBucket: env.AAF_MEDIA_SCREENS_BUCKET,
  });
}

export function renderHandler(media: MediaStore, scratch: string, elevenLabsKey?: string): Handlers<BrainServices>[string] {
  return async (ctx) => {
    const renderId = String(ctx.job.input["renderId"] ?? "");
    if (!renderId) throw new DomainError("permanent_bad_input", `${RENDER_JOB} needs renderId`);
    await ctx.progress(5, "rendering");
    const out = await executeRender(new FactoryStore(ctx.store.db), ctx.workspaceId, renderId, { media, scratch, elevenLabsKey });
    return { kind: "done", output: out };
  };
}

/** The handlers this process may run. The render handler is present only where rendering is allowed. */
export function handlersFor(env: RuntimeEnv): Handlers<BrainServices> {
  return renderMode(env) === "in_process"
    ? { ...brainHandlers, [RENDER_JOB]: renderHandler(mediaStore(env), mediaRoot(env), env.ELEVENLABS_API_KEY) }
    : brainHandlers;
}
