import { spawnSync } from "node:child_process";
import { DomainError } from "@aaf/core";

/**
 * ffmpeg/ffprobe with argument arrays only (no shell). Found on the PATH unless a boot module (config or the render
 * worker) sets explicit locations; this package never reads the environment itself.
 */
const tools = { ffmpeg: "ffmpeg", ffprobe: "ffprobe", fontDir: undefined as string | undefined };
export function configureMediaTools(t: { ffmpeg?: string; ffprobe?: string; fontDir?: string }) {
  if (t.ffmpeg) tools.ffmpeg = t.ffmpeg;
  if (t.ffprobe) tools.ffprobe = t.ffprobe;
  if (t.fontDir) tools.fontDir = t.fontDir;
}
export const FF = () => tools.ffmpeg;
export const FP = () => tools.ffprobe;
export const configuredFontDir = () => tools.fontDir;

export function ffmpegAvailable(): boolean {
  const r = spawnSync(/*turbopackIgnore: true*/ FF(), ["-hide_banner", "-version"], { encoding: "utf8", timeout: 10_000 });
  return r.status === 0;
}

export function ffmpeg(args: string[], timeoutMs = 600_000) {
  const r = spawnSync(/*turbopackIgnore: true*/ FF(), ["-hide_banner", "-nostdin", "-y", "-v", "error", ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
    timeout: timeoutMs,
  });
  if (r.status !== 0) throw new DomainError("render_failed", `ffmpeg failed: ${(r.stderr || r.error?.message || "").slice(-1200)}`);
  return r;
}

export interface Probe {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  pixFmt: string;
  audioCodec: string | null;
  bytes: number;
}
export function probe(file: string): Probe {
  const r = spawnSync(
    /*turbopackIgnore: true*/ FP(),
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration,size:stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate",
      "-of",
      "json",
      file,
    ],
    { encoding: "utf8" },
  );
  if (r.status !== 0) throw new DomainError("render_failed", `ffprobe failed: ${r.stderr.slice(-300)}`);
  const j = JSON.parse(r.stdout) as {
    format: { duration: string; size: string };
    streams: { codec_type: string; codec_name: string; width?: number; height?: number; pix_fmt?: string; r_frame_rate?: string }[];
  };
  const v = j.streams.find((s) => s.codec_type === "video");
  const a = j.streams.find((s) => s.codec_type === "audio");
  const [n, d] = String(v?.r_frame_rate ?? "0/1")
    .split("/")
    .map(Number);
  return {
    durationSec: Number(j.format.duration),
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    fps: d ? n! / d : 0,
    videoCodec: v?.codec_name ?? "",
    pixFmt: v?.pix_fmt ?? "",
    audioCodec: a?.codec_name ?? null,
    bytes: Number(j.format.size),
  };
}
export const probeDuration = (file: string) => {
  const r = spawnSync(
    /*turbopackIgnore: true*/ FP(),
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
    { encoding: "utf8" },
  );
  const d = Number(r.stdout.trim());
  if (!Number.isFinite(d)) throw new DomainError("render_failed", `could not read duration of ${file}`);
  return d;
};

/** Decodes the whole file: proves it really plays end to end (not just that a header exists). */
export function decodesCleanly(file: string): boolean {
  const r = spawnSync(/*turbopackIgnore: true*/ FF(), ["-hide_banner", "-v", "error", "-i", file, "-f", "null", "-"], {
    encoding: "utf8",
    maxBuffer: 1 << 24,
    timeout: 300_000,
  });
  return r.status === 0 && !r.stderr.trim();
}
