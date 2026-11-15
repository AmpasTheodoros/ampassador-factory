import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DomainError } from "@aaf/core";
import { ffmpeg, probe, decodesCleanly, type Probe } from "./ffmpeg";
import { synthesize, estimateWords, type WordMark } from "./voice";
import { synthesizeEleven, type ElevenConfig, type ElevenContext } from "./elevenlabs";
import { serve, renderFrames } from "./saas-demo";
import { launchChrome } from "./chrome";
import { beatsOf, wordCount, WORDS_PER_SECOND, type ScriptContent } from "../script";
import { ComposerConfig, AAF_DESIGN } from "../composer/model";
import { checkStoryboard, blocking, type GateFinding } from "../composer/gates";
import { COMPOSER_PAGE } from "../composer/page";
import { buildStoryboard, type Storyboard } from "../storyboard";
import type { StyleParams } from "../styles";

/**
 * Visual Composer renderer ("chrome_composer"). Reuses the SaaS Demo machinery: the page server on 127.0.0.1, the
 * headless Chrome frame loop, the per-beat narration with word marks, the ducked pad, loudness normalisation and the
 * encode/probe/decode checks. What is new is the scene model (composer/model.ts) and the page (composer/page.ts).
 *
 * Voice: "local_windows" or "none" go through voice.ts; "elevenlabs" goes through elevenlabs.ts and never falls back
 * to another voice: a missing key or an unapproved character budget fails the render with the reason.
 */
export type ComposerVoice = { kind: "local_windows" } | { kind: "none" } | { kind: "elevenlabs"; config: ElevenConfig; ctx: ElevenContext };

export interface ComposerInput {
  dir: string;
  script: ScriptContent;
  composer: ComposerConfig;
  /** local files for composer.screens[i].key */
  screenFiles: Record<string, string>;
  voice: ComposerVoice;
  /** the project style: when given, the classic storyboard is also returned (critique, timeline views) */
  style?: StyleParams;
  /** render even when the storyboard is not approved (previews) */
  preview?: boolean;
  onStep?: (pct: number, note: string) => Promise<void>;
  fps?: number;
}
export interface ComposerOutput {
  file: string;
  sha256: string;
  probe: Probe;
  total: number;
  scenes: { id: string; type: string; beat: string; start: number; end: number }[];
  gates: GateFinding[];
  voiceSeconds: number;
  voiceChars: number;
  cachedTakes: number;
  wordTiming: "measured" | "estimated" | "mixed";
  frames: number;
  /** classic beat timeline (only when `style` was given) */
  storyboard: Storyboard | null;
  beatSeconds: Record<string, number>;
}

const IMG = /\.(png|jpe?g|webp)$/i;
const LEAD_IN = 0.25;
const END_HOLD = 1.4;

