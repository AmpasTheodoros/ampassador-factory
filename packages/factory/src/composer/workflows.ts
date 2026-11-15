import fs from "node:fs";
import path from "node:path";
import { DomainError } from "@aaf/core";
import type { ModelRouter } from "@aaf/brain";
import type { FactoryStore } from "../store";
import { ScriptContent, beatsOf } from "../script";
import { StyleParams, template } from "../styles";
import { ElevenConfig, synthesizeEleven, spokenText, takeHash, estimateChars } from "../render/elevenlabs";
import { ComposerConfig, ComposerScreen, proposeStoryboard } from "./model";
import { checkStoryboard, blocking, type GateFinding } from "./gates";
import { directStoryboard } from "./director";

/**
 * Storyboard and voice actions for Visual Composer projects. Every action re-validates; editing a storyboard clears its
 * approval; approving is refused while a gate blocks; a voice budget is an explicit number of characters a person
 * approved, consumed by the next render.
 */
type User = { id: string; role: string };
const must = (u: User) => {
  if (!["owner", "admin", "member"].includes(u.role)) throw new DomainError("forbidden", "Viewers cannot change the studio");
};

/** `voiceOnly`: Voice Studio actions, which also serve SaaS Demo projects. */
async function load(f: FactoryStore, ws: string, projectId: string, voiceOnly = false) {
  const p = await f.getProject(ws, projectId);
  if (!p) throw new DomainError("not_found", "Project not found");
  const t = template(String(p["templateId"]));
  const ok = t?.renderer === "chrome_composer" || (voiceOnly && t?.renderer === "chrome_motion");
  if (!ok) throw new DomainError("invalid_input", voiceOnly ? "ElevenLabs narration is available for Visual Composer and SaaS Demo projects" : "This project does not use the Visual Composer");
  const s = await f.getScript(ws, String(p["scriptId"]));
  if (!s) throw new DomainError("not_found", "Script not found");
  return { p, params: StyleParams.parse(p["styleParams"]), script: ScriptContent.parse(s["content"]) };
}

export async function storyboardState(f: FactoryStore, ws: string, projectId: string): Promise<{ composer: ComposerConfig; gates: GateFinding[]; script: ScriptContent }> {
  const { params, script } = await load(f, ws, projectId);
  const composer = params.composer ?? proposeStoryboard(script);
  return { composer, gates: checkStoryboard(composer, script), script };
}

