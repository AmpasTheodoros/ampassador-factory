import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { DomainError } from "@aaf/core";
import { ffmpeg, probe, decodesCleanly, configuredFontDir, type Probe } from "./ffmpeg";
import { synthesize, type VoiceId } from "./voice";
import { buildStoryboard, type Storyboard, type StoryScene } from "../storyboard";
import { beatsOf, wordCount, WORDS_PER_SECOND, type ScriptContent } from "../script";
import { ASPECTS, type StyleParams, type Template } from "../styles";

/**
 * Deterministic code renderer ("ffmpeg_motion"): one ffmpeg filter graph draws every frame, so the same project files
 * always produce the same video. Used by Basic Motion and Animated Data. Conventions follow the SimplyClone studio
 * pipeline (studio/*: 30 fps, 1080x1920, voice timed per beat, ffprobe checks, caption safe zone).
 *
 * The project folder holds everything needed to re-render: script.json, style.json, storyboard.json, texts, voice WAVs,
 * captions.ass, filter.txt and the font. User text only ever reaches ffmpeg as file contents.
 */

const FONT_FILES: Record<StyleParams["font"], string[]> = {
  Arial: ["arialbd.ttf", "arial.ttf"],
  "Segoe UI": ["segoeuib.ttf", "segoeui.ttf"],
  Georgia: ["georgiab.ttf", "georgia.ttf"],
  Verdana: ["verdanab.ttf", "verdana.ttf"],
  "Trebuchet MS": ["trebucbd.ttf", "trebuc.ttf"],
};
const FONT_DIRS = [
  configuredFontDir(),
  "C:/Windows/Fonts",
  "/usr/share/fonts/truetype/msttcorefonts",
  "/usr/share/fonts/truetype/dejavu",
  "/Library/Fonts",
].filter(Boolean) as string[];

function fontPath(font: StyleParams["font"]): string {
  for (const dir of FONT_DIRS)
    for (const f of [...FONT_FILES[font], "DejaVuSans-Bold.ttf"]) if (fs.existsSync(path.join(dir, f))) return path.join(dir, f);
  throw new DomainError("render_failed", `No font file found for ${font}`);
}

const hex = (c: string, a = 1) => `0x${c.slice(1)}@${a}`;
/** ASS colour: &HAABBGGRR */
const ass = (c: string, alpha = 0) =>
  `&H${alpha.toString(16).padStart(2, "0").toUpperCase()}${c.slice(5, 7)}${c.slice(3, 5)}${c.slice(1, 3)}`.toUpperCase();
const assTime = (s: number) => {
  const cs = Math.round(s * 100);
  const h = Math.floor(cs / 360000),
    m = Math.floor((cs % 360000) / 6000),
    sec = Math.floor((cs % 6000) / 100),
    c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
};
const assText = (t: string) => t.replace(/\\/g, "\\\\").replace(/[{}]/g, "").replace(/\r?\n/g, " ");

