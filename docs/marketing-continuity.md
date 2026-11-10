# Marketing continuity: two posts a week (R2.2)

Small on purpose. No new content system and no automated publishing: the Company OS only holds the reviewed text, and you publish or schedule it yourself.

## The loop

| Step | Where | Who |
| --- | --- | --- |
| 1. Work or evidence | Commits, prototypes, test runs, screen recordings of the real app | You |
| 2. Content idea | `pnpm personal-ai content_idea evidence.json` (your Claude plan), or write it yourself | You start it |
| 3. Human editing | Before import, in the printed draft; after import, in Approvals ("Edit the text" saves a new proposal and rejects the old one, so approval always covers exactly the final text). Claims the evidence does not prove are listed under `claimsToVerify` | You |
| 4. Approval | Settings → Import → Approvals. "Approve for copying" releases the text and creates a task. Nothing is published | You |
| 5. Scheduling or manual publication | Buffer (Instagram, X, TikTok) or LinkedIn by hand | You |
| 6. Observed response | Metricool (brand `theodorosampas`, Europe/Athens) or NetworkRadar's post analytics. A post with no reading is unmeasured, not a failure | You, a week later |

The import rejects a draft whose quoted evidence is not in what you supplied, or that contains links or email addresses. It cannot catch an overstatement that paraphrases your evidence, so step 3 stays essential.

## Channels as they are today

- **Buffer:** Instagram, X, TikTok are connected (your account; this checkout cannot read Buffer). **LinkedIn is not**, so LinkedIn posts are published by hand.
- **NetworkRadar social:** LinkedIn, Instagram and Facebook authenticated as of 2026-10-19. X is disabled there and NetworkRadar notes that calls to X are billed.
- **Metricool:** brand `theodorosampas`, described as "Embedded AI Partner for lean teams", with Instagram, Facebook, Threads, TikTok and YouTube on file.
- Nothing in this repository publishes to any of them.

## Rules for every post

- Built from real work, prototypes, workflow discoveries, observed constraints, verified results, tradeoffs and human controls.
- No invented clients, outcomes, revenue, time savings or deployment results. The Company OS is your own system, running in staging: say so.
- Video only from actual screen recordings of the real app. If there is no recording, it is a text post.
- Not a repeat of: the two ideas already saved in Buffer ("AI with human approval", "A CRM flag is not ground truth"), or the NetworkRadar backlog (the verb test, six surfaces for one refund, escalation, override rates, reconstruction, the research loop's budget gate, API deprecation).

## Transition from the mobile UX reviews

The recent public posts were mobile UX redesigns and reviews (Kefalonia Taxi, Creativo & More, Pena Magic, Crisko). Keep the reviewer's habit and move the subject: from "what does a customer need to see before tapping Book" to "what does an operator need to see before tapping Approve". One bridge post makes that link explicitly; after that the subject is the Embedded AI Partner work.

## Next three weeks

Week 1 publishes the two Buffer ideas as already saved. Weeks 2 and 3 are new, each from something that happened in this repository.

| Week | Post | Channel and format | Evidence | Visual | To verify before publishing |
| --- | --- | --- | --- | --- | --- |
| 1 | "AI with human approval" (saved in Buffer) | as saved | as saved | as saved | as saved |
| 1 | "A CRM flag is not ground truth" (saved in Buffer) | as saved | as saved | as saved | as saved |
| 2 | **The Approve button is a design problem.** Bridge from the UX reviews: the approval screen shows the exact text, the facts it relies on, the model, the cost and what the model was unsure about, and "Approve" only releases the text for copying | Instagram + TikTok via Buffer, `video_caption` | The Approvals page in the protected Preview; commit 67c1da9 | A real screen recording of the Preview Approvals page. If none is recorded, publish as text on LinkedIn instead | Do not show real names or relationship data in the recording |
| 2 | **The first deploy went to Production by mistake, and failed on purpose.** An API call without a target became the project's first, Production, deployment. The build stopped at the environment check because Production has no credentials, and nothing was served | LinkedIn (manual), text | Session record of 2026-11-09; deployment `dpl_BxiAZi797…` failed at `check:env` | None | That no data or credentials were involved: true, Production had no variables |
| 3 | **One runtime, no silent fallback.** Cloud API, a local model and a personal CLI each label every result with where it ran and who paid; if the chosen one fails, the request fails | LinkedIn (manual), text | This milestone; `docs/ai-runtimes.md` | None | Do not imply a local model was run: none was (not installed) |
| 3 | **A health check that failed for the right reason.** `/api/ready` returned 503 on the hosted database because its probe needed a permission the app deliberately does not have; the fix was a probe that uses only what the app is allowed to | X via Buffer, text | Commit 8f7bbca | None | Keep it to the mechanism; no claim about uptime |

The draft already produced by the personal CLI smoke run (about grounded follow-ups, in `personal-ai-results/`) is a candidate for week 4 after you edit it; it overlaps with the Buffer approval idea, so publish it only if that one did not cover citing sources.

## Each week

1. Pick two rows. Write the evidence file from what actually happened.
2. Run `pnpm personal-ai content_idea <file>`, import the file, edit the text in Approvals until it is right, then approve for copying.
3. Schedule in Buffer or post on LinkedIn yourself. Mark the task done.
4. A week later, read the response in Metricool (or NetworkRadar's post analytics) and note it on the task before marking it done. No reading means unmeasured, not failed.
