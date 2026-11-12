# Content & Revenue Engine: audit, reuse matrix and plan

Status: **Phase 0 done (2026-11-12). Phase 1 (publishing vertical slice) implemented; real Buffer test blocked on a Buffer API key.**
Everything below was checked in this repository, the local SimplyClone checkout, the installed skills and the
official Buffer developer docs on 2026-11-12. Anything not checked is marked **not verified**.

## 1. What the Company OS already has (reused, not rebuilt)

| Capability | Where | Used by the engine for |
|---|---|---|
| Tenancy, auth, RLS as `authenticated` / `aaf_service` | `packages/database`, `supabase/migrations/0001,0003,0006` | every new table gets the same policies |
| Tool gateway: schema validation, scopes, rate limits, hash-pinned approvals, double confirmation (`always_double`), write-ahead claim, `unknown_outcome` (never retried blindly), reconcile, replay, receipts, audit | `packages/tools/src/gateway.ts` | **publishing** (Phase 1), later media generation and replies |
| Server allowlist of executable tools | `R1_ALLOWED_TOOLS` | a publishing tool is only executable when a publisher is configured for that workspace |
| Durable jobs (lease, retry, dead-letter, cancel, approval pause/resume) | `packages/jobs` | approval execution, publication status sync, later long renders |
| Approved content proposals | `content.prepare_post` approvals (W4, personal CLI import) | the source of a post to schedule |
| Model router: direct Anthropic API, budget ledger, redaction, cost events | `packages/brain` | Phases 2-5 (drafting, classification); not used by Phase 1 |
| Read-only NetworkRadar adapter, bound to one workspace | `packages/integrations/src/networkradar.ts` | relationship context later; never written to |
| Audit log (append-only), tool_calls, cost_events | migrations 0001/0005 | provenance for every external action |

Not present: media storage, media jobs, publishing, engagement inbox, calendar, platform rules. "Metricool/Buffer"
appeared only as "not built" in `docs/architecture.md`.

## 2. SimplyClone: what is reusable

