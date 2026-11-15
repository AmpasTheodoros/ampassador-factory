import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  CinematicConfig,
  DEFAULT_CINEMATIC,
  QUALITY,
  checkCinematic,
  defaultShots,
  shotsFor,
  storyTimeline,
  stillTimesFor,
  samplesFor,
  estimateRenderSeconds,
  STATIONS,
  type TimedShot,
} from "./cinematic";
import { renderCinematic, cinematicStills, threeAvailable, countFrames } from "./render/cinematic";
import { CINEMATIC_RUNTIME } from "./render/cinematic-page";
import { chromePath } from "./render/chrome";
import { ffmpegAvailable, probe, decodesCleanly } from "./render/ffmpeg";
import { StyleParams, template, TEMPLATES } from "./styles";
import type { ScriptContent } from "./script";

const beat = (id: string, voice: string, onScreen: string, visual: "title" | "point" | "cta" = "point") => ({
  id,
  voice,
  onScreen,
  visual,
});
const SCRIPT: ScriptContent = {
  title: "From request to done",
  language: "en",
  platform: "instagram_reels",
  durationSec: 15,
  audience: "operations leads",
  objective: "awareness",
  hook: beat("hook", "Requests wait for someone to read them.", "Requests pile up", "title"),
  scenes: [
    beat("s1", "An AI reads each one.", "AI reads it"),
    beat("s2", "It checks your rules.", "Checks context"),
    beat("s3", "A person approves it.", "You approve"),
  ],
  cta: beat("cta", "Then it is done.", "Automate the busywork", "cta"),
  evidence: [{ id: "e1", text: "Test script; it makes no claim.", source: "test" }],
  claimsToVerify: [],
  origin: "edited",
  model: null,
};
const timed = (subjects: string[], len = 3): TimedShot[] =>
  subjects.map((subject, i) => ({
    beatId: `b${i}`,
    subject: subject as TimedShot["subject"],
    camera: "push_in",
    index: i,
    start: i * len,
    end: (i + 1) * len,
  }));

describe("Cinematic 3D: style library and configuration", () => {
  it("adds Cinematic 3D Explainer and leaves every existing style as it was", () => {
    const t = template("cinematic_3d")!;
    expect(t).toMatchObject({ name: "Cinematic 3D Explainer", renderer: "three_cinematic" });
    expect(StyleParams.parse(t.defaults).cinematic).toEqual(DEFAULT_CINEMATIC);
    expect(TEMPLATES.map((x) => [x.id, x.renderer])).toEqual([
      ["basic_motion", "ffmpeg_motion"],
      ["animated_data", "ffmpeg_motion"],
      ["saas_demo", "chrome_motion"],
      ["cinematic_3d", "three_cinematic"],
      ["visual_composer", "chrome_composer"],
      ["clay_terracotta", null],
      ["presenter", null],
    ]);
    for (const id of ["basic_motion", "animated_data", "saas_demo"]) expect(template(id)!.defaults.cinematic).toBeUndefined();
  });

  it("accepts only reviewed scenes and preset values; a config can carry no code", () => {
    expect(() => checkCinematic(SCRIPT, { ...DEFAULT_CINEMATIC, scene: "custom_js" })).toThrow(/invalid/);
    expect(() => checkCinematic(SCRIPT, { ...DEFAULT_CINEMATIC, lighting: "neon" })).toThrow(/invalid/);
    expect(() => checkCinematic(SCRIPT, { ...DEFAULT_CINEMATIC, lens: 85 })).toThrow(/invalid/);
    expect(() =>
      checkCinematic(SCRIPT, { ...DEFAULT_CINEMATIC, shots: [{ beatId: "nope", subject: "requests", camera: "orbit" }] }),
    ).toThrow(/unknown scene/);
    expect(() => checkCinematic(SCRIPT, { ...DEFAULT_CINEMATIC, quality: "preview", samples: 32 })).toThrow(/1-8 sub-frames/);
    // unknown keys (e.g. a "code" field a model might add) are dropped, never stored or executed
    const c = CinematicConfig.parse({ ...DEFAULT_CINEMATIC, code: "alert(1)", sceneScript: "fetch('x')" });
    expect(Object.keys(c)).not.toContain("code");
    expect(Object.keys(c)).not.toContain("sceneScript");
  });

  it("the default storyboard walks the story in order: requests, analysis, context, approval, done", () => {
    expect(defaultShots(SCRIPT).map((s) => s.subject)).toEqual(["requests", "analysis", "context", "approval", "done"]);
    // a saved choice survives; a storyboard for an older script falls back per beat
    const mine = shotsFor(SCRIPT, { ...DEFAULT_CINEMATIC, shots: [{ beatId: "s2", subject: "overview", camera: "top_down" }] });
    expect(mine.find((s) => s.beatId === "s2")).toEqual({ beatId: "s2", subject: "overview", camera: "top_down" });
    expect(mine).toHaveLength(5);
  });

  it("the story timeline always completes, in order, inside the film, and every action has a sound", () => {
    for (const subjects of [
      ["requests", "analysis", "context", "approval", "done"],
      ["overview", "overview", "done"], // stations never shown still happen
      ["done", "requests", "analysis"], // out of order: the story still runs forward
    ]) {
      const shots = timed(subjects);
      const total = shots.at(-1)!.end + 0.6;
      const { events, sfx } = storyTimeline(shots, total);
      expect(events.map((e) => e.station)).toEqual([...STATIONS]);
      expect(events[0]!.at).toBe(0); // the hook moves in frame 1
      for (let i = 1; i < events.length; i++) expect(events[i]!.at).toBeGreaterThan(events[i - 1]!.at);
      expect(events.at(-1)!.at).toBeLessThan(total);
      expect(sfx.every((q, i) => q.at < total && (i === 0 || q.at >= sfx[i - 1]!.at))).toBe(true);
      for (const kind of ["drop", "pop", "scan", "stamp", "chime"]) expect(sfx.some((q) => q.kind === kind)).toBe(true);
    }
  });

  it("stills default to the middle of each shot; estimates come from the measured speed table", () => {
    const shots = timed(["requests", "analysis"], 4);
    expect(stillTimesFor(shots, DEFAULT_CINEMATIC, 8.6)).toEqual([2, 6]);
    expect(stillTimesFor(shots, { ...DEFAULT_CINEMATIC, stillTimes: [1, 1, 99] }, 8.6)).toEqual([1, 8.55]);
    expect(samplesFor({ quality: "final", samples: null })).toBe(QUALITY.final.samples);
    expect(estimateRenderSeconds(20, { quality: "final", samples: null })).toBeGreaterThan(
      estimateRenderSeconds(20, { quality: "preview", samples: null }) * 4,
    );
  });

  it("the page source is fixed, deterministic and self-contained", () => {
    expect(CINEMATIC_RUNTIME).not.toMatch(/Math\.random|Date\.now|performance\.now|fetch\(|XMLHttpRequest|innerHTML|eval\(|new Function/);
    expect(CINEMATIC_RUNTIME).not.toMatch(/https?:\/\//);
  });
});

const canRender = ffmpegAvailable() && !!chromePath() && threeAvailable();
describe.skipIf(!canRender)("Cinematic 3D: real renders (GPU Chrome + ffmpeg)", () => {
  it(
    "renders 9:16 stills with the sub-frames the QUALITY table names, and every frame is a pure function of t",
    { timeout: 300_000 },
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-cine-"));
      try {
        const t = template("cinematic_3d")!;
        const c = { ...DEFAULT_CINEMATIC, quality: "stills" as const, stillTimes: [1.2, 4.5] };
        const r = await renderCinematic({
          dir,
          script: SCRIPT,
          template: t,
          style: { ...t.defaults, cinematic: c },
          cinematic: c,
          voice: "none",
          maxDeliveryBytes: 450_000,
        });
        // the renderer consulted the table: no override -> exactly QUALITY.stills.samples, frames = stills x hold
        expect(r.meta.samples).toBe(QUALITY.stills.samples);
        // the 450 kB test limit forces the one-time bitrate cap; the file then fits and says so
        expect(r.meta.delivery.capped).toBe(true);
        expect(r.probe.bytes).toBeLessThanOrEqual(450_000);
        expect(r.frames).toBe(2 * Math.round(QUALITY.stills.holdSec * 30));
        expect(countFrames(r.file)).toBe(r.frames);
        expect(probe(r.file)).toMatchObject({ width: 1080, height: 1920, videoCodec: "h264", pixFmt: "yuv420p", audioCodec: "aac" });
        expect(decodesCleanly(r.file)).toBe(true);
        expect(fs.readdirSync(path.join(dir, "stills"))).toEqual(["t001.200.jpg", "t004.500.jpg"]);
        // seek test: frame 4.5 s rendered alone matches the same frame inside the encoded master
        const [alone] = await cinematicStills(dir, [4.5], r.meta.samples);
        const ref = path.join(dir, "ref.png");
        spawnSync("ffmpeg", [
          "-v",
          "error",
          "-y",
          "-i",
          path.join(dir, "master.mp4"),
          "-vf",
          "select=eq(n\\,45),scale=in_range=tv:out_range=pc",
          "-frames:v",
          "1",
          ref,
        ]);
        const p = spawnSync("ffmpeg", ["-hide_banner", "-i", alone!, "-i", ref, "-lavfi", "psnr", "-f", "null", "-"], { encoding: "utf8" });
        const db = Number(/average:([\d.]+)/.exec(p.stderr)?.[1] ?? 0);
        expect(db).toBeGreaterThan(40);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
