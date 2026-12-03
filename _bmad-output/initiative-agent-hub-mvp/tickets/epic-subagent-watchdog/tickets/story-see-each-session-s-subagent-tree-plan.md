---
title: "See each session's subagent tree"
type: feature
ticket: '1'
created: '2026-12-02'
status: built
baseline_revision: '5e23d0e7a5aff02cafdf6a93abfd63dbec2ac424'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/tickets/story-see-each-session-s-subagent-tree.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/contract.yaml'
  - '{project-root}/spikes/e04-probe/README.md'
warnings: [oversized]
deferred:
  - summary: >-
      WatchdogDomain in-memory maps (tracked, bySession, published, publishedCounts) are never pruned.
    evidence: |-
      No path removes subagents of sessions that left the roster window or rows deleted by runRetention after 30 days; memory grows with every subagent ever seen on a long-running core and drifts from the store.
    location: >-
      packages/core/src/domain/watchdog/domain.ts
    severity: medium
---

<intent-contract>

## Intent

**Problem:** The hub drops every subagent hook (roster row H8) and the installed hook block has no `SubagentStart`/`SubagentStop`, so the sidebar cannot show which subagents a session runs or whether they ended.

**Approach:** Add the two async hook events and dedicated extractors, a new `domain/watchdog` that tracks subagents from `SubagentStart` (AD-61), links and ends them (AD-62), persists them in a `subagents` table, restores them on restart, and publishes `Snapshot.subagents`, `subagent.updated` and `Session.subagentCounts`; render a tree under each sidebar session row; add doctor checks for the new hook fields and the `meta.json` layout (AD-70). In this story every subagent is `running` or `finished`.

## Boundaries & Constraints

**Always:** the story file's 8 Requirements are the acceptance criteria and every one is proven by a test (unit, integration or the gated e2e). Roster row H8 stays (subagent tools never change the main session's state or activity); H16 `SubagentStart` is a no-op and H17 `SubagentStop` only clears a wait whose `waitOwner` is that `agent_id`. Only `adapters/transcript` reads `meta.json`/stats trace files. Store and logs hold ids, type, shape, states and times only — never `background_tasks.description`, tool input, prompt text or trace content (AD-18). API v1 changes stay additive (`npm run contract:check` exit 0, then commit the regenerated `packages/contract/schema/v1.json`). Hook events only through `events.json` + the one shim; `HOOK_EVENTS` order equals `events.json` order. Tests that start a core use `AGENT_HUB_TEST_PORT_OFFSETS=2500-2599`. Real `claude` only in `sandbox/e2e/`, `--model haiku`, tiny prompts.

**Never:** silence, `silent`/`status_asked`/`flagged_stuck` transitions, CPU attribution, `watchdog_events`, `watchdog*` config keys, the log route, ask or false-alarm commands (stories 4.2–4.4) — the summary carries their fields with neutral values only. Never run `agent-hub install`/`uninstall` against the real `~/.claude/settings.json`; never touch other `~/Projects/*` folders. Do not restructure doctor or `e2e/src/run.ts` (story 2.7 edits them in parallel): add one check and one optional fixture file only, and put the e2e in a new file. No backfill of subagents that started while the core was down.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Foreground start | main `PreToolUse Agent` (`run_in_background:false`, `tool_use_id T`) then `SubagentStart A` ≤2 s later | summary `running`, `shape foreground`, `parentToolUseId T` (provisional), `subagent.updated` ≤1 s; `subagentCounts.running` 1 | — |
| No `PreToolUse Agent` | `SubagentStart A` alone | `shape unknown`, `parentToolUseId null` until `meta.json` gives `toolUseId`/`requestShape` (read at once, else next 10 s tick) | missing/invalid `meta.json`: stay `unknown`, retry next tick, log code only |
| Background | `run_in_background:true`, then parent `PostToolUse Agent T` | stays `running`; parent `Stop` with `background_tasks` listing A keeps it; a parent `Stop` whose list omits A → `finished` `reconciled` | `Stop` without `background_tasks` field: no change |
| Subagent tool hooks | `PreToolUse Bash` with `agent_id A` | A's `activity` (AD-16 kind) and `inTool {name, since, cpuActive:false}`; `PostToolUse` clears `inTool`; main session unchanged | — |
| `SubagentStop` | `agent_id A` | `finished`, `endReason stopped`; clears session wait owned by A | — |
| Parent returned | main `PostToolUse`/`PostToolUseFailure` `Agent` with `tool_use_id` = A's `meta.json`-confirmed `toolUseId`, confirmed `foreground` | `finished` `parent_returned` (`interrupted` when `is_interrupt` true) | provisional link never ends A |
| Session gone | session turns `asleep`/`ended` (`live` false) | all its unfinished subagents `finished` `session_gone` | — |
| Reopen | later hook with `agent_id A` after A ended other than `stopped` | back to `running`, `endReason`/`endedAt` null | — |
| Helper agent | `SubagentStop`/tool hook with never-started `agent_id` | nothing tracked or stored | — |
| Restart | core killed with one running, one finished subagent | both in snapshot after start reconcile; `meta.json finished:true` → `finished reconciled`; session not live → `finished session_gone` | unreadable `meta.json`: keep running |

