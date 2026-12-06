---
title: 'Follow-ups: doctor Swttch version, E06 gate host leak, flaky plugin test'
type: bugfix
ticket: ''
created: '2026-12-06'
status: built
baseline_revision: '6fb9d3812f6724b5aeb39bccbda4ff51b6937e12'
route: full
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: [multiple-goals]
deferred: []
---

<intent-contract>

## Intent

**Problem:** Four small follow-ups. (1) `agent-hub doctor` prints "swttch version unknown" although the backend's registry entry path names 0.39.4: `meta.swttch_capabilities` stores the `capabilities` reply's `version`, which Swttch 0.39 never sends, while the FB-7 pin already reads the version from `owner.argv1`. (2) `npm run e2e` leaves two session hosts of `sandbox/e2e/proj-e06` running. (3) `packages/core/src/providers/plugins.test.ts` fails often under load ("switches off a plugin that throws…": `provider: null` instead of `"thrower"`); E01 gate step 10 "Core down" once saw one hook notice. (4) `docs/pause-status.md` lists resolved open items.

**Approach:** Fall back to the entry-path version when the reply has none; stop every host the E06 gate spawned the way run-e02/e04 do; make the plugin host decide a worker's error after its messages are drained; make step 10's failure name what it saw; update pause-status.

## Boundaries & Constraints

**Always:** Names and codes only in logs and census (AD-18). Tests on recorded or synthetic fixtures; no real `claude` in unit tests. Code, comments and docs in English.

**Never:** Touch FB-5 files (session titles: history, transcript, roster titles, web). Add 0.39.4 to `supported-versions.json` (not verified on this Mac; doctor rightly warns "not in supported-versions.json"). Raise test timeouts or `startMs` to hide the plugin race. Touch `~/.agent-hub`, the running core or other `~/Projects` folders.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Reply without version | entry `owner.argv1` `…/claude-code-gui/0.39.4/backend/backend.mjs`, reply `{ok, actions}` | published capabilities `version: "0.39.4"`; doctor `versions` says `swttch 0.39.4 …` (not "unknown") | — |
| Reply with version | reply `version: "0.40.0"`, path 0.39.4 | reply's version wins (`0.40.0`) | — |
| Neither | `argv1` `<argv1>` or absent, no reply version | `version: null`, doctor "unknown" as before | — |
| Plugin throws in start | worker posts hello then throws | one `provider_off {provider: "thrower", reason: "error"}`, `onOff("thrower")`, every run | error event before drained hello no longer loses the id |
| Plugin exits cleanly | worker exits without error | `reason: "exit"` as before | — |

</intent-contract>

## Code Map

