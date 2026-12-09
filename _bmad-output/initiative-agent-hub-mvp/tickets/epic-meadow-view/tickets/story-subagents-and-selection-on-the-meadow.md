---
id: 2
type: story
title: "Subagents and selection on the meadow"
parent: epic-meadow-view
covers: [R5, R6, R11]
after: [1, epic-subagent-watchdog]
refined: true
hitl: false
risk: medium
---

# Subagents and selection on the meadow

## Description

Running subagents come out of their agent's slime as small slimes that move around it within a set radius, show silent and flagged states, and play done or failed when they finish before leaving. Clicking a slime (or opening a session or subagent in the sidebar) selects it: it gets the golden glow, its group is drawn above the crowd, its conversation opens in the sidebar, and an asleep agent shows awake while selected and for 10–30 s after. An idle slime whose session has an unseen update (FB-26) carries a blinking dot in its project colour above it, steady under reduced motion.

It delivers the subagent rows of the scene, status map, smoothing and motion (AD-86, AD-87, AD-89), selection through the URL with the glow and z-order (AD-90), body-sized hit boxes (S1b review low), the subagent art and the selected-glow art ported with goldens (AD-85), the FB-26 meadow dot, and `meadow:bench` at 500 agents plus 500 subagents (AD-95). Subagent animations are stand-ins chosen from the user's FB-14 picks (one variant per state); story 5 adds the random choice among picks.

## Requirements

1. **Subagents come and go with the watchdog's data** (R5; AD-82, AD-86)
   **Given** a scripted roster whose `subagents` (contract `SubagentSummary`) start, turn `silent`, `status_asked`, `flagged_stuck`, recover and finish, replayed event by event through the scene
   **When** each event is applied
   **Then** after every event the subagent slime set equals the subagents that are not `finished` and whose parent session has a main slime; a new one plays `sub-in` once, then its state's animation (`running` → `sub-work`, `silent`/`status_asked` → `sub-silent`, `flagged_stuck` → `stuck` at subagent size, any other value → `sub-work`); a `finished` transition observed live plays `sub-err` when `endReason` is `interrupted` or `session_gone`, else `sub-done`, once, then the slime leaves; a subagent already finished in the first snapshot or across a resync is never drawn; when the parent's slime leaves (end, removal, inactive project) its subagent slimes leave at once; the sidebar keeps listing finished subagents as before.

2. **Subagents stay near their agent, 1.5× faster** (R5; AD-89)
   **Given** one main slime wandering at `moveSpeed` and three subagents with the default `subagentSpeedFactor` 1.5 and `subagentRadius` 28
   **When** the motion model runs 10 simulated minutes at fixed 1/60 s steps
   **Then** after every step each subagent's ground point is within `subagentRadius` of its parent's, a walking subagent moves `moveSpeed × subagentSpeedFactor` art px/s (apart from the clamp that pulls it back), a subagent spawns at its parent and comes out to its `sub-in` end point, and with `moveSpeed` 0 nothing wanders while every subagent still stays within the radius.

3. **Click selects; the glow follows the route** (R6; AD-82, AD-90)
   **Given** the meadow with main and subagent slimes and a recorded pointer trace
   **When** the pointer goes down and up on a slime within 250 ms and 4 px
   **Then** the meadow navigates to `/sessions/<sessionId>` (main) or `/sessions/<sessionId>/subagents/<agentId>` (subagent), the same URLs the sidebar uses; a longer press, a larger move or a click on empty ground navigates nowhere; the hit test uses a body-sized box (not the 54×56 cell) and returns the top-most slime; the unseen-update dot is never a click target.

4. **One selection on both sides** (R6; AD-90)
   **Given** a route that is a session or subagent conversation, reached from the meadow or from the sidebar
   **When** the scene reads it
   **Then** exactly that slime draws with the golden glow (FB-14 pick "Selected" variant 2: steady glow with sparks) over its status animation; any other route (`/`, Settings, Metrics, launch, attention, history) shows no glow; closing the conversation returns to `/` and clears it; a route to a session or subagent with no slime glows nothing.

5. **The selected group is on top** (R6; AD-88, AD-90)
   **Given** a selected main slime (or one of its subagents) standing behind others
   **When** the draw list is built
   **Then** the selected slime, its main slime and all of that main slime's subagents have a higher z than every other slime, keep their ground-y order among themselves, and the hit test picks them first where they overlap others.

