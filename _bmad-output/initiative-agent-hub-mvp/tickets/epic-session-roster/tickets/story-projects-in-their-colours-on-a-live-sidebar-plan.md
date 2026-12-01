---
title: 'Projects in their colours on a live sidebar'
type: feature
ticket: '3'
created: '2026-12-01'
status: built
baseline_revision: 'e0047d94301644202b2a9fcbcc96ba4febf77d07'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/tickets/story-projects-in-their-colours-on-a-live-sidebar.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** After story 2 the paired sidebar has a socket but nothing to show: there are no projects, no snapshot, and a reconnecting client cannot catch up (any resume that is not exactly current resyncs). R1 (project part) and R7 (catch-up part) need project registration with palette colours, a snapshot, a ring buffer with resume/resync, and a web store that follows snapshot-then-resume.

**Approach:** Add contract schemas (Color + palette, Project, Session, Health, Snapshot, project commands and event data), a project repository and path/palette rules in the core, the three `projects.*` commands on the existing command runner, `GET /api/v1/snapshot`, and a ring buffer in `EventBus` that the event socket replays from. In the web client add one roster store (snapshot + events), sidebar project groups on `/`, project management on `/settings`, and the connection banner.

## Boundaries & Constraints

**Always:**
- The story file's 9 requirements are the acceptance bar; arch-epic sections API v1 endpoints, Error codes, Field lists, Event stream (AD-31), Roster, removal and history (`projects.remove`), Web client, AD-31 and AD-34, plus contract.yaml shapes, are binding.
- Registering only `realpath`s and `stat`s the path; nothing inside a project directory is read or written. No session content in logs or the store; log fields stay ids/codes/numbers (no paths, no project names).
- The web client holds no hub logic (INV-1): it never validates paths or colours and never picks a colour; it sends the user's input and renders the core's projects and rejection codes. Every response and frame is parsed with `@agent-hub/contract`.
- Events are published after the command's transaction commits, synchronously in the same handler (existing `afterCommit`), so a snapshot built synchronously is consistent with `bus.seq`.
- Tests use temp `AGENT_HUB_HOME`, port 0 or non-zero offsets, project dirs under the repo's git-ignored `sandbox/` (created and removed by the tests), an injected home dir for the `$HOME` rule; never `~/.agent-hub`, ports 47800/47801 or `~/.claude/`.
- Contract changes are additive; `schema/v1.json` is regenerated and committed. No new libraries.

**Never:**
- Sessions in the snapshot from any source, session discovery, session rows in the sidebar, `session.added/updated`, the roster-window sweep (stories 1.4, 1.9); `sessions.remove` and history (1.9); `health.updated` or real health values (later stories); reconcile and `resync {reconcile}` (1.7); a CLI project command (AD-34).
- Change pairing, tokens, the socket's auth and close codes, or `0001-init.sql` (no migration needed); touch `~/.claude/settings.json`, `.idea/claudeCodeEditorTabs.xml` or any other `~/Projects/` folder; delete anything outside `hub.db` on project removal.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Register | `{commandId, path}` absolute or `~`/`~/…`, existing dir, no overlap | 200 `{project}`: `rootPath` realpath, `name` = basename (≤64), `color` first unused palette colour (`#E5484D` first); `project.registered {project}` broadcast | path neither absolute nor `~`-prefixed → 400 `bad_request` envelope (not stored) |
| Register with name/colour | `name` 1–64, `color` upper `#RRGGBB` | stored as given | lower-case / malformed colour → 400 rejected `color_invalid` |
| Palette full | 12 colours used | least-used palette colour, lowest index on ties | — |
| Bad path | missing (ENOENT/ENOTDIR), a file, `/`, `$HOME`, same root, inside or above a root | rejected `path_not_found` 400 / `path_not_directory` 400 / `path_forbidden` 400 / `path_already_registered` 409 / `path_overlaps` 409; nothing stored | — |
| Update | `{commandId, projectId, name?, color?}` | 200 `{project}` with new `updatedAt`; `project.updated {project}` | unknown → 404 `project_not_found`; bad colour → 400 `color_invalid`; neither field → 400 `bad_request` |
| Remove | `{commandId, projectId}` with seeded session rows | 200 `{}`; one `session.removed {sessionId, projectId, reason:"project_removed"}` per roster session (not removed, live or within `rosterWindowHours`), then `project.removed {projectId}`; project and all its session rows deleted | unknown → 404 `project_not_found` |
| Idempotency | same `commandId` + body | stored answer, no second event | other body → 409 `command_id_reused` |
| Snapshot | token | `{epoch, seq, generatedAt, core {version, startedAt, reconciledAt}, health (defaults), projects, sessions: []}` | no token → 401 |
| Resume in buffer | `auth` + `resume {epoch, S}`, S in [oldest−1, current] | `ready {seq: current, replayed: n}` then the n events after S in order; no `resync` | — |
| Resume out of buffer | S < oldest−1 (2,000 events or 15 min pruned), S > current | `ready {replayed:0}` then `resync {reason:"gap"}` | other epoch → `resync {reason:"epoch_changed"}` |
| Banner | socket connecting / reconnecting attempt n / resync snapshot reload / no frame 60 s | `connecting` / `reconnecting (n)` / `resyncing` / `stale`; hidden once `ready` (and any reload) is done | — |

