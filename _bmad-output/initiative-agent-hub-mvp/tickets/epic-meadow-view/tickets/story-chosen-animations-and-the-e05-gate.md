---
id: 5
type: story
title: "Chosen animations and the E05 gate"
parent: epic-meadow-view
covers: [R2, R3, R6, R7, R8, R9, R10, R11]
after: [3, 4]
refined: true
hitl: true
risk: medium
---

# Chosen animations and the E05 gate

## Description

The meadow plays the animations the user picked in the four art rounds instead of the stand-ins. Where the user picked several variants for a state, a slime plays one of them at random each time it enters the state. While an agent stays idle, its two idle variants take turns every 2 to 4 minutes (random). A main slime that shows up while the meadow is open arrives from a puddle or from a cloud. Lifting a slime uses one of the three round-2 lift-and-carry variants, picked at random per lift. A failed tool call shows a short, quiet flinch that goes through the normal smoothing. Then the user runs the manual acceptance on the Mac, and that ends the epic.

It delivers: the variant tables for every multi-pick state, with a seeded random choice; idle alternation; the appear animations (round 3); the round-2 lift variants in the gesture rows; the remaining subagent picks; the tool-error flash with the one additive API field it needs (`Session.toolErrorAt`); goldens regenerated against art pages 1 to 5; the epic-gate benchmark; a local showcase page that plays every picked animation; and the manual acceptance checklist. It builds on story 4 (cell 54×62, atlas keys `shape|colour|size[|sel]`, four shapes) and on FB-30 part 2 (the hop and creep walk cycles, one gait per walk). Both must be merged first.

## Requirements

1. **Every pick, every variant** (R3, R9; AD-85, AD-86; FB-14 picks)
   **Given** the user's picks (the plan's variant table: round 1 per state, round 2 lift and silent subagent, round 3 appear, round 4 sleep Z and walk, round 5 tool error)
   **When** the atlases are baked
   **Then** each picked variant has its own row in every atlas kind that can show it, for all four shapes. No stand-in remains: the round-1 lift stand-ins (page 1 `lift` 1 + 2) are gone, and the main `stuck` row is gone (a main slime never shows `stuck`). Rows longer than 8 frames wrap onto further atlas rows.

2. **Random choice on entry** (R3; AD-86)
   **Given** a slime entering a state that has several picked variants (a new shown animation after smoothing, a gesture starting, a subagent appearing or finishing)
   **When** the variant is chosen
   **Then** it comes from the slime's seeded generator (`fnv1a(<slimeId>:<anim>:<n>)`, where `n` counts that slime's entries), so model tests are deterministic. Over 1,000 seeded entries every picked variant shows up, and none takes more than 2/3 of entries for 2 variants (or 1/2 for 3). A gesture keeps one lift variant from grab to landing. A slime keeps its variant while the state lasts (except idle, requirement 3). Smoothing compares animation ids, never variants, so a variant change never adds a flicker.

3. **Idle variants take turns** (R3; decisions.md 2026-12-07 "E05 answers")
   **Given** a main slime that stays `idle`
   **When** its seeded interval (uniform 2–4 min per turn, `fnv1a(<slimeId>:idle-turn:<k>)`) ends
   **Then** it switches to the other picked idle variant without touching smoothing or the hold. Entering idle again picks at random. A walk in progress (FB-30 part 2) plays the walk art, and the idle variant comes back when the walk ends.

4. **A slime arrives** (R2, R3; round 3 picks)
   **Given** a session of an active project that appears while the roster was `live` before and is `live` now (a new session, a project switched back to active, a session coming back from the history window)
   **When** its main slime is created
   **Then** it plays an appear animation once, chosen at random between "Калюжа, повільна" (page 3 puddle take 1) and "Хмарка, швидка з тінню" (page 3 cloud take 3), and then shows its status. A first snapshot or a resync shows slimes as today (300 ms fade-in, no appear). `call` and `end` cut the appear short at once (AD-87). Any other status waits until the appear has played. Until the atlas holding the appear rows is baked, the slime fades in as today.

5. **Lift and carry: the round-2 variants** (R7; AD-91; round 2 pick "all three")
   **Given** a lift gesture
   **When** the slime is grabbed, held and let go gently
   **Then** `lift-in`, `lift` and `land` play from one of "Важке желе", "Легкий і пружний" and "Обережно" (page 2 `lift` variants 1–3), picked at random per gesture, with the pointer (not the art) giving the position and height, as in story 3. Shake and slam stay page 1 variant 1. The gesture model, the shadow rule, the prompt flow and the carry are unchanged.

6. **Subagent picks** (R5; FB-14 picks)
   **Given** subagent slimes
   **When** they appear, work, are flagged stuck, finish or fail
   **Then** they play the picked sets: appear 1, 2; work 1, 3; silent (page 2) 3; stuck 1, 2, 3 (subagent size); done 1, 2, 3; failed 2, 3. A variant that moves relative to the parent ("Вистрілює дугою" in, "Повертається в батька" done) starts or ends at the parent through the orbit model, never by drawing outside its cell. Every subagent stays within `subagentRadius` of its parent in the 10-minute simulation.

