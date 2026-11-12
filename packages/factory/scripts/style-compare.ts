/**
 * Renders ONE script in Basic Motion and in SaaS Demo, then builds a side-by-side comparison sheet.
 *
 *   # 1. capture real Command Center screens from a LOCAL server (dev accounts, in-memory data):
 *   AAF_DEV_EMAIL=... AAF_DEV_PASSWORD=... pnpm --filter @aaf/factory exec tsx scripts/style-compare.ts --capture http://localhost:3117 --out <dir>
 *   # 2. render both styles and the sheet:
 *   pnpm --filter @aaf/factory exec tsx scripts/style-compare.ts --render --out <dir>
 *
 * Local tooling only: it signs in to a localhost server and never uploads anything.
 */
import fs from "node:fs";
import path from "node:path";
import { launchChrome } from "../src/render/chrome";
import { renderMotion } from "../src/render/motion";
import { renderSaasDemo, saasDemoStills } from "../src/render/saas-demo";
import { ffmpeg } from "../src/render/ffmpeg";
import { DEFAULT_DEMO, template, TEMPLATES, type SaasDemoConfig, type StyleParams } from "../src/styles";
import type { ScriptContent } from "../src/script";

const arg = (k: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const OUT = path.resolve(arg("--out") ?? "style-compare");
fs.mkdirSync(OUT, { recursive: true });

const PAGES = [
  { name: "approvals", path: "/approvals" },
  { name: "scripts", path: "/factory/scripts" },
  { name: "production", path: "/factory/production" },
  { name: "publishing", path: "/publishing" },
  { name: "overview", path: "/overview" },
];

async function capture(origin: string) {
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) throw new Error("--capture only signs in to a local server");
  const email = process.env.AAF_DEV_EMAIL, password = process.env.AAF_DEV_PASSWORD;
  if (!email || !password) throw new Error("set AAF_DEV_EMAIL and AAF_DEV_PASSWORD (the local dev account)");
  const page = await launchChrome({ width: 1440, height: 900 });
  try {
    await page.goto(`${origin}/login`);
    await page.eval(`(() => { const set = (id, v) => { const e = document.getElementById(id); const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; s.call(e, v); e.dispatchEvent(new Event("input", { bubbles: true })); };
      set("email", ${JSON.stringify(email)}); set("password", ${JSON.stringify(password)}); document.querySelector("form button[type=submit]").click(); })()`);
    await page.waitFor(`location.pathname.startsWith("/overview")`, 20_000);
    for (const p of PAGES) {
      await page.goto(origin + p.path);
      await new Promise((r) => setTimeout(r, 700));
      fs.writeFileSync(path.join(OUT, `screen-${p.name}.png`), await page.shot("png"));
      console.log("captured", p.path);
    }
  } finally {
    await page.close();
  }
}

/** Original sample script. Every claim is checkable in this repository (docs/content-factory.md, the staging report). */
const SCRIPT: ScriptContent = {
  title: "AAF Command Center",
  language: "en",
  platform: "instagram_reels",
  durationSec: 30,
  audience: "founders who want AI help without losing control",
  objective: "credibility",
  hook: { id: "hook", voice: "My AI drafts everything. It sends nothing until I say yes.", onScreen: "AI drafts. I approve.", visual: "title" },
  scenes: [
    { id: "s1", voice: "Every draft lands in one approval queue, with the record it came from.", onScreen: "One approval queue", visual: "screen" },
    { id: "s2", voice: "Scripts start from my own evidence, then lock before anything is filmed.", onScreen: "Scripts from real evidence", visual: "screen" },
    { id: "s3", voice: "The studio renders the video and plays it back right here.", onScreen: "Render and review", visual: "screen" },
    {
      id: "s4",
      voice: "Thirty of thirty factory, storage and publishing tests passed against staging.",
      onScreen: "Tested before it ships",
      visual: "stat",
      stat: { value: "30", label: "of 30 staging tests passed" },
    },
  ],
  cta: { id: "cta", voice: "Approve once. Publish when you decide.", onScreen: "You stay in control", visual: "cta" },
  evidence: [{ id: "e1", text: "30/30 factory, storage and publishing tests against staging", source: "docs/staging-change-content-factory.md" }],
  claimsToVerify: [],
};

/** screens.json: [{file, focus: {x,y,w,h} fractions of the screenshot, callout}] in scene order (hook first). */
const SCREENS: { file: string; focus: SaasDemoConfig["screens"][number]["focus"]; callout: string | null }[] = fs.existsSync(path.join(OUT, "screens.json"))
  ? JSON.parse(fs.readFileSync(path.join(OUT, "screens.json"), "utf8"))
  : PAGES.slice(0, 4).map((p) => ({ file: `screen-${p.name}.png`, focus: null, callout: null }));

