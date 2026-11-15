import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { DomainError } from "@aaf/core";
import { ffmpeg, probe, decodesCleanly, type Probe } from "./ffmpeg";
import { synthesize, estimateWords, type VoiceId, type WordMark } from "./voice";
import { synthesizeEleven, type ElevenConfig, type ElevenContext } from "./elevenlabs";
import { launchChrome } from "./chrome";
import { buildStoryboard, type Storyboard } from "../storyboard";
import { beatsOf, wordCount, WORDS_PER_SECOND, type ScriptContent } from "../script";
import { ASPECTS, SaasDemoConfig, type StyleParams, type Template } from "../styles";

/**
 * SaaS Demo renderer ("chrome_motion"). Real product screenshots in a browser frame, a camera that pushes in on the part
 * that matters, a focus ring, a cursor that travels there and clicks, a callout, kinetic headlines, push transitions,
 * subtitles that follow the narration word by word, and an optional music bed ducked under the voice.
 *
 * How it renders (from SimplyClone's studio pipeline): the scene is an HTML page whose every pixel is a pure function of
 * `setT(t)`; one headless Chrome captures it at 30 fps; ffmpeg encodes the frames with the mixed audio. Seek-safe and
 * deterministic: the same project files give the same frames. User text reaches the page only as JSON data rendered
 * with textContent (never as HTML), and the page loads nothing but its own files from 127.0.0.1.
 */

export interface SaasDemoInput {
  dir: string;
  script: ScriptContent;
  template: Template;
  style: StyleParams;
  demo: SaasDemoConfig;
  /** local files of demo.screens[i].key, already fetched from the media store */
  screenFiles: Record<string, string>;
  /** ElevenLabs voice (voice "elevenlabs"): one take per beat with measured word times, behind the approved budget */
  eleven?: { config: ElevenConfig; ctx: ElevenContext };
  voice: VoiceId;
  reuseVoiceFrom?: string;
  onStep?: (pct: number, note: string) => Promise<void>;
  fps?: number;
}
export interface SaasDemoOutput {
  file: string;
  sha256: string;
  probe: Probe;
  storyboard: Storyboard;
  voiceSeconds: number;
  reusedBeats: string[];
  frames: number;
  wordTiming: "measured" | "estimated" | "mixed";
}

const IMG = /\.(png|jpe?g|webp)$/i;

