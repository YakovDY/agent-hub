---
title: 'FB-8: a hub-held session shows the second writer working'
type: bugfix
ticket: ''
created: '2026-12-03'
status: built
baseline_revision: 'ee112e66fadc9501e5280e46f42955718e877341'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** FB-8. Evidence from the live hub (log + db, 2026-12-03): session `97d281fc` was continued in the hub (a session host holds it, its CLI idle). At 17:05Z the user opened it in PhpStorm; the plugin resumed it in a second `claude -p --resume` process (`second_writer_seen` logged) and the user worked there. Row HL6 says "state still follows the host", so `foreignHook` drops the plugin process's `UserPromptSubmit`/`PreToolUse`/`Stop` state and `pollSecondWriters` drops its `busy` poll row: the session stayed `idle` for the whole plugin turn while its conversation (shared transcript) updated.

**Approach:** Track the second writer's own state (from its main-agent hooks and its poll row) in the roster, and show it in the wire session while the host itself is `idle`. The stored record keeps the host's state (HL6 for the host's own process is unchanged); only `wire()` and `anyBusy()` read the overlay.

## Boundaries & Constraints

**Always:** Overlay only for a host-held session (`hostHolds`) whose `secondWriterPid` is set and whose `record.state` is `idle`; host state `working`/`waiting` always wins. Writer state resets on a new writer PID and is dropped when the writer is cleared (SessionEnd, poll, probe, HL4, X1/gone). A foreign hook from a live PID with no writer set yet (not `SessionStart`/`SessionEnd`) adopts that PID as the writer, as the poll already would. Subagent hooks (`agent_id` set) never change writer state. A poll row moves writer state only when the poll started at or after the writer's last state hook + `hookGraceMs` (same rule as P6/P7).

**Never:** Change `record.state`, `record.pid`, `live` or `holder` from the second writer. Touch `packages/core/src/actuators/message-router.ts` `HostView` (keep writer state in a roster-private map), hooks/attention (3.2), the watchdog (4.3), the host guard (6.1a), or the web client.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| FB-8 replay | host idle, writer SessionStart, writer UserPromptSubmit | wire `state: working`, `warning: second_writer`; `session.updated` emitted; record.state stays `idle`, pid = host CLI | — |
| writer tool | writer PreToolUse Bash | wire activity `running`/`Bash` | — |
| writer waits | writer PermissionRequest | wire `waiting`/`permission_prompt` | — |
| writer done | writer Stop | wire `idle` | — |
| poll only (no hooks) | rows: host CLI `idle`, writer PID `busy` | wire `working`; a later poll with writer `idle` → wire `idle` | grace respected |
| host busy | host turn started, writer Stop | wire follows host `working` | — |
| writer gone | writer SessionEnd / probe dead / poll without it | overlay dropped, wire = host state | — |
| adopted by hook | no SessionStart seen, UserPromptSubmit from live foreign PID | writer set, wire `working` | dead PID ignored |
| subagent hook | writer PreToolUse with `agent_id` | writer state unchanged | — |

</intent-contract>

## Code Map

- `packages/core/src/domain/roster.ts` -- the reducer. `foreignHook` (~l.886) handles HL6 hooks; `pollSecondWriters` (~l.835) diverts the writer's poll rows; `setSecondWriter`/`clearSecondWriter` (~l.815); `dropUnlinkedHostView`, `hostEnded`, `gone` clear the writer; `wire()` (~l.385) builds the wire session; `anyBusy()`; `mapStatus` maps a row; `activityKindOf` from `./activity.ts` gives kind/tool for a state.
- `packages/core/src/domain/roster-warning.test.ts` -- HL6 tests with `setup()`, `continued(h)`, `FOREIGN_PID`; the test "a SessionStart of another live PID sets second_writer…" asserts the old wire behaviour (writer hooks only mark activity) and must be updated to the new one; record assertions stay.
- `packages/core/src/adapters/supported-versions.json` -- add claude `2.1.335` (its `claude agents --json` rows on this Mac have the same keys as the 2.1.333 fixture: cwd, kind, name, pid, sessionId, startedAt, status).

## Tasks & Acceptance

**Execution:**
- [ ] `packages/core/src/domain/roster-warning.test.ts` -- add a `describe("roster: FB-8 second writer state")` covering every matrix row; run it first and confirm the FB-8 replay fails (red), then `git add -A && git commit -m "WIP FB-8: failing regression test"` -- regression.
- [ ] `packages/core/src/domain/roster.ts` -- add a private `writerStates: Map<sessionId, {state, waitingFor, since, tool, activitySince, lastHookMono}>`; update it in `foreignHook` (main-agent rows as in the Design Notes) and in `pollSecondWriters` (the writer PID's row, mapped by `mapStatus`, with the grace rule); reset it in `setSecondWriter`, delete it in `clearSecondWriter`, `dropUnlinkedHostView` and `hostEnded`; overlay it in `wire()` and count it in `anyBusy()`; touch the entry before any writer change so `finish` emits `session.updated`. Update the HL6 doc comments.
- [ ] `packages/core/src/domain/roster-warning.test.ts` -- update the old HL6 test's wire expectations to the new rule.
- [ ] `packages/core/src/adapters/supported-versions.json` -- add `2.1.335` to `claude`; when green, `git add -A && git commit -m "WIP FB-8: fix"`.

**Acceptance Criteria:**
- Given a hub-held idle session and a second writer, when the writer's hooks or poll row say it works, then the wire session (snapshot and `session.updated`) shows `working` (or `waiting`) until the writer stops or is gone.
- Given the same, the stored record still holds the host's state, PID and holder.

## Design Notes

Writer state rows (only when `signal.pid === view.secondWriterPid` after adoption, and `meta.agent_id === undefined`): `SessionStart` → idle; `UserPromptSubmit` → working; `PreToolUse` → `AskUserQuestion` ? waiting/`question` : working with `tool = tool_name`; `PostToolUse`/`PostToolUseFailure`/`PermissionDenied` → working, tool null; `PermissionRequest` → waiting (`question` for AskUserQuestion, else `permission_prompt`); `Notification` `permission_prompt` → waiting/`permission_prompt`, `idle_prompt` → idle; `Stop`/`StopFailure` → idle, tool null. `since` moves only on a state change; `activitySince` on a kind/tool change (reuse `deriveActivity`).

Overlay in `wire()`:
```ts
const w = this.writerOverlay(record); // null unless hostHolds && secondWriterPid set && record.state === "idle" && w.state !== "idle"
...(w && { state: w.state, waitingFor: w.waitingFor, stateSince: toTime(w.since),
           activity: { kind, tool, since: toTime(w.activitySince) } })
```
Decision to record in `docs/decisions.md`: HL6 amended — the host's own state stays in the record; while the host is idle the wire shows the second writer's state.

## Verification

**Commands:**
- `npx vitest run packages/core/src/domain` -- expected: all pass, FB-8 tests included
- `npm run build && npm run typecheck && npx biome check . && npm test` -- expected: all green

## Triage Log

Review (quick, one Opus pass): 5 findings; 4 fixed, 1 rejected.

| # | Finding | Outcome |
|---|---|---|
| 1 | An agreeing poll row after the hook grace could reset the hook-set tool or coarsen `waitingFor` | Fixed: the poll only refines `waitingFor`; `input_needed` never replaces `question` (test: agreeing busy poll keeps the tool) |
| 2 | A late `UserPromptSubmit`/`PreToolUse` from a stopped prompt could flip the wire back to working | Fixed: `lastStoppedPromptId` drops late hooks of the stopped `prompt_id` (test added) |
| 3 | The overlay was not covered for HL4 and X1 (writer gone) | Fixed: tests assert the overlay drops on both |
| 4 | A poll row alone that moved the writer state may not emit `session.updated` | Fixed: test added, behaviour confirmed |
| 5 | Writer state goes stale when the host stops holding a live session | Rejected (false): `held` is only ever set false in `newHostView`, which also drops the writer overlay |

## Auto Run Result

- Fix: roster tracks a second writer's state in `writerStates`; while a hub-held session is idle, the wire shows the writer's state; the stored record is unchanged (HL6 amended, recorded in `docs/decisions.md`).
- Also: Swttch `0.39.2` added to `supported-versions.json` (registry entry key set and `capabilities` reply identical to the 0.39.1 fixtures; no new fixture); doctor test and `docs/environment.md` updated.
- Verification: build, typecheck, `biome check`, `contract:check` green; `npm test` 1329 passed, 27 skipped, 1 flake (`poller.test.ts` process-group kill under load; passes alone, 31/31); `npm run e2e` 25 passed; gated `AGENT_HUB_E2E=1 vitest run e2e --no-file-parallelism` 59 passed.
- Not merged.
