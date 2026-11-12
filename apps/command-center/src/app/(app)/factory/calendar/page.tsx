import Link from "next/link";
import { approvedVideos } from "@aaf/factory";
import { withApp } from "@/lib/runtime";
import { Card, Empty } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function Calendar() {
  const vids = await withApp((app) => approvedVideos(app.store, app.workspaceId));
  const ready = vids.filter((v) => v.current);
  return (
    <Card title="Approved videos, ready to schedule">
      {ready.length === 0 ? (
        <Empty>No approved video yet. Approve a render in Production.</Empty>
      ) : (
        <ul className="space-y-1 text-sm">
          {ready.map((v) => (
            <li key={v.approvalId}>
              <b>{v.title}</b>{" "}
              <span className="muted text-xs">
                {(v.durationMs / 1000).toFixed(1)}s · {v.sha256.slice(0, 12)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-sm">
        Channels, times and the posting calendar live in{" "}
        <Link className="underline" href="/publishing">
          Publishing
        </Link>
        .
      </p>
    </Card>
  );
}