7. **A quiet flinch on a tool error** (R3; decisions.md 2026-12-07 "E05 answers", OQ-E05-3)
   **Given** a main-agent `PostToolUseFailure` hook that is not an interrupt (`is_interrupt` not true) for a live session
   **When** the core applies it
   **Then** `Session.toolErrorAt` becomes the hook's time and `session.updated` carries it. The field is additive and optional in API v1, memory only (null after a core restart, absent from an older core), and set by no other hook. Subagent hooks do not set it. `contract:check` reports the change as additive only.
   **Given** a main slime whose `toolErrorAt` moves forward on an observed live roster
   **When** the scene applies it
   **Then** the raw animation becomes `oops` for one play of the tool-error animation (≤1 s) and then the status animation again. `oops` is not urgent: it waits for the hold like any change, the latest change wins, and a flinch that could not show within its own play time is dropped. Once shown, it holds for one play, not for `holdMs`. `call`, `sleep` and `end` are never replaced by it. A `toolErrorAt` already set in a first snapshot or a resync shows nothing, and an idle session with `alert: turn_error` stays `idle`.

8. **Goldens against the art pages** (R9; AD-85)
   **Given** the art pages `slime-animations-1.html` … `slime-animations-5.html` and the shapes page
   **When** `npm run meadow:golden -- --check` runs
   **Then** for every shape × atlas kind × animation × variant × colour × frame, the port's frame equals the page's own drawing of that variant (forced keys and frame windows as in story 3), and the committed goldens match. No frame of any row touches the 54×62 cell's edge.

9. **The epic-gate benchmark** (R11; AD-84, AD-95)
   **Given** `npm run meadow:bench` at 500 sessions + 500 subagents over all four shapes, with appear churn, tool errors, idle turns (compressed interval), random variants and the story 3 hand
   **When** it runs
   **Then** no `securitypolicyviolation` fires, every scene slime is drawn, the AD-95 numbers hold (≥120 fps uncapped, frame p95 ≤8 ms, JS p95 ≤4 ms, every bake slot ≤30 ms), and `csp-scan` passes with the unchanged PixiJS allowlist. The meadow import test still shows only the three commands.

10. **Manual acceptance on the Mac** (Done when; hitl; done checkpoint)
    **Given** the merged build in the user's core and the plan's checklist
    **When** the user runs it on the Mac (showcase first, then the real hub with a sandbox project)
    **Then** every item passes or is recorded as a follow-up the user accepts: the picks look right, selection from both sides with glow, the conversation in the sidebar, pick up, shake, slam an idle sandbox agent that answers, cancel, waking an asleep agent, an inactive project leaving and returning, live settings, shapes per project, the tool-error flinch, idle variants taking turns. The result goes into `docs/decisions.md` and the ticket tree marks stories 1 and 5 and the epic done.

## Boundaries

- Must not change: the status table's mapping (only the variant sets and the appear and `oops` rows), the smoothing rule for every other animation, the gesture and prompt models, the carry, the settings schema and store, `Project.shape`, the CSP and the PixiJS allowlist count, `/m/`, the roster store's reducers (the new field is carried as received).
- Must not include: new art the user has not picked; an animation for a state with no pick; a phone meadow; sound; FB-12's tool bubble; a meadow on/off switch.
- Must not add: a core command, event or error code; a stored column for `toolErrorAt`; a request from the meadow beyond the three commands; any network listener other than the showcase's 127.0.0.1 dev server.

## References

- parent: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/epic-meadow-view.md`, sections Requirements (R2–R11), Done when, Constraints (C1, C3, C4)
- architecture: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md`, sections Status → animation, Smoothing, Motion and subagents, Art baking, Performance and hub load, End-to-end and checks; AD-85, AD-86, AD-87, AD-89, AD-91, AD-95, AD-98
- contract: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/contract.yaml` (to gain `Session.toolErrorAt`)
- design: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html` (round 1), `-2.html` (lift, silent), `-3.html` (appear), `-4.html` (walk, half-size Z, search on the move), `-5.html` (tool error, to be drawn), `slime-shapes-2.html`
- decisions: `docs/decisions.md` 2026-12-07 "E05 answers", 2026-12-09 "Animation picks rounds 3 and 4", "E05 S1a", "E05 S1b", "E05 story 2", "E05 story 3", "E05 story 3 plan approved", "FB-30 part 1"
- backlog: `docs/backlog.md` FB-14 (pick tables), FB-30 (walk)
- plan: `story-chosen-animations-and-the-e05-gate-plan.md`

## Notes

- Decision: 2026-12-09. Refined headless on `epic-session-roster` 6072c56 from the entry, the epic, the arch-epic, every E05 decision and the as-built art code (`art/frames.ts`, `art/sub-frames.ts`, `art/gesture-frames.ts`, `model/scene.ts`, `model/smoothing.ts`, `art/bake.ts`). The entry's `unknown` (which variants) is answered: FB-14 round 1 and round 2, decisions 2026-12-07 and 2026-12-09 rounds 3 and 4.
- Decision: 2026-12-09. The core has no signal for a failed tool call on the wire: `PostToolUseFailure` only closes the open tool (`sessions.ts` H9) and `alert: turn_error` marks only a turn's end. The smallest additive change is a memory-only `Session.toolErrorAt`. It is general session data (any client may read it), so C1 "nothing meadow-only in the core" holds. This is user decision 2 in the plan.
- Decision: 2026-12-09. No tool-error art has been picked yet. The plan has a round-5 art page drawn before the build (user decision 1).
- Builds after story 4 and FB-30 part 2 (branch `fb-30-walk`). If either is not merged when this story starts, the build waits.
- `hitl: true`, `done_checkpoint: true`: the build ends at "awaiting manual acceptance". Only the user's pass of requirement 10 closes the story and the epic.
