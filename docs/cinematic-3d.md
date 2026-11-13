# Cinematic 3D Explainer (`three_cinematic`)

A fourth renderable style in the Content Factory. It renders an original 3D scene frame by frame in the render worker's
headless Chrome (WebGL2 on the GPU), with real camera moves, depth of field, motion blur, soft light and one sound per
visible action. It uses the existing script, render queue, worker, storage, approval and Publishing path; nothing about
the other styles changed.

- Schema and presets: `packages/factory/src/cinematic.ts`
- Renderer (narration, frames, sound, encodes, checks): `packages/factory/src/render/cinematic.ts`
- The fixed page that draws the film: `packages/factory/src/render/cinematic-page.ts`
- Studio panel: `apps/command-center/src/app/(app)/factory/production/cinematic-panel.tsx`
- Local sample and benchmark: `packages/factory/scripts/cinematic-sample.ts`

## 1. Source audit (3D Animator skill)

Reviewed before anything ran: `SKILL.md`, `INSTALL.txt`, `kit/film.js`, `kit/lib.js`, `kit/render.mjs`,
`kit/index.html`, `kit/mix.py`, `kit/package.json`, `kit/present/*`, `references/*.md`, the PDF guide, and the earlier
"Busywork Machine" project (`PLAN.md`, `NOTES.md`, `out/final.mp4`, `out/final-v2.mp4`). No code from the ZIP was
executed; its `node_modules` were not used.

| Area | Finding |
|---|---|
| Dependencies | `three` 0.185.1 (MIT, no dependencies) and `puppeteer` 25.12.0 (downloads its own Chrome, ~170 MB). |
| Contract | `window.total`, `window.renderAt(t, n)`: every frame a pure function of t (no clocks, no `Math.random`, no carried state). Sound design, captions and the seek test all rely on it. |
| Sub-frames | n draws per frame accumulated in a half-float target: shutter time -> motion blur, lens disc + frustum shear -> depth of field, jittered sun and cosine-weighted sky -> soft shadows and contact shadows, sub-pixel jitter -> anti-aliasing. Halton sequences spread samples. |
| Camera | One lens per film, one cubic Bezier per move with one eased progress value, look-at blended on the same value; DOF aperture in metres. |
| Light | Linear HDR (`NoToneMapping`, linear output), one warm key through out-of-frame blinds, cool sky fill, visible practicals, bloom on values above 1, single grade (fringe, ACES fit, vignette, sRGB, grain). |
| Motion | `easeInOut`, `backOut`, damped `spring`; anticipation, overshoot, settle; staggered groups. |
| Voice / captions | ElevenLabs with timestamps or own recording; word-by-word captions from word timings; picture lands 1-2 frames early. |
| Mixing | `mix.py`: voice, music ducked by sidechain, SFX placed by shifting timestamps, levelled to -14 LUFS with a limiter. |
| Export | PNG frames via `canvas.toDataURL` piped to ffmpeg, x264 CRF 16, `-preset slow`, bt709 tags, fast-start. |
| Runtime security | The kit serves its folder on 127.0.0.1 with a prefix check; the page loads `three` from `node_modules`. It is a local creative tool: any `film.js` an agent writes is executed as-is. |
| Licensing | **No licence file or statement** in the ZIP, the folder or the PDF (author @holcdenis; the PDF invites use of the skill but grants no rights to its code). Without a licence the code is all rights reserved. |

Reference films (`out/final.mp4`, `out/final-v2.mp4`): 1080x1920, 30 fps, 600 frames, 20.000 s, H.264/yuv420p + AAC,
69.6 MB and 70.4 MB (28 Mbit/s, CRF 16 with film grain). Both use example figures ("47 requests", "45 / 47", invoice and
ticket names) that are illustrative, not AAF results; none of them, and none of the footage, is used here.

## 2. Reuse decisions

Because the kit has no licence, **no file and no code from it is copied into this repository.** What is reused is
technique, which is not owned: the pure-function-of-t contract, accumulated sub-frames with Halton sampling, a thin-lens
model by frustum shear, jittered area key plus cosine-weighted sky, one Bezier per camera move, linear HDR with a single
grade, sidechain ducking and -14 LUFS mastering, and the checks in its "Render and check" stage (exact frame count, full
decode, seek PSNR above 40 dB). The well-known formulas (Halton, Narkowicz ACES fit, cubic easing, sRGB transfer) are
written from their public definitions.

