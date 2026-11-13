import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { DomainError } from "@aaf/core";
import { FF, FP, ffmpeg, probe, decodesCleanly, type Probe } from "./ffmpeg";
import { synthesize, estimateWords, type VoiceId, type WordMark } from "./voice";
import { launchChrome, type ChromePage } from "./chrome";
import { CINEMATIC_HTML, CINEMATIC_RUNTIME } from "./cinematic-page";
import { buildStoryboard, type Storyboard } from "../storyboard";
import { beatsOf, wordCount, WORDS_PER_SECOND, type ScriptContent } from "../script";
import { ASPECTS, type StyleParams, type Template } from "../styles";
import {
  checkCinematic,
  shotsFor,
  storyTimeline,
  stillTimesFor,
  samplesFor,
  QUALITY,
  LENSES,
  DOF_APERTURE,
  type CinematicConfig,
  type TimedShot,
  type SfxCue,
  type SfxKind,
} from "../cinematic";

/**
 * Cinematic 3D renderer ("three_cinematic"). A fixed three.js page (render/cinematic-page.ts) draws every frame as a
 * pure function of t with n accumulated sub-frames; one headless Chrome (the same CDP driver as SaaS Demo, GPU on)
 * captures it; frames stream straight into ffmpeg (no frame files). Two encodes:
 *  - master: x264 CRF 12 of the raw frames, kept in the worker's scratch folder (never uploaded);
 *  - delivery: H.264 high profile, yuv420p, AAC 48 kHz, fast-start, sized for the platform and the storage limit.
 * The delivery file is what is uploaded, hashed, approved and published.
 */

