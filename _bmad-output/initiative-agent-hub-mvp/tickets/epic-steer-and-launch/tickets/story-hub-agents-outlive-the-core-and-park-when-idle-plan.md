---
title: 'Hub agents outlive the core and park when idle (E02 story 3)'
type: feature
ticket: '3'
created: '2026-12-02'
status: built
baseline_revision: 'f0bb28819c10cf21a4ed2cc2c7d4744a58034671'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/tickets/story-hub-agents-outlive-the-core-and-park-when-idle.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/tickets/story-launch-an-agent-and-talk-to-it-from-the-hub-plan.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** A hub-launched agent already survives the core (detached host), but after a core restart, a dropped link or a wake the core never finds its hosts again, sessions stay `host_unreachable`, `hosts` rows stay open, idle hosts run forever, the host ignores signals, the plist lacks `AbandonProcessGroup`, uninstall knows nothing of hosts, and `hosts` rows are never pruned.

**Approach:** Host side: idle stop (`exiting {idle_stop}`) and SIGTERM/SIGINT/SIGHUP handling. Core side: a host watcher in `adapters/host-link` (dir watch + 10 s rescan, HL5 reconnect every 1 s, stale-socket rule), a `hosts` reconcile step after the probe (start: connect all; wake: re-read every host), boot order that creates the links before `reconcile(start)`, roster `load` keeping a stored host holder as an unlinked held view, `hosts` retention. CLI: plist `AbandonProcessGroup`, `uninstall --stop-hosts`. The story file's requirements 1–11 are the acceptance criteria and all must pass.

## Boundaries & Constraints

**Always:**
- A reconcile and the watcher send hosts nothing but `hello` (C10, INV-6); the core never kills a host except via `sessions.stop` or uninstall `--stop-hosts` (AD-47).
- Logs carry ids, states, codes, counts and durations only; no text, input, env values or user file paths (C9). Uninstall may print a host's project root to the user's terminal only.
- Tests: ports ephemeral or `AGENT_HUB_TEST_PORT_OFFSETS=2200-2299`, temp homes under `/tmp` (socket paths ≤103 bytes), temp `HOME` with stubbed `launchctl` for installer tests; never `~/.agent-hub`, `~/Library/LaunchAgents`, the real `~/.claude/settings.json` or ports 47800/47801; real-`claude` runs only in `sandbox/` (haiku, harmless prompts), gated `AGENT_HUB_E2E=1` with `--no-file-parallelism`; every host and core a test starts is stopped by it; fixtures rewritten only with `AGENT_HUB_RECORD=1`.
- Migrations: none needed (`hosts` exists); API and host protocol unchanged (`contract:check` clean).

**Never:**
- No launch, message, interrupt or stop behaviour change from story 2.2 beyond what is listed here; no continue from history, `warning` values or HL6 (2.4); no plugin route (2.5); no artifacts or MCP installer changes (2.6); no `hub_messages`, `answer.*`, doctor E02 checks or `run-e02` gate (2.7); no web changes.
- No host-side timeout on pending permission requests; no idle stop while a request is pending or a turn runs.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Core restart | hosts alive, sockets in `hosts/` | `reconcile(start)` step `hosts` links each; HL1 → `live`, holder `host`, real state, pending → `waiting`; only `hello` sent | connect failure logged by code; session keeps `host_unreachable` until the watcher links it |
| Host vanished while core down | open `hosts` row, no socket or dead `host_pid` | HL4 (asleep, holder none), row closed `vanished` | — |
| Link drop, host alive (HL5) | socket closes, `kill(hostPid,0)` ok | only `steer.reason` → `host_unreachable`; reconnect every 1 s; HL1 on success | — |
| Link drop, then host dies | HL5 retry finds pid dead | HL4 + row closed `link_lost` | — |
| Stale socket | connect refused twice in a row, no `agent-hub-host <first 8>` process | file unlinked, HL4, row closed `stale_socket` | process alive → file kept, retried |
| Wake | `reconcile(wake)` | every linked host re-read (close + reconnect, `busy` retried each 100 ms), unlinked ones tried; clients get `resync` with host states ≤5 s | — |
| Idle stop | `idleStopMin` N>0, idle, nothing pending, N min | input ended, CLI gone, `exiting {idle_stop}`, exit 0 → HL4 asleep, `steer.continue: true` | pending request / running turn → timer not armed; `0` → never |
| Signals | SIGTERM / SIGINT / SIGHUP to host | TERM/INT: input ended, CLI gone ≤10 s, `exiting {signal}`, socket removed, exit 0; HUP ignored | — |
| Uninstall | live hosts | no flag: hosts listed, keep running, `hosts/`, `host.token`, `logs/` kept; `--stop-hosts`: `stop {interrupt:true}` each, SIGTERM after 10 s if alive, then full removal | stale sockets ignored; `busy` retried ≤3 s, then listed as unreachable |

