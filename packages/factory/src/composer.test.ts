import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  ScriptContent,
  ComposerConfig,
  proposeStoryboard,
  checkStoryboard,
  linesNeeded,
  AAF_DESIGN,
  MIN_SCREEN_TEXT_PX,
  synthesizeEleven,
  estimateChars,
  spokenText,
  ElevenConfig,
  renderComposer,
  ffmpegAvailable,
  repairScene,
  fitText,
  evidenceIds,
  ComposerScene,
} from "./index";

const SCRIPT = ScriptContent.parse({
  title: "Every test passed. Real data still broke it.",
  language: "en",
  platform: "linkedin",
  durationSec: 30,
  audience: "founders",
  objective: "credibility",
  hook: { id: "hook", voice: "Every test passed. Real data still broke it.", onScreen: "Every test passed.", visual: "title" },
  scenes: [
    { id: "s1", voice: "It silently dropped 12 of 21 lines.", onScreen: "12 of 21 dropped", visual: "point" },
    { id: "s2", voice: "We fixed it the same day.", onScreen: "Fixed", visual: "point" },
  ],
  cta: { id: "cta", voice: "Test AI on your real work.", onScreen: "Where did yours break?", visual: "cta" },
  evidence: [{ id: "e1", text: "The importer dropped 12 of 21 lines; after the fix all 21 were kept and 9 had been kept before.", source: "commit a541042" }],
  claimsToVerify: [],
  origin: "edited",
  model: null,
});
const SCREEN = { key: "s.png", width: 1600, height: 1300, textPx: 39, source: "test" };
const base = (scenes: unknown[], screens: unknown[] = [SCREEN]) => ComposerConfig.parse({ scenes, screens });
const good = () =>
  base([
    { id: "v1", type: "kinetic", beat: "hook", params: { lines: ["Every test *passed.*", "Real data", "still *broke* it."] } },
    { id: "v2", type: "rows", beat: "s1", message: "12 vanished", evidence: ["e1"], disclosure: "illustrative", params: { total: 21, lost: 12, phase: "lose" } },
    { id: "v3", type: "screenshot", beat: "s2", message: "Every test had passed", evidence: ["e1"], disclosure: "real", params: { screen: 0, crop: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 } } },
    { id: "v4", type: "endcard", beat: "cta", params: { lines: ["Test AI on your", "*real* work."], button: "Comment below" } },
  ]);

describe("Visual Composer quality gates", () => {
  it("passes a storyboard whose numbers come from the evidence, with labelled reconstructions and a legible real screen", () => {
    expect(checkStoryboard(good(), SCRIPT).filter((g) => g.level === "block")).toEqual([]);
  });
  it("blocks a number that is not in the evidence (including the rows that remain), and a citation that does not exist", () => {
    const c = good();
    c.scenes[1]!.params.lost = 13; // 21 - 13 = 8: neither 13 nor 8 is in the evidence
    c.scenes[1]!.evidence = ["e9"];
    const msgs = checkStoryboard(c, SCRIPT).filter((g) => g.level === "block").map((g) => g.message).join(" | ");
    expect(msgs).toMatch(/shows 13/);
    expect(msgs).toMatch(/shows 8/);
    expect(msgs).toMatch(/cites e9/);
  });
  it("blocks a reconstruction that is not labelled, and an uncovered narration line", () => {
    const c = good();
    c.scenes[1]!.disclosure = "none";
    c.scenes.splice(2, 1); // s2 has no scene now
    const blocks = checkStoryboard(c, SCRIPT).filter((g) => g.level === "block");
    expect(blocks.some((g) => g.check === "disclosure")).toBe(true);
    expect(blocks.some((g) => g.check === "structure" && /s2/.test(g.message))).toBe(true);
  });
  it("blocks an unreadably small screenshot on a phone (whole wide page) and accepts a close-up", () => {
    const c = good();
    c.scenes[2]!.params.crop = { x: 0, y: 0, w: 1, h: 1 }; // 39 px text * 936 / 1600 = 23 px
    expect(checkStoryboard(c, SCRIPT).some((g) => g.check === "legibility" && g.level === "block")).toBe(true);
    c.scenes[2]!.params.crop = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 }; // 39 * 936 / 960 = 38 px
    expect(checkStoryboard(c, SCRIPT).some((g) => g.check === "legibility")).toBe(false);
    expect(MIN_SCREEN_TEXT_PX).toBeGreaterThan(20);
  });
  it("blocks headlines and kinetic text that would wrap into the caption band", () => {
    const c = good();
    c.scenes[0]!.params.lines = ["Every single automated test passed", "and the real data still broke it badly", "again"];
    c.scenes[1]!.message = "Twelve of the twenty-one lines vanished without any error at all";
    const checks = checkStoryboard(c, SCRIPT).filter((g) => g.level === "block").map((g) => g.check);
    expect(checks).toContain("headline_fit");
    expect(checks).toContain("caption_safe");
  });
  it("line fitting reads the design system's content width (narrower sides fit more per line)", () => {
    const text = "Every test passed in every run";
    expect(linesNeeded(text, 100)).toBeGreaterThan(linesNeeded(text, 100, 1080));
    expect(linesNeeded(text, 100)).toBe(linesNeeded(text, 100, 1080 - 2 * AAF_DESIGN.zones.sides));
  });
  it("warns when screenshots carry the story", () => {
    const shots = ["hook", "s1", "s2", "cta"].map((b, i) => ({ id: `v${i}`, type: "screenshot", beat: b, disclosure: "real", params: { screen: 0, crop: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 } } }));
    const f = checkStoryboard(base(shots), SCRIPT);
    expect(f.some((g) => g.check === "diversity")).toBe(true);
  });
  it("the deterministic proposal covers every line, turns the CTA into an end card and a number into a stat", () => {
    const c = proposeStoryboard(SCRIPT);
    expect(c.scenes.map((s) => s.beat)).toEqual(["hook", "s1", "s2", "cta"]);
    expect(c.scenes[1]!.type).toBe("stat");
    expect(c.scenes[1]!.params.value).toBe("12");
    expect(c.scenes.at(-1)!.type).toBe("endcard");
  });
});

