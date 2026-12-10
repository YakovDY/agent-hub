---
id: 4
type: story
title: "Sessions appear and track state by polling"
parent: epic-session-roster
covers: [R1, R2, R3]
after: [3]
refined: true
hitl: false
risk: high
---

# Sessions appear and track state by polling

## Description

Every Claude Code session under a registered root appears in its project group by itself with its state from `claude agents --json`, and a session outside the roots is never shown or stored; a project's colour shows on its sessions and removing the project takes them off.

It builds the roster reducer's poll path (rows P1–P9, X1, X2), membership, the state-derived part of the activity table, process liveness through `kill(pid, 0)`, and the sidebar's session rows. It also owns the `e2e/` workspace with the stream-json harness (AD-36) and the fixture recorder for `agents --json` rows, which stories 5, 7, 8, 9 and 11 reuse. Story 5 adds the hook path on the same reducer.

## Requirements

1. **Discovery under registered roots only** (R2; AD-4, AD-34)
   **Given** `sandbox/e2e/proj-a` and `sandbox/e2e/proj-b` registered and `sandbox/e2e/outside` not
   **When** the harness starts one stream-json `claude` session in each folder
   **Then** the proj-a and proj-b sessions arrive as `session.added` and appear in the snapshot by the next poll (at most 15 s while no session is busy, 4 s while one is), each under its project; the 5 s bound comes with the hook path (story 5)
   **And** the `outside` session never appears in any snapshot, event, `hub.db` row or log line.

2. **Subfolders belong to their root** (R2; AD-34)
   **Given** a registered root
   **When** a session starts in a subfolder of it
   **Then** it joins that project with `relativeCwd` set to the subfolder path, and its `projectId` stays fixed even if its later `cwd` differs.

3. **State from the poll** (R3; AD-25)
   **Given** a known live session
   **When** a poll row reports `status` `busy`, `waiting` or `idle`
   **Then** the session's `state` becomes `working`, `waiting` (with `waitingFor` the snake_case of the row's `waitingFor`) or `idle`, and `session.updated {session}` carries the full object
   **And** an unknown `status` gives `idle` when the session is created or revived (P1, P3) and changes nothing otherwise (P8), recording the value for doctor.

4. **Every poll row of the transition table** (R3; AD-25)
   **Given** the reducer and recorded or hand-built `agents --json` rows
   **When** each of rows P1–P9 is applied, including a poll that started within 1 s of the last state-changing hook signal (P7) and two rows with one `sessionId` (P9)
   **Then** the result matches the arch-epic's transition table for that row.

5. **Gone sessions fall asleep** (R3; AD-3, AD-25)
   **Given** a live session
   **When** two successful polls in a row miss it, or one misses it and `kill(pid, 0)` fails
   **Then** it becomes not live and `asleep` (or `ended` when its `endReason` is `clear`, `logout` or `prompt_input_exit`), on one row keyed by `sessionId`
   **And** failed polls never count, and while polls fail a session whose PID fails `kill(pid, 0)` on two liveness ticks in a row becomes not live the same way (X2).

6. **Poll cadence and health** (R2, R3; C3, amended AD-4)
   **Given** registered sessions
   **When** any is `working` or `waiting`
   **Then** the next poll starts 4 s after the last one started, otherwise 15 s, with one poll in flight at a time and a 4 s timeout
   **And** two failed or timed-out polls in a row set `health.agentsPoll` to `failing` (emitting `health.updated`) and the sidebar shows the health banner; the next success sets `ok`.

7. **Origin and title from the poll** (R3; AD-25)
   **Given** a session first seen by a poll row
   **When** it is created
   **Then** `origin` is `background` for `kind=background`, else `cli`, `title` comes from the row's `name` while `title` is null, and `pid`, `backgroundId`, `backgroundState` follow each row.

8. **Activity without hooks** (R3; AD-16)
   **Given** sessions in each state with no open tool
   **When** the snapshot is read
   **Then** `activity.kind` is `sleeping` for `asleep`, `idle` for `ended` and `idle`, `calling_user` for `waiting` and `thinking` for `working`, `activity.tool` is null, and `activity.since` resets only when the kind or tool changes.

