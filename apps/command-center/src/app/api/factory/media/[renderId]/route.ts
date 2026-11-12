import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { FactoryStore, mediaPath } from "@aaf/factory";
import { mediaRoot } from "@aaf/jobs";
import { withApp } from "@/lib/runtime";
import { runtimeEnv } from "@/lib/services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Streams one rendered video to a signed-in member of the workspace that owns it. The file is located only from the
 * render's stored key (never from the URL), and only `video.mp4` inside that folder is served. Supports Range requests
 * so the browser player can seek.
 */
export async function GET(req: Request, { params }: { params: Promise<{ renderId: string }> }) {
  const { renderId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(renderId)) return new Response("Not found", { status: 404 });
  const row = await withApp((app) => new FactoryStore(app.store.db).getRender(app.workspaceId, renderId), { noRedirect: true });
  if (row === null) return new Response("Unauthorized", { status: 401 });
  if (!row || row["status"] !== "succeeded" || !row["storageKey"]) return new Response("Not found", { status: 404 });
  const file = path.join(mediaPath(mediaRoot(runtimeEnv()), String(row["storageKey"])), "video.mp4");
  if (!fs.existsSync(file))
    return new Response("The file is not on this server (renders are stored where they were made)", { status: 404 });
  const size = fs.statSync(file).size;
  const headers: Record<string, string> = {
    "content-type": "video/mp4",
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "x-content-sha256": String(row["sha256"]),
    "content-disposition": `inline; filename="aaf-render-v${row["version"]}.mp4"`,
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    const body = Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream;
    return new Response(body, {
      status: 206,
      headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, {
    status: 200,
    headers: { ...headers, "content-length": String(size) },
  });
}