| Kit piece | Decision |
|---|---|
| `film.js` scene | Not used. A new scene (`workflow_desk`) was written for AAF: inbox tray and request cards with redacted fields, a faceted AI core with orbit rings and a scan fan, three business-context tiles, an approval console with one physical button, a done board that checks each step off and types the call to action, a lit route in the desk mat. |
| `render.mjs` + puppeteer | Not used. The existing dependency-free CDP driver (`render/chrome.ts`) gained opt-in GPU flags and a Windows process-tree kill; frames go from `Page.captureScreenshot` straight into ffmpeg's stdin. No second browser framework, no bundled Chrome download. |
| `mix.py` | Not used (and the worker has no Python). The mix is an ffmpeg filter graph in TypeScript; all sounds and music are generated from ffmpeg expressions, so there are no third-party samples to license. |
| `kit/present/*` | Not used (laptop composite and phone shake are out of scope). |
| UnrealBloomPass / FullScreenQuad (three addons) | Not used. A small dual-filter bloom and a full-screen quad are written in the page, so only `three.module.js` and `three.core.js` are served. |

## 3. Security model

- **No user or model code runs in the worker.** A Cinematic 3D render is configured by `CinematicConfig` (zod): a scene id
  from the reviewed allowlist `SCENES`, a subject and camera move per shot from fixed enums, a lens of 24/35/50 mm, a
  lighting preset, a depth-of-field preset, colours as `#rrggbb`, short labels, timestamps and a quality. Unknown keys are
  dropped (a test proves a `code` field never survives parsing).
- **Text reaches the page only as JSON data** (`window.FILM`) and is drawn with canvas `fillText`; nothing is parsed as
  HTML. A test asserts the page source has no `eval`, `new Function`, `innerHTML`, `fetch`, network URLs, `Math.random` or
  clocks.
- **Pinned three.js.** The renderer copies `three.module.js` and `three.core.js` (0.186.1, MIT) into the render folder only
  if their SHA-256 matches the pinned hashes; the worker advertises `three_cinematic` only when that check and a real
  WebGL2 context in the render browser both pass.
- **Local server only.** The page is served on 127.0.0.1 from the render folder, `.html` and `.js` only, no listing, no
  path escape; the browser uses a throwaway profile deleted on close.
- **Limits.** Film length at most 95 s; each frame and capture has a 90 s timeout; the page's JS heap is checked every 60
  frames (limit 1.5 GB) and Chrome runs with a 2 GB V8 heap cap; the master encode has a 10 min timeout. On cancellation,
  lease loss, a timeout or any error the browser tree and the encoder are killed in `finally`.

### Adding a scene template (code review, not a prompt)

New 3D scenes are code. They become available only through a reviewed change:

1. Write the scene in `render/cinematic-page.ts` behind a new scene id, keeping the contract (pure function of t, no
   network, no randomness, text only through canvas).
2. Add the id to `SCENES` with its subjects; extend `storyTimeline` if its story differs.
3. Add tests: the schema accepts the id, the source checks still pass, a real stills render and the seek test pass.
4. Review it like any other code change (a person reads the diff), then deploy the worker.

A model may draft a storyboard (shots, camera moves, labels) as data; it can never add or change a scene.

## 4. Studio flow

1. Lock a script (Scripts). 2. In Production choose **Cinematic 3D Explainer** (only offered when a worker reports
`three_cinematic`). The first render is a fast preview. 3. In the Cinematic 3D panel edit the storyboard (what each shot
shows, the camera move), the lens, lighting, depth of field, music, sound effects, labels and still timestamps.
4. **Render stills** at chosen timestamps (each held 1.5 s in a short review MP4; JPEGs stay on the worker), or a **Fast
preview**. 5. **Approve this visual direction** on a preview: this unlocks the final. Changing the scene, lens, lighting,
depth of field or second accent withdraws it; storyboard and sound changes keep it. 6. **Final cinematic** render.
7. Play and seek in the Studio. 8. **Revise one shot** (subject or camera) and render a new version; the script, its
narration and earlier versions stay. 9. **Request final approval** of the exact file (sha-256). Stills and previews are
refused here. 10. The approved file is released to Publishing like any other video. Nothing is published automatically.

The quality of each render is stored in that render row's `style_params.cinematic.quality`; render metadata (sub-frames,
frames, render time, s/frame, GPU, master hash and size, delivery bitrate, sound cues) is stored in its `storyboard`
JSON. **No database migration was needed.**