export async function renderSaasDemo(inp: SaasDemoInput): Promise<SaasDemoOutput> {
  const { dir, script, template, style, voice } = inp;
  if (template.renderer !== "chrome_motion")
    throw new DomainError("not_renderable", `${template.name} does not use the SaaS Demo renderer`);
  const demo = SaasDemoConfig.parse(inp.demo);
  if (!demo.screens.length)
    throw new DomainError("invalid_input", "SaaS Demo needs at least one screenshot. Upload your product screens in Styles first.");
  const fps = inp.fps ?? 30;
  const { w: W, h: H } = ASPECTS[style.aspect];
  for (const d of ["voice", "screens", "frames"]) fs.mkdirSync(path.join(dir, d), { recursive: true });

  // 0. screenshots: copy into the page folder under neutral names (the page never sees a storage key)
  const screens = demo.screens.map((s, i) => {
    const src = inp.screenFiles[s.key];
    if (!src || !fs.existsSync(src)) throw new DomainError("render_failed", `Screenshot ${i + 1} is missing on the worker`);
    const ext = (IMG.exec(src)?.[1] ?? "png").toLowerCase().replace("jpeg", "jpg");
    const name = `s${i}.${ext}`;
    fs.copyFileSync(src, path.join(dir, "screens", name));
    return { src: `screens/${name}`, w: s.width, h: s.height, focus: s.focus, callout: s.callout };
  });

  // 1. narration per beat with word marks (reusing unchanged beats when revising)
  const beats = beatsOf(script);
  const measured: Record<string, number> = {};
  const words: Record<string, WordMark[]> = {};
  const timings = new Set<string>();
  const reused: string[] = [];
  const prevIdx = inp.reuseVoiceFrom && fs.existsSync(path.join(inp.reuseVoiceFrom, "voice", "index.json"))
    ? (JSON.parse(fs.readFileSync(path.join(inp.reuseVoiceFrom, "voice", "index.json"), "utf8")) as Record<string, { text: string; voice: string; sec: number }>)
    : {};
  const index: Record<string, { text: string; voice: string; sec: number }> = {};
  let n = 0;
  for (const b of beats) {
    await inp.onStep?.(3 + Math.round((30 * n++) / beats.length), `narration ${b.id}`);
    const out = path.join(dir, "voice", `${b.id}.wav`);
    const wj = out.replace(/\.wav$/, ".words.json");
    const old = prevIdx[b.id];
    const oldDir = inp.reuseVoiceFrom ? path.join(inp.reuseVoiceFrom, "voice") : "";
    if (old && old.text === b.voice && old.voice === voice && fs.existsSync(path.join(oldDir, `${b.id}.wav`)) && fs.existsSync(path.join(oldDir, `${b.id}.words.json`))) {
      fs.copyFileSync(path.join(oldDir, `${b.id}.wav`), out);
      fs.copyFileSync(path.join(oldDir, `${b.id}.words.json`), wj);
      measured[b.id] = old.sec;
      reused.push(b.id);
    } else if (voice === "elevenlabs") {
      if (!inp.eleven) throw new DomainError("voice_unavailable", "No ElevenLabs voice is chosen for this project");
      measured[b.id] = (await synthesizeEleven(b.voice, out, inp.eleven.config, inp.eleven.ctx)).sec;
    } else measured[b.id] = await synthesize(voice, script.language, b.voice, out, Math.max(1.6, wordCount(b.voice) / WORDS_PER_SECOND), { words: true });
    const wf = fs.existsSync(wj) ? (JSON.parse(fs.readFileSync(wj, "utf8")) as { timing: string; words: WordMark[] }) : null;
    words[b.id] = wf?.words ?? estimateWords(b.voice, measured[b.id]!);
    timings.add(wf?.timing ?? "estimated");
    index[b.id] = { text: b.voice, voice, sec: measured[b.id]! };
  }
  fs.writeFileSync(path.join(dir, "voice", "index.json"), JSON.stringify(index, null, 1));
  const sb = buildStoryboard(script, style, measured);
  const total = sb.total;

  // 2. the page data: everything setT needs, as JSON (text is rendered with textContent only)
  const data = {
    W,
    H,
    fps,
    total,
    style: { bg: style.background, surface: style.surface, text: style.text, accent: style.accent, font: style.font, pace: style.pace, captions: style.captions },
    demo: { zoom: demo.zoom, transition: demo.transition, cursor: demo.cursor, subtitles: style.captions === "off" ? "off" : demo.subtitles },
    title: script.title,
    screens,
    scenes: sb.scenes.map((sc, i) => {
      const isCta = sc.visual === "cta";
      const bodyIdx = sb.scenes.slice(0, i).filter((x) => x.visual !== "cta").length;
      return {
        id: sc.id,
        start: sc.start,
        end: sc.end,
        cta: isCta,
        visual: sc.visual,
        onScreen: sc.onScreen,
        stat: sc.stat ?? null,
        screen: isCta ? -1 : bodyIdx % screens.length,
        words: (words[sc.id] ?? []).map((m) => ({ w: m.word, a: +(sc.start + m.start).toFixed(3), b: +(sc.start + m.end).toFixed(3) })),
      };
    }),
  };
  fs.writeFileSync(path.join(dir, "demo-data.js"), `window.DEMO = ${JSON.stringify(data)};`, "utf8");
  fs.writeFileSync(path.join(dir, "demo.html"), PAGE(style.font), "utf8");
  fs.writeFileSync(path.join(dir, "storyboard.json"), JSON.stringify(sb, null, 1));
  fs.writeFileSync(path.join(dir, "script.json"), JSON.stringify(script, null, 1));
  fs.writeFileSync(path.join(dir, "style.json"), JSON.stringify({ template: template.id, ...style, demo, voice }, null, 1));

  // 3. frames: one Chrome, the page on 127.0.0.1 only
  const frames = Math.round(total * fps);
  await renderFrames(dir, W, H, fps, frames, inp.onStep);

  // 4. audio: voices at their storyboard times, optional ducked pad, loudness to -14 LUFS
  await inp.onStep?.(82, "mixing audio");
  const audioArgs = sb.scenes.flatMap((sc) => ["-i", path.join(dir, "voice", `${sc.id}.wav`)]);
  const delays = sb.scenes.map((sc, i) => `[${i}:a]adelay=${Math.round(sc.start * 1000)}:all=1[a${i}]`).join(";");
  const voiceMix = `${delays};${sb.scenes.map((_, i) => `[a${i}]`).join("")}amix=inputs=${sb.scenes.length}:normalize=0:dropout_transition=0,apad,atrim=0:${total.toFixed(3)}[vo]`;
  const T = total.toFixed(3);
  const pad =
    "0.20*sin(2*PI*110*t)*(0.7+0.3*sin(2*PI*0.11*t))+0.13*sin(2*PI*164.81*t)*(0.7+0.3*sin(2*PI*0.07*t+1))+0.10*sin(2*PI*220*t)+0.07*sin(2*PI*277.18*t)*(0.6+0.4*sin(2*PI*0.05*t+2))+0.05*sin(2*PI*329.63*t)";
  const graph =
    demo.music === "soft_pad"
      ? `${voiceMix};aevalsrc='${pad}':s=48000:d=${T},lowpass=f=1100,afade=t=in:d=1.5,afade=t=out:st=${Math.max(0, total - 2).toFixed(3)}:d=2,volume=${demo.musicDb}dB[m];[vo]asplit[v1][v2];[m][v2]sidechaincompress=threshold=0.015:ratio=6:attack=15:release=450[duck];[v1][duck]amix=inputs=2:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`
      : `${voiceMix};[vo]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`;
  fs.writeFileSync(path.join(dir, "audio.txt"), graph, "utf8");
  ffmpeg([...audioArgs, "-/filter_complex", path.join(dir, "audio.txt"), "-map", "[aout]", "-ac", "2", "-c:a", "pcm_s16le", "-t", T, path.join(dir, "mix.wav")]);

  // 5. encode
  await inp.onStep?.(88, "encoding");
  const file = path.join(dir, "video.mp4");
  ffmpeg([
    "-framerate", String(fps), "-i", path.join(dir, "frames", "f%05d.jpg"),
    "-i", path.join(dir, "mix.wav"),
    "-map", "0:v", "-map", "1:a",
    // JPEG frames are full-range; convert to the limited-range yuv420p every platform expects (not yuvj420p)
    "-vf", "scale=in_range=pc:out_range=tv,format=yuv420p", "-color_range", "tv",
    "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-r", String(fps),
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
    "-t", T, "-movflags", "+faststart", file,
  ]);
  const pr = probe(file);
  if (pr.width !== W || pr.height !== H || !pr.audioCodec || pr.videoCodec !== "h264" || pr.pixFmt !== "yuv420p" || Math.abs(pr.durationSec - total) > 0.6)
    throw new DomainError("render_failed", `Render check failed: ${pr.width}x${pr.height} ${pr.videoCodec}/${pr.pixFmt}/${pr.audioCodec} ${pr.durationSec.toFixed(2)}s (expected ${W}x${H}, ${total.toFixed(2)}s)`);
  if (!decodesCleanly(file)) throw new DomainError("render_failed", "The rendered file does not decode cleanly");
  fs.rmSync(path.join(dir, "frames"), { recursive: true, force: true }); // ~100 MB of JPEGs; the MP4 and the page reproduce them
  const sha256 = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  return {
    file,
    sha256,
    probe: pr,
    storyboard: sb,
    voiceSeconds: Object.values(measured).reduce((a, b) => a + b, 0),
    reusedBeats: reused,
    frames,
    wordTiming: timings.size > 1 ? "mixed" : timings.has("measured") ? "measured" : "estimated",
  };
}

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp" };
/** Serves the project folder on 127.0.0.1 (no cache, no directory listing, no path escape). Shared with the Visual Composer. */
export function serve(dir: string) {
  const root = path.resolve(dir);
  const server = http.createServer((req, res) => {
    const f = path.resolve(root, "." + decodeURIComponent((req.url ?? "/").split("?")[0]!));
    if (!f.startsWith(root + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory() || !TYPES[path.extname(f)]) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(f)]!, "cache-control": "no-store" });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise<{ base: string; close: () => void }>((r) =>
    server.listen(0, "127.0.0.1", () => r({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => server.close() })),
  );
}

/** Captures `frames` frames of `page` (default the SaaS Demo page). Shared with the Visual Composer. */
export async function renderFrames(dir: string, W: number, H: number, fps: number, frames: number, onStep?: SaasDemoInput["onStep"], pageFile = "demo.html") {
  const srv = await serve(dir);
  const page = await launchChrome({ width: W, height: H });
  try {
    await page.goto(srv.base + pageFile);
    await page.waitFor("window.ready === true", 30_000);
    const errs = page.logs.filter((l) => /error|exception/.test(l.type));
    if (errs.length) throw new DomainError("render_failed", `page error: ${errs[0]!.text}`);
    for (let i = 0; i < frames; i++) {
      await page.eval(`setT(${(i / fps).toFixed(5)})`);
      fs.writeFileSync(path.join(dir, "frames", `f${String(i).padStart(5, "0")}.jpg`), await page.shot("jpeg", 92));
      if (i % 90 === 0) await onStep?.(35 + Math.round((45 * i) / frames), `frames ${i}/${frames}`);
    }
  } finally {
    await page.close();
    srv.close();
  }
}

/** Renders still frames at given times (contact sheets, comparisons, tests). The project must have been rendered once. */
export async function saasDemoStills(dir: string, times: number[]): Promise<Buffer[]> {
  const data = fs.readFileSync(path.join(dir, "demo-data.js"), "utf8");
  const m = /"W":(\d+),"H":(\d+)/.exec(data);
  const srv = await serve(dir);
  const page = await launchChrome({ width: Number(m?.[1] ?? 1080), height: Number(m?.[2] ?? 1920) });
  try {
    await page.goto(srv.base + "demo.html");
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

// ------------------------------------------------------------------------------------------------------------ the page
// Kept free of backticks and "${" so it can live in this template literal; all text arrives via window.DEMO.
const PAGE = (font: string) => `<!doctype html>
<html><head><meta charset="utf-8">
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;height:100%;overflow:hidden}
body{font-family:"${font.replace(/[^A-Za-z ]/g, "")}","Segoe UI",Arial,sans-serif;-webkit-font-smoothing:antialiased}
#stage{position:absolute;inset:0;overflow:hidden}
#bg{position:absolute;inset:0}
.glow{position:absolute;border-radius:50%;filter:blur(90px);opacity:.55}
#grid{position:absolute;inset:0;opacity:.07;background-image:radial-gradient(currentColor 1.4px,transparent 1.6px);background-size:44px 44px}
#bar{position:absolute;left:0;top:0;height:10px}
#dots{position:absolute;top:58px;left:0;right:0;display:flex;justify-content:center;gap:12px}
#dots i{display:block;height:10px;border-radius:5px;width:10px}
#eyebrow{position:absolute;left:84px;top:150px;font-size:30px;font-weight:700;letter-spacing:.14em;text-transform:uppercase}
#head{position:absolute;left:84px;right:84px;top:205px;font-size:80px;line-height:1.06;font-weight:800;letter-spacing:-.025em}
#head span{display:inline-block;white-space:pre;will-change:transform,opacity}
#uline{position:absolute;height:12px;border-radius:6px}
.dev{position:absolute;left:60px;width:960px;border-radius:30px;overflow:hidden;transform-origin:50% 50%}
.dev .top{height:58px;display:flex;align-items:center;gap:12px;padding:0 24px}
.dev .top b{width:16px;height:16px;border-radius:50%;display:block}
.dev .url{margin-left:18px;flex:1;height:32px;border-radius:16px;font-size:18px;line-height:32px;padding-left:18px;opacity:.75;overflow:hidden;white-space:nowrap}
.dev .vp{position:relative;overflow:hidden}
.dev .cam{position:absolute;left:0;top:0;transform-origin:0 0}
.dev .cam img{display:block}
.ring{position:absolute;border-radius:18px;pointer-events:none}
.call{position:absolute;padding:16px 26px;border-radius:999px;font-size:34px;font-weight:800;white-space:nowrap;transform-origin:0 50%}
.call:before{content:"";position:absolute;left:-9px;top:50%;width:18px;height:18px;margin-top:-9px;transform:rotate(45deg);background:inherit;border-radius:3px}
#cursor{position:absolute;z-index:6;width:54px;height:54px;transform-origin:8px 6px}
#ripple{position:absolute;z-index:6;border-radius:50%;border:5px solid}
#stat{position:absolute;z-index:5;right:70px;padding:28px 36px;border-radius:28px;min-width:330px}
#stat .n{font-size:128px;font-weight:900;line-height:1;letter-spacing:-.03em}
#stat .l{font-size:30px;font-weight:700;margin-top:10px;max-width:420px}
#cta{position:absolute;left:84px;right:84px;top:640px;text-align:center}
#cta .t{font-size:92px;font-weight:900;line-height:1.05;letter-spacing:-.03em}
#cta .b{display:inline-block;margin-top:60px;padding:30px 60px;border-radius:999px;font-size:42px;font-weight:800}
#subs{position:absolute;left:70px;right:70px;top:1330px;text-align:center;font-size:58px;font-weight:800;line-height:1.25}
#subs span{display:inline-block;padding:4px 12px;margin:0 2px;border-radius:14px;white-space:pre}
</style></head>
<body><div id="stage">
<div id="bg"><div class="glow" id="g1"></div><div class="glow" id="g2"></div><div id="grid"></div></div>
<div id="bar"></div><div id="dots"></div>
<div id="eyebrow"></div><div id="head"></div><div id="uline"></div>
<div id="devs"></div>
<div id="stat"><div class="n"></div><div class="l"></div></div>
<div id="cta"><div class="t"></div><div class="b"></div></div>
<div id="subs"></div>
<svg id="cursor" viewBox="0 0 24 24"><path d="M3 2l17 9.5-7.4 1.6L9.3 21z" fill="#fff" stroke="#0b1020" stroke-width="1.6" stroke-linejoin="round"/></svg>
<div id="ripple"></div>
</div>
<script src="demo-data.js"></script>
<script>
(function(){
var D = window.DEMO, S = D.style, $ = function(id){ return document.getElementById(id); };
var W = D.W, H = D.H, ACC = S.accent;
function hexA(h, a){ var n = parseInt(h.slice(1), 16); return "rgba(" + (n >> 16 & 255) + "," + (n >> 8 & 255) + "," + (n & 255) + "," + a + ")"; }
function lum(h){ var n = parseInt(h.slice(1), 16); return (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) / 255; }
function cl(x){ return x < 0 ? 0 : x > 1 ? 1 : x; }
function io(x){ x = cl(x); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }
function out(x){ x = cl(x); return 1 - Math.pow(1 - x, 3); }
function back(x){ x = cl(x); var c = 1.70158, c3 = c + 1; return 1 + c3 * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); }
function lerp(a, b, k){ return a + (b - a) * k; }
var dark = lum(S.bg) < 0.5, ink = dark ? "#f8fafc" : "#0b1020", sub = dark ? "rgba(248,250,252,.62)" : "rgba(11,16,32,.6)";
var P = S.pace || 1, TR = 0.42 / P;

// ---- static build
document.body.style.background = S.bg; $("stage").style.color = ink;
$("g1").style.cssText += ";width:900px;height:900px;background:" + ACC;
$("g2").style.cssText += ";width:700px;height:700px;background:" + hexA(ACC, .8) + ";opacity:.35";
$("bar").style.background = ACC;
$("eyebrow").style.color = ACC;
$("uline").style.background = ACC;
D.scenes.forEach(function(){ var i = document.createElement("i"); $("dots").appendChild(i); });
var dots = $("dots").children;
var shell = dark ? "#1b2233" : "#ffffff", shellTop = dark ? "#252d40" : "#eef1f6";
var devs = D.screens.map(function(sc, i){
  var d = document.createElement("div"); d.className = "dev";
  // a tall viewport the screenshot COVERS: the camera crops into the product instead of shrinking it
  var natH = Math.round(960 * sc.h / sc.w), vpH = Math.round(Math.max(H * 0.41, Math.min(natH, H * 0.41))), base = Math.max(1, vpH / natH);
  d.style.background = shell; d.style.boxShadow = "0 50px 120px rgba(0,0,0,.45), 0 0 0 1.5px " + hexA(ink, .08);
  var top = document.createElement("div"); top.className = "top"; top.style.background = shellTop;
  ["#ff5f57", "#febc2e", "#28c840"].forEach(function(c){ var b = document.createElement("b"); b.style.background = c; top.appendChild(b); });
  var url = document.createElement("div"); url.className = "url"; url.style.background = dark ? "#1b2233" : "#ffffff"; url.style.color = ink; url.textContent = D.title; top.appendChild(url);
  var vp = document.createElement("div"); vp.className = "vp"; vp.style.height = vpH + "px";
  var cam = document.createElement("div"); cam.className = "cam";
  var img = document.createElement("img"); img.src = sc.src; img.style.width = "960px"; img.style.height = Math.round(960 * sc.h / sc.w) + "px";
  cam.appendChild(img); vp.appendChild(cam);
  var ring = document.createElement("div"); ring.className = "ring"; ring.style.border = "5px solid " + ACC; vp.appendChild(ring);
  var call = document.createElement("div"); call.className = "call"; call.style.background = ACC; call.style.color = lum(ACC) > .6 ? "#0b1020" : "#fff"; call.textContent = sc.callout || ""; vp.appendChild(call);
  d.appendChild(top); d.appendChild(vp); $("devs").appendChild(d);
  return { el: d, vp: vp, cam: cam, img: img, ring: ring, call: call, vpH: vpH, imgH: natH, base: base, sc: sc, devH: vpH + 58 };
});
$("stat").style.background = shell; $("stat").style.boxShadow = "0 30px 80px rgba(0,0,0,.4)";
$("stat").querySelector(".n").style.color = ACC; $("stat").querySelector(".l").style.color = ink;
$("cta").querySelector(".t").style.color = ink;
var ctaB = $("cta").querySelector(".b"); ctaB.style.background = ACC; ctaB.style.color = lum(ACC) > .6 ? "#0b1020" : "#fff";
$("ripple").style.borderColor = ACC;

// headline words per scene, built once
var heads = D.scenes.map(function(s){ return s.cta ? [] : s.onScreen.split(/\\s+/).filter(Boolean); });
var lastHead = -1;
function setHead(i){
  if (i === lastHead) return; lastHead = i;
  var h = $("head"); h.textContent = "";
  heads[i].forEach(function(w, k){ var sp = document.createElement("span"); sp.textContent = (k ? " " : "") + w; h.appendChild(sp); });
}
var subChunks = D.scenes.map(function(s){
  var out = [], cur = [];
  s.words.forEach(function(w){ cur.push(w); var len = cur.map(function(x){ return x.w; }).join(" ").length;
    if (cur.length >= 4 || len > 24 || /[.!?,;:]$/.test(w.w)) { out.push(cur); cur = []; } });
  if (cur.length) out.push(cur); return out;
});
var lastSub = "";

function sceneAt(t){ for (var i = D.scenes.length - 1; i >= 0; i--) if (t >= D.scenes[i].start - 1e-6) return i; return 0; }

// where the focus rect sits inside the viewport for a camera at zoom z (focus centred, clamped to the image)
function camFor(dv, z, f){
  z = z * dv.base; var iw = 960 * z, ih = dv.imgH * z;
  var cx = f ? (f.x + f.w / 2) * iw : iw / 2, cy = f ? (f.y + f.h / 2) * ih : ih * 0.3;
  var x = 480 - cx, y = dv.vpH / 2 - cy;
  x = Math.min(0, Math.max(960 - iw, x)); y = Math.min(0, Math.max(dv.vpH - ih, y));
  return { x: x, y: y, z: z };
}

window.setT = function(t){
  var i = sceneAt(t), s = D.scenes[i], dur = s.end - s.start, lt = t - s.start, k = lt / dur;
  // background drift + progress
  $("g1").style.transform = "translate(" + (-250 + 140 * Math.sin(t * .23)) + "px," + (-260 + 120 * Math.cos(t * .19)) + "px)";
  $("g2").style.transform = "translate(" + (560 + 120 * Math.cos(t * .17)) + "px," + (1250 + 140 * Math.sin(t * .21)) + "px)";
  $("bar").style.width = (100 * t / D.total) + "%";
  for (var d = 0; d < dots.length; d++) { dots[d].style.background = d === i ? ACC : hexA(ink, d < i ? .55 : .2); dots[d].style.width = d === i ? "44px" : "10px"; }

  // headline: words rise in, stagger; leave in the last TR seconds
  setHead(i);
  var leaveK = io((lt - (dur - TR * .8)) / (TR * .8));
  $("eyebrow").textContent = s.cta ? "" : (s.visual === "stat" && s.stat ? s.stat.label : (i === 0 ? D.title : "Step " + i + " of " + (D.scenes.length - 2)));
  $("eyebrow").style.opacity = cl(lt * 4) * (1 - leaveK);
  var spans = $("head").children, lastW = null;
  for (var w = 0; w < spans.length; w++) {
    var e = out((lt - .08 - w * .055 / P) / (.45 / P));
    spans[w].style.opacity = e * (1 - leaveK);
    spans[w].style.transform = "translateY(" + ((1 - e) * 70 - leaveK * 40) + "px)";
    spans[w].style.color = w === spans.length - 1 ? ACC : ink; lastW = spans[w];
  }
  if (lastW && !s.cta) {
    var r = lastW.getBoundingClientRect(), ue = io((lt - .45) / .5);
    $("uline").style.left = (r.left + 8) + "px"; $("uline").style.top = (r.bottom + 2) + "px";
    $("uline").style.width = Math.max(0, (r.width - 16) * ue) + "px"; $("uline").style.opacity = 1 - leaveK;
  } else $("uline").style.width = "0px";
  var headBottom = 205 + $("head").offsetHeight;

  // devices: the current one is in frame; transitions push between screens
  var devTop = Math.max(headBottom + 64, 380);
  devs.forEach(function(dv){ dv.el.style.opacity = 0; });
  function place(dv, x, y, sc, rot, op){ dv.el.style.opacity = op; dv.el.style.top = y + "px";
    dv.el.style.transform = "perspective(2400px) translateX(" + x + "px) scale(" + sc + ") rotateY(" + rot + "deg)"; }
  var inK = out(lt / TR);
  if (s.screen >= 0) {
    var dv = devs[s.screen], f = dv.sc.focus;
    var y = devTop;
    if (D.demo.transition === "push") place(dv, (1 - inK) * 1100, y, lerp(.9, 1, inK), (1 - inK) * -18, 1);
    else if (D.demo.transition === "zoom") place(dv, 0, y, lerp(.7, 1, inK), 0, inK);
    else place(dv, 0, y, 1, 0, inK);
    if (i === 0) place(dv, 0, y + (1 - out(lt / .7)) * 260, lerp(.86, 1, out(lt / .7)), lerp(14, 0, out(lt / .9)), cl(lt * 3));
    // camera: settle, push in on the focus, hold with a slow drift
    var zk = io((lt - .35) / (Math.min(1.6, dur * .45) / P));
    // never push in further than keeps the whole focus visible (10% margin): a wide focus is shown, not cropped
    var zFit = f ? Math.max(1, Math.min(0.9 / (f.w * dv.base), (0.9 * dv.vpH) / (f.h * dv.imgH * dv.base))) : 1;
    var z = f ? lerp(1, Math.min(D.demo.zoom, zFit), zk) : lerp(1, 1.08, cl(lt / dur));
    var c0 = camFor(dv, 1, null), c1 = camFor(dv, z, f);
    var cx = lerp(c0.x, c1.x, f ? zk : 0) - (f ? 0 : 30 * cl(lt / dur)), cy = lerp(c0.y, c1.y, f ? zk : 0);
    cx += Math.sin(t * .6) * 4 * zk; cy += Math.cos(t * .5) * 4 * zk;
    var zb = z * dv.base;
    dv.cam.style.transform = "translate(" + cx + "px," + cy + "px) scale(" + zb + ")";
    // focus ring + spotlight + callout
    var ringK = f ? out((lt - .35 - Math.min(1.6, dur * .45) / P * .8) / .35) : 0;
    if (f) {
      var rx = cx + f.x * 960 * zb, ry = cy + f.y * dv.imgH * zb, rw = f.w * 960 * zb, rh = f.h * dv.imgH * zb, pad = 10 + 10 * (1 - ringK);
      dv.ring.style.left = (rx - pad) + "px"; dv.ring.style.top = (ry - pad) + "px";
      dv.ring.style.width = (rw + 2 * pad) + "px"; dv.ring.style.height = (rh + 2 * pad) + "px";
      dv.ring.style.opacity = ringK * (1 - leaveK);
      dv.ring.style.boxShadow = "0 0 0 9999px rgba(5,8,18," + (.42 * ringK * (1 - leaveK)) + "), 0 0 40px " + hexA(ACC, .6);
      var ck = back((lt - .55 - Math.min(1.6, dur * .45) / P * .8) / .45);
      var right = rx + rw + pad + 30, cw = dv.call.offsetWidth;
      var left = right + cw > 940 ? Math.max(20, rx - pad - 30 - cw) : right;
      dv.call.style.left = left + "px"; dv.call.style.top = (Math.min(dv.vpH - 90, Math.max(20, ry + rh / 2 - 38))) + "px";
      dv.call.style.opacity = dv.sc.callout ? cl(ck) * (1 - leaveK) : 0;
      dv.call.style.transform = "scale(" + Math.max(0, ck) + ")";
      // cursor: glides in from the lower right to the focus centre, clicks
      if (D.demo.cursor) {
        var devR = dv.el.getBoundingClientRect(), vpR = dv.vp.getBoundingClientRect();
        var tx = vpR.left + rx + rw * .55, ty = vpR.top + ry + rh * .55;
        var mk = io((lt - .2) / (.35 + Math.min(1.6, dur * .45) / P));
        var px = lerp(W * .82, tx, mk) + Math.sin(mk * Math.PI) * -60, py = lerp(H * .62, ty, mk) + Math.sin(mk * Math.PI) * 40;
        var clickT = lt - (.55 + Math.min(1.6, dur * .45) / P);
        var press = clickT > 0 && clickT < .18 ? .86 : 1;
        $("cursor").style.left = px + "px"; $("cursor").style.top = py + "px";
        $("cursor").style.transform = "scale(" + press + ")";
        $("cursor").style.opacity = cl(lt * 4) * (1 - leaveK) * (devR.width > 0 ? 1 : 0);
        var rk = cl(clickT / .5);
        $("ripple").style.left = (tx - 20 - 50 * rk) + "px"; $("ripple").style.top = (ty - 20 - 50 * rk) + "px";
        $("ripple").style.width = $("ripple").style.height = (40 + 100 * rk) + "px";
        $("ripple").style.opacity = clickT > 0 ? (1 - rk) * .9 : 0;
      } else { $("cursor").style.opacity = 0; $("ripple").style.opacity = 0; }
    } else { dv.ring.style.opacity = 0; dv.call.style.opacity = 0; $("cursor").style.opacity = 0; $("ripple").style.opacity = 0; }
    // outgoing screen of the previous scene during the push
    if (i > 0 && lt < TR && D.scenes[i - 1].screen >= 0 && D.scenes[i - 1].screen !== s.screen) {
      var pv = devs[D.scenes[i - 1].screen];
      if (D.demo.transition === "push") place(pv, -inK * 1100, y, lerp(1, .9, inK), inK * 18, 1);
      else place(pv, 0, y, lerp(1, 1.15, inK), 0, 1 - inK);
      pv.ring.style.opacity = 0; pv.call.style.opacity = 0;
    }
    dv.el.style.zIndex = 2;
  } else { $("cursor").style.opacity = 0; $("ripple").style.opacity = 0; }

  // stat card: counts up over the device
  var st = $("stat");
  if (s.visual === "stat" && s.stat && s.screen >= 0) {
    var num = parseFloat(String(s.stat.value).replace(/[^0-9.]/g, "")), suf = String(s.stat.value).replace(/^[0-9.,\\s]+/, "");
    var sk = back((lt - .5) / .5), ck2 = out((lt - .5) / (1 / P));
    st.querySelector(".n").textContent = isFinite(num) && Math.floor(num) === num ? Math.round(num * ck2) + suf : s.stat.value;
    st.querySelector(".l").textContent = s.stat.label;
    st.style.top = (devTop + devs[s.screen].devH - 150) + "px";
    st.style.opacity = cl(sk) * (1 - leaveK); st.style.transform = "scale(" + Math.max(0, sk) + ") rotate(" + (-2 + 2 * cl(sk)) + "deg)";
  } else st.style.opacity = 0;

  // CTA end card
  var cta = $("cta");
  if (s.cta) {
    var e1 = out(lt / .6), e2 = back((lt - .35) / .5);
    cta.querySelector(".t").textContent = s.onScreen; ctaB.textContent = "\\u2192";
    cta.style.opacity = e1; cta.style.transform = "translateY(" + (1 - e1) * 80 + "px)";
    ctaB.style.transform = "scale(" + Math.max(0, e2) * (1 + .04 * Math.sin(lt * 6) * cl(lt - 1)) + ")";
    if (lt < TR && D.scenes[i - 1] && D.scenes[i - 1].screen >= 0) { var lv = devs[D.scenes[i - 1].screen]; place(lv, 0, devTop, lerp(1, .6, inK), 0, 1 - inK); }
  } else cta.style.opacity = 0;

  // subtitles: the phrase being spoken; the current word lit
  var sb = $("subs");
  if (D.demo.subtitles === "off") { sb.textContent = ""; return; }
  var chunk = null, ci = -1;
  subChunks[i].forEach(function(c, n){ if (t >= c[0].a - .05) { chunk = c; ci = n; } });
  if (!chunk || t > chunk[chunk.length - 1].b + .6) { sb.textContent = ""; lastSub = ""; return; }
  var key = i + ":" + ci;
  if (key !== lastSub) { lastSub = key; sb.textContent = "";
    chunk.forEach(function(w){ var sp = document.createElement("span"); sp.textContent = w.w; sb.appendChild(sp); }); }
  var ce = out((t - chunk[0].a + .05) / .18);
  sb.style.opacity = ce; sb.style.transform = "translateY(" + (1 - ce) * 24 + "px)";
  var sp2 = sb.children;
  for (var q = 0; q < sp2.length; q++) {
    var wd = chunk[q], on = t >= wd.a - .03 && (q === sp2.length - 1 ? t < wd.b + .6 : t < chunk[q + 1].a - .03);
    if (D.demo.subtitles === "karaoke") {
      sp2[q].style.background = on ? ACC : "transparent";
      sp2[q].style.color = on ? (lum(ACC) > .6 ? "#0b1020" : "#fff") : (t >= wd.a ? ink : sub);
      sp2[q].style.transform = "scale(" + (on ? 1.06 : 1) + ")";
    } else { sp2[q].style.background = "transparent"; sp2[q].style.color = ink; }
    sp2[q].style.textShadow = on ? "none" : (dark ? "0 3px 18px rgba(0,0,0,.6)" : "none");
  }
};
var imgs = [].slice.call(document.images);
Promise.all(imgs.map(function(im){ return im.decode ? im.decode().catch(function(){}) : null; }))
  .then(function(){ return document.fonts ? document.fonts.ready : null; })
  .then(function(){ window.setT(0); window.ready = true; });
})();
</script></body></html>`;
