---
title: 'False alarms are counted and the E04 gate passes'
type: feature
ticket: '4'
created: '2026-12-03'
status: built
baseline_revision: 'a708629b463e64d32be6c0058f800441a0ae7c24'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/tickets/story-false-alarms-are-counted-and-the-e04-gate-passes.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/contract.yaml'
  - '{project-root}/spikes/e04-probe/README.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** Stories 4.1–4.3 track, flag and ask, but the user cannot mark a flag as a false alarm, cannot read a session's watchdog log, the weekly read has no OKR-3 numbers, and `npm run e2e` has no E04 gate.

**Approach:** Add `subagents.markFalseAlarm` (+ `false_alarm`/`false_alarm_undone` log rows and a `subagent.false_alarm` metric), `GET /api/v1/sessions/{sessionId}/watchdog` and the `watchdog.logged` event, the weekly `watchdog` block (AD-68) with its `/metrics` view, a "Not stuck" action on flagged subagent rows and a "Watchdog" tab on the conversation page, name the epic in doctor's hook-field drift, and `e2e/src/run-e04.ts` (arch-epic steps 1–7 + installer round-trip) run by `npm run e2e` after E02.

## Boundaries & Constraints

**Always:** the story's Requirements 1–5 are the acceptance criteria, each proven by a test naming it (unit, integration via `createTestApi`, web render, or the e2e gate). Contract changes additive (`npm run contract:check` exit 0). The command needs a paired-device token (`registerAsyncCommand`, idempotent by `commandId`); the log route uses the same read auth as the conversation routes. Log rows and events hold ids, kinds, states, times and codes only (AD-18). Real `claude` only under `sandbox/e2e/`, haiku, tiny prompts; the installer round-trip runs only on a temp `HOME` with the recording `launchctl` stub of `packages/cli/test/install-support.ts` pattern (never `/bin/launchctl`, never the real `~/.claude`). Every E04 e2e step leaves agent-hub's `git status --porcelain` unchanged.

**Never:** changing E01–E03 metric names, the existing `WeeklyMetrics` fields or the E03 attention block; a new migration (`watchdog_events` and `metric_events` suffice); stopping or interrupting a subagent; any message to the user's real sessions; touching other `~/Projects/*` folders; the first-week OKR-3 reading or a false-alarm cap (epic closure, OQ-4); E03 story 3.3 files and the held-hook e2e (`e2e/src/held-hook.e2e.test.ts`), which other builders own.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Mark | episode has a `flagged` row; `falseAlarm: true` | 200 `{episodeId, falseAlarm:true}`; one `false_alarm` row (episode id, `detail {falseAlarm:true}`); one `subagent.false_alarm` metric `origin marked`; summary `episode.falseAlarm` true when it is the subagent's current/last episode → `subagent.updated` | — |
| Undo / re-mark | then `false`, then `true` | rows `false_alarm_undone`, `false_alarm`; metric rows `undone`, `marked`; `falseAlarm` follows | — |
| Same value again | already `true`, mark `true` | 200, no new row or metric (idempotent per episode and value) | — |
| Older episode | episode id of an earlier flagged episode of that subagent | accepted from the store rows; in-memory summary unchanged unless it is the last episode | — |
| Not flagged | episode exists but never flagged, or unknown episode id | — | 409 `episode_not_flagged` |
| Unknown subagent | `(sessionId, agentId)` never tracked | — | 404 `subagent_not_found` |
| Log read | `?limit=2` then `?before=<nextBefore>` | items newest first (`at` desc, insertion order desc), `nextBefore` = last item id or null | unknown session → 404 `session_not_found`; bad cursor → 400 `invalid_request` |
| Live log | a row is committed | one `watchdog.logged {entry}` per row, after the store write | write failed → no event for that row until it is written |
| Weekly | one flagged episode marked false, one recovered, one auto ask | `watchdog {episodes 2, flags 1, flagLatencyMedianMs, flagLatencyP90Ms, falseAlarms 1, workingDays ≥1, falseAlarmsPerWorkingDay, asks {auto 1, manual 0}}` | no data → zeros, latencies null, per-day null when `workingDays 0` |
| Doctor drift | fixture `SubagentStart` without `agent_id` | `hooks.fields` FAIL `SubagentStart: missing agent_id (E04)` | — |

</intent-contract>

## Code Map

