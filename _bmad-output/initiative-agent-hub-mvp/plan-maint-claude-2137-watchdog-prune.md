---
title: 'Maintenance: Claude Code 2.1.337 fixtures and WatchdogDomain memory pruning'
type: chore
ticket: ''
created: '2026-12-06'
status: built
baseline_revision: 'ef0e409d6b898d54bf7c48b1e499900750ea5fcb'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md'
warnings: [multiple-goals]
deferred:
  - summary: >-
      A subagent dropped by the roster-gone branch keeps its open silence metric row open until the next core start.
    evidence: |-
      prune() forgets the subagent without closeMetric(); the plan forbids store writes from the prune, and closeOrphans() closes unclaimed rows at boot (AD-68).
    location: >-
      packages/core/src/providers/claude/watchdog/domain.ts prune()
    severity: low
---

<intent-contract>

## Intent

**Problem:** (1) The installed Claude Code is 2.1.337 but `supported-versions.json` stops at 2.1.335 and no fixtures exist for 2.1.337, so `doctor` warns (`versions`, `conversation.sdk`, `permission.prompt`). (2) `WatchdogDomain` keeps every subagent and per-session entry ever seen in memory (deferred finding of E04 story 4.1): a long-running core grows without bound and drifts from the store, whose retention deletes `subagents` rows of not-live sessions 30 days after their last sign.

**Approach:** (1) Orchestrator-owned: record 2.1.337 fixtures with the existing recorders, compare with earlier recordings for drift, and add 2.1.337 to `supported-versions.json` only when nothing breaks. (2) Implementer-owned: a private prune pass in `WatchdogDomain`, run from `tick()` at most once per 5 minutes (monotonic clock), that drops memory the store and the roster no longer hold.

## Boundaries & Constraints

**Always:** Prune memory only: never write, delete or update store rows from the prune and never publish events for pruned entries. Mirror store retention (`RETENTION.subagentsMs` from `store/retention.ts`, not-live session, `lastSignAt` older than the cutoff). A pruned subagent is also removed from `unwritten`. Every per-session map (`bySession`, `publishedCounts`, `pending`, `openAgentCalls`, `turnEnded`, `tools`, `waitingPermission`) loses a session's key once the roster no longer holds that session. Tests drive time through the injected `watchdogClock` (fake wall and mono), never real waits.

**Never:** Do not touch `main.ts`, the roster, the session host, the Swttch registry or session titles (FB-7 and FB-5 are built in parallel). Do not change the contract, config keys, store schema or retention. Do not prune a subagent that is not `finished`, nor any subagent of a live session. The implementer does not touch `packages/core/fixtures/`, `supported-versions.json`, `packages/cli/` or `e2e/` (item 1 belongs to the orchestrator).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Old finished, session ended | session not live, subagent `finished`, `lastSignAt` older than 30 d, prune due | dropped from `tracked`, `bySession`, `published`; `counts` zero; no event, store row untouched | — |
| Recent finished, session ended | same, `lastSignAt` 29 d old | kept; `summaries`/`counts` unchanged | — |
| Live session | session live, finished subagent 31 d old | kept | — |
| Session gone from roster | roster entry missing (project removed or roster sweep pruned it), any subagent state | all its subagents and every per-session key dropped, no store write, no event | — |
| Not due | less than 5 min (mono) since the last prune | no prune runs | — |
| Last subagent of a session pruned | session's subagent map empty | `bySession` and `publishedCounts` keys removed; a later `SubagentStart` of that session tracks normally | — |

</intent-contract>

## Code Map

