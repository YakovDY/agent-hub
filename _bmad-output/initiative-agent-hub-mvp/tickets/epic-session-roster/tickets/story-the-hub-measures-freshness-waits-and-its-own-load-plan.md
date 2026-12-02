---
title: 'The hub measures freshness, waits and its own load'
type: feature
ticket: '10'
created: '2026-12-01'
status: built
baseline_revision: '7b6095f43053ddd8a44e917a503e1ff572584cb5'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/tickets/story-the-hub-measures-freshness-waits-and-its-own-load.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml'
warnings: [oversized]
deferred:
  - summary: >-
      Spawned-core tests can call the admin socket before it listens. The core binds the API first, so `/api/meta` answers before `admin.sock` exists, and the suite fails now and then with connect ENOENT.
    evidence: |-
      Seen once in 5 full-suite runs during story 1.10 verification: test/recovery-e2e.test.ts "criteria 1–3" failed with `connect ENOENT …/admin.sock` right after waitForMeta. main.ts binds the API (api.listen) before listenAdmin; the order and the tests predate this story. Found during verification, not by a review lens. A fix waits for the socket in test/support (or for an admin ping) before the first adminRequest.
    location: >-
      packages/core/test/support/core-process.ts (adminRequest, waitForMeta); packages/core/src/main.ts boot order
    severity: low
---

<intent-contract>

## Intent

**Problem:** The core records no OKR numbers: no freshness per event type (R10), no wait episodes (R11), no load samples (R12), the reconcile's waits step is a no-op, the poller does not count its children's CPU, and there is no weekly read or `/metrics` view. The 10-session load bound (≤5% of one core including poll children, RSS ≤300 MB) is unproven.

**Approach:** Add `domain/metrics` (freshness histograms fed by the event bus at first socket write, wait episodes fed by the roster sink, a per-minute load sampler, `core.reconcile` records, the weekly read), run the poller under `/usr/bin/time -p`, expose `GET /api/v1/metrics/weekly` with additive contract schemas, add the `/metrics` web view, and prove it with unit tests, an API test, a gated real-`claude` harness check and the `e2e/src/load.ts` 10-minute gate.

## Boundaries & Constraints

**Always:**
- The story file's 8 requirements are the acceptance bar; the arch-epic's Metrics (AD-33), Data schema (`metric_events`, `freshness_hourly`, `load_samples`, already in `0001-init.sql`: no migration), reconcile steps 6–7 and contract.yaml `WeeklyMetrics`/`FreshnessRow` are binding.
- Metric rows hold ids, event types, sources, `waitingFor`, `start|wake`, times and counts only; nothing from hook payloads, poll output or `/usr/bin/time` stderr beyond the parsed `user`/`sys` numbers is logged or stored.
- Every percentile, median and percentage is computed in the core; the web view renders the numbers as received (INV-1).
- Contract change is additive only (new `FreshnessRow`, `WeeklyMetrics` in `packages/contract/src/v1/metrics.ts`, listed in `v1Schemas`); `contract:check` passes and regenerates `schema/v1.json`.
- Tests and manual runs: temp `AGENT_HUB_HOME`, port 0 or offsets from `AGENT_HUB_TEST_PORT_OFFSETS=1000-1099` / `AGENT_HUB_PORT_OFFSET` in 1000–1099 (story 2.1 runs in parallel), never 47800/47801, `~/.agent-hub` or `~/.claude/settings.json`. Gated real-`claude` files run with `--no-file-parallelism`, cwd under `<repo>/sandbox/e2e/`.
- No new runtime dependencies.

