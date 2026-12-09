---
title: 'Subagents and selection on the meadow'
type: feature
ticket: '2'
created: '2026-12-09'
status: ready-for-dev
baseline_revision: 'e093a73cd0272219cc3289ea74d69294b34bf000'
route: full
route_source: auto
risk: medium
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/tickets/story-subagents-and-selection-on-the-meadow.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-2.html'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** Story 1 shows one slime per session but no subagents, no selection and no link between the meadow and the sidebar; FB-26's unseen-update marker exists in the sidebar but not on the meadow. The S1 hit boxes are the full 54×56 cell, too large to click the right slime in a crowd.

**Approach:** Extend the S1 engine on its own seams: the scene gains subagent slimes from `RosterState.subagents` and a selection read from the URL; a new orbit model moves subagents around their parent; `art/` ports the subagent stand-ins, the glow and the selected sparks with goldens and bakes a subagent atlas per colour plus a selected atlas on demand; the renderer gains a per-draw size, body-sized hit boxes and non-hittable draws (the dot); `Meadow.tsx` turns a click into navigation and passes the route back as the selection.

## Boundaries & Constraints

**Always:**
- The meadow reads only `RosterStore` and the route, and sends nothing: a click only calls `navigate()` with `sessionPath`/`subagentPath` from `router.ts` (AD-82). Selection lives only in the URL.
- `model/**` and `art/**` stay pure (no DOM, React, PixiJS); only `render/pixi/**` imports `pixi.js` (AD-83); the glow is baked into atlas frames, never a filter.
- Art is a verbatim port of the page code with goldens from the pages' own drawing (AD-85); body pixels at `round(255 × (1 − t/100))`, outline, face, glow and effects 255.
- Slime targets rebuild only on a roster, route, settings or size change, never per frame (AD-95). Every new visible string goes through `t()` in `i18n/uk.ts`.

**Never:**
- Pointer capture, lift, shake, slam, shadow rule, the status prompt or any command (story 3); the Meadow settings tab, persistence, `Project.shape`, other shapes (story 4); random variant choice, idle alternation, the tool-error animation, a main `appear` (story 5).
- Any change to `RosterStore`, the contract, the core, `/m/`, `CONTENT_SECURITY_POLICY`, the PixiJS allowlist count; PixiJS filters, `ParticleContainer`, `Assets`, `@pixi/react`, `localStorage`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Subagent starts | `subagent.updated` with `state: running`, parent has a slime | small slime spawns at the parent, plays `sub-in` once, then `sub-work` | parent without a slime (inactive, ended, not yet baked) → not drawn |
| Silent / asked / flagged | `silent`, `status_asked` / `flagged_stuck` | `sub-silent` / small `stuck`, through smoothing (not urgent) | unknown state → `sub-work` |
| Finish observed | live → live, a shown subagent → `finished` | `sub-done`, or `sub-err` for `endReason` `interrupted`/`session_gone`; shown at once; leaves after it plays | — |
| Finish not observed | finished in first snapshot or across a resync | never drawn | — |
| Parent leaves | parent `end` starts, removed, project inactive | its subagent slimes leave at once | — |
| Click | down/up ≤250 ms, ≤4 px on a body box | `navigate(sessionPath)` or `navigate(subagentPath)` | empty ground, long press, drag → nothing |
| Route selects | `/sessions/:id[/subagents/:agentId]` | that slime uses the `sel` atlas (glow + sparks); its group z +1e6 | id without a slime → no glow; `sel` atlas not baked yet → raised without glow |
| Route clears | `/`, `/settings`, any other route | no glow, normal z | — |
| Asleep selected | raw `sleep`, selected | `idle` at once; after deselect a seeded 10–30 s, then `sleep` | real state change meanwhile → normal smoothing |
| Unseen dot | main shows `idle`/`sleep`, `unseenTurnEndAt` set | dot above it, 600 ms on/off; steady under reduced motion | `unseenTurnEndAt` absent (older core) → no dot |
| Scale | subs at `min(subagentScale, s)` | drawn crisp (effective integer scale), hit box scaled the same | — |

