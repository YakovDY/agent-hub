---
title: "Silent subagents are flagged while long tools are left alone"
type: feature
ticket: '2'
created: '2026-12-03'
status: built
baseline_revision: '06c444da1ee1e07566f95931440da82629c2bcbd'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: true
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/tickets/story-silent-subagents-are-flagged-while-long-tools-are-left-alone.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/contract.yaml'
  - '{project-root}/spikes/e04-probe/README.md'
warnings: [oversized]
---

<intent-contract>

## Intent

**Problem:** Story 4.1 tracks subagents but every one is `running` or `finished`: a subagent that hangs (e.g. a tool waiting forever with no CPU) is never noticed, so the user still checks agents by hand (OKR-3).

**Approach:** In `domain/watchdog` add the three signs of life (own hooks, trace growth by `stat`, CPU of processes attributed by start time to its own open tool, AD-63), a monotonic silence clock with a per-subagent user-wait pause and a restart at core start and wake (AD-64), the state machine `running → silent → flagged_stuck → running` plus `longRunning` (AD-65), `watchdog*` config keys with validation, a `watchdog_events` log table (AD-67), one `subagent.silence` metric row per episode written through `domain/metrics` (AD-68), and sidebar marks.

## Boundaries & Constraints

**Always:** the story file's Requirements 1–9 are the acceptance criteria, each proven by at least one test naming it (unit with injected clock/`ps`/`stat` fakes, integration through `createTestApi`, or the gated e2e). Silence is measured on `clock.mono()`; wire times stay wall. A flag needs `watchdogFlagMs` of silence measured from the last sign — never elapsed time in a tool alone; CPU-busy tools are never `silent`. Reconcile (start and wake) never flags and never asks. Store and log rows hold ids, states, times, reason codes and the tool name only (AD-18). The process probe stays the only `ps` caller (one call per tick, `etime` column added); only `adapters/transcript` stats trace files. Contract changes, if any, stay additive (`npm run contract:check` exit 0). Roster main-session states and E03 attention behaviour unchanged. Tests that start a core use `AGENT_HUB_TEST_PORT_OFFSETS=2600-2699`; do not restructure test-support port allocation code (a parallel builder changes it). Real `claude` only in `sandbox/e2e/`, haiku, tiny prompts.

**Never:** ask states or actions, `status_asked` transitions, `ask_sent`/`ask_skipped` rows, `subagent.ask` metric, router `origin` (story 4.3); `subagents.markFalseAlarm`, the log GET route, `watchdog.logged` event, log panel, weekly `watchdog` block, `false_alarm*` rows (story 4.4). `ask` stays `{possible:false, reason:"not_silent"}` and `askSkipped` null. Never stop or interrupt a subagent. Never run `agent-hub install`/`uninstall` on the real `~/.claude`; never touch other `~/Projects/*` folders.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Silent | running, no own hook / trace growth / tool CPU ≥`watchdogCpuLifeMs` for `watchdogSilentMs` | `silent`, `silentSince` = last sign (wall), new `epi_<ULID>` episode, `silence_start` row, `subagent.silence` metric row opened, counts.silent +1 | — |
| Flag | silent, `watchdogFlagMs` since last sign | `flagged_stuck` at the next evaluation (≤ tick later), `flagReason` `tool_no_cpu` with `inTool.name` when a tool is open else `no_output`; `flagged` row with `detail.tool`; metric row closed (`ended_at` flag time, origin `flagged`); session `subagentCounts.flagged` +1 → `session.updated` | — |
| CPU-busy tool | own tool's attributed processes grow ≥`watchdogCpuLifeMs` per sample | sign of life each sample, `inTool.cpuActive` true, never silent | `ps` failure: no CPU signs that tick, logged once (`ps_failed` exists) |
| Long-running | one tool open ≥`watchdogLongRunningMs` (wall) | `longRunning` true, `long_running_at` set, one `long_running` row per tool call; never changes state | tool closes → false, column null |
| Not life | CLI's own CPU; processes started before the tool (MCP); parent's or sibling's tool; process of a closed tool; heartbeats | ignored | two tools of different agents starting <1 s apart share processes, one `ambiguous_cpu` row |
| User wait | `PermissionRequest` with its `agent_id`, or an open E03 attention request with its `agentId` | activity `calling_user`, clock paused, never silent/flagged; at pause end `lastSign` = pause end | — |
| Clear | own hook or trace growth while `silent`/`flagged_stuck` | `running`, episode ends outcome `recovered`, `cleared` row, metric closed (origin `recovered`) if still open | — |
| Finish mid-episode | end signal while silent/flagged | `finished`, episode outcome `finished`, metric closed if open, `finished` row | — |
| Start / wake reconcile | any unfinished subagent | `lastSign` = now, state `running`, open episode ends `reset` with `reset` row, metric closed (origin `reset`); open tool kept from `open_tool_*` | — |
| Config | `watchdog*` keys | defaults per Requirement 8; invalid relation or `watchdogFlagMs > 580000` without `watchdogAllowSlowFlag` → `ConfigError` → `config_invalid`, exit fatal | `watchdogEnabled false`: tracking only, never silent |

