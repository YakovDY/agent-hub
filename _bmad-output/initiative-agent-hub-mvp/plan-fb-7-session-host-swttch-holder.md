---
title: 'FB-7: the session host announces itself to Swttch as the holder of its session'
type: feature
ticket: ''
created: '2026-12-06'
status: built
baseline_revision: '162f89c89327813b2d625a39bb1e3fc64a091cec'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/spikes/fb7-probe/README.md'
  - '{project-root}/spikes/fb7-probe/holder-shim.mjs'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** (FB-7) A hub-launched session opened in PhpStorm is not in Swttch's CLI registry, so Swttch resumes it in a second `claude` and the transcript forks (hub shows `second_writer`, PhpStorm stops updating). The user approved making the hub's session host a Swttch holder (`docs/decisions.md` 2026-12-06); the manual PhpStorm check with the spike shim passed (README "Manual check result": held session shown, "Take over" → `release` → PhpStorm resumes, no fork; no composer while held).

**Approach:** When the core launches or continues a host and Swttch is usable, the spec carries `swttchHolder: {registryDir}`. Once ready, the host writes `<registryDir>/<claudePid>.json` and serves Swttch's control route on 127.0.0.1 (`capabilities`, `activity`, `send_message`, `interrupt`, `await_turn_end`, `release`), removing the entry on every exit path. The core ignores its own hosts' entries, so health, capabilities and holder logic stay about PhpStorm; a `release` ends the host as a normal HL4 so the PhpStorm CLI that resumes the session shows as holder `plugin` without `second_writer`.

## Boundaries & Constraints

**Always:**
- Route only on 127.0.0.1, random port, random token (≥24 bytes, `x-ccg-token`, timing-safe compare); token never logged, never in a frame or the spec. Host logs keep ids/codes only (C9).
- Entry exactly Swttch's shape: `{pid: claudePid, sessionId, workingDir: spec.cwd, startedAt: ISO, owner: {pid: process.pid, argv1: "agent-hub-host <first 8 of sessionId>"}, control: {port, token}}`, file 0600, written atomically (temp name not ending in `.json`, then rename). `argv1` is that title string because the host sets `process.title` and on macOS that rewrites `ps` args (verified: `ps -o args=` shows the title), and Swttch's liveness check needs `basename(argv1)` in the owner's args. Before writing, check with `ps -o args= -p` that the owner args contain `argv1` and the CLI args contain the session id; if either fails, do not register (log `swttch_holder_skipped` with a reason code).
- Never create the registry dir: missing dir → skip and log. Never touch an entry not written by an `agent-hub-host` owner; at registration remove entries whose `owner.argv1` starts with `agent-hub-host ` and whose owner pid is dead (stale entries of crashed hosts).
- Remove the entry on every exit path: stop, idle stop, signal, release, agent end, CLI/SDK failure, uncaught error (sync removal in `process.on("exit")` as the last net). SIGKILL leaves it; the next host's stale sweep (and Swttch's own orphan sweep) cleans it.
- `release` must answer 2xx once accepted (Swttch kills the registered CLI on a non-2xx take-over); its reply goes out after the host sent `exiting` and stopped its CLI, before the process exits.
- Tests use temp dirs/injected registry dirs only; no test, gate or dev core may write `~/.claude-code-gui` (dev cores default to `<home>/no-swttch-registry`, keep it so).

**Never:**
- `answer_tool`, `set_model`, `set_permission_mode`, `rename`, `start_session` (answer 400 `Unknown action`); hub-side "Continue in hub" via the plugin route's `release` (later FB-7 story); routing anything through a third party; touching `~/.agent-hub`, the running core, its LaunchAgent, or other `~/Projects` folders.
- Changing how the core treats real PhpStorm entries (holder `plugin`, routes, `answer_tool` pin), or the `second_writer` warning for terminals/air-plugin.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| capabilities | POST `/internal/session-control` `{action:"capabilities"}` (any sessionId) | 200 `{ok:true, actions:["interrupt","send_message","activity","await_turn_end","release"]}` | — |
| bad token / no token | header wrong or missing | 401 `{error}`; nothing logged but `route_refused` code | — |
| other path/method | GET, other URL | 404 | — |
| other session | `sessionId` ≠ host's, any action but capabilities | 404 `{error:"This backend holds no process for that session"}` | — |
| bad body | not JSON / > 1 MiB | 400 / 413 | — |
| activity | host idle / working / waiting | 200 `{ok:true, activity: idle\|running\|awaiting, turnStartedAt: ms number or null, inputMode: current permission mode or "default"}` | starting counts as idle |
| send_message | idle, `text` non-empty | 200 `{ok:true}`, host `message` path (turn runs, frames to core as usual) | empty/missing text 400; attachments non-empty 400; turn running/waiting 409; stopping 409 |
| interrupt | working/waiting | 200, host interrupt path | idle → 200 no-op |
| await_turn_end | `{after, waitMs}` | waits ≤ min(waitMs, 55 s) for turn-end count > after; 200 `{ok:true, ended, turnEnds}` | non-numbers → after 0, waitMs 55 s |
| release | `{interrupt:false}` idle, or working | waits for the turn to end, then stops (`exiting` reason `released`), entry removed, 200 `{ok:true}`, host exits 0 | `{interrupt:true}` while working → interrupt then stop; host already stopping → 200 when done |
| gate off | config `swttch.holder:false`, `swttch.enabled:false`, registry dir missing, or no pin | spec has no `swttchHolder`; no entry, no route | — |

