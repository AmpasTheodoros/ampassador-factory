import Link from "next/link";
import { withApp } from "@/lib/runtime";
import { decideApproval, editFollowUpAction, replayApproval, reconcileApproval } from "@/lib/actions";
import { CopyButton } from "@/components/copy-button";
import { aspectClass, Card, PageTitle, Empty, Badge, DemoBadge, OriginBadge, Provenance, StatusBadge, fmt } from "@/components/ui";
import { PLATFORMS, formatInZone } from "@aaf/integrations";

export const maxDuration = 60; // triage and approval actions run model calls and jobs

export default async function Approvals({ searchParams }: { searchParams: Promise<{ id?: string; error?: string }> }) {
  const { id, error } = await searchParams;
  const { rows, sel, receipts, audit, role } = await withApp(async (app) => {
    if (app.role === "owner" || app.role === "admin") await app.gateway.expireStale(app.workspaceId);
    const sel = id ? await app.store.getApproval(app.workspaceId, id) : undefined;
    return {
      rows: await app.store.listApprovals(app.workspaceId),
      sel,
      receipts: sel ? await app.store.listReceipts(app.workspaceId, id!) : [],
      audit: sel ? await app.store.listAudit(app.workspaceId, "approval", id) : [],
      role: app.role,
    };
  });
  const payload = sel?.["payload"] as
    | {
        to?: string;
        subject?: string;
        body?: string;
        personName?: string;
        channel?: string;
        format?: string;
        text?: string;
        // publication (publish.schedule_post)
        channelName?: string;
        network?: string;
        dueAt?: string;
        timezone?: string;
        provider?: string;
        media?: { kind: string; renderId: string; sha256: string; bytes: number };
        // final video (video.approve_final)
        renderId?: string;
        sha256?: string;
        title?: string;
        durationMs?: number;
        width?: number;
        height?: number;
      }
    | undefined;
  const ctx = (sel?.["sourceContext"] ?? {}) as {
    flags?: string[];
    provenance?: never[];
    isDemo?: boolean;
    delivery?: string;
    intent?: string;
    draftSource?: string;
    draftModel?: string | null;
    classification?: { by: string; model: string | null };
    facts?: { label: string; value: string; status: "verified" | "unverified"; source: string }[];
    kind?: string;
    personId?: string;
    model?: {
      model: string;
      location: string;
      runtime?: string;
      billing?: string;
      latencyMs?: number;
      redacted: boolean;
      priceEstimated: boolean;
      tokensIn: number;
      tokensOut: number;
    };
    billing?: { kind: string; reportedUsd: number | null; note: string };
    latencyMs?: number;
    cost?: { reserved?: number; actual: number };
    confidence?: number;
    uncertainties?: string[];
    reconfirm?: string[];
    editedFrom?: string;
  };
  const followUp = ctx.kind === "relationship_followup";
  const copyOnly = ctx.delivery === "copy_only";
  const content = ctx.kind === "content_post";
  const publication = ctx.kind === "publication";
  const video = ctx.kind === "video_final";
  const bodyText = content || publication ? payload?.text : payload?.body;
  const latency = ctx.model?.latencyMs ?? ctx.latencyMs;
  const money = (n?: number) => (n === undefined ? "not held" : `$${n.toFixed(4)}`);
  const canDecide = role === "owner" || role === "admin";
  const status = String(sel?.["status"] ?? "");
  const double = sel?.["riskTier"] === "financial_or_irreversible" || publication;
  const ok = receipts.find((r) => r["ok"]);
  const result = ok?.["result"] as { delivered?: boolean } | undefined;

  return (
    <>
      <PageTitle
        title="Approvals"
        sub="Every outbound action waits here. Approval covers the exact payload shown, identified by its hash."
      />
      {error && (
        <p role="alert" className="mb-3 text-sm c-bad">
          {error}
        </p>
      )}
      <div className="grid gap-5 lg:grid-cols-[22rem_1fr]">
        <Card title="Queue" right={<span className="faint num text-xs">{rows.length}</span>}>
          {rows.length === 0 ? (
            <Empty>Nothing proposed yet. Triage a message in the Inbox.</Empty>
          ) : (
            <ul className="space-y-1">
              {rows.map((r) => (
                <li key={String(r["id"])}>
                  <Link
                    href={`/approvals?id=${r["id"]}`}
                    aria-current={r["id"] === id ? "true" : undefined}
                    className={`block rounded-lg border p-3 text-sm transition-colors ${r["id"] === id ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-transparent hover:border-[var(--line)] hover:bg-[var(--panel-2)]"}`}
                  >
                    <div className="font-medium leading-snug">{String(r["summary"])}</div>
                    <div className="muted mt-2 flex flex-wrap items-center gap-1 text-xs">
                      <StatusBadge s={String(r["status"])} />
                      {(r["sourceContext"] as { isDemo?: boolean }).isDemo ? <DemoBadge /> : null}
                      <Badge>{String(r["riskTier"]).replaceAll("_", " ")}</Badge>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {!sel ? (
          <div className="card grid place-items-center p-10 text-center">
            <div className="max-w-sm">
              <div className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 12l2 2 4-4M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />
                </svg>
              </div>
              <p className="font-semibold">Select a proposal to review the exact content, its source and its history.</p>
              <p className="muted mt-1 text-sm">
                {rows.filter((r) => r["status"] === "awaiting_approval").length} awaiting your decision. Nothing leaves the system until you approve the exact
                payload.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <Card title="Proposed action" right={<StatusBadge s={status} />}>
              <p className="font-medium">{String(sel["summary"])}</p>
              <p className="muted mt-1 text-xs">
                Tool {String(sel["toolId"])} · requested by {String(sel["requestedBy"])} · expires {fmt(sel["expiresAt"])}
              </p>
              {ctx.delivery === "export_only_gmail_not_connected" && (
                <p className="mt-2 text-sm c-warn">Gmail is not connected. Approving exports the text; the system will NOT send it.</p>
              )}
              {ctx.flags && ctx.flags.length > 0 && (
                <ul className="mt-2 text-sm c-warn">
                  {ctx.flags.map((f, i) => (
                    <li key={i}>Warning: {f}</li>
                  ))}
                </ul>
              )}
              <dl className="mt-3 space-y-2 text-sm">
                {video ? (
                  <div>
                    <dt className="muted text-xs">Video (the exact file this approval covers)</dt>
                    <dd className="mt-1 flex flex-wrap gap-3">
                      <video
                        src={`/api/factory/media/${payload?.renderId}`}
                        controls
                        preload="metadata"
                        playsInline
                        className={`w-[200px] ${aspectClass(payload?.width, payload?.height)} rounded-lg bg-black`}
                      />
                      <span className="text-xs">
                        {payload?.title}
                        <br />
                        {((payload?.durationMs ?? 0) / 1000).toFixed(1)}s · {payload?.width}x{payload?.height}
                        <br />
                        file sha-256 <span className="break-all font-mono">{payload?.sha256}</span>
                        <br />
                        Approving releases this file for publishing. It publishes nothing; a revised video needs its own approval.
                      </span>
                    </dd>
                  </div>
                ) : publication ? (
                  <>
                    <div>
                      <dt className="muted text-xs">Channel</dt>
                      <dd>
                        {PLATFORMS[payload?.network ?? ""]?.label ?? payload?.network}: {payload?.channelName}{" "}
                        {payload?.provider === "mock" ? <Badge tone="demo">MOCK PROVIDER</Badge> : <Badge>via {payload?.provider}</Badge>}
                      </dd>
                    </div>
                    {payload?.media ? (
                      <div>
                        <dt className="muted text-xs">Video (exact approved file)</dt>
                        <dd className="mt-1 flex flex-wrap gap-3">
                          <video
                            src={`/api/factory/media/${payload.media.renderId}`}
                            controls
                            preload="metadata"
                            playsInline
                            className="w-40 rounded-md bg-black"
                          />
                          <span className="text-xs">
                            sha-256 <span className="break-all font-mono">{payload.media.sha256}</span>
                            <br />
                            On approval a separate public copy of this file is made for the provider; the original stays private.
                          </span>
                        </dd>
                      </div>
                    ) : null}
                    <div>
                      <dt className="muted text-xs">Publishes at</dt>
                      <dd>
                        {payload?.dueAt
                          ? `${formatInZone(payload.dueAt, payload.timezone ?? "Europe/Athens")} (${payload.timezone}) · ${payload.dueAt} UTC`
                          : "-"}
                      </dd>
                    </div>
                  </>
                ) : copyOnly ? (
                  <div>
                    <dt className="muted text-xs">For</dt>
                    <dd>
                      {content
                        ? `${payload?.channel} (${payload?.format === "video_caption" ? "caption for an existing recording" : "text post"})`
                        : payload?.personName}
                    </dd>
                  </div>
                ) : (
                  <>
                    <div>
                      <dt className="muted text-xs">To</dt>
                      <dd>{payload?.to}</dd>
                    </div>
                    <div>
                      <dt className="muted text-xs">Subject</dt>
                      <dd>{payload?.subject}</dd>
                    </div>
                  </>
                )}
                <div hidden={video}>
                  <dt className="muted text-xs">
                    Body{" "}
                    <OriginBadge
                      kind={ctx.draftSource === "llm" || ctx.draftSource === "llm_edited" ? "ai" : "template"}
                      detail={
                        [ctx.draftModel, ctx.draftSource === "llm_edited" ? "edited by you" : null].filter(Boolean).join(" · ") || undefined
                      }
                    />
                  </dt>
                  <dd>
                    <pre className="whitespace-pre-wrap rounded-md border border-[var(--line)] p-3">{bodyText}</pre>
                    {copyOnly && canDecide && (
                      <div className="mt-2">
                        <CopyButton text={bodyText ?? ""} />
                      </div>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="muted text-xs">Payload hash (sha-256)</dt>
                  <dd className="break-all font-mono text-xs">{String(sel["payloadHash"])}</dd>
                </div>
              </dl>
              {status === "awaiting_approval" && !canDecide && (
                <p className="mt-4 text-sm muted">Only an owner or admin can decide approvals.</p>
              )}
              {status === "awaiting_approval" && canDecide && copyOnly && (
                <form action={editFollowUpAction} className="mt-4 space-y-2">
                  <input type="hidden" name="id" value={String(sel["id"])} />
                  <label className="block text-xs" htmlFor="editBody">
                    Edit the text (saves a new proposal and rejects this one; approval covers exactly what you save)
                  </label>
                  <textarea
                    id="editBody"
                    name="body"
                    rows={6}
                    maxLength={content ? 3000 : 2500}
                    required
                    className="field"
                    defaultValue={bodyText}
                  />
                  <button className="btn" type="submit">
                    Save edit
                  </button>
                </form>
              )}
              {status === "awaiting_approval" && canDecide && (
                <form action={decideApproval} className="mt-4 space-y-2">
                  <input type="hidden" name="id" value={String(sel["id"])} />
                  <label className="block text-xs" htmlFor="note">
                    Note (optional, recorded as a correction if you reject)
                  </label>
                  <input id="note" name="note" className="field" />
                  {publication && (
                    <label className="flex items-start gap-2 text-sm">
                      <input type="checkbox" name="confirmHash" value={String(sel["payloadHash"])} required className="mt-1" />
                      <span>
                        Second confirmation: schedule exactly this text on {payload?.channelName} for{" "}
                        {payload?.dueAt ? formatInZone(payload.dueAt, payload.timezone ?? "Europe/Athens") : "-"}. The provider will publish
                        it publicly at that time unless it is removed there first.
                      </span>
                    </label>
                  )}
                  {double && !publication && (
                    <>
                      <label className="block text-xs" htmlFor="confirmHash">
                        Second confirmation: paste the payload hash
                      </label>
                      <input id="confirmHash" name="confirmHash" className="field font-mono" />
                    </>
                  )}
                  <div className="flex gap-2">
                    <button name="decision" value="approve" className="btn btn-primary" type="submit">
                      {publication ? "Approve and schedule" : video ? "Approve final video" : "Approve"}
                      {ctx.delivery === "export_only_gmail_not_connected" ? " and export" : ""}
                      {copyOnly ? " for copying" : ""}
                    </button>
                    <button name="decision" value="reject" className="btn btn-danger" type="submit">
                      Reject
                    </button>
                  </div>
                </form>
              )}
              {status === "unknown_outcome" && (
                <div className="mt-4 space-y-2 rounded-md border border-[var(--bad)] p-3 text-sm" role="alert">
                  <p>
                    <b>Outcome unknown.</b> The send was attempted but the result was not confirmed (timeout or lost worker). It will{" "}
                    <b>not</b> be retried automatically, because it may already have gone out. Check the real system (for example the Sent
                    folder), then record what you found.
                  </p>
                  {canDecide ? (
                    <form action={reconcileApproval} className="space-y-2">
                      <input type="hidden" name="id" value={String(sel["id"])} />
                      <label className="block text-xs" htmlFor="rnote">
                        How did you check? (required)
                      </label>
                      <input id="rnote" name="note" required className="field" />
                      <div className="flex gap-2">
                        <button name="outcome" value="delivered" className="btn btn-primary" type="submit">
                          It WAS delivered
                        </button>
                        <button name="outcome" value="not_delivered" className="btn btn-danger" type="submit">
                          It was NOT delivered
                        </button>
                      </div>
                    </form>
                  ) : (
                    <p className="muted">Only an owner or admin can reconcile.</p>
                  )}
                </div>
              )}
              {status === "failed" && canDecide && (
                <form action={replayApproval} className="mt-4">
                  <input type="hidden" name="id" value={String(sel["id"])} />
                  <button className="btn" type="submit">
                    Replay (operator)
                  </button>
                </form>
              )}
              {status === "succeeded" && result?.delivered === false && copyOnly && (
                <p className="mt-4 text-sm">
                  Approved for copying. Nothing was sent or published: copy the text and use it yourself. A task was created to record it.
                </p>
              )}
              {status === "succeeded" && result?.delivered === false && !copyOnly && (
                <p className="mt-4 text-sm">
                  Exported, not delivered.{" "}
                  <a className="btn" href={`/api/approvals/${sel["id"]}/eml`}>
                    Download .eml
                  </a>{" "}
                  and send it yourself; a follow-up task was created.
                </p>
              )}
            </Card>
            {copyOnly && canDecide && (
              <Card title="Model and confidence">
                <dl className="space-y-1 text-sm">
                  <div>
                    Runtime:{" "}
                    <Badge>
                      {ctx.billing?.kind === "personal_subscription"
                        ? "personal Claude CLI (imported)"
                        : ctx.model?.runtime === "local"
                          ? "local model"
                          : "cloud API"}
                    </Badge>
                    {latency !== undefined ? <span className="muted text-xs"> · {(latency / 1000).toFixed(1)} s</span> : null}
                  </div>
                  <div>
                    Model: <span className="font-mono text-xs">{ctx.model?.model}</span> ({ctx.model?.location}
                    {ctx.model?.redacted ? ", identifiers redacted" : ""})
                  </div>
                  {ctx.billing?.kind === "personal_subscription" ? (
                    <div>
                      Billing: your own Claude plan, within its usage limits. No API account was charged by this app
                      {ctx.billing.reportedUsd != null ? ` (the CLI reported $${ctx.billing.reportedUsd.toFixed(4)}, informational)` : ""}.
                    </div>
                  ) : ctx.model?.billing === "local_no_charge" ? (
                    <div>Billing: none. The model ran on your own machine; no API was called.</div>
                  ) : (
                    <div>
                      Cost: held {money(ctx.cost?.reserved)} before the call, recorded {money(ctx.cost?.actual)} after it (
                      {ctx.model?.tokensIn} in, {ctx.model?.tokensOut} out)
                      {ctx.model?.priceEstimated
                        ? ". Prices are not configured, so this is a deliberately high estimate."
                        : ". Estimated from configured prices."}
                    </div>
                  )}
                  <div>
                    Model&apos;s own confidence: {ctx.confidence === undefined ? "not given" : `${Math.round(ctx.confidence * 100)}%`}{" "}
                    (AI-generated, not a guarantee)
                  </div>
                </dl>
                {ctx.uncertainties && ctx.uncertainties.length > 0 && (
                  <>
                    <h3 className="muted mt-3 text-xs">Uncertainty the model flagged</h3>
                    <ul className="list-disc pl-5 text-sm">
                      {ctx.uncertainties.map((u, i) => (
                        <li key={i}>{u}</li>
                      ))}
                    </ul>
                  </>
                )}
                {ctx.reconfirm && ctx.reconfirm.length > 0 && (
                  <>
                    <h3 className="muted mt-3 text-xs">You were asked to reconfirm</h3>
                    <ul className="list-disc pl-5 text-sm">
                      {ctx.reconfirm.map((u, i) => (
                        <li key={i}>{u}</li>
                      ))}
                    </ul>
                  </>
                )}
              </Card>
            )}
            {ctx.provenance && (!copyOnly || canDecide) && (
              <Card title={followUp ? "Supporting relationship facts" : content ? "Evidence the post relies on" : "Source context"}>
                <Provenance items={ctx.provenance} />
                {ctx.facts && (
                  <ul className="mt-2 space-y-1 text-xs">
                    {ctx.facts.map((f, i) => (
                      <li key={i}>
                        {f.label}: <span className="font-mono">{f.value}</span> <OriginBadge kind={f.status} detail={f.source} />
                      </li>
                    ))}
                  </ul>
                )}
                {ctx.intent && <p className="muted mt-2 text-xs">Intent: {ctx.intent}</p>}
              </Card>
            )}
            <Card title="Execution receipts">
              {receipts.length === 0 ? (
                <Empty>Not executed.</Empty>
              ) : (
                <ul className="space-y-1 text-sm">
                  {receipts.map((r) => (
                    <li key={String(r["id"])}>
                      attempt {String(r["attempt"])} · {r["ok"] ? "ok" : "failed"} · {String(r["executedBy"])} · {fmt(r["executedAt"])}
                      {r["error"] ? ` · ${String(r["error"])}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="Audit trail">
              <ul className="space-y-1 text-xs">
                {audit.map((a) => (
                  <li key={String(a["id"])}>
                    <span className="font-mono">{fmt(a["createdAt"])}</span> {String(a["actor"])} · {String(a["action"])}
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
