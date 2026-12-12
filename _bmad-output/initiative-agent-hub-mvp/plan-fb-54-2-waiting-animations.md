---
title: 'FB-54 part 2: waiting-on-background animations per task kind (rounds 6 and 7)'
type: feature
ticket: ''
created: '2026-12-12'
status: planned
baseline_revision: 'aaa8547'
route: full
route_source: orchestrator
risk: medium
review: quick
review_source: pinned
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/AGENTS.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-54-background-wait.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-6.html'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-7.html'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** FB-54 part 1 (merged) shows a main slime that waits on background work with a stand-in. The stand-in is the `wait` row: the `sub-silent` hourglass at main size. On 2026-12-12 the user approved six takes over two art rounds and chose a mapping per task kind. Every take has its prop, and every take carries the small hourglass baked into its frames.

**User decisions (2026-12-12):**

| Newest background task's kind (`Session.backgroundTasks`, largest `since`) | Animation pool (one drawn at random from the slime's seeded generator on each entry) |
|---|---|
| `shell`, or any unknown kind | Round 6 take 2 «Вудка», round 7 take 1 «Годинник», round 6 take 3 «Паросток», round 6 take 6 «Равлик-кур'єр» |
| `monitor` | Round 7 take 4 «Підзорна труба» |
| `wakeup` | Round 7 take 5 «Будильник» |

**Structure of the takes:**
- **Single loops:** «Вудка», «Паросток» and «Равлик-кур'єр» are each one loop.
- **«Годинник»:** two sub-animations, «нервове очікування» (40 frames at 8 fps, played 1–2 times) and «погляд на годинник» (24 frames at 8 fps). They alternate at random through the seeded generator, so the slime looks restless.
- **«Підзорна труба»:**
  - entry «дістає» (8 frames at 8 fps)
  - «роззирається» loop (24 frames at 6 fps)
  - «дивиться на користувача» (20 frames at 6 fps), inserted at random between look-around loops; it starts and ends on the look-around pose
  - exit «ховає» (8 frames at 8 fps)
- **«Будильник»:** entry «ставить» (12 frames at 8 fps), waiting loop (24 frames at 4 fps), exit «забирає» (12 frames at 8 fps).

All part boundaries are seamless in the pages. Port the art pages' frame code verbatim. The pages are the source of truth for frame counts and fps.

**Approach:** Replace the single `wait` stand-in row with per-take rows in the main atlases, plain and `sel`. Use row ids like `wait-fish.1`, `wait-watch-idle.1`, `wait-watch-look.1`, `wait-sprout.1`, `wait-snail.1`, `wait-spy-in.1`, `wait-spy.1`, `wait-spy-user.1`, `wait-spy-out.1`, `wait-alarm-in.1`, `wait-alarm.1`, `wait-alarm-out.1`, or the repo's equivalent naming. Port the frame code from `slime-animations-6.html`/`-7.html` into `packages/web/src/meadow/art/` like the walk and gesture rows, and golden-check it against the pages' own frame functions (`meadow:golden`).

The status map stays keyed on contract fields (AD-86). It resolves `idle` + `waiting_background` to a wait animation chosen by the newest task's kind, and an unknown kind falls to the shell pool. Sub-animation sequencing (watch idle/look, spyglass look-around/look-at-user) and entry/exit parts are presentation in the meadow model, done the same way the idle variants turn (`idleTurnAt`, `pickVariant`, seeded per slime). They never touch smoothing's `since` (AD-87).

## Boundaries & Constraints

