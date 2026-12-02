---
id: 1
type: story
title: "See each session's subagent tree"
parent: epic-subagent-watchdog
covers: [R1, R7, R8]
after: ['1.5', '1.6', '1.7', '1.11', '2.1']
refined: true
hitl: false
risk: medium
---

# See each session's subagent tree

## Description

Each session in the sidebar shows the subagents it started, foreground or background, with their activity, and shows them finished when they end, also after a core restart; helper agents that never started are not shown.

It delivers the E04 hook additions (`SubagentStart`, `SubagentStop` in `events.json` and `HOOK_EVENTS`, the whitelist fields `run_in_background` and `background_tasks`), the subagent model in a new `domain/watchdog` with linking and end rules (AD-61, AD-62), `SubagentFiles` in `adapters/transcript` (`meta.json` read and trace `stat`), the `subagents` table and migration, `Snapshot.subagents`, `subagent.updated`, `Session.subagentCounts`, the sidebar tree, the restart restore, and doctor's checks for the new hook fields and the trace layout (AD-70). Silence, flags and asks come in stories 2 and 3; here every tracked subagent is `running` or `finished`.

## Requirements

1. **Tracked from SubagentStart** (R1; AD-61)
   **Given** a harness session in `sandbox/e2e/` that starts a foreground subagent
   **When** `SubagentStart` arrives
   **Then** a `SubagentSummary` with `state running`, the hook's `agentType`, `shape foreground` and `parentToolUseId` = the parent's `Agent` `tool_use_id` is in the snapshot and a `subagent.updated` event goes out ≤5 s after the hook (≤1 s in the unit test)
   **And** the sidebar row of the session shows the subagent under it.

2. **Shape and link confirmed from meta.json** (R1; AD-61)
   **Given** a background subagent, and a second case where no `PreToolUse Agent` arrived before `SubagentStart`
   **When** the next probe tick reads `subagents/agent-<id>.meta.json`
   **Then** `shape` is `background` with the linked `parentToolUseId` in the first case, and the second case gets both from `meta.json`; with neither source `shape` stays `unknown`.

3. **Activity** (R1; AD-61, spine AD-16)
   **Given** the subagent's own `PreToolUse`/`PostToolUse` hooks (with its `agent_id`)
   **When** they arrive
   **Then** its `activity` and `inTool.name` follow them with the AD-16 kinds, and the main session's activity and state are unchanged by them (row H8 unchanged).

4. **End signals** (R1; AD-62)
   **Given** subagents ended by `SubagentStop`, by the parent's `PostToolUse Agent` (foreground, no `SubagentStop`), by the session going asleep, and by a parent `Stop` whose `background_tasks` no longer lists a running background subagent
   **When** each signal arrives
   **Then** the subagent shows `finished` ≤5 s later with `endReason` `stopped`, `parent_returned`, `session_gone` and `reconciled`, and stays in the snapshot while its session is in the roster window; a background subagent stays `running` after its parent's `PostToolUse Agent`; `parent_returned` is used only once `meta.json` confirmed a foreground link, and a later hook with the `agent_id` of a subagent ended any other way reopens it.

5. **Helper agents ignored** (R1; AD-15, hook-probe)
   **Given** a `SubagentStop` or a tool hook carrying an `agent_id` the core never saw start
   **When** it arrives
   **Then** no subagent appears and nothing is stored.

6. **Restart restore** (R7; AD-17)
   **Given** a running subagent and a finished one, then the dev core killed and restarted
   **When** the core is up
   **Then** both are back in the snapshot within the 5 s reconcile band, a subagent whose `meta.json` shows `finished: true` is `finished` (`reconciled`), and subagents of sessions no longer live are `finished` (`session_gone`).

7. **Install and drift** (R8; AD-70)
   **Given** the installer against a temp `HOME`
   **When** install then uninstall run
   **Then** the agent-hub block holds async `SubagentStart` and `SubagentStop` groups and uninstall restores the file byte for byte
   **And** `agent-hub doctor` passes on fixtures recorded from Claude Code 2.1.334 and reports drift for a `SubagentStart` fixture without `agent_id` and for a `meta.json` fixture without `toolUseId`.

8. **Nothing but metadata stored** (C3; spine AD-18)
   **Given** the run above
   **When** `hub.db` and the core log are searched for the sandbox prompt text and the `background_tasks` description
   **Then** neither appears; `subagents` rows hold ids, type, shape, states and times only.

## Boundaries

- Must not change: the main session's reducer rows (H8 keeps dropping subagent tools from the main agent's state); the E02 subagent trace route.
- Must not touch: registered client projects; the e2e runs only in `sandbox/e2e/`; the user's `~/.claude/settings.json` only through the user-run installer.
- Must not include: silence, flags or asks (stories 2 and 3).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/epic-subagent-watchdog.md, sections Requirements (R1, R7, R8), Constraints
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md, sections Story seam contracts, Data schema and migrations, Subagent lifecycle, Restart and wake, Web client additions; AD-61, AD-62, AD-69, AD-70
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/contract.yaml, schemas `SubagentSummary`, `SnapshotAdditionsE04`, `SessionAdditionsE04`, `EventTypesE04`, `x-hook-additions`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md (AD-25 reducer, AD-27 shim, AD-28 installer, AD-35 doctor)
- spike — spikes/e04-probe/README.md (rows 1–4, 8); spikes/hook-probe/README.md (helper agents with no `SubagentStart`)

## Notes

- The installed hook block changes (two async events); the user re-runs `agent-hub install` after merge. Async hooks cannot block a session and the shim exits 0 silently (INV-6), so no plan checkpoint (epic Notes, Decision 2026-12-02 on checkpoints).
- Hook fields beyond top-level strings (`run_in_background`, `background_tasks`, `is_interrupt`) come through the dedicated extractors of the arch-epic's Hook additions, not `HOOK_META_LIMITS`.
