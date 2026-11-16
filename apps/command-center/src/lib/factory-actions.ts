"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { DomainError } from "@aaf/core";
import nodeFs from "node:fs";
import os from "node:os";
import path from "node:path";
import { enqueue, mediaStore } from "@aaf/jobs";
import {
  FactoryStore,
  createScript,
  editScript,
  lockScript,
  scriptVariation,
  createProject,
  queueRender,
  reviseScene,
  requestVideoApproval,
  RENDER_JOB,
  StyleParams,
  Blueprint,
  paramsFromBlueprint,
  template,
  ScriptContent,
  beatsOf,
  LANGUAGES,
  PLATFORMS,
  OBJECTIVES,
  DEFAULT_DEMO,
  SaasDemoConfig,
  screenInfo,
  screenKey,
  updateCinematic,
  approveDirection,
  reviseShot,
  QUALITIES,
  SUBJECTS,
  CAMERA_MOVES,
  LIGHTING,
  DOF,
  type CinematicConfig,
  type Quality,
  type Shot,
  type ScriptBrief,
  type VoiceId,
} from "@aaf/factory";
import { CONTENT_TOOL } from "@aaf/brain";
import { brandContext } from "./brands";
import { withApp, type App } from "./runtime";
import { dispatchJobs, runtimeEnv } from "./services";

const msg = (e: unknown) => encodeURIComponent(e instanceof Error ? e.message.slice(0, 300) : "error");
const isRedirect = (e: unknown) => (e as { digest?: string })?.digest?.startsWith?.("NEXT_");
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const user = (app: App) => ({ id: app.user.id, role: app.role });
const fs = (app: App) => new FactoryStore(app.store.db);
const pick = <T extends readonly string[]>(v: string, list: T, name: string): T[number] => {
  if (!(list as readonly string[]).includes(v)) throw new DomainError("invalid_input", `Choose a ${name}`);
  return v as T[number];
};
function done(path: string, q = ""): never {
  revalidatePath("/", "layout");
  redirect(`${path}${q}`);
}

// ---------------------------------------------------------------- research

