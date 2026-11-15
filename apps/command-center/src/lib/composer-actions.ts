"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import os from "node:os";
import path from "node:path";
import { DomainError } from "@aaf/core";
import { enqueue, mediaRoot } from "@aaf/jobs";
import {
  FactoryStore,
  RENDER_JOB,
  SCENE_TYPES,
  queueRender,
  saveStoryboard,
  approveStoryboard,
  directProjectStoryboard,
  setElevenVoice,
  approveVoiceBudget,
  previewVoiceLine,
  storyboardState,
  setStoryboardScreens,
} from "@aaf/factory";
import { withApp, type App } from "./runtime";
import { dispatchJobs, runtimeEnv } from "./services";

/** Visual Composer: storyboard and Voice Studio actions. Every action re-validates in @aaf/factory. */
const msg = (e: unknown) => encodeURIComponent(e instanceof Error ? e.message.slice(0, 300) : "error");
const isRedirect = (e: unknown) => (e as { digest?: string })?.digest?.startsWith?.("NEXT_");
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const user = (app: App) => ({ id: app.user.id, role: app.role });
const fs = (app: App) => new FactoryStore(app.store.db);
const back = (projectId: string, extra = "") => `/factory/production?id=${projectId}${extra}#composer`;
const cacheDir = () => path.join(mediaRoot(runtimeEnv()), "voice-cache");
function done(target: string): never {
  revalidatePath("/", "layout");
  redirect(target);
}
const num = (f: FormData, k: string, d: number) => {
  const v = str(f, k);
  return v === "" ? d : Number(v);
};

/** Builds the storyboard from the per-scene fields (or the advanced JSON editor when it was changed). */
async function fromForm(app: App, projectId: string, form: FormData) {
  const json = str(form, "json");
  if (json && json !== str(form, "jsonOriginal")) {
    try {
      return JSON.parse(json);
    } catch {
      throw new DomainError("invalid_input", "The storyboard JSON is not valid JSON");
    }
  }
  const { composer } = await storyboardState(fs(app), app.workspaceId, projectId);
  const scenes = composer.scenes.map((sc, i) => {
    const k = (n: string) => `s${i}_${n}`;
    let params = sc.params;
    const pj = str(form, k("params"));
    if (pj) {
      try {
        params = JSON.parse(pj);
      } catch {
        throw new DomainError("invalid_input", `Scene ${sc.id}: the visual settings are not valid JSON`);
      }
    }
    const type = str(form, k("type")) || sc.type;
    if (!(SCENE_TYPES as readonly string[]).includes(type)) throw new DomainError("invalid_input", `Scene ${sc.id}: unknown scene type`);
    return {
      ...sc,
      type,
      beat: str(form, k("beat")) || sc.beat,
      message: str(form, k("message")),
      weight: num(form, k("weight"), sc.weight),
      transition: str(form, k("transition")) || sc.transition,
      motion: str(form, k("motion")) || sc.motion,
      disclosure: str(form, k("disclosure")) || sc.disclosure,
      disclosureText: str(form, k("disclosureText")),
      evidence: str(form, k("evidence"))
        .split(/[,\s]+/)
        .filter(Boolean),
      concept: str(form, k("concept")),
      camera: str(form, k("camera")),
      params,
    };
  });
  return { ...composer, scenes, beatGap: num(form, "beatGap", composer.beatGap), music: str(form, "music") || composer.music };
}

export async function saveStoryboardAction(form: FormData) {
  const projectId = str(form, "projectId");
  let target = back(projectId, "&sb=saved");
  try {
    await withApp(async (app) => saveStoryboard(fs(app), app.workspaceId, user(app), projectId, await fromForm(app, projectId, form)), { mutating: true });
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = back(projectId, `&error=${msg(e)}`);
  }
  done(target);
}

export async function directStoryboardAction(form: FormData) {
  const projectId = str(form, "projectId");
  let target = back(projectId, "&sb=directed");
  try {
    await withApp((app) => directProjectStoryboard(fs(app), app.workspaceId, user(app), projectId, app.router), {
      mutating: true,
      rate: { name: "ai", max: 6, windowSeconds: 60 },
    });
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = back(projectId, `&error=${msg(e)}`);
  }
  done(target);
}

