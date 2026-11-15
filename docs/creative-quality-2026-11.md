# Creative quality layer: Visual Composer, creative director, Voice Studio (2026-11-15)

Branch `creative-quality` (from `content-intelligence` at `aace99b`). Not pushed, not deployed. Nothing approved,
scheduled or published.

## What was built

| Part | What exists now | Where |
|---|---|---|
| A. Visual Composer | A storyboard of typed, editable scenes rendered by deterministic code: kinetic typography, animated rows (data), animated statistic, real screenshot with cinematic framing (tilt-in, slow push, focus ring, spotlight), before/after, process diagram, end card. One AAF video design system (ink background, warm paper type, amber signal, kept-green, lost-red; Segoe UI + Bahnschrift numerals; fixed content, caption and platform-UI zones). Every scene has layout, motion, transition, timing weight, accent, captions on/off, media (screen, crop, focus), evidence ids, and a visible disclosure label. Reuses the SaaS Demo page server, Chrome frame loop, per-beat narration, ducked pad, loudness, encode and probe/decode checks (no new engine) | `packages/factory/src/composer/{model,page,gates}.ts`, `render/composer.ts` |
| B. Creative director | After a script is locked, Claude (budgeted router) proposes the storyboard: concept, type, motion, camera, message, evidence and weight per scene. Its output is schema-validated; presentation issues are repaired deterministically (headlines fitted, a legible crop, labels on reconstructions, "real" removed from anything that is not a screenshot); integrity failures (numbers not in evidence, missing lines) discard it. The person edits scene by scene or as JSON and approves; the final render needs approval | `composer/director.ts`, `composer/workflows.ts`, Production page "Storyboard" |
| C. Voice Studio | Real ElevenLabs adapter (SimplyClone `gen-vo.mjs` pattern): voice listing, model choice (multilingual v2 covers English and Greek), speed, stability, style, pronunciation substitutions (subtitles keep the written word), one-line paid preview with the exact character count on the button, cost estimate (cached lines are free), an approved character budget consumed by the next render, takes cached by content hash, usage log, consent reference required for a cloned voice. Word timing from the with-timestamps alignment. Windows TTS is never used in place of ElevenLabs; other renderers refuse it explicitly | `render/elevenlabs.ts`, Production page "Voice Studio", `/api/factory/voice-preview` |
| D. Product UI | Audit below; focused refresh of Research and Script Studio, scoped under `.studio` so other pages are unchanged; all labels, names and selectors kept | `app/globals.css`, research and scripts pages |
| E. Quality gates | Before render: headline fit (no clipped headlines), caption band and safe zones, screenshot legibility at phone size (minimum 26 px body text on a 1080 frame), disclosure on reconstructions, "real" only on screenshots, every number on screen present in the evidence, cited evidence exists, every narration line covered, scene diversity. After render: H.264/AAC 1080x1920, duration, full decode (existing checks), plus the human review recorded below | `composer/gates.ts`, `render/composer.ts` |
| F. Pilot rebuilt | See below | |