**Never:**
- Change what the poll, hooks or reconcile decide (transition rows, cadence, budget); only measure them.
- Answer-origin metrics (E02/E03), watchdog metrics (E04); doctor, `e2e/src/run.ts` or the manual checklist (1.11).
- A new config key or a schema migration.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Freshness live | event published with an origin, ≥1 authenticated socket subscribed | one sample `(eventType, source)`, `leftAt − sourceAt` in the bucket for `hour(leftAt)` | negative delay counts as 0 |
| No client | no socket subscribed at publish (or at release) | not sampled; later replays never sampled | — |
| Held (reconcile) | events published while the bus is held | sampled once at `release`, `leftAt` = release time, only if a socket is subscribed | — |
| Unsourced | probe, sweep, historyHealth, `device.paired` | not sampled | — |
| Buckets | 100 / 101 / 10000 / 10001 ms | `b100` / `b250` / `b10000` / `b_over` | — |
| Flush | every 5 min, on shutdown, before a weekly read | rows upserted additively (`count`,`sum_ms`,buckets add; `max_ms` max) | logged by code, memory kept for retry |
| Wait open | session enters `waiting` (hook H7/H10/H11, poll P1/P3/P6) with no open wait | `session.wait` row: `detail` = `waitingFor`, `origin` = source, `started_at` = source time | — |
| Wait detail change | `waitingFor` changes while still waiting | same episode, detail unchanged | — |
| Wait close | state leaves `waiting` (H6/H9/H14/H15, P6, X1, X2) | `ended_at` = max(start, source time), `censored=0` | — |
| Idle not a wait | `Stop`, `idle_prompt`, poll idle | no row | — |
| Reconcile | open wait, reconcile poll/registry/probe change | not closed by the change; closeWaits: still waiting → open, else `ended_at` = reconcile time, `censored=1` | — |
| Core restart | open rows in `metric_events` | loaded at boot, handled by `reconcile(start)` | — |
| Project removed | open waits of its sessions | closed `censored=1` at removal | — |
| Poll CPU | child under `/usr/bin/time -p` | `user+sys` → `cpuMs`; added to the minute's `cpu_poll_ms` | unparsable → null, poll still counts |
| Poll timeout | child hangs | whole process group killed (time + claude) | reason `timeout` |
| Missing bin | `/usr/bin/time` exits 127 / 126 | reason `spawn`, code `ENOENT` / `EACCES` | — |
| Weekly bad week | `2026-W1`, `2026-W00`, `2025-W53`, `abc` | 400 `bad_request` | envelope |
| Weekly no token | no bearer | 401 `unauthenticated` | — |
| Weekly empty | no data | empty arrays, `medianMs`/`p90Ms` null, summary zeros | — |

</intent-contract>

## Code Map

Baseline `7b6095f` (stories 1.1–1.9). Earlier plans' seams still hold: `applyAndCommit` (sink), `Roster.apply → Change[]`, `EventBus` hold/release, `Reconciler` steps, `createTestApi`, spawned core `test/support/core-process.ts`, e2e `startDevCore`/`HubClient`/`HarnessSession`.

