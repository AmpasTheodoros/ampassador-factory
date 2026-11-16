"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { DomainError } from "@aaf/core";
import { apifyFromEnv, apifyUnavailable } from "@aaf/jobs";
import {
  FactoryStore,
  ResearchStore,
  ResearchConfigInput,
  RESEARCH_PLATFORMS,
  LIVE_SOURCES,
  LANGUAGES,
  PLATFORMS,
  STYLE_CHOICES,
  saveConfig,
  addOwnEvidence,
  approveOwnEvidence,
  planLiveRun,
  launchLiveRun,
  refreshLiveRun,
  abortLiveRun,
  importItems,
  importQuestions,
  importInbox,
  reclusterQuestions,
  generateOpportunities,
  editOpportunity,
  setOpportunityStatus,
  scriptFromOpportunity,
  type LiveSource,
} from "@aaf/factory";
import { brandContext } from "./brands";
import { withApp, type App } from "./runtime";
import { runtimeEnv } from "./services";

/**
 * Content Intelligence actions (/factory/research). Every action runs as the signed-in user under RLS. Provider calls
 * (Apify, Claude) happen only on an explicit click, within the per-run budget and the daily model budget. Nothing here
 * publishes: the hand-off creates a DRAFT script in the existing Script Studio.
 */
const msg = (e: unknown) => encodeURIComponent(e instanceof Error ? e.message.slice(0, 300) : "error");
const isRedirect = (e: unknown) => (e as { digest?: string })?.digest?.startsWith?.("NEXT_");
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const user = (app: App) => ({ id: app.user.id, role: app.role });
const rs = (app: App) => new ResearchStore(app.store.db);
const list = (v: string) =>
  v
    .split(/[\n,]/)
    .map((x) => x.trim())
    .filter(Boolean);
function done(path: string): never {
  revalidatePath("/", "layout");
  redirect(path);
}
const page = (configId: string, q: string, hash = "") =>
  `/factory/research?config=${encodeURIComponent(configId)}${q ? `&${q}` : ""}${hash}`;

async function act(
  configId: string,
  ok: string,
  fn: (app: App) => Promise<unknown>,
  opts: Parameters<typeof withApp>[1] = { mutating: true },
  hash = "",
) {
  let target = page(configId, ok, hash);
  try {
    await withApp(fn, opts);
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = page(configId, `error=${msg(e)}`, hash);
  }
  done(target);
}

// ---------------------------------------------------------------- configuration and own evidence

export async function saveResearchConfigAction(form: FormData) {
  const id = str(form, "id");
  let target = "";
  try {
    const input = ResearchConfigInput.parse({
      name: str(form, "name") || "My market",
      market: str(form, "market"),
      audience: str(form, "audience"),
      countries: list(str(form, "countries")),
      languages: list(str(form, "languages")),
      platforms: RESEARCH_PLATFORMS.filter((p) => form.get(`platform_${p}`) === "1"),
      competitors: list(str(form, "competitors")),
      keywords: list(str(form, "keywords")),
      topics: list(str(form, "topics")),
      periodDays: Number(str(form, "periodDays") || 30),
      budgetUsd: Number(str(form, "budgetUsd") || 0),
      maxItems: Number(str(form, "maxItems") || 30),
      permittedUseConfirmed: form.get("permittedUse") === "1",
    });
    const saved = await withApp(async (app) => saveConfig(rs(app), app.workspaceId, user(app), input, id || undefined, String((await brandContext(app)).brand["id"])), { mutating: true });
    target = page(saved, "saved=config");
  } catch (e) {
    if (isRedirect(e)) throw e;
    const m = e instanceof Error && "issues" in e ? "Check the configuration: market, audience and 1-8 topics are required" : e;
    target = id ? page(id, `error=${msg(m)}`) : `/factory/research?error=${msg(m)}`;
  }
  done(target);
}