## 5. Rendering, sound and export

Quality presets (`QUALITY` in `cinematic.ts`):

| Preset | Sub-frames | Render size | Delivery CRF | Use |
|---|---|---|---|---|
| Stills | 16 | 1080x1920 | 18 | Chosen timestamps, each held 1.5 s |
| Fast preview | 4 | 540x960, scaled up (Lanczos) | 23 | Timing, camera and story review |
| Final cinematic | 32 | 1080x1920 | 19 | The file that is approved and published |

Sub-frames can be overridden per project within limits (stills 4-64, preview 1-8, final 8-64).

Encodes: the frames stream as JPEG q95 into a **master** (x264 CRF 12, kept in the worker's scratch folder with its
sha-256 recorded, not uploaded) and from it the **delivery** file: H.264 high profile, yuv420p, bt709, 30 fps, AAC 192 kbit/s
48 kHz, `+faststart`, with a VBV cap (maxrate 16 Mbit/s) so grain-heavy shots cannot spike the size. Every render is
checked before upload: size, codecs, pixel format, **exact frame count** (packet count), duration within 0.1 s, and a full
decode. The upload uses the existing media store (resumable TUS for large files on Supabase) and verifies the stored
bytes' sha-256 and size.

Sound: narration per beat (existing voices: offline Windows voice, ElevenLabs optional, or none) at its storyboard times;
captions word by word from the word marks; a generated music bed (soft pad or pulse) ducked under the voice; one
generated effect per visible action (card drops, AI wake pop, scan, field ticks, whooshes on travel and fast camera moves,
the approval press, a completion chime), all with energy in the 1-8 kHz band; mastered to -14 LUFS, true peak -1.5 dB.
The picture and the sounds read one timeline (`storyTimeline`), so they cannot drift apart.

## 6. Measurements (this Windows machine)

Measured 2026-11-13 on the Windows render machine: AMD Radeon integrated GPU through ANGLE/Direct3D 11 (the GPU string
the render browser reports), Chrome headless, Node 24, ffmpeg 8.1. Sample film: `scripts/cinematic-sample.ts`, 5 beats,
offline Windows voice, 17.53 s, 1080x1920.

Speed at 1080x1920, capture included (30-frame benchmark): n=4 0.171 s/frame, n=16 0.375 s/frame, n=32 0.697 s/frame,
i.e. about **0.105 s + 0.0185 s per sub-frame**. `MEASURED_SEC_PER_FRAME` uses these numbers for the Studio's
estimates. This is 2x faster than the old film's 1.3 s/frame at n=48, so the final default is 32 sub-frames (not 24).

| Render | Frames | Render time | Wall time | Delivery file | Bitrate | Checks |
|---|---|---|---|---|---|---|
| Stills (5 x 1.5 s, n=8) | 225 (5 unique) | - | 15 s | - | - | - |
| Fast preview (n=4, half size) | 526 | 52 s (0.10 s/frame) | 83 s | 6.9 MB | 3.1 Mbit/s | 526 frames, 17.533 s |
| Final (n=32) | 526 | 347 s (0.66 s/frame) | 386 s | **9.86 MB** | 4.5 Mbit/s | see below |

Final file checks: H.264 High, yuv420p, bt709 tags, AAC 48 kHz; video 17.533 s and audio 17.533 s, both starting at 0;
exactly 526 frames; `moov` before `mdat` (fast-start); full decode clean; -14.4 LUFS integrated, peak -1.5 dBFS; VMAF
95.4 against the master (98.6 on the build before the glow fix); seek test 40.8 dB (frame 8.4 s rendered alone vs the
same frame in the master; 40.4 dB at 4.2 s on the earlier build). Master: 56.8 MB (CRF 12), kept on the worker.

A/V sync, measured on an effects-only render (no voice, no music) by onset detection in the encoded AAC: card drop
0.050 s -> 0.048 s, field ticks 9.05 -> 9.055 and 9.30 -> 9.305, approval stamp 12.800 -> 12.804. Whooshes register
about 25 ms after their cue because they swell in. Picture and sound read the same event list.

File size: the reference `final-v2.mp4` was 70.4 MB for 20 s (CRF 16 with strong grain, 28 Mbit/s), above the 50 MB
staging bucket. The delivery here is about 0.56 MB per second at final quality, so a 20 s film is about 11 MB and a 60 s
film about 34 MB, without lowering quality. Only a file over 48 MB (`MAX_DELIVERY_BYTES`, reachable near the 95 s
maximum) is re-encoded once at the average bitrate that fits; the render records `delivery.capped: true` and a file that
still does not fit is refused.