Not built in this sprint (said plainly): a Cinematic 3D scene type inside the composer (the Cinematic 3D template stays
separate); UI reconstructions/product illustrations as a scene type (only real screenshots and schematic data are
drawn); user-recorded narration upload; a Greek render (the model supports it; not run); per-scene still previews in
the editor before rendering (the render's frames are reviewed instead).

## Product UI audit (real pages, local instance)

1. Evidence text was cut mid-word with no way to read the rest ("It was fixed and co"). Now shown in full.
2. The research configuration was one dense run-on paragraph. Now a labelled fact grid.
3. Section titles were small, muted uppercase labels; long pages read as one undifferentiated column. Now ink-coloured
   with an accent marker, roomier cards, softer elevation.
4. Script Studio scenes were identical heavy forms with the scene type hidden in muted text. Now each line shows its
   word count and estimated seconds; hook and CTA are visually distinct.
5. On a phone, controls were small; fields and buttons now have 44 px minimum height under `.studio`. Navigation still
   wraps to three rows (shared layout, not changed in this focused pass).

## The rebuilt pilot

Script (locked v1, assembled from the verified evidence, then edited; 375 characters):

| Line | Spoken | Scene | Evidence |
|---|---|---|---|
| hook | Every test passed. Real data still broke it. | kinetic type, three lines, "passed" and "broke" emphasised | - |
| s1 | In our own testing, we fed our research tool 21 real questions and objections. | 21 rows stream in, counter to 21 | e1 |
| s2 | It silently dropped 12 of them. No error. No warning. | exactly 12 rows flash red and collapse; counter 9 / 21 | e1 |
| s3 | Every automated test had passed. Only real data exposed the gap. | real screenshot close-up of our evidence card, paragraph ringed, labelled "Real screen" | e1 |
| s4 | We fixed it the same day. The same 21 lines went back in. All 21 were kept. | the 12 rows return green; counter 21 / 21 | e1 |
| cta | Test AI on your real work, not a demo. Where did yours break? | end card, question as a button | - |

e1: "In our own testing, the first real run of our research importer received 21 hand-picked questions and objections. It
silently dropped 12 of them and kept only 9. Every automated test had passed before that run. After the same-day fix,
the same 21 lines were imported again and all 21 were kept." Source: commit a541042 and
`docs/content-intelligence-experiment-2026-11.md` (21 questions stored after the fix). The rows are drawn, not real
content: labelled "Illustration of real counts"; which rows vanish is illustrative, the counts are real. No survey
statistics (removed as a distraction).

Voice: ElevenLabs premade "Eric" (stock, not a clone), `eleven_multilingual_v2`, stability 0.45, style 0.25, speed 1.0.
One 44-character preview of the hook first, then the remaining 331 characters: 375 characters in total of the plan's
10,000 (pay-as-you-go; the price per character was not checked). Every later render reused the cache: 0 characters.

Final file (in-app render, identical bytes to the reviewed library render): 25.8 s, 1080x1920, 30 fps, H.264 + AAC
48 kHz stereo, 5.5 MB, sha256 `328d56bfcfd834f84c016f67fa39c7fb63c66b32cf5bc63a6720541a8cc19ec7`. Full decode clean;
video 25.80 s / audio 25.70 s; -15.1 LUFS integrated, -4.5 dBFS peak; word timing measured (alignment), subtitles
checked against the narration in every sampled frame. Approval requested in the local Approval Desk (expires
2026-11-16 17:41 UTC). Not approved, not published.

The Claude creative director, run on the same script, proposed a structurally similar plan (kinetic hook, a 21
counter, 12 rows lost, before/after 9 -> 21, end card), which supports the approach. Human review found what the gates
could not: it captioned a real screenshot "The fixed importer" although the screen shows our evidence card (the model
cannot see images), labelled a statistic "real", and cited no evidence. The final uses the reviewed storyboard. Two
earlier director runs failed: one discarded by the gates (then too strict; now repaired instead), one because the
model wrote sentences where evidence ids belong (now normalised).

### Before / after (human review; no virality or retention prediction)

| Criterion | Previous 34.1 s (SaaS Demo, Windows voice) | New 25.8 s (Visual Composer, ElevenLabs) |
|---|---|---|
| Hook clarity | 3: right words, but over a dense dashboard | 4: two-beat kinetic type, the contrast lands on "broke" |
| Storytelling | 2: the same card shown three times; a survey statistic detours | 4: 21 in, 12 vanish, the proof, all 21 back, the lesson |
| Voice naturalness | 1: Windows System.Speech (owner's verdict) | not rated by me: I can check timing and level, not listen. Yours to judge |
| Phone readability | 2: crops helped, still small UI text | 4: large type everywhere; the one screenshot shows about 37 px body text |
| Visual polish | 2: app pages in a frame | 4: one coherent design system, motion with intent; the screenshot is still a light UI card on a dark stage |
| Factual accuracy | 4: accurate, survey wording paraphrased | 5: every number traced to e1; reconstructions labelled; "our own testing" stated |
| Overall publishability | 2 | 4, subject to your listening check of the voice |

Creative critique of the new version: the story is now carried by pictures that do work (the rows make "12 of 21"
visible instead of saying it); it is short and has one idea. Weaker: the rows are abstract skeleton lines (honest, but
less concrete than real text would be); the screenshot scene is the one moment that still looks like a back-office
tool; the end card is plain; the soft pad is generic; there is no brand mark. A real, consented recording of your own
voice would beat any stock voice for a founder audience.

## What failed or needs improvement

- The creative director cannot see screenshots, so it can mis-caption them; human approval stays essential.
- A shell-written edit dropped a regex escape twice (`/s+/` instead of `/\s+/`), deleting every "s" from fitted text;
  caught in review, fixed, and now covered by a test. Lesson recorded: write source with the editor, not shell strings.
- The jobs suite failed once under full-suite load in the composer render test, then passed three times in a row; not
  diagnosed (possibly contention with the GPU render test).
- Production page lists ElevenLabs voices on each load (a free API call); cache it if the page gets slow.

## Credentials and costs still open

- `ELEVENLABS_API_KEY` is not in AAF's own configuration: this run used the key from SimplyClone's `.env.local` with
  your permission, passed to the local server's environment only. For staging, it must be set on the render worker
  (and the app, for previews) by you.
- Your cloned voice (SimplyClone marks `20zUt…` as your authorised voice) needs a consent reference before AAF will use
  it; not used here.
- The staging render worker is still offline and needs your `aaf_app` credentials; nothing in this sprint changed that.
- ElevenLabs price per character on your pay-as-you-go plan: not checked.
