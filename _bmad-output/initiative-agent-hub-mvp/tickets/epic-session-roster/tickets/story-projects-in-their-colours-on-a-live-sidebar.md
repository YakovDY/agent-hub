---
id: 3
type: story
title: "Projects in their colours on a live sidebar"
parent: epic-session-roster
covers: [R1, R7]
after: [2]
refined: true
hitl: false
risk: medium
---

# Projects in their colours on a live sidebar

## Description

The user registers, recolours, renames and removes project directories in the sidebar, which shows each project group in its palette colour from the core's snapshot and stays current over the event stream, catching up after a dropped link.

It delivers R1's project part (sessions under a project arrive with story 4, which also proves that a colour change and a project removal reach the sessions) and R7's catch-up part: the snapshot, the ring buffer, resume and resync, and the web client's one store that follows the snapshot-then-resume order.

## Requirements

1. **Register a project** (R1; AD-34, AD-16)
   **Given** a paired sidebar and an existing directory that overlaps no registered root
   **When** the user registers it in `/settings` by absolute or `~`-prefixed path, with or without a name
   **Then** `projects.register` is accepted with a `Project` whose `rootPath` is the realpath, `name` defaults to the directory's basename and `color` is the first unused palette colour (`#E5484D` for the first project)
   **And** every connected client receives `project.registered {project}` and shows a project group with the colour bar, the name and a session count of 0.

2. **Palette assignment** (R1; AD-34)
   **Given** all 12 palette colours in use
   **When** a 13th project is registered
   **Then** it gets the least-used palette colour with the lowest index
   **And** `projects.update` accepts any upper-case `#RRGGBB`, and a lower-case or malformed colour is rejected with `color_invalid`.

3. **Bad paths are refused** (R1; AD-34)
   **Given** a paired client
   **When** it registers a missing path, a file, `/`, `$HOME` itself, a path already registered, or a path inside or above a registered root
   **Then** the command is rejected with `path_not_found`, `path_not_directory`, `path_forbidden`, `path_already_registered` or `path_overlaps` and nothing is stored.

4. **Rename and recolour** (R1; C9)
   **Given** two connected clients showing project P
   **When** one changes P's name or colour
   **Then** `project.updated {project}` reaches both and both show the new name and colour within 1 s.

5. **Remove a project** (R1)
   **Given** project P with stored session rows (seeded in the test store)
   **When** the user removes P
   **Then** the core emits one `session.removed {sessionId, projectId, reason: "project_removed"}` per roster session of P, then `project.removed {projectId}`, and deletes P and its session rows
   **And** nothing outside `hub.db` changes, and registering the same path again creates a new `projectId`.

6. **Snapshot** (R7; C7)
   **Given** registered projects
   **When** a paired client calls `GET /api/v1/snapshot`
   **Then** it gets `epoch`, the `seq` of the last event folded in, `generatedAt`, `core {version, startedAt, reconciledAt}`, `health`, `projects` and `sessions`, valid against the contract.

7. **Catch-up after a dropped link** (R7; AD-31)
   **Given** a client that applied events up to `seq` S and lost its socket while two projects changed
   **When** it reconnects with `resume {epoch, S}`
   **Then** it receives the missed events in order, `ready.replayed` is 2 and no `resync` is sent
   **And** a `resume` older than the ring buffer (2,000 events or 15 minutes) gets `resync {reason: "gap"}`, a `resume` from an older epoch gets `resync {reason: "epoch_changed"}`, and after reloading the snapshot the client shows the current state.

8. **Connection banner** (R7; AD-21)
   **Given** the sidebar
   **When** the socket is connecting, reconnecting, resyncing, or has received no frame for 60 s
   **Then** the banner shows `connecting`, `reconnecting (n)`, `resyncing` or `stale`, and disappears once `ready` arrives.

9. **Verification**
   Unit tests cover palette assignment and the path rules; ring-buffer tests cover replay, gap and epoch change; contract tests cover the three commands with every error code and the snapshot; the web API layer parses with `@agent-hub/contract`.

## Constraints

- Never read or change tracked files in other folders under `~/Projects/`: registering a path checks only that it exists and is a directory (realpath and stat); nothing inside it is read or written.
- No session content in logs or the store (C11, AD-18).
- The web client holds no hub logic (INV-1): it sends commands and renders the core's projects, colours and rejection codes; it never validates paths or picks colours itself.
- Projects are registered and removed only through API commands; no CLI project command (AD-34).
- Tests use a temp `AGENT_HUB_HOME` and directories under agent-hub's own git-ignored `sandbox/`.

## Boundaries

- Must not add: sessions in the snapshot from any source (story 4).
- Must not change: pairing, tokens and the socket's auth and close codes (story 2).
- Must not delete or alter anything in Claude Code's data when a project is removed.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md, section Requirements (R1, R7), Constraints (C7, C9, C12)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections API v1 endpoints, Error codes, Field lists (Project, Snapshot, Health), Event stream (AD-31: ring buffer, client order), Roster, removal and history (`projects.remove`), Web client (E01 sidebar) (`/`, `/settings`, banner, state), Invariants and decisions (AD-31, AD-34)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml, `/api/v1/snapshot`, `/api/v1/commands/projects.register`, `/api/v1/commands/projects.update`, `/api/v1/commands/projects.remove`, schemas `Project`, `Color` (palette order), `Snapshot`, `Health`, `EventEnvelope` (`project.*`, `session.removed`), `ControlFrame` (`ready`, `resync`)

## Notes

- Assumption: until story 4 runs, `snapshot.sessions` is always empty and `health` carries its defaults (`agentsPoll` `ok`, `swttch` `absent`, `history` `ok`, null times); later stories fill them.
