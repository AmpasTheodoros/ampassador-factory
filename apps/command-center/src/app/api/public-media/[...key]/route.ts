import { LocalMediaStore } from "@aaf/factory";
import { mediaStore } from "@aaf/jobs";
import { runtimeEnv } from "@/lib/services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * LOCAL media backend only (dev and tests): serves provider-facing copies of approved videos WITHOUT sign-in, exactly
 * like the public bucket does in hosted mode. Only the public-copy area is reachable, and a copy's path holds a 128-bit
 * random token, so nothing can be listed or guessed. With the Supabase backend this route always answers 404.
 */
export async function GET(req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const { key } = await params;
  const media = mediaStore(runtimeEnv());
  if (!(media instanceof LocalMediaStore)) return new Response("Not found", { status: 404 });
  const k = key.join("/");
  if (!/^[0-9a-f]{32}\/[0-9a-f]{16}\.mp4$/.test(k)) return new Response("Not found", { status: 404 });
  const body = media.readPublic(k);
  if (!body) return new Response("Not found", { status: 404 });
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  const headers = { "content-type": "video/mp4", "accept-ranges": "bytes", "cache-control": "public, max-age=300" };
  if (m && m[1]) {
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
    if (start >= body.length) return new Response(null, { status: 416 });
    return new Response(body.subarray(start, end + 1) as BodyInit, {
      status: 206,
      headers: { ...headers, "content-range": `bytes ${start}-${end}/${body.length}` },
    });
  }
  return new Response(body as BodyInit, { status: 200, headers: { ...headers, "content-length": String(body.length) } });
}