/** Replaces the storyboard with the person's edited version (approval cleared). */
export async function saveStoryboard(f: FactoryStore, ws: string, u: User, projectId: string, next: unknown) {
  must(u);
  const { params, script } = await load(f, ws, projectId);
  const parsed = ComposerConfig.safeParse(next);
  if (!parsed.success) throw new DomainError("invalid_input", `Storyboard is not valid: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const composer: ComposerConfig = { ...parsed.data, screens: params.composer?.screens ?? parsed.data.screens, origin: "edited", approvedAt: null, approvedBy: null };
  for (const s of composer.scenes) if (!beatsOf(script).some((b) => b.id === s.beat)) throw new DomainError("invalid_input", `Scene ${s.id} plays over an unknown beat`);
  await f.updateProject(ws, projectId, { params: { ...params, composer } });
  return checkStoryboard(composer, script);
}

/** The Claude creative director proposes a storyboard (validated; replaces the current one, approval cleared). */
export async function directProjectStoryboard(f: FactoryStore, ws: string, u: User, projectId: string, router: ModelRouter | undefined) {
  must(u);
  const { params, script } = await load(f, ws, projectId);
  const r = await directStoryboard(router, ws, script, params.composer?.screens ?? []);
  await f.updateProject(ws, projectId, { params: { ...params, composer: r.composer } });
  return { rationale: r.rationale, model: r.model };
}

export async function approveStoryboard(f: FactoryStore, ws: string, u: User, projectId: string, now = new Date()) {
  must(u);
  const { params, script } = await load(f, ws, projectId);
  const composer = params.composer ?? proposeStoryboard(script);
  const blocks = blocking(checkStoryboard(composer, script));
  if (blocks.length) throw new DomainError("invalid_input", `Fix before approving: ${blocks.map((b) => b.message).join("; ")}`);
  await f.updateProject(ws, projectId, { params: { ...params, composer: { ...composer, approvedAt: now.toISOString(), approvedBy: `user:${u.id}` } } });
}

/** Chooses the ElevenLabs voice for the project. A cloned voice needs a consent reference. */
export async function setElevenVoice(f: FactoryStore, ws: string, u: User, projectId: string, cfg: unknown) {
  must(u);
  const { params } = await load(f, ws, projectId, true);
  const eleven = ElevenConfig.parse(cfg);
  if (eleven.kind === "cloned" && !eleven.consentRef) throw new DomainError("consent_required", "A cloned voice needs a recorded consent reference");
  await f.updateProject(ws, projectId, { voice: "elevenlabs", params: { ...params, eleven, voiceApproval: null } });
}

/** Approves at most `chars` characters of NEW ElevenLabs speech for the next render (cached lines cost nothing). */
export async function approveVoiceBudget(f: FactoryStore, ws: string, u: User, projectId: string, chars: number, now = new Date()) {
  must(u);
  const { p, params, script } = await load(f, ws, projectId, true);
  if (String(p["voice"]) !== "elevenlabs" || !params.eleven) throw new DomainError("invalid_input", "Choose an ElevenLabs voice first");
  const need = beatsOf(script).reduce((n, b) => n + [...b.voice].length, 0);
  if (!Number.isInteger(chars) || chars < 0 || chars > Math.max(need * 2, 2000)) throw new DomainError("invalid_input", `Approve between 0 and ${Math.max(need * 2, 2000)} characters`);
  await f.updateProject(ws, projectId, { params: { ...params, voiceApproval: { chars, at: now.toISOString(), by: `user:${u.id}` } } });
}

/**
 * Voices ONE line with the project's ElevenLabs voice so the person hears the delivery before a full render. The click
 * that calls this is the approval for exactly that line's characters; the take lands in the shared cache, so the full
 * render reuses it at no extra cost. Returns the cache hash the preview route streams.
 */
export async function previewVoiceLine(
  f: FactoryStore,
  ws: string,
  u: User,
  projectId: string,
  beatId: string,
  o: { cacheDir: string; apiKey: string | undefined; tmpDir: string },
) {
  must(u);
  const { params, script } = await load(f, ws, projectId, true);
  if (!params.eleven) throw new DomainError("invalid_input", "Choose an ElevenLabs voice first");
  const beat = beatsOf(script).find((b) => b.id === beatId);
  if (!beat) throw new DomainError("not_found", "Unknown line");
  const chars = [...spokenText(beat.voice, params.eleven)].length;
  const r = await synthesizeEleven(beat.voice, path.join(o.tmpDir, `preview-${beatId}.wav`), params.eleven, {
    apiKey: o.apiKey,
    cacheDir: o.cacheDir,
    approvedChars: chars,
    spent: { chars: 0 },
  });
  return { hash: takeHash(beat.voice, params.eleven), chars: r.cached ? 0 : r.chars, cached: r.cached };
}

/** Cache file of a line's take for this project's voice (null if it was never generated). */
export async function previewFileFor(f: FactoryStore, ws: string, projectId: string, beatId: string, cacheDir: string) {
  const { params, script } = await load(f, ws, projectId, true);
  const beat = beatsOf(script).find((b) => b.id === beatId);
  if (!beat || !params.eleven) return null;
  const file = path.join(cacheDir, takeHash(beat.voice, params.eleven) + ".mp3");
  return fs.existsSync(file) ? file : null;
}

/** What a full render would cost in NEW characters with the project's voice (cached lines are free). */
export async function voiceEstimate(f: FactoryStore, ws: string, projectId: string, cacheDir: string) {
  const { params, script } = await load(f, ws, projectId, true);
  if (!params.eleven) return null;
  const lines = beatsOf(script).map((b) => b.voice);
  return { ...estimateChars(lines, params.eleven, cacheDir), cachedBeats: beatsOf(script).filter((b) => fs.existsSync(path.join(cacheDir, takeHash(b.voice, params.eleven!) + ".mp3"))).map((b) => b.id) };
}

/** Uses the real screenshots of a saved style (uploaded to this workspace) as the storyboard's screens. */
export async function setStoryboardScreens(f: FactoryStore, ws: string, u: User, projectId: string, styleId: string, textPx = 39) {
  must(u);
  const { params, script } = await load(f, ws, projectId);
  const st = await f.getStyle(ws, styleId);
  if (!st) throw new DomainError("not_found", "Style not found");
  const demo = StyleParams.parse(st["params"]).demo;
  if (!demo?.screens.length) throw new DomainError("invalid_input", "That style has no screenshots");
  const screens = demo.screens.map((d) => ComposerScreen.parse({ key: d.key, width: d.width, height: d.height, textPx, source: `saved style "${String(st["name"])}"` }));
  const composer = params.composer ?? proposeStoryboard(script);
  await f.updateProject(ws, projectId, { params: { ...params, composer: { ...composer, screens, origin: "edited", approvedAt: null, approvedBy: null } } });
}