- `packages/core/src/main.ts` -- boot: create `Metrics` after the store (loads open waits) and before the bus (`new EventBus({epoch, onSample})`); sink gets `metrics`; `onHook` (258) → `metrics.hookEvent()` when `hookSeen`; poller `run` and `onRun` → `metrics.pollRun`; `Reconciler` gets `closeWaits`, `onBegin`, `onFinish`; API context gets `metrics`; schedulers: 5-min flush timer and `metrics.startSampler({liveSessions, wsClients: auth.sockets.count})`; `shutdown` stops the sampler and flushes before `last_clean_shutdown_at`. Comment at 426 ("the sampler in a later story") is the slot.
- `packages/core/src/domain/roster-sink.ts` -- `applyAndCommit`: wrap the publish loop in `bus.withOrigin(metrics.originOf(signal), …)` and call `metrics.observe(signal, changes)` after the write-through; `RosterSink.metrics?` optional (tests without it unchanged).
- `packages/core/src/domain/roster.ts` -- add `liveCount()`; `entry(sid)?.record.state` for closeWaits. No transition change.
- `packages/core/src/domain/signals.ts` -- `PollSignal`/`PollFailedSignal` gain `previousStartedAt: Stamp | null`.
- `packages/core/src/events/bus.ts` -- `withOrigin`, origin per buffered entry, `onSample` option (see Design Notes).
- `packages/core/src/api/commands.ts` -- `registerCommand`: run `outcome.afterCommit` inside `bus.withOrigin({source:"command", sourceAt: now})`.
- `packages/core/src/api/project-commands.ts` -- `projects.remove` afterCommit: `ctx.metrics.censorProjectWaits(projectId, now)`.
- `packages/core/src/api/server.ts` -- `ApiContext.metrics`; register the new route.
- `packages/core/src/reconcile.ts` -- `closeWaits?` exists (step "waits"); add `onBegin?(trigger, at)` after `bus.hold()` and `onFinish?(trigger, startedAt, endedAt)` in `finally` before `bus.release`, each wrapped so a throw is logged like a step.
- `packages/core/src/adapters/agents-poller/poller.ts` -- `runAgentsJson` → `/usr/bin/time -p <claudeBin> agents --json`, `detached: true`, kill with `process.kill(-pid, "SIGKILL")`; `RunResult` gains `cpuMs: number | null` on both branches; `AgentsPoller` tracks `lastStart: Stamp` for `previousStartedAt` and calls `options.onRun?.(cpuMs)` after every awaited result (tick and `pollNow`). `poller.test.ts:21-75` (real fake-bin tests: missing bin expects `spawn`) must keep passing via the 127/126 mapping.
- `packages/core/src/store/retention.ts` -- metric tables already pruned; no change.
- `packages/core/test/support/api.ts` -- `createTestApi`: build a `Metrics` on the test db and pass it.
- `packages/contract/src/v1/{metrics.ts,index.ts}` -- new schemas, exports, `v1Schemas`.
- `packages/web/src/{App.tsx,pages/HomePage.tsx,api/history.ts}` -- route `/metrics` in `App`; a "Metrics" link beside "Settings" in HomePage (line ~33); `api/history.ts` is the model for `api/metrics.ts`; `pages/HistoryPage.tsx` the model for page loading and `absoluteTime`.
- `e2e/src/support/{dev-core.ts,hub-client.ts,paths.ts}`, `e2e/src/harness.ts`, `e2e/src/hooks.e2e.test.ts` -- dev core (`env` override, `offset`), pairing, `client.http("GET", …)`, `client.events()`, `HarnessSession.start({onPermission})`, `e2eDir(name)`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/metrics.ts`, `index.ts` -- `FreshnessRow`, `WeeklyMetrics` exactly per contract.yaml (`medianMs`/`p90Ms` nullable, `trigger` enum `start|wake`, `Time` for times); export; add to `v1Schemas`; run `contract:check` to regenerate `schema/v1.json` -- criterion 5.
- [x] `packages/core/src/domain/metrics/freshness.ts` -- `BUCKETS_MS = [100,250,500,1000,2000,3000,5000,10000]`, `bucketOf(ms)`, `FreshnessHistograms` (in-memory per `(hourStart, eventType, source)`; `record`, `flush(db)` upsert-add) -- criterion 1.
- [x] `packages/core/src/domain/metrics/waits.ts` -- `WaitTracker` (open map `sessionId → {id, projectId}` loaded from `metric_events`; `observe(record, source, at, {deferClose})`, `closeAtReconcile(isWaiting, at)`, `censorProject(projectId, at)`) -- criteria 2, 3.
- [x] `packages/core/src/domain/metrics/load.ts` -- `LoadSampler` (60 s `setInterval` unref; cpuUsage baseline at `start`; counters `pollRun(cpuMs)`, `hookEvent()` reset per sample; injected `cpuUsage`, `memoryUsage`, `now`, `liveSessions`, `wsClients`; `INSERT OR REPLACE`) -- criterion 4.
- [x] `packages/core/src/domain/metrics/weekly.ts` -- `parseIsoWeek`, `currentIsoWeek(now)`, `readWeekly(db, week)` per Design Notes -- criterion 5.
- [x] `packages/core/src/domain/metrics/index.ts` -- `Metrics` facade: `originOf(signal)`, `observe(signal, changes)`, `sampleFreshness`, `flush`, `beginReconcile`/`finishReconcile` (writes `core.reconcile`), `closeWaits(trigger, at, isWaiting)`, `censorProjectWaits`, `pollRun`, `hookEvent`, `startSampler`/`stopSampler`, `weekly(week|undefined, now)` (flushes first; `"bad_week"` on a malformed week). Store errors are logged by code and never thrown into the sink, bus or reconcile -- criteria 1–5.
- [x] `packages/core/src/events/bus.ts`, `domain/roster-sink.ts`, `domain/signals.ts`, `domain/roster.ts`, `reconcile.ts`, `api/commands.ts`, `api/project-commands.ts`, `main.ts` -- wiring per Code Map -- criteria 1–4.
- [x] `packages/core/src/adapters/agents-poller/poller.ts` -- `/usr/bin/time -p`, process-group kill, `parseTimeOutput(stderr)` (last `user`/`sys` lines → ms, else null), 127/126 mapping, `previousStartedAt`, `onRun` -- criterion 4.
- [x] `packages/core/src/api/metrics-route.ts` -- `GET /api/v1/metrics/weekly` with `requireToken`; `week` absent → current UTC week; malformed → 400 `bad_request`; other query keys ignored -- criterion 5.
- [x] Core tests: `domain/metrics/{freshness,waits,load,weekly}.test.ts` (bucket edges; percentile from buckets incl. `b_over` → `maxMs`; wait open/close/detail/idle/reconcile defer+censor/still-waiting/restart reload/project censor with an injected clock; sampler row values and counter reset; seeded-store weekly numbers incl. empty week and ISO week edges `2026-W53` valid, `2025-W53` invalid, `2026-W01` from `2025-12-29`); `events/bus.test.ts` (live/held/no-listener/untagged sampling); `roster-sink.test.ts` (origins: hook receive time, poll previous start, reconcile override, wait integration); `reconcile.test.ts` (onBegin/onFinish order, closeWaits stamp); `poller.test.ts` (fake bin burning CPU → `cpuMs` > 0, timeout kills the group: a grandchild pid is gone, missing bin → `spawn`, `previousStartedAt`, `onRun` per run); `test/api/metrics.test.ts` (200 valid against `WeeklyMetrics`, 400 cases, 401, default week; a command with a socket connected yields a `command` freshness row) -- criterion 8.
- [x] `packages/web/src/api/metrics.ts`, `pages/MetricsPage.tsx`, `App.tsx`, `pages/HomePage.tsx` (+ `api/metrics.test.ts`, `pages/MetricsPage.test.tsx`) -- `fetchWeeklyMetrics(token, week?)` parsed with the contract; page: week text field (default: the core's), tables Freshness, Waits (overall + per `waitingFor`), Load hourly + summary, Reconciles; numbers rendered verbatim (bytes may be shown as MB with the raw value in `title`); errors by code -- criterion 6.
- [x] `e2e/src/metrics.e2e.test.ts` (gated `AGENT_HUB_E2E=1`, folder `sandbox/e2e/metrics-a`) -- dev core, paired client with an open event stream, one harness turn whose Bash call asks permission (allowed after 2 s); after ≥ 65 s from `upAt`, the weekly read has a row with `source` starting `hook:`, a row with `source` `poll`, `waits.count ≥ 1` (with `permission_prompt` in `byWaitingFor`), ≥ 1 hourly load row, and a `start` reconcile -- criterion 8.
- [x] `e2e/src/load.ts` (+ root `package.json` script `"load"`) -- per Design Notes; prints a JSON summary with both CPU parts and RSS; exit 1 when `cpuTotalPctMaxHour > 5` or `rssMaxBytes > 300 MB` or no load row; duration from `AGENT_HUB_LOAD_MS` (default 600 000) -- criterion 7.
- [x] `docs/decisions.md` -- entry "Metrics: build-time calls (E01 story 10)" with the Design Notes decisions.

**Acceptance Criteria:**
- Given the repo, when `npm run build`, `npm run typecheck`, `AGENT_HUB_TEST_PORT_OFFSETS=1000-1099 npm test`, `npm run contract:check` and `npx biome check packages e2e scripts docs` run, then all pass and the only `schema/v1.json` change is the added `FreshnessRow` and `WeeklyMetrics`.
- Given `AGENT_HUB_E2E=1`, when `npx vitest run --no-file-parallelism e2e/src/metrics.e2e.test.ts` runs, then the weekly read shows `hook:*` and `poll` freshness rows, one wait episode and load samples, and no `metric_events`/`freshness_hourly`/`load_samples` value or log line contains the harness prompt text.
- Given the fake `claudeBin` (10 rows, ~0.12 s CPU per call) and 10 sessions × 1 hook / 2 s, when `AGENT_HUB_PORT_OFFSET`-ranged `npm run load` runs 10 minutes, then it exits 0 with `cpuSelfPct + cpuPollPct ≤ 5` in every hour row and RSS ≤ 300 MB, both CPU parts printed.

## Implementation Notes

- `runAgentsJson` uses `spawn` instead of `execFile`: `execFile` does not pass `detached` to the child, so it could not lead its own process group. stdout keeps the 16 MiB cap (`output_too_large`, group killed); stderr keeps only a 64 KiB tail for `parseTimeOutput`.
- The bus keeps held samples in their own list (`{type, origin}` per sourced event published while held) instead of on the ring-buffer entries; behaviour is as in Design Notes.
- `Reconciler` passes `onBegin(trigger, startedAt)` and `onFinish(trigger, startedAt, endedAt)` as `Stamp`s; `core.reconcile` gets `started_at` = start wall and its duration from the monotonic clock.
- `PollSignal`/`PollFailedSignal.previousStartedAt` is required in the type; core tests are not type-checked (`tsconfig` excludes them), and existing test fixtures without it behave as `null`.
- Contract adds `WaitsByWaitingFor`, `LoadHour`, `ReconcileTiming` and `ISO_WEEK_PATTERN` as exports, but only `FreshnessRow` and `WeeklyMetrics` are in `v1Schemas`, so `schema/v1.json` gains only those two.

## Plan Change Log

## Review Triage Log

### 2026-12-02 — Review pass
- verdicts: 3 findings — high 0, medium 1, low 2, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` A hook that arrives after the hook port binds but before `reconcile(start)` can close a wait loaded from the previous run, uncensored, with `ended_at` = the hook time. Its real end fell inside the downtime, which breaks requirement 3. Confirmed in `main.ts`: the ingress applies hooks before `reconciler.run("start")`, and `observe` defers only `reconcile`-sourced closes. Fixed: `WaitTracker` marks loaded episodes as from the previous run and censors any close of one until the first `closeAtReconcile` has run; new test in `waits.test.ts`.
  - `[low]` `[patch]` Registry freshness counted from the scan's emit time (`signal.at`, after the 100 ms debounce and the scan), not the file event time that requirement 1 names. Confirmed in `registry.ts` `signalOf`/`onFsEvent`. Fixed: `onFsEvent` keeps the first event's stamp while a scan is pending; the signal carries it as optional `eventAt`, and `originOf` uses `eventAt ?? at`. Registry and metrics tests extended.
  - `[low]` `[patch]` `e2e/src/load.ts` read `load_samples` straight from `hub.db` and computed `cpuPollPctMaxHour` itself, against the constraint that OKR numbers come only from the weekly read. Confirmed (`storeTotals`, `Math.max` over the hourly rows). Fixed by deletion: the summary prints only the weekly read's `summary` and `hourly` rows (both CPU parts); typechecked.