6. **Selected means awake** (OQ-E05-5 answer, 2026-12-07)
   **Given** an asleep session (status map `sleep`)
   **When** its slime or its conversation is selected, and later the selection moves away
   **Then** it shows `idle` at once while selected (no hold), keeps `idle` for a seeded 10–30 s after the selection leaves, then shows `sleep`; nothing is sent to the core; a session that wakes for real in that time shows its real animation through normal smoothing.

7. **Unseen update dot** (FB-26)
   **Given** a main slime showing `idle` or `sleep` whose session has `unseenTurnEndAt` set
   **When** the meadow draws
   **Then** a small dot in the project colour stands above the slime, blinking (on 600 ms, off 600 ms), or steady when `prefers-reduced-motion: reduce` matches; the dot disappears when `unseenTurnEndAt` becomes null (seen anywhere in the hub) and is not drawn while the slime shows any other animation.

8. **Subagent and glow art match the art pages** (R9 part; AD-85)
   **Given** the ported art and the art pages' own drawing code (`slime-animations-1.html`; the silent subagent from `slime-animations-2.html`) run against the same pixel buffer
   **When** both draw every frame of the subagent stand-ins (parent removed, subagent placed at the cell point) and every frame of the main and subagent animations with the selected glow, for all 12 palette colours at 10% translucency
   **Then** the hashes equal the committed `golden.json`; glow and effect pixels are opaque; no frame of any atlas (main, subagent, selected) has a pixel on the cell's outer edge.

9. **Smooth at 500 + 500, still no load** (R11; AD-84, AD-95)
   **Given** `npm run meadow:bench` under the exact core policy with 500 main slimes of 12 projects plus 500 subagents with state changes, starts and finishes, one selected session and unseen dots
   **When** it runs
   **Then** no `securitypolicyviolation` fires, every scene slime is drawn, and the uncapped run reaches at least 120 fps with p95 frame ≤8 ms, JS p95 ≤4 ms and every atlas bake slot ≤30 ms; `csp-scan` passes with the unchanged PixiJS allowlist; the import test still shows no API import beyond the three commands (none used) and no fetch, poll or socket.

## Boundaries

- Must not change: the roster store and its reducers, the contract and the core, the sidebar's own rendering and the FB-26 seen rules, `/m/`, the page policy, the PixiJS allowlist count.
- Must not include: pointer capture, lift, shake, slam, the shadow rule and any command (story 3); the Settings → Meadow tab, persistence, other shapes (story 4); the random choice among picked variants, idle alternation, the tool-error animation, a main slime's `appear` (story 5).
- Must not add: a fetch, poll, timer or event to the core; PixiJS filters, `ParticleContainer`, `Assets`, `@pixi/react`.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/epic-meadow-view.md, sections Requirements (R5, R6, R11), Constraints (C1, C4, C7), Notes (selection glow decision)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md, AD-82, AD-85, AD-86, AD-87, AD-88, AD-89, AD-90, AD-95, AD-97, AD-98
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md (subagent states and `endReason`)
- contract — packages/contract/src/v1/watchdog.ts (`SubagentSummary`, `SubagentState`, `SubagentEndReason`), sessions.ts (`Session.unseenTurnEndAt`)
- design — _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html (sel, sub-in, sub-work, sub-done, sub-err, stuck), slime-animations-2.html (silent subagent)
- decisions — docs/decisions.md 2026-12-07 "E05 answers" (selected = awake, silent subagent 3), 2026-12-09 "E05 S1a", "E05 S1b" (as-built engine, 54×56 cell, review lows), 2026-12-09 "FB-26"
- backlog — docs/backlog.md FB-14 (picks), FB-26 (meadow dot)

## Notes

- Decision: 2026-12-09 — refined headless from the entry, the epic, the arch-epic, the user's E05 answers, FB-14 picks, FB-26 and the S1 code on `epic-meadow-view-s1` (e093a73); FB-26's meadow dot is folded in as the backlog says.
- Decision: 2026-12-09 — stand-ins are one of the user's picks per subagent state (variant numbers in the plan); story 5 adds the random choice among all picks, as for main slimes.
- Builds on story 1's branch line after story 1's review fixes land; `tickets.py next` shows it blocked until story 1 is accepted.