</intent-contract>

## Code Map

Read on `epic-meadow-view-s1` at e093a73 (S1b plus its review fixes); the build starts from story 1's merged tip.

- `packages/web/src/meadow/engine.ts` -- `MeadowEngine`: `#refresh` (roster → `Scene.apply` → `#relayout` → `#syncAtlases`), `#render` (per-frame `scene.tick`, draw list, `renderer.draw`), `#scheduleBake` (one atlas per idle slot, key parsed by `split("|")`), `atlasKey(color)` = `0|color|main`, `hit()`. Add `select()`, `setReducedMotion()`, sub and `sel` atlases, sub draws, dots.
- `meadow/model/scene.ts` -- `Scene.apply(input, now, holdMs)` with observed-end logic (`#prevPhase`), `Scene.tick`; `SceneInput {projects, sessions, phase}`, `StatusSession`; `Slime extends Smooth`. Add `subagents` to `SceneInput` and `unseenTurnEndAt` to `StatusSession`.
- `meadow/model/{status-map,smoothing,anim,motion,layout,summary,hit,prng,settings,frame-loop}.ts` -- `mapStatus`, `applyRaw`/`tickSmooth` (`URGENT` = call, end), `frameAt`/`endDurationMs` (read `STAND_IN`), `Motion` (walkers by slime id, `position(id)`, rescale on scale change), `computeLayout` (counts → regions, `chooseScale`), `summarise`, `hitTest(boxes)`, `mulberry32`/`fnv1a`, `SETTING_FIELDS`.
- `meadow/art/{kit,frames,fx,bake,sprite,pixels,canvas-shim}.ts` -- `CELL {w:54,h:56,cx:24,gy:47}`, `MAIN_R` 9, `createKit(g, shape, color, translucency, R)` (no `sr`, no glow yet), `STAND_IN`/`ANIM_ORDER` (`MainAnim`), `PAL`/`SPR`/`fxSprite` (page 1's whole `SPR`; no `hglass`), `bakeFrame`/`bakeAtlas` (8 columns, one row per anim, `cell {w,h,ax,ay}`).
- `meadow/render/renderer.ts`, `render/pixi/index.ts` -- `SlimeDraw` (`glow`, `lift`, `shadow` unused so far), sprites pooled by id, frame textures by `anim|frame`, boxes = full cell.
- `meadow/Meadow.tsx` -- owns canvas, engine, `ResizeObserver`; no pointer handlers, no route.
- `packages/web/scripts/meadow-golden.ts` -- loads page 1 in `node:vm` (cut at `// ---- Page wiring`, exposes `COLORS, GROUPS, A, grass, setClear`), hashes page vs port per `anim|colour|frame`; `--check`.
- `packages/web/scripts/meadow-bench/{bench-main,synthetic-roster,run}.ts` -- 500 sessions, statuses and observed ends; gate `drawn` = scene count.
- `packages/web/src/router.ts` -- `usePath`, `navigate`, `parseConversationPath`, `sessionPath`, `subagentPath`.
- `packages/web/src/state/roster.ts` -- `RosterState.subagents: readonly SubagentSummary[]` (snapshot, then `subagent.updated` upserts; finished stay); `components/UnseenDot.tsx` `hasUnseenUpdate`.
- `packages/contract/src/v1/watchdog.ts` -- `SubagentSummary {sessionId, agentId, projectId, state, endReason, ask, …}`, `SubagentState`, `SubagentEndReason`; `sessions.ts` `Session.unseenTurnEndAt` (optional, nullable).
- Art sources: page 1 `GROUPS` ids `sel` (variant index 1), `sub-in` (0), `sub-work` (0), `sub-done` (1), `sub-err` (1), `stuck` (0), `glowOf(s, r1, r2)`; page 2 `silent` (variant index 2) and `SPR.hglass` under `// ---- Round 2 sprites`.

## Tasks & Acceptance

Order is a tracer: tasks 1–6 give click selection with the glow and the dot on main slimes (a usable checkpoint commit); 7–12 add subagents, then the bench.

**Execution:**
- [ ] `meadow/render/renderer.ts`, `render/pixi/index.ts`, `model/hit.ts` -- `SlimeDraw` gains `size: number` (sprite scale relative to the field scale; 1 for main) and `hit: boolean`; `anim: AnimId` (`MainAnim | SubAnim | "dot"`); `glow` stays and is informational (the glow is in the `sel` atlas frames). Pixi: `sprite.scale.set(size)`, position `round(x) − ax·size`, `round(y) − ay·size − lift`; hit boxes from `atlas.body` (scaled by `size`) and only for `hit: true` -- S1b review low, AD-90.
- [ ] `meadow/art/bake.ts` -- `BakedAtlas.body {x, y, w, h}`: the rest sprite of that atlas's slime size (`sprite(shape, R, {}, color, t)`) placed as `kit.slime` places it at the cell point, plus 1 px each side; `bakeAtlas({shape, color, translucency, size: "main" | "sub", sel: boolean})` -- body-sized hit box.
- [ ] `meadow/art/kit.ts`, `art/glow.ts` (new) -- port `glowOf(s, r1, r2)` verbatim (cache per sprite id, colours `[255,233,138]` inner, `[255,205,64]` dithered outer) and the `o.glow` branch of `A.slime` (glow drawn at `sx − r2, sy − r2` before the sprite); kit gains `sr` (default 5) and an optional anchor (`cx`, `gy`) so a frame can be placed with an integer offset -- AD-85.
- [ ] `meadow/art/frames.ts`, `art/sel.ts` (new) -- `SEL_SPARKS(A, i)`: the spark line of page `sel` variant 2 verbatim (`[[-1.2,.3,0],[1.25,.4,1],[-.8,1.2,2],[.95,1.5,3]]`, spark `[0,1,2,1][(i+k)%4]`, offsets × `A.R`); the selected version of any frame = the frame drawn with `glow: [1, 3]` forced on each of its slime calls, then `SEL_SPARKS(A, i)` -- FB-14 pick "Selected" 2.
- [ ] `meadow/art/dot.ts` (new), `bake.ts` -- the FB-26 dot: 5×5, outline `PAL.k`, fill the project colour, one `#fff` highlight pixel top-left, centred on `cx`, 3 px above `gy − round(tall × R)`; baked as row `dot` (1 frame) of the main plain atlas; not slime art, so a pixel test instead of a page golden -- FB-26.
- [ ] `meadow/model/scene.ts`, `model/select.ts` (new), `engine.ts`, `Meadow.tsx`, `model/gesture.ts` (new), `styles.css` -- `Selection = {sessionId, agentId | null} | null` from `parseConversationPath(usePath())`; `engine.select(sel)` → `scene.select(sel, now)` → selected id, group of the main slime and its subagents (`z + 1e6`, ground-y order inside); awake rule (raw `sleep` shows `idle` at once while selected; on leave `awakeUntil = now + 10 000 + rnd × 20 000`, `rnd` from `mulberry32(fnv1a(sessionId + ":awake:" + n))`; `tick` releases it into normal smoothing); `gesture.ts` = the click branch of AD-91 only (`down(x,y,t)`, `move`, `up` → `click {x,y}` when ≤250 ms and ≤4 px, else nothing) so story 3 extends the same machine; `Meadow.tsx` pointer handlers → `engine.hit` → `navigate(sessionPath | subagentPath)`; `pointermove` toggles class `meadow-canvas-hover` (CSS `cursor: pointer`, no inline style); `matchMedia("(prefers-reduced-motion: reduce)")` → `engine.setReducedMotion` -- R6, AD-90, OQ-E05-5.
- [ ] `meadow/art/fx.ts`, `art/sub-frames.ts` (new) -- port `SPR.hglass` from page 2; `SUB_STAND_IN: Record<SubAnim, FrameSpec & {anchor}>` where `SubAnim = "sub-in" | "sub-work" | "sub-silent" | "stuck" | "sub-done" | "sub-err"`, each the subagent's own lines of the page variant with the parent's `A.slime(...)` and the parent-centred `A.ring(...)` left out: `sub-in` page 1 variant 1 (8 f, 6 fps; anchor `cx − 14`, so its last frame stands at the cell point and frame 0 at the parent), `sub-work` page 1 variant 1 (8 f, 6 fps; the subagent's call with `ax = A.cx, ay = A.gy`, hop and lean kept), `sub-silent` page 2 variant 3 "Пісочний годинник" (8 f, 4 fps; anchor `cx − 14, gy − 2`), `stuck` = main `STAND_IN.stuck` drawn with `R = sr` (6 f, 6 fps), `sub-done` page 1 variant 2 "Зірочки" (8 f, 7 fps; anchor `cx − 13, gy − 2`), `sub-err` page 1 variant 2 "Падає хворий" (8 f, 6 fps; anchor `cx − 13, gy − 2`); the sub atlas = 6 rows (432×336) -- AD-85, FB-14 picks.
- [ ] `packages/web/scripts/meadow-golden.ts`, `meadow/art/golden.json` -- load page 2 the same way; for subagent rows run the page variant with a wrapper on `A`: slime calls without `o.R` draw into a throwaway buffer (geometry still returned), `ring` is a no-op, `A.cx`/`A.gy` set to the row's anchor, `sub-work` forces `ax = A.cx, ay = A.gy` on subagent calls; selected rows: the same frames with `glow: [1, 3]` injected into every drawn slime call, then the page's own `sel` variant 2 run with `A.slime` stubbed to draw nothing (only its sparks land), with `A.R` = the slime's R; keys `<atlasKind>|<anim>|<colour>|<frame>` for `main`, `main-sel`, `sub`, `sub-sel`; `--check` unchanged -- AD-85.
- [ ] `meadow/model/status-map.ts`, `smoothing.ts`, `anim.ts`, `summary.ts` -- `mapSubagent(s)`: `finished` → `sub-err` if `endReason ∈ {interrupted, session_gone}` else `sub-done`; `flagged_stuck` → `stuck`; `silent`/`status_asked` → `sub-silent`; `running` and any other → `sub-work`; smoothing's urgent set adds `sub-done`, `sub-err`; `sub-in` holds until it has played once, then the pending/raw animation shows at once; `frameAt`/`endDurationMs` read `SUB_STAND_IN` for sub animations (ends hold their last frame); summary adds `subagents` (count of subagent slimes) and counts flagged subagents in `stuck` -- AD-86, AD-87, AD-97.
- [ ] `meadow/model/scene.ts` -- subagent slimes `a:<sessionId>:<agentId>` (`kind: "sub"`, `parentId`, `agentId`) present when `state !== "finished"` and the parent main slime exists and is not leaving; observed finish (both phases `live`, slime shown) → leaving with the end animation; first snapshot or resync finish → never drawn; parent leaves → subs removed at once; a sub that reappears (state back from `finished`, E04 `reopened`) while its end plays cancels the end; `dot` flag per main slime = `unseenTurnEndAt` set and shown anim ∈ {idle, sleep}; relayout triggers only on main-slime changes -- R5, FB-26.
- [ ] `meadow/model/orbit.ts` (new), `engine.ts` -- per subagent: position = parent + `(14, 0)` while `sub-in` plays (attached), then rest 0.5–2 s / walk at `moveSpeed × subagentSpeedFactor` toward a seeded point in the disc of `subagentRadius` around the parent's current position, walking only while `sub-work`; after every step clamp to `subagentRadius` from the parent and into the field; seeded by `fnv1a(sessionId + ":" + agentId)`; rescale with the walkers on a scale change; engine: sub draw `size = min(subagentScale, s) / s`, atlas `0|color|sub`, `sel` atlases `…|sel` baked on demand for the selected slime's colour and size and dropped when unused; dot draws `d:<sessionId>` (`hit: false`, z = owner z + 0.5) visible when reduced motion or `floor(now / 600) % 2 === 0` -- R5, AD-89, AD-95.
- [ ] `meadow/model/settings.ts`, `i18n/uk.ts` -- `subagentScale` default 2 → 3 (subagents as drawn on the art page by default, user 2026-12-05 "subagent slimes stay as drawn"); `meadow.summary` adds the subagent count (`plural` субагент/субагенти/субагентів), shown only when > 0.
- [ ] `packages/web/scripts/meadow-bench/{synthetic-roster,bench-main,run}.ts` -- 500 subagents over the sessions (0–3 each), 10% change state every 250 ms across all `SubagentState` values, two finish (alternating `stopped`/`interrupted`) and two start every tick; 30% of idle sessions with `unseenTurnEndAt`; `engine.select({sessionId: "session-0", agentId: null})`; gate `drawn` = scene slimes (main + sub, dots excluded) and the bake gate per idle slot -- R11, AD-95.
- [ ] Tests -- `model/model.test.ts` (or split files) for status map over every `SubagentState` × `SubagentEndReason` ∪ null, scene replay, orbit 10-minute simulation, selection/z/awake, dot rule, gesture click traces; `art/{golden,translucency,cell-edge,dot,body}.test.ts`; `engine.test.ts` (select → `sel` atlas queued, draw z, dot blink with a fake clock and reduced motion); `render`-free `Meadow` route test via `engine.select` calls -- each AC below.
- [ ] `arch-epic-meadow-view.md`, `docs/decisions.md` -- amend AD-86's table (subagent stand-ins, `sub-silent` exists now), AD-88 (coverage and regions count main slimes only), AD-94's table (`subagentScale` default 3); a decisions entry "E05 S2" with deviations, bench figures and bundle delta.

**Acceptance Criteria:**
- Given scripted rosters (snapshot with running and finished subagents, start, silent, asked, flagged, recovered, finished with each `endReason`, resync, parent end, parent removed, project inactive/active), when replayed through `Scene` event by event, then after each event the sub slime ids equal the non-finished subagents of shown, non-leaving parents, new ones start with `sub-in`, and end animations play only for observed finishes.
- Given every `SubagentState` × (`SubagentEndReason` ∪ null), when `mapSubagent` maps it, then exactly one of the six sub animations, each ≥5 frames.
- Given a parent walking at `moveSpeed` 10 and three subagents, when the orbit model runs 36 000 steps of 1/60 s with fixed seeds, then every subagent is within `subagentRadius` of its parent after every step, a free walking step moves exactly `10 × 1.5 / 60` art px, and with `moveSpeed` 0 positions change only through the clamp.
- Given pointer traces, when `gesture.ts` reads them, then down/up within 250 ms and 4 px gives one click and a 300 ms press, a 5 px move or a cancel gives none.
- Given overlapping draws, when `hitTest` runs on body boxes, then a point inside the cell but outside the body hits nothing, the top-most z wins, and dot draws are never returned.
- Given a selection of a main slime or of a subagent, when the draw list is built, then exactly the selected slime uses a `|sel` atlas (once baked), the selected main slime and its subagents have z above every other draw, and a selection of `null` or of a missing id raises and glows nothing.
- Given an asleep session and a fake clock, when it is selected, deselected and the clock runs, then it shows `idle` at once, still `idle` at 9.9 s after deselect, `sleep` by 30 s, and a real state change inside the window shows through normal smoothing.
- Given main slimes with `unseenTurnEndAt`, when the engine draws with a fake clock, then the dot appears only over `idle`/`sleep` slimes, toggles every 600 ms, stays on under reduced motion and disappears when the field becomes null.
- Given the ports and the pages, when `npm run meadow:golden -- --check` runs, then page and port hashes are equal for `main`, `main-sel`, `sub` and `sub-sel` in 12 colours; body alpha 230 at 10% and glow pixels 255; no frame of any atlas touches the cell edge.
- Given `npm run meadow:bench` on the Mac, when it runs with 500 + 500, then 0 violations, every scene slime drawn, ≥120 fps uncapped, p95 frame ≤8 ms, JS p95 ≤4 ms, every bake slot ≤30 ms.
- Given the meadow sources, when `imports.test.ts` runs, then it still passes; the only new non-meadow imports are `router.ts` (in `Meadow.tsx`) and `components/UnseenDot.tsx`'s `hasUnseenUpdate` or an equivalent field check in `model/`.
- Given the real app on the Mac, when the user clicks a slime and a sidebar session, then the same slime glows with sparks, its conversation opens in the sidebar, "Close" clears the glow, subagents come out of busy agents and leave when done.

## Implementation Notes

Built 2026-12-09 on `epic-meadow-view-s2`, tracer-first, tasks in plan order; all 13 tasks done and the stop rule (2,500 hand-written lines before task 7) was not reached, so there is no S2b. Commits: art and goldens; selection, subagents, orbit, dot and gesture; bench and tests; docs. Decisions taken as recommended (empty ground does nothing; the dot over idle and asleep; one build). Deviations, bench figures and the bundle delta are in `docs/decisions.md` "E05 story 2: subagents and selection". Short list: the dot reads `unseenTurnEndAt` by a field check in `model/scene.ts` instead of importing `hasUnseenUpdate`; `summarise` takes the subagent slimes as a second argument; the bench cycles the four live subagent states and finishes two per tick.

## Plan Change Log

## Review Triage Log

## Design Notes

**Size.** About 1,300 production lines (art ~330, model ~420, engine/renderer/Meadow ~280, golden script ~120, bench ~80, strings and CSS ~10) plus ~800 test lines and ~1,900 generated `golden.json` lines; comparable to S1a or S1b, so one build with one review pass. If the build passes 2,500 hand-written lines before task 7, stop at the tracer checkpoint (tasks 1–6 committed) and finish subagents as S2b on the same branch.

**Decisions for the user** (the plan is written with each recommendation; no plan checkpoint, so the build takes the recommendation unless the user says otherwise before pickup):
1. Click on empty meadow ground. Recommended: does nothing (AD-90); the conversation closes with its own "Close". Alternative: an empty-ground click returns to `/` and clears the glow.
2. FB-26 dot on asleep slimes. FB-26 says "above an idle slime"; the sidebar keeps the marker through `asleep`. Recommended: show it over `idle` and `sleep` slimes (a finished agent that fell asleep unseen still has news).
3. One build or two. Recommended: one build (S2), tracer-first, with the stop rule above. Alternative: S2a "Selection, glow and the unseen dot" (tasks 1–6) and S2b "Subagent slimes" (tasks 7–13).

**Technical decisions taken here** (orchestrator, recorded in the build's decisions entry):
- Stand-ins from the user's picks, one per state, choosing self-contained variants (a variant that needs the parent to move is left for story 5's random set): `sub-in` 1, `sub-work` 1, `sub-done` 2, `sub-err` 2, silent subagent round 2 variant 3, `stuck` 1 at subagent size, selected 2. Page 1 `sub-done` 1 ("returns into the parent") and `sub-in` 2 (arc) join in story 5.
- The glow is baked into a separate `sel` atlas per (colour, size), baked on demand for the selected slime only; one or two such atlases exist at a time, so the 30 ms bake budget and texture memory hold. A sprite underlay or a PixiJS filter is not used (AD-83). Until the `sel` atlas is ready the selected slime is raised without glow (one idle slot, usually under a frame).
- Subagent art keeps the page's sizes (`R = 5` inside the same 54×56 cell); `subagentScale` default 3 so subagents look as on the art page; the draw `size` keeps every effective scale integer (`min(subagentScale, s) / s × s`).
- Layout and the 35% coverage rule count main slimes only (AD-88 amended): subagents are small and short-lived, and counting them would relayout and rescale the field on every subagent start.
- Subagents walk only in `sub-work`; in every other state they stand, but the radius clamp still pulls them along with the parent.
- When a subagent is selected, its main slime and siblings are raised with it; only the selected subagent glows.
- The dot is a UI marker matching the sidebar's `UnseenDot`, not slime art: drawn in code with a pixel test, not added to the art page. Its blink ignores the "meadow animates under reduced motion" assumption on purpose: the user asked for a steady dot there (FB-26).
- Click recognition lives in `model/gesture.ts` from the start (AD-91 places it there) with only the click branch, so story 3 extends one state machine rather than replacing a separate click handler.

**Scene additions.** `SceneInput.subagents?: readonly SubStatus[]` (`Pick<SubagentSummary, "sessionId" | "agentId" | "projectId" | "state" | "endReason">`); `StatusSession` adds `unseenTurnEndAt?`. `Slime` gains `kind`, `agentId?`, `parentId?`, `raw` (last raw animation, for the awake release), `awakeUntil?`, `dot`. Subs are processed after mains in `apply` so parent presence is known. `Scene.select(sel, now)` returns whether the selected id or group changed; the engine then rebuilds the draw z values and queues the `sel` atlas.

**Hit.** Boxes are built in the renderer from the last draw list (as now) with `atlas.body`; the engine's `hit` stays `renderer.hit(x, y)` in CSS px of the canvas.

**Bench.** The extra per-frame work is the orbit step and up to 1,500 draws (500 main, 500 sub, dots). If JS p95 exceeds 4 ms, first cache `frameAt` per anim/since tick and skip the orbit step for resting subs before anything structural.

## Verification

**Commands:**
- `npm run build` -- expected: builds and `csp:scan` passes with the unchanged PixiJS allowlist and no `meadow-eager` finding.
- `npm run typecheck && npm run lint` -- expected: clean.
- `npx vitest run packages/web` -- expected: all web tests pass, including the new scene, orbit, selection, gesture, dot, golden, body and cell-edge tests.
- `npm run meadow:golden -- --check` -- expected: no drift; page and port equal for main, main-sel, sub, sub-sel.
- `npm run meadow:bench` -- expected: PASS with 0 violations at 500 + 500 and the AD-95 numbers.
- `npm test` -- expected: full suite green (no real-`claude` e2e: no hook, session host or roster reducer change).

**Manual checks (if no CLI):**
- `npm run dev`, desktop window ≥720 px: click a slime → its conversation opens in the sidebar and the slime glows with sparks above the crowd; "Close" clears it; open a session from the sidebar list → its slime glows; start an agent that runs subagents → small slimes come out, circle it and leave when done; an agent that finishes a turn while its conversation is closed shows a blinking dot until it is opened.

## Auto Run Result

Status: built, awaiting review (not accepted)
Built headless 2026-12-09 on `epic-meadow-view-s2` from `epic-session-roster` 62726bd. Checks green: build with csp:scan, typecheck, biome, contract:check, npm test, `meadow:golden --check` (2,640 hashes, page equals port), `meadow:bench` PASS (990 of 990 drawn, 853 fps, frame p95 2.3 ms, JS p95 2.20 ms, bake max 13.0 ms). The real-`claude` e2e suite was not run (no hook, session host or roster reducer change). One review pass is next; the user accepts the visuals.
