import Link from "next/link";
import { approvedPosts, DEFAULT_TIMEZONE } from "@aaf/jobs";
import { approvedVideos, listAssets } from "@aaf/factory";
import { PLATFORMS, formatInZone, textLength, DESTINATIONS, DESTINATION_SPECS, platformVariant } from "@aaf/integrations";
import { withApp } from "@/lib/runtime";
import { assignChannelBrandAction } from "@/lib/brand-actions";
import { aspectClass, Badge, Card, Empty, PageTitle, StatusBadge } from "@/components/ui";
import {
  discoverChannelsAction,
  requestSchedulingAction,
  requestVideoSchedulingAction,
  revokeAssetAction,
  setChannelPremiumAction,
  syncPublicationsAction,
} from "@/lib/actions";

export const dynamic = "force-dynamic";

const LIVE = ["awaiting_approval", "scheduling", "scheduled", "sent", "unknown_outcome"];
const dayKey = (iso: string, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const dayLabel = (iso: string, tz: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(new Date(iso));
/** default form value: tomorrow 09:30 in the zone */
function defaultLocal(tz: string) {
  const d = new Date(Date.now() + 24 * 3600_000);
  return `${dayKey(d.toISOString(), tz)}T09:30`;
}

export default async function Publishing({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; discovered?: string; synced?: string; updated?: string }>;
}) {
  const sp = await searchParams;
  const tz = DEFAULT_TIMEZONE;
  const data = await withApp(async (app) => ({
    role: app.role,
    provider: app.publisher?.provider,
    channels: await app.store.listPublishingChannels(app.workspaceId),
    brands: await app.store.listBrands(app.workspaceId),
    posts: await approvedPosts(app.store, app.workspaceId),
    pubs: await app.store.listPublications(app.workspaceId),
    videos: await approvedVideos(app.store, app.workspaceId),
    assets: await listAssets(app.store.db, app.workspaceId),
  }));
  const canManage = data.role === "owner" || data.role === "admin";
  const brandName = (id: unknown) => String(data.brands.find((b) => b["id"] === id)?.["name"] ?? "no brand");
  const activeChannels = data.channels.filter((c) => c["provider"] === data.provider && c["isCanonical"] && !c["disconnected"]);
  const videoChannels = activeChannels.filter((c) => PLATFORMS[String(c["network"])]?.video);
  const assetFor = (pubId: string) =>
    data.assets.find((a) => a["publicationId"] === pubId && a["status"] === "active") ??
    data.assets.find((a) => a["publicationId"] === pubId);
  const canManage0 = data.role === "owner" || data.role === "admin";
  const liveKeys = new Set(
    data.pubs.filter((p) => LIVE.includes(String(p["status"]))).map((p) => `${p["sourceApprovalId"]}:${p["channelId"]}`),
  );
  const schedulable = data.posts.filter((p) => p.format === "text" && p.network && PLATFORMS[p.network]?.phase1);

  const days = new Map<string, typeof data.pubs>();
  for (const p of data.pubs) {
    const k = dayKey(String(p["dueAt"]), tz);
    days.set(k, [...(days.get(k) ?? []), p]);
  }

  return (
    <>
      <PageTitle
        eyebrow="Content · distribution"
        title="Publishing"
        sub="Schedule approved posts through your connected publishing provider. Every post needs its own double-confirmed approval; nothing is published from here directly."
      />
      {sp.error && (
        <p role="alert" className="mb-3 text-sm c-bad">
          {decodeURIComponent(sp.error)}
        </p>
      )}
      {sp.discovered && <p className="mb-3 text-sm">Channels refreshed from the provider.</p>}
      {sp.synced !== undefined && (
        <p className="mb-3 text-sm">
          Status read from the provider: {sp.synced} checked{sp.updated ? `, ${sp.updated} changed` : ""}.
        </p>
      )}

      {(() => {
        const live = data.pubs.filter((p) => ["awaiting_approval", "scheduling", "scheduled"].includes(String(p["status"]))).length;
        const sent = data.pubs.filter((p) => p["status"] === "sent").length;
        const steps = [
          {
            label: "Provider",
            value: data.provider ? (data.provider === "mock" ? "Mock" : "Buffer") : "None",
            hint: data.provider ? "bound to this workspace" : "set by the owner on the server",
            done: !!data.provider,
          },
          { label: "Channels", value: String(activeChannels.length), hint: "active channels", done: activeChannels.length > 0 },
          {
            label: "Approved",
            value: String(data.posts.length + data.videos.length),
            hint: `${data.videos.length} video · ${data.posts.length} post`,
            done: data.posts.length + data.videos.length > 0,
          },
          { label: "Scheduled", value: String(live), hint: "awaiting or at the provider", done: live > 0 },
          { label: "Published", value: String(sent), hint: "reported by the provider", done: sent > 0 },
        ];
        const next = steps.findIndex((x) => !x.done);
        return (
          <ol className="pipeline mb-5" aria-label="Publishing steps">
            {steps.map((x, i) => (
              <li key={x.label} data-attention={i === next ? "true" : undefined} className="relative bg-[var(--panel)] px-4 pb-4 pt-3.5">
                <div className="eyebrow flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className={`dot ${x.done ? "text-[var(--good)]" : i === next ? "text-[var(--accent-text)]" : "text-[var(--line-strong)]"}`}
                  />
                  {i + 1} · {x.label}
                </div>
                <div className={`num mt-2 text-[1.45rem] font-semibold leading-none tracking-tight ${x.done ? "" : "faint"}`}>
                  {x.value}
                </div>
                <div className="muted mt-1.5 text-xs">{x.hint}</div>
              </li>
            ))}
          </ol>
        );
      })()}

      <div className="grid gap-5 lg:grid-cols-[22rem_1fr]">
        <div className="space-y-4">
          <Card
            title="Channels"
            right={
              data.provider ? (
                <Badge tone={data.provider === "mock" ? "demo" : "good"}>{data.provider === "mock" ? "MOCK PROVIDER" : "Buffer"}</Badge>
              ) : (
                <StatusBadge s="not_connected" />
              )
            }
          >
            {!data.provider ? (
              <Empty>
                No publishing provider is bound to this workspace. The owner sets BUFFER_API_KEY and AAF_PUBLISHING_WORKSPACE_ID on the
                server (docs/content-revenue-engine.md).
              </Empty>
            ) : (
              <>
                {data.channels.length === 0 ? (
                  <Empty>No channels yet. Read them from the provider.</Empty>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {data.channels.map((c) => (
                      <li key={String(c["id"])} className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{String(c["name"])}</span>
                        <Badge>{PLATFORMS[String(c["network"])]?.label ?? String(c["network"])}</Badge>
                        {c["isCanonical"] ? (
                          <Badge tone="good">canonical</Badge>
                        ) : (
                          <Badge tone="warn">other provider for this account</Badge>
                        )}
                        {c["disconnected"] ? <Badge tone="bad">disconnected</Badge> : null}
                        {c["brandId"] ? <Badge tone="accent">{brandName(c["brandId"])}</Badge> : <Badge tone="warn">no brand</Badge>}
                        {canManage && (
                          <form action={assignChannelBrandAction} className="flex items-center gap-1.5">
                            <input type="hidden" name="channelId" value={String(c["id"])} />
                            <input type="hidden" name="back" value="/publishing" />
                            <label className="sr-only" htmlFor={`cb-${c["id"]}`}>
                              Brand for {String(c["name"])}
                            </label>
                            <select id={`cb-${c["id"]}`} name="brandId" className="field !min-h-8 !w-auto !py-1 text-xs" defaultValue={String(c["brandId"] ?? "")}>
                              <option value="">No brand</option>
                              {data.brands.map((b) => (
                                <option key={String(b["id"])} value={String(b["id"])}>
                                  {String(b["name"])}
                                </option>
                              ))}
                            </select>
                            <button className="btn btn-sm" type="submit">
                              Assign
                            </button>
                          </form>
                        )}
                        {c["network"] === "twitter" && canManage && (
                          <form action={setChannelPremiumAction} className="inline">
                            <input type="hidden" name="channelId" value={String(c["id"])} />
                            <input type="hidden" name="premium" value={c["premium"] ? "0" : "1"} />
                            <button className="text-xs underline" type="submit">
                              {c["premium"] ? "X Premium (25,000 chars) - unset" : "Standard X (280 chars) - mark Premium"}
                            </button>
                          </form>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {canManage && (
                  <form action={discoverChannelsAction} className="mt-3">
                    <button className="btn" type="submit">
                      Read channels from the provider
                    </button>
                  </form>
                )}
              </>
            )}
          </Card>

          <Card title="Schedule an approved post">
            {!data.provider ? (
              <Empty>Connect a provider first.</Empty>
            ) : schedulable.length === 0 ? (
              <Empty>
                No approved text post for a supported network yet. Approve a content proposal in{" "}
                <Link prefetch={false} href="/approvals" className="underline">
                  Approvals
                </Link>{" "}
                first.
              </Empty>
            ) : activeChannels.length === 0 ? (
              <Empty>No canonical, connected channel. Read channels from the provider.</Empty>
            ) : (
              <form action={requestSchedulingAction} className="space-y-3 text-sm">
                <label className="block text-xs" htmlFor="sourceApprovalId">
                  Approved post
                </label>
                <select id="sourceApprovalId" name="sourceApprovalId" className="field" required>
                  {schedulable.map((p) => (
                    <option key={p.approvalId} value={p.approvalId}>
                      {`${PLATFORMS[p.network!]?.label}: ${p.text.slice(0, 70)}${p.text.length > 70 ? "..." : ""} (${textLength(p.text)} chars)`}
                    </option>
                  ))}
                </select>
                <label className="block text-xs" htmlFor="channelId">
                  Channel
                </label>
                <select id="channelId" name="channelId" className="field" required>
                  {activeChannels.map((c) => (
                    <option key={String(c["id"])} value={String(c["id"])}>
                      {`${PLATFORMS[String(c["network"])]?.label ?? c["network"]}: ${c["name"]} · ${brandName(c["brandId"])}`}
                    </option>
                  ))}
                </select>
                <label className="block text-xs" htmlFor="localTime">
                  Publish at ({tz})
                </label>
                <input id="localTime" name="localTime" type="datetime-local" className="field" defaultValue={defaultLocal(tz)} required />
                <input type="hidden" name="timezone" value={tz} />
                <p className="muted text-xs">
                  Time is your choice: no audience-activity data is connected yet, so no &quot;best time&quot; is claimed. The post, channel
                  and time are checked against the platform rules, then wait in Approvals for an explicit second confirmation.
                </p>
                <button className="btn btn-primary" type="submit">
                  Request scheduling
                </button>
              </form>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          <Card title="Approved videos">
            {data.videos.filter((v) => v.current).length === 0 ? (
              <Empty>
                No approved video yet. Make one in the{" "}
                <Link prefetch={false} className="underline" href="/factory/production">
                  Content Factory
                </Link>
                .
              </Empty>
            ) : (
              <ul className="space-y-3">
                {data.videos
                  .filter((v) => v.current)
                  .map((v) => (
                    <li
                      key={v.approvalId}
                      className="flex flex-wrap gap-3 rounded-md border border-[var(--line)] p-2 text-sm"
                      data-approved-video={v.renderId}
                    >
                      <video
                        src={`/api/factory/media/${v.renderId}`}
                        controls
                        preload="metadata"
                        playsInline
                        className={`w-[120px] ${aspectClass(v.width, v.height)} rounded-md bg-black`}
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="font-medium">{v.title}</div>
                        <details className="text-xs" data-platform-previews>
                          <summary className="faint">Platform previews</summary>
                          <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                            {DESTINATIONS.map((dx) => {
                              const spec = DESTINATION_SPECS[dx];
                              const vr = platformVariant(dx, { text: v.title, title: v.title, format: "short_video" });
                              return (
                                <li key={dx} className="tile p-2.5" data-preview={dx}>
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-medium">{spec.label}</span>
                                    <span className="faint num font-mono text-[0.65rem]">
                                      {vr.text.length}/{spec.textLimit}
                                    </span>
                                  </div>
                                  {vr.title ? <p className="mt-1 font-medium">{vr.title}</p> : null}
                                  <p className="muted mt-1 line-clamp-3 whitespace-pre-wrap">{vr.text}</p>
                                  {vr.problems.length ? <p className="c-warn mt-1">{vr.problems.join("; ")}</p> : <p className="c-good mt-1">fits</p>}
                                </li>
                              );
                            })}
                          </ul>
                        </details>
                        <div className="muted text-xs">
                          {(v.durationMs / 1000).toFixed(1)}s · {v.width}x{v.height} · approved file {v.sha256.slice(0, 12)}
                        </div>
                        {!data.provider ? (
                          <p className="muted text-xs">Connect a publishing provider to schedule it.</p>
                        ) : videoChannels.length === 0 ? (
                          <p className="muted text-xs">No connected channel takes video (X, Instagram Reels, TikTok).</p>
                        ) : (
                          <form action={requestVideoSchedulingAction} className="space-y-1">
                            <input type="hidden" name="videoApprovalId" value={v.approvalId} />
                            <input type="hidden" name="timezone" value={tz} />
                            <label className="block text-xs" htmlFor={`vch-${v.renderId}`}>
                              Channel
                            </label>
                            <select id={`vch-${v.renderId}`} name="channelId" className="field" required>
                              {videoChannels.map((c) => (
                                <option
                                  key={String(c["id"])}
                                  value={String(c["id"])}
                                >{`${PLATFORMS[String(c["network"])]?.label ?? c["network"]}: ${c["name"]} · ${brandName(c["brandId"])}`}</option>
                              ))}
                            </select>
                            <label className="block text-xs" htmlFor={`vcap-${v.renderId}`}>
                              Caption
                            </label>
                            <textarea id={`vcap-${v.renderId}`} name="caption" rows={3} className="field" maxLength={2200} required />
                            <label className="block text-xs" htmlFor={`vtime-${v.renderId}`}>
                              Publish at ({tz})
                            </label>
                            <input
                              id={`vtime-${v.renderId}`}
                              name="localTime"
                              type="datetime-local"
                              className="field"
                              defaultValue={defaultLocal(tz)}
                              required
                            />
                            <button className="btn btn-primary" type="submit">
                              Request video scheduling
                            </button>
                            <p className="muted text-xs">
                              Nothing is sent yet. After the second confirmation in Approvals, a separate public copy of exactly this file
                              is made for the provider to fetch (the original stays private), then the post is scheduled.
                            </p>
                          </form>
                        )}
                      </div>
                    </li>
                  ))}
              </ul>
            )}
            {data.videos.some((v) => !v.current) ? (
              <p className="muted mt-2 text-xs">
                {data.videos.filter((v) => !v.current).length} earlier approval(s) cover files that were since revised; they are not
                offered.
              </p>
            ) : null}
          </Card>
          <Card
            title={`Calendar (${tz})`}
            right={
              data.provider ? (
                <form action={syncPublicationsAction}>
                  <button className="btn" type="submit">
                    Sync status from provider
                  </button>
                </form>
              ) : undefined
            }
          >
            {data.pubs.length === 0 ? (
              <Empty>Nothing scheduled.</Empty>
            ) : (
              <div className="space-y-4">
                {[...days.entries()].map(([k, list]) => (
                  <section key={k} aria-label={dayLabel(String(list[0]!["dueAt"]), tz)}>
                    <h3 className="mb-1 text-sm font-semibold">{dayLabel(String(list[0]!["dueAt"]), tz)}</h3>
                    <ul className="space-y-2">
                      {list.map((p) => (
                        <li
                          key={String(p["id"])}
                          className="rounded-md border border-[var(--line)] p-2 text-sm"
                          data-publication={String(p["id"])}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs">{formatInZone(String(p["dueAt"]), tz)}</span>
                            <Badge>{PLATFORMS[String(p["network"])]?.label ?? String(p["network"])}</Badge>
                            <span className="muted text-xs">{String(p["channelName"])}</span>
                            <Badge tone="accent">{String(p["brandName"] ?? "no brand")}</Badge>
                            <StatusBadge s={String(p["status"])} />
                            {p["provider"] === "mock" ? <Badge tone="demo">mock</Badge> : null}
                            {p["mediaSha256"] ? <Badge>video {String(p["mediaSha256"]).slice(0, 12)}</Badge> : null}
                          </div>
                          {(() => {
                            const a = assetFor(String(p["id"]));
                            if (!a) return null;
                            return (
                              <div className="mt-1 text-xs" data-asset={String(a["id"])} data-asset-status={String(a["status"])}>
                                Provider media: <StatusBadge s={String(a["status"])} />{" "}
                                {a["status"] === "active" ? (
                                  <a className="break-all underline" href={String(a["publicUrl"])} data-asset-url>
                                    public copy
                                  </a>
                                ) : null}
                                <span className="muted">
                                  {" "}
                                  ·{" "}
                                  {a["retainUntil"]
                                    ? `kept until ${formatInZone(String(a["retainUntil"]), tz)}`
                                    : "kept until the outcome is known"}
                                  {a["reason"] ? ` · ${String(a["reason"])}` : ""}
                                </span>
                                {a["status"] === "active" && canManage0 ? (
                                  <form action={revokeAssetAction} className="inline">
                                    <input type="hidden" name="assetId" value={String(a["id"])} />
                                    <button
                                      className="ml-2 underline"
                                      type="submit"
                                      title="Deletes the public copy. The storage CDN may keep serving it for up to about a minute (measured on staging)."
                                    >
                                      revoke
                                    </button>
                                  </form>
                                ) : null}
                              </div>
                            );
                          })()}
                          <p className="mt-1 whitespace-pre-wrap">{String(p["text"])}</p>
                          <p className="muted mt-1 text-xs">
                            {p["providerPostId"] ? `Provider post ${String(p["providerPostId"])}` : "Not at the provider yet"}
                            {p["providerStatus"] ? ` · provider status "${String(p["providerStatus"])}"` : ""}
                            {p["lastSyncedAt"] ? ` · read ${formatInZone(String(p["lastSyncedAt"]), tz)}` : ""}
                            {p["publishApprovalId"] ? (
                              <>
                                {" · "}
                                <Link prefetch={false} className="underline" href={`/approvals?id=${p["publishApprovalId"]}`}>
                                  approval
                                </Link>
                              </>
                            ) : null}
                          </p>
                          {p["providerError"] ? <p className="mt-1 text-xs c-bad">{String(p["providerError"])}</p> : null}
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
                <p className="muted text-xs">
                  Live publications of the same post on the same channel: {liveKeys.size}. A post can be live once per channel.
                </p>
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