9. **Sidebar rows** (R3; AD-21)
   **Given** sessions in two projects
   **When** the sidebar shows them
   **Then** each row has a bar in its project's colour, the title or else a short `sessionId`, a state chip, the activity kind with tool and a "since" that ticks every 15 s, and an origin glyph, ordered `waiting`, `working`, `idle`, `asleep`, `ended`, then by `lastActivityAt`
   **And** a title that looks like HTML is shown as literal text.

10. **Project colour and removal reach sessions** (R1)
    **Given** live harness sessions in proj-a and proj-b
    **When** the user recolours proj-a and then removes proj-b
    **Then** every proj-a row shows the new colour within 1 s, and the proj-b session leaves the sidebar through `session.removed {reason: "project_removed"}` and is no longer stored.

11. **Fixtures from agent-hub's own sessions** (C15; AD-36)
    **Given** the harness running sessions under `sandbox/e2e/`
    **When** `e2e/src/record-fixtures.ts` records `agents --json` rows for Claude Code 2.1.333
    **Then** it writes to `packages/core/fixtures/claude-2.1.333/` only rows whose `cwd` is under agent-hub's `sandbox/`, and a recorder input holding a row from another folder writes nothing for that row.

12. **Verification**
    Reducer unit tests cover P1–P9, X1, X2 and membership; poller tests use a fake `claudeBin` script; one harness-driven check runs criteria 1 and 10; the store holds only the metadata columns of the arch-epic's `sessions` table.

## Constraints

- Never read or change tracked files in other folders under `~/Projects/`. `claude agents --json` lists every session on the Mac; rows outside registered roots are dropped in memory on arrival and never stored, logged or recorded (AD-4).
- Test fixtures come only from agent-hub's own sessions (C15); the harness runs only under `<repo>/sandbox/e2e/`.
- No session content in logs or the store (C11, AD-18).
- `~/.claude/sessions/*.json` is never read (C3).
- The web client holds no hub logic (INV-1): state, activity, colour and membership come from the core; the client only orders and renders rows.
- The harness passes its own `--settings` file; it never edits `~/.claude/settings.json`, which changes only through `agent-hub install` run by the user.

## Boundaries

- Must not add: hook-driven transitions or tool-based activity kinds (story 5), plugin origin and holder (story 8), removal, un-removal row R1 and the roster window (story 9), `SessionEnd` handling and reconcile (story 7).
- Must not change: project commands and their events (story 3) beyond the cascade proven in criterion 10.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md, section Requirements (R1, R2, R3), Constraints (C2, C3, C9, C15)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Internal seam: signals into the roster reducer (AD-25), Field lists (Session, Activity, Health), Session state machine (AD-25: rows P1–P9, X1, X2, membership), Activity kind (AD-16 table), Startup, reconcile and sleep detection (poll scheduling), Web client (E01 sidebar) (session row, banner), Verification gates and end-to-end check (adapter fixtures), Invariants and decisions (AD-25, AD-34, AD-36)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml, schemas `Session`, `Activity`, `SessionState`, `ActivityKind`, `Origin`, `Health`, `Snapshot.sessions`, events `session.added`, `session.updated`, `health.updated`
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections AD-3, AD-4 (amended cadence), AD-16

## Notes

- Assumption: liveness through `kill(pid, 0)` lives in `adapters/process-probe` from this story, because rows X1 and X2 need it; story 8 adds the `ps` process-tree CPU sampling to the same adapter.
- Assumption: the fixture recorder and harness start here, the first story needing real `agents --json` rows; story 5 extends recording to hook payloads, story 8 to registry entries, story 9 to `listSessions` output.
- High risk: beyond the criteria, a reviewer runs the dev core for 10 minutes beside real work on the Mac and checks `hub.db` and the logs hold no `cwd` outside the registered sandbox roots.
