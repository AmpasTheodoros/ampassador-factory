import Link from "next/link";
import { generateBrief, type BriefItem } from "@aaf/brain";
import { FactoryStore, ResearchStore, approvedVideos } from "@aaf/factory";
import { withApp } from "@/lib/runtime";
import { completeTask, loadDemoData } from "@/lib/actions";
import { Badge, DemoBadge, Empty, Meter, Provenance, aspectClass, fmt } from "@/components/ui";

const n = (v: unknown) => Number(v ?? 0);
const DAY = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
const WHEN = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const plural = (k: number, one: string, many = one + "s") => `${k} ${k === 1 ? one : many}`;

/** The approval id behind a brief item, from its next-action link (the brief carries no other reference). */
const approvalIdOf = (it?: BriefItem | null) =>
  it?.nextAction.href.startsWith("/approvals?id=") ? new URL(it.nextAction.href, "http://x").searchParams.get("id") : null;

function Section({
  title,
  count,
  right,
  children,
  id,
}: {
  title: string;
  count?: number;
  right?: React.ReactNode;
  children: React.ReactNode;
  id?: string;
}) {
  return (
    <section className="card p-5 md:p-6" id={id} aria-label={title}>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="card-title flex items-center gap-2">
          {title}
          {count !== undefined && <span className="chip num">{count}</span>}
        </h2>
        {right}
      </div>
      {children}
    </section>
  );
}

export default async function Overview() {
  const d = await withApp(async (app) => {
    const f = new FactoryStore(app.store.db);
    const [brief, tasks, conns, awaiting, scripts, projects, configs, approved, pubs, ws, spend] = await Promise.all([
      generateBrief(app.deps, app.workspaceId),
      app.store.listTasks(app.workspaceId, "open"),
      app.store.listConnections(app.workspaceId),
      app.store.listApprovals(app.workspaceId, "awaiting_approval"),
      f.listScripts(app.workspaceId),
      f.listProjects(app.workspaceId),
      new ResearchStore(app.store.db).listConfigs(app.workspaceId),
      approvedVideos(app.store, app.workspaceId),
      app.store.listPublications(app.workspaceId),
      app.store.getWorkspace(app.workspaceId),
      app.store.monthSpendEur(app.workspaceId),
    ]);
    return { brief, tasks, conns, awaiting, scripts, projects, configs, approved, pubs, ws, spend };
  });
  const { brief, tasks, conns } = d;
  const connected = conns.filter((c) => c["status"] === "connected").length;

  // the video behind the critical decision, when it is one: shown so the decision is recognisable at a glance
  const critId = approvalIdOf(brief.critical);
  const critApproval = critId ? d.awaiting.find((a) => a["id"] === critId) : undefined;
  const critMedia = critApproval?.["payload"] as { renderId?: string; width?: number; height?: number; durationMs?: number } | undefined;

  // the content pipeline, every number counted from records in this workspace
  const drafts = d.scripts.filter((s) => s["status"] === "draft").length;
  const locked = d.scripts.filter((s) => s["status"] === "locked").length;
  const inProduction = d.projects.filter((p) => !["approved"].includes(String(p["status"]))).length;
  const rendering = d.projects.filter((p) => ["queued", "running"].includes(String(p["renderStatus"]))).length;
  const videoApprovals = d.awaiting.filter((a) => (a["payload"] as { renderId?: string } | null)?.renderId).length;
  const scheduled = d.pubs.filter((p) => ["awaiting_approval", "scheduling", "scheduled"].includes(String(p["status"])));
  const sent = d.pubs.filter((p) => p["status"] === "sent").length;
  const stages: { href: string; label: string; value: number; hint: string; attention?: boolean }[] = [
    { href: "/factory/research", label: "Research", value: d.configs.length, hint: plural(d.configs.length, "topic set") },
    { href: "/factory/scripts", label: "Scripts", value: d.scripts.length, hint: `${drafts} draft · ${locked} locked` },
    {
      href: "/factory/production",
      label: "Production",
      value: inProduction,
      hint: rendering ? `${rendering} rendering now` : "videos in work",
    },
    { href: "/approvals", label: "Approval", value: videoApprovals, hint: "videos await you", attention: videoApprovals > 0 },
    { href: "/publishing", label: "Ready", value: d.approved.length, hint: "approved, not scheduled" },
    { href: "/factory/calendar", label: "Scheduled", value: scheduled.length, hint: `${sent} published` },
  ];
  const upcoming = scheduled.filter((p) => new Date(String(p["dueAt"])).getTime() >= Date.now() - 3600_000).slice(0, 4);
  const budget = n(d.ws?.["monthlyBudgetEur"]);
  const mediaOf = (it: BriefItem) => {
    const id = approvalIdOf(it);
    const pl = id
      ? (d.awaiting.find((a) => a["id"] === id)?.["payload"] as { renderId?: string; durationMs?: number } | undefined)
      : undefined;
    return pl?.renderId ? { renderId: pl.renderId, durationMs: pl.durationMs } : undefined;
  };
  const decisions = brief.important.length + (brief.critical ? 1 : 0);

  return (
    <div className="enter">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="eyebrow mb-2">Today · {DAY.format(new Date(brief.generatedAt))}</div>
          <h1 className="display">Today</h1>
          <p className="muted mt-2 text-[0.95rem]">
            {decisions ? `${plural(decisions, "decision")} waiting on you` : "No decisions waiting"}
            {" · "}
            {brief.blockers.length ? <span className="c-bad">{plural(brief.blockers.length, "blocker")}</span> : "no blockers"}
            {" · "}
            {plural(tasks.length, "open task")}
          </p>
        </div>
        <p className="faint font-mono text-[0.7rem]">Brief {fmt(brief.generatedAt)} · this workspace&apos;s records only</p>
      </header>

      {/* 1. the one thing to do now, on the brand's ink surface */}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="surface-ink grid-texture relative overflow-hidden p-6 md:p-8" aria-label="Critical action">
          {brief.critical ? (
            <div className="flex flex-col gap-7 md:flex-row md:items-stretch">
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="eyebrow !text-[var(--lime)]">Critical action</span>
                  <span className="eyebrow">
                    · {brief.critical.kind} · score {brief.critical.score}
                  </span>
                  {brief.critical.isDemo && <DemoBadge />}
                </div>
                <h2 className="mt-4 max-w-3xl text-[1.4rem] font-semibold leading-[1.2] tracking-[-0.022em] md:text-[1.6rem]">
                  <TitleSplit title={brief.critical.title} />
                </h2>
                <ul className="mt-4 space-y-1.5 text-sm">
                  {brief.critical.why.map((w, i) => (
                    <li key={i} className="muted flex gap-2.5">
                      <span aria-hidden className="mt-[0.55rem] h-1 w-1 shrink-0 rounded-full bg-[var(--lime)]" />
                      <span>{w}</span>
                    </li>
                  ))}
                </ul>
                {brief.critical.stale && <p className="c-warn mt-2 text-xs">Stale: {brief.critical.stale}</p>}
                <div className="mt-auto flex flex-wrap items-center gap-4 pt-7">
                  <Link prefetch={false} href={brief.critical.nextAction.href} className="btn btn-primary !min-h-11 !px-5 text-[0.9rem]">
                    {brief.critical.nextAction.label}
                    <svg
                      aria-hidden
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M5 12h14M13 6l6 6-6 6" />
                    </svg>
                  </Link>
                  <details className="text-xs">
                    <summary className="faint">Provenance</summary>
                    <div className="mt-2">
                      <Provenance items={brief.critical.provenance} />
                    </div>
                  </details>
                </div>
              </div>
              {critMedia?.renderId && (
                <div className="shrink-0 self-center md:self-stretch">
                  <video
                    src={`/api/factory/media/${critMedia.renderId}#t=1.2`}
                    preload="metadata"
                    muted
                    playsInline
                    aria-label="First frames of the video awaiting this decision"
                    className={`w-[148px] ${aspectClass(critMedia.width, critMedia.height)} rounded-xl bg-black object-cover ring-1 ring-white/10`}
                  />
                  {critMedia.durationMs ? <p className="eyebrow mt-2 text-center">{(critMedia.durationMs / 1000).toFixed(1)} s</p> : null}
                </div>
              )}
            </div>
          ) : (
            <div className="max-w-xl">
              <span className="eyebrow !text-[var(--lime)]">Critical action</span>
              <p className="mt-4 text-[1.35rem] font-semibold leading-snug tracking-tight">{brief.emptyReason}</p>
              <form action={loadDemoData} className="mt-6">
                <button className="btn" type="submit">
                  Load clearly labelled DEMO data
                </button>
              </form>
            </div>
          )}
        </section>

        {/* 2. the state of the day in five numbers */}
        <section className="card p-5" aria-label="At a glance">
          <h2 className="eyebrow mb-3">At a glance</h2>
          <dl className="row-list">
            {(
              [
                ["Important", brief.important.length, "needs you this week", brief.important.length ? "accent" : undefined],
                ["Blockers", brief.blockers.length, "stopping work", brief.blockers.length ? "bad" : undefined],
                ["Waiting on", brief.waiting.length, "follow-ups out", undefined],
                ["Open tasks", tasks.length, "assigned here", undefined],
                ["Connectors", `${connected}/${conns.length}`, "connected", connected < conns.length ? "warn" : "good"],
              ] as const
            ).map(([label, value, hint, tone]) => (
              <div key={label} className="flex items-baseline justify-between gap-3 py-2.5">
                <dt>
                  <span className="text-sm font-medium">{label}</span>
                  <span className="faint block text-xs">{hint}</span>
                </dt>
                <dd
                  className={`num text-[1.35rem] font-semibold tracking-tight ${tone === "bad" ? "c-bad" : tone === "warn" ? "c-warn" : tone === "accent" ? "c-accent" : ""}`}
                >
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      </div>

      {/* 3. the content pipeline, left to right */}
      <section className="mt-5" aria-label="Content pipeline">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="eyebrow">Content pipeline</h2>
          <Link prefetch={false} href="/factory" className="faint text-xs hover:text-[var(--ink)]">
            Open Content Factory →
          </Link>
        </div>
        <div className="pipeline">
          {stages.map((s) => (
            <Link prefetch={false} key={s.label} href={s.href} data-attention={s.attention ? "true" : undefined}>
              <div className="eyebrow">{s.label}</div>
              <div className={`num mt-2 text-[1.75rem] font-semibold leading-none tracking-tight ${s.value === 0 ? "faint" : ""}`}>
                {s.value}
              </div>
              <div className="muted mt-2 text-xs">{s.hint}</div>
            </Link>
          ))}
        </div>
      </section>

      {/* 4. the work: decisions and tasks; beside it what is going out and what the brief cannot see */}
      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-5">
          {brief.blockers.length > 0 && (
            <Section title="Blockers" count={brief.blockers.length}>
              <ul className="row-list">
                {brief.blockers.map((b) => (
                  <li key={b.key} className="py-4 first:pt-0 last:pb-0">
                    <QueueRow it={b} tone="bad" />
                  </li>
                ))}
              </ul>
            </Section>
          )}
          <Section
            title="Decision queue"
            count={brief.important.length}
            right={
              <Link prefetch={false} href="/approvals" className="btn btn-sm btn-ghost">
                All approvals →
              </Link>
            }
          >
            {brief.important.length === 0 ? (
              <Empty>Nothing else needs a decision this week.</Empty>
            ) : (
              <ul className="row-list">
                {brief.important.map((i) => (
                  <li key={i.key} className="py-4 first:pt-0 last:pb-0">
                    <QueueRow it={i} media={mediaOf(i)} />
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <Section title="Open tasks" count={tasks.length} id="tasks">
            {tasks.length === 0 ? (
              <Empty>No open tasks.</Empty>
            ) : (
              <ul className="row-list">
                {tasks.map((t) => (
                  <li key={String(t["id"])} className="flex items-center justify-between gap-3 py-3 text-sm first:pt-0 last:pb-0">
                    <span className="min-w-0">
                      <span className="font-medium">{String(t["title"])}</span> {t["isDemo"] ? <DemoBadge /> : null}
                      <span className="faint mt-0.5 block font-mono text-[0.7rem]">due {fmt(t["dueAt"])}</span>
                    </span>
                    <form action={completeTask}>
                      <input type="hidden" name="id" value={String(t["id"])} />
                      <button className="btn btn-sm" type="submit">
                        Done
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>

        <div className="space-y-5">
          <Section
            title="Publishing"
            right={
              <Link prefetch={false} href="/factory/calendar" className="btn btn-sm btn-ghost">
                Calendar →
              </Link>
            }
          >
            {upcoming.length ? (
              <ul className="row-list text-sm">
                {upcoming.map((p) => (
                  <li key={String(p["id"])} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="font-mono text-[0.7rem] text-[var(--faint)]">{WHEN.format(new Date(String(p["dueAt"])))} UTC</div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{String(p["channelName"] ?? p["network"])}</span>
                      <Badge tone={p["status"] === "scheduled" ? "good" : "warn"} dot>
                        {String(p["status"]).replaceAll("_", " ")}
                      </Badge>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted text-sm">
                Nothing is scheduled.{" "}
                {d.approved.length ? (
                  <>
                    <Link prefetch={false} href="/publishing" className="text-[var(--ink)] underline">
                      {plural(d.approved.length, "approved video")}
                    </Link>{" "}
                    can be scheduled.
                  </>
                ) : (
                  "No approved video is waiting."
                )}
              </p>
            )}
            <p className="faint mt-4 border-t border-[var(--line)] pt-3 text-xs">{sent} published · each post needs its own approval</p>
          </Section>

          <Section title="This month">
            <div className="flex items-baseline justify-between">
              <span className="text-sm">AI spend</span>
              <span className="num text-sm font-semibold">
                €{d.spend.toFixed(2)}
                {budget ? <span className="faint font-normal"> of €{budget.toFixed(0)}</span> : null}
              </span>
            </div>
            {budget > 0 && (
              <div className="mt-2">
                <Meter
                  value={d.spend / budget}
                  label={`AI spend: ${Math.round((d.spend / budget) * 100)}% of the monthly budget`}
                  tone={d.spend / budget > 0.8 ? "warn" : "accent"}
                />
              </div>
            )}
            <p className="faint mt-3 text-xs">
              Post performance appears once a provider reports it;{" "}
              <Link prefetch={false} href="/analytics" className="underline">
                Analytics
              </Link>{" "}
              shows what is recorded.
            </p>
          </Section>

          <Section title="Watch list" count={brief.waiting.length + brief.monitor.length}>
            {brief.waiting.length + brief.monitor.length === 0 ? (
              <p className="muted text-sm">No follow-ups outstanding and nothing to monitor.</p>
            ) : (
              <ul className="space-y-3 text-sm">
                {[...brief.waiting, ...brief.monitor].map((w) => (
                  <li key={w.key}>
                    <div className="font-medium">{w.title}</div>
                    <div className="muted text-xs">{w.why[0]}</div>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Not visible to the brief" count={brief.gaps.length}>
            <ul className="space-y-3 text-sm">
              {brief.gaps.map((g) => (
                <li key={g.connector} className="flex items-start gap-2.5">
                  <span aria-hidden className="dot mt-[0.45rem] text-[var(--warn)]" />
                  <span className="muted text-[0.8rem] leading-snug">{g.note}</span>
                </li>
              ))}
            </ul>
            <p className="faint mt-4 border-t border-[var(--line)] pt-3 text-xs">
              {connected} of {conns.length} connectors connected ·{" "}
              <Link prefetch={false} href="/settings" className="underline">
                Settings
              </Link>
            </p>
          </Section>
        </div>
      </div>
    </div>
  );
}

/** One decision in the queue: what, why, when it expires, and the way to act. */
function QueueRow({ it, tone, media }: { it: BriefItem; tone?: "bad"; media?: { renderId: string; durationMs?: number } }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 gap-4">
        {media && (
          <video
            src={`/api/factory/media/${media.renderId}#t=1.2`}
            preload="metadata"
            muted
            playsInline
            aria-hidden
            tabIndex={-1}
            className="hidden aspect-[9/16] w-12 shrink-0 rounded-lg bg-black object-cover sm:block"
          />
        )}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={tone ?? "neutral"} dot={!!tone}>
              {it.kind}
            </Badge>
            {it.isDemo && <DemoBadge />}
            <span className="faint num font-mono text-[0.68rem]">score {it.score}</span>
          </div>
          <h3 className="mt-2 text-[0.95rem] font-medium leading-snug">
            <TitleSplit title={it.title} small />
          </h3>
          {it.why.map((w, i) => (
            <p key={i} className="muted mt-1 text-[0.82rem]">
              {w}
            </p>
          ))}
          {it.stale && <p className="c-warn mt-1 text-xs">Stale: {it.stale}</p>}
          <details className="mt-1.5 text-xs">
            <summary className="faint">Provenance</summary>
            <Provenance items={it.provenance} />
          </details>
        </div>
      </div>
      <Link prefetch={false} href={it.nextAction.href} className="btn btn-sm shrink-0">
        {it.nextAction.label}
      </Link>
    </div>
  );
}

/** "Approve or reject: <subject>" reads as a verb line and a subject; the words are unchanged. */
function TitleSplit({ title, small }: { title: string; small?: boolean }) {
  const m = /^(Approve or reject:)\s*(.*)$/s.exec(title);
  if (!m) return <>{title}</>;
  return (
    <>
      <span className={small ? "muted" : "block text-[0.95rem] font-medium tracking-normal text-[var(--muted)]"}>{m[1]} </span>
      {m[2]}
    </>
  );
}
