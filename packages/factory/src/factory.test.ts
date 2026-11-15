import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  scriptFromEvidence,
  scriptProblems,
  editBeat,
  generateScript,
  buildStoryboard,
  captionChunks,
  critique,
  template,
  TEMPLATES,
  paramsFromBlueprint,
  renderMotion,
  ffmpegAvailable,
  voices,
  probe,
  decodesCleanly,
  wrap,
  renderSaasDemo,
  saasDemoStills,
  chromePath,
  produceRender,
  LocalMediaStore,
  screenInfo,
  DEFAULT_DEMO,
  ffmpeg,
  type ScriptBrief,
  type RenderPlan,
} from "./index";

export const BRIEF: ScriptBrief = {
  idea: "Our AI never drafts from a record that does not exist",
  evidence:
    "I built a check that discards any AI follow-up that cites a NetworkRadar record which does not exist. In the first week it discarded 3 drafts that looked fine but were invented. The owner now approves only drafts with real sources. Nothing is sent without that approval.",
  evidenceSource: "AAF Company OS, R2.1 relationship follow-ups",
  audience: "founders of small service businesses in Greece",
  objective: "credibility",
  platform: "instagram_reels",
  language: "en",
  durationSec: 30,
};
const basic = template("basic_motion")!;

describe("Script Studio", () => {
  it("assembles a script only from the owner's own sentences, labelled as such, with the number flagged for checking", () => {
    const s = scriptFromEvidence(BRIEF);
    expect(s.origin).toBe("assembled_from_evidence");
    expect(s.model).toBeNull();
    expect(s.scenes.map((b) => b.voice).every((v) => BRIEF.evidence.includes(v))).toBe(true);
    expect(s.scenes.some((b) => b.visual === "stat" && b.stat?.value === "3")).toBe(true);
    expect(s.claimsToVerify.join()).toMatch(/3 drafts/);
    expect(scriptProblems(s)).toEqual([]);
  });
  it("a stat value takes a unit only as a whole word (21 hand-picked lines is 21, 3 h is 3 h)", () => {
    const stat = (evidence: string) => scriptFromEvidence({ ...BRIEF, evidence }).scenes.find((b) => b.visual === "stat")!.stat!.value;
    expect(stat("It received 21 hand-picked questions. It kept only some of them.")).toBe("21");
    expect(stat("It saves 3 h every week. The team noticed it.")).toBe("3 h");
    expect(stat("Costs fell by 40% in a month. Nobody expected it.")).toBe("40%");
    expect(stat("We dropped 12, then fixed it. Every test passed.")).toBe("12");
  });
  it("keeps every letter of a stat label (only whitespace is collapsed)", () => {
    const s = scriptFromEvidence({
      ...BRIEF,
      evidence: "The first time our research importer ran, it dropped 12 of 21 lines. Every test had passed before that.",
    });
    const stat = s.scenes.find((b) => b.visual === "stat")!;
    expect(stat.stat!.value).toBe("12");
    expect(stat.stat!.label).toMatch(/^The first time our research importer/);
  });
  it("refuses a script with nothing real to say, and flags generic motivation", () => {
    expect(() => scriptFromEvidence({ ...BRIEF, evidence: "Just one line" })).toThrow(/two sentences/);
    const s = editBeat(scriptFromEvidence(BRIEF), "s2", { voice: "This is a game-changer that will unlock your potential." });
    expect(s.origin).toBe("edited");
    expect(scriptProblems(s).join()).toMatch(/generic/);
  });
  it("AI drafting never falls back to a template when no model is configured", async () => {
    await expect(generateScript(undefined, "ws", BRIEF)).rejects.toThrow(/No model is configured/);
  });
  it("discards an AI draft that uses a number not in the evidence", async () => {
    const router = {
      available: () => true,
      structured: async () => ({
        value: {
          title: "t",
          hook: { voice: "Three invented drafts, caught.", onScreen: "Caught" },
          scenes: [
            { voice: "We caught 40 drafts.", onScreen: "40", visual: "stat", stat: { value: "40", label: "drafts" }, evidenceIds: ["e1"] },
            { voice: "Only real sources pass.", onScreen: "Real sources", visual: "point", stat: null, evidenceIds: ["e1"] },
          ],
          cta: { voice: "Comment SOURCES.", onScreen: "Comment SOURCES" },
          claimsToVerify: [],
        },
        modelLabel: "m",
        tokensIn: 1,
        tokensOut: 1,
        costEur: 0,
        latencyMs: 1,
        billing: "api_metered",
      }),
    } as never;
    await expect(generateScript(router, "ws", BRIEF)).rejects.toThrow(/not in your evidence/);
  });
  it("a stat matches our own numbers however they are written, and never borrows a number from research about others", async () => {
    const draft = (value: string, ids: string[]) =>
      ({
        available: () => true,
        structured: async () => ({
          value: {
            title: "t",
            hook: { voice: "Three invented drafts, caught.", onScreen: "Caught" },
            scenes: [
              { voice: `We caught ${value} drafts.`, onScreen: value, visual: "stat", stat: { value, label: "drafts" }, evidenceIds: ids },
              { voice: "Only real sources pass.", onScreen: "Real sources", visual: "point", stat: null, evidenceIds: ["e1"] },
            ],
            cta: { voice: "Comment SOURCES.", onScreen: "Comment SOURCES" },
            claimsToVerify: [],
          },
          modelLabel: "m",
          tokensIn: 1,
          tokensOut: 1,
          costEur: 0,
          latencyMs: 1,
          billing: "api_metered",
        }),
      }) as never;
    const withResearch = {
      ...BRIEF,
      sources: [{ id: "", text: "Observed post: we saved 20 hours a week", source: "https://www.tiktok.com/@x/video/1" }],
    };
    const ok = await generateScript(draft("3 drafts", ["e1"]), "ws", { ...withResearch, hook: "Three drafts looked perfect" });
    expect(ok.content.evidence.map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(ok.content.hook.voice).toBe("Three drafts looked perfect."); // the owner's chosen hook, not the model's
    await expect(generateScript(draft("20", ["e2"]), "ws", withResearch)).rejects.toThrow(/not in your evidence/);
    await expect(generateScript(draft("30", ["e1"]), "ws", withResearch)).rejects.toThrow(/not in your evidence/); // "3" is ours, "30" is not
  });
});

describe("Storyboard and pre-publish review", () => {
  const s = scriptFromEvidence(BRIEF);
  it("times beats and captions on a timeline; captions never exceed ~4 words", () => {
    const sb = buildStoryboard(s, basic.defaults);
    expect(sb.timing).toBe("estimated");
    expect(sb.scenes[0]!.start).toBe(0);
    for (const sc of sb.scenes) for (const c of sc.captions) expect(c.text.split(" ").length).toBeLessThanOrEqual(4);
    expect(captionChunks("one two three four five six", 0, 6).map((c) => c.text)).toEqual(["one two three four", "five six"]);
  });
  it("review notes carry exact timestamps and make no viral/watch-time claim", () => {
    const long = editBeat(s, "hook", { voice: "This hook goes on and on for far too many words before it ever says anything at all." });
    const notes = critique(buildStoryboard(long, basic.defaults), long, basic.defaults);
    expect(notes.find((n) => n.rule === "first_3_seconds")).toMatchObject({ at: 0, severity: "fix" });
    expect(JSON.stringify(notes)).not.toMatch(/viral|score|watch[- ]time/i);
  });
});

describe("Style Library", () => {
  it("only templates with a real renderer are renderable; the others state their blocker", () => {
    expect(TEMPLATES.filter((t) => t.renderer).map((t) => t.id)).toEqual(["basic_motion", "animated_data", "saas_demo", "cinematic_3d", "visual_composer"]);
    for (const t of TEMPLATES.filter((t) => !t.renderer)) expect(t.blockedBy).toBeTruthy();
  });
  it("a blueprint maps observed pacing onto the dials", () => {
    const p = paramsFromBlueprint(basic.defaults, {
      referenceUrl: "https://example.com/r",
      authorized: true,
      cutsPerMinute: 40,
      typography: "bold sans",
      layout: "centered",
      motion: "slide",
      colorTreatment: "dark",
      captionPlacement: "middle",
    });
    expect(p).toMatchObject({ pace: 1.13, density: 3, captions: "middle" });
  });
  it("wraps on-screen text into short lines", () => {
    expect(wrap("Our AI never drafts from a record", 18)).toBe("Our AI never\ndrafts from a\nrecord");
  });
});

const canRender = ffmpegAvailable() && voices().some((v) => v.id === "local_windows" && v.available);
describe.skipIf(!canRender)("deterministic renderer (real ffmpeg + offline voice)", () => {
  it("renders a real 1080x1920 H.264/AAC MP4 with narration and captions that decodes end to end; a revision re-uses unchanged voice", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-render-"));
    const s = scriptFromEvidence(BRIEF);
    const r1 = await renderMotion({
      dir: path.join(root, "v1"),
      script: s,
      template: basic,
      style: basic.defaults,
      voice: "local_windows",
    });
    expect(r1.probe).toMatchObject({ width: 1080, height: 1920, videoCodec: "h264", audioCodec: "aac", pixFmt: "yuv420p" });
    expect(r1.probe.fps).toBe(30);
    expect(r1.probe.durationSec).toBeGreaterThan(12);
    expect(r1.storyboard.timing).toBe("measured");
    expect(decodesCleanly(r1.file)).toBe(true);
    for (const f of ["script.json", "style.json", "storyboard.json", "captions.ass", "filter.txt", "voice/hook.wav"])
      expect(fs.existsSync(path.join(root, "v1", f))).toBe(true);

    // revise one scene: only that beat is re-voiced
    const s2 = editBeat(s, "s2", { voice: "It caught three invented drafts in week one.", onScreen: "3 invented drafts caught" });
    const r2 = await renderMotion({
      dir: path.join(root, "v2"),
      script: s2,
      template: basic,
      style: basic.defaults,
      voice: "local_windows",
      reuseVoiceFrom: path.join(root, "v1"),
    });
    expect(r2.reusedBeats).not.toContain("s2");
    expect(r2.reusedBeats).toContain("hook");
    expect(r2.sha256).not.toBe(r1.sha256);
    expect(probe(r2.file).height).toBe(1920);
    if (process.env.AAF_KEEP_RENDER) console.log("render kept at", root);
    else fs.rmSync(root, { recursive: true, force: true });
  });
  it("a template without a renderer is refused, not substituted", async () => {
    await expect(
      renderMotion({
        dir: fs.mkdtempSync(path.join(os.tmpdir(), "aaf-r-")),
        script: scriptFromEvidence(BRIEF),
        template: template("presenter")!,
        style: basic.defaults,
        voice: "local_windows",
      }),
    ).rejects.toThrow(/cannot render yet/);
  });
  it("a voice without the script's language is refused, not substituted", async () => {
    await expect(
      renderMotion({
        dir: fs.mkdtempSync(path.join(os.tmpdir(), "aaf-r-")),
        script: { ...scriptFromEvidence(BRIEF), language: "el" },
        template: basic,
        style: basic.defaults,
        voice: "local_windows",
      }),
    ).rejects.toThrow(/nothing is substituted/);
  });
});

