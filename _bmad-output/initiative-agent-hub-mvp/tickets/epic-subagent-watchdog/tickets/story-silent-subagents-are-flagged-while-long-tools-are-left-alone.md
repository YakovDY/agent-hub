---
id: 2
type: story
title: "Silent subagents are flagged while long tools are left alone"
parent: epic-subagent-watchdog
covers: [R2, R4, R6, R7]
after: [1, '1.8', '3.1']
refined: true
hitl: false
risk: high
---

# Silent subagents are flagged while long tools are left alone

## Description

A subagent that shows no sign of life is marked silent and then flagged stuck within 10 minutes of its silence starting, with the reason, while a subagent in a tool that keeps using CPU, or waiting for the user, is never flagged; thresholds come from config.

It delivers the three signs of life (AD-63: hooks, trace growth, tool CPU filtered by process start time), the monotonic silence clock with its pause and restart rules (AD-64), the state machine and threshold validation (AD-65), the `watchdog*` config keys, the `watchdog_events` table and migration (plus the `open_tool_*` columns on `subagents`) with the log rows of AD-67 (except the ask rows, story 3, and the false-alarm rows, story 4), the `subagent.silence` metric row per episode (AD-68), and the sidebar marks (silent, flagged with reason, long-running). The ask states and actions come in story 3.

## Requirements

1. **Silent at the threshold** (R2; AD-63, AD-65)
   **Given** scaled config (`watchdogSilentMs 15000`, `watchdogFlagMs 30000`) and a subagent running `sleep 60`
   **When** 15 s pass with no hook of its own, no trace growth and no tool CPU growth
   **Then** it turns `silent` with `silentSince` = its last sign of life, and a `silence_start` row is logged.

2. **Flag inside the band** (R4; AD-65; OKR-3)
   **Given** the same subagent
   **When** 30 s of silence have passed
   **Then** it is `flagged_stuck` ≤10 s later (≤40 s after its last sign) with `flagReason tool_no_cpu` and `inTool.name Bash`, the session row shows the flag, and a `flagged` row is logged
   **And** with the default config the unit test shows the flag ≤550 s after silence starts.

3. **Long legitimate work is left alone** (R2; AD-63; PRD E04)
   **Given** a subagent running a CPU-busy command for 60 s with `watchdogLongRunningMs 40000`
   **When** the run ends
   **Then** it was never `silent`, `inTool.cpuActive` was true, `longRunning` turned true at 40 s with a `long_running` row, and no flag was raised.

4. **CPU attribution** (R2; AD-63)
   **Given** unit fixtures of `ps` output with the CLI's own CPU growing, an MCP server started before the tool growing, the parent's own Bash tool and a sibling subagent's tool growing, a process left running after its tool's `PostToolUse` growing, and the subagent's own tool processes flat
   **When** the probe tick evaluates them
   **Then** none counts as life for the subagent; only processes attributed by start time to its own open tool that grow ≥ `watchdogCpuLifeMs` do, and a background subagent that hangs while its parent keeps working is flagged.

5. **Waiting for the user is not silence** (R2; AD-64)
   **Given** a subagent with an open E03 attention request carrying its `agentId` for longer than `watchdogFlagMs`
   **When** the request is open
   **Then** its activity is `calling_user`, it is never `silent` or flagged, and the answer counts as a sign of life.

6. **A sign of life clears** (R4; AD-65)
   **Given** a `silent` and a `flagged_stuck` subagent
   **When** a hook of its own arrives or its trace grows
   **Then** it returns to `running`, the episode closes with outcome `recovered`, a `cleared` row is logged, and the `subagent.silence` metric row is closed.

7. **Restart and wake** (R7; AD-64)
   **Given** a subagent silent for 20 s
   **When** a wake reconcile runs (injected wall-clock jump) or the dev core restarts
   **Then** its clock restarts at that time, the episode closes with outcome `reset`, and no flag comes before a full `watchdogFlagMs` of fresh silence
   **And** a subagent in a CPU-busy tool when the dev core restarts keeps its open tool from the `subagents` row and is never flagged.

8. **Thresholds are configuration** (R6; AD-65)
   **Given** `~/.agent-hub/config.json` (dev) with changed `watchdog*` values
   **When** the core starts
   **Then** they take effect, and with no `watchdog*` keys the defaults are `watchdogSilentMs 360000`, `watchdogAskMs 360000`, `watchdogFlagMs 540000`, `watchdogLongRunningMs 3600000`, `watchdogAutoAsk false`, `watchdogAskDailyCap 20`, `watchdogCpuLifeMs 50`; `watchdogAskMs ≥ watchdogFlagMs`, or `watchdogFlagMs 600000` without `watchdogAllowSlowFlag`, stops the core with `config_invalid`; `watchdogEnabled false` keeps the tree but never marks silence.

9. **Load** (C8)
   **Given** 10 running subagents in unit fixtures
   **When** the probe ticks
   **Then** sampling uses the one existing `ps` call (with `etime`) and one `stat` per running subagent per tick; no new process per subagent.

## Boundaries

- Must not change: E03 attention behaviour; the roster's main-session states.
- Must not touch: registered client projects; the e2e runs only in `sandbox/e2e/`.
- Must not include: any message to an agent (story 3); stopping or interrupting a flagged subagent (epic Boundaries).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/epic-subagent-watchdog.md, sections Requirements (R2, R4, R6, R7), Done when
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md, sections Signs of life and the silence clock, State machine, Config additions, Data schema and migrations, Web client additions; AD-63, AD-64, AD-65, AD-67, AD-68
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/contract.yaml, schemas `SubagentSummary` (`inTool`, `episode`), `FlagReason`, `WatchdogLogEntry`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md (AD-50: requests carry `agentId`)
- spike — spikes/e04-probe/README.md (rows 5–7)

## Notes

- Check beyond criteria (risk high): run the arch-epic e2e steps 2–3 against the dev core with thresholds lowered only by config and look at the sidebar marks by eye.
- Open question: OQ-E04-2 (arch-epic) — a tool whose work runs outside the session's process tree (Docker, remote database) shows no CPU and will be flagged `tool_no_cpu`; the flag names the tool and its open time so the user can mark it false (story 4).