</intent-contract>

## Code Map

- `packages/session-host/src/host.ts` -- `SessionHost`: `setState` (arm/clear idle timer here), `runStop(interrupt)` (10 s deadline, SIGTERM 2.5 s / SIGKILL 0.5 s before it) and `finish(reason, code)` -- reuse `runStop` for idle stop and signals with a reason parameter; `ExitReason` already has `idle_stop` and `signal`.
- `packages/session-host/src/main.ts` -- wire signal handlers (`process.on('SIGTERM'|'SIGINT'|'SIGHUP')`); `process.on('exit')` already removes the socket; `HostExitCodes` in `packages/contract/src/host/v1.ts`; `HostSpec.idleStopMin` exists (doc says "honoured from story 3").
- `packages/session-host/test/{support.ts,fake-claude.mjs,host.test.ts}` -- spawned host from source with the fake CLI (`startHost({spec, env})`, `connect`, `waitFor`, `alive`, `until`); the fake CLI's long-turn marker.
- `packages/core/src/adapters/host-link/link.ts` -- `HostLinks.connect(sessionId, socketPath, hostPid?, helloMs?)` (rejects `LinkError` `absent|refused|unauthenticated|closed|timeout|error`; closes a previous link only after the new `ready`, but a host refuses a second connection with `error busy`), `HostLink.onClose` (emits `link_lost {hostAlive}` and `ended`), `close()` (intentional, no signal), `closeAll`, `onEnded` → `endHost`. `link.test.ts` has an in-process `fakeHost(path)`.
- `packages/core/src/actuators/launcher.ts` -- owns in-flight launches (watcher must not race it: expose an `isLaunching(sessionId)`/in-flight set); failure cleanup unlinks the socket.
- `packages/core/src/reconcile.ts` -- `Reconciler` steps `projects → registry → poll → probe → waits`; add optional `hosts` step after `probe` with the remaining budget; tests in `reconcile.test.ts`.
- `packages/core/src/main.ts` -- today `HostLinks`/`ensureHostToken`/`Launcher` are created after `reconciler.run("start")`; move links (and token) before it, start the watcher with the schedulers, stop it in `shutdown` and `stopSources`; `onClockJump` → `wake.injectJump` already drives `reconcile(wake)`.
- `packages/core/src/domain/roster.ts` -- `load` (lines ~271–277 turn stored `host` into `none`), `hostViews`, `applyHost` (`link_lost` hostAlive true → `view.linked=false`; false → `hostEnded`), `hostEnded` guard (`holder === "host" || view.held`), `heldHostCount`, `dropUnlinkedHostView`. `actuators/message-router.ts` `steerOf` already yields `host_unreachable` for holder host unlinked.
- `packages/core/src/store/{hosts.ts,sessions.ts,retention.ts}` -- `insertHost`/`endHost`/`getHost` (add `openHosts(db)`), `runRetention` `delete_rows` list (add `hosts`), `retention.test.ts`.
- `packages/core/test/support/{core-process.ts,fake-host.mjs}`, `test/launch-e2e.test.ts`, `test/recovery-e2e.test.ts` -- spawned dev core helpers, kill -9/restart on the same home, admin `debug/clock-jump`, `ps -o pgid` check, fake host script.
- `packages/cli/src/install/plist.ts` (+ `test/install.test.ts`), `src/commands/uninstall.ts`, `src/install/context.ts` (`installPaths`, state dir), `src/main.ts` usage text -- the CLI already depends on `@agent-hub/contract` (host frames from `@agent-hub/contract/host`).
- `e2e/src/launch.e2e.test.ts`, `e2e/src/support/{dev-core,hub-client,hook-settings,paths}.ts` -- real-CLI pattern (dev core on a `/tmp` home with `kill()` and restart on the same home, `sandbox/e2e/proj-a`, python3 waits allowed by an exact rule, haiku).
- Process title: on this Mac `ps -o comm=` truncates to 16 chars; `ps -A -o pid=,command=` shows the full `agent-hub-host <first 8>`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/session-host/src/{host.ts,main.ts}` -- idle timer: armed when the host becomes idle with no pending request and `idleStopMin > 0` (and when a message/interrupt leaves it idle), cleared on working/waiting/stopping; on fire the stop path with reason `idle_stop`, no interrupt, exit 0. `SessionHostOptions.idleStopMs` overrides the minutes; `main.ts` reads it from `AGENT_HUB_HOST_IDLE_STOP_MS` (test-only knob: the launcher strips every `AGENT_HUB_*`, so a production host never sees it). SIGTERM/SIGINT → the stop path with reason `signal` (once; a second signal is ignored), exit 0; SIGHUP logged and ignored -- AD-39.
- [x] `packages/session-host/test/lifecycle.test.ts` (+ fake CLI markers as needed) -- criterion 6: idle stop with `idleStopMin: 1` in real time (one test, ≤90 s timeout) and fast variants via the env knob: `exiting {idle_stop}`, exit 0, CLI pid gone, socket gone; a pending permission request and a running turn both outlast the idle period; `idleStopMin: 0` never stops; the timer restarts after a turn. Criterion 7: SIGTERM and SIGINT each → `exiting {signal}`, CLI gone ≤10 s, socket removed, exit 0; SIGHUP → host and CLI still alive and answering.
- [x] `packages/core/src/adapters/host-link/watch.ts` (+ `watch.test.ts`) -- `HostWatcher`: `fs.watch(hostsDir)` plus a 10 s rescan, connects every `<uuid>.sock` that has no link, no connect in flight and no in-flight launch; HL5: after `link_lost {hostAlive:true}` retries every 1 s while `kill(hostPid,0)` succeeds; pid dead → `link_lost {hostAlive:false}` signal (HL4) and `endHost(…,'link_lost')`; stale rule: two refused connects in a row (1 s apart) and no `agent-hub-host <first 8>` in `ps -A -o pid=,command=` (injectable) → unlink, HL4 signal, `endHost(…,'stale_socket')`; `reconcileHosts(trigger, budgetMs)`: start → connect all in parallel within `min(1000, budget)`; wake → for every link close intentionally then reconnect (retry `busy` every 100 ms within the budget), plus the start scan; both then close open `hosts` rows (and apply HL4 to held sessions) whose host has no link, no socket or a dead `host_pid` and no matching process (`vanished`). Sends only `hello`. `link.ts` gains whatever hook the watcher needs (e.g. `onLinkLost`) without changing 2.2 behaviour.
- [x] `packages/core/src/reconcile.ts` (+ test) -- optional `reconcileHosts(trigger, remainingMs)` step `hosts` after `probe`, before `waits`, run even with no projects.
- [x] `packages/core/src/domain/roster.ts`, `src/store/{hosts.ts,sessions.ts}` (+ `roster-host.test.ts`) -- `load(records, now, openHosts?)`: a live session stored with holder `host` and an open `hosts` row keeps holder `host` with a held, unlinked view (`hostPid`/`claudePid` from the row) so steer says `host_unreachable` until HL1 and HL4 can end it; otherwise holder `none` as before. `openHosts(db)` in `store/hosts.ts`.
- [x] `packages/core/src/main.ts` -- create the host token, `HostLinks` and watcher before `reconciler.run("start")` (the reconciler gets `reconcileHosts`); pass open host rows to `roster.load`; start the watcher with the schedulers; stop it in `shutdown`/`stopSources` before `links.closeAll()`; give the launcher's in-flight set to the watcher.
- [x] `packages/core/src/store/retention.ts` (+ `retention.test.ts`) -- `hosts` rows with `ended_at` older than 90 days deleted in `delete_rows` (`RETENTION.hostsMs`); open and newer rows stay -- criterion 10.
- [x] Core host-link tests with fake hosts (`adapters/host-link/watch.test.ts`, in-process fake hosts recording every received frame) -- criterion 2 (reconcile links all within budget, `ready.pending` → `waiting`, received frames are exactly one `hello` each), 4 (drop with host alive: state and holder unchanged, `steer.reason` `host_unreachable`, relinked ≤~1 s after the host listens again), 5 (two refusals + no process → unlinked, asleep; process alive → kept), link drop then host death closes the row (`link_lost`), wake re-read: a host whose state changed while its link silently dropped across a wake shows the new state after `reconcile(wake)`.
- [x] `packages/core/test/outlive-e2e.test.ts` -- spawned dev core + session host from source + fake CLI: kill -9 the core during a long fake turn → host and CLI alive, the turn ends (host log `turn_ended`); restart on the same home → within 5 s of `/api/meta`: `live`, holder `host`, real state (and `waiting` for a pending request); host log shows no `command` line after the restart; criterion 8: `debug/clock-jump` → WS `resync` and correct host states ≤5 s; a host that exited while the core was down → asleep and its row closed; core and host process groups differ (criterion 3, second half). Stops every host.
- [x] `packages/cli/src/install/plist.ts` (+ install tests) -- `AbandonProcessGroup` `<true/>` in the plist (deterministic position) -- criterion 3.
- [x] `packages/cli/src/commands/uninstall.ts`, `src/main.ts` usage (+ `test/uninstall-hosts.test.ts` with in-process fake hosts on sockets under the temp HOME's state dir) -- `--stop-hosts`; after `bootout`, list live hosts (connect + `hello` with `host.token` → `ready`; `busy` retried ≤3 s); the plan text and output print sessionId, host pid and project root; without the flag hosts keep running and `hosts/`, `host.token`, `logs/` stay in the state dir (said in the output); with it each gets `stop {interrupt:true}`, SIGTERM after 10 s if its pid is still alive, then normal removal -- criterion 9.
- [x] `e2e/src/outlive.e2e.test.ts` (gated `AGENT_HUB_E2E=1`, `--no-file-parallelism`) -- real CLI, haiku, `sandbox/e2e/proj-a`: launch, start a ~20 s python3 wait, `kill -9` the dev core 3 s in; the host and its CLI keep running and the turn's result lands in the transcript (SDK read or the host log's `turn_ended` plus the transcript file); restart → `live`, holder `host`, real state ≤5 s after `/api/meta`, host log shows no `command` after restart; a pending permission request survives a kill -9 and shows `waiting` after the restart; stops every host -- criteria 1, 2.
- [x] `docs/decisions.md` -- this story's build-time calls (idle-stop test knob, `load` keeping an unlinked held host view (supersedes 2.2's normalisation), wake re-read by reconnect, `hosts` exit reasons `link_lost|stale_socket|vanished`, process match by `ps command`, uninstall leaving `hosts/`/`host.token`/`logs/` while hosts run).

**Acceptance Criteria:**
- Given the story file's requirements 1–11, when the Verification commands run, then each is proven by the layer requirement 11 names, and the real-CLI run's timings (turn end after kill, reconnect after `/api/meta`) are in Implementation Notes.
- Given story 2.2's tests, when the suite runs, then they still pass unchanged except where this plan supersedes a 2.2 rule (load normalisation).
- Given any test in this story, when it finishes, then no `agent-hub-host` process or dev core it started is left (`pgrep -f agent-hub-host`).

## Implementation Notes

- **Real-CLI run** (`e2e/src/outlive.e2e.test.ts` with `launch.e2e.test.ts`, Claude Code 2.1.333, haiku, `sandbox/e2e/proj-a`, dev core started inside a Claude Code session; exit 0): the 20 s python3 wait ended 18.6 s after the `kill -9` (core killed 3 s into it) with `resultSubtype: success` and "finished" in the transcript; after the restart the session showed `live`, holder `host`, `idle` 9 ms after `/api/meta` answered; a pending permission request survived a second `kill -9` and showed `waiting/permission_prompt` 8 ms after `/api/meta`; the host log had no `command` line after either kill. Timings in `sandbox/e2e/outlive-timings.json`. No `agent-hub-host` process was left.
- **Fake-CLI layer:** `packages/core/test/outlive-e2e.test.ts` (spawned dev core, host from source) covers criteria 1, 2, 3 (pgid) and 8 (clock jump → `resync` and correct states, a second `core_connected` per host, no command). Its fake `claude agents --json` lists the rows the test writes (`FAKE_CLAUDE_AGENTS`), because X1 would otherwise end the host sessions after two empty polls (a real CLI is listed).
- **Deviations / additions:** `HostLinks` gained `all()`, `onLinkLost()` and refuses a link whose `ready` arrives after `closeAll`; `Launcher.isLaunching()`; `InstallContext.hostStopGraceMs` (test seam) and `InstallPaths.hostsDir/hostToken`; the fake CLI gained `[[wait:N]]`. The host's `busy` refusal now drains and destroys the refused socket (found while testing the wake re-read: a paused refused socket could keep the fake host's server open). Busy refusals are not retried in the uninstall plan (the core may still hold the links); the full listing after `bootout` retries `busy` up to 3 s.
- **Not done here:** the reviewer's `launchctl kickstart -k` of the real LaunchAgent (manual acceptance, story 7).
- **Verification fixes (coordinator, step 03/04):** `packages/core/test/outlive-e2e.test.ts` holds the killed core's API and hook ports (`holdPorts`) until the restart: in a full parallel run another test file took the freed port and the restarted core's `/api/meta` was answered by a different core (`device_unknown`). `e2e/src/outlive.e2e.test.ts` no longer requires the word "finished" in the reply: haiku answered in the user's language ("Готово."); it now requires an assistant reply after the wait's tool call.
- **Real-CLI run after the review patches** (Claude Code 2.1.333, haiku, `sandbox/e2e/proj-a`, 9/9 with `launch.e2e.test.ts`): turn end 18.6 s after the `kill -9` (3 s into the 20 s wait), live/holder `host`/`idle` 8 ms after `/api/meta`, a pending request `waiting` 6 ms after `/api/meta`; no `command` in the host log after either kill; no `agent-hub-host` left.
- **Verification fixes (follow-up pass):** two parallel-run flakes. `packages/core/test/support/core-process.ts` `waitForMeta` now accepts `/api/meta` only when its epoch matches `<home>/core.lock` (another test file's core could answer on a freshly chosen port while this core exited; `recovery-e2e` saw `admin.sock` ENOENT). The dir-watch test in `watch.test.ts` waits 200 ms after `start()` and allows 8 s (macOS starts the directory event stream asynchronously), with the rescan pushed out so only the watch can link. Three full suite runs then passed (886/19 skipped).
- **Real-CLI run after the follow-up patches:** 9/9 (Claude Code 2.1.333, haiku): turn end 18.8 s after `kill -9`, relink 7 ms and `waiting` 6 ms after `/api/meta`.
- **Follow-up pass 2 (coordinator focus: wake skip for in-flight launches, follow-up scan):** real-host check added in `packages/core/test/outlive-e2e.test.ts` — the spawned dev core launches through the real session host with the fake CLI's `[[late-start:3000]]`, a `debug/clock-jump` lands mid-launch, the launch is still accepted and the host log shows one `core_connected` up to the accept (the implementer confirmed the test fails with the `isLaunching` skip removed). `recovery-e2e.test.ts` now retries a first boot that lost the port race (exit 75) and holds a killed core's ports until its restart (`holdPorts` moved to `test/support/core-process.ts`); three full suite runs then passed (890/19 skipped).
- **Real-CLI run after follow-up pass 2:** 9/9 (Claude Code 2.1.333, haiku): turn end 17.8 s after `kill -9`, relink 9 ms and `waiting` 6 ms after `/api/meta`.

## Plan Change Log

## Review Triage Log

### 2026-12-02 — Review pass
- verdicts: 7 findings — high 0, medium 2, low 5, false 0, maybe-false 0
- findings:
  - `[low]` `[patch]` A `hostIdleStopMin` above ~35791 min gives a `setTimeout` over 2^31-1 ms, which Node runs after 1 ms, so the host would idle-stop at once — fixed: the idle timer waits in chunks of at most 2^31-1 ms and re-arms (`scheduleIdle`); lifecycle test with a 3e9 ms override.
  - `[medium]` `[patch]` The follow-up connect after a first refusal fired exactly `gap` ms later and could land just short of the gap by the wall clock, so the second refusal was not counted and a stale socket waited for the 10 s rescan (test could flake) — fixed: 50 ms slack, and an early attempt schedules another retry for the rest of the gap.
  - `[medium]` `[patch]` When earlier reconcile steps used up the 5 s budget (slow or failing poll), host hellos got 1–200 ms, failed `timeout` and nothing retried before the 10 s rescan (over criterion 2's 5 s), and a wake tore down healthy links — fixed: the hosts step has a 1 s floor for the start scan and the wake re-read; watch test with a 0 ms budget for start and wake.
  - `[low]` `[patch]` `uninstall --stop-hosts` waited up to 5 s for the ack before the 10 s grace, so a host that never acks got SIGTERM ~15 s after `stop` (criterion 9) — fixed: the grace runs from the `stop` and the ack wait comes out of it.
  - `[low]` `[patch]` After `bootout` a busy host was printed as "connected to a running core; details once it stops" although the core was already stopped — fixed: "(busy: another connection holds it)", test updated.
  - `[low]` `[patch]` The wake test changed state only on a link that stayed connected, not a link that drops across a wake (plus the plan still showed that task unticked, which Finalize ticks) — fixed: new watch test where the host drops the core's connection with its state changed, then `reconcileHosts("wake")`: linked, new state, only `hello` sent, no row ended.
  - `[low]` `[patch]` `closeVanished` ran only at start/wake, so a held host whose first connect failed and which then exited kept its row open and its session `host_unreachable` until a wake or the poll — fixed: the periodic 10 s rescan also runs the vanished check (dir-watch scans unchanged); watch test.

### 2026-12-02 — Review pass (follow-up)
- verdicts: 6 findings — high 1, medium 2, low 3, false 0, maybe-false 0
- findings:
  - `[high]` `[patch]` A wake (or `debug/clock-jump`) during a launch closed the launcher's link (it is in `links.all()` from `ready` to the first turn), the launcher then failed on the closed link and killed the new host's process group — fixed: the wake re-read skips links whose session `isLaunching`; watch test (the launch's link survives untouched, no `link_lost`).
  - `[medium]` `[patch]` After an uninstall without `--stop-hosts` the state dir held only `hosts/`, `host.token`, `logs/`, none in `HUB_FILES`, so a later `uninstall --stop-hosts` stopped the hosts but refused to remove the dir forever — fixed: `host.token` added to `HUB_FILES`; test of a second `uninstall --stop-hosts` removing the dir.
  - `[low]` `[reject]` While the core runs, the uninstall plan shows busy hosts without pid and project root (the core holds each host's one connection) — the output after `bootout` prints both, the plan only gates a y/N, and showing them earlier means reading `hub.db` from the CLI.
  - `[low]` `[patch]` The wake re-reads and the scan each had their own 1 s floor, so with a spent budget the step could run ~2 s (plus `ps`) past it while decisions.md said 1 s — fixed: the scan gets `max(1, min(floor, left()))` of one shared deadline; decisions.md says up to 1 s past the budget plus at most one `ps` call.
  - `[medium]` `[patch]` A start-scan connect failing `timeout`/`busy`/`error` had no retry before the 10 s rescan (armed after the API binds), so a held session could stay `host_unreachable` past 5 s of `/api/meta` — fixed: one follow-up scan 1 s after the step when sockets stayed unlinked; watch test with a host whose first `ready` is 1.5 s late.
  - `[low]` `[reject]` After a kept refusing socket (host process alive), each later refusal ≥1 s apart runs `ps -A` again — needs a live host whose own socket refuses connections, which no path produces in practice; throttling adds state and branches.

### 2026-12-02 — Review pass (follow-up 2)
- verdicts: 6 findings — high 0, medium 3, low 3, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` The wake re-read closed a link while a command waited for its ack, so a message the host had taken was answered `channel_failed` and a retry would duplicate the turn — fixed: `HostLink.hasPendingCommands`; the wake re-read skips such links; watch test (command still acked, link untouched).
  - `[medium]` `[patch]` HL1 now repeats on restart, HL5 relink and wake, and each set `lastActivityAt = now`, so idle hub sessions jumped to "active now" in roster and history order — fixed: only a new or not-live session takes `now` (a state change still moves it through `setState`); roster test.
  - `[medium]` `[patch]` A host whose session the roster refuses (cwd under no registered root, e.g. its project was removed) stayed linked by the watcher: invisible, uncounted, holding the host's only slot — fixed: watcher option `known` (roster entry); an unknown session's link is closed without a signal and logged once; later scans try again; watch test.
  - `[low]` `[patch]` `refused()` and `closeVanished()` did not re-check `stopped` after the `ps` await, so after shutdown they could still unlink, apply HL4 and write rows — fixed: early return when stopped.
  - `[low]` `[patch]` The stale-socket test never loaded a session, so criterion 5's "asleep by HL4" was not asserted — fixed: it loads a held session and asserts `asleep`, holder `none`.
  - `[low]` `[reject]` On wake, re-reads that hang until the shared deadline leave the scan a 1 ms hello — only when hosts hang, and the follow-up scan relinks those sessions 1 s later; giving the scan its own floor again re-opens the budget overrun fixed in the previous pass.

