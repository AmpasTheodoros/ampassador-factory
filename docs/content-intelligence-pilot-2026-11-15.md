# First Content Intelligence pilot on staging (2026-11-15)

Goal: check that Content Intelligence produces useful, differentiated, evidence-backed content for the Embedded AI
Partner positioning, using hosted staging and an authenticated owner account. Nothing was published or scheduled.

## Where it ran

| Step | Where |
|---|---|
| Configuration, evidence, imports, grouping, opportunities, evaluation, script (AI draft, edited, locked v1 `dc22224ddb`) | **Hosted staging** (`staging-suite-harness-fixes` at 57eaa9b), signed in as the owner |
| Video render and approval request | **Local instance** (this branch), because staging could not render: no render worker online (last seen 59 h before), the worker needs the `aaf_app` credentials which this machine's `.env` does not hold, and SaaS Demo screens need a file upload the in-app browser cannot do. The owner chose the local path |

The local instance holds a mirror of the staging data: the same configuration, the same three evidence items, the same
eight market rows and eleven buyer statements, grouped with Claude into the same four clusters, and the same reviewed
script wording (merged into the four scenes the no-AI draft produces). Only the local test account (`owner@example.test`,
from the project's Playwright config) was used there.

## Sources (manual collection, read by hand on 2026-11-15; no Apify, no paid research)

| Source | Date | Read where | Type | Used as |
|---|---|---|---|---|
| Goldman Sachs 10,000 Small Businesses survey, 1,256 owners | 2026-03-17 | publisher page | owner survey | market row + 3 statements |
| Bluevine Small Business AI Trends 2026, 942 owners | fielded 2026-04-07..09 | publisher page | vendor survey | market row + 3 statements |
| SAS and IDC, AI for SMBs, 1,600+ SMB leaders, 28 countries | 2026-05-14 | publisher press release | vendor-commissioned survey | market row + 1 statement |
| Pax8 Q2 2026 SMB AI Pulse, 402 leaders | report 2026-07-13, article 2026-07-19 | **secondary**: Enterprise DNA (a reseller) | survey via reseller | market row + 1 statement |
| BCG AI at Work 2025, 10,600+ respondents | 2025-06-26 | publisher page | survey | 2 statements (market row skipped: older than 365 days) |
| McKinsey State of AI (rewiring), 1,491 participants | 2025-03-12 | publisher page | survey | skipped (older than 365 days) |
| Gartner agentic AI prediction | 2025-06-25 | publisher press release | analyst forecast, not buyers | skipped (older than 365 days) |
| MIT NANDA "GenAI Divide" (one unnamed buyer quote) | 2025-08-19 | **secondary**: Virtualization Review | press coverage | 1 statement |

Not used: Hacker News (developers, not buyers); Reddit (blocks automated readers, not circumvented); Network Radar
relationship notes (private, not authorised for Anthropic prompts). Consequence: **no individual customer questions**.
Ten of the eleven "questions" are aggregate survey findings, labelled as such; one is a quoted buyer.

Own evidence (approved on staging): "Real data broke our own tool on its first run" (commit a541042), "The AI draft and
its own checker disagreed" (a541042), "A database change shipped with a written check, not a hope" (57eaa9b). The
"human approval" proof was left out on purpose: it is already a saved Buffer post.

## Opportunities (staging, Claude strategist, scores as generated)

| # | Score | Proposed hook | Decision | Why |
|---|---|---|---|---|
| 1 | 4.50 | "We checked access rules table by table before anything went live." | rejected | the proof (a database migration) does not answer the buyer's problem; the hook is engineering detail an owner does not care about |
| 2 | 4.46 | "Our tests passed, but real data silently dropped twelve lines." | **accepted, selected** | the strongest cluster (4 statements, 4 sources, medium confidence: pilots stall before daily use) meets a concrete, original incident from our own work; leads to the Embedded AI Partner offer (test inside the real workflow) |
| 3 | 3.78 | "Our generator failed its own check twice, and we fixed the prompt." | deferred | carries the only quoted buyer, but our proof does not answer "which tools are useful" |
| 4 | 3.69 | "We wrote the rollback before we touched the database." | rejected | near-duplicate proof of #1 and #5; generic "document your process" advice |
| 5 | 3.58 | "Before AI touches a live table, we check row counts first." | rejected | overclaims: no AI touched the table |

Three of five opportunities leaned on the same database-change evidence. As in the first experiment, a narrow own-evidence
pool produces near-duplicates; the strategist does not penalise reuse of one proof.

## Source-to-script trace (locked staging v1; local v1 has the same words in four scenes)

| Line | Claim | Source |
|---|---|---|
| Hook | "Every test passed. Real data still broke it." | e1, own work (commit a541042) |
| s1 + s2 | first real run silently dropped 12 of 21 lines, including the strongest customer objections | e1 (`docs/content-intelligence-experiment-2026-11.md`) |
| s3 | every automated test had passed; only the real work showed it | e1 |
| s4 | fixed the same day | e1 (fix + test in a541042) |
| s5 | SAS and IDC found nearly 70% of small and midsized firms are still early in AI | e2, SAS/IDC press release 2026-05-14 ("experimental or opportunistic stages"; "early" is our plain-English wording) |
| s6 | a demo cannot show this; running it inside the real work can | our positioning, not a sourced claim |
| CTA | "Where did your last AI test break? Tell me in the comments." | none needed |

Editorial changes made before locking: narration cut from about 39 s to about 36 s; "stuck in experiments" replaced by
the study's own meaning; the closing line tied to how we work instead of generic advice. The AI draft was refused once
by the number check (it used a number outside our own evidence); the second draft passed.

## The video

`every-test-passed.mp4`: SaaS Screen Demo, 1080x1920, 30 fps, 39.4 s, 22.2 MB, H.264 + AAC, -14.7 LUFS integrated,
sha256 `524eccb2...49d3`. Five real screens, captured from the local mirror (no test model, no synthetic contact): our
evidence card, the "12 of 21" text, today's import run (11 of 11 statements kept), the SAS/IDC statement in its cluster,
and the script's linked sources. Waiting in the local Approval Desk (expires 2026-11-16 14:13Z); not approved, not
published.

Quality: the message is clear and every claim is traceable; the stat card and callouts land on the right element.
Weak points: the desktop screens are small on a phone even with the camera push; subtitles sit close to the bottom of
the screenshot in the SAS scene; 39.4 s overall for a 35 s target (the end card adds about 3 s); the narrator is the
offline system voice.

## What failed or needs improvement

Fixed on this branch:

1. **Every "s" was deleted from stat labels in no-AI drafts.** `scriptFromEvidence` collapsed whitespace with
   `/s+/g` instead of `/\s+/g`, so the label read "The fir t time our re earch importer ran" on screen. Caught by frame
   review of the first render; fixed with a test that fails without it.

Not fixed (product findings):

2. Hosted rendering depends on a worker on this machine; nothing tells the owner how to start it from the Preview.
3. SaaS Demo screens can only be added by file upload; an agent driving the in-app browser cannot do it.
4. The period field silently refuses values over 365 (browser validation, no message), and market rows older than the
   period are skipped while questions of any age are kept: inconsistent and only visible as "4 skipped".
5. A planned opportunity can only open its first script; a second draft needs a fresh opportunity.
6. The no-AI draft makes four scenes and the AI draft six, so the same wording cannot be carried over one to one.
7. The strategist reuses one evidence item across opportunities (3 of 5 here) and stated a problem the sources do not
   say ("pilots stall when real data arrives"); the owner can edit hook, angle and style, not the stated problem.
8. The script evidence panel still joins source URLs without a separator.
9. No individual buyer voices were available without private notes or blocked forums. The next pilot needs either
   authorised, anonymised conversation notes or an Apify token with a bound workspace.

## Final creative pass (local script v4 `1209d2e9f3`, render `2eee3890...4680`)

Final script:

| Scene | Spoken | On screen | Screen (close-up, real data) |
|---|---|---|---|
| Hook | Every test passed. Real data still broke it. | Every test passed. Real data still broke it. | our evidence card, title ringed |
| 1 (stat 12) | In our own testing, our tool's first real run silently dropped 12 of 21 lines. | 12 of 21 lines dropped | the card's text |
| 2 | Every automated test had passed. Only real data showed it. | Every test had passed | the card's text |
| 3 | We fixed it the same day. Today's run kept all 11. | Fixed the same day | today's import run, Questions = 11 ringed |
| 4 | This year, a SAS and IDC survey found nearly 70 percent of smaller firms are still early with AI. | SAS/IDC: nearly 70% still early | the SAS/IDC statement with its source line |
| CTA | Test AI on your real work, not a demo. Where did yours break? | Where did yours break? | end card |

Changes from the first render and why:

- 39.4 s to 34.1 s (narration about 30 s): the "including the strongest objections" beat and the separate "a demo can't
  show you this" scene were folded into the CTA.
- "In our own testing" added: the importer story is our own tool, not a client incident.
- Close-up crops (3x, sized to the viewport, each focused element at most half the frame) instead of whole pages. The
  renderer zooms 1.75x on the focus, so a wider element clipped its first letters; half-width keeps it whole.
- Callout pills removed: they sat on top of the very text they pointed at.
- Headlines kept to two lines. A three-line headline pushes the screen below the fixed subtitle line (1330 px), which
  is what put subtitles over the screenshot before; with two lines the screen ends above it in every frame.
- Survey attribution moved into the headline ("SAS/IDC: ...") and the source line stays visible on screen. The spoken
  year was removed: the voice reads "2026" as three words and the subtitles showed "2026 2026 2026".

Review: every frame sampled at 1.5 s plus the survey scene at 0.5 s; full decode clean; -14.6 LUFS integrated, -4.4 dBFS
peak, no gap in the narration, 0.8 s quiet end card. Audio was checked by measurement and by subtitle-to-voice timing,
not by ear.

Remaining weaknesses: the offline system voice is flat; scenes 1 and 2 show the same card twice; the stat card covers the
lower part of the screen (not the ringed text); the cursor rests on the source line in the survey scene; "still early"
is our plain wording for "experimental or opportunistic stages". Renderer fix worth making later (not done here): place
subtitles below the screen whenever a headline runs to three lines.

A temporary Vercel share link was created for the staging branch alias so the in-app browser could pass deployment
protection (expires 2026-11-16 12:23 local time). The app's own sign-in still applied.
