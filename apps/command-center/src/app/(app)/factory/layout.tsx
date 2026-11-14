import Link from "next/link";
import { FactoryStore, ResearchStore, approvedVideos } from "@aaf/factory";
import { withApp } from "@/lib/runtime";

export const dynamic = "force-dynamic";

const STEPS = [
  ["research", "Research"],
  ["scripts", "Scripts"],
  ["styles", "Styles"],
  ["production", "Production"],
  ["calendar", "Calendar"],
  ["analytics", "Analytics"],
  ["repurpose", "Repurpose"],
] as const;

/** One studio: every step shares this frame, with live counts so the pipeline reads as one flow. */
export default async function FactoryLayout({ children }: { children: React.ReactNode }) {
  const counts = await withApp(async (app) => {
    const f = new FactoryStore(app.store.db);
    const scripts = await f.listScripts(app.workspaceId);
    const projects = await f.listProjects(app.workspaceId);
    return {
      research: (await new ResearchStore(app.store.db).listConfigs(app.workspaceId)).length,
      scripts: scripts.length,
      styles: (await f.listStyles(app.workspaceId)).length,
      production: projects.filter((p) => p["status"] !== "approved").length,
      calendar: (await approvedVideos(app.store, app.workspaceId)).length,
    } as Record<string, number>;
  });
  return (
    <div>
      <header className="mb-4">
        <h1 className="text-2xl font-semibold">Content Factory</h1>
        <p className="muted mt-1 text-sm">
          Research → script → style → produce → approve → schedule → analyse → repurpose. Nothing is published without its own approval.
        </p>
      </header>
      <nav aria-label="Studio" className="mb-5 flex flex-wrap gap-1 border-b border-[var(--line)] pb-2 text-sm">
        {STEPS.map(([k, label], i) => (
          <Link key={k} href={`/factory/${k}`} className="rounded-md px-3 py-1.5 hover:bg-[var(--line)]">
            <span className="muted mr-1 text-xs">{i + 1}</span>
            {label}
            {counts[k] ? <span className="muted ml-1 text-xs">({counts[k]})</span> : null}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}
