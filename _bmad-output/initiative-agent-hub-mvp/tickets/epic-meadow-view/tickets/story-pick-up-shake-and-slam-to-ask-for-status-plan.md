---
title: 'Pick up, shake and slam to ask for status'
type: feature
ticket: '3'
created: '2026-12-09'
status: ready-for-dev
baseline_revision: '810ab436c85f1386296bfa9e90ea00558958e774'
route: full
route_source: auto
risk: medium
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/tickets/story-pick-up-shake-and-slam-to-ask-for-status.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** Story 2 makes slimes clickable but nothing else. The user cannot pick a slime up, move it, shake it or slam it, and there is no way to ask an agent for its status from the meadow (R7, R8). The renderer's `lift` and `shadow` fields are unused. The three status commands exist in the client but the meadow does not call them.

**Approach:** Extend the story 2 seams.
- `model/gesture.ts` grows the full AD-91 machine.
- A new `model/carry.ts` applies the shadow rule and the leash.
- A new `model/prompt.ts` holds the AD-92 outcome table, the 3 s pending send, the re-check and the cooldown, with an injected command client and a fake clock.
- `art/` ports the lift, shake, slam, land and shadow rows through a wrapper, with goldens.
- The engine draws the lifted slime and its shadow and pauses the walker.
- `Meadow.tsx` wires pointer capture, the bubbles (DOM), Esc and the S key, and builds the command client from the existing `api/sessions.ts` and `api/subagents.ts` functions with the device token.

## Boundaries & Constraints

**Always:**
- Act only through `sendMessage`, `continueSession` and `askSubagentStatus` (`api/sessions.ts`, `api/subagents.ts`), called with `session.authed(...)` from `auth/session.ts`, as the sidebar does. Use one `commandId` per accepted nudge (the `sendCommand` default; its network retry reuses it) (AD-82, AD-92).
- Decide outcomes only from the core's `state`, `steer.message`, `steer.continue`, `origin` and `ask.possible`/`ask.reason`. Re-decide at send time from the current roster.
- `STATUS_PROMPT` is one constant in `model/prompt.ts`, never built from session data (C2, AD-20).
- `model/**` and `art/**` stay pure (no DOM, React, PixiJS, API import). Only `Meadow.tsx` imports the API functions. Every visible string goes through `t()` in `i18n/uk.ts`.
- Art is the page's own drawing code through a documented wrapper, with goldens from the page run through the same wrapper (AD-85, the story 2 precedent).

**Never:**
- A new command, field, event or channel. `takeOver`. A send on click, hover, selection or lift-and-drop. Waking an asleep `origin: plugin` session.
- A change to the contract, the core, `RosterStore`, `/m/`, `CONTENT_SECURITY_POLICY` or the PixiJS allowlist count. No `setInterval`, `localStorage`, PixiJS filters or `ParticleContainer`.
- FB-30 work (walk cycle, which states move, screen-px rounding, end on removal) or story 5 work (random variants, round-2 lift-and-carry variants).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Click | down/up ≤250 ms, ≤4 CSS px on a slime | story 2 click (navigate), no lift | none |
| Lift | held 250 ms, or moved >4 CSS px after down on a slime | `lift-in` once, then `lift`; z + 2e6; walker paused; pointer captured | down on empty ground: nothing |
| Carry | lifted, pointer moves | ground point and height follow by the smoothing step; shadow rule; ground clamped to region (main) or radius (sub) | slime leaves the roster: gesture ends, nothing sent |
| Shake | ≥4 reversals on x or y, each ≥18 CSS px of travel, within 800 ms | `shake` until 300 ms after the last reversal; gesture marked nudged | none |
| Slam | release with down speed ≥900 CSS px/s over the last 80 ms | fall at `FALL_G`, `slam` (bounce + dust), one nudge | none |
| Gentle drop | release without slam speed | fall, `land`, new ground kept; nudge only if shaken | none |
| Cancel gesture | `pointercancel`, Esc while lifted, window blur | gentle landing, no nudge | none |
| Nudge, working | main `working` | bounce only | none |
| Nudge, waiting | main `waiting` | `navigate(attentionPath(newest open of the session))`, else `sessionPath` | none |
| Nudge, idle/asleep with `steer.message` | | bubble "Запитати статус?" for 3 s, then `sessions.sendMessage` | error: bubble with `steerFailureText` |
| Nudge, wakeable | `steer.continue` and `origin !== "plugin"` | bubble "Розбудити «title»?", then `sessions.continue` (up to 30 s, bubble "Буджу…") | error: bubble with `continueFailureText` |
| Nudge, PhpStorm asleep | `steer.continue`, `origin: "plugin"` | bounce, bubble `meadow.bubble.phpstorm` | none |
| Nudge, no channel | any other main | bounce, bubble `steerReasonText(steer.reason)` | none |
| Nudge, subagent askable | `silent`/`flagged_stuck` and `ask.possible` | bubble, then `subagents.askStatus` | error: bubble with `askFailureText` (e.g. `already_asked`) |
| Nudge, subagent other | `running`, `status_asked`, or `ask.possible` false | bounce, bubble `askReasonText(ask.reason)` | none |
| Cancel | "Скасувати", Esc, page hidden within 3 s | nothing sent, no cooldown | none |
| Changed | outcome at 3 s ≠ outcome at nudge | nothing sent, bubble `meadow.bubble.changed` | none |
| Cooldown | nudge within 60 s of a success on that agent | nothing sent, bubble with seconds left | none |
| In flight / bubble open | nudge on that agent | ignored | none |
| Key S | canvas focused, a slime selected | `shake` once, same outcome as a shake | no selection: nothing |

