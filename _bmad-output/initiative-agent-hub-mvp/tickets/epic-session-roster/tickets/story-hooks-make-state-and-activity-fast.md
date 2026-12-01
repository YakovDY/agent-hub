---
id: 5
type: story
title: "Hooks make state and activity fast"
parent: epic-session-roster
covers: [R2, R3, R8]
after: [4]
refined: true
hitl: false
risk: high
---

# Hooks make state and activity fast

## Description

Hooks from every session reach the core through the silent shim, so state changes and the current activity kind and tool reach the sidebar in well under a second, and a session never shows a hook notice when the core is down.

It delivers the hook path: `events.json`, the POSIX shim, the token-checked ingress with its field whitelist and census, rows H1–H14 of the transition table, the tool-based activity kinds, the debounced poll and the immediate "no decision" for `PermissionRequest`. It covers R2's hook-side membership, R3's fast transitions and R8's "hooks stay silent while the core is down". Story 6 installs the shim for real; story 7 adds `SessionEnd` handling (H15) and tombstones.

## Requirements

1. **The shim is always silent** (R8; C4, AD-27)
   **Given** `~/.agent-hub`-style home missing `hook.token` or `hook.url`, or a core that is down, answers 401 or answers 204
   **When** `agent-hub-hook <Event> <maxTimeSec> <home>` runs with a JSON payload on stdin
   **Then** it exits 0 with empty stdout and stderr in every case, within 1.5 s when the core is down
   **And** the token never appears in the shim's or curl's `argv`.

2. **One event list** (C4; AD-27)
   **Given** `packages/hook-shim/events.json`
   **When** it is read
   **Then** it holds exactly the 11 E01 events with the `async`, `timeoutSec`, `maxTimeSec` and `requiredFields` of the arch-epic's table (`PermissionRequest` synchronous, timeout 30 s, max time 5 s) and no `SubagentStart`/`SubagentStop`.

3. **Ingress accepts only token-carrying hook events** (C5; AD-6, AD-27)
   **Given** the ingress on `127.0.0.1:<hookPort>`
   **When** a request arrives
   **Then** `POST /hook/v1/<Event>` with the right token (compared in constant time) gets 204 before the signal is applied; an event name that differs from `hook_event_name` or invalid JSON gets 400; a bad token 401; any other path 404; a body over 8 MiB 413.

4. **No content gets in** (AD-18; C11)
   **Given** hook payloads carrying a marker string in `prompt`, `tool_input`, `tool_response`, `message` and `last_assistant_message`
   **When** they pass through the ingress and the reducer
   **Then** the marker is absent from `hub.db`, the logs, every event frame and the snapshot; only the `HookMeta` whitelist fields reach the domain.

5. **Outside sessions are dropped** (R2; AD-4)
   **Given** registered roots
   **When** a hook arrives whose `cwd` is outside every root and whose `session_id` the hub does not know
   **Then** it is dropped without being stored or logged
   **And** a hook for a known session is applied whatever its `cwd`.

6. **Discovery through `SessionStart`** (R2; AD-25 row H1)
   **Given** registered proj-a and the dev shim wired through `--settings`
   **When** the harness starts a new session in proj-a
   **Then** it appears in the sidebar as live `idle` within 1 s of the ingress receiving `SessionStart`, well inside R2's 5 s.

7. **Fast state and activity** (R3; AD-25, AD-16)
   **Given** a harness session in proj-a whose hooks go to the dev core through the dev shim, with `Read` and `Edit` pre-allowed and `Bash` not
   **When** it is asked to read a file, edit it and then `touch` a new file with `Bash`, the harness answers the permission prompt with allow after 3 s, and the turn ends
   **Then** the sidebar shows in turn `working`/`thinking`, `working`/`searching` `Read`, `working`/`writing` `Edit`, `working`/`running` `Bash`, `waiting`/`calling_user` with `waitingFor` `permission_prompt`, `working`, then `idle`
   **And** each change reaches the client within 1 s of the ingress receiving the hook.

8. **Permission requests get no decision** (C4; AD-27)
   **Given** a session whose tool needs permission
   **When** its `PermissionRequest` hook reaches the ingress
   **Then** the ingress answers 204 with an empty body at once and the session's own permission prompt proceeds as if no hook existed.

9. **Questions, notifications and the debounced poll** (R3; AD-25)
   **Given** a live session
   **When** `PreToolUse` `AskUserQuestion`, `Notification` `permission_prompt`, `Notification` `idle_prompt` or any other `Notification` arrives
   **Then** the session becomes `waiting`/`question`, `waiting`/`permission_prompt` or `idle` per rows H7, H11, H12, and a poll is brought forward to `max(now + 300 ms, last poll end + 1 s)` (H13).