export async function addEvidenceAction(form: FormData) {
  const configId = str(form, "configId");
  await act(
    configId,
    "saved=evidence",
    (app) =>
      addOwnEvidence(new FactoryStore(app.store.db), app.workspaceId, user(app), {
        title: str(form, "title"),
        text: str(form, "text").slice(0, 2000),
        source: str(form, "source"),
        url: str(form, "url") || null,
      }),
    { mutating: true },
    "#evidence",
  );
}
export async function approveEvidenceAction(form: FormData) {
  await act(
    str(form, "configId"),
    "saved=evidence",
    (app) => approveOwnEvidence(rs(app), app.workspaceId, user(app), str(form, "id")),
    { mutating: true },
    "#evidence",
  );
}

// ---------------------------------------------------------------- live research

export async function startLiveRunAction(form: FormData) {
  const configId = str(form, "configId");
  const source = str(form, "source") as LiveSource;
  let target = page(configId, "saved=run", "#runs");
  try {
    if (!(LIVE_SOURCES as readonly string[]).includes(source)) throw new DomainError("invalid_input", "Choose a source");
    // 1) record the run (committed) BEFORE any provider call, so a started run is never lost
    const planned = await withApp(
      async (app) => {
        const why = apifyUnavailable(runtimeEnv(), app.workspaceId);
        if (why) throw new DomainError("no_provider", `Live research is off: ${why} Use manual import instead.`);
        return { ...(await planLiveRun(rs(app), app.workspaceId, user(app), configId, source)), ws: app.workspaceId };
      },
      { mutating: true, rate: { name: "research", max: 6, windowSeconds: 600 } },
    );
    // 2) start it at the provider with the budget as the provider-side ceiling, and record the id or the refusal
    const out = await withApp(
      (app) => launchLiveRun(rs(app), app.workspaceId, planned.runId, apifyFromEnv(runtimeEnv(), app.workspaceId)!, planned),
      { mutating: true },
    );
    if (!out.ok) target = page(configId, `error=${msg(new Error(`The provider refused the run: ${out.error}`))}`, "#runs");
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = page(configId, `error=${msg(e)}`, "#runs");
  }
  done(target);
}

export async function refreshRunAction(form: FormData) {
  const configId = str(form, "configId");
  await act(
    configId,
    "saved=refreshed",
    async (app) => {
      const c = apifyFromEnv(runtimeEnv(), app.workspaceId);
      if (!c) throw new DomainError("no_provider", "Live research is off for this workspace");
      return refreshLiveRun(rs(app), app.workspaceId, user(app), str(form, "runId"), c);
    },
    { mutating: true, rate: { name: "research-poll", max: 30, windowSeconds: 60 } },
    "#runs",
  );
}

export async function abortRunAction(form: FormData) {
  const configId = str(form, "configId");
  await act(
    configId,
    "saved=stopped",
    async (app) => {
      const c = apifyFromEnv(runtimeEnv(), app.workspaceId);
      if (!c) throw new DomainError("no_provider", "Live research is off for this workspace");
      return abortLiveRun(rs(app), app.workspaceId, user(app), str(form, "runId"), c);
    },
    { mutating: true },
    "#runs",
  );
}

// ---------------------------------------------------------------- manual and connected imports

async function textOf(form: FormData, field: string, fileField: string) {
  const f = form.get(fileField);
  if (f instanceof File && f.size > 0) {
    if (f.size > 2_000_000) throw new DomainError("invalid_input", "The file is larger than 2 MB");
    return f.text();
  }
  return str(form, field);
}

export async function importItemsAction(form: FormData) {
  const configId = str(form, "configId");
  const text = await textOf(form, "items", "itemsFile");
  await act(
    configId,
    "saved=imported",
    (app) => importItems(rs(app), app.workspaceId, user(app), configId, text, str(form, "label") || "manual import"),
    {
      mutating: true,
      rate: { name: "upload", max: 20, windowSeconds: 60 },
    },
    "#runs",
  );
}
export async function importQuestionsAction(form: FormData) {
  const configId = str(form, "configId");
  const text = await textOf(form, "questions", "questionsFile");
  await act(
    configId,
    "saved=imported",
    (app) => importQuestions(rs(app), app.workspaceId, user(app), configId, text, str(form, "label") || "manual import"),
    {
      mutating: true,
      rate: { name: "upload", max: 20, windowSeconds: 60 },
    },
    "#runs",
  );
}
export async function importInboxAction(form: FormData) {
  const configId = str(form, "configId");
  await act(configId, "saved=imported", (app) => importInbox(rs(app), app.workspaceId, user(app), configId), { mutating: true }, "#runs");
}
export async function deleteQuestionAction(form: FormData) {
  const configId = str(form, "configId");
  await act(
    configId,
    "saved=removed",
    async (app) => {
      if (app.role === "viewer") throw new DomainError("forbidden", "Viewers cannot change research");
      await rs(app).deleteQuestion(app.workspaceId, str(form, "id"));
    },
    { mutating: true },
    "#questions",
  );
}

