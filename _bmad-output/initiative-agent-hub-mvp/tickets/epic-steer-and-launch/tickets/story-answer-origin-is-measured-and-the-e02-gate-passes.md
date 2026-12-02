---
id: 7
type: story
title: "Answer origin is measured and the E02 gate passes"
parent: epic-steer-and-launch
covers: [R7, R8, R9]
after: [3, 4, 5, 6, '1.10', '1.11']
refined: true
hitl: true
risk: medium
---

# Answer origin is measured and the E02 gate passes

## Description

The core records whether each message, interrupt, launch and continue came from the hub or elsewhere and shows it in the weekly read, doctor checks E02's signals, and the scripted end-to-end run plus the user's one-time manual acceptance prove the epic's Done when.

It delivers `hub_messages` and its prompt-hash matching, the `answer.*` metrics, `answers` in the weekly read and `/metrics`, doctor's E02 checks, the E02 end-to-end steps and the manual acceptance checklist. A person runs the manual acceptance: `agent-hub install` on the real config, a plugin-route message to one of agent-hub's own PhpStorm sessions, a real-project launch and next-day continue, a `launchctl kickstart -k` with a working host, and `uninstall`.

## Requirements

1. **Hub answers are counted** (R8; AD-46)
   **Given** a launch, two messages, an interrupt and a continue sent from the hub
   **When** the weekly read is requested
   **Then** `answers` shows them under `hub` by kind (`launch`, `message`, `interrupt`, `continue`), and `hub_messages` holds one row each for the launch, the two messages and the continue (none for the interrupt, which is a metric only), with a SHA-256 and never the text.

2. **Elsewhere answers are counted** (R8; AD-46)
   **Given** a harness session (not hub-held) where the harness types one message, and a plugin-route message sent from the hub to a session with a fixture registry entry
   **When** their `UserPromptSubmit` hooks arrive
   **Then** the harness message counts as `elsewhere` and the routed one is matched by its prompt hash within 60 s and counts as `hub` once, not twice; `hubSharePct` follows.

3. **Origin in the conversation** (R8; AD-38)
   **Given** those sessions
   **When** their conversations are read
   **Then** hub-sent `user_text` items carry `origin: hub` and the harness-typed one `origin: elsewhere`.

4. **Doctor checks E02** (R9; AD-49)
   **Given** the installed Claude Code, SDK and Swttch versions
   **When** `agent-hub doctor` runs
   **Then** it passes the E02 checks (SDK version supported, recorded conversation fixture maps with zero `unrecognized`, empty live census of `unrecognized` types, host protocol version, Swttch `capabilities` with `send_message` and `interrupt`, `claude mcp get agent-hub` pointing at this checkout, allow rule present)
   **And** `doctor --fixture` with a renamed SDK content-block field reports drift and exits 1.

5. **The end-to-end gate** (epic Done when; AD-49)
   **Given** this Mac and agent-hub's `sandbox/e2e/` only
   **When** `npm run e2e` runs
   **Then** E02 steps 1–10 of the arch-epic's scripted end-to-end additions pass after the E01 steps, within about 10 short model turns, and `git status --porcelain` of agent-hub is unchanged.

6. **Manual acceptance** (epic Done when; R7; hitl)
   **Given** the user at the Mac
   **When** they run the arch-epic's manual acceptance list
   **Then** each item passes and is signed off in this story's plan: install with the MCP server and allow rule (a plugin session shares a file without a prompt), a message and an interrupt to one of agent-hub's own PhpStorm sessions from the hub, a launch in a real registered project continued the next day from history, a hub-launched agent surviving `launchctl kickstart -k` of the core, and uninstall restoring the config with no registered project's `git status` changed.

7. **Verification**
    Metrics tests cover criteria 1–3 with recorded hooks; doctor tests cover 4; criterion 5 is the e2e run; criterion 6 is the person's checklist.

## Constraints

- No message text is stored; matching uses hashes held 60 s in memory and SHA-256 in `hub_messages` (C9, AD-46).
- OKR numbers come only from `domain/metrics` (C11).
- E2E and fixtures use agent-hub's own sandbox sessions only; the manual PhpStorm check touches only agent-hub's own sessions (UQ-4).

## Boundaries

- Must not change: E01 metrics (freshness, waits, load) and their weekly fields.
- Must not add: approval or question answer kinds (E03 adds them).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/epic-steer-and-launch.md, sections Requirements (R8, R9), Done when
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md, sections Data schema and migrations (`hub_messages`, metric names), Verification gates and end-to-end check (scripted additions, manual acceptance); AD-46, AD-49
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml, schema `AnswersMetrics`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Doctor (AD-35), Metrics (AD-33), Verification gates and end-to-end check

## Notes

- Assumption: a plugin-route message is matched to its `UserPromptSubmit` by prompt hash within 60 s (AD-46).
- Story 6 left e2e/src/share.e2e.test.ts (gated AGENT_HUB_E2E=1, dev core devMcpServers) for the E02 e2e step 5 wiring, and the installer manifest fields mcpServerAdded/allowRuleAdded/claudeBin for doctor's share-tool check.