</intent-contract>

## Code Map

- `packages/hook-shim/events.json`, `packages/hook-shim/test/events.test.ts` -- append `SubagentStart`, `SubagentStop` (async, `timeoutSec 10`, `maxTimeSec 3`, `epic E04`, `requiredFields` per contract `x-hook-additions`); rewrite the "11 E01 events" table test and the "no subagent events" test.
- `packages/core/src/adapters/hook-ingress/meta.ts` (`HOOK_EVENTS` l.9, `HOOK_META_LIMITS`, `shareFieldsOf` l.97 = extractor pattern) + `meta.test.ts` (order-sensitive parity) -- add both events; add `agentCallOf`, `backgroundTasksOf`, `isInterruptOf` (none exists yet). `agent_id`/`agent_type`/`agent_transcript_path` are already whitelisted.
- `packages/core/src/adapters/hook-ingress/ingress.ts` (~l.120) -- attach extractor results to the signal like `signal.share`; `redactPayload` must not record `background_tasks` descriptions.
- `packages/core/src/domain/signals.ts` -- `HookSignal` gains optional `subagent?: {runInBackground?: boolean|null; backgroundTasks?: {id,status}[]|null; isInterrupt?: boolean}`.
- `packages/core/src/domain/roster.ts` -- `hookRow` (l.1217) exhaustive switch: add H16/H17; H8 (l.1233) unchanged; `wire()` (~l.365) + `setSubagentCounter` like `setAttentionCounter`; `wireIfInRoster` (l.407); `rosterSessions(now)`.
- `packages/core/src/domain/roster-sink.ts` -- `applyAndCommit` calls `metrics.observe(signal, changes)`; add optional `watchdog` on `RosterSink` observed the same way (after commit, so session-gone is seen for every signal source).
- `packages/core/src/domain/attention/domain.ts` -- precedent for a domain: boot, synchronous transaction then `bus.publish`, `countChanged` → `session.updated` via `wireIfInRoster` (~l.523).
- `packages/core/src/main.ts` -- ingress `onHook` (~l.305), sink (~l.270), attention wiring (l.350–372), `ApiContext` population (~l.585), `reconciler.run("start")` (l.497), probe/wake start.
- `packages/core/src/reconcile.ts` -- add an optional step callback (`subagents`) run on start and wake.
- `packages/core/src/api/snapshot-route.ts`, `packages/core/src/api/server.ts` (`ApiContext`) -- add `subagents`.
- `packages/core/src/api/census.ts` -- add `subagentMetaKeys: string[][]` (key names seen in `meta.json`) for live doctor.
- `packages/core/src/adapters/transcript/` -- new `subagent-files.ts` (`SubagentFiles`: `metaPath`, `readMeta` → `{toolUseId, requestShape, finished, keys}` | null, `statTrace` size) + test with fixtures; export from `index.ts`.
- `packages/core/migrations/0008-e04-subagents.sql` -- `subagents` table per arch-epic (STRICT, FKs cascade, PK `(session_id, agent_id)`, partial index on `state <> 'finished'`) plus `transcript_path TEXT`; pattern `0003-e03-attention.sql`.
- `packages/core/src/store/subagents.ts` -- row type, `upsertSubagent`, `loadSubagents`; pattern `store/attention.ts`. `store/retention.ts` -- `subagentsMs` 30 d delete of rows whose session is `live = 0` and older than the cutoff.
- `packages/contract/src/v1/watchdog.ts` (new), `index.ts` (`v1Schemas`, exports), `snapshot.ts` (`subagents` required), `sessions.ts` (`subagentCounts` required), `events.ts` (`EventTypes.subagentUpdated`, `SubagentEventData {subagent}`) -- schemas `SubagentState`, `SubagentShape`, `SubagentEndReason`, `FlagReason`, `AskReason`, `SubagentEpisode`, `SubagentSummary`, `SubagentCounts` exactly as contract.yaml; tests in `packages/contract/test/watchdog.test.ts`.
- `packages/core/test/support/api.ts` (`createTestApi`, `hook()`) -- wire the watchdog domain.
- `packages/cli/src/doctor/{checks,fixture}.ts`, `packages/cli/src/commands/doctor.ts`, `packages/cli/test/doctor.test.ts` -- one new check `subagents.trace` in `TITLES`, optional fixture file `subagent-meta.json`, wired into fixture and live reports (+ `skipped` when core down); update exact id lists in tests. `hooks.fields` already checks new `requiredFields` generically.
- `packages/core/fixtures/claude-2.1.334/{hooks.json,subagent-meta.json}` -- new; built from `spikes/e04-probe/out/*/hooks.jsonl` key names (recorded on 2.1.334) and README row 4 `meta.json` keys, values placeholders/redacted like 2.1.333. Add 2.1.334 to supported versions if missing.
- `packages/cli/test/{settings-block,install}.test.ts` -- count-agnostic already; add an assertion that the block holds async `SubagentStart`/`SubagentStop`; check the foreign `{hooks:{SubagentStop: []}}` fixture test still reads right.
- `packages/web/src/state/roster.ts` (`load` ~l.246, `fold` ~l.303), `packages/web/src/components/SessionRow.tsx` (~l.143), `router.ts` `subagentPath` (~l.73), `styles.css` -- tree; tests colocated (`renderToStaticMarkup`, `FakeSocket`); update `session()` test builders for `subagentCounts`.
- `e2e/src/subagents.e2e.test.ts` (new) -- scaffold from `e2e/src/roster.e2e.test.ts` (`startDevCore`, `HubClient.pair`, `HarnessSession`, `until`).

