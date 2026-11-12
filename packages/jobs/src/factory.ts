import path from "node:path";
import { DomainError } from "@aaf/core";
import { FactoryStore, executeRender, RENDER_JOB } from "@aaf/factory";
import { brainHandlers, type BrainServices } from "./handlers";
import type { Handlers } from "./runner";
import type { RuntimeEnv } from "./runtime";

/**
 * Where renders run. "in_process": the app's own job runner renders (local and test runtimes only; refused on Vercel,
 * where a request cannot hold a long render). "worker": render jobs wait in the queue for a dedicated render worker,
 * which registers the same handler. Off by default on hosts.
 */
export function renderMode(env: RuntimeEnv): "in_process" | "worker" {
  if (env.VERCEL_ENV) return "worker";
  return env.AAF_RENDER_MODE === "worker" ? "worker" : "in_process";
}
export const mediaRoot = (env: RuntimeEnv) => path.resolve(/*turbopackIgnore: true*/ env.AAF_MEDIA_DIR || ".aaf-media");

export function renderHandler(root: string): Handlers<BrainServices>[string] {
  return async (ctx) => {
    const renderId = String(ctx.job.input["renderId"] ?? "");
    if (!renderId) throw new DomainError("permanent_bad_input", `${RENDER_JOB} needs renderId`);
    await ctx.progress(5, "rendering");
    const out = await executeRender(new FactoryStore(ctx.store.db), ctx.workspaceId, renderId, root);
    return { kind: "done", output: out };
  };
}

/** The handlers this process may run. The render handler is present only where rendering is allowed. */
export function handlersFor(env: RuntimeEnv): Handlers<BrainServices> {
  return renderMode(env) === "in_process" ? { ...brainHandlers, [RENDER_JOB]: renderHandler(mediaRoot(env)) } : brainHandlers;
}
