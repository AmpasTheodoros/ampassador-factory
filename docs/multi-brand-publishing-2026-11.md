# Multi-brand publishing and the SimplyClone migration (2026-11-16)

Branch `premium-redesign`. One AAF Company OS for two publishing identities, Ampassador (primary, company) and
Theodoros Ampas (personal), with the publishing code that worked in SimplyClone moved into AAF. Nothing was published,
scheduled at a real provider, pushed or deployed while building this.

## 1. The destinations: seven, not nine

Verified against the code, not assumed (owner's decision on 2026-11-16: build the seven that exist):

| Source | Platforms in the code |
|---|---|
| Retired SimplyClone app (`simply-clone` history before commit 996efaf, `src/lib/calendar/platforms.ts`, `social_platform` enum) | LinkedIn, YouTube, Instagram, Facebook, TikTok, X, Threads |
| SimplyClone tracker (current `simply-clone` main, `src/tracker/social`) | native Facebook Page Reels, Instagram Reels, Threads, LinkedIn video, YouTube Shorts; TikTok via Metricool (by hand) |
| AAF Buffer adapter (`packages/integrations/src/platforms.ts`) | X, Instagram, TikTok, LinkedIn, Threads |

No version of any of them ever implemented Pinterest, Bluesky, Google Business Profile or a ninth platform (Pinterest
appears in SimplyClone's history only inside a video transcript).

## 2. Working vs incomplete

"Live" = a real post went out through this exact code (with links on record); "tested" = unit-tested against recorded API
shapes, never run against a real account; "none" = not implemented. Source: `packages/integrations/src/destinations.ts`.

| Destination | SimplyClone implementation | API / provider | Works (live) | Tested only | Placeholder / missing | Permissions | AAF status |
|---|---|---|---|---|---|---|---|
| LinkedIn | tracker `publishLinkedIn`, retired app native publisher | LinkedIn Posts + Videos API (REST, version 202609) | native: 4 Reels, Oct 2026 | Buffer path | company Page posting (needs `w_organization_social`) | `openid profile w_member_social` | native ported + tests; Buffer adapter |
| Instagram | tracker `publishInstagram` | Instagram Graph API v25.0 (REELS container + media_publish) | native: 5 Reels, Oct 2026 | Buffer path | carousels/images natively | `instagram_basic instagram_content_publish pages_show_list business_management` | native ported + tests; Buffer adapter |
| Facebook | tracker `publishFacebook` | Graph API v25.0 Page video_reels | native: 5 Page Reels, Oct 2026 | | Buffer path not wired (no metadata in AAF's adapter) | `pages_manage_posts pages_read_engagement pages_show_list` | native ported + tests |
| YouTube | tracker `publishYouTube` | YouTube Data API v3 resumable upload | | native (Shorts) | Buffer path; public uploads need the API audit | `youtube.upload youtube.readonly` | native ported + tests |
| TikTok | none (Metricool by hand) | Buffer; native Content Posting API needs an audited app | | Buffer path | native adapter | (Buffer) | Buffer adapter only |
| X | retired app webhook bridge only | Buffer; native X API is a paid tier | | Buffer path | native adapter | (Buffer) | Buffer adapter only |
| Threads | tracker `publishThreads` | Threads API v1.0 (container + threads_publish) | | native + Buffer | | `threads_basic threads_content_publish` | native ported + tests; Buffer adapter |

Routing (`preferredProvider`): native where a live-proven native adapter exists (LinkedIn, Instagram, Facebook), else
Buffer where it can (TikTok, X, Threads), else native (YouTube). One canonical provider per social account is still
enforced by the database, so an account reached both ways is published through one only.

Not copied from SimplyClone: its Vercel Blob credential file, environment-file credentials, the VPS cron runner and file
state, the retired app's webhook bridge (Zapier/Make), analytics scraping, video/voice utilities (AAF already has the
Visual Composer, Cinematic 3D, SaaS Demo and ElevenLabs Voice Studio). No secret was copied.

## 3. What moved into AAF

`packages/integrations/src/native/` (each file says what it was ported from):

- `adapters.ts` Facebook, Instagram, Threads, LinkedIn, YouTube adapters, unchanged in behaviour; each provider id is
  saved (and now awaited) before the next call; a lost final answer raises `UncertainPublishError`.
- `runner.ts` per-destination results, partial success, `uncertain` left for a person.
- `oauth.ts` Meta, Threads, LinkedIn, Google logins with long-lived token exchange and account discovery.
- `state.ts` the state store as an interface (database-backed in AAF), `http.ts` (redaction now local), `spec.ts`.
- `vault.ts` the connection shapes plus AES-256-GCM sealing (`AAF_CREDENTIALS_KEY`), bound to workspace and channel.
- All 40 SimplyClone social/OAuth tests run in AAF (`src/native/*.test.ts`), adapted only where state moved to memory.

SimplyClone itself is untouched and is not a runtime dependency: AAF calls no SimplyClone endpoint and reads none of its
files, database or environment.

## 4. Brands (migration 0015)

- `brands`: identity, tone, audience, countries, languages, pillars, colours, fonts, website, time zone, usual
  destinations, approval notes. Every workspace has one neutral primary brand of its own; Ampassador (primary) and
  Theodoros Ampas exist only in the owner's workspace (`AAF_BRANDS_WORKSPACE_ID`, migration 0017; see
  `launch-readiness-2026-11.md`). A text post always names its brand; there is no default.
- Ownership: research setups, scripts (versions and research scripts inherit), video projects (always their script's
  brand), approvals (video: project's; publishing: publication's; text post: the brand chosen when made), social
  accounts and publications. A composite foreign key keeps every brand inside its own workspace.
- **The cross-brand guard is in the database:** a publication must have a brand and its channel must be assigned to the
  same brand (`cross_brand` / `brand_unassigned`), and native credentials must belong to their channel's brand. The
  scheduling code says the same in words first. An account with scheduled posts of one brand cannot be moved to the other.
- New accounts start unassigned; the owner assigns each to a brand (Brands & accounts, or next to the account in
  Publishing). Nothing guesses a brand from an account name.
- Repurposing for both brands = two posts, one per brand, each with its own approval and its own accounts.

## 5. Native publishing in the approval flow (migration 0016)

Approval -> the same publish tool -> for a native channel it verifies the source, prepares the public copy of the exact
approved video and queues one `publish.native` job at the due time (one attempt) -> at the due time the job unseals the
brand's tokens (service role only), runs the adapter with state in `publication_native_state`, and sets the publication
to `sent` (with the post id and permalink), `error` (nothing went out) or `unknown_outcome` (final call unanswered; never
resent). Switched on only with `AAF_NATIVE_PUBLISHING=1` and a 32-byte `AAF_CREDENTIALS_KEY`. Native covers approved
videos; native text posts are not built.

Due-time delivery: the publish worker (`pnpm --filter @aaf/jobs publish-worker`, one workspace) claims due
`publish.native` jobs and commits every step before the next provider call; locally `/api/jobs/tick` does the same.
Trigger.dev is not used (its scaffold has never run).

## 6. UI

Brand switcher (top bar; the selected brand drives the studio lists and new content), Brands & accounts page (profiles,
editing, accounts per brand, Connect buttons stating exactly which server setting is missing, the seven-destination
matrix), brand assignment and brand labels in Publishing, platform previews (the variant per destination with its
limits and problems; text is never shortened or rewritten), Analytics by brand and platform (counts of real records; no
reach or engagement until a provider reports it).

## 7. Required external credentials and permissions

| Setting (server) | For | Notes |
|---|---|---|
| `AAF_NATIVE_PUBLISHING=1`, `AAF_CREDENTIALS_KEY` (32 bytes base64) | native publishing | generate the key once (`openssl rand -base64 32`), keep it outside the database |
| `META_APP_ID`, `META_APP_SECRET`, optional `META_CONFIG_ID` | Facebook + Instagram | Facebook Login for Business with the permissions above; redirect `<origin>/api/social/meta/callback` |
| `THREADS_APP_ID`, `THREADS_APP_SECRET` | Threads | redirect `<origin>/api/social/threads/callback` |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | LinkedIn | product "Share on LinkedIn" + "Sign In with OpenID"; redirect `<origin>/api/social/linkedin/callback` |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | YouTube | YouTube Data API v3 enabled; redirect `<origin>/api/social/youtube/callback`; consent screen in Testing = 7-day tokens; uploads private until the API audit |
| `BUFFER_API_KEY`, `AAF_PUBLISHING_WORKSPACE_ID` | TikTok, X (and Threads/Instagram/LinkedIn via Buffer) | Buffer channels are read, then each is assigned to a brand |
| `AAF_APP_ORIGIN` | OAuth redirects | must match the registered redirect URLs exactly |

The redirect paths are the ones the SimplyClone apps used, so the existing Meta/LinkedIn app registrations need only the
new origin added.

## 8. First real multi-platform test (plan, not run)

1. Staging only. Set `AAF_CREDENTIALS_KEY` and `AAF_NATIVE_PUBLISHING=1` there, plus the Meta app settings.
2. Brands & accounts, Ampassador: connect Facebook + Instagram (the company Page). Theodoros Ampas: connect LinkedIn
   (member) and, separately, his own Instagram if it is a professional account. Confirm each account shows under the
   right brand and that the matrix counts match.
3. Ampassador: choose the approved pilot Reel (v6), schedule it to Facebook and Instagram at a time 15 minutes ahead,
   double-confirm both approvals. Confirm two separate publications, both `scheduled`, one job each.
4. Let the due time pass (tick or Trigger.dev). Expect each publication `sent` with its own permalink, or a clear per-
   platform `error`/`unknown_outcome`. Check both posts by hand; check that nothing appeared on the personal accounts.
5. Theodoros Ampas: one personal post to LinkedIn only; confirm it cannot be scheduled to an Ampassador account.
6. Record permalinks, timings and any refusal in this file before widening to YouTube (private until audited) and the
   Buffer destinations (TikTok, X) once a Buffer key exists.