const saas = template("saas_demo")!;
describe.skipIf(!ffmpegAvailable() || !chromePath())("SaaS Demo renderer (real headless Chrome + ffmpeg)", () => {
  it("renders real screenshots with camera, focus, callout and word-timed subtitles into a checked MP4", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-saas-"));
    const shot = path.join(root, "screen.png");
    ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=1440x900", "-frames:v", "1", shot]);
    const info = screenInfo(fs.readFileSync(shot));
    expect(info).toMatchObject({ ext: "png", width: 1440, height: 900 });
    const voice = voices().some((v) => v.id === "local_windows" && v.available) ? ("local_windows" as const) : ("none" as const);
    const demo = {
      ...DEFAULT_DEMO,
      screens: [{ key: "k/screen.png", width: 1440, height: 900, focus: { x: 0.3, y: 0.3, w: 0.3, h: 0.2 }, callout: "Look here" }],
    };
    const s = scriptFromEvidence(BRIEF);
    const r = await renderSaasDemo({
      dir: path.join(root, "out"),
      script: s,
      template: saas,
      style: { ...saas.defaults, demo },
      demo,
      screenFiles: { "k/screen.png": shot },
      voice,
      fps: 15, // the real renderer runs at 30; 15 keeps this test under a minute
    });
    expect(r.probe).toMatchObject({ width: 1080, height: 1920, videoCodec: "h264", audioCodec: "aac", pixFmt: "yuv420p" });
    expect(r.frames).toBe(Math.round(r.storyboard.total * 15));
    expect(r.wordTiming).toBe(voice === "local_windows" ? "measured" : "estimated");
    expect(decodesCleanly(r.file)).toBe(true);
    const data = fs.readFileSync(path.join(root, "out", "demo-data.js"), "utf8");
    expect(data).toContain('"callout":"Look here"');
    expect(data).not.toContain("k/screen.png"); // the page never sees a storage key
    expect(fs.existsSync(path.join(root, "out", "frames"))).toBe(false); // frames are cleaned up
    // deterministic: the same moment renders the same pixels twice, and the camera actually moves
    const [a, b, c] = await saasDemoStills(path.join(root, "out"), [0.4, 0.4, 2.2]);
    expect(a!.equals(b!)).toBe(true);
    expect(a!.equals(c!)).toBe(false);
    fs.rmSync(root, { recursive: true, force: true });
  }, 240_000);

  it("produceRender picks the renderer from the template table: SaaS Demo reads its screenshots from the media store", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aaf-saas-p-"));
    const plan: RenderPlan = {
      ws: "w",
      renderId: "r",
      projectId: "p",
      key: "w/p/r1",
      workDir: path.join(root, "work"),
      script: scriptFromEvidence(BRIEF),
      params: {
        ...saas.defaults,
        demo: { ...DEFAULT_DEMO, screens: [{ key: "w/screens/missing.png", width: 1440, height: 900, focus: null, callout: null }] },
      },
      templateId: "saas_demo",
      voice: "none",
    };
    await expect(produceRender(plan, new LocalMediaStore(root, "http://localhost/x"))).rejects.toThrow(/Media not found/);
    await expect(
      produceRender(
        { ...plan, params: { ...plan.params, demo: { ...DEFAULT_DEMO, screens: [] } } },
        new LocalMediaStore(root, "http://localhost/x"),
      ),
    ).rejects.toThrow(/at least one screenshot/);
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("screenshots are typed by their bytes", () => {
  it("refuses non-images and absurd sizes", () => {
    expect(() => screenInfo(Buffer.from("<svg></svg>"))).toThrow(/PNG, JPEG or WebP/);
    const png = Buffer.alloc(33);
    png.writeUInt32BE(0x89504e47, 0);
    png.write("IHDR", 12, "ascii");
    png.writeUInt32BE(50, 16);
    png.writeUInt32BE(50, 20);
    expect(() => screenInfo(png)).toThrow(/outside 200..8000/);
    expect(() => screenInfo(Buffer.alloc(5 * 1024 * 1024))).toThrow(/at most 4 MB/);
  });
});
