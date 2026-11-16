import { PageTitle } from "@/components/ui";
import { StudioTabs } from "@/components/nav";
import { FactoryStore, ResearchStore, approvedVideos } from "@aaf/factory";
import { withApp } from "@/lib/runtime";
import { brandContext } from "@/lib/brands";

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
  const { counts, brandName } = await withApp(async (app) => {
    const f = new FactoryStore(app.store.db);
    const { brand } = await brandContext(app);
    const b = String(brand["id"]);
    const scripts = await f.listScripts(app.workspaceId, b);
    const projects = await f.listProjects(app.workspaceId, b);
    const c = {
      research: (await new ResearchStore(app.store.db).listConfigs(app.workspaceId, b)).length,
      scripts: scripts.length,
      styles: (await f.listStyles(app.workspaceId)).length,
      production: projects.filter((p) => p["status"] !== "approved").length,
      calendar: (await approvedVideos(app.store, app.workspaceId)).length,
    } as Record<string, number>;
    return { counts: c, brandName: String(brand["name"]) };
  });
  return (
    <div>
      <PageTitle
        eyebrow={`Content studio · ${brandName}`}
        title="Content Factory"
        sub="Research to repurpose in one flow. Nothing is published without its own approval."
      />
      <StudioTabs steps={STEPS} counts={counts} />
      {children}
    </div>
  );
}
