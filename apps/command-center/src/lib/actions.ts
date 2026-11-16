"use server";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import {
  ingestMessage,
  approveForExecution,
  rejectApproval,
  seedDemo,
  MessageInput,
  generateFollowUp,
  queueFollowUp,
  editFollowUp,
  reconfirmReasons,
  importPersonalResult,
} from "@aaf/brain";
import { enqueue, requestCancel, replay as replayJob } from "@aaf/jobs";
import { refreshNetworkRadarConnection } from "@aaf/jobs";
import {
  recordChannels,
  requestScheduling,
  closeDeclinedPublications,
  collectSyncTargets,
  fetchProviderStates,
  applySyncResults,
  requestVideoScheduling,
  cleanupPublicationAssets,
  revokePublicationAsset,
  mediaStore,
  nativePublishingEnabled,
} from "@aaf/jobs";
import { DomainError, newId } from "@aaf/core";
import { Store } from "@aaf/database";
import { getEnv, relationshipAiAllowed } from "./config";
import { getDb } from "./db";
import { getAuth } from "./auth";
import { assertSameOrigin, withApp } from "./runtime";
import { dispatchJobs, getTelemetry, runtimeEnv } from "./services";
import { followUpDeps, networkAccess, PERSON_ID } from "./network";
import { canSelect, runtimeRows } from "./ai-runtimes";
import { brandContext } from "./brands";

const msg = (e: unknown) => encodeURIComponent(e instanceof DomainError || e instanceof Error ? e.message.slice(0, 300) : "error");

function clientIp(h: Headers): string {
  // Vercel sets x-forwarded-for with the client first; behind other proxies configure accordingly.
  return (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "unknown").trim().slice(0, 64);
}

export async function login(form: FormData) {
  await assertSameOrigin();
  const email = String(form.get("email") ?? "")
    .trim()
    .toLowerCase()
    .slice(0, 254);
  const password = String(form.get("password") ?? "").slice(0, 200);
  const h = await headers();
  const { database } = await getDb();
  const tel = await getTelemetry();
  // Rate limit BEFORE touching credentials: per IP and per account (distributed, DB-backed).
  // Only FAILED attempts count, so a legitimate user signing in repeatedly is never locked out by their own successes.
  const ipKey = `login:ip:${clientIp(h)}`;
  const emailKey = `login:email:${email || "none"}`;
  const allowed = await database.run({ kind: "anon" }, async (q) => {
    const s = new Store(q);
    return (await s.rateCheck(ipKey, 20, 300)) && (await s.rateCheck(emailKey, 8, 300));
  });
  if (!allowed) {
    tel.event("login_rate_limited");
    redirect("/login?error=rate");
  }
  const auth = await getAuth();
  if (!auth || !email || !password) {
    await database.run({ kind: "anon" }, async (q) => {
      const s = new Store(q);
      await s.rateHit(ipKey, 20, 300);
    });
    redirect("/login?error=1");
  }
  const r = await auth.signIn(email, password);
  tel.event("login", { ok: r.ok });
  if (!r.ok)
    await database.run({ kind: "anon" }, async (q) => {
      const s = new Store(q);
      await s.rateHit(ipKey, 20, 300);
      await s.rateHit(emailKey, 8, 300);
    });
  if (!r.ok) redirect(r.reason === "error" ? "/login?error=unavailable" : "/login?error=1"); // same message for unknown user and wrong password
  redirect("/overview");
}

export async function logout() {
  await assertSameOrigin();
  const auth = await getAuth();
  await auth?.signOut();
  redirect("/login");
}

