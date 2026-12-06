---
type: epic
title: "Meadow view"
parent: initiative-agent-hub-mvp
covers: [R5]
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - docs/backlog.md
  - docs/decisions.md
  - _bmad-output/research-meadow-rendering/research-meadow-rendering.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/contract.yaml
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-shapes-2.html
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html
after: []
refined: true
risk: medium
---

# Meadow view

## Description

E05: the hub's main screen becomes a 2D pixel meadow where every agent is a slime in its project's colour and shape and every running subagent a small slime around it, animated by what the agent is doing. The sidebar stays on its left with the projects and their agents; a conversation, settings and metrics open in the sidebar over that list while the meadow stays in view. The meadow is one more view over the core's existing snapshot and events (INV-1, AD-16); its only actions are the existing select, send, continue and status-ask commands. Scope comes from the [PRD epic map](../../prd-agent-hub-mvp/prd-agent-hub-mvp.md#e05--meadow-view-later), the user's FB-14 requirements and art decisions ([backlog](../../../../docs/backlog.md), [decisions](../../../../docs/decisions.md)), FB-12 and FB-18, and the [rendering research](../../../research-meadow-rendering/research-meadow-rendering.md); the [E05 arch-epic](arch-epic-meadow-view/arch-epic-meadow-view.md) binds every story.

## Outcome

The user reads the state of every agent at a glance on a living map instead of a page of status panels, and can nudge an idle, sleeping or stuck agent by picking up its slime (moves no OKR directly; must not cost OKR-4 freshness or the hub-load counter-metric).

## Requirements

- R1 (FB-14; decisions.md 2026-12-06 "meadow is the main screen"): Main screen — the meadow fills the hub window's main area with the sidebar on its left listing projects and their agents; a session's conversation, Settings and Metrics open in the sidebar over the list and the meadow stays in view; closing them brings the list back. Met when every desktop route except the full-page artifact viewer and pairing page renders the meadow beside the sidebar, and opening and closing a conversation, Settings and Metrics swaps only the sidebar content.
- R2 (parent R5; PRD E05; FB-18; AD-16): Every agent on the meadow — every session of an active project that the sidebar lists and that has not ended is a slime in its project's colour; sessions of inactive projects are absent and return when the project is switched back; a session that ends plays its ending animation and leaves; a removed session leaves at once. Met when, for a scripted roster, the meadow's slime set equals the sidebar's non-ended sessions of active projects after every event.
- R3 (PRD E05 saved notes; FB-14; FB-12; AD-16): Status animations — each status the sidebar shows has its own looping pixel animation of at least 5 frames: thinking, writing, searching, running a command, calling the user, idle, asleep, stuck and ending, plus selected; the kind of work comes from the core's activity kind (FB-12's tool → state mapping is already AD-16), never derived in the client. Met when every session state and activity kind in the contract maps to exactly one animation, checked by a unit test over the contract enums.
- R4 (FB-14 smoothing; backlog FB-14 proposal): Calm animations — statuses that change several times a second do not flicker on the meadow: a shown animation holds about 2 s before the next one replaces it, except calling the user and ending, which show at once; the sidebar keeps showing the exact status. Met when a burst of 10 status changes within 1 s produces at most one animation change per hold period on the meadow and none is delayed for calling the user or ending, while the sidebar shows every change.
- R5 (PRD E05; FB-14 subagents; E04): Subagents — each running subagent is a small slime that comes out of its agent's slime, moves 1.5 times faster than it (a setting) and stays within a set radius of it; it shows working, silent/asked and stuck (flagged) states, and when it finishes it plays done or failed and disappears, while the sidebar may keep listing it. Met when a scripted subagent's start, flag and finish produce appear, stuck and done/failed then removal on the meadow, and every subagent slime stays within the radius of its parent in a simulation of 10 minutes.
- R6 (FB-14 selection; PRD E05 saved notes): Selection — clicking a slime selects it: it gets a golden glow, is drawn above the slimes covering it, and its session (or subagent) opens in the sidebar; selecting a session in the sidebar glows its slime; closing the conversation removes the glow; the selected agent's subagent slimes are drawn above the crowd with it. Met when selecting from the meadow and from the sidebar produce the same route and glow, and closing clears both.
- R7 (FB-14 interaction): Pick up, shake and slam — holding the left button on a slime lifts it; it follows the pointer, can be shaken in the air or slammed on the ground where it bounces; a light shadow marks its height: it always follows the pointer on X, stays on the ground on Y until the slime is lifted past a set height, then follows it up, and follows it down when the pointer goes below it. Met when unit tests of the gesture model recognise lift, shake and slam from recorded pointer traces and the shadow follows the stated rule, and the user confirms the feel in manual acceptance.
- R8 (decisions.md 2026-12-04 status prompt rules; FB-14): Status prompt — a shake or a slam asks the agent for its status only when it is idle, asleep or stuck: a 3 s "Cancel" bubble shows first, at most one prompt per agent per minute, and a subagent is asked through its main session as E04 does; a working agent only bounces; one waiting on the user opens its request instead. It uses only the existing send, continue and status-ask commands. Met when for each status the gesture leads to the stated outcome, a cancel within 3 s sends nothing, a second gesture within a minute sends nothing, and a test with a fake command client sees exactly one existing command per accepted gesture.
- R9 (FB-14 art; decisions.md 2026-12-05 shapes and translucency): Look — pixel style for slimes and field; each project's slime shape is one of the four accepted shapes (dome, drop, jelly cube, eared), chosen per project like its colour, dome by default; slime bodies are translucent (10% by default) with opaque outline and face; the animations are the user's picks from the art rounds. Met when the baked sprites match the accepted shapes page pixel for pixel in a unit test, body pixels carry the set translucency and outline and face stay opaque, and the user accepts the final animations.
- R10 (FB-14 settings): Meadow settings — a Meadow tab in Settings holds the visible numbers of the meadow as plain numeric fields (slime and subagent sizes, movement speed, subagent speed factor and radius, animation speed, hold time, lift height, translucency and the like), applied live without code changes and kept across reloads. Met when changing each setting changes the meadow without a reload and the value survives a reload.
- R11 (FB-14 "hundreds of agents"; INV-1 counter-metric): Scale — the meadow stays smooth with hundreds of agents (500 sessions plus their subagents) and adds no load to the core: it uses the snapshot and event stream the sidebar already receives, adds no polling, and stops drawing while hidden. Met when the meadow benchmark shows at least 60 fps at 500 agents and 500 subagents on the Mac, and an import test shows the meadow sends nothing to the core beyond the three user-triggered commands (a page that sends nothing adds no core load).

