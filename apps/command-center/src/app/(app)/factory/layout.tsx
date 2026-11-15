import { PageTitle } from "@/components/ui";
import { StudioTabs } from "@/components/nav";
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
      <PageTitle
        title="Content Factory"
        sub="Research → script → style → produce → approve → schedule → analyse → repurpose. Nothing is published without its own approval."
      />
      <StudioTabs steps={STEPS} counts={counts} />
      {children}
    </div>
  );
}
