import { DomainError } from "@aaf/core";
import { FactoryStore } from "@aaf/factory";
import { mediaStore } from "@aaf/jobs";
import { withApp } from "@/lib/runtime";
import { runtimeEnv } from "@/lib/services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Streams one rendered video to a signed-in member of the workspace that owns it (the render row is read under RLS, so
 * another workspace's id is simply "not found"). The object is located only from the render's stored key, never from the
 * URL. Byte ranges are passed through to storage, so the player can seek. Storage credentials stay on the server.
 */
export async function GET(req: Request, { params }: { params: Promise<{ renderId: string }> }) {
  const { renderId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(renderId)) return new Response("Not found", { status: 404 });
  const row = await withApp((app) => new FactoryStore(app.store.db).getRender(app.workspaceId, renderId), { noRedirect: true });
  if (row === null) return new Response("Unauthorized", { status: 401 });
  if (!row || row["status"] !== "succeeded" || !row["storageKey"]) return new Response("Not found", { status: 404 });
  const media = mediaStore(runtimeEnv());
  if (row["storageBackend"] && row["storageBackend"] !== media.backend)
    return new Response(`This server reads ${media.backend} media; the render is stored in ${row["storageBackend"]}`, { status: 404 });
  let r;
  try {
    r = await media.read(String(row["storageKey"]), req.headers.get("range"));
  } catch (e) {
    return new Response(e instanceof DomainError && e.code === "not_found" ? "Not found" : "Storage unavailable", {
      status: e instanceof DomainError && e.code === "not_found" ? 404 : 502,
    });
  }
  const headers: Record<string, string> = {
    "content-type": String(row["contentType"] ?? "video/mp4"),
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "x-content-sha256": String(row["sha256"]),
    "content-disposition": `inline; filename="aaf-render-v${row["version"]}.mp4"`,
  };
  if (r.status === 416) return new Response(null, { status: 416, headers: { "content-range": `bytes */${r.size}` } });
  const body = r.body!;
  if (r.status === 206)
    return new Response(body as BodyInit, {
      status: 206,
      headers: { ...headers, "content-range": `bytes ${r.start}-${r.end}/${r.size}`, "content-length": String(body.length) },
    });
  return new Response(body as BodyInit, { status: 200, headers: { ...headers, "content-length": String(body.length) } });
}
