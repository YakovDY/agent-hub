---
id: 8
type: story
title: "The plugin registry enriches sessions without being needed"
parent: epic-session-roster
covers: [R2, R3]
after: [4, 5]
refined: true
hitl: false
risk: medium
---

# The plugin registry enriches sessions without being needed

## Description

When the Swttch plugin is present the core marks the sessions it holds and reads its capabilities, and when its registry is missing or its route fails discovery and states still work; the process probe also samples per-session process CPU for E04.

It delivers the plugin-enhancer part of R2 and R3 (origin `plugin`, `holder`, `health.swttch`) and the process probe's CPU sampling. Story 7's reconcile calls this story's registry rescan and probe, so this story lands before it; it waits on story 5 because it shares the P4 origin logic and the `Health` schema with the hook path.

## Requirements

1. **Plugin sessions are marked** (R3; AD-8, AD-25)
   **Given** a live session and a registry entry in `swttch.registryDir` naming its PID
   **When** the entry is read
   **Then** the session's `origin` is `plugin` (set at P1, or `cli` becomes `plugin` at P4) and `holder` is `plugin`
   **And** when the entry disappears `holder` becomes `none` and `origin` stays `plugin`.

2. **Registry changes are followed** (R3; AD-8)
   **Given** a watched registry dir
   **When** an entry is added or removed
   **Then** the session's `holder` changes within 5 s, and a periodic rescan catches a missed file event.

3. **Capabilities are read, nothing else is called** (C6; AD-8)
   **Given** a registry entry with a control route
   **When** the adapter calls its `capabilities` route
   **Then** the action names per backend are stored in `meta.swttch_capabilities` (names only), the Swttch version is kept when `capabilities` reports one (OQ-E01-5), and no other route of the plugin is called in E01.

4. **Discovery never depends on the plugin** (R2; C6)
   **Given** harness sessions in proj-a and proj-b
   **When** `swttch.registryDir` points at an empty or missing dir, or an entry's control port is closed, or `swttch.enabled` is false
   **Then** `health.swttch` is `absent`, `failing` or `disabled` (with `health.updated`), and the sessions still appear within 5 s and walk their states exactly as in stories 4 and 5
   **And** with `disabled` the registry dir is never read.

5. **Tokens stay in memory** (C6; AD-18)
   **Given** registry entries holding control tokens
   **When** the core runs and records fixtures
   **Then** no token appears in `hub.db`, logs, events, the snapshot or fixtures (fixtures replace them).

6. **Only registered sessions count** (R2; AD-4)
   **Given** registry entries for sessions outside registered roots
   **When** the registry is read
   **Then** those entries are dropped in the adapter and never stored, logged or shown.

7. **Process-tree CPU for E04** (spine Capability map)
   **Given** live sessions
   **When** the probe ticks every 10 s
   **Then** one `ps -A -o pid=,ppid=,time=` call gives each live session's process-tree CPU time, kept in core memory only (not in the API or the store), readable by an internal function a test can call.

8. **Verification**
   Adapter tests use synthetic registry entries and `capabilities` replies built to the Swttch 0.39.1 entry schema (the plugin writes entries only for CLIs it spawns, so a `claude -p` harness session never produces one), with fake tokens; degrade tests cover `absent`, `failing` and `disabled`; one harness-driven check runs criterion 4.

## Constraints

- Only `adapters/swttch` reads `~/.claude-code-gui/cli-registry/` and calls the control route (C6); the plugin's own remote access stays off.
- The hub never starts, resumes or writes to a CLI that a live plugin backend holds (C6); E01 sends nothing to any CLI.
- Never read or change tracked files in other folders under `~/Projects/`; registry entries of other projects are dropped in memory.
- Test fixtures come only from agent-hub's own sessions (C15).
- No session content in logs or the store (C11, AD-18).
- `~/.claude/settings.json` is not touched; it changes only through `agent-hub install` run by the user.

## Boundaries

- Must not change: discovery and state rows of stories 4 and 5 beyond `origin`, `holder` and `health.swttch`.
- Must not use: any Swttch action (interrupt, send message, answer) — those belong to E02 and E03.
- Must not change: the liveness check of story 4's probe.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md, section Requirements (R2, R3), Constraints (C6), Notes (process probe)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Field lists (origin and holder, Health), Session state machine (P1, P4), Core modules for E01 (`adapters/swttch`, `adapters/process-probe`), Startup, reconcile and sleep detection (Swttch degrade), Config (`swttch.*`), Open questions (OQ-E01-5), Spine impact and deferred (Deferred to `bmad-build`: capabilities request body)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml, schemas `Origin`, `Holder`, `Health.swttch`, event `health.updated`
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections AD-8, Capability map (E01 row)

## Notes

- Assumption: the entry schema and the `capabilities` request body come from the installed plugin and the research notes (arch-epic defers the body to build); one real entry from a Swttch chat opened on agent-hub is recorded by the user during story 11's manual acceptance, tokens replaced, and kept as the reference fixture.
- Open question: should story 8 instead be hands-on (`hitl`) so the user records a real registry entry before it is built? Until answered, synthetic entries are used.
