---
title: 'Statuses come back right after restart and wake'
type: feature
ticket: '7'
created: '2026-12-01'
status: built
baseline_revision: 'f3643563b171c685bc372e18f94893c1cc537d4c'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/tickets/story-statuses-come-back-right-after-restart-and-wake.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The core binds its API right after the hook port with no reconcile, `Snapshot.core.reconciledAt` is the start time, a Mac wake is never noticed, `SessionEnd` only marks activity (no asleep/ended split, no tombstone), so after a restart, a reboot or a wake statuses stay wrong until X1's second miss, and a parked session is not shown asleep (R3, R4).

**Approach:** Add a `Reconciler` (hold events → registry rescan → poll with 2 s timeout and one retry after 300 ms → probe tick → empty waits step for story 1.10 → `reconciledAt` → release with `resync {reason:"reconcile"}`), run it between the hook-ingress bind and the API/admin bind, and on wake from a 1 s `WakeDetector` (also driven by the dev-only `POST /admin/v1/debug/clock-jump`); implement H15 with a 10 s tombstone in the reducer; prove it with unit tests, a spawned-core test with a fake `claudeBin`, and one gated harness check (criteria 2, 5, 7, 8).

## Boundaries & Constraints

**Always:**
- The story file's 9 requirements are the acceptance bar; the arch-epic's transition table (H15, H4, P2, X1), Startup/reconcile/sleep detection, Event stream and Local admin socket sections are binding.
- The reconcile and everything added here never send a message, launch, resume or write to any agent (INV-6, C10). The only child process is the existing `claude agents --json`.
- Ordering (tombstones, wake detection, retry delay, budget) uses monotonic time; wall time only for `reconciledAt`, display and storage (AD-28).
- Logs are content-free: `reconcile_started {trigger}`, `reconcile_finished {trigger, ms, poll: ok|failed|skipped}`, `reconcile_step_timeout {step}`, `wake_detected {jumpMs}`, `clock_jump_requested {ms}`.
- Tests: temp `AGENT_HUB_HOME`, ephemeral ports or offsets from `AGENT_HUB_TEST_PORT_OFFSETS` (run with `1700-1799`), never 47800/47801, never `~/.agent-hub` or `~/.claude/settings.json`; temp Swttch registry dirs; only the gated check runs the real `claude`, with cwd under `<repo>/sandbox/e2e/` and hooks through the harness `--settings` file.
- Contract stays additive-clean (`Snapshot.core.reconciledAt`, `resync` reason `reconcile`, `EndReason` already exist); admin shapes stay outside `schema/v1.json`.