</intent-contract>

## Code Map

Baseline: story 2 (commit `e0047d9`). Story 2's plan Code Map and Design Notes still hold (ApiContext, command runner, AuthState, WsLike, test support).

- `packages/contract/src/v1/{common,commands,events,errors,index}.ts` -- add schemas here; `v1Schemas` drives `schema/v1.json` via `npm run contract:check`. `CommandNames`, `EventTypes` are consts to extend. `ErrorCodes` already lists every project code.
- `packages/core/src/api/commands.ts` -- `registerCommand(app, ctx, spec)` (token, parse, idempotency in `BEGIN IMMEDIATE`, `afterCommit`), `accepted`/`rejected` helpers; add `registerProjectCommands` beside `registerDeviceCommands` (or a new `project-commands.ts` reusing them).
- `packages/core/src/api/server.ts` -- `ApiContext`, `buildApi` registration order; add snapshot route and project commands.
- `packages/core/src/api/events-socket.ts` -- `serveSocket`: replace the "no ring buffer yet" resume block with a buffer lookup; keep auth, timers and closes unchanged.
- `packages/core/src/events/bus.ts` -- `EventBus` (epoch, seq, publish, subscribe); add the ring buffer here with the injected `now`.
- `packages/core/src/store/devices.ts` -- repository style to mirror (raw row → typed row → wire); `countRows` already counts `projects`.
- `packages/core/migrations/0001-init.sql` -- `projects(id, root_path UNIQUE, name, color CHECK upper hex, palette_index, created_at, updated_at)`, `sessions(... project_id FK ON DELETE CASCADE, live, removed_at, last_activity_at ...)`; foreign keys are on (`openStore`).
- `packages/core/src/main.ts`, `src/config.ts` -- wire new ApiContext fields (`config.rosterWindowHours`, `lock.startedAt`); `settings.ts` `expandHome` for `~`.
- `packages/core/test/support/api.ts` -- `createTestApi`/`pairedDevice`; extend with the new ApiContext fields and options (home dir, clock). `test/api/events.test.ts` has the WS `connect`/`authed` helpers (resume tests extend it); its existing resume expectations change with the buffer.
- `packages/web/src/{app-state.ts,api/events.ts,api/client.ts,pages/HomePage.tsx,pages/SettingsPage.tsx,App.tsx,styles.css}` -- `EventSocket` (status, backoff, `onEvent`), `sendCommand`/`requestJson`, `session.authed`, `useSyncExternalStore` pattern; `api/events.test.ts` FakeSocket pattern for store tests.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/{projects.ts,sessions.ts,snapshot.ts,commands.ts,events.ts,index.ts}`, `schema/v1.json` -- `Color` (upper hex) and `PALETTE` (12 colours in contract order), `ProjectId`, `Project`, `SessionState`, `ActivityKind`, `Origin`, `Holder`, `EndReason`, `Activity`, `Session`, `Health` (+ default constant), `Snapshot`; `ProjectsRegister` (`path` string, `name?` 1–64, `color?` plain string), `ProjectsUpdate`, `ProjectsRemove` and their `…Accepted`; `ProjectRegisteredData`, `ProjectUpdatedData`, `ProjectRemovedData`, `SessionRemovedData`; extend `CommandNames`, `EventTypes`; regenerate schema -- C7, req 6, 9.
- [x] `packages/core/src/events/bus.ts` -- ring buffer (2,000 events, 15 min, whichever smaller, pruned on publish and lookup) and `resume(epoch, seq)` → `{events}` or `{resync: reason}` -- AD-31, req 7.
- [x] `packages/core/src/store/projects.ts` -- project CRUD, palette usage, roster session ids of a project (`removed_at IS NULL AND (live = 1 OR last_activity_at >= cutoff)`), delete -- AD-34, req 5.
- [x] `packages/core/src/domain/projects.ts` -- pure rules: path resolution (`~` via injected home, realpath, stat) → code; overlap check; palette pick; name default -- req 1–3, unit-testable.
- [x] `packages/core/src/api/{project-commands.ts,snapshot-route.ts,server.ts,events-socket.ts}` -- the three commands on `registerCommand` (events in `afterCommit`), `GET /api/v1/snapshot`, resume via the buffer -- req 1–7.
- [x] `packages/core/src/main.ts` -- pass roster window, start/reconcile times, home dir, health default.
- [x] `packages/web/src/{state/roster.ts,api/projects.ts,api/events.ts,app-state.ts,components/Banner.tsx,pages/HomePage.tsx,pages/SettingsPage.tsx,App.tsx,styles.css}` -- roster store (snapshot then resume, in-order apply, gap → reload, resync → reload), API calls parsed with the contract, socket sends `resume` from the store and exposes banner state, sidebar project groups (colour bar, name, session count), `/settings` register (path, optional name, palette picker), rename, recolour (palette + hex text), remove (confirm), errors by code -- req 1, 4, 7, 8.
- [x] tests: `packages/core/src/domain/projects.test.ts` (palette incl. 13th/ties, every path rule), `src/events/bus.test.ts` (replay, gap by count and by age with clock, future seq, epoch change); `packages/core/test/api/projects.test.ts` (each command, every error code, idempotent replay emits nothing, two sockets get `project.updated`, removal event order with seeded sessions incl. removed/aged/live rows, nothing outside `hub.db` changes — dir listing and mtime of the project dir unchanged — re-register new id), `test/api/snapshot.test.ts` (contract-valid, `seq` = last event, `sessions` empty with seeded rows); extend `test/api/events.test.ts` (resume replays 2, gap after 2,001 events, gap after 15 min, epoch change); `packages/web/src/state/roster.test.ts`, `src/api/projects.test.ts` (contract parsing, banner states, catch-up order).

**Acceptance Criteria:**
- Given a running dev core on an offset port and a paired Node client, when it registers a `sandbox/` dir by `~`-relative or absolute path, then a second connected client receives `project.registered` and `GET /api/v1/snapshot` lists the project with `#E5484D`.
- Given a client that applied events up to S and closed its socket, when two projects change and it reconnects with `resume {epoch, S}`, then it gets `ready.replayed` 2, both events in order, and no `resync`.
- Given the built web client signed in (manual, headless Chromium if drivable), when a project is registered, recoloured and removed on `/settings`, then `/` shows its group with colour bar, name and count 0, the new colour, then no group; stopping and restarting the core shows the banner, then current state.
- Given the repo, when `npm run build`, `typecheck`, `lint`, `test`, `contract:check` run, then all pass and `contract:check` reports only additive changes.

