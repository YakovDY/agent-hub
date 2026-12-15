---
title: 'FB-49 P3b — Watchdog split: generic domain/watchdog vs Claude signs of life'
type: refactor
ticket: ''
created: '2026-12-15'
status: built
baseline_revision: '510a96d620a7dd049259fbeb998c8da899bb248f'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The subagent watchdog (E04, AD-61…AD-70) lives whole in `packages/core/src/providers/claude/watchdog/domain.ts` (1728 lines), mixing the generic silence clock / ask / flag / log with Claude's signs of life (hooks, `meta.json`, trace growth, tool CPU). FB-49 AD-108 needs the generic half in the core so any provider plugin (and later Claude through the gateway, P4/P6) feeds it subagent upserts and signs.

**Approach:** Pure move-refactor. New generic `packages/core/src/domain/watchdog/` (class `SubagentWatchdog`: subagent store, silence clock incl. pausing, states, `longRunning`, episodes, flag, status ask + daily cap, false-alarm mark, `watchdog_events` log, commit/publish, prune, boot, tick timer). The Claude half (`ClaudeSubagentSigns`) keeps hook interpretation, linking, `meta.json`, trace stat and CPU attribution, and drives the generic half through an in-process port whose methods are named and shaped after v2 `subagent.upsert` / `subagent.sign` / op `session.message {origin: "watchdog"}`. `WatchdogDomain` stays in `providers/claude/watchdog/domain.ts` as a thin facade composing both halves with today's exact constructor options and public methods, so `main.ts`, `sink.ts`, `index.ts`, test support and every E04 test stay unchanged.

## Boundaries & Constraints

**Always:** Move method bodies verbatim (only `this.x` → port call changes); same order of side effects inside each entry point (`observe`, `tick`, `cpuSample`, `reconcile`, `boot`, `askStatus`, `markFalseAlarm`, bus `attention.*` handler): same log rows, ids order, events, one evaluate + one commit per entry point as today. Nothing under `packages/core/src/domain/` imports `providers/`, `@anthropic-ai/*` or `@agent-hub/contract/host` (`domain/boundary.test.ts`). Generic code takes no `Signal`, `HookSignal`, `Change`, `PsRow`, `SubagentFiles`, `AGENT_TOOL_NAMES`. English comments in the existing style; the generic file's header names AD-108 and the v2 shapes each port method mirrors.

**Never:** Edit any `*.test.ts` under `packages/core/src/providers/claude/watchdog/` or `packages/core/test/` (verbatim; they must pass unmodified), `packages/core/test/support/*`, `main.ts`, `providers/claude/sink.ts`, `providers/claude/index.ts`, migrations, the store modules, the contract. No behaviour change, no new config keys, no route through the provider runtime/gateway (P2/P4/P6), no v2 envelope use (P4), no store move of `transcript_path` (P4).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| E04 suites | existing unit + api tests | pass unmodified | — |
| Generic alone | `SubagentWatchdog` with no Claude half: `track` → no sign for `silentMs` → `tick` | `silent`, then `flagged_stuck` (`no_output`); `sign` → `running`, episode `recovered` | — |
| Pause | port `waitForUser(open)` true, clock past `flagMs` | stays `running` (activity `waiting`); false → clock restarts from the end of the wait | — |
| Ask via port | silent background subagent, idle live parent, `message` resolves `{ok, delivery}` | text from `askText`, origin `watchdog`; `status_asked`, `ask_sent` row | `message` throws → 502 `channel_failed`, no state change |
| Boundary | `domain/watchdog/*` | boundary test green | — |

</intent-contract>

## Code Map