## Constraints

- C1 (INV-1; spine AD-16, AD-21): The meadow reads only the core interface (snapshot, events) and acts only through existing commands; colours, shapes and activity kind are core data, never derived or invented in the client; no capability exists only in the meadow. The one core addition, a project's slime shape, is project data like its colour (arch-epic).
- C2 (spine AD-20; decisions.md 2026-12-04): A status prompt carries only fixed text; no content from another session ever reaches an agent through the meadow.
- C3 (E06 AD-80): The page policy stays without `unsafe-eval`, blob workers or inline script; any renderer exception is a narrow, tested allowlist in the build scan plus a runtime no-violation check.
- C4 (FB-1; AGENTS.md conventions): Every visible meadow string (labels, bubbles, tooltips, settings, the canvas summary) comes from the FB-1 message module in `packages/web`; agent content (titles, tool names) is shown as the agent wrote it.
- C5 (spine AD-18): The meadow stores no session content; its settings are numbers.
- C6 (E01 AD-24…AD-36, E02 AD-37…AD-49, E03 AD-50…AD-60, E04 AD-61…AD-70, E06 AD-71…AD-81 and their contracts): bind E05, which extends them additively; parent C1–C7 bind.
- C7 (E05 arch-epic AD-82…AD-98, contract.yaml): the renderer, art, smoothing, layout, gesture and settings rules bind every story.

## Done when

- Every session and subagent state the sidebar shows is also visible on the meadow (PRD E05): a scripted roster replay through the meadow's state model shows one slime per non-ended session of an active project and per running subagent, each in the animation its status maps to.
- The meadow reads only the core interface; nothing meadow-only exists in the core (INV-1, AD-16); the project shape is general project data shown in Settings.
- Slamming an idle sandbox agent's slime sends one status prompt after the 3 s bubble and the agent answers (manual acceptance); prompt-flow tests with a fake command client see one `sessions.sendMessage` for an idle agent and no command for a working one.
- The build's CSP scan passes with the narrow renderer allowlist, and the meadow benchmark run in headless Chrome under the hub's CSP shows no policy violation and at least 60 fps at 500 agents plus 500 subagents.
- The user picks the animations, and their manual acceptance on the Mac (selection, glow, conversation in the sidebar, pick up, shake, slam, settings tab, inactive project hidden) passes.

## Boundaries

- Belongs to E01–E04: all data the meadow shows (roster, activity kind, project colour, attention, subagent tree and watchdog states); E05 adds only a project's slime shape.
- Belongs to E04: the subagent status ask, its rules and caps; the meadow only calls it.
- Belongs to FB-1: the message module and Ukrainian strings; E05 adds its keys there.
- Out: the meadow on the phone (`/m/` keeps its list; pending OQ-E05-1); a separate window, Tauri shell, menu-bar icon or always-on-top (FB-10).
- Out: random extra animations per status (FB-14 "may come later"); sound; a one-line tool bubble over each slime (FB-12, Parked); any hub logic, colour or activity derivation in the meadow.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md, section Requirements (R5)
- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, section Epic map (E05 — Meadow view (later), incl. Saved for this epic), Invariants (INV-1)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Capability map (E05 row: AD-16, 21), Explicitly deferred decisions (meadow rendering)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md (AD-82…AD-98), contract.yaml (project shape)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md (status ask rules)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md (AD-73 phone entry, AD-80 security headers and CSP scan)
- research — _bmad-output/research-meadow-rendering/research-meadow-rendering.md (PixiJS 8.23.0, CSP findings, baked per-colour atlases, Canvas 2D fallback)
- art — _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-shapes-2.html (accepted shapes), slime-animations-1.html (round 1, waiting for picks), gif/
- backlog — docs/backlog.md (FB-14 meadow requirements, FB-12 tool → state idea, FB-18 inactive projects, FB-1 Ukrainian interface)
- decisions — docs/decisions.md (2026-12-06 meadow is the main screen; 2026-12-05 shapes and translucency; 2026-12-04 status prompt rules; 2026-12-01 meadow view comes after the base epics)

