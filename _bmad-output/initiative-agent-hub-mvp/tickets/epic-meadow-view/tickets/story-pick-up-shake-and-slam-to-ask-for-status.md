---
id: 3
type: story
title: "Pick up, shake and slam to ask for status"
parent: epic-meadow-view
covers: [R7, R8]
after: [2]
refined: true
hitl: false
risk: medium
---

# Pick up, shake and slam to ask for status

## Description

The user holds the left button on a slime to lift it. It hangs in a hand and follows the pointer smoothly, never jumping, while a light shadow marks its height by the FB-14 rule. The user can carry it to another spot in its project's area (a subagent stays within its radius), shake it in the air, or throw it down so it bounces. A shake or a slam is a nudge. A nudge on an idle agent asks it for its status, and a nudge on an asleep agent wakes it with that question (not for PhpStorm sessions). For a silent or flagged subagent the ask goes through its main session. Every send waits behind a 3 s "Cancel" bubble and goes at most once a minute per agent. A working agent only bounces. An agent waiting on the user opens its request. Any other agent bounces, and a short bubble says why.

It delivers the AD-91 gesture model (lift, carry, shake, slam, land) on the story 2 `Gesture` machine, the shadow rule and the lifted z-order, the lift, shake and slam stand-in art with goldens, the AD-92 prompt model with the outcome table, the cancel bubble, the re-check at send and the cooldown, and the wiring to the three existing commands. It also adds a keyboard nudge for the selected slime (plan checkpoint 1). Story 5 holds the user's feel check, a real idle agent answering, and the random choice among the picked lift-and-carry variants of round 2.

## Requirements

1. **Lift, carry and land** (R7; AD-91)
   **Given** a recorded pointer trace that presses on a slime and then holds 250 ms, or moves more than 4 CSS px
   **When** the gesture model and the engine read it
   **Then** the slime is lifted exactly once. It plays `lift-in` once, then `lift`, and is drawn above every other slime (z + 2e6). Its ground point and height follow the pointer through a smoothing step, so the first frame after the lift shows height 0 and no frame rises more than 1/3 of the remaining distance. Its ground point stays inside its project's region (main slime) or within `subagentRadius` of its parent (subagent) for the whole carry. On release without a slam it falls to its shadow point, plays `land` and stays there: wandering resumes from the new spot. No click, navigation or command comes from a lift. A press on empty ground lifts nothing. `pointercancel`, Esc while lifted, or the slime leaving the roster puts it down gently with no nudge.

2. **The shadow follows the FB-14 rule** (R7; AD-91)
   **Given** a lifted slime with `liftHeight` 12 and a pointer trace that goes up past the threshold, sideways, down below the start and back up
   **When** each sample is applied
   **Then** the shadow's x equals the slime's x on every sample. With `g` the shadow y and `y` the slime's foot y (screen y grows downward): `g` starts at the ground; if `y < g − liftHeight` then `g = y + liftHeight`; if `y > g` then `g = y`; otherwise `g` stays. The draw height is `g − y`. The shadow is a separate non-hittable draw under the slime, and the held art draws no ground shadow of its own.

3. **Shake and slam are one nudge each** (R7; AD-91)
   **Given** pointer traces of a lifted slime
   **When** the model reads them
   **Then** at least 4 horizontal (side-to-side) reversals, each after a travel of at least 18 CSS px, within 800 ms is a shake: the slime plays `shake` until 300 ms after the last reversal. A release while the pointer moves down at least 900 CSS px/s (over the last 80 ms) is a slam: the slime falls, plays `slam` (bounces) and the dust shows. A release from height without that speed is a gentle landing (requirement 1). Each gesture that was shaken, slammed or both emits exactly one `nudge` on landing. A plain lift-and-drop, a slow drag or a click emits none. The thresholds are constants in `model/gesture.ts`. Only `liftHeight` is a setting.

4. **Outcome per status** (R8; AD-92)
   **Given** a nudge on a slime and a fake command client, for each row of the outcome table read from the current roster (first match wins)
   **When** the prompt model decides
   **Then** the result for each case is:
   - Main `working`: bounce only. Nothing is sent and no bubble shows.
   - Main `waiting`: navigate to the session's newest open attention request (`/attention/<id>`), else to its conversation. Nothing is sent.
   - Main `idle` or `asleep` with `steer.message`: a "Запитати статус?" bubble, then one `sessions.sendMessage {sessionId, text: STATUS_PROMPT}`.
   - Main with `steer.continue` whose `origin` is not `plugin`: a "Розбудити «title»?" bubble, then one `sessions.continue {sessionId, text: STATUS_PROMPT}`.
   - Main asleep with `origin: plugin`: a bounce and a short bubble "open it in PhpStorm". Nothing is sent.
   - Any other main slime: a bounce and a short bubble with the `steer.reason` text. Nothing is sent.
   - Subagent `silent` or `flagged_stuck` with `ask.possible`: a bubble, then one `subagents.askStatus {sessionId, agentId}`.
   - Any other subagent: a bounce and a short bubble with the `ask.reason` text. Nothing is sent.

   The decision keys only on the core's `state`, `steer.message`, `steer.continue`, `origin` and `ask.possible`, never on the meadow's own reading of holders.