export async function submitMessage(form: FormData) {
  const parsed = MessageInput.safeParse({
    fromEmail: String(form.get("fromEmail") ?? "").trim(),
    fromName: String(form.get("fromName") ?? "").trim() || undefined,
    subject: String(form.get("subject") ?? "").trim(),
    body: String(form.get("body") ?? "").trim(),
  });
  if (!parsed.success) redirect(`/inbox?error=${encodeURIComponent("Sender email and message text are required")}`);
  const env = getEnv();
  let target: { itemId?: string; dup: boolean; error?: string };
  try {
    const out = await withApp(
      async (app) => {
        await refreshNetworkRadarConnection(app.store, app.workspaceId, runtimeEnv()); // cached; keeps connector status truthful
        if (env.AAF_TRIAGE_MODE === "inline") {
          const r = await ingestMessage(app.deps, app.workspaceId, parsed.data);
          return {
            itemId: r.inboxItemId,
            dup: r.duplicate,
            workspaceId: app.workspaceId,
            jobId: undefined as string | undefined,
            correlationId: "",
          };
        }
        const r = await ingestMessage(app.deps, app.workspaceId, parsed.data, { triage: false });
        let jobId: string | undefined;
        const correlationId = newId();
        if (!r.duplicate && r.inboxItemId) {
          const j = await enqueue(app.store.db, app.workspaceId, {
            type: "w1.triage",
            input: { inboxItemId: r.inboxItemId },
            idempotencyKey: `triage:${r.inboxItemId}`,
            correlationId,
            createdBy: `user:${app.user.id}`,
          });
          jobId = j.jobId;
        }
        return { itemId: r.inboxItemId, dup: r.duplicate, workspaceId: app.workspaceId, jobId, correlationId };
      },
      { mutating: true, rate: { name: "ingest", max: 10, windowSeconds: 60 } },
    ); // each message can cost model money
    // the durable job runs AFTER the user transaction has committed, as the workspace-pinned service role
    if (out.jobId) await dispatchJobs({ workspaceId: out.workspaceId, jobId: out.jobId, correlationId: out.correlationId });
    target = { itemId: out.itemId, dup: out.dup };
  } catch (e) {
    target = { dup: false, error: msg(e) };
  }
  if (target.error) redirect(`/inbox?error=${target.error}`);
  revalidatePath("/", "layout");
  redirect(`/inbox?item=${target.itemId}${target.dup ? "&dup=1" : ""}`);
}

export async function decideApproval(form: FormData) {
  const id = String(form.get("id"));
  const decision = String(form.get("decision"));
  const note = String(form.get("note") ?? "").trim() || undefined;
  const confirmHash = String(form.get("confirmHash") ?? "") || undefined;
  let out: { workspaceId: string; jobId?: string } | { error: string };
  try {
    out = await withApp(
      async (app) => {
        const user = { id: app.user.id, role: app.role };
        let jobId: string | undefined;
        if (decision === "approve") {
          // 1. the DECISION commits on its own. 2. execution is a durable job that records its claim and outcome write-ahead.
          await approveForExecution(app.deps, app.workspaceId, id, user, { note, confirmHash });
          jobId = (
            await enqueue(app.store.db, app.workspaceId, {
              type: "approval.execute",
              input: { approvalId: id },
              idempotencyKey: `exec:${id}`,
              createdBy: `user:${app.user.id}`,
            })
          ).jobId;
        } else {
          await rejectApproval(app.deps, app.workspaceId, id, user, note);
          await closeDeclinedPublications(app.store, app.workspaceId); // a rejected scheduling request frees the post
        }
        (await getTelemetry()).event("approval_decided", { decision });
        return { workspaceId: app.workspaceId, jobId };
      },
      { mutating: true, rate: { name: "decide", max: 30, windowSeconds: 60 } },
    );
    // runs the execution job (and resumes any job parked on this approval) in the workspace-pinned service role
    await dispatchJobs({ workspaceId: out.workspaceId, jobId: out.jobId ?? "resume", correlationId: id });
  } catch (e) {
    out = { error: msg(e) };
  }
  if ("error" in out) redirect(`/approvals?id=${id}&error=${out.error}`);
  revalidatePath("/", "layout");
  redirect(`/approvals?id=${id}`);
}

