# Multi-brand publishing: launch readiness (2026-11-17)

Release candidate for staging acceptance and the first real Ampassador post. **Nothing here has been deployed,
migrated, scheduled or published.** Production is untouched. Every external fact below was checked on 2026-11-17 in
this session unless it says otherwise.

## 1. Release blockers: what changed

| # | Blocker | Result |
|---|---|---|
| 1 | Text posts silently took the primary brand | Fixed. 0017 replaces `approvals_brand()`: a `content.prepare_post` approval must carry a `brandId` of its own workspace or the insert fails (`brand_missing`). The personal-AI import takes the brand selected in the switcher and refuses without one; repurposed text posts carry their script's brand. Tests: `brands.test.ts` (no brand, a foreign workspace's brand), `runtime.test.ts` (import without brand refused, with brand stored). |
| 2 | Ampassador and Theodoros Ampas were seeded into every workspace | Fixed by 0017 (section 2). New workspaces get one neutral brand named after the workspace. The owner's two brands exist only where `app_configure_owner_brands(ws)` was called, which the app does only for `AAF_BRANDS_WORKSPACE_ID` (or `AAF_BRANDS_ALL_WORKSPACES=1`, refused on hosted deployments) and only for an owner or admin; the function itself checks `app_is_admin` through `auth.uid()`. |
| 3 | Existing content assigned to the right brand | Verified by `brand-scope-upgrade.test.ts`: it replays the real path (0001-0014 with existing rows, then 0015, 0016, 0017) and checks that no content row changes brand, that client workspaces keep their content under one neutral brand with the same id, that an edited brand is left alone, and that personal content keeps its personal brand. |
| 4 | Migration safety, RLS, grants, compatibility | 0017 adds no table. It re-defines two trigger functions, adds `app_configure_owner_brands` (execute granted to `authenticated` only, public revoked) and `app_brand_in_use` (public revoked), and updates/deletes only `brands` rows created by 0015 that nobody edited. Staging preflight passes with 0015-0017 pending (section 3). Backward compatibility: see the rollback plan, an older app cannot create text posts after 0017. |
| 5 | Buffer/native account de-duplication | Three layers. (a) One canonical channel per account key (`network:accountId`), existing since 0010: the same account through Buffer and natively cannot both be canonical. (b) New: `checkNotLiveElsewhere` refuses a second live publication of the same approved content for the same brand and network through any other channel (text and video paths). (c) `publications_one_live`: never twice on one channel. Test: `brands.test.ts` "cannot go live twice". **Unverified:** whether Buffer's account key and the native account id are the same value for the same Instagram account; (b) covers that case anyway because it does not depend on the key. |
| 6 | Due-time execution | Trigger.dev is a scaffold that has never run and is **not** used. Due native publications run in the publish worker (`pnpm --filter @aaf/jobs publish-worker`), the render worker's model: claim one due `publish.native` job in a short transaction, publish with every step committed on its own, record the job. Locally `/api/jobs/tick` does the same. Results in section 5. |
| 7 | Idempotency, tokens, callbacks, partial failure | Fixed a real defect: native state was written inside the job transaction, so a crash could lose "publish sent" and post twice. Now each step commits before the next provider call. Tokens: sealed with AES-256-GCM, bound to `workspace:channel`; tested that another tenant and another workspace's service role see nothing, and that the blob does not open for another workspace, channel or key. Callbacks: `<AAF_APP_ORIGIN>/api/social/<meta|threads|linkedin|youtube>/callback`, one-time state cookie, owner/admin only, brand fixed when the connection starts; `AAF_APP_ORIGIN` is required in production. Partial failure: one publication per destination, tested Instagram sent while Facebook errors, with no token in the stored error. |
| 8 | Real social credentials only where authorized | Checked by name only (section 4). None are configured on Vercel. |

Also fixed: the config schema and `runtimeEnv()` dropped every native and OAuth setting, so native publishing could
never have switched on in the app; they are now declared, passed through and covered by `productionProblems`.

## 2. Exact migration changes (pending on staging: 0015, 0016, 0017)