- `packages/core/src/providers/claude/watchdog/domain.ts` -- today's whole class. Generic: `onBusEvent`, `endWait` (minus CPU `readyWall`), `boot`, `start/stop/schedule`, `counts`, `summaries`, `republish`, `claimMetric`, `waits`, `evaluate*`, `silence`, `openEpisode`, `flag`, `sign`, `restartClock`, `endEpisode`, `closeMetric`, `longRunning`, `markAskDirty`, `decide`, `askOf`, `askStatus`, `markFalseAlarm`, `autoAsk`, `skipAsk`, `dispatchAsk`, `applyAsk`, `commitOne`, `newId`, `logRow`, `finish` (minus `closeRecords`), `syncOpenTool`, `setActivity`, `commit`, `summary`, `get/of/add/forget`, `prune` (generic session maps only), `episodeOf`, `refuse`, `skipReasonOf`, `errorName/Code`, consts `WATCHDOG_TICK_MS`, `LOG_QUEUE_MAX`, `PRUNE_EVERY_MS`, `subagentKey`. Claude: `observe`'s change loop, `onHook`, `trackStart`, `agentHook`, `mainHook`, `traceSign`, `cpuSample` attribution, `recordOf/recordTool/closeRecords`, `readMeta`, `noteKeys`, `metaKeys`, reconcile loop, maps `pending`, `openAgentCalls`, `turnEnded`, `tools`, `cpu`, `keySets`, `waitingPermission`, consts `PENDING_MAX`, `MAIN_ACTIVITY`, `AGENT_TYPE_MAX`, `TOOL_RECORDS_MAX`, `CLOSED_TOOLS_MAX`, `META_KEY_SETS_MAX`.
- `Tracked` fields: generic keeps `row`, `openTools`, `activity`, `lastSignMono`, `episode`, `metricId`, `permissionOpen`, `seenWait`, `paused`, `cpuActive`, `longLogged`, `askInFlight`, `afterReconcile`; Claude keeps `confirmed`, `metaWarned`, `traceSize`, `closedTools` in its own `WeakMap<Tracked, …>` (created lazily with today's defaults; a reopen never resets them, as today).
- `packages/core/src/providers/claude/watchdog/model.ts` -- generic rules move to `domain/watchdog/model.ts`: `WatchdogConfig`, `DEFAULT_WATCHDOG_CONFIG`, `silenceTarget`, `flagReasonOf`, `countsOf`, `AskSteer`, `AskInput`, `AskDecision`, `askDecision`, `askText`. Linking rules stay (`LINK_WINDOW_MS`, `PendingCall`, `shapeOfCall`, `claimPending`, `LinkState`, `confirmLink`, `EndCandidate`, `endsOnParentReturn`, `returnReason`, `omittedByStop`, `reopensOnHook`) and the file re-exports the moved names (`ask.test.ts` imports `askDecision`, `askText`, `AskInput` from `./model.ts`).
- `packages/core/src/providers/claude/watchdog/log-entry.ts` -- generic; `git mv` to `domain/watchdog/log-entry.ts`; importer `packages/core/src/api/watchdog-routes.ts`.
- `packages/core/src/providers/claude/watchdog/cpu.ts` -- Claude, unchanged.
- `packages/core/src/api/server.ts:20,97` -- `watchdog: WatchdogDomain`; retype to the generic `WatchdogApi` interface (one import line; P3a edits the neighbouring attention import).
- `packages/core/src/domain/boundary.test.ts` -- walks every non-test file under `domain/`: covers the new folder unchanged.
- `e2e/src/select-map.ts:114` -- watchdog rule; add `${CORE}domain/watchdog/`.
- Importers kept working by the facade: `main.ts:88,405-443,843,852,1098` (`WatchdogDomain`, `subagentKey`), `test/support/api.ts`, `test/support/ask-harness.ts` (`AskOutcome`, `WatchdogConfig` from `providers/claude/watchdog/domain.ts`), `api/watchdog-commands.ts`, `api/snapshot-route.ts`, `api/project-commands.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/src/domain/watchdog/model.ts` -- move the generic pure rules (bodies verbatim) -- generic thresholds and AD-66 rule.
- [x] `packages/core/src/domain/watchdog/log-entry.ts` -- `git mv` from Claude; update `api/watchdog-routes.ts` import -- generic mapper.
- [x] `packages/core/src/domain/watchdog/watchdog.ts` -- `SubagentWatchdog` + exported types `Tracked` (readonly handle type for the provider half), `WatchdogBatch`, `SubagentPort`, `WatchdogApi`, `AskOutcome`, `MarkOutcome`, `WatchdogCoreOptions`, `subagentKey`, `WATCHDOG_TICK_MS` -- the generic half (see Design Notes).
- [x] `packages/core/src/providers/claude/watchdog/signs.ts` -- `ClaudeSubagentSigns`: the Claude half, driving the port -- signs of life.
- [x] `packages/core/src/providers/claude/watchdog/domain.ts` -- reduce to the facade `WatchdogDomain` (same `WatchdogOptions`, same public methods) + re-exports `AskOutcome`, `MarkOutcome`, `WatchdogConfig`, `DEFAULT_WATCHDOG_CONFIG`, `subagentKey`, `WATCHDOG_TICK_MS` -- callers and tests unchanged.
- [x] `packages/core/src/providers/claude/watchdog/model.ts` -- keep linking rules, re-export moved names -- `ask.test.ts` verbatim.
- [x] `packages/core/src/api/server.ts` -- type `watchdog` as `WatchdogApi` from `domain/watchdog/watchdog.ts` -- API talks to the generic half.
- [x] `packages/core/src/domain/watchdog/watchdog.test.ts` -- new, small: the matrix rows "Generic alone", "Pause", "Ask via port" against a sandbox db + fake clock (reuse `test/support/sandbox.ts`, `domain/clock.ts` fakes as the E04 tests do) with no Claude import -- proves a second provider can drive it.
- [x] `e2e/src/select-map.ts` (+ its test if it pins rule regexes) -- watchdog rule also matches `packages/core/src/domain/watchdog/` -- E04 gate selected by the new path.
- [x] `docs/decisions.md` -- new top entry "FB-49 P3b: watchdog split" (port surface, what deviates from the v2 shapes and why, facade kept until P4) -- AGENTS.md rule.

**Acceptance Criteria:**
- Given the branch, when `npm test` runs, then every pre-existing watchdog test (`providers/claude/watchdog/*.test.ts`, `test/api/watchdog-*.test.ts`) passes with `git diff 510a96d -- '*.test.ts'` showing no change to them, and `domain/boundary.test.ts` and the new `domain/watchdog/watchdog.test.ts` pass.
- Given the branch, when `npm run e2e:changed` runs, then the plan selects the E04 group and the `watchdog`/`subagents` vitest e2e files, and they pass.
- Given the branch, when `npm run build`, `npm run typecheck`, `npx biome check .` and `npm run contract:check` run, then all exit 0.

## Design Notes

Port (`SubagentPort`, implemented by `SubagentWatchdog`, used only by a provider's signs half). Every mutation takes the current `WatchdogBatch {wall, mono, dirty: Set<Tracked>, sessions: Set<string>}`; the entry point opens it with `begin(wall, mono)` and closes with `end(batch, {evaluate})` (= today's `evaluate(dirty)` + `commit`; `reconcile` passes `evaluate: false`). Mapping (v2 name → port method → today's code):

- `subagent.upsert` new → `track(batch, {sessionId, agentId, projectId, agentType, shape, parentToolUseId, transcriptPath, at})` (row build, `add`, `subagent_tracked`, `tracked` row). `transcriptPath` is an opaque provider column until P4 moves it to plugin storage.
- `subagent.upsert` state running on a finished one → `reopen(batch, t, at, {activity})` (trackStart sets activity, agentHook does not).
- `subagent.upsert` shape/parent → `link(batch, t, {shape, parentToolUseId})`; finished/endReason → `finish(batch, t, reason, at, force?)`; `openTool` → `openTool(batch, t, id, name, since)` / `closeTool(batch, t, id)` + `syncOpenTool`; waiting for the user → `waitForUser(batch, t, open, tool?)` / `endWait(batch, t, at)`; `setActivity` exposed for the agentHook tail.
- `subagent.sign {event|output}` → `sign(batch, t, kind, at)`; `{cpu, toolBusy}` → `cpu(batch, t, busy, at)` (sign when busy; `cpuActive = busy`).
- `session.ended` for subagents → `endSession(batch, sessionId)`; reconcile clock restart → `restartClock(batch, t)`; parent change → `askChanged(batch, sessionId)` (`markAskDirty`); `ambiguous_cpu` → `log(t, kind, at, fields)`; `republish(sessionId)`.
- Reads: `get`, `of(sessionId)`, `running()`, `bySession()`.
- Options the generic half calls back: `parent(sessionId) → {turnEnded, openAgentCall}` (ask inputs; ~ v2 `turn.*` facts), `message({sessionId, text, origin: "watchdog"}) → AskOutcome` (~ op `session.message`; the facade adapts today's `send(sessionId, text)`), `onTick(batch)` (Claude meta reads + trace stat, called inside `tick()` after prune and before evaluating all running), `onWaitEnded(t, at)` (CPU `readyWall`), `onFinished(t, at)` (`closeRecords`), `onSessionDropped(sessionId)` (prune/endSession clear Claude maps), `openAgentWaits`.
- Boot: generic loads rows/episodes and keeps the `waitingOnPermission` boot pause (reads only roster fields); the Claude half then seeds CPU tool records for rows with an open tool in load order. `prune` gathers session ids from generic maps plus `extraSessionIds()` from the Claude half.

Keep one class per half; do not invent more layers. Where a moved body called both halves (e.g. `finish` → `closeRecords`), call the callback at the same point so order is identical.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check` -- expected: exit 0
- `npm test` -- expected: all pass (flaky alone-pass: `packages/web/src/api/events.test.ts`, session-host "a stale socket file is replaced")
- `git diff 510a96d --stat -- '*.test.ts'` -- expected: only `domain/watchdog/watchdog.test.ts` (new) and possibly `e2e/src/select-map.test.ts`
- `npm run e2e:changed` (under the e2e lock in `.claude/worktrees/e2e-lock.md`) -- expected: E04 + `watchdog`, `subagents` pass

## Implementation Notes

## Plan Change Log

## Review Triage Log

### 2026-12-15 — Review pass
- verdicts: 4 findings — high 0, medium 2, low 2, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` Port mutations (`sign`, `cpu`, `reopen`, `finish`, `waitForUser`, `endWait`, `setActivity`, `restartClock`) did not mark the row in `batch.dirty`, so a second provider driving `SubagentPort` alone got no store write or `subagent.updated` until the next tick — fixed: every state-changing port call adds the row and its session to the batch (Claude half already added them, so no behaviour change for Claude).
  - `[medium]` `[patch]` (same root cause) `watchdog.test.ts` hid it by adding rows to `dirty` by hand and asserting only in-memory `summaries()` — fixed: manual adds removed, the store row / published event asserted.
  - `[low]` `[reject]` `Tracked` is exported writable rather than as a read-only handle — the Claude half only reads it; a separate read-only view type would add surface for no user-visible harm before P4 replaces the in-process port with the envelope.
  - `[low]` `[reject]` New test uses a hand-made clock and a cast roster stub rather than the `domain/clock.ts` fakes — the fakes it builds are equivalent for these synchronous checks; no defect.

## Auto Run Result

Status: built

- Summary: watchdog split per AD-108 into generic `domain/watchdog` (`SubagentWatchdog`, `model.ts`, `log-entry.ts`) and Claude `providers/claude/watchdog/signs.ts`, joined by `SubagentPort`; `WatchdogDomain` facade keeps today's API.
- Review: 1 root cause patched (2 medium rows: port calls now mark the batch), 2 low rejected (writable `Tracked`, hand-made test fakes). Follow-up review: false (no high patched).
- Verification: build, typecheck, biome, contract:check exit 0; `npm test` 3067 pass (the 3–4 cli/hook-shim failures are umask 077 file-mode assertions, pass under umask 022); after the patch the watchdog/domain suites (290 tests) pass; existing tests unchanged.
- Residual risk: `npm run e2e:changed` (selects the full set because `api/server.ts` and `e2e/src/select-map.ts` count as shared) is not yet run on this branch.
