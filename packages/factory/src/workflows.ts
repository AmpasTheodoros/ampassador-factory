import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DomainError } from "@aaf/core";
import type { Store } from "@aaf/database";
import type { ModelRouter } from "@aaf/brain";
import { FactoryStore } from "./store";
import {
  ScriptContent,
  scriptFromEvidence,
  generateScript,
  scriptProblems,
  editBeat,
  scriptHash,
  beatsOf,
  type ScriptBrief,
} from "./script";
import { StyleParams, template } from "./styles";
import { critique } from "./storyboard";
import { renderMotion } from "./render/motion";
import type { VoiceId } from "./render/voice";

/**
 * Content Factory workflows: deterministic orchestration around the studio. The model is used only to draft scripts
 * (budgeted Anthropic router); rendering is code; publishing needs an approval of the exact rendered file.
 */
export const VIDEO_TOOL = "video.approve_final";
export const RENDER_JOB = "factory.render";
export type User = { id: string; role: string };
const canWrite = (u: User) => ["owner", "admin", "member"].includes(u.role);
const must = (u: User) => {
  if (!canWrite(u)) throw new DomainError("forbidden", "Viewers cannot change the studio");
};

export async function createScript(
  f: FactoryStore,
  ws: string,
  u: User,
  brief: ScriptBrief,
  mode: "assemble" | "ai",
  router?: ModelRouter,
  referenceId?: string | null,
) {
  must(u);
  if (mode === "assemble")
    return { id: await f.insertScript(ws, { content: scriptFromEvidence(brief), by: `user:${u.id}`, referenceId }), model: null };
  const r = await generateScript(router, ws, brief);
  return { id: await f.insertScript(ws, { content: r.content, by: `user:${u.id}`, model: r.model, referenceId }), model: r.model };
}

/** Original variation of a script (AI only, budgeted). Lands as a new draft in the same lineage, with its own provenance. */
export async function scriptVariation(
  f: FactoryStore,
  ws: string,
  u: User,
  scriptId: string,
  router: ModelRouter | undefined,
  angle?: string,
) {
  must(u);
  const row = await f.getScript(ws, scriptId);
  if (!row) throw new DomainError("not_found", "Script not found");
  const s = ScriptContent.parse(row["content"]);
  const brief: ScriptBrief = {
    idea: s.title,
    evidence: s.evidence.map((e) => e.text).join(" "),
    evidenceSource: s.evidence[0]?.source ?? "",
    audience: s.audience,
    objective: s.objective,
    platform: s.platform,
    language: s.language,
    durationSec: s.durationSec,
  };
  const r = await generateScript(router, ws, brief, { variationOf: s, angle });
  return f.newVersion(ws, row, r.content, `user:${u.id}`, { ...r.model, variationOf: scriptId });
}

/** Saves edits to the beats. A draft is edited in place; a locked script gets a new draft version (the locked one never changes). */
export async function editScript(
  f: FactoryStore,
  ws: string,
  u: User,
  scriptId: string,
  edits: Record<string, { voice?: string; onScreen?: string }>,
  title?: string,
) {
  must(u);
  const row = await f.getScript(ws, scriptId);
  if (!row) throw new DomainError("not_found", "Script not found");
  let s = ScriptContent.parse(row["content"]);
  for (const [id, e] of Object.entries(edits)) {
    const b = beatsOf(s).find((x) => x.id === id);
    if (b && ((e.voice !== undefined && e.voice !== b.voice) || (e.onScreen !== undefined && e.onScreen !== b.onScreen)))
      s = editBeat(s, id, e);
  }
  if (title && title !== s.title) s = ScriptContent.parse({ ...s, title, origin: "edited" });
  if (scriptHash(s) === row["contentHash"]) return scriptId;
  if (row["status"] === "draft" && (await f.updateDraft(ws, scriptId, s))) return scriptId;
  return f.newVersion(ws, row, s, `user:${u.id}`);
}