## Design Notes

- **Wake re-read.** The protocol has no state query; `ready` is the re-read. Re-reading = closing the link intentionally (no signal) and connecting again. The host frees its slot on close, so the new connect may briefly get `error busy`: retry every 100 ms within the step budget. Between close and `ready` the view stays linked (commands fail `channel_failed`, acceptable for <1 s).
- **Held view at load.** `load` creating `{held: true, linked: false, expected: false}` keeps HL4 meaningful after a restart (a vanished or stale host ends its session as asleep) and keeps `maxHosts` honest; HL1 links it.
- **One watcher, three triggers.** The dir watch, the 10 s rescan, HL5's 1 s retry and the reconcile step share one `connectOne(sessionId)` with a per-session in-flight guard and refusal counter; keep the stale and vanished rules in that one place.
- **Idle stop reuses `runStop`.** Parameterise `runStop(interrupt, reason)`; idle stop and signals pass `interrupt: false`.

## Verification

**Commands:**
- `npm run build && npm run typecheck && AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean.
- `npx biome check .` -- expected: clean.
- `AGENT_HUB_E2E=1 AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npx vitest run --no-file-parallelism e2e/src/outlive.e2e.test.ts e2e/src/launch.e2e.test.ts` -- expected: pass against real `claude` (haiku) in `sandbox/e2e/proj-a`; afterwards `pgrep -f agent-hub-host` lists none of the test's hosts.

**Manual checks (if no CLI):**
- Reviewer (high risk, story Notes): `launchctl kickstart -k` of the real LaunchAgent core while a sandbox host works — left to the user's manual acceptance (story 7); agents never touch the real LaunchAgent.

## Auto Run Result

Status: built

**Summary.** E02 story 3 (R4, INV-6): hub-launched agents outlive the core and park when idle. The session host idle-stops after `hostIdleStopMin` (never with a pending request or a running turn; 0 = never) with `exiting {idle_stop}`, and handles SIGTERM/SIGINT (stop path, `exiting {signal}`, CLI gone ≤10 s, socket removed) while ignoring SIGHUP. The core gains a host watcher (dir watch + 10 s rescan, HL5 reconnect every 1 s, stale-socket rule, vanished-host rule) and a reconcile step `hosts` after the probe (start: link every host; wake: re-read every host by reconnecting), created before `reconcile(start)`; it sends hosts only `hello`. `load` keeps a stored host holder with an open `hosts` row as a held, unlinked view (supersedes 2.2's normalisation). Ended `hosts` rows are pruned after 90 days. The plist gains `AbandonProcessGroup`, and `uninstall` lists live hosts, leaves them running (keeping `hosts/`, `host.token`, `logs/`) or stops them with `--stop-hosts`.

**Files changed.**
- `packages/session-host/src/{host,main,server}.ts`: idle stop, signals, drained busy refusals; `test/{lifecycle.test.ts,fake-claude.mjs}`.
- `packages/core/src/adapters/host-link/{watch.ts,watch.test.ts,link.ts}`: host watcher, `onLinkLost`, `all()`, no link after `closeAll`.
- `packages/core/src/{reconcile.ts,main.ts}`, `actuators/launcher.ts` (`isLaunching`), `domain/roster.ts` (`load` with open hosts), `store/{hosts,retention}.ts` (+ tests): reconcile step, boot order, held view at load, `openHosts`, retention.
- `packages/core/test/outlive-e2e.test.ts`: spawned core + host + fake CLI (criteria 1, 2, 3, 8).
- `packages/cli/src/{install/plist.ts,install/hosts.ts,install/context.ts,commands/uninstall.ts,main.ts}` (+ `test/{install,uninstall-hosts}.test.ts`): plist key, `--stop-hosts`.
- `e2e/src/outlive.e2e.test.ts`: gated real-CLI check (criteria 1, 2).
- `packages/contract/src/host/v1.ts` (doc comment), `docs/decisions.md` (build-time calls).

**Review findings.** Follow-up pass 2 (focus: wake skip for launches, follow-up scan): 6 findings — 5 patched (medium: the wake re-read no longer closes a link with a command awaiting its ack; a relink no longer counts as activity; a host whose session the roster refuses is let go; low: no watcher work after stop, stale-socket test asserts HL4), 1 rejected (low: the wake scan can get a 1 ms hello when re-reads hang until the deadline; the follow-up scan relinks 1 s later). A real-host test now proves a wake during a launch leaves the launch alone. Follow-up quick pass: 6 findings — 4 patched (high: a wake during a launch killed the new agent; medium: state dir left unremovable after an uninstall that kept hosts, no quick retry for a failed first connect after a restart; low: wake re-reads and scan now share one deadline), 2 rejected (low: busy hosts in the uninstall plan lack pid/root while the core runs — printed after `bootout`; low: repeated `ps` for a live host whose socket refuses — no path produces it). First quick pass: 7 findings, all patched — medium 2 (stale-socket retry timing; hosts-step budget floor), low 5 (idle timer overflow, uninstall SIGTERM grace measured from the stop, busy wording after bootout, wake test for a link dropped across the wake, periodic rescan closing vanished rows). Deferred: none. Rejected: none.

**Follow-up review recommendation.** false — follow-up pass 2 patched no `high` (3 medium, 2 low); the work has converged. (Follow-up pass 1 patched 1 high, 2 medium, 1 low; the first pass 2 medium, 5 low.)

**Verification.** `npm run build`, `npm run typecheck`, `AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npm test` (890 passed, 19 skipped; three consecutive runs after hardening the parallel-run port races), `npm run contract:check` (schema unchanged), `npx biome check .` — all clean after the patches. The gated real-CLI run of `e2e/src/outlive.e2e.test.ts` with `e2e/src/launch.e2e.test.ts` passed 9/9 against Claude Code 2.1.333 (haiku) after follow-up pass 2: turn end 17.8 s after `kill -9`, relink 9 ms and `waiting` 6 ms after `/api/meta`, no command after the kills; no `agent-hub-host` of this run left. The one-minute real-time idle stop runs in the default suite.

**Residual risks.** The reviewer's `launchctl kickstart -k` of the real LaunchAgent core is left to the user's manual acceptance (story 7); `AbandonProcessGroup` is proven by the plist test and the pgid check only. Host-side `busy` refusal draining is a safety change with no failing test before it. Hosts left running by an uninstall without `--stop-hosts` keep `hosts/`, `host.token` and `logs/` in the state dir.
