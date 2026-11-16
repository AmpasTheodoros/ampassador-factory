import fs from "node:fs";
import path from "node:path";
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
import { renderSaasDemo } from "./render/saas-demo";
import { renderCinematic } from "./render/cinematic";
import { renderComposer } from "./render/composer";
import { proposeStoryboard, ComposerScreen } from "./composer/model";
import { checkCinematic, shotsFor, DEFAULT_CINEMATIC, QUALITY, type CinematicConfig, type Quality, type Shot } from "./cinematic";
import type { VoiceId } from "./render/voice";
import type { MediaStore } from "./media";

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
  researchOpportunityId?: string | null,
  /** the brand selected in the studio; a script from a research opportunity takes that opportunity's brand instead */
  brandId?: string | null,
) {
  must(u);
  if (mode === "assemble")
    return {
      id: await f.insertScript(ws, { content: scriptFromEvidence(brief), by: `user:${u.id}`, referenceId, researchOpportunityId, brandId }),
      model: null,
    };
  const r = await generateScript(router, ws, brief);
  return {
    id: await f.insertScript(ws, { content: r.content, by: `user:${u.id}`, model: r.model, referenceId, researchOpportunityId, brandId }),
    model: r.model,
  };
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
    evidence: s.evidence[0]?.text ?? "",
    evidenceSource: s.evidence[0]?.source ?? "",
    audience: s.audience,
    objective: s.objective,
    platform: s.platform,
    language: s.language,
    durationSec: s.durationSec,
    sources: s.evidence.slice(1),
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
  if (t.renderer === "chrome_motion" && !p.params.demo?.screens.length)
    throw new DomainError("invalid_input", `${t.name} needs your product screenshots: add them in Styles, then choose that saved style`);
  let params = StyleParams.parse(p.params);
  if (t.renderer === "chrome_composer") {
    // a new project starts from a deterministic storyboard proposal (not approved); real screens come from the saved style
    const script = ScriptContent.parse(s["content"]);
    const screens = (params.demo?.screens ?? []).map((d) => ComposerScreen.parse({ key: d.key, width: d.width, height: d.height, source: "saved style screenshot" }));
    // an ElevenLabs voice is chosen afterwards in Voice Studio; rendering refuses until one is chosen and approved
    params = { ...params, composer: params.composer ?? proposeStoryboard(script, screens), voiceApproval: null };
  }
  if (t.renderer === "three_cinematic") {
    // a new project starts at preview quality with no approved direction, whatever the saved style holds
    const script = ScriptContent.parse(s["content"]);
    const c = checkCinematic(script, { ...DEFAULT_CINEMATIC, ...params.cinematic, quality: "preview", direction: null });
    params = { ...params, cinematic: { ...c, shots: shotsFor(script, c) } };
  }
  return f.insertProject(ws, {
    scriptId: p.scriptId,
    templateId: p.templateId,
    params,
    styleId: p.styleId,
    voice: p.voice,
    by: `user:${u.id}`,
  });
}

