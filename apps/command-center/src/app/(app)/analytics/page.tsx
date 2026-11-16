import { withApp } from "@/lib/runtime";
import { DESTINATIONS, DESTINATION_SPECS, destinationOfNetwork } from "@aaf/integrations";
import { Card, PageTitle, Empty } from "@/components/ui";

export default async function Analytics() {
  const { ws, spend, inbox, approvals, calls, llm, pubs, brands } = await withApp(async (app) => ({
    pubs: await app.store.listPublications(app.workspaceId),
    brands: await app.store.listBrands(app.workspaceId),
    ws: await app.store.getWorkspace(app.workspaceId),
    spend: await app.store.monthSpendEur(app.workspaceId),
    inbox: await app.store.listInbox(app.workspaceId),
    approvals: await app.store.listApprovals(app.workspaceId),
    calls: await app.store.listToolCalls(app.workspaceId, 1000),
    llm: app.router.available(),
  }));
  const budget = Number(ws?.["monthlyBudgetEur"] ?? 0);
  // publishing by brand and destination: counts of real publication records (no reach or engagement until a provider reports it)
  const STATES = ["awaiting_approval", "scheduled", "sent", "error", "unknown_outcome"] as const;
  const rows = brands.flatMap((b) =>
    DESTINATIONS.map((d) => {
      const mine = pubs.filter((p) => p["brandId"] === b["id"] && destinationOfNetwork(String(p["network"])) === d);
      return { brand: String(b["name"]), dest: DESTINATION_SPECS[d].label, n: mine.length, by: Object.fromEntries(STATES.map((st) => [st, mine.filter((p) => p["status"] === st).length])) };
    }),
  ).filter((r) => r.n > 0);
  const real = inbox.filter((i) => !i["isDemo"]);
  const by = (s: string) => approvals.filter((a) => a["status"] === s).length;
  const denied = calls.filter((c) => c["outcome"] === "denied").length;
  const stat = (label: string, v: string | number, note?: string) => (
    <div className="card px-4 py-3.5">
      <div className="eyebrow">{label}</div>
      <div className="num mt-2 text-[1.6rem] font-semibold leading-none tracking-tight">{v}</div>
      {note && <div className="muted mt-1.5 text-xs">{note}</div>}
    </div>
  );
  return (
    <>
      <PageTitle
        eyebrow="Content · measured"
        title="Analytics"
        sub="Counts of what actually happened in this workspace. No estimates, no projected revenue."
      />
      <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-4">
        {stat("Messages ingested", real.length, `${inbox.length - real.length} demo excluded`)}
        {stat("Awaiting approval", by("awaiting_approval"))}
        {stat("Approved and executed", by("succeeded"), "exported or sent")}
        {stat("Rejected (corrections)", by("rejected"))}
      </div>
      <div className="mt-5 space-y-5">
        <Card title="AI spend this month">
          <p className="text-sm">
            {spend.toFixed(2)} of {budget.toFixed(2)} EUR budget {spend >= budget ? "(model calls are stopped)" : ""}
          </p>
          <progress className="mt-2 w-full" value={Math.min(spend, budget)} max={budget || 1} aria-label="Budget used" />
          {!llm && <p className="muted mt-2 text-xs">No LLM provider configured: drafts are deterministic templates and cost nothing.</p>}
        </Card>
        <Card title="Guardrail activity">
          <p className="text-sm">{denied} tool call(s) were denied (missing connector, scope, invalid input or rate limit).</p>
        </Card>
        <Card title="Publishing by brand and platform" icon="publishing" sub="Counted from publication records. Reach and engagement appear only once a provider reports them; nothing is estimated.">
          {rows.length === 0 ? (
            <Empty>Nothing has been scheduled or published yet, for either brand.</Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Brand</th>
                    <th>Platform</th>
                    <th>Posts</th>
                    <th>Awaiting approval</th>
                    <th>Scheduled</th>
                    <th>Published</th>
                    <th>Failed</th>
                    <th>Unknown outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.brand + r.dest} data-analytics-row={`${r.brand}:${r.dest}`}>
                      <td className="font-medium">{r.brand}</td>
                      <td>{r.dest}</td>
                      <td className="num">{r.n}</td>
                      {STATES.map((st) => (
                        <td key={st} className="num">
                          {r.by[st]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Business outcomes">
          <Empty>
            Meetings, proposals, paid pilots and revenue are not tracked yet. They arrive with the sales engine (R2); until then this page
            does not show numbers it cannot back.
          </Empty>
        </Card>
      </div>
    </>
  );
}