## Implementation Notes

- Extra files beyond the Code Map: `web/src/pages/ProjectsSettings.tsx` (the `/settings` projects section), `web/src/testing/fake-socket.ts` (shared `FakeSocket`), `core/test/support/{ws.ts,sandbox.ts,sessions.ts}` (WS helpers moved out of `events.test.ts`, `sandbox/` dirs, raw session seeding).
- `ProjectsRegister.path` carries the shape regex `^(?:/|~$|~/)` in zod, so a relative or `~user` path is a 400 `bad_request` envelope that is not stored. `ProjectsUpdate` uses a zod `refine` for "name or colour"; `toJSONSchema` drops it, so the schema lists both as optional.
- Register checks the colour first (`color_invalid`), then the path rules. Update checks `project_not_found` before `color_invalid`.
- `$HOME` is forbidden by its literal path and by its realpath.
- Ring buffer: `EventBus.resume(epoch, seq)` → `{events}` | `{resync}`. It prunes by count and by age (strictly older than 15 min) on publish and on lookup. An empty buffer accepts only `seq = current`.
- `EventSocket` gained `resume()`, `onControl`, `getAttempt` and a `stale` status. After `stale` it pings, and if the link stays silent 10 s more it drops the socket and redials with `resume`. This is recorded in `docs/decisions.md`.
- `RosterStore` starts the socket itself once the first snapshot is in. `App.tsx` starts and stops the store instead of the socket. The banner shows only while signed in.

