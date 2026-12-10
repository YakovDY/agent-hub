---
id: 7
type: story
title: "Statuses come back right after restart and wake"
parent: epic-session-roster
covers: [R3, R4]
after: [5, 8]
refined: true
hitl: false
risk: medium
---

# Statuses come back right after restart and wake

## Description

After a core start, a killed core or a Mac wake, the core re-reads every source and shows each session in its live state or asleep within 5 s, keeps a parked-and-resumed session as one row, and never sends input to, launches or resumes an agent.

It delivers R4's recovery and R3's "a parked session shows asleep and keeps one row": the reconcile on start and wake, the boot order, `SessionEnd` handling (row H15) with tombstones (the tombstone guard of H4, P2), and the dev-only clock-jump route. The reconcile calls story 8's registry rescan and probe and leaves a step for closing or censoring open waits, which story 10 fills.

## Requirements

1. **Boot order** (R4; AD-28, AD-17)
   **Given** a stored roster
   **When** the core starts
   **Then** it opens and migrates the store, binds the hook ingress (hooks are accepted from here), runs `reconcile(start)`, and only then binds the API and the admin socket, so the first snapshot served already reflects the reconcile and carries `core.reconciledAt`.

2. **Restored after a killed core** (R4; C10)
   **Given** harness sessions that are `working`, `idle` and parked
   **When** the dev core is killed with `kill -9` and started again
   **Then** within 5 s of `/api/meta` answering, each session with a live process shows its live state and each without one shows `asleep`, and clients reconnecting with the old epoch get `resync {reason: "epoch_changed"}`.

3. **Reboot case** (R4; AD-25)
   **Given** stored live sessions whose processes are gone
   **When** the reconcile poll succeeds and does not list them
   **Then** each becomes `asleep` (or `ended` when its `endReason` is in the ended set) at once, without waiting for a second poll.

4. **Reconcile with a failing poll** (R4; AD-17)
   **Given** `claude agents --json` failing or timing out
   **When** the reconcile runs
   **Then** it tries once more after 300 ms, sets `health.agentsPoll` to `failing`, keeps stored states, finishes within 5 s, and absence detection falls to the liveness ticks (X2).

5. **Wake** (R4; AD-28)
   **Given** a running core and connected clients
   **When** the wall clock jumps more than 30 s ahead of the monotonic clock (unit test with an injected clock; `POST /admin/v1/debug/clock-jump {ms: 60000}` in dev)
   **Then** `reconcile(wake)` starts within 1 s, event frames are held (still numbered) until it ends, clients receive `resync {reason: "reconcile"}`, and statuses are right within 5 s
   **And** the debug route answers 404 unless `AGENT_HUB_DEV=1`.

6. **SessionEnd decides asleep or ended** (R3; C2, AD-25)
   **Given** a live session
   **When** `SessionEnd` arrives with `reason` `clear`, `logout` or `prompt_input_exit`, or with `other`, `resume` or no reason
   **Then** it becomes not live and `ended`, or `asleep`, with `endReason` set and its open tools cleared
   **And** for 10 s afterwards late hooks of the old process (H4) and poll rows with the old PID (P2) do not revive it.

7. **A parked session keeps one row** (R3; AD-3)
   **Given** a harness session in proj-a
   **When** the harness closes its stdin (parking it) and later resumes it with `--resume <id>` under a new PID
   **Then** it shows `asleep` with `endReason` `other`, then `idle` or `working` on the same row with the same `sessionId`; two rows never appear.

8. **The hub never touches agents** (R4; INV-6, C10)
   **Given** criteria 2, 5 and 7 have run
   **When** the harness stream logs are read
   **Then** every user message in them was sent by the harness; the hub sent none, launched nothing and resumed nothing.

9. **Verification**
   Unit tests cover H15, tombstones (H4, P2), reconcile ordering and wake detection with an injected clock; one harness-driven check runs criteria 2, 5, 7 and 8 against a dev core.

## Constraints

- The reconcile never sends a message, launches or resumes anything (C10, INV-6).
- Never read or change tracked files in other folders under `~/Projects/`.
- Test fixtures come only from agent-hub's own sessions (C15).
- No session content in logs or the store (C11, AD-18).
- Ordering (grace, tombstones, debounce) uses monotonic time; wall time is for display and storage only (AD-28).
- `~/.claude/settings.json` is not touched; the harness passes `--settings`.

## Boundaries

- Must not change: the transition rows of stories 4, 5 and 8 other than H15, the H4 tombstone guard and P2.
- Must not add: wait metrics or `core.reconcile` records (story 10 adds them in the reconcile's wait step and at its end).
- Must not add: the roster window filter (story 9).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md, section Requirements (R3, R4), Constraints (C2, C10)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Session state machine (H4, H15, P2, X1, worked cases), Startup, reconcile and sleep detection (AD-28, AD-17), Local admin socket (AD-29, `debug/clock-jump`), Event stream (held frames, `resync`), Open questions (OQ-E01-2), Invariants and decisions (AD-25, AD-28, AD-31)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml, schemas `ControlFrame` (`resync` reasons), `Snapshot.core.reconciledAt`, `Session.endReason`, `EndReason`
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections AD-3, AD-17

## Notes

- Open question: OQ-E01-2 — the `SessionEnd.reason` the plugin sends when parking is expected to be `other`; record it from a harness fixture. Any value outside the ended set already maps to `asleep`.
- Assumption: a real Mac sleep and wake and a real login start are checked by the user in story 11's manual acceptance; this story proves them with the injected clock, the debug route and a killed core.
