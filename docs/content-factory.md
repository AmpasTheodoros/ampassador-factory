# Content Factory

Status (2026-11-12): **the creation workflow works end to end locally, including durable storage and video publishing assets against a Storage REST double**, from an original script to a real, playable, approved
MP4 offered in Publishing. It has not been deployed and migrations 0010-0012 have not been applied to staging. Analytics and Repurpose are
placeholders that say so. Research is Content Intelligence (2026-11-14): `docs/content-intelligence.md`.

Inspired by the public workflow of products like Ripping (research, script, style, produce, post, analyse, repurpose). No
code, assets or branding were copied.

## Flow

```
Scripts   evidence -> script (assembled from your words, or AI draft via the budgeted Anthropic router)
          edit hook / scenes / on-screen lines -> lock (immutable; edits make a new version)
Styles    5 templates; Basic Motion, Animated Data and SaaS Demo render, the rest say what they wait for (never substituted)
          dials (aspect, colours, font, pace, density, captions) -> saved brand style; blueprint from an authorized reference
Production locked script + style + voice -> render job -> real MP4 (ffmpeg, voice-timed captions)
          play / seek / download; storyboard; timestamped pre-publish review (no virality score)
          revise one scene -> new locked script version -> new render (unchanged scenes keep their narration)
Approvals video.approve_final covers ONE file by sha-256 and one script version; executing it publishes nothing
Publishing approved CURRENT renders are offered for channel selection; a revised video needs its own approval
```

## Where code runs

| Piece | Where | Notes |
|---|---|---|
| Script drafting | web request | Anthropic API through the existing router and daily budget; "assemble" uses no model |
| Rendering | `factory.render` job | `AAF_RENDER_MODE=in_process` (default off Vercel): the app's own job runner renders. On Vercel the mode is always `worker` and render jobs wait in the queue. |
| Render worker | `pnpm --filter @aaf/jobs render-worker` | `DATABASE_URL`, `AAF_RENDER_WORKSPACE_ID` (one workspace), `AAF_MEDIA_DIR`. Registers only the render handler, so it never claims or dead-letters other jobs; other workers never claim render jobs (claims are filtered by job type). No network port, no command input. |
| Recovery | `claimRender` | a render left `running` for 15 minutes (crashed worker) may be claimed again; a render only writes a new file, so a re-run cannot duplicate an external effect |

The renderer runs fixed `ffmpeg`/`ffprobe`/PowerShell programs with argument arrays and no shell. User text reaches them
only as file contents. Media keys are `<workspace>/<project>/r<version>` and are resolved under the media root only.

## SaaS Demo style (2026-11-12)

Real product screenshots in a browser frame. Per scene: the camera pushes in on a focus area, a focus ring and spotlight
mark it, a cursor travels there and clicks, a callout names it; headlines animate word by word with an accent underline;
screens change with a push (or zoom/fade) transition; a stat beat counts up on a card; the CTA is an end card. Subtitles
follow the narration **word by word with the voice's own timings** (System.Speech `SpeakProgress`; recorded as
"measured", or "estimated" for no voice). Optional music: an original generated pad, ducked under the voice
(sidechain), mixed to -14 LUFS.

- Renderer `chrome_motion` (`packages/factory/src/render/saas-demo.ts`, driver `render/chrome.ts`), ported from
  SimplyClone's `studio/ampassador-launch/cdp.mjs` + `render.mjs`: a page whose every pixel is a function of `setT(t)`,
  captured at 30 fps in one headless Chrome/Edge, encoded by ffmpeg (H.264 yuv420p, AAC). Deterministic (tested: the
  same time gives identical pixels). User text reaches the page only as JSON rendered with `textContent`; the page loads
  only its own files from 127.0.0.1.
- Editable, reusable config (`SaasDemoConfig`, saved with a brand style): screenshots with focus area and callout, zoom,
  transition, cursor, subtitles (karaoke / line / off), music and its level.
- Screenshots: Styles -> "SaaS Demo screens". Typed by their bytes (PNG/JPEG/WebP, <= 4 MB, 200-8000 px), stored
  privately and content-addressed at `<ws>/screens/<sha256>.<ext>` in a separate private bucket (`factory-screens`: the
  video bucket accepts only `video/mp4`), read by the worker at render time.
- Needs Chrome or Edge on the worker; the worker advertises `chrome_motion` only when it has both ffmpeg and a browser,
  and Production disables SaaS Demo (with the reason) when no online worker can render it or no screenshot is saved.
- Comparison with Basic Motion: `pnpm --filter @aaf/factory exec tsx scripts/style-compare.ts` (capture local screens,
  render one script in both styles, side-by-side sheet). Render time on this machine: Basic Motion ~12 s, SaaS Demo
  ~110 s for 29 s of video; file ~0.9 MB vs ~9.7 MB.

## Render worker health (2026-11-12)

