# Content Intelligence (/factory/research)

Status (2026-11-14): **built and tested locally; not deployed; migration 0014 not applied to staging.** The live Apify
adapter has been tested only against a stand-in of its documented HTTP API, never against Apify itself (no token was
available). The Claude strategist, semantic grouping and script hand-off were run against the real model
(`claude-haiku-5-5`) on synthetic data. No real market data has been collected yet.

```
WHAT'S WORKING IN THE MARKET   (Apify Instagram / TikTok, or a manual export)
+ WHAT CUSTOMERS KEEP ASKING    (public comments, our own inbox, manual import)
+ OUR OWN WORK EVIDENCE         (factory_references kind 'evidence', approved)
-> clusters (Claude partitions ids, or lexical without AI)
-> ranked opportunities (Claude strategist, or assembled without AI)
-> weekly plan (3-5)  -> Create Script (DRAFT in Script Studio, sources kept as evidence)
-> existing lock -> Production -> Approval Desk -> Publishing (unchanged)
```

Nothing in this feature publishes, renders or spends on media. It ends at a draft script.

## What was reused

| Existing piece | How |
|---|---|
| Auth, workspaces, RLS (`app_role`, `app_can_write`) | every table; same policy loop as 0011 |
| `factory_references` | own-work evidence is `kind='evidence'`; approval = `verified_at` (column existed, unused) |
| `ModelRouter` (Anthropic direct API, daily budget ledger) | strategist (`draft`), grouping (`classify`); per-call `timeoutMs` added |
| Script Studio (`createScript`, `ScriptContent.evidence`) | research sources become evidence `e2..e12`; `factory_scripts.research_opportunity_id` |
| Template table (Basic Motion, Animated Data, SaaS Demo) | style suggestions; production unchanged |

No new app, job type, queue or orchestration layer.

## Sources (verified 2026-11-14 on docs.apify.com and the actor pages)

| Source | What | Cost | Notes |
|---|---|---|---|
| `apify~instagram-scraper` | posts/reels of hashtag and profile URLs, with `latestComments` | pay-per-event, $2.70 / 1,000 results on the Free plan (cheaper on paid plans) | no follower count in post output (shown as unknown); hidden like counts come back negative and are stored as unknown |
| `clockworks~tiktok-scraper` | videos for hashtags and profiles, with `authorMeta.fans` | pay-per-event, "from $1.70 / 1,000"; $5.00 used as an upper estimate | downloads, transcripts, AI summaries, comments and date filters are charged add-ons and are all OFF; the period filter is applied after collection |
| Manual import | CSV, or a JSON export from either actor (detected by fields) | none | recorded as `mode='manual'`, "no provider was called" |
| Our inbox | `inbox_items` title and summary (never contact fields) | none | `mode='connected'` |

API used: `POST /v2/actors/{actor}/runs?maxTotalChargeUsd=&timeout=&waitForFinish=0`, `GET /v2/actor-runs/{id}`,
`GET /v2/datasets/{id}/items?clean=1&limit=`, `POST /v2/actor-runs/{id}/abort`, `Authorization: Bearer`. Statuses:
READY, RUNNING, SUCCEEDED, FAILED, TIMING-OUT, TIMED-OUT, ABORTING, ABORTED. Apify notes that `usageTotalUsd` can be
preliminary on the first read after completion; the recorded figure is what it reported at ingest.

Apify Free plan: $5 of usage per month, no card. Pay-per-event charges draw on it.

**Licensing and policy.** Apify's own position is that scraping publicly available data is generally legal, with care
for personal data (GDPR applies wherever the data came from) and for platform terms. Instagram and TikTok terms restrict
automated collection; that risk is the operator's, which is why a live run is refused until the configuration records
"permitted use confirmed". This is not legal advice and was not reviewed by a lawyer.

