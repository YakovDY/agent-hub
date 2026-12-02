---
id: 4
type: story
title: "False alarms are counted and the E04 gate passes"
parent: epic-subagent-watchdog
covers: [R4, R5, R8]
after: [3, '1.10', '2.7']
refined: true
hitl: true
risk: medium
---

# False alarms are counted and the E04 gate passes

## Description

The user marks a flag as a false alarm and reads the session's watchdog log, the weekly read shows flag latency and false alarms per working day, and the scripted end-to-end run plus the user's one-time manual acceptance prove the epic's Done when; the first-week reading is taken at the epic's closure, not in this story.

It delivers `subagents.markFalseAlarm` with the `false_alarm` and `false_alarm_undone` log rows, the `GET /api/v1/sessions/{sessionId}/watchdog` route with `watchdog.logged` events and the "Watchdog" tab of the conversation view, the `subagent.false_alarm` metric and the weekly `watchdog` block (AD-68), `e2e/src/run-e04.ts` with the arch-epic's steps 1–7, and the manual checklist. The user runs the manual acceptance (a person does part of the work).

## Requirements

1. **Mark a flag false** (R4; AD-67)
   **Given** a `flagged_stuck` episode
   **When** the user presses "Not stuck" (`subagents.markFalseAlarm falseAlarm: true`), then undoes it, then marks it again
   **Then** the episode's `falseAlarm` follows each command, `false_alarm`, `false_alarm_undone`, `false_alarm` rows are logged, and a mark on an episode that was never flagged is refused `episode_not_flagged`.

2. **Watchdog log** (R5; AD-67)
   **Given** the e2e run
   **When** the session's "Watchdog" tab is opened
   **Then** it lists the transitions newest first with times, states and reasons (silence start, ask, flag, clear, long-running, false-alarm mark), pages by `before`, and new rows arrive by `watchdog.logged` while it is open.

3. **Weekly read** (R5; AD-68; OKR-3 and its counter-metric)
   **Given** a run with one flagged episode marked false, one recovered episode and one automatic ask
   **When** `GET /api/v1/metrics/weekly` is read
   **Then** `watchdog` shows `episodes`, `flags`, `flagLatencyMedianMs`, `flagLatencyP90Ms`, `falseAlarms 1`, `workingDays`, `falseAlarmsPerWorkingDay` and `asks {auto, manual}`, and the `/metrics` view shows them.

4. **Doctor** (R8; AD-70)
   **Given** the installed versions
   **When** `agent-hub doctor` runs, and with `--fixture` holding a `SubagentStart` with `agent_id` renamed (the fixture set of e2e step 7)
   **Then** it passes, then reports drift naming E04.

5. **End-to-end** (Done when; AD-70)
   **Given** `npm run e2e` on this Mac with the scaled watchdog config
   **When** the E04 steps 1–7 of the arch-epic run in `sandbox/e2e/`
   **Then** all pass, the harness counts at most 12 haiku turns for the E04 steps, and `git status` of agent-hub is unchanged
   **And** the same `npm run e2e` runs the installer round-trip against a temp `HOME` (install writes the `SubagentStart` and `SubagentStop` groups, uninstall restores the settings file byte for byte).

6. **Manual acceptance** (Done when; hitl)
   **Given** `agent-hub install` re-run with the E04 events
   **When** the user walks the arch-epic's manual acceptance list (a PhpStorm subagent in agent-hub's own repo appears under its session ≤5 s and shows finished; with lowered thresholds a subagent running `sleep 300` is flagged and the "Not stuck" mark is recorded)
   **Then** each step behaves as written, and the user records the result in the epic's Notes.

## Boundaries

- Must not change: E01–E03 metric names and the E03 `attention` block.
- Must not touch: registered client projects; the e2e runs only in `sandbox/e2e/`.
- Must not include: the first-week OKR-3 reading and the false-alarm cap; they are set at the epic's closure (epic Done when, OQ-4).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/epic-subagent-watchdog.md, sections Requirements (R4, R5, R8), Done when
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md, sections Verification gates and end-to-end check, Web client additions; AD-67, AD-68, AD-70; Open questions (OQ-4, OQ-E04-2)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/contract.yaml, path `/api/v1/sessions/{sessionId}/watchdog`, `/api/v1/commands/subagents.markFalseAlarm`, schemas `WatchdogLogEntry`, `WatchdogMetrics`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md (AD-33 metrics, AD-35 doctor, AD-36 sandbox harness)
- spike — spikes/e04-probe/README.md