## Design Notes

- **Bus origin (decision).** `EventOrigin = {source: string; sourceAt: number}`. `withOrigin(origin | null, fn)` sets the current origin for the synchronous `fn` and restores the previous one. `publish` stores the origin in the buffered entry. Not held: after calling listeners, if the origin is set and `listeners.size > 0`, call `onSample({eventType, source, leftAt: now(), sourceAt})` — the listeners are the authenticated sockets, which write synchronously, so this is the first socket write. Held: keep `{type, origin}` in a held list; `release` samples them with `leftAt = now()` when any control listener exists (the `resync` is how held changes leave), then clears it. Replays are never sampled.
- **Origins (`Metrics.originOf`).** hook → `hook:<Event>`, `signal.at.wall`; poll/pollFailed → `poll`, `previousStartedAt?.wall ?? startedAt.wall`; registry → `registry`, `at.wall`; while `beginReconcile`…`finishReconcile` is open, poll, pollFailed, registry and probe → `reconcile`, reconcile start. probe/sweep/historyHealth otherwise → null (unsampled). Waits use the same source and time; probe outside a reconcile uses `probe` and `at.wall` (it only ever closes).
- **Waits.** `observe` looks only at `change.kind === "session"` records: `state === "waiting"` and none open → insert open row; `state !== "waiting"` and one open → close at `max(started_at, at)`, unless `deferClose` (source `reconcile`). `closeAtReconcile` closes every open wait whose session is not `waiting` (or unknown) at the reconcile time with `censored=1`. Count, median and p90 cover closed uncensored episodes started in the week; `censored` counts closed censored ones; open ones are excluded.
- **Percentiles.** Durations: nearest rank (`sorted[ceil(p·n) − 1]`). Freshness: the upper bound of the bucket holding rank `ceil(p·count)`, `maxMs` for `b_over`. `withinXsPct = 100 · (buckets ≤ X) / count`, rounded to 0.1. Load hour: `cpuSelfPct = 100 · Σcpu_self_ms / (n · 60 000)`, same for poll, rounded to 0.01; `rssAvgBytes` rounded; `liveSessionsAvg` rounded to 0.1; summary maxima over hours; zeros when empty.
- **Weekly read flushes the histograms first (decision)**, so a read always includes the current hour; the 5-minute and shutdown flushes still run.
- **Load gate (`e2e/src/load.ts`).** Fresh temp home, non-dev core (`env: {AGENT_HUB_DEV: ""}`) with `config.claudeBin` = a generated Node script (mode 0755) that busy-loops until `process.cpuUsage()` user+sys ≥ 120 ms, then prints 10 rows `{pid: <load runner pid>, cwd: <sandbox/e2e/load-a>, kind: "interactive", startedAt, sessionId, name, status: "busy"}`. Pair, register the folder, keep one event stream open. Hook replay: every 200 ms POST the next session's hook to `<hook.url>/<Event>` with the `hook.token` header line and `x-agent-hub-pid`; per session: one `UserPromptSubmit`, then alternating `PreToolUse`/`PostToolUse` (`Bash`, fresh `tool_use_id`, same `prompt_id`). After the duration plus one sample period, read `GET /api/v1/metrics/weekly` and check the hourly rows.
- Keep metrics code in `domain/metrics/`; no consolidation of existing code is needed.