10. **Order does not matter** (R3; AD-25)
   **Given** every recorded hook sequence
   **When** its hooks are replayed in shuffled order within a 500 ms window
   **Then** the end state equals the in-order end state; a late `Stop`, `PreToolUse` or `UserPromptSubmit` from a finished turn changes nothing; a subagent's `PermissionRequest` makes the session wait until that subagent's next `PostToolUse` (H9, H10); a subagent's `PreToolUse` sets only `lastActivityAt` (H8).

11. **Hooks before the poll** (R2, R3; AD-25)
    **Given** a session the hub does not know, or one that is not live
    **When** a hook other than `SessionEnd` arrives with a live `x-agent-hub-pid`
    **Then** the session is created or revived as live `idle` with `origin` `unknown` before the hook's own row applies (H3, H5), the next poll row sets `origin` (P4), and a hook whose PID is dead only sets `lastActivityAt` (H4)
    **And** a poll that started within 1 s of the last state-changing hook never moves the state back (P7).

12. **Census and health** (C15; AD-35)
    **Given** hooks of several events
    **When** they are received
    **Then** the union of top-level field names per event is persisted in `meta.hook_field_census` (names only), `health.lastHookAt` follows the last hook, and the sidebar shows the health banner when sessions are live and no hook has arrived for 10 minutes.

13. **Hook fixtures from agent-hub's own sessions** (C15; AD-36)
    **Given** the harness and the dev ingress in record mode
    **When** fixtures are recorded
    **Then** `packages/core/fixtures/claude-2.1.333/` gains hook payloads with field names and metadata values kept and every content field replaced by `"<redacted>"`, for every E01 event the harness can provoke, and the poll's `waitingFor` value during `AskUserQuestion` is recorded (OQ-E01-3).

14. **Verification**
    Shim tests (Vitest spawning `sh`) cover criterion 1; ingress tests cover 3–5; reducer unit tests cover H1–H14 and the shuffled replays; one harness-driven check runs criteria 6, 7 and 8.

## Constraints

- `~/.claude/settings.json` is never written by this story or its tests; the harness passes the dev hooks with `--settings`. The real hook block arrives only through `agent-hub install` run by the user (story 6).
- Test fixtures come only from agent-hub's own sessions under `sandbox/e2e/` (C15).
- No session content in logs or the store (C11, AD-18); the whitelist is the only path into the domain.
- Never read or change tracked files in other folders under `~/Projects/`.
- Command hooks only, never `http` hooks (C4).
- The web client holds no hub logic (INV-1): activity kind and tool come from the core.

## Boundaries

- Must not add: `SessionEnd` state effects, tombstones and the ended/asleep split (story 7). Until then `SessionEnd` is accepted and counted in the census and the poll's X1 makes the session asleep.
- Must not change: the poll rows of story 4, except where the transition table ties them to hooks (P4 origin, P7 grace).
- Must not hold a `PermissionRequest` or return any decision body (E03).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md, section Requirements (R2, R3, R8), Constraints (C3, C4, C5, C9)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Codebase grounding (hook payload fields), Internal seam (`HookMeta`), Hook shim protocol (AD-27), Session state machine (rows H1–H14, P4, P7, worked cases), Activity kind (AD-16 table), Startup, reconcile and sleep detection (debounced poll), Verification gates (shim, adapter fixtures), Open questions (OQ-E01-3, OQ-E01-6), Invariants and decisions (AD-25, AD-27)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml, schemas `Activity` (`tool`), `Session` (`origin` `unknown`, `waitingFor`), `Health.lastHookAt`
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections AD-5, AD-6
- spike — spikes/hook-probe/README.md and spikes/launch-probe/README.md (field names, shim model, parking behaviour)

## Notes

- Assumption: a core that finds no `hook.token` in its home creates one (mode 0600) so dev and end-to-end homes work; `agent-hub install` (story 6) creates it for the real home and reuses an existing one.
- Open question: OQ-E01-6 — `PostToolUseFailure`, `PermissionDenied`, `StopFailure`, `Notification` `idle_prompt` and plugin-session `PostToolUse` were never observed; record the ones the harness can provoke and list the rest in the plan for doctor's census (story 11).
- High risk: beyond the criteria, a reviewer runs one real `claude -p` turn with the dev shim and the dev core stopped, with `--include-hook-events`, and checks the stream holds no hook error or notice.