// ---------------------------------------------------------------- clusters, opportunities, plan, hand-off

export async function clusterAction(form: FormData) {
  const configId = str(form, "configId");
  const mode = str(form, "mode") === "ai" ? "ai" : "lexical";
  await act(
    configId,
    `saved=clustered`,
    (app) => reclusterQuestions(rs(app), app.workspaceId, user(app), configId, mode, app.router),
    {
      mutating: true,
      rate: { name: "research-ai", max: 10, windowSeconds: 60 },
    },
    "#questions",
  );
}

export async function generateOpportunitiesAction(form: FormData) {
  const configId = str(form, "configId");
  let target = page(configId, "saved=generated", "#opportunities");
  try {
    const r = await withApp(
      (app) =>
        generateOpportunities(rs(app), app.workspaceId, user(app), configId, str(form, "mode") === "ai" ? "ai" : "assemble", app.router),
      { mutating: true, rate: { name: "research-ai", max: 10, windowSeconds: 60 } },
    );
    if (r.rejected.length)
      target = page(
        configId,
        `saved=generated&rejected=${encodeURIComponent(
          r.rejected
            .map((x) => `${x.topic}: ${x.reason}`)
            .join(" | ")
            .slice(0, 600),
        )}`,
        "#opportunities",
      );
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = page(configId, `error=${msg(e)}`, "#opportunities");
  }
  done(target);
}

export async function editOpportunityAction(form: FormData) {
  const configId = str(form, "configId");
  const style = str(form, "styleTemplate");
  await act(
    configId,
    "saved=opportunity",
    (app) =>
      editOpportunity(rs(app), app.workspaceId, user(app), str(form, "id"), {
        hook: str(form, "hook") || undefined,
        angle: str(form, "angle") || undefined,
        styleTemplate: (STYLE_CHOICES as readonly string[]).includes(style) ? style : undefined,
      }),
    { mutating: true },
    `#o-${str(form, "id")}`,
  );
}

export async function opportunityStatusAction(form: FormData) {
  const configId = str(form, "configId");
  const status = str(form, "status");
  if (!["planned", "rejected", "proposed"].includes(status)) done(page(configId, "error=Unknown%20status"));
  await act(
    configId,
    "saved=plan",
    (app) => setOpportunityStatus(rs(app), app.workspaceId, user(app), str(form, "id"), status as "planned"),
    { mutating: true },
    "#plan",
  );
}

export async function scriptFromOpportunityAction(form: FormData) {
  const configId = str(form, "configId");
  let target = "";
  try {
    const platform = str(form, "platform");
    const language = str(form, "language");
    if (!(PLATFORMS as readonly string[]).includes(platform) || !(LANGUAGES as readonly string[]).includes(language))
      throw new DomainError("invalid_input", "Choose a platform and language");
    const id = await withApp(
      (app) =>
        scriptFromOpportunity(
          rs(app),
          new FactoryStore(app.store.db),
          app.workspaceId,
          user(app),
          str(form, "id"),
          {
            mode: str(form, "mode") === "ai" ? "ai" : "assemble",
            platform: platform as (typeof PLATFORMS)[number],
            language: language as (typeof LANGUAGES)[number],
            durationSec: Number(str(form, "durationSec") || 30),
            cta: str(form, "cta") || undefined,
          },
          app.router,
        ),
      { mutating: true, rate: { name: "script", max: 12, windowSeconds: 60 } },
    );
    target = `/factory/scripts?id=${id}`;
  } catch (e) {
    if (isRedirect(e)) throw e;
    target = page(configId, `error=${msg(e)}`, "#plan");
  }
  done(target);
}