/** Reads NetworkRadar outside any database transaction, then generates and queues in one. Never sends anything. */
export async function generateFollowUpAction(form: FormData) {
  const personId = String(form.get("personId") ?? "");
  const ownerNote =
    String(form.get("ownerNote") ?? "")
      .trim()
      .slice(0, 500) || undefined;
  if (!PERSON_ID.test(personId)) redirect("/network");
  let result: { approvalId: string } | { error: string };
  try {
    const access = await withApp(async (app) => networkAccess(app), {
      mutating: true,
      rate: { name: "followup", max: 6, windowSeconds: 60 },
    });
    if (access.state === "blocked") throw new DomainError("forbidden", access.reason);
    // checked before the record is even read for generation: real relationship data reaches the model only after an explicit yes
    if (!relationshipAiAllowed(getEnv(), access.fixture))
      throw new DomainError(
        "not_approved",
        "Sending relationship records to the model is switched off (AAF_RELATIONSHIP_AI). Nothing was sent.",
      );
    const { data: brief, source } = await access.reader.getRelationshipBrief(personId);
    const reconfirm = reconfirmReasons(brief, undefined, new Date());
    if (reconfirm.length > 0 && form.get("reconfirmed") !== "1")
      throw new DomainError("not_confirmed", "Confirm the points to reconfirm before generating.");
    result = await withApp(
      async (app) => {
        const again = networkAccess(app); // re-authorised in the transaction that spends money and writes the proposal
        if (again.state === "blocked") throw new DomainError("forbidden", again.reason);
        const deps = followUpDeps(app, again.fixture);
        const draft = await generateFollowUp(deps, app.workspaceId, brief, { ownerNote });
        const approvalId = await queueFollowUp(deps, app.workspaceId, {
          personId,
          personName: brief.person.fullName ?? "this person",
          draft,
          reconfirm,
          retrievedAt: source.retrievedAt,
          userId: app.user.id,
          isDemo: again.fixture,
        });
        return { approvalId };
      },
      { mutating: true },
    );
  } catch (e) {
    result = { error: msg(e) };
  }
  if ("error" in result) redirect(`/network/${personId}?error=${result.error}`);
  revalidatePath("/", "layout");
  redirect(`/approvals?id=${result.approvalId}`);
}

export async function editFollowUpAction(form: FormData) {
  const id = String(form.get("id"));
  const body = String(form.get("body") ?? "");
  let result: { approvalId: string } | { error: string };
  try {
    result = await withApp(
      async (app) => ({ approvalId: await editFollowUp(app.deps, app.workspaceId, id, { id: app.user.id, role: app.role }, body) }),
      { mutating: true, rate: { name: "decide", max: 30, windowSeconds: 60 } },
    );
  } catch (e) {
    result = { error: msg(e) };
  }
  if ("error" in result) redirect(`/approvals?id=${id}&error=${result.error}`);
  revalidatePath("/", "layout");
  redirect(`/approvals?id=${result.approvalId}`);
}

/** Owner chooses the one runtime this workspace uses. Ineligible or unconfigured runtimes are refused here, not only hidden in the form. */
export async function setAiRuntimeAction(form: FormData) {
  const runtime = String(form.get("runtime"));
  let error: string | undefined;
  try {
    if (runtime !== "api" && runtime !== "local") throw new DomainError("invalid_input", "Choose the API or the local runtime");
    const check = canSelect(await runtimeRows(), runtime);
    if (!check.ok) throw new DomainError("runtime_not_eligible", check.reason);
    await withApp(
      async (app) => {
        if (app.role !== "owner") throw new DomainError("forbidden", "Only the workspace owner can change the AI runtime");
        if (!(await app.store.setAiRuntime(app.workspaceId, runtime)))
          throw new DomainError("forbidden", "The AI runtime could not be changed");
        await app.store.audit(app.workspaceId, `user:${app.user.id}`, "ai_runtime.changed", "workspace", app.workspaceId, { runtime });
      },
      { mutating: true },
    );
  } catch (e) {
    error = msg(e);
  }
  revalidatePath("/", "layout");
  redirect(error ? `/settings?error=${error}` : "/settings?saved=1");
}

