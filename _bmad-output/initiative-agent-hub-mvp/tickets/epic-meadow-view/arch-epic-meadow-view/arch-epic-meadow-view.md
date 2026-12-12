---
title: "E05 Meadow view — epic technical design"
template: arch-epic
label: "Epic Technical Design"
version: 1.0.0
category: delivery
status: final
created: "2026-12-07"
updated: "2026-12-07"
companions:
  - contract.yaml
sources:
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/epic-meadow-view.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/research-meadow-rendering/research-meadow-rendering.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-shapes-2.html
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html
  - docs/backlog.md
  - docs/decisions.md
---

# E05 Meadow view — epic technical design

## Table of Contents

- [Context and inherited spine](#context-and-inherited-spine) — epic, bounds, invariants, binding AD-n
- [Codebase grounding](#codebase-grounding) — web client, roster store, contract enums, commands, CSP scan, tests
- [Story seam contracts](#story-seam-contracts) — module layout, renderer interface, slime view model, settings, project shape
- [Data schema and migrations](#data-schema-and-migrations) — `projects.shape`
- [Component and state flows](#component-and-state-flows) — screen, status map, smoothing, layout, motion, selection, gestures, status prompt, art baking, budget, tests
- [Invariants and decisions](#invariants-and-decisions) — AD-82…AD-98
- [Stack](#stack) — PixiJS 8.23.0
- [Spine impact and deferred](#spine-impact-and-deferred) — settled deferred row, amendments, slicing
- [Open questions](#open-questions) — what needs the user
- [Assumptions](#assumptions) — guesses to confirm
- [Review notes](#review-notes) — the 2026-12-07 architecture review

## Context and inherited spine

Designs [E05 Meadow view](../epic-meadow-view.md) (R1–R11, C1–C7) under the final [architecture spine](../../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md) and the final arch-epics of E01–E04 and [E06](../../epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md). The renderer choice comes from the [rendering research](../../../../research-meadow-rendering/research-meadow-rendering.md) (PixiJS 8.23.0, measured under the AD-80 policy). The look comes from the art pages in [`ux-slimes/`](../ux-slimes/): shapes accepted on [slime-shapes-2.html](../ux-slimes/slime-shapes-2.html), animations round 1 on [slime-animations-1.html](../ux-slimes/slime-animations-1.html) waiting for the user's picks. The only API change is the additive project shape in [contract.yaml](contract.yaml). No epic PRD and no UX epic exist (epic Notes).

| Bound | Passable | Where E05 meets it |
|---|---|---|
| Hub state is fresh (OKR-4) | ≤5 s | The meadow reads the same roster store as the sidebar; smoothing delays only the animation, by at most `holdMs` (2 s), and never delays calling the user or ending (AD-87) |
| Counter-metric: hub load | ≤5% of one core | No request, poll or event is added; the meadow is a pure client of the existing stream (AD-82, AD-95) |
| Meadow smoothness (epic R11) | ≥60 fps at 500 agents + 500 subagents on the Mac | Budget and benchmark gate in AD-95 |

Invariants, by handle: one core, interfaces as clients (INV-1, the frame of this epic); sessions stay isolated (INV-4: the status prompt is fixed text, AD-92); answer anywhere (INV-2: a waiting slime opens the existing request, never a second path to answer).

Binding spine decisions, cited and not re-derived: API v1 (AD-11); activity kind and project colour are core data (AD-16, extended by AD-93); metadata-only store (AD-18); no content between sessions (AD-20); one web client (AD-21). From E01: roster window and sweep (AD-26 as amended by FB-13), stale rule (AD-31). From E03: session alert `turn_error` (AD-58). From E04: the manual status ask and its reach rules (AD-66). From E06: phone entry by path (AD-73), stale link on remote devices (AD-77), security headers and the build CSP scan (AD-80, amended by AD-84 here).

User decisions in force: the meadow is the main screen inside the hub window with the sidebar on its left (decisions.md 2026-12-06); four shapes per project, dome default, 10% translucency as a setting (2026-12-05); status prompt rules (2026-12-04); inactive projects leave the meadow (2026-12-06, FB-18).

## Codebase grounding

Read on branch `epic-session-roster` at commit 75fa949:

- **Shell and routes:** `packages/web/src/Root.tsx` picks `PhoneApp` for `/m/…` by path, else `App`. `App.tsx` renders the desktop shell; `HomePage` (`pages/HomePage.tsx`) is the sidebar and fills the page at `/`; at `/sessions/:id` and `/sessions/:id/subagents/:agentId` it renders `.split` with `HomePage` in `.split-sidebar` and the lazy `ConversationPanel` beside it. Routes are hand-rolled parsers in `router.ts` (`parseConversationPath`, `parseLaunchPath`, `parseAttentionPath`, `parseViewerPath`, history, `/settings`, `/metrics`, `/pair`). Lazy chunks use `lazy(() => import(…).then(m => ({ default: m.X })))`.
- **Client state:** `app-state.ts` exports `events` (`EventSocket`) and `roster` (`RosterStore`, `state/roster.ts`): snapshot via `fetchSnapshot`, then events; hooks `useRoster()`, `useSession()`. `RosterState` holds `projects`, `sessions: Session[]`, `attention`, `subagents: SubagentSummary[]`, `phase` (`idle|loading|live|resyncing`), `banner`. `state/inactive.ts` has `isProjectActive`. Selection lives only in the URL.
- **Contract enums** (`packages/contract/src/v1/`): `SessionState` = `working | waiting | idle | asleep | ended`; `ActivityKind` = `thinking | writing | searching | running | calling_user | idle | sleeping`; `Session.alert` open string, `turn_error` known (AD-58); `SubagentState` = `running | silent | status_asked | flagged_stuck | finished`; `SubagentShape` = `foreground | background | unknown`; `Project.color` upper-case `#RRGGBB` from the 12-colour `PALETTE`, `Project.active` boolean; no shape field.
- **Commands the meadow reuses:** `sessions.sendMessage {sessionId, text}`; `sessions.continue {sessionId, text, permissionMode?}`; `subagents.askStatus {sessionId, agentId}` with refusals `ask_not_possible` (`AskReason`), `channel_busy`, `session_not_live`, `subagent_not_found`, `channel_failed`; `SubagentSummary.ask {possible, reason}` says whether a manual ask can go now. `projects.update {projectId, name?, color?}` is the project edit command.
- **Settings:** `pages/SettingsPage.tsx` and `pages/ProjectsSettings.tsx`; per-device client settings live in IndexedDB (`auth/device-store.ts`, database `agent-hub`, store `device`; the `notify` flag in `notify/settings.ts`); no `localStorage`; core `config.json` is not reachable from the web.
- **CSP:** the header is `CONTENT_SECURITY_POLICY` in `packages/core/src/api/server.ts` (AD-80 string). `packages/web/scripts/csp-scan.ts` scans `dist/**/*.{html,js,mjs}` for inline script, `on*=` handlers, `eval(` and `Function(`; its one exception is the zod probe (`ZOD_EVAL_PROBE` regex plus a `try{return ` context check), made dead by `src/zod-jitless.ts` imported first in `main.tsx`. No test checks `securitypolicyviolation` at runtime.
- **Tests:** root vitest 5.1.2 with `projects: ["packages/*", "e2e"]`; web tests run in plain node with `renderToStaticMarkup`, no jsdom; the e2e (`e2e/src/harness.ts`, `run-e0N.ts`) drives the real core over HTTP and WebSocket with no browser; `e2e/src/load.ts` is the hub-load gate (≤5% of one core).
- **Strings:** no message module yet on this branch; FB-1 (separate worktree) adds one Ukrainian message file with one lookup function in `packages/web`.
- **Dependencies:** React 19.3.1, Vite 8.4.0, zod 4.6.7; no graphics library.
- **Migrations:** highest is `0016-fb5-titles.sql`.
- **Art:** the art pages draw procedurally with `fillRect` on a 2D context: `COLORS` (the same 12 hex values as `PALETTE`), `SHAPES` (dome, drop, jelly cube, eared with `tall` and `face`), `ramp(c)` mixing each colour toward purple shadows and cream highlights, `width[shape](h)` body profiles, `sprite(v, R, f, color, blink)`, `shadow(…)`, `grass(w, h)`; animation states `think, write, search, run, call, idle, sleep, stuck, end, sel, lift, shake, slam, sub-in, sub-work, sub-done, sub-err`, three variants each, 5–8 frames.

## Story seam contracts

### Module layout (AD-82, AD-83)

All meadow code lives in `packages/web/src/meadow/`:

| Folder | Holds | Rule |
|---|---|---|
| `model/` | `scene.ts` (roster → slime targets), `status-map.ts`, `smoothing.ts`, `layout.ts`, `motion.ts`, `gesture.ts`, `prompt.ts`, `settings.ts` | Pure TypeScript, no DOM, no PixiJS, a fake clock injected; unit-tested in node |
| `art/` | `palette.ts` (`ramp`), `shapes.ts`, `frames/*.ts` (one drawing function per animation id), `bake.ts`, `pixels.ts` | Draws into a `PixelBuffer` (`Uint8ClampedArray` RGBA + `fillRect`), no DOM; unit-tested in node |
| `render/` | `renderer.ts` (interface), `pixi/` (the only code importing `pixi.js`) | Loaded only through the lazy meadow chunk |
| root | `Meadow.tsx` (owns the canvas, the frame loop and the DOM overlays), `ShapePreview.tsx` (the picker's pixel previews, imports only `art/`; amended E05 story 4) | Strings only through the FB-1 message module |
| outside `meadow/` (amended E05 story 4) | `src/meadow-settings/{schema,store}.ts` (settings schema and the per-device store), `pages/MeadowSettings.tsx` (the "Галявина" section of the Settings page) | Reachable from the eager layout and the phone entry (sidebar width, `SettingsPage`), so nothing here may import `meadow/` (AD-96 test) |

### Renderer interface (AD-83)

```ts
interface MeadowRenderer {
  mount(canvas: HTMLCanvasElement, size: { w: number; h: number; dpr: number }): Promise<void>;
  setAtlas(key: AtlasKey, atlas: BakedAtlas): void;   // AtlasKey = `${shape}|${color}|${size}`, size = main | sub
  dropAtlas(key: AtlasKey): void;
  draw(frame: SlimeDraw[], field: FieldDraw): void;    // called once per animation frame
  hit(x: number, y: number): string | null;           // slime id under a canvas point, top-most first
  resize(size: { w: number; h: number; dpr: number }): void;
  destroy(): void;
}
```

`SlimeDraw` = `{ id, atlas: AtlasKey, anim: AnimId, frame: number, x, y, z, lift, glow: boolean, shadow: {x, y} | null, alpha: 1 }`; ids are `s:<sessionId>` and `a:<sessionId>:<agentId>`. Atlases are baked at art scale (1 art px = 1 texel); coordinates are in art pixels and the renderer multiplies by the integer scale with nearest-neighbour sampling. A Canvas 2D implementation of the same interface is the research's hedge: not built in E05, possible in about a day.

### Slime view model (AD-86, AD-87, AD-89)

`model/scene.ts` turns `RosterState` + route selection + settings + `now` into a `Map<id, SlimeTarget>`; `SlimeTarget` = `{ id, kind: main|sub, projectId, parentId?, rawAnim: AnimId, endsAt? }`. A per-slime `SlimeState` (shown anim and since, pending anim, position, velocity, home, lifecycle `appearing | live | leaving`) is advanced by `step(dt)`. The renderer never sees roster data.

### Meadow settings (AD-94)

One zod schema `MeadowSettings` in `src/meadow-settings/schema.ts` (amended E05 story 4: it left `meadow/` so the eager layout and Settings can use it; `meadow/model/settings.ts` re-exports it); every field is a finite number with `min`, `max`, `step` and a default, and the "Галявина" section of the Settings page (a section with a heading, not a tab: the page has no tab bar) renders one numeric input per field from the schema. Start set (tunable; the builder may add numbers, never non-numeric values):

| Key | Default | Range | Meaning |
|---|---|---|---|
| `slimeScale` | 3 | 1–6 | Largest integer scale of a main slime (auto-reduced to fit, AD-88) |
| `subagentScale` | 3 | 1–6 | Integer scale of a subagent slime (default 3, amended 2026-12-09: subagents as drawn on the art page; the effective scale is `min(subagentScale, s)`) |
| `moveSpeed` | 10 | 0–60 | Main slime wander speed, art px/s; 0 stops wandering |
| `subagentSpeedFactor` | 1.5 | 0.5–4 | Subagent speed as a multiple of its parent's |
| `subagentRadius` | 28 | 8–120 | Max distance of a subagent from its parent, art px |
| `animSpeed` | 1 | 0.25–3 | Multiplier on each animation's own frame rate (replaces `animFps`, plan checkpoint 3, 2026-12-07) |
| `holdMs` | 2000 | 0–4000 | Smoothing hold (AD-87) |
| `liftHeight` | 12 | 2–60 | Height, art px, after which the shadow follows the slime up (AD-91) |
| `translucency` | 10 | 0–60 | Body translucency, % (outline and face stay opaque) |
| `sidebarWidth` | 440 | 320–720 | Sidebar width, CSS px |

The 3 s cancel window and the one-prompt-per-minute limit are user-approved rules, not settings (AD-92).

### Project shape (AD-93)

`Project.shape` (`dome | drop | cube | eared`, default `dome`); `projects.register` and `projects.update` accept optional `shape`; `project.updated` announces it. Canonical: [contract.yaml](contract.yaml). Settings → Projects shows a four-way shape picker beside the colour, in the edit panel and in the register form, with previews drawn by the same art code (`meadow/ShapePreview.tsx`, loaded with a dynamic `import()` so the phone and the eager bundle never load the art). The meadow keys atlases `shape|colour|size[|sel]`; a shape (or colour) change keeps each slime drawing its old atlas until the new one is baked, then drops it. The bubble anchor is the baked atlas's body top, per shape and size.

## Data schema and migrations

| Story | Migration | Change |
|---|---|---|
| S4 | `0018-e05-project-shape.sql` (built as 0018, amended E05 story 4) | `ALTER TABLE projects ADD COLUMN shape TEXT NOT NULL DEFAULT 'dome'` |

The core validates the value against the enum on write; reading an unknown stored value maps to `dome`. Meadow settings are not in the database: they are one record per device in the existing IndexedDB `device` store (AD-94). No session content is stored anywhere new (AD-18).

## Component and state flows

### Screen (AD-82, AD-96)

```mermaid
flowchart LR
  subgraph Window[hub window, desktop entry]
    SB[sidebar: list or conversation, settings, metrics, launch, attention, history]
    M[Meadow canvas + DOM overlays]
  end
  RS[(RosterStore)] --> SB
  RS --> SC[meadow/model] --> R[render/pixi] --> M
  M -- click --> URL[route /sessions/:id…] --> SB
  M -- gesture --> CMD[existing commands]
```

`App.tsx` gains a `.hub` layout: the sidebar (`sidebarWidth`) on the left and the meadow filling the rest. `/` shows the list in the sidebar; conversation, settings, metrics, launch, attention and history routes render in the sidebar over the list; the artifact viewer and `/pair` stay full-page and unmount the meadow. The meadow component sits outside the sidebar's route switch, so sidebar navigation never recreates the PixiJS application. Below the existing 720 px breakpoint the meadow is not mounted and the sidebar takes the width. `/m/` never imports the meadow chunk.

### Status → animation (AD-86)

| Input (first match wins) | Main slime | Subagent slime |
|---|---|---|
| Session `ended` / subagent `finished` | `end`, then leaves | `sub-err` when `endReason` is `interrupted` or `session_gone`, else `sub-done`; then leaves |
| `waiting`, or activity `calling_user` | `call` | — |
| Subagent `flagged_stuck` | — | `stuck` (small) |
| `asleep`, or activity `sleeping` | `sleep` | — |
| `idle` + activity `waiting_background` (the session has background work that will wake it: a background `Bash`, a `Monitor`, a scheduled wake; added 2026-12-12, FB-54; amended 2026-12-12, FB-54 part 2) | `wait-shell`, `wait-monitor` or `wait-wakeup`, by the kind of the newest background task (`Session.backgroundTasks`, the largest `since`): `shell`, any unknown kind and an absent or empty list → `wait-shell` (one of four takes drawn on entry: round 6 «Вудка», round 7 «Годинник», round 6 «Паросток», round 6 «Равлик-кур'єр»); `monitor` → `wait-monitor` (round 7 «Підзорна труба»); `wakeup` → `wait-wakeup` (round 7 «Будильник»). Each take carries the small hourglass. Not urgent, treated like `idle` for the FB-26 unseen dot. The `wait` stand-in row (the page-2 hourglass at main size) is gone | — |
| `idle` (also with `alert: turn_error`: a main slime never shows `stuck`, user 2026-12-07; the row read `stuck` before and has been `idle` since S1b) | `idle` | — |
| `working` + `thinking` / `writing` / `searching` / `running` | `think` / `write` / `search` / `run` | — |
| `working` + any other or null kind | `think` | — |
| Subagent `running` | — | `sub-work` |
| Subagent `silent`, `status_asked` | — | `sub-silent` (art page 2 variant 3, the hourglass; built in E05 S2, amended 2026-12-09) |
| Newly seen slime | A session that arrives while the meadow is live and observed: `appear` once, the round-3 picks (puddle take 1 "Повільна" or cloud take 3 "Швидка з тінню", drawn from the slime's seeded generator), then its smoothed status; a first snapshot or a resync fades in at 300 ms with its status instead (no 500 clouds), and so does a session that was already in the roster and only becomes visible (its project made active again; follow-up 2026-12-09), and so does a slime whose extra atlas is not baked yet (amended 2026-12-09, E05 S5) | `sub-in` once, then its state |
| The session's `toolErrorAt` moves forward while the slime shows or is about to show a working status or `idle` (a main agent's `PostToolUseFailure` that is not an interrupt) | `oops` once (round 5 take 3 "Осідає", 8 frames at 10 fps, under 1 s), then the mapped status; not urgent: it shows at once only after the hold and otherwise waits as the pending animation, and a later raw or the end of its own window drops it; none for `call`, `sleep`, a snapshot, an interrupt or a subagent's failure | — |

`sel` (selected) is an overlay drawn with the glow over whichever status animation plays, so the status stays readable while selected. As built in E05 S2 (amended 2026-12-09) the overlay is baked, not composed at draw time: a separate `…|sel` atlas per (colour, size) holds every frame drawn with the glow `[1, 3]` behind each slime call plus the spark line of the "Selected" pick, baked on demand for the selected slime only. **Variants (amended 2026-12-09, E05 S5; the stand-ins are gone).** Every state has the variants the user picked (FB-14, rounds 1 to 5), listed in `art/variants.ts` (`VARIANTS`, `SUB_VARIANTS`, with the gestures in `gesture-frames.ts`); an atlas row is `<anim>.<n>`, `n` from 1 in the order below. Main: `think` page 1 "Дум-бульбашка", "Лампочка"; `write` "Олівець", "Друкує"; `search` "Лупа", "Нюшить землю" (the looks; the hops between looks use the walk hop); `run` "Термінал"; `call` "Стрибає з «!»"; `idle` "Дихає", "Метелик" (they take turns every 2 to 4 min); `sleep` page 4 half-size Z, page 1 "Бульбашка з носа"; `wait-shell` round 6 «Вудка», round 7 «Годинник» (the nervous loop), round 6 «Паросток», round 6 «Равлик-кур'єр»; `wait-monitor` round 7 «Підзорна труба» (look-around loop); `wait-wakeup` round 7 «Будильник» (waiting loop) (FB-54 part 2, 2026-12-12; the parts below); `end` "Розсипається", "Пуф", "Летить у небо"; `appear` page 3 puddle take 1 (24 frames, 8 fps), cloud take 3 (16 frames, 10 fps); `oops` page 5 take 3 (8 frames, 10 fps); no `stuck` row (a main slime never shows it). Subagent (the parent's slime and ring left out, each frame placed so the last one stands at the cell point): `sub-in` "Виповзає з тіла", "Вистрілює дугою"; `sub-work` "Кружляє" (the slime in place; the orbit moves it), "Гусенята" (one trotting subagent with its dust, the page's leader); `sub-silent` page 2 "Пісочний годинник"; `stuck` "Завис", "Глітч", "Тривога"; `sub-done` "Повертається в батька" (the art stays at the cell point and shrinks while the orbit walks the slime into the parent's centre during its play), "Зірочки", "Розчиняється з галочкою"; `sub-err` "Падає хворий", "Роздувається і бабах". Lifts: page 2 `lift` "Важке желе", "Легкий і пружний", "Обережно", each as `lift-in` (frames 0 to 8 of the page loop: the hand grabs, the slime rises), `lift` (frames 10 to 18: carried, loops) and `land` (frames 20 to 23: set down), the pointer giving place and height (`dx`, `dy`, ground shadow forced off); one variant per gesture, drawn at the grab. The variant of a state is drawn on each entry into it from the slime's seeded generator through one function, `model/variant.ts` `pickVariant` (the choice is presentation: smoothing keys on animation ids only, and a variant change restarts the frame clock `frameSince`, never smoothing's `since`). Idle turns: `idleTurnAt = frameSince + 120 s + fnv1a(id:idle-turn:k) % 120 s`, the other idle variant, smoothing untouched (the engine takes `idleTurnMs` so the bench and the showcase can compress it). `lift-in`, `lift`, `land`, `shake` and `slam` replace the status animation only while a gesture runs. **Waiting takes and their parts (FB-54 part 2, 2026-12-12).** The parts are rows of their own (`art/wait-frames.ts`, ported verbatim from `slime-animations-6.html` and `-7.html`; the golden run checks them against the pages' own frame code): `wait-watch-look` (the glance at the watch, 24 frames at 8 fps; «Годинник»' nervous loop is `wait-shell.2`, 40 frames at 8 fps), `wait-monitor-in` (8 at 8 fps), `wait-monitor-user` (20 at 6 fps; `wait-monitor.1` is the look-around loop, 24 at 6 fps), `wait-monitor-out` (8 at 8 fps), `wait-wakeup-in` (12 at 8 fps), `wait-wakeup.1` (24 at 4 fps), `wait-wakeup-out` (12 at 8 fps). The sequencing is presentation in the meadow model (`model/wait.ts`, a `WaitState` per slime showing a wait animation; smoothing never sees it, AD-87): the watch plays 1 to 2 nervous loops then one glance, the spyglass 1 to 3 look-around loops then one look at the user, repeating, the counts drawn per cycle from `fnv1a(<slime id>:wait:<entry>:loops:<cycle>)`; each part starts exactly where the last ended. The entry part (spyglass, alarm clock) plays once when smoothing shows the wait, unless the change arrived with a first snapshot or a resync (or the slime's wait atlas is not baked yet): then the loop shows at once, as for `appear`. The exit part plays once when the raw status leaves for a non-urgent status; the next status shows after it (its play counts toward the hold: it shows at the later of the hold's end and the exit's end); `call`, `end` and a removed slime skip it, and a raw status that returns while the exit plays cancels it. A change of the newest task's kind is a status change: the old take's exit, then the new take's entry. The wait rows are a third atlas part, **wait** (key `…|w`), 236 frames and about 3.7 MB RGBA per (colour, shape) atlas, baked after the base and extra only for an atlas a slime waiting on background work draws from, and dropped when none does (a main atlas with all three parts would be 9.6 MB, 59% more than before); until it is baked the waiting slime stands idle. A unit test walks every `SessionState` × `ActivityKind` × alert and every `SubagentState` and asserts exactly one animation each.

### Smoothing (AD-87)

```mermaid
stateDiagram-v2
  [*] --> Showing
  Showing --> Showing: raw == shown
  Showing --> Showing: raw in {call, end} → show now
  Showing --> Showing: now − since ≥ holdMs → show raw now
  Showing --> Pending: now − since < holdMs → pending = raw (latest wins)
  Pending --> Showing: since + holdMs reached → show pending
  Pending --> Showing: raw in {call, end} → show now, clear pending
```

Per slime, in `model/smoothing.ts`. The sidebar reads the roster directly and is never smoothed. A slime that leaves (ended, removed, project made inactive) is handled outside smoothing: ended, removed (swept, project removed) and inactive (project deactivated) play `end` once, only when the transition was observed on a live roster (amended 2026-12-09, FB-30: removal and deactivation used to leave at once); a first snapshot or a resync (the roster phase was not `live` just before) removes at once, and the subagents of a leaving session leave at once.

### Layout for hundreds (AD-88)

- **Regions:** active projects sorted by name are shelf-packed into rectangles on the field, each with area proportional to its main-slime count and a margin (amended 2026-12-09: subagents are small and short-lived, and counting them would relayout and rescale the field on every subagent start). Each main slime's home is a point inside its project's region seeded by a hash of its `sessionId`, so homes are stable across reloads and other slimes joining. A region change (count, new project) moves homes; slimes walk to the new home rather than jump.
- **Scale:** the integer scale is the largest `s ≤ slimeScale` at which all main slimes' cells cover ≤35% of the field (subagent slimes are not counted); never below 1. Subagent scale is `min(subagentScale, s)`. At scale 1 a 1600×1000 field holds 500 slimes of 24×20 art px at about 15% coverage, so no pan or zoom is built in E05.
- **Z-order:** base `z` = ground y (lower on screen draws above); the selected slime and its subagents get `+1e6`; a lifted slime `+2e6`.

### Motion and subagents (AD-89)

Main slimes move only in two animations (amended 2026-12-09, FB-30): `idle` wanders inside its region at `moveSpeed` (rest 1-4 s, random target points) and `search` hops 20 art px in a seeded direction between looks of 1.5-3 s; `think`, `write`, `run`, `call`, `sleep` and `end` stand still, and a walk in progress stops where the slime is. Until the walk cycle is picked (art round 4) a moving slime plays its current animation. A subagent spawns at its parent's centre with `sub-in`, then wanders toward random points inside the disc of `subagentRadius` around its parent's current position at `moveSpeed × subagentSpeedFactor`; if the parent moves away it is pulled back so its distance never exceeds the radius (hard clamp after each step). Finished subagents play `sub-done`/`sub-err` once and leave; the sidebar keeps its own rules (E04). Motion uses a seeded PRNG per slime so model tests are deterministic. With `moveSpeed` 0 nothing wanders; status frames still play (the user's reduce-motion preference is not applied to status frames, Assumptions).

### Selection (AD-90)

Pointer down and up on a slime within 250 ms and 4 px is a click: the meadow navigates to `/sessions/<id>` or `/sessions/<id>/subagents/<agentId>`, the same URL the sidebar uses. The scene reads the selection from the URL: the matching slime gets the glow sprite and `sel` overlay and its group is raised. Closing the conversation returns to `/`, which clears the glow. A click on empty ground does nothing.

### Pick up, shake, slam (AD-91)

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Pressed: pointerdown on slime (capture)
  Pressed --> Idle: up within 250 ms and 4 px → click (select)
  Pressed --> Lifted: held 250 ms or moved 4 px
  Lifted --> Lifted: move → slime at pointer; shadow rule; shake detector
  Lifted --> Shaken: ≥4 horizontal reversals of ≥18 CSS px within 800 ms
  Shaken --> Lifted: 300 ms after the last reversal
  Lifted --> Falling: pointerup / pointercancel / Esc / blur
  Falling --> Slammed: released moving down ≥900 CSS px/s over the last 80 ms
  Falling --> Landed: otherwise
  Slammed --> Idle: bounce (2 hops), dust
  Landed --> Idle
```

Shadow rule, screen y growing downward, `g` = shadow y, `y` = slime foot y: start `g` = ground; while lifted, `x_shadow = x_pointer`; if `y < g − liftHeight` then `g = y + liftHeight` (follows up); if `y > g` then `g = y` (follows down); otherwise `g` stays. On release the slime falls to `g`, which becomes its new ground. Shake and slam each emit one `nudge` event per gesture (a shake that ends in a slam is one nudge). The model consumes recorded pointer traces in tests; the thresholds are constants in `gesture.ts` (only `liftHeight` is a setting).

As built in E05 S3 (amended 2026-12-09): the hand's thresholds are in CSS px, not art px, so a gesture feels the same at every auto scale (`SHAKE_TRAVEL` 18, `SLAM_SPEED` 900 CSS px/s, equal to 6 art px and 300 art px/s at scale 3); only a horizontal (x) reversal counts: a shake is side to side (user, 2026-12-09), so carrying a slime up and down never shakes it. A slam is speed only: a drop from full height without a throw lands gently (user, plan checkpoint), so carrying a slime never asks anything. The nudge comes on landing: at once for a slam (the `slam` row plays its own fall from about `liftHeight`), when the fall ends for a shaken slime released gently. The ground point is clamped as a leash on every carry step, not only on release (a main slime to its project's region, a subagent to `subagentRadius` around its parent, then the field), so the slime hangs above the clamped shadow and a drop never jumps. The slime follows the pointer by easing (a third of the remaining distance per 1/60 s step) from where it stood, so the first frame shows height 0. A carried slime stays where it was dropped (its walker is placed there) and carries on with its usual behaviour from there: a slime in a still state (FB-30's `gaitOf`) stays put, an `idle` one wanders on from the drop point. There is no keyboard nudge (user, plan checkpoint): keyboard users ask through the conversation, or for subagents through E04's "Запитати статус".

### Status prompt (AD-92)

| Target at nudge (first match; re-checked at send) | Outcome |
|---|---|
| Main `working` | Bounce only |
| Main `waiting` | Navigate to its open attention request (`/attention/<id>`, newest), else its conversation; nothing sent |
| Main `idle` or `asleep` (incl. `turn_error`) with `steer.message` | Bubble, then `sessions.sendMessage {sessionId, text: STATUS_PROMPT}` |
| Main with `steer.continue` and `origin` not `plugin` | Bubble "wake", then `sessions.continue {sessionId, text: STATUS_PROMPT}` (OQ-E05-5) |
| Main otherwise (no message channel, `origin: plugin` asleep, continue not possible) | Bounce; a short bubble names the reason (`steer.reason` or "open it in PhpStorm") from the message module |
| Subagent `silent` / `flagged_stuck` with `ask.possible` | Bubble, then `subagents.askStatus {sessionId, agentId}` (E04's fixed text, through its main session) |
| Subagent otherwise (`running`, or `ask.possible` false) | Bounce; a short bubble names the `AskReason` from the message module |

The table keys on the core's own capability fields (`steer.message`, `steer.continue`, `ask.possible`), never on the meadow's own reading of `live` or holders. An asleep PhpStorm session is not woken from the meadow: `sessions.continue` would make the hub's session host its holder and take it away from PhpStorm (FB-7).

```mermaid
sequenceDiagram
  participant U as user
  participant M as meadow prompt model
  participant C as core (existing command)
  U->>M: slam / shake (nudge)
  M->>M: eligible? cooldown free?
  M-->>U: bubble "Ask for status? Cancel" (3 s, DOM button, Esc cancels)
  alt cancelled
    U->>M: Cancel → nothing sent, no cooldown
  else 3 s pass
    M->>M: re-check status (drop if no longer eligible)
    M->>C: command with one commandId
    C-->>M: ok → "asked" effect, cooldown 60 s for this agent
    C-->>M: error → bubble with the error's message
  end
```

The cooldown is per agent id, per device, in memory (a reload clears it); the core's own limits still apply (E04 one ask per episode). `STATUS_PROMPT` is one fixed line in `meadow/model/prompt.ts`, never built from any session's content (AD-20, OQ-E05-4). A nudge on a slime with a bubble open does nothing.

### Art baking (AD-85)

```mermaid
flowchart LR
  P[art/ procedural frames<br/>ported from ux-slimes pages] --> B[bake.ts: PixelBuffer per shape×colour×size<br/>all anims × frames in a grid]
  B --> T[translucency: body α = 255·(1−t/100); outline, face, effects α 255]
  T --> I[ImageData → OffscreenCanvas/canvas] --> X[Texture.from(canvas), scaleMode nearest]
```

- Bake lazily for each `(shape, colour, size)` in use, in idle time; a slime whose atlas is not ready is not drawn yet. Amended E05 S5: an atlas is two parts, the **base** (variant 1 of every row, `oops`, the gestures' first variants, the walk rows and the dot: what first paint needs; key `shape|colour|size[|sel]`) and the **extra** (every other variant and `appear`; key `…|x`), baked after the base with the same cell and anchor; a variant not baked yet draws variant 1 of the base at the same frame, and the arrival and the lift variants wait for it (a slime fades in instead, a gesture takes variant 1). Rows with more than 8 frames wrap onto the next atlas row (`cells` per frame stay the only lookup). One idle slot bakes at most about 12 ms: `bakeSteps` yields after each row and the engine spreads an atlas over as many slots as it needs, so the 30 ms budget is per slot (a whole atlas measured 26 to 65 ms in node; a part 6 to 10 ms, and 20 to 31 ms in the cold browser, which is why the slicing was added). The cell is 56×66 (ground point at row 53, column 26): the Пуф burst reaches 24 px left of the ground point and "Летить у небо" leaves sparks below it. Amended 2026-12-12 (FB-54 part 2): a third part, the **wait** (key `…|w`, the waiting takes), is baked only for an atlas a waiting slime draws from. A main atlas part is about 2.8 MB RGBA (the wait part 3.7 MB); the benchmark holds about 114 MB over 56 atlases (the main base and extra, the subagent ones and one selected).
- Glow, shadow, bubble frame, dust and grass tiles are baked once.
- A change of `translucency` or a project's colour or shape re-bakes that atlas and swaps it; the old texture is destroyed.
- **Golden test:** a node script runs the accepted pages' own `sprite()` code (pages 1 to 5) against the shared pixel buffer and hashes every shape × atlas kind × row × colour × frame of both the page and the port on every run; the ported `art/` code must produce identical buffers (44,832 frames). The committed `meadow/art/golden.json` keeps one digest per `<shape>|<kind>|<row>` over every colour and frame in order (480 rows, plus the resting sprites and the grass), so it stays small with every variant; `--check` names the first differing frame when the port drifts from the pages and the first differing row when the digests drift. `GOLDEN_ONLY=think.2,end.3` limits a run to those rows (a dev aid). A cell-edge test checks every row of every shape and kind. Pages whose draw functions use the page's global `A` (rounds 2 and 3) get the selected look's glow and the held rows' forced keys by wrapping `A.slime` for the call.

### Performance and hub load (AD-95)

- Budget on the Mac: ≥60 fps displayed at 500 main slimes + 500 subagents, JS ≤4 ms per frame at the 95th percentile, bake ≤30 ms per idle slot off the frame path (amended E05 S5: an atlas is spread over slots by row; measured max 14 ms).
- One `requestAnimationFrame` loop; the model steps with fixed `dt` (1/60 s, at most 4 steps per frame); animation frames advance at `animFps`. The loop stops while `document.hidden` and while the meadow is unmounted.
- The model rebuilds slime targets only on a roster change (store subscription), never per frame; per-frame work is O(slimes).
- No fetch, poll, timer to the core or new event is added. The meadow imports the API client only for the three commands; a unit test checks the meadow's imports. That import test stands in for a load measurement: `e2e/src/load.ts` drives no browser, and a page that sends nothing adds nothing to the core's load.

### End-to-end and checks (AD-98)

- **Unit (node, vitest):** status map coverage over the contract enums; smoothing with a fake clock (a burst of 10 changes in 1 s → at most one change per hold, `call`/`end` immediate); scene from scripted rosters (slime set = non-ended sessions of active projects + running subagents after every event); layout (stable homes, scale choice, coverage); motion (subagent within radius over 10 simulated minutes, speed factor); gestures from recorded pointer traces (click, lift, shake, slam, shadow rule); prompt flow with a fake command client (outcome table, cancel sends nothing, second nudge within 60 s sends nothing, exactly one command per accepted nudge, re-check at send); settings schema bounds; art goldens; translucency alpha per pixel class.
- **Render tests:** `renderToStaticMarkup` of the `.hub` layout per route, the Settings → Meadow tab and the shape picker; `PhoneApp` never references the meadow chunk.
- **Build gate:** `csp-scan` with the PixiJS allowlist (AD-84).
- **Showcase** (`npm run meadow:showcase`, `packages/web/scripts/meadow-showcase/`, amended E05 S5): reuses the bench's build and serving code on 127.0.0.1 only, for the user's eyes; not a test.
- **Meadow benchmark** (`npm run meadow:bench`, `packages/web/scripts/meadow-bench/`; since S5 it also plays arrival churn, a tool error on about 5% of the working sessions per second, idle turns every 2 to 4 s and gestures on six sessions, and reports the base and extra atlas counts, the megabytes held and the slowest slots): builds a bench entry that mounts the real meadow chunk with a synthetic roster (no core), serves it from a tiny static server sending the exact `CONTENT_SECURITY_POLICY` exported by the core, starts the installed Google Chrome headless with vsync and frame limit off, and drives it through the DevTools protocol over Node's built-in `WebSocket` (no new dependency). It fails on any `securitypolicyviolation`, on init failure, or below the AD-95 budget at 500 + 500 slimes; it also prints the 6× CPU-throttle figures for information. It skips with a notice when Chrome is missing. Run once per story touching `meadow/render` or `meadow/art` and at the epic gate; not part of `npm test`.
- **Gated e2e:** no browser and no new e2e step: the commands the meadow sends are already covered by E02 (`sendMessage`, `continue`) and E04 (`askStatus`) e2e.
- **Manual acceptance** (the user, once, on the Mac after the merge; amended E05 S5 with the checklist below, requirement 10). `npm run meadow:showcase` prints a `http://127.0.0.1:<port>/` URL (loopback only, the exact core CSP, no core, no network): a gallery of every atlas row of a chosen shape, colour and look played at its fps, and the real meadow over a scripted roster. The checklist: (1) showcase gallery, every row per shape as on its art page; (2) showcase meadow: arrivals from a puddle or a cloud, a brief flinch on a tool error, idle turns every 10 to 20 s, subagents in every state, nothing flickers; (3) main screen: the meadow beside the sidebar, Settings and Metrics keep it; (4) arrival of two launched agents; (5) work states calm with exact sidebar status; (6) a failed shell command flinches once and goes back to work; (7) an approval calls at once; (8) selection glow from both sides; (9) subagents come out one of two ways, circle, leave with done animations; (10) pick up, three lift styles over three tries; (11) shake, cancel; (12) slam, answer; (13) cooldown and busy; (14) asleep and wake; (15) idle turns over 5 minutes; (16) inactive project leaves and returns; (17) Settings "Галявина" live and clamped; (18) four shapes per project; (19) `/exit` plays one of three ends; (20) phone unchanged. The full wording is in `tickets/story-chosen-animations-and-the-e05-gate-plan.md` ("Manual acceptance").

## Invariants and decisions

### AD-82 — The meadow is a client view over the roster store
- **Binds:** E05
- **Prevents:** a second data path to the core; meadow-only capability in the core (INV-1); selection held in two places.
- **Rule:** The meadow reads only `RosterStore` (snapshot + events, as the sidebar does) and the route; it adds no fetch, poll or event. It acts only through `sessions.sendMessage`, `sessions.continue`, `subagents.askStatus` and navigation. Selection is the URL (`/sessions/<id>[/subagents/<agentId>]`), shared with the sidebar. Hub logic stays in the core; the meadow's own logic is presentation only (layout, motion, smoothing, gestures, the prompt bubble).

### AD-83 — PixiJS 8.23.0 behind a renderer interface, in a lazy chunk
- **Binds:** E05
- **Prevents:** CSP breakage at init; React reconciling hundreds of sprites; the renderer leaking into model code; a renderer swap costing a rewrite.
- **Rule:** Only `meadow/render/pixi/` imports `pixi.js` 8.23.0 (pinned exact); its entry module imports `pixi.js/unsafe-eval` before anything else from PixiJS. WebGL preference (`preference: 'webgl'`); plain `Sprite`s in one container with `sortableChildren` and `zIndex`; `scaleMode: 'nearest'`, `roundPixels: true`; textures only through `Texture.from(canvas)`, never the `Assets` loader; the glow is a sprite, no filters; no `@pixi/react` and no `ParticleContainer`. The renderer is loaded by `React.lazy` from `Meadow.tsx`; a chunk-grouping rule in `packages/web/vite.config.ts` puts every module under `node_modules/pixi.js/**` (and PixiJS's own dependencies) into chunks named `meadow-pixi*`, since PixiJS 8 splits into several dynamically imported chunks (the research found `Function` hits in 4). Everything else talks to the `MeadowRenderer` interface.
- **Why:** measured under the AD-80 policy (research): init throws without the `unsafe-eval` entry; `Assets` with workers hangs on a blocked `blob:` worker.

### AD-84 — AD-80 amendment: a narrow PixiJS allowlist plus a runtime no-violation check
- **Binds:** E05, E06 (AD-80)
- **Prevents:** a blanket exception in the security gate; a PixiJS upgrade silently adding live `eval`; a policy violation no build scan can see.
- **Rule:** `csp-scan.ts` accepts a `Function(`/`new Function(` hit only in a file whose name starts with `meadow-pixi` (AD-83's chunk-grouping rule), only when the surrounding text matches one of the PixiJS guarded call-site patterns listed in the scan, and only when the total hit count across all `meadow-pixi*` files equals the pinned expected count; any other hit, a new pattern or a changed count fails the build. `eval(` stays forbidden everywhere. The meadow benchmark (AD-98) is the runtime check: it fails on any `securitypolicyviolation` under the exact core policy. The page policy itself is unchanged: no `unsafe-eval`, no `blob:`.

### AD-85 — The procedural art is the single source; atlases are baked at runtime per shape, colour and size
- **Binds:** E05
- **Prevents:** a tint that loses the approved purple-shadow/cream-highlight ramp; a PNG pipeline and image requests; translucency applied to the outline and face; drift between the art pages the user approved and the hub.
- **Rule:** `meadow/art/` ports the drawing code of the accepted art pages to TypeScript drawing into a `PixelBuffer`; atlases are baked lazily per `(shape, colour, size)` in use, with body pixels at alpha `round(255 × (1 − translucency/100))` and outline, face and effect pixels at 255; textures are created from the baked canvas. Golden pixel hashes generated from the art pages' own code gate the port. Amended E05 story 5: rows per variant (`<anim>.<n>`, wrapping past 8 frames) in a base and an extra part (see Art baking), the committed goldens one digest per row (see the golden test), the cell 56×66 with the ground point at column 26, pages 1 to 5 as sources (appear from page 3, the tool-error flinch from page 5, the lifts from page 2), and `sh` below .5 skips the shine only through the pose key `noShine` the puddle sets (page 3 does it for its blob; page 1 keeps its own rule). Amended E05 story 4: the cell is 54×62 (ground point at row 53; the drop is 6 px taller than the dome), and the goldens cover every shape (4 × 5,160 hashes of every atlas kind, animation, colour and frame, walk rows included, keyed `<shape>|<kind>|<anim>|<colour>|<frame>`) plus the dome's and the cube's resting sprites against `slime-shapes-2.html` (`rest|<shape>|<colour>`); the drop's and the eared shape's differ from that page by design (it draws their lean and ear wobble from its frame phase, the animation pages as a pose). New art (the user's picks) lands first on the art page, then in `art/` with regenerated goldens.

### AD-86 — One table maps status to animation; selected is an overlay
- **Binds:** E05
- **Prevents:** a status with no animation or two; the selection hiding the status; client-side activity derivation (AD-16).
- **Rule:** `model/status-map.ts` holds the [status table](#status--animation-ad-86), keyed only on contract fields (`state`, `activity.kind`, `alert`, subagent `state`, `endReason`); first match wins; unknown values fall to `think` (working main), `idle` (other main) or `sub-work` (subagent). End animations (`end`, `sub-done`, `sub-err`) play only on a transition observed on a slime already shown; a session already ended or a subagent already finished in the first snapshot or a resync is never drawn. A unit test covers every contract enum value. `sel` and the glow overlay the status animation. A status maps to a *set* of variants; the variant is drawn from the slime's seeded RNG on each entry into the status (added 2026-12-07 with the user's picks). Removal from a live roster plays `end` too (amended 2026-12-09, FB-30); only a first snapshot or a resync removes at once. Gesture rows (amended 2026-12-09, E05 S3): every atlas kind also holds `lift-in`, `lift`, `shake`, `slam`, `land` (round-1 stand-ins: page 1 `lift` variants 1 and 2, `shake` 1, `slam` 1, drawn with the kit's `R` so one spec serves main and subagent size, the held rows with `dx`/`dy`/ground shadow forced off) and, in the plain atlases only, a `shadow` row (the page's `shadow()`). A gesture overlays the status animation of the lifted or landing slime without touching smoothing, and the shadow is a separate non-hittable draw `h:<slimeId>` under the slime. Walk rows (amended 2026-12-09, FB-30 part 2): the main atlases (plain and `sel`) also hold `walk-hop-r/l`, `walk-creep-r/l` (round-4 takes 1 and 2) and `search-hop-r/l` (the hop with the magnifier held ahead), 8 frames each sampled at the middle of an eighth of the cycle, ported from `slime-animations-4.html` and golden-checked against its own `walkFrame`/`searchFrame`; a left and a right row carry the eyes and lean. Subagent atlases have no walk rows.

### AD-87 — Smoothing is presentation only: hold, latest wins, urgent states at once
- **Binds:** E05
- **Prevents:** flicker from several status changes a second; a call for the user shown late; the sidebar losing exact status.
- **Rule:** Each slime keeps its shown animation at least `holdMs` (default 2000 ms); changes inside the hold replace a single pending value (latest wins) shown when the hold ends; `call` and `end` show at once and clear the pending value. Smoothing never touches the roster store or the sidebar. Amended E05 story 5: the variant of an animation is presentation drawn on entry and never changes smoothing; `appear` and `oops` hold for their own play instead of `holdMs`; `oops` is not urgent (it shows at once only when the hold has ended, otherwise it waits as the pending animation and is dropped when its own window ends or a later raw replaces it); `call` and `end` still cut both.

### AD-88 — Layout: project regions, seeded homes, auto integer scale, no pan or zoom
- **Binds:** E05
- **Prevents:** slimes jumping on every roster change; non-integer pixel scaling; an unreadable crowd at 500 agents.
- **Amended (FB-31, user, 2026-12-09):** no project regions any more: every project shares the whole field (one rectangle inside the insets), because a project with many agents squeezed the others into thin strips and past the visible edge. Projects stay apart by colour and shape; homes are seeded by `sessionId` over the whole field; the carry leash, wandering and search hops use the whole field. `Layout.regions` keeps one entry per project, all the same rectangle. Where the rule below says "region", read "the field".
- **Rule:** Active projects in name order are shelf-packed into regions sized by member count; each main slime's home is seeded by its `sessionId` inside its region; the integer scale is the largest `≤ slimeScale` with main-slime coverage ≤35%, never below 1; regions and coverage count main slimes only (amended 2026-12-09, E05 S2); regions change by walking, not jumping. Sprites are positioned on whole screen pixels, not whole art pixels (amended 2026-12-09, FB-30): `round(art px x scale)`, so a slime at 10 art px/s steps 1 screen px at a time; the sprite art keeps its own pixel grid and hit boxes use the drawn position. Inactive projects have no region. Pan and zoom are not built in E05.

### AD-89 — Motion and subagent orbit
- **Binds:** E05
- **Prevents:** a subagent drifting away from its parent; non-deterministic model tests.
- **Rule:** Main slimes wander inside their region at `moveSpeed`; subagents spawn at the parent's centre, move at `moveSpeed × subagentSpeedFactor` (default 1.5) and are clamped every step to `subagentRadius` from the parent. Finished subagents play their end animation once and leave. All randomness comes from a PRNG seeded per slime id. Walk cycle (amended 2026-12-09, FB-30 part 2): an `idle` slime that walks shows a walk row while moving and its idle animation while resting; each walk picks `hop` or `creep` from `fnv1a(sessionId:gait:<walk counter>)` and keeps it; `search` hops always use `search-hop`. The walk art drives the position: `art/walk.ts` holds the page's `WALKS` curves, a walk has a whole number of cycles (`round(len / stride)`, at least 1) and its progress advances at `moveSpeed` (the average), the slime standing at `from + (to - from) x dist(tc) / (cycles x stride)`, so a hop moves only in the air and a creep with its stretch and pull; the engine picks the row and the frame from the walk's phase, not the clock. A held, lifted or landing slime and `moveSpeed` 0 drop the walk. Amended E05 story 5: `sub-in` attaches at the variant's own start offset (`-anchor.dx` of the shown variant: 14 for "Виповзає з тіла", 15 for "Вистрілює дугою"), and `sub-done` variant 1 walks the subagent to the parent's centre over its play while the art stays at the cell point, after which it leaves; the 10-minute radius simulation covers both sub-work variants.

### AD-90 — Selection and z-order
- **Binds:** E05
- **Prevents:** the meadow and sidebar disagreeing on what is selected; a selected slime hidden under others.
- **Rule:** A click (≤250 ms, ≤4 px) navigates to the slime's conversation route; the glow follows the route. Draw order: ground y, then the selected slime's group (`+1e6`), then a lifted slime (`+2e6`). Hit testing returns the top-most slime.

### AD-91 — Gestures and the shadow are a pure model fed by pointer events
- **Binds:** E05
- **Prevents:** gesture rules buried in renderer callbacks; untestable feel; double prompts from one gesture.
- **Rule:** `model/gesture.ts` turns pointer events (with pointer capture) into `click | lift | move | shake | slam | land` and computes the shadow by the [shadow rule](#pick-up-shake-slam-ad-91); one shake-or-slam gesture emits exactly one `nudge`. Thresholds are constants except `liftHeight`. Amended in E05 S3 (2026-12-09): thresholds in CSS px, a slam is speed only, the nudge comes on landing, the carry is leashed, a dropped slime stays where it landed (see the section above). `model/carry.ts` holds the shadow rule and the fall; the engine owns the gesture machine and calls `onClick` and `onNudge`, so the page only forwards pointer events.

### AD-92 — The status prompt reuses existing commands, after a 3 s cancel, once a minute per agent
- **Binds:** E05, E04 (AD-66 manual ask)
- **Prevents:** a meadow-only command; prompts to working agents; accidental prompts; prompt storms; session content in a prompt (AD-20).
- **Rule:** A nudge follows the [outcome table](#status-prompt-ad-92), keyed on the core's `steer.message`, `steer.continue` and `ask.possible`: working → bounce; waiting → open its request; `steer.message` → `sessions.sendMessage`; `steer.continue` and not `origin: plugin` → `sessions.continue`; subagent → `subagents.askStatus` only when `ask.possible`; anything else → bounce with the reason. Every send waits 3 s behind a "Cancel" bubble (a focusable DOM button; Esc cancels), re-checks the status before sending, sends once with one `commandId`, and starts a 60 s per-agent cooldown on success. The text is the fixed `STATUS_PROMPT` constant (or E04's fixed ask text for subagents), never built from session content.

### AD-93 — A project's slime shape is core project data
- **Binds:** E05, E01 (projects), extends spine AD-16
- **Prevents:** each device showing a different shape for one project; the meadow inventing appearance (AD-16).
- **Rule:** `Project.shape` (`dome | drop | cube | eared`, default `dome`) is a stored column, set by `projects.register`/`projects.update` and announced by `project.updated` ([contract.yaml](contract.yaml)); API v1 grows additively; the phone ignores it.

### AD-94 — Meadow settings are per-device numbers in IndexedDB, applied live
- **Binds:** E05
- **Prevents:** non-numeric settings creeping in; settings that need a reload or a core round trip; a broken IndexedDB breaking the meadow.
- **Rule:** One zod schema of bounded numbers (`MeadowSettings`) drives defaults, validation and the Settings → Meadow tab; values persist in the device's IndexedDB as one record under the key `meadow-settings` in the existing `device` store of the `agent-hub` database, with no database version bump (`auth/device-store.ts` opens version 1, and a bump would break its open and sign-in), are clamped to bounds on read and on every set (amended E05 story 4: a stray value never throws into the frame loop), fall back to defaults when unreadable, and apply live through a small store subscription (saved after 300 ms of quiet; a failed save keeps the value in memory and shows a note). Unpairing leaves the record (`clear()` deletes only `self`). They are not sent to the core.
- **Why:** desktop-only meadow (AD-96); a device-local view preference needs no API (C1, contract unchanged by settings).

### AD-95 — Performance budget and no added hub load
- **Binds:** E05
- **Prevents:** a meadow that stutters at the user's real scale; the meadow raising core load (counter-metric).
- **Rule:** ≥60 fps displayed and JS p95 ≤4 ms per frame at 500 main + 500 subagent slimes on the Mac (benchmark uncapped ≥120 fps, p95 frame ≤8 ms); atlas bake ≤30 ms off the frame path; the loop stops while hidden or unmounted; slime targets rebuild only on roster changes; no request to the core is added beyond user-triggered commands.

### AD-96 — Desktop only; the phone and narrow windows keep the list
- **Binds:** E05, E06 (AD-73)
- **Prevents:** an unmeasured phone renderer; the phone app loading a 200 KB chunk it does not use.
- **Rule:** The meadow mounts only in the desktop entry at widths ≥720 px; `/m/` never imports it (render test). A phone meadow is a later decision after the benchmark runs on the user's phone (OQ-E05-1).

### AD-97 — Accessibility and strings
- **Binds:** E05, FB-1
- **Prevents:** an opaque canvas for assistive tech; literal UI text in meadow code.
- **Rule:** The canvas has `role="img"` and an `aria-label` summarising counts by status, refreshed at most every 5 s; keyboard and screen-reader access to agents is the sidebar's (selection is shared), and the meadow has no keyboard nudge (user, 2026-12-09); bubbles are DOM elements in an `aria-live="polite"` region, and the cancel control is a button that keeps focus where it was. Every visible string (labels, bubbles, AskReason texts, settings labels, the summary) comes from the FB-1 message module; agent titles and tool names are shown as written. Project shape gives a second cue besides colour.

### AD-98 — Tests: pure model in node, a benchmark in headless Chrome, no browser in the e2e
- **Binds:** E05
- **Prevents:** a meadow verified only by eye; a gate that needs a browser in CI; a CSP violation found only by the user.
- **Rule:** The model, art and settings are unit-tested in node per [End-to-end and checks](#end-to-end-and-checks-ad-98); layout and settings are render-tested; `npm run meadow:bench` (headless Chrome over DevTools, exact core CSP, no new dependency) is the runtime CSP and performance gate, run for stories touching render or art and at the epic gate; the e2e adds no step.

## Stack

| Dependency | Version | Why |
|---|---|---|
| `pixi.js` (web) | 8.23.0, pinned exact in the lockfile | WebGL sprite batching, hit testing and z-order; MIT; released 2026-11-11 (research [P1]), older than two weeks; WebGL path ~195 KB gzip in its own lazy chunk; the builder measures `skipExtensionImports` and keeps it only if it shrinks the chunk without breaking events |

No core dependency. The benchmark uses the installed Google Chrome and Node's built-in `WebSocket`.

## Spine impact and deferred

**Spine deferred row owned by E05, settled:**

| Deferred row | Settled |
|---|---|
| Meadow rendering library and animation model | PixiJS 8.23.0 behind a renderer interface in a lazy chunk (AD-83); runtime-baked atlases from the procedural art (AD-85); status table + smoothing (AD-86, AD-87) |

**Spine and sibling updates** (applied 2026-12-07: items 1, 2, 4 and 5 in the spine, item 3 as a dated pointer under E06 AD-80; the spine's AD-16 and AD-20 rules and the E06 AD-80 rule text point back here for the exact wording):

1. Spine AD-16: add "and `shape` (`dome | drop | cube | eared`, default `dome`), editable by the user (E05 AD-93)".
2. Spine AD-20: "Messages sent to an agent contain only what the user typed" → add "or a fixed hub text the user triggers: the E04 status ask and the E05 status prompt (AD-92)".
3. E06 AD-80: "The built client needs no inline script and no `eval`, which a build-time scan of `dist/` proves" → add "except PixiJS's guarded `Function` call sites in the `meadow-pixi` chunk, allowlisted by pattern and count, with a runtime no-violation check (E05 AD-84)".
4. Spine Contract index: register `tickets/epic-meadow-view/arch-epic-meadow-view/contract.yaml` (E05, project shape).
5. Spine Explicitly deferred decisions: mark "meadow rendering" settled.

**E01–E04 impacts** (additive, owned by E05 stories): E01 projects (shape column, commands, Settings → Projects picker); the desktop shell layout (`App.tsx`, `.hub`); `csp-scan.ts`.

### Suggested story slicing (vertical, for the PO)

| # | Slice | Delivers | After |
|---|---|---|---|
| S1 | The meadow shows every agent | `.hub` layout with sidebar routes over the list, PixiJS chunk and renderer, AD-84 scan allowlist, art port with goldens (dome, project colour, 10% translucency) and round-1 variant 1 as stand-in animations, status table, smoothing, layout and wander, inactive/ended/removed handling, canvas summary, settings defaults module, `meadow:bench` | FB-1 merged |
| S2 | Subagents and selection on the meadow | Subagent slimes (spawn, orbit, speed factor, stuck, done/failed, leave), click selection through the URL, glow and `sel` overlay, z-order groups, sidebar → meadow glow | S1 |
| S3 | Pick up, shake and slam to ask for status | Gesture model and shadow rule, lift/shake/slam animations, prompt outcome table, cancel bubble, cooldown, the three commands, AskReason bubbles | S2 |
| S4 | Meadow settings and project shapes | Settings → Meadow tab from the schema with IndexedDB persistence and live apply; `Project.shape` migration, contract, commands and Settings → Projects picker; all four shapes baked | S2 |
| S5 | Chosen animations and the E05 gate | The user's picks (round 1, plus round 2 for a main slime appearing) on the art page, then in `art/` with new goldens; full benchmark; manual acceptance | S3, S4 |

S1 → S2 → S3 is one lane (scene model and `Meadow.tsx`); S4 follows S2 (it shares the scene model and art baking) and may run beside S3 (Settings pages, core projects); S5 closes.

### Deferred to `bmad-build`

- File names inside `meadow/` beyond the seams above; the settings record's key name in the `device` store.
- The exact PixiJS call-site patterns and pinned count in `csp-scan.ts` (read from the built chunk).
- Bubble, effect and dust art details within the accepted style; exact Ukrainian wording (FB-1 module).
- Benchmark harness layout (the research's harness was in a temporary folder and is not kept; the research's Setup section describes the scene to rebuild).

## Open questions

- **OQ-E05-1 — Meadow on the phone** (user). Recommendation: desktop only in E05 (AD-96); decide a phone meadow later, after the benchmark runs on the user's phone.
- **OQ-E05-2 — Animation picks** (user, before S5). Pick one variant per state on `slime-animations-1.html`; round 2 adds what round 1 lacks (a main slime appearing, a silent subagent). Recommendation: S1–S3 build with variant 1 as a stand-in. **Answered by the user 2026-12-07: the picks are in `docs/backlog.md` FB-14 (several variants for most states; the meadow plays one of the picked variants at random, chosen from the slime's seeded RNG each time it enters the state; Lifted = variants 1 and 2 as one continuous lift-and-drag motion, never an instant jump). S1–S3 still build with variant 1 as a stand-in; S5 wires the picks and the random choice.**
- **OQ-E05-3 — "Stuck" for a main agent** (user). The core has no stuck state for main agents. Recommendation: show `stuck` for an idle session with `alert: turn_error`.
- **OQ-E05-4 — Status prompt text** (user). Recommendation: one fixed English line, "Status check from the hub: in one or two sentences, what are you doing and are you blocked?"
- **OQ-E05-5 — Waking an asleep agent from the meadow** (user). `sessions.continue` starts its `claude` process again under the hub's session host (spends tokens; a PhpStorm session would move to the hub). Recommendation: allow it behind the 3 s bubble worded "Wake <title>?" for sessions not started from PhpStorm; an asleep PhpStorm session only bounces with "open it in PhpStorm".

## Assumptions

- [ASSUMPTION: FB-1's message module merges before S1 starts; if not, S1 adds its keys to a stub with the same lookup signature and FB-1 absorbs them]
- [ASSUMPTION: the meadow animates status frames even with macOS reduce motion on, as the user asked of the art page (commit 952f1ff); `moveSpeed` 0 stops wandering]
- [ASSUMPTION: the PixiJS chunk's `Function` call sites are guarded dead paths once `pixi.js/unsafe-eval` is imported, as the research measured for 8.23.0; the benchmark's runtime check confirms it per build]
- [ASSUMPTION: 500 agents is the scale bound (FB-14: "once showed 500"); above it the auto scale stays at 1 and slimes overlap rather than the field scrolling]
- [ASSUMPTION: per-device settings are acceptable because the meadow is desktop-only and the user mainly uses the Mac window]

## Review notes

Architecture review, 2026-12-07 (one pass, headless). Fixed in place: PixiJS's several chunks grouped under `meadow-pixi*` with one pinned total for the scan (high); the outcome table keyed on `steer.message`/`steer.continue`, with no wake of PhpStorm sessions (medium); `sub-silent` for silent subagents and a pinned `endReason` → `sub-err` mapping (medium); settings in the existing IndexedDB `device` store without a version bump, which would break sign-in (medium); epic R1's full-page exceptions (medium); end animations only on observed transitions, atlas `size` defined, `holdMs` capped at 4 s under OKR-4, the temporary benchmark harness dropped, and the import test named as the stand-in for a load run (low).