- `0015_brands.sql` (in d99b914): `brands` table with RLS; `brand_id` on research_configs, factory_scripts,
  factory_projects, publishing_channels, publications, approvals (composite FK to the same workspace); inheritance
  triggers; `publications_brand_guard` (`cross_brand`, `brand_unassigned`); backfill of existing rows to the seeded primary.
- `0016_native_publishing.sql` (in d99b914): provider `native`; `social_credentials` (sealed tokens, signed-in users
  cannot select `sealed`); `publication_native_state`; RLS for `authenticated` and the workspace-pinned `aaf_service`.
- `0017_brand_scope.sql` (this release):
  1. `workspaces_seed_brands()` seeds one neutral primary brand (`main`, the workspace name); `app_seed_brands` dropped.
  2. Seeded primary "Ampassador" brands nobody edited (`updated_at = created_at`) become neutral, **keeping their id**.
     Seeded "Theodoros Ampas" brands that nothing refers to are deleted. Edited or referenced brands stay as they are.
  3. `app_configure_owner_brands(ws)`: owner/admin only, idempotent, never overwrites an existing `ampassador` brand.
  4. `approvals_brand()`: text posts must name a brand of their workspace; no default.

On staging this touches only the `brands` rows that 0015 itself creates in the same run.

## 3. Staging readiness (read-only, 2026-11-17)

`staging-preflight.mjs --existing` against project `qyxfzzaeubobzzkrfbug` (session pooler, CA verified, fingerprint
`80:70:25:AD:...:CA:FA`): PostgreSQL 17.11; applied migrations 0001-0014 match the repository by checksum; pending
exactly 0015, 0016, 0017; `aaf_app` plain NOINHERIT; RLS on every application table. **Nothing was changed.**

### Applied on 2026-11-17/18 after explicit authorization

| Step | Result |
|---|---|
| Before | preflight PASS (0015-0017 pending); `--check` listed exactly those three; baseline 386 workspaces, 91 approvals, 469 jobs, 1 research setup, 30 scripts, 22 projects, 17 channels, 13 publications |
| Apply | `pnpm db:migrate`: applied 0015, 0016, 0017; second run "nothing to apply"; `_migrations` checksums equal the repository files (1d899c51d1ef, 9be81f6e8d48, bb9f84326897) |
| After | preflight PASS (none pending, RLS on every table); every count above unchanged; 386 brands, all `main`, one primary per workspace, none named Ampassador; no research setup, script, project or publication without a brand; the 50 approvals without a brand are all email tools (43 `email.export_reply_draft`, 7 `test.send_email`); the 17 channels are unassigned, as designed |
| Grants | `app_configure_owner_brands` executable by `authenticated` only; `app_brand_in_use` by none of anon/authenticated/service_role/aaf_service/aaf_app; `social_credentials.sealed` readable only by `aaf_service` (signed-in users may write it, never read it); RLS on `brands`, `social_credentials`, `publication_native_state` |
| Behaviour | 9/9 checks inside one transaction that was rolled back (state compared before and after: identical): text post without a brand or with another workspace's brand refused (`brand_missing`), with its own brand accepted; a signed-in owner sees only their own workspace's brands, cannot configure another workspace (`forbidden`), cannot read sealed tokens or call `app_brand_in_use`, can configure their own; anon cannot read brands |
| Not run | the synthetic-user suites (`AAF_TEST_BACKEND=staging`): they need the `aaf_app` pooler URL, which exists only as a Sensitive Vercel variable and is not on this machine |

The owner's staging workspace has **not** been configured with Ampassador and Theodoros Ampas yet: that happens when
the Preview runs with `AAF_BRANDS_WORKSPACE_ID` set and the owner opens it.

Commands used (kept for the production change later):

```bash
AAF_ALLOWED_PENDING=0015_brands.sql,0016_native_publishing.sql,0017_brand_scope.sql node packages/database/scripts/staging-preflight.mjs --existing
pnpm db:migrate -- --check   # must list exactly those three
pnpm db:migrate              # apply
pnpm db:migrate              # second run: nothing to apply
AAF_TEST_BACKEND=staging pnpm --filter @aaf/jobs exec vitest run src/brands.test.ts src/publishing.test.ts src/factory-storage.test.ts
```