</intent-contract>

## Code Map

Read on `epic-session-roster` at 810ab43 (story 2 merged).

- `packages/web/src/meadow/model/gesture.ts`: `Gesture` with only the click branch (`down`, `move`, `up` → `{kind:"click"}`, `cancel`), `CLICK_MS` 250, `CLICK_SLOP` 4 (CSS px). Extend it; do not replace it.
- `meadow/Meadow.tsx`: pointer handlers (`pointerdown/move/up/cancel/leave`), `engine.hit`/`engine.pick`, `navigate(sessionPath|subagentPath)`, hover class `meadow-canvas-hover`, `engine.select(parseConversationPath(path))`, reduced motion.
- `meadow/engine.ts`: `MeadowEngine`. `#render` builds `SlimeDraw`s (`lift: 0`, `shadow: null` today), with `RAISE` 1e6 for the selected group and the dot draw at z + 0.5. `#motion.step`/`#orbit.step` run in the frame loop. `pick(x,y)` returns `{sessionId, agentId}`. `atlasKey(color, kind, sel)`. One bake per idle slot. `bakeMs`.
- `meadow/model/motion.ts`: `Motion` walkers (`position(id)`, `sync`, `step`). `model/orbit.ts`: `Orbit` (clamp to the radius after every step, `position(id)`). `model/layout.ts`: `Layout.regions` (per project rect), `scale`.
- `meadow/model/scene.ts`: `Slime` (`id`, `kind`, `sessionId`, `agentId`, `anim`, `since`, `leaving`, …), `Scene.apply`/`tick`/`select`. `model/smoothing.ts`, `model/anim.ts` (`frameAt(anim, since, now, speed, sub)`, reads `STAND_IN`/`SUB_STAND_IN`).
- `meadow/render/renderer.ts`: `SlimeDraw {lift, shadow, size, hit, …}`. `render/pixi/index.ts:133`: `y = round(draw.y) − ay·size − lift`. Hit boxes from `atlas.body` for `hit: true` draws (check that they include `lift`).
- `meadow/art/kit.ts`: `Kit` (`slime(o)` with `dx, dy, sy, noShadow, lean, sh, sw, eye, mouth`; `shadow(g, x, y, r)` ported), `CELL`, `sr`. `art/fx.ts`: `SPR` incl. `hand`, `puff`, `spark`. `art/frames.ts`: `STAND_IN`, `FrameSpec {count, fps, page, draw}`. `art/sub-frames.ts`: `SUB_STAND_IN`. `art/bake.ts`: `bakeAtlas({shape, color, translucency, size, sel})`, rows per anim, the `dot` row.
- `packages/web/scripts/meadow-golden.ts`: loads pages 1 and 2 in `node:vm`; subagent rows through a wrapper on `A`; keys `<main|main-sel|sub|sub-sel>|<anim>|<colour>|<frame>`; `--check`.
- `packages/web/scripts/meadow-bench/{bench-main,synthetic-roster,run}.ts`: 500 + 500 with one selection and dots.
- `meadow/imports.test.ts`: allows only `sendMessage`, `continueSession`, `askSubagentStatus` from `api/(sessions|subagents).ts`, and forbids fetch, `WebSocket`, `setInterval`, `Assets`.
- Commands: `api/sessions.ts` `sendMessage(token, sessionId, text)`, `continueSession(token, {sessionId, text})` (30 s timeout); `api/subagents.ts` `askSubagentStatus(token, sessionId, agentId)`; `api/client.ts` `sendCommand` (one `commandId`, retried on network failure), `ApiError {code, details}`, `NetworkError`. `auth/session.ts` `session.authed(fn)`.
- Error and reason texts already in the client: `pages/ConversationPage.tsx` `steerReasonText`, `steerFailureText`; `components/SubagentTree.tsx` `askReasonText`, `askFailureText`; `pages/continueFailure.ts` `continueFailureText`; `components/SessionRow.tsx` `titleLabel` (title fallback).
- Router: `router.ts` `attentionPath(id)`, `sessionPath`, `subagentPath`, `navigate`. `state/roster.ts` `RosterState.attention` (open, oldest first, `sessionId`, `openedAt`).
- Art source: page 1 `GROUPS` `lift` (variants index 0 "Висить за маківку" and 1 "Тягнуть убік"), `shake` (0 "Запаморочення"), `slam` (0 "Ляпас і підскок"), `hand(s, closed)`, `shadow(g, x, y, r)`.