/** A personal CLI result enters only as a proposal that a person reviews. Nothing runs, and nothing is sent or published. */
export async function importPersonalResultAction(form: FormData) {
  const text = String(form.get("result") ?? "").slice(0, 200_000);
  let result: { approvalId: string } | { error: string };
  try {
    result = await withApp(
      async (app) => ({
        approvalId: await importPersonalResult(
          app.deps,
          app.workspaceId,
          { id: app.user.id, role: app.role },
          text,
          String((await brandContext(app)).brand["id"]),
        ),
      }),
      { mutating: true, rate: { name: "import", max: 10, windowSeconds: 60 } },
    );
  } catch (e) {
    result = { error: msg(e) };
  }
  if ("error" in result) redirect(`/settings?error=${result.error}`);
  revalidatePath("/", "layout");
  redirect(`/approvals?id=${result.approvalId}`);
}

export async function replayApproval(form: FormData) {
  const id = String(form.get("id"));
  let error: string | undefined;
  try {
    const out = await withApp(
      async (app) => {
        const n = (await app.store.listReceipts(app.workspaceId, id)).length;
        await app.gateway.requeue(app.workspaceId, id, { id: app.user.id, role: app.role }); // failed -> approved (audited); NOT unknown_outcome
        const j = await enqueue(app.store.db, app.workspaceId, {
          type: "approval.execute",
          input: { approvalId: id },
          idempotencyKey: `exec-replay:${id}:${n}`,
          createdBy: `user:${app.user.id}`,
        });
        return { workspaceId: app.workspaceId, jobId: j.jobId };
      },
      { mutating: true },
    );
    await dispatchJobs({ workspaceId: out.workspaceId, jobId: out.jobId, correlationId: id });
  } catch (e) {
    error = msg(e);
  }
  if (error) redirect(`/approvals?id=${id}&error=${error}`);
  revalidatePath("/", "layout");
  redirect(`/approvals?id=${id}`);
}

/** A human checked the real system (the sent folder...) and says whether an unknown-outcome action actually happened. */
export async function reconcileApproval(form: FormData) {
  const id = String(form.get("id"));
  const outcome = String(form.get("outcome")) === "delivered" ? "delivered" : "not_delivered";
  const note = String(form.get("note") ?? "").trim();
  let error: string | undefined;
  try {
    const out = await withApp(
      async (app) => {
        await app.gateway.reconcile(app.workspaceId, id, { id: app.user.id, role: app.role }, outcome, note);
        // delivered: run the (idempotent) completion job so the follow-up task appears, without sending anything
        const j =
          outcome === "delivered"
            ? await enqueue(app.store.db, app.workspaceId, {
                type: "approval.execute",
                input: { approvalId: id },
                idempotencyKey: `exec-reconciled:${id}`,
                createdBy: `user:${app.user.id}`,
              })
            : undefined;
        return { workspaceId: app.workspaceId, jobId: j?.jobId };
      },
      { mutating: true },
    );
    if (out.jobId) await dispatchJobs({ workspaceId: out.workspaceId, jobId: out.jobId, correlationId: id });
  } catch (e) {
    error = msg(e);
  }
  if (error) redirect(`/approvals?id=${id}&error=${error}`);
  revalidatePath("/", "layout");
  redirect(`/approvals?id=${id}`);
}

export async function completeTask(form: FormData) {
  const id = String(form.get("id"));
  await withApp(
    async (app) => {
      await app.store.setTaskStatus(app.workspaceId, id, "done");
      await app.store.audit(app.workspaceId, `user:${app.user.id}`, "task.completed", "task", id);
    },
    { mutating: true },
  );
  revalidatePath("/", "layout");
}