Preview rollout (after the migration, not before): deploy branch `premium-redesign` (or merge it into
`staging-suite-harness-fixes`) as a protected Preview, then add Preview-only, branch-scoped variables:
`AAF_BRANDS_WORKSPACE_ID` (the owner's staging workspace id), and for native publishing `AAF_NATIVE_PUBLISHING=1`,
`AAF_CREDENTIALS_KEY` (Sensitive, generated once, kept outside the database), `META_APP_ID`, `META_APP_SECRET`
(Sensitive), optional `META_CONFIG_ID`. Run one publish worker for that workspace with the same key, on a machine you
control. Keep `AAF_BRANDS_ALL_WORKSPACES` unset.

## 4. Connected-account requirements

Configured today (names only, 2026-11-17): Vercel `aaf-command-center` has 17 variables, all Preview on branch
`staging-suite-harness-fixes`; Production has none. **No social, Buffer or sealing credentials exist on Vercel.** The
Meta, Threads, LinkedIn and Google OAuth app credentials exist only in the retired SimplyClone `.env.local` on this
machine. Which Page and Instagram account its `FACEBOOK_PAGE_ID` / `INSTAGRAM_USER_ID` point to has not been checked.

Required for the first post:
- A Meta app in Live mode with Facebook Login for Business; permissions `instagram_basic`, `instagram_content_publish`,
  `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `business_management`; redirect URL
  `<preview origin>/api/social/meta/callback` added to the app. Whether those permissions are approved for this app is
  unverified.
- The Ampassador Facebook Page, with the Ampassador Instagram professional account linked to it; the person connecting
  must be an admin of that Page. Connect from Brands & accounts while **Ampassador** is the selected brand.
- After connecting, confirm on Brands & accounts that exactly the Ampassador Page and Instagram appear under Ampassador
  and nothing appears under Theodoros Ampas.

## 5. Scheduler test results (local, recorded provider)

All in `packages/jobs/src/factory-storage.test.ts` against the embedded database with a recorded Instagram Graph API
(no real provider was called):
- before the due time the worker claims nothing and makes no call; at the due time one container, one publish, the
  permalink kept, publication `sent`; a second worker pass and a direct re-run make no call;
- a lost publish answer: `unknown_outcome`, the "publish sent" step committed first, never resent;
- Instagram and Facebook from one approval: two publications, Instagram `sent`, Facebook `error`, independent.

**Not yet tested:** a real provider, a hosted database, or the publish worker as a long-running process.

Suite on this release candidate: typecheck and lint clean; all unit and database tests pass (the render-heavy
`cinematic` and `factory` tests and one `check:env` test time out only when every package runs at once, and pass on
their own); E2E 24/24 after one fix (past calendar days were faded with `opacity-60`, which failed colour contrast
whenever the visible week contained past days; they are now tinted instead).

## 6. First real post: what must be approved, and by whom

Nothing is scheduled until every item has an explicit yes from you in chat:
1. **The video:** approval `30fb1732-b063-4ddc-9376-0c983db3c615` (v6, sha-256 `a674c337...0cd6ea`) is still awaiting
   approval. You approve it in the app; it is never approved for you.
2. **The caption:** the exact text, per destination (Instagram and Facebook may differ), shown in the platform preview.
3. **Each destination:** Ampassador Instagram and Ampassador Facebook, by account name as shown after connecting.
4. **The date and time:** local time and zone, at least 15 minutes ahead.
5. Then the two publishing approvals in the app, one per destination (hash-confirmed).

Acceptance after the due time: each publication `sent` with a provider post id and permalink; both posts opened by hand;
the account in each permalink is Ampassador; one post per destination (no duplicate); nothing on Theodoros's accounts;
the app's status matches the platform. Results are recorded here before anything is widened.

## 7. Production rollback plan

Production is not changed by this release. When it is promoted later:
- **App only:** promote the previous deployment in Vercel. Caution: after 0017 the previous app cannot create text
  posts (it sends no brand); new videos and scripts still work. If the app must be rolled back for longer, also run the
  compatibility step below.
- **Stop publishing at once:** stop the publish worker, or set `AAF_NATIVE_PUBLISHING=0`. Queued jobs then stay
  queued; nothing is sent. Cancel scheduled publications in Publishing.
- **Compatibility step** (restores the 0015 default without touching data):
  `create or replace function approvals_brand()` with 0015's body (in `0015_brands.sql`).
- **Full schema rollback** (only before any real account is connected or post sent; it deletes tokens and native state):

```sql
begin;
drop table if exists publication_native_state, social_credentials;
alter table publishing_channels drop constraint publishing_channels_provider_check;
delete from publishing_channels where provider = 'native';
alter table publishing_channels add constraint publishing_channels_provider_check check (provider in ('buffer', 'mock'));
drop trigger if exists publications_brand_guard on publications;
drop trigger if exists approvals_brand on approvals;
drop trigger if exists research_configs_brand on research_configs;
drop trigger if exists factory_projects_brand on factory_projects;
drop trigger if exists factory_scripts_brand on factory_scripts;
drop trigger if exists workspaces_seed_brands on workspaces;
alter table research_configs drop column brand_id;
alter table factory_scripts drop column brand_id;
alter table factory_projects drop column brand_id;
alter table publishing_channels drop column brand_id;
alter table publications drop column brand_id;
alter table approvals drop column brand_id;
drop table brands;
drop function if exists app_configure_owner_brands(uuid), app_brand_in_use(uuid), app_primary_brand(uuid),
  workspaces_seed_brands(), factory_scripts_brand(), factory_projects_brand(), research_configs_brand(),
  approvals_brand(), publications_brand_guard(), social_credentials_brand();
delete from _migrations where name in ('0015_brands.sql', '0016_native_publishing.sql', '0017_brand_scope.sql');
commit;
```

Take a database backup before applying 0015-0017 to production; that backup, not this script, is the rollback once
real posts exist.

## 8. Platform scope: seven, and two candidates

Implemented: the seven verified destinations (LinkedIn, Instagram, Facebook, YouTube, TikTok, X, Threads); native
adapters for Instagram, Facebook, Threads, LinkedIn and YouTube; TikTok and X through Buffer. The registry
(`packages/integrations/src/destinations.ts`) takes a new destination as one entry plus an adapter.

Candidates, **not implemented** (from prior knowledge, not checked in this session; verify before building):
- **Bluesky**: official AT Protocol API, app-password or OAuth, text, images and video posts, no paid tier or app
  review. Useful for reaching a technical audience; small but growing.
- **Pinterest**: official API v5 creates image and video Pins; production access needs app review. Strong for
  evergreen visual demos and search traffic, weaker for B2B consulting than LinkedIn.

Considered and not proposed: Google Business Profile (posts API is gated and does not take video) and Reddit (API
terms and community rules make scheduled brand posting a poor fit). Neither delays the first launch.

## 9. Staging rollout audit (2026-11-18, read-only unless stated)

### Source and deployment
- Release candidate: `a62c84f` on `premium-redesign` (f5ece39 = code, a62c84f = this report's predecessor, docs only).
  Working tree clean; the other worktrees (`ampassador-factory`, `aaf-cinematic-3d`) were not touched.
- Staging Preview today: `dpl_D4GusF755yVm6B6NbWC7mUaAcuT2`, READY, commit `38f493c` from
  `private/staging-suite-harness-fixes`. `38f493c` is an ancestor of `a62c84f`: the integration is a **fast-forward of 8
  commits** (108 files, +10,742/-1,226), which also brings the creative quality layer and the UI redesign
  (`aace99b`, `acad565`, `51f0241`, `ee2aba2`, `ed94133`) besides multi-brand (`d99b914`, `f5ece39`, `a62c84f`).
- Pushing to `private/content-intelligence` is not part of the plan (its Vercel builds fail: no variables for it).

### The deployed app (38f493c) against the migrated database
Checked on staging inside rolled-back transactions:
- A publication insert as 38f493c makes it (no brand) is refused: `brand_missing`. A branded publication to any of
  the 17 accounts is refused: `brand_unassigned` (none is assigned, and 38f493c cannot assign). **The old Preview
  cannot create a publication at all, so it cannot create a wrongly branded one.**
- A text post as 38f493c makes it (no `brandId`) is refused: `brand_missing`. Text posts are broken on the old
  Preview until the new code is deployed (fails closed).
- Scripts, research setups and video projects made on the old Preview take the workspace's neutral primary brand,
  which becomes Ampassador when the owner's brands are configured. Anything personal made there in the meantime
  would land under Ampassador: do not create content on the old Preview before the rollout.

### The owner's workspace
Only one non-test account exists on staging (73 `example.com` test users): workspace
`f2fc46c7-7f66-438e-bddb-591d2e61b61b` ("Theodoros", role owner). Its one brand is the neutral `main` ("Theodoros").
When `AAF_BRANDS_WORKSPACE_ID` names it and the owner opens the new Preview, that brand becomes Ampassador (same id)
and Theodoros Ampas is added. Its content then shows under Ampassador:

| Item | Title | Becomes |
|---|---|---|
| research `8ebc4652` | Embedded AI Partner pilot (Nov 2026) | Ampassador |
| script `d9a5397b` (locked) | Every test passed. Real data still broke it. | Ampassador |
| script `f4f08d99` (locked) | My AI drafts everything and sends nothing until I approve | Ampassador; **owner to confirm** (first person: could be personal) |
| project `124a8c91` (ready) | video of one of the scripts | its script's brand |
| 3 approvals | expired e-mail exports | no brand (e-mail) |

### The 17 social accounts: assignment plan
All 17 are synthetic channels from earlier test suites, one per test workspace (each named "A"), none in the owner's
workspace: 5 x `@mock_ig (test)` (provider mock, instagram), 11 x `@mock_account (test)` (mock, twitter) and 1 x
`@mock via Buffer` (buffer, twitter). Duplicate provider identities: `twitter:mock-account` appears 12 times in 11
workspaces; within workspace `24f24b3b` the same key exists through `buffer` and `mock`, and only `mock` is canonical
(the one-canonical-provider rule holds). Across workspaces the same key is separate tenants' data, not a duplicate.

**Plan: assign none of them.** None is a real Ampassador or Theodoros Ampas account and none is in the owner's
workspace. Their 13 publications (4 awaiting approval, 4 scheduled and 2 sent with the mock provider, 2 error,
1 rejected) are test data. Real accounts are connected fresh in the owner's workspace, each under the brand selected
when "Connect" is pressed.

### Publishing path
- Trigger.dev: scaffold only (`apps/command-center/trigger/`), no project or credentials, never run; its handler set
  does not include `publish.native`, so it could not deliver a native post even if switched on. Not used.
- Due native posts: the publish worker, run on a machine you control with the staging `aaf_app` URL,
  `AAF_PUBLISH_WORKSPACE_ID=f2fc46c7-...`, `AAF_NATIVE_PUBLISHING=1`, `AAF_CREDENTIALS_KEY`. The hosted Preview does
  not run due jobs (`/api/jobs/tick` answers 501 on hosted).
- Non-publishing adapter tests (recorded HTTP, no provider called), all passing: Buffer (auth, scheduled create in
  UTC, MutationError = nothing created, 401/429/5xx/network classification, findPost reconciliation), Instagram
  (container reuse, already-published, lost answer = uncertain and never resent), LinkedIn (upload, processing,
  escaped commentary), YouTube (resumable upload and resume), scheduler and partial failure (section 5). Facebook is
  covered only through the error path; Threads has no adapter test. No real provider has been called.

### Prepared change set (awaiting approval; nothing pushed or set)
1. `git push private a62c84f:refs/heads/staging-suite-harness-fixes` (fast-forward from 38f493c). Vercel builds the
   Preview from it.
2. Vercel `aaf-command-center`, **Preview, branch `staging-suite-harness-fixes` only**:
   `AAF_BRANDS_WORKSPACE_ID=f2fc46c7-7f66-438e-bddb-591d2e61b61b` (then redeploy so the build picks it up).
3. Not set yet: `AAF_NATIVE_PUBLISHING`, `AAF_CREDENTIALS_KEY`, `META_*`. Native publishing stays off.

Rollback of the deployment: promote `dpl_D4GusF755yVm6B6NbWC7mUaAcuT2` again (with the old-Preview caveats above)
and remove the variable.

### Go / no-go for the first real Ampassador Reel: **NO-GO** today
Open items, in order: deploy (above); owner opens the Preview and sees both brands; isolation suites against the
real staging app (need the `aaf_app` URL injected for the session); publish worker running; Meta app in Live mode
with the permissions in section 4 (unverified); Ampassador Page and Instagram connected under Ampassador and
checked; video approval `30fb1732` decided by you; caption, destinations and time approved by you.

## 10. Staging rollout (2026-11-18, authorized)

- `AAF_BRANDS_WORKSPACE_ID=f2fc46c7-7f66-438e-bddb-591d2e61b61b`, Preview, branch `staging-suite-harness-fixes` only
  (set before the push). `private/staging-suite-harness-fixes` fast-forwarded `38f493c..7c99169`.
- Deployment `dpl_Dbv1rDQxhiAL4rbxcLHZcPLGDR8H` READY (built in about a minute). `/api/ready` 200: config, database
  and schema OK. No runtime errors.
- The owner opened the Preview at 21:34:11 UTC: the brands were configured in that request. Database afterwards:
  Ampassador (`3919f915`, primary, company: the former neutral brand, same id, full profile) and Theodoros Ampas
  (`24d125c6`, personal) in the owner's workspace only; 385 other workspaces keep one neutral `main` brand each; every
  workspace has exactly one primary. Research `8ebc4652`, both locked scripts and project `124a8c91` are Ampassador;
  the owner confirmed the first-person script stays under Ampassador.

### Brand switcher (signed in as the owner, in the browser; only the switcher cookie was changed)

| Page | Ampassador selected | Theodoros Ampas selected |
|---|---|---|
| Research | "Content studio · Ampassador"; the research setup listed | "Content studio · Theodoros Ampas"; empty (Research 0) |
| Scripts | both scripts | none (Scripts 0) |
| Production | the project and its scripts | none (Production 0) |
| Styles | 1 | 1 (styles are shared by the workspace, by design) |
| Approvals | queue of 3 | the same 3: the approval queue is workspace-wide by design; these 3 are e-mail exports without a brand |
| Publishing | provider none, 0 channels | the same (no account exists yet) |
| Analytics | workspace counts and "Publishing by brand and platform" for both brands | the same (workspace-wide by design) |

Not yet seen on staging: a branded approval's brand label, and a channel assigned to a brand (none exist yet).
The selected brand was set back to Ampassador afterwards.

### Isolation suites against staging (2026-11-18/19)

`AAF_TEST_BACKEND=staging` through the transaction pooler as `aaf_app` (the app's own role, RLS and grants as in the
app), the URL built in memory from the existing password file, never written down; the log is masked and was checked
for secrets. **39/39 passed** in 19.7 minutes:
- `brands.test.ts` 10/10: neutral brand for a client workspace; owner brands only by owner/admin, idempotent; a text
  post must name its brand; cross-brand and unassigned publications refused by the database; an account with
  scheduled posts cannot change brand; no second live publication for one brand and network through another account.
- `publishing.test.ts` 12/12: exactly-once scheduling, Buffer adoption instead of duplicates, unknown outcome never
  retried, provider refusal, tenancy, one canonical provider per account.
- `factory-storage.test.ts` 17/17: render worker and storage, public copy of exactly the approved file, and the five
  native tests (due-time publish exactly once, lost answer never resent, token isolation, Instagram sent while
  Facebook errors, company video refused on the personal account), with a recorded Meta API (no real provider).

As in earlier staging runs, the suites added synthetic users and workspaces (random ids); some of those test
workspaces now hold test "Ampassador" / "Theodoros Ampas" brands created by the tests themselves.

## 11. Live activation check (2026-11-19, read-only; nothing enabled, deleted or scheduled)

### Staging test data (dry run)
- 1 real user and 73 `example.com` users; 1 owner workspace (`f2fc46c7`) and 463 synthetic workspaces (named "A" 210,
  "B" 208, "Theodoros" 40, "T" 4, "Cinematic check" 1), none with a non-test member.
- Synthetic rows: 1,496 `audit_log`, 1,548 `job_events`, 532 memberships, 501 jobs, 478 brands, 191 tool calls,
  140 approvals, 158 connections, 55 channels, 37 publications, 6 sealed test credentials, plus smaller tables;
  8 objects (20 MB) in `factory-media`. Owner rows are separate and listed per table in the dry run.
- **Blocker for a plain delete:** every workspace table cascades into `audit_log` and `job_events`, whose triggers
  refuse any delete (append-only by design). A cleanup must either keep those rows (and therefore the workspaces) or
  suspend the triggers for one transaction, which removes audit history on purpose.

### What enabling native publishing could send
- Owner workspace: 0 publications, 0 channels, 0 jobs.
- No open `publish.native` job anywhere on staging. Open jobs are old test jobs (`factory.render`, `w1.triage`,
  `test`) in synthetic workspaces.
- Live test publications (mock provider; one native `unknown_outcome`) exist only in synthetic workspaces. The
  publish worker claims `publish.native` jobs of exactly one workspace (`AAF_PUBLISH_WORKSPACE_ID`), and the hosted
  Preview runs no due jobs. **Enabling cannot send old content.**
- Gating conflict: the connect and callback routes refuse unless `AAF_NATIVE_PUBLISHING=1` and the key are set on
  the Preview. Connecting accounts therefore needs the flag on the Preview; sending additionally needs the publish
  worker, which is not running.

### Meta (app token, read-only)
- App `1334940205199648` is named "SimplyNewspaper" (site link: the Network Radar app). Permissions approved for the
  app: `email`, `public_profile` only. No publishing permission has passed App Review, so only accounts of people
  with a role on the app can be connected (Standard Access).
- `FACEBOOK_PAGE_ID` and `INSTAGRAM_USER_ID` in the SimplyClone settings are empty: the Page and the Instagram account
  could not be checked from here.
- Unverified: whether posts published by an app in development mode are publicly visible. Meta's documentation and
  the sources found do not state it. The first post must be checked from a signed-out browser.
- The OAuth redirect URIs registered in the app cannot be read through the Graph API.

### The video
- Approval `30fb1732` (local pilot database) **expired** on 2026-11-17 00:21 UTC, undecided. Its hash
  `a674c337...0cd6ea` equals the durable final file and its render (5,824,373 bytes, 25.8 s, 1080x1920); brand
  Ampassador. Two older requests for the same project (`0b5ab230`, `80c180ac`) are also undecided.
- The v6 render exists only in the local pilot database and local storage. Staging has project `124a8c91`
  (an older render of the same script) and no way to import an existing file: the code has no import path.

### Publishing path
Trigger.dev is not used and has never run. Due native posts run in the publish worker (`publish-worker.ts`), which
must run on a machine you control with `AAF_PUBLISH_WORKSPACE_ID`, the staging `aaf_app` URL, the key and the flag.
A key script is ready (not run): it generates 32 random bytes, stores them DPAPI-encrypted under `.aaf-staging`, and
puts the value on the clipboard for 90 seconds to paste into Vercel as a Sensitive Preview variable.

### The v6 Reel on staging (2026-11-19, authorized: "recreate and import")
Staging had only an earlier draft of the script (different narration) and no project for it, so the v6 script and
project were recreated in the owner's workspace through the application's own functions, as the owner (RLS applied),
and the render steps ran as the workspace-pinned service role, as the render worker does. A dry run (every database
step rolled back) came first.

| | Staging record |
|---|---|
| Script | `18dda291-1657-410c-ae4b-8bf3f3db8719`, locked, Ampassador; content hash `26f89883...1f79` equals the local v6 script |
| Project | `dbbd7019-edf4-446f-8850-0dcef959c3ff`, Visual Composer, the exact storyboard/style parameters of local project `b885c722` |
| Render | `fa95fc7a-9d3e-401b-90e2-0fc81c0819b3` v1, succeeded, Supabase storage; cost note says it was imported from local render `de327281`, not rendered on staging |
| Object | `factory-media/f2fc46c7.../dbbd7019.../r1/a674c337...0cd6ea.mp4`, 5,824,373 bytes |
| Approval | **`4fcf1be2-ac15-49c0-932d-905174054ab4`**, `video.approve_final`, awaiting approval, Ampassador, expires 2026-11-20 19:14 UTC |

Independent read-back: approval payload, render record, the object downloaded from storage and the durable local file
all have sha-256 `a674c33734210bea8299b9ec3856150b2598f752ed5c667488e678e5a10cd6ea`; the payload's script hash equals
the locked script. The approval releases the file for publishing only; it publishes nothing. Not yet seen in the
browser (the pane's Vercel session had expired).