## Tasks & Acceptance

The order is a tracer. Tasks 1–5 give lift, carry, shake, slam and the shadow on the real meadow with no command, which is a usable checkpoint commit. Tasks 6–9 add the prompt flow, then the bench and docs.

**Execution:**
- [ ] `meadow/art/gesture-frames.ts` (new), `art/bake.ts`, `art/frames.ts`: `GestureAnim = "lift-in" | "lift" | "shake" | "slam" | "land" | "shadow"`, with `GESTURE_STAND_IN: Record<GestureAnim, FrameSpec & {force?}>` drawn with the kit's `R` (main 9, sub `sr` 5), so the same spec serves both sizes. Rows (R9 part, AD-85, FB-14 round-1 picks):
  - `lift-in`: page 1 `lift` variant 1, frames 1–3, 6 fps, forced `dx = dy = 0`, `noShadow`.
  - `lift`: page 1 `lift` variant 2, 8 frames, 6 fps, forced `dx = dy = 0`, `noShadow`; the lean and the hand are kept, so it sways in the hand.
  - `shake`: page 1 `shake` variant 1, 6 frames, 10 fps, forced `dy = 0`, `noShadow`; the page's ±dx jitter is kept.
  - `slam`: page 1 `slam` variant 1, 8 frames, 8 fps, verbatim, with the page's own ground shadow.
  - `land`: the same variant, frames 5–7, verbatim.
  - `shadow`: one frame of the ported `shadow(g, cx, gy, R)`.

  `force` is applied by a kit option (`kit.force = {dx?, dy?, noShadow?}` overriding those keys of every `slime()` call of the frame). Every atlas kind (`main`, `main|sel`, `sub`, `sub|sel`) gains the six rows, so `main` is 16 rows (432×896).
