import { DESTINATIONS, DESTINATION_SPECS, destinationOfNetwork, preferredProvider, native } from "@aaf/integrations";
import { nativePublishingEnabled } from "@aaf/jobs";
import { withApp } from "@/lib/runtime";
import { runtimeEnv } from "@/lib/services";
import { brandContext, type BrandProfile } from "@/lib/brands";
import { saveBrandAction, assignChannelBrandAction } from "@/lib/brand-actions";
import { Badge, Card, Empty, PageTitle, fmt } from "@/components/ui";
import { Icon, IconTile } from "@/components/icons";

export const dynamic = "force-dynamic";

const PROOF: Record<string, { label: string; tone: "good" | "info" | "neutral" }> = {
  live: { label: "live-proven", tone: "good" },
  tested: { label: "tested, not live", tone: "info" },
  none: { label: "not built", tone: "neutral" },
};
const CONNECT: { p: native.OAuthPlatform; label: string; covers: string }[] = [
  { p: "meta", label: "Facebook + Instagram", covers: "a Facebook Page and its linked Instagram professional account" },
  { p: "linkedin", label: "LinkedIn", covers: "a LinkedIn member profile" },
  { p: "youtube", label: "YouTube", covers: "a YouTube channel" },
  { p: "threads", label: "Threads", covers: "a Threads profile" },
];
const destLabel = (network: string) => {
  const d = destinationOfNetwork(network);
  return d ? DESTINATION_SPECS[d].label : network;
};