## Tasks & Acceptance

**Execution:**
- [ ] `packages/hook-shim/events.json`, `packages/core/src/adapters/hook-ingress/meta.ts`, `ingress.ts`, `domain/signals.ts` + tests -- events and extractors (`agentCallOf`: `PreToolUse` with `tool_name` `Agent`|`Task` → `tool_input.run_in_background` boolean or null; `backgroundTasksOf`: `Stop`/`SubagentStop` → `[{id,status}]` of entries `type:"subagent"`, null when the field is absent; `isInterruptOf`: `PostToolUseFailure` → boolean) -- AD-70, contract `x-hook-additions`.
- [ ] `packages/core/src/domain/roster.ts` + test -- H16 no-op, H17 clears wait owned by that `agent_id`, `setSubagentCounter`; prove H8 unchanged with a subagent `PreToolUse` -- AD-61, req 3.
- [ ] `packages/contract/src/v1/*` + `schema/v1.json` + test -- contract additions -- AD-69.
- [ ] `packages/core/migrations/0008-e04-subagents.sql`, `src/store/subagents.ts`, `src/store/retention.ts` + tests -- storage.
- [ ] `packages/core/src/adapters/transcript/subagent-files.ts` + test -- `meta.json` read and trace stat with 2.1.334 fixtures (foreground, background, finished).
- [ ] `packages/core/src/domain/watchdog/` (`model.ts` pure linking/end rules over injected time; `domain.ts` `WatchdogDomain` with `boot()`, `observe(signal, changes)`, `tick()`, `reconcile()`, `summaries()`, `counts(sessionId)`, `metaKeys()`) + unit tests for every I/O matrix row, both arrival orders, two parallel Agent calls, ≤1 s event latency -- AD-61, AD-62, reqs 1–6.
- [ ] `packages/core/src/main.ts`, `roster-sink.ts`, `reconcile.ts`, `api/snapshot-route.ts`, `api/server.ts`, `api/census.ts`, `test/support/api.ts` -- wiring: own 10 s timer (`Timers`, `PROBE_INTERVAL_MS`) for `tick()`; reconcile step on start and wake; integration test through `createTestApi` (hooks in → snapshot + events out, session `subagentCounts`).
- [ ] `packages/cli/src/doctor/*`, `commands/doctor.ts`, `packages/core/fixtures/claude-2.1.334/*`, cli tests -- `subagents.trace` check and drift tests (`SubagentStart` without `agent_id` → `hooks.fields` fail; `meta.json` without `toolUseId` → `subagents.trace` fail); installer assertions -- req 7.
- [ ] `packages/web/src/state/roster.ts`, `components/SessionRow.tsx` (+ a `SubagentTree` component if cleaner), `styles.css` + tests -- chevron with count (`2 subagents`), expandable rows: agent type as text, `fg`/`bg`/`?`, activity (`running Bash 2 m`) or finished (greyed, end time), link via `subagentPath`; prune on `sessionRemoved`/`projectRemoved`.
- [ ] `e2e/src/subagents.e2e.test.ts` -- gated: a harness session in `sandbox/e2e/` (haiku, `--allowedTools Bash Agent`, one tiny prompt asking for one foreground general-purpose subagent that runs `echo hi`) → subagent in snapshot ≤5 s after `SubagentStart` with `shape foreground` and the session's Agent `tool_use_id`, then `finished`; kill and restart the dev core → still in snapshot as `finished`; grep `hub.db` and the core log for the prompt text → absent -- reqs 1, 4, 6, 8.

