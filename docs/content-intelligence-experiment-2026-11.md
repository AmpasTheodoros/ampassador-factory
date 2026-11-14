# First real Content Intelligence experiment (2026-11-14/15)

Market: **AI systems for B2B sales and operations**. Audience: founders, operations leaders, sales leaders and businesses
with fragmented workflows. Run on a local Command Center (this branch, embedded database, real `claude-haiku-5-5`),
through the real `/factory/research` UI. **Not on staging** (migration 0014 is not applied there).

## Sources (all manual collection, labelled as such; no provider was called, no paid research)

No Apify token exists, so live Instagram/TikTok discovery was not run. Everything below was collected by hand on
2026-11-14 and imported with the supported manual import; every row keeps its original URL and date.

| Source | What | How | Limits |
|---|---|---|---|
| Hacker News | 5 threads (2026-02 to 2026-11) and 16 comments/posts (2025-05 to 2026-06) about AI SDRs, AI sales agents, AI CRM follow-up | official public Algolia HN API (`hn.algolia.com/api/v1`), no scraping | a developer/founder audience, not a buyer panel; usernames not stored; HN points not imported (not a "like"), comment counts only |
| Articles | 6 pages: Tunguz (2025-11-30), Folderly (Q3 2026), Javo (updated 2026-10-20), Rework (updated 2026-06-03), Accent (2026-06-05), ConsultEvo (no date) | read page by page; dates as shown, unknown when not shown | 5 of 6 publishers sell a product in this category; their figures are vendor claims and labelled so |
| Network Radar | 5 conversation notes (Sep 2026) | our own relationship database, paraphrased, names removed | 1 person per note, mostly hospitality/public sector, not B2B sales; private, not quotable in public content |
| Our own evidence | 4 approved items: follow-up approval flow, double-confirmed publishing, our discovery data (11 insights, 0 multi-organisation; 7 workflows, all partially mapped), measured pipeline cost | browser tests passed on 2026-11-14, Network Radar brief read 2026-11-14 | the follow-up screens come from the app's built-in test fixture (synthetic contact, fake model) |

Not available: short-form video (no Instagram/TikTok/YouTube data), so "observed content pattern" is read from text
post titles/captions only, every view/like count is unknown, and no performance comparison was possible.

## What the system produced

- 11 market items stored, 21 questions/objections stored (16 public, 5 own), 13 clusters by Claude; the largest is
  3 of 21. Every cluster is labelled low confidence and "too few examples to call this recurring". Correct.
- 5 opportunities from the Claude strategist, each citing customer/market evidence and our own approved evidence; all
  quotes and links verified against the import files by hand.

| # | Topic | Proposed hook | Score |
|---|---|---|---|
| 1 | CRM and follow-up | Every follow-up waits for your approval before it's copied. | 3.96 |
| 2 | AI SDR and outbound | Nothing reaches a buyer until a human approves it. | 3.88 |
| 3 | AI pilots and adoption | Map the workflow before you pick the AI tool. | 3.78 |
| 4 | AI SDR and outbound | AI drafts you read and approve before anything goes out. | 3.43 |
| 5 | AI SDR and outbound | Our system has no path that sends without a person. | 3.18 |

## Quality evaluation (by hand)

| # | Customer cares? | Problem genuine and specific? | Our original proof? | Differentiated? | Leads to a conversation? | Verdict |
|---|---|---|---|---|---|---|
| 1 | partly: ops leaders, but the "need" rests on one developer's Ask HN | weak | yes (approval screen) | no: same angle as #2 | weak | planned, low priority |
| 2 | **yes**: founders/sales leaders choosing AI for outbound | **yes**: 3 independent buyer comments rejecting AI sales bots, 2 launch threads with hostile replies | **yes**: the real draft screen (facts used, confidence, "nothing was sent") | partly: "human in the loop" is common; showing provenance on the real screen is not | **yes**: "how would your reps approve AI drafts?" | **selected** (hook edited) |
| 3 | yes: founders/ops leaders piloting AI | plausible but thin: 2 single-person notes (one from tourism) + vendor blogs | **yes**: our own data says 7 of 7 mapped workflows still have 7-10 unknowns | partly: "fix the process first" is a common consultancy line | **yes**: leads to the workflow X-Ray offer | planned, needs more evidence first |
| 4 | yes | yes (spam fear, 3 sources) | same proof as #2 | **no**: duplicate of #2 | as #2 | rejected (duplicate) |
| 5 | **no**: audience is the recipient of AI calls, not our buyer | yes | **no**: our evidence covers drafts and publishing, not calls (the model said so) | no | no | rejected |