## Plan Change Log

## Review Triage Log

### 2026-12-01 — Review pass
- verdicts: 3 findings — high 0, medium 1, low 1, false 1, maybe-false 0
- findings:
  - `[medium]` `[patch]` `ProjectItem` seeded the rename and hex inputs once from `useState(project.name/color)`, so after another client's `project.updated` pressing Rename/Set colour sent stale values back and silently undid that change; a palette click also pre-set `hex` before the core answered — confirmed in `ProjectsSettings.tsx`; fixed: opening the editor re-seeds both inputs from the current project, `hex` follows `project.color` via an effect, palette clicks no longer pre-set `hex`.
  - `[low]` `[patch]` `RosterStore.stop()` did not reset `loadAttempt`, so a restart after failed snapshot loads waited the escalated retry delay — confirmed (reset only on a successful load); fixed: `stop()` sets `loadAttempt = 0`.
  - `[false]` `[reject]` The `small` class used in `HomePage`/`ProjectsSettings` is undefined — refuted: `.small { font-size: 0.85rem; }` exists at `packages/web/src/styles.css:55` (from story 2).

## Design Notes

- `ApiContext` grows `projects: {homeDir: string; rosterWindowMs: number}`, `snapshotCore: () => Snapshot["core"]`, `health: () => Health`. Until story 1.7, `reconciledAt` = `startedAt` (lock time); `health` returns the default (`agentsPoll ok, swttch absent, history ok`, nulls). Admin status untouched.
- `color` in register/update bodies is a plain string in zod so a lower-case or malformed value reaches the handler and is rejected `color_invalid` (stored like any command answer), not `bad_request`. `palette_index` = the colour's palette index or null; usage counts projects per palette colour.
- Path check order: shape (zod) → expand `~` → `realpathSync.native` (ENOENT/ENOTDIR/other → `path_not_found`) → `statSync` not dir → `path_not_directory` → equals `/` or realpath(home) → `path_forbidden` → equals a root → `path_already_registered` → `a.startsWith(b + "/")` either way → `path_overlaps`. Runs inside the command transaction so two concurrent registers cannot both pass.
- Removal: inside the transaction collect roster session ids (ordered by `last_activity_at DESC, session_id`), delete the project (cascade); `afterCommit` publishes the `session.removed` events then `project.removed`.
- Resume: send `ready {epoch, seq: bus.seq, replayed: n}` first, then the n buffered events, then subscribe — all in one synchronous block, so nothing is missed or doubled. Out-of-buffer keeps story 2's `ready` + `resync` order.
- Web store state: `{epoch, seq, projects, sessions, phase}`. Start: fetch snapshot, then socket `auth` with `resume {epoch, seq}`. Events: ignore other epoch or `seq ≤ current`; `seq = current+1` applies; a gap triggers a snapshot reload. `resync` → phase `resyncing`, reload snapshot, buffer events arriving meanwhile and apply those with `seq` > snapshot seq. Reconnect resumes from the store's position. Banner = `connecting` (first connect) / `reconnecting (n)` / `resyncing` / `stale` (60 s since last frame while open) / none.
- Keep one command runner; project handlers follow the device ones rather than a new abstraction.

## Verification

Run on 2026-12-01:
- `npm run build && npm run typecheck && npm run lint && npm test && npm run contract:check`: all exit 0 (30 files, 207 tests). The schema was regenerated against HEAD's `v1.json` and reported "additive changes only".
- Spawned core on an offset port (scratch Node client): registering `~/Projects/agent-hub/sandbox/manual-a` sent `project.registered` to a second socket, and the snapshot listed it with `#E5484D`. `/` was rejected with `path_forbidden`; an absolute path got `#F76B15`. After two updates, resuming from S gave `ready.replayed` 2, then seq S+1 and S+2, with no `resync`. `git status` was unchanged.
- Headless Chrome over CDP, against the built client served by the core: pair, register on `/settings` (`/` → `path_forbidden`), and `/` shows the group with colour bar `#E5484D`, the name and count 0. Recolouring to `#0090FF` showed on `/`, and lower-case hex was rejected with `color_invalid`. A rename from another client showed live. Stopping the core showed `reconnecting (1)`; after a restart the banner cleared, the state was current and events flowed again. Removing the project left no group.

