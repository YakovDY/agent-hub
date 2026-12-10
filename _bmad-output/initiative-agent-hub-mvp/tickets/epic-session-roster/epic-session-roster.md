---
type: epic
title: "Session roster"
parent: initiative-agent-hub-mvp
covers: [R1]
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - docs/decisions.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml
after: []
refined: true
risk: medium
---

# Session roster

## Description

E01, the first epic: it delivers the core, its interface and the sidebar, the base every later epic builds on. The hub shows the sessions of registered projects however they were started, with live status and activity (asleep included), restores statuses after a hub restart or Mac wake, lets the user remove a session and keeps the session history. Detail comes from the [PRD epic map](../../prd-agent-hub-mvp/prd-agent-hub-mvp.md#e01--session-roster) and the [architecture spine](../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md#capability-map); the final [E01 arch-epic](arch-epic-session-roster/arch-epic-session-roster.md) and its [contract](arch-epic-session-roster/contract.yaml) settle what the spine deferred and bind every story.

## Outcome

At the desk the user sees every agent in the registered projects, its state and what it is doing, in one sidebar that stays right across hub restarts and Mac sleep, without opening PhpStorm to check (moves OKR-2 and OKR-4; lays the ground for OKR-1).

## Requirements

- R1 (parent R1; PRD Shared nouns: Project; AD-16): Projects — the user registers a project directory in the hub and removes it; each registered project gets a colour from a fixed palette that the user can change. Met when a registered project shows in the sidebar in its colour, a colour the user changes shows on all its sessions, and removing it takes its sessions off the roster.
- R2 (parent R1; PRD E01 saved note 2; AD-3, AD-4): Discovery — any Claude Code session whose working directory is a registered project root or under it appears in the roster by itself, whether started in PhpStorm, a terminal, in the background or by the hub, with no per-session step; a session outside the registered roots is never shown or stored. Met when agents started in PhpStorm in two registered projects appear within 5 s and one started in an unregistered folder never appears.
- R3 (parent R1; PRD Shared nouns: Session, Activity; AD-3, AD-16): Live status and activity — each session shows its state (working, waiting for the user, idle, asleep, ended) and its activity kind (thinking, writing, searching, running, calling the user, idle, sleeping) with since-when and current tool, grouped by project in the project's colour; a session the plugin parks shows asleep, not ended, and keeps one row across PID changes. Met when each state and activity change (kind, since-when, current tool) reaches the sidebar within 5 s and a session parked and resumed by the plugin keeps a single row.
- R4 (parent R1; PRD E01 saved note 1; AD-1, AD-17; arch-epic AD-26): Start at login and recovery — the core starts at Mac login without needing a network, the tunnel, PhpStorm or any running agent; after start, a core restart or a Mac wake it restores the status of every session in the registered projects' roster window within 5 s (a session inactive for over 48 h is restored into history (R6), not the sidebar), showing agents that have not finished their work in their live state, or asleep when their process is gone (AD-3), and it never messages, launches or resumes an agent while doing so. Met when statuses are right within 5 s of the core being up after a login and after a killed core, and within 5 s of wake after a Mac sleep, and no agent received input from the hub.
- R5 (parent R1; PRD E01 saved note 3; AD-3): Remove from the hub — the user removes a finished or unneeded session from the roster; it stays off the roster unless it becomes live again, and removing never touches the agent, its process or its transcript. Met when a removed session leaves the sidebar, returns only after it is resumed (e.g. in PhpStorm), and its transcript is unchanged.
- R6 (parent R1; PRD E01 saved note 4; AD-4; UQ-8): Session history — for each registered project the user sees the past sessions that are not live (ended, asleep and removed ones), back as far as Claude Code keeps transcripts (90 days), as the list E02 continues a session from. Met when the history of a registered project shows a removed and an ended session with title and last-activity time.
- R7 (parent R1; PRD OQ-1; AD-11, AD-12, AD-21): Core interface and paired clients — everything the sidebar shows and does goes through the core's versioned interface, and the Mac sidebar is a paired client like any later device: the first device is paired from the Mac terminal with a one-time code, a caller without a paired key is refused even from loopback, a revoked device loses access at once, and a client that reconnects catches up without missing a change. Met when an unpaired loopback request is refused, a paired sidebar shows the roster, a revoked device is cut off, and a sidebar reconnecting after a dropped link shows the current state.
- R8 (parent R1; AD-1, AD-5; UQ-3): Install and uninstall — one install command, run by the user, prints what it will change and then sets up the hub at user level (the `agent-hub` hook block in `~/.claude/settings.json`, the LaunchAgent, `~/.agent-hub/`), leaving other hooks untouched and keeping a backup; uninstall removes all of it; while the core is down the hooks stay silent in every session; nothing is written into a client project. Met when install then uninstall restore `~/.claude/settings.json` to its pre-install content, a session run with the core stopped shows no hook notice, and no registered project's `git status` changes throughout.
- R9 (parent R1; spine Structural seed: pre-ship gates): Drift check — a doctor command checks the Claude Code and plugin signals E01 relies on (`claude agents --json` fields, hook field names, plugin `capabilities`) against the installed versions and reports drift; later epics add their own checks. Met when doctor passes on the installed Claude Code and Swttch versions and reports a deliberately renamed field as drift.
- R10 (parent R1; PRD OKR-4; AD-22): Freshness instrumentation — the core records, per event type, the time of the source change and the time the change left the interface, readable through the interface on each release. Met when a read shows the delay per event type against the 5 s Passable band.
- R11 (parent R1; PRD OKR-2; AD-22; arch-epic AD-33): Wait-time baseline instrumentation — the core records when each session starts and stops waiting for the user, so the OKR-2 baseline is measured in E01's first week of use; a wait is every `waiting` episode, whatever it waits for (permission, question, `input_needed`), and the `idle` state after a finished turn is not a wait. Met when the weekly read gives that week's median wait.
- R12 (parent R1; PRD OKR counter-metrics; spine Structural seed: operational envelope; AD-22): Hub load instrumentation — the core samples its own CPU and memory every minute, readable weekly. Met when the weekly read shows the hourly CPU average and RSS.

## Constraints

- C1 (AD-1): One core process, `agent-hub-core`, runs as a per-user LaunchAgent (`RunAtLoad`, `KeepAlive`); a single-instance lock (exclusive hook-port bind plus a lock file) refuses a second copy; startup succeeds with no network, tunnel, PhpStorm or agents.
- C2 (AD-3): A session's identity is Claude Code's `sessionId`; PID, registry entry and background short id are changing attributes; a session with no process is `asleep` unless its last `SessionEnd.reason` is `clear`, `logout` or `prompt_input_exit` (then `ended`); `removed` is a hub-only flag; subagents are keyed by `(sessionId, agent_id)`.
- C3 (AD-4): One precedence order — `claude agents --json` is authoritative for liveness and waiting state, hooks give fast transitions, the Swttch registry says who holds a session, SDK `listSessions({dir})` gives history; membership is realpath equal to or under a registered root; poll every 4 s while any session is live and not idle, else 15 s (spine AD-4 as amended 2026-12-01), plus a debounced poll 300 ms after attention-related hooks; a poll older than the last hook never moves state back; sessions outside registered roots are dropped on arrival; `~/.claude/sessions/*.json` is never read.
- C4 (AD-5): Hooks are `command` hooks only, all calling the `agent-hub-hook` shim, which exits 0 silently on any failure; all `async: true` except `PermissionRequest` (its timeout is E03's); the installer owns the whole `agent-hub` hook block as a unit with a backup; events live in the one list `packages/hook-shim/events.json`; no `http` hooks.
- C5 (AD-6): Two listeners on `127.0.0.1` only — the interface API (default 47800) and the hook ingress (default 47801); the hook ingress accepts only hook events carrying the token from `~/.agent-hub/hook.token` (mode 0600) and returns only hook responses; only the interface API may later sit behind a tunnel.
- C6 (AD-8): Only the Swttch adapter reads `~/.claude-code-gui/cli-registry/` and calls the control route, enabling only actions `capabilities` lists; a missing or failing registry or route degrades to official channels without losing discovery; the hub never starts, resumes or writes to a CLI the registry says a live plugin backend holds, except through that backend's route; the plugin's own remote access stays off.
- C7 (AD-11): Interface API v1 — JSON queries and idempotent commands (`commandId`) under `/api/v1`, one WebSocket `/api/v1/events` with `{epoch, seq, type, at, data}` and replay-or-`resync` on reconnect, `GET /api/meta`, additive-only changes inside v1, schema in `packages/contract`.
- C8 (AD-12): Every interface authenticates with a paired device key (WebCrypto ECDSA P-256, non-extractable); one-time pairing code (QR and text, single use, 5 min); nonce-signed short-lived token (12 h); no loopback exemption; revoking closes sessions at once; the first device is paired from the Mac terminal.
- C9 (AD-16): The core derives `activity.kind` (`thinking`, `writing`, `searching`, `running`, `calling_user`, `idle`, `sleeping`) with `activity.since` and the current tool name from one mapping table; each project's `color` comes from a fixed 12-colour palette at registration and is editable; sessions carry the project id, not a colour copy.
- C10 (AD-17): A full reconcile runs on start and on a wall-clock jump of more than 30 s, before fresh events are served, then sends `resync` to clients; it never sends a message, launches or resumes; statuses are restored within 5 s of the core being up.
- C11 (AD-18): One SQLite store at `~/.agent-hub/hub.db` (directory mode 0700), migrations in `packages/core/migrations`, owned by the core; metadata only — never message text, tool input or output, or file contents; logs follow the same rule.
- C12 (AD-21): One TypeScript web client, built to static files and served by the core at `/`, installable as a PWA from `http://localhost:47800`; E01's layout is the desktop sidebar.
- C13 (AD-22): Every OKR number comes from events recorded through `domain/metrics`; the E01 arch-epic fixes the metrics schema, which later epics extend additively (answer origin for OKR-1 arrives with E02 and E03).
- C14 (AD-23): TypeScript on Node 26 LTS in one npm-workspaces repo, versions per the spine's Stack table; the POSIX `sh` + `curl` hook shim is the only non-TypeScript piece.
- C15 (spine Consistency conventions): Ids, UTC time, naming, error envelope, content-free JSON-line logs, secrets under `~/.agent-hub/` with mode 0600, `~/.agent-hub/config.json`, and adapter fixtures recorded only from agent-hub's own sessions.
- C16 (parent C1–C7): The initiative's constraints bind E01, notably loopback-only binding (spine AD-13) and no content flowing between sessions (spine AD-20).
- C17 (arch-epic AD-24…AD-36, contract.yaml): The E01 arch-epic's decisions, transition table, field lists, event types, store schema and API contract bind every story; the CPU of the `claude agents --json` poll children counts toward the hub's ≤5% load budget (arch-epic OQ-E01-1, amended spine AD-4).

## Done when

- Agents started in PhpStorm in two registered projects appear with the right status within 5 s (OKR-4 Passable), and are still right within 5 s after the core restarts (PRD E01).
- After a login statuses are right within 5 s of the core being up, and after a Mac sleep within 5 s of wake; asleep agents show as asleep, and no agent received input from the hub (INV-6).
- With the plugin registry hidden or its route failing, discovery and status still work through official channels; with the core stopped, no session shows a hook notice; doctor passes on the installed versions and reports a deliberately renamed field as drift.
- An unpaired loopback call to the interface is refused; the paired sidebar shows the roster grouped by project colour; remove and history behave as R5 and R6 state; install then uninstall restore user config, and no registered project's `git status` changes.
- Freshness per event type, wait start and end, and hub CPU and RSS are recorded and readable; with 10 live sessions the hourly CPU average, core plus poll children, is ≤5% of one core and RSS ≤300 MB.
- All of the above pass as the spine's pre-ship gates: contract tests, adapter fixture tests for the installed Claude Code and Swttch versions, and a scripted end-to-end check on this Mac in agent-hub's own sandbox folder.

## Boundaries

- Belongs to E02 (epic-steer-and-launch): the conversation stream, messages, interrupt, shared artifacts, launching an agent, continuing a session from history (E01 only lists the history), the session host and the MCP share server.
- Belongs to E03 (epic-attention-and-approvals): highlighting waits as attention requests, answering questions and approving permissions, holding `PermissionRequest`; E01 shows "waiting for the user" as a session state only.
- Belongs to E04 (epic-subagent-watchdog): the subagent tree, silence detection, the status ask and the stuck flag.
- Belongs to E05 (epic-meadow-view): the meadow; E01 only exposes activity kind and project colour as core data.
- Belongs to E06 (epic-remote-interfaces-and-mobile-app): the tunnel, the phone layout and push; E01 binds loopback only, though its pairing works for any device.
- Must not change: tracked files in any client project; hooks in `~/.claude/settings.json` outside the `agent-hub` block.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md, section Requirements (R1)
- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, sections Epic map (E01 — Session roster, incl. Saved for this epic), OKRs (OKR-2, OKR-4, counter-metrics), Shared nouns and seams, Journeys (UJ-1 steps 1, 2, 5, 6)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Invariants and decisions (AD-1, 3, 4, 5, 6, 8, 11, 12, 16, 17, 18, 21, 22, 23), Consistency conventions, Stack, Structural seed and operations, Contract index (E01 rows), Capability map (E01 row), Explicitly deferred decisions (row 1)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Story seam contracts, Data schema and migrations, Component and state flows, Invariants and decisions (AD-24…AD-36), Spine impact and deferred (Suggested story slicing), Open questions
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml, API v1 E01 baseline (paths, schemas, event and control frames)
- decisions — docs/decisions.md, entry "User answers to the architecture questions (UQ-1…UQ-8)" (UQ-3, UQ-8)

## Notes

- Assumption: E01 shows main sessions only; the subagent tree and subagent states arrive with E04. Settled by the arch-epic (Field lists): the E01 contract carries no Subagent type; E04 adds it additively.
- Assumption: Projects are registered and removed in the sidebar through core commands. Settled by arch-epic AD-34: the CLI offers no project command in E01.
- Assumption: Removing a project takes its sessions and history off the hub and deletes nothing in Claude Code's data.
- Assumption: The OKR-2 baseline counts every `waiting` episode that `waitingFor` or hooks report (permission, question, `input_needed`) and not the `idle` state after a finished turn (refined R11, arch-epic AD-33); attention requests proper arrive with E03. The narrowing is the architect's call, not yet confirmed by the user.
- Assumption: The user runs `agent-hub install`, which adds the LaunchAgent (UQ-3; decision "Hub start at login is configured by the user").
- Assumption: E01's installer covers the hook block, the LaunchAgent and `~/.agent-hub/`; E02 adds the user-scope MCP server and its allow rule to the same installer.
- Assumption: No ux-epic; at personal stakes the sidebar follows the PRD's structured view (statuses grouped by project, each in its colour).
- Assumption: E01 delivers the process probe (per-session process liveness and CPU time, spine Capability map) that E04's watchdog later reads; the arch-epic confirms it (`adapters/process-probe`).
- Assumption: Until E03 exists, E01 uses `PermissionRequest` only as a fast "waiting" signal and returns "no decision" at once; arch-epic AD-27 confirms it is registered synchronous (`timeout` 30 s) with an immediate 204.
- Source conflict: spine AD-4 (history via SDK `listSessions`, used by E01 R6) vs AD-7 (only `adapters/transcript` reads Claude Code session data) and the Capability map (that adapter belongs to E02). Resolved 2026-12-01 by the architect: spine AD-7 now binds E01 — E01 creates `adapters/transcript` with history reads only (`listSessions`, `getSessionInfo`); E02 adds conversation reading.
- Decision: 2026-12-01 — no epic PRD: the PRD's E01 section and saved notes, the spine and the user's UQ answers settle E01's behaviour at personal stakes.
- Decision: 2026-12-01 — user answers bind E01: the installer may change `~/.claude/settings.json` and add the LaunchAgent (UQ-3); history covers 90 days (`cleanupPeriodDays: 90`, UQ-8).
- Decision: 2026-12-01 — stories are sliced only after the E01 arch-epic (Winston, `arch-epic`) settles the endpoint list, payload fields, event types per noun and store columns (spine Explicitly deferred decisions, row 1).
- Decision: 2026-12-01 — the final arch-epic is adopted; on the architect's request (arch-epic Spine impact, item 8) R4 is refined by the 48 h roster window (AD-26) and R11 by the wait scope (AD-33); C3 follows the amended spine AD-4 (4 s busy / 15 s idle).
- Decision: 2026-12-01 — stories sliced headless from the arch-epic's Suggested story slicing S1–S11 as entries 1–11, none merged or split: each is verifiable end to end in one sitting and merging (e.g. the scaffold into pairing) would break review and context fit. More than the usual 1–3 stories is accepted because the PRD map fixes E01 as one epic. Story 1 is kept as its own story because it has observable outcomes (offline start, single instance, migration backup and refusal, `/api/meta`), not setup alone.
- Decision: 2026-12-01 — sequencing beyond the arch-epic: story 7 (recovery) waits on 8 (the reconcile rescans the Swttch registry and runs the probe); story 10 (metrics) waits on 7 (waits are closed or censored and `core.reconcile` recorded inside the reconcile); story 9 (remove and history) waits on 5 (un-remove row R1 also fires on hook rows H1 and H5). Table order puts 8 before 7.
- Decision: 2026-12-01 — ownership moved from the arch-epic's slice table: row R1 to story 9; `kill(pid, 0)` liveness (X1, X2), the `e2e/` harness and the `agents --json` fixture recorder to story 4 (first need), with 5, 8 and 9 extending recording; H15, tombstones (H4 guard, P2) to story 7; `ps` process-tree CPU to story 8; dev home and port settings, logger and retention job to story 1; `agent-hub status` and the `127.0.0.1` redirect to story 2; poll-child CPU in the poller to story 10; R1's session-side checks (colour on rows, removal takes sessions off) to story 4.
- Decision: 2026-12-01 — stories 6 and 9 (after 5), 8 (after 5) and 10 (after 7) may be built in parallel as the arch-epic suggests; pairs with no dependency path that share code are 6‖8, 6‖9, 8‖9, 7‖9, 9‖10, 6‖7 and 6‖10; they share `domain/roster`, the `Health` schema, `main.ts` schedulers and the web router, so a concurrent build rebases on the other; the default is one at a time in table order.
- Decision: 2026-12-01 — `plan_checkpoint` on story 6 (it edits the user's Claude Code settings); no other checkpoints.
- Source conflict: arch-epic Verification gates, load row (and the Context table's "see the CPU accounting conflict") vs its own OQ-E01-1 and amended spine AD-4 — the row still says the load test asserts only `cpuSelfPct` and expects a total of about 6–7%; the architect settled OQ-E01-1 on 2026-12-01 (poll children count, 4 s / 15 s cadence). For the architect to update the row.
- Decision: 2026-12-01 — story 10's load gate asserts the total (`cpuSelfPct + cpuPollPct`) ≤5%, following the architect's settlement of OQ-E01-1 and C17.
- Decision: 2026-12-01 — story 8 also waits on story 5 (shared P4 origin logic and `Health` schema); its registry tests use synthetic entries because the plugin writes entries only for CLIs it spawns.
- Open question: Should the OKR-2 baseline really leave out the `idle` state after a finished turn (refined R11, the architect's call)? The user confirms; story 10 builds the narrowed scope meanwhile.
- Open question: Story 11 is closed by the scripted check and the one-time manual checklist; the week-of-use read of `/metrics` (OKR-2 baseline) is logged here afterwards. The user confirms it should not hold story 11 open.