</intent-contract>

## Code Map

- `packages/core/src/domain/watchdog/domain.ts` -- `WatchdogDomain` (4.1). `observe(signal, changes)`, `tick()` (own 10 s timer, `WATCHDOG_TICK_MS`), `reconcile()` (called by `Reconciler` step `subagents`, receives `trigger`), `commit()` (one transaction then `subagent.updated` and `session.updated` on count change), `summary()` (currently neutral `silentSince/episode/longRunning/cpuActive`), `agentHook` (subagent hooks: open tools map, `PermissionRequest` → `waiting`), `mainHook` (only Agent calls today), `finish()`. Extend here; keep linking/end rules untouched.
- `packages/core/src/domain/watchdog/model.ts` -- pure rules; put the pure silence evaluation, `isLife`/attribution helpers here or in a new `silence.ts`/`cpu.ts` beside it.
- `packages/core/src/adapters/process-probe.ts` -- `runPs` (`ps -A -o pid=,ppid=,time=`), `parsePs`, `PsRow`, `ProcessProbe.sample()`. Add `etime=` → `PsRow.elapsedMs` (format `[[dd-]hh:]mm:ss`), keep `treeCpu` result identical, and an `onSample?(rows, sampledAtWall)` option; same single call.
- `packages/core/src/adapters/transcript/subagent-files.ts` -- `traceSize(ref)` exists (stat only); use it once per running subagent per tick.
- `packages/core/src/domain/roster.ts` -- add a public `cliPid(sessionId)`: host view `claudePid` when a host holds the session, else `record.pid` (see private `referencePid` ~l.799). No other roster change.
- `packages/core/src/domain/attention/domain.ts` -- `openSummaries()` (each has `sessionId`, `agentId`); read through an injected `openAgentWaits(): Set<key>` callback; no change to E03.
- `packages/core/src/config.ts` -- `ConfigFile` zod object, `ms` helper, `parseConfig` throws `ConfigError(keyPath, msg)`; `main.ts` ~l.194 maps it to `config_invalid` + `ExitCode.fatal`.
- `packages/core/migrations/0009-e04-watchdog.sql` (new) -- `watchdog_events` per arch-epic Data schema (STRICT, indexes `(session_id, at)`, `(episode_id)`); `subagents` already has `silent_since, episode_id, flagged_at, flag_reason, long_running_at, open_tool_*` (0008).
- `packages/core/src/store/watchdog-events.ts` (new) -- `insertWatchdogEvent`, `loadEpisodes(db)` (rebuild the last episode per subagent at boot); pattern `store/subagents.ts`. `store/retention.ts` -- `watchdog_events` 400 d.
- `packages/core/src/domain/metrics/silence.ts` (new) + `index.ts` -- `SilenceEpisodes.open(sessionId, projectId, startedAt) → id`, `close(id, endedAt, origin, detail)` on `metric_events` name `subagent.silence` (pattern `waits.ts`); exposed as `metrics.silence`. Only writer of that name.
- `packages/core/src/main.ts` -- watchdog construction (~l.298) gains `config`, `metrics`, `attention` callback (attention is created later, ~l.370: use a late-bound closure), `cliPid`; probe (~l.476) gains `onSample: (rows, at) => watchdog.cpuSample(rows, at)`.
- `packages/core/test/support/api.ts` (~l.178) -- pass the new options with test defaults.
- `packages/core/src/store/subagents.ts` -- row already carries all columns; keep.
- `packages/web/src/components/SubagentTree.tsx` (+ test), `SessionRow.tsx` (~l.230), `styles.css` -- marks.
- `e2e/src/subagents.e2e.test.ts` -- 4.1 pattern (`startDevCore(..., config)`, `HarnessSession`, `HubClient`, `until`); new `e2e/src/watchdog.e2e.test.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/src/config.ts` + `config.test.ts` (or existing config test) -- keys `watchdogEnabled true`, `watchdogSilentMs 360000`, `watchdogAskMs 360000`, `watchdogFlagMs 540000`, `watchdogAllowSlowFlag false`, `watchdogLongRunningMs 3600000`, `watchdogCpuLifeMs 50` (int ≥1), `watchdogAutoAsk false`, `watchdogAskDailyCap 20` (int ≥0); after parse throw `ConfigError` unless `silent ≤ ask < flag`, `silent < flag`, and (`flag ≤ 580000` or `watchdogAllowSlowFlag`) -- Req 8.
- [x] `packages/core/src/adapters/process-probe.ts` + test -- `etime` parse, `onSample` with rows and sample wall time; `treeCpu` unchanged -- Req 9.
- [x] `packages/core/migrations/0009-e04-watchdog.sql`, `src/store/watchdog-events.ts`, `src/store/retention.ts` + tests -- storage.
- [x] `packages/core/src/domain/metrics/silence.ts`, `index.ts` + test -- AD-68 rows.
- [x] `packages/core/src/domain/watchdog/*` + tests -- signs of life, CPU attribution, pause, clock restart, state machine, log rows (`tracked`, `silence_start`, `flagged`, `cleared`, `reset`, `long_running`, `finished`, `reopened`, `ambiguous_cpu`), summary fields (`silentSince`, `episode`, `inTool.cpuActive`, `longRunning`), `counts` silent/flagged; unit tests for every matrix row, Req 2's default-config check (flag ≤550 s after silence start with a 10 s tick), Req 4's five non-life fixtures + background-subagent-hangs-while-parent-works, Req 9 call counts with 10 subagents.
- [x] `packages/core/src/domain/roster.ts` -- `cliPid`.
- [x] `packages/core/src/main.ts`, `test/support/api.ts` + an integration test in `packages/core/test/api/` -- wiring; hooks in → `subagent.updated` with `silent`/`flagged_stuck` and `session.updated` counts, with an injected clock and fake `ps`/files; restart test: a core rebooted on the same db keeps the open tool and resets clocks (Req 7).
- [x] `packages/core/test/boot.test.ts` (or nearest boot/config test) -- invalid watchdog config → `config_invalid` exit (Req 8).
- [x] `packages/web/src/components/SubagentTree.tsx`, `SessionRow.tsx`, `styles.css` + tests -- row marks: silent "quiet 7m", flagged "stuck? no output 9m" / "stuck? Bash open 41m, no CPU", long-running "long-running 64m"; session row: red flag glyph when `subagentCounts.flagged > 0`, amber dot when `silent > 0`; summary text adds `· 1 flagged`.
- [x] `e2e/src/watchdog.e2e.test.ts` (new, gated) -- dev core config `watchdogSilentMs 15000`, `watchdogAskMs 20000`, `watchdogFlagMs 30000`, `watchdogLongRunningMs 40000`; scenario A: foreground subagent runs `sleep 60` → `silent` ≈15 s, `flagged_stuck` `tool_no_cpu` Bash ≤40 s after its last sign, then finishes; scenario B: subagent runs a 60 s CPU-busy command (`python3 -c` busy loop or `yes > /dev/null` with timeout) → never silent, `longRunning` at ≥40 s, no flag -- Reqs 1–3.