export default async function Brands({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string; connected?: string }> }) {
  const sp = await searchParams;
  const env = runtimeEnv() as Record<string, string | undefined>;
  const nativeOn = nativePublishingEnabled(env);
  const d = await withApp(async (app) => {
    const bc = await brandContext(app);
    return {
      ...bc,
      channels: await app.store.listPublishingChannels(app.workspaceId),
      accounts: await app.store.listSocialAccounts(app.workspaceId),
      canManage: app.role === "owner" || app.role === "admin",
    };
  });
  const unassigned = d.channels.filter((c) => !c["brandId"]);
  const missingFor = (p: native.OAuthPlatform) => native.missingSettings(p, native.oauthApp(p, env));

  return (
    <>
      <PageTitle
        eyebrow="Content · identities"
        title="Brands & accounts"
        sub="One company OS, two publishing identities. Every script, video, approval and post belongs to one brand, and a post goes out only through its own brand's accounts."
      />
      {sp.error && (
        <p role="alert" className="mb-4 rounded-xl border border-[var(--bad)] bg-[var(--bad-soft)] px-4 py-3 text-sm c-bad">
          {decodeURIComponent(sp.error)}
        </p>
      )}
      {sp.saved && <p className="mb-4 text-sm">Brand saved.</p>}
      {sp.connected && <p className="mb-4 text-sm">Connected: {decodeURIComponent(sp.connected)}. Nothing was published.</p>}

      <div className="grid gap-5 xl:grid-cols-2">
        {d.brands.map((b) => {
          const p = (b["profile"] ?? {}) as BrandProfile;
          const id = String(b["id"]);
          const mine = d.channels.filter((c) => c["brandId"] === id);
          const current = id === d.brand["id"];
          return (
            <section key={id} className="card overflow-hidden" aria-label={String(b["name"])} data-brand={String(b["slug"])}>
              <div className="flex items-start justify-between gap-3 border-b border-[var(--line)] p-5">
                <div className="flex min-w-0 items-start gap-3">
                  <IconTile name={b["kind"] === "company" ? "brands" : "network"} size="lg" />
                  <div className="min-w-0">
                    <h2 className="text-[1.2rem] font-semibold tracking-tight">{String(b["name"])}</h2>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      <Badge tone={b["kind"] === "company" ? "accent" : "info"}>{b["kind"] === "company" ? "company brand" : "personal brand"}</Badge>
                      {b["isPrimary"] ? <Badge>primary</Badge> : null}
                      {current ? (
                        <Badge tone="good" dot>
                          selected
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </div>
                {p.colors ? (
                  <div className="flex shrink-0 gap-1" aria-label="Brand colours">
                    {Object.entries(p.colors).map(([k, v]) => (
                      <svg key={k} width="18" height="18" viewBox="0 0 18 18" role="img" aria-label={`${k} ${v}`}>
                        <circle cx="9" cy="9" r="8" fill={v} stroke="rgba(127,127,127,0.4)" />
                      </svg>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="space-y-4 p-5 text-sm">
                {p.description && <p className="text-[0.95rem]">{p.description}</p>}
                <dl className="kv">
                  <dt>Website</dt>
                  <dd>{p.website ?? "—"}</dd>
                  <dt>Tone</dt>
                  <dd>{p.tone || "—"}</dd>
                  <dt>Audience</dt>
                  <dd>{p.audience || "not set"}</dd>
                  <dt>Markets</dt>
                  <dd>
                    {(p.countries ?? []).join(", ") || "countries not set"} · {(p.languages ?? []).join(", ") || "languages not set"}
                  </dd>
                  <dt>Time zone</dt>
                  <dd>{p.timezone ?? "Europe/Athens"}</dd>
                </dl>
                {p.pillars?.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {p.pillars.map((x) => (
                      <span key={x} className="chip">
                        {x}
                      </span>
                    ))}
                  </div>
                ) : null}

                <div>
                  <h3 className="eyebrow mb-2">Accounts of this brand</h3>
                  {mine.length === 0 ? (
                    <p className="muted">No account assigned yet: nothing can be published for this brand.</p>
                  ) : (
                    <ul className="row-list">
                      {mine.map((c) => {
                        const acc = d.accounts.find((a) => a["channelId"] === c["id"]);
                        return (
                          <li key={String(c["id"])} className="flex flex-wrap items-center justify-between gap-2 py-2" data-account={String(c["network"])}>
                            <span className="min-w-0">
                              <span className="font-medium">{destLabel(String(c["network"]))}</span> <span className="muted">{String(c["name"])}</span>
                              <span className="faint block font-mono text-[0.68rem]">
                                via {String(c["provider"])}
                                {acc?.["expiresAt"] ? ` · token expires ${fmt(acc["expiresAt"])}` : ""}
                              </span>
                            </span>
                            <span className="flex flex-wrap gap-1">
                              {c["isCanonical"] ? <Badge tone="good">canonical</Badge> : <Badge tone="warn">other provider for this account</Badge>}
                              {c["disconnected"] ? <Badge tone="bad">disconnected</Badge> : null}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {d.canManage && (
                  <div>
                    <h3 className="eyebrow mb-2">Connect an account for {String(b["name"])}</h3>
                    <div className="flex flex-wrap gap-2">
                      {CONNECT.map((c) => {
                        const missing = missingFor(c.p);
                        const why = !nativeOn ? "native publishing is off (AAF_NATIVE_PUBLISHING, AAF_CREDENTIALS_KEY)" : missing.length ? `needs ${missing.join(", ")}` : "";
                        return why ? (
                          <span key={c.p} className="btn btn-sm" aria-disabled="true" title={why}>
                            <Icon name="link" size={14} />
                            {c.label}
                          </span>
                        ) : (
                          <a key={c.p} className="btn btn-sm" href={`/api/social/${c.p}/connect?brand=${id}`} title={`Connect ${c.covers}`}>
                            <Icon name="link" size={14} />
                            {c.label}
                          </a>
                        );
                      })}
                    </div>
                    {!nativeOn && <p className="faint mt-2 text-xs">Native connections are switched off on this server. Buffer channels can still be assigned below.</p>}
                  </div>
                )}

                {d.canManage && (
                  <details>
                    <summary className="btn btn-sm">Edit brand</summary>
                    <form action={saveBrandAction} className="mt-3 grid gap-3 sm:grid-cols-2">
                      <input type="hidden" name="brandId" value={id} />
                      <label className="block text-xs sm:col-span-2">
                        Name
                        <input name="name" className="field mt-1" defaultValue={String(b["name"])} maxLength={80} />
                      </label>
                      <label className="block text-xs sm:col-span-2">
                        Description
                        <textarea name="description" rows={2} className="field mt-1" defaultValue={p.description ?? ""} maxLength={400} />
                      </label>
                      <label className="block text-xs">
                        Website (https)
                        <input name="website" className="field mt-1" defaultValue={p.website ?? ""} />
                      </label>
                      <label className="block text-xs">
                        Time zone
                        <input name="timezone" className="field mt-1" defaultValue={p.timezone ?? "Europe/Athens"} />
                      </label>
                      <label className="block text-xs sm:col-span-2">
                        Tone of voice
                        <textarea name="tone" rows={2} className="field mt-1" defaultValue={p.tone ?? ""} maxLength={400} />
                      </label>
                      <label className="block text-xs sm:col-span-2">
                        Target audience
                        <input name="audience" className="field mt-1" defaultValue={p.audience ?? ""} maxLength={300} />
                      </label>
                      <label className="block text-xs">
                        Countries (comma separated)
                        <input name="countries" className="field mt-1" defaultValue={(p.countries ?? []).join(", ")} />
                      </label>
                      <label className="block text-xs">
                        Languages (comma separated)
                        <input name="languages" className="field mt-1" defaultValue={(p.languages ?? []).join(", ")} />
                      </label>
                      <label className="block text-xs sm:col-span-2">
                        Content pillars (comma separated)
                        <input name="pillars" className="field mt-1" defaultValue={(p.pillars ?? []).join(", ")} />
                      </label>
                      <fieldset className="sm:col-span-2">
                        <legend className="text-xs">Usual destinations (a preference; posts still choose explicitly)</legend>
                        <div className="mt-1 flex flex-wrap gap-3 text-sm">
                          {DESTINATIONS.map((x) => (
                            <label key={x} className="flex items-center gap-1.5">
                              <input type="checkbox" name="defaultDestinations" value={x} defaultChecked={p.defaultDestinations?.includes(x)} />
                              {DESTINATION_SPECS[x].label}
                            </label>
                          ))}
                        </div>
                      </fieldset>
                      <label className="block text-xs sm:col-span-2">
                        Approval context (shown to approvers of this brand)
                        <textarea name="approvalNotes" rows={2} className="field mt-1" defaultValue={p.approvalNotes ?? ""} maxLength={400} />
                      </label>
                      {(["ink", "paper", "accent"] as const).map((k) => (
                        <label key={k} className="block text-xs">
                          {k} colour
                          <input type="color" name={`color_${k}`} className="field mt-1 h-10" defaultValue={p.colors?.[k] ?? "#101820"} />
                        </label>
                      ))}
                      <div className="sm:col-span-2">
                        <button className="btn btn-primary" type="submit">
                          Save brand
                        </button>
                      </div>
                    </form>
                  </details>
                )}
              </div>
            </section>
          );
        })}
      </div>

      {unassigned.length > 0 && (
        <div className="mt-5">
          <Card title="Accounts without a brand" icon="link" sub="Assign each account to the brand it publishes for. Until then nothing can be scheduled to it.">
            <ul className="row-list text-sm">
              {unassigned.map((c) => (
                <li key={String(c["id"])} className="flex flex-wrap items-center justify-between gap-3 py-2.5" data-unassigned={String(c["network"])}>
                  <span>
                    <span className="font-medium">{destLabel(String(c["network"]))}</span> <span className="muted">{String(c["name"])}</span>{" "}
                    <span className="faint font-mono text-[0.68rem]">via {String(c["provider"])}</span>
                  </span>
                  {d.canManage && (
                    <form action={assignChannelBrandAction} className="flex items-center gap-2">
                      <input type="hidden" name="channelId" value={String(c["id"])} />
                      <input type="hidden" name="back" value="/brands" />
                      <label className="sr-only" htmlFor={`brand-${c["id"]}`}>
                        Brand for {String(c["name"])}
                      </label>
                      <select id={`brand-${c["id"]}`} name="brandId" className="field !min-h-9 !w-auto" defaultValue="">
                        <option value="">Choose a brand</option>
                        {d.brands.map((b) => (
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
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      <section className="card mt-5 p-5 md:p-6" aria-label="Publishing destinations">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <div className="flex items-center gap-3">
            <IconTile name="publishing" />
            <div>
              <h2 className="card-title">Seven publishing destinations</h2>
              <p className="card-sub">What each path can really do today. &quot;Live-proven&quot; means a real post went out through this exact code.</p>
            </div>
          </div>
          <span className="chip">native publishing {nativeOn ? "on" : "off"}</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Destination</th>
                <th>Formats</th>
                <th>Buffer</th>
                <th>Native</th>
                <th>Path</th>
                {d.brands.map((b) => (
                  <th key={String(b["id"])}>{String(b["name"])}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {DESTINATIONS.map((x) => {
                const s = DESTINATION_SPECS[x];
                const path = preferredProvider(x);
                return (
                  <tr key={x} data-destination={x}>
                    <td className="font-medium">{s.label}</td>
                    <td className="muted text-xs">
                      {Object.entries(s.formats)
                        .filter(([, v]) => v)
                        .map(([k]) => k.replace("_", " "))
                        .join(", ")}
                    </td>
                    <td>
                      <Badge tone={PROOF[s.providers.buffer]!.tone}>{PROOF[s.providers.buffer]!.label}</Badge>
                    </td>
                    <td>
                      <Badge tone={PROOF[s.providers.native]!.tone}>{PROOF[s.providers.native]!.label}</Badge>
                    </td>
                    <td className="text-xs">{path ?? "none"}</td>
                    {d.brands.map((b) => {
                      const n = d.channels.filter((c) => c["brandId"] === b["id"] && c["network"] === s.network && !c["disconnected"]).length;
                      return (
                        <td key={String(b["id"])} className="num text-xs">
                          {n ? `${n} account${n === 1 ? "" : "s"}` : <span className="faint">not connected</span>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <ul className="faint mt-3 space-y-1 text-xs">
          {DESTINATIONS.flatMap((x) => DESTINATION_SPECS[x].notes.map((n) => `${DESTINATION_SPECS[x].label}: ${n}`)).map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </section>
      {d.channels.length === 0 && (
        <div className="mt-5">
          <Empty>No social account is known yet. Read Buffer channels in Publishing, or connect a native account above.</Empty>
        </div>
      )}
    </>
  );
}
