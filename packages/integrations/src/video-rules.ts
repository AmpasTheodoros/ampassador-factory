/**
 * What each network accepts for a video sent through Buffer, from Buffer's Help Center "Sharing videos through Buffer"
 * and "Troubleshooting video uploads in Buffer" (read 2026-11-12). Only values Buffer states are here; a missing value is
 * `undefined` and is not checked (never guessed). Every render is an MP4 with H.264 video and AAC audio, which Buffer
 * names as the safe choice ("Codec: H.264. This is the most important setting").
 *
 * Instagram's aspect ratio is stated two ways (9:16 recommended, 0.01:1-10:1 accepted; elsewhere 4:5-1.91:1 for automatic
 * publishing), so it is not checked; the conflict is recorded in docs/buffer-activation.md.
 */
export interface VideoRule {
  maxBytes?: number;
  minSec?: number;
  maxSec?: number;
  minFps?: number;
  maxFps?: number;
  /** exact aspect ratios accepted (w/h), when the network requires one of them */
  aspects?: number[];
  minSide?: number;
  minWidth?: number;
  minHeight?: number;
}
const MB = 1024 * 1024;
export const VIDEO_RULES: Record<string, VideoRule> = {
  instagram: { maxBytes: 300 * MB, minSec: 3, maxSec: 15 * 60, minFps: 23, maxFps: 60 },
  tiktok: { maxBytes: 1024 * MB, minSec: 3, maxSec: 10 * 60, minFps: 23, maxFps: 60, minSide: 360 },
  linkedin: { maxBytes: 1024 * MB },
  // X: Buffer cites X's own 512 MB limit; third-party tools are capped at about 140 s
  twitter: { maxBytes: 512 * MB, minSec: 0.5, maxSec: 140 },
  youtube: { maxBytes: 10 * 1024 * MB, maxSec: 180, aspects: [1, 9 / 16] },
  facebook: { maxBytes: 1024 * MB, minSec: 3, maxSec: 90, minFps: 24, maxFps: 60, aspects: [9 / 16], minWidth: 540, minHeight: 960 },
};

export interface VideoFacts {
  bytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
}

/** Problems that would make the network refuse this file (empty = nothing known against it). */
export function checkVideoForNetwork(network: string, v: VideoFacts): string[] {
  const p: string[] = [];
  if (v.videoCodec !== "h264") p.push(`video codec is ${v.videoCodec}, Buffer advises H.264`);
  const r = VIDEO_RULES[network === "x" ? "twitter" : network];
  if (!r) return p;
  const name = network === "twitter" || network === "x" ? "X" : network[0]!.toUpperCase() + network.slice(1);
  if (r.maxBytes !== undefined && v.bytes > r.maxBytes) p.push(`${name} accepts videos up to ${Math.round(r.maxBytes / MB)} MB (this is ${(v.bytes / MB).toFixed(1)} MB)`);
  if (r.minSec !== undefined && v.durationSec < r.minSec) p.push(`${name} needs at least ${r.minSec} s (this is ${v.durationSec.toFixed(1)} s)`);
  if (r.maxSec !== undefined && v.durationSec > r.maxSec) p.push(`${name} accepts at most ${r.maxSec} s (this is ${v.durationSec.toFixed(1)} s)`);
  if (r.minFps !== undefined && v.fps < r.minFps) p.push(`${name} needs at least ${r.minFps} fps`);
  if (r.maxFps !== undefined && v.fps > r.maxFps) p.push(`${name} accepts at most ${r.maxFps} fps`);
  if (r.minSide !== undefined && Math.min(v.width, v.height) < r.minSide) p.push(`${name} needs at least ${r.minSide} px on each side`);
  if (r.minWidth !== undefined && v.width < r.minWidth) p.push(`${name} needs at least ${r.minWidth} px wide`);
  if (r.minHeight !== undefined && v.height < r.minHeight) p.push(`${name} needs at least ${r.minHeight} px high`);
  if (r.aspects && !r.aspects.some((a) => Math.abs(v.width / v.height - a) < 0.01))
    p.push(`${name} needs an aspect ratio of ${r.aspects.map((a) => (a === 1 ? "1:1" : a < 1 ? "9:16" : "16:9")).join(" or ")} (this is ${v.width}x${v.height})`);
  return p;
}

/**
 * Checks a provider-facing video URL the way Buffer will fetch it (Buffer "Hosting media": public, direct - no redirect -,
 * HTTPS, stable, no authentication). Sends NO credentials. Returns problems; empty means deliverable.
 */
export async function checkDeliveryUrl(
  url: string,
  expect: { bytes: number },
  o: { fetch?: typeof fetch; allowHttpLocal?: boolean } = {},
): Promise<string[]> {
  const f = o.fetch ?? fetch;
  const p: string[] = [];
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return ["not a URL"];
  }
  const local = /^(localhost|127\.0\.0\.1)$/.test(u.hostname);
  if (u.protocol !== "https:" && !(o.allowHttpLocal && local)) p.push("Buffer needs an HTTPS URL");
  if (u.username || u.password || /token=|signature=|X-Amz-Signature|expires=/i.test(u.search))
    p.push("the URL carries credentials or an expiring signature; Buffer fetches at publish time and advises against signed URLs");
  let r: Response;
  try {
    r = await f(url, { method: "GET", headers: { range: "bytes=0-1023" }, redirect: "manual", signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    return [...p, `not reachable: ${(e as Error).message}`];
  }
  if (r.status >= 300 && r.status < 400) return [...p, `the URL redirects (HTTP ${r.status}); Buffer needs a direct link`];
  if (r.status !== 200 && r.status !== 206) return [...p, `HTTP ${r.status} without credentials`];
  const type = (r.headers.get("content-type") ?? "").toLowerCase();
  if (!type.startsWith("video/mp4")) p.push(`served as "${type || "no content-type"}", not video/mp4`);
  const total = r.status === 206 ? Number(/\/(\d+)$/.exec(r.headers.get("content-range") ?? "")?.[1]) : Number(r.headers.get("content-length"));
  if (Number.isFinite(total) && total > 0 && total !== expect.bytes) p.push(`serves ${total} bytes, the approved file has ${expect.bytes}`);
  const head = new Uint8Array(await r.arrayBuffer()).subarray(4, 8);
  if (Buffer.from(head).toString("ascii") !== "ftyp") p.push("the response does not start like an MP4 file");
  return p;
}