**Acceptance Criteria:**
- Given Requirements 1–9 of the story, when unit, integration and the gated e2e run, then each has a passing test naming it.
- Given the full verification list below, when run, then all pass.

## Implementation Notes

- Sonnet implementer (one pass). New pure `domain/watchdog/cpu.ts` (`CpuAttributor`, `attribute`), `silenceTarget`/`flagReasonOf` in `model.ts`, `store/watchdog-events.ts`, `domain/metrics/silence.ts`, migration `0009-e04-watchdog.sql`, roster `cliPid`, probe `etime` + `onSample`.
- E2E scenario A uses `python3 -c "import time; time.sleep(60)"` instead of `sleep 60`: Claude Code 2.1.334 turns a bare `sleep 60` into a background task, so the subagent finished in 7 s.
- Only direct children of the session CLI are attributed by start time; deeper processes inherit. Every CPU or trace sign moves `lastSignAt`, so a busy subagent publishes one `subagent.updated` per sample.
- `watchdogEnabled false` still logs `tracked`, `finished` and `long_running`, never `silence_start` or metric rows.
- Worktree environment: the worktree had no `node_modules/@agent-hub` links or SDK, so `vite build` resolved a stale contract `dist` and doctor's `sdk.version` failed; local untracked symlinks fixed both (no code change).

## Plan Change Log

## Review Triage Log

