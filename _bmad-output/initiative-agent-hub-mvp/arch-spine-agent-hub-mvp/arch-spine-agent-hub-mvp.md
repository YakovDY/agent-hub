---
title: "agent-hub MVP — architecture spine"
template: arch-spine
label: "Architecture Spine"
version: 1.0.0
category: delivery
status: final
created: "2026-12-01"
updated: "2026-12-03"
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - docs/product-context.md
  - docs/requirements.md
  - docs/decisions.md
  - docs/environment.md
  - _bmad-output/research-claude-code-agent-hub-tools/research-claude-code-agent-hub-tools.md
  - _bmad-output/research-agent-hub-architecture-facts/research-agent-hub-architecture-facts.md
  - spikes/hook-probe/README.md
  - spikes/launch-probe/README.md
---

# agent-hub MVP — architecture spine

## Table of Contents

- [Context and inherited invariants](#context-and-inherited-invariants) — PRD links, OKR bounds, INV-1…INV-6
- [Coupling radar](#coupling-radar) — cross-epic signals from the saved notes
- [Design paradigm and boundaries](#design-paradigm-and-boundaries) — one core, ports and adapters, module map
- [AI and probabilistic boundaries](#ai-and-probabilistic-boundaries) — the hub is deterministic; agents are not
- [Invariants and decisions](#invariants-and-decisions) — AD-1…AD-23
- [Consistency conventions](#consistency-conventions) — naming, ids, time, errors, logging
- [Stack](#stack) — pinned versions
- [Structural seed and operations](#structural-seed-and-operations) — process, files, ports, store, ERD
- [Contract index](#contract-index) — where shared contracts live
- [Capability map](#capability-map) — epic → modules → ADs
- [Explicitly deferred decisions](#explicitly-deferred-decisions) — what each arch-epic settles
- [Open questions](#open-questions) — UQ-1…UQ-8, what only the user can decide

## Context and inherited invariants

Builds on the [initiative ticket](../initiative-agent-hub-mvp.md) and the final [initiative PRD](../prd-agent-hub-mvp/prd-agent-hub-mvp.md). No parent `arch-enterprise` exists. The repo has no code yet (greenfield); everything below was checked against the [hub tools research](../../research-claude-code-agent-hub-tools/research-claude-code-agent-hub-tools.md), the [architecture facts research](../../research-agent-hub-architecture-facts/research-agent-hub-architecture-facts.md) and two spikes on this Mac: [hook probe](../../../spikes/hook-probe/README.md) and [launch probe](../../../spikes/launch-probe/README.md).

Numeric bounds every decision here must clear:

| OKR | Passable | Good | What it forces on the architecture |
|---|---|---|---|
| Work stays in the hub (OKR-1) | Several agents in ≥2 projects, start to finish, no PhpStorm | ≥80% of answers in the hub over a week | Every answer path (approve, question, message, launch) exists in the core; the core records where each answer came from |
| No agent waits unnoticed (OKR-2) | median ≤5 min | ≤2 min | The core timestamps wait start and end |
| Stuck subagents caught (OKR-3) | ≤10 min | ≤5 min | A watchdog in the core with tunable thresholds and a log |
| Hub state is fresh (OKR-4) | ≤5 s | ≤2 s | Push signals (hooks) for transitions; polling only to reconcile; counter-metric: hub CPU and memory |

Inherited invariants, by handle: one core, interfaces as clients (INV-1); answer anywhere, first answer wins (INV-2); private links only (INV-3); sessions stay isolated (INV-4); client projects untouched in git (INV-5); agents never depend on the hub (INV-6). Shared nouns (Project, Session, Subagent, Activity, Attention request, Conversation, Artifact, Interface) are used exactly as the PRD defines them.

Facts verified on this Mac that the decisions rest on (Claude Code 2.1.333, Swttch 0.39.1):

- Global hooks fire inside plugin sessions, and a `PermissionRequest` hook decision closes the plugin's approval card (hook probe).
- `claude agents --json` lists plugin and background sessions with `status`/`waitingFor` within ~1 s; background rows also carry `state` and a short `id` (both spikes). One call costs ~0.13 s CPU.
- An `http` hook whose hub is down makes the session show a visible "hook problem" notice; a `command` hook shim that exits 0 stays silent (launch probe).
- `claude --bg` sessions run under the Claude daemon, outlive the launching process, ignore `--settings` and load settings-file hooks. A blocking `PermissionRequest` command hook answered their prompt on 2.1.333 (launch probe), although open bug #88698 reports the opposite elsewhere. `claude --resume <id> "…"` without a TTY does not reach them (launch probe).
- `PermissionRequest` has no `tool_use_id`; the `PreToolUse` before it and the `PostToolUse` after it do (launch probe, research Q2).
- A cross-session inbox message from another session starts a new turn in an idle background session (launch probe). The line format for a non-Claude sender is undocumented and gets no acknowledgement (research Q1).
- The plugin's control route answers `capabilities` and `activity` (launch probe); `send_message` was not exercised (see [Open questions](#open-questions)).
- From the [architecture facts research](../../research-agent-hub-architecture-facts/research-agent-hub-architecture-facts.md):
  - `--bg` sessions have no documented way to be messaged, interrupted or approved without a TTY. Idle ones stop after about 1 h, and the daemon does not start at login.
  - `worktree.bgIsolation` defaults to `worktree`, so `--bg` edits land in `<project>/.claude/worktrees/`.
  - The Agent SDK (0.3.333) reads sessions with `listSessions`, `getSessionMessages`, `listSubagents` and `getSubagentMessages`.

## Coupling radar

Every `Saved for this epic` note in the PRD was swept. Only signals that cross epics are kept.

| Signal | Saved in | Also touches | Settled by |
|---|---|---|---|
| Hub starts at login and restores paused or asleep agents | E01 | all | AD-1, AD-17 |
| Agents started in PhpStorm appear by themselves | E01 | E03, E04 | AD-4, AD-5 |
| Remove from the hub; session history; continue a session | E01, E02 | E05 | AD-3, AD-9 |
| Launch an agent in a project | E02 | E04 (status ask), E06 | AD-2, AD-9 |
| Mark a waiting agent; answer here or in PhpStorm, first answer wins | E03 | E02 (questions in the conversation), E06 | AD-10 |
| Long silent work is normal; ask for status before flagging | E04 | E02 (messaging) | AD-15, AD-9 |
| Slimes coloured by project; activity animations; appear and vanish | E05 | E01 (data) | AD-16 |
| Remote PC and phone answer and approve; key signatures; global access | E06 | E01 (auth from day one) | AD-11, AD-12, AD-13, AD-21 |
| Agent shares a results document for review | E02 | E06 (view on phone) | AD-14 |

Cross-cutting rails that follow: one event stream (AD-11) feeds every interface; one auth model (AD-12) exists from E01 even though only the Mac UI uses it at first; one holder-based control router (AD-9) is shared by messaging, status asks and launches.

## Design paradigm and boundaries

**Paradigm.** A single local service (the core) in a ports-and-adapters layout. Inbound adapters turn Claude Code and plugin signals into domain events; the domain keeps an in-memory model of projects, sessions, subagents and attention requests, persists only metadata, and emits change events; the interface layer serves those events and accepts commands; outbound actuators carry commands back to agents. All interfaces are one web client served by the core (INV-1).

```mermaid
flowchart LR
  subgraph Sources["Claude Code and plugin (not ours)"]
    H[hook shim<br/>agent-hub-hook]
    AJ[claude agents --json]
    REG[Swttch registry<br/>+ control route]
    TR[transcripts JSONL]
    SH[session hosts<br/>Agent SDK, one per<br/>hub-launched session]
  end
  subgraph Core["agent-hub core (one Node process)"]
    subgraph Adapters["adapters/"]
      HI[hook-ingress]
      AP[agents-poller]
      SW[swttch]
      TA[transcript]
      PR[process-probe]
      HL[host-link]
    end
    subgraph Domain["domain/"]
      RO[roster]
      AT[attention]
      WD[watchdog]
      AC[activity]
      AR[artifacts]
      ME[metrics]
    end
    subgraph Actuators["actuators/"]
      LA[launcher]
      MR[message-router]
      AN[approval-responder]
    end
    ST[(store: SQLite)]
    API[api: HTTP + WebSocket<br/>auth, pairing, push]
  end
  UI[web client<br/>Mac / PC / phone]
  H --> HI
  AJ --> AP
  REG --> SW
  TR --> TA
  SH --> HL
  HI & AP & SW & TA & PR & HL --> Domain
  Domain --> ST
  API --> Domain
  API --> Actuators
  Actuators --> Domain
  LA --> SH
  MR --> SW
  MR --> HL
  AN --> HI
  AN --> SW
  AN --> HL
  UI <--> API
```

Dependency direction (amended, FB-15: adapters and actuators live in `providers/claude`, and `domain` must not import `providers`, tested): `api` and `providers/claude/control` call `domain`; adapters push events into `domain`; `domain` depends on nothing but its own ports and `store`. No adapter or actuator is reachable from the network; only `api` is.

| Boundary | Owns | Never does |
|---|---|---|
| `providers/claude/hook-ingress` | Loopback hook listener, held `PermissionRequest` responses | Store hook payloads beyond the metadata the domain asks for |
| `providers/claude/agents-poller` | Calls `claude agents --json`; liveness and `waitingFor` | Parse anything else from the CLI |
| `providers/claude/swttch` | Registry watch, control-route client, version probe | Spawn or resume a CLI |
| `providers/claude/transcript` | The only parser of Claude Code JSONL | Persist conversation content |
| `providers/claude/process-probe` | `ps` liveness and CPU time for a session's process tree | Signal or kill processes |
| `providers/claude/host-link` | Connections to session-host sockets; host events in, host commands out | Start or stop hosts (the launcher does) |
| `session-host` (separate process) | One hub-launched agent through the Agent SDK; pending requests while the core is away | Hold hub logic, talk to interfaces, outlive its agent |
| `domain/*` (not attention or watchdog, which are Claude's) | State machines, rules, timestamps, derived activity | Talk to Claude Code directly |
| `providers/claude/control/*` | Launch, send message, interrupt, answer approval | Act without a user command, except the watchdog status ask (AD-15) |
| `api` | Auth, pairing, commands, snapshot, events, artifact bytes, push | Contain hub logic beyond validation and mapping |
| web client | Rendering, local key storage, layout per device | Decide anything the core decides |

**Data ownership.** Claude Code owns sessions, transcripts and subagent traces; the plugin owns its sessions' stdin; the core owns projects, the hub's view of sessions (states, removals, origin), attention requests, watchdog state, artifact index, devices and metrics.

**Telemetry that proves the OKRs** (all inside the core, in `metrics`): answer origin per attention request and message (OKR-1); wait start and end per attention request (OKR-2); silence start and flag time per subagent, and false-alarm marks set by the user (OKR-3); source-event time vs. time the event left the API, per event type (OKR-4); hub CPU and RSS sampled every minute (counter-metric). A `GET /api/v1/metrics/weekly` read serves the weekly review.

## AI and probabilistic boundaries

The hub runs no model. The probabilistic parts are the Claude Code agents it observes, so the boundaries are about what agents can do to the hub:

- **Only a human approves.** Approvals and answers come only from paired interfaces (AD-12). The hook ingress can open attention requests but cannot answer them; the hook token lets nothing else happen. The hub never auto-approves, never applies rules of its own to permission requests, and returns "no decision" for anything it does not hold.
- **Agents are untrusted input.** Conversation text, tool input, artifact names and file contents are rendered as text (Markdown rendered without raw HTML, links not auto-followed). An agent cannot reach the interface API without a device key, even from loopback (AD-12).
- **Isolation is structural, not prompted.** No core feature copies content from one session into another (AD-20). The share tool accepts only files inside the calling session's project (AD-14).
- **Spend and loop caps.** The core never launches or resumes agents on its own (INV-6). The only automatic message is the watchdog status ask: at most one per silence episode per session and at most 20 per day in total, configurable (AD-15).

## Invariants and decisions

### AD-1 — One core process on the Mac, started by launchd
- **Binds:** all
- **Prevents:** logic leaking into interfaces; two hubs fighting over the same hooks and sessions.
- **Rule:** All hub logic runs in one Node.js process, `agent-hub-core`, installed as a per-user LaunchAgent (`RunAtLoad`, `KeepAlive`). A single-instance lock (exclusive bind of the hook port plus a lock file in the state dir) refuses a second copy. Startup must succeed with no network, no tunnel, no PhpStorm and no running agents. Every interface is a network client of this process (INV-1). [ADOPTED]

### AD-2 — Hub-launched agents run in a detached session host, never inside the core
- **Binds:** E02, E03, E04
- **Prevents:** agents dying or hanging when the core restarts (INV-6); hub-launched agents that the hub cannot message, interrupt or approve.
- **Rule:**
  - The core launches an agent by spawning one **session host** per session: a small Node process (`packages/session-host`) started detached in its own process group, with its working directory at the registered project root and an environment stripped of hub secrets.
  - The host drives the agent through the official Claude Agent SDK (`query()` with streaming input, the installed `claude` binary, `settingSources` user + project + local and the `claude_code` system-prompt preset, so the project's CLAUDE.md, rules and hooks load).
  - The host serves a Unix socket at `~/.agent-hub/hosts/<sessionId>.sock` and is the server: the core connects, and reconnects after it restarts. Over it the host accepts user messages, interrupt and permission-mode changes, and forwards permission and question requests from the SDK's `canUseTool` callback together with their `tool_use_id`.
  - The host has no dependency on the core. While the core is away it keeps running, keeps pending requests open and replays them when the core reconnects. It exits when its agent ends; the session then shows as asleep.
  - Continuing a session from history starts a new host with the SDK `resume` option, only on a user command and only when no live holder exists (AD-9).
  - Neither the core nor the host uses `claude --bg` or the plugin's `start_session` to launch.
  - The host strips inherited `CLAUDE_CODE_*` variables from the agent's environment, and its socket doubles as the session's lock: one host per session (E02 AD-39).
  - The CLI does not refuse a second writer (E02 spike). The hub never creates one and flags one created elsewhere (`warning: second_writer`).
- **Why:**
  - Research found no documented way to message, interrupt or approve a `--bg` session without a TTY, idle `--bg` processes stop after about 1 h, and its supervisor does not start at login.
  - A `-p` child owned by the core would die with the core.
  - `start_session` needs PhpStorm running and is undocumented.
  - The SDK covers messages, interrupt, approvals and `AskUserQuestion` answers through documented calls, and a separate host keeps INV-6: the core can fail or restart without touching the agent.

### AD-3 — Sessions are keyed by session id; a missing process means asleep
- **Binds:** all
- **Prevents:** duplicate rows when the plugin parks and resumes a session under a new PID; showing a parked session as ended.
- **Rule:** The identity of a Session is Claude Code's `sessionId`; PID, plugin registry entry and background short id are attributes that change. A session whose process is gone is `asleep` unless its last `SessionEnd.reason` shows the user ended it (`clear`, `logout`, `prompt_input_exit`) — then `ended`. `removed` is a hub-only flag set by the user; a removed session reappears only if it becomes live again. Subagents are keyed by `(sessionId, agent_id)`.
- **Amended 2026-12-04 (FB-15):** sessions of another provider (a configured plugin) carry the provider id as a prefix, `demo:s1`; Claude's ids stay unprefixed and never hold a `:`, so no Claude signal can reach another provider's session.

### AD-4 — Four sources, one precedence order
- **Binds:** E01, E03, E04
- **Prevents:** epics trusting different sources for the same fact and showing contradictory states.
- **Rule:**

  | Fact | Authority | Fast signal | Reconcile |
  |---|---|---|---|
  | Session exists, is live, PID | `claude agents --json` | `SessionStart` hook | poll |
  | Working / waiting / idle, `waitingFor` | `claude agents --json` | hooks (`UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `Notification`, `Stop`) | poll |
  | Held by the plugin, control route | Swttch registry | registry file watch | registry rescan |
  | Subagent lifecycle | `SubagentStart` / `SubagentStop` hooks | same | trace file presence |
  | Conversation content | transcript (via AD-7) | transcript file watch | re-read on open |
  | Project membership | session `cwd` equals or is under a registered root (realpath) | hook `cwd` | poll `cwd` |
  | Session history (not live) | SDK `listSessions({dir})` per known start directory under a registered root (it matches the exact directory) | — | on open |
  | Held by a hub session host | the host socket; host frames drive state for these sessions (E02 AD-43) | host events | socket scan of `~/.agent-hub/hosts/` |

  Polling runs every 4 s while any registered session is live and not idle, every 15 s otherwise, plus a debounced poll 300 ms after any attention-related hook (amended 2026-12-01 from 2 s / 10 s: the CPU of the `claude agents --json` children counts toward the hub's load budget). Hooks may move state ahead of the poll; a poll result older than the last hook for that session never moves it back. Sessions outside registered roots are dropped on arrival and never stored. `~/.claude/sessions/*.json` is not read.
- **Why:** hooks give sub-second transitions (OKR-4 Good ≤2 s); the poll repairs missed hooks within the 5 s Passable band. One call costs ~0.12 s CPU, so the busy cadence costs ~3% of one core, inside the ≤5% counter-metric with the core's own CPU.

### AD-5 — Hooks are command hooks through one silent shim
- **Binds:** E01, E03, E04, E02 (artifacts)
- **Prevents:** visible hook errors in every session when the hub is down (INV-6); per-epic hook installs that overwrite each other.
- **Rule:** The hub installs one hook set in `~/.claude/settings.json`, all of type `command`, all calling `agent-hub-hook <event>`. The shim reads the payload from stdin, adds its parent PID, POSTs to the hook ingress with the hook token, prints the response body, and exits 0 silently on any failure. All events are `async: true` except `PermissionRequest`, which blocks with a long timeout (value fixed in E03). The installer owns the whole `agent-hub` hook block: it adds, updates or removes it as a unit, leaves other hooks untouched, and keeps a backup. Epics add events to the one list in `packages/hook-shim/events.json`; they never install hooks of their own. `http` hooks are not used.

### AD-6 — Hook ingress is a separate loopback listener
- **Binds:** E01, E03
- **Prevents:** the hook path being reachable through the tunnel; interface tokens and hook tokens being interchangeable.
- **Rule:** Two listeners, both on `127.0.0.1` only: the interface API (default port 47800) and the hook ingress (default port 47801). Only the interface API may be put behind a tunnel. The local CLI talks to the core over a Unix admin socket (E01 AD-29), never over TCP. The hook ingress accepts only requests carrying the hook token from `~/.agent-hub/hook.token` (mode 0600), accepts only hook events, and can return only a hook response.

### AD-7 — One transcript adapter, versioned and read-only
- **Binds:** E01 (session history), E02, E04, E05
- **Prevents:** transcript parsing spread across modules, so that one Claude Code release breaks several epics (PRD risk).
- **Rule:**
  - Only `adapters/transcript` reads Claude Code session data. It reads through the Agent SDK's session functions (`listSessions`, `getSessionInfo`, `getSessionMessages`, `listSubagents`, `getSubagentMessages`). E01 creates the adapter with the history part (`listSessions`, `getSessionInfo`); E02 adds conversation reading. It watches the files named by hooks (`transcript_path`, `agent_transcript_path`) only to learn that something changed, and for silence timing (AD-15).
  - It maps SDK messages to the hub's own `ConversationItem` model: user text, assistant text, thinking marker, tool call, tool result summary, subagent link, system notice. A shape it does not know becomes an `unrecognized` item, never an error.
  - Direct JSONL parsing is allowed only inside this adapter, as a fallback for a field the SDK does not expose, with fixture tests per supported Claude Code version.
  - The core keeps conversation content in memory only for open views and persists only read positions.
- **Why:** Anthropic states that the JSONL format changes between versions and endorses the SDK functions for transcript viewers (architecture facts research, Q4).

### AD-8 — One plugin adapter; the plugin is an enhancer
- **Binds:** E01, E02, E03
- **Prevents:** a plugin release breaking the hub; two writers on one session.
- **Rule:** Only `adapters/swttch` reads `~/.claude-code-gui/cli-registry/` and calls `/internal/session-control`. On start and whenever a backend port changes it calls `capabilities` and enables only the actions listed. If the registry or route is missing or fails, the hub degrades to official channels (hooks, `agents --json`, inbox) without losing discovery or approvals. The hub never starts, resumes or writes to a CLI that the registry says a live plugin backend holds, except through that backend's route. The plugin's own remote access stays off (G2).

### AD-9 — Control is routed by who holds the session
- **Binds:** E02, E03, E04
- **Prevents:** each epic inventing its own way to reach an agent; messages to asleep agents.
- **Rule:** `actuators/message-router` picks the channel from the session's holder, and every command goes through it:

  | Holder | Message | Interrupt | Approve / answer | Continue from history |
  |---|---|---|---|---|
  | Plugin backend (live registry entry) | route `send_message` | route `interrupt` | held hook, else route `answer_tool` | not needed (the plugin resumes it) |
  | Hub session host | host socket | host socket (also `stop`) | host socket (`canUseTool`) | — |
  | Terminal or `--bg` session started by the user | not supported (settled in E02) | not supported | held hook | — |
  | No live process (asleep) | refused | refused | refused | user command only: new session host with `resume` (AD-2) |

  - Automatic messages (AD-15) are allowed only to live sessions whose state is not asleep.
  - A message the user sends to an asleep session is an explicit request to continue it and goes through the "continue from history" path.
  - A missing channel returns `unsupported` with a reason, and the interface shows it. The router never falls back to keystroke injection or to the inbox socket unless E02 promotes it.
  - Continuing a plugin-origin session in a session host is allowed only while no plugin backend holds it. The session is then marked hub-held, and the interface warns not to continue it in PhpStorm at the same time.

### AD-10 — Approvals: held hook, first answer wins
- **Binds:** E03, E06, E02 (questions)
- **Prevents:** a question shown in the hub after it was answered in PhpStorm; two answers applied (INV-2).
- **Rule:** Attention requests come from two producers. For a hub-hosted session, the host's `canUseTool` request is authoritative: it carries `tool_use_id` directly, and for that session the hook ingress answers `PermissionRequest` with "no decision" at once. For any other session, a `PermissionRequest` opens an Attention request and the core holds the shim's connection. The request is matched to the `tool_use_id` of the preceding `PreToolUse` with the same `session_id`, `prompt_id`, `tool_name` and `tool_input`. State moves only by compare-and-set inside the core: `open → answered_in_hub | answered_elsewhere | gone`. The first interface command on an `open` request wins; later commands get `already_resolved`. The request becomes `answered_elsewhere` on the first of: `PostToolUse` / `PostToolUseFailure` / `PermissionDenied` with the matched `tool_use_id`, a `Stop` for that turn, or `waitingFor` clearing in the poll. A closed shim connection alone is never an answer (E03 spike: when the host answers first the hook stays open until the CLI exits; E03 AD-53). If the hook was released (timeout or hub restart) and the session is plugin-held, the core answers with route `answer_tool`; otherwise the request shows "answer at the host". Every resolution records its origin and timestamps (OKR-1, OKR-2).
- **Why:** verified that a hook decision closes the plugin card and answers a background session; the three signals cover the PhpStorm-first case within the 5 s Passable band.

### AD-11 — Interface API v1: HTTP commands, one WebSocket event stream
- **Binds:** all
- **Prevents:** each epic or device inventing its own protocol; clients drifting from the core (OQ-1).
- **Rule:**
  - Queries and commands are JSON over HTTP under `/api/v1`. Queries: a full `snapshot` (projects, sessions, subagents, open attention requests, with `epoch` and `seq`), and paged reads (conversation, artifacts, history, metrics). Commands are `POST /api/v1/commands/<name>` with a client-generated `commandId` for idempotency and a result of `accepted` or `rejected` with a reason code.
  - Live changes arrive on one WebSocket, `/api/v1/events`. Every event is `{epoch, seq, type, at, data}`, where `epoch` is the core's boot id and `seq` increases by one. A client reconnects with its last `epoch` and `seq`; the core replays from a ring buffer or sends `resync`, and the client then reloads the snapshot. Conversation items stream only for sessions a client has subscribed to.
  - Versioning: inside v1 only additive changes (new fields, events, enum values, commands); clients ignore unknown fields and treat unknown enum values as a generic state. `GET /api/meta` returns `apiVersion`, `minClientVersion` and `coreVersion`. A breaking change ships as `/api/v2` alongside v1 for at least one release.
  - The schema lives in `packages/contract` (TypeScript types plus runtime validators); core and web client import it, and JSON Schema is generated from it for any other client.

### AD-12 — Every interface authenticates with a paired device key
- **Binds:** all
- **Prevents:** an agent or any local process calling the API from loopback to read other projects or approve its own prompts; a lost phone keeping access.
- **Rule:** Each interface creates its own key pair (WebCrypto, non-extractable, ECDSA P-256) and stores it locally. Pairing: an already-paired interface or the Mac CLI (`agent-hub pair`) shows a one-time code (QR and text, single use, valid 5 minutes); the new device sends its public key, a name and the code. To open a session, a device signs a server nonce and receives a short-lived bearer token (12 h); HTTP uses `Authorization: Bearer`, the WebSocket sends the token in its first message. Loopback gets no exemption. Revoking a device deletes its key and closes its sessions at once. All paired devices have the same rights (one user). The first device is paired from the Mac terminal.

### AD-13 — The core never listens beyond loopback
- **Binds:** E06, all
- **Prevents:** a public port; session content through a third-party relay (INV-3).
- **Rule:** The core binds `127.0.0.1` only. Remote devices reach it only through a private tunnel whose local end proxies to the interface API port and terminates TLS for a private name; Tailscale Serve is the reference setup (tailnet only, never Funnel). The core does not depend on the tunnel's identity headers; AD-12 applies on top. Any tunnel that meets this rule can replace Tailscale without core changes. The core accepts the tunnel's host only from `remoteOrigin` or `allowedHosts`, and `X-Forwarded-Host` only from a loopback peer and only when it names that host (E06 AD-71; amended 2026-12-03).

### AD-14 — Artifacts are shared through one hub tool
- **Binds:** E02, E06
- **Prevents:** changes to tracked project files; agents sharing files from other projects; listing every changed file (OQ-2).
- **Rule:** The hub registers a user-scope MCP server `agent-hub` (in the user's Claude config, not in any project) exposing one tool, `share_artifact(path, title, note?)`. The tool only validates the path and answers; the core records the share from the `PostToolUse` hook for `mcp__agent-hub__share_artifact`, which carries `session_id` and `cwd`. The core accepts a path only if its realpath lies inside the calling session's registered project root. The core stores the index (session, path, title, note, time, size, content hash at share time); the file stays where the agent wrote it and is read on demand when an interface opens it. A user-level allow rule for the tool keeps it from prompting. Paths mentioned in the conversation may be offered for opening under the same confinement rule.

### AD-15 — Subagent watchdog: tracked, measured, asked, then flagged
- **Binds:** E04, E05
- **Prevents:** false stuck alarms on long legitimate work; messages to asleep agents (INV-6); untracked helper agents polluting the tree.
- **Rule:**
  - A subagent is tracked only after `SubagentStart`; a `SubagentStop` without a start is ignored.
  - Silence is the time since the latest of: a hook event with its `agent_id`, growth of its trace file.
  - A subagent inside a tool call (a `PreToolUse` with no `PostToolUse` yet) is in `long_tool`, not silent, while the tool's process tree keeps using CPU (`process-probe`). Its silence starts when that CPU time stops growing. After 60 min in one tool call it gets an informational "long-running" mark, never a stuck flag by time alone.
  - The OKR-3 clock starts when silence starts, so ask and flag thresholds together must stay within 10 min (Passable).
  - States: `running → silent → status_asked → flagged_stuck | running`, and `finished`.
  - The status ask goes only to a parent session that is live, not asleep and reachable through AD-9, at most once per silence episode, within the daily cap. When no ask is possible, the watchdog flags without asking and records why.
  - Thresholds are configuration, not code; start values are in [Explicitly deferred decisions](#explicitly-deferred-decisions) and are tuned by the user (OQ-4). Every transition is written to the watchdog log, and the user can mark a flag as false.

### AD-16 — Activity kind and project colour are core data
- **Binds:** E01, E05
- **Prevents:** each interface deriving activity differently; the meadow inventing colours.
- **Rule:** The core derives `activity.kind` for every session and subagent: `thinking`, `writing` (Edit, Write, MultiEdit, NotebookEdit), `searching` (Read, Grep, Glob, WebSearch, WebFetch), `running` (Bash and other tools), `calling_user` (waiting for the user), `idle`, `sleeping` (asleep). It also sends `activity.since` and the current tool name. Mapping lives in one table in `domain/activity`. Each Project has `color` (sRGB hex) assigned at registration from a fixed 12-colour palette, editable by the user; sessions and subagents carry their project id, not a colour copy. Each Project also has `shape` (`dome | drop | cube | eared`, default `dome`), editable by the user (E05 AD-93; amended 2026-12-07).

### AD-17 — Recovery re-reads, never resumes
- **Binds:** E01, all
- **Prevents:** stale statuses after a hub restart or Mac wake; the hub waking agents (INV-6).
- **Rule:** On start, and when the core sees a wall-clock jump of more than 30 s against its monotonic clock (Mac sleep), it runs a full reconcile before serving fresh events. The reconcile polls, rescans the registry, reconnects to every live session host and takes its pending requests, catches up transcripts from stored positions, and re-matches open attention requests (released hooks fall back per AD-10). It then sends `resync` to clients. A reconcile never sends a message, launches or resumes. Restoring statuses must finish within the OKR-4 Passable band (5 s) after the core is up.

### AD-18 — The store holds metadata, not conversations
- **Binds:** all
- **Prevents:** the hub becoming a second copy of sensitive transcripts; epics each choosing their own storage.
- **Rule:** One SQLite database at `~/.agent-hub/hub.db` (directory mode 0700), migrations in `packages/core/migrations`, owned by the core alone. It holds projects, the session index (ids, project, origin, title, states, removal, timestamps), subagent index, attention requests, watchdog log, artifact index, devices, push subscriptions, transcript read offsets and metrics. It never holds message text, tool input or output, or file contents; the one exception is the text an open attention request displays, kept only while it is open. Logs follow the same rule.

### AD-19 — Push notifications carry no session content
- **Binds:** E03, E06
- **Prevents:** session content passing through a push service (G2).
- **Rule:** A push payload holds only an opaque event id and a generic title ("An agent needs attention"). The client fetches details from the core over the tunnel when opened. Web Push payloads are also encrypted end to end per RFC 8291. The push path is standard Web Push sent by the core with the hub's own VAPID keys straight to the browser's push service, no push SaaS (E06 AD-74; amended 2026-12-03).

### AD-20 — No content flows between sessions through the hub
- **Binds:** all
- **Prevents:** breaking isolation (INV-4).
- **Rule:** No core command takes a source session and a target session. Every content read (conversation, artifact) is scoped to one session id. Messages sent to an agent contain only what the user typed, or a fixed hub text the user triggers: the E04 status ask and the E05 meadow status prompt (E05 AD-92; amended 2026-12-07). The hub does not use Claude Code's cross-session inbox in the MVP, and does not change cross-session messaging settings without the user's decision (see [Open questions](#open-questions)).

### AD-21 — One web client for every device
- **Binds:** E01, E05, E06
- **Prevents:** three UI codebases; the Mac UI holding logic the phone lacks (INV-1).
- **Rule:** The interface is one TypeScript web app, built to static files and served by the core at `/`. It is installable as a Progressive Web App (PWA): on the Mac from `http://localhost:47800` (a secure context), and on other devices from the tunnel's HTTPS name. The desktop layout is the MVP sidebar; the phone gets its own layout and entry point inside the same app, installable as a separate Home Screen app. The phone entry point is `/m/` with its own manifest (`id`, `scope`, `start_url` `/m/`), chosen by path, not width (E06 AD-73; amended 2026-12-03). A native mobile app is not built in the MVP; if E06 needs one, it uses the same API v1.

### AD-22 — Core-recorded metrics are the OKR source
- **Binds:** all
- **Prevents:** OKRs measured differently per epic.
- **Rule:** Each epic records its OKR events through `domain/metrics` (event name, session id, timestamps, origin); nothing else computes OKR numbers. The schema is fixed in E01's arch-epic and extended additively.

## Consistency conventions

| Concern | Convention |
|---|---|
| Language | Code, comments, commits and docs in English |
| Ids | Claude ids (`sessionId`, `agent_id`, `tool_use_id`) kept as given; hub ids are ULIDs with a type prefix (`prj_`, `att_`, `art_`, `dev_`, `cmd_`) |
| Time | UTC ISO 8601 with milliseconds on the wire; epoch milliseconds in SQLite |
| Names | Files kebab-case; types PascalCase; fields camelCase on the wire; event types `noun.verb` in past tense (`session.updated`, `attention.resolved`) |
| Errors | `{error: {code, message, details?}}`; `code` from a closed list per command; HTTP status matches the class |
| Commands | Every mutation is a command with `commandId`; repeats return the first result |
| Enums | Open on the wire: clients handle unknown values |
| Paths | Stored as realpath; project membership by path prefix on realpath |
| Secrets | Hook token, device keys and push keys live under `~/.agent-hub/` with mode 0600; never logged, never passed to launched agents |
| Logging | JSON lines in `~/.agent-hub/logs/`, rotated daily, kept 14 days; ids and states only, never content |
| Config | `~/.agent-hub/config.json` for ports, thresholds and caps; defaults in code; the core validates on load |
| Client projects | The hub writes nothing inside a client project; any future local untracked file there needs a named decision |
| Tests | Adapters are tested against recorded fixtures from agent-hub's own sessions; no fixtures from client projects |

## Stack

Versions checked on 2026-12-01 against the npm registry and the [architecture facts research](../../research-agent-hub-architecture-facts/research-agent-hub-architecture-facts.md) (Q6). Pin exact versions in the lockfile; upgrade the Agent SDK together with the installed Claude Code.

| Name | Version | Role |
|---|---|---|
| Node.js | 26.x LTS (26.13.0 installed) | Runtime for core, session host, CLI, shim helpers |
| TypeScript | 7.0.2 | All packages |
| npm workspaces | bundled with Node | Monorepo; no extra package manager |
| `node:sqlite` | built into Node 26 (stability 1.2, release candidate) | Store (AD-18); fall back to `better-sqlite3` if the API shifts |
| Fastify | 5.12.8 | HTTP server for the interface API and the hook ingress |
| @fastify/websocket | 11.3.8 | Event stream (AD-11) |
| @fastify/static | 11.0.0 | Serves the web client |
| zod | 4.6.7 | Runtime validation in `packages/contract` |
| @anthropic-ai/claude-agent-sdk | 0.3.333 (matches CLI 2.1.333) | Session host (AD-2) and session reading (AD-7) |
| @modelcontextprotocol/sdk | 1.32.2 | `mcp-share` server (AD-14) |
| React + react-dom | 19.3.1 | Web client |
| Vite | 8.4.0 | Web client build, PWA manifest and service worker |
| Vitest | 5.1.2 | Tests in every package |
| ulid | 3.0.2 | Hub ids |
| POSIX `sh` + `curl` (macOS system) | system | `agent-hub-hook` shim; no Node start-up cost per hook |
| Tailscale (reference tunnel) | current macOS client | Remote access with `tailscale serve` (AD-13); the user's choice, see open questions |

### AD-23 — TypeScript on Node for every hub package
- **Binds:** all
- **Prevents:** a split stack where the contract, the core and the client drift apart.
- **Rule:** Core, session host, CLI, MCP server, contract and web client are TypeScript on Node 26 LTS in one npm-workspaces repo. The only non-TypeScript piece is the POSIX shell hook shim.
- **Why:**
  - One language lets the API contract be one shared package.
  - The official Agent SDK and the MCP SDK are TypeScript-first.
  - The installed plugin backend is Node.
  - Node 26 is already on this Mac, and its built-in SQLite removes a native build step.
  - Python was the runner-up, but the web client needs TypeScript anyway.


## Structural seed and operations

**Deployment.** One Mac, one user, one environment. The core runs as a LaunchAgent; the user installs the plist (the hub ships it and an `agent-hub install` command that prints what it will change). No cloud, no containers. Development runs the core from the repo on other ports (`AGENT_HUB_PORT_OFFSET`) with its own state dir, so a dev core never takes the real hook block.

**What the installer changes, and only with the user's consent:** the `agent-hub` hook block in `~/.claude/settings.json` (AD-5), the user-scope MCP server and its allow rule (AD-14), the LaunchAgent plist, `~/.agent-hub/`. `agent-hub uninstall` removes all of it. Nothing is written into client projects.

**Operational envelope.**

| Concern | Bound |
|---|---|
| Freshness | Event to API ≤2 s typical, ≤5 s worst (OKR-4); measured per event type |
| Restart | Statuses restored ≤5 s after the core is up (AD-17) |
| Load | Hub CPU averaged over an hour ≤5% of one core with 10 live sessions; RSS ≤300 MB; read weekly |
| Scale | Designed for ≤30 live sessions and ≤200 subagents a day; nothing distributed |
| Backups | `hub.db` is metadata only; a daily copy in `~/.agent-hub/backup/`, 7 kept |
| Cost | The hub calls no metered API. Agent spend comes only from user commands and the watchdog ask cap (AD-15) |
| Failure | Core down: agents run as without a hub; hooks are silent no-ops; approvals fall back to PhpStorm or the background session's own prompt |

**Pre-ship gates per epic.** Contract tests between `packages/contract` and both core and client; adapter fixture tests for the installed Claude Code and Swttch versions; a scripted end-to-end check on this Mac that launches a background agent in agent-hub's own sandbox folder and walks the epic's "done when". On each Claude Code or Swttch update, the hub's `doctor` command reruns the adapter checks (`agents --json` fields, hook field names, transcript record types, plugin `capabilities`) and reports drift.

**Directory scaffold.**

```text
agent-hub/
  packages/
    contract/        # API v1 types and validators (AD-11)
    core/
      src/providers/claude/ # hook-ingress, agents-poller, swttch, transcript, process-probe, host-link, control (launcher, message-router, approval-responder), attention, watchdog  (amended, FB-15)
      src/domain/    # roster, activity, artifacts, metrics, history, conversation (amended, FB-15)
      src/api/       # http, ws, auth, pairing, push
      src/store/
      migrations/
    web/             # the one web client (AD-21)
    session-host/    # one detached process per hub-launched agent (AD-2)
    mcp-share/       # user-scope MCP server with share_artifact (AD-14)
    hook-shim/       # agent-hub-hook and events.json (AD-5)
    cli/             # agent-hub install | uninstall | pair | doctor
  spikes/
  docs/
```

**Core entities** (names and relationships only; columns belong to the arch-epics):

```mermaid
erDiagram
  PROJECT ||--o{ SESSION : contains
  SESSION ||--o{ SUBAGENT : spawns
  SESSION ||--o{ ATTENTION_REQUEST : raises
  SUBAGENT ||--o{ ATTENTION_REQUEST : raises
  SESSION ||--o{ ARTIFACT : shares
  SUBAGENT ||--o{ WATCHDOG_EVENT : logs
  DEVICE ||--o{ PUSH_SUBSCRIPTION : has
  DEVICE ||--o{ ATTENTION_REQUEST : answers
  SESSION ||--o{ METRIC_EVENT : records
```

## Contract index

E01's contracts are designed in its arch-epic; the rest are planned.

| Contract | Status | Owning epic | Canonical path |
|---|---|---|---|
| API v1: snapshot, events envelope, auth and pairing, error envelope | designed | E01 | [contract.yaml](../tickets/epic-session-roster/arch-epic-session-roster/contract.yaml) until `packages/contract/schema/v1.json` exists; code in `packages/contract/src/v1/` |
| Session, subagent, project, activity types | designed (E01 part) | E01 (subagents extended in E04) | `packages/contract/src/v1/roster.ts` |
| Conversation items, commands for message, interrupt, launch, resume, artifacts | designed | E02 | [contract.yaml](../tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml) until `packages/contract/src/v1/steer.ts` exists |
| Session-host socket protocol | designed | E02 | [contract.yaml](../tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml) `x-session-host-protocol`; code in `packages/contract/src/host/v1.ts` |
| Attention request and answer commands | planned | E03 | `packages/contract/src/v1/attention.ts` |
| Watchdog states and log | planned | E04 | `packages/contract/src/v1/watchdog.ts` |
| Hook event list and shim protocol | planned | E01 (events added by E02–E04) | `packages/hook-shim/events.json` |
| Push payload | planned | E06 | `packages/contract/src/v1/push.ts` |
| Project `shape` (additive to the project type, commands and `PATCH`) | designed | E05 | [contract.yaml](../tickets/epic-meadow-view/arch-epic-meadow-view/contract.yaml) until `packages/contract/src/v1/roster.ts` carries it (registered 2026-12-07) |
| Store schema | designed (E01 part) | E01, extended by each epic | `packages/core/migrations/`; E01 design in the [E01 arch-epic](../tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md) |

## Capability map

| Epic | Where it lives | Governing decisions |
|---|---|---|
| E01 Session roster | `contract`, `core/providers/claude/{hook-ingress,agents-poller,swttch,process-probe,transcript (history only)}` (amended, FB-15), `core/domain/{roster,activity,metrics}`, `core/api`, `core/store`, `web` sidebar, `hook-shim`, `cli` (install, pair, doctor) | AD-1, 3, 4, 5, 6, 7, 8, 11, 12, 16, 17, 18, 21, 22, 23 |
| E02 Steer & launch | `session-host`, `core/providers/claude/{transcript,host-link,control/{launcher,message-router}}` (amended, FB-15), `core/domain/artifacts`, `mcp-share`, `web` conversation view | AD-2, 7, 9, 14, 20 |
| E03 Attention & approvals | `core/providers/claude/{attention,control/approval-responder}` (amended, FB-15), `hook-ingress` holding, `web` attention UI | AD-10, 19 |
| E04 Subagent watchdog | `core/providers/claude/watchdog` (amended, FB-15), `process-probe`, `transcript` trace growth, `web` subagent tree | AD-15, 9 |
| E05 Meadow view (later) | `web` second view over the same API | AD-16, 21 |
| E06 Remote interfaces & mobile app | tunnel setup, `core/api/push`, `web` phone layout and PWA install | AD-12, 13, 19, 21 |

## Explicitly deferred decisions

| Deferred | Owner | Revisit when |
|---|---|---|
| Endpoint list, payload fields, event types per noun, store columns | E01 arch-epic (then each epic extends) | E01 story slicing |
| `PermissionRequest` hook timeout value and behaviour after it expires | E03 arch-epic | Before E03 build; measure how long the plugin and background sessions tolerate a held hook |
| Answering `AskUserQuestion` in plugin sessions through the hook (`updatedInput`) or route `answer_tool` (hub-hosted sessions answer through `canUseTool`) | E03 arch-epic | Spike at E03 start |
| Session host protocol (socket messages), idle policy (whether a host stops an idle agent and after how long), and how hub-hosted sessions show in `claude agents --json` | E02 arch-epic | Spike at E02 start |
| Messaging terminal or `--bg` sessions the user started (inbox socket, undocumented line format) | E02 arch-epic | Only if the user needs it; otherwise stays unsupported |
| Whether the CLI refuses a second writer when PhpStorm resumes a session a host holds | E02 arch-epic | Spike at E02 start; until then the warning in AD-9 applies |
| `send_message` through the plugin route, proven live | E02 arch-epic | Spike at E02 start, with the user's approval |
| Whether the MCP share tool needs anything beyond the hook for attribution | E02 arch-epic | Spike at E02 start |
| Whether `getSessionMessages` spawns the CLI, and its latency for a live session (`listSessions` and `getSessionInfo` verified in E01: no CLI spawn, 6–38 ms and ~1 ms) | E02 arch-epic | Spike at E02 start; fallback is the in-adapter parser (AD-7) |
| Watchdog thresholds. Start values: status ask after 6 min of silence, stuck flag at 9 min if no sign of life (both within OKR-3 Passable); "long-running" mark at 60 min in one tool call; tuned in use | User (OQ-4), E04 | First week of E04 use |
| Status ask wording, and whether a parent blocked inside a subagent call can be asked at all | E04 arch-epic (OQ-3) | Spike at E04 start |
| ~~Push path for the phone (Web Push from a Home Screen app or other) and Mac notifications~~ Settled 2026-12-02 in E06 AD-74/AD-75: Web Push from the core with the hub's VAPID keys, content-free `{v,t,id}`; Mac push is the same per-device opt-in (OQ-E06-3) | E06 arch-epic (OQ-5), E03 for desktop | Settled |
| ~~Meadow rendering library and animation model~~ Settled 2026-12-07 in E05 AD-83: PixiJS 8.23.0 behind a renderer interface in a lazy chunk, Canvas 2D fallback | E05 arch-epic | Settled |
| ~~Tunnel setup details (names, ACLs, device enrolment)~~ Settled 2026-12-02 in E06 AD-71/AD-72/AD-78: the user runs `tailscale serve` from the hub's printed steps, the hub stores `remoteOrigin` and checks the setup read-only in doctor (Funnel fails it), devices pair per origin | E06 arch-epic | Settled |

## Open questions

The user answered all eight on 2026-12-01 (recorded in [decisions](../../../docs/decisions.md)): every recommendation accepted; the phone is **Android**, so the mobile interface is the PWA installed from Chrome and phone push is Web Push. UQ-6 and UQ-8 are already applied in `~/.claude/settings.json`.

| # | Question | Recommendation | Needed by |
|---|---|---|---|
| UQ-1 | **Tunnel:** Tailscale, self-hosted WireGuard on the static IP, or Headscale? | Tailscale with `tailscale serve`. It gives HTTPS names that a phone app needs, and a WireGuard UDP port stays closed on the router. Give the Mac a neutral machine name, because `*.ts.net` certificate names appear in public certificate logs. | Before E06 |
| UQ-2 | **Phone:** iPhone or Android, and is an installable web app (PWA) acceptable instead of a native app? | PWA (AD-21): free, no App Store, the same code as the desktop. A native iOS app needs an Apple Developer account (paid yearly) and a second codebase. | Before E06 |
| UQ-3 | **Install rights:** may the hub's installer change `~/.claude/settings.json` (hook block, one allow rule), add a user-scope MCP server and a LaunchAgent? The auto-mode classifier blocked these edits during this run. | Yes. Run `agent-hub install` yourself, or allow it once; `agent-hub uninstall` reverses it. | Start of E01 |
| UQ-4 | **Plugin route test:** may a spike at E02 start send a test message into one of agent-hub's own PhpStorm sessions through the plugin's internal route? The classifier also blocked this. | Yes, limited to agent-hub's own sessions. | Start of E02 |
| UQ-5 | **Hub-launched agents are not visible in PhpStorm.** They run in the hub's session host (AD-2) and you follow them in the hub. Is that acceptable, or must they also appear in PhpStorm (launch through the plugin: needs PhpStorm open and an undocumented call)? | Accept. | Before E02 |
| UQ-6 | **Isolation setting:** by default, any local Claude session can list other sessions and push messages into them. Set `crossSessionInbound: "refuse"` globally? The hub does not need it, but your own deliberate cross-session messages would stop working too. | Set `refuse`; keep listing on (it shows only names and folders). | Any time; before E02 at the latest |
| UQ-7 | **Phone alerts through Apple's or Google's push service:** acceptable if the push carries no session content, only "an agent needs attention" (AD-19)? Without it, the phone learns of events only while the app is open. | Accept content-free pushes. | Before E06 |
| UQ-8 | **History length:** Claude Code deletes transcripts after 30 days (`cleanupPeriodDays`), so older sessions cannot be continued. Extend it? | 90 days; the disk cost is small. | E01 (session history) |