describe("Creative director repair (presentation only, never facts)", () => {
  it("fitting keeps every letter (only whole words are dropped), and cited evidence ids are read from free text", () => {
    expect(fitText("Tests passed, sadly still", 76, 2)).toBe("Tests passed, sadly still");
    expect(fitText("Every single automated test passed and the real data still broke it", 100, 2).split(" ").every((w) => "Every single automated test passed and the real data still broke it".includes(w))).toBe(true);
    expect(evidenceIds(["e1: The importer dropped 12 of 21 lines", "e2", "see e1 again", "notes"])).toEqual(["e1", "e2"]);
  });
  it("fits headlines, gives an uncropped screenshot a legible crop, and labels reconstructions; numbers are untouched", () => {
    const long = repairScene(ComposerScene.parse({ id: "v1", type: "rows", beat: "s1", message: "Every test passed and the real data still broke it badly", params: { total: 21, lost: 12, phase: "lose" } }), []);
    expect(linesNeeded(long.message, 76)).toBeLessThanOrEqual(2);
    expect(long.disclosure).toBe("illustrative");
    expect([long.params.total, long.params.lost]).toEqual([21, 12]);
    const shot = repairScene(ComposerScene.parse({ id: "v2", type: "screenshot", beat: "s2", params: { screen: 0 } }), [SCREEN]);
    expect(shot.disclosure).toBe("real");
    const c = base([...good().scenes.slice(0, 2), { ...shot, evidence: ["e1"] }, good().scenes[3]]);
    expect(checkStoryboard(c, SCRIPT).some((g) => g.check === "legibility")).toBe(false);
    const concept = repairScene(ComposerScene.parse({ id: "v3", type: "process", beat: "s2", params: { steps: ["Observe", "Fix"] } }), []);
    expect(concept.disclosure).toBe("conceptual");
    // a statistic labelled "real screen" (seen from the model) is blocked by the gate and unlabelled by the repair
    const stat = ComposerScene.parse({ id: "v4", type: "stat", beat: "s1", disclosure: "real", disclosureText: "Real screen", evidence: ["e1"], params: { value: "21" } });
    expect(checkStoryboard(base([good().scenes[0], stat, good().scenes[2], good().scenes[3]]), SCRIPT).some((g) => g.level === "block" && /Only a screenshot/.test(g.message))).toBe(true);
    expect(repairScene(stat, []).disclosure).toBe("none");
  });
});

describe("Visual Composer render guards (before any frame)", () => {
  it("refuses a storyboard that fails a gate, and a final render of an unapproved storyboard", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-comp-"));
    const bad = good();
    bad.scenes[1]!.params.lost = 13;
    await expect(renderComposer({ dir, script: SCRIPT, composer: bad, screenFiles: {}, voice: { kind: "none" } })).rejects.toThrow(/not ready/);
    await expect(renderComposer({ dir, script: SCRIPT, composer: good(), screenFiles: {}, voice: { kind: "none" } })).rejects.toThrow(/Approve the storyboard/);
  });
});