### 2026-12-03 — Review pass
- verdicts: 7 findings — high 1, medium 3, low 2, false 0, maybe-false 1
- findings:
  - `[high]` `[patch]` Pause never ends on the E03 request's resolution while the own `PermissionRequest` flag is set, so a hub-approved tool that then hangs is never flagged (AD-64) — fix: a resolved E03 request that was seen open clears the permission pause; unit test added.
  - `[maybe-false]` `[reject]` Pause is one boolean per subagent; a parallel tool's `PostToolUse` ends another tool's open permission pause — needs a subagent running parallel tools with one in a prompt; the `PermissionRequest` payload's `tool_use_id` is not verified on 2.1.334, and if true it only lets the clock run during the wait (low); per-tool pause tracking adds state not worth it now.
  - `[medium]` `[patch]` `findOpen(sessionId, startedAt)` can hand one open `subagent.silence` row to two siblings with the same `silentSince` after a restart, leaving the other row open forever (AD-68) — fix: boot excludes ids already claimed; unit test added.
  - `[medium]` `[defer]` CPU attribution after a permission wait: the approved tool's process starts after the wait, so a tool another agent started during the wait gets its CPU — real, but the fix needs a "tool ready" time that the terminal approval path does not signal; deferred.
  - `[medium]` `[patch]` E2E scenario A does not prove the session row shows the flag — fix: session captured when the subagent is first `flagged_stuck`, `subagentCounts.flagged >= 1` asserted.
  - `[low]` `[patch]` E2E scenario B's long-running assertion was vacuous — fix: first `longRunning: true` observation asserted ≥40 s after `inTool.since` and false before.
  - `[low]` `[patch]` `subagentActivityText` switched to minutes, changing story 4.1's activity line — fix: `since` restored for the activity text.

### 2026-12-03 — Review pass 2 (follow-up)
- verdicts: 9 findings, all fixed (high 1, medium 2, low 5; one medium also covered by H1)
- findings:
  - `[high]` `[patch]` Pause never ended for sessions the hub does not host (terminal, PhpStorm): approving there sends no hook — fix: the pause ends when the session's roster record leaves `waiting`/`permission_prompt` through a poll or probe (AD-64 amended); unit tests added.
  - `[medium]` `[patch]` Race on the hub-host path: `seenWait` was set only if an evaluation ran while the request was open — fix: the watchdog subscribes to `attention.opened`/`attention.resolved` and ends the pause at the resolution itself; test for open and resolve between ticks.
  - `[medium]` `[patch]` CPU attribution after a permission wait — fix: `attribute()` skips tools ended before the process started; a pause ending marks the subagent's open tool records `readyWall` and attribution uses `max(startWall, readyWall)`; tests added (the earlier deferral is removed).
  - `[low]` `[patch]` An own PostToolUse cleared the pause while another own tool was still open — fix: clear only when no own tool remains open.
  - `[low]` `[patch]` A restart while the session waits on a permission prompt lost the pause — fix: boot seeds it from the roster record.
  - `[low]` `[patch]` An out-of-order `PreToolUse` after its end hook reopened the tool — fix: per-subagent closed tool ids.
  - `[low]` `[patch]` The CPU sample's wall time was taken after `ps` ran — fix: taken before.
  - `[low]` `[patch]` A metric row opened before its commit could stay open forever after a crash — fix: boot closes every open `subagent.silence` row no stored silent subagent claims (`reset`).

## Design Notes

