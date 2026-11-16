import Link from "next/link";
import { loadPriorities, type PriorityCard } from "@aaf/brain";
import { withApp } from "@/lib/runtime";
import { networkAccess } from "@/lib/network";
import { Card, PageTitle, Empty, Badge, DemoBadge, fmt } from "@/components/ui";

export const maxDuration = 60;

const CONTEXT_ERROR: Record<string, string> = {
  person_not_resolved: "This action could not be matched to exactly one NetworkRadar person, so no history is shown.",
  no_person: "This action names no person.",
};

function Priority({ c, rank }: { c: PriorityCard; rank: number }) {
  return (
    <Card>
      <div className="space-y-3">
        <div>
          <p className="muted text-xs">Priority {rank}</p>
          <h2 className="text-lg font-semibold">{c.title}</h2>
          <p className="text-sm">
            {c.person.id ? (
              <Link className="underline" href={`/network/${c.person.id}`}>
                {c.person.name}
              </Link>
            ) : (
              c.person.name
            )}
            {c.person.organization ? <span className="muted"> · {c.person.organization}</span> : null}
          </p>
        </div>
        {c.reconfirm.length > 0 && (
          <div className="rounded-md border border-[var(--warn)] p-3 text-sm">
            <p className="c-warn font-medium">Reconfirm before acting</p>
            <ul className="mt-1 list-disc pl-5">
              {c.reconfirm.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </div>
        )}
        <div>
          <h3 className="muted text-xs">Why it matters (NetworkRadar&apos;s reasoning)</h3>
          <ul className="list-disc pl-5 text-sm">
            {c.why.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
        {c.promised.length > 0 && (
          <div>
            <h3 className="muted text-xs">What you promised (recorded)</h3>
            <ul className="list-disc pl-5 text-sm">
              {c.promised.map((p) => (
                <li key={p.id}>{p.what}</li>
              ))}
            </ul>
          </div>
        )}
        {c.recentHistory.length > 0 && (
          <div>
            <h3 className="muted text-xs">Recent history (recorded)</h3>
            <ul className="space-y-1 text-sm">
              {c.recentHistory.map((h, i) => (
                <li key={i}>
                  <span className="muted font-mono text-xs">{h.at.slice(0, 10)}</span> {h.type.replaceAll("_", " ")}: {h.summary}
                </li>
              ))}
            </ul>
          </div>
        )}
        {c.nextMove && (
          <p className="text-sm">
            <span className="muted text-xs">Suggested next move (NetworkRadar&apos;s suggestion): </span>
            {c.nextMove.move}
          </p>
        )}
        {c.contextError && (
          <p className="text-sm c-warn">
            {CONTEXT_ERROR[c.contextError] ?? `The relationship context could not be loaded (${c.contextError}).`}
          </p>
        )}
        {c.person.id && (
          <Link className="btn btn-primary inline-block" href={`/network/${c.person.id}`}>
            Open relationship
          </Link>
        )}
      </div>
    </Card>
  );
}

export default async function Network() {
  const access = await withApp(async (app) => networkAccess(app));
  if (access.state === "blocked") {
    return (
      <>
        <PageTitle eyebrow="Relationships · NetworkRadar" title="Today's priorities" />
        <Empty>
          {access.reason}
          {!access.forbidden && <span className="mt-2 block font-mono text-xs">This workspace: {access.workspaceId}</span>}
        </Empty>
      </>
    );
  }
  let data: Awaited<ReturnType<typeof loadPriorities>> | undefined;
  let failure: string | undefined;
  try {
    data = await loadPriorities(access.reader);
  } catch (e) {
    failure = (e as { code?: string }).code ?? "error";
  }
  return (
    <>
      <PageTitle
        eyebrow="Relationships · NetworkRadar"
        title="Today's priorities"
        sub={data ? `From NetworkRadar, read ${fmt(data.retrievedAt)}. Records show what was stored, not what is true today.` : undefined}
      />
      {access.fixture && (
        <p className="mb-3 text-sm">
          <DemoBadge /> Synthetic test data, not your network.
        </p>
      )}
      {failure && <Empty>NetworkRadar could not be read ({failure}). Nothing is shown rather than showing old data.</Empty>}
      {data && data.cards.length === 0 && <Empty>NetworkRadar has no active actions today.</Empty>}
      <div className="space-y-4">
        {data?.cards.map((c, i) => (
          <Priority key={c.actionId} c={c} rank={i + 1} />
        ))}
      </div>
      {data && (
        <p className="muted mt-4 text-xs">
          <Badge>read-only</Badge> Nothing here writes to NetworkRadar.
        </p>
      )}
    </>
  );
}
