---
title: "E04 Subagent watchdog — epic technical design"
template: arch-epic
label: "Epic Technical Design"
version: 1.0.0
category: delivery
status: final
created: "2026-12-02"
updated: "2026-12-02"
companions:
  - contract.yaml
sources:
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/epic-subagent-watchdog.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - docs/decisions.md
  - spikes/e04-probe/README.md
  - spikes/e02-probe/README.md
  - spikes/e03-probe/README.md
  - spikes/hook-probe/README.md
---

# E04 Subagent watchdog — epic technical design

## Table of Contents

- [Context and inherited spine](#context-and-inherited-spine) — epic, OKR-3 bands, invariants, binding AD-n
- [Codebase grounding](#codebase-grounding) — what E01–E03 provide; e04-probe facts (hooks, trace, CPU, ask reach)
- [Story seam contracts](#story-seam-contracts) — subagent model, API additions, hook additions, config
- [Data schema and migrations](#data-schema-and-migrations) — `subagents`, `watchdog_events`, metric names
- [Component and state flows](#component-and-state-flows) — modules, lifecycle, signs of life, silence clock, ask, restart and wake, web, gates
- [AI and probabilistic boundaries](#ai-and-probabilistic-boundaries) — the ask is the hub's only automatic message
- [Invariants and decisions](#invariants-and-decisions) — AD-61…AD-70
- [Stack](#stack) — no new dependencies
- [Spine impact and deferred](#spine-impact-and-deferred) — settled deferred rows, spine and E01–E03 updates, slicing
- [Open questions](#open-questions) — what needs the user
- [Assumptions](#assumptions) — guesses to confirm

## Context and inherited spine

Designs [E04 Subagent watchdog](../epic-subagent-watchdog.md) (R1–R8, C1–C10) under the final [architecture spine](../../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md) and the final arch-epics of [E01](../../epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md), [E02](../../epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md) and [E03](../../epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md). API v1 is extended additively in the companion [contract.yaml](contract.yaml). No epic PRD and no UX epic exist (epic Notes). The spine's two deferred watchdog rows are settled in [Spine impact and deferred](#spine-impact-and-deferred) from the [e04-probe spike](../../../../../spikes/e04-probe/README.md).

| Target | Passable | Good | Where E04 meets it |
|---|---|---|---|
| Stuck subagents caught (OKR-3) | ≤10 min from silence start to flag | ≤5 min (Great ≤2 min) | Flag at `watchdogFlagMs` (540 s) after silence starts, evaluated on every signal and every 10 s probe tick, with trace and CPU signs recorded up to one tick late: worst case ≈560 s (AD-65). Good needs the user to lower the threshold (OQ-4) |
| Counter-metric: false stuck alarms per working day | cap set from practice (OQ-4) | — | Long tools with CPU never go silent (AD-63); waits on the user pause the clock (AD-64); each flag can be marked false and is counted (AD-68) |
| Hub state is fresh (OKR-4) | ≤5 s | ≤2 s | Subagent rows appear and finish from hooks (≤1 s), silence and flag transitions are pushed as events at once (AD-69) |
| Counter-metric: hub load | ≤5% of one core hourly, RSS ≤300 MB | — | No new process: the existing 10 s `ps` call gains one column, plus one `stat` per running subagent per tick (AD-63) |

Invariants, by handle: one core, interfaces as clients (INV-1); first answer wins (INV-2); private links only (INV-3); sessions stay isolated (INV-4); client projects untouched in git (INV-5); agents never depend on the hub (INV-6, the ask rules here).

Binding spine decisions, cited and not re-derived: session id is identity, subagents keyed by `(sessionId, agent_id)` (AD-3); four sources, one precedence (AD-4, subagent lifecycle row); command hooks through one shim (AD-5); one transcript adapter (AD-7); control routed by holder (AD-9); API v1 (AD-11); paired device keys (AD-12); subagent watchdog (AD-15, built and narrowed here); activity kind is core data (AD-16); recovery re-reads, never resumes (AD-17); metadata-only store (AD-18); no content between sessions (AD-20); one web client (AD-21); core-recorded metrics (AD-22). From E01: one reducer (AD-25), shim and ingress (AD-27), installer (AD-28), event stream (AD-31), store (AD-32), metrics schema (AD-33), doctor (AD-35), sandbox harness (AD-36). From E02: conversation read on demand (AD-38), router (AD-40), host frames drive state (AD-43), drift checks (AD-49). From E03: one attention domain with `agentId` (AD-50).

User decisions in force: 2026-12-01 "Stuck detection asks before it flags" (docs/decisions.md) — revisited by OQ-E04-1 below after the spike showed what an ask can reach.

## Codebase grounding

**Code at planning time** (branch `epic-session-roster`, all of E01, E02 stories 1–4 and 6, E03 stories 1 and 5 merged):

| Area | What exists | E04 builds on it by |
|---|---|---|
| Hook list | `packages/hook-shim/events.json` v1 with 11 events, all E01; the same list in `adapters/hook-ingress/meta.ts` `HOOK_EVENTS` (parity tests in core and hook-shim); installer block from `events.json` (`packages/cli/src/install/settings-block.ts`) | adding `SubagentStart` and `SubagentStop` (async) |
| Ingress whitelist | `HOOK_META_LIMITS` already passes `agent_id`, `agent_type`, `tool_use_id`, `prompt_id`, `tool_name`, `transcript_path`, `agent_transcript_path` | adding `background_tasks` (ids and status only) and `run_in_background` (boolean, from `PreToolUse Agent`) |
| Reducer | `domain/roster.ts`, rows P1–P9, X1/X2, H1–H15, HL1–HL6, A1–A3, R1. Subagent `PreToolUse` is dropped at row H8 (`if (!main) return false; // H8: subagent tools arrive with E04`); `OpenTool.agentId` exists (always null); `waitOwner` already holds a subagent's `agent_id` during its permission prompt | leaving the roster's main-agent rows unchanged and feeding subagent signals to a new `domain/watchdog` (AD-61) |
| Process probe | `adapters/process-probe.ts`: every 10 s one `ps -A -o pid=,ppid=,time=`, `treeCpu` per live session PID, kept in memory ("story 1.8, for E04") | adding `etime=` and a per-tool CPU read (AD-63) |
| Transcript adapter | `adapters/transcript` (`ConversationReader` with `listSubagents`, `readSubagent` through the SDK); the conversation hub watches the main `transcript_path` only; no raw JSONL parsing | adding `SubagentFiles`: trace size by `stat` and the `meta.json` read (AD-61, AD-63), the one raw read AD-7 allows, with fixtures |
| Router | `actuators/message-router.ts` (pure): `steerOf` → `{message, interrupt, continue, stop, reason}`, `route(command, record, view)`; host channel via `adapters/host-link` frame `message{id,text,msgId}`; plugin `send_message` arrives with E02 story 2.5 | a `watchdog` origin and the ask reachability rule on top of `steer.message` (AD-66) |
| Attention | `domain/attention` with `agentId` on requests (E03 AD-50) | an open request of a subagent pauses its silence clock (AD-64) |
| Metrics | `domain/metrics` writes `metric_events` by SQL (`session.wait`, `core.reconcile`); `GET /api/v1/metrics/weekly` (`api/metrics-route.ts`, contract `v1/metrics.ts`) | new names and a `watchdog` block (AD-68) |
| Store | migrations 0001–0006 (`projects, sessions, devices, commands, metric_events, freshness_hourly, load_samples, meta, hosts, attention_requests, artifacts`) | `subagents`, `watchdog_events` (next free numbers at merge) |
| Contract | no `subagents` in the snapshot; `steer.ts` has the conversation `subagent_link` item; `errors.ts` has `subagent_not_found` | `v1/watchdog.ts` (spine contract index) |
| Web | E02 subagent trace page (`/sessions/:id/subagents/:agentId`); no subagent tree | tree under each session row, flag marks, log panel |
| E2E | `e2e/src` harness (`claude -p` stream-json, settings in `.harness/`), sandbox `sandbox/e2e/`, gated by `AGENT_HUB_E2E=1`; fixtures `packages/core/fixtures/claude-2.1.333` | `run-e04` scenarios and 2.1.334 subagent fixtures |
| Config | `packages/core/src/config.ts` (zod, flat keys, all defaulted) | `watchdog*` keys (AD-65) |

**Spike facts** ([e04-probe](../../../../../spikes/e04-probe/README.md), Claude Code 2.1.334, haiku, sandbox under `/private/tmp`, hooks only from project-local settings):

| Check | Result | Drives |
|---|---|---|
| `SubagentStart` payload | `agent_id, agent_type, cwd, hook_event_name, prompt_id, session_id, transcript_path`; no `tool_use_id`, no `agent_transcript_path` | AD-61 |
| Subagent's own hooks | `PreToolUse`/`PostToolUse` carry `agent_id` and `agent_type`; `SubagentStop` adds `agent_transcript_path` and `background_tasks` | AD-61, AD-63 |
| Order | Parent `PreToolUse Agent` 35–50 ms before `SubagentStart`; foreground: `SubagentStop` then parent `PostToolUse Agent` (same `tool_use_id`); background: parent `PostToolUse Agent` 28 ms after start, every parent `Stop` lists it in `background_tasks` (`id, type: subagent, status: running, agent_type, description`), and its end starts a parent turn by itself | AD-61, AD-62 |
| Trace layout | `<transcript dir>/<session_id>/subagents/agent-<agent_id>.jsonl` and `.meta.json` (`toolUseId`, `requestShape` foreground/background, `spawnDepth`, `finished: true` at the end), created ≤2 s after start | AD-61, AD-62 |
| Trace growth | None during a 70 s tool call; grows only when a message is written | AD-63 |
| Tool CPU | Tool runs as `zsh → bash → <command>` under the CLI; `sleep` adds no CPU, a busy loop ~1 s/s; the CLI itself grows 10–30 ms per 2 s regardless | AD-63 |
| Ask to a parent in a foreground `Agent` call | Queued; reached the parent only after the subagent returned (52 s later) | AD-66 |
| Ask to a background subagent's parent | Answered in 1.3 s from memory; nothing reached the subagent | AD-66 |
| `SendMessage` relay to a running subagent | "queued for delivery … at its next tool round"; arrived only after its tool call ended | AD-66 |
| `claude agents --json` | No subagent data; a session with a running background subagent stays `busy` after its turn ended | AD-62 |

## Story seam contracts

The machine-readable additions are the companion [contract.yaml](contract.yaml) (OpenAPI 3.1 additions plus `x-hook-additions`). At build time `packages/contract/src/v1/watchdog.ts` (spine contract index) becomes the source of truth; `contract:check` must stay green (additive only).

### Subagent model (AD-61, AD-65)

```mermaid
erDiagram
  SESSION ||--o{ SUBAGENT : spawns
  SUBAGENT ||--o{ WATCHDOG_EVENT : logs
  SUBAGENT ||--o{ ATTENTION_REQUEST : raises
```

| Field (wire, `SubagentSummary`) | Meaning |
|---|---|
| `sessionId`, `agentId`, `projectId` | identity `(sessionId, agentId)` (AD-3) |
| `agentType` | from `SubagentStart` (`general-purpose`, `Explore`, a custom name) |
| `shape` | `foreground` \| `background` \| `unknown` (AD-61) |
| `parentToolUseId` | the parent's `Agent` call, null until linked |
| `state` | `running` \| `silent` \| `status_asked` \| `flagged_stuck` \| `finished` (AD-65) |
| `activity` | `{kind, since, tool}` with the AD-16 kinds (`thinking`, `writing`, `searching`, `running`, `calling_user`) |
| `inTool` | `{name, since, cpuActive}` while a tool call of its own is open, else null; the open tool is persisted on the `subagents` row so it survives a restart |
| `longRunning` | true after `watchdogLongRunningMs` in one tool call (informational) |
| `startedAt`, `endedAt`, `endReason` | `endReason`: `stopped` \| `parent_returned` \| `interrupted` \| `session_gone` \| `reconciled` |
| `lastSignAt`, `silentSince` | last sign of life; silence start of the open episode, else null |
| `episode` | the open or last silence episode, as the contract's `episode` object (`episodeId, silentSince, askedAt, askSkipped, flaggedAt, flagReason, falseAlarm, endedAt, outcome`); `flagReason` `no_output` \| `tool_no_cpu`. Rebuilt from `watchdog_events` at start; only `episode_id`, `flagged_at`, `flag_reason` and `asked_at` are columns |
| `ask` | `{possible, reason}`: whether a manual ask can go now (AD-66) |

### Interface API v1 additions (AD-11, additive)

| Method and path | Purpose | Errors (beyond E01 common) |
|---|---|---|
| `GET /api/v1/snapshot` | gains `subagents: SubagentSummary[]` (every subagent of sessions in the roster window) | — |
| `GET /api/v1/sessions/{sessionId}/watchdog?limit&before` | the session's watchdog log, newest first | `session_not_found` 404 |
| `POST /api/v1/commands/subagents.askStatus` | `{sessionId, agentId}` → `{delivery, messageId}` (manual ask, AD-66) | `subagent_not_found` 404, `ask_not_possible` 422 (`details.reason` an `AskReason`; with `no_message_channel` also `details.steerReason` from the router), `session_not_live` 409, `channel_busy` 409, `channel_failed` 502 |
| `POST /api/v1/commands/subagents.markFalseAlarm` | `{sessionId, agentId, episodeId, falseAlarm: true\|false}` → `{episodeId, falseAlarm}` | `subagent_not_found` 404, `episode_not_flagged` 409 |

**Session additions.** `Session.subagentCounts {running, silent, flagged}`; `session.updated` fires when they change.

**Events** (sequenced, metadata only): `subagent.updated {subagent: SubagentSummary}` (any field change), `watchdog.logged {entry: WatchdogLogEntry}` (for open log panels). `WeeklyMetrics` gains `watchdog` (AD-68).

### Hook additions (extend E01 AD-27)

| Change | Rule |
|---|---|
| `events.json` | adds `SubagentStart` (`async: true`, `timeoutSec 10`, `maxTimeSec 3`, `epic: E04`, `requiredFields: hook_event_name, session_id, agent_id, agent_type, transcript_path`) and `SubagentStop` (same, `requiredFields` + `agent_transcript_path`); `HOOK_EVENTS` in `meta.ts` changes in step |
| Extractors | `parseHookMeta` keeps only top-level strings, so E04 adds dedicated extractors beside it (as E02's `shareFieldsOf`): `agentCallOf` (`PreToolUse` with `tool_name` `Agent`/`Task` → `{runInBackground: boolean \| null}` from `tool_input.run_in_background`, nothing else of the input), `backgroundTasksOf` (`Stop`, `SubagentStop` → `[{id, status}]` of entries with `type: subagent`; `description` dropped, AD-18), and `isInterruptOf` (`PostToolUseFailure` → boolean; reuse E03's if it exists) |
| Roster rows | `hookRow` gains H16 `SubagentStart` (no change to the main session) and H17 `SubagentStop` (no change, except that it clears the session's waiting state when `waitOwner` is that `agent_id`) |
| Shim | unchanged |

### Session-host and router use (E02 AD-40, AD-44, no protocol change)

The ask is a `message` frame (host) or route `send_message` (plugin, after E02 story 2.5) with fixed text (AD-66). The router gains an `origin` field (`user` \| `watchdog`) on `sendMessage` for logging and metrics only; channel choice is unchanged.

### Config additions (`~/.agent-hub/config.json`)

| Key | Default | Note |
|---|---|---|
| `watchdogEnabled` | `true` | off: subagents still shown, no silence states |
| `watchdogSilentMs` | `360000` | silent mark (spine start value: 6 min) |
| `watchdogAskMs` | `360000` | automatic ask delay, measured from silence start |
| `watchdogFlagMs` | `540000` | flag, measured from silence start (spine: 9 min) |
| `watchdogAllowSlowFlag` | `false` | must be `true` for `watchdogFlagMs` > 580000 (keeps the 10 min band with the 10 s tick lag, AD-65) |
| `watchdogLongRunningMs` | `3600000` | informational mark (spine: 60 min) |
| `watchdogCpuLifeMs` | `50` | tool CPU growth per probe tick that counts as life |
| `watchdogAutoAsk` | `false` | OQ-E04-1; automatic ask for background subagents only |
| `watchdogAskDailyCap` | `20` | automatic asks per local day, all sessions (spine AI boundaries) |

Keys follow `config.ts` (`*Ms` with the `ms` zod helper), so the e2e runs on scaled-down values. The core reads them at start (R6) and refuses to start with `config_invalid` unless `watchdogSilentMs ≤ watchdogAskMs < watchdogFlagMs` and `watchdogSilentMs < watchdogFlagMs`, and unless `watchdogFlagMs ≤ 580000` or `watchdogAllowSlowFlag` is true.

## Data schema and migrations

One forward-only migration per story that adds storage (`packages/core/migrations/NNNN-e04-<name>.sql`, numbered at merge): `subagents` (story 1), `watchdog_events` (story 2).

| Table | Columns | Indexes |
|---|---|---|
| `subagents` | `session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE`, `agent_id TEXT NOT NULL`, `project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE`, `agent_type TEXT NOT NULL`, `shape TEXT NOT NULL`, `parent_tool_use_id TEXT`, `state TEXT NOT NULL`, `started_at INTEGER NOT NULL`, `ended_at INTEGER`, `end_reason TEXT`, `last_sign_at INTEGER NOT NULL`, `silent_since INTEGER`, `episode_id TEXT`, `flagged_at INTEGER`, `flag_reason TEXT`, `asked_at INTEGER`, `long_running_at INTEGER`, `open_tool_use_id TEXT`, `open_tool_name TEXT`, `open_tool_started_at INTEGER` (the subagent's open tool, so CPU credit survives a restart, AD-63); PK `(session_id, agent_id)` | `(state)` where `state <> 'finished'` |
| `watchdog_events` | `id TEXT PK` (`wdg_<ULID>`), `session_id TEXT NOT NULL`, `agent_id TEXT NOT NULL`, `episode_id TEXT`, `at INTEGER NOT NULL`, `kind TEXT NOT NULL`, `from_state TEXT`, `to_state TEXT`, `reason TEXT`, `detail_json TEXT` (codes only: tool name, `cpuActive`, channel, false-alarm flag) | `(session_id, at)`; `(episode_id)` |

- **What is not stored (AD-18).** No trace text, no tool input, no `background_tasks` description, no reply to an ask. Activity and `inTool.cpuActive` are memory-only; the open tool's id, name and start time are columns so a restart keeps crediting its CPU.
- **Metric names added** to `metric_events` (AD-33, AD-68): `subagent.silence` (one row per silence episode), `subagent.ask` (one per ask, `origin` `auto|manual`), `subagent.false_alarm` (one per mark).
- **Retention.** `subagents` rows of sessions that left the roster window are deleted after 30 days; `watchdog_events` and metrics 400 days.
- **Rollback.** Restore the pre-migration backup (E01 AD-32); E01–E03 code does not read the new tables.

## Component and state flows

### Core modules

| Module | Owns |
|---|---|
| `domain/watchdog` | subagent model, linking and end rules, the open tools of every agent of a watched session (for CPU attribution), signs of life, silence clock and pauses, state machine, ask decision, log writes. Wiring: the core's signal pipeline calls `watchdog.observe(signal)` after the roster reducer applied it (as it calls `Metrics.observe`); the roster forwards nothing. No `prompt_id` stale guard of the roster applies to hooks carrying an `agent_id` (a subagent's hooks carry the parent's current `prompt_id`, e04-probe bg log) |
| `adapters/process-probe` | per-session tree CPU (E01) plus per-tool CPU since a given start time (AD-63) |
| `adapters/transcript` | `SubagentFiles`: `meta.json` read (`toolUseId`, `requestShape`, `finished`) and trace `stat`, with fixtures per Claude Code version (AD-7) |
| `actuators/message-router` | `origin` on `sendMessage`; ask reachability helper (AD-66) |
| `domain/metrics` | episode, ask and false-alarm metrics; weekly `watchdog` block (AD-68) |
| `api` | snapshot field, log route, two commands, events |
| `web` | subagent tree, marks, ask and false-alarm actions, log panel |

### Subagent lifecycle (AD-61, AD-62)

```mermaid
sequenceDiagram
  participant CLI as Session CLI
  participant Sh as Hook shim
  participant Core as Core (roster + watchdog)
  participant Fs as Trace files
  CLI->>Sh: PreToolUse Agent (tool_use_id, run_in_background)
  Sh->>Core: remembered as the session's pending Agent call
  CLI->>Sh: SubagentStart (agent_id, agent_type)
  Sh->>Core: track (sessionId, agentId); link to the pending Agent call
  Core->>Fs: meta.json (toolUseId, requestShape) within 5 s
  CLI->>Sh: PreToolUse / PostToolUse with agent_id
  Sh->>Core: sign of life, inTool
  CLI->>Sh: SubagentStop
  Sh->>Core: finished (stopped)
```

- **Track** only on `SubagentStart`; a `SubagentStop` or tool hook with an unknown `agent_id` is ignored (AD-15; hook-probe: plugin helper agents).
- **Link and shape.** The pending `PreToolUse Agent` of the same session (oldest unlinked, within 2 s) gives a provisional `parentToolUseId`, and `shape` from `agentCallOf` (`true` → background, `false` → foreground, absent → `unknown`). The `meta.json` read (at once when the file exists, else on the next tick) confirms or corrects both (`toolUseId`, `requestShape`); only a confirmed link is final.
- **End** on the first of: `SubagentStop` (`stopped`); the parent's `PostToolUse`/`PostToolUseFailure` `Agent` with the `tool_use_id` that `meta.json` confirmed, for a subagent whose `requestShape` is `foreground` (`parent_returned`, or `interrupted` when `isInterruptOf`); the session leaving live (`asleep`, `ended`: `session_gone`); a parent `Stop` whose `backgroundTasksOf` (entries `type: subagent`) no longer lists a tracked running background subagent, or `meta.json` `finished: true` at a reconcile (`reconciled`). A provisional link never ends a subagent. A background subagent outlives its parent's `PostToolUse Agent` and stays running while the parent's `Stop` lists it.
- **Reopen.** A hook carrying the `agent_id` of a subagent ended by anything but `SubagentStop` returns it to `running` (`endReason` cleared, log row `reopened`), so a wrong end costs one short flicker, not a lost subagent.

### Signs of life and the silence clock (AD-63, AD-64)

| Signal | Counts as life for | Source |
|---|---|---|
| Any hook carrying its `agent_id` (`PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `PermissionDenied`, `SubagentStart`, `SubagentStop`) | that subagent | hook ingress |
| Trace `.jsonl` size grew since the last tick | that subagent | `SubagentFiles.stat`, every probe tick |
| CPU of its own tool's processes grew by ≥ `watchdogCpuLifeMs` since the last tick | that subagent only | process probe and attribution below |
| Not life | — | stream heartbeats, the parent's own hooks, tools or replies, a sibling subagent's tools, an ask's delivery, poll status, processes started before the tool (MCP servers), processes that outlive their tool |

**CPU attribution.** The watchdog keeps the open tools of every agent of a watched session (main agent and subagents: `tool_use_id`, agent, wall-clock start from `PreToolUse`, end from `PostToolUse`/`PostToolUseFailure`). Each descendant process of the session's CLI (the CLI itself excluded) is given, by its start time (`ps` `etime`), to the open tool whose `PreToolUse` is the latest one at or before that start (−1 s tolerance); a child process inherits its parent process's tool. A subagent is credited only with the CPU of processes given to its own open tool; once that tool's `PostToolUse` arrives its processes credit nobody (a dev server left running is not life). Two tools of different agents starting within the same second share their processes (accepted, logged as `ambiguous_cpu`).

- The clock runs on the core's monotonic time. A sign's time is when the core recorded it (hook arrival, or the tick that saw trace or CPU growth). `silentSince` = last sign; the episode opens when `now − lastSign ≥ watchdogSilentMs`.
- **Paused** while the subagent waits for the user: the watchdog keeps its own pause per subagent, from a `PermissionRequest` with its `agent_id` (or an E03 request with its `agentId`) until a `PostToolUse`, `PostToolUseFailure` or `PermissionDenied` with that `agent_id`, its `SubagentStop`, or the E03 request's resolution, whichever is first. Its activity is `calling_user`; when the pause ends, `lastSign` = the pause end, so a long wait never turns into an instant flag. The roster's `waitOwner` is not used (one value per session, cleared by parent transitions).
- **Restarted** at core start and on every wake reconcile (E01 wall-clock jump, AD-17): every running subagent gets `lastSign = now` and an open episode closes with outcome `reset`, so time asleep and time the hub was down never count. The open tool comes back from the `subagents` row, so its CPU keeps counting after a restart.

### State machine (AD-65)

```mermaid
stateDiagram-v2
  [*] --> running: SubagentStart
  running --> silent: no sign for watchdogSilentMs
  silent --> status_asked: automatic ask sent (watchdogAutoAsk, background only)
  silent --> flagged_stuck: watchdogFlagMs after silence start
  status_asked --> flagged_stuck: watchdogFlagMs after silence start
  silent --> running: sign of life
  status_asked --> running: sign of life
  flagged_stuck --> running: sign of life (flag cleared)
  running --> finished: end signal
  silent --> finished: end signal
  status_asked --> finished: end signal
  flagged_stuck --> finished: end signal
```

- Evaluated on every watchdog signal and on every probe tick (10 s). Trace and CPU signs are recorded at the tick that sees them (up to 10 s after the real activity), so a flag comes ≤ `watchdogFlagMs` + 20 s after the real last activity (≈560 s with defaults; ≤600 s for any `watchdogFlagMs` ≤ 580 000, inside OKR-3 Passable).
- `flagReason` = `tool_no_cpu` when a tool call is open (the flag names the tool and how long it has been open), else `no_output`.
- `longRunning` is set at `watchdogLongRunningMs` in one tool call, whatever the CPU; it never moves the state (AD-15).
- A subagent of a session that is `asleep` or `ended` is `finished` (`session_gone`), so it is never asked or flagged (INV-6).

### Status ask (AD-66)

| Case | Automatic ask (`watchdogAutoAsk: true`) | Manual ask (`subagents.askStatus`) |
|---|---|---|
| Subagent not `silent` or `flagged_stuck` | never | refused `ask_not_possible` (`not_silent`) |
| An ask (automatic or manual) already went in this episode | never | refused `ask_not_possible` (`already_asked`) |
| Background subagent, parent live and `idle` with no open main-agent `Agent` call, `steer.message` true | once at `watchdogAskMs`, within `watchdogAskDailyCap` | allowed |
| Background subagent, parent working (mid-turn, no open `Agent` call) | waits: sent when the parent turns `idle` before the flag, else `ask_skipped: parent_busy` | allowed (it arrives at the parent's next tool round) |
| Parent waiting for the user, or itself inside a foreground `Agent` call | never (`parent_busy`) | refused `ask_not_possible` (`parent_busy`) |
| Foreground or `unknown` subagent | never, logged `ask_skipped: parent_in_subagent_call` | refused `ask_not_possible` (`parent_in_subagent_call`) |
| Parent asleep or ended | never (`session_not_live`) | refused `session_not_live` |
| Parent with no message channel (terminal, `--bg`, plugin before E02 story 5) | never (`no_message_channel`) | refused `ask_not_possible` (`no_message_channel`, `details.steerReason` = the router's reason) |
| Daily cap reached | never (`daily_cap`) | allowed (a user command is not capped) |

At most one ask per silence episode of a subagent, automatic or manual. A sent ask (either origin) moves a `silent` subagent to `status_asked`; a `flagged_stuck` one stays flagged. The automatic ask is never sent by a reconcile.

The text is fixed: `agent-hub status check: your background agent <agentType> (started <HH:MM>) has shown no activity for <N> min. Check on it with your own tools and reply in one line; change nothing else.` It names nothing outside the session (AD-20). The reply is never read by the core; the ask never counts as a sign of life. The ask is written to the log (`ask_sent`, channel) and as a `subagent.ask` metric.

### Restart and wake (AD-64, AD-17)

On core start the watchdog loads non-finished `subagents` rows of live sessions with their open tool (`open_tool_*` columns, so a CPU-busy long tool keeps its credit), rebuilds each `episode` from `watchdog_events`, re-reads their `meta.json` (`finished` → `reconciled`), drops rows of sessions that are no longer live (`session_gone`), and restarts every clock. Open main-agent tools are not persisted: after a restart, processes started before it are attributed to the subagent's open tool when it is the latest known tool at their start, so a subagent may get credit it would not get otherwise (accepted: it can delay a flag, never cause one). On a wake reconcile it restarts the clocks the same way. A reconcile never asks and never flags; the first flag after a restart needs a full `watchdogFlagMs` of fresh silence. Hooks missed while the core was down (e.g. a `SubagentStart`) are not recovered: a subagent that started while the core was down is not tracked (AD-15: tracked only after `SubagentStart`).

### Web client additions

| Place | View |
|---|---|
| Sidebar session row | a chevron with counts (`2 subagents · 1 flagged`); a red flag glyph when any is flagged, an amber dot when any is silent |
| Subagent rows (expanded under the session) | type, `fg`/`bg`, activity (`running Bash 12 m`, `calling the user`), state mark: silent ("quiet 7 m"), flagged ("stuck? no output 9 m" or "stuck? Bash open 41 m, no CPU"), long-running ("long-running 64 m"), finished (greyed, end time); click opens the E02 subagent trace |
| Flag actions | "Ask for status" (shown when `ask.possible`, else its reason), "Not stuck" (false-alarm mark, undoable) |
| `/sessions/:sessionId` (E02) | a "Watchdog" tab with the session's log |

### Verification gates and end-to-end check

| Gate | What | Where |
|---|---|---|
| Unit | linking (both arrival orders, parallel Agent calls, no `PreToolUse`, provisional link never ends, reopen), end rules, signs of life (each source, CPU attribution to the latest open tool by process start, sibling and parent tools not credited, processes outliving their tool, CLI excluded), clock pause per subagent and restart, every state transition with injected time, ask table rows, config validation | `packages/core/src/domain/watchdog/*.test.ts` |
| Adapters | `ps` parsing with `etime`; `meta.json` and layout fixtures for 2.1.334 (foreground, background, finished) | `packages/core/test/adapters` |
| Contract | snapshot `subagents`, log route, commands, events validate; `contract:check` additive | `packages/contract/test`, `packages/core/test/api` |
| Web | tree, marks and actions from fixtures; agent type rendered as text | `packages/web/src/**` |
| End-to-end | script below | `e2e/src/run-e04.ts` (called from `npm run e2e`) |

**Scripted end-to-end** (`npm run e2e`, this Mac, `sandbox/e2e/` only, haiku, scaled config `watchdogSilentMs 15000`, `watchdogAskMs 20000`, `watchdogFlagMs 30000`, `watchdogLongRunningMs 40000`, `watchdogAutoAsk true`, ≤ about 8 short turns):

1. **Tree.** A harness session starts a foreground subagent that runs `sleep 60`: the subagent appears ≤5 s after `SubagentStart` with `shape foreground` and the linked `parentToolUseId`.
2. **Silence and flag.** The same subagent turns `silent` at 15 s and `flagged_stuck` (`tool_no_cpu`, Bash) ≤40 s after its last sign; no ask was sent (`ask_skipped: parent_in_subagent_call`); the subagent finishes and shows `finished`.
3. **Long legitimate work.** A subagent runs a 60 s CPU-busy command: never `silent`, `longRunning` at 40 s, no flag.
4. **Automatic ask.** With `watchdogAskDailyCap 1`, a hub-launched agent (E02) starts a background subagent running `sleep 25; echo x; sleep 60` and ends its turn: in the first silence exactly one ask reaches the idle parent at 20 s (host channel) and the state is `status_asked`; the `echo` ends the episode; in the second silence `ask_skipped: daily_cap` is logged and the flag follows at 30 s.
5. **Restart.** The dev core is killed and restarted twice: once while a subagent is silent (the tree is restored, no ask and no flag within the first `watchdogFlagMs`), once while a subagent runs a 60 s CPU-busy tool (it keeps `inTool` and is never flagged).
6. **False alarm and metrics.** A flag is marked "not stuck"; the weekly read shows the episode, the flag latency, one false alarm and the working-day count.
7. **Doctor.** E04 checks pass; `--fixture` with a renamed `agent_id` in `SubagentStart` reports drift.

**Manual acceptance** (the user, once): with `agent-hub install` re-run, a PhpStorm session in agent-hub's own repo starts a subagent; the hub shows it under the session ≤5 s, shows it finished; with `watchdogSilentMs`/`watchdogFlagMs` lowered for the check, a subagent asked to run `sleep 300` is flagged and the "Not stuck" mark is recorded.

## AI and probabilistic boundaries

The hub runs no model. E04 adds the only message the hub may send without a user command (spine AI boundaries):

| Surface | Agent's reach | Guard |
|---|---|---|
| Automatic status ask | a turn of the parent agent (the user's tokens) | off by default (OQ-E04-1); background subagents only; once per episode; `watchdogAskDailyCap` 20 per day; live non-asleep sessions only; never during a reconcile (AD-66) |
| Ask text | read by the parent agent | fixed text naming only the subagent's type and start time; no other session's data (AD-20) |
| Parent's reply | could say anything | never parsed or stored; never a sign of life; the flag logic does not trust agent words |
| Flag | a heuristic | never stops, interrupts or restarts anything; the user decides and can mark it false (AD-67) |

## Invariants and decisions

### AD-61 — Subagents live in `domain/watchdog`, tracked from `SubagentStart`, linked through the parent's Agent call
- **Binds:** E04, E05
- **Prevents:** helper agents in the tree; subagent tools moving the main session's activity; two modules owning subagent state.
- **Rule:** `domain/watchdog` owns the subagent model. The roster reducer keeps ignoring subagent tool hooks for the main session (row H8 stays; H16 and H17 are no-ops except that `SubagentStop` clears a wait owned by that `agent_id`); the core's signal pipeline then hands every signal to `watchdog.observe` (the roster forwards nothing). No roster `prompt_id` stale guard applies to hooks carrying an `agent_id`. A subagent exists only after `SubagentStart` and is keyed `(sessionId, agentId)`. A provisional `parentToolUseId` and `shape` come from the pending `PreToolUse Agent` (oldest unlinked within 2 s; `run_in_background` absent → `unknown`) and are final only once confirmed from `meta.json` (`toolUseId`, `requestShape`), read only by `adapters/transcript`.
- **Why:** `SubagentStart` carries no `tool_use_id` (e04-probe 1); `meta.json` does.

### AD-62 — A subagent ends on the first end signal
- **Binds:** E04, E05
- **Prevents:** subagents shown running forever after a missed `SubagentStop`; background subagents closed when their parent's `Agent` call returns.
- **Rule:** End signals in order of arrival: `SubagentStop`; parent `PostToolUse`/`PostToolUseFailure` `Agent` with the `tool_use_id` `meta.json` confirmed, for a confirmed foreground subagent only; the session no longer live; `meta.json` `finished: true` at a reconcile. A background subagent stays running while every parent `Stop` lists it in `background_tasks` (entries `type: subagent`); a parent `Stop` that omits a tracked running background subagent ends it (`reconciled`). A later hook with the `agent_id` of a subagent ended other than by `SubagentStop` reopens it.

### AD-63 — Three signs of life, CPU filtered by start time
- **Binds:** E04
- **Prevents:** a long tool with CPU flagged as stuck (PRD: a 40-minute import); MCP servers and the CLI's own housekeeping hiding a stuck tool; a new process for sampling.
- **Rule:** Life = a hook with the subagent's `agent_id`, growth of its trace file, or growth ≥ `watchdogCpuLifeMs` per tick of the CPU of processes attributed to its own open tool. Each descendant of the session's CLI (the CLI excluded) is attributed by its start time to the open tool, of any agent of the session, whose `PreToolUse` is the latest at or before that start (−1 s), children inheriting their parent's tool; processes of a closed tool credit nobody. Sampling uses the existing 10 s `ps` call plus `etime`; trace growth is one `stat` per running subagent per tick.
- **Why:** trace files do not grow during a tool call and `sleep`-like waits use no CPU (e04-probe 5, 6).

### AD-64 — The silence clock is monotonic, pauses for the user and restarts on start and wake
- **Binds:** E04
- **Prevents:** flags caused by Mac sleep, a hub restart or a subagent waiting on a permission prompt.
- **Rule:** Silence is measured on the core's monotonic clock from the last sign of life, a sign's time being when the core recorded it. The watchdog keeps its own pause per subagent, from a `PermissionRequest` with its `agent_id` (or an E03 request with its `agentId`) to the first `PostToolUse`, `PostToolUseFailure` or `PermissionDenied` with that `agent_id`, its `SubagentStop`, or the E03 request's resolution; at the pause end `lastSign` = the pause end. The roster's `waitOwner` is not used. Core start and every wake reconcile set every running subagent's last sign to now and close any open episode with outcome `reset`.
- **Amendment 2026-12-03 (story 4.2 follow-up review):** the pause also ends when the session's roster record leaves `waiting` with `waitingFor` `permission_prompt` through a poll or probe (a terminal or IDE approval sends no hook; the poll flips to busy about 1 s after the decision), and when `attention.resolved` for the subagent arrives (also when the request opens and resolves between two ticks). At either end the subagent's open tool calls are marked ready at that time so CPU attribution of the approved tool's process starts there. A restart while the roster record is `waiting`/`permission_prompt` seeds the pause.

### AD-65 — States and thresholds keep the flag inside 10 minutes
- **Binds:** E04, E05
- **Prevents:** a configuration that cannot meet OKR-3 Passable; a stuck flag by elapsed time alone.
- **Rule:** States `running → silent → status_asked → flagged_stuck | running`, and `finished` (spine AD-15); `inTool` and `longRunning` are fields, not states. Defaults `watchdogSilentMs 360000`, `watchdogAskMs 360000`, `watchdogFlagMs 540000`, `watchdogLongRunningMs 3600000`, all measured from silence start except the long-running mark. Evaluation on every signal and every 10 s tick. The core refuses a config unless `watchdogSilentMs ≤ watchdogAskMs < watchdogFlagMs` and `watchdogSilentMs < watchdogFlagMs`, and refuses `watchdogFlagMs > 580000` unless `watchdogAllowSlowFlag` is true (580 s plus up to 20 s of detection lag stays within 10 min). Thresholds are tuned by the user (OQ-4).

### AD-66 — The status ask goes only where it can arrive, and is off by default
- **Binds:** E04, E02 (router), E06 (manual ask from the phone)
- **Prevents:** messages to asleep agents (INV-6); an ask that waits inside a foreground parent and lands after the subagent returned; spending the user's tokens on answers from memory.
- **Rule:** The automatic ask runs only when `watchdogAutoAsk` is true (default false, OQ-E04-1), only for a background subagent whose parent is live, not asleep, has `steer.message`, and is `idle` with no open main-agent `Agent` call, at most once per silence episode at or after `watchdogAskMs` and before the flag, within `watchdogAskDailyCap`, and never during a reconcile. The manual ask (`subagents.askStatus`) needs a `silent` or `flagged_stuck` background subagent and a parent that is not waiting for the user and not inside a foreground `Agent` call; it is not capped per day but shares the one-ask-per-episode limit. Refusals are `ask_not_possible` with an `AskReason`. Foreground and `unknown` subagents are never asked; the reason is logged. Both go through `actuators/message-router` with fixed text and `origin: watchdog`; the reply is never read; an ask is not a sign of life.
- **Why:** e04-probe 9–11: no channel reaches a subagent inside a tool or model call, and a parent in a foreground `Agent` call receives messages only after it returns.

### AD-67 — The watchdog log holds transitions and codes only; the user's false-alarm mark is part of it
- **Binds:** E04
- **Prevents:** trace content in the store (AD-18); flags nobody can audit.
- **Rule:** Every transition and decision is one `watchdog_events` row: `tracked`, `silence_start`, `ask_sent`, `ask_skipped`, `flagged`, `cleared`, `reset`, `long_running`, `finished`, `reopened`, `false_alarm`, `false_alarm_undone`, with times, states, reason codes and the tool name. The user marks a flagged episode false (or undoes it) by command; nothing else changes the mark.

### AD-68 — Episodes are the OKR-3 source
- **Binds:** E04
- **Prevents:** OKR-3 computed outside `domain/metrics` (AD-22).
- **Rule:** One `subagent.silence` metric row per episode: `started_at` = silence start, `ended_at` = flag time, else recovery, finish or reset; `origin` = outcome (`flagged`, `recovered`, `finished`, `reset`); `detail` = asked or not. `subagent.ask` per ask (`origin auto|manual`), `subagent.false_alarm` per mark. The weekly `watchdog` block: episodes, flags, flag latency median and p90 (silence start → flag), false alarms, working days (local days with at least one live registered session) and false alarms per working day, asks by origin.

### AD-69 — Subagents reach interfaces as summaries and events
- **Binds:** E04, E05, E06
- **Prevents:** each interface deriving watchdog state; trace text in events.
- **Rule:** The snapshot carries `subagents: SubagentSummary[]`; every change is a sequenced `subagent.updated`; `Session.subagentCounts` summarises them for the sidebar row; the log is read by GET and `watchdog.logged` while a panel is open. Trace content stays behind the E02 subagent conversation route.

### AD-70 — E04 hook additions, drift checks and end-to-end
- **Binds:** E04
- **Prevents:** a Claude Code release renaming subagent fields silently; E04 hooks installed outside the one block.
- **Rule:** `events.json` adds `SubagentStart` and `SubagentStop` (async) and the installer re-writes the block as a unit (E01 AD-28). Doctor checks the census of both events against `requiredFields`, and the trace layout (`subagents/agent-<id>.jsonl`, `meta.json` keys `toolUseId`, `requestShape`, `finished`) against fixtures of each supported version. `npm run e2e` runs the E04 steps on scaled thresholds.

## Stack

No new dependencies.

## Spine impact and deferred

**Spine deferred rows owned by E04, settled:**

| Deferred row | Settled |
|---|---|
| Watchdog thresholds (start values ask 6 min, flag 9 min, long-running 60 min) | Kept as defaults (`watchdogSilentMs 360000`, `watchdogAskMs 360000`, `watchdogFlagMs 540000`, `watchdogLongRunningMs 3600000`), guarded to the 10 min band (AD-65); the user tunes them (OQ-4) |
| Status ask wording, and whether a parent blocked inside a subagent call can be asked | A parent inside a foreground `Agent` call cannot be asked (the message waits until the subagent returns); only a background subagent's parent can, with the fixed text of AD-66; automatic ask off by default pending OQ-E04-1 |

**Spine updates to register** (a headless run does not edit the parent; the architect or PO applies them):

1. AD-15: "The status ask goes only to a parent session that is live, not asleep and reachable" gains "and only for a background subagent; the automatic ask is switchable and off by default (E04 AD-66)"; `long_tool` is a field (`inTool.cpuActive`), not a state; the silence clock pauses while the subagent waits for the user and restarts on start and wake (AD-64).
2. AD-4 subagent lifecycle row: reconcile is `meta.json` `finished` and the parent `Stop` `background_tasks`, not file presence alone (AD-62).
3. AD-7: the adapter also reads `subagents/agent-<id>.meta.json` (raw, with fixtures).
4. Contract index: "Watchdog states and log" → designed, E04, [contract.yaml](contract.yaml) until `packages/contract/src/v1/watchdog.ts` exists.
5. Explicitly deferred decisions: mark the two E04 rows settled as above.

**E01–E03 impacts** (additive, owned by E04 stories):

- E01 AD-27: `events.json` gains `SubagentStart`, `SubagentStop`; the ingress gains the extractors `agentCallOf`, `backgroundTasksOf` and `isInterruptOf` beside `parseHookMeta`.
- E01 AD-25: row H8 stays (subagent tools never touch the main session); rows H16 (`SubagentStart`, no-op) and H17 (`SubagentStop`, clears a wait owned by that `agent_id`); the signal pipeline calls `watchdog.observe` after the reducer.
- E01 process probe: `etime` column and per-tool CPU read.
- E01 contract: `Snapshot.subagents`, `Session.subagentCounts`, `WeeklyMetrics.watchdog`.
- E02 AD-40: `origin` on `sendMessage` (`user` default); the router table is unchanged.
- E03 AD-50: open requests with an `agentId` are read by the watchdog (no change to E03).

### Suggested story slicing (vertical, for the PO)

| # | Slice | Delivers | After |
|---|---|---|---|
| S1 | See each session's subagent tree | hook additions and installer re-run, `domain/watchdog` model with linking and end rules, `SubagentFiles` meta read, `subagents` + migration, snapshot `subagents`, `subagent.updated`, `Session.subagentCounts`, sidebar tree, restart restore, doctor hook and layout checks | E01 S5, E01 S7, E01 S11, E02 S1 |
| S2 | Silent subagents are flagged while long tools are left alone | signs of life (hooks, trace growth, CPU by start time), clock pause and restart, state machine, config keys and validation, `watchdog_events` + migration, flag marks and reasons, long-running mark | S1, E01 S8, E03 S1 |
| S3 | Ask a silent subagent's session for status | AD-66 reach rules, manual `subagents.askStatus`, automatic ask behind `watchdogAutoAsk` with cap, router `origin`, ask log rows and metric | S2, E02 S2, E02 S5 |
| S4 | False alarms are counted and the E04 gate passes | `subagents.markFalseAlarm`, log route and panel, AD-68 metrics and weekly `watchdog`, `run-e04.ts`, fixtures, manual acceptance | S3, E01 S10, E02 S7 |

S1 → S2 → S3 → S4 share `domain/watchdog`, so they form one serial lane.

### Deferred to `bmad-build`

- File layout inside `domain/watchdog` and the web components.
- How many finished subagents a session row shows before "show all".
- Log message texts and the exact ask wording around the fixed fields.
- Fixture recording for 2.1.334 subagent hooks and `meta.json`.

## Open questions

- **OQ-E04-1 — Keep an automatic status ask?** (user; revisits the 2026-12-01 decision "ask before it flags"). The spike showed an ask cannot reach a stuck subagent or a parent blocked in a foreground subagent call; a background subagent's parent answers at once but from memory, at the cost of a turn of the user's tokens. Options: (a) automatic ask off by default, manual "Ask for status" on a silent or flagged background subagent, automatic ask switchable in config (recommended, built either way); (b) automatic ask on by default for background subagents; (c) no ask at all, flag only. Until answered the build uses (a).
- **OQ-4 — Thresholds and the false-alarm cap** (user, from practice). Start values: silent 6 min, flag 9 min, long-running 60 min, automatic ask at 6 min and 20 a day when on. Recommendation: keep them for the first week, read flag latency and false alarms per working day at epic closure, then set the cap and lower the flag towards OKR-3 Good (5 min) if false alarms stay rare.
- **OQ-E04-2 — Tools whose work runs outside the session's process tree** (S2 manual check). A database import through Docker or a remote server shows no CPU in the tree and looks like `sleep`; it will be flagged `tool_no_cpu` after `watchdogFlagMs`. The flag names the tool and its open time and the user can mark it false; if this is common in the user's projects, a per-project "quiet tool" list (tool name or command prefix) is the follow-up.

## Assumptions

- [ASSUMPTION: plugin and terminal sessions fire `SubagentStart`/`SubagentStop` and write the same trace layout as the spike's stream-json sessions (the hook probe saw both events in plugin sessions)]
- [ASSUMPTION: two tools of different agents of one session rarely start within the same second; when they do, their processes credit both (logged `ambiguous_cpu`)]
- [ASSUMPTION: nested subagents (`spawnDepth` > 1) emit `SubagentStart` with the parent session's `session_id` and are shown flat under the session]
- [ASSUMPTION: a model call without output longer than `watchdogSilentMs` is rare enough that `no_output` flags are mostly real (API retry loops, hangs)]
- [ASSUMPTION: subagents that started while the core was down are not tracked until their session's next `SubagentStart`; no backfill from `listSubagents`]
