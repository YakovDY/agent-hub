---
id: 9
type: story
title: "Remove sessions and browse project history"
parent: epic-session-roster
covers: [R4, R5, R6]
after: [4, 5]
refined: true
hitl: false
risk: medium
---

# Remove sessions and browse project history

## Description

The user removes a finished session from the sidebar and it stays off until it is resumed, sessions that are not live and inactive for over 48 h leave the sidebar for history, and each project's history lists its non-live sessions back 90 days.

It delivers R5, R6 and R4's roster-window refinement: `sessions.remove`, the un-remove row R1 (on the poll and hook paths of stories 4 and 5), the roster window with its hourly sweep, the history part of `adapters/transcript` and the history view. The history list is what E02 later continues a session from.

## Requirements

1. **Remove a finished session** (R5; AD-26)
   **Given** a harness session in proj-b that is `asleep`, and a live `idle` one
   **When** the user removes each from its sidebar row
   **Then** `sessions.remove` is accepted, `removed_at` is set, `session.removed {reason: "user"}` is broadcast and the row leaves every sidebar
   **And** the live session's process is still running and each session's transcript file has the same SHA-256 as before.

2. **Busy sessions cannot be removed** (R5)
   **Given** a session that is `working` or `waiting`, and an unknown `sessionId`
   **When** `sessions.remove` is sent
   **Then** it is rejected with 409 `session_active` or 404 `session_not_found`, and the sidebar offers remove only on `idle`, `asleep` and `ended` rows.

3. **Removed stays off until resumed** (R5; AD-26, row R1)
   **Given** a removed session
   **When** polls run and the core restarts, nothing returns it; when it is resumed (`--resume` in the harness, as PhpStorm would) or a removed live idle session starts work again
   **Then** `removed` clears, `session.added` is broadcast and the row is back in the sidebar.

4. **The 48 h roster window** (R4 refinement; AD-26)
   **Given** a not-live session whose `lastActivityAt` is 49 h old and a live session idle for 49 h
   **When** the core starts, or the hourly sweep runs (injected clock)
   **Then** the not-live one is not in the snapshot (the sweep emits `session.removed {reason: "aged_out"}` when a shown row leaves the window) and stays in history; the live one stays in the roster
   **And** unchanged poll rows do not move `lastActivityAt`, and a windowed-out session that becomes active returns through `session.added`.

5. **Project history** (R6; AD-26, AD-7)
   **Given** a registered project with ended, asleep, removed and aged-out sessions and a live one
   **When** the user opens `/projects/:projectId/history`
   **Then** `GET /api/v1/projects/{projectId}/history` lists the non-live ones newest first, each with title (`customTitle`, else `summary`, cut to 200 characters), `relativeCwd`, `state` `asleep` or `ended`, `removed`, `lastActivityAt` (the later of the transcript's and the hub's), `createdAt`, `origin` (null when unknown to the hub) and `gitBranch`; the live session is not listed; entries older than 90 days are not listed
   **And** the view shows relative and absolute time, the state, a "removed" tag and "load more" by `nextCursor` (`limit` 1–200, default 50).

6. **Subfolder sessions the hub saw are found** (R6; AD-26)
   **Given** sessions started at the root and in a subfolder the hub saw live
   **When** history is read
   **Then** both appear, read with `listSessions({dir, includeWorktrees: true})` per root and per known `cwd` under it, merged by `sessionId`; `listSessions` is never called without `dir`, and `firstPrompt` is never read into the hub.

7. **History failure and caching** (R6)
   **Given** an unknown `projectId`, or an SDK read that throws
   **When** history is requested
   **Then** the core answers 404 `project_not_found`, or 503 `history_unavailable` with `health.history` `failing`
   **And** history is read only on request (never at start or on a timer) and cached 30 s per project.

8. **Verification**
   Unit tests cover the window, remove and un-remove (row R1 on poll and hook paths) and the history merge with `listSessions` fixtures recorded only from agent-hub's harness sessions; contract tests cover both endpoints and every error code; one harness-driven check runs criteria 1, 3 and 5.

## Constraints

- Removing never touches the agent, its process or its transcript (R5, AD-3); it is a hub-only flag.
- History reads only the dirs of registered projects; never read or change tracked files in other folders under `~/Projects/`, and never list sessions without `dir`.
- Test fixtures come only from agent-hub's own sessions (C15).
- No session content in logs or the store (C11, AD-18); `title` is the only free text kept.
- The web client holds no hub logic (INV-1): history items, states and the roster window come from the core.
- `~/.claude/settings.json` is not touched; it changes only through `agent-hub install` run by the user.

## Boundaries

- Must not add: continuing a session from history (E02).
- Must not change: Claude Code's transcripts or session data in any way.
- Must not change: removal of a whole project (story 3).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md, section Requirements (R4, R5, R6), Notes (Source conflict on AD-7, resolved)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Codebase grounding (SDK `listSessions` facts), Field lists (SessionHistoryItem, history titles), Session state machine (row R1, `lastActivityAt`), Roster, removal and history (AD-26), Config (`rosterWindowHours`, `historyDays`), Web client (E01 sidebar) (history route, remove action), Invariants and decisions (AD-26)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml, `/api/v1/projects/{projectId}/history`, `/api/v1/commands/sessions.remove`, schemas `SessionHistoryItem`, `Health.history`, events `session.removed` (`user`, `aged_out`), `session.added`
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections AD-3, AD-4 (history row), AD-7
- decisions — docs/decisions.md, entry "User answers to the architecture questions (UQ-1…UQ-8)" (UQ-8, 90 days)

## Notes

- Assumption: a session started in a subfolder the hub never saw live is missing from history (arch-epic Assumptions); listing without `dir` would read other projects' metadata.
