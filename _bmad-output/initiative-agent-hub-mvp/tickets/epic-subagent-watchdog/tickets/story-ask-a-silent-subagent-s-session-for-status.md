---
id: 3
type: story
title: "Ask a silent subagent's session for status"
parent: epic-subagent-watchdog
covers: [R3]
after: [2, '2.2', '2.5']
refined: true
hitl: false
risk: high
plan_checkpoint: true
---

# Ask a silent subagent's session for status

## Description

The user can ask the session of a silent or flagged background subagent for status with one action, and, when the user switches it on, the hub asks once per silence episode on its own within a daily cap; foreground subagents and asleep sessions are never asked.

It delivers the AD-66 reach rules (`SubagentSummary.ask`), the `subagents.askStatus` command, the automatic ask behind `watchdogAutoAsk` (default off, epic OQ-E04-1) with `watchdogAskMs` and `watchdogAskDailyCap`, the `status_asked` state, the `origin` field on the router's `sendMessage`, the `ask_sent` and `ask_skipped` log rows and the `subagent.ask` metric, and the "Ask for status" action on the subagent row. This is the first message the hub sends without a user command, so the plan stops for the user's review.

## Requirements

1. **Manual ask reaches the parent** (R3; AD-66)
   **Given** a hub-launched agent (E02) whose background subagent runs `sleep 60` and is `silent`
   **When** the user runs `subagents.askStatus`
   **Then** the fixed AD-66 text reaches the parent through the host channel, the result is `{delivery, messageId}`, an `ask_sent` row with `origin manual` and a `subagent.ask` metric are recorded, and the subagent's silence clock is unchanged.

2. **Foreground subagents are never asked** (R3; AD-66; e04-probe 9)
   **Given** a `silent` foreground (or `unknown`) subagent
   **When** the user runs `subagents.askStatus`, and with `watchdogAutoAsk true`
   **Then** the command is refused `ask_not_possible` with `details.reason parent_in_subagent_call`, `ask.possible` is false with that reason, and no automatic ask goes (an `ask_skipped` row with that reason is logged once per episode).

3. **Automatic ask: once per episode, within the cap** (R3; AD-66)
   **Given** `watchdogAutoAsk true`, `watchdogAskMs 20000`, `watchdogFlagMs 30000`, `watchdogAskDailyCap 1`
   **When** a background subagent stays silent through two episodes
   **Then** exactly one automatic ask goes at 20 s of the first episode (`status_asked`, then `flagged_stuck` at 30 s), the second episode logs `ask_skipped daily_cap`, and a manual ask is still accepted.

4. **Off by default** (R3; AD-66; OQ-E04-1)
   **Given** the default config
   **When** a background subagent goes silent and is flagged
   **Then** no automatic ask goes and the episode logs `ask_skipped auto_ask_off`.

5. **Never to an asleep session, never on reconcile** (R3; INV-6; AD-17)
   **Given** a silent background subagent whose session goes asleep, and a core restart while another is silent
   **When** the ask threshold passes
   **Then** no ask goes in either case; `subagents.askStatus` on the asleep one is refused `session_not_live`.

6. **Channels** (R3; spine AD-9, E02 AD-40)
   **Given** a plugin session (fake route from E02 story 5) and a terminal session
   **When** an ask is due or requested
   **Then** the plugin session gets it through route `send_message` when `capabilities` lists it, and the terminal session is refused `ask_not_possible` with `details.reason no_message_channel` and `details.steerReason terminal_session`.

7. **Only to a parent that can take it** (R3; AD-66)
   **Given** a silent background subagent whose parent is waiting on a permission prompt, then working mid-turn, then idle
   **When** an automatic ask is due and the user also asks manually
   **Then** while the parent waits for the user both are refused or skipped with `parent_busy`; while it works the manual ask is accepted and the automatic one waits; once one ask went in the episode a second is refused `already_asked`; a `running` subagent's ask is refused `not_silent`.

8. **Content rule** (C3; spine AD-18, AD-20)
   **Given** the runs above
   **When** the store and core log are searched
   **Then** no reply text is stored, and the ask text names only the subagent's type, start time and silent minutes.

## Boundaries

- Must not change: the router's channel table (E02 AD-40); user messages (`origin user` is the default and changes nothing).
- Must not touch: registered client projects; the e2e runs only in `sandbox/e2e/`.
- Must not include: reading or interpreting the parent's reply; treating an ask as a sign of life.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/epic-subagent-watchdog.md, sections Requirements (R3), Constraints (C2, C3), Notes (OQ-E04-1)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md, sections Status ask, AI and probabilistic boundaries, Config additions; AD-66; Open questions (OQ-E04-1)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/contract.yaml, path `/api/v1/commands/subagents.askStatus`, schemas `AskReason`, `SendMessageOriginE04`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md (AD-40 router, AD-44 host protocol)
- spike — spikes/e04-probe/README.md (rows 9–11)

## Notes

- Plan checkpoint: the first message the hub sends without a user command; the user reviews the plan, and may answer OQ-E04-1 at the same time.
- Waits on E02 story 5 (`2.5`) for the plugin route `send_message` and its fake route, which requirement 6 uses.
- Check beyond criteria (risk high): with `watchdogAutoAsk true` on the dev core, leave one hub-launched agent with a hanging background subagent for an hour and confirm the log shows one ask, then the flag, and no further messages.
