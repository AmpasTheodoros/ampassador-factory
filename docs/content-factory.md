# Content Factory

Status (2026-11-12): **the creation workflow works end to end locally**, from an original script to a real, playable, approved
MP4 offered in Publishing. It has not been deployed and migration 0011 has not been applied anywhere. Research, Analytics and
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

## Media storage for a hosted Preview (design; not built)

Local disk (`AAF_MEDIA_DIR`) is for the local acceptance test only: a Vercel function has no durable disk, and the render
worker runs elsewhere.

1. **Durable store**: a private object bucket (Supabase Storage, the existing project, bucket `factory-media`, not public).
   Object key = the existing media key + `/video.mp4`. The `factory_renders.storage_key` column already holds it.
2. **Worker upload**: the render worker uploads the finished file with a server-side storage credential scoped to that
   bucket, verifies the uploaded object's size and sha-256, then marks the render `succeeded`. The web app never holds
   upload rights for other workspaces' keys.
3. **Authenticated playback**: `/api/factory/media/[renderId]` keeps its checks (signed-in member of the owning
   workspace, render row resolved by id under RLS) and then streams from storage, or redirects to a short-lived (minutes)
   signed URL created for that one object. No object is listable or guessable.
4. **Provider-accessible URL for Buffer**: Buffer fetches media itself from a public HTTPS URL and keeps fetching it until
   the post publishes (developers.buffer.com, hosting media). An app route behind sign-in is NOT reachable by Buffer.
   When scheduling a video (after its approval and the double-confirmed publishing approval), the system creates a
   separate signed URL for exactly the approved object, valid until shortly after `dueAt`, and records it on the
   publication. The URL is created only at that moment, for that object, and is never shown in the UI.
5. **Retention**: renders that were never approved can be deleted after N days; approved and published files are kept.

Until 1-4 exist, the Publishing page shows approved videos with a disabled "Schedule video" button that explains why.

## Staging requirements before a hosted test

- Apply migration 0011 to staging (needs approval).
- Create the private bucket and a worker storage credential; build the upload and signed-URL steps above.
- Run the render worker on a machine with ffmpeg (and a voice: the offline Windows voice is English only).
- Set `AAF_RENDER_MODE=worker` is implied on Vercel; nothing else changes in the app.

## Tests

- `packages/factory/src/factory.test.ts`: script rules, review, styles, and real renders (ffprobe + full decode), scene
  revision reusing narration, refusal instead of substitution.
- `packages/jobs/src/factory.test.ts` (PGlite and real PostgreSQL): locked-script immutability (even by SQL), viewer
  refusal, claim filtering (web worker leaves render jobs alone; render worker runs them), cancellation, crash recovery,
  tenancy (no read, render, approval or path escape across workspaces), approval pinned to the sha-256, a revised render
  supersedes the earlier approval.
- `apps/command-center/e2e/studio.spec.ts` (installed Chrome, because Playwright's Chromium cannot decode H.264): the
  full browser flow including play, seek, byte ranges, revise, regenerate, approve and Publishing.
