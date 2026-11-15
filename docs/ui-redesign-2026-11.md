# AAF Company OS UI/UX redesign (2026-11-15)

Branch `ui-redesign` (from `creative-quality`). Real product redesign, not a video mockup: same routes, actions,
approvals, permissions, data and test selectors. Not pushed, not deployed, nothing published.

## Audit: the 10 biggest problems (real pages, real local data)

1. **Inline styles were silently ignored in production.** The Content-Security-Policy (`src/proxy.ts`) has no
   `'unsafe-inline'` for styles outside development, so every `style={{...}}` was dropped: the Style Library previews
   rendered as blank or squeezed boxes, and videos in Production, Approvals and Publishing ignored their size (the
   Production player filled the column as a huge black box). Invisible in development, where inline styles are allowed.
2. **The shell had no hierarchy:** a plain text list of ten links, no brand, no current-page marker, a top bar with only
   an email; on phones the navigation wrapped into three rows before any content.
3. **Weak typography:** small page titles, every section title a muted uppercase label, body text and labels at similar
   weight, so long pages read as one column.
4. **The Research page scrolled sideways on phones** (602 px in a 390 px viewport): a long unbreakable CSV header in a
   grid column, and a wide runs table.
5. **Evidence and opportunities were hard to read:** evidence text was cut mid-word; opportunities were walls of equal
   small text with the hook hidden among eight fields; repeated generations stacked duplicate proposals in one week.
6. **Status indicators were indistinct:** outline pills in one style for success, warning, draft and failure.
7. **Studio steps were plain text tabs** with no current step.
8. **Weak lists and selection:** queues and lists (Approvals, Scripts, Videos) had no clear selected or hover state; the
   Approval Desk's detail area was an empty grey sentence.
9. **Empty states were bare dashed boxes;** the dashboard had no overview numbers and repeated critical items as huge
   headlines.
10. **Contrast and semantics:** the faint grey failed WCAG AA (2.99:1); a `<dl>` in Production held a bare link; the
    stat value of no-AI drafts read "21 h" from "21 hand-picked" (a parser bug that also reached videos).

## Design system (small, consistent)

- Tokens in `app/globals.css` (light and dark): neutral scale (`--bg`, `--panel`, `--panel-2`, `--ink`, `--ink-2`,
  `--muted`, `--faint`, `--line`, `--line-strong`), one evergreen accent, four status colours with soft backgrounds,
  two radii, two shadows, focus ring. Original token names kept so every page inherits the change.
- Type: Segoe UI Variable / system stack at 15 px, tabular numbers for data, one eyebrow style for labels.
- Components (`components/ui.tsx`, same names and props): Card with title, optional sub-line and actions; soft-filled
  Badge and StatusBadge with a dot; PageTitle with actions; Empty with an icon; new Stat tile; CSP-safe Meter (SVG
  attributes) and an aspect-ratio class helper.
- Controls: buttons (primary, secondary, ghost, danger, disabled), fields with hover/focus ring, 44 px touch targets on
  phones, tables with a header band and row hover, reduced-motion respected, one restrained entrance animation.
- Shell (`components/nav.tsx`, `(app)/layout.tsx`): brand mark, grouped navigation with icons (Today, Content,
  Relationships, System), the current page marked with `aria-current`, the approvals count as a badge, a sticky
  translucent top bar; on phones a menu that closes on navigation instead of a wrapped list.
- Content Factory: shared header and step tabs with the current step marked.

## Page work

- **Overview:** five live counts from the brief (important, blockers, waiting, open tasks, connectors), the critical
  action emphasised, main column plus side column.
- **Research:** labelled configuration grid; evidence in full; question clusters with the cluster as headline, the
  real count and a share bar, statements as quotes with sources; opportunities with rank, the hook as the headline, a
  score bar, counts of own work / customer voices / market posts, the angle as a quote, uncertainty in amber; only the
  newest generation of the week is listed (older open proposals counted, not deleted); phone overflow fixed.
- **Script Studio:** per-line word count and seconds, hook and CTA distinct, evidence as readable cards with each
  source URL as its own link (fixes URLs glued together), claims to check in an amber panel.
- **Production:** correct player size, download as a button, valid definition list, Voice Studio also for SaaS Demo.
- **Style Library:** previews redrawn as SVG from each style's real colours (CSP-safe), status with dots.
- **Approval Desk:** queue with clear selection and hover, a real empty-detail state with the count awaiting.
- **Publishing / Calendar:** inherit the system (cards, empty states, CSP-safe video sizes).

## Fixed usability problems found during the redesign

CSP-dropped inline styles (8 places, plus a guard test), phone overflow, phone menu staying open after navigation,
duplicate opportunity proposals, evidence cut mid-word, glued source URLs, contrast below AA, invalid `<dl>`, "21 h"
stat parsing, SaaS Demo camera cropping a wide focus area (the push-in is now capped so the focus stays whole).

## Verification

Run on 2026-11-15 in this worktree: `pnpm lint` clean; `pnpm typecheck` 10/10 packages; unit suites all green
(three slow files, jobs `cinematic.test`/`factory.test` and app `check-env.test`, timed out while the browser suite
shared the machine and passed when rerun alone: 11/11 and 13/13); Playwright 23 tests green. The first full run
caught one real regression: at 390 px the `Main` navigation landmark sat inside the closed phone menu, so the
acceptance test "mobile layout keeps navigation reachable" could not see it; the phone menu is now itself the `Main`
landmark (the selector is unchanged) and the flow and accessibility specs pass (12/12). Accessibility: axe-core (WCAG 2.1 A/AA) on 8 pages with
real data: 0 violations in light and dark mode; a new browser test (`e2e/a11y.spec.ts`) runs axe on 9 pages in both
schemes, checks that no page scrolls sideways at 390 px, and that the phone menu works.

Before/after screenshots (desktop 1440x900, phone 390x844, 9:16 crop 608x1080) of Overview, Research, Script Studio,
Production, Styles, Approvals, Calendar and Publishing were captured from the running app with real local data; they
are delivered with this branch's summary (scratchpad), not committed, to keep binaries out of the repository.

## Regenerated SaaS Demo

The pilot script ("Every test passed. Real data still broke it."), as a SaaS Screen Demo built from five close-ups of
the redesigned real pages (Research evidence card, question clusters, the evidence sentence about 12 of 21, Script
Studio evidence), narrated by the same stock ElevenLabs voice (cached takes: no new characters). Real screens carry the
claims: each spoken claim is visible in real product text on screen.