/** three.js is served from a pinned copy whose bytes must match these hashes (supply-chain check before each render). */
export const THREE_VERSION = "0.186.1";
const THREE_FILES: Record<string, string> = {
  "three.module.js": "9052042d676cb0fdc1ddfefe193053f34b7ac0513a616fdac4535d49987812ea",
  "three.core.js": "9edde002b066a9a05676a6127f67735b62baf399bdea529f2f7e31657da769e6",
};
let configuredThree: string | undefined;
/** Boot modules may point at the folder holding three/build (AAF_THREE_DIR); otherwise it is found from the cwd. */
export function configureThree(dir: string | undefined) {
  configuredThree = dir;
}
/** The folder with three.module.js and three.core.js, or null. Never trusted without the hash check. */
export function threeBuildDir(): string | null {
  const cands: string[] = [];
  if (configuredThree)
    cands.push(configuredThree, path.join(configuredThree, "build"), path.join(configuredThree, "node_modules/three/build"));
  let d = path.resolve(/*turbopackIgnore: true*/ process.cwd());
  for (let i = 0; i < 6; i++) {
    cands.push(path.join(d, "node_modules/three/build"), path.join(d, "packages/factory/node_modules/three/build"));
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return cands.find((c) => fs.existsSync(path.join(/*turbopackIgnore: true*/ c, "three.module.js"))) ?? null;
}
const sha256File = (f: string) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");
/** true when the pinned three.js is present and unmodified (also used for the worker's capability report) */
export function threeAvailable(): boolean {
  const dir = threeBuildDir();
  if (!dir) return false;
  return Object.entries(THREE_FILES).every(([f, h]) => fs.existsSync(path.join(dir, f)) && sha256File(path.join(dir, f)) === h);
}

export interface CinematicInput {
  dir: string;
  script: ScriptContent;
  template: Template;
  style: StyleParams;
  cinematic: CinematicConfig;
  voice: VoiceId;
  reuseVoiceFrom?: string;
  onStep?: (pct: number, note: string) => Promise<void>;
  fps?: number;
  /** limits (defaults are the worker's) */
  maxSeconds?: number;
  maxHeapMb?: number;
  /** delivery files above this are re-encoded once at a capped bitrate (staging bucket limit is 50 MB) */
  maxDeliveryBytes?: number;
  frameTimeoutMs?: number;
}
export interface CinematicMeta {
  quality: CinematicConfig["quality"];
  samples: number;
  renderScale: number;
  scene: string;
  lens: number;
  lighting: string;
  shots: TimedShot[];
  stillTimes: number[];
  gpu: string;
  frames: number;
  renderSeconds: number;
  secPerFrame: number;
  master: { file: string; bytes: number; sha256: string };
  delivery: { crf: number; bitrateKbps: number; capped: boolean };
  three: string;
  sfx: SfxCue[];
}
export interface CinematicOutput {
  file: string;
  sha256: string;
  probe: Probe & { frames: number };
  storyboard: Storyboard & { cinematic: CinematicMeta };
  voiceSeconds: number;
  reusedBeats: string[];
  frames: number;
  meta: CinematicMeta;
}

export const MAX_FILM_SECONDS = 95;
export const MAX_DELIVERY_BYTES = 48_000_000;

export async function renderCinematic(inp: CinematicInput): Promise<CinematicOutput> {
  const { dir, script, template, style, voice } = inp;
  if (template.renderer !== "three_cinematic")
    throw new DomainError("not_renderable", `${template.name} does not use the Cinematic 3D renderer`);
  const c = checkCinematic(script, inp.cinematic);
  if (!(LENSES as readonly number[]).includes(c.lens)) throw new DomainError("invalid_input", "Unsupported lens");
  const fps = inp.fps ?? 30;
  const q = QUALITY[c.quality];
  const n = samplesFor(c);
  const { w: W, h: H } = ASPECTS[style.aspect];
  const RW = Math.round(W * q.scale),
    RH = Math.round(H * q.scale);
  for (const d of ["voice", "sfx", "three", "stills"]) fs.mkdirSync(path.join(dir, d), { recursive: true });

  // 0. three.js: the pinned copy, hash-checked, copied next to the page
  const tdir = threeBuildDir();
  if (!tdir) throw new DomainError("render_failed", "three.js is not installed on this render worker");
  for (const [f, h] of Object.entries(THREE_FILES)) {
    const src = path.join(tdir, f);
    if (!fs.existsSync(src) || sha256File(src) !== h)
      throw new DomainError("render_failed", `three.js ${f} does not match the pinned ${THREE_VERSION} build`);
    fs.copyFileSync(src, path.join(dir, "three", f));
  }

  // 1. narration per beat with word marks (unchanged beats reuse the previous render's takes)
  const beats = beatsOf(script);
  const measured: Record<string, number> = {};
  const words: Record<string, WordMark[]> = {};
  const reused: string[] = [];
  const prevIdx =
    inp.reuseVoiceFrom && fs.existsSync(path.join(inp.reuseVoiceFrom, "voice", "index.json"))
      ? (JSON.parse(fs.readFileSync(path.join(inp.reuseVoiceFrom, "voice", "index.json"), "utf8")) as Record<
          string,
          { text: string; voice: string; sec: number }
        >)
      : {};
  const index: Record<string, { text: string; voice: string; sec: number }> = {};
  let k = 0;
  for (const b of beats) {
    await inp.onStep?.(3 + Math.round((12 * k++) / beats.length), `narration ${b.id}`);
    const out = path.join(dir, "voice", `${b.id}.wav`);
    const wj = out.replace(/\.wav$/, ".words.json");
    const old = prevIdx[b.id];
    const oldDir = inp.reuseVoiceFrom ? path.join(inp.reuseVoiceFrom, "voice") : "";
    if (old && old.text === b.voice && old.voice === voice && fs.existsSync(path.join(oldDir, `${b.id}.wav`))) {
      fs.copyFileSync(path.join(oldDir, `${b.id}.wav`), out);
      if (fs.existsSync(path.join(oldDir, `${b.id}.words.json`))) fs.copyFileSync(path.join(oldDir, `${b.id}.words.json`), wj);
      measured[b.id] = old.sec;
      reused.push(b.id);
    } else
      measured[b.id] = await synthesize(voice, script.language, b.voice, out, Math.max(1.6, wordCount(b.voice) / WORDS_PER_SECOND), {
        words: true,
      });
    const wf = fs.existsSync(wj) ? (JSON.parse(fs.readFileSync(wj, "utf8")) as { words: WordMark[] }) : null;
    words[b.id] = wf?.words ?? estimateWords(b.voice, measured[b.id]!);
    index[b.id] = { text: b.voice, voice, sec: measured[b.id]! };
  }
  fs.writeFileSync(path.join(dir, "voice", "index.json"), JSON.stringify(index, null, 1));
  const sb = buildStoryboard(script, style, measured);
  const total = sb.total;
  const maxSec = inp.maxSeconds ?? MAX_FILM_SECONDS;
  if (total > maxSec)
    throw new DomainError("invalid_input", `The film would be ${total.toFixed(1)} s; Cinematic 3D renders at most ${maxSec} s`);

  // 2. storyboard -> timed shots -> one story timeline that both picture and sound read
  const chosen = shotsFor(script, c);
  const shots: TimedShot[] = sb.scenes.map((sc, i) => ({ ...chosen[i]!, beatId: sc.id, index: i, start: sc.start, end: sc.end }));
  const tl = storyTimeline(shots, total);
  const cta = beats[beats.length - 1]!.onScreen || script.title;
  const data = {
    W,
    H,
    scale: q.scale,
    fps,
    total,
    lensMm: c.lens,
    lighting: c.lighting,
    dofAperture: DOF_APERTURE[c.dof],
    accent: style.accent,
    accent2: c.accent2,
    font: style.font,
    captions: style.captions,
    exposure: 1,
    grain: c.quality === "preview" ? 0 : 0.014,
    cta: cta.slice(0, 60),
    contextLabels: c.contextLabels,
    approverLabel: c.approverLabel,
    shots: shots.map((s) => ({ start: s.start, end: s.end, subject: s.subject, camera: s.camera, onScreen: sb.scenes[s.index]!.onScreen })),
    events: tl.events,
    words: sb.scenes.flatMap((sc, s) =>
      (words[sc.id] ?? []).map((m) => ({ s, w: m.word, a: +(sc.start + m.start).toFixed(3), b: +(sc.start + m.end).toFixed(3) })),
    ),
  };
  fs.writeFileSync(path.join(dir, "film-data.js"), `window.FILM = ${JSON.stringify(data)};`, "utf8");
  fs.writeFileSync(path.join(dir, "film.html"), CINEMATIC_HTML, "utf8");
  fs.writeFileSync(path.join(dir, "film.js"), CINEMATIC_RUNTIME, "utf8");
  fs.writeFileSync(path.join(dir, "storyboard.json"), JSON.stringify({ ...sb, shots, timeline: tl }, null, 1));
  fs.writeFileSync(path.join(dir, "script.json"), JSON.stringify(script, null, 1));
  fs.writeFileSync(path.join(dir, "style.json"), JSON.stringify({ template: template.id, ...style, cinematic: c, voice }, null, 1));

  // 3. frames -> master (stills: each chosen time held for q.holdSec)
  const stillTimes = c.quality === "stills" ? stillTimesFor(shots, c, total) : [];
  const frameTimes =
    c.quality === "stills"
      ? stillTimes.flatMap((t) => Array.from({ length: Math.round(q.holdSec * fps) }, () => t))
      : Array.from({ length: Math.round(total * fps) }, (_, i) => i / fps);
  const filmSeconds = frameTimes.length / fps;
  const master = path.join(dir, "master.mp4");
  const t0 = Date.now();
  const gpu = await renderFrames({
    dir,
    W: RW,
    H: RH,
    fps,
    times: frameTimes,
    n,
    master,
    stillsDir: c.quality === "stills" ? path.join(dir, "stills") : undefined,
    onStep: inp.onStep,
    maxHeapMb: inp.maxHeapMb ?? 1536,
    frameTimeoutMs: inp.frameTimeoutMs ?? 90_000,
  });
  const renderSeconds = (Date.now() - t0) / 1000;

  // 4. sound: narration at its scene times, a generated music bed ducked under it, one effect per visible action
  await inp.onStep?.(84, "mixing sound");
  const mix = path.join(dir, "mix.wav");
  if (c.quality === "stills")
    ffmpeg(["-f", "lavfi", "-i", `anullsrc=r=48000:cl=stereo`, "-t", filmSeconds.toFixed(3), "-c:a", "pcm_s16le", mix]);
  else mixSound(dir, sb, total, c, c.sfx ? tl.sfx : []);

  // 5. delivery encode
  await inp.onStep?.(90, "encoding delivery file");
  const file = path.join(dir, "video.mp4");
  // setparams writes the bt709 tags into the stream itself (the -color_* output options alone left them "unknown")
  const tags = "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv";
  const scaleUp = ["-vf", `${q.scale !== 1 ? `scale=${W}:${H}:flags=lanczos,` : ""}format=yuv420p,${tags}`];
  const encode = (rate: string[]) =>
    ffmpeg(
      [
        "-i",
        master,
        "-i",
        mix,
        "-map",
        "0:v",
        "-map",
        "1:a",
        ...scaleUp,
        "-c:v",
        "libx264",
        "-preset",
        "slow",
        ...rate,
        "-profile:v",
        "high",
        "-pix_fmt",
        "yuv420p",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-colorspace",
        "bt709",
        "-color_range",
        "tv",
        "-r",
        String(fps),
        // pad the sound to the picture: the audio stream must cover every frame (the -t below ends both together)
        "-af",
        "apad",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-t",
        filmSeconds.toFixed(3),
        "-movflags",
        "+faststart",
        file,
      ],
      1_800_000,
    );
  // quality first: CRF from the preset, with an x264 VBV cap so grain-heavy shots cannot spike the size
  encode(["-crf", String(q.crf), "-maxrate", "16M", "-bufsize", "32M"]);
  // only a file over the storage limit is re-encoded, once, at the average bitrate that fits (recorded as capped)
  const limit = inp.maxDeliveryBytes ?? MAX_DELIVERY_BYTES;
  let capped = false;
  if (fs.statSync(file).size > limit) {
    const kbps = Math.max(300, Math.floor((limit * 0.94 * 8) / filmSeconds / 1000) - 192);
    encode(["-b:v", `${kbps}k`, "-maxrate", `${Math.round(kbps * 1.4)}k`, "-bufsize", `${kbps * 2}k`]);
    capped = true;
    if (fs.statSync(file).size > limit)
      throw new DomainError("render_failed", `The delivery file is still above ${Math.round(limit / 1e6)} MB after a bitrate cap`);
  }
  const pr = probe(file);
  const frames = countFrames(file);
  const expected = frameTimes.length;
  if (
    pr.width !== W ||
    pr.height !== H ||
    pr.videoCodec !== "h264" ||
    pr.pixFmt !== "yuv420p" ||
    pr.audioCodec !== "aac" ||
    Math.abs(frames - expected) > 1 ||
    Math.abs(pr.durationSec - filmSeconds) > 0.1
  )
    throw new DomainError(
      "render_failed",
      `Render check failed: ${pr.width}x${pr.height} ${pr.videoCodec}/${pr.pixFmt}/${pr.audioCodec} ${frames} frames ${pr.durationSec.toFixed(2)}s (expected ${W}x${H}, ${expected} frames, ${filmSeconds.toFixed(2)}s)`,
    );
  if (!decodesCleanly(file)) throw new DomainError("render_failed", "The rendered file does not decode cleanly");
  const sha256 = sha256File(file);
  const meta: CinematicMeta = {
    quality: c.quality,
    samples: n,
    renderScale: q.scale,
    scene: c.scene,
    lens: c.lens,
    lighting: c.lighting,
    shots,
    stillTimes,
    gpu,
    frames,
    renderSeconds: Math.round(renderSeconds),
    secPerFrame: +(renderSeconds / Math.max(1, c.quality === "stills" ? stillTimes.length : expected)).toFixed(3),
    master: { file: "master.mp4", bytes: fs.statSync(master).size, sha256: sha256File(master) },
    delivery: { crf: q.crf, bitrateKbps: Math.round((pr.bytes * 8) / pr.durationSec / 1000), capped },
    three: THREE_VERSION,
    sfx: c.sfx && c.quality !== "stills" ? tl.sfx : [],
  };
  fs.writeFileSync(path.join(dir, "render.json"), JSON.stringify(meta, null, 1));
  return {
    file,
    sha256,
    probe: { ...pr, frames },
    storyboard: { ...sb, cinematic: meta },
    voiceSeconds: Object.values(measured).reduce((a, b) => a + b, 0),
    reusedBeats: reused,
    frames,
    meta,
  };
}

/** Exact decoded frame count (packet count of the video stream). */
export function countFrames(file: string): number {
  const r = spawnSync(
    /*turbopackIgnore: true*/ FP(),
    ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", file],
    {
      encoding: "utf8",
      timeout: 120_000,
    },
  );
  return Number(r.stdout.trim().replace(/,+$/, "")) || 0;
}

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript" };
/** Serves the render folder on 127.0.0.1: only .html/.js, no listing, no path escape, no cache. */
function serve(dir: string) {
  const root = path.resolve(dir);
  const server = http.createServer((req, res) => {
    const f = path.resolve(root, "." + decodeURIComponent((req.url ?? "/").split("?")[0]!));
    if (!f.startsWith(root + path.sep) || !TYPES[path.extname(f)] || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(f)]!, "cache-control": "no-store" });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise<{ base: string; close: () => void }>((r) =>
    server.listen(0, "127.0.0.1", () =>
      r({
        base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
        close: () => {
          server.closeAllConnections();
          server.close();
        },
      }),
    ),
  );
}

const withTimeout = <T>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([
    p,
    new Promise<T>((_, rej) =>
      setTimeout(() => rej(new DomainError("render_failed", `${what} took longer than ${Math.round(ms / 1000)} s`)), ms),
    ),
  ]);

/** Opens the film page and waits until three.js compiled every shader. Rejects on any page or shader error. */
export async function openFilm(dir: string, W: number, H: number): Promise<{ page: ChromePage; close: () => Promise<void>; gpu: string }> {
  const srv = await serve(dir);
  let page: ChromePage | undefined;
  try {
    page = await launchChrome({ width: W, height: H, gpu: true, jsHeapMb: 2048 });
    await page.goto(srv.base + "film.html");
    await page.waitFor("window.ready === true", 120_000);
    const errs = page.logs.filter((l) => /error|exception/i.test(l.type) || /Shader Error|THREE\.WebGLProgram/i.test(l.text ?? ""));
    if (errs.length) throw new DomainError("render_failed", `page error: ${String(errs[0]!.text).slice(0, 400)}`);
    const gpu = String(await page.eval("window.gpu"));
    const p = page;
    return {
      page: p,
      gpu,
      close: async () => {
        await p.close();
        srv.close();
      },
    };
  } catch (e) {
    await page?.close();
    srv.close();
    throw e;
  }
}

async function renderFrames(o: {
  dir: string;
  W: number;
  H: number;
  fps: number;
  times: number[];
  n: number;
  master: string;
  stillsDir?: string;
  onStep?: CinematicInput["onStep"];
  maxHeapMb: number;
  frameTimeoutMs: number;
}): Promise<string> {
  await o.onStep?.(16, "starting the 3D renderer");
  const film = await openFilm(o.dir, o.W, o.H);
  // frames stream into ffmpeg as JPEG (q 95 measured visually lossless here after the grade's grain; see docs)
  const ff: ChildProcess = spawn(
    /*turbopackIgnore: true*/ FF(),
    [
      "-hide_banner",
      "-nostdin",
      "-y",
      "-v",
      "error",
      "-f",
      "image2pipe",
      "-framerate",
      String(o.fps),
      "-c:v",
      "mjpeg",
      "-i",
      "-",
      "-vf",
      "scale=in_range=pc:out_range=tv,format=yuv420p",
      "-color_range",
      "tv",
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "12",
      "-pix_fmt",
      "yuv420p",
      "-r",
      String(o.fps),
      o.master,
    ],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  let ffErr = "";
  ff.stderr!.on("data", (d: Buffer) => (ffErr = (ffErr + d.toString()).slice(-2000)));
  const ffDone = new Promise<number>((r) => ff.once("close", (code) => r(code ?? 1)));
  let last = -1;
  let shot: Buffer | null = null;
  try {
    const t0 = Date.now();
    for (let i = 0; i < o.times.length; i++) {
      const t = o.times[i]!;
      if (t !== last) {
        await withTimeout(film.page.eval(`window.renderAt(${t.toFixed(5)}, ${o.n})`), o.frameTimeoutMs, `frame ${i}`);
        shot = await withTimeout(film.page.shot("jpeg", 95), o.frameTimeoutMs, `capture ${i}`);
        if (o.stillsDir) fs.writeFileSync(path.join(o.stillsDir, `t${t.toFixed(3).padStart(7, "0")}.jpg`), shot);
        last = t;
      }
      if (ff.exitCode !== null) throw new DomainError("render_failed", `encoder stopped: ${ffErr.slice(-400)}`);
      if (!ff.stdin!.write(shot!)) await new Promise((r) => ff.stdin!.once("drain", r));
      if (i % 15 === 0) {
        const done = i / o.times.length;
        const left = i ? (((Date.now() - t0) / i) * (o.times.length - i)) / 1000 : 0;
        await o.onStep?.(18 + Math.round(64 * done), `frames ${i}/${o.times.length}${i ? `, about ${Math.ceil(left / 60)} min left` : ""}`);
      }
      if (i % 60 === 0) {
        const heap = Number(await film.page.eval("window.heapMb()"));
        if (heap > o.maxHeapMb) throw new DomainError("render_failed", `3D page used ${heap} MB of memory (limit ${o.maxHeapMb} MB)`);
      }
    }
    ff.stdin!.end();
    const code = await withTimeout(ffDone, 600_000, "master encode");
    if (code !== 0) throw new DomainError("render_failed", `master encode failed: ${ffErr.slice(-600)}`);
    return film.gpu;
  } finally {
    if (ff.exitCode === null) {
      try {
        ff.stdin!.destroy();
        ff.kill();
      } catch {
        /* gone */
      }
    }
    await film.close();
  }
}

/** Renders single frames (Studio stills, the seek test). Writes JPEGs and returns their paths. */
export async function cinematicStills(dir: string, times: number[], n: number): Promise<string[]> {
  const data = fs.readFileSync(path.join(dir, "film-data.js"), "utf8");
  const m = /"W":(\d+),"H":(\d+),"scale":([\d.]+)/.exec(data);
  const s = Number(m?.[3] ?? 1);
  const film = await openFilm(dir, Math.round(Number(m?.[1] ?? 1080) * s), Math.round(Number(m?.[2] ?? 1920) * s));
  try {
    const out: string[] = [];
    for (const t of times) {
      await film.page.eval(`window.renderAt(${t.toFixed(5)}, ${n})`);
      const f = path.join(dir, `seek-${t.toFixed(3)}.png`);
      fs.writeFileSync(f, await film.page.shot("png"));
      out.push(f);
    }
    return out;
  } finally {
    await film.close();
  }
}

// ---------------------------------------------------------------------------------------------------- sound design
/**
 * Every sound is generated in code from ffmpeg expressions: no samples, so no licence question. Each effect carries
 * energy in the 1-8 kHz band (phone speakers play almost nothing below 200 Hz).
 */
const SFX: Record<SfxKind, { d: number; expr: string; af: string; db: number }> = {
  drop: { d: 0.16, expr: "(random(0)*2-1)*exp(-t*48)+0.35*sin(2*PI*210*t)*exp(-t*38)", af: "highpass=f=700,lowpass=f=7000", db: -9 },
  whoosh: { d: 0.6, expr: "(random(0)*2-1)*pow(sin(PI*t/0.6),2)", af: "bandpass=f=3400:width_type=o:w=1.6,highpass=f=900", db: -11 },
  scan: { d: 1.25, expr: "0.5*sin(2*PI*(700*t+520*t*t))*sin(PI*t/1.25)*(0.75+0.25*sin(2*PI*14*t))", af: "highpass=f=400", db: -17 },
  tick: { d: 0.07, expr: "sin(2*PI*2600*t)*exp(-t*85)", af: "highpass=f=1200", db: -13 },
  pop: { d: 0.28, expr: "sin(2*PI*(380*t+620*(1-exp(-t*28))/28))*exp(-t*16)", af: "highpass=f=250", db: -10 },
  stamp: { d: 0.35, expr: "0.9*sin(2*PI*95*t)*exp(-t*24)+0.8*(random(0)*2-1)*exp(-t*110)", af: "highpass=f=80", db: -8 },
  chime: {
    d: 1.8,
    expr: "0.5*sin(2*PI*880*t)*exp(-t*2.6)+0.34*sin(2*PI*1318.51*t)*exp(-t*3.2)+0.22*sin(2*PI*1760*t)*exp(-t*4.4)+0.12*sin(2*PI*2637*t)*exp(-t*6)",
    af: "highpass=f=300",
    db: -12,
  },
};
const PAD =
  "0.18*sin(2*PI*130.81*t)*(0.7+0.3*sin(2*PI*0.09*t))+0.13*sin(2*PI*196*t)*(0.7+0.3*sin(2*PI*0.06*t+1))+0.11*sin(2*PI*261.63*t)+0.07*sin(2*PI*329.63*t)*(0.6+0.4*sin(2*PI*0.05*t+2))+0.05*sin(2*PI*392*t)";
const PULSE = `(${PAD})*(0.72+0.28*pow(cos(PI*1.6667*t),8))+0.05*sin(2*PI*523.25*t)*pow(cos(PI*1.6667*t),16)`;

function mixSound(dir: string, sb: Storyboard, total: number, c: CinematicConfig, cues: SfxCue[]) {
  const T = total.toFixed(3);
  const kinds = [...new Set(cues.map((q) => q.kind))];
  for (const k of kinds) {
    const s = SFX[k];
    ffmpeg([
      "-f",
      "lavfi",
      "-i",
      `aevalsrc='${s.expr}':s=48000:d=${s.d}`,
      "-af",
      `${s.af},afade=t=out:st=${(s.d * 0.8).toFixed(3)}:d=${(s.d * 0.2).toFixed(3)},volume=${s.db}dB`,
      "-ac",
      "2",
      "-c:a",
      "pcm_s16le",
      path.join(dir, "sfx", `${k}.wav`),
    ]);
  }
  const inputs: string[] = [];
  const chains: string[] = [];
  const voiceLabels: string[] = [];
  sb.scenes.forEach((sc, i) => {
    inputs.push("-i", path.join(dir, "voice", `${sc.id}.wav`));
    chains.push(`[${i}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${Math.round(sc.start * 1000)}:all=1[v${i}]`);
    voiceLabels.push(`[v${i}]`);
  });
  chains.push(`${voiceLabels.join("")}amix=inputs=${voiceLabels.length}:normalize=0:dropout_transition=0,apad,atrim=0:${T}[vo]`);
  const fxLabels: string[] = [];
  cues.forEach((q, j) => {
    const i = inputs.length / 2;
    inputs.push("-i", path.join(dir, "sfx", `${q.kind}.wav`));
    chains.push(`[${i}:a]adelay=${Math.round(q.at * 1000)}:all=1,apad,atrim=0:${T}[f${j}]`);
    fxLabels.push(`[f${j}]`);
  });
  if (fxLabels.length)
    chains.push(`${fxLabels.join("")}amix=inputs=${fxLabels.length}:normalize=0:dropout_transition=0,alimiter=limit=0.32:level=false[fx]`);
  const bed = c.music === "soft_pad" ? PAD : c.music === "pulse_bed" ? PULSE : null;
  if (bed) {
    chains.push(
      `aevalsrc='${bed}':s=48000:d=${T},lowpass=f=1400,highpass=f=90,afade=t=in:d=1.2,afade=t=out:st=${Math.max(0, total - 1.6).toFixed(3)}:d=1.6,volume=${c.musicDb}dB,aformat=channel_layouts=stereo[m]`,
      `[vo]asplit[v1][vk]`,
      `[m][vk]sidechaincompress=threshold=0.015:ratio=6:attack=15:release=450[duck]`,
    );
  }
  const parts = [bed ? "[v1]" : "[vo]", ...(bed ? ["[duck]"] : []), ...(fxLabels.length ? ["[fx]"] : [])];
  chains.push(
    `${parts.join("")}amix=inputs=${parts.length}:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,apad,atrim=0:${T}[aout]`,
  );
  fs.writeFileSync(path.join(dir, "audio.txt"), chains.join(";\n"), "utf8");
  fs.writeFileSync(path.join(dir, "sfx", "cues.json"), JSON.stringify(cues, null, 1));
  ffmpeg(
    [
      ...inputs,
      "-/filter_complex",
      path.join(dir, "audio.txt"),
      "-map",
      "[aout]",
      "-ac",
      "2",
      "-c:a",
      "pcm_s16le",
      "-t",
      T,
      path.join(dir, "mix.wav"),
    ],
    900_000,
  );
}

/**
 * Launches the render browser once and reports its WebGL2 renderer string, or null without WebGL2. The worker calls it
 * at start, so it advertises `three_cinematic` only when it can really draw the film (a software rasterizer such as
 * SwiftShader is reported by name: it renders, slowly).
 */
export async function probeWebGL(): Promise<string | null> {
  let page: ChromePage | undefined;
  try {
    page = await launchChrome({ width: 64, height: 64, gpu: true });
    await page.goto("about:blank");
    const r = await page.eval<string | null>(
      "(() => { const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return null; const x = gl.getExtension('WEBGL_debug_renderer_info'); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'webgl2'; })()",
    );
    return r ?? null;
  } catch {
    return null;
  } finally {
    await page?.close();
  }
}

let webglCache: Promise<string | null> | undefined;
/** probeWebGL once per process (the local in-process runtime's Studio page asks on every load). */
export const localWebGL = () => (webglCache ??= probeWebGL());
