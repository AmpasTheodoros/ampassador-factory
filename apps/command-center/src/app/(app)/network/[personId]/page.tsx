import Link from "next/link";
import { reconfirmReasons, type NetworkBrief } from "@aaf/brain";
import { withApp } from "@/lib/runtime";
import { networkAccess, PERSON_ID } from "@/lib/network";
import { generateFollowUpAction } from "@/lib/actions";
import { getEnv, relationshipAiAllowed } from "@/lib/config";
import { Card, PageTitle, Empty, Badge, DemoBadge, fmt } from "@/components/ui";

export const maxDuration = 60; // the follow-up action calls a model

const Recorded = () => <Badge>Recorded</Badge>;
const Interpreted = () => <Badge tone="warn">NetworkRadar interpretation</Badge>;

export default async function Person({
  params,
  searchParams,
}: {
  params: Promise<{ personId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { personId } = await params;
  const { error } = await searchParams;
  const access = await withApp(async (app) => networkAccess(app));
  if (access.state === "blocked" || !PERSON_ID.test(personId)) {
    return (
      <>
        <PageTitle eyebrow="Relationships" title="Relationship" />
        <Empty>{access.state === "blocked" ? access.reason : "Unknown person."}</Empty>
      </>
    );
  }
  let brief: NetworkBrief | undefined;
  let retrievedAt = "";
  let failure: string | undefined;
  try {
    const r = await access.reader.getRelationshipBrief(personId);
    brief = r.data;
    retrievedAt = r.source.retrievedAt;
  } catch (e) {
    failure = (e as { code?: string }).code ?? "error";
  }
  if (!brief) {
    return (
      <>
        <PageTitle eyebrow="Relationships" title="Relationship" />
        <Empty>NetworkRadar could not return this person ({failure}).</Empty>
      </>
    );
  }
  const reconfirm = reconfirmReasons(brief, undefined, new Date());
  const promises = brief.commitments;
  const history = [...brief.history].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <>
      <PageTitle
        eyebrow="Relationships · person"
        title={brief.person.fullName ?? "Relationship"}
        sub={`NetworkRadar record, read ${fmt(retrievedAt)}.`}
      />
      <p className="mb-3 text-sm">
        <Link className="underline" href="/network">
          Back to priorities
        </Link>{" "}
        {access.fixture && <DemoBadge />}
      </p>
      {error && (
        <p role="alert" className="mb-3 text-sm c-bad">
          {error}
        </p>
      )}
      <div className="space-y-4">
        {reconfirm.length > 0 && (
          <Card title="Reconfirm before acting">
            <ul className="list-disc pl-5 text-sm">
              {reconfirm.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </Card>
        )}
        <Card title="Who they are" right={<Recorded />}>
          <p className="text-sm">
            {[brief.person.title, brief.person.organizationName].filter(Boolean).join(" · ") || "No title or organisation recorded."}
          </p>
          <p className="muted mt-1 text-xs">
            Tier {brief.person.targetTier ?? "not set"} · status {brief.person.relationshipStatus ?? "not set"}
          </p>
        </Card>
        <Card title="Why the relationship matters" right={<Recorded />}>
          {brief.why || brief.goal ? (
            <p className="text-sm">{[brief.why, brief.goal && `Goal: ${brief.goal}`].filter(Boolean).join(" ")}</p>
          ) : (
            <Empty>No reason or goal is recorded in NetworkRadar. None has been invented here.</Empty>
          )}
        </Card>
        <Card title="What happened previously" right={<Recorded />}>
          {history.length === 0 ? (
            <Empty>No interaction is recorded.</Empty>
          ) : (
            <ul className="space-y-3 text-sm">
              {history.map((h, i) => (
                <li key={i}>
                  <span className="muted font-mono text-xs">{h.at.slice(0, 10)}</span> {h.type.replaceAll("_", " ")}
                  <p>{h.summary}</p>
                  {h.nextStep && <p className="muted text-xs">Recorded next step: {h.nextStep}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Open promises and obligations" right={<Recorded />}>
          {promises.length === 0 ? (
            <Empty>No open promises are recorded.</Empty>
          ) : (
            <ul className="space-y-1 text-sm">
              {promises.map((c) => (
                <li key={c.id}>
                  <Badge tone={c.owes === "you" ? "warn" : "neutral"}>{c.owes === "you" ? "You owe" : "They owe"}</Badge> {c.what}
                  {c.dueDate ? <span className="muted text-xs"> · due {c.dueDate.slice(0, 10)}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Suggested next action" right={<Interpreted />}>
          {brief.nextMove ? (
            <p className="text-sm">
              {brief.nextMove.move}
              {brief.nextMove.why && <span className="muted"> ({brief.nextMove.why})</span>}
            </p>
          ) : (
            <Empty>NetworkRadar has no suggestion.</Empty>
          )}
        </Card>
        <Card title="Evidence and provenance" right={<Recorded />}>
          {brief.facts.length === 0 ? (
            <Empty>No durable facts are recorded.</Empty>
          ) : (
            <ul className="space-y-1 text-sm">
              {brief.facts.map((f) => (
                <li key={f.id}>
                  <span className="muted text-xs">{f.kind.replaceAll("_", " ")}:</span> {f.fact}
                </li>
              ))}
            </ul>
          )}
          <p className="muted mt-2 font-mono text-xs">
            networkradar · get_relationship_brief · person {personId} · {fmt(retrievedAt)}
          </p>
        </Card>
        <Card title="Generate a follow-up">
          {!relationshipAiAllowed(getEnv(), access.fixture) ? (
            <p className="text-sm">
              Drafting from real relationship records is switched off for now. Nothing on this page is sent to a model. It is turned on with{" "}
              <span className="font-mono">AAF_RELATIONSHIP_AI=on</span> once the live test is approved.
            </p>
          ) : (
            <form action={generateFollowUpAction} className="space-y-2">
              <input type="hidden" name="personId" value={personId} />
              <label className="block text-xs" htmlFor="ownerNote">
                What is true today that the record may not show? (optional, passed to the model as your own statement)
              </label>
              <textarea id="ownerNote" name="ownerNote" maxLength={500} rows={2} className="field" />
              {reconfirm.length > 0 && (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" name="reconfirmed" value="1" required className="mt-1" />I checked the points above and the
                  follow-up is still appropriate.
                </label>
              )}
              <button className="btn btn-primary" type="submit">
                Generate follow-up
              </button>
              <p className="muted text-xs">
                Uses a real model and counts against the daily budget. The result waits in Approvals. Nothing is sent.
              </p>
            </form>
          )}
        </Card>
      </div>
    </>
  );
}