/** Queues one render of the project's current script and style. Returns the render id; the caller enqueues the job. */
export async function queueRender(f: FactoryStore, ws: string, u: User, projectId: string, o: { quality?: Quality; preview?: boolean } = {}) {
  must(u);
  const p = await f.getProject(ws, projectId);
  if (!p) throw new DomainError("not_found", "Project not found");
  const s = await f.getScript(ws, String(p["scriptId"]));
  if (!s || s["status"] !== "locked") throw new DomainError("invalid_input", "The project's script is not locked");
  const t = template(String(p["templateId"]))!;
  const busy = (await f.listRenders(ws, projectId)).some((r) => ["queued", "running"].includes(String(r["status"])));
  if (busy) throw new DomainError("bad_state", "A render of this project is already in progress");
  let params = StyleParams.parse(p["styleParams"]);
  if (t.renderer === "three_cinematic") {
    const script = ScriptContent.parse(s["content"]);
    const c = checkCinematic(script, { ...DEFAULT_CINEMATIC, ...params.cinematic, quality: o.quality ?? params.cinematic?.quality ?? "preview" });
    // higher sampling only after a person approved the visual direction of a preview
    if (c.quality === "final" && !c.direction)
      throw new DomainError("bad_state", "Approve the visual direction of a preview before rendering the final cinematic version");
    params = { ...params, cinematic: { ...c, shots: shotsFor(script, c) } };
  }
  if (t.renderer === "chrome_composer") {
    if (!params.composer) throw new DomainError("bad_state", "This project has no storyboard");
    if (!o.preview && !params.composer.approvedAt) throw new DomainError("bad_state", "Approve the storyboard before the final render (or render a preview)");
  }
  // any template: the approved voice budget travels with THIS render and is consumed; the next render needs a new approval
  if (params.voiceApproval) await f.updateProject(ws, projectId, { params: { ...StyleParams.parse(p["styleParams"]), voiceApproval: null } });
  const r = await f.insertRender(ws, {
    projectId,
    scriptId: String(s["id"]),
    scriptHash: String(s["contentHash"]),
    templateId: t.id,
    params,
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

/** Fields that define the look of a Cinematic 3D film; changing one withdraws the approved visual direction. */
const LOOK_KEYS = ["scene", "lens", "lighting", "dof", "accent2"] as const;

/**
 * Saves Cinematic 3D settings on the project (storyboard shots, lens, light, sound, still times), validated against
 * the project's script. Changing the look (scene, lens, lighting, depth of field, second accent) clears the approved
 * visual direction, so the final needs a new preview approval; storyboard and sound changes keep it.
 */
export async function updateCinematic(
  f: FactoryStore,
  ws: string,
  u: User,
  projectId: string,
  patch: Partial<Omit<CinematicConfig, "direction">>,
) {
  must(u);
  const p = await f.getProject(ws, projectId);
  if (!p) throw new DomainError("not_found", "Project not found");
  if (template(String(p["templateId"]))?.renderer !== "three_cinematic") throw new DomainError("invalid_input", "Not a Cinematic 3D project");
  const s = await f.getScript(ws, String(p["scriptId"]));
  const script = ScriptContent.parse(s!["content"]);
  const params = StyleParams.parse(p["styleParams"]);
  const cur = checkCinematic(script, { ...DEFAULT_CINEMATIC, ...params.cinematic });
  const safe: Record<string, unknown> = { ...patch };
  delete safe["direction"]; // only approveDirection sets it
  const next = checkCinematic(script, { ...cur, ...safe });
  const lookChanged = LOOK_KEYS.some((k) => JSON.stringify(cur[k]) !== JSON.stringify(next[k]));
  const c: CinematicConfig = { ...next, shots: shotsFor(script, next), direction: lookChanged ? null : cur.direction };
  await f.updateProject(ws, projectId, { params: StyleParams.parse({ ...params, cinematic: c }) });
  return { lookChanged, cinematic: c };
}

/** A person approves the visual direction of a finished preview or stills render: this unlocks the final render. */
export async function approveDirection(f: FactoryStore, ws: string, u: User, projectId: string, renderId: string) {
  must(u);
  const p = await f.getProject(ws, projectId);
  const r = await f.getRender(ws, renderId);
  if (!p || !r || r["projectId"] !== projectId) throw new DomainError("not_found", "Render not found");
  if (r["status"] !== "succeeded" || !r["sha256"]) throw new DomainError("invalid_input", "Only a finished render can set the visual direction");
  const rp = StyleParams.parse(r["styleParams"]);
  const params = StyleParams.parse(p["styleParams"]);
  const cur = params.cinematic;
  if (!rp.cinematic || !cur) throw new DomainError("invalid_input", "Not a Cinematic 3D render");
  // the approved file must show the look the project has now
  for (const k of LOOK_KEYS)
    if (JSON.stringify(rp.cinematic[k]) !== JSON.stringify(cur[k]))
      throw new DomainError("bad_state", `This render was made with a different ${k}; render a new preview first`);
  const direction = { renderId, sha256: String(r["sha256"]), by: `user:${u.id}`.slice(0, 80), at: new Date().toISOString() };
  await f.updateProject(ws, projectId, { params: StyleParams.parse({ ...params, cinematic: { ...cur, direction } }) });
  return direction;
}

/** Revise ONE shot (subject or camera move) and render a new version; the script and its narration stay as they are. */
export async function reviseShot(
  f: FactoryStore,
  ws: string,
  u: User,
  projectId: string,
  beatId: string,
  patch: Partial<Pick<Shot, "subject" | "camera">>,
  quality: Quality,
) {
  must(u);
  const p = await f.getProject(ws, projectId);
  if (!p) throw new DomainError("not_found", "Project not found");
  const s = await f.getScript(ws, String(p["scriptId"]));
  const script = ScriptContent.parse(s!["content"]);
  const c = StyleParams.parse(p["styleParams"]).cinematic;
  if (!c) throw new DomainError("invalid_input", "Not a Cinematic 3D project");
  const cur = shotsFor(script, c);
  if (!cur.some((x) => x.beatId === beatId)) throw new DomainError("invalid_input", "Unknown shot");
  await updateCinematic(f, ws, u, projectId, { shots: cur.map((x) => (x.beatId === beatId ? { ...x, ...patch } : x)) });
  return queueRender(f, ws, u, projectId, { quality });
}
export const qualityLabel = (q: Quality) => QUALITY[q].label;

/** Media files live under the media root, per workspace and project. Keys are relative and never contain "..". */
export const renderKey = (ws: string, projectId: string, version: number) => path.posix.join(ws, projectId, `r${version}`);
export function mediaPath(root: string, key: string) {
  const full = path.resolve(root, key);
  if (!full.startsWith(path.resolve(root) + path.sep)) throw new DomainError("forbidden", "Invalid media key");
  return full;
}

/**
 * Object key of a render's video: content-addressed under the render version (`<ws>/<project>/r<n>/<sha256>.mp4`), so a
 * retry after a crash between upload and record never collides with, or overwrites, an earlier attempt's object.
 */
export const videoKey = (key: string, sha256: string) => `${key}/${sha256}.mp4`;
const dirOfStorageKey = (k: string) => k.replace(/\/[^/]+\.mp4$/, "");

export interface RenderPlan {
  ws: string;
  renderId: string;
  projectId: string;
  key: string;
  workDir: string;
  prevWorkDir?: string;
  script: ScriptContent;
  params: StyleParams;
  templateId: string;
  voice: VoiceId;
  /** shared ElevenLabs take cache on the worker (paid takes are never generated twice) */
  voiceCacheDir?: string;
}
export interface ProducedRender {
  storageKey: string;
  backend: "local" | "supabase";
  sha256: string;
  bytes: number;
  probe: import("./render/ffmpeg").Probe;
  storyboard: import("./storyboard").Storyboard;
  critique: import("./storyboard").Critique[];
  reusedBeats: string[];
}

/**
 * Step 1 (database): claim the render (queued -> running, or a stale 'running' whose worker died) and load what it
 * needs. Returns null when another worker owns it or it is already finished: never render the same version twice.
 */
export async function prepareRender(
  f: FactoryStore,
  ws: string,
  renderId: string,
  scratch: string,
  staleSeconds = 900,
): Promise<RenderPlan | null> {
  const r = await f.getRender(ws, renderId);
  if (!r) throw new DomainError("permanent_not_found", "Render not found");
  if (!(await f.claimRender(ws, renderId, staleSeconds))) return null;
  const s = (await f.getScript(ws, String(r["scriptId"])))!;
  if (s["contentHash"] !== r["scriptHash"]) throw new DomainError("permanent", "The script changed after the render was queued");
  const key = renderKey(ws, String(r["projectId"]), Number(r["version"]));
  const prev = (await f.listRenders(ws, String(r["projectId"]))).find((x) => x["status"] === "succeeded" && x["storageKey"]);
  return {
    ws,
    renderId,
    projectId: String(r["projectId"]),
    key,
    workDir: mediaPath(path.join(scratch, "work"), key),
    prevWorkDir: prev ? mediaPath(path.join(scratch, "work"), dirOfStorageKey(String(prev["storageKey"]))) : undefined,
    script: ScriptContent.parse(s["content"]),
    params: StyleParams.parse(r["styleParams"]),
    templateId: String(r["templateId"]),
    voice: String(r["voice"]) as VoiceId,
    voiceCacheDir: path.join(scratch, "voice-cache"),
  };
}

/** Step 2 (NO database transaction): render with the fixed renderer, upload, and verify the stored bytes. */
export async function produceRender(
  plan: RenderPlan,
  media: MediaStore,
  onStep?: (pct: number, note: string) => Promise<void>,
  /** provider credentials passed in by the process boot (never read from the environment here) */
  secrets: { elevenLabsKey?: string } = {},
): Promise<ProducedRender> {
  const t = template(plan.templateId)!;
  const reuseVoiceFrom = plan.prevWorkDir && fs.existsSync(plan.prevWorkDir) ? plan.prevWorkDir : undefined;
  let out: { file: string; sha256: string; probe: import("./render/ffmpeg").Probe; storyboard: import("./storyboard").Storyboard; reusedBeats: string[] };
  if (t.renderer === "chrome_motion") {
    const demo = plan.params.demo;
    if (!demo?.screens.length)
      throw new DomainError("permanent_bad_input", "SaaS Demo needs at least one screenshot; none is saved with this style");
    // screenshots come from the same private store as renders, by key; nothing else is fetched
    const screenFiles: Record<string, string> = {};
    const inDir = path.join(plan.workDir, "in");
    fs.mkdirSync(inDir, { recursive: true });
    for (const [i, sc] of demo.screens.entries()) {
      const r = await media.read(sc.key);
      if (!r.body) throw new DomainError("permanent_not_found", `Screenshot ${i + 1} is not in storage`);
      const f = path.join(inDir, `screen${i}${path.extname(sc.key).toLowerCase() || ".png"}`);
      fs.writeFileSync(f, r.body);
      screenFiles[sc.key] = f;
    }
    const eleven =
      plan.voice === "elevenlabs" && plan.params.eleven
        ? {
            config: plan.params.eleven,
            ctx: { apiKey: secrets.elevenLabsKey, cacheDir: plan.voiceCacheDir ?? path.join(plan.workDir, "voice-cache"), approvedChars: plan.params.voiceApproval?.chars ?? 0, spent: { chars: 0 } },
          }
        : undefined;
    out = await renderSaasDemo({ dir: plan.workDir, script: plan.script, template: t, style: plan.params, demo, screenFiles, voice: plan.voice, reuseVoiceFrom, onStep, eleven });
  } else if (t.renderer === "chrome_composer") {
    const comp = plan.params.composer;
    if (!comp) throw new DomainError("permanent_bad_input", "The storyboard is missing from this render");
    const screenFiles: Record<string, string> = {};
    const inDir = path.join(plan.workDir, "in");
    fs.mkdirSync(inDir, { recursive: true });
    for (const [i, sc] of comp.screens.entries()) {
      const r = await media.read(sc.key);
      if (!r.body) throw new DomainError("permanent_not_found", `Screenshot ${i + 1} is not in storage`);
      const f = path.join(inDir, `screen${i}${path.extname(sc.key).toLowerCase() || ".png"}`);
      fs.writeFileSync(f, r.body);
      screenFiles[sc.key] = f;
    }
    const voice =
      plan.voice === "elevenlabs"
        ? {
            kind: "elevenlabs" as const,
            config: plan.params.eleven ?? (() => { throw new DomainError("permanent_bad_input", "No ElevenLabs voice is chosen for this project"); })(),
            ctx: { apiKey: secrets.elevenLabsKey, cacheDir: plan.voiceCacheDir ?? path.join(plan.workDir, "voice-cache"), approvedChars: plan.params.voiceApproval?.chars ?? 0, spent: { chars: 0 } },
          }
        : { kind: plan.voice === "none" ? ("none" as const) : ("local_windows" as const) };
    const c = await renderComposer({ dir: plan.workDir, script: plan.script, composer: comp, screenFiles, voice, style: plan.params, preview: !comp.approvedAt, onStep });
    out = { file: c.file, sha256: c.sha256, probe: c.probe, storyboard: c.storyboard!, reusedBeats: [] };
  } else if (t.renderer === "three_cinematic") {
    if (!plan.params.cinematic) throw new DomainError("permanent_bad_input", "Cinematic 3D settings are missing from this render");
    out = await renderCinematic({
      dir: plan.workDir,
      script: plan.script,
      template: t,
      style: plan.params,
      cinematic: plan.params.cinematic,
      voice: plan.voice,
      reuseVoiceFrom,
      onStep,
    });
  } else
    out = await renderMotion({ dir: plan.workDir, script: plan.script, template: t, style: plan.params, voice: plan.voice, reuseVoiceFrom, onStep });
  await onStep?.(85, "uploading");
  const stored = await media.put(videoKey(plan.key, out.sha256), out.file, "video/mp4");
  if (stored.sha256 !== out.sha256 || stored.bytes !== out.probe.bytes)
    throw new DomainError("upload_failed", "Stored file differs from the rendered file");
  await onStep?.(95, "verified");
  return {
    storageKey: stored.key,
    backend: media.backend,
    sha256: out.sha256,
    bytes: out.probe.bytes,
    probe: out.probe,
    storyboard: out.storyboard,
    critique: critique(out.storyboard, plan.script, plan.params),
    reusedBeats: out.reusedBeats,
  };
}

const RENDERER_COST: Record<string, string> = {
  chrome_motion: "headless Chrome + ffmpeg",
  three_cinematic: "headless Chrome WebGL (GPU) + ffmpeg",
  chrome_composer: "headless Chrome + ffmpeg (+ ElevenLabs characters when that voice is chosen)",
};

/** Step 3 (database): record the verified result; only now is the render "succeeded". */
export async function completeRender(f: FactoryStore, plan: RenderPlan, p: ProducedRender) {
  await f.finishRender(plan.ws, plan.renderId, {
    ok: true,
    storageKey: p.storageKey,
    storageBackend: p.backend,
    contentType: "video/mp4",
    sha256: p.sha256,
    bytes: p.bytes,
    durationMs: Math.round(p.probe.durationSec * 1000),
    width: p.probe.width,
    height: p.probe.height,
    probe: p.probe,
    storyboard: p.storyboard,
    critique: p.critique,
    reusedBeats: p.reusedBeats,
    costEur: 0,
    costNote: `local ${RENDERER_COST[template(plan.templateId)?.renderer ?? ""] ?? "ffmpeg"} render + ${plan.voice === "none" ? "no voice" : "offline system voice"}: no provider charge; storage billed by the plan`,
  });
  await f.updateProject(plan.ws, plan.projectId, { status: "ready", currentRenderId: plan.renderId });
}

export async function failRender(f: FactoryStore, ws: string, renderId: string, projectId: string, error: string) {
  await f.finishRender(ws, renderId, { ok: false, error });
  await f.updateProject(ws, projectId, { status: "failed" });
}

/**
 * The in-process render job (local and test runtimes): all three steps in the job's transaction. Hosts use the render
 * worker instead, which runs step 2 outside any transaction with heartbeats. Neither accepts a command, path or code
 * from a request: it executes the fixed renderer on stored project data.
 */
export async function executeRender(f: FactoryStore, ws: string, renderId: string, o: { media: MediaStore; scratch: string; elevenLabsKey?: string }) {
  const plan = await prepareRender(f, ws, renderId, o.scratch);
  if (!plan) return { skipped: true };
  try {
    const p = await produceRender(plan, o.media, undefined, { elevenLabsKey: o.elevenLabsKey });
    await completeRender(f, plan, p);
    return { ok: true, sha256: p.sha256, durationSec: p.probe.durationSec };
  } catch (e) {
    try {
      await failRender(f, ws, renderId, plan.projectId, (e as Error).message);
    } catch {
      throw e; // a database error aborted the transaction: surface the ORIGINAL error on the job, not "transaction aborted"
    }
    return { ok: false, error: (e as Error).message };
  }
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
