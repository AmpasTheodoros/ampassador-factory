import Link from "next/link";
import { FactoryStore, ScriptContent, beatsOf, wordCount, scriptProblems, spokenSeconds, LANGUAGES, PLATFORMS, OBJECTIVES } from "@aaf/factory";
import { withApp } from "@/lib/runtime";
import { brandContext } from "@/lib/brands";
import { Badge, Card, Empty, StatusBadge, fmt } from "@/components/ui";
import { createScriptAction, saveScriptAction, variationAction } from "@/lib/factory-actions";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const LANG: Record<string, string> = { en: "English", el: "Greek", fr: "French", de: "German", es: "Spanish" };
const ORIGIN: Record<string, string> = {
  assembled_from_evidence: "assembled from your words (no AI)",
  ai_draft: "AI draft",
  ai_variation: "AI variation",
  edited: "edited by you",
};

export default async function Scripts({ searchParams }: { searchParams: Promise<{ id?: string; error?: string; saved?: string }> }) {
  const sp = await searchParams;
  const d = await withApp(async (app) => {
    const f = new FactoryStore(app.store.db);
    const sel = sp.id ? await f.getScript(app.workspaceId, sp.id) : undefined;
    return {
      list: await f.listScripts(app.workspaceId, String((await brandContext(app)).brand["id"])),
      sel,
      versions: sel ? await f.listVersions(app.workspaceId, String(sel["lineageId"])) : [],
      ai: app.router.available(),
      canWrite: app.role !== "viewer",
    };
  });
  const s = d.sel ? ScriptContent.parse(d.sel["content"]) : undefined;
  const locked = d.sel?.["status"] === "locked";
  const problems = s ? scriptProblems(s) : [];

  return (
    <div className="studio grid gap-4 lg:grid-cols-[20rem_1fr]">
      <div className="space-y-4">
        <Card title="Scripts">
          {d.list.length === 0 ? (
            <Empty>No scripts yet. Start from something real you built or learned.</Empty>
          ) : (
            <ul className="space-y-1">
              {d.list.map((r) => (
                <li key={String(r["id"])}>
                  <Link prefetch={false}
                    href={`/factory/scripts?id=${r["id"]}`}
                    aria-current={r["id"] === sp.id ? "true" : undefined}
                    className={`block rounded-lg border p-3 text-sm transition-colors ${r["id"] === sp.id ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-transparent hover:border-[var(--line)] hover:bg-[var(--panel-2)]"}`}
                  >
                    <div className="font-medium">{String(r["title"])}</div>
                    <div className="muted flex flex-wrap items-center gap-1 text-xs">
                      v{String(r["version"])} <StatusBadge s={String(r["status"])} /> {ORIGIN[String(r["origin"])] ?? String(r["origin"])}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {d.canWrite && (
          <Card title="New script">
            <form action={createScriptAction} className="space-y-2 text-sm">
              <label className="block text-xs" htmlFor="idea">
                Idea (becomes the hook)
              </label>
              <input id="idea" name="idea" className="field" maxLength={200} required />
              <label className="block text-xs" htmlFor="evidence">
                Evidence: what you actually built, measured or learned (at least two sentences)
              </label>
              <textarea id="evidence" name="evidence" rows={5} className="field" maxLength={3000} required />
              <label className="block text-xs" htmlFor="evidenceSource">
                Source of the evidence
              </label>
              <input
                id="evidenceSource"
                name="evidenceSource"
                className="field"
                maxLength={200}
                placeholder="e.g. Company OS R2.1 project notes"
              />
              <label className="block text-xs" htmlFor="audience">
                Audience
              </label>
              <input id="audience" name="audience" className="field" maxLength={160} defaultValue="founders of small service businesses" />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs" htmlFor="objective">
                    Objective
                  </label>
                  <select id="objective" name="objective" className="field" defaultValue="credibility">
                    {OBJECTIVES.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs" htmlFor="platform">
                    Platform
                  </label>
                  <select id="platform" name="platform" className="field" defaultValue="instagram_reels">
                    {PLATFORMS.map((o) => (
                      <option key={o} value={o}>
                        {o.replace("_", " ")}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs" htmlFor="language">
                    Language
                  </label>
                  <select id="language" name="language" className="field" defaultValue="en">
                    {LANGUAGES.map((o) => (
                      <option key={o} value={o}>
                        {LANG[o]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs" htmlFor="durationSec">
                    Duration (s)
                  </label>
                  <select id="durationSec" name="durationSec" className="field" defaultValue="30">
                    {[15, 20, 30, 45, 60].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <label className="block text-xs" htmlFor="cta">
                Call to action (optional)
              </label>
              <input id="cta" name="cta" className="field" maxLength={160} />
              <div className="flex flex-wrap gap-2 pt-1">
                <button className="btn btn-primary" name="mode" value="assemble" type="submit">
                  Assemble from my words
                </button>
                <button
                  className="btn"
                  name="mode"
                  value="ai"
                  type="submit"
                  disabled={!d.ai}
                  title={d.ai ? "Anthropic API, budgeted" : "No model configured"}
                >
                  Draft with AI
                </button>
              </div>
              <p className="muted text-xs">
                “Assemble” uses only your sentences, in order: no model. “Draft with AI” uses the Anthropic API (budgeted) and is discarded
                if it invents a number. {d.ai ? "" : "No model is configured here."}
              </p>
            </form>
          </Card>
        )}
      </div>

      {sp.error && !s ? (
        <p role="alert" className="text-sm c-bad">
          {decodeURIComponent(sp.error)}
        </p>
      ) : null}
      {!s ? (
        !sp.error && <Empty>Select a script, or create one from your evidence.</Empty>
      ) : (
        <div className="space-y-4">
          {sp.error && (
            <p role="alert" className="text-sm c-bad">
              {decodeURIComponent(sp.error)}
            </p>
          )}
          {sp.saved && <p className="text-sm">Saved.</p>}
          <Card
            title={`Script v${d.sel!["version"]}`}
            right={
              <span className="flex items-center gap-2">
                <Badge>{ORIGIN[s.origin] ?? s.origin}</Badge>
                <StatusBadge s={String(d.sel!["status"])} />
              </span>
            }
          >
            <p className="muted mb-3 text-xs">
              {LANG[s.language]} · {s.platform.replace("_", " ")} · target {s.durationSec}s · about {Math.round(spokenSeconds(s))}s of
              narration · {s.objective} · for {s.audience}
              {s.model ? ` · model ${s.model}` : ""}
            </p>
            {locked && (
              <p className="mb-3 text-sm">
                Locked: this version can no longer change. Editing creates a new version.{" "}
                <Link prefetch={false} className="underline" href={`/factory/production?script=${d.sel!["id"]}`}>
                  Produce this script →
                </Link>
              </p>
            )}
            <form action={saveScriptAction} className="space-y-3">
              <input type="hidden" name="id" value={String(d.sel!["id"])} />
              <label className="block text-xs" htmlFor="title">
                Title
              </label>
              <input id="title" name="title" className="field" defaultValue={s.title} maxLength={120} />
              <ol className="space-y-3">
                {beatsOf(s).map((b) => (
                  <li key={b.id} className="beat-card border border-[var(--line)]" data-beat={b.id} data-visual={b.visual}>
                    <div className="mb-1 flex items-center gap-2 text-xs">
                      <Badge>{b.id === "hook" ? "Hook" : b.id === "cta" ? "CTA" : `Scene ${b.id.slice(1)}`}</Badge>
                      <span className="muted">
                        {b.visual}
                        {b.stat ? ` · ${b.stat.value}` : ""}
                      </span>
                      <span className="muted ml-auto" title="Estimated at 2.5 words per second">
                        {wordCount(b.voice)} words · ~{(wordCount(b.voice) / 2.5).toFixed(1)} s
                      </span>
                    </div>
                    <label className="block text-xs" htmlFor={`voice_${b.id}`}>
                      Spoken ({b.id})
                    </label>
                    <textarea
                      id={`voice_${b.id}`}
                      name={`voice_${b.id}`}
                      rows={2}
                      className="field"
                      defaultValue={b.voice}
                      maxLength={420}
                      required
                    />
                    <label className="block text-xs" htmlFor={`screen_${b.id}`}>
                      On screen ({b.id})
                    </label>
                    <input id={`screen_${b.id}`} name={`screen_${b.id}`} className="field" defaultValue={b.onScreen} maxLength={90} />
                  </li>
                ))}
              </ol>
              {problems.length > 0 && (
                <ul className="text-sm c-warn">
                  {problems.map((p, i) => (
                    <li key={i}>To fix before locking: {p}</li>
                  ))}
                </ul>
              )}
              {d.canWrite && (
                <div className="flex flex-wrap gap-2">
                  <button className="btn" type="submit" name="intent" value="save">
                    {locked ? "Save as new version" : "Save"}
                  </button>
                  {!locked && (
                    <button className="btn btn-primary" type="submit" name="intent" value="lock">
                      Save and lock
                    </button>
                  )}
                </div>
              )}
            </form>
          </Card>
          <Card title="Evidence">
            {d.sel?.["researchOpportunityId"] ? (
              <p className="muted mb-2 text-xs">
                From a research opportunity: e1 is your own work; the other entries are the customer questions and market posts it was based
                on.{" "}
                <Link prefetch={false} className="underline" href="/factory/research#plan">
                  Open research
                </Link>
              </p>
            ) : null}
            <ol className="space-y-3">
              {s.evidence.map((e) => {
                // several sources may arrive joined without a separator ("…htmlhttps://…"): split before every scheme
                const urls = /^https?:\/\//.test(e.source) ? e.source.split(/\s+|(?=https?:\/\/)/).filter(Boolean) : [];
                return (
                  <li key={e.id} className="tile p-3" data-evidence={e.id}>
                    <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
                      <Badge tone={e.id === "e1" ? "good" : "neutral"}>{e.id}</Badge>
                      {urls.length ? (
                        urls.map((u, i) => (
                          <a key={i} className="max-w-full truncate underline" href={u} target="_blank" rel="noreferrer noopener">
                            {u}
                          </a>
                        ))
                      ) : (
                        <span className="muted">{e.source}</span>
                      )}
                    </div>
                    <p className="evidence-text text-sm">{e.text}</p>
                  </li>
                );
              })}
            </ol>
            {s.claimsToVerify.length > 0 && (
              <div className="mt-3 rounded-lg border border-[var(--warn)] bg-[var(--warn-soft)] p-3">
                <div className="eyebrow mb-1 c-warn">Check before publishing</div>
                <ul className="space-y-1 text-sm c-warn">
                  {s.claimsToVerify.map((c, i) => (
                    <li key={i}>Check: {c}</li>
                  ))}
                </ul>
              </div>
            )}
          </Card>
          <Card title="Versions">
            <ul className="space-y-1 text-sm">
              {d.versions.map((v) => (
                <li key={String(v["id"])}>
                  <Link prefetch={false} className="underline" href={`/factory/scripts?id=${v["id"]}`}>
                    v{String(v["version"])}
                  </Link>{" "}
                  <StatusBadge s={String(v["status"])} />{" "}
                  <span className="muted text-xs">
                    {ORIGIN[String(v["origin"])] ?? String(v["origin"])} · {fmt(v["createdAt"])} · {String(v["contentHash"]).slice(0, 10)}
                  </span>
                </li>
              ))}
            </ul>
            {d.canWrite && d.ai && (
              <form action={variationAction} className="mt-3 flex gap-2">
                <input type="hidden" name="id" value={String(d.sel!["id"])} />
                <input name="angle" className="field" placeholder="angle for an original variation (optional)" maxLength={120} />
                <button className="btn" type="submit">
                  AI variation
                </button>
              </form>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
