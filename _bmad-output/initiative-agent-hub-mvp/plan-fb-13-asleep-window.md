---
title: 'FB-13: asleep sessions leave the sidebar after a window; "Remove all asleep" per project'
type: feature
ticket: ''
created: '2026-12-03'
status: built
baseline_revision: 'ed1a85660da0369d81cffef7634e9abc3d207c52'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/AGENTS.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
warnings: []
deferred:
  - summary: >-
      After a failed write-through, restoreRemovedAt restores removedAt but not updatedAt in memory.
    evidence: |-
      Inherited from sessions.remove; removeAsleep copies it per record. updatedAt is not a wire field, so no client sees the drift.
    location: >-
      packages/core/src/domain/roster.ts restoreRemovedAt
    severity: low
---

<intent-contract>

## Intent

**Problem:** About 500 agent-hub sessions (490 asleep, from build worktrees and e2e sandboxes) fill the sidebar; asleep/ended sessions stay until removed one by one. Backlog FB-13, approved 2026-12-03 (docs/decisions.md "Story 3.4 D1 and FB-13").

**Approach:** The core already applies a roster window in the snapshot (AD-26: not removed, and live or `lastActivityAt` within `rosterWindowHours`; the sweep emits `session.removed {aged_out}`). Keep that single core rule (so web, phone `/m/` and group counts agree), lower its default from 48 h to 24 h and sweep every 5 minutes instead of hourly. Add one additive command `sessions.removeAsleep {commandId, projectId}` that flags every not-live `asleep`/`ended` session of the project removed (same semantics as `sessions.remove`), and a "Remove all asleep" button with a confirm dialog in each sidebar group.

## Boundaries & Constraints

**Always:**
- The window rule lives only in the core (`Roster.inRoster`); the web never filters by time. Group count = sessions rendered (already true: `own.length`).
- Waking (rows H1/H5/P3, or R1) returns a session to the roster with `session.added`, exactly as today; removed ones clear by R1 as today.
- `sessions.removeAsleep` touches only sessions with `live === false` and `state ∈ {asleep, ended}` (in memory, i.e. within `historyDays`, in or out of the window). Never idle/working/waiting or any live session.
- Write-through of every flagged record inside the command transaction; on a write failure restore every record's previous `removedAt` and rethrow (mirror `session-commands.ts`).
- Contract change additive only (`npm run contract:check` must pass and regenerate `schema/v1.json`).
- Code, comments, UI strings in English (existing sidebar strings are English).

**Never:**
- No new config key: `rosterWindowHours` already is the configurable window (`config.json`); only its default changes.
- Do not change `HistoryPage`, the history route, `SessionRow`'s single remove, shared layout (`App.tsx`, `styles.css` beyond a rule for the new button if needed), or anything under `/m/` (E06 story 6.2 is built elsewhere).
- No "+N older" count (optional in the brief; skipped to keep the contract change to one command — the existing "History" link in the group header is the path to older sessions).
- Never touch the real `~/.claude` or `~/.agent-hub`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Default window | config without `rosterWindowHours`; asleep session last active 25 h ago | not in snapshot; in History | — |
| Sweep | asleep session crosses 24 h | `session.removed {aged_out}` within ≤5 min | sweep errors logged as today |
| Wake | session out of window gets a hook/poll revive | `session.added`, back in snapshot | — |
| Bulk remove | project with 2 asleep, 1 ended, 1 idle live, 1 working, 1 asleep already removed, 1 asleep 30 h old | 4 newly flagged (incl. 30 h old); `result.removed = 4`; `session.removed {user}` for each newly flagged one that was in the roster at now or at the last sweep; idle/working untouched | — |
| Bulk remove, nothing to do | no asleep/ended | accepted, `removed: 0`, no events | — |
| Unknown project | bad `projectId` | 404 `project_not_found` | rejected command |
| Repeat commandId | same body | same accepted answer (persisted command) | — |
| Write fails | store throws mid-way | every record's `removedAt` restored, 500 as other commands | rethrow |
| Removed then wakes | flagged session revives | R1 clears flag, `session.added` | — |

</intent-contract>

## Code Map

