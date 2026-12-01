---
title: 'Sessions appear and track state by polling'
type: feature
ticket: '4'
created: '2026-12-01'
status: built
baseline_revision: '12a79341b2834a87a8b7bc0ae121011f0bf770b1'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/tickets/story-sessions-appear-and-track-state-by-polling.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** After story 3 the sidebar shows project groups but no sessions: nothing discovers Claude Code sessions, the snapshot's `sessions` is always empty and `health` is a constant. R2 (discovery under registered roots only) and R3 (state from `claude agents --json`) need a poller, membership, the roster reducer's poll path, liveness, write-through storage, events and sidebar rows; later stories need the `e2e/` harness and an `agents --json` fixture recorder.

**Approach:** Add an `agents-poller` adapter (scheduled `claudeBin agents --json`, zod row parse), a `process-probe` adapter (`kill(pid, 0)`), `domain/membership`, `domain/activity` (state rows only) and a synchronous `domain/roster` reducer implementing rows P1–P9, X1, X2 and the agents-poll health, whose changes are written through to `sessions` and published as `session.added` / `session.updated` / `health.updated`. Snapshot reads the roster. The web store folds the new events and the sidebar renders ordered session rows and a health banner. The `e2e/` workspace gets the stream-json harness, a fixture recorder and one gated harness check for criteria 1 and 10.

## Boundaries & Constraints

**Always:**
- The story file's 12 requirements are the acceptance bar; the arch-epic's transition table (P1–P9, X1, X2, Membership), Activity table, Field lists, Poll scheduling, Data schema `sessions`, Web client (session row, banner) and contract.yaml shapes are binding.
- Rows whose `cwd` is outside every registered root (and whose `sessionId` is not already known) are dropped in memory in the same tick they are parsed: never stored, logged, recorded, put in an event or kept in any structure beyond the realpath cache. Raw `agents --json` stdout is never logged. Logs carry ids, states, codes and counts only.
- Store only the arch-epic's `sessions` metadata columns; no session content. Never read `~/.claude/sessions/*.json`.
- The web client holds no hub logic (INV-1): it orders and renders the core's sessions, colours come from the project by `projectId`; titles and tool names render as text only.
- Tests: temp `AGENT_HUB_HOME`, offset or 0 ports (never 47800/47801, never `~/.agent-hub`), a fake `claudeBin` script; only the gated harness check and the recorder run the real `claude`, and only with cwd under `<repo>/sandbox/e2e/`. The harness passes its own `--settings` file; never touch `~/.claude/settings.json`, `.idea/claudeCodeEditorTabs.xml` or any other `~/Projects/` folder.
- Contract changes are additive; regenerate and commit `schema/v1.json`. No new runtime libraries.

**Never:**
- Hook ingress, hook-driven rows H1–H15, tool-based activity kinds, debounced polls (story 1.5); plugin origin/holder, registry, `ps` CPU sampling (1.8); `SessionEnd`, tombstone setting, reconcile on start/wake (1.7); `sessions.remove`, un-removal row R1, setting or clearing `removed_at`, the roster-window sweep, history (1.9); poll-child CPU accounting via `/usr/bin/time` (1.10); doctor, `e2e/src/run.ts` (1.11).
- Change project commands or their events beyond the roster forgetting a removed project's sessions (criterion 10); change pairing/auth/socket close codes or `0001-init.sql`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| P1 discover | row under a root (or subfolder), unknown `sessionId`, pid alive | session created: `state` from `status`, `live`, `origin` `background` if `kind=background` else `cli`, `title` ← `name` (≤200), `relativeCwd` (`""` at root), `holder:"none"`; `session.added` | pid dead → not created |
| Outside | row `cwd` under no root, unknown id | nothing: no row, event, log line, store row | — |
| Status map | `busy`/`waiting`+`waitingFor:"permission prompt"`/`idle` | `working` / `waiting` + `permission_prompt` / `idle`; `session.updated {session}` full object | unknown `status`: `idle` at P1/P3, else no change (P8), value kept for doctor |
| P3 revive | not-live known session listed, pid alive | `live`, new `pid`, state from status, `endReason` cleared | — |
| P4/P5 | live, same mapped state | `pid`, `backgroundId`, `backgroundState` follow row; `title` only while null; `waitingFor` refined; `missCount=0` | — |
| P6/P7 | live, other state | applies when `poll.startedMono ≥ lastStateHookMono + hookGraceMs`, else no change | — |
| P2 | tombstone active, row pid = tombstone pid | ignored | — |
| P9 | two rows one `sessionId` | latest `startedAt` wins; warn log (id only) | — |
| X1 | live session missing from a successful poll started after `lastStateHookMono` | 1st miss: `missCount=1`; 2nd miss or dead pid → `live:false`, `asleep` (`ended` if `endReason` ∈ clear/logout/prompt_input_exit) | failed polls never count |
| X2 | `agentsPoll=failing`, pid dead on 2 probe ticks in a row | not live as X1 | alive tick resets the count |
| Health | 2 failed/timed-out polls in a row; then 1 success | `failing` + `health.updated`; then `ok` + `health.updated` | non-zero exit, timeout (4 s, child killed), bad JSON, non-array = failure; a single bad row is dropped |
| Cadence | any roster session `working`/`waiting` | next poll at `lastStart + 4000`, else `+ 15000`; one in flight | no registered project → no poll |
| Project removed | live sessions of proj-b | story 3's `session.removed {project_removed}`, rows deleted, roster forgets them; later polls drop them as outside | — |
| Activity | asleep / ended / idle / waiting / working | `sleeping` / `idle` / `idle` / `calling_user` / `thinking`, `tool:null`; `since` resets only on kind/tool change | — |
| Recorder | rows from sandbox and another folder | only sandbox rows written to `packages/core/fixtures/claude-<ver>/` | foreign row written nowhere |