**Never:**
- Changing rows other than H15, the H4 tombstone guard and P2 (both already coded; only tests and the tombstone type change); wait metrics, `core.reconcile` records or freshness (1.10 — leave the empty waits step); the roster window filter, remove/un-remove R1 (1.9); doctor, `/admin/v1/census`, `e2e/src/run.ts` (1.11); installer (1.6).
- Any Swttch action besides the existing `capabilities`; calling the plugin route for non-agent-hub sessions; reading `~/.claude/sessions/*.json`.
- Debug routes outside `AGENT_HUB_DEV=1`; a TCP admin listener.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Boot | stored roster | store → hook ingress (hooks apply) → `reconcile(start)` → API + admin.sock → schedulers + wake tick; first snapshot reflects reconcile, `core.reconciledAt` = its end | — |
| Reboot | stored live session, PID dead, poll ok and not listing it | `asleep` (or `ended` if `endReason` ∈ ended set) after the one reconcile poll | — |
| Missing, PID alive | stored live, not listed, PID alive | `missCount=1`; gone on the next normal poll (unchanged X1) | — |
| Failing poll | `agents --json` fails/times out twice (300 ms apart, 2 s timeout each) | `agentsPoll=failing`, stored states kept, reconcile ends ≤5 s; X2 takes over | registry step capped by the remaining budget |
| No project | roots empty | poll and rescan skipped, `reconciledAt` set, `poll: skipped` | — |
| Wake | wall advances > `wakeJumpMs` (30 s) more than mono between 1 s ticks | `reconcile(wake)` starts ≤1 s; events published meanwhile are numbered and kept in the ring but not sent live; at the end each socket gets `{op:"resync", epoch, seq, reason:"reconcile"}` | wake during a reconcile → exactly one more run after it |
| Clock-jump route | `POST /admin/v1/debug/clock-jump {ms}` | dev: 202 `{}` and the detector sees a jump of `ms` on its next tick; not dev: 404 `not_found` | dev with `ms` not an integer 1…86 400 000 → 400 `bad_request` |
| H15 | live, `SessionEnd` `reason` clear/logout/prompt_input_exit | `live=false`, `state=ended`, `endReason`=reason, openTools/wait cleared, `holder=none`, tombstone `{pid, now+endTombstoneMs}` | — |
| H15 asleep | live, `reason` other/resume, missing or unknown | as above with `state=asleep`; `endReason`=reason, `other` when missing or not an `EndReason` | — |
| Tombstone | within 10 s: late hook with live header PID (H4); poll row with the old PID (P2) | no revive; H4 only `lastActivityAt`/`lastHookAt` | after 10 s: H5/P3 revive as today |
| Park + resume | `SessionEnd(other)` then `SessionStart` with a new PID | `asleep`, then H1 `idle` on the same entry/`sessionId` | — |
| Killed core | `kill -9`, restart same home/ports | stale lock and admin.sock replaced; new epoch; `resume` with the old epoch → `resync {reason:"epoch_changed"}` | — |

</intent-contract>

## Code Map

Baseline `f364356` (stories 1.1–1.5, 1.8). Stories 5 and 8 plans' Code Map and Design Notes still hold (signals seam, `applyAndCommit`, `Roster.finish`, `RegistrySignal`, `SwttchRegistry.rescan()` works before `start()` and applies via `onSignal`, `ProcessProbe.tick()` applies via `onSignal`).