- `packages/core/src/config.ts` -- `rosterWindowHours` default 48 → 24; `config.test.ts` expectation follows.
- `packages/core/src/main.ts:70-72` -- `SWEEP_INTERVAL_MS = HOUR_MS` → 5 minutes; update its comment (FB-13 amends AD-26 cadence).
- `packages/core/src/domain/roster.ts` -- `inRoster` (l.574), `remove` (l.609, pattern to mirror), `restoreRemovedAt` (l.624), `lastSweepWall` (used by `applySweep`, l.1098). Add `removeAsleep(projectId, now)` returning per record `{record copy, previousRemovedAt, visible}` where `visible` = in roster at `now` or at `lastSweepWall` (before flagging). Only newly flagged records (removedAt was null) are returned.
- `packages/core/src/api/session-commands.ts` -- add the `sessions.removeAsleep` command next to `sessions.remove` (`registerCommand`, `persist: true`, `getProject` from store for 404 as in `project-commands.ts`), upsert each record, restore all on failure, publish `EventTypes.sessionRemoved {reason:"user"}` after commit for each `visible` record, log `sessions_removed_asleep {projectId, count}`.
- `packages/contract/src/v1/commands.ts` -- `CommandNames.sessionsRemoveAsleep = "sessions.removeAsleep"`, `SessionsRemoveAsleep = CommandBase.extend({projectId})`, `SessionsRemoveAsleepAccepted = CommandAccepted(z.object({removed: z.number().int().min(0)}))`; export them in `src/v1/index.ts` in the same three places `SessionsRemove` appears (incl. `v1Schemas`).
- `packages/core/test/api/sessions-remove.test.ts` -- pattern for an API-level test (test/support/api.ts harness, `rosterWindowMs` option).
- `packages/core/src/domain/roster-remove.test.ts` -- pattern for roster unit tests.
- `packages/web/src/api/sessions.ts` -- add `removeAsleepSessions(token, projectId): Promise<number>`.
- `packages/web/src/pages/HomePage.tsx` -- group header: a "Remove all asleep" button shown when the group shows at least one `asleep`/`ended` session; `window.confirm` naming the project and that live sessions are untouched and they return when resumed; then the command through `authSession.authed`; rows leave on the core's events. Show a failure inline (simple text) without restructuring the page.
- `_bmad-output/.../arch-epic-session-roster.md` -- read only; do not edit (decision recorded in docs/decisions.md by the orchestrator).

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/commands.ts`, `packages/contract/src/v1/index.ts` -- add the command schemas; run `npm run contract:check` and commit the regenerated `packages/contract/schema/v1.json` -- additive contract.
- [x] `packages/core/src/config.ts`, `packages/core/src/config.test.ts` -- default 24 -- FB-13 window.
- [x] `packages/core/src/main.ts` -- sweep every 5 min -- window respected within minutes.
- [x] `packages/core/src/domain/roster.ts` + `packages/core/src/domain/roster-remove.test.ts` -- `removeAsleep` and unit tests for the matrix rows (state filter, live filter, already removed, out-of-window included, `visible`, R1 clears after wake).
- [x] `packages/core/src/api/session-commands.ts` + new `packages/core/test/api/sessions-remove-asleep.test.ts` -- command and API tests: result count, events, 404, idempotent repeat, snapshot afterwards lacks them, history marks them `removed`, default window 24 h via snapshot (a session 25 h old absent, 23 h present).
- [x] `packages/web/src/api/sessions.ts`, `packages/web/src/pages/HomePage.tsx` + a test (`packages/web/src/pages/HomePage.test.tsx`, following existing page tests' setup) -- button visible only with asleep/ended rows, confirm cancel sends nothing, confirm sends the command.

**Acceptance Criteria:**
- Given a core with default config, when a not-live session's last activity is older than 24 h, then `GET /api/v1/snapshot` omits it and the project's history lists it.
- Given a sidebar group with asleep sessions, when the user clicks "Remove all asleep" and confirms, then all its asleep/ended sessions leave the sidebar, its live sessions stay, and History shows them as removed.
- Given the user cancels the confirm dialog, then no command is sent.
- Given a bulk-removed session, when it becomes live again, then it returns to the sidebar.

## Implementation Notes

- Implemented as planned. Files: contract `commands.ts`/`index.ts` + regenerated `schema/v1.json`; core `config.ts`(+test) default 24, `main.ts` sweep 5 min, `domain/roster.ts` `removeAsleep` (+ exported `RemoveAsleepEntry`), `api/session-commands.ts` command; web `api/sessions.ts`, `pages/HomePage.tsx` (`hasAsleep`, `removeAllAsleep`, `RemoveAsleepButton`).
- Tests: `roster-remove.test.ts` (2 new), `test/api/sessions-remove-asleep.test.ts` (new), `pages/HomePage.test.tsx` (new, pure-function level: web tests use static rendering, no DOM). The API test harness hardcodes a 48 h default window, so the 25 h/23 h check passes `rosterWindowMs: 24h`; the real default is covered by `config.test.ts`.
- Write failure restore: all flagged records' `removedAt` restored to null on any upsert error, then rethrown.
- Verified: build, typecheck, biome, contract:check (additive), npm test (1561 passed). `npm run e2e` not run (real-claude suite; no hook/host/reducer change).

## Plan Change Log

## Review Triage Log

### 2026-12-03 — Review pass
- verdicts: 8 findings — high 0, medium 1, low 6, false 0, maybe-false 0 (plus 1 low already covered)
- findings:
  - `[medium]` `[patch]` History part of the bulk-remove AC untested — added a history-endpoint assertion (a1 and the 30 h old session listed with `removed: true`) to `sessions-remove-asleep.test.ts`.
  - `[low]` `[reject]` 24 h default not exercised through the API harness — the default is one literal checked in `config.test.ts`; `main.ts` wiring of `rosterWindowHours` is unchanged and covered by existing boot tests.
  - `[low]` `[patch]` Comments still said "hourly sweep" — updated in `roster.ts` (2), `signals.ts`, `roster-remove.test.ts`.
  - `[low]` `[patch]` 5 min sweep and the visible-only event rule not recorded — recorded in `docs/decisions.md` (2026-12-03 "FB-13 built").
  - `[low]` `[defer]` `updatedAt` stays bumped in memory after a failed write — pre-existing in `sessions.remove`'s `restoreRemovedAt`; harmless (`updatedAt` is not on the wire), deferred.
  - `[low]` `[reject]` No unit test for `removeAsleepSessions` wrapper — thin `sendCommand` call validated by its schema; covered by typecheck.
  - `[low]` `[reject]` Button visibility tested via `hasAsleep` not a rendered header — the header renders the button only behind `hasAsleep(own)`; a DOM test needs roster-context mocking beyond this change.
  - `[low]` `[patch]` Confirm text omitted ended and older History-only sessions — text now names asleep and ended sessions, including older ones only in History.

## Design Notes

Why core, not web filter: the snapshot already implements the window (AD-26) and both clients render it; a web-only filter would make the phone and counts disagree. Lowering the default reuses the existing key, so users who set `rosterWindowHours` keep their value.

Event fan-out: one `session.removed` per visible session (up to a few hundred once) stays well under the bus ring (2 000 events); clients ignore removals of rows they do not hold.

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: success
- `npx biome check .` -- expected: no errors
- `npm run contract:check` -- expected: exit 0
- `npm test` -- expected: all pass
- `npm run e2e` -- expected: pass

## Auto Run Result

Status: built

- Summary: sidebar asleep/ended sessions now leave after a 24 h default window (core snapshot rule `rosterWindowHours`, default 48→24, sweep every 5 min); new additive command `sessions.removeAsleep` and a "Remove all asleep" button with confirm per sidebar group.
- Files: contract `commands.ts`/`index.ts`/`schema/v1.json` (command); core `config.ts` (default), `main.ts` (sweep cadence), `domain/roster.ts` (`removeAsleep`), `api/session-commands.ts` (command); web `api/sessions.ts`, `pages/HomePage.tsx` (button); tests `roster-remove.test.ts`, `test/api/sessions-remove-asleep.test.ts`, `HomePage.test.tsx`, `config.test.ts`; docs `decisions.md`, `backlog.md`.
- Review: 4 patches (1 medium, 3 low), 1 deferred (low), 3 rejected low (reasons in the triage log). Follow-up review recommended: false (no high patched; one medium).
- Verification: build, typecheck, biome, contract:check (additive), `npm test` 1562 passed / 51 skipped, `npm run e2e` 25/25 passed; gated real-claude vitest e2e: 80 passed, 3 failed — all in `held-hook.e2e.test.ts` (criteria 2–4, a real-claude stream message never arrives within 120 s), reproduced on a rerun; the file exercises the held PermissionRequest hook, which this change does not touch. Not checked against the baseline.
- Residual risks: the button was not checked in a browser; bulk remove publishes up to a few hundred events at once (bus ring 2 000).