</intent-contract>

## Code Map

- `packages/contract/src/host/v1.ts` -- `HostSpec` (add optional `swttchHolder: {registryDir}`), `ExitReason` (add `released`), new constants `SWTTCH_HOLDER_OWNER_PREFIX = "agent-hub-host "`, `SWTTCH_PINNED_ACTIONS` (Swttch 0.39 list: interrupt, send_message, answer_tool, activity, set_model, set_permission_mode, rename, start_session, await_turn_end, release). Not in API v1, but run `contract:check`.
- `packages/session-host/src/host.ts` -- `SessionHost`: expose a turn-end counter and current permission mode (`setPermissionMode` success updates it), an `onReady`-style callback when it first reaches idle with `claudePid` known (`initializationResult` branch), `release(interrupt): Promise<void>` = wait for idle unless interrupt, then `runStop(interrupt, "released")` (extend `StopReason`). Reuse `message`/`interrupt` (they return acks; map `not_accepting` → 409).
- `packages/session-host/src/swttch-holder.ts` (new) -- HTTP route + entry lifecycle; injectable `ps` reader, `isAlive`, clock. Model on `spikes/fb7-probe/holder-shim.mjs`.
- `packages/session-host/src/main.ts` -- create the holder when `spec.swttchHolder`; `onFinish` awaits `holder.close()` (answers pending `release`, removes entry, closes HTTP) before `server.close()`/exit; `process.on("exit")` sync-removes the entry; uncaught path too.
- `packages/core/src/config.ts` -- `SwttchConfig.holder: boolean` default true (+ `config.test.ts`).
- `packages/core/src/providers/claude/swttch/registry.ts` -- skip entries whose `owner.argv1` starts with `SWTTCH_HOLDER_OWNER_PREFIX` before admission (no signal, no backend, no health, no capabilities call); add `holderPinned(): boolean` = some current ok backend (not own) with `backendVersionOf(argv1)` matching `answerToolVersionOk` (0.39.x) and actions ⊇ `SWTTCH_PINNED_ACTIONS`, else the persisted last pin; report the last observed pin `{version, actions}` through an `onPin` callback (last observed backend wins, so a newer Swttch seen later turns it off).
- `packages/core/src/main.ts` (~l. 590–630) -- store/seed the pin in meta key `swttch_holder_pin`; give the launcher a `swttchHolder(): {registryDir} | null` (= enabled && holder && `existsSync(registryDir)` && `registry.holderPinned()`).
- `packages/core/src/providers/claude/control/launcher.ts` -- both spec builders (`launchSpecOf` l. 103 and `run` l. 483) add `swttchHolder` from the option; launch and continue alike.
- Core handling of `exiting` (`sessions.ts` `hostEnded`, hosts row close) -- accept `released` like `stop_command`; check every `ExitReason` switch/map compiles.
- Tests: `packages/session-host/test/support.ts` (spec builder: add registry dir), new `packages/session-host/test/swttch-holder.test.ts`; `registry.test.ts`; `launcher.test.ts`; new gated `e2e/src/swttch-holder.e2e.test.ts` (patterns: `e2e/src/continue.e2e.test.ts` second-writer case, `e2e/src/swttch.e2e.test.ts` synthetic entries, `HarnessSession` with `resume`).

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/host/v1.ts` -- spec field, `released`, constants -- one source of truth for host and core.
- [x] `packages/session-host/src/{host.ts,swttch-holder.ts,main.ts}` -- host hooks, route, entry lifecycle, exit paths -- matrix above.
- [x] `packages/core/src/{config.ts,main.ts}`, `swttch/registry.ts`, `control/launcher.ts`, exit-reason consumers -- gate, own-entry skip, pin.
- [x] `packages/session-host/test/swttch-holder.test.ts` -- route contract (every matrix row incl. 401/404/400/409/413), entry written after ready (shape, 0600, owner argv1 prefix), removed on stop, idle stop, SIGTERM, CLI crash (fake CLI exits) and release; stale dead-owner `agent-hub-host` entry swept, foreign/live entries untouched; missing dir → no entry; failed ps check → no entry. Real host + fake CLI from `support.ts`, temp registry dir.
- [x] `packages/core/.../registry.test.ts`, `launcher.test.ts`, `config.test.ts` -- own entries ignored (health stays `absent` with only own entries), pin matching (0.39.x + superset passes; 0.40, missing action, no backend and no persisted pin fail), spec has/lacks `swttchHolder` per gate.
- [x] `e2e/src/swttch-holder.e2e.test.ts` (gated `AGENT_HUB_E2E=1`) -- dev core with a temp registry dir holding a fake 0.39.4 backend entry (owner argv1 `<tmp>/claude-code-gui/0.39.4/backend/backend.mjs`, test-served route answering `capabilities` with the pinned list); hub launches a haiku session in a sandbox project; test acts as Swttch: finds the host's entry, `activity` idle, `send_message` ("Reply only OK.") → turn ends via `await_turn_end`, `release {interrupt:false}` 200, entry gone, host exited; then starts `HarnessSession` with `resume` (project hooks) and writes a plugin entry for its PID → session `live`, holder `plugin`, `warning` null, and no `second_writer` event since the release. Clean up every process and file.
- [x] `docs/decisions.md`, `docs/backlog.md`, `spikes/fb7-probe/README.md` -- record decisions (argv1 = title, pin rule, own-entry skip, `released`), FB-7 → "built, awaiting acceptance".

**Acceptance Criteria:**
- Given a hub-launched session with the gate on, when Swttch reads the registry, then it finds one entry for the host's CLI PID that passes both its liveness checks and the route answers as in the matrix.
- Given that session, when Swttch calls `release`, then the host stops at the turn boundary, the entry is gone, and a CLI resuming the session afterwards is shown by the hub as holder `plugin` with no `second_writer` warning.
- Given the host ends by any path except SIGKILL, then its entry is removed; given a stale entry of a dead `agent-hub-host`, the next host's registration removes it.
- Given only hub hosts' entries in the registry, then `health.swttch`, `meta.swttch_capabilities` and doctor are unchanged from no entries.

## Implementation Notes

- Orchestrator fix after implementation: `sessions.ts` `registryHolds` excluded `hub`-origin sessions from plugin holding, so after a take-over the session showed holder `none` (steer `host_unreachable`), failing the second acceptance criterion. A `hub` session is now plugin-held once no host holds it (`background` still never); `roster-registry.test.ts` and the e2e assert holder `plugin`, origin `hub`. Recorded in `docs/decisions.md`.
- Unit runs under a load average near 40 timed out three session-host tests (`lifecycle.test.ts` and others: frame waits of 12 s); rerun at normal load: 55/55 pass.

- Review fixes (pass 1): pending-push counts as running for `release`; `awaitTurnEnd` returns at once after finish; own-entry check before the root rule and vanished files ignored; `holderPinned` = any current ok backend matches, else persisted pin; launcher gate tested through `Launcher.run` (`test/api/continue.test.ts`, `test/support/api.ts` option); two host tests tightened.

## Plan Change Log

## Review Triage Log

### 2026-12-06 — Review pass
- verdicts: 8 findings — high 0, medium 3, low 5, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` `release {interrupt:false}` right after a pushed message (state still idle, `pushedAt` set) stops the host and can SIGTERM the CLI mid-turn — fixed: `untilIdleOrDone` treats a pending push as not idle; test added.
  - `[low]` `[patch]` registry "only own entries → absent" check misses own entries that vanished (ENOENT) or lie outside every root — fixed: owner prefix checked before membership, vanished files not counted; tests added.
  - `[medium]` `[patch]` launcher gate tested only through `launchSpecOf`, which production does not call — fixed: tests through `Launcher.run` for launch and continue.
  - `[low]` `[patch]` "not written without the spec field" test could not fail — fixed: asserts the host reached `sdk_initialized` and logged no `swttch_holder*` event.
  - `[low]` `[patch]` stopping-path test sent no `send_message` and swallowed the second `release` — fixed: asserts 409 and 200.
  - `[low]` `[patch]` no test of entry removal on the uncaught-error path — not added: the fake CLI cannot cheaply drive the host into `uncaughtException` (SDK/CLI failures take the stream-failure path); the sync removal in `process.on("exit")` stays untested (residual risk).
  - `[low]` `[patch]` `awaitTurnEnd` after the host finished waits its full timeout — fixed: returns at once when finished.
  - `[medium]` `[patch]` `holderPinned()` used only the last observed backend, not "some current backend matches, else persisted pin" as planned — fixed to the plan's rule.

