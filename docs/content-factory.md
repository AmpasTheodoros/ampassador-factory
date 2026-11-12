# Content Factory

Status (2026-11-12): **the creation workflow works end to end locally, including durable storage and video publishing assets against a Storage REST double**, from an original script to a real, playable, approved
MP4 offered in Publishing. It has not been deployed and migrations 0010-0012 have not been applied to staging. Research, Analytics and
Repurpose are placeholders that say so.

Inspired by the public workflow of products like Ripping (research, script, style, produce, post, analyse, repurpose). No
code, assets or branding were copied.

## Flow

```
Scripts   evidence -> script (assembled from your words, or AI draft via the budgeted Anthropic router)
          edit hook / scenes / on-screen lines -> lock (immutable; edits make a new version)
Styles    5 templates; Basic Motion and Animated Data render, the rest say what they wait for (never substituted)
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
- `apps/command-center/e2e/studio.spec.ts` (installed Chrome, because Playwright's Chromium cannot decode H.264): the
  full browser flow including play, seek, byte ranges, revise, regenerate, approve and Publishing.