- `packages/core/src/providers/claude/watchdog/domain.ts` -- `WatchdogDomain`: maps at ~l.251-269 (`tracked`, `bySession`, `pending`, `published`, `publishedCounts`, `tools`, `waitingPermission`, `openAgentCalls`, `turnEnded`), `unwritten` ~l.1474; `tick()` ~l.487; `endSession` ~l.1341 already clears `pending/openAgentCalls/turnEnded/tools` when a session goes not-live; indexes `get/of/add` at the end. `keySets` is bounded by distinct meta shapes: leave it. `logQueue` is already capped.
- `packages/core/src/store/retention.ts` -- `RETENTION.subagentsMs` (30 d) and the `subagents` delete rule (not-live session, `last_sign_at` < cutoff). Import the constant; do not change it.
- `packages/core/src/domain/roster.ts` -- `entry(sessionId)` returns `undefined` after `sweep()` pruned a not-live session (historyMs) or a project removal (~l.330) dropped it; `record.live`.
- `packages/core/src/providers/claude/watchdog/silence.test.ts` -- pattern for an injected clock through `createTestApi({ watchdogClock })` and advancing `wall`/`mono`; `domain.test.ts` -- hooks through the test API and `FakeFiles`.
- `packages/core/test/support/api.ts` -- `createTestApi` wiring (`api.watchdog`, `api.roster`).

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/src/providers/claude/watchdog/domain.ts` -- add `PRUNE_EVERY_MS = 5 * 60_000` and a private `prune(wallNow, monoNow)` called at the start of `tick()` when due (track `lastPruneMono`, first prune on the first tick); apply the matrix rules; log one `watchdog_pruned` info line with counts when anything was dropped -- bounds memory to what the store and roster hold.
- [x] `packages/core/src/providers/claude/watchdog/prune.test.ts` (new) -- one test per matrix row through the test API with the injected clock, driving `api.watchdog.tick()`; assert via `counts`, `summaries`, store rows (`loadSubagents`) and published events -- proves the rules.
- [x] `docs/decisions.md` -- orchestrator records the prune rule and the 2.1.337 outcome.
- [x] Orchestrator: `packages/core/fixtures/claude-2.1.337/*` recorded with `e2e/src/record-fixtures.ts`, `can-use-tool.json` via `AGENT_HUB_RECORD=1 npm run e2e`, `subagent-meta.json` from 2.1.337 sandbox subagents' `meta.json` (key names, values redacted); drift compared with 2.1.333/2.1.334/2.1.336; `supported-versions.json` and the expected strings in `packages/cli/test/doctor.test.ts` updated only when there is no breaking drift.

**Acceptance Criteria:**
- Given a core whose watchdog tracked subagents of sessions that ended more than 30 days ago, when the next due tick runs, then those subagents no longer appear in memory, while their sessions' recent and live subagents are unchanged and the store is not touched by the prune.
- Given the roster no longer holds a session, when the next due tick runs, then the watchdog holds no key of that session in any map.
- Given Claude Code 2.1.337 installed, when `agent-hub doctor --fixture packages/core/fixtures/claude-2.1.337` runs, then it reports no `fail` and `versions` does not warn about 2.1.337.

## Implementation Notes

- Implementer (Sonnet): `prune()`/`forget()`/`dropSession()` in `domain.ts`, run from `tick()`; `prune.test.ts` with six matrix tests.
- Orchestrator: fixtures recorded under `sandbox/e2e/` with temp `AGENT_HUB_HOME`s (`record-fixtures.ts` with `ANTHROPIC_MODEL=haiku`; `sandbox/e2e/` had to exist first or `claude --version` fails ENOENT on the missing cwd). `can-use-tool.json` from `AGENT_HUB_RECORD=1 npm run e2e`: first run failed E01 step 10 (one hook notice while the core was down, not reproduced by a standalone probe of the same step), second run 54/54. `subagent-meta.json` built from the `meta.json` key sets of this worktree's sandbox subagents. Drift: see `docs/decisions.md` 2026-12-06; none breaking, so 2.1.337 added; 2.1.336 skipped (no recorder for a non-installed binary).

## Plan Change Log

## Review Triage Log

### 2026-12-06 — Review pass
- verdicts: 6 findings — high 0, medium 2, low 2, false 1, maybe-false 0 (1 rejected plan-only)
- findings:
  - `[medium]` `[patch]` prune.test.ts never subscribed to the bus, so no-event assertions were vacuous — subscribed in `boot()`, assertions cover `subagent.*` and `session.updated`.
  - `[medium]` `[patch]` an ask settling after a roster-gone prune upserts the forgotten subagent (FK failure after project removal) and parks it in `unwritten` forever — `commit()` now drops dirty subagents `tracked` no longer holds.
  - `[low]` `[defer]` open silence metric of a roster-gone subagent stays open until next boot — the plan forbids store writes from the prune; `closeOrphans` closes it at boot.
  - `[low]` `[patch]` roster-gone test checked only `counts` and a running subagent — now mixes a finished one and a main tool record and asserts all nine maps lose the session.
  - `[reject]` plan "Never" vs matrix row on non-finished subagents of a roster-gone session — names no code defect; "Never" governs the age rule, the matrix and Design Notes settle the roster-gone case.
  - `[false]` AC3 and decisions.md missing from the diff — orchestrator work still in flight at review time; both are now done.

## Design Notes

Prune in `tick()` rather than in the roster sweep: it needs no wiring in `main.ts` (shared with parallel stories) and the tick already walks `tracked`. The 5-minute gate matches the roster sweep cadence, so a session the sweep dropped is forgotten here within one more interval. A missing roster entry drops all of a session's subagents without finishing them: the roster forgets only sessions that are not live (sweep) or whose project was removed, and store retention or the project removal owns their rows.

## Verification

**Commands:**
- `npx vitest run packages/core/src/providers/claude/watchdog` -- expected: all pass, `prune.test.ts` included.
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check && npm test` -- expected: all pass.
- `AGENT_HUB_E2E=1 npx vitest run --no-file-parallelism e2e/src/watchdog.e2e.test.ts e2e/src/subagents.e2e.test.ts` -- expected: pass (orchestrator).
- `node --conditions=development packages/cli/src/main.ts doctor --fixture packages/core/fixtures/claude-2.1.337` -- expected: no `fail` (orchestrator; exact CLI entry checked at run time).

## Auto Run Result

Status: built

- Summary: Claude Code 2.1.337 recorded (six fixture files), no breaking drift, added to `supported-versions.json`; `WatchdogDomain` prunes memory the roster and store no longer hold (every 5 min from `tick()`).
- Files: `packages/core/src/providers/claude/watchdog/domain.ts` (prune, commit guard); `.../watchdog/prune.test.ts` (new, matrix tests); `packages/core/fixtures/claude-2.1.337/*` (new fixtures); `packages/core/src/providers/claude/supported-versions.json` (+2.1.337); `packages/cli/test/doctor.test.ts` (expected version list); `docs/decisions.md` (entry).
- Review: 3 patches applied (2 medium, 1 low), 1 deferred (low, metric row), 1 rejected (plan wording), 1 false.
- Follow-up review recommended: false (no high patched; two mediums patched are covered by tests or a one-line guard: the guard has no dedicated test, which is the one unverified risk, judged small).
- Verification: build, typecheck, `biome check .` (545 files), `contract:check` (unchanged) pass; `npm test` 182 files / 1862 tests pass (one earlier run hit a pre-existing flake in `providers/plugins.test.ts`, 1 of 3 isolated reruns); gated `watchdog`+`subagents` e2e 4/4; full `npm run e2e` 54/54 (second run); `doctor --fixture packages/core/fixtures/claude-2.1.337` exit 0, no fail.
- Residual risks: `hooks.fields` on the 2.1.337 fixture warns SubagentStart/SubagentStop not observed (recorder provokes no subagent); E01 step 10 failed once (hook notice while core down) and passed on rerun.