- [ ] `packages/web/scripts/meadow-golden.ts`, `meadow/art/golden.json`: the gesture rows run the page variant through the same `force` wrapper on `A` (override `dx`/`dy`/`noShadow` in `A.slime`'s options), with the frame subsets as above. The shadow row runs the page's `shadow()` at the cell point. Keys stay `<kind>|<anim>|<colour>|<frame>`. Extend the cell-edge test to the new rows (AD-85).
- [ ] `meadow/model/gesture.ts`: the AD-91 machine on the story 2 class. States `idle → pressed → lifted → falling → idle`. Inputs are CSS px with timestamps.
  - `down(x, y, t, onSlime)`: `pressed` only when on a slime.
  - `move(x, y, t)`: `pressed` becomes `lifted` past `CLICK_SLOP`.
  - `tick(t)`: `pressed` becomes `lifted` at `HOLD_MS` 250.
  - `up(x, y, t)`: a click as today, else `release {slam: boolean}`.
  - `cancel()` and `escape()`: a gentle release.

  Shake detector: per axis, a reversal counts after ≥`SHAKE_TRAVEL` 18 CSS px of travel in the previous direction; ≥`SHAKE_REVERSALS` 4 reversals inside `SHAKE_WINDOW_MS` 800 gives `shaking` until `SHAKE_HOLD_MS` 300 after the last one, and marks the gesture `nudged`. Slam: a down speed ≥`SLAM_SPEED` 900 CSS px/s from the samples of the last `SLAM_WINDOW_MS` 80. Events: `click | lift | shake | release | cancel`. `release` and the landing report `nudge: shaken || slam`. Exactly one nudge per gesture (R7, AD-91, amended units).
- [ ] `meadow/model/carry.ts` (new): pure carry state per lifted slime (`start(ground {x,y}, pointer {x,y}, scale)`, `move(pointer)`, `step(dt, liftHeight, clamp)`). Responsibilities:
  - Keep the grab offset (pointer minus slime at the press), so the slime never snaps to the cursor.
  - Apply the target foot `y` through a smoothing step of `CARRY_EASE` 1/3 per 1/60 s step, so there is no jump (FB-14 "never jumps up at once").
  - Apply the shadow rule with `liftHeight`, then the `clamp` callback on the ground point (region rect for a main slime, the disc of `subagentRadius` around the parent's ground for a subagent, then the field).
  - Expose `ground {x, y}` and `height`. When the slime's foot is pulled outside the clamp, it hangs above the clamped ground (a leash), never beyond.

  The fall: `height` drops with `FALL_G` 600 art px/s² to 0, then reports `landed`.
- [ ] `meadow/engine.ts`, `model/motion.ts`, `model/orbit.ts`, `model/scene.ts`, `meadow/Meadow.tsx`, `styles.css`: wire the gesture to the engine and the page (R7, AD-90, AD-91).
  - Engine API: `beginLift(id, pointer)`, `moveLift(pointer)`, `shake(on)`, `endLift({slam})`, `cancelLift()`, all in CSS px. The engine converts with `layout.scale`.
  - Walkers: `Motion.hold(id, on)` and `Orbit.hold(id, on)` pause a walker. `Motion.place(id, x, y)` and `Orbit.place(id, x, y)` set the new ground on landing. Wandering resumes from there, and the home becomes the drop point.
  - While a main slime is lifted, its subagents keep orbiting its ground point.
  - Gesture overlay: `Slime.gesture?: {anim, since}` overrides the shown status animation (`lift-in` → `lift`, `shake`, then on landing `slam` or `land`) and clears when that row has played. Smoothing keeps running underneath.
  - Draws: the lifted slime at z + 2e6 with `lift = height` (scaled for subagents by `size`), plus a shadow draw `h:<id>` (`anim: "shadow"`, `hit: false`, z = slime z − 0.5) while lifted or falling. Drop the unused `SlimeDraw.shadow` field.
  - Hit boxes include `lift`.
  - Meadow: `setPointerCapture` on a down on a slime, and `releasePointerCapture` on up or cancel. A `requestAnimationFrame`-free `tick` comes from the engine frame (the engine calls `gesture.tick(now)`). Classes `meadow-canvas-hover` (`cursor: grab`) and `meadow-canvas-lifting` (`cursor: grabbing`).
  - `pointerleave` no longer cancels a captured gesture. `blur` and Esc put the slime down.
- [ ] `meadow/model/prompt.ts` (new): `STATUS_PROMPT` (the approved text, verbatim) and `decide(target, roster): Outcome`. The `Outcome` kinds are `bounce`, `open {path}`, `send {command: "message" | "continue" | "ask"}`, and `refuse {reason: {kind: "steer" | "ask" | "phpstorm", code}}`, per the AD-92 table and the matrix. `roster` is a narrow `PromptRoster` with `Pick`ed fields of `Session`, `SubagentSummary` and `AttentionSummary`.

  `PromptQueue({commands, clock})`:
  - `nudge(target, roster, now)` returns the outcome and opens a `pending {key, kind, until: now + 3000}`. The key is `s:<sessionId>` or `a:<sessionId>:<agentId>`.
  - `cancel(key)` and `cancelAll()`.
  - `tick(now, roster)`: at `until`, re-decide; same send → call the injected `commands.message|continue|ask` once, set `inFlight`, and on resolve set `cooldownUntil = now + 60 000` and the state `asked`; on reject the state is `failed {error}`; anything else → `changed`.
  - `view()`: the open bubbles for the UI.
  - Ignore a nudge while a bubble is open or a send is in flight. A nudge during the cooldown returns `cooldown {secondsLeft}`.

  No timers: the engine frame drives `tick`, and `visibilitychange` to hidden calls `cancelAll` (R8, AD-92, C2).
- [ ] `meadow/Meadow.tsx`, `meadow/Bubbles.tsx` (new), `meadow/engine.ts`, `src/command-text.ts` (new), `i18n/uk.ts`, `styles.css`: the page side of the prompt (R8, AD-92, AD-97).
  - Commands: `commands` built from `sendMessage`, `continueSession`, `askSubagentStatus` with `session.authed`. `roster.getState()` gives the `PromptRoster`.
  - On a landing nudge: an `open` outcome calls `navigate`. A `bounce` outcome needs no extra animation: the `slam`/`land` row is the bounce.
  - Bubbles: DOM elements absolutely placed over the slime from `engine.screenPoint(id)`, computed at open and on resize. The slime stands still while its bubble is open (`Motion.hold`/`Orbit.hold`).
  - Each bubble shows its text, a 3 s shrinking bar (CSS animation, none under reduced motion) and a `<button>` "Скасувати". The container has `aria-live="polite"`. A document `keydown` Esc listener is attached only while a send bubble is open.
  - Lifetimes: info bubbles (reason, cooldown, changed, asked, error) close after 3 s, 5 s for an error.
  - Text helpers: move `steerReasonText`/`steerFailureText` (ConversationPage) and `askReasonText`/`askFailureText` (SubagentTree) into `src/command-text.ts`, and re-export them from the old modules so no other import changes. The meadow imports `command-text.ts` and `pages/continueFailure.ts`, never `ConversationPage.tsx`.
  - Strings: `meadow.bubble.ask`, `.wake` (`{title}`), `.cancel`, `.sending`, `.waking`, `.asked`, `.changed`, `.cooldown` (`{seconds}`), `.phpstorm`, `meadow.keyHint`.
- [ ] `meadow/Meadow.tsx`: the keyboard nudge (checkpoint 1; drop this task if the user says no). The canvas gets `tabIndex={0}` and `aria-keyshortcuts="S"`, and its `aria-label` adds `meadow.keyHint`. A `keydown` with `e.code === "KeyS"` and no modifiers, while a slime is selected (route), plays `shake` once on it (engine `nudgeSelected()`) and runs the same nudge path. A `:focus-visible` ring goes on the canvas (AD-97).
- [ ] `packages/web/scripts/meadow-bench/bench-main.ts`, `run.ts`: after the warm-up, `engine.beginLift` on `session-1`. Move it in a 600 ms sine with shake reversals for 2 s, release with a slam, and repeat once a second. The gate is unchanged, and the bake gate covers the larger atlases (R11, AD-95).
- [ ] Tests:
  - `model/gesture.test.ts`: recorded traces for click, hold-lift, drag-lift, shake (3 reversals: none; 4 within 800 ms: one; 4 over 900 ms: none; 17 px travel: none), slam (900 vs 850 px/s), shake then slam (one nudge), cancel, and a down on empty ground.
  - `model/carry.test.ts`: the shadow rule over the trace in requirement 2, the smoothing bound, the region and radius leash, the fall time.
  - `model/prompt.test.ts`: every matrix row with a fake command client and a fake clock; cancel, Esc, hidden; re-check `changed`; one call per accepted nudge, with the `commandId` count from a fake `sendCommand` in one integration-style test of the commands adapter; cooldown 59.9 s vs 60 s; in-flight and open-bubble ignore; `STATUS_PROMPT` equality and no other text.
  - `engine.test.ts`: the lifted draw z, `lift`, the shadow draw, a walker held, the drop point kept, the gesture overlay ending.
  - `art/atlas.test.ts`: the new rows and the cell edge.
  - `imports.test.ts`: the title updated (the three names are now used).
  - `Bubbles` render test with `renderToStaticMarkup`: button, `aria-live`, strings.
- [ ] `arch-epic-meadow-view.md`, `docs/decisions.md`:
  - Amend AD-91: the hand thresholds are in CSS px (`SHAKE_TRAVEL` 18, `SLAM_SPEED` 900 CSS px/s = 6 art px and 300 art px/s at the default scale 3). A slam is speed only; a drop from height lands gently. The nudge comes on landing. The ground is clamped as a leash.
  - Amend the AD-86 note: the gesture rows and the separate shadow draw.
  - Amend AD-97: the S key.
  - Add a decisions entry "E05 story 3" with the deviations, bench figures and bundle delta.

**Acceptance Criteria:**
- Given gesture traces, when `Gesture` reads them, then click, lift, shake and slam are each recognised exactly as in story requirement 3. A shake followed by a slam gives one nudge, and a plain lift-and-drop, a slow drag, a cancel and Esc give none.
- Given the requirement 2 trace with `liftHeight` 12, when `carry` steps it, then `g` and the height match the rule after every sample, and the shadow x equals the slime x.
- Given a lift start, when the next frames are drawn, then the height starts at 0 and each 1/60 s step covers at most 1/3 of the remaining distance. The ground point never leaves the region (main slime) or the radius (subagent).
- Given each roster case of the matrix and a nudge, when `PromptQueue` runs with a fake clock to 3 s, then the outcome, the bubble and the command calls match the matrix: exactly one call for each send row and none otherwise.
- Given a pending send, when Cancel, Esc or a hidden page comes before 3 s, then there are no calls and no cooldown. When the roster changes so that `decide` differs at 3 s, then there are no calls and the bubble is `changed`.
- Given a successful send, when the same agent is nudged at +59.9 s and at +60 s, then the first sends nothing and shows the seconds left, and the second opens a new bubble.
- Given a send that rejects with `ApiError("channel_busy")`, when the bubble shows, then it reads `steerFailureText` with the code and no cooldown starts.
- Given any main send, when the command is built, then its text equals `STATUS_PROMPT` byte for byte.
- Given a focused canvas and a selected slime, when S is pressed, then the slime plays `shake` and the outcome flow runs. With no selection, nothing happens.
- Given the ports and page 1, when `npm run meadow:golden -- --check` runs, then page and port hashes are equal for the six gesture rows in `main`, `main-sel`, `sub` and `sub-sel` in 12 colours, and no frame touches the cell edge.
- Given `npm run meadow:bench` on the Mac, when it runs with 500 + 500 and one lifted, shaken and slammed slime, then there are 0 violations, ≥120 fps uncapped, frame p95 ≤8 ms, JS p95 ≤4 ms, and every bake slot ≤30 ms.
- Given the meadow sources, when `imports.test.ts` runs, then only the three allowed API names are imported (from `Meadow.tsx`), with no fetch, socket or `setInterval`.
- Given the real app on the Mac with a sandbox agent, when the user lifts, carries, shakes and slams slimes, then the slime follows smoothly with its shadow. An idle agent gets the bubble and, after 3 s, the status question in its conversation. Cancel sends nothing, and a working agent only bounces.

## Implementation Notes

Built 2026-12-09 on `epic-meadow-view-s3` in one build, tracer-first (checkpoint commit after tasks 1-5, then the prompt flow). The full list of deviations is in `docs/decisions.md` "E05 story 3: pick up, shake and slam". In short:

- The user's checkpoint answers override the plan: no S key (the keyboard task, `aria-keyshortcuts`, the focus ring and `meadow.keyHint` are not built), round-1 stand-ins, a slam is speed only, a dropped slime stays where it landed.
- Baseline 810ab43 is in the base; FB-30's motion changes (`gaitOf`, screen-pixel positions, still states) were adapted to: `Motion.place`/`Orbit.place` set the dropped walker and a still slime stays while an `idle` one wanders from the drop point.
- The engine owns the gesture machine and the carry; the overlay for `slam`/`land` lives in the engine; the walkers take a held-id set; `draw.lift` is unscaled by `size`; the shadow row exists only in the plain atlases.
- `command-text.ts` holds the moved steer and ask texts; `meadow/commands.ts` is the only caller of the three client commands.

## Plan Change Log

- 2026-12-09 (build, user's checkpoint answers): task "keyboard nudge" and requirement 7's S key dropped; requirement 7 keeps the accessible bubbles (live region, cancel button that keeps focus). The AD-97 amendment says "no keyboard nudge" instead of adding the S key.

## Review Triage Log

## Design Notes

**Size.** About 1,100 production lines:

| Area | Lines |
|---|---|
| Art and wrapper | ~120 |
| Gesture | ~170 |
| Carry | ~110 |
| Prompt | ~200 |
| Engine, motion and orbit hooks | ~170 |
| `Meadow.tsx` and `Bubbles.tsx` | ~200 |
| Text helpers move | ~0 net |
| Golden script | ~60 |
| Bench | ~40 |
| Strings and CSS | ~50 |

On top of that come ~900 test lines and ~1,700 generated `golden.json` lines. That is smaller than story 2, so this is **one build** with one review pass. Stop rule: if the build passes 2,500 hand-written lines before task 6, stop at the tracer checkpoint (tasks 1–5 committed: lift, carry, shake, slam with art and no commands) and finish the prompt as S3b on the same branch.

**Relation to FB-30.** FB-30's engine changes touch the same files: screen-px rounding in `render/pixi/index.ts`, which states move in `motion.ts`, and end on removal in `scene.ts`. Whichever lands second rebases. This story only adds `hold`/`place` to the walkers and never decides which states wander. A carried slime is not wandering by definition.

**Technical decisions taken here** (orchestrator; recorded in the build's decisions entry):
- **Hand thresholds in CSS px.** The auto scale (AD-88) changes from 3 to 1 as agents are added, and a gesture must feel the same at every scale. The values are 18 px of travel and 900 px/s, equal to AD-91's 6 art px and 300 art px/s at the default scale 3. AD-91 is amended.
- **The nudge comes on landing**, not when the shake is first detected, so the bubble appears over a slime standing on the ground and a shake that ends in a slam is naturally one nudge.
- **Carry is a leash.** The ground point (shadow) is clamped to the project's region, or to the subagent's radius around its parent, on every step. When the pointer goes farther, the slime hangs at the edge. A drop therefore never jumps, and AD-91's "clamped into its region" holds during the carry, not only on release.
- **Subagents** can be lifted, shaken and slammed like main slimes (the approved rule asks a subagent through its main session). Their gesture rows are the same art at `sr`. Stand-in caveat for story 5: the hand sprite is not scaled down for subagents.
- **Stand-in art** is the round-1 picks that FB-14 names ("Lifted 1 + 2 combined", "Shaken 1", "Slammed 1"): `lift-in` from variant 1, `lift` from variant 2, with the pointer providing the motion the page loops bake in. Round 2's three lift-and-carry variants are 24-frame showcase loops whose height and path are baked per frame. Story 5 ports them (as a pointer-driven pose or chosen at random per lift) with the other picks, so S3 keeps the "stand-in, then picks" rule that S1 and S2 followed. This is checkpoint 2.
- **The shadow is a separate draw** of the ported `shadow()`. The held rows suppress the page's ground shadow through `force.noShadow`. Landed rows keep the page's own shadow, so a slime standing still looks the same as before.
- **One `commandId` per accepted nudge**, through `sendCommand`'s default, which re-sends the same id after a network failure, so the core deduplicates. The model allows one in-flight send per agent and checks the cooldown before opening a bubble. There is no client-side retry beyond the client's own.
- **Hidden page cancels pending bubbles.** The frame loop stops while hidden (AD-95), and a send the user cannot see is not sent. Esc cancels every open send bubble.
- **Bubbles do not steal focus.** The pointer user keeps their place, the `aria-live` region announces the bubble, and the button is reachable by Tab.
- **Several bubbles may be open** at once, one per agent, each with its own 3 s timer. Most are short info bubbles.
- **Text helpers move** to `src/command-text.ts` (re-exported from the old places), so the lazy meadow chunk does not pull in `ConversationPage.tsx`.
- **Atlas growth.** Six rows on every atlas kind give ~28 more frames per bake, an estimated 13 to ~19 ms on the Mac, within 30 ms. If the bench shows any bake slot over 30 ms, move the gesture rows into a separate `…|grab` atlas per colour and size, baked on the first press on a slime of that colour (a lift starts 250 ms after the press, enough for one idle slot).

**Not settings.** The 3 s window, the 60 s cooldown and the hand thresholds are constants (AD-92: user-approved rules). `liftHeight` stays the only gesture setting (AD-94), and story 4's tab exposes it.

## Plan checkpoint: the user decides before the build

The plan is written with each recommendation. The build waits for the user's answers.

1. **Keyboard nudge.** The 2026-12-07 rule says only shake and slam send a prompt, and AD-97 leaves keyboard access to the sidebar. Recommended: allow the S key on the focused meadow as a keyboard shake of the selected slime. It gets the same bubble, cancel and cooldown, so it is accessible without a mouse. Alternative: no keyboard nudge. Keyboard users then type a message in the conversation, and for subagents use E04's "Запитати статус" button.
2. **Lift-and-carry art in S3.** Recommended: the round-1 stand-ins (lift 1 + 2 as one motion, the pointer drives height and path). Round 2's three picked variants come in story 5 with the random choice. Alternative: port round 2 now (larger art task, the 24-frame loops reworked into pointer-driven poses).
3. **What counts as a slam.** Recommended: only a fast downward throw (≥900 CSS px/s at release). Lifting high and letting go just lands, so carrying a slime never asks anything. Alternative (AD-91 as written): a drop from the full lift height also counts as a slam.
4. **Where a carried slime stays.** Recommended: where it was dropped (its new home in its project's area; a subagent within its radius), wandering from there. Alternative: it walks back to its old home after landing.
5. **One build.** Recommended: one Sonnet build, tracer-first, with the stop rule above. Alternative: S3a "Pick up, shake and slam" (tasks 1–5) and S3b "Ask for status" (tasks 6–9).

## Verification

**Commands:**
- `npm run build`: builds, and `csp:scan` passes with the unchanged PixiJS allowlist and no `meadow-eager` finding.
- `npm run typecheck && npm run lint`: clean.
- `npx vitest run packages/web`: all web tests pass, including the gesture, carry, prompt, engine, atlas, bubble and import tests.
- `npm run meadow:golden -- --check`: no drift, and page equals port for the gesture rows.
- `npm run meadow:bench`: PASS with 0 violations at 500 + 500 with the lifted slime, within the AD-95 numbers.
- `npm test`: the full suite is green. The real-`claude` e2e is not run: there is no hook, session host or roster reducer change, and the commands are covered by the E02 and E04 e2e (AD-98).

**Manual checks (if no CLI):**
- `npm run dev` on a desktop window ≥720 px:
  - Hold a slime: it rises smoothly in a hand with a shadow, can be carried within its project's area, and lands where dropped.
  - Shake it: dizzy stars. Throw it down: it bounces with dust.
  - On an idle sandbox agent, the bubble appears, Cancel sends nothing, and letting it run sends the status question (it shows in the conversation).
  - A second nudge within a minute says how long to wait. A working agent only bounces.
  - A waiting agent opens its request. An asleep hub agent asks "Розбудити …?"; an asleep PhpStorm one says to open it in PhpStorm.
  - Tab to the meadow with a slime selected and press S.

## Auto Run Result

Status: built, not accepted (awaiting review and the user's feel check in story 5).

Checks on `epic-meadow-view-s3`: `npm run build` (with `csp:scan`), `npm run typecheck`, `npx biome check .`, `npm run contract:check` (schema unchanged), `npm test` (2269 passed, 62 skipped), `npm run meadow:golden -- --check` (no drift, 4,008 hashes, page equals port). The e2e was not run.

`npm run meadow:bench` (500 + 500, a scripted hand lifts, shakes and slams `session-1` once a second): PASS, 0 violations, 849 fps, frame p95 2.3 ms, JS p95 2.20 ms, bake max 17.2 ms over 25 atlases, 5 lifts and 5 slams. Info: 6x CPU throttle 326 fps, frame p95 5.0 ms, JS p95 4.40 ms, bake max 90.3 ms (throttled); 1000 + 1000: 829 fps, JS p95 1.9 ms.

Bundle: lazy `Meadow` chunk 36.04 kB to 50.66 kB (gzip 19.47); `meadow-pixi` and eager `main` unchanged.