## Notes

- Waits on epic-session-roster, epic-steer-and-launch, epic-attention-and-approvals and epic-subagent-watchdog because: the meadow shows their data through the core interface only (all built).
- Waits on FB-1 (Ukrainian interface, separate worktree) because: E05 strings go into its message module; story 1 starts after FB-1 merges.
- Decision: 2026-12-07 — refined headless from the parent R5, the PRD E05 section, FB-14 (incl. the 2026-12-06 main-screen correction), FB-12, FB-18, the art pages and the rendering research; personal stakes, so no prd-epic and no ux-epic: the art pages under `ux-slimes/` are the UX artefact, and art picks are `hitl` work inside the stories.
- Decision: 2026-12-07 — title drops "(later)": E01–E04 are built, so the epic is now taken up.
- Decision: 2026-12-07 — PRD "selecting highlights its slime and its subagent slimes" and FB-14 "golden glow on the selected slime" are read together: the glow goes on the selected slime, its subagent slimes are raised with it (R6).
- Decision: 2026-12-07 — FB-12's tool → state mapping is already the core's activity kind (AD-16); its one-line bubble is Parked.
- Decision: 2026-12-07 — stories adopt the arch-epic's suggested slicing S1–S5 verbatim (headless): 1 → 2 → 3 is one lane (scene model and `Meadow.tsx`), 4 follows 2 (shared scene model and art baking) and may run beside 3, 5 closes. `plan_checkpoint` on 1 (new dependency, CSP gate amendment, new main screen) and 3 (first meadow action that sends to agents); 5 is `hitl` (the user's animation picks and manual acceptance) with `done_checkpoint`. Stories stay thin (`refine = true`) and are detailed at pickup in a fresh chat.
- Decision: 2026-12-07 — architecture review (headless) fixed in the arch-epic: PixiJS chunk grouping for the CSP allowlist, prompt outcomes keyed on the core's steer capabilities, settings in the existing IndexedDB store; R1 now names the full-page exceptions and R11's load check is an import test. Details in the arch-epic's Review notes.
- Decision: 2026-12-07 — story 1 does not wait on epic-remote-interfaces-and-mobile-app (E06, later in the initiative order): the AD-80 scan it amends is already built.
- Parked: FB-12 one-line tool bubble over each slime — the tooltip shows the tool name; a bubble can come after the user's acceptance.
- Assumption: the main slime's "stuck" animation shows a session whose last turn ended in an error (`alert: turn_error`); the core has no stuck state for a main agent (E04 watches subagents only). See OQ-E05-3.
- Assumption: the meadow animates even with macOS "reduce motion" on, as the user asked of the art page (commit 952f1ff); setting movement speed to 0 stops wandering.
- Open question: OQ-E05-1 — the meadow on the phone (`/m/`)? Recommendation: desktop only in E05; the phone keeps its list; a phone meadow is decided later after the benchmark runs on the user's phone.
- Open question: OQ-E05-2 — animation picks from round 1 (one variant per state) and a round 2 for what round 1 lacks (a main slime appearing when a session starts, a silent subagent). Recommendation: pick by number on `slime-animations-1.html`; stories 1–3 build with variant 1 as a stand-in, story 5 swaps in the picks.
- Decision: 2026-12-07 — OQ-E05-2 answered. Answered by the user 2026-12-07: the picks are in `docs/backlog.md` FB-14 (several variants for most states; the meadow plays one of the picked variants at random, chosen from the slime's seeded RNG each time it enters the state; Lifted = variants 1 and 2 as one continuous lift-and-drag motion, never an instant jump). S1–S3 still build with variant 1 as a stand-in; S5 wires the picks and the random choice.
- Open question: OQ-E05-3 — what "stuck" means for a main agent. Recommendation: a session whose last turn ended in an error (`turn_error`), the only stuck-like mark the core has for main agents.
- Open question: OQ-E05-4 — the status prompt's fixed text. Recommendation: one English line from the message module, "Status check from the hub: in one or two sentences, what are you doing and are you blocked?"
- Open question: OQ-E05-5 — slamming an asleep agent starts its `claude` process again through `sessions.continue` under the hub's session host (uses tokens; a PhpStorm session would move to the hub). Recommendation: yes for sessions not started from PhpStorm, with the 3 s bubble saying "Wake <title>?"; an asleep PhpStorm session only bounces with "open it in PhpStorm"; ended sessions are not on the meadow.