export async function loadDemoData() {
  await withApp(
    async (app) => {
      await seedDemo(app.deps, app.workspaceId);
    },
    { mutating: true },
  );
  revalidatePath("/", "layout");
  redirect("/overview");
}

export async function cancelJob(form: FormData) {
  const id = String(form.get("id"));
  await withApp(
    async (app) => {
      await requestCancel(app.store.db, app.workspaceId, id, `user:${app.user.id}`);
    },
    { mutating: true },
  );
  revalidatePath("/", "layout");
  redirect("/operations");
}

export async function replayJobAction(form: FormData) {
  const id = String(form.get("id"));
  const r = await withApp(
    async (app) => {
      if (!["owner", "admin"].includes(app.role)) throw new DomainError("forbidden", "Only owner/admin may replay jobs");
      return { workspaceId: app.workspaceId };
    },
    { mutating: true },
  );
  // replay needs to write job state: that is an internal operation, done by the service role pinned to this workspace
  const { database } = await getDb();
  await database.run({ kind: "service", workspaceId: r.workspaceId, reason: "operator-replay" }, async (q) => {
    await replayJob(q, r.workspaceId, id, "operator", new Date());
  });
  await dispatchJobs({ workspaceId: r.workspaceId, jobId: id, correlationId: id });
  revalidatePath("/", "layout");
  redirect("/operations");
}

// ------------------------------------------------------------------ publishing (docs/content-revenue-engine.md)

const pubRedirect = (q: string) => {
  revalidatePath("/", "layout");
  redirect(`/publishing${q}`);
};

/** Reads the provider's channels OUTSIDE any database transaction, then records them. Read-only at the provider. */
export async function discoverChannelsAction() {
  let q = "?discovered=1";
  try {
    const ctx = await withApp(
      async (app) => {
        if (app.role !== "owner" && app.role !== "admin")
          throw new DomainError("forbidden", "Only the owner or an admin can connect channels");
        if (!app.publisher)
          throw new DomainError(
            "not_configured",
            "No publishing provider is bound to this workspace (BUFFER_API_KEY and AAF_PUBLISHING_WORKSPACE_ID)",
          );
        return { publisher: app.publisher };
      },
      { mutating: true, rate: { name: "discover", max: 6, windowSeconds: 60 } },
    );
    const channels = await ctx.publisher.listChannels();
    await withApp(
      (app) => recordChannels(app.store, app.workspaceId, ctx.publisher.provider, channels, { id: app.user.id, role: app.role }),
      { mutating: true },
    );
  } catch (e) {
    q = `?error=${msg(e)}`;
  }
  pubRedirect(q);
}

/** Creates a publication and its double-confirmed approval. Nothing is sent to the provider here. */
export async function requestSchedulingAction(form: FormData) {
  let q = "";
  try {
    const out = await withApp(
      (app) =>
        requestScheduling(
          app,
          app.workspaceId,
          { id: app.user.id, role: app.role },
          {
            sourceApprovalId: String(form.get("sourceApprovalId") ?? ""),
            channelId: String(form.get("channelId") ?? ""),
            localTime: String(form.get("localTime") ?? ""),
            timezone: String(form.get("timezone") ?? "") || undefined,
          },
        ),
      { mutating: true, rate: { name: "schedule", max: 20, windowSeconds: 60 } },
    );
    revalidatePath("/", "layout");
    redirect(`/approvals?id=${out.approvalId}`);
  } catch (e) {
    if ((e as { digest?: string })?.digest?.startsWith?.("NEXT_")) throw e; // the redirect above
    q = `?error=${msg(e)}`;
  }
  pubRedirect(q);
}