- `packages/core/src/main.ts` -- boot. Line 261 "Step: reconcile(start) arrives with story 1.7" is the slot. Registry/poller/probe are created at 327–360 (after admin): move creation before the reconcile, keep `start()` calls after admin. `snapshotCore` (286) returns `reconciledAt: lock.startedAt`: read the reconciler's value. `buildAdmin` (304) gets `dev` and a clock-jump callback. `shutdown` stops the wake detector and reconciler.
- `packages/core/src/domain/roster.ts` -- `hookRow` case `SessionEnd` (585) is the H15 slot; `hookRows` 496–498 skips title for `SessionEnd`; H4 guard 484–491 and P2 317–324 already read `entry.tombstone`; `gone()` 808 holds the ended-set rule (`ENDED_REASONS`); `RosterOptions` needs `endTombstoneMs` (default 10 000). `RosterEntry.tombstone.pid` becomes `number | null`.
- `packages/core/src/adapters/hook-ingress/meta.ts` -- `HookMeta.reason` is a whitelisted string.
- `packages/core/src/adapters/agents-poller/poller.ts` -- `tick`/`deliver`; `run: () => RunHandle` uses `pollTimeoutMs`. Add `pollNow`.
- `packages/core/src/adapters/process-probe.ts` -- `tick()` (synchronous, emits a probe signal).
- `packages/core/src/adapters/swttch/registry.ts` -- `rescan(): Promise<RegistrySignal>`; capabilities calls are fire-and-forget, so a scan is fs-only.
- `packages/core/src/events/bus.ts` -- `publish`/`subscribe`/`resume`; add hold/release.
- `packages/core/src/api/events-socket.ts` -- `serveSocket`: subscribe to bus control notices next to `bus.subscribe` (line 137); unsubscribe on close.
- `packages/core/src/api/admin.ts` -- add the debug route; not-found handler stays.
- `packages/core/src/config.ts` -- `reconcilePollTimeoutMs`, `endTombstoneMs`, `wakeJumpMs`, `wakeTickMs` already parsed.
- `packages/core/src/domain/signals.ts` -- `Clock`, `Timers`, `stampOf` seams to reuse.
- `packages/core/test/support/{core-process.ts,api.ts,device-client.ts,sandbox.ts}`, `test/poll-e2e.test.ts` -- spawned-core model with fake `claudeBin`; `startCore` forces `AGENT_HUB_DEV=""` (add a dev option).
- `e2e/src/{harness.ts,support/dev-core.ts,support/hub-client.ts,support/hook-settings.ts,hooks.e2e.test.ts}` -- harness (`--session-id`, `close()` closes stdin = parking), dev core (temp home, random offset, `dispose` removes the home), hub client (ignores control frames), model gated check.
- `packages/core/fixtures/claude-2.1.333/hooks.json` -- `SessionEnd` recorded with `reason: "other"` on stdin close (OQ-E01-2 evidence for the harness role).

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/src/domain/roster.ts` -- H15 on a live session per Design Notes; `endTombstoneMs` option; tombstone PID nullable -- criteria 6, 7.
- [x] `packages/core/src/events/bus.ts` -- `hold()`, `release(reason)`, `onControl(listener) => unsubscribe`, `held` getter -- criterion 5.
- [x] `packages/core/src/api/events-socket.ts` -- forward bus control notices as `{op:"resync", epoch, seq, reason}` -- criterion 5.
- [x] `packages/core/src/adapters/agents-poller/poller.ts` -- `pollNow(timeoutMs)` per Design Notes; `start()` after a `pollNow` waits for the normal cadence instead of polling at once -- criteria 1, 4.
- [x] `packages/core/src/reconcile.ts` (new) -- `Reconciler` per Design Notes -- criteria 1–5.
- [x] `packages/core/src/wake.ts` (new) -- `WakeDetector` per Design Notes -- criterion 5.
- [x] `packages/core/src/api/admin.ts` -- `POST /admin/v1/debug/clock-jump {ms}` only when `dev`; 202 `{}`; zod body; else not registered (404) -- criterion 5.
- [x] `packages/core/src/main.ts` -- boot order per Code Map; `reconciledAt` in the snapshot; wake detector started with the schedulers (`onWake` → `reconciler.run("wake")`); shutdown stops both -- criteria 1, 2, 5.
- [x] `packages/core/src/domain/roster-end.test.ts` (new) -- every H15 reason incl. missing/unknown; open tools and wait cleared; holder none; H4 within/after 10 s (mono); P2 old PID within/after 10 s, new PID revives at once; `SessionEnd` for an unknown session creates nothing; park → `SessionStart` new PID = one entry `idle`, `endReason` cleared -- criteria 6, 7, 9.
- [x] `packages/core/src/reconcile.test.ts`, `packages/core/src/wake.test.ts`, `packages/core/src/events/bus.test.ts`, `packages/core/src/adapters/agents-poller/poller.test.ts` -- reconcile order (hold → rescan → poll → probe → waits → `reconciledAt` → release); retry exactly once 300 ms after a failure; both fail → real `Roster` health `failing` and stored states unchanged, elapsed ≤5 s on a fake clock with 2 s timeouts; a registry step slower than the budget is cut; held events not delivered live, numbered, replayable, one resync at release; wake during a run → one more run; detector: no jump, +60 s wall → wake on that tick, +20 s → none, backwards wall → none, `injectJump(60000)` → wake on the next tick; `pollNow` with in-flight child, before `start()`, after `stop()` -- criteria 4, 5, 9.
- [x] `packages/core/test/api/admin.test.ts`, `packages/core/test/api/events.test.ts` -- clock-jump: dev 202 and callback called with `ms`, bad body 400, non-dev 404; a connected socket gets `resync {reason:"reconcile"}` after `bus.release("reconcile")` and no held event frame -- criterion 5.
- [x] `packages/core/test/support/core-process.ts`, `packages/core/test/recovery-e2e.test.ts` (new) -- `startCore(home, offset, {dev})`; spawned core with fake `claudeBin` (scripts switch on a file in the temp dir): (a) run 1 lists a live `sleep` child under a sandbox root → live; `kill -9` the core, kill the child, restart on the same home/offset with an empty list → the first snapshot after `/api/meta` shows it `asleep`, `core.reconciledAt` ≥ `core.startedAt`, log `reconcile_finished {trigger:"start"}` precedes `core_ready`, and a socket resuming with the old epoch gets `resync {reason:"epoch_changed"}`; (b) a hanging `claudeBin` → `reconcile_finished {poll:"failed", ms ≤ 5000}`, first snapshot `agentsPoll=failing`, the stored live session unchanged; (c) dev core: clock-jump → `reconcile_started {trigger:"wake"}` within 1.5 s of the request and the socket gets `resync {reason:"reconcile"}`; non-dev core → 404 -- criteria 1–5, 9.
- [x] `e2e/src/harness.ts`, `e2e/src/support/dev-core.ts`, `e2e/src/support/hub-client.ts` -- harness `resume?: string` (`--resume <id>` instead of `--session-id`), `sent: string[]` of prompts it wrote, `--replay-user-messages` option; dev core `offset`, `upAt` (when `/api/meta` first answered), `kill()` (SIGKILL, await exit, keep home), restart via `startDevCore(config, {reuse: {home, offset}})`; hub client keeps control frames (`controls`, `waitForControl`) and an admin POST with a JSON body -- criteria 2, 5, 7, 8.
- [x] `e2e/src/recovery.e2e.test.ts` (new, gated `AGENT_HUB_E2E=1`, folder `sandbox/e2e/recovery-a`) -- per Design Notes -- criteria 2, 5, 7, 8.
- [x] `docs/decisions.md` -- entry "Recovery: build-time calls (E01 story 7)" with the Design Notes decisions and OQ-E01-2's state.

**Acceptance Criteria:**
- Given the repo, when `npm run build`, `npm run typecheck`, `npm test` (with `AGENT_HUB_TEST_PORT_OFFSETS=1700-1799`), `npm run contract:check` and `npx biome check packages e2e scripts docs` run, then all pass and `packages/contract/schema/v1.json` is unchanged.
- Given a spawned core whose stored live session's process died while it was down, when it starts and `/api/meta` first answers, then the first snapshot already shows that session `asleep` and carries `core.reconciledAt`, with no second poll.
- Given `AGENT_HUB_E2E=1`, when `npx vitest run e2e/src/recovery.e2e.test.ts` runs, then after `kill -9` and restart the working, idle and parked harness sessions show `working`, `idle`, `asleep` within 5 s of `upAt`, the old-epoch resume gets `resync {reason:"epoch_changed"}`, the clock jump gives `resync {reason:"reconcile"}` with statuses right within 5 s, the parked session resumes on one row with a new PID, and the harness streams hold only harness-sent user messages.

## Implementation Notes

- All Execution tasks are done. `Reconciler` logs `reconcile_step_failed {step, name}` for a throwing step and `WakeDetector` logs `wake_handler_failed {name}`; both are content-free, in addition to the listed log events.
- `pollNow` caps each reconcile poll timeout by the remaining 5 s budget (`min(reconcilePollTimeoutMs, remaining)`), so a slow registry step can never push the run past 5 s.
- Existing tests changed only where H15 now applies: the story-5 test "SessionEnd only touches lastActivityAt" now checks that `SessionEnd` sets no title, and the recorded-fixture replays end `asleep` because each recording ends with `SessionEnd(other)`.
- Verified: build, typecheck, `npm test` (offsets 1700-1799; 480 passed, 6 gated skipped), `contract:check` (schema unchanged), biome clean, and the gated `e2e/src/recovery.e2e.test.ts` passed against the installed `claude` (about 50 s).

## Plan Change Log

- **Gated check, P gets one short turn before parking.** Probed on Claude Code 2.1.333: `--resume <id>` in `-p` stream-json mode keeps the session id under a new PID only for a session with a transcript; one that never had a turn exits with `result/error_during_execution`. P therefore sends "Reply with the single word: ok." before `close()` (the Verification line already budgets "one short model turn plus the sleep turn"). Criterion 8 still holds: it is a harness-sent message.
- **Gated check, W's wait is not a bare `sleep 45`.** Claude Code 2.1.333 blocks a standalone `sleep 45` in Bash ("use run_in_background"); the model then backgrounded it and W went idle at once, so "working through restart and wake" passed only by timing. W now runs `python3 -c 'import time; time.sleep(45)'`, allowed by that exact `Bash(...)` rule instead of `Bash(sleep:*)`, and the check requires W's tool to have no result yet through both status checks.

## Review Triage Log

### 2026-12-01 — Review pass
- verdicts: 4 findings — high 0, medium 0, low 4, false 0, maybe-false 0
- findings:
  - `[low]` `[patch]` The gated check's 1 s wake-start assertion measured from a timestamp taken before the admin request, but the jump is seen only on the detector's next 1 s tick (re-armed by `setTimeout`), so the gap can land just over 1000 ms with a correct core — confirmed in `wake.ts` schedule(). Fixed: the check now measures from the core's own `clock_jump_requested` log line to `reconcile_started {trigger:"wake"}` and allows one tick plus 100 ms of timer slack; the gated run passes.
  - `[low]` `[reject]` A socket that authenticates during a reconcile gets the held events through `resume` replay before the resync (AD-31 says frames are held) — real, and chosen on purpose in Design Notes and `docs/decisions.md`. The client reloads the snapshot at the resync anyway, the window is a ≤5 s wake reconcile, and excluding held events from replay needs a new branch in the bus and the socket: more than a direct correction for a case rarely met.
  - `[low]` `[reject]` Shutdown does not wait for a running wake reconcile, so its `probe.tick()` can apply a signal after `probe.stop()` — confirmed (`Reconciler.stop()` only blocks new runs). It needs a SIGTERM inside a ≤5 s wake reconcile; the effect is a stray write (logged `roster_write_failed` once the db is closed) before exit. Fixing it adds a stop guard or an await path in shutdown: more than a direct correction for a rare case.
  - `[low]` `[reject]` A SIGTERM during the up-to-5 s start reconcile kills the core by default (handlers are installed after `boot()`), leaving the lock and `hook.url` and no `last_clean_shutdown_at` — the structure predates this change, which widens the window from milliseconds to seconds; the next start replaces the stale lock. Installing handlers before boot completes needs partial-state shutdown logic: more than a direct correction for a rare case.

## Design Notes

- **H15 (decision on missing/unknown reasons).** `reason` ∈ `EndReason` → that value; missing or any other string → `other` (the contract enum is closed; every non-ended value already means asleep). Then `live=false`, `holder=none` (via `followRegistry`), `missCount=probeDeadCount=0`, `openTools.clear()`, `setState(ended|asleep)`, tombstone `{pid: record.pid ?? signal.pid, untilMono: at.mono + endTombstoneMs}`. A tombstone with `pid: null` still guards H4; P2 matches only an equal numeric row PID.
- **`EventBus` hold.** While held, `publish` still numbers and buffers but calls no event listener. `release(reason)` clears the hold and calls each control listener once with `reason`; the socket sends `{op:"resync", epoch, seq: bus.seq, reason}`. A socket authenticating while held gets `ready` and its replay as today, then the resync at release.
- **`pollNow(timeoutMs)`** returns `Promise<PollSignal | PollFailedSignal | null>`: null when no project is registered or the poller is stopped after a `start()`; otherwise it kills an in-flight child (its result is ignored), clears the pending timer, runs one poll with that timeout through the same parse/deliver path (so `onSignal` applies it and failures count toward `FAILED_POLLS_TO_FAIL`), records the start/end for cadence, and, if started, schedules the next poll at the normal cadence. `run` becomes `(timeoutMs: number) => RunHandle`.
- **`Reconciler`** (`packages/core/src/reconcile.ts`): deps `{bus, pollNow, rescanRegistry, probeTick, closeWaits?, hasProjects, clock, sleep, log, pollTimeoutMs, retryDelayMs = 300, budgetMs = 5000}`. `run(trigger)` is single-flight; a call while running queues one more run and returns its promise. Steps: `log reconcile_started` → `bus.hold()` → if projects: registry rescan raced against `min(500, remaining budget)` (timeout logs `reconcile_step_timeout {step:"registry"}`, continues) → `pollNow(pollTimeoutMs)`; on failure sleep 300 ms and `pollNow` once more → `probeTick()` → `closeWaits(trigger, stamp)` (no-op default; story 1.10 fills it) → `reconciledAt = clock.wall()` → `bus.release("reconcile")` → `reconcile_finished`. Any thrown step is logged by name and the run still releases the bus (try/finally). `reconciledAt` starts null; boot sets it before the API binds.
- **Registry before poll (decision).** The arch lists poll then rescan, but rows apply after both; scanning first lets P1 give `origin=plugin` on the reconcile poll instead of one signal later. The scan reads files only.
- **X1 needs no change:** a successful reconcile poll already makes a missing session with a dead PID gone at once (`dead` branch), which is criterion 3; a missing session with a live PID keeps the two-miss rule.
- **`WakeDetector`** (`packages/core/src/wake.ts`): `{jumpMs, tickMs, clock, timers, onWake, log}`; each tick: `dWall − dMono > jumpMs` → `log wake_detected {jumpMs: rounded}` and `onWake()`. `injectJump(ms)` adds `ms` to a private wall offset read by the detector only, so the debug route drives the real path.
- **Gated check** (`recovery.e2e.test.ts`): dev core, paired client, register `recovery-a`, hook settings with `allow: ["Bash(sleep:*)"]`, harness sessions with `--replay-user-messages`: W gets "run `sleep 45` with Bash, then reply done" (working), I stays idle, P is parked by `close()` → assert `asleep`, `endReason: "other"` (criterion 7 first half, OQ-E01-2 harness value). `kill()` the core, restart with `reuse`, `signIn()`, then statuses W/I/P = working/idle/asleep by `upAt + 5000`, old-epoch resume → `epoch_changed`. Open a stream, POST clock-jump `{ms: 60000}`: `reconcile_started {trigger:"wake"}` ≤1 s after the request, `resync {reason:"reconcile"}`, statuses right within 5 s. Resume P with `resume: P.sessionId`: one row with that `sessionId`, new PID, `idle` or `working`; the project never holds more than three sessions. Criterion 8: for each harness session, every stream `user` message that is not tool results only has text in `sent`, and `result` count ≤ `sent` length. Verify `--resume` keeps the `sessionId` in `-p` stream-json mode on the installed CLI; if it does not, record it and stop (plan-level finding).

## Verification

**Commands:**
- `npm run build && npm run typecheck && AGENT_HUB_TEST_PORT_OFFSETS=1700-1799 npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean.
- `npx biome check packages e2e scripts docs` -- expected: clean.
- `AGENT_HUB_TEST_PORT_OFFSETS=1700-1799 npx vitest run packages/core/src/domain/roster-end.test.ts packages/core/src/reconcile.test.ts packages/core/src/wake.test.ts packages/core/test/recovery-e2e.test.ts` -- expected: pass.
- `AGENT_HUB_E2E=1 AGENT_HUB_TEST_PORT_OFFSETS=1700-1799 npx vitest run e2e/src/recovery.e2e.test.ts` -- expected: pass (one short model turn plus the `sleep` turn).