Estimates for longer films on this machine: 30 s final about 10 min, 60 s final about 20 min; previews about 1/7 of that.

Tests (2026-11-13, this branch): factory 34/34 (includes a real SaaS Demo render and the Cinematic stills + seek +
size-cap render); jobs 76 passed / 7 skipped (environment-gated); on real PostgreSQL 17 as the app role: jobs factory,
storage, render-health and Cinematic suites 30/30, database RLS suite 82/82; Playwright in installed Chrome: the 18
existing specs pass, and `video-cinematic.spec.ts` passes the whole Studio flow (preview, storyboard edit, stills at
1.5 s and 5 s, direction approval, one shot revised as the final render, play and seek, Range 206, exact-file approval,
Publishing) in 9.3 min.

## 7. Hosted staging requirements

**Applied 2026-11-13** (owner-authorized): `staging-suite-harness-fixes` on the private repository was fast-forwarded
from `4ab8ba0` to `f4d0efa` (no force); the Vercel Preview build for `f4d0efa` reported "Deployment has completed".
Production was not touched. The steps below describe that rollout; the result follows them.

Source: the private repository `AmpasTheodoros/aaf-command-center` (remote `private`), branch
`staging-suite-harness-fixes`, after this branch (`cinematic-3d-explainer`) is merged or pushed there.

1. **No migration.** Quality, storyboard and direction live in the existing `style_params` JSON; render metadata in the
   existing `storyboard` JSON. Migrations `0001`-`0013` are unchanged.
2. **App (Vercel Preview).** Deploy the branch as usual. The web host never renders (`renderMode` is `worker` on
   Vercel); it only needs the new code to show the style and panel.
3. **Render worker (this Windows machine).** Stop the current worker, check out the new commit in the worker's folder,
   `pnpm install` (adds `three@0.186.1`, ~30 MB, MIT), restart `pnpm --filter @aaf/jobs render-worker` with the same
   environment. Optional: `AAF_THREE_DIR` if three.js is not under `packages/factory/node_modules`. The start log must
   list `renderers ffmpeg_motion,chrome_motion,three_cinematic`; the `render_workers` row then carries `webgl` with the
   GPU string. The worker was not running when this was written (checked 2026-11-13).
4. **Hosted check (owner account, synthetic content, nothing published):** the Studio's Rendering card lists
   "Cinematic 3D"; choose Cinematic 3D Explainer for a locked script; the preview job is processed by the worker; render
   stills; approve the direction; render the final (about 6-7 min for 18 s); the optimized MP4 is uploaded to the private
   `factory-media` bucket (sha-256 checked), plays and seeks in Chrome (Range 206); request final approval and approve
   it; the approval payload pins the sha-256; the video appears in Publishing. Do not schedule it.
5. **Rollback:** restart the worker from the previous commit (it stops advertising `three_cinematic`; queued Cinematic
   jobs wait). Existing styles are unaffected either way.


### Hosted result (2026-11-13)

Run with `e2e/run-staging-cinematic.mts` (synthetic users A and B created through the Auth Admin API, nothing printed;
render worker started from `f4d0efa` on this machine, pinned to A's new workspace, `aaf_app` over the pooler with
verified TLS, Storage via the secret key) and `e2e/supabase-staging-cinematic.spec.ts` against the protected Preview in
installed Chrome. **1 passed in 11.1 min:**

- Worker start line: `renderers ffmpeg_motion,chrome_motion,three_cinematic`; the Studio's Rendering card showed
  "Can render: ... Cinematic 3D" and offered Cinematic 3D Explainer.
- Preview, stills (1.5 s, 5 s) and the final were each rendered by the worker (three `done` results); visual direction
  approved at 215 s.
- Final file: 10.08 MB, uploaded to the private `factory-media` bucket; played and seeked in Chrome; Range request 206;
  the downloaded bytes match the recorded sha-256 `26d1357e6112f597174a0fa954dcbad863c7285c99bc6e189753e3f781fca699`;
  anonymous request 401; user B's workspace 404.
- Final approval requested and approved for that exact file; it appears in Publishing. Nothing was scheduled or
  published (the Preview has no publishing provider).

The worker was stopped after the run, as it was found (not running). Until a worker is started again, hosted renders of
any style wait in the queue.