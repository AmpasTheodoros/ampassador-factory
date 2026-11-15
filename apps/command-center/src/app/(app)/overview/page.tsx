import Link from "next/link";
import { generateBrief, type BriefItem } from "@aaf/brain";
import { withApp } from "@/lib/runtime";
import { completeTask, loadDemoData } from "@/lib/actions";
import { Card, PageTitle, Empty, Badge, DemoBadge, Provenance, StatusBadge, Stat, fmt } from "@/components/ui";

function Item({ it, big }: { it: BriefItem; big?: boolean }) {
  return (
    <div className={big ? "space-y-3" : "space-y-2"}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={big ? "warn" : "neutral"} dot={big}>
          {it.kind}
        </Badge>
        {it.isDemo && <DemoBadge />}
        <span className="faint num text-xs">score {it.score}</span>
      </div>
      <h3 className={big ? "text-xl font-semibold leading-snug tracking-tight" : "font-semibold leading-snug"}>{it.title}</h3>
      <ul className="space-y-1 text-sm">
        {it.why.map((w, i) => (
          <li key={i} className="muted flex gap-2">
            <span aria-hidden className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[var(--faint)]" />
            <span>{w}</span>
          </li>
        ))}
      </ul>
      {it.stale && <p className="text-xs c-warn">Stale: {it.stale}</p>}
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <Link href={it.nextAction.href} className={big ? "btn btn-primary" : "btn"}>
          {it.nextAction.label}
        </Link>
        <details className="text-xs">
          <summary className="faint">Provenance</summary>
          <Provenance items={it.provenance} />
        </details>
      </div>
    </div>
  );
}

export default async function Overview() {
  const { brief, tasks, conns } = await withApp(async (app) => ({
    brief: await generateBrief(app.deps, app.workspaceId),
    tasks: await app.store.listTasks(app.workspaceId, "open"),
    conns: await app.store.listConnections(app.workspaceId),
  }));
  const connected = conns.filter((c) => c["status"] === "connected").length;
  return (
    <>
      <PageTitle title="Today" sub={`Brief generated ${fmt(brief.generatedAt)} from the records in this workspace only.`} />
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Important" value={brief.important.length} hint="needs you this week" />
        <Stat label="Blockers" value={brief.blockers.length} tone={brief.blockers.length ? "bad" : undefined} hint="stopping work" />
        <Stat label="Waiting on" value={brief.waiting.length} hint="follow-ups out" />
        <Stat label="Open tasks" value={tasks.length} hint="assigned here" />
        <Stat label="Connectors" value={`${connected}/${conns.length}`} hint="connected" tone={connected < conns.length ? "warn" : "good"} />
      </div>
      <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-5">
          <section className="card overflow-hidden" aria-label="Critical action">
            <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--panel-2)] px-5 py-3">
              <h2 className="card-title">Critical action</h2>
            </div>
            <div className="border-l-4 border-[var(--accent)] p-5">
              {brief.critical ? (
                <Item it={brief.critical} big />
              ) : (
                <div className="space-y-3">
                  <Empty>{brief.emptyReason}</Empty>
                  <form action={loadDemoData}>
                    <button className="btn" type="submit">
                      Load clearly labelled DEMO data
                    </button>
                  </form>
                </div>
              )}
            </div>
          </section>
          {brief.important.length > 0 && (
            <Card title="Important" right={<span className="faint num text-xs">{brief.important.length}</span>}>
              <div className="divide-y divide-[var(--line)]">
                {brief.important.map((i) => (
                  <div key={i.key} className="py-4 first:pt-0 last:pb-0">
                    <Item it={i} />
                  </div>
                ))}
              </div>
            </Card>
          )}
          {brief.blockers.length > 0 && (
            <Card title="Blockers">
              <ul className="divide-y divide-[var(--line)]">
                {brief.blockers.map((b) => (
                  <li key={b.key} className="py-4 first:pt-0 last:pb-0">
                    <Item it={b} />
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card title="Open tasks" right={<span className="faint num text-xs">{tasks.length}</span>}>
            <div id="tasks" />
            {tasks.length === 0 ? (
              <Empty>No open tasks.</Empty>
            ) : (
              <ul className="divide-y divide-[var(--line)]">
                {tasks.map((t) => (
                  <li key={String(t["id"])} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <span>
                      {String(t["title"])} {t["isDemo"] ? <DemoBadge /> : null}
                      <span className="faint ml-2 text-xs">due {fmt(t["dueAt"])}</span>
                    </span>
                    <form action={completeTask}>
                      <input type="hidden" name="id" value={String(t["id"])} />
                      <button className="btn" type="submit">
                        Done
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <div className="space-y-5">
          <Card title="Waiting on">
            {brief.waiting.length ? (
              <ul className="space-y-3 text-sm">
                {brief.waiting.map((w) => (
                  <li key={w.key}>
                    <div className="font-medium">{w.title}</div>
                    <div className="muted text-xs">{w.why[0]}</div>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>No follow-ups outstanding.</Empty>
            )}
          </Card>
          <Card title="Monitor">
            {brief.monitor.length ? (
              <ul className="space-y-2 text-sm">
                {brief.monitor.map((w) => (
                  <li key={w.key}>{w.title}</li>
                ))}
              </ul>
            ) : (
              <Empty>Nothing to monitor.</Empty>
            )}
          </Card>
          <Card title="Not visible to the brief">
            <ul className="space-y-2 text-sm">
              {brief.gaps.map((g) => (
                <li key={g.connector} className="flex items-start gap-2">
                  <StatusBadge s="not_connected" /> <span className="muted text-xs">{g.note}</span>
                </li>
              ))}
            </ul>
          </Card>
          <p className="faint text-xs">
            {connected} of {conns.length} connectors connected.
          </p>
        </div>
      </div>
    </>
  );
}
