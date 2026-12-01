---
id: 4
type: story
title: "Continue a session from history"
parent: epic-steer-and-launch
covers: [R2, R5]
after: [3, '1.8', '1.9']
refined: true
hitl: false
risk: medium
---

# Continue a session from history

## Description

The user continues an asleep or ended session from the project history, or by writing to it, in a new session host that keeps its conversation, and the hub refuses while anything live holds it and warns when another process writes to it.

It delivers `sessions.continue`, the holder guard, the `continued_in_hub` and `second_writer` warnings with row HL6, and "Continue" on history items and asleep sessions ("Open" is story 1). It covers R5 and R2's "a message to an asleep session is a continue request".

## Requirements

1. **Same session, same history** (R5; AD-42)
   **Given** a hub-launched sandbox session that answered "remember the word KIWI" and was stopped
   **When** the client sends `sessions.continue {sessionId, text: "Which word did I ask you to remember?"}`
   **Then** it is accepted, a new host runs with the session's recorded working directory, the session keeps its `sessionId`, `holder` becomes `host`, the origin stays as it was, and the reply names KIWI.

2. **From history** (R5; AD-26)
   **Given** a session listed only in a registered project's history (an asleep harness session started outside the hub)
   **When** the user presses "Continue" on the history item and sends text
   **Then** the session continues as in criterion 1 and returns to the sidebar.

3. **Writing to an asleep session** (R2; AD-9)
   **Given** an asleep session open in the conversation panel
   **When** the user writes in it
   **Then** the panel offers "Continue" with that text instead of sending a message, and `sessions.sendMessage` on it is rejected `session_not_live`.

4. **Refused while held** (R5; AD-42)
   **Given** a live harness session, a session with a live fixture Swttch registry entry, and a session whose host socket is alive
   **When** `sessions.continue` is sent for each
   **Then** each is rejected `session_live` with the holder in `details`, and no host is started.

5. **Plugin-origin warning** (R5; AD-9, AD-42)
   **Given** an asleep session with `origin: plugin` and no registry entry
   **When** it is continued in the hub
   **Then** the session carries `warning: continued_in_hub` while its host lives, the panel shows "Do not continue this session in PhpStorm while the hub holds it", and the warning clears when the host exits.

6. **Second writer detected** (AD-43 row HL6; spike e)
   **Given** a host-held sandbox session
   **When** a terminal runs `claude -p --resume <id>` on it
   **Then** the session shows `warning: second_writer` within 5 s of that process's `SessionStart` hook or poll row, the hub stops neither process, and the warning clears once that process is gone.

7. **Gone transcripts** (AD-42)
   **Given** a session whose transcript was deleted or whose recorded working directory is no longer under its registered root
   **When** it is continued
   **Then** it is rejected `transcript_unavailable` or `session_not_found` and no host is started.

8. **Verification**
    Guard tests cover criterion 4 with fixture registry entries and fake host sockets; reducer tests cover HL6 and the warning lifecycle; a sandbox run with the real CLI covers 1, 3 and 6; a web test covers 2, 3 and 5.

## Constraints

- The hub never creates a second writer: continue checks not live, no registry entry and no host socket in one step (C6, AD-42).
- The plugin route's `release` and `start_session` actions are not used (C1, C6).

## Boundaries

- Must not change: E01 history listing and removal rules (story 1.9); a continued removed session returns to the roster by E01 row R1.
- Must not add: automatic continue of any kind (INV-6).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/epic-steer-and-launch.md, section Requirements (R2, R5), Constraints (C1, C3, C6)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md, sections Codebase grounding (second writer), Continue from history (AD-42), Router table (not-live row), Reducer additions (row HL6), Web client additions; AD-42, AD-43
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml, path `sessions.continue`; schema `SessionAdditions` (`warning`)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, section Roster, removal and history (AD-26)
- spike — spikes/e02-probe/README.md (resume keeps the session id; second writer not refused)
