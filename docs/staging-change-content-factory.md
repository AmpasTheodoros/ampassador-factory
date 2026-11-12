# Staging change report: Content Factory hosted Preview

Prepared 2026-11-12. **Applied on 2026-11-12 after explicit authorization** (results below). Production untouched.

## Results (2026-11-12)

| Step | Result |
|---|---|
| Migrations | preflight PASS (3 named pending) -> applied `0010`, `0011`, `0012` -> preflight PASS (none pending) -> second run "nothing to apply"; checksums equal the repository files |
| Grants and RLS | exact grant matrix for anon, service_role, authenticated, aaf_service on all 8 new tables; RLS on 8/8; policies and the script-lock trigger present; existing counts unchanged (316 workspaces, 58 approvals, 432 jobs) |
| Behaviour on staging | `AAF_TEST_BACKEND=staging`: `factory.test.ts`, `factory-storage.test.ts`, `publishing.test.ts` 30/30 over the transaction pooler (synthetic users and workspaces) |
| Surface | Data API off (401/503 on `/rest/v1/*`), Auth alive |
| Buckets | `factory-media` (private) and `factory-publication-assets` (public), 50 MB, `video/mp4` only, read back |
| Storage self-test (real adapter, real Storage) | upload + read-back verify, same-bytes retry accepted, Range 206, private bucket not public, public copy byte-identical without credentials and Range 206; self-test objects removed |
| **Finding: CDN** | a deleted public copy is still served from the CDN (`cf-cache-status: HIT`) for 31-61 s, then 400. **Revocation takes effect within about a minute, not instantly.** The UI says so. |
| Preview variables | 5 variables, Preview + branch `staging-suite-harness-fixes` only; the secret is Sensitive |
| Preview | `dpl_FYzfxZytcJWxsy48deYRkGAgMKNo` (commit `ca8d3d1`) READY |
| Hosted acceptance | `e2e/supabase-staging-factory.spec.ts` passed (1.2 min): sign in, script, lock, worker render (~20 s), video visible, play + seek in Chrome, Range 206, stored bytes = recorded sha-256, anonymous 401, other workspace 404, revise, worker re-render, approve, Publishing shows the approved file (no provider on the Preview, so nothing schedulable) |
| Independent proof | both renders downloaded from the private bucket: v1 572,542 B and v2 563,668 B, sizes and sha-256 equal the records, decode clean, 1080x1920 H.264 30 fps + AAC, 18.1 s; render jobs 1 attempt each, 100 % "verified" |

Earlier hosted attempts timed out on a test bug (a scene id that a 20 s script does not have); the synthetic rows and
render objects of those runs remain in staging by design.

Target: Supabase staging project `qyxfzzaeubobzzkrfbug` (verified read-only: pooler user and `SUPABASE_URL` carry this
ref), protected Vercel Preview of `aaf-command-center`, branch `staging-suite-harness-fixes`. Production is untouched.

## Current staging state (read-only check, 2026-11-12)

- `_migrations`: 0001-0009 applied, each checksum equal to the repository file. 0010, 0011, 0012 not applied.
- None of the new tables exist. Storage: `GET /storage/v1/bucket` with the server secret key -> HTTP 200, `[]` (no buckets).
- Existing data: 316 workspaces, 58 approvals, 432 jobs. The migrations below add tables and columns only on the new
  tables; no existing row or table is modified.

## 1. Migrations (in this order, through the checksummed runner)

> The brief named 0010 and 0011. Durable media needs a third, **0012**: the repository forbids editing a migration that
> may already be applied (the runner refuses a checksum mismatch, and a local dev database exists), so 0012 is a new file.

| File | Creates | Alters | RLS / grants |
|---|---|---|---|
| `0010_publishing.sql` | `publishing_channels`, `publications`; unique index one canonical channel per account; one live publication per post+channel; provider post id unique | nothing existing | members read; admin manage channels; members insert publications, admin update; service role select/update (scoped to its workspace). Explicit grants only |
| `0011_content_factory.sql` | `factory_references`, `factory_scripts` (+ trigger `factory_script_locked_immutable`), `factory_styles`, `factory_projects`, `factory_renders` | nothing existing | members select/insert/update (own workspace); service role select, update on renders/projects |
| `0012_factory_media.sql` | `publication_assets` (one active per publication) | adds columns to `factory_renders` (storage_backend, content_type, upload_verified_at, heartbeat_at) and `publications` (media_render_id, media_sha256): both tables are new in 0010/0011 | members read; admin revoke (update); service role select/insert/update |

Command (when authorized): `pnpm db:migrate` with the staging admin URL, as for 0007-0009. Then verify:
1. `_migrations` checksums for 0010-0012 equal the repository files.
2. Grants: `hosted-defaults.test.ts` logic (no grant to anon/service_role; exactly the intended matrix).
3. RLS and behaviour against staging: `AAF_TEST_BACKEND=staging` runs `packages/jobs` (`factory.test.ts`,
   `factory-storage.test.ts`, `publishing.test.ts`) with synthetic users and workspaces (adds synthetic rows, as the
   earlier staging validation did).