**Commands:**
- `npm run build && npm run typecheck && npm run lint && npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean after `contract:check`.

**Manual checks (if no CLI):**
- Start `AGENT_HUB_HOME=$(mktemp -d)/h AGENT_HUB_PORT_OFFSET=<n> node --conditions=development packages/core/src/main.ts`; pair a client; register `sandbox/manual-a` → snapshot shows it; register `/` → `path_forbidden`; `git status --porcelain` unchanged.
- Browser (headless Chromium via CDP if drivable, else residual risk): `/settings` register, recolour, remove; `/` groups and banner after a core restart.

## Auto Run Result

Status: built

**Summary.** R1's project part and R7's catch-up part. Paired clients register (`~` or absolute path, realpath + stat only), rename, recolour and remove projects through `projects.register/update/remove` on the idempotent command runner; colours come from the 12-colour palette (first unused, then least-used lowest index), malformed colours are `color_invalid`, and bad paths get `path_not_found/not_directory/forbidden/already_registered/overlaps`. Removal emits one `session.removed {project_removed}` per roster session, then `project.removed`, and deletes the project and its session rows only from `hub.db`. `GET /api/v1/snapshot` returns `epoch`, `seq`, `generatedAt`, `core`, default `health`, projects and an empty `sessions`. The event bus keeps a ring buffer (2,000 events or 15 min); `resume` replays (`ready.replayed` n) or answers `resync {gap|epoch_changed}`. The web client has one roster store (snapshot, then socket with `resume`, in-order apply, reload on gap/resync), sidebar project groups (colour bar, name, count), project management on `/settings`, and the connection banner (`connecting`, `reconnecting (n)`, `resyncing`, `stale`).

**Files changed.**
- `packages/contract/src/v1/{projects,sessions,snapshot,commands,events,index}.ts`, `schema/v1.json`: Color/PALETTE, Project, Session types, Health, Snapshot, project commands and event data (additive).
- `packages/core/src/{domain/projects.ts,store/projects.ts,api/project-commands.ts,api/snapshot-route.ts}`: registration rules, repository, commands, snapshot route.
- `packages/core/src/{events/bus.ts,api/events-socket.ts,api/server.ts,main.ts}`: ring buffer and resume, new ApiContext fields.
- `packages/web/src/{state/roster.ts,api/projects.ts,api/events.ts,app-state.ts,components/Banner.tsx,pages/HomePage.tsx,pages/ProjectsSettings.tsx,pages/SettingsPage.tsx,App.tsx,styles.css}`: store, API, socket resume/stale, sidebar, settings, banner.
- Tests: core domain, bus, projects, snapshot and resume tests with `test/support/{ws,sandbox,sessions}.ts`; web roster, projects API and socket tests with `src/testing/fake-socket.ts`.
- `docs/decisions.md`: the client redials a silent event socket (extends AD-31).

**Review findings.** One quick-lens pass, 3 findings: 2 patched (medium 1: stale project editor inputs could undo another client's change; low 1: snapshot retry counter not reset on stop), 0 deferred, 1 rejected as false (`.small` class exists at `styles.css:55`).

**Follow-up review recommendation:** false. Patched: high 0, medium 1, low 1. No high and fewer than two medium.

**Verification.** `npm run build`, `typecheck`, `lint`, `test` (30 files, 207 tests) and `contract:check` all exit 0 after the patches; `contract:check` against the baseline `v1.json` reports additive changes only. Implementer runs: a spawned core on an offset port with Node clients (register via `~`, second socket gets `project.registered`, snapshot shows `#E5484D`, `/` → `path_forbidden`, resume after two missed updates → `replayed` 2 in order, no `resync`); headless Chrome over CDP against the built client (register/recolour/remove on `/settings`, groups on `/`, `color_invalid` shown, live rename from another client, banner `reconnecting (1)` then cleared after a core restart). `git status` unchanged after the runs. Matrix audit: every I/O row has a passing test.

**Residual risks.** The stale-socket redial (ping after 60 s silence, drop after 10 s more) goes beyond the plan and is recorded as a decision for the user to confirm. The project editor fix is covered by typecheck and lint only (no UI tests in the web package). Root overlap compares realpaths byte-wise, so a case-variant path on case-insensitive APFS may not be caught if realpath keeps the typed case. A network failure during re-sign-in after a core restart still shows story 2's full-page "not reachable" state instead of only the banner. `Session` enums are closed in zod, which story 4 should revisit against the contract's open-enum note. The visible-browser manual check is still the user's.
