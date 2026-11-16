import Link from "next/link";
import { approvedVideos } from "@aaf/factory";
import { DEFAULT_TIMEZONE } from "@aaf/jobs";
import { withApp } from "@/lib/runtime";
import { Icon, IconTile } from "@/components/icons";
import { Badge, Card, Empty } from "@/components/ui";

export const dynamic = "force-dynamic";

const key = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

export default async function Calendar() {
  const tz = DEFAULT_TIMEZONE;
  const { vids, pubs } = await withApp(async (app) => ({
    vids: await approvedVideos(app.store, app.workspaceId),
    pubs: await app.store.listPublications(app.workspaceId),
  }));
  const ready = vids.filter((v) => v.current);

  // two weeks from the Monday of this week, in the workspace's zone; every entry is a real publication record
  const now = new Date();
  const dow = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(now),
  );
  const start = new Date(now.getTime() - Math.max(0, dow) * 86400_000);
  const days = Array.from({ length: 14 }, (_, i) => new Date(start.getTime() + i * 86400_000));
  const today = key(now, tz);
  const byDay = new Map<string, typeof pubs>();
  for (const p of pubs) {
    const k = key(new Date(String(p["dueAt"])), tz);
    byDay.set(k, [...(byDay.get(k) ?? []), p]);
  }
  const inRange = days.reduce((n, d) => n + (byDay.get(key(d, tz))?.length ?? 0), 0);
  const dayName = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short" });
  const dayNum = new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "numeric", month: "short" });
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" });

  return (
    <div className="space-y-5">
      <section className="card p-5 md:p-6" aria-label="Posting calendar">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <div className="flex items-center gap-3">
            <IconTile name="calendar" />
            <div>
              <h2 className="card-title">Next two weeks</h2>
              <p className="card-sub">
                {inRange ? `${inRange} post${inRange === 1 ? "" : "s"} in this range` : "Nothing scheduled in this range"} · {tz}
              </p>
            </div>
          </div>
          <Link href="/publishing" prefetch={false} className="btn btn-sm">
            Schedule in Publishing
            <Icon name="arrow" size={14} />
          </Link>
        </div>
        <ol className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--line)] sm:grid-cols-4 lg:grid-cols-7">
          {days.map((d) => {
            const k = key(d, tz);
            const items = byDay.get(k) ?? [];
            const isToday = k === today;
            return (
              <li key={k} className={`min-h-28 p-2.5 ${k < today ? "bg-[var(--panel-2)]" : "bg-[var(--panel)]"}`}>
                <div className="flex items-center justify-between">
                  <span className="eyebrow">{dayName.format(d)}</span>
                  <span
                    className={`num rounded-full px-1.5 text-xs font-medium ${isToday ? "bg-[var(--lime)] text-[var(--brand-ink)]" : "text-[var(--muted)]"}`}
                    aria-current={isToday ? "date" : undefined}
                  >
                    {dayNum.format(d)}
                  </span>
                </div>
                <ul className="mt-2 space-y-1">
                  {items.map((p) => (
                    <li key={String(p["id"])} className="rounded-md bg-[var(--panel-2)] px-1.5 py-1 text-[0.72rem] leading-tight">
                      <span className="num font-mono text-[var(--faint)]">{time.format(new Date(String(p["dueAt"])))}</span>{" "}
                      <span className="font-medium">{String(p["channelName"] ?? p["network"])}</span>
                      <span className="block text-[var(--muted)]">{String(p["status"]).replaceAll("_", " ")}</span>
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ol>
      </section>

      <Card title="Approved videos, ready to schedule" icon="video" right={<span className="chip num">{ready.length}</span>}>
        {ready.length === 0 ? (
          <Empty>No approved video yet. Approve a render in Production.</Empty>
        ) : (
          <ul className="row-list text-sm">
            {ready.map((v) => (
              <li key={v.approvalId} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                <span className="min-w-0">
                  <b className="font-medium">{v.title}</b>
                  <span className="faint block font-mono text-[0.7rem]">
                    {(v.durationMs / 1000).toFixed(1)}s · {v.sha256.slice(0, 12)}
                  </span>
                </span>
                <Badge tone="good" dot>
                  approved
                </Badge>
              </li>
            ))}
          </ul>
        )}
        <p className="faint mt-4 text-xs">
          Channels, times and the posting calendar live in{" "}
          <Link className="underline" href="/publishing" prefetch={false}>
            Publishing
          </Link>
          .
        </p>
      </Card>
    </div>
  );
}
