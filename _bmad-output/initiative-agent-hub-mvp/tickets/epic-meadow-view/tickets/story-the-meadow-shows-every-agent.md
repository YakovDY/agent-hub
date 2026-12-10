---
id: 1
type: story
title: "The meadow shows every agent"
parent: epic-meadow-view
covers: [R1, R2, R3, R4, R9, R11]
after: [epic-session-roster, epic-steer-and-launch, epic-attention-and-approvals]
refined: true
hitl: false
risk: high
---

# The meadow shows every agent

## Description

The hub window becomes the meadow beside the sidebar: one dome slime per non-ended session of every active project, in its project's colour, animated by its status without flicker, while the conversation, Settings, Metrics, launch, attention and history open in the sidebar over the list.

It delivers the `.hub` desktop layout (AD-82, AD-96), PixiJS 8.23.0 behind the `MeadowRenderer` interface in its own lazy `meadow-pixi*` chunks (AD-83), the narrow AD-84 allowlist in `csp-scan` plus the runtime no-violation check in `npm run meadow:bench`, the port of the art pages' procedural drawing with golden pixel hashes and baked per-colour atlases (AD-85: dome only, the main-slime status animations, 10% body translucency), the status table (AD-86), smoothing (AD-87), project regions, auto scale and wander (AD-88, AD-89 for main slimes), the canvas summary (AD-97) and the meadow settings module with defaults (AD-94, no tab and no persistence yet). Stand-in animations are variant 1 of `slime-animations-1.html` per state (OQ-E05-2); story 5 swaps in the user's picks.

## Requirements

1. **Meadow beside the sidebar on every desktop route** (R1; AD-82, AD-96)
   **Given** a paired desktop window at least 720 px wide
   **When** `/`, a session or subagent conversation, `/settings`, `/metrics`, `/attention`, `/attention/<id>`, a launch route or a history route is open
   **Then** the sidebar (default 440 px, `sidebarWidth`) shows that route's content over the project list and the meadow fills the rest; switching between these routes swaps only the sidebar content and keeps the same meadow canvas; the artifact viewer and `/pair` stay full-page without the meadow; below 720 px the meadow is not mounted and the sidebar takes the width; `/m/` never imports meadow code.

2. **One slime per agent** (R2; AD-82, AD-86)
   **Given** a scripted roster replayed event by event through the meadow scene
   **When** sessions start, change state, end, are removed, and their project is made inactive and active again
   **Then** after every event the slime set equals the non-ended sessions of active projects, each in its project's colour; an ended session seen live plays `end` once and leaves; a removed session or one of an inactive project leaves at once and returns when the project is active again; a session already ended in the first snapshot or a resync is never drawn.

3. **Every status has one animation** (R3; AD-86)
   **Given** the contract enums `SessionState`, `ActivityKind` and the `turn_error` alert
   **When** the status-map test walks every combination
   **Then** each maps to exactly one of `think`, `write`, `search`, `run`, `call`, `idle`, `sleep`, `stuck`, `end`, each at least 5 frames; `stuck` is an idle session with `alert: turn_error` (OQ-E05-3); the activity kind comes from the core, never derived in the client.

4. **Calm animations** (R4; AD-87)
   **Given** one session whose status changes 10 times within 1 s
   **When** the meadow smooths it with `holdMs` 2000
   **Then** the shown animation changes at most once per hold period, the latest status wins when the hold ends, `call` and `end` show at once, and the sidebar (roster store) shows every one of the 10 raw states.

5. **The accepted look** (R9 part; AD-85)
   **Given** the ported art code and `slime-animations-1.html`'s own drawing code run against the same pixel buffer
   **When** both draw every frame of the stand-in animations for the dome in all 12 palette colours at 10% translucency
   **Then** their pixel hashes equal the committed `golden.json`; body pixels have alpha 230 (and `round(255 × (1 − t/100))` for other translucencies) while outline and face pixels have alpha 255.

6. **Smooth at scale, no load** (R11 part; AD-84, AD-95)
   **Given** `npm run meadow:bench` in headless Chrome under the exact core policy, 500 main slimes of 12 projects with status bursts
   **When** it runs
   **Then** no `securitypolicyviolation` fires, init succeeds, and the uncapped run reaches at least 120 fps with p95 frame ≤8 ms, JS p95 ≤4 ms, every atlas bake ≤30 ms; `csp-scan` passes with the pinned PixiJS allowlist and fails on an extra `Function(` site; the frame loop stops while the page is hidden; an import test shows the meadow imports no API module beyond the three user-triggered commands and no fetch, poll or socket.

7. **Readable without the canvas** (AD-97)
   **Given** the meadow showing slimes
   **When** an assistive tool reads the canvas
   **Then** it has `role="img"` and an `aria-label` summarising counts by status, refreshed at most every 5 s, from the FB-1 message module.

## Boundaries

- Must not change: the roster store, the sidebar's exact statuses, the phone entry `/m/`, the core API and contract, the page policy (`CONTENT_SECURITY_POLICY` text).
- Must not include: subagent slimes, click selection and glow (story 2); gestures and the status prompt (story 3); the Settings → Meadow tab, settings persistence, project shapes other than dome (story 4); the user's picked variants and the random variant choice (story 5).
- Must not add: a fetch, poll, timer or event to the core; `@pixi/react`, `ParticleContainer`, filters or PixiJS `Assets`.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/epic-meadow-view.md, sections Requirements (R1–R4, R9, R11), Constraints (C1, C3–C5, C7)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md, AD-82…AD-88, AD-89 (main slimes), AD-94 (defaults), AD-95…AD-98
- design — _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html (stand-in frames, golden source), slime-shapes-2.html (accepted shapes)
- research — _bmad-output/research-meadow-rendering/research-meadow-rendering.md (CSP findings, benchmark setup)
- backlog — docs/backlog.md FB-14 (requirements, the 2026-12-07 picks)

## Notes

- Decision: 2026-12-07 — refined headless at pickup from the entry, the epic and the arch-epic; plan checkpoint holds the user decisions listed in the plan.
- Bookkeeping: `tickets.py next` shows this story blocked on E01–E03 because their stories await the user's acceptance in the tree; E01–E04 are built and merged, so nothing technical blocks it.