export async function lockScript(f: FactoryStore, ws: string, u: User, scriptId: string) {
  must(u);
  const row = await f.getScript(ws, scriptId);
  if (!row) throw new DomainError("not_found", "Script not found");
  const problems = scriptProblems(ScriptContent.parse(row["content"]));
  if (problems.length) throw new DomainError("invalid_input", `Fix before locking: ${problems.join("; ")}`);
  if (!(await f.lockScript(ws, scriptId, `user:${u.id}`))) throw new DomainError("bad_state", "Script is already locked");
}

export async function createProject(
  f: FactoryStore,
  ws: string,
  u: User,
  p: { scriptId: string; templateId: string; params: StyleParams; styleId?: string | null; voice: VoiceId },
) {
  must(u);
  const s = await f.getScript(ws, p.scriptId);
  if (!s || s["status"] !== "locked") throw new DomainError("invalid_input", "Lock the script before producing it");
  const t = template(p.templateId);
  if (!t) throw new DomainError("invalid_input", "Unknown style");
  if (!t.renderer) throw new DomainError("not_renderable", `${t.name} cannot render yet: ${t.blockedBy}`);
  return f.insertProject(ws, {
    scriptId: p.scriptId,
    templateId: p.templateId,
    params: StyleParams.parse(p.params),
    styleId: p.styleId,
    voice: p.voice,
    by: `user:${u.id}`,
  });
}

/** Queues one render of the project's current script and style. Returns the render id; the caller enqueues the job. */
export async function queueRender(f: FactoryStore, ws: string, u: User, projectId: string) {
  must(u);
  const p = await f.getProject(ws, projectId);
  if (!p) throw new DomainError("not_found", "Project not found");
  const s = await f.getScript(ws, String(p["scriptId"]));
  if (!s || s["status"] !== "locked") throw new DomainError("invalid_input", "The project's script is not locked");
  const t = template(String(p["templateId"]))!;
  const busy = (await f.listRenders(ws, projectId)).some((r) => ["queued", "running"].includes(String(r["status"])));
  if (busy) throw new DomainError("bad_state", "A render of this project is already in progress");
  const r = await f.insertRender(ws, {
    projectId,
    scriptId: String(s["id"]),
    scriptHash: String(s["contentHash"]),
    templateId: t.id,
    params: StyleParams.parse(p["styleParams"]),
    voice: String(p["voice"]),
    renderer: t.renderer ?? "none",
    by: `user:${u.id}`,
  });
  await f.updateProject(ws, projectId, { status: "rendering", currentRenderId: r.id });
  return r;
}

/** Revise ONE scene: a new locked script version with that beat changed, then a new render (unchanged beats reuse their voice). */
export async function reviseScene(
  f: FactoryStore,
  ws: string,
  u: User,
  projectId: string,
  beatId: string,
  patch: { voice?: string; onScreen?: string },
) {
  must(u);
  const p = await f.getProject(ws, projectId);
  if (!p) throw new DomainError("not_found", "Project not found");
  const row = (await f.getScript(ws, String(p["scriptId"])))!;
  const next = editBeat(ScriptContent.parse(row["content"]), beatId, patch);
  const problems = scriptProblems(next);
  if (problems.length) throw new DomainError("invalid_input", problems.join("; "));
  const id = await f.newVersion(ws, row, next, `user:${u.id}`);
  await f.lockScript(ws, id, `user:${u.id}`);
  await f.updateProject(ws, projectId, { scriptId: id });
  return queueRender(f, ws, u, projectId);
}

/** Media files live under the media root, per workspace and project. Keys are relative and never contain "..". */
export const renderKey = (ws: string, projectId: string, version: number) => path.posix.join(ws, projectId, `r${version}`);
export function mediaPath(root: string, key: string) {
  const full = path.resolve(root, key);
  if (!full.startsWith(path.resolve(root) + path.sep)) throw new DomainError("forbidden", "Invalid media key");
  return full;
}