export async function renderComposer(inp: ComposerInput): Promise<ComposerOutput> {
  const { dir, script } = inp;
  const comp = ComposerConfig.parse(inp.composer);
  const gates = checkStoryboard(comp, script);
  const blocks = blocking(gates);
  if (blocks.length) throw new DomainError("invalid_input", `Storyboard is not ready: ${blocks.map((b) => b.message).join("; ")}`);
  if (!inp.preview && !comp.approvedAt) throw new DomainError("bad_state", "Approve the storyboard before the final render");
  const fps = inp.fps ?? 30;
  const W = 1080;
  const H = 1920;
  for (const d of ["voice", "screens", "frames"]) fs.mkdirSync(path.join(dir, d), { recursive: true });

  const screens = comp.screens.map((s, i) => {
    const src = inp.screenFiles[s.key];
    if (!src || !fs.existsSync(src)) throw new DomainError("render_failed", `Screenshot ${i + 1} is missing on the worker`);
    const ext = (IMG.exec(src)?.[1] ?? "png").toLowerCase().replace("jpeg", "jpg");
    const name = `s${i}.${ext}`;
    fs.copyFileSync(src, path.join(dir, "screens", name));
    return { src: `screens/${name}`, width: s.width, height: s.height };
  });

  // 1. narration per beat
  const beats = beatsOf(script);
  const secs: Record<string, number> = {};
  const words: Record<string, WordMark[]> = {};
  const timings = new Set<string>();
  let chars = 0;
  let cachedTakes = 0;
  let n = 0;
  for (const b of beats) {
    await inp.onStep?.(2 + Math.round((28 * n++) / beats.length), `narration ${b.id}`);
    const out = path.join(dir, "voice", `${b.id}.wav`);
    const est = Math.max(1.4, wordCount(b.voice) / WORDS_PER_SECOND);
    if (inp.voice.kind === "elevenlabs") {
      const r = await synthesizeEleven(b.voice, out, inp.voice.config, inp.voice.ctx);
      secs[b.id] = r.sec;
      chars += r.cached ? 0 : r.chars;
      if (r.cached) cachedTakes++;
    } else secs[b.id] = await synthesize(inp.voice.kind, script.language, b.voice, out, est, { words: true });
    const wj = out.replace(/\.wav$/, ".words.json");
    const wf = fs.existsSync(wj) ? (JSON.parse(fs.readFileSync(wj, "utf8")) as { timing: string; words: WordMark[] }) : null;
    words[b.id] = wf?.words ?? estimateWords(b.voice, secs[b.id]!);
    timings.add(wf?.timing ?? "estimated");
  }

  // 2. timeline: beats in order with a breathing gap; scenes split their beat by weight; the last beat holds the end card
  let t = LEAD_IN;
  const beatAt: Record<string, { start: number; end: number }> = {};
  beats.forEach((b, i) => {
    const end = t + secs[b.id]! + (i === beats.length - 1 ? END_HOLD : comp.beatGap);
    beatAt[b.id] = { start: t, end };
    t = end;
  });
  const total = +t.toFixed(3);
  const scenes = comp.scenes.map((s) => ({ ...s, start: 0, end: 0 }));
  for (const b of beats) {
    const own = scenes.filter((s) => s.beat === b.id);
    const w = own.reduce((a, s) => a + s.weight, 0);
    let cur = b === beats[0] ? 0 : beatAt[b.id]!.start;
    const span = beatAt[b.id]!.end - cur;
    for (const s of own) {
      s.start = +cur.toFixed(3);
      cur += (span * s.weight) / w;
      s.end = +cur.toFixed(3);
    }
  }
  scenes.sort((a, b) => a.start - b.start);

  // captions: chunks of up to 4 words or to punctuation, absolute times
  const capWords: { w: string; a: number; b: number; chunk: number; chunkStart: number; chunkEnd: number }[] = [];
  let chunk = 0;
  for (const b of beats) {
    const base = beatAt[b.id]!.start;
    let cur: typeof capWords = [];
    const flush = () => {
      if (!cur.length) return;
      const a = cur[0]!.a;
      const e = cur.at(-1)!.b;
      for (const x of cur) Object.assign(x, { chunkStart: a, chunkEnd: e });
      capWords.push(...cur);
      cur = [];
      chunk++;
    };
    for (const m of words[b.id] ?? []) {
      cur.push({ w: m.word, a: +(base + m.start).toFixed(3), b: +(base + m.end).toFixed(3), chunk, chunkStart: 0, chunkEnd: 0 });
      if (cur.length >= 4 || /[.!?,;:]$/.test(m.word) || cur.map((x) => x.w).join(" ").length > 26) flush();
    }
    flush();
  }

  const data = {
    total,
    design: AAF_DESIGN,
    captions: true,
    screens,
    words: capWords,
    scenes: scenes.map((s) => ({
      id: s.id, type: s.type, beat: s.beat, start: s.start, end: s.end, message: s.message, layout: s.layout, motion: s.motion,
      transition: s.transition, accent: s.accent, captions: s.captions, params: s.params, disclosure: s.disclosure, disclosureText: s.disclosureText,
    })),
  };
  fs.writeFileSync(path.join(dir, "comp-data.js"), `window.COMP = ${JSON.stringify(data)};`, "utf8");
  fs.writeFileSync(path.join(dir, "composer.html"), COMPOSER_PAGE, "utf8");
  fs.writeFileSync(path.join(dir, "storyboard.json"), JSON.stringify({ ...comp, timeline: data.scenes.map(({ id, type, beat, start, end }) => ({ id, type, beat, start, end })) }, null, 1));
  fs.writeFileSync(path.join(dir, "script.json"), JSON.stringify(script, null, 1));

  // 3. frames
  const frames = Math.round(total * fps);
  await renderFrames(dir, W, H, fps, frames, inp.onStep, "composer.html");

  // 4. audio: each beat's voice at its start, optional ducked pad, -14 LUFS
  await inp.onStep?.(82, "mixing audio");
  const T = total.toFixed(3);
  const ins = beats.flatMap((b) => ["-i", path.join(dir, "voice", `${b.id}.wav`)]);
  const delays = beats.map((b, i) => `[${i}:a]adelay=${Math.round(beatAt[b.id]!.start * 1000)}:all=1[a${i}]`).join(";");
  const voiceMix = `${delays};${beats.map((_, i) => `[a${i}]`).join("")}amix=inputs=${beats.length}:normalize=0:dropout_transition=0,apad,atrim=0:${T}[vo]`;
  const pad =
    "0.18*sin(2*PI*98*t)*(0.7+0.3*sin(2*PI*0.09*t))+0.12*sin(2*PI*146.83*t)*(0.7+0.3*sin(2*PI*0.06*t+1))+0.08*sin(2*PI*196*t)+0.05*sin(2*PI*246.94*t)*(0.6+0.4*sin(2*PI*0.05*t+2))";
  const graph =
    comp.music === "soft_pad"
      ? `${voiceMix};aevalsrc='${pad}':s=48000:d=${T},lowpass=f=900,afade=t=in:d=1.2,afade=t=out:st=${Math.max(0, total - 1.8).toFixed(3)}:d=1.8,volume=${comp.musicDb}dB[m];[vo]asplit[v1][v2];[m][v2]sidechaincompress=threshold=0.015:ratio=6:attack=15:release=450[duck];[v1][duck]amix=inputs=2:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`
      : `${voiceMix};[vo]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`;
  fs.writeFileSync(path.join(dir, "audio.txt"), graph, "utf8");
  ffmpeg([...ins, "-/filter_complex", path.join(dir, "audio.txt"), "-map", "[aout]", "-ac", "2", "-c:a", "pcm_s16le", "-t", T, path.join(dir, "mix.wav")]);

  // 5. encode + checks (same as SaaS Demo)
  await inp.onStep?.(88, "encoding");
  const file = path.join(dir, "video.mp4");
  ffmpeg([
    "-framerate", String(fps), "-i", path.join(dir, "frames", "f%05d.jpg"),
    "-i", path.join(dir, "mix.wav"),
    "-map", "0:v", "-map", "1:a",
    "-vf", "scale=in_range=pc:out_range=tv,format=yuv420p", "-color_range", "tv",
    "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-r", String(fps),
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
    "-t", T, "-movflags", "+faststart", file,
  ]);
  const pr = probe(file);
  if (pr.width !== W || pr.height !== H || !pr.audioCodec || pr.videoCodec !== "h264" || pr.pixFmt !== "yuv420p" || Math.abs(pr.durationSec - total) > 0.6)
    throw new DomainError("render_failed", `Render check failed: ${pr.width}x${pr.height} ${pr.videoCodec}/${pr.pixFmt}/${pr.audioCodec} ${pr.durationSec.toFixed(2)}s (expected ${W}x${H}, ${T}s)`);
  if (!decodesCleanly(file)) throw new DomainError("render_failed", "The rendered file does not decode cleanly");
  fs.rmSync(path.join(dir, "frames"), { recursive: true, force: true });
  return {
    file,
    sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
    probe: pr,
    total,
    scenes: data.scenes.map(({ id, type, beat, start, end }) => ({ id, type, beat, start, end })),
    gates,
    voiceSeconds: Object.values(secs).reduce((a, b) => a + b, 0),
    voiceChars: chars,
    cachedTakes,
    wordTiming: timings.size > 1 ? "mixed" : timings.has("measured") ? "measured" : "estimated",
    frames,
    storyboard: inp.style ? buildStoryboard(script, inp.style, secs) : null,
    beatSeconds: secs,
  };
}

/** Stills of a rendered composer project at given times (storyboard previews, phone-size review). */
export async function composerStills(dir: string, times: number[]): Promise<Buffer[]> {
  const srv = await serve(dir);
  const page = await launchChrome({ width: 1080, height: 1920 });
  try {
    await page.goto(srv.base + "composer.html");
    await page.waitFor("window.ready === true", 30_000);
    const out: Buffer[] = [];
    for (const t of times) {
      await page.eval(`setT(${t})`);
      out.push(await page.shot("jpeg", 90));
    }
    return out;
  } finally {
    await page.close();
    srv.close();
  }
}