async function render() {
  const voice = (arg("--voice") ?? "local_windows") as "local_windows" | "none";
  const basic = template("basic_motion")!;
  const saas = template("saas_demo")!;
  const demo: SaasDemoConfig = {
    ...DEFAULT_DEMO,
    screens: SCREENS.map((sc, i) => ({ key: `${i}-${sc.file}`, width: 1440, height: 900, focus: sc.focus, callout: sc.callout })),
  };
  const saasStyle: StyleParams = { ...saas.defaults, demo };
  const files = Object.fromEntries(SCREENS.map((sc, i) => [`${i}-${sc.file}`, path.join(OUT, sc.file)]));

  const t0 = Date.now();
  const b = await renderMotion({ dir: path.join(OUT, "basic"), script: SCRIPT, template: basic, style: basic.defaults, voice });
  const tb = (Date.now() - t0) / 1000;
  const t1 = Date.now();
  const s = await renderSaasDemo({
    dir: path.join(OUT, "saas"),
    script: SCRIPT,
    template: saas,
    style: saasStyle,
    demo,
    screenFiles: files,
    voice,
    onStep: async (p, note) => void (p % 10 === 0 || /frames/.test(note) ? process.stdout.write(`  ${p}% ${note}\n`) : undefined),
  });
  const ts = (Date.now() - t1) / 1000;
  fs.copyFileSync(b.file, path.join(OUT, "basic-motion.mp4"));
  fs.copyFileSync(s.file, path.join(OUT, "saas-demo.mp4"));

  // comparison: the same moments of both videos, side by side (top Basic Motion, bottom SaaS Demo)
  const times = s.storyboard.scenes.map((sc) => +Math.min(sc.end - 0.15, sc.start + (sc.end - sc.start) * 0.72).toFixed(2));
  const stills = await saasDemoStills(path.join(OUT, "saas"), times);
  const sheet = path.join(OUT, "sheet");
  fs.mkdirSync(sheet, { recursive: true });
  stills.forEach((buf, i) => fs.writeFileSync(path.join(sheet, `s${i}.jpg`), buf));
  times.forEach((t, i) => ffmpeg(["-ss", String(t), "-i", path.join(OUT, "basic-motion.mp4"), "-frames:v", "1", "-q:v", "3", path.join(sheet, `b${i}.jpg`)]));
  const n = times.length;
  const inputs = [...times.map((_, i) => ["-i", path.join(sheet, `b${i}.jpg`)]), ...times.map((_, i) => ["-i", path.join(sheet, `s${i}.jpg`)])].flat();
  const scale = Array.from({ length: 2 * n }, (_, i) => `[${i}:v]scale=360:640,pad=368:648:4:4:color=0x111111[v${i}]`).join(";");
  const layout = Array.from({ length: 2 * n }, (_, i) => `${(i % n) * 368}_${Math.floor(i / n) * 648}`).join("|");
  ffmpeg([...inputs, "-filter_complex", `${scale};${Array.from({ length: 2 * n }, (_, i) => `[v${i}]`).join("")}xstack=inputs=${2 * n}:layout=${layout}[o]`, "-map", "[o]", "-q:v", "3", path.join(OUT, "comparison.jpg")]);

  const report = {
    script: SCRIPT.title,
    basicMotion: { file: "basic-motion.mp4", sha256: b.sha256, ...b.probe, renderSeconds: tb },
    saasDemo: { file: "saas-demo.mp4", sha256: s.sha256, ...s.probe, renderSeconds: ts, frames: s.frames, wordTiming: s.wordTiming },
    comparison: { file: "comparison.jpg", rows: ["Basic Motion", "SaaS Demo"], times },
    templates: TEMPLATES.map((t) => `${t.id}:${t.renderer ?? "blocked"}`),
  };
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report, null, 1));
}

const origin = arg("--capture");
if (origin) await capture(origin);
if (process.argv.includes("--render")) await render();
const at = arg("--stills"); // e.g. --stills 3.5,19.5: full-size SaaS Demo frames for review
if (at) {
  const ts = at.split(",").map(Number);
  (await saasDemoStills(path.join(OUT, "saas"), ts)).forEach((b, i) => fs.writeFileSync(path.join(OUT, `still-${ts[i]}.jpg`), b));
}
process.exit(0);