## Auto Run Result

Status: built

**Summary.** R4 recovery and R3's parked-session row. The core now runs `reconcile(start)` between the hook-ingress bind and the API/admin bind, so the first snapshot already reflects it and carries `core.reconciledAt`. Reconcile steps: hold the event bus → Swttch registry rescan (cut at min(500 ms, remaining budget)) → `agents --json` with a 2 s timeout and one retry 300 ms later → probe tick → an empty waits step for story 1.10 → `reconciledAt` → release with `resync {reason:"reconcile"}`. A 1 s wake detector (Δwall − Δmono > 30 s) starts `reconcile(wake)`; the dev-only `POST /admin/v1/debug/clock-jump {ms}` drives the same path (404 without `AGENT_HUB_DEV=1`). The reducer implements H15: clear/logout/prompt_input_exit → `ended`, anything else → `asleep` (`endReason` `other` when missing or unknown), plus a 10 s monotonic tombstone that guards H4 and P2. A parked and resumed session stays on one row.

**Files changed.**
- `packages/core/src/reconcile.ts`, `packages/core/src/wake.ts` (new): reconciler and wake detector.
- `packages/core/src/main.ts`: boot order, `reconciledAt`, wake tick, shutdown.
- `packages/core/src/domain/roster.ts`: H15, `endTombstoneMs`, nullable tombstone PID.
- `packages/core/src/events/bus.ts`, `packages/core/src/api/events-socket.ts`: hold/release and the `resync {reconcile}` frame.
- `packages/core/src/adapters/agents-poller/poller.ts`: `pollNow(timeoutMs)`; cadence continues from it.
- `packages/core/src/api/admin.ts`: dev-only clock-jump route.
- Tests: `roster-end.test.ts`, `reconcile.test.ts`, `wake.test.ts`, `test/recovery-e2e.test.ts` (spawned core, fake `claudeBin`), gated `e2e/src/recovery.e2e.test.ts`. Extended: `bus`, `poller`, `admin`, `events` tests. Two story-5 expectations were updated because H15 now applies.
- Test support: `test/support/core-process.ts` (dev option, JSON admin body); `e2e/src/{harness,support/dev-core,support/hub-client}.ts` (resume, sent, replay; reuse/kill/upAt; control frames, admin POST).
- `docs/decisions.md`: "Recovery: build-time calls (E01 story 7)", including OQ-E01-2 (a harness park sends `other`; the plugin's own value is unrecorded).

**Review findings.** One quick-lens pass, 4 findings, all low.
- Patched (1): the gated check's wake-start timing now measures from the core's `clock_jump_requested` log line, with one tick plus 100 ms slack.
- Deferred: none.
- Rejected (3):
  - Held events still replay to a socket that connects during a reconcile. This was chosen on purpose, and the resync reloads the snapshot anyway. Fixing it needs new branching.
  - Shutdown does not await a running wake reconcile, so a stray probe write can happen. It needs a SIGTERM during a ≤5 s reconcile, and the fix adds a guard path.
  - A SIGTERM during the start reconcile hits the default handler. The structure predates this change, and a stale lock recovers on the next start. The fix needs partial-state shutdown logic.

**Follow-up review recommended:** false. Patched: high 0, medium 0, low 1.

**Verification.** All runs used offsets 1700–1799, temp homes and temp registry dirs.
- After the patch: `npm run build`, `npm run typecheck` and `AGENT_HUB_TEST_PORT_OFFSETS=1700-1799 npm test` pass (55 files, 480 passed, 6 gated skipped). `npm run contract:check` passes with the schema unchanged. `npx biome check packages e2e scripts docs` is clean.
- The targeted story tests pass (40).
- `AGENT_HUB_E2E=1 … npx vitest run e2e/src/recovery.e2e.test.ts` passes against the real `claude` (about 50 s). It covers criteria 2, 5, 7 and 8: kill -9 and restart, then statuses right within 5 s of `upAt` and `epoch_changed` resync; the clock jump, then `reconcile` resync and statuses right; the parked session resumes on one row with a new PID; only harness-sent user messages appear.
- Matrix audit: every I/O row has a passing test.

**Residual risks.**
- The gated check depends on the model typing the exact `python3` wait command. If it does not, the check fails at "W running its Bash wait" rather than passing falsely.
- `--resume` needs a session with at least one turn, so P gets one short turn before parking.
- The Swttch plugin's own `SessionEnd` reason on parking is still unrecorded (OQ-E01-2).
- A real Mac sleep/wake and a real login start are left to story 11's manual acceptance.
- The three rejected low findings above.