/** Greedy wrap into lines of at most `max` characters. */
export function wrap(text: string, max: number): string {
  const lines: string[] = [];
  let cur = "";
  for (const w of text.trim().split(/\s+/)) {
    if (cur && (cur + " " + w).length > max) {
      lines.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 4).join("\n");
}

const n3 = (x: number) => x.toFixed(3);

function sceneFilters(sc: StoryScene, i: number, total: number, count: number, st: StyleParams, W: number, H: number): string[] {
  const a = sc.start,
    b = sc.end,
    p = st.pace;
  const on = `enable='between(t,${n3(a)},${n3(b)})'`;
  const ease = (k: number) => `max(0,1-(t-${n3(a)})*${(k * p).toFixed(2)})`; // 1 -> 0 as the scene starts
  const cardY = Math.round(H * 0.26),
    cardH = Math.round(H * 0.38);
  const f: string[] = [];
  const isCta = sc.visual === "cta";
  // card + sliding accent bar
  f.push(`drawbox=x=60:y=${cardY}:w=${W - 120}:h=${cardH}:color=${hex(st.surface, isCta ? 1 : 0.92)}:t=fill:${on}`);
  f.push(`drawbox=x='60-${W}*${ease(3)}':y=${cardY - 26}:w=${Math.round(W * 0.28)}:h=14:color=${hex(st.accent)}:t=fill:${on}`);
  if (st.density >= 2)
    f.push(`drawbox=x=${W - 60 - 18}:y='${cardY + cardH + 40}+40*${ease(2)}':w=18:h=18:color=${hex(st.accent, 0.9)}:t=fill:${on}`);
  if (st.density >= 3)
    f.push(
      `drawbox=x=60:y=${cardY + cardH - 8}:w='${W - 120}*min(1,(t-${n3(a)})/${n3(Math.max(0.6, (b - a) * 0.9))})':h=8:color=${hex(st.accent, 0.55)}:t=fill:${on}`,
    );
  // beat counter
  f.push(`drawtext=fontfile=font.ttf:textfile=t/${sc.id}.n.txt:fontsize=34:fontcolor=${hex(st.text, 0.7)}:x=${W - 60}-text_w:y=70:${on}`);

  const textY = `${cardY + 70}+70*${ease(4)}`;
  if (sc.visual === "stat" && sc.stat) {
    const num = Number(sc.stat.value.replace(/[^\d.]/g, ""));
    const suffix = sc.stat.value.replace(/^[\d.,\s]+/, "");
    const big = Math.round(H * 0.085);
    if (Number.isFinite(num) && Number.isInteger(num) && num > 0 && num < 1e9) {
      // count-up from 0 to the evidence number over ~0.9s
      f.push(
        `drawtext=fontfile=font.ttf:text='%{eif\\:${num}*min(1\\,(t-${n3(a)})/${(0.9 / p).toFixed(2)})\\:d}':fontsize=${big}:fontcolor=${hex(st.accent)}:x=110:y=${cardY + 60}:${on}`,
      );
      if (suffix)
        f.push(
          `drawtext=fontfile=font.ttf:textfile=t/${sc.id}.suf.txt:fontsize=${Math.round(big * 0.55)}:fontcolor=${hex(st.accent)}:x=110+${String(num).length}*${Math.round(big * 0.56)}:y=${cardY + 60 + Math.round(big * 0.38)}:${on}`,
        );
    } else
      f.push(
        `drawtext=fontfile=font.ttf:textfile=t/${sc.id}.val.txt:fontsize=${big}:fontcolor=${hex(st.accent)}:x=110:y=${cardY + 60}:${on}`,
      );
    // growing bar
    f.push(
      `drawbox=x=110:y=${cardY + 80 + big}:w='${W - 340}*min(1,(t-${n3(a)})/${(1.1 / p).toFixed(2)})':h=26:color=${hex(st.accent, 0.85)}:t=fill:${on}`,
    );
    f.push(
      `drawtext=fontfile=font.ttf:textfile=t/${sc.id}.txt:fontsize=58:line_spacing=14:fontcolor=${hex(st.text)}:x=110:y='${cardY + 150 + big}+50*${ease(4)}':alpha='min(1,(t-${n3(a)})*${(4 * p).toFixed(2)})':${on}`,
    );
  } else {
    const size = isCta ? 78 : sc.index === 0 ? 92 : 74;
    f.push(
      `drawtext=fontfile=font.ttf:textfile=t/${sc.id}.txt:fontsize=${size}:line_spacing=18:fontcolor=${hex(isCta ? st.accent : st.text)}:x=(w-text_w)/2:y='${textY}':alpha='min(1,(t-${n3(a)})*${(4 * p).toFixed(2)})':${on}`,
    );
  }
  void i;
  void total;
  void count;
  return f;
}

export interface RenderInput {
  dir: string;
  script: ScriptContent;
  template: Template;
  style: StyleParams;
  voice: VoiceId;
  /** re-use voice WAVs of unchanged beats from an earlier render folder (scene revision) */
  reuseVoiceFrom?: string;
  /** called between steps (narration per beat, encode, checks): the render worker heartbeats and checks cancellation here */
  onStep?: (pct: number, note: string) => Promise<void>;
}
export interface RenderOutput {
  file: string;
  sha256: string;
  probe: Probe;
  storyboard: Storyboard;
  voiceSeconds: number;
  reusedBeats: string[];
}

/** Renders the project into `dir`. Synchronous ffmpeg work: run it in a render job, never inside a web request on a host. */
export async function renderMotion(inp: RenderInput): Promise<RenderOutput> {
  const { dir, script, template, style, voice } = inp;
  if (template.renderer !== "ffmpeg_motion")
    throw new DomainError("not_renderable", `${template.name} cannot render yet: ${template.blockedBy}`);
  const { w: W, h: H } = ASPECTS[style.aspect];
  fs.mkdirSync(path.join(dir, "t"), { recursive: true });
  fs.mkdirSync(path.join(dir, "voice"), { recursive: true });
  fs.copyFileSync(fontPath(style.font), path.join(dir, "font.ttf"));

  // 1. narration per beat (measured), reusing unchanged beats' audio when revising
  const measured: Record<string, number> = {};
  const reused: string[] = [];
  const beats = beatsOf(script);
  const prev =
    inp.reuseVoiceFrom && fs.existsSync(path.join(inp.reuseVoiceFrom, "voice", "index.json"))
      ? (JSON.parse(fs.readFileSync(path.join(inp.reuseVoiceFrom, "voice", "index.json"), "utf8")) as Record<
          string,
          { text: string; voice: string; sec: number }
        >)
      : {};
  const index: Record<string, { text: string; voice: string; sec: number }> = {};
  let n = 0;
  for (const b of beats) {
    await inp.onStep?.(5 + Math.round((60 * n++) / beats.length), `narration ${b.id}`);
    const out = path.join(dir, "voice", `${b.id}.wav`);
    const old = prev[b.id];
    if (old && old.text === b.voice && old.voice === voice && fs.existsSync(path.join(inp.reuseVoiceFrom!, "voice", `${b.id}.wav`))) {
      fs.copyFileSync(path.join(inp.reuseVoiceFrom!, "voice", `${b.id}.wav`), out);
      measured[b.id] = old.sec;
      reused.push(b.id);
    } else measured[b.id] = await synthesize(voice, script.language, b.voice, out, Math.max(1.6, wordCount(b.voice) / WORDS_PER_SECOND));
    index[b.id] = { text: b.voice, voice, sec: measured[b.id]! };
  }
  fs.writeFileSync(path.join(dir, "voice", "index.json"), JSON.stringify(index, null, 1));

  // 2. storyboard on measured timing
  const sb = buildStoryboard(script, style, measured);
  const total = sb.total;

  // 3. texts (files only) and captions
  sb.scenes.forEach((sc, i) => {
    fs.writeFileSync(path.join(dir, "t", `${sc.id}.txt`), wrap(sc.onScreen || " ", sc.visual === "stat" ? 22 : 18), "utf8");
    fs.writeFileSync(path.join(dir, "t", `${sc.id}.n.txt`), `${i + 1}/${sb.scenes.length}`, "utf8");
    if (sc.stat) {
      fs.writeFileSync(path.join(dir, "t", `${sc.id}.val.txt`), sc.stat.value, "utf8");
      fs.writeFileSync(path.join(dir, "t", `${sc.id}.suf.txt`), sc.stat.value.replace(/^[\d.,\s]+/, "") || " ", "utf8");
    }
  });
  const capY = style.captions === "middle" ? 5 : 2;
  const assDoc = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    "WrapStyle: 0",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    // bottom captions sit above the platform UI safe zone (~ 22% of the height)
    `Style: Cap,${style.font},64,${ass(style.text)},${ass(style.text)},${ass(style.background, 0x40)},${ass(style.background, 0x60)},1,0,0,0,100,100,0,0,3,4,0,${capY},90,90,${Math.round(H * 0.22)},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...(style.captions === "off"
      ? []
      : sb.scenes.flatMap((sc) =>
          sc.captions.map((c) => `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Cap,,0,0,0,,${assText(c.text)}`),
        )),
  ].join("\n");
  fs.writeFileSync(path.join(dir, "captions.ass"), assDoc, "utf8");

  // 4. filter graph
  const vf = [
    `drawbox=x=0:y=0:w='iw*t/${n3(total)}':h=12:color=${hex(style.accent)}:t=fill`,
    ...sb.scenes.flatMap((sc, i) => sceneFilters(sc, i, total, sb.scenes.length, style, W, H)),
    ...(style.captions === "off" ? [] : ["ass=captions.ass:fontsdir=."]),
    "format=yuv420p",
  ].join(",\n");
  const audio = sb.scenes.map((sc, i) => `[${i + 1}:a]adelay=${Math.round(sc.start * 1000)}:all=1[a${i}]`).join(";\n");
  const graph = `[0:v]${vf}[vout];\n${audio};\n${sb.scenes.map((_, i) => `[a${i}]`).join("")}amix=inputs=${sb.scenes.length}:normalize=0:dropout_transition=0,apad,atrim=0:${n3(total)}[aout]`;
  fs.writeFileSync(path.join(dir, "filter.txt"), graph, "utf8");
  fs.writeFileSync(path.join(dir, "storyboard.json"), JSON.stringify(sb, null, 1));
  fs.writeFileSync(path.join(dir, "script.json"), JSON.stringify(script, null, 1));
  fs.writeFileSync(path.join(dir, "style.json"), JSON.stringify({ template: template.id, ...style, voice }, null, 1));

  // 5. encode (cwd = project folder: every file in the graph is relative)
  await inp.onStep?.(70, "encoding");
  const out = "video.mp4";
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    ffmpeg([
      "-f",
      "lavfi",
      "-i",
      `color=c=${style.background}:s=${W}x${H}:r=30:d=${n3(total)}`,
      ...sb.scenes.flatMap((sc) => ["-i", path.join("voice", `${sc.id}.wav`)]),
      "-/filter_complex",
      "filter.txt",
      "-map",
      "[vout]",
      "-map",
      "[aout]",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-r",
      "30",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-ar",
      "48000",
      "-t",
      n3(total),
      "-movflags",
      "+faststart",
      out,
    ]);
  } finally {
    process.chdir(cwd);
  }
  const file = path.join(dir, out);
  const pr = probe(file);
  if (pr.width !== W || pr.height !== H || !pr.audioCodec || pr.videoCodec !== "h264" || Math.abs(pr.durationSec - total) > 0.6)
    throw new DomainError(
      "render_failed",
      `Render check failed: ${pr.width}x${pr.height} ${pr.videoCodec}/${pr.audioCodec} ${pr.durationSec.toFixed(2)}s (expected ${W}x${H}, ${total.toFixed(2)}s)`,
    );
  if (!decodesCleanly(file)) throw new DomainError("render_failed", "The rendered file does not decode cleanly");
  const sha256 = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  return { file, sha256, probe: pr, storyboard: sb, voiceSeconds: Object.values(measured).reduce((x, y) => x + y, 0), reusedBeats: reused };
}