### Rollback (staging only)

```sql
begin;
drop table if exists publication_assets;
alter table if exists publications drop column if exists media_render_id, drop column if exists media_sha256;
drop table if exists factory_renders, factory_projects, factory_styles, factory_scripts, factory_references;
drop function if exists factory_script_locked_immutable();
drop table if exists publications, publishing_channels;
delete from _migrations where name in ('0010_publishing.sql', '0011_content_factory.sql', '0012_factory_media.sql');
commit;
```

Only the new tables are dropped; nothing that existed before references them. Storage objects are removed separately.

## 2. Storage buckets (Supabase Storage, staging)

| Bucket | Public | Holds | Access |
|---|---|---|---|
| `factory-media` | **no** | every render, at `<workspace>/<project>/r<n>/<sha256>.mp4` (never overwritten) | server secret key only: the render worker uploads; the app's authenticated media route reads (Range passed through) |
| `factory-publication-assets` | yes | a copy of an APPROVED video per scheduled publication, at `<128-bit random>/<sha prefix>.mp4` | anyone with the exact URL (Buffer). Created only after the double-confirmed publishing approval; deleted on revoke or after the outcome is known + grace |

Create with the secret key (`POST /storage/v1/bucket`, `{"id","name","public","file_size_limit","allowed_mime_types":["video/mp4"]}`).
No storage RLS policy is added: browsers never talk to Storage directly. Note: the REST request/response shapes for bucket
create, copy and remove come from Supabase's official `storage-js` client (the doc pages do not show them); the first
authorized step re-verifies them against staging before anything depends on them.

## 3. Vercel Preview variables (branch `staging-suite-harness-fixes`, Preview only)

| Name | Value | Notes |
|---|---|---|
| `AAF_MEDIA_BACKEND` | `supabase` | |
| `AAF_STORAGE_URL` | the staging project URL | |
| `AAF_STORAGE_SECRET_KEY` | staging server secret key | **Sensitive**; server-only; config refuses any storage secret in a `NEXT_PUBLIC_` variable |
| `AAF_MEDIA_PRIVATE_BUCKET` / `AAF_MEDIA_PUBLIC_BUCKET` | `factory-media` / `factory-publication-assets` | defaults; set explicitly |

`AAF_RENDER_MODE` is ignored on Vercel (renders always wait for the worker).

**Decision to confirm:** until now the app held no privileged Supabase key (an architecture test enforced it). Hosted
media puts the Storage secret on the Vercel server (never in the browser; a new architecture test pins it to the config,
the media store and the worker). That key also authorises the Data API (PostgREST) without RLS. Read-only check on
2026-11-12: staging `/rest/v1/` and `/graphql/v1` answer `503 PGRST002` (no schema served), i.e. not usable, but not
explicitly disabled. **Recommended before setting the variable: disable the Data API for the staging project in the
dashboard.** The alternative (no secret on Vercel: playback with the user's own session under storage RLS, and public
copies made by the worker) is possible but not built.

## 4. Render worker (this Windows machine)

```
DATABASE_URL=<staging aaf_app pooler URL> DATABASE_SSL_CA=<PEM> AAF_RENDER_WORKSPACE_ID=<one workspace>
AAF_MEDIA_BACKEND=supabase AAF_STORAGE_URL=... AAF_STORAGE_SECRET_KEY=... AAF_MEDIA_DIR=<scratch dir>
pnpm --filter @aaf/jobs render-worker
```

Scope: one workspace (service role pinned to it), only `factory.render` jobs, no port, no command input. Lease 2 min,
renewed at every render step; a crashed worker's render is taken over after the lease. The offline voice is English only.

## 5. Hosted acceptance (after 1-4)

Sign in on the Preview -> script -> lock -> Basic Motion -> render (worker) -> play/seek in Chrome -> revise -> regenerate
-> approve -> Publishing shows it. Scheduling to Buffer stays off (no `BUFFER_API_KEY` on the Preview) unless separately
authorized; with the mock it is not reachable on a host.

## 6. Costs (Supabase public pricing page, read 2026-11-12; staging plan not checked)

- A 20-30 s render is about 0.7-1 MB; a scheduled video adds one public copy of the same size.
- Free plan: 1 GB storage, 5 GB egress. Pro: 100 GB storage included then $0.0213/GB, 250 GB egress included then $0.09/GB.
- 100 videos with one scheduled copy each: about 0.2 GB stored. Each playback and each provider fetch is egress of one file.
- Rendering itself: no provider charge (local ffmpeg + offline voice).

## 7. Known limits / blockers

- Standard uploads are for files up to 6 MB; the resumable (TUS) path for larger renders was built on 2026-11-12 (section 8).
  SaaS Demo renders are ~10 MB.