export async function addReferenceAction(form: FormData) {
  let q = "?added=1";
  try {
    await withApp(
      async (app) => {
        const url = str(form, "url") || null;
        if (url && !/^https?:\/\//.test(url)) throw new DomainError("invalid_input", "The source URL must start with http(s)://");
        const kind = pick(str(form, "kind"), ["profile", "reference", "hook", "topic"] as const, "kind");
        const observations: Record<string, string> = {};
        for (const k of ["pacing", "visualStyle", "captions", "structure", "cta"])
          if (str(form, k)) observations[k] = str(form, k).slice(0, 400);
        const metrics: Record<string, { value: number; source: string; at: string }> = {};
        for (const k of ["views", "likes", "comments", "shares", "saves"]) {
          const v = str(form, `m_${k}`);
          if (v !== "") {
            if (!str(form, "metricsSource"))
              throw new DomainError("invalid_input", "Say where the metrics come from (e.g. the platform's public counter on a date)");
            const n = Number(v);
            if (!Number.isFinite(n) || n < 0) throw new DomainError("invalid_input", `${k} must be a number`);
            metrics[k] = { value: n, source: str(form, "metricsSource").slice(0, 200), at: new Date().toISOString() };
          }
        }
        if (kind === "reference" && form.get("authorized") !== "1")
          throw new DomainError(
            "invalid_input",
            "Only add references you are allowed to study (public or authorized). Nothing is downloaded or copied.",
          );
        await fs(app).addReference(app.workspaceId, {
          kind,
          url,
          platform: str(form, "platform") || null,
          creator: str(form, "creator") || null,
          title: str(form, "title").slice(0, 160) || "Untitled",
          notes: str(form, "notes").slice(0, 2000),
          hookText: str(form, "hookText").slice(0, 300) || null,
          observations,
          metrics,
          authorized: form.get("authorized") === "1",
          by: `user:${app.user.id}`,
        });
      },
      { mutating: true },
    );
  } catch (e) {
    q = `?error=${msg(e)}`;
  }
  done("/factory/research", q);
}

// ---------------------------------------------------------------- scripts

export async function createScriptAction(form: FormData) {
  let target = "/factory/scripts";
  try {
    const brief: ScriptBrief = {
      idea: str(form, "idea"),
      evidence: str(form, "evidence"),
      evidenceSource: str(form, "evidenceSource"),
      audience: str(form, "audience") || "small business owners",
      objective: pick(str(form, "objective"), OBJECTIVES, "objective"),
      platform: pick(str(form, "platform"), PLATFORMS, "platform"),
      language: pick(str(form, "language"), LANGUAGES, "language"),
      durationSec: Math.min(90, Math.max(10, Number(str(form, "durationSec")) || 30)),
      cta: str(form, "cta") || undefined,
    };
    const mode = str(form, "mode") === "ai" ? "ai" : "assemble";
    const id = await withApp(
      async (app) =>
        createScript(
          fs(app),
          app.workspaceId,
          user(app),
          brief,
          mode,
          app.router,
          str(form, "referenceId") || null,
          null,
          String((await brandContext(app)).brand["id"]),
        ).then((r) => r.id),
      {
        mutating: true,
        rate: { name: "script", max: 12, windowSeconds: 60 },
      },
    );
    target = `/factory/scripts?id=${id}`;
  } catch (e) {
    target = `/factory/scripts?error=${msg(e)}`;
  }
  done(target);
}

export async function saveScriptAction(form: FormData) {
  const id = str(form, "id");
  let target = `/factory/scripts?id=${id}&saved=1`;
  try {
    const out = await withApp(
      async (app) => {
        const row = await fs(app).getScript(app.workspaceId, id);
        if (!row) throw new DomainError("not_found", "Script not found");
        const edits: Record<string, { voice?: string; onScreen?: string }> = {};
        for (const b of beatsOf(ScriptContent.parse(row["content"])))
          edits[b.id] = { voice: str(form, `voice_${b.id}`), onScreen: str(form, `screen_${b.id}`) };
        return editScript(fs(app), app.workspaceId, user(app), id, edits, str(form, "title") || undefined);
      },
      { mutating: true },
    );
    target = `/factory/scripts?id=${out}&saved=1`;
    // lock in its own transaction: a refused lock must not roll back the edits just saved
    if (str(form, "intent") === "lock") {
      try {
        await withApp((app) => lockScript(fs(app), app.workspaceId, user(app), out), { mutating: true });
      } catch (e) {
        target = `/factory/scripts?id=${out}&error=${msg(e)}`;
      }
    }
  } catch (e) {
    target = `/factory/scripts?id=${id}&error=${msg(e)}`;
  }
  done(target);
}

export async function variationAction(form: FormData) {
  const id = str(form, "id");
  let target = "";
  try {
    const nid = await withApp(
      (app) => scriptVariation(fs(app), app.workspaceId, user(app), id, app.router, str(form, "angle") || undefined),
      { mutating: true, rate: { name: "script", max: 12, windowSeconds: 60 } },
    );
    target = `/factory/scripts?id=${nid}`;
  } catch (e) {
    target = `/factory/scripts?id=${id}&error=${msg(e)}`;
  }
  done(target);
}

// ---------------------------------------------------------------- styles

export async function saveStyleAction(form: FormData) {
  let q = "?saved=1";
  try {
    await withApp(
      async (app) => {
        const t = template(str(form, "baseTemplate"));
        if (!t) throw new DomainError("invalid_input", "Choose a base template");
        let params = StyleParams.parse({
          ...(t.defaults.cinematic ? { cinematic: t.defaults.cinematic } : {}),
          aspect: str(form, "aspect") || t.defaults.aspect,
          background: str(form, "background") || t.defaults.background,
          surface: str(form, "surface") || t.defaults.surface,
          text: str(form, "text") || t.defaults.text,
          accent: str(form, "accent") || t.defaults.accent,
          font: str(form, "font") || t.defaults.font,
          pace: Number(str(form, "pace") || t.defaults.pace),
          density: Number(str(form, "density") || t.defaults.density),
          captions: str(form, "captions") || t.defaults.captions,
        });
        let blueprint = null;
        if (str(form, "fromReference") === "1") {
          blueprint = Blueprint.parse({
            referenceUrl: str(form, "referenceUrl") || null,
            authorized: form.get("bpAuthorized") === "1",
            cutsPerMinute: Number(str(form, "cutsPerMinute") || 0),
            typography: str(form, "typography"),
            layout: str(form, "layout"),
            motion: str(form, "motion"),
            colorTreatment: str(form, "colorTreatment"),
            captionPlacement: str(form, "captionPlacement") || "bottom",
          });
          if (!blueprint.authorized)
            throw new DomainError(
              "invalid_input",
              "Confirm you may study this reference. Nothing from it is copied, downloaded or executed.",
            );
          params = paramsFromBlueprint(params, blueprint);
        }
        await fs(app).insertStyle(app.workspaceId, {
          name: str(form, "name").slice(0, 80) || `${t.name} (custom)`,
          baseTemplate: t.id,
          params,
          blueprint,
          by: `user:${app.user.id}`,
        });
      },
      { mutating: true },
    );
  } catch (e) {
    q = `?error=${msg(e)}`;
  }
  done("/factory/styles", q);
}

/**
 * SaaS Demo: add one product screenshot to a saved SaaS Demo style (created on first upload). The file is checked by its
 * own bytes, stored PRIVATELY under a content-addressed key and verified by read-back; the style keeps only the key, the
 * size and where the camera should look. Nothing is published.
 */
export async function addDemoScreenAction(form: FormData) {
  let q = "?saved=1";
  try {
    await withApp(
      async (app) => {
        if (app.role === "viewer") throw new DomainError("forbidden", "Viewers cannot change styles");
        const file = form.get("screen");
        if (!(file instanceof File) || file.size === 0) throw new DomainError("invalid_input", "Choose a screenshot to upload");
        const info = screenInfo(new Uint8Array(await file.arrayBuffer()));
        const pct = (k: string, d: number) => {
          const v = Number(str(form, k) || d);
          if (!Number.isFinite(v) || v < 0 || v > 100) throw new DomainError("invalid_input", "Focus values are percentages from 0 to 100");
          return v / 100;
        };
        const focus =
          form.get("noFocus") === "1"
            ? null
            : { x: pct("fx", 10), y: pct("fy", 10), w: Math.max(0.02, pct("fw", 40)), h: Math.max(0.02, pct("fh", 20)) };
        if (focus && (focus.x + focus.w > 1.001 || focus.y + focus.h > 1.001))
          throw new DomainError("invalid_input", "The focus area must stay inside the screenshot");

        // store first (outside the style), verified; a retry with the same bytes lands on the same key
        const key = screenKey(app.workspaceId, info);
        const tmp = path.join(os.tmpdir(), `aaf-screen-${info.sha256}.${info.ext}`);
        nodeFs.writeFileSync(tmp, Buffer.from(await file.arrayBuffer()));
        try {
          await mediaStore(runtimeEnv()).put(key, tmp, info.contentType);
        } finally {
          nodeFs.rmSync(tmp, { force: true });
        }

        const f = fs(app);
        let styleId = str(form, "styleId");
        const base = template("saas_demo")!;
        if (!styleId)
          styleId = await f.insertStyle(app.workspaceId, {
            name: str(form, "name").slice(0, 80) || "SaaS Demo (my product)",
            baseTemplate: base.id,
            params: { ...base.defaults, demo: DEFAULT_DEMO },
            by: `user:${app.user.id}`,
          });
        const st = await f.getStyle(app.workspaceId, styleId);
        if (!st || st["baseTemplate"] !== "saas_demo") throw new DomainError("not_found", "SaaS Demo style not found");
        const params = StyleParams.parse(st["params"]);
        const demo = SaasDemoConfig.parse(params.demo ?? DEFAULT_DEMO);
        if (demo.screens.length >= 12) throw new DomainError("invalid_input", "A style holds at most 12 screenshots");
        demo.screens.push({ key, width: info.width, height: info.height, focus, callout: str(form, "callout").slice(0, 48) || null });
        await f.updateStyleParams(app.workspaceId, styleId, { ...params, demo });
      },
      { mutating: true, rate: { name: "upload", max: 20, windowSeconds: 60 } },
    );
  } catch (e) {
    if (isRedirect(e)) throw e;
    q = `?error=${msg(e)}`;
  }
  done("/factory/styles", q + "#saas-demo");
}

// ---------------------------------------------------------------- production

async function renderNow(workspaceId: string, renderId: string, userId: string, app: App) {
  const job = await enqueue(app.store.db, workspaceId, {
    type: RENDER_JOB,
    input: { renderId },
    idempotencyKey: `render:${renderId}`,
    createdBy: `user:${userId}`,
  });
  await fs(app).setRenderJob(workspaceId, renderId, job.jobId);
  return job.jobId;
}

export async function createProjectAction(form: FormData) {
  let target = "/factory/production";
  try {
    const out = await withApp(
      async (app) => {
        const styleRef = str(form, "style"); // "t:<template>" or "s:<saved style id>"
        let templateId: string,
          params: StyleParams,
          styleId: string | null = null;
        if (styleRef.startsWith("s:")) {
          const s = await fs(app).getStyle(app.workspaceId, styleRef.slice(2));
          if (!s) throw new DomainError("not_found", "Style not found");
          templateId = String(s["baseTemplate"]);
          params = StyleParams.parse(s["params"]);
          styleId = String(s["id"]);
        } else {
          const t = template(styleRef.slice(2));
          if (!t) throw new DomainError("invalid_input", "Choose a style");
          templateId = t.id;
          params = { ...t.defaults, aspect: (str(form, "aspect") || t.defaults.aspect) as StyleParams["aspect"] };
        }
        const voice = pick(str(form, "voice"), ["local_windows", "none", "elevenlabs"] as const, "voice") as VoiceId;
        const projectId = await createProject(fs(app), app.workspaceId, user(app), {
          scriptId: str(form, "scriptId"),
          templateId,
          params,
          styleId,
          voice,
        });
        // Visual Composer: the storyboard is planned and approved first; nothing renders yet
        // ElevenLabs on SaaS Demo: choose the voice and approve its cost in Voice Studio first; nothing renders yet
        if (
          template(templateId)?.renderer === "chrome_composer" ||
          (template(templateId)?.renderer === "chrome_motion" && voice === "elevenlabs")
        )
          return { projectId, workspaceId: app.workspaceId, renderId: null };
        const r = await queueRender(fs(app), app.workspaceId, user(app), projectId);
        await renderNow(app.workspaceId, r.id, app.user.id, app);
        return { projectId, workspaceId: app.workspaceId, renderId: r.id };
      },
      { mutating: true, rate: { name: "render", max: 6, windowSeconds: 60 } },
    );
    if (out.renderId) await dispatchJobs({ workspaceId: out.workspaceId, jobId: out.renderId, correlationId: out.projectId });
    target = `/factory/production?id=${out.projectId}${out.renderId ? "" : "#composer"}`;
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = `/factory/production?error=${msg(e)}`;
  }
  done(target);
}

export async function rerenderAction(form: FormData) {
  const projectId = str(form, "projectId");
  let target = `/factory/production?id=${projectId}`;
  try {
    const out = await withApp(
      async (app) => {
        const beatId = str(form, "beatId");
        const r = beatId
          ? await reviseScene(fs(app), app.workspaceId, user(app), projectId, beatId, {
              voice: str(form, "voice") || undefined,
              onScreen: str(form, "onScreen") || undefined,
            })
          : await queueRender(fs(app), app.workspaceId, user(app), projectId);
        await renderNow(app.workspaceId, r.id, app.user.id, app);
        return { workspaceId: app.workspaceId, renderId: r.id };
      },
      { mutating: true, rate: { name: "render", max: 6, windowSeconds: 60 } },
    );
    await dispatchJobs({ workspaceId: out.workspaceId, jobId: out.renderId, correlationId: projectId });
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = `/factory/production?id=${projectId}&error=${msg(e)}`;
  }
  done(target);
}

// ---------------------------------------------------------------- Cinematic 3D

const back = (projectId: string, extra = "") => `/factory/production?id=${projectId}${extra}`;
/** Reads the Cinematic 3D settings form (storyboard rows shot_<beatId>_subject / _camera). Values are validated again. */
function cinematicPatch(form: FormData, beatIds: string[]): Partial<CinematicConfig> {
  const p: Partial<CinematicConfig> = {};
  const lens = Number(str(form, "lens"));
  if (lens) p.lens = lens as CinematicConfig["lens"];
  if (str(form, "lighting")) p.lighting = pick(str(form, "lighting"), LIGHTING, "lighting");
  if (str(form, "dof")) p.dof = pick(str(form, "dof"), DOF, "depth of field");
  if (str(form, "music")) p.music = pick(str(form, "music"), ["none", "soft_pad", "pulse_bed"] as const, "music");
  if (str(form, "musicDb")) p.musicDb = Number(str(form, "musicDb"));
  if (form.has("sfxPresent")) p.sfx = form.get("sfx") === "1";
  if (str(form, "accent2")) p.accent2 = str(form, "accent2");
  if (str(form, "approverLabel")) p.approverLabel = str(form, "approverLabel");
  const labels = [str(form, "ctx0"), str(form, "ctx1"), str(form, "ctx2")];
  if (labels.every(Boolean)) p.contextLabels = labels as CinematicConfig["contextLabels"];
  if (form.has("stillTimes"))
    p.stillTimes = str(form, "stillTimes")
      .split(/[,\s]+/)
      .filter(Boolean)
      .map(Number)
      .filter((n) => Number.isFinite(n));
  const shots: Shot[] = [];
  for (const id of beatIds) {
    const subject = str(form, `shot_${id}_subject`),
      camera = str(form, `shot_${id}_camera`);
    if (subject && camera)
      shots.push({ beatId: id, subject: pick(subject, SUBJECTS, "shot subject"), camera: pick(camera, CAMERA_MOVES, "camera move") });
  }
  if (shots.length === beatIds.length) p.shots = shots;
  return p;
}
async function beatIdsOf(app: App, projectId: string) {
  const p = await fs(app).getProject(app.workspaceId, projectId);
  if (!p) throw new DomainError("not_found", "Project not found");
  const s = await fs(app).getScript(app.workspaceId, String(p["scriptId"]));
  return beatsOf(ScriptContent.parse(s!["content"])).map((b) => b.id);
}

/** Saves the storyboard and settings; with `render` set, also queues a render at that quality. */
export async function cinematicSettingsAction(form: FormData) {
  const projectId = str(form, "projectId");
  let target = back(projectId);
  try {
    const out = await withApp(
      async (app) => {
        const r0 = await updateCinematic(
          fs(app),
          app.workspaceId,
          user(app),
          projectId,
          cinematicPatch(form, await beatIdsOf(app, projectId)),
        );
        const q = str(form, "render");
        if (!q) return { workspaceId: app.workspaceId, renderId: null, lookChanged: r0.lookChanged };
        const r = await queueRender(fs(app), app.workspaceId, user(app), projectId, { quality: pick(q, QUALITIES, "quality") as Quality });
        await renderNow(app.workspaceId, r.id, app.user.id, app);
        return { workspaceId: app.workspaceId, renderId: r.id, lookChanged: r0.lookChanged };
      },
      { mutating: true, rate: { name: "render", max: 6, windowSeconds: 60 } },
    );
    if (out.renderId) await dispatchJobs({ workspaceId: out.workspaceId, jobId: out.renderId, correlationId: projectId });
    target = back(projectId, out.lookChanged ? "&look=changed" : out.renderId ? "" : "&saved=1");
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = back(projectId, `&error=${msg(e)}`);
  }
  done(target);
}

export async function approveDirectionAction(form: FormData) {
  const projectId = str(form, "projectId");
  let target = back(projectId, "&direction=approved");
  try {
    await withApp((app) => approveDirection(fs(app), app.workspaceId, user(app), projectId, str(form, "renderId")), { mutating: true });
  } catch (e) {
    target = back(projectId, `&error=${msg(e)}`);
  }
  done(target);
}

export async function reviseShotAction(form: FormData) {
  const projectId = str(form, "projectId");
  let target = back(projectId);
  try {
    const out = await withApp(
      async (app) => {
        const r = await reviseShot(
          fs(app),
          app.workspaceId,
          user(app),
          projectId,
          str(form, "beatId"),
          {
            ...(str(form, "subject") ? { subject: pick(str(form, "subject"), SUBJECTS, "subject") } : {}),
            ...(str(form, "camera") ? { camera: pick(str(form, "camera"), CAMERA_MOVES, "camera move") } : {}),
          },
          pick(str(form, "quality") || "preview", QUALITIES, "quality") as Quality,
        );
        await renderNow(app.workspaceId, r.id, app.user.id, app);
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

export async function requestVideoApprovalAction(form: FormData) {
  const projectId = str(form, "projectId");
  let target = "";
  try {
    const approvalId = await withApp(
      (app) => requestVideoApproval(app.gateway, fs(app), app.workspaceId, user(app), str(form, "renderId")),
      { mutating: true },
    );
    target = `/approvals?id=${approvalId}`;
  } catch (e) {
    target = `/factory/production?id=${projectId}&error=${msg(e)}`;
  }
  done(target);
}

// ---------------------------------------------------------------- repurpose

/** A repurposed text version becomes its own content proposal (own approval), with provenance to the source script. */
export async function repurposeTextAction(form: FormData) {
  let target = "";
  try {
    const approvalId = await withApp(
      async (app) => {
        const row = await fs(app).getScript(app.workspaceId, str(form, "scriptId"));
        if (!row || row["status"] !== "locked") throw new DomainError("invalid_input", "Repurpose from a locked (approved) script");
        const s = ScriptContent.parse(row["content"]);
        const channel = pick(str(form, "channel"), ["linkedin", "x"] as const, "channel");
        const text =
          channel === "x"
            ? [s.hook.voice, s.scenes.find((b) => b.visual === "stat")?.voice ?? s.scenes[0]!.voice, s.cta.voice].join("\n\n").slice(0, 280)
            : [s.hook.voice, "", ...s.scenes.map((b) => b.voice), "", s.cta.voice].join("\n").slice(0, 3000);
        const r = await app.gateway.invoke({
          workspaceId: app.workspaceId,
          actor: { id: app.user.id, kind: "user" },
          toolId: CONTENT_TOOL,
          input: { channel, format: "text", text },
          sourceContext: {
            kind: "content_post",
            brandId: String(row["brandId"]), // the repurposed post belongs to the script's brand, never a default
            delivery: "copy_only",
            draftSource: "template",
            repurposedFrom: { scriptId: String(row["id"]), scriptHash: String(row["contentHash"]), title: s.title },
            note: "Assembled from the locked script's own lines (no AI).",
          },
        });
        if (r.status !== "queued_for_approval") throw new DomainError("denied", r.status === "denied" ? r.reason : "unexpected");
        return r.approvalId;
      },
      { mutating: true },
    );
    target = `/approvals?id=${approvalId}`;
  } catch (e) {
    target = `/factory/repurpose?error=${msg(e)}`;
  }
  done(target);
}