- `packages/contract/src/v1/watchdog.ts` -- add `WatchdogEventKind` enum (contract list incl. `false_alarm`, `false_alarm_undone`, `ambiguous_cpu`), `WatchdogLogEntry` (`id`, `sessionId`, `agentId`, `episodeId`, `at` Time, `kind`, `fromState`, `toState`, `reason`, `detail` record of codes), `WatchdogLogPage {items, nextBefore}`, `WatchdogLoggedEventData {entry}`, `SubagentsMarkFalseAlarm` (`CommandBase` + `sessionId`, `agentId`, `episodeId` `^epi_[0-9A-HJKMNP-TV-Z]{26}$`, `falseAlarm` boolean) with accepted result `{episodeId, falseAlarm}`, `WatchdogMetrics` (contract.yaml shape). `SubagentsAskStatus` here is the pattern.
- `packages/contract/src/v1/{events.ts,commands.ts,errors.ts,metrics.ts,index.ts}`, `schema/v1.json` (regenerated the way 4.3 did), `packages/contract/test/watchdog.test.ts` -- `EventTypes.watchdogLogged`, `CommandNames.subagentsMarkFalseAlarm`, `ErrorCodes.episodeNotFlagged`, `WeeklyMetrics.watchdog`.
- `packages/core/src/store/watchdog-events.ts` -- add `pageSessionEvents(db, sessionId, {limit, before})` (newest first by `at DESC, rowid DESC`; cursor = the row with that id), `episodeFlagState(db, sessionId, agentId, episodeId) → {flagged, falseAlarm} | null` (last `false_alarm*` row wins); `loadEpisodes` rebuilds `falseAlarm`.
- `packages/core/src/domain/watchdog/domain.ts` -- `Episode` gains `falseAlarm`; `summary()` (~l.1482, now hard `false`) uses it; public `markFalseAlarm(sessionId, agentId, episodeId, value) → {ok:true, episodeId, falseAlarm} | {ok:false, status, code}`; it uses `logRow` (~l.1258) + commit; the commit (~l.1436) publishes `watchdog.logged` for each written batch row (store row → contract entry via one mapper shared with the route). Options gain `falseAlarms` writer (like `asks`).
- `packages/core/src/domain/metrics/false-alarms.ts` (new, pattern `asks.ts`) + `index.ts` -- only writer of `subagent.false_alarm`: `record({sessionId, projectId, at, episodeId, marked})` → `started_at=ended_at=at`, `origin` `marked`|`undone`, `detail` = episode id.
- `packages/core/src/domain/metrics/weekly.ts` -- add `readWatchdog(db, week)`, appended to `readWeekly` (leave other readers untouched). Episodes = `subagent.silence` rows with `started_at` in week; flags = origin `flagged`; latency = `ended_at − started_at` of flagged rows, `nearestRank` 0.5/0.9; falseAlarms = distinct episode ids whose latest `subagent.false_alarm` row is `marked` and lies in the week; asks = `subagent.ask` by origin in week; workingDays = distinct local calendar days in the week with a `load_samples` row `live_sessions > 0`; per day = `round(falseAlarms/workingDays, 2)` or null.
- `packages/core/src/api/watchdog-commands.ts` -- register `subagents.markFalseAlarm` beside `askStatus`.
- `packages/core/src/api/watchdog-routes.ts` (new; pattern `history-route.ts`/`conversation-routes.ts` for auth, query parsing, 404) + `server.ts` (~l.185) -- GET log route.
- `packages/core/src/main.ts`, `packages/core/test/support/api.ts` -- wire `falseAlarms` metric writer into the watchdog.
- `packages/cli/src/doctor/checks.ts` (~l.269 `hooks.fields`) -- append ` (<epic>)` to a missing-field fail when the event's `events.json` `epic` is not `E01`; `packages/cli/test/doctor.test.ts` (~l.1020) asserts `(E04)`.
- `packages/web/src/api/subagents.ts` -- `markFalseAlarm(token, {sessionId, agentId, episodeId, falseAlarm})`; new `api/watchdog.ts` `getWatchdogLog(token, sessionId, {limit, before})`.
- `packages/web/src/components/SubagentTree.tsx` (+ test) -- on a subagent whose `episode.flaggedAt` is set: "Not stuck" button (or "Marked not stuck · Undo" when `episode.falseAlarm`), inline error text on refusal.
- `packages/web/src/components/WatchdogLog.tsx` (new, + test) and `pages/ConversationPage.tsx` (~l.352 header/actions area) -- a "Conversation | Watchdog" tab switch; the log lists rows newest first (local time, agent type or id, kind text, from→to, reason, tool), "Older" button pages by `nextBefore`, prepends `watchdog.logged` entries of this session while mounted (event subscription pattern: whatever ConversationPage uses for live items).
- `packages/web/src/pages/MetricsPage.tsx` (+ test) -- a "Subagent watchdog" section with the block's numbers (latencies as minutes:seconds, null as "—").
- `e2e/src/run-e04.ts` (new; pattern `run-e02.ts` `E02Run`/`e02Steps`/`E02_MAX_TURNS`) + `e2e/src/run.ts` (~l.790) -- runs after E02 on its own dev core (`startDevCore` with `watchdogSilentMs 15000, watchdogAskMs 20000, watchdogFlagMs 30000, watchdogLongRunningMs 40000, watchdogAutoAsk true, watchdogAskDailyCap 1`), not run when an earlier step failed; `gateExitCode(results, 14 + E02_STEP_COUNT + E04_STEP_COUNT)`; summary line adds E04 turns (≤ 12). Reuse the prompts and waits of `e2e/src/watchdog.e2e.test.ts` scenarios A/B/C and the kill/restart of `e2e/src/subagents.e2e.test.ts` (move shared prompt strings into `e2e/src/support/watchdog-scenarios.ts` imported by both; keep the vitest file's behaviour).

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/*`, `schema/v1.json`, `packages/contract/test/watchdog.test.ts` -- schemas, names, error code, weekly block; `contract:check` additive.
- [x] `packages/core/src/store/watchdog-events.ts`, `domain/metrics/{false-alarms,index,weekly}.ts`, `domain/watchdog/domain.ts`, `main.ts`, `test/support/api.ts` + unit tests (`domain/watchdog/false-alarm.test.ts`, `domain/metrics/false-alarms.test.ts`, `weekly.test.ts` watchdog case) -- Req 1 (mark/undo/mark rows and summary, idempotent, `episode_not_flagged`, older episode, restart rebuilds `falseAlarm`), Req 3 (weekly numbers for the matrix row with injected times and a `load_samples` row).
- [x] `packages/core/src/api/{watchdog-commands,watchdog-routes,server}.ts` + `packages/core/test/api/watchdog-log.test.ts` -- Req 1 over HTTP (token required, 404, 409), Req 2 (paging by `before`, newest first, 404, `watchdog.logged` on the event socket when a row is committed, entries validate against the contract).
- [x] `packages/cli/src/doctor/checks.ts`, `packages/cli/test/doctor.test.ts` -- Req 4 drift names E04.
- [x] `packages/web/src/api/{subagents,watchdog}.ts`, `components/{SubagentTree,WatchdogLog}.tsx`, `pages/{ConversationPage,MetricsPage}.tsx`, `styles.css` + tests -- "Not stuck"/undo, Watchdog tab with paging and live rows, metrics section (Req 1–3 web surface).
- [x] `e2e/src/run-e04.ts`, `e2e/src/run.ts`, `e2e/src/support/watchdog-scenarios.ts`, `e2e/src/watchdog.e2e.test.ts` -- Req 5 steps: (1) tree: foreground `python3` sleep subagent appears ≤5 s after `SubagentStart`, `shape foreground`, `parentToolUseId` linked; (2) silent ~15 s, `flagged_stuck tool_no_cpu` Bash ≤40 s after last sign, `ask_skipped parent_in_subagent_call`, then `finished`; (3) CPU-busy 60 s: never silent, `longRunning` from 40 s, no flag; (4) hub-launched background subagent: one `ask_sent` origin auto channel host, `status_asked`, cleared, then `ask_skipped daily_cap` and flag; (5) kill -9 + restart while a subagent is silent (tree restored, no `ask_sent`/`flagged` within the first 30 s after restart) and while a CPU-busy tool runs (keeps `inTool`, no flag); (6) `subagents.markFalseAlarm` on step 2's flag, then weekly `watchdog` shows episodes ≥2, flags ≥1, latency non-null, `falseAlarms 1`, `workingDays ≥1` (wait for the first `load_samples` row), `asks.auto 1`, and `GET …/watchdog` lists the `false_alarm` row; (7) live `doctor --json` has no fail and `--fixture` (2.1.334 copy with `SubagentStart.agent_id` renamed) fails `hooks.fields` naming E04; (8) installer round-trip on a temp `HOME` + stub `launchctl` + fake `claude`: `settings.json` has the `SubagentStart` and `SubagentStop` groups after install and is byte-identical to the pre-install bytes after uninstall; (9) clean: porcelain unchanged, E04 turns ≤ 12.
- [ ] Manual acceptance checklist (below, filled at planning) -- left for the user.

**Acceptance Criteria:**
- Given Requirements 1–5 of the story, when unit, integration, web and `npm run e2e` run, then each has a passing check naming it.
- Given the E01–E03 metric tests and the weekly read before this change, when run after it, then every existing field is unchanged.

## Manual Acceptance (hitl; the user, once, after merge)

Prerequisites: the branch merged and built (`npm run build`), `agent-hub install` re-run (installs `SubagentStart`/`SubagentStop` into the one hook block; check `agent-hub doctor` has no fail), web open at the hub URL, PhpStorm with the Claude Code plugin.

1. **Doctor.** `agent-hub doctor` → no `FAIL`; `hooks.fields` shows `SubagentStart`/`SubagentStop` (after step 2 they are observed).
2. **Tree.** In PhpStorm, a Claude session in agent-hub's own repo: ask it to "use a general-purpose subagent to list the files in docs/". The subagent appears under the session row ≤5 s after it starts (type, `fg`), then shows finished (greyed, end time).
3. **Flag.** In `~/.agent-hub/config.json` set `watchdogSilentMs 60000`, `watchdogAskMs 60000`, `watchdogFlagMs 120000`; restart the core (`launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`). Ask the session to "use a subagent to run `python3 -c 'import time; time.sleep(300)'` in Bash" (a bare `sleep` is auto-backgrounded). The subagent turns "quiet" at ~1 min and "stuck? Bash open N m, no CPU" ≤ 2 min 20 s after its last sign; the session row shows the red flag glyph.
4. **Not stuck.** Press "Not stuck" on the flagged row: it reads "Marked not stuck · Undo"; open the session → "Watchdog" tab: rows `silence_start`, `flagged`, `false_alarm` (newest first, local times); Undo then mark again adds `false_alarm_undone`, `false_alarm` live without reload.
5. **Weekly.** `/metrics` → "Subagent watchdog": episodes ≥1, flags ≥1, a flag latency, false alarms 1, working days ≥1.
6. **FB-9 visual.** With two sessions, select the other one: the flagged session's row still shows `N subagents · 1 flagged` and its tree stays visible; the counts match the tree.
7. **One-hour automatic ask (story 4.3 open item).** Set `watchdogAutoAsk true` (keep the lowered thresholds), restart the core; launch an agent from the hub (Launch page) in agent-hub's repo with "start a background subagent that runs `python3 -c 'import time; time.sleep(3600)'` in Bash, then end your turn". Leave it one hour. The Watchdog tab shows exactly one `ask_sent` (origin auto, channel host) for the first episode, then `flagged`; no further `ask_sent` rows; the session's conversation shows exactly one hub status message. Then stop the subagent yourself.
8. **Restore.** Remove the lowered keys and `watchdogAutoAsk` from `config.json` (defaults 6/9/60 min, ask off), restart the core, `agent-hub doctor` clean. Record the result in the epic's Notes.

| Date | Result | Signed off by |
|---|---|---|
| 2026-12-06 | Accepted: the user saw items 1–8 in everyday use of the hub across projects, not as a scripted run. | the user |

## Implementation Notes

- The log route answers a bad `limit`/`before` with 400 `bad_request` (the existing `ErrorCodes` code; the plan's `invalid_request` does not exist in the contract).
- `e2e/scripts/install-driver.ts` (outside `e2e/src`, whose tsconfig `rootDir` forbids importing CLI sources) runs install and uninstall in-process on a temp `HOME` with stub `launchctl`, `lsof` and `claude`; `run-e04.ts` step 8 calls it.
- Shared scenario prompts live in `e2e/src/support/watchdog-scenarios.ts`; `watchdog.e2e.test.ts` imports them.
- The web has no DOM test environment (no jsdom; Stack: no new dependencies), so the Watchdog tab's merge, paging, live filter and resync refetch are tested as pure functions plus static render.
- The log route 404s a session the in-memory roster does not know (sessions outside the roster window included).

## Plan Change Log

## Review Triage Log

### 2026-12-03 — Review pass
- verdicts: 11 findings — high 0, medium 2, low 7, false 2, maybe-false 0
- findings:
  - `[low]` `[patch]` `mergeLog` puts live rows with the same `at` oldest first (one tick writes several rows with one wall time), unlike the route's `at DESC, rowid DESC` — newly arrived rows go first at equal `at`; test changed to assert it. (fixed)
  - `[medium]` `[patch]` The open Watchdog tab never refetches after an event gap/resync, so rows committed during the gap stay missing — refetch and merge the first page when the roster returns to live after resyncing; pure-function test. (fixed)
  - `[false]` `[reject]` `WatchdogEventKind` is commented "Open enum" but is a closed `z.enum` — the same convention as every other contract enum (`SubagentState`, `AskReason`: "Open enum" means it grows additively, guarded by `contract:check`); web and core ship from one contract build.
  - `[low]` `[patch]` `markFalseAlarm` answers a store read error as 409 `episode_not_flagged` and logs it as a write failure — now 500 with the internal error code and `watchdog_read_failed`; commit log name made neutral. (fixed)
  - `[low]` `[reject]` Older-episode path reads only committed rows, so a mark queued after a failed commit could be judged stale — needs a failing store plus a second mark on an older episode; the fix (merging the in-memory queue) adds a branch for a case not met in everyday use.
  - `[low]` `[patch]` "a restart rebuilds falseAlarm" only checks `loadEpisodes` — added a domain rebuilt on the same db whose summary has `episode.falseAlarm` true. (fixed)
  - `[medium]` `[patch]` run-e04 step 4 adds 2 assumed turns instead of counting the hub-launched session's turns (Req 5) — now counted from what the core saw for that session. (fixed)
  - `[low]` `[patch]` run-e04 step 5(a) checks 25 s of quiet after the restart, the plan says the first `watchdogFlagMs` (30 s) — window raised to ≥ 30 s. (fixed)
  - `[low]` `[patch]` No test of "Older" paging, the live subscription filter or the tab — the filter and the older-page merge extracted into pure functions with unit tests (no DOM environment in the repo). (fixed)
  - `[false]` `[reject]` 400 `bad_request` vs the plan's `invalid_request` — `invalid_request` is not a contract code; the code uses the right one (recorded in Implementation Notes).
  - `[low]` `[patch]` Doctor names the epic only on `missing <field>` fails, not on stale-field findings of E04 events — suffix added there too. (fixed)

## Auto Run Result

Status `built`; the manual acceptance below is the user's. Review fixes applied in commit "Apply 4.4 review fixes" (live rows with equal times newest first, refetch after a resync, store read error as 500 `internal`, rebuilt-domain test, e2e step 4 counts `user_text` turns of the hub session, 30 s restart window measured from the core's boot, pure tests for merge/live filter/refetch, stale-field doctor findings name the epic). Verification: build, typecheck, `biome check`, `contract:check` (exit 0) pass; `npm test` 1557 passed, 49 skipped; `npm run e2e` 34 of 34 steps PASS (E01 14, E02 11, E04 9), turns E01 6, E02 8, E04 8 (budget 12); `AGENT_HUB_E2E=1 vitest run e2e --no-file-parallelism` 80 passed in 28 files. One real e2e failure found and fixed: step 5 measured its 30 s quiet window from the core's answer instead of its boot, so the legitimate flag at boot plus 30 s tripped it. No known flakes hit.

## Design Notes

- **False-alarm source of truth** is `watchdog_events` (`false_alarm*` rows, last one wins); the in-memory `Episode.falseAlarm` mirrors it only for the last episode. A mark is a user command, so it writes and commits at once (not on the next tick) and publishes `subagent.updated` when the summary changed.
- **Metric rows** per mark (`origin marked|undone`, `detail` episode id) keep AD-68 "one per mark"; the weekly count dedupes by episode so mark/undo/mark counts 1.
- **`watchdog.logged`** is broadcast to every client (sequenced like other events); the web filters by `sessionId`. One mapper `toLogEntry(row)` (ms → `toTime`) serves route and event.
- **Gate structure** mirrors E02: `E04Run` holds the core, sessions and temp dirs; `e04Steps(run)` returns `StepDef[]`; cleanup always runs. Steps 1–2 share one harness session (scenario A), step 6 marks step 2's episode, so the gate needs about 6 turns of its own (A, B, C launch + background completion + ask reply, two restart scenarios).

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: success
- `npx biome check .` -- expected: no errors
- `npm run contract:check` -- expected: exit 0 (additive)
- `npm test` -- expected: all green
- `npm run e2e` -- expected: every E01, E02 and E04 step PASS, E04 turns ≤ 12
- `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism` -- expected: green (known load flakes `agents-poller/poller.test.ts`, `held-hook.e2e.test.ts`: rerun alone)