## Design Notes

- One host-side module, no new package. The route calls the host's existing command paths, so frames to the core (turns, states, message uuid) are unchanged; Swttch-sent messages look like any host turn.
- Gate decided at spawn only; a running host never starts or stops announcing.
- `release` without interrupt waits for idle with no cap (as the shim, verified with PhpStorm); Swttch calls it after `activity` idle anyway.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check && npm test` -- expected: all pass.
- `npm run e2e` -- expected: gate passes.
- `AGENT_HUB_E2E=1 npx vitest run --no-file-parallelism e2e/src/swttch-holder.e2e.test.ts e2e/src/swttch.e2e.test.ts e2e/src/launch.e2e.test.ts e2e/src/continue.e2e.test.ts` -- expected: pass against real `claude` (haiku); afterwards no `agent-hub-host` of the test homes and nothing new under `~/.claude-code-gui/cli-registry`.

## Auto Run Result

Status: built

**Summary.** The session host registers itself in Swttch's CLI registry once ready and serves Swttch's control route on 127.0.0.1 (`capabilities`, `activity`, `send_message`, `interrupt`, `await_turn_end`, `release`); `release` ends the host at the turn boundary (exit reason `released`). The core gates it per spawn (`swttch.holder`, registry dir, 0.39 pin persisted in meta `swttch_holder_pin`), ignores its hosts' own entries, and shows a hub session taken over by PhpStorm as holder `plugin` (origin `hub`) with no `second_writer`.

**Files.** `packages/contract/src/host/v1.ts` (spec field, `released`, constants); `packages/session-host/src/{swttch-holder.ts,host.ts,main.ts}` (route, entry lifecycle, holder surface); `packages/core/src/{config.ts,main.ts}`, `swttch/registry.ts`, `control/launcher.ts`, `sessions.ts` (gate, pin, own-entry skip, hub-origin plugin holding); tests in `packages/session-host/test/swttch-holder.test.ts`, `registry.test.ts`, `launcher.test.ts`, `config.test.ts`, `roster-registry.test.ts`, `test/api/continue.test.ts`; gated `e2e/src/swttch-holder.e2e.test.ts`; docs `docs/decisions.md`, `docs/backlog.md`, `spikes/fb7-probe/README.md`.

**Review.** One quick pass: 8 findings (medium 3, low 5); 7 patched, 1 (uncaught-path test) accepted as residual risk; none deferred, none rejected. Follow-up review recommended: false (no high patched, one pass only per AGENTS.md; patched: medium 3, low 4).

**Verification.** `npm run build`, `npm run typecheck`, `npx biome check .` (536 files clean), `npm run contract:check` (schema unchanged) pass. `npm test`: 1858 passed, 1 failed, 60 skipped; the failure was `packages/core/src/providers/plugins.test.ts` (timing, untouched by this change) under parallel builds, rerun alone 7/7 pass. `npm run e2e`: 54 passed, 0 failed, 611 s. `AGENT_HUB_E2E=1 npx vitest run --no-file-parallelism e2e/src/swttch-holder.e2e.test.ts e2e/src/swttch.e2e.test.ts e2e/src/launch.e2e.test.ts e2e/src/continue.e2e.test.ts`: 4 files, 13 tests pass. `~/.claude-code-gui/cli-registry` unchanged. Two E06 gate hosts of this worktree (`sandbox/e2e/proj-e06`) were left running after `npm run e2e` and were stopped by hand.

**Residual risks.** PhpStorm has not exercised the built code (only the spike shim); entry removal on the uncaught-error path untested; the `main.ts` gate closure is covered only by the e2e; Swttch's expected `inputMode` unverified (the host reports its current permission mode).