**Next sources to evaluate** (not built): YouTube Data API `commentThreads` (official, quota-based), Google Business
reviews (only for your own locations through the official API), Google Trends (no official API), Metricool (already a
connected MCP for our own accounts' analytics).

## Configuration and keys

| Variable | Meaning |
|---|---|
| `AAF_APIFY_TOKEN` | server-only. Apify bills the owner's account |
| `AAF_RESEARCH_WORKSPACE_ID` | the ONE workspace allowed to use that token (like Buffer's binding). Others get "Live research is off" and can still import |

Per configuration: market, audience, countries, languages, platforms, competitors/creators, keywords, 1-8 topics,
period (days), **budget per live run (USD, max 50)**, max items per run (max 200), permitted-use confirmation.

## Cost ceilings

1. Before any call: the bounded actor input caps total results at `max_items`; the estimate (results x price table) must
   be within the run budget, else the run is refused. The price table (`ACTORS`) is read by `planLiveRun`; a test
   changes it and watches the refusal.
2. The run row is committed BEFORE the provider is called, so a started run is never lost.
3. The budget is sent as `maxTotalChargeUsd`: Apify itself stops charging at the ceiling.
4. The provider's reported charge (`usageTotalUsd`) is recorded; when it reports none, the cost is shown as unknown.
5. Claude calls go through the existing daily budget ledger. Measured live on synthetic data: grouping + strategist +
   one script draft = EUR 0.002-0.003 with `claude-haiku-5-5`.

## Evidence and claims

- Questions: identifiers (mentions, emails, phones, links) are removed BEFORE storage; commenter names are never kept;
  a question can be deleted. Exact duplicates (normalised text) are stored once per configuration.
- Clusters: frequency is "n of N collected", with distinct-source count, date range, languages, and a limitations
  sentence. Confidence: high >= 8 questions from >= 3 sources; medium >= 4 from >= 2; otherwise low, and "Too few
  examples to call this recurring". The model only partitions ids; it never counts.
- Market posts: hook/structure/CTA are read from the CAPTION (no transcripts are bought) and say so. Missing metrics are
  absent, shown as "unknown". Performance is only relative: x the same creator's median views in this sample (needs
  >= 3 of their posts), or engagement per view. The word "viral" is never produced.
- Opportunities: the model may cite only ids it was given; each must cite customer/market evidence AND our own approved
  evidence, else it is discarded and the reason shown. Evidence is stored by value with URLs. Score = relevance .25,
  importance .25, evidence quality .25, originality .15, freshness .10. Relevance, originality and half of importance
  are the model's 1-5 judgement (labelled); confidence, evidence quality and freshness are computed. Views are not used.
- Script hand-off: e1 is our own evidence; research is e2+ and labelled as being about other people. A "stat" scene
  must use a number from e1 (compared as numbers, so "€40" matches "40 euros"). The hook chosen on the opportunity
  opens the script word for word, also in AI mode.

## Changes outside the new module (all needed by the hand-off)

- `LlmRequest.timeoutMs` (optional) for longer structured answers.
- Script AI draft: `maxOutputTokens` 1400 -> 4000. Measured: `claude-haiku-5-5` spent 788 of 1400 output tokens on
  thinking and the JSON was cut off (`finishReason: length`), so the existing Script Studio AI draft could fail too.
- Stat grounding compares numbers, from the owner's evidence only.

## Tests

- `packages/factory/src/research/research.test.ts` (22): adapter shapes and HTTP contract, bounds, CSV/JSON import,
  privacy, clustering (lexical determinism, semantic id validation), signals, scoring, strategist validation.
- `packages/jobs/src/research.test.ts` (13, PGlite with RLS; real Postgres with `AAF_TEST_BACKEND=realpg`): provenance,
  de-duplication, period filter, the full manual pipeline to a locked script accepted by Production, weekly-plan limit,
  live run (start, poll, ingest once, provider charge, dataset failure retry, provider failure, refused start, abort),
  cost ceiling through the price table, permitted-use refusal, workspace isolation, viewer refusal, inbox privacy.
- `packages/jobs/src/research.smoke.test.ts`: opt-in (`AAF_SMOKE_AI=1`) real-model run.
- `apps/command-center/e2e/research.spec.ts`: browser flow without credentials, through Create Script, lock and a real
  Basic Motion render.

## Staging change (applied 2026-11-15, with the owner's approval)

| Step | Result |
|---|---|
| Preflight | `pending: 0014_content_intelligence.sql` only |
| Baseline counts | 386 workspaces, 91 approvals, 469 jobs, 29 factory_scripts, 0 factory_references |
| Apply | `applied: 0014_content_intelligence.sql (14 migration files)`; preflight again -> `up to date` |
| Checksum | `9d3df1ac...a1842` recorded, equals the committed file (CRLF normalised, as `runMigrations` does) |
| RLS | on for all six `research_*` tables |
| Policies | `u_sel/u_ins/u_upd` (authenticated) and `s_sel` (aaf_service) on all six; `u_del` only on questions and clusters |
| Grants | authenticated SELECT/INSERT/UPDATE (+DELETE on questions, clusters); aaf_service SELECT only; nothing else |
| Other | `factory_references_kind_check` includes `evidence`; `factory_scripts.research_opportunity_id` uuid nullable; no security definer functions |
| Counts after | unchanged (386 / 91 / 469 / 29 / 0); new tables empty |
| Push | `staging-suite-harness-fixes` fast-forwarded 973b329 -> a541042 after the migration |
| Preview | `aaf-command-center-731nf4tcl` READY (branch staging-suite-harness-fixes, not Production); `/factory/research` redirects to the sign-in page; no runtime errors in the last hour. The `content-intelligence` branch Preview failed `check:env` (no staging variables on that branch): the guard working, not a defect |
| Not done | the signed-in hosted check (step 6 below) needs the owner's own sign-in |

## Staging readiness (audited 2026-11-14)

Base: rebased onto `private/staging-suite-harness-fixes` at `973b329` (the hosted Cinematic 3D check). Staging has no
migration after 0013, so 0014 is next in order. Its only change to an existing object is widening the
`factory_references.kind` check (adds `'evidence'`) and adding a nullable `factory_scripts.research_opportunity_id`;
everything else is new tables. Old code keeps working on the migrated schema, so **migrate first, then deploy**.

Audit of `0014_content_intelligence.sql`:

| Area | Finding |
|---|---|
| RLS | enabled on all six new tables, through the same policy loop as 0011: members read (`app_role` not null), writers insert/update (`app_can_write`), `aaf_service` reads only its pinned workspace (`aaf_ws()`). Delete only on `research_questions` (privacy removal) and `research_clusters` (recomputed snapshot), writers only |
| Grants | `authenticated`: SELECT, INSERT, UPDATE on the six tables, plus DELETE on questions and clusters. `aaf_service`: SELECT only (no worker writes research). No grant to `anon` or `public` |
| Indexes | `(workspace_id, config_id, ...)` on runs, items, questions, clusters, opportunities; unique keys for de-duplication (`items: ws+config+platform+external_id`, `questions: ws+config+text_hash`, `runs: ws+provider+provider_run_id`). FK columns `run_id`/`item_id`/`script_id` are unindexed; fine at the expected volume (max 200 items per run) |
| Ownership | tables are created by the migration role, as with 0010-0013; no `alter owner`, no `security definer` functions, no triggers |
| Cross-workspace FKs | `config_id`, `run_id`, `script_id` reference by id only, as every earlier migration does (no composite `(workspace_id, id)` keys anywhere in 0001-0013). The app always loads the parent through RLS first, and the RLS tests prove another workspace's rows are invisible. Hardening this would be a schema-wide change, not part of this feature |
| Checks | `budget_usd` 0-50, `max_items` 1-200, `period_days` 1-365, URL columns must start with http(s), status/mode/kind enums |
| Verified on | PGlite (Postgres 17, in-process) through the full test suites. **Not run on a real Postgres server in this session** (Docker was not running), so the realpg suite for 0014 is still open |

Deployment sequence (each step needs the owner's go-ahead):

1. Push `content-intelligence` to the private repo and fast-forward `staging-suite-harness-fixes` to it (the Vercel
   Preview builds from that branch). Do not deploy yet.
2. Preflight: `pnpm --filter @aaf/database db:migrate --check` with the staging admin URL -> expect "pending: 0014".
3. Apply 0014 with the same procedure and checksum recording as 0010-0013; preflight again -> "up to date".
4. Verify: RLS on for the six tables; policies `research_*_u_sel/u_ins/u_upd/s_sel` and the two `_u_del`; grants exactly
   as in the table above; `factory_references_kind_check` includes `evidence`; existing row counts unchanged.
5. Let the Preview deploy that commit; check `/factory/research` loads and shows "Live research is off" (no Apify
   variables are set, so only manual import is possible).
6. Hosted check with the owner account: one manual import, grouping, opportunities, Create Script, then the existing
   lock -> render -> approval path. Nothing published.
7. Optional, separately approved: `AAF_APIFY_TOKEN` + `AAF_RESEARCH_WORKSPACE_ID` on the Preview. Leaving them unset
   means no paid research can run.

Rollback: the new code needs the new tables, so roll the Preview back first; the tables can stay (unused) or be
dropped in reverse order (opportunities -> clusters -> questions -> items -> runs -> configs, after dropping
`factory_scripts.research_opportunity_id`).

## Not done / not verified

- No live Apify run, so actor input names, Instagram `searchType` quirks and real costs are unverified in practice.
- No real market data or real customer questions have been collected: the first acceptance test with real data needs
  either an Apify token bound to the workspace or a real export.
- Instagram follower counts are not collected (would need the profile-details output, charged separately).
- Lexical grouping is approximate; semantic grouping needs the model and fits about 40-80 questions per prompt (larger
  sets fall back to lexical and say so).