Local checkout `C:/Users/ampas/Documents/GitHub/simply clone` (repo `AmpasTheodoros/simply-clone`, private; it has
someone else's uncommitted work in `studio/prototype-22`, read only). It is a separate Next.js 15 + Drizzle app with a
VPS worker, not a library.

| Area | What exists there | Verdict |
|---|---|---|
| Native publishing to Facebook Reels, Instagram Reels, Threads, LinkedIn, YouTube Shorts | `src/tracker/social/{adapters,oauth,runner,spec,state,vault}.ts`, `scripts/social-publish.ts`, `docs/social-publishing.md`. JSON spec + state file, resumable YouTube upload | **Reuse the adapter logic** in Phase 2+/6 for channels Buffer does not cover (LinkedIn is not in the Buffer org). Replace its file-based state and spec with Company OS publications + approvals. |
| ElevenLabs voice, HeyGen looks, render pipeline | `studio/*/gen-vo.mjs`, `render.mjs`, `cdp.mjs` (headless Chrome frame rendering), `studio/redesign-reel` skill, prototype QA reports | **Reuse in Phase 2** as job handlers; scripts are per-production, need to be lifted into a provider module |
| Transcription with verification + provenance | `src/tracker/transcription/{engines,verify,media}.ts` | Reuse for subtitles in Phase 2 |
| Spend ledger / budget for the studio routine | `src/studio/routine/{budget,ledger}.ts` | Superseded by the Company OS ledger; take only per-provider price data if still valid |
| Metricool | only notes (`docs/instagram-scheduling.md`) | nothing to reuse |
| Credentials | `.env.local` has `ELEVENLABS_API_KEY`, `HEYGEN_API_KEY`, `META_*`, `THREADS_*`, `LINKEDIN_*`, `UPLOADTHING_TOKEN`, `BLOB_READ_WRITE_TOKEN` (names only were read) | **Do not copy.** New keys go into Company OS env per workspace when a phase needs them. |

## 3. Installed skills (checked `~/.claude/skills`, plugin cache)

| Skill | What it is | Engine use |
|---|---|---|
| `anthropic-skills:clay` | A **video style** skill (Terracotta UI faceless explainer reels: ElevenLabs voice, HTML frames rendered in headless Chrome, mix to mp4) | Phase 2 code-rendered video path (local, personal tool) |
| `media-use`, `motion-graphics`, `hyperframes*` | Local media resolution (TTS via HeyGen CLI/Kokoro, BGM, images), HTML-based motion graphics and rendering | Phase 2 deterministic rendering; local only |
| `chatcut:*` plugin | ChatCut editor via MCP (captions, transcripts, MG, export) | Phase 2 post-production where a person edits |
| `simply clone/.claude/skills/redesign-reel` | Project skill for the redesign reel engine | Phase 2 reference |
| **Clay GTM (clay.com)** | **None installed.** No Clay connector or skill for enrichment exists here. | Phase 4 blocker until a Clay API key/connector is provided |
| HeyGen / ElevenLabs / Remotion / Higgsfield dedicated skills | **None installed** (HeyGen appears only as the media-use CLI path) | Phase 2 needs official API adapters |

Skills run on the owner's machine. Like the personal Claude CLI, they are never the hosted runtime: their output
enters the Company OS as an imported, reviewable artifact.

## 4. Provider capability matrix

| Provider | Capability we would use | Status here | Verified how |
|---|---|---|---|
| **Buffer** (GraphQL `https://api.buffer.com`, `Authorization: Bearer <key>`) | list orgs/channels, `createPost` (`schedulingType: automatic`, `mode: customScheduled`, `dueAt` UTC), `post(id)`, `posts(filter)`, `deletePost`. Post metrics for personal keys only | **Adapter built (Phase 1).** No key configured. | developers.buffer.com, 2026-11-12. **No idempotency key** in the API; typed errors return HTTP 200 in `data`; 429 with `Retry-After` does not consume quota. Free plan 150 req/15 min, 600/day. **Cannot** read or reply to comments; no media upload (public URL only). |
| Metricool | best-time and analytics; alternative scheduler | not built | not verified this session |
| X, Instagram, TikTok via Buffer | text (X), media required for IG/TikTok (not explicitly documented by Buffer; enforced by us) | X text in Phase 1 | Buffer char limits: X free 280, X premium 25,000, IG 2,196, TikTok video 2,200 |
| LinkedIn | native API (SimplyClone adapter) | not in the Buffer org per the brief | Phase 2+ |
| Anthropic | drafting, classification, synthesis | working (Preview) | smoke-tested 2026-11-10 |
| ElevenLabs, HeyGen | voice, avatar/talking photo | keys exist only in SimplyClone | Phase 2: verify API + consent |
| Higgsfield, Canva, Apify, ManyChat, Meta inbox APIs, HubSpot, Calendly, Stripe, Jev | as in the brief | **not verified** | each verified before its phase |

## 5. Gap analysis

Phase 1 gaps (closed by this change): channel registry with one canonical provider per network, publication records
with provider ids and lifecycle, platform validation, a scheduling tool behind double confirmation, status sync,
calendar. Later gaps: media asset store and generation jobs (Phase 2), research/hook library (3), engagement inbox
and lead scoring (4), unified reporting (5), localisation variants with per-market approval (6), separate budgets per
spend category (Phase 2 extends `cost_events.kind` and the ledger rather than adding a new system).

## 6. Data model

Phase 1 (migration `0010_publishing.sql`):

- `publishing_channels`: workspace, provider (`buffer`|`mock`), provider channel id, network (`twitter`, `instagram`,
  `tiktok`, ...), display name, provider timezone, `is_canonical`. A partial unique index allows **one canonical
  channel per (workspace, network, account)**, so the same account can never be scheduled through two providers.
- `publications`: workspace, the source approval (a succeeded `content.prepare_post`), the exact text and its hash,
  channel, `due_at`, status (`awaiting_approval` → `scheduling` → `scheduled` → `sent` | `error`; also `rejected`,
  `unknown_outcome`, `canceled`), provider post id and status, last sync, the publishing approval id. A partial unique
  index prevents two live publications of the same content on the same channel.

Later: `media_assets`, `media_jobs` (provider job id, cost, provenance), `research_sources`/`hooks`, `content_plans`,
`engagement_messages`, `leads`, `attribution_events`.

## 7. UI / navigation

New **Publishing** page (`/publishing`): connected channels (discovered from the provider, canonical flag), a form
(approved post → channel → time in Europe/Athens), and a calendar of publications by day with provider status. The
publishing request appears in **Approvals** with an explicit second confirmation. Later pages: Studio (2),
Research (3), Engagement (4), Morning (5) replacing parts of Overview.

## 8. Implementation sequence

Phase 1 publishing (this change) → Phase 2 Creative Studio (asset store + one code-rendered path from the Clay/
hyperframes renderer, one avatar path via HeyGen API, one generative path after API verification) → 3 research and
planner → 4 one inbound source + reply proposals + lead scoring → 5 reporting → 6 multi-market.

## 9. Costs and access blockers

| Item | Cost | Blocker |
|---|---|---|
| Buffer API | included in the Buffer plan; rate limits above | **API key needed** (publish.buffer.com/settings/api) and the X channel id; key is account-wide, so it is bound to one workspace (`AAF_BUFFER_WORKSPACE_ID`) |
| Anthropic | metered by the existing ledger | none |
| HeyGen, ElevenLabs, Higgsfield, Metricool, Clay, Apify, ManyChat | **not checked** | keys, plan limits and consent (voice/avatar) to be verified per phase |

## 10. Phase 1 vertical slice (exact)

1. Owner connects Buffer for one workspace (`BUFFER_API_KEY` + `AAF_BUFFER_WORKSPACE_ID`, server-side only).
2. **Discover channels** reads the Buffer organizations and channels and stores them; one canonical channel per account.
3. On **Publishing**, pick an approved post (a succeeded `content.prepare_post` approval), an X channel and a time
   (Europe/Athens, converted to UTC). Platform validation runs (X: 280 characters unless the channel is marked premium;
   no empty text; time in the future).
4. This creates a `publications` row and a `publish.schedule_post` approval (`always_double`) pinned to the exact
   text, channel, time and source approval hash. Nothing is sent yet.
5. In Approvals the owner ticks the explicit second confirmation and approves. The durable `approval.execute` job runs
   the tool: it re-checks the source approval and the publication, looks for an identical post already on the channel
   (Buffer has no idempotency key), then calls `createPost` (`customScheduled`, `dueAt`). Ambiguous failures become
   `unknown_outcome` and are never retried automatically.
6. The provider post id and status are stored; **Sync status** (and the calendar) shows the real Buffer status.

Mock provider: an in-process fake with Buffer's semantics, used by unit tests and by the local E2E runtime only. It is
refused on Vercel.