- **Signs.** `lastSignMono`/`lastSignAt` per subagent. Own hook = `signal.at`; trace growth: `tick()` stats each running subagent's trace (size > last seen → sign at `clock`); CPU: `cpuSample(rows, sampledAt)`.
- **CPU attribution.** Per session keep a bounded history of tool records `{toolUseId, agentId|null (main), startWall, endWall|null}` from every `PreToolUse`/`PostToolUse(Failure)`/`PermissionDenied` (main tools are now recorded too, but `mainHook` Agent linking stays as is). For each sample: descendants of `cliPid(session)` (the CLI excluded); a direct child's process start = `sampledAt − elapsedMs`; its tool = the latest record with `startWall ≤ start + 1000`; deeper descendants inherit their ancestor's tool. Memoize the attribution per `pid:startSecond` so pruned history never re-attributes. Per-process growth = cpu − previous cpu (new process: its full cpu). Credit only records still open and owned by a tracked running subagent; sum ≥ `watchdogCpuLifeMs` → sign + `cpuActive true`, else `cpuActive false`. Two records of different agents starting <1000 ms apart both get the process; log `ambiguous_cpu` once per pid.
- **Restart credit.** Boot restores the open tool from `open_tool_*` into the history, so a CPU-busy tool keeps counting (Req 7b).
- **Pause.** Paused while own `PermissionRequest` open (until own `PostToolUse`/`PostToolUseFailure`/`PermissionDenied`/`SubagentStop`) or `openAgentWaits()` holds `(sessionId, agentId)` (checked on every evaluation). Pause start and end are signs of life (start clears an open episode as `recovered`).
- **Evaluation.** Pure `evaluate(state, sinceSignMs, cfg) → next` in `model.ts`, called on every observed signal for touched subagents and on every tick/sample for all. `silent` at `≥ watchdogSilentMs`, `flagged_stuck` at `≥ watchdogFlagMs` (straight from `running` if both thresholds passed in one tick). Disabled → no silence states.
- **Episode.** `{episodeId, silentSince, askedAt:null, askSkipped:null, flaggedAt, flagReason, falseAlarm:false, endedAt, outcome}`; `outcome` = how it ended (`recovered`, `finished`, `reset`), null while open; the metric row's origin is `flagged` when flagged (closed at flag time, AD-68) else the end outcome. Columns `episode_id, silent_since, flagged_at, flag_reason` on `subagents`; `boot()` rebuilds the last episode from `watchdog_events` (kinds `silence_start`, `flagged`, `cleared`/`reset`/`finished`).
- **Contract.** No schema change needed (4.1 added the fields); if one is needed it must be additive.

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: success
- `npx biome check .` -- expected: no errors
- `npm run contract:check` -- expected: exit 0
- `AGENT_HUB_TEST_PORT_OFFSETS=2600-2699 npm test` -- expected: all green
- `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism` -- expected: all green incl. `watchdog.e2e.test.ts` (run once, at the end)

## Auto Run Result

- Status: built
- Summary: E04 story 2 (silent subagents flagged, long tools left alone). `domain/watchdog` now has the three signs of life: own hooks, trace growth by one `stat` per tick, and CPU of processes attributed by start time to the subagent's own open tool (`cpu.ts`). It adds a monotonic silence clock that pauses for the subagent's own permission prompt or E03 request and restarts at core start and on wake (episode `reset`). States run `running → silent → flagged_stuck → running`; `longRunning` is a field, not a state. Also: nine `watchdog*` config keys with `config_invalid` validation, a `watchdog_events` log (migration 0009), one `subagent.silence` metric row per episode via `domain/metrics/silence.ts`, and the sidebar marks (quiet, stuck? with reason, long-running, red flag and amber dot on the session row). The ask stays neutral (story 4.3). No contract change.
- Files: `packages/core/src/config.ts` (keys, validation); `adapters/process-probe.ts` (`etime`, `onSample`); `migrations/0009-e04-watchdog.sql`, `store/watchdog-events.ts`, `store/retention.ts` (log storage, 400 d); `domain/metrics/{silence.ts,index.ts}` (AD-68 rows); `domain/roster.ts` (`cliPid`); `domain/watchdog/{domain.ts,model.ts,cpu.ts}` (signs, clock, states, log); `main.ts`, `test/support/api.ts` (wiring); `packages/web/src/components/{SubagentTree.tsx,SessionRow.tsx}`, `styles.css` (marks); `e2e/src/watchdog.e2e.test.ts` (scenarios A and B); tests beside each.
- Review (one quick pass, 7 findings): 5 patched (1 high: the pause now ends when the E03 request is resolved; 1 medium: the boot metric-row claim is unique per subagent; 1 medium plus 2 low: e2e assertions for the session flag and the 40 s long-running time, and 4.1's activity text restored). 1 deferred (medium: CPU attribution after a permission wait). 1 rejected (maybe-false: one permission pause flag per subagent with parallel tools; unverified and low if true).
- Follow-up review recommended: true (patched: high 1, medium 2, low 2). Unverified risk: the pause ending on E03 resolution or on the roster leaving the prompt is covered by unit tests, not by a real approved subagent tool that then hangs.
- Verification: `npm run build` ok; `npm run typecheck` ok; `npx biome check .` clean; `npm run contract:check` schema unchanged; `AGENT_HUB_TEST_PORT_OFFSETS=2600-2699 npm test` 131 files passed (14 skipped), 1307 tests passed (27 skipped); `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism` 25 files, 59 tests passed, including both watchdog scenarios.
- Follow-up pass 2 (2026-12-03): 9 findings, all fixed (see the triage log); no deferred items remain.
- Residual risks: OQ-E04-2 (tools working outside the process tree are flagged `tool_no_cpu`); a busy subagent publishes one `subagent.updated` per probe sample; the story's manual sidebar check by eye was not done (unattended run).