Each worker upserts one row in `render_workers` (migration 0013) every poll and at every render heartbeat: state,
current render, capabilities (ffmpeg, browser, voices, renderers, storage). Production shows a "Rendering" card from that
row AND the queue: **online** only if seen in the last 45 s; otherwise "Rendering is unavailable: no render worker is
online (last seen ...)", with how many videos wait and for how long, and stalled renders. The button becomes "Queue video
(no worker online)". Members read presence, only the workspace-pinned worker writes it. A worker on a database without
0013 still renders (it logs that it cannot be seen).

## Large files

Renders over 6 MB go through Supabase's resumable (TUS) endpoint on the direct storage hostname
(`<ref>.storage.supabase.co/storage/v1/upload/resumable`), in chunks of exactly 6 MB; a failed chunk asks the server
for its offset (HEAD) and continues, so nothing is re-sent or corrupted; the object is then read back and its size and
sha-256 verified, as for small files. Hard ceiling 200 MB per render. The staging buckets allow 50 MB per file
(`file_size_limit`, read 2026-11-12), which is also the Free plan's global limit.

## Cost

Local renders record `cost_eur = 0` with the reason (`local ffmpeg render + offline system voice`). Script drafting with
AI uses the existing metered ledger. No paid media provider is called; ElevenLabs, HeyGen and Higgsfield adapters are
listed as blocked until their keys, consent and approval exist.

## Hosted media (built; tested locally against a Storage REST double; not yet on staging)

`AAF_MEDIA_BACKEND=supabase` stores media in Supabase Storage; `local` (default) uses `AAF_MEDIA_DIR` for dev and tests.

1. **Private renders**: bucket `factory-media`, key `<workspace>/<project>/r<n>/<sha256>.mp4`. Content-addressed and
   never overwritten, so a retry after a crash between upload and record cannot collide. An upload counts only after the
   object is read back and its size and sha-256 match; then the render is recorded (`storage_backend`,
   `upload_verified_at`). Files over 6 MB are refused until resumable upload exists (renders are ~1 MB).
2. **Worker**: `processRenderJob` claims only render jobs, renders and uploads OUTSIDE any database transaction, and
   heartbeats between steps (renew the job lease, render heartbeat, progress, cancel check). Lost lease: it stops and
   records nothing. Storage failure: render requeued, job retried with backoff. A crashed worker's render is taken over
   after the lease (2 min).
3. **Playback**: `/api/factory/media/[renderId]` checks the signed-in member's workspace under RLS, then reads from the
   private bucket with the server secret key, passing byte ranges through (or slicing if the store ignores them). The
   browser never sees a storage URL or key. Production page refreshes itself while a render is queued or running.
4. **Provider asset (Buffer)**: Buffer fetches media itself at publish time from a stable public URL and advises
   against expiring signed URLs; Supabase signed URLs cannot be revoked one by one. So, only after the double-confirmed
   publishing approval, the exact approved file is COPIED to the public bucket `factory-publication-assets` at
   `<128-bit random>/<sha prefix>.mp4`, verified through its public URL without credentials, and recorded in
   `publication_assets` (which publication depends on it). Revoking deletes that copy only.
5. **Retention**: pending, scheduled or unknown-outcome publications keep their asset with no deadline; "sent" starts a
   7-day grace; failed or refused starts 1 day; cleanup (after each status sync) deletes only expired assets of finished
   publications. Unapproved scripts and renders never reach the public bucket.

Staging steps, migration effects and rollback: `docs/staging-change-content-factory.md`.

## Tests

- `packages/factory/src/factory.test.ts`: script rules, review, styles, and real renders (ffprobe + full decode), scene
  revision reusing narration, refusal instead of substitution.
- `packages/jobs/src/factory.test.ts` (PGlite and real PostgreSQL): locked-script immutability (even by SQL), viewer
  refusal, claim filtering (web worker leaves render jobs alone; render worker runs them), cancellation, crash recovery,
  tenancy (no read, render, approval or path escape across workspaces), approval pinned to the sha-256, a revised render
  supersedes the earlier approval.
- `packages/factory/src/factory.test.ts` (SaaS Demo): a real Chrome render with measured word timings, checked MP4,
  deterministic frames, renderer chosen from the template table, screenshots typed by bytes.
- `packages/factory/src/media.test.ts`: resumable upload in exact 6 MB chunks, resume after a dropped chunk answer,
  existing-object retry, direct storage hostname, screenshots in their own bucket.
- `packages/jobs/src/render-health.test.ts`: unavailable when no worker, stale rows not trusted, busy/stopping,
  tenancy, members cannot write presence.
- `apps/command-center/e2e/studio.spec.ts` (installed Chrome, because Playwright's Chromium cannot decode H.264): the
  full browser flow including play, seek, byte ranges, revise, regenerate, approve and Publishing.