describe.skipIf(!ffmpegAvailable())("ElevenLabs adapter (no network: fetch is injected)", () => {
  const cfg = ElevenConfig.parse({ voiceId: "cjVigY5qzO86Huf0OWal", voiceName: "Eric", settings: { speed: 0.95, stability: 0.4 }, pronunciations: [{ write: "AAF", say: "triple-A-F" }] });
  function fakeMp3(dir: string, sec: number) {
    const f = path.join(dir, "fake.mp3");
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=220:duration=${sec}`, "-c:a", "libmp3lame", f]);
    return fs.readFileSync(f).toString("base64");
  }
  function fakeFetch(dir: string, text: string, calls: { url: string; body: Record<string, unknown> }[]) {
    const audio = fakeMp3(dir, 1.2);
    const chars = [...text];
    const starts = chars.map((_, i) => +(i * 0.05).toFixed(3));
    return (async (url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return new Response(
        JSON.stringify({ audio_base64: audio, alignment: { characters: chars, character_start_times_seconds: starts, character_end_times_seconds: starts.map((s) => +(s + 0.05).toFixed(3)) } }),
        { status: 200, headers: { "request-id": "req-1" } },
      );
    }) as unknown as typeof fetch;
  }

  it("refuses an uncached take beyond the approved characters without calling the API", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-el-"));
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const ctx = { apiKey: "k", cacheDir: path.join(dir, "cache"), approvedChars: 5, spent: { chars: 0 }, fetchImpl: fakeFetch(dir, "x", calls) };
    await expect(synthesizeEleven("We fixed it the same day.", path.join(dir, "a.wav"), cfg, ctx)).rejects.toThrow(/approval|Approve/);
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(path.join(dir, "cache", "usage.jsonl"))).toBe(false);
  });

  it("sends the chosen voice settings and pronunciation, measures word times, logs usage, and never pays twice", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-el-"));
    const text = "AAF fixed it today.";
    const said = spokenText(text, cfg);
    expect(said).toBe("triple-A-F fixed it today.");
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const ctx = { apiKey: "k", cacheDir: path.join(dir, "cache"), approvedChars: 100, spent: { chars: 0 }, fetchImpl: fakeFetch(dir, said, calls) };
    const r1 = await synthesizeEleven(text, path.join(dir, "a.wav"), cfg, ctx);
    expect(r1.cached).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain("/cjVigY5qzO86Huf0OWal/with-timestamps");
    expect(calls[0]!.body["text"]).toBe(said);
    expect((calls[0]!.body["voice_settings"] as { speed: number; stability: number }).speed).toBe(0.95);
    expect((calls[0]!.body["voice_settings"] as { speed: number; stability: number }).stability).toBe(0.4);
    const words = JSON.parse(fs.readFileSync(path.join(dir, "a.words.json"), "utf8"));
    expect(words.timing).toBe("measured");
    expect(words.words.map((w: { word: string }) => w.word)).toEqual(["AAF", "fixed", "it", "today."]); // subtitles keep the written word
    const log = fs.readFileSync(path.join(dir, "cache", "usage.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(log).toHaveLength(1);
    expect(log[0].chars).toBe([...said].length);
    expect(JSON.stringify(log)).not.toContain('"k"');
    // same line again: from the cache, no key and no budget needed, no call
    const r2 = await synthesizeEleven(text, path.join(dir, "b.wav"), cfg, { apiKey: undefined, cacheDir: path.join(dir, "cache"), approvedChars: 0, spent: { chars: 0 } });
    expect(r2.cached).toBe(true);
    expect(calls).toHaveLength(1);
    expect(estimateChars([text, "A new line."], cfg, path.join(dir, "cache"))).toEqual({ total: [...said].length + 11, uncached: 11, cachedLines: 1 });
  });

  it("refuses a cloned voice without a consent reference", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-el-"));
    const cloned = ElevenConfig.parse({ voiceId: "20zUtLxCwVzsFDWub4sB", kind: "cloned" });
    await expect(
      synthesizeEleven("Hello there.", path.join(dir, "a.wav"), cloned, { apiKey: "k", cacheDir: dir, approvedChars: 100, spent: { chars: 0 } }),
    ).rejects.toThrow(/consent/);
  });
});