/** Reads the real provider status of scheduled and unclear publications. Read-only at the provider. */
export async function syncPublicationsAction() {
  let q = "?synced=1";
  try {
    const plan = await withApp(
      async (app) => ({ publisher: app.publisher, ...(await collectSyncTargets(app.store, app.workspaceId, app.publisher?.provider)) }),
      { mutating: true, rate: { name: "sync", max: 12, windowSeconds: 60 } },
    );
    if (plan.publisher && plan.targets.length) {
      const results = await fetchProviderStates(plan.publisher, plan.targets);
      const r = await withApp((app) => applySyncResults(app.store, app.workspaceId, results), { mutating: true });
      q = `?synced=${r.checked}&updated=${r.updated}${r.errors.length ? `&error=${msg(new Error(r.errors.join("; ")))}` : ""}`;
    }
    // provider copies of videos: start grace periods for known outcomes, delete the expired ones (outside transactions)
    const ws = await withApp(async (app) => app.workspaceId, { mutating: true });
    const c = await cleanupPublicationAssets((fn) => withApp((app) => fn(app.store), { mutating: true }), ws, mediaStore(runtimeEnv()));
    if (c.deleted) q += `&assetsDeleted=${c.deleted}`;
  } catch (e) {
    q = `?error=${msg(e)}`;
  }
  pubRedirect(q);
}

/** The owner states that an X channel has Premium (longer posts). Never inferred. */
export async function setChannelPremiumAction(form: FormData) {
  let q = "";
  try {
    await withApp(
      async (app) => {
        if (app.role !== "owner" && app.role !== "admin")
          throw new DomainError("forbidden", "Only the owner or an admin can change a channel");
        const id = String(form.get("channelId") ?? "");
        const premium = form.get("premium") === "1";
        await app.store.setChannelPremium(app.workspaceId, id, premium);
        await app.store.audit(app.workspaceId, `user:${app.user.id}`, "publishing.channel_premium", "publishing_channel", id, { premium });
      },
      { mutating: true },
    );
  } catch (e) {
    q = `?error=${msg(e)}`;
  }
  pubRedirect(q);
}

/** Creates a video publication (approved current render + caption + channel + time) and its double-confirmed approval. */
export async function requestVideoSchedulingAction(form: FormData) {
  let q = "";
  try {
    const out = await withApp(
      (app) =>
        requestVideoScheduling(
          { ...app, nativeEnabled: nativePublishingEnabled(runtimeEnv() as Record<string, string | undefined>) },
          app.workspaceId,
          { id: app.user.id, role: app.role },
          {
            videoApprovalId: String(form.get("videoApprovalId") ?? ""),
            channelId: String(form.get("channelId") ?? ""),
            localTime: String(form.get("localTime") ?? ""),
            timezone: String(form.get("timezone") ?? "") || undefined,
            caption: String(form.get("caption") ?? "").slice(0, 3000),
          },
        ),
      { mutating: true, rate: { name: "schedule", max: 20, windowSeconds: 60 } },
    );
    revalidatePath("/", "layout");
    redirect(`/approvals?id=${out.approvalId}`);
  } catch (e) {
    if ((e as { digest?: string })?.digest?.startsWith?.("NEXT_")) throw e;
    q = `?error=${msg(e)}`;
  }
  pubRedirect(q);
}

/** Owner/admin: revoke one provider-facing video copy (the provider can no longer fetch it). */
export async function revokeAssetAction(form: FormData) {
  let q = "?revoked=1";
  try {
    const ctx = await withApp(async (app) => ({ ws: app.workspaceId, user: { id: app.user.id, role: app.role } }), { mutating: true });
    await revokePublicationAsset(
      (fn) => withApp((app) => fn(app.store), { mutating: true }),
      ctx.ws,
      ctx.user,
      String(form.get("assetId") ?? ""),
      mediaStore(runtimeEnv()),
    );
  } catch (e) {
    q = `?error=${msg(e)}`;
  }
  pubRedirect(q);
}