- `packages/core/src/providers/claude/swttch/registry.ts` -- `publishCapabilities()` (~line 618) maps `version: backend.version` (reply only); `backend.pathVersion` (from `backendVersionOf(entry.owner.argv1)`, ~line 388) already holds 0.39.4. `publishCapabilities` dedups on JSON, so a pathVersion change must still republish (it is recomputed each scan).
- `packages/core/src/providers/claude/swttch/registry.test.ts` -- `onCapabilities` collected in `stored` (~line 173); `backendPath("0.39.4")` helper (~line 929) for entry paths.
- `packages/cli/src/commands/doctor.ts:147` -- live `versions` takes the first non-null census backend version; no change needed once the store carries it. `packages/cli/src/doctor/fixture.ts:190` fixture path reads `capabilities.json` `version`.
- `e2e/src/run-e06.ts` -- `E06Run.cleanup()` (~line 208) sends `sessions.stop` only `if (this.core && this.desk)`, but step 9 (`always`) has already run `g.core.stop()`, so the commands fail silently and the hosts (which outlive the core by design) keep running. It never kills host pids.
- `e2e/src/run-e02.ts:179-212`, `e2e/src/run-e04.ts:225-262` -- reference clean-ups: collect `host_spawned` `hostPid` from `core.logs()` (kept across restarts in e04) and `process.kill(-pid, "SIGTERM")` each process group.
- `packages/core/src/providers/plugins.ts` -- `spawn()` wires `worker.on("error", → switchOff "error")` and `worker.on("exit", → switchOff "exit")`. Node delivers the uncaught-error notice on the worker's internal port, separate from `parentPort` messages, so under load `error` arrives before the `hello` message: `switchOff` runs with no id (`provider: null`, no `onOff`). Node drains both ports before emitting `exit`.
- `packages/core/src/providers/plugin-worker.ts` -- posts hello, then runs `start`.
- `e2e/src/run.ts:597-625` -- E01 step 10; the notice filter counts any non-quiet `system` message whose JSON contains "hook" and reports only a count.
- `docs/pause-status.md` -- "Known open technical items" and the "Small follow-ups queued" line.

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/src/providers/claude/swttch/registry.ts` -- publish `version: backend.version ?? backend.pathVersion` -- doctor and census share the pin's derivation.
- [x] `packages/core/src/providers/claude/swttch/registry.test.ts` -- cover the three version rows of the matrix through `onCapabilities` -- regression.
- [x] `packages/cli` doctor tests -- add or extend a test that a census/capabilities backend `version: "0.39.4"` yields the versions line `swttch 0.39.4 is not in supported-versions.json (…)` and no "unknown" -- outer surface.
- [x] `packages/core/src/providers/plugins.ts` -- on `error`, only mark the plugin as errored; switch it off in the `exit` handler with reason `error` when marked, else `exit`. Keep `start_timeout`, `flood`, `id_taken`, `bad_hello` paths unchanged; `stop()` still terminates. Comment why (port ordering).
- [x] `packages/core/src/providers/plugins.test.ts` -- no timeout changes; the existing test must pass reliably.
- [x] `e2e/src/run-e06.ts` -- collect `host_spawned` host pids from `core.logs()` before the core stops (a `hostPids()` like run-e02), in step 9 send `sessions.stop` for each launched session before `g.core.stop()`, and in `cleanup()` SIGTERM every collected host process group (as run-e02/e04); step 9 reports any collected host pid still alive after the kill as a problem.
- [x] `e2e/src/run.ts` -- step 10's notice failure message lists each notice's `subtype` and sorted top-level keys (no values), so the next occurrence is diagnosable.
- [x] `docs/pause-status.md` -- drop the WatchdogDomain and 2.1.336/337 items and the "Small follow-ups queued" doctor/E06 line; add one line per item still open from this story (Swttch 0.39.4 not in `supported-versions.json`; E01 step 10 cause unknown, now logs subtypes).

**Acceptance Criteria:**
- Given a core whose Swttch backend entry path names 0.39.4 and whose reply has no version, when `agent-hub doctor` runs, then its versions check names `swttch 0.39.4` and never says "swttch version unknown".
- Given `npm run e2e` has finished, when `ps -axo pid,args | grep session-host` runs, then no host of `sandbox/e2e/proj-e06` is listed.
- Given the fix, when `plugins.test.ts` runs 10 times alone and 18 times as 6 concurrent copies, then every run passes.

## Implementation Notes

- Route full (6+ files, race fixes); code by a Sonnet implementer, orchestration and review on Opus.
- Plugin flake cause: the worker's uncaught-error notice travels on Node's internal port, apart from `parentPort` messages, so under load `error` beat `hello` and the plugin was switched off with `provider: null`. Repro before the fix: 9 of 18 concurrent runs failed; after: 0 of 18 concurrent and 0 of 10 alone.
- E06 leak cause: step 9 (`always`) stopped the core before `cleanup()`, whose `sessions.stop` then failed silently; it never killed host pids (run-e02/e04 do). Hosts outlive the core by design.
- E01 step 10: no record of the notice's content exists and it did not reproduce (passed in both e2e runs here); the failure message now names each notice's subtype and keys. Left open in `docs/pause-status.md`.
- 0.39.4 deliberately not added to `supported-versions.json`: doctor now warns "swttch 0.39.4 is not in supported-versions.json" instead of "unknown".
- First e2e run was invalid: review fixes were edited into the tree mid-run and E01 step 14 (git status unchanged) failed, stopping the rest. Rerun on the committed tree passed 54/54.

## Plan Change Log

## Review Triage Log

### 2026-12-06 — Review pass
- verdicts: 3 findings — high 0, medium 1, low 2, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` doctor test called pure `versionsCheck`, not the census path (`doctor.ts:147`) — added a live `doctorJson` test with a census backend `version: "0.39.4"`; the pure test renamed.
  - `[low]` `[patch]` `docs/pause-status.md` still listed merged `maint-2137` as in flight — line deleted.
  - `[low]` `[patch]` `plugins.ts` error handler left the start timer armed, so `start_timeout` could win between `error` and `exit` — the error handler now clears the timer.

## Design Notes

Plugin host: an `error` flag on `Plugin` plus a single decision in `exit` keeps "one off line per plugin" and needs no timers. Node's `Worker` drains `parentPort` and its internal port before `exit`, so `hello` is applied first. Repro before the fix: 6 concurrent copies × 3 rounds → 9/18 failed, all with `provider: null`.

E06 clean-up: keep the run-e02 pattern (pids from the core log, process-group SIGTERM) rather than a new shared helper; three gates repeating ~10 lines is fine.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check` -- expected: all pass
- `npm test` -- expected: all pass
- `cd packages/core && for i in $(seq 10); do npx vitest run src/providers/plugins.test.ts || echo FAIL; done` -- expected: no FAIL
- `cd packages/core && for i in 1 2 3 4 5 6; do (npx vitest run src/providers/plugins.test.ts >/dev/null 2>&1 || echo FAIL) & done; wait` (3 rounds) -- expected: no FAIL
- `npm run e2e` (orchestrator runs it once) then `ps -axo pid,args | grep session-host` -- expected: gate green, no proj-e06 host

## Auto Run Result

Status: built

- Summary: Swttch capabilities fall back to the backend path version (doctor/census name 0.39.4); the E06 gate stops and kills every session host it spawned and fails if one survives; the plugin host decides a worker error at `exit` (after `hello` is drained) and clears the start timer on error; E01 step 10 names the notices it sees; pause-status updated.
- Files: `packages/core/src/providers/claude/swttch/registry.ts` (+test), `packages/core/src/providers/plugins.ts`, `packages/cli/test/doctor.test.ts`, `e2e/src/run-e06.ts`, `e2e/src/run.ts`, `docs/pause-status.md`.
- Review: 3 findings, 3 patched (1 medium, 2 low), 0 deferred, 0 rejected. Follow-up review recommended: false (no high, one medium patched).
- Verification: build, typecheck, biome (548 files), contract:check pass; `npm test` 1895 passed, 60 skipped; plugins.test.ts 10/10 alone and 18/18 as 6 concurrent copies; `npm run e2e` 54/54 (614 s); no session host left running afterwards.
- Residual risks: E01 step 10 notice cause unknown; Swttch 0.39.4 unsupported until verified.
