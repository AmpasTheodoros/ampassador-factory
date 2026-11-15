import nodeFs from "node:fs";
import path from "node:path";
import { FactoryStore, previewFileFor } from "@aaf/factory";
import { mediaRoot } from "@aaf/jobs";
import { withApp } from "@/lib/runtime";
import { runtimeEnv } from "@/lib/services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Streams a cached ElevenLabs take of one script line to a signed-in member of the workspace that owns the project
 * (the project is read under RLS). The file is located from the project's own voice and script, never from the URL;
 * nothing is generated here (generating is the explicit, budgeted preview action).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ projectId: string; beatId: string }> }) {
  const { projectId, beatId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(projectId) || !/^[a-z0-9_-]{1,32}$/.test(beatId)) return new Response("Not found", { status: 404 });
  const file = await withApp(
    (app) => previewFileFor(new FactoryStore(app.store.db), app.workspaceId, projectId, beatId, path.join(mediaRoot(runtimeEnv()), "voice-cache")).catch(() => null),
    { noRedirect: true },
  );
  if (!file) return new Response("Not found", { status: 404 });
  const body = nodeFs.readFileSync(file);
  return new Response(body as BodyInit, { status: 200, headers: { "content-type": "audio/mpeg", "cache-control": "private, no-store", "content-length": String(body.length) } });
}