Generic AI commentary rejected: none of the five was pure commentary, but #4 and #5 restate #2. Views played no part
(none were known).

**Best opportunity: #2.** It has the strongest public evidence of the five, it speaks to the buyer's real objection
(reputational damage from AI outreach), and we can show proof instead of claiming it. Its weakness is originality: the
edited angle leans on the real screen and on what buyers actually wrote, not on "human in the loop" as a slogan.

Edited hook (kept word for word by the script): **"Buyers say an AI sales bot means you don't value them."** The first
draft hook ("...blacklist AI sales bots") was dropped because that quote belongs to #4's evidence, not #2's.

## Script and video

- Create Script (AI draft, Claude): refused twice with "the model used a number that is not in your evidence". Cause:
  the prompt said a stat needs a number "in the evidence" while the check (correctly) accepts only our own evidence (e1),
  which has no numbers here. Prompt fixed to match the check; the third draft passed.
- Editorial pass before locking: removed two scenes about video publishing (off-message for an outbound buyer), a
  motive claim the evidence does not support ("so we built the opposite"), an overstated title ("AI outreach tool"),
  and a cut-off on-screen hook. The lock guard refused 35 s of narration for a 30 s video; locked at about 27 s.
- Style: **SaaS Demo**, not Cinematic 3D. The message is a concrete product behaviour ("the draft shows its facts, a
  person approves, nothing is sent"); real screens prove it, a 3D metaphor would only illustrate it.
- Screens (6, captured from the running app): the research cluster with the buyer quotes, the script's linked sources,
  then the follow-up flow. The follow-up screens use the built-in test fixture: the contact is synthetic and the model
  is labelled "test-fake-model (not a real model)" on screen. That must be replaced with a real draft before
  publishing, or the video must say it is a demo.
- Render v1 (102 s): the long title wrapped into the headline on the first frame. Title shortened to "AI drafts that
  never send themselves" (script v2, locked) and re-rendered in 101 s: 1080x1920, 30 fps, 27.8 s, 18.4 MB, H.264 +
  AAC, -15.1 LUFS integrated. Reviewed frame by frame (10 frames): every scene shows a real screen with its focus box
  and callout, subtitles follow the voice, the CTA is an end card. Weak points: desktop screenshots are small on a phone
  even with the camera push; the cursor rests on a "remove" link in the first shot.
- Submitted with "Request final approval": it waits in the Approval Desk of the local instance ("released for
  publishing; not published by this approval"). Not approved, not published. At 18.4 MB a hosted upload would use the
  resumable path (above 6 MB).

## Product findings from this run (fixed on this branch)

1. **Curated questions were silently dropped.** The keyword classifier, meant for scraped comments, also filtered the
   manual import: 12 of 21 hand-picked lines were discarded, including the strongest objections ("I would blacklist any
   company that subjected me to this slop"). Manual lines now take an optional `| kind` column: a line with a kind is
   always kept, whole; a line without one is still judged by the classifier, so pasted noise ("Thanks, great video!")
   is skipped and counted. All 21 lines in this run carried a kind.
2. **Stat prompt contradicted the stat check** (above). Fixed in the prompt.

Not fixed (noted): the strategist proposed four variants of one angle (the own-evidence pool was narrow: two of four
items are about approvals); the script evidence panel joins several source URLs without a separator; the on-screen
hook can be cut mid-sentence; SaaS Demo focus fields with a 0.5 step silently block an upload with a value like 25.1.