5. **Cancel, re-check, cooldown, no double sends** (R8; AD-92)
   **Given** a nudge that opened a send bubble, and a fake clock
   **When** the user presses the bubble's "Скасувати" or Esc within 3 s, or the page is hidden
   **Then** nothing is sent and no cooldown starts.
   **When** 3 s pass instead
   **Then** the outcome is decided again from the current roster. If it is no longer the same send, nothing is sent and the bubble says the status changed. Otherwise exactly one command goes out with one `commandId` (the client's network retry reuses it). While it is in flight, further nudges on that agent do nothing. On success the bubble says "Запитано" and a 60 s cooldown starts for that agent (per agent id, per device, in memory). A nudge during the cooldown sends nothing and the bubble names the seconds left. On an error the bubble shows the core's error text with its code, and no cooldown starts. A nudge on a slime whose bubble is open does nothing. The slime stands still while its bubble is open.

6. **The prompt text is fixed** (C2; AD-20, AD-92; OQ-E05-4)
   **Given** any accepted nudge on a main slime
   **When** the command is built
   **Then** its text is exactly the `STATUS_PROMPT` constant in `meadow/model/prompt.ts`: "Перевірка статусу з хабу: який твій статус і статус твоїх субагентів? Чи всі зараз працюють? Чи є застряглі? Відповідай коротко." No session content, title or other field is added. A subagent ask carries no text from the meadow (E04's fixed text, in the core).

7. **Keyboard nudge and accessible bubbles** (AD-97; plan checkpoint 1)
   **Given** the meadow canvas focused by Tab and a slime selected through the route
   **When** the user presses the S key (physical key, so it works on the Ukrainian layout, no modifiers)
   **Then** the selected slime plays `shake` once and gets the same outcome as a shake. With no selection, S does nothing. Bubbles are DOM elements in an `aria-live="polite"` region. The cancel control is a focusable `<button>` that keeps focus where it was. Esc cancels every open send bubble. Every bubble string, and the canvas hint for the key, comes from `i18n/uk.ts`.

8. **Lift, shake and slam art match the art page** (R9 part; AD-85)
   **Given** the ported gesture rows and the page's own drawing code (`slime-animations-1.html`) run through the same wrapper
   **When** every frame of `lift-in`, `lift`, `shake`, `slam`, `land` and the shadow is drawn, for main and subagent size, plain and selected, in all 12 colours at 10% translucency
   **Then** the hashes equal the committed `golden.json`, and no frame of any atlas has a pixel on the cell's outer edge.

9. **Still smooth, still no load** (R11; AD-84, AD-95)
   **Given** `npm run meadow:bench` at 500 + 500 with one slime lifted and shaken through the engine API, plus the story 2 scenario
   **When** it runs
   **Then** no `securitypolicyviolation` fires, the AD-95 numbers hold (≥120 fps uncapped, frame p95 ≤8 ms, JS p95 ≤4 ms, every bake slot ≤30 ms), and `csp-scan` passes with the unchanged PixiJS allowlist. The import test shows the meadow imports only `sendMessage`, `continueSession` and `askSubagentStatus` from the API, and no fetch, poll, socket or `setInterval`.

## Boundaries

- Must not change: the contract and the core (no new command, field or event), the roster store and its reducers, the E04 ask rules and text, `/m/`, the page policy, the PixiJS allowlist count, how the sidebar sends messages.
- Must not include: the random choice among the round-2 lift-and-carry variants and the other picked variants, a walk cycle, or which states move (FB-30 and story 5). Also out: the Settings → Meadow tab and shapes (story 4), and `sessions.continue` with `takeOver`.
- Must not add: a meadow-only command or channel, a send on selection, hover or click, a timer to the core, PixiJS filters or `ParticleContainer`.

## References

- parent: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/epic-meadow-view.md`, sections Requirements (R7, R8), Constraints (C1, C2, C4)
- architecture: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md`, AD-82, AD-85, AD-86, AD-90, AD-91, AD-92, AD-95, AD-97, AD-98
- architecture: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md` (AD-66 manual ask, `AskReason`)
- contract: `packages/contract/src/v1/sessions.ts` (`Session.steer`, `origin`, `state`), `steer.ts` (`SteerCapabilities`), `watchdog.ts` (`SubagentSummary.ask`, `AskReason`), `attention.ts` (`AttentionSummary.sessionId`, `openedAt`)
- design: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html` (`lift` variants 1 and 2, `shake` 1, `slam` 1, `shadow`), `slime-animations-2.html` (`lift` round 2, for story 5)
- decisions: `docs/decisions.md` 2026-12-04 "Slimes are interactive; rules for the status prompt", 2026-12-07 "E05 answers" (prompt text, only the shake and slam gestures send, wake rule, lift-and-carry picks), 2026-12-09 "E05 story 2", "User answers on E05 story 2; FB-30 meadow polish"
- backlog: `docs/backlog.md` FB-14 (picks, shadow rule, prompt rules), FB-30 (movement polish)

## Notes

- Decision: 2026-12-09. Refined headless from the entry, the epic, AD-91/AD-92, the user's E05 answers, FB-14 and the story 2 code on `epic-session-roster` 810ab43. OQ-E05-4 and OQ-E05-5 are answered (decisions 2026-12-07). "Stuck" in the 2026-12-04 rule now means a flagged subagent, since a main slime is never stuck.
- Decision: 2026-12-09 (orchestrator, AD-91 amended in the build). Hand thresholds are in CSS px, not art px, so the gesture feels the same at every auto scale. A slam needs downward speed: a drop from full height without a throw lands gently, so carrying a slime never asks anything (plan checkpoint 3).
- Plan checkpoint: the user approves the plan and answers its checkpoint list before the build.
