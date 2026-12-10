---
id: 2
type: story
title: "Launch an agent and talk to it from the hub"
parent: epic-steer-and-launch
covers: [R2, R3, R4]
after: [1]
refined: true
hitl: false
risk: high
---

# Launch an agent and talk to it from the hub

## Description

The user launches an agent with a first prompt in a registered project; it runs in its own session host with the project's settings, shows in the roster as hub-launched, and the user messages, interrupts and stops it from its conversation view.

It delivers the `session-host` package and its socket protocol, the `host-link` adapter, the launcher, the message router's host rows, the `sessions.launch`, `sendMessage`, `interrupt` and `stop` commands, the `hosts` table and its rows, holder `host` with `steer` and `warning` (always null until story 4) on every session, reducer rows HL1–HL4 and P1′, the launch form, and the composer and buttons in story 1's conversation panel. The host spec also accepts the dev-only `devMcpServers` entry that story 6 uses in tests. Permission requests from the host are forwarded and shown as waiting; answering them is E03. Story 3 makes hosts survive the core; stories 4 and 5 add continue and the plugin route to the same router.

## Requirements

1. **Launch at the project root** (R4; AD-41, C15)
   **Given** registered sandbox proj-a whose CLAUDE.md holds a codeword
   **When** the client sends `sessions.launch {projectId, prompt: "What is the codeword?"}`
   **Then** the command is accepted within 20 s with a `sessionId`, the session host runs with its working directory at proj-a's root, and the first reply contains the codeword.

2. **Shown as hub-launched** (R4; AD-43 rows HL1, P1′)
   **Given** that launch
   **When** the roster updates
   **Then** `session.added` carries `origin: hub`, `holder: host`, `live: true` and the launch title (if given) within 5 s of the command; later poll rows never replace the origin or the title with the poll's random name.

3. **Detached and clean** (R4; AD-39)
   **Given** a launched host
   **When** its process is inspected
   **Then** it runs in its own process group, its CLI's environment holds no `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_MESSAGING_*`, `CLAUDECODE` or `AGENT_HUB_*` variable even when the dev core was started from inside a Claude Code session, and no hub secret appears in its argv or env
   **And** its socket `~/.agent-hub/hosts/<sessionId>.sock` has mode 0600, refuses a first frame without the host token, and a second host for the same session exits 75.

4. **Send a message** (R2; AD-40, AD-44)
   **Given** an idle hub-launched session
   **When** the client sends `sessions.sendMessage {sessionId, text}`
   **Then** it is accepted with `delivery: host` and a `msg_` id, a turn starts (`working` within 2 s), and the reply appears in the conversation.

5. **Interrupt** (R3; AD-40, AD-43 row HL3)
   **Given** the session working on a `sleep 30` command
   **When** the client sends `sessions.interrupt` 3 s in
   **Then** the session is `idle` within 5 s although no `Stop` hook fires, an `interrupted` notice shows in the conversation, and a following message gets an answer; interrupting an idle session is rejected `session_not_working`.

6. **Stop** (AD-39; contract `sessions.stop`)
   **Given** a hub-held session
   **When** the client sends `sessions.stop`
   **Then** the host ends its input, its CLI and process are gone within 10 s, its socket file is removed, and the session shows `asleep` with `steer.continue: true`; `sessions.stop` on a session without a host is rejected `not_hub_held`.

7. **Permission requests become waits** (R4; AD-43, AD-44; epic assumption)
   **Given** a hub-launched session in permission mode `default` asked to `touch` a file
   **When** its `canUseTool` request is pending
   **Then** the host sends `permission.request` with the `toolUseId`, the session shows `waiting`/`permission_prompt` within 2 s, the ingress answers that session's `PermissionRequest` hook with no decision, and an interrupt closes the request and returns the session to idle
   **And** the host's `permission.answer` frame, exercised by a host test, allows or denies by `requestId` (E03 wires it to the interface).

8. **Router answers for every session** (R2, R3; AD-40)
   **Given** sessions with holder host (idle and working), holder none (live harness `-p` session) and not live
   **When** the snapshot is read
   **Then** each carries `steer` exactly per the arch-epic's router table rows for host, none and not live, and `sendMessage` to the live harness session is rejected `unsupported` with `reason: terminal_session`, to the asleep one `session_not_live`.

9. **Launch failures** (AD-41)
   **Given** a `claudeBin` that does not exist, a CLI that exits before the first turn, a host that never says `ready`, or `maxHosts` live hosts
   **When** a launch is sent
   **Then** it is rejected `launch_failed {stage: spawn|init|timeout}` with no host process or socket left behind, or `host_limit_reached`; an unknown project gets `project_not_found`; `bypassPermissions` is rejected `bad_request` unless config `allowBypassLaunch` is true.

10. **Idempotent commands** (AD-11)
    **Given** a launch or message command
    **When** it is repeated with the same `commandId`
    **Then** the first result is returned and no second host or second message exists.

11. **The interface** (R2, R3, R4; arch-epic Web client additions)
    **Given** the paired sidebar
    **When** the user opens `/projects/:projectId/launch`, submits a prompt, then types in the composer and presses Interrupt and Stop
    **Then** the new session opens in the conversation panel, buttons are enabled only as `steer` says, a disabled control shows `steer.reason`, and the row shows the hub glyph.

12. **Verification**
    Host tests run the host against a fake CLI speaking stream-json (frames, acks, pending requests, interrupt, stop, exit codes, socket lock); reducer tests cover HL1–HL4 and P1′ with shuffled hook and host interleavings; router tests cover the table; one sandbox run with the real CLI covers criteria 1, 2, 4, 5, 6 and 7.

## Constraints

- The host depends only on `@agent-hub/contract` and the Agent SDK, never on core code (C1, AD-37).
- Never `claude --bg`, the plugin's `start_session`, keystrokes or the inbox socket (C1, C3).
- Messages carry only the user's text (C5); `permission.request` input stays in memory and is never logged (C9).
- Real model runs happen only in `sandbox/`, with harmless prompts.

## Boundaries

- Must not add: an interface for answering permission prompts or questions (E03); continue from history (story 4); plugin route sending (story 5); reconnect after a core restart and idle stop (story 3: until then a core restart leaves hosts running but unattached).
- Must not change: E01 rows for sessions without a host.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/epic-steer-and-launch.md, section Requirements (R2, R3, R4), Constraints (C1, C3, C5, C9, C15)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md, sections Packages (AD-37), Session-host socket protocol (AD-44), Router table (AD-40), Launch (AD-41), Host lifecycle (AD-39), Reducer additions (AD-43), Config additions, Web client additions, Verification gates; AD-37, AD-39, AD-40, AD-41, AD-43, AD-44
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml, paths `sessions.launch`, `sessions.sendMessage`, `sessions.interrupt`, `sessions.stop`; schemas `Holder`, `SessionAdditions`, `SteerCapabilities`, `SendResult`, `PermissionMode`; `x-session-host-protocol`
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections AD-2, AD-9, AD-10
- spike — spikes/e02-probe/README.md (spawn command line, env, canUseTool options, interrupt, exit, `claude agents --json` row, hooks for SDK sessions)

## Notes

- Assumption: permission prompts of hub-launched agents are only shown as waiting until E03; the user can interrupt (epic Notes).
- Open question: OQ-E02-1 — what `interrupt()` does while `canUseTool` is pending; record it in a fixture during this story.
- High risk: beyond the criteria, a reviewer checks `ps -o pgid` of a launched host against the core's and runs one launch from a dev core started inside a Claude Code session to confirm the clean env.
