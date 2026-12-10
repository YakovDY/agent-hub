---
id: 10
type: story
title: "The hub measures freshness, waits and its own load"
parent: epic-session-roster
covers: [R10, R11, R12]
after: [5, 7]
refined: true
hitl: false
risk: low
---

# The hub measures freshness, waits and its own load

## Description

The core records how fast each change reaches clients, every wait for the user, and its own CPU and memory including the poll children, and the user reads them weekly in the sidebar's metrics view.

It delivers R10–R12 through `domain/metrics` and the weekly read. It fills the reconcile's wait step left by story 7 (close or censor open waits, record `core.reconcile`) and changes story 4's poller to run under `/usr/bin/time -p` so poll-child CPU is counted.

## Requirements

1. **Freshness per event type** (R10; AD-33)
   **Given** a connected, authenticated client
   **When** a change caused by a hook, a poll, the registry, a command or a reconcile is first written to its socket
   **Then** `leftAt − sourceAt` lands in the hourly histogram for `(eventType, source)` with the arch-epic's buckets, where `sourceAt` is the ingress receive time, the previous poll's start, the file event time, the request receipt or the reconcile start
   **And** a change with no connected client is not sampled, and histograms are written every 5 minutes and at shutdown.

2. **Waits** (R11 refined; AD-33)
   **Given** a session
   **When** it enters `waiting` with any `waitingFor` (`permission_prompt`, `question`, `input_needed`, …) and later leaves it
   **Then** one `session.wait` event opens with `detail` = `waitingFor` and `origin` = the start source, starting at the hook receive time or, for a poll-detected wait, the previous poll's start, and closes when the wait ends
   **And** the `idle` state after `Stop` or `idle_prompt` opens no wait.

3. **Waits across a core stop** (R11; AD-17)
   **Given** a wait open when the core stops
   **When** the next reconcile runs
   **Then** the wait stays open if the session is still waiting, otherwise it closes at the reconcile time with `censored = 1`; the reconcile also records `core.reconcile` with `detail` `start` or `wake` and its duration.

4. **Load samples** (R12; AD-33, OQ-E01-1)
   **Given** a running core
   **When** each minute passes
   **Then** a `load_samples` row holds the core's own CPU delta, the summed user+sys CPU of that minute's `claude agents --json` children as `/usr/bin/time -p` reports them, RSS, heap used, live sessions and the poll, hook-event and client counts.

5. **Weekly read** (R10, R11, R12; AD-33)
   **Given** a week of data (seeded in a test store)
   **When** a paired client calls `GET /api/v1/metrics/weekly?week=YYYY-Www` (default the current UTC week; a malformed week gets 400)
   **Then** it gets freshness rows (`count`, `p50Ms`, `p95Ms`, `maxMs`, `within2sPct`, `within5sPct`), waits (`count`, `medianMs` and `p90Ms` over uncensored episodes, `censored`, per `waitingFor`), hourly load (`cpuSelfPct`, `cpuPollPct`, RSS average and maximum, average live sessions) with its summary (`cpuSelfPctMaxHour`, `cpuTotalPctMaxHour`, `rssMaxBytes`), and the week's reconciles, valid against the contract.

6. **Metrics view** (R10–R12; AD-21)
   **Given** the sidebar
   **When** the user opens `/metrics`
   **Then** it shows the weekly read as plain tables, with every number as the core computed it.

7. **Load gate** (R12; Done when, OQ-E01-1)
   **Given** a fake `claudeBin` returning 10 rows and burning about 0.12 s CPU per call, and a hook replay of 10 sessions at one event every 2 s
   **When** `e2e/src/load.ts` runs for 10 minutes
   **Then** `cpuSelfPct + cpuPollPct` is at most 5% of one core and RSS at most 300 MB, and both CPU parts are reported.

8. **Verification**
   Unit tests cover histogram bucketing and percentiles, wait open/close/censor with an injected clock, and the weekly read on a seeded store; a harness run shows freshness rows for `hook:*` and `poll`, one wait episode and load samples; the load gate runs as criterion 7.

## Constraints

- Every OKR number comes only from `domain/metrics` and is read only through `GET /api/v1/metrics/weekly` (C13, AD-22, AD-33).
- No session content in logs or the store (C11, AD-18): metric rows hold ids, names, `waitingFor`, sources and durations only.
- Test fixtures come only from agent-hub's own sessions (C15); the load test uses a fake `claudeBin`.
- The web client holds no hub logic (INV-1): medians, percentiles and percentages come from the core.
- Never read or change tracked files in other folders under `~/Projects/`.
- `~/.claude/settings.json` is not touched; it changes only through `agent-hub install` run by the user.

## Boundaries

- Must not add: answer-origin metrics (E02, E03) or watchdog metrics (E04); they add `metric_events` names later.
- Must not change: what the poll and reconcile decide; this story only measures them.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md, section Requirements (R10, R11, R12), Constraints (C13, C17), Done when (load bound)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Data schema and migrations (`metric_events`, `freshness_hourly`, `load_samples`), Session state machine (Waits), Startup, reconcile and sleep detection (reconcile steps 6–7), Metrics (AD-33), Web client (E01 sidebar) (`/metrics`), Verification gates (load row), Open questions (OQ-E01-1), Invariants and decisions (AD-33)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml, `/api/v1/metrics/weekly`, schemas `WeeklyMetrics`, `FreshnessRow`
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections AD-4 (amended: poll-child CPU counts), AD-22, Operational envelope

## Notes

- The load gate is on the total (`cpuSelfPct + cpuPollPct`); see the epic's Notes on the stale arch-epic load row.
- Assumption: the narrowed wait scope (the `idle` state after a finished turn is not a wait) is the architect's call recorded on the epic's R11; the user has not confirmed it.
