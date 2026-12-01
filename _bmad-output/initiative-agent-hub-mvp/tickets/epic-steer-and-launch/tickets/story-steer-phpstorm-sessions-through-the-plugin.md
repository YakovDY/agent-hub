---
id: 5
type: story
title: "Steer PhpStorm sessions through the plugin"
parent: epic-steer-and-launch
covers: [R2, R3]
after: [4, '1.8']
refined: true
hitl: false
risk: medium
---

# Steer PhpStorm sessions through the plugin

## Description

The user messages and interrupts sessions the PhpStorm plugin holds through its control route, and every other session the hub cannot reach shows why.

It delivers the router's plugin rows (route `send_message` and `interrupt`, gated by `capabilities`), the error mapping, the `steer.reason` values for plugin and background sessions (story 2 owns `terminal_session`; criterion 5 re-checks it), and the conversation view's handling of plugin sessions. The live check against one of agent-hub's own PhpStorm sessions is in story 7's manual acceptance.

## Requirements

1. **Message through the route** (R2; AD-40)
   **Given** a harness session with a fixture Swttch registry entry pointing at a fake control route that lists `send_message`
   **When** the client sends `sessions.sendMessage {sessionId, text}`
   **Then** the fake route receives `POST /internal/session-control` with header `x-ccg-token` and body `{sessionId, action: "send_message", text, messageUuid}`, the command is accepted with `delivery: plugin`, and the token never appears in logs, events or responses.

2. **Interrupt through the route** (R3; AD-40)
   **Given** the same session in state `working`
   **When** the client sends `sessions.interrupt`
   **Then** the fake route receives `{sessionId, action: "interrupt"}` and the command is accepted with `delivery: plugin`.

3. **Route errors** (AD-40)
   **Given** the fake route answering 409, 404, a closed port, or a `capabilities` list without `send_message`
   **When** a message is sent
   **Then** the results are `channel_busy`, a registry rescan followed by `session_not_live` or `channel_failed`, `channel_failed` with `steer.reason: plugin_route_failing`, and `steer.message: false` with `reason: plugin_route_missing` (the command rejected `unsupported`).

4. **Acceptance is not completion** (AD-40; spike d)
   **Given** an accepted plugin message
   **When** the route's `activity` still says idle right after the send
   **Then** the hub does not treat it as a failure; the session's state follows hooks and the poll, and the message shows in the conversation when the transcript has it.

5. **Sessions without a channel** (R2, R3; AD-40)
   **Given** a live terminal harness session (holder none, origin cli) and a background row fixture (origin background)
   **When** the snapshot is read and a message is sent
   **Then** they carry `steer.reason` `terminal_session` and `background_session`, and commands are rejected `unsupported` with that reason; the panel shows the reason and no composer.

6. **Only what the user typed** (C5; AD-20)
   **Given** any routed message
   **When** it is sent
   **Then** the body's `text` equals the user's text exactly; no hub prefix, context or other session's content is added.

7. **Verification**
    Router tests run against a fake control route and fixture registry entries recorded from agent-hub's own sessions (tokens replaced); a web test covers 5.

## Constraints

- Only `adapters/swttch` calls the control route, and only for actions `capabilities` lists (C6, AD-8).
- No inbox socket, no keystroke injection, no `claude --resume` on a plugin-held session (C3, C6).

## Boundaries

- Must not change: the E01 registry adapter's discovery and health rules (story 1.8).
- Must not add: `answer_tool`, `release` or `start_session` use (E03 decides `answer_tool`).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/epic-steer-and-launch.md, section Requirements (R2, R3), Constraints (C3, C5, C6)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md, sections Codebase grounding (plugin route facts and request bodies), Router table (AD-40); AD-40
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml, paths `sessions.sendMessage`, `sessions.interrupt`; schema `SteerCapabilities`
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections AD-8, AD-9
- research — _bmad-output/research-claude-code-agent-hub-tools/digests/d4-gui-plugin-r1-1.md (control route actions, single-writer rule)
- spike — spikes/e02-probe/README.md (plugin route `send_message` on agent-hub's own PhpStorm session)
