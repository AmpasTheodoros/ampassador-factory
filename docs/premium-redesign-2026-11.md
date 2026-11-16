# AAF Command Center: premium design pass (2026-11-16)

Branch `premium-redesign` (from `ui-redesign`). A design overhaul of the real app, not a rewrite: same routes, actions,
approvals, permissions, data, API contracts and test selectors. Not pushed, not deployed, nothing approved or published.

## Brand

Tokens were read from the live ampassador.com stylesheet on 2026-11-15, not guessed: ink `#101820`, ink-2 `#1a2530`,
off-white `#f7f7f2`, lime `#dff76a`, blue `#355beb`, glacier `#dceef6`, greys `#4f5a64` / `#6f7a84` / `#a7b3bd`, rule
`#cfd6da`; type Geist and Geist Mono (self-hosted by `next/font`, allowed by the CSP's `font-src 'self'`).

## Decisions

- **Ink is the foundation.** The sidebar is dark in both schemes; one dark "ink" surface per page carries the single most
  important thing (Overview's critical action, Production's and Approvals' video stage).
- **Lime is a signal, used sparingly:** the current page and studio step, the approvals count, selected rows, the pipeline stage
  that needs attention, and the one primary action on a dark surface. Lime text fails contrast on light backgrounds, so on
  light surfaces the primary action is ink and lime appears only as a fill behind ink text or as a tint.
- **Type carries the hierarchy:** large tight headings (`.display`), mono uppercase eyebrows as on the brand site, tabular
  numbers; fewer boxes, hairline row lists instead of nested cards.
- **Overview** is a command centre: the critical decision with the actual video's first frames, five at-a-glance counts, a
  content pipeline (Research to Scheduled, every number counted from records), a decision queue with thumbnails, publishing,
  monthly AI spend, the watch list and what the brief cannot see.
- **Production and Approvals** are review desks: a dark stage with the video, an inspector (approval state first, then file
  facts, pre-publish review), the storyboard as a scene grid, render versions; the approval decision sits beside the exact
  file and its hash.
- **Styles** is a gallery: large previews drawn from each style's real parameters, palette swatches and comparable spec chips.
- **Calendar** shows a real two-week grid in the workspace zone; **Publishing** shows the five steps from provider to
  published, each counted from records; **Analytics** and **Repurpose** say honestly what they will hold and what they wait for.
- **Inbox** reads like a mail client; Operations and Analytics use the shared stat tile.

## Fixes found on the way

- Every page view prefetched all 17 sidebar and studio links; on these dynamic pages each prefetch is a full server render
  that counts against the 240 requests/minute per-user limit, so fast navigation could hit "Too many requests". Navigation
  and the Overview's links no longer prefetch.
- A grey (`--faint`) at 4.46:1 on the tinted panel; darkened to pass WCAG AA.
- Badges could shrink inside narrow flex rows (the layout-safety rule lets flex children shrink), so a card's "approved"
  pill spilled its text past its background; badges and chips now keep their size. Found in the pilot video's capture.

## Verification (2026-11-16, this worktree)

`pnpm lint` clean; `pnpm typecheck` 10/10; command-center unit tests 56/56; axe-core (WCAG 2.1 A/AA) on 17 pages with real
data: 0 violations in light and dark; no horizontal scroll at 1440, 820 and 390 px. Browser suite (23 tests): the full run
passed everything except two. One was a real regression (the Publishing step hint said "canonical", which made a test's text
match ambiguous; reworded). The other was the acceptance flow's injection test hitting the per-user rate limit after the
accessibility spec's page loads. After the fix, a rerun of accessibility, the acceptance flow, network and publishing passed
17/17; research, settings, studio and the cinematic render had passed in the full run.