**Always:**
- **Entry part.** It plays once when the slime enters the wait status (after smoothing has decided to show it), then the loop starts. A first snapshot or a resync shows the loop at once, with no entry part (same rule as `appear`).
- **Exit part.** It plays once when the raw status leaves the wait status for a non-urgent status (`working`, `idle`), and only then does the next status show. Its play counts as part of the hold. For an urgent status (`call`, `end`, per AD-87), or a slime removed from the roster, skip it and switch at once.
- **Kind change.** If the newest task's kind changes while waiting, treat it like a status change: the old take's exit (if any), then the new take's entry.
- **Takes without entry/exit parts** switch the way statuses switch today.
- **Sub-animation sequencing.** Make it deterministic from the slime's seeded generator and the frame clock, so a test can assert it. Watch: 1–2 nervous loops, then one glance, repeating. Spyglass: 1–3 look-around loops, then one look-at-user, repeating. Choose the counts per cycle from the seed.
- **AD-86 table and docs.** Update the meadow arch doc's AD-86 table, its variants paragraph and the status-map every-enum test. The `wait` stand-in row is removed.
- **Lookalike rules.** The unseen dot (FB-26) and the hover/selection overlays treat every wait row like `idle`.
- **Snail translucency.** The snail's alpha fade must bake correctly. Check how `translucency.test.ts` and the atlas bake treat semi-transparent pixels, and keep the page's look.
- **Atlas memory.** Report the atlas size change: frames per atlas and bytes per (colour, shape) atlas before and after, using the same measure the E05 docs use. If the main atlas grows by more than about 50%, bake the wait rows lazily (an extra atlas per colour/shape that is baked only when a slime first needs a wait row, like the `sel` atlas is baked on demand). Record the choice in `docs/decisions.md`.
- **Docs.** Add a `docs/decisions.md` entry ("FB-54 part 2: waiting animations per task kind"). Update the FB-54 backlog section with the picks (rounds 6 and 7, the mapping table above) and a status line "Animations built 2026-12-12; awaiting the user's look".

**Never:**
- Changing the core, the contract or the wire. `backgroundTasks` and `waiting_background` already exist.
- New art beyond the pages: port only, and do not "improve" the frames.
- Touching other folders under `~/Projects/`.

</intent-contract>

## Acceptance criteria

1. The status map gives:
   - `idle` + `waiting_background` with tasks `[shell]` → a shell-pool take.
   - `[monitor]` → the spyglass.
   - `[wakeup]` → the alarm clock.
   - `[shell (older), wakeup (newer)]` → the alarm clock.
   - An unknown kind, or `waiting_background` with an empty or absent list → the shell pool.

   The every-enum test passes.
2. The golden run checks every new row against the art pages' own frame code, and the existing rows' digests are unchanged.
3. Model tests:
   - Entry, then loop, then exit for the spyglass and the alarm clock.
   - The exit is skipped on `call`, on `end` and on removal.
   - No entry part on a first snapshot or resync.
   - Watch and spyglass sub-sequences are deterministic for a given seed and contain both sub-animations within a bounded number of cycles.
   - A kind change plays exit then entry.
4. Build, typecheck, `npx biome check .`, `npm test`, `npm run meadow:golden -- --check` and `csp:scan` (if part of build) are green. No real-`claude` e2e is needed (web-only change), unless `npm run e2e:changed` maps these paths to something, in which case run it once.
5. A short GIF or PNG contact sheet of the six takes as baked by the production atlas code, under `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/gif/`, for the user's look. Use the existing showcase/bench tooling if there is one.

## Notes for the implementer

- See how `walk-frames.ts`, `gesture-frames.ts` and `appear-frames.ts` port page code and how `scripts/meadow-golden.ts` compares rows to the pages (FB-54 part 1 added `FrameSpec.pageKit` and an `sr` field for the main-size hourglass). The round 6/7 pages reuse the round-5 kit verbatim, on cell 56×66, cx 26, gy 53, R 9.
- Look at `model/scene.ts`, `model/anim.ts`, `model/variant.ts`, `model/smoothing.ts` and `engine.ts` (`idleTurnMs`, `frameSince`) for where entry/exit and sub-sequencing fit. Keep the renderer ignorant of roster data.
- Work in the worktree you are given. Commit on its branch with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Do not merge, push or touch `master`.
