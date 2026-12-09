---
title: 'Chosen animations and the E05 gate'
type: feature
ticket: '5'
created: '2026-12-09'
status: ready-for-dev
baseline_revision: '6072c5678b10969af55ba298084ca398007bb8fb'
route: full
route_source: auto
risk: medium
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/tickets/story-chosen-animations-and-the-e05-gate.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/tickets/story-meadow-settings-and-project-shapes-plan.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/contract.yaml'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-2.html'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-3.html'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-4.html'
warnings:
  - 'Planned on 6072c56, before story 4 and FB-30 part 2 are built. The build starts from the tip that holds both and re-reads the code map files; story 4 moves the cell to 54x62 and the atlas keys to shape|colour|size[|sel], FB-30 part 2 adds the walk rows and the gait choice.'
  - 'slime-animations-5.html (tool-error takes) does not exist yet: drawn by the orchestrator and picked by the user before the build (decision 1).'
deferred: []
---

<intent-contract>

## Intent

**Problem:** The meadow still runs on stand-ins. Every state plays one variant (round-1 variant 1, `run` 3, the half-Z sleep), although the user picked two or three for most states and asked for a random choice among them. Idle never alternates. A new slime fades in with `idle` instead of the round-3 puddle or cloud. Lifting uses the round-1 `lift` 1 + 2 stand-ins, not the three round-2 variants. Four subagent states lack their other picks, and a tool error shows nothing. The core does not even expose one: `PostToolUseFailure` only closes the open tool (`providers/claude/sessions.ts` H9). The E05 gate (full benchmark, the user's manual acceptance) has not run.

**Approach:** Turn each animation spec into a list of variants (`VARIANTS[anim]`), bake one atlas row per variant (rows wrap past 8 frames), and choose the variant in the scene from the slime's seeded generator on each entry. Add idle turns, the appear row with its scene rule, and per-gesture lift variants. Add the remaining subagent variants with orbit support for the two that move relative to the parent. Add `Session.toolErrorAt` (memory only, additive) and a non-urgent `oops` raw that holds for one play. Regenerate the goldens against pages 1–5. Run the gate benchmark, add a local showcase page for the user's eyes, and hand over the manual acceptance checklist below.

## Boundaries & Constraints

**Always:**
- AD-85: art comes only from the art pages, through the port, with page-equals-port goldens. A variant is ported verbatim. Golden runs may force keys (`dx`, `dy`, `noShadow`), pick a frame window (`from`, `count`) and drop the parent (`isolate`), as stories 2 and 3 do. They never change the drawing.
- AD-86/AD-87: the status table decides the animation id; the variant is presentation. Smoothing keys on ids only. `call` and `end` stay urgent; `oops` is not.
- Seeded randomness only (`model/prng.ts` `fnv1a`, `mulberry32`); no `Math.random` in `meadow/`.
- C1: `toolErrorAt` is general session data in the contract. The web reads it like any field, and the core sets it from the hook alone.
- AD-96 import guards, AD-97 strings through `t()` (the showcase is a dev page outside the app and has no UI strings in `uk.ts`).

**Never:**
- New art that is not on an art page with the user's pick; editing pages 1–4 (they are the record of what the user picked).
- A new command, event, error code, HTTP path or migration; storing `toolErrorAt`; any change to the gesture, prompt, carry, settings or shape code beyond reading the lift variant.
- Changing the CSP or the PixiJS allowlist count; loading the meadow on `/m/`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Enter a multi-pick state | shown anim becomes `think` | variant = `fnv1a(id:think:n) % 2`, kept until the next entry | extra atlas not ready → variant 1 |
| Same state again | `think` → `write` → `think` | each entry draws a fresh variant (n grows) | — |
| Idle stays idle | 10 min idle | variant switches at seeded 2–4 min turns, `since` of smoothing untouched | walking → walk art, idle variant resumes after |
| New session, live roster | `session.started` on a live meadow | appear (puddle 1 or cloud 3) once, then the smoothed status | `call`/`end` cut it at once |
| First snapshot / resync | 500 sessions | 300 ms fade-in, no appear | — |
| Project made active again | 12 sessions return on a live roster | each plays an appear | — |
| Tool error, working slime | `toolErrorAt` moves forward, shown `run` up 3 s | `oops` at once, one play (≤1 s), then `run` (or the latest raw) | — |
| Tool error inside the hold | shown `think` up 0.5 s | `oops` pending; dropped if its play window ends first or a later raw replaces it | — |
| Tool error while waiting/asleep | raw `call` or `sleep` | no `oops` | — |
| Tool error in a snapshot | `toolErrorAt` set on first load | nothing | — |
| Interrupt | `PostToolUseFailure` with `is_interrupt: true` | `toolErrorAt` unchanged | — |
| Subagent tool error | hook with `agent_id` | `toolErrorAt` unchanged | — |
| Older core | no `toolErrorAt` field | no flinch, everything else works | — |
| Lift | grab | one lift variant for `lift-in`, `lift` and `land` of this gesture | slam keeps page 1 slam |
| Subagent done "Повертається в батька" | `finished`, variant 1 | the orbit walks it into the parent during the play; it leaves after | parent gone → leaves at once (unchanged) |

</intent-contract>

## Variant table (what the build wires)

Page and variant numbers are 1-based as the user picked them. "Built" means the row exists today and stays.

| Anim | Atlas | Variants (source) | Today |
|---|---|---|---|
| `think` | main | p1 v1 Дум-бульбашка (built), p1 v2 Лампочка | v1 only |
| `write` | main | p1 v1 Олівець (built), p1 v2 Друкує | v1 only |
| `search` | main | p1 v1 Лупа (built), p1 v2 Нюшить землю, used for the looks. The hops between looks use the walk hop (FB-30 part 2, page 4 "search on the move") | v1 only |
| `run` | main | p1 v3 Термінал (built) | done |
| `call` | main | p1 v1 (built) | done |
| `idle` | main | p1 v1 Дихає (built), p1 v3 Метелик; take turns every 2–4 min | v1 only |
| `sleep` | main | p1 v1 with the page 4 half-size Z (built), p1 v2 Бульбашка з носа | v1 only |
| `end` | main | p1 v1 Розсипається (built), p1 v2 Пуф, p1 v3 Летить у небо | v1 only |
| `appear` (new) | main | p3 puddle take 1 "Повільна" (24 f, 8 fps), p3 cloud take 3 "Швидка з тінню" (16 f, 10 fps) | 300 ms fade-in |
| `oops` (new) | main | the user's round-5 pick (decision 1) | none |
| `walk` | main | hop, creep (FB-30 part 2; one gait per walk) | FB-30 part 2 |
| `sel` overlay | `…\|sel` | p1 v2 Сяйво з іскрами (built) | done |
| `lift-in`, `lift`, `land` | every kind | p2 `lift` v1 Важке желе, v2 Легкий і пружний, v3 Обережно, cut into grab-and-rise, carry and set-down windows | p1 lift 1 + 2 stand-in |
| `shake`, `slam` | every kind | p1 v1 (built) | done |
| `stuck` | main | dropped (never shown for a main slime) | baked, unused |
| `sub-in` | sub | p1 v1 Виповзає з тіла (built), p1 v2 Вистрілює дугою | v1 only |
| `sub-work` | sub | p1 v1 Кружляє (built), p1 v3 Гусенята | v1 only |
| `sub-silent` | sub | p2 v3 Пісочний годинник (built) | done |
| `stuck` | sub | p1 v1 Завис (built), p1 v2 Глітч (needs the page's glitch helper ported), p1 v3 Тривога | v1 only |
| `sub-done` | sub | p1 v1 Повертається в батька, p1 v2 Зірочки (built), p1 v3 Розчиняється з галочкою | v2 only |
| `sub-err` | sub | p1 v2 Падає хворий (built), p1 v3 Роздувається і бабах | v2 only |

Every stand-in still in place on 6072c56, and what replaces it: the single-variant rows of `think`, `write`, `search`, `idle`, `sleep`, `end`, `sub-in`, `sub-work`, `stuck`, `sub-done` and `sub-err` (variant sets above); `GESTURE_STAND_IN` `lift-in`/`lift`/`land` from page 1 (round-2 variants); the appear fade-in for live arrivals (round 3); no tool-error animation (round 5); no idle turns. Walk and the search hops are FB-30 part 2's. Story 5 only checks that they are golden-covered for all four shapes.

## Code Map

Read on `epic-session-roster` at 6072c56. Story 4 and FB-30 part 2 change several of these files first. Re-read them at the build's start.

- `packages/web/src/meadow/art/frames.ts` -- `MainAnim`, `FrameSpec {count, fps, page: {id, variant, file?}, draw}`, `STAND_IN` (one spec per anim), `ANIM_ORDER` (9 rows incl. `stuck`).
- `art/sub-frames.ts` -- `SubSpec` (`R`, `anchor`, `page {file, id, variant, isolate}`), `SUB_STAND_IN`, `SUB_ORDER`.
- `art/gesture-frames.ts` -- `GestureSpec` (`page {id, variant, from}`, `force`), `GESTURE_STAND_IN` (`lift-in` p1 lift v1 from 1, `lift` p1 lift v2, `land` = slam frames 5–7, `shake`, `slam`, `shadow`), `GESTURE_ORDER`.
- `art/bake.ts` -- `AnimId`, `rowsOf(spec)`, `bakeFrame(id, i, spec)`, `bakeAtlas` (one row per anim, `COLUMNS = 8`, `cells` per frame already listed, so wrapping is local), `BakedAtlas.anims: Partial<Record<AnimId, BakedAnim>>`.
- `art/kit.ts` -- `createKit` (`slime`, `fx`, `ring`, `seg`, `top`, `rect`, `shadow`, `force`, glow; no `cloud`, `glitch`, puddle helpers yet), `CELL`.
- `model/anim.ts` -- `specOf(anim, sub)`, `frameAt`, `playMs`, `isEnd`, the `ONCE` set.
- `model/smoothing.ts` -- `Smooth {anim, since, pending}`, `URGENT`, `applyRaw`, `tickSmooth`, `showNow`.
- `model/scene.ts` -- `Slime` (`bornAt` for the fade-in, `raw`, `awakeUntil`, `awakeCount`), `Scene.apply` (`observed` = previous and current phase live; new main slime created with `anim: raw`), `tick` (ends, `sub-in` hold via `playMs`), the subagent branch (`sub-in` then raw).
- `model/orbit.ts` -- attach at parent + 14 cell px while `sub-in`; walk only in `sub-work`; clamp to radius.
- `model/status-map.ts` -- `mapStatus` (idle with `turn_error` stays `idle`), `mapSubagent`.
- `engine.ts` -- draw list (`SlimeDraw.anim`), `atlasKey`, `#syncAtlases`, `#scheduleBake` (one atlas per idle slot), the gesture overlay (`lift-in` → `lift` → `land`/`slam`), the fade-in alpha from `bornAt`.
- `render/renderer.ts`, `render/pixi/index.ts` -- `SlimeDraw {anim, frame, …}` looks up `atlas.anims[anim].cells[frame]`.
- `scripts/meadow-golden.ts` -- loads pages 1, 2 and 4 (story 4 adds the shapes page) in `node:vm`, rows from `STAND_IN[...].page`, `SUB_STAND_IN`, `GESTURE_STAND_IN` (`force`, `from`, `isolate`), keys `<kind>|<anim>|<colour>|<frame>` (story 4: `<shape>|…`).
- `scripts/meadow-bench/{synthetic-roster,bench-main,run}.ts` -- the bench harness (Vite build, `node:http` with the exact CSP, Chrome over CDP).
- Core: `packages/core/src/providers/claude/sessions.ts` (`hookRow` H9 `PostToolUseFailure`, `writerHook`, `ClaudeEntry` memory fields like `hookIdle`, the wire session builder), `hook-ingress/meta.ts` (`signal.subagent?.isInterrupt` for `PostToolUseFailure`), `packages/contract/src/v1/sessions.ts` (`Session`), `packages/contract/scripts/contract-check.ts`.
- Pages: `ux-slimes/slime-animations-2.html` `lift(i, n, k)` (phases: grab u<.08, rise to .36, carry .38–.78, down .74–.86, land .86–.98), `slime-animations-3.html` `puddleAppear`, `cloudAppear` (sets `A.gy = round(0.9 H)` and the cloud at `0.17 H`, then restores `A.gy`), `A.cloud`, `fadeFx`, `blob`, `puddle`, `settleBob`.

## Tasks & Acceptance

Task 0 is the orchestrator's, before the build. Tasks 1–5 are a tracer: every round-1 and subagent variant with random choice and goldens, as a checkpoint commit. Tasks 6–9 add the appear and lift variants, tasks 10–11 the tool error, tasks 12–15 the gate.

**Execution:**
- [ ] 0 (orchestrator, before pickup) `ux-slimes/slime-animations-5.html` -- round 5: three takes of a short, quiet tool-error flinch (≤1 s, ≤8 frames, starts and ends in the resting pose so it joins any status), built from the round-4 page's kit, with the same 12 colours and four shapes. The user picks one (decision 1). Record the pick in `docs/decisions.md` and FB-14.
- [ ] 1 `art/frames.ts`, `art/sub-frames.ts`, `art/variants.ts` (new) -- `VARIANTS: Record<MainAnim | "appear" | "oops", FrameSpec[]>` and `SUB_VARIANTS: Record<SubAnim, SubSpec[]>` replace `STAND_IN`/`SUB_STAND_IN` (keep both names as `[0]` views only if tests need them, else remove). Port, verbatim, p1 think v2, write v2, search v2, idle v3, sleep v2, end v2 and v3; sub-in v2, sub-work v3, stuck v2 and v3 (port the page's glitch helper into `kit.ts` for v2), sub-done v1 and v3, sub-err v3. Keep each built row's spec unchanged. Drop `stuck` from `ANIM_ORDER` (main). `variantCount(anim, sub)` helper -- R3, AD-85.
- [ ] 2 `art/bake.ts`, `render/renderer.ts`, `render/pixi/index.ts` -- row id `<anim>.<v>` (`AnimRow`), one row per variant; rows with `count > 8` continue on the next atlas row(s); `BakedAtlas.anims` keyed by row id. **Base/extra split** (technical decision 2): the base atlas holds variant 1 of every row plus `oops`, gestures and dot, about today's size; the extra atlas `…|x` holds the other variants and `appear`. Both have the same cell and anchor. `SlimeDraw` gains `variant`; the renderer looks up `<anim>.<v>` in the extra atlas when `v > 1`, falling back to `<anim>.1` in the base one while the extra is not baked. Measure first: if a full atlas (all rows) bakes in ≤15 ms on the Mac, drop the split and bake one atlas, and record it -- AD-85, AD-95.
- [ ] 3 `model/scene.ts`, `model/variant.ts` (new), `engine.ts` -- `Slime.variant` and `Slime.entries` (count). `pickVariant(id, anim, n, count)` = `fnv1a(\`${id}:${anim}:${n}\`) % count`. Hook every place the shown animation changes (`showNow`, `applyRaw`/`tickSmooth` returning true, a new slime, `sub-in` → raw, the leaving `end`/`sub-done`/`sub-err`) through one `enter(slime, anim, now)` that sets the variant. A frame clock `frameSince` separate from smoothing's `since`, so a variant change restarts frames without touching the hold. The engine passes the variant into the draw. Distribution test: 1,000 seeded entries per multi-pick anim, every variant seen, max share ≤ 2/3 (2 variants) or ≤ 1/2 (3) -- R3, AD-86.
- [ ] 4 `model/scene.ts` (idle turns) -- while a main slime's shown anim is `idle`, `idleTurnAt = frameSince + 120_000 + fnv1a(id:idle-turn:k) % 120_001`; at `tick` past it, switch to the other idle variant (`frameSince = now`, smoothing untouched) and draw the next turn. Engine option `idleTurnMs: [min, max]` (default `[120_000, 240_000]`, used by the bench and the showcase to compress, not a user setting). Walk overlay (FB-30 part 2) has priority while walking -- R3.
- [ ] 5 `scripts/meadow-golden.ts`, `art/golden.json`, `art/golden.test.ts`, `art/atlas.test.ts` -- rows from `VARIANTS`/`SUB_VARIANTS` (each spec's `page` names file, id, variant, window, isolate). The page-equals-port check runs every shape × kind × anim × variant × colour × frame, every run. **Committed form** (technical decision 4): one digest per `<shape>|<kind>|<row>`, covering every colour × frame in order, plus the grass and the shapes-page rest sprites. `--check` prints the first differing colour and frame on drift. Cell-edge test over every row of every shape (one colour, alpha masks equal across colours, as story 4). **Checkpoint commit** after this task -- R9, AD-85.
- [ ] 6 `art/appear-frames.ts` (new), `art/kit.ts` -- port `puddleAppear`, `puddle`, `blob`, `settleBob`, `cloudAppear`, `A.cloud`, `fadeFx` (cloud dissolve) from page 3. `cloudAppear` reads `A.H`, so the port and the golden run both use a plot height `H` with `round(0.9 H) = CELL.gy` and restore `gy` after. If the cloud's top row is above the cell, grow `CELL.h` and `gy` together by the smallest amount that clears it and record it. Rows `appear.1` (puddle take 1, 24 f, 8 fps) and `appear.2` (cloud take 3, 16 f, 10 fps), once-only (in `ONCE`), extra atlas -- R3, R9.
- [ ] 7 `model/scene.ts`, `model/smoothing.ts`, `engine.ts` -- a new main slime created on an `observed` apply gets `anim: "appear"` (variant drawn), `pending` = its raw; at `tick` after `playMs(appear)` it shows the latest raw at once (like `sub-in`). `call`/`end` raw during the appear show at once. Not observed (first snapshot, resync): today's fade-in. Appear needs the extra atlas: if it is not ready at creation, fade-in instead. The fade-in alpha does not apply while `appear` plays (the art fades itself). Motion holds a slime still while `appear` plays (FB-30 `gaitOf`) -- R2, R3.
- [ ] 8 `art/gesture-frames.ts`, `scripts/meadow-golden.ts` -- port page 2 `lift(i, n, k)` and its `hold` hand helper verbatim with the three `k` sets. Per variant v: `lift-in.v` = the grab-and-rise frames, `lift.v` = a carry window that loops, `land.v` = the set-down and settle frames, from the page phases (grab < .08, rise to .36, carry .38–.78, down .74–.86, land .86–.98). The build picks the exact windows (`from`, `count`) and records them. Held rows force `dx: 0, dy: 0, noShadow: true` as in story 3 (the pointer gives the place and height), so the lag lean, stretch, wobble, eyes and hand stay. The carry loop seam may differ by the page's own motion; the user judges it in acceptance. Slam's tail stays the landing after a slam. Remove the page 1 lift stand-ins -- R7, AD-91.
- [ ] 9 `engine.ts`, `model/orbit.ts` -- the gesture overlay takes `liftVariant = pickVariant(id, "lift", gestureCount, 3)` at grab and uses it for `lift-in`, `lift` and `land` of that gesture. Subagent variants that move relative to the parent: `sub-in.2` attaches at the variant's own start offset (from its spec `anchor`, as v1 uses `-14`), and `sub-done.1` walks the subagent to the parent's centre over its `playMs` (orbit target = parent, still clamped) with the art drawn in place (`isolate`, pinned). 10-minute radius simulation still passes -- R5, R7, AD-89.
- [ ] 10 `packages/contract/src/v1/sessions.ts`, `contract.yaml`, `packages/core/src/providers/claude/sessions.ts` -- `Session.toolErrorAt: Time.nullable().optional()` (doc: the last main-agent tool call that failed, not an interrupt; memory only, null after a core restart). `ClaudeEntry.toolErrorAt: number | null` (memory). In `hookRow` H9 and in `writerHook`: on `PostToolUseFailure` with no `agent_id` and `signal.subagent?.isInterrupt !== true`, set it to `at.wall` and publish `session.updated` through the existing change path. The wire builder emits it. Tests in the existing sessions/hook-ingress test files: failure sets it and publishes once; an interrupt, a subagent failure and `PostToolUse` do not; a core restart gives null. `npm run contract:check` additive only -- R3, C1.
- [ ] 11 `model/scene.ts`, `model/smoothing.ts`, `model/anim.ts`, `art/variants.ts` -- `Slime.toolErrorAt` (last seen). On an `observed` apply where it moves forward and the mapped raw is a working kind or `idle`: `errUntil = now + playMs("oops")`, raw = `oops`. At `tick`, once `now ≥ errUntil`, raw goes back to the mapped status and goes through `applyRaw`, so a pending `oops` is replaced (latest wins). A shown `oops` is once-only and its hold is its play (`holdOf(anim) = anim === "oops" ? playMs("oops") : holdMs`), then the pending or mapped raw shows. Not in `URGENT`. The status-map test is unchanged (`oops` is never a mapped status) -- R3, AD-87.
- [ ] 12 `scripts/meadow-bench/{synthetic-roster,bench-main,run}.ts` -- add appear churn (new sessions on the live roster every tick), `toolErrorAt` bumps on 5% of working sessions per second, `idleTurnMs [2000, 4000]`, gestures with all three lift variants. Report base/extra atlas counts, total atlas MB and bake max per slot. Gate unchanged: 0 violations, drawn = scene, ≥120 fps uncapped, frame p95 ≤8 ms, JS p95 ≤4 ms, every bake slot ≤30 ms -- R11, AD-95.
- [ ] 13 `scripts/meadow-showcase/` (new: reuses the bench Vite build with a `showcase` scenario), root `package.json` `meadow:showcase` -- serves on 127.0.0.1 only (random port), with the exact core CSP; prints the URL and does not open a browser. The page shows (a) a gallery: every row of every atlas kind for a chosen shape and colour (shape/colour `<select>`s), animated at its fps and labelled `<anim>.<v>`; (b) the real meadow over a scripted roster: four projects (one per shape), every state, appear churn, a tool error every few seconds, idle turns at 10–20 s, subagents in every state. No core, no network beyond the page's own server -- manual acceptance aid, R9.
- [ ] 14 Guards -- `meadow/imports.test.ts` unchanged commands; `phone/no-meadow.test.ts` still passes; `csp-scan` passes (no new `Function`); the showcase and bench sources are not in `packages/web/src` -- AD-84, AD-96.
- [ ] 15 `arch-epic-meadow-view.md`, `contract.yaml`, `docs/decisions.md`, `docs/backlog.md` FB-14 -- amend the Status → animation table (the `turn_error` row reads `idle`, as built since S1b; "Newly seen slime" → appear p3 puddle 1 / cloud 3; a tool-error row → `oops`), the stand-in paragraph → the variant table, AD-85 (rows per variant, wrap, base/extra split or not, golden digest form, pages 3 and 5), AD-87 (`oops` not urgent, held one play), AD-89 (`sub-in.2` attach, `sub-done.1` walk into the parent), Art baking budget figures, Manual acceptance → this plan's checklist; contract `Session.toolErrorAt`. Decisions entry "E05 story 5" with deviations, bench figures, atlas MB and the bundle delta. Leave the acceptance result to the user's run.

**Acceptance Criteria:**
- Given the variant tables, when atlases are baked for each shape, then every row of the variant table exists as `<anim>.<v>` in the atlas kinds that can show it, no `stuck` row is in a main atlas, and no `GESTURE_STAND_IN` page 1 lift row remains.
- Given a scene with a fake clock, when one slime enters `think` 1,000 times, then both variants occur and neither exceeds 2/3. A three-variant anim stays ≤1/2 each. The same seed gives the same sequence.
- Given an idle slime and `idleTurnMs [120000, 240000]`, when 10 simulated minutes pass, then its idle variant changes at least twice, each turn 2–4 min apart, and smoothing's `since` and `pending` never change because of a turn.
- Given a live roster, when a session is added, then its slime shows `appear` once (puddle or cloud) and then its smoothed status. When the session is `waiting` during the appear, `call` shows at once. Given a first snapshot of 500 sessions, then no slime shows `appear`.
- Given a project switched inactive and active again on a live roster, then its slimes play `end` and leave, then each returns with `appear`.
- Given a lift gesture trace, when it runs three times with different gesture counts, then `lift-in`, `lift` and `land` of each gesture share one variant, and over 300 seeded gestures all three variants occur.
- Given a subagent finishing with `sub-done.1`, when it plays, then it reaches its parent's centre by the last frame and leaves. Over 10 simulated minutes every subagent stays within `subagentRadius`.
- Given `PostToolUseFailure` hooks (main, not interrupt; main interrupt; subagent), when the core applies them, then only the first sets `toolErrorAt` and publishes one `session.updated`. `contract:check` is additive.
- Given a working slime shown for 3 s, when `toolErrorAt` moves forward, then `oops` shows at once, plays once (≤1 s) and the mapped status returns. Given a slime shown for 0.5 s, then `oops` waits, and a raw `write` 0.3 s later replaces it. Given `toolErrorAt` in a first snapshot, then nothing plays. Given an idle session with `alert: turn_error`, then `idle`.
- Given the pages and the port, when `npm run meadow:golden -- --check` runs, then page equals port for every shape × kind × row × colour × frame, the committed digests match, and the cell-edge test passes for every row.
- Given `npm run meadow:bench`, then PASS with 0 violations and the AD-95 numbers, appear churn, tool errors, idle turns and lift variants included. `csp:scan` passes with the unchanged allowlist.
- Given `npm run meadow:showcase`, then it prints a `http://127.0.0.1:<port>/` URL, serves the exact CSP, and the page shows every atlas row and the scripted meadow with no CSP violation in the console.

## Implementation Notes

## Plan Change Log

## Review Triage Log

## Design Notes

**Size.** About 1,350 production lines: art ports ~450 (14 round-1 variants ~250, appear ~130, lift ~50, glitch ~20), variant tables and bake rows ~120, scene/variant/idle/appear/oops ~220, engine and renderer ~90, orbit ~50, core and contract ~40, golden script ~120, bench ~60, showcase ~180, docs. Plus ~800 test lines. Regenerated `golden.json` shrinks (digests per row). This is the size of S2/S3, so one build and one review pass. **Stop rule:** if the build passes 1,700 hand-written production lines before task 10, commit what is done (tracer and the appear and lift variants) and finish tasks 10–13 as S5b on the same branch. Task 0 is not in the build.

**Decisions for the user** (the build follows each recommendation unless the user answers otherwise; decision 1 must be answered before pickup):
1. **Tool-error art.** No tool-error animation has been picked. Recommended: the orchestrator draws round 5 (`slime-animations-5.html`) with three short, quiet takes (for example a wince with a small grey puff, a blink with a tiny red spark, a quick shiver with a cold tint), and the user picks one before the build. Alternative: reuse round 1's unpicked "Червоний струс" (sub-err variant 1) at main size, played once. That needs no new art but is louder than "unemphasised".
2. **A core field for it.** The core shows nothing about a failed tool call today. Recommended: add `Session.toolErrorAt` (additive, optional, memory only, set only by a main-agent `PostToolUseFailure` that is not an interrupt). It is ordinary session data, so the sidebar could use it later too. Alternative: no flinch; the meadow shows only the status.
3. **When the appear plays.** Recommended: only for slimes that arrive while the meadow is open (a new session, a project switched back on); a page load or reconnect fades slimes in as today (no 500 clouds at once). Alternative: also on page load.
4. **Tool errors of subagents.** Recommended: main agents only (subagent slimes are small, and their errors would add events). Alternative: subagent slimes flinch too (the core would need the agent id on the field).
5. **One build** with the stop rule above (recommended); alternative: two stories from the start (picks; tool error and gate).

**Settled by earlier user answers, not asked:** the variant sets (FB-14, 2026-12-07 rounds 1 and 2; 2026-12-09 rounds 3 and 4); random choice on each entry from the seeded generator (OQ-E05-2 answer); idle turns every 2–4 min; selected = awake (built in S2); `oops` through normal smoothing, not urgent (OQ-E05-3 answer); search on the move and the walk gaits (FB-30 part 2).

**Technical decisions taken here** (orchestrator; recorded in the build's decisions entry):
1. The variant is presentation state on the slime, chosen at the moment the shown animation changes. Smoothing stays keyed on animation ids, so variants never add a flicker and the status-map test is unchanged.
2. Atlases split into base (variant 1 and everything urgent or always needed) and extra (other variants, appear), when the measurement in task 2 says one atlas would exceed 15 ms. About 255 main frames per atlas after this story (about 3.4 MB RGBA at 54×62), against about 120 today. One slot per atlas would break the 30 ms bake budget (S3 measured 17 ms for 16 rows). The base atlas keeps first paint as today, and the extras come in idle time with a variant-1 fallback.
3. Rows wrap at 8 columns, so `cells` per frame stay the only lookup and the renderer does not change shape.
4. `golden.json` stores one digest per `<shape>|<kind>|<row>` instead of one hash per frame. Story 4's form would grow to about 43,000 hashes (≈2 MB) with every variant. Drift is still caught, page-equals-port still runs per frame, and `--check` names the first differing frame.
5. `toolErrorAt` lives on the in-memory entry, like `hookIdle`: no migration, null after a restart. A missed flinch across a restart is harmless.
6. `oops` holds for one play, not `holdMs`, and is dropped when its own window passes while pending. A flinch 2 s late would read as a new error.
7. The main `stuck` row leaves the main atlases: the status map never yields it (user, 2026-12-07). The subagent atlas keeps its own three `stuck` variants.
8. Appear needs the extra atlas, and its absence falls back to the fade-in, so a cold start never blocks a slime.
9. The showcase reuses the bench build and serves only on 127.0.0.1. It is the fastest way for the user to see every variant (random choice would otherwise take hours of real agents to show them all).

**Not in this story:** new art beyond the round-5 pick, a phone meadow, sound, FB-12's bubble, per-shape art tuning.

## Verification

**Commands:**
- `npm run build` -- expected: builds; `csp:scan` passes with the unchanged PixiJS allowlist and no `meadow-eager` finding.
- `npm run typecheck && npx biome check .` -- expected: clean.
- `npm run contract:check` -- expected: additive only (`Session.toolErrorAt`).
- `npm test` -- expected: all pass (new variant, idle-turn, appear, oops, lift-variant, orbit, core hook tests).
- `npm run meadow:golden -- --check` -- expected: no drift; page equals port for every row of the variant table in four shapes.
- `npm run meadow:bench` -- expected: PASS, 0 violations, the AD-95 numbers; figures into the decisions entry.
- Real-`claude` e2e (the change touches hook handling in `sessions.ts`, and this is the epic gate): `npm run e2e` and `AGENT_HUB_E2E=1 npx vitest run e2e/src --no-file-parallelism` -- expected: all pass. Run by the orchestrator at merge.

## Manual acceptance (requirement 10; the user, on the Mac, after the merge)

Setup (orchestrator gives these commands whole):
- Merge, build and restart the core: `cd /Users/yakivzar/Projects/agent-hub && npm run build && launchctl kickstart -k gui/$(id -u)/local.agent-hub.core && node packages/cli/dist/main.js doctor` (0 failures).
- A sandbox project inside this repo (`sandbox/` is git-ignored): `mkdir -p /Users/yakivzar/Projects/agent-hub/sandbox/meadow-check`, then register it in the hub (Settings → Projects) as "meadow-check".
- Open the hub at `http://127.0.0.1:47800/` in a desktop window wider than 720 px.

Checklist (mark each pass or fail; a fail becomes an FB item or a fix before the gate closes):
1. **Showcase:** `cd /Users/yakivzar/Projects/agent-hub && npm run meadow:showcase`, open the printed URL. For each of the four shapes, every row of the variant table plays as on its art page (think 1, 2; write 1, 2; search 1, 2; run; call; idle 1, 3; sleep 1, 2; end 1, 2, 3; appear puddle and cloud; the tool-error pick; walk hop and creep; lift 1–3; shake; slam; the subagent rows). Stop it with Ctrl+C.
2. **Showcase meadow:** slimes arrive from a puddle or a cloud, flinch briefly on a tool error and carry on, idle slimes switch idle animation every 10–20 s, subagents come and go. Nothing flickers or is cut off.
3. **Main screen:** the meadow fills the window beside the sidebar; Settings and Metrics open in the sidebar and the meadow stays.
4. **Arrival:** launch two agents in meadow-check ("Запустити"). Each slime arrives with an appear animation and then idles.
5. **Work states:** ask one: "Look at the files here, search for the word TODO, write notes.md with three lines, then run `ls -la`." Thinking, writing, searching and running show, calm (no flicker), and the sidebar shows each exact status.
6. **Tool error:** ask: "Run the shell command `ls /no-such-dir`, then run `pwd`." The slime flinches briefly and goes back to work; it does not turn stuck. Repeat once: a different reaction is fine only if it is the same picked flinch.
7. **Calling the user:** ask an agent to do something that needs approval (for example "delete notes.md") with approvals in the hub. The slime calls at once.
8. **Selection:** click a slime: golden glow with sparks, drawn above others, its conversation opens in the sidebar. Click another session in the sidebar: the glow moves to its slime. "Закрити": the glow goes.
9. **Subagents:** ask: "Use two subagents in parallel: each counts the files in this folder and reports." Small slimes come out (one of two ways), circle their agent, and leave with done animations. Selecting the agent raises its subagents with it.
10. **Pick up:** hold the left button on an idle slime. It is lifted by the hand with one of three lift styles, follows the pointer with a shadow (shadow on X always, on Y only above the threshold), stays inside the field (FB-31: no project areas), and lands where dropped. Do it three times and see more than one style.
11. **Shake, cancel:** shake an idle agent side to side. Dizzy stars, then "Запитати статус?" with a 3 s bar. Press "Скасувати" (or Esc): nothing appears in its conversation.
12. **Slam, answer:** throw the idle agent down. It bounces with dust, the bubble runs 3 s, the fixed status question appears in its conversation and the agent answers.
13. **Cooldown and busy:** slam it again within a minute: the bubble names the seconds left and nothing is sent. Slam a working agent: it only bounces.
14. **Asleep and wake:** when an agent shows "спить" in the sidebar, click it: it shows awake while its conversation is open and sleeps again 10–30 s after "Закрити". Slam it: "Розбудити «…»?", then it wakes and answers. An asleep PhpStorm session (if any): the bubble says to open it in PhpStorm.
15. **Idle turns:** leave an agent idle for 5 minutes. Its idle animation switches at least once (breathing ↔ butterfly).
16. **Inactive project:** switch meadow-check inactive in the sidebar: its slimes play an end animation and leave. Switch it active: they fade in again (follow-up fix: re-activated sessions fade in, only new sessions play the appear).
17. **Settings live:** Settings → "Галявина": change movement speed, slime size, translucency and sidebar width; the meadow changes at once; reload; the values stay; type 999 in a field and leave it: it is clamped.
18. **Shapes:** Settings → Projects → "Змінити" on meadow-check: pick each of the four shapes. Its slimes and subagents change shape without disappearing; bubbles and the unseen dot sit above a drop and an eared slime.
19. **End:** in one agent type `/exit` (or end it from the hub). It plays one of the three end animations and leaves.
20. **Phone unchanged:** `/m/` on the phone (or a narrow window) shows the list and no meadow.

Pass: items 1–20 pass or the user accepts each failure as a recorded follow-up. Record the result in `docs/decisions.md` ("E05 gate: manual acceptance"), then mark stories 1 and 5 done in the ticket tree and close the epic.

## Auto Run Result
