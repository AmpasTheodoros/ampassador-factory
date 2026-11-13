/**
 * Renders the sample Cinematic 3D script locally (no database, no upload): measurement and visual checks.
 *
 *   pnpm --filter @aaf/factory exec tsx scripts/cinematic-sample.ts --quality preview --out <dir>
 *   ... --quality final [--samples 24] [--voice local_windows|none] [--lighting golden_hour] [--seek 4.2]
 *   ... --bench 30 --samples 8      (renders 30 frames at the delivery size and prints seconds per frame)
 *
 * --seek <t> renders frame t alone after the video and prints the PSNR against that frame of the master (the
 * pure-function-of-t check: above 40 dB means the frame does not depend on render order).
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { renderCinematic, cinematicStills, openFilm } from "../src/render/cinematic";
import { template } from "../src/styles";
import { DEFAULT_CINEMATIC, type CinematicConfig } from "../src/cinematic";
import type { ScriptContent } from "../src/script";
import type { VoiceId } from "../src/render/voice";

const arg = (k: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const beat = (id: string, voice: string, onScreen: string, visual: "title" | "point" | "cta" = "point") => ({
  id,
  voice,
  onScreen,
  visual,
});
/** Original sample script. It explains a workflow; it states no results, numbers or customers. */
export const SAMPLE: ScriptContent = {
  title: "From request to done",
  language: "en",
  platform: "instagram_reels",
  durationSec: 20,
  audience: "Operations leads at small companies",
  objective: "awareness",
  hook: beat("hook", "Every request still waits for someone to read it.", "Requests pile up", "title"),
  scenes: [
    beat("s1", "An AI reads each one and pulls out what matters.", "AI reads it"),
    beat("s2", "It checks the request against your rules and history.", "Checks your context"),
    beat("s3", "Nothing moves until a person approves it.", "You approve"),
  ],
  cta: beat("cta", "Then it is done. Ask us how it works.", "Automate the busywork", "cta"),
  evidence: [{ id: "e1", text: "Sample script for the renderer; it makes no factual claim.", source: "internal sample" }],
  claimsToVerify: [],
  origin: "edited",
  model: null,
};

async function main() {
  const out = path.resolve(arg("--out") ?? "cinematic-sample");
  fs.mkdirSync(out, { recursive: true });
  const t = template("cinematic_3d")!;
  const c: CinematicConfig = {
    ...DEFAULT_CINEMATIC,
    quality: (arg("--quality") ?? "preview") as CinematicConfig["quality"],
    samples: arg("--samples") ? Number(arg("--samples")) : null,
    lighting: (arg("--lighting") ?? DEFAULT_CINEMATIC.lighting) as CinematicConfig["lighting"],
    stillTimes: arg("--times") ? arg("--times")!.split(",").map(Number) : [],
    music: (arg("--music") ?? DEFAULT_CINEMATIC.music) as CinematicConfig["music"],
  };
  const style = { ...t.defaults, cinematic: c };
  const voice = (arg("--voice") ?? "local_windows") as VoiceId;
  if (arg("--bench")) {
    // render once at preview to produce the page, then time frames at the requested quality
    const pre = await renderCinematic({
      dir: out,
      script: SAMPLE,
      template: t,
      style,
      cinematic: { ...c, quality: "stills", stillTimes: [1] },
      voice,
    });
    void pre;
    const frames = Number(arg("--bench"));
    const n = Number(arg("--samples") ?? 8);
    const film = await openFilm(out, 1080, 1920);
    try {
      const t0 = Date.now();
      for (let i = 0; i < frames; i++) {
        await film.page.eval(`window.renderAt(${(2 + i / 30).toFixed(4)}, ${n})`);
        await film.page.shot("jpeg", 95);
      }
      console.log(
        `GPU ${film.gpu}\nn=${n}: ${((Date.now() - t0) / 1000 / frames).toFixed(3)} s/frame over ${frames} frames (1080x1920, capture included)`,
      );
    } finally {
      await film.close();
    }
    return;
  }
  const t0 = Date.now();
  const r = await renderCinematic({
    dir: out,
    script: SAMPLE,
    template: t,
    style,
    cinematic: c,
    voice,
    onStep: async (p, note) => void process.stdout.write(`  ${p}% ${note}\n`),
  });
  console.log(
    JSON.stringify(
      {
        file: r.file,
        sha256: r.sha256,
        bytes: r.probe.bytes,
        mb: +(r.probe.bytes / 1e6).toFixed(2),
        duration: r.probe.durationSec,
        frames: r.frames,
        size: `${r.probe.width}x${r.probe.height}`,
        codecs: `${r.probe.videoCodec}/${r.probe.pixFmt}/${r.probe.audioCodec}`,
        quality: r.meta.quality,
        samples: r.meta.samples,
        gpu: r.meta.gpu,
        renderSeconds: r.meta.renderSeconds,
        secPerFrame: r.meta.secPerFrame,
        wallSeconds: Math.round((Date.now() - t0) / 1000),
        master: r.meta.master,
        bitrateKbps: r.meta.delivery.bitrateKbps,
        shots: r.meta.shots.map((s) => `${s.start.toFixed(2)}-${s.end.toFixed(2)} ${s.subject}/${s.camera}`),
      },
      null,
      1,
    ),
  );
  const seek = arg("--seek");
  if (seek) {
    const ts = Number(seek);
    const [png] = await cinematicStills(out, [ts], r.meta.samples);
    const frame = Math.round(ts * 30);
    const ref = path.join(out, `master-f${frame}.png`);
    spawnSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      path.join(out, "master.mp4"),
      "-vf",
      `select=eq(n\\,${frame}),scale=in_range=tv:out_range=pc`,
      "-frames:v",
      "1",
      ref,
    ]);
    const p = spawnSync("ffmpeg", ["-hide_banner", "-i", png!, "-i", ref, "-lavfi", "psnr", "-f", "null", "-"], { encoding: "utf8" });
    console.log("seek test", ts, "s:", /average:([\d.inf]+)/.exec(p.stderr)?.[0] ?? p.stderr.slice(-300));
  }
}
void main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