/**
 * The render job. Runs ONLY where the host enabled in-process rendering (never on Vercel) or in a dedicated render
 * worker. It executes the fixed renderer on stored project data: no command, path or code comes from a request.
 */
export async function executeRender(f: FactoryStore, ws: string, renderId: string, mediaRoot: string) {
  const r = await f.getRender(ws, renderId);
  if (!r) throw new DomainError("permanent_not_found", "Render not found");
  if (!(await f.claimRender(ws, renderId))) return { skipped: true, status: String(r["status"]) };
  try {
    const s = (await f.getScript(ws, String(r["scriptId"])))!;
    if (s["contentHash"] !== r["scriptHash"]) throw new DomainError("permanent", "The script changed after the render was queued");
    const script = ScriptContent.parse(s["content"]);
    const params = StyleParams.parse(r["styleParams"]);
    const t = template(String(r["templateId"]))!;
    const key = renderKey(ws, String(r["projectId"]), Number(r["version"]));
    const dir = mediaPath(mediaRoot, key);
    const prev = (await f.listRenders(ws, String(r["projectId"]))).find((x) => x["status"] === "succeeded" && x["storageKey"]);
    const out = await renderMotion({
      dir,
      script,
      template: t,
      style: params,
      voice: String(r["voice"]) as VoiceId,
      reuseVoiceFrom: prev ? mediaPath(mediaRoot, String(prev["storageKey"])) : undefined,
    });
    const notes = critique(out.storyboard, script, params);
    await f.finishRender(ws, renderId, {
      ok: true,
      storageKey: key,
      sha256: out.sha256,
      bytes: out.probe.bytes,
      durationMs: Math.round(out.probe.durationSec * 1000),
      width: out.probe.width,
      height: out.probe.height,
      probe: out.probe,
      storyboard: out.storyboard,
      critique: notes,
      reusedBeats: out.reusedBeats,
      costEur: 0,
      costNote: `local ffmpeg render + ${r["voice"] === "none" ? "no voice" : "offline system voice"}: no provider charge`,
    });
    await f.updateProject(ws, String(r["projectId"]), { status: "ready", currentRenderId: renderId });
    return { ok: true, sha256: out.sha256, durationSec: out.probe.durationSec };
  } catch (e) {
    try {
      await f.finishRender(ws, renderId, { ok: false, error: (e as Error).message });
      await f.updateProject(ws, String(r["projectId"]), { status: "failed" });
    } catch {
      throw e; // a database error aborted the transaction: surface the ORIGINAL error on the job, not "transaction aborted"
    }
    return { ok: false, error: (e as Error).message };
  }
}

/** Checks the stored file still hashes to what was rendered (and approved). */
export function fileMatches(mediaRoot: string, key: string, sha256: string) {
  const file = path.join(mediaPath(mediaRoot, key), "video.mp4");
  return fs.existsSync(file) && createHash("sha256").update(fs.readFileSync(file)).digest("hex") === sha256;
}

export interface VideoApprovalPayload {
  renderId: string;
  projectId: string;
  sha256: string;
  scriptId: string;
  scriptHash: string;
  title: string;
  durationMs: number;
  width: number;
  height: number;
  templateId: string;
}

/**
 * Approvals of final videos (succeeded = approved and released for publishing). `current` is false once the project
 * has a newer render: an approval covers one file, so an edited video is NOT approved until its own approval succeeds.
 */
export async function approvedVideos(store: Store, ws: string) {
  const f = new FactoryStore(store.db);
  const out = [];
  for (const a of (await store.listApprovals(ws, "succeeded")).filter((x) => x["toolId"] === VIDEO_TOOL)) {
    const p = a["payload"] as VideoApprovalPayload;
    const project = await f.getProject(ws, p.projectId);
    const render = await f.getRender(ws, p.renderId);
    const current = !!project && project["currentRenderId"] === p.renderId && render?.["sha256"] === p.sha256;
    out.push({ approvalId: String(a["id"]), decidedAt: a["decidedAt"] as string | undefined, current, ...p });
  }
  return out;
}