- Supabase signed URLs cannot be revoked individually, which is why provider media is a deletable public copy, not a signed URL.
- Buffer does not document video size, codec or duration limits; unknown until tested with a real key.
- No `BUFFER_API_KEY`: no live scheduling has ever been done.

## 8. Staging change: worker health, SaaS Demo, large files (prepared 2026-11-12, applied 2026-11-13)

Read-only checks on staging, 2026-11-12 (with the server secret from `.env`; only statuses and non-secret fields read):

| Check | Result |
|---|---|
| Project | `SUPABASE_URL` host is the staging ref |
| Key | a new-style `sb_secret_` secret key. **Not storage-scoped**: it is the project's privileged key and is accepted by `/rest/v1` and `/graphql/v1` too |
| Buckets | `factory-media` private, `factory-publication-assets` public; both `file_size_limit` 52428800 (50 MB), `allowed_mime_types` `["video/mp4"]` |
| Data API | with the secret: `/rest/v1/` and `/graphql/v1` -> **503 PGRST002** ("Could not query the database for the schema cache"); with the publishable key: 401 "Secret API key required". So it is **enabled and failing, not disabled**. Nothing was changed; disabling it remains the owner's dashboard decision |
| Plan | not checked (no management access in this session). The 50 MB bucket limit equals the Free plan's global limit; on Free nothing above 50 MB can be stored whatever a bucket says |

To apply (each step needs the owner's go-ahead):

1. Migration `0013_render_workers.sql` (one table, RLS, members read / workspace-pinned worker writes), with the same
   procedure and checksum recording as 0010-0012.
2. Bucket `factory-screens`: private, `file_size_limit` 4194304, `allowed_mime_types` `["image/png","image/jpeg","image/webp"]`.
   Screenshots cannot go to `factory-media` (video only), and that bucket's MIME rule should stay as it is.
3. Vercel Preview (branch only): `AAF_MEDIA_SCREENS_BUCKET=factory-screens` (optional; it is the default).
4. Render worker: restart it from this commit so it reports presence. SaaS Demo uses the installed Chrome/Edge.
5. Hosted check: Production shows "Rendering is unavailable" with the worker stopped and "worker online" within 45 s of
   starting it; a SaaS Demo render (~10 MB) uploads through the resumable path and plays.

Costs (Supabase pricing page, read 2026-11-12): storage $0.0213/GB-month above the plan quota (Free 1 GB, Pro 100 GB).
A SaaS Demo render is ~10 MB, so 100 of them with one public copy each are ~2 GB: over the Free quota, within Pro's
100 GB. Each playback and each provider fetch is egress of one file; egress prices were not re-read in this session.

### Applied 2026-11-13 (owner approved in chat)

| Step | Result |
|---|---|
| Deployment source | `dpl_GcjEf13...` checked through the Vercel API: `source: git`, repo `AmpasTheodoros/aaf-command-center`, branch `staging-suite-harness-fixes`, commit `98dd958`, target Preview. The public `AmpasTheodoros/ampassador-factory` (remote `origin`) never had this branch. `882ef0f` pushed (fast-forward) to the private repo; Preview `dpl_AFq2muT2...` READY, target Preview |
| Migration 0013 | preflight "pending: 0013" -> applied -> preflight "up to date"; checksum equals the repository file; RLS on; policies `render_workers_s_ins/s_sel/s_upd/u_sel`; grants exactly `authenticated` SELECT and `aaf_service` INSERT/SELECT/UPDATE; existing counts unchanged (384 workspaces, 90 approvals, 464 jobs) |
| Bucket `factory-screens` | created private, `file_size_limit` 4194304, PNG/JPEG/WebP only; anonymous public read refused (400) |
| Live Storage self-test | 9.68 MB file through the resumable endpoint on the direct storage hostname: 2 chunks, sha-256 verified by read-back, Range 206, 6 s; a screenshot stored in `factory-screens`; both test objects deleted |
| Render worker | restarted from `882ef0f` as `aaf_app` (transaction pooler, verified TLS), pinned to the owner's workspace, storage `supabase`, renderers `ffmpeg_motion, chrome_motion` |
| Hosted check (owner account, synthetic content) | Production "Render worker online (1 idle)"; 3 screenshots uploaded; script locked; SaaS Demo rendered by the worker in ~2 min with the card showing "busy"; 1080x1920, 18.1 s, play and seek in Chrome; Range 206; sha header matches; anonymous media request 401. That file was 6.26 MB, just under the 6 MB chunk size, so it used the standard upload (the resumable path was proven by the self-test above). Nothing published |

Worker stopped (killed, so no clean "stopping" row): 72 s later the Preview showed "Rendering is unavailable: no render worker is online (last seen 72 s ago)". Worker restarted afterwards.

Not done: `AAF_MEDIA_SCREENS_BUCKET` was not set on Vercel (the default is the same name). The Data API was not changed.