export async function approveStoryboardAction(form: FormData) {
  const projectId = str(form, "projectId");
  let target = back(projectId, "&sb=approved");
  try {
    await withApp((app) => approveStoryboard(fs(app), app.workspaceId, user(app), projectId), { mutating: true });
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = back(projectId, `&error=${msg(e)}`);
  }
  done(target);
}

/** Render a preview (storyboard not yet approved) or the final version (approved storyboard). */
export async function renderComposerAction(form: FormData) {
  const projectId = str(form, "projectId");
  const preview = str(form, "mode") !== "final";
  let target = back(projectId);
  try {
    const out = await withApp(
      async (app) => {
        const r = await queueRender(fs(app), app.workspaceId, user(app), projectId, { preview });
        const job = await enqueue(app.store.db, app.workspaceId, {
          type: RENDER_JOB,
          input: { renderId: r.id },
          idempotencyKey: `render:${r.id}`,
          createdBy: `user:${app.user.id}`,
        });
        await fs(app).setRenderJob(app.workspaceId, r.id, job.jobId);
        return { workspaceId: app.workspaceId, renderId: r.id };
      },
      { mutating: true, rate: { name: "render", max: 6, windowSeconds: 60 } },
    );
    await dispatchJobs({ workspaceId: out.workspaceId, jobId: out.renderId, correlationId: projectId });
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = back(projectId, `&error=${msg(e)}`);
  }
  done(target);
}

export async function setVoiceAction(form: FormData) {
  const projectId = str(form, "projectId");
  let target = back(projectId, "&voice=saved");
  try {
    const [voiceId, voiceName] = str(form, "voiceId").split("|");
    await withApp(
      (app) =>
        setElevenVoice(fs(app), app.workspaceId, user(app), projectId, {
          voiceId,
          voiceName: voiceName ?? "",
          modelId: str(form, "modelId") || "eleven_multilingual_v2",
          kind: str(form, "kind") === "cloned" ? "cloned" : "premade",
          consentRef: str(form, "consentRef") || null,
          settings: {
            speed: num(form, "speed", 1),
            stability: num(form, "stability", 0.5),
            style: num(form, "style", 0.2),
            similarity_boost: 0.8,
            use_speaker_boost: true,
          },
          pronunciations: str(form, "pronunciations")
            .split(/\n/)
            .map((l) => l.split("=").map((x) => x.trim()))
            .filter((x) => x.length === 2 && x[0] && x[1])
            .map(([write, say]) => ({ write: write!, say: say! })),
        }),
      { mutating: true },
    );
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = back(projectId, `&error=${msg(e)}`);
  }
  done(target);
}

export async function approveVoiceBudgetAction(form: FormData) {
  const projectId = str(form, "projectId");
  let target = back(projectId, "&voice=approved");
  try {
    await withApp((app) => approveVoiceBudget(fs(app), app.workspaceId, user(app), projectId, Math.round(num(form, "chars", 0))), { mutating: true });
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = back(projectId, `&error=${msg(e)}`);
  }
  done(target);
}

/** Paid: voices ONE line (its characters are shown on the button the person clicked). */
export async function previewVoiceAction(form: FormData) {
  const projectId = str(form, "projectId");
  const beatId = str(form, "beatId");
  let target = back(projectId, `&preview=${encodeURIComponent(beatId)}`);
  try {
    await withApp(
      (app) =>
        previewVoiceLine(fs(app), app.workspaceId, user(app), projectId, beatId, {
          cacheDir: cacheDir(),
          // server-only secret, read where it is used; never sent to the page
          apiKey: runtimeEnv().ELEVENLABS_API_KEY,
          tmpDir: os.tmpdir(),
        }),
      { mutating: true, rate: { name: "voice", max: 6, windowSeconds: 60 } },
    );
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = back(projectId, `&error=${msg(e)}`);
  }
  done(target);
}

export async function useStyleScreensAction(form: FormData) {
  const projectId = str(form, "projectId");
  let target = back(projectId, "&sb=screens");
  try {
    await withApp((app) => setStoryboardScreens(fs(app), app.workspaceId, user(app), projectId, str(form, "styleId"), num(form, "textPx", 39)), { mutating: true });
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = back(projectId, `&error=${msg(e)}`);
  }
  done(target);
}
