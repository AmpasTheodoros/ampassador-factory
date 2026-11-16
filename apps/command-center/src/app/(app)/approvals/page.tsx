import Link from "next/link";
import { withApp } from "@/lib/runtime";
import { Icon } from "@/components/icons";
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

  const waiting = rows.filter((r) => r["status"] === "awaiting_approval").length;
  const mediaOf = (r: Record<string, unknown>) => {
    const pl = r["payload"] as { renderId?: string; media?: { renderId: string } } | null;
    return pl?.renderId ?? pl?.media?.renderId;
  };

  return (
    <>
      <PageTitle
        eyebrow={`Today · ${waiting} awaiting your decision`}
        title="Approvals"
        sub="Every outbound action waits here. Approval covers the exact payload shown, identified by its hash."
      />
      {error && (
        <p role="alert" className="mb-4 rounded-xl border border-[var(--bad)] bg-[var(--bad-soft)] px-4 py-3 text-sm c-bad">
          {error}
        </p>
      )}
      <div className="grid gap-5 lg:grid-cols-[21rem_minmax(0,1fr)]">
        <Card title="Queue" icon="queue" right={<span className="chip num">{rows.length}</span>}>
          {rows.length === 0 ? (
            <Empty>Nothing proposed yet. Triage a message in the Inbox.</Empty>
          ) : (
            <ul className="-mx-2 space-y-0.5">
              {rows.map((r) => {
                const m = mediaOf(r);
                return (
                  <li key={String(r["id"])}>
                    <Link
                      href={`/approvals?id=${r["id"]}`}
                      prefetch={false}
                      aria-current={r["id"] === id ? "true" : undefined}
                      className="row-link flex gap-3 px-2.5 py-2.5 text-sm"
                    >
                      {m ? (
                        <video
                          src={`/api/factory/media/${m}#t=1.2`}
                          preload="metadata"
                          muted
                          playsInline
                          aria-hidden
                          tabIndex={-1}
                          className="aspect-[9/16] w-10 shrink-0 rounded-md bg-black object-cover"
                        />
                      ) : null}
                      <span className="block min-w-0">
                        <span className="line-clamp-3 font-medium leading-snug">{String(r["summary"])}</span>
                        <span className="mt-1.5 flex flex-wrap items-center gap-1 text-xs">
                          <StatusBadge s={String(r["status"])} />
                          {(r["sourceContext"] as { isDemo?: boolean }).isDemo ? <DemoBadge /> : null}
                          <Badge>{String(r["riskTier"]).replaceAll("_", " ")}</Badge>
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        {!sel ? (
          <div className="stage min-h-[26rem] text-center">
            <div className="max-w-sm">
              <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-[var(--lime)] text-[var(--brand-ink)]">
                <svg
                  aria-hidden
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M9 12l2 2 4-4M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />
                </svg>
              </div>
              <p className="text-lg font-semibold text-[#f7f7f2]">
                Select a proposal to review the exact content, its source and its history.
              </p>
              <p className="mt-2 text-sm text-[#a7b3bd]">
                {waiting} awaiting your decision. Nothing leaves the system until you approve the exact payload.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            <section className="card overflow-hidden" aria-label="Proposed action">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--line)] px-5 py-4 md:px-6">
                <div className="min-w-0">
                  <div className="eyebrow">Proposed action · {String(sel["toolId"])}</div>
                  <h2 className="mt-1.5 text-[1.2rem] font-semibold leading-snug tracking-tight">{String(sel["summary"])}</h2>
                  <p className="faint mt-1.5 font-mono text-[0.7rem]">
                    Tool {String(sel["toolId"])} · requested by {String(sel["requestedBy"])} · expires {fmt(sel["expiresAt"])}
                  </p>
                </div>
                <StatusBadge s={status} />
              </div>
              <div className="grid lg:grid-cols-[minmax(0,1fr)_19.5rem]">
                <div className="p-5 md:p-6">
                  {ctx.delivery === "export_only_gmail_not_connected" && (
                    <p className="mb-4 rounded-xl bg-[var(--warn-soft)] px-4 py-3 text-sm c-warn">
                      Gmail is not connected. Approving exports the text; the system will NOT send it.
                    </p>
                  )}
                  {ctx.flags && ctx.flags.length > 0 && (
                    <ul className="mb-4 rounded-xl bg-[var(--warn-soft)] px-4 py-3 text-sm c-warn">
                      {ctx.flags.map((f, i) => (
                        <li key={i}>Warning: {f}</li>
                      ))}
                    </ul>
                  )}
                  <dl className="space-y-4 text-sm">
                    {video ? (
                      <div>
                        <dt className="eyebrow mb-1.5">Video (the exact file this approval covers)</dt>
                        <dd className="flex flex-col gap-4">
                          <div className="stage w-full">
                            <video
                              src={`/api/factory/media/${payload?.renderId}`}
                              controls
                              preload="metadata"
                              playsInline
                              className={`w-full max-w-[280px] ${aspectClass(payload?.width, payload?.height)} rounded-[14px] bg-black`}
                            />
                          </div>
                          <div className="kv w-full">
                            <span className="faint">Title</span>
                            <span>{payload?.title}</span>
                            <span className="faint">Format</span>
                            <span className="num">
                              {((payload?.durationMs ?? 0) / 1000).toFixed(1)}s · {payload?.width}x{payload?.height}
                            </span>
                            <span className="faint">File sha-256</span>
                            <span className="break-all font-mono text-[0.72rem]">{payload?.sha256}</span>
                          </div>
                          <p className="muted text-[0.82rem]">
                            Approving releases this file for publishing. It publishes nothing; a revised video needs its own approval.
                          </p>
                        </dd>
                      </div>
                    ) : publication ? (
                      <>
                        <div>
                          <dt className="eyebrow mb-1.5">Channel</dt>
                          <dd>
                            {PLATFORMS[payload?.network ?? ""]?.label ?? payload?.network}: {payload?.channelName}{" "}
                            {payload?.provider === "mock" ? (
                              <Badge tone="demo">MOCK PROVIDER</Badge>
                            ) : (
                              <Badge>via {payload?.provider}</Badge>
                            )}
                          </dd>
                        </div>
                        {payload?.media ? (
                          <div>
                            <dt className="eyebrow mb-1.5">Video (exact approved file)</dt>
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
                          <dt className="eyebrow mb-1.5">Publishes at</dt>
                          <dd>
                            {payload?.dueAt
                              ? `${formatInZone(payload.dueAt, payload.timezone ?? "Europe/Athens")} (${payload.timezone}) · ${payload.dueAt} UTC`
                              : "-"}
                          </dd>
                        </div>
                      </>
                    ) : copyOnly ? (
                      <div>
                        <dt className="eyebrow mb-1.5">For</dt>
                        <dd>
                          {content
                            ? `${payload?.channel} (${payload?.format === "video_caption" ? "caption for an existing recording" : "text post"})`
                            : payload?.personName}
                        </dd>
                      </div>
                    ) : (
                      <>
                        <div>
                          <dt className="eyebrow mb-1.5">To</dt>
                          <dd>{payload?.to}</dd>
                        </div>
                        <div>
                          <dt className="eyebrow mb-1.5">Subject</dt>
                          <dd>{payload?.subject}</dd>
                        </div>
                      </>
                    )}
                    <div hidden={video}>
                      <dt className="eyebrow mb-1.5">
                        Body{" "}
                        <OriginBadge
                          kind={ctx.draftSource === "llm" || ctx.draftSource === "llm_edited" ? "ai" : "template"}
                          detail={
                            [ctx.draftModel, ctx.draftSource === "llm_edited" ? "edited by you" : null].filter(Boolean).join(" · ") ||
                            undefined
                          }
                        />
                      </dt>
                      <dd>
                        <pre className="whitespace-pre-wrap rounded-xl border border-[var(--line)] bg-[var(--panel-2)] p-4 font-sans text-[0.92rem] leading-relaxed">
                          {bodyText}
                        </pre>
                        {copyOnly && canDecide && (
                          <div className="mt-2">
                            <CopyButton text={bodyText ?? ""} />
                          </div>
                        )}
                      </dd>
                    </div>
                  </dl>
                </div>
                <aside
                  className="space-y-4 border-t border-[var(--line)] bg-[var(--panel-2)] p-5 md:p-6 lg:border-l lg:border-t-0"
                  aria-label="Decision"
                >
                  <div>
                    <h3 className="eyebrow mb-1.5">Payload hash (sha-256)</h3>
                    <p className="break-all font-mono text-[0.72rem] leading-relaxed">{String(sel["payloadHash"])}</p>
                  </div>
                  {status === "awaiting_approval" && !canDecide && (
                    <p className="text-sm muted">Only an owner or admin can decide approvals.</p>
                  )}
                  {status === "awaiting_approval" && canDecide && copyOnly && (
                    <form action={editFollowUpAction} className="space-y-3">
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
                    <form action={decideApproval} className="space-y-3">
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
                            {payload?.dueAt ? formatInZone(payload.dueAt, payload.timezone ?? "Europe/Athens") : "-"}. The provider will
                            publish it publicly at that time unless it is removed there first.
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
                      <div className="grid gap-2">
                        <button name="decision" value="approve" className="btn btn-primary w-full" type="submit">
                          <Icon name="check" size={16} />
                          {publication ? "Approve and schedule" : video ? "Approve final video" : "Approve"}
                          {ctx.delivery === "export_only_gmail_not_connected" ? " and export" : ""}
                          {copyOnly ? " for copying" : ""}
                        </button>
                        <button name="decision" value="reject" className="btn btn-danger w-full" type="submit">
                          <Icon name="x" size={15} />
                          Reject
                        </button>
                      </div>
                    </form>
                  )}
                  {status === "unknown_outcome" && (
                    <div className="space-y-2 rounded-md border border-[var(--bad)] p-3 text-sm" role="alert">
                      <p>
                        <b>Outcome unknown.</b> The send was attempted but the result was not confirmed (timeout or lost worker). It will{" "}
                        <b>not</b> be retried automatically, because it may already have gone out. Check the real system (for example the
                        Sent folder), then record what you found.
                      </p>
                      {canDecide ? (
                        <form action={reconcileApproval} className="space-y-2">
                          <input type="hidden" name="id" value={String(sel["id"])} />
                          <label className="block text-xs" htmlFor="rnote">
                            How did you check? (required)
                          </label>
                          <input id="rnote" name="note" required className="field" />
                          <div className="flex flex-wrap gap-2">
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
                    <form action={replayApproval}>
                      <input type="hidden" name="id" value={String(sel["id"])} />
                      <button className="btn" type="submit">
                        Replay (operator)
                      </button>
                    </form>
                  )}
                  {status === "succeeded" && result?.delivered === false && copyOnly && (
                    <p className="text-sm">
                      Approved for copying. Nothing was sent or published: copy the text and use it yourself. A task was created to record
                      it.
                    </p>
                  )}
                  {status === "succeeded" && result?.delivered === false && !copyOnly && (
                    <p className="text-sm">
                      Exported, not delivered.{" "}
                      <a className="btn" href={`/api/approvals/${sel["id"]}/eml`}>
                        Download .eml
                      </a>{" "}
                      and send it yourself; a follow-up task was created.
                    </p>
                  )}
                </aside>
              </div>
            </section>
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
            <div className="grid gap-5 xl:grid-cols-2">
              <Card title="Execution receipts" icon="doc">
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
              <Card title="Audit trail" icon="approvals">
                <ul className="space-y-1 text-xs">
                  {audit.map((a) => (
                    <li key={String(a["id"])}>
                      <span className="font-mono">{fmt(a["createdAt"])}</span> {String(a["actor"])} · {String(a["action"])}
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