## Verification

**Commands:**
- `npm run build && npm run typecheck && AGENT_HUB_TEST_PORT_OFFSETS=1000-1099 npm test && npm run contract:check` -- expected: all exit 0.
- `npx biome check packages e2e scripts docs` -- expected: clean.
- `AGENT_HUB_TEST_PORT_OFFSETS=1000-1099 npx vitest run packages/core/src/domain/metrics packages/core/test/api/metrics.test.ts packages/core/src/adapters/agents-poller packages/core/src/events packages/web/src/pages/MetricsPage.test.tsx` -- expected: pass.
- `AGENT_HUB_E2E=1 AGENT_HUB_TEST_PORT_OFFSETS=1000-1099 npx vitest run --no-file-parallelism e2e/src/metrics.e2e.test.ts` -- expected: pass.
- `AGENT_HUB_TEST_PORT_OFFSETS=1000-1099 npm run load` -- expected: exit 0 after ~11 min, summary printed.

## Auto Run Result

Status: built

**Summary.** This story delivers R10–R12. A new `domain/metrics` measures:
- **Freshness.** The event bus tags events with their origin (`hook:<Event>`, `poll` from the previous poll's start, `registry` from the first file event, `command` from request receipt, `reconcile` from the reconcile start). Each tagged event is sampled at its first socket write, or at `release` for held events. Samples go into hourly histograms that are upserted every 5 minutes, at shutdown and before a weekly read.
- **Waits.** `session.wait` episodes open on entering `waiting` and close on leaving it. A reconcile's own changes never close an episode; its waits step keeps the still-waiting ones and censors the rest. Episodes from the previous run that close before the start reconcile are censored. A removed project's open episodes are censored.
- **Reconciles.** Each one is recorded as `core.reconcile` with `start|wake` and its duration.
- **Load.** A per-minute sample holds the core's CPU delta, the poll children's user+sys from `/usr/bin/time -p` (the poller now spawns detached and kills the whole process group), RSS, heap used, live sessions, and the poll, hook and client counts.

`GET /api/v1/metrics/weekly` returns a contract-valid `WeeklyMetrics` (only additive contract schemas). The sidebar has a `/metrics` view with plain tables. `e2e/src/load.ts` (`npm run load`) is the 10-minute load gate.

**Files changed.**
- `packages/contract/src/v1/{metrics.ts,index.ts}`, `schema/v1.json`: `FreshnessRow`, `WeeklyMetrics` (additive).
- `packages/core/src/domain/metrics/{index,freshness,waits,load,weekly}.ts` (+ tests): the metrics module.
- `packages/core/src/events/bus.ts`: `withOrigin`, freshness sampling at first write and at release.
- `packages/core/src/domain/{roster-sink,roster,signals}.ts`: origins and waits from the sink, `liveCount`, `previousStartedAt`, `eventAt`.
- `packages/core/src/adapters/agents-poller/poller.ts`: `/usr/bin/time -p`, process-group kill, `parseTimeOutput`, `onRun`.
- `packages/core/src/adapters/swttch/registry.ts`: first file-event stamp on the signal.
- `packages/core/src/reconcile.ts`: `onBegin`/`onFinish` around the hold; the waits step is wired.
- `packages/core/src/api/{metrics-route,server,commands,project-commands}.ts`: weekly route, command origin, project censoring.
- `packages/core/src/main.ts`: wiring, 5-minute flush, sampler, shutdown flush.
- `packages/core/test/{api/metrics.test.ts,support/api.ts}`: API tests and test context.
- `packages/web/src/{api/metrics.ts,pages/MetricsPage.tsx,App.tsx,pages/HomePage.tsx,styles.css}` (+ tests): `/metrics` view and link.
- `e2e/src/{load.ts,metrics.e2e.test.ts}`, `package.json` (`load` script): load gate and gated harness check.
- `docs/decisions.md`: "Metrics: build-time calls (E01 story 10)".

**Review findings.** One quick-lens pass found 3 problems, all patched; none were rejected.
- Medium: a previous run's wait could be closed by a hook before the start reconcile without being censored.
- Low: registry freshness was measured from the scan time instead of the file event.
- Low: the load script read the store directly.

One pre-existing flaky test was found during verification and deferred (admin socket race in spawned-core tests; see frontmatter `deferred`).

**Follow-up review recommended:** false. Patched: high 0, medium 1, low 2.

**Verification.** All runs used offsets 1000–1099 and temp homes.
- After the patches: `npm run build` and `npm run typecheck` pass. `npx vitest run` passes (626 passed, 8 gated skipped). `npm run contract:check` passes, and `schema/v1.json` gains only `FreshnessRow` and `WeeklyMetrics`. `npx biome check packages e2e scripts docs` is clean.
- `AGENT_HUB_E2E=1 … npx vitest run --no-file-parallelism e2e/src/metrics.e2e.test.ts` passed twice against the real `claude` (about 66 s each). It showed `hook:*` and `poll` freshness rows, a wait episode, load samples and a start reconcile.
- `npm run load` (10 min, fake `claudeBin` ~0.12 s CPU per call, 10 sessions × 1 hook / 2 s; 2,973 hooks, 0 failures) exited 0:
  - `cpuSelfPct` 0.92 and `cpuPollPct` 2.89, so the total is 3.81% of one core (gate ≤5).
  - RSS max is 107.6 MB (gate ≤300 MB).
  - This run started before the load-script reporting patch. That patch only removed store reads from the printout; the new script typechecks.
- The edge-case matrix audit passed: every row has a passing test.

**Residual risks.**
- The deferred flaky spawned-core test: the admin socket is not yet listening when `/api/meta` first answers. It is pre-existing and failed once in 5 full runs.
- `/usr/bin/time` is assumed at that path (macOS). If it is missing, every poll fails as `spawn ENOENT`.
- Freshness for `hook:*` is a lower bound: shim and curl time are excluded, as the arch-epic says.
- Load percentages assume one sample per 60 s. An hour with a core restart counts only its sampled minutes.
- Still open on the epic: the user has not confirmed the narrowed wait scope (the idle state after a finished turn is not a wait).