</intent-contract>

## Code Map

Baseline: story 3 (commit `12a7934`). Its plan's Code Map and Design Notes still hold (ApiContext, `registerCommand` with `afterCommit`, EventBus ring buffer, RosterStore, test support).

- `packages/contract/src/v1/{sessions,events,index}.ts` -- `Session`, `Health`, `DEFAULT_HEALTH` exist; add `SessionAddedData`, `SessionUpdatedData` (`{session}`), `HealthUpdatedData` (`{health}`), `EventTypes.sessionAdded/sessionUpdated/healthUpdated`; register in `v1Schemas` (index.ts) and regenerate via `npm run contract:check`.
- `packages/core/migrations/0001-init.sql` -- `sessions` table already has every column (read-only).
- `packages/core/src/config.ts` -- `claudeBin`, `pollBusyMs`, `pollIdleMs`, `pollTimeoutMs`, `hookGraceMs`, `rosterWindowHours` already parsed; nothing to add.
- `packages/core/src/main.ts` -- boot: build the roster after the store opens (load stored sessions), pass `roster` into `buildApi`, replace `health: () => DEFAULT_HEALTH` with the roster's health, start poller and probe at "Step: schedulers", stop them (kill an in-flight child) in `shutdown`.
- `packages/core/src/api/server.ts` -- `ApiContext`: add `roster`. `snapshot-route.ts`: `sessions: []` → roster sessions. `project-commands.ts`: in `projects.remove` `afterCommit`, call `ctx.roster.forgetProject(projectId)` before publishing (only change there).
- `packages/core/src/store/projects.ts` -- `listProjects` (roots for membership), `rosterSessionIds` (same roster rule the snapshot uses). Mirror its raw-row → typed → wire style in a new `store/sessions.ts`. `store/commands.ts` `inTransaction` for write-through.
- `packages/core/src/log.ts` -- `LogFields` ids/codes only.
- `packages/core/test/support/{api.ts,sessions.ts,core-process.ts,sandbox.ts}` -- `createTestApi` must build a roster (no poller); `seedSession` writes raw rows; `startCore` spawns real cores (boot tests register no project, so no poll runs; any spawned-core test that registers a project writes `config.json` with a fake `claudeBin`).
- `packages/web/src/{state/roster.ts,pages/HomePage.tsx,components/Banner.tsx,styles.css}` -- `RosterStore.fold` (add session upsert and health), `RosterState` (add `health`), `bannerOf`; HomePage groups (add session rows under each group).
- `e2e/{package.json,tsconfig.json,src/run.ts}` -- empty workspace skeleton; `vitest.config.ts` already runs `e2e` as a project.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/{events,index}.ts`, `schema/v1.json` -- session.added/updated and health.updated data schemas and event types -- contract.yaml events, criterion 3, 6.
- [x] `packages/core/src/adapters/agents-poller/{row.ts,poller.ts}` -- `AgentRow` zod (`cwd`, `kind`, `startedAt` required; `pid`, `sessionId`, `name`, `status`, `waitingFor`, `id`, `state` optional; passthrough of unknown keys kept in memory only); `runAgentsJson(claudeBin, timeoutMs)` via `execFile` (`agents --json`, SIGKILL on timeout, maxBuffer 16 MiB); scheduler: one in flight, next at `lastStart + (roster.anyBusy() ? busy : idle)`, skip while no project is registered, injected clock/timers for tests -- criteria 1, 6.
- [x] `packages/core/src/adapters/process-probe.ts` -- `isAlive(pid)` (`kill(pid,0)`: ok or EPERM → alive, ESRCH → dead); 10 s tick sending a `probe` signal for live sessions -- criterion 5 (X1, X2).
- [x] `packages/core/src/domain/membership.ts` -- realpath cached per string (bounded), equal-or-under exactly one root, `relativeCwd` -- criteria 1, 2.
- [x] `packages/core/src/domain/activity.ts` -- state rows of the AD-16 table with `tool: null`, `since` kept unless kind/tool changes; signature ready for story 5's open tool -- criterion 8.
- [x] `packages/core/src/domain/roster.ts` -- `Roster`: in-memory entries (wire fields + `missCount`, `probeDeadCount`, `lastStateHookMono`, `tombstone`, `endReason`, `removedAt`), `load(records)`, `apply(signal)` for `poll` / `pollFailed` / `probe` → `Change[]` (session record + `added|updated|none`, health), `forgetProject`, `rosterSessions(now)`, `anyBusy()`, `health`, unknown-status census; injected `roots()`, `isAlive()`, `hookGraceMs`, `rosterWindowMs` -- criteria 1–8.
- [x] `packages/core/src/store/sessions.ts` + a small apply-and-commit function (e.g. `domain/roster-sink.ts`) -- `upsertSession`, `loadSessions`, `toWireSession`; one `inTransaction` per signal, then publish events after commit -- criteria 3, 12.
- [x] `packages/core/src/{main.ts,api/server.ts,api/snapshot-route.ts,api/project-commands.ts}` -- wiring as in Code Map -- criteria 1, 6, 10.
- [x] `packages/web/src/{state/roster.ts,pages/HomePage.tsx,components/SessionRow.tsx,components/HealthBanner.tsx,styles.css}` -- fold `session.added/updated` (upsert by `sessionId`) and `health.updated`; rows ordered `waiting, working, idle, asleep, ended` then `lastActivityAt` desc; row = colour bar from project, title else first 8 chars of `sessionId`, state chip, activity kind + tool + relative since (re-rendered every 15 s), origin glyph; health banner while `agentsPoll=failing` -- criteria 6, 9, 10.
- [x] `e2e/src/{harness.ts,record-fixtures.ts,fixture-filter.ts,support/hub-client.ts}`, `e2e/package.json` -- harness: `claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio --permission-mode default --session-id <uuid> --settings <harness file>` with cwd asserted under `<repo>/sandbox/e2e/`, stdout kept in memory, `close()`/`kill()`; recorder: start idle harness sessions, read `claude --version`, run `agents --json`, keep only rows under `<repo>/sandbox/`, replace that prefix with `$SANDBOX`, write `packages/core/fixtures/claude-<version>/agents-json.json`; minimal hub client (admin-socket pairing code, WebCrypto pair/challenge/token, snapshot, commands, WebSocket) -- criteria 1, 10, 11.
- [x] `packages/core/fixtures/claude-2.1.333/agents-json.json` -- recorded by running the recorder once (no model turn needed: an idle stream-json session is listed with `status: "idle"` before any message).
- [x] tests: `domain/roster.test.ts` (every P1–P9, X1, X2 incl. P7 grace and P2/X1 `ended` via seeded entry fields, membership incl. subfolder and fixed `projectId`, outside rows leave no trace, events added/updated, health transitions), `domain/activity.test.ts`, `domain/membership.test.ts`, `adapters/agents-poller/*.test.ts` (fake `claudeBin` sh script: rows, non-zero exit, timeout, bad JSON, cadence busy/idle, single flight, recorded fixture parses), `store/sessions.test.ts` (columns of `PRAGMA table_info(sessions)` only, round trip), `test/api/snapshot.test.ts` + `projects.test.ts` (roster sessions in snapshot; removal forgets them so the next poll does not re-add), web `state/roster.test.ts` (fold, health), `components/SessionRow.test.tsx` (`renderToStaticMarkup`: HTML-looking title is escaped, short id fallback, ordering helper), `e2e/src/fixture-filter.test.ts` (foreign row written nowhere), `e2e/src/roster.e2e.test.ts` (gated by `AGENT_HUB_E2E=1`) -- criteria 4, 11, 12.
- [x] `docs/decisions.md` -- record the design calls in Design Notes marked "decision".

**Acceptance Criteria:**
- Given a dev core (temp home, offset ports) with `sandbox/e2e/proj-a` and `proj-b` registered and harness sessions in proj-a, proj-b and `outside`, when the gated harness check runs, then proj-a and proj-b sessions arrive as `session.added` and are in the snapshot within 17 s (15 s idle cadence plus margin) under their projects, and no snapshot, event, `hub.db` row or log line contains the `outside` session's id or path, nor any cwd outside `sandbox/e2e/`.
- Given that run, when proj-a is recoloured and proj-b removed, then a socket receives `project.updated` with the new colour within 1 s (snapshot sessions of proj-a resolve to it), and `session.removed {reason:"project_removed"}` for the proj-b session, which is absent from `hub.db` and stays absent after the next poll.
- Given the built client signed in (headless Chrome over CDP if drivable), when sessions exist in two projects, then rows show in their project colour, ordered by state, with chip, activity, ticking since and origin glyph, and a failing poll shows the health banner.
- Given the repo, when `npm run build`, `typecheck`, `lint`, `test`, `contract:check` run, then all pass and `contract:check` reports additive changes only.

## Implementation Notes

- Extra files beyond the Code Map: `core/src/domain/signals.ts` (Stamp, Signal, Clock and Timers seams), `core/test/poll-e2e.test.ts` (spawned core with a fake `claudeBin`), `e2e/src/support/{paths,dev-core}.ts`, `e2e/src/types/node-sqlite.d.ts` (copy of core's shim); `e2e/package.json` depends on `@agent-hub/contract` (lockfile +4 lines, no new library).
- Build-time calls: `startedAt` follows the row whenever the PID changes; P3 revive has no alive guard (as in the table); a failed write-through still publishes the events (memory and snapshot already hold the change, logged `roster_write_failed`); invalid single rows are dropped and counted (`agents_rows_invalid {count}`); with no project registered the poller rechecks every 1 s; membership realpath cache holds at most 512 strings.
- Verified on this Mac: an idle stream-json `claude -p` session is listed by `agents --json` with `status: "idle"` before any message, so the harness and recorder need no model turn.
- `npm run lint` (`biome check .`) fails only on another agent's untracked locked worktree `.claude/worktrees/agent-a1abd2957da46510f` (its nested `biome.json`); `biome check` over the repo's own includes is clean. Not touched.

## Plan Change Log

## Review Triage Log

### 2026-12-01 — Review pass
- verdicts: 6 findings — high 0, medium 1, low 5, false 0, maybe-false 0
- findings:
  - `[low]` `[patch]` An `agents --json` row with `startedAt` outside the Date range passed `z.number()`; `toTime` then threw in `toWireSession` after `discover` had inserted the entry, breaking snapshots and later polls until restart — confirmed (`toTime` is `new Date(ms).toISOString()`); fixed: `AgentRow.startedAt` is `z.number().int().min(0).max(8.64e15)`, so such a row is dropped as invalid; `row.test.ts` case added.
  - `[low]` `[patch]` `AgentsPoller.tick` guarded only `deliver`; a throw from `hasProjects()` (a SQLite read), `run()` or `anyBusy()` became an unhandled rejection that exits the core via `uncaughtException` — confirmed (no `unhandledRejection` handler, `void this.tick()`); fixed: the whole tick is guarded, logs `agents_poll_tick_failed {name}` and always schedules the next poll; poller test added.
  - `[medium]` `[patch]` `startDevCore` spawned the core with `cwd: <repo>/sandbox/e2e` without creating it, so the gated harness check crashed with ENOENT on a fresh checkout — confirmed (`paths.ts` creates the folder only in `e2eDir`/`assertUnderE2e`, called after `startDevCore` in `beforeAll`); fixed: `mkdirSync(E2E_ROOT, {recursive: true})` before spawning.
  - `[low]` `[patch]` The snapshot test "…stored rows outside the roster are not sessions" seeded a live, current session and asserted an empty list only because the test roster never loaded the store, unlike `main.ts` — confirmed; fixed: it now seeds live, removed and aged-out rows, loads them with `api.roster.load(loadSessions(api.db))` as boot does, and asserts only the live one is listed.
  - `[low]` `[patch]` A failed write-through still publishes events, a build-time decision missing from `docs/decisions.md` (AGENTS.md: record every new decision), with the effect that `projects.remove` (reading `hub.db`) sends no `session.removed` for a session whose insert failed — confirmed; fixed: added to the story-4 entry in `docs/decisions.md` with its reason and known effect.
  - `[low]` `[reject]` Roster memory is never pruned when retention deletes not-live rows older than `historyDays`, so memory and store drift over long uptimes — real but negligible in daily use (the core restarts at login, rows age out after 90 days, a revive simply re-inserts the row), and the fix needs a new retention-to-roster hook, more than a direct correction; story 1.9's roster-window sweep is the natural home.

## Design Notes

- **Signals.** `{kind:"poll", rows, startedAt: Stamp, endedAt: Stamp}`, `{kind:"pollFailed", startedAt, endedAt, reason}`, `{kind:"probe", alive: Map<pid, boolean>, at}`; `Stamp = {wall, mono}` (`Date.now()`, `performance.now()`). Membership is checked inside `apply` against `roots()` read at apply time, so a project removed while a poll is in flight cannot get rows (FK safe). Known `sessionId`s bypass membership.
- **Order inside a poll:** drop rows with no `sessionId`; membership filter; P9 dedupe; per row P2 → P1/P3/P4–P8; then X1 for live sessions not listed. A row with no `pid` passes P1's alive guard (nothing to probe). `waitingFor` = snake_case of the row's value, set only in `waiting`.
- **Fields later stories set** (`lastStateHookMono` = −∞, `tombstone` = null, `endReason`, `removedAt`) exist on the entry so P2, P6/P7, X1 `ended` are implemented now; tests seed them. Events only for sessions in the roster (not removed; live or within `rosterWindowMs`): entering → `session.added`, staying and wire changed → `session.updated`. Removed sessions are written but never evented (story 1.9 adds R1).
- **Decision: `cwd`/`relativeCwd` fixed at first sight**, like `projectId`; later rows do not change them (history in 1.9 lists by start dir).
- **Decision: `health.updated` fires when `agentsPoll` changes;** `lastPollAt` (wall start of the last successful poll) refreshes silently and shows in snapshots and the next `health.updated`, so a 4 s heartbeat does not flood the ring buffer.
- **Decision: no poll while no project is registered** (nothing could be admitted; no other project's rows are read).
- **Decision: fixtures replace the `<repo>/sandbox` prefix with `$SANDBOX`**; tests substitute a temp root. `lastActivityAt` and `stateSince` move on create and every state change; `activity.since` per the activity table.
- e2e reimplements a lean hub client instead of importing `packages/core/test/support`: the workspace must not reach into core test internals; story 1.11 extends it.
- Log events: `agents_poll_failed {reason, code?}`, `health_changed {agentsPoll}`, `agents_row_duplicate {sessionId}` (after membership), `agents_status_unknown {status}` (≤32 chars, once per value).

## Verification

**Commands:**
- `npm run build && npm run typecheck && npm run lint && npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean afterwards.
- `node --conditions=development e2e/src/record-fixtures.ts` -- expected: writes `packages/core/fixtures/claude-2.1.333/agents-json.json` holding only `$SANDBOX` rows.
- `AGENT_HUB_E2E=1 npx vitest run e2e/src/roster.e2e.test.ts` -- expected: pass (criteria 1 and 10, leak scan of `hub.db` and logs).

**Manual checks (if no CLI):**
- Built client over headless Chrome/CDP against a dev core with fake or harness sessions: rows, colours, ordering, banner after making `claudeBin` fail; `git status --porcelain` unchanged apart from intended files.

## Auto Run Result

Status: built

**Summary.** R2 and R3 by polling. The core polls `claude agents --json` (4 s while a session is working or waiting, else 15 s; one poll in flight, 4 s timeout; no poll while no project is registered), drops rows outside every registered root in memory in the same tick, and feeds one synchronous reducer (`domain/roster`) implementing rows P1–P9, X1 and X2, membership (realpath, subfolders with `relativeCwd`, fixed `projectId` and `cwd`), the state rows of the AD-16 activity table and the `agentsPoll` health (2 failures → `failing`, 1 success → `ok`). Changes are written through to `sessions` (metadata columns only) in one transaction per signal and published as `session.added` / `session.updated` / `health.updated`; the snapshot lists roster sessions; `projects.remove` makes the roster forget the project's sessions. Liveness uses `kill(pid, 0)` (`adapters/process-probe`, 10 s ticks for X2). The sidebar shows ordered session rows (project colour bar, title or short id, state chip, activity + tool + ticking since, origin glyph) and a health banner. The `e2e/` workspace has the stream-json harness, the fixture recorder (sandbox rows only, `$SANDBOX` prefix) and a gated harness check for criteria 1 and 10.

**Files changed.**
- `packages/contract/src/v1/{events,index}.ts`, `schema/v1.json`: session.added/updated, health.updated payloads and types (additive).
- `packages/core/src/adapters/{agents-poller/row.ts,agents-poller/poller.ts,process-probe.ts}`: row schema and parse, scheduled poller, liveness probe.
- `packages/core/src/domain/{signals,membership,activity,roster,roster-sink}.ts`: signals and clock seams, membership, activity table, reducer, write-through and publish.
- `packages/core/src/store/sessions.ts`: sessions repository and wire mapping.
- `packages/core/src/{main.ts,api/server.ts,api/snapshot-route.ts,api/project-commands.ts}`: wiring, snapshot sessions, forget on project removal.
- `packages/core/fixtures/claude-2.1.333/agents-json.json`: recorded from agent-hub's own sandbox sessions.
- `packages/web/src/{state/roster.ts,components/SessionRow.tsx,components/HealthBanner.tsx,pages/HomePage.tsx,styles.css}`: fold new events, session rows, health banner.
- `e2e/src/{harness,record-fixtures,fixture-filter,roster.e2e.test}.ts`, `e2e/src/support/{paths,dev-core,hub-client}.ts`, `e2e/src/types/node-sqlite.d.ts`, `e2e/{package,tsconfig}.json`, `package-lock.json`: harness, recorder, gated check.
- Tests: roster, membership, activity, sessions store, poller, row, probe, `test/poll-e2e.test.ts`, snapshot and projects API tests, web roster and SessionRow tests, fixture filter.
- `docs/decisions.md`: five build-time calls of the poll-driven roster.

**Review findings.** One quick-lens pass, 6 findings: 5 patched (medium 1: gated check crashed on a fresh checkout; low 4: out-of-range `startedAt`, unguarded poller tick, misleading snapshot test, unrecorded write-failure decision), 0 deferred, 1 rejected (roster memory not pruned after retention: negligible in daily use, needs a new hook; natural home story 1.9).

**Follow-up review recommendation:** false. Patched: high 0, medium 1, low 4. No high and fewer than two medium.

**Verification.** After the patches: `npm run build`, `npm run typecheck`, `npm test` (40 files, 291 passed, 1 skipped = the gated check), `npm run contract:check` (additive vs baseline, schema unchanged on re-run), `biome check` over the repo's own includes (clean); `AGENT_HUB_E2E=1 npx vitest run e2e/src/roster.e2e.test.ts` passed (~17 s; criteria 1 and 10, leak scan of `hub.db`, WAL, logs, snapshots and events); `node --conditions=development e2e/src/record-fixtures.ts` wrote 2 `$SANDBOX` rows. Implementer: headless Chrome over CDP against a dev core with a fake `claudeBin` (rows, colours, ordering, escaped HTML title, recolour, health banner, removal, outside session never shown). Matrix audit: every I/O row has a passing test.

**Residual risks.** `npm run lint` (`biome check .`) fails only because another agent's untracked locked worktree `.claude/worktrees/agent-a1abd2957da46510f` has a nested `biome.json`; left untouched and not committed. The story's high-risk check (dev core for 10 minutes beside real work, inspecting `hub.db` and logs for any `cwd` outside the registered roots) needs the user's live sessions and is still the reviewer's; the gated check covers it with sandbox sessions only. Build-time calls beyond the plan: `startedAt` follows the row when the PID changes; P3 revives without an alive guard (as in the table). Roster memory is not pruned after retention (rejected finding).