**Acceptance Criteria:**
- Given the story's Requirements 1–8, when the unit, integration and gated e2e suites run, then each requirement has at least one passing test naming it.
- Given `npm run contract:check`, when run after the change, then it exits 0 and the committed `schema/v1.json` matches.
- Given the installer tests against a temp `HOME`, when install then uninstall run, then the block holds async `SubagentStart`/`SubagentStop` groups and the original bytes are restored.

## Implementation Notes

## Plan Change Log

## Review Triage Log

### 2026-12-02 — Review pass
- verdicts: 8 findings — high 0, medium 5, low 3, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` `publishedCounts` not filled at boot, so a restored subagent ending sends no `session.updated` — boot now seeds `publishedCounts`; test added. APPLIED.
  - `[medium]` `[patch]` `SubagentStart` before its `PreToolUse Agent` not handled; the late call is claimed by a sibling — a late Agent call now links the latest unlinked recent subagent; test added. APPLIED.
  - `[medium]` `[patch]` e2e req 8 grep misses the first core's stderr and the log files — e2e now searches both cores' stderr and every core log file. APPLIED.
  - `[low]` `[patch]` e2e ≤5 s latency assertion skipped when the hook log line was not seen — now required. APPLIED.
  - `[medium]` `[defer]` in-memory maps never pruned (sessions leaving the window, retention-deleted rows) — growth is a few rows per subagent; fix needs a prune policy tied to roster removal and retention.
  - `[low]` `[patch]` finished subagent's activity differs before and after a restart — `finish()` now sets the same activity `boot()` gives. APPLIED.
  - `[low]` `[patch]` failed DB write never retried because `published` is updated — on write failure the summaries are not recorded as published, and the rows are re-queued for the next commit. APPLIED, test added.
  - `[medium]` `[patch]` repeated `SubagentStart` for a finished agent rebuilds the row and can steal a pending call — now a reopen keeping `startedAt` and link; test added. APPLIED.

## Design Notes

- **Placement.** `WatchdogDomain` observes after the roster via `RosterSink.watchdog?.observe(signal, changes)` inside `applyAndCommit`, so hooks (only admitted ones: `hookSeen` in changes), probe, poll and host signals all reach it and session-gone comes from `session` changes whose wire `live` is false or state `asleep`/`ended`. It writes its rows in one `inTransaction`, then publishes `subagent.updated` per changed summary and, when counts change, `session.updated` via `roster.wireIfInRoster` (attention precedent). No roster `prompt_id` stale guard for hooks with `agent_id`.
- **Linking.** Per session, a queue of pending main-agent `PreToolUse Agent|Task` `{toolUseId, runInBackground, atMono}`; `SubagentStart` takes the oldest unlinked within 2 s. `meta.json` confirms or corrects (`confirmed: true` in memory; on restart re-read). Only confirmed foreground + matching `toolUseId` ends by `parent_returned`.
- **`transcript_path` column.** Not in the arch-epic column list, added so a restart can locate `meta.json` (`<dirname(transcript_path)>/<session_id>/subagents/agent-<id>.meta.json`); it is a path (metadata), like the session store's own fields.
- **Neutral E04-later fields.** `episode: null`, `silentSince: null`, `longRunning: false`, `ask: {possible: false, reason: "not_silent"}`, `lastSignAt` = last hook time; `open_tool_*` columns written from the subagent's `PreToolUse`/`PostToolUse` so story 2 inherits them.
- **Snapshot scope.** `summaries()` returns subagents of sessions in `roster.rosterSessions(now)`; finished ones stay listed while their session is in the window.
- **Meta reads.** At `SubagentStart` (once; the file appears ≤2 s later, so usually the next tick), each tick for unconfirmed running subagents, and at reconcile for every running one (`finished: true` → `reconciled`). Ticks never end a subagent from `meta.json`.

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: success
- `npx biome check .` -- expected: no errors
- `npm run contract:check` -- expected: exit 0, no diff after commit
- `AGENT_HUB_TEST_PORT_OFFSETS=2500-2599 npm test` -- expected: all green
- `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism` -- expected: all green including `subagents.e2e.test.ts` (run once, at the end)

## Auto Run Result

- Status: built. All seven accepted review fixes applied; fix 4 also re-queues failed rows so they are written on the next commit.
- Unit tests added for fixes 1-5 in `packages/core/src/domain/watchdog/domain.test.ts`.
- Verified: build, typecheck, biome, contract:check (schema unchanged), `npm test` 124 files passed / 13 skipped, 1234 tests passed / 25 skipped; gated e2e 23 files, 55 tests passed.
- Deferred: unpruned in-memory maps in WatchdogDomain (see front matter).
