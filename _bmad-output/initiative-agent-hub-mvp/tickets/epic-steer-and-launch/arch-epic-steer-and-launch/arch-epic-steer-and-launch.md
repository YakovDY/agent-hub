---
title: "E02 Steer & launch — epic technical design"
template: arch-epic
label: "Epic Technical Design"
version: 1.0.0
category: delivery
status: final
created: "2026-12-01"
updated: "2026-12-01"
companions:
  - contract.yaml
sources:
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/epic-steer-and-launch.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/research-agent-hub-architecture-facts/research-agent-hub-architecture-facts.md
  - _bmad-output/research-claude-code-agent-hub-tools/digests/d4-gui-plugin-r1-1.md
  - AGENTS.md
  - docs/decisions.md
  - docs/environment.md
  - spikes/e02-probe/README.md
  - spikes/launch-probe/README.md
  - spikes/hook-probe/README.md
---

# E02 Steer & launch — epic technical design

## Table of Contents

- [Context and inherited spine](#context-and-inherited-spine) — epic, OKR bands, invariants, binding AD-n
- [Codebase grounding](#codebase-grounding) — E01 code that exists; spike facts (SDK host, session reading, MCP env, plugin route)
- [Story seam contracts](#story-seam-contracts) — packages, API additions, conversation model, host socket protocol, hook additions, config
- [Data schema and migrations](#data-schema-and-migrations) — `hosts`, `artifacts`, `hub_messages`, new metric names
- [Component and state flows](#component-and-state-flows) — router table, launch, continue, host lifecycle, reconcile, reducer rows, artifacts, web client, gates
- [AI and probabilistic boundaries](#ai-and-probabilistic-boundaries) — what agents can and cannot do to the hub through E02's new surfaces
- [Invariants and decisions](#invariants-and-decisions) — AD-37…AD-49
- [Stack](#stack) — new pinned dependencies
- [Spine impact and deferred](#spine-impact-and-deferred) — settled deferred rows, spine and E01 updates, slicing
- [Open questions](#open-questions) — what blocks stories or needs the user
- [Assumptions](#assumptions) — guesses to confirm

## Context and inherited spine

Designs [E02 Steer & launch](../epic-steer-and-launch.md) (R1–R9, C1–C15) under the final [architecture spine](../../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md) and the final [E01 arch-epic](../../epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md), whose API v1 baseline ([contract.yaml](../../epic-session-roster/arch-epic-session-roster/contract.yaml)) this epic extends additively in its own [contract.yaml](contract.yaml). No epic PRD and no UX epic exist (epic ticket assumptions). The spine's [Explicitly deferred decisions](../../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md#explicitly-deferred-decisions) rows owned by E02 are settled in [Spine impact and deferred](#spine-impact-and-deferred) from the [e02-probe spike](../../../../../spikes/e02-probe/README.md).

| Target | Passable | Good | Where E02 meets it |
|---|---|---|---|
| Work stays in the hub (OKR-1) | ≥2 projects start to finish without PhpStorm | ≥80% of answers in the hub | Message, interrupt, launch and continue exist in the core and the web client; origin recorded per answer (AD-46) |
| Hub state is fresh (OKR-4) | ≤5 s | ≤2 s | Conversation: watch-triggered SDK reads (≈2 ms) plus 300 ms debounce; host sessions: host frames ≪1 s (AD-38, AD-43) |
| Counter-metric: hub load | ≤5% of one core hourly, RSS ≤300 MB | — | Reads only while a view is subscribed; no CLI spawned by reads (spike b); hosts are separate processes not counted in core RSS |

Invariants, by handle: one core, interfaces as clients (INV-1); answer anywhere, first answer wins (INV-2, through E03); private links only (INV-3); sessions stay isolated (INV-4); client projects untouched in git (INV-5); agents never depend on the hub (INV-6).

Binding spine decisions, cited and not re-derived: session host per hub-launched agent (AD-2); session id is identity (AD-3); four sources, one precedence (AD-4); command hooks through one shim (AD-5); one transcript adapter (AD-7); plugin as enhancer (AD-8); control routed by holder (AD-9); held hook, first answer wins (AD-10, E03 builds on E02's host channel); API v1 (AD-11); paired device keys (AD-12); artifacts through one hub tool (AD-14); recovery re-reads, never resumes (AD-17); metadata-only store (AD-18); no content between sessions (AD-20); one web client (AD-21); core-recorded metrics (AD-22). From E01: repo scaffold (AD-24), one reducer (AD-25), roster and history (AD-26), shim and ingress (AD-27), installer (AD-28), admin socket (AD-29), auth details (AD-30), event stream (AD-31), store (AD-32), metrics schema (AD-33), project rules (AD-34), doctor (AD-35), sandbox harness (AD-36).

## Codebase grounding

**E01 code on `main` at planning time** (stories 1–3 built; stories 4–11 planned): `packages/contract/src/v1/` (zod: `sessions.ts` with `Holder = plugin|none` and `Origin` already holding `hub`, `commands.ts` with `CommandNames`, `events.ts` with `ClientFrame` as a discriminated union on `op`), `packages/core/src/{api,domain,events,store}` (Fastify API, event bus with ring buffer, `store/migrate.ts` running `migrations/NNNN-*.sql`), `packages/cli` (admin client, `pair`, `status`), `packages/web` (React 19, `state/roster.ts`, `api/events.ts`, pages Home, Pair, Settings), `e2e/src/run.ts`. E02 builds on E01 stories 4–11 as designed (reducer, hook ingress, installer, recovery, registry adapter, history adapter, metrics, doctor), not on code that exists yet; its stories name those E01 stories in `after`.

**Spike facts** ([e02-probe](../../../../../spikes/e02-probe/README.md), Claude Code 2.1.333, SDK 0.3.333, agent-hub sandbox data only):

| Check | Result | Drives |
|---|---|---|
| SDK `query()` spawn | `claude --output-format stream-json --verbose --input-format stream-json --permission-prompt-tool=stdio --setting-sources=user,project,local --permission-mode=…` (+ `--resume=<id>`), a direct child of the host; first `system/init` after 333–640 ms; `system/init` repeats every turn with the same `session_id` | AD-39, AD-41 |
| Project context | Project CLAUDE.md loaded (codeword answered); ancestor CLAUDE.md files load too | AD-41 |
| Multi-turn | Messages pushed after a `result` start new turns on one stream, one CLI process, one `session_id` | AD-39 |
| `canUseTool` | Options carry `toolUseID`, `agentID`, `requestId`, `suggestions`, `decisionReason`, `blockedPath`, `title`, `description`; allow ran the command, deny returned our message as an error `tool_result`; AskUserQuestion answered by `updatedInput: {...input, answers: {[question]: label}}` | AD-44 (E03 uses it) |
| `interrupt()` | Resolves in 9–16 ms; the turn ends with `result` `error_during_execution` 16–26 ms later; the next message runs normally | AD-40, AD-43 |
| Host exit | Closing the input iterable ends the CLI in ~0.4 s and node exits; SIGTERM to the host takes the CLI down within 2 s | AD-39 |
| `resume` in a new process | Same `session_id` (no fork), history present, `SessionStart` `source: resume` | AD-42 |
| `claude agents --json` | Host sessions are listed as `kind: interactive` with `status` busy/idle/waiting and `waitingFor: "permission prompt"` while `canUseTool` is held; `pid` = the CLI, parent = host; `name` is random per process (`e02-spike-c6`, then `-a7`) | AD-43 |
| Env | A clean host's CLI gets only `CLAUDE_AGENT_SDK_VERSION`, `CLAUDE_CODE_ENTRYPOINT=sdk-ts`, `CLAUDE_CODE_SDK_READS_SESSION_STATE`; a host started from inside Claude Code passes that session's `CLAUDE_CODE_SESSION_ID`, messaging socket and token through | AD-39 |
| Settings-file hooks | Fire for SDK sessions with the same `session_id`: SessionStart, UserPromptSubmit, PreToolUse, PermissionRequest (for every `canUseTool` call), PostToolUse, SubagentStop, Stop, SessionEnd. Never `Notification`. An interrupted turn has no PostToolUse and no Stop; a denied call has no PostToolUse | AD-43 |
| `getSessionMessages` | 1.3–1.6 ms for 26 messages (6 ms cold); `limit`/`offset` work; `listSubagents` 0.2 ms; `getSubagentMessages` ≤1 ms; **no child process**; fresh mid-turn (prompt and `tool_use` visible 1.5 s into a running turn) | AD-38 |
| Message shape | Top keys `type, uuid, session_id, message, parent_tool_use_id, parent_agent_id, timestamp` (+ `tool_result_meta`); `user`/`assistant`, `system` rows only with `includeSystemMessages` (their `message` undefined); blocks `text`, `thinking`, `tool_use {id,name,input}`, `tool_result {tool_use_id, content}`; typed prompts are a plain string `content`; subagent = `tool_use` `name: Agent` whose result text names the `agentId` | AD-38 |
| MCP server env | Via SDK `mcpServers`: `CLAUDE_CODE_SESSION_ID`, `CLAUDE_PROJECT_DIR`, `CLAUDECODE=1`; tool call `_meta["claudecode/toolUseId"]`; MCP tools are deferred (model ran ToolSearch first); the call reached `canUseTool` | AD-45 |
| PostToolUse for `mcp__agent-hub__share_artifact` | SDK and settings-file hooks both carry `session_id, cwd, tool_use_id, tool_input {path, title}, transcript_path, mcp_server` | AD-45 |
| Plugin route `send_message` (agent-hub's own PhpStorm session, UQ-4) | `capabilities` lists `interrupt, send_message, answer_tool, activity, set_model, set_permission_mode, rename, start_session, await_turn_end, release`; `send_message` 200 in 1 ms; the turn ended 3 s later and the agent answered `PONG`; the message shows in the transcript as a plain user message; `activity` read 1 ms after the send still said `idle`. The auto-mode classifier did not refuse this run. | AD-40 |
| SDK `sessionId` option | Works for a new session: the requested UUID is the init `session_id` | AD-41 |
| Second writer | While a host held a live idle session, a terminal `claude -p --resume <id>` was **not refused**: it ran a turn (exit 0, same id). The host's CLI never saw that turn, and `getSessionMessages` then returned only the host's chain: the conversation forked silently | AD-42, AD-43 |

The plugin route's request bodies come from its source (`backend/src/ws/session-control-route.ts`, digest d4 F10): `{sessionId, action, …}` with `send_message {text, attachments?, messageUuid?}`, `interrupt`, `activity → {activity, turnStartedAt, inputMode}`, `await_turn_end {after, waitMs ≤55 000} → {ended, turnEnds}`, `release {interrupt?}`; errors 404 "holds no process", 409 "not accepting input".

## Story seam contracts

The machine-readable additions are the companion [contract.yaml](contract.yaml) (OpenAPI 3.1 additions plus `x-session-host-protocol`). At build time `packages/contract/src/v1/steer.ts` (interface API) and `packages/contract/src/host/v1.ts` (host socket) replace it as the source of truth; `contract:check` must stay green (additive only).

### Packages (AD-37)

| Package | Path | Role | Bin |
|---|---|---|---|
| `@agent-hub/session-host` | `packages/session-host` | one detached process per hub-held session (AD-39) | `agent-hub-session-host` → `dist/main.js` |
| `@agent-hub/mcp-share` | `packages/mcp-share` | stdio MCP server `agent-hub` with `share_artifact` (AD-45) | `agent-hub-mcp-share` → `dist/main.js` |
| `@agent-hub/contract` | adds `src/v1/steer.ts`, `src/host/v1.ts` | interface and host schemas | — |
| `@agent-hub/core` | adds `src/adapters/{transcript/conversation, host-link}`, `src/actuators/{launcher, message-router}`, `src/domain/{artifacts, conversation-hub}`, `migrations/NNNN-e02-*.sql` | — | — |

Both new packages follow AD-24 (ESM, `.ts` imports, `tsc -b`, Vitest project) and are added to the root `build` and `typecheck` scripts. The LaunchAgent core spawns the **built** host (`packages/session-host/dist/main.js`) with the same node binary as itself; dev and e2e spawn the source with `--conditions=development`.

### Interface API v1 additions (AD-11, additive)

| Method and path | Purpose | Errors (beyond E01 common) |
|---|---|---|
| `GET /api/v1/sessions/{id}/conversation?before&limit` | One page of `ConversationItem`s, newest page first | `session_not_found` 404, `transcript_unavailable` 503 |
| `GET /api/v1/sessions/{id}/subagents/{agentId}/conversation` | A subagent's trace | + `subagent_not_found` 404 |
| `GET /api/v1/sessions/{id}/artifacts` | The session's shared artifacts | `session_not_found` |
| `GET /api/v1/artifacts/{artifactId}/content?download` | File bytes on demand, confined | `artifact_not_found`, `artifact_missing` 404, `path_outside_project` 403, `artifact_too_large` 413 |
| `GET /api/v1/sessions/{id}/file?path&download` | A file the conversation mentions, same confinement | `file_not_found` 404, `path_outside_project` 403, `artifact_too_large` 413 |
| `POST /api/v1/commands/sessions.sendMessage` | `{sessionId, text}` → `{delivery, messageId}` | `session_not_found` 404, `session_not_live` 409, `channel_busy` 409, `unsupported` 422, `channel_failed` 502 |
| `POST /api/v1/commands/sessions.interrupt` | `{sessionId}` → `{delivery}` | + `session_not_working` 409 |
| `POST /api/v1/commands/sessions.launch` | `{projectId, prompt, title?, permissionMode?, model?}` → `{sessionId, session}` | `project_not_found` 404, `host_limit_reached` 409, `launch_failed` 502 |
| `POST /api/v1/commands/sessions.continue` | `{sessionId, text, permissionMode?}` → `{sessionId, session}` | `session_not_found`, `transcript_unavailable` 404, `session_live` 409, `host_limit_reached` 409, `launch_failed` 502 |
| `POST /api/v1/commands/sessions.stop` | `{sessionId, interrupt?}` → `{}` (hub-held only) | `not_hub_held` 409 |

**Session additions.** `holder` gains `host`. Every `Session` gains `steer {message, interrupt, continue, stop, reason}` (computed by the router, AD-40; the client enables buttons only from it) and `warning` (`continued_in_hub`, `second_writer` or null). `session.updated` fires when either changes.

**Events and frames.** Sequenced, metadata only: `artifact.shared {artifact}`, `artifact.updated {artifact}`. Conversation content never enters the ring buffer: a client sends `{op:"subscribe", sessionId, after?}` (≤4 per socket) and receives unsequenced `{op:"conversation", sessionId, items, headItemId, reset}` frames and `{op:"subscription", status}` acknowledgements. After a reconnect the client resubscribes with the last `itemId` it holds; the core sends what follows, or `reset: true` when that item is gone (compaction rewrite). `WeeklyMetrics` gains `answers` (AD-46).

### Conversation item model (AD-38)

One SDK `SessionMessage` yields one item per content block, `itemId = <uuid>:<blockIndex>`.

| SDK input | Item `kind` | Carried |
|---|---|---|
| `user`, `message.content` string, or `text` block, no `parent_tool_use_id` | `user_text` | `text`, `origin` (`hub` when its uuid is in `hub_messages`, `agent` when `isMeta`/tool-generated, else `elsewhere`) |
| `assistant` `text` block | `assistant_text` | `text` (Markdown source) |
| `assistant` `thinking` / `redacted_thinking` | `thinking` | marker only: `{redacted, chars}` |
| `assistant` `tool_use`, `name ≠ Agent` | `tool_call` | `{toolUseId, name, inputPreview ≤2 KiB, filePaths[]}` |
| `assistant` `tool_use`, `name = Agent` (or `Task`) | `subagent_link` | `{toolUseId, agentType, description, status, agentId}`; `agentId` from the result text or `listSubagents` |
| `user` `tool_result` | `tool_result` | `{toolUseId, isError, summary ≤2 KiB}`; images and documents as `[image]` / `[document]` |
| `system` rows (`includeSystemMessages: true`), user text `[Request interrupted by user…]` | `system_notice` | `{subtype}` (`compact_boundary`, `interrupted`, …) |
| anything else | `unrecognized` | `{raw: {type, subtype}}`; counted in doctor's census |

Text fields are cut at 64 KiB with `cut: true`. Mapping lives in `adapters/transcript/conversation.ts` with fixture tests per Claude Code version (`packages/core/fixtures/claude-2.1.333/conversation/`).

### Session-host socket protocol (AD-44)

Full frame list in [contract.yaml `x-session-host-protocol`](contract.yaml). Summary:

```mermaid
sequenceDiagram
  participant C as core host-link
  participant H as session host
  participant S as SDK query / claude CLI
  C->>H: connect ~/.agent-hub/hosts/<sessionId>.sock
  C->>H: hello {v:1, token, coreEpoch}
  H-->>C: ready {sessionId, pid, claudePid, state, pending[], lastTurn}
  C->>H: message {id, text, msgId}
  H->>S: SDKUserMessage (uuid u)
  H-->>C: ack {id, ok, detail:{uuid:u}}
  S-->>H: system/init, assistant…
  H-->>C: state {working} / turn {started}
  S-->>H: canUseTool(toolUseID…)
  H-->>C: permission.request {requestId, toolUseId, toolName, inputPreview}
  Note over C,H: E02 shows waiting; E03 answers with permission.answer
  C->>H: interrupt {id}
  H->>S: query.interrupt()
  H-->>C: permission.closed {interrupted} · turn {ended, error_during_execution} · state {idle}
  C->>H: stop {id}
  H->>S: end input stream
  H-->>C: exiting {stop_command}
```

- NDJSON, ≤4 MiB per line, one core connection at a time, `ping` every 25 s either way, a silent peer is dropped after 60 s (the host keeps running).
- The host is the server and has no dependency on the core (AD-2): while no core is connected it keeps its agent running, keeps `canUseTool` requests pending (no timeout of its own) and replays them in `ready.pending` on the next connection.
- Every core command has an `id` and is answered by `ack`; the core maps acks to command results with a 5 s timeout (`channel_failed`).

### Hook and ingress additions (AD-27 extended)

| Change | Why |
|---|---|
| `HookMeta` whitelist adds `transcript_path` and `agent_transcript_path` | AD-38 watches the transcript file to learn of changes (spine AD-7) |
| For `UserPromptSubmit`, the ingress computes `promptSha256` of `prompt` and drops the text | AD-46 matches hub-sent messages without storing content |
| For `PostToolUse` with `tool_name = mcp__agent-hub__share_artifact` only, the ingress keeps `tool_input.path` (≤4096), `tool_input.title` (≤200), `tool_input.note` (≤2000) and `tool_use_id` | AD-45 records the share (spine AD-14) |
| `events.json` gains `requiredFields` for those fields; no new events | AD-5: one list |

### Config additions (`~/.agent-hub/config.json`)

| Key | Default |
|---|---|
| `hostIdleStopMin` | `60` (0 = never) |
| `maxHosts` | `12` |
| `launchTimeoutMs` | `20000` |
| `hostCommandTimeoutMs` | `5000` |
| `artifactMaxBytes` | `20971520` (20 MiB) |
| `conversationReadDebounceMs`, `conversationSafetyPollMs` | `300`, `5000` |
| `allowBypassLaunch` | `false` |
| `sessionHostEntry` | built `packages/session-host/dist/main.js` of this checkout |

## Data schema and migrations

E02 appends forward-only migrations after E01's last file, one per story that adds a table or column (`packages/core/migrations/NNNN-e02-<name>.sql`, numbered at merge): `hosts` (story 2), `sessions.warning` (story 4), `artifacts` (story 6), `hub_messages` (story 7). No E01 table changes shape except one added column.

```mermaid
erDiagram
  PROJECTS ||--o{ SESSIONS : contains
  SESSIONS ||--o| HOSTS : "held by (0..1)"
  SESSIONS ||--o{ ARTIFACTS : shares
  SESSIONS ||--o{ HUB_MESSAGES : "hub sent"
  SESSIONS |o--o{ METRIC_EVENTS : tags
```

| Table | Columns | Indexes |
|---|---|---|
| `hosts` | `session_id TEXT PK REFERENCES sessions(session_id) ON DELETE CASCADE`, `host_pid INTEGER NOT NULL`, `claude_pid INTEGER`, `socket_path TEXT NOT NULL`, `origin TEXT NOT NULL` (`launch\|continue`), `started_at INTEGER NOT NULL`, `ended_at INTEGER`, `exit_reason TEXT` | `(ended_at)` |
| `artifacts` | `id TEXT PK` (`art_…`), `session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE`, `project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE`, `tool_use_id TEXT NOT NULL UNIQUE`, `path TEXT NOT NULL`, `rel_path TEXT NOT NULL`, `title TEXT NOT NULL`, `note TEXT`, `mime TEXT NOT NULL`, `size INTEGER NOT NULL`, `sha256 TEXT NOT NULL`, `mtime_ms INTEGER NOT NULL`, `state TEXT NOT NULL`, `shared_at INTEGER NOT NULL` | `(session_id, shared_at DESC)` |
| `hub_messages` | `id TEXT PK` (`msg_…`), `session_id TEXT NOT NULL`, `kind TEXT NOT NULL` (`message\|launch\|continue`), `channel TEXT NOT NULL` (`host\|plugin`), `sdk_uuid TEXT`, `prompt_sha256 TEXT NOT NULL`, `sent_at INTEGER NOT NULL`, `matched_at INTEGER` | `(session_id, sent_at)`; `(sdk_uuid)` |
| `sessions` | adds `warning TEXT` | — |

- **What is not stored (AD-18).** Message text, tool input and output and file contents stay out: `hub_messages` holds a SHA-256 of the text only, kept to tell hub answers from PhpStorm ones (AD-46). `artifacts.title` and `note` are the metadata AD-14 names.
- **Metric names added** to `metric_events` (AD-33): `answer.message`, `answer.interrupt`, `answer.launch`, `answer.continue` with `origin` `hub|elsewhere` and `detail` = channel; `host.exit` with `detail` = exit reason. No schema change.
- **Retention.** `hub_messages` older than 400 days with the metrics; `hosts` rows with `ended_at` older than 90 days; `artifacts` follow their session (cascade) and the history window.
- **Rollback.** Restore the pre-migration backup (E01 AD-32); the added tables are not read by E01 code.

## Component and state flows

### Router table (AD-40, concretises spine AD-9)

| Holder (how known) | `sendMessage` | `interrupt` | `continue` | `stop` | `steer.reason` when false |
|---|---|---|---|---|---|
| `host` (live host socket for the session) | host `message` | host `interrupt` (only when `working`/`waiting`) | refused `session_live` | host `stop` | `host_unreachable` while the socket is down |
| `plugin` (live Swttch registry entry, `capabilities` lists the action) | route `send_message {text, messageUuid}` | route `interrupt` | refused `session_live` | — | `plugin_route_missing` / `plugin_route_failing` |
| `none`, live, `origin` cli/unknown | `unsupported` | `unsupported` | refused `session_live` | — | `terminal_session` |
| `none`, live, `origin` background | `unsupported` | `unsupported` | refused `session_live` | — | `background_session` |
| not live (asleep or ended), no registry entry, no host socket | `session_not_live` | `session_not_live` | new host with `resume` (AD-42) | — | `not_live` |

- A plugin route 409 maps to `channel_busy`; 404 ("holds no process") makes the core rescan the registry and answer `session_not_live` or `channel_failed`.
- The router never uses the inbox socket or keystrokes, and sends only the user's text (AD-20). Automatic messages (E04's status ask) go through the same table and are allowed only for live, non-asleep sessions.
- `steer` is recomputed on every change of `live`, `state`, `holder`, registry health or host-link connection, and emitted with `session.updated`.

### Launch (AD-41)

```mermaid
sequenceDiagram
  participant W as web client
  participant A as api
  participant L as launcher
  participant H as session host (detached)
  participant R as roster reducer
  W->>A: sessions.launch {projectId, prompt, permissionMode?, model?, title?}
  A->>L: validate project, maxHosts, new sessionId (UUIDv4)
  L->>H: spawn node <host main> detached, own process group, cwd = project root, clean env; spec on stdin
  H->>H: listen hosts/<sessionId>.sock (0600)
  H->>H: query({sessionId, cwd, settingSources, preset, permissionMode?, model?, canUseTool, pathToClaudeCodeExecutable})
  L->>H: connect + hello (retry 100 ms until launchTimeoutMs)
  H-->>L: ready {sessionId, claudePid, state: starting}
  L->>R: Signal host-ready (origin hub, holder host)
  L->>H: message {first prompt}
  H-->>L: ack + state working
  A-->>W: accepted {sessionId, session}
  Note over R: session.added (origin hub, holder host); hooks and poll then confirm it as any other session
```

- **Spec on stdin** (one JSON line, then stdin closes): `{v:1, sessionId, mode: launch|continue, projectRoot, cwd, permissionMode?, model?, title?, claudeBin, hostsDir, tokenPath, idleStopMin, logDir, coreDev, devMcpServers?}`; `logDir` is the directory of `host-<sessionId>-YYYY-MM-DD.jsonl`; `coreDev` is true when the core runs with `AGENT_HUB_DEV=1` (stripped from the host env), and `devMcpServers` (passed to the SDK `mcpServers` option) is honoured only then, for tests and e2e (amended at build time, E02 story 2; Architect decision). Nothing secret is passed in argv or env.
- **Clean env** for the host and so for the CLI: the core's env minus every inherited `CLAUDE_*` variable, `CLAUDECODE` and every `AGENT_HUB_*` variable, with `PWD` reset to the project root; the host drops the same set again from the env it hands the SDK, which then adds what the CLI needs itself (`CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_AGENT_SDK_VERSION`) (spike: inherited messaging socket and session id otherwise leak into the agent; a parent session also exports `CLAUDE_PID` and `CLAUDE_EFFORT`). Build-time decision of story 2.2 (Architect), see docs/decisions.md.
- **Session id up front.** The launcher passes the SDK `sessionId` option (spike e: honoured), so the hub knows the id before the CLI's first hook and registers it as pending; a hook that still arrives before `ready` creates the session with `origin unknown`, and row HL1 fixes it.
- **Title.** When given, the host passes it as the SDK `title` option at launch (documented for new sessions; it reaches the CLI in the `initialize` request, so other clients see it too), and the hub stores it as the session `title` at HL1 and keeps it; poll rows never replace it (P1′). Build-time decision of story 2.2 (replaces `renameSession` after the first turn), see docs/decisions.md.
- **Failure.** Spawn error, no `ready` within `launchTimeoutMs`, or `exiting` before the first `turn started` → `launch_failed {stage}`; the launcher kills the host's process group and removes the socket.

### Continue from history (AD-42)

1. Guard (in one reducer step): the session exists in the hub index or in `listSessions` for a known directory of a registered project; it is **not live**; there is **no live Swttch registry entry** for its `sessionId`; there is **no live host socket** (`connect` refused or file absent). Otherwise `session_live {holder}`.
2. A host is spawned as in Launch with `mode: continue`, the SDK `resume: <sessionId>` and `cwd` = the session's recorded `cwd` (the original start directory; it must still lie under the registered root, else `session_not_found`).
3. The first message is the user's `text`. The session keeps its `sessionId` (spike: resume does not fork), `origin` stays as it was, `holder` becomes `host`.
4. A plugin-origin session continued here gets `warning: continued_in_hub`; the warning clears when the host exits.
5. **Second writer.** The CLI does not refuse a second process on the same session (spike e), and the hub cannot stop PhpStorm or a terminal from resuming it. The hub therefore never creates the second writer itself (the guard above) and detects one created elsewhere: row HL6 sets `warning: second_writer` while another live process holds the session, and the conversation view shows it. Telling the user is the whole remedy; the hub stops neither process.

### Host lifecycle (AD-39)

```mermaid
stateDiagram-v2
  [*] --> starting: spawned with spec
  starting --> idle: SDK init, no turn yet
  starting --> exited: init failed / launch timeout
  idle --> working: message pushed (turn started)
  working --> waiting: canUseTool pending
  waiting --> working: permission answered / closed
  working --> idle: result (success or error, interrupt included)
  idle --> exited: stop, idle for hostIdleStopMin, SIGTERM
  working --> exited: stop{interrupt}, CLI exit, SIGTERM
  waiting --> exited: stop{interrupt}, CLI exit, SIGTERM
  exited --> [*]: socket removed, exiting frame best effort
```

- **Process.** `spawn(process.execPath, [entry], {cwd: projectRoot, detached: true, stdio: ['pipe', 'ignore', logFd], env: cleanEnv})`, then `unref()`. Own process group (`detached`), so launchd stopping the core's job does not take it along; the plist additionally sets `AbandonProcessGroup: true` (AD-47).
- **Title and logs.** `process.title = "agent-hub-host <first 8 of sessionId>"`. Logs: `~/.agent-hub/logs/host-<sessionId>-YYYY-MM-DD.jsonl`, ids, states and codes only; the CLI's stderr is counted, never written.
- **Idle stop.** After `hostIdleStopMin` (60) with no turn and no pending request, the host ends its input stream and exits with `idle_stop`; the session becomes asleep and shows `steer.continue`. A pending `canUseTool` request keeps the host alive indefinitely.
- **Signals.** SIGTERM/SIGINT: end the input stream, wait ≤10 s, then SIGTERM the CLI, remove the socket, exit 0. SIGHUP is ignored. An uncaught error is logged, the CLI is terminated the same way, exit 70.
- **Crash of the CLI** (`result` never arrives, stream throws): `exiting {claude_exit|sdk_error}`, exit 1. The session becomes asleep through hooks and the poll as for any other session.
- **One host per session.** The socket path is the lock: before listening, a host that can `connect` to an existing socket exits 75 (another host holds it); a stale file is unlinked.

### Reconnect and recovery (AD-44, spine AD-17)

- `adapters/host-link` watches `~/.agent-hub/hosts/` (fs.watch, plus a 10 s rescan) and connects to every `*.sock`. A refused connection twice in a row unlinks the stale socket only if no process named `agent-hub-host` for that session is alive.
- **Reconcile step added after E01 step 4 (probe):** connect to every host socket, collect `ready` (state, pending requests, last turn), apply them as signals, mark hosts that vanished as ended. It sends nothing but `hello`, which never changes agent state (INV-6). Budget: ≤300 ms for 12 hosts, inside the 5 s restore bound.
- After the core restarts, a host whose agent is mid-turn keeps going; its `ready.state` shows `working` and the conversation view catches up by reading the transcript.

### Reducer additions (AD-43, extends E01 AD-25 table)

New `Signal` kind: `{kind: "host"; frame: HostFrame; at: Stamp}`. Rows:

| # | Signal | Guard | Result |
|---|---|---|---|
| HL1 | host `ready` | any | Create the session if unknown (project from `projectRoot`). `live=true`, `pid` = `claudePid`, `holder=host`. `origin` ← `hub` when `mode=launch` and origin ∈ {unknown, cli}; else unchanged. State from `ready.state` (`starting` → `idle`). Pending requests → `waiting`/`permission_prompt` (or `question` for AskUserQuestion). |
| HL2 | host `state` | session `holder=host` | `state`/`waitingFor` from the frame; sets `lastStateHookMono` like a hook (so the poll grace applies). |
| HL3 | host `turn ended` | `holder=host` | `state=idle`, clear `openTools`, `waitingFor`, `waitOwner` (covers interrupted turns that send no `Stop`/`PostToolUse`). |
| HL4 | host `exiting` or socket closed with the host process gone | `holder=host` | `holder=none`, clear `warning`, `live=false`, `state=asleep` (the CLI is gone; a later poll or hook may revive). Tombstone the CLI PID as H15 does. |
| HL5 | host-link connection lost, host process alive | — | Nothing changes except `steer.reason=host_unreachable`; reconnect retries every 1 s. |
| HL6 | `SessionStart` hook whose header PID, or a poll row whose `pid`, differs from the host's `claudePid` and is alive | `holder=host` | `warning=second_writer` until that process is gone (probe tick or a later poll without it); state still follows the host. |
| P1′ | poll row for a session with a live host | — | `origin` and `title` are not taken from the row: the poll's `name` is random per process for SDK sessions (spike). |

Hooks keep applying to host sessions (they fire normally); HL rows win ties because they come from the process that owns the turn. The ingress keeps answering `PermissionRequest` with "no decision" for every session in E02; E03 keeps that for host sessions (spine AD-10).

### Conversation reading and streaming (AD-38)

```mermaid
sequenceDiagram
  participant W as web client
  participant A as api
  participant CH as domain/conversation-hub
  participant T as adapters/transcript
  W->>A: GET /sessions/{id}/conversation
  A->>T: getSessionMessages(id, {dir: session cwd, includeSystemMessages: true})
  T-->>A: items (mapped), headItemId
  W->>A: ws {op: subscribe, sessionId, after: headItemId}
  A->>CH: add subscriber
  CH->>T: watch transcript_path (from hooks) or safety poll 5 s
  Note over T: hook for the session or file change → debounce 300 ms
  T->>T: getSessionMessages(id, {offset: knownCount-1})
  T-->>CH: new items (or reset when the anchor uuid moved)
  CH-->>W: {op: conversation, items, headItemId}
```

- One in-memory `ConversationCursor` per subscribed session: `{knownCount, lastUuid, lastBlocks, readAt}`; dropped 60 s after the last subscriber leaves. No content is written anywhere (AD-18).
- A read is triggered by: a file change on `transcript_path`, any hook or host frame for the session, or the 5 s safety poll while subscribed. Reads of one session never overlap; at most 4 sessions are read concurrently.
- If the uuid at `knownCount-1` differs from `lastUuid` (compaction or rewrite), the core re-reads the newest page and sends `reset: true`.
- The SDK call costs ~2 ms per 26 messages in-process; a 5 000-message session is expected under 100 ms [ASSUMPTION: linear scaling; the e2e load step measures one large fixture]. Partial streaming text is not shown: items appear when the CLI writes the message, typically under 1 s after the model finishes the block.
- Subagent traces are read on request only (`listSubagents`, `getSubagentMessages`), not streamed (E04 adds trace-growth watching).

### Artifacts (AD-45)

```mermaid
sequenceDiagram
  participant Ag as agent (any session)
  participant M as mcp-share (stdio, per session)
  participant Sh as hook shim
  participant I as hook ingress
  participant D as domain/artifacts
  Ag->>M: share_artifact {path, title, note?}
  M->>M: resolve against CLAUDE_PROJECT_DIR / cwd; must exist, be a regular file, ≤ artifactMaxBytes
  M-->>Ag: "Shared <title> with the hub." (or an error result)
  Ag-->>Sh: PostToolUse (session_id, cwd, tool_use_id, tool_input)
  Sh->>I: POST /hook/v1/PostToolUse
  I->>D: share {sessionId, toolUseId, path, title, note}
  D->>D: realpath inside the session's project root? stat, sha256, mime
  D-->>D: insert artifacts row (idempotent on tool_use_id); emit artifact.shared
```

- **The tool** validates only and never contacts the core (it has no credentials, AD-12). It resolves a relative `path` against `CLAUDE_PROJECT_DIR`, else its cwd; refuses directories, missing files and files over the cap with an error result so the agent learns at once. Its description tells the agent to share only finished results for the user's review.
- **The core** records the share from the `PostToolUse` hook only (spine AD-14): the hook carries `session_id`, `cwd` and `tool_use_id` (spike c). A share of a session outside registered roots is dropped like any other hook. A realpath outside the session's project root is refused and logged with code `path_outside_project`; nothing is recorded. `CLAUDE_CODE_SESSION_ID` in the server's env is not used: the hook is enough, and the tool cannot reach the core anyway.
- **Content serving.** Read on demand, never copied; realpath re-checked on every read. Inline types: `text/markdown` (`.md`), `text/plain` (`.txt, .log, .csv, .json, .yaml, .yml, .toml, .xml, .html` served **as text/plain**), `image/png, image/jpeg, image/gif, image/webp`, `application/pdf`. Everything else, SVG included, is `application/octet-stream` with `Content-Disposition: attachment`. Headers per [contract.yaml](contract.yaml).
- **State.** On list and open the core compares `size` and `mtime`; when they differ it re-hashes and sets `changed`; a missing file is `missing`. Both emit `artifact.updated`.
- **Mentioned files** (`GET …/file?path`): the same confinement against the session's project root; nothing is recorded.

### Install and uninstall additions (AD-47, extends E01 AD-28)

- `agent-hub install` adds, after the hook block:
  1. the user-scope MCP server via `claude mcp add --scope user agent-hub -- <node> <repo>/packages/mcp-share/dist/main.js` (the CLI owns `~/.claude.json`; the installer never edits that file directly), after `claude mcp get agent-hub` shows it absent or ours;
  2. the allow rule `mcp__agent-hub__share_artifact` in `~/.claude/settings.json` `permissions.allow`, inside the same backed-up, atomic settings write as the hook block;
  3. `AbandonProcessGroup: true` in the LaunchAgent plist.
- `install-manifest.json` gains `mcpServerAdded: bool` and `allowRuleAdded: bool`; uninstall runs `claude mcp remove --scope user agent-hub` only when `mcpServerAdded` and removes the allow rule only when it added it. The byte-exact settings restore (E01) still applies when the post-install hash matches.
- Uninstall also stops every live host (`stop {interrupt:true}` over its socket, then SIGTERM after 10 s) only with `--stop-hosts`; without it, hosts keep running and the uninstaller prints them [ASSUMPTION: uninstall must not kill agents silently].

### Web client additions

| Route | View |
|---|---|
| `/sessions/:sessionId` | Conversation panel beside the sidebar: items in order (user and assistant text as Markdown without raw HTML, links shown but not auto-followed; thinking as a collapsed marker; tool calls collapsed with name and preview; results collapsed; subagent links open `/sessions/:id/subagents/:agentId`); "load earlier" by cursor; composer (enabled by `steer.message`), Interrupt (by `steer.interrupt`), Stop (by `steer.stop`), Continue with text (by `steer.continue`), the `steer.reason` text when disabled, and the `warning` banner |
| `/sessions/:sessionId/subagents/:agentId` | Read-only subagent trace |
| `/projects/:projectId/launch` | Launch form: prompt, optional title, permission mode (default "from your settings"), optional model |
| `/projects/:projectId/history` (E01) | Each item gains "Open" and "Continue" |
| `/artifacts/:artifactId` | Viewer: Markdown rendered safely, text in `<pre>`, images inline, PDF in a sandboxed `<iframe>` of the content URL, others as download; title, note, path, shared time, `changed`/`missing` badge |

The sidebar row gains an artifact count badge and a hub glyph for `holder=host`. Markdown uses one renderer with raw HTML disabled (AD-48). File paths in tool calls and Markdown links that resolve to a path are offered through `/file` only.

### Verification gates and end-to-end check

| Gate | What | Where |
|---|---|---|
| Unit | conversation mapping per fixture (every kind, `unrecognized`, cuts, reset), router table rows, reducer rows HL1–HL6 and P1′ plus shuffled hook/host interleavings, artifact confinement (symlink out, `..`, other project, missing, too large), mime table, origin matching | `packages/core/src/**/*.test.ts` |
| Host | the host against a **fake CLI** (`pathToClaudeCodeExecutable` → a fixture script speaking stream-json) for protocol frames, pending replay after reconnect, idle stop, signals, exit codes | `packages/session-host/test` |
| Contract | new routes and frames validated by `@agent-hub/contract`; `contract:check` additive; host protocol schemas shared by core and host | `packages/contract/test`, `packages/core/test/api` |
| MCP | the server over stdio with the MCP client SDK: tool listing, valid share, refusals | `packages/mcp-share/test` |
| Installer | temp `HOME`: MCP add/remove through a stubbed `claude` binary, allow rule added once and removed, plist key, byte-exact restore | `packages/cli/test` |
| End-to-end | script below | `e2e/src/run-e02.ts` (called from `npm run e2e`) |

**Scripted end-to-end additions** (`npm run e2e`, this Mac, agent-hub sandbox only, haiku-class model where the user's settings allow, ≤ about 10 short turns):

1. Dev core as in E01 with a dev MCP server registered **through the session host's `mcpServers` option in dev** (the real user-scope registration is the user's install step) and the dev shim through a `settings` file for the harness sessions.
2. **Launch** in `sandbox/e2e/proj-a` (whose CLAUDE.md holds a codeword): accepted ≤20 s; `session.added` with `origin hub`, `holder host` ≤5 s; the first reply contains the codeword.
3. **Follow**: subscribe; ask for a two-step answer; every item arrives ≤5 s after it is in the transcript; the page read equals the streamed items.
4. **Message and interrupt**: send `sleep 30` work, interrupt after 3 s: `idle` ≤5 s; a follow-up message answers.
5. **Share**: ask the agent to write `out.md` and share it: `artifact.shared` ≤5 s; content opens; a share of `/etc/hosts` is refused; `git status` of proj-a unchanged apart from the agent's own file (sandbox is ignored by agent-hub).
6. **Core restart**: kill -9 the core mid-turn; the turn completes; the restarted core reconnects within 5 s and shows the right state; no message was sent by the core.
7. **Stop and continue**: `sessions.stop` → asleep; `sessions.continue` with a question about turn 2 → same `sessionId`, correct answer.
8. **Unsupported**: a harness-hosted `-p` session (E01 harness, holder none) gets `unsupported` with `steer.reason = terminal_session`.
9. **Metrics**: weekly read shows `answers.hub` ≥ 4 and one `elsewhere` (a harness-typed message).
10. **Doctor**: E02 checks pass; `--fixture` with a renamed SDK block field reports drift.

**Manual acceptance** (the user, once): `agent-hub install` with the MCP server and allow rule, then a plugin session shares a file without a prompt; send a message and an interrupt to one of agent-hub's own PhpStorm sessions from the hub; launch an agent in a real registered project and continue it next day from history; `launchctl kickstart -k` the core while a hub-launched agent works and see it survive; `uninstall` restores the config.

## AI and probabilistic boundaries

The hub still runs no model. E02 opens three new surfaces agents touch:

| Surface | Agent's reach | Guard |
|---|---|---|
| `share_artifact` | Names any path it likes, with a title and note | Core accepts only realpaths inside the calling session's registered root; serves bytes read-only with `nosniff` and a sandbox CSP; HTML/SVG never rendered as such; title and note rendered as text |
| Conversation content shown in the hub | Arbitrary text, Markdown, links, paths | Markdown without raw HTML; links not auto-followed; file opens confined per session; nothing from one session is offered to another (AD-20) |
| Host socket | An agent of the same user can read `host.token` and connect | Same residual risk as E01 AD-30; the token keeps out other users and accidental connections; every connection and command is logged by id |

**Spend.** The core never launches, continues or messages on its own (INV-6); each launch and continue is one user command; `maxHosts` (12) caps concurrent hosts; idle hosts stop after 60 min. The e2e run costs a few cents of a haiku-class model.

## Invariants and decisions

New decisions start at AD-37 (spine AD-1…AD-23, E01 AD-24…AD-36). Each was checked against OKR-1 and OKR-4 and INV-1…INV-6.

### AD-37 — Two new workspaces and one host contract
- **Binds:** E02, E03 (answers over the host channel), E04 (status ask)
- **Prevents:** host protocol drift between core and host; a share server living inside the core.
- **Rule:** `packages/session-host` and `packages/mcp-share` as in [Packages](#packages-ad-37); host socket schemas in `packages/contract/src/host/v1.ts`, imported by both sides; protocol version `1` in `hello`/`ready`, and a core that sees an unknown major version leaves the host alone and shows `host_unreachable`.

### AD-38 — Conversation is read on demand and streamed as unsequenced frames
- **Binds:** E02, E03 (questions shown in the conversation), E05
- **Prevents:** content in the store or the ring buffer; per-epic transcript parsing; reads that cost CPU when nobody looks.
- **Rule:** `adapters/transcript/conversation.ts` maps SDK messages to `ConversationItem` (table above). Pages via `getSessionMessages` with `offset`/`limit`; live updates only for subscribed sessions, triggered by `transcript_path` changes, hooks and host frames (debounce 300 ms) with a 5 s safety poll; content travels only in `op: conversation` frames; `reset` on rewrite. No JSONL parsing in E02.
- **Why:** spike b: in-process, ~2 ms, no CLI spawn, fresh mid-turn — OKR-4 Good on the read path; sequenced events would push content into the replay buffer.

### AD-39 — Session host process model
- **Binds:** E02, E03, E04
- **Prevents:** agents dying with the core (INV-6); hub secrets or a parent session's identity leaking into agents; orphaned CLIs.
- **Rule:** Spawned detached in its own process group with a clean env (no `CLAUDE_CODE_*`, `CLAUDECODE`, `CLAUDE_AGENT_SDK_*`, `CLAUDE_PROJECT_DIR`, `AGENT_HUB_*`), cwd at the project root (launch) or the session's recorded cwd (continue), spec on stdin. One streaming `query()` per host with `settingSources ['user','project','local']`, the `claude_code` preset, the installed `claude` binary and `canUseTool`. Socket `~/.agent-hub/hosts/<sessionId>.sock` (0600) is server and lock; first frame `hello` with `host.token`. Exits on stop, idle stop (60 min, 0 = never, never with a pending request), CLI exit or signal, always taking its CLI down within 10 s.
- **Why:** spike a: closing input ends the CLI in 0.4 s; SIGTERM takes it down in 2 s; inherited env leaks the parent session's id and messaging socket.

### AD-40 — Holder `host` and the concrete router
- **Binds:** E02, E03, E04
- **Prevents:** interfaces guessing what they may do; messages to sessions without a channel.
- **Rule:** `Holder` gains `host`. `actuators/message-router` implements the [router table](#router-table-ad-40-concretises-spine-ad-9) and publishes `steer {message, interrupt, continue, stop, reason}` on every session. Plugin sessions use route `send_message`/`interrupt` only when `capabilities` lists them; a 409 is `channel_busy`; success is "taken by the channel", confirmed later by hooks and the transcript (the route's `activity` lags). Terminal and `--bg` sessions stay `unsupported` (spine deferred row settled: not built).
- **Why:** e02-probe d: `send_message` reached agent-hub's own PhpStorm session and produced a turn in 3 s.

### AD-41 — Launch contract
- **Binds:** E02, E06 (launch from the phone)
- **Prevents:** launches outside registered projects; unbounded parallel agents; a launch that "succeeds" with a dead host.
- **Rule:** `sessions.launch` takes a registered `projectId` and starts at its root only (AGENTS.md); the launcher picks the `sessionId` (SDK `sessionId` option, honoured per spike e), refuses at `maxHosts`, and is accepted only after `ready` and the first message's `ack`, within 20 s. Permission mode omitted = the user's settings; `bypassPermissions` needs `allowBypassLaunch`.

### AD-42 — Continue only without a live holder
- **Binds:** E02, E01 history
- **Prevents:** two writers on one session (Swttch single-writer rule, AD-8); the hub resuming on its own.
- **Rule:** `sessions.continue` checks, in one step: not live, no live registry entry, no live host socket; then starts a host with `resume`. `origin` is kept, `holder=host`, plugin-origin sessions get `warning: continued_in_hub`. The CLI does not refuse a second writer (spike e: the conversation forks silently), so the hub never creates one and flags one created elsewhere (HL6, `warning: second_writer`). The plugin route's `release` action is not used in the MVP. *Amended 2026-12-07 (FB-7 part 2, `docs/decisions.md`): "Continue in hub" on a session held by PhpStorm through Swttch calls `release` first (`sessions.continue` with `takeOver: true`), then resumes it in a host.*

### AD-43 — Host frames drive state for hub-held sessions
- **Binds:** E02, E03, E04
- **Prevents:** a hub-held session stuck in `working` after an interrupt (no `Stop`/`PostToolUse` fires); random poll names overwriting titles; hub-launched sessions shown as `cli`.
- **Rule:** reducer rows HL1–HL6 and P1′ (above). Host frames count as state hooks for the poll grace. Hooks still apply; `agents --json` still decides liveness for every session.
- **Why:** spike a: interrupted turns have no Stop; SDK sessions are `kind: interactive` with a per-process random `name`; `Notification` never fires for SDK sessions, so waits come from host `permission.request`.

### AD-44 — Host protocol: host is the server, keeps pending requests, replays on reconnect
- **Binds:** E02, E03
- **Prevents:** answers lost while the core restarts; the core and host both owning state.
- **Rule:** frames per [contract.yaml](contract.yaml) `x-session-host-protocol`; one core connection; acked commands with ids; `permission.request` carries `toolUseId` and the full input (memory only on both sides, never logged); `ready.pending` replays every open request; `permission.answer` is built and tested in E02 and first used by E03.

### AD-45 — Artifacts recorded from the hook, served confined
- **Binds:** E02, E06
- **Prevents:** shares from other projects; copies of client files in the hub; active content rendered in the hub's origin.
- **Rule:** the MCP tool validates and answers; the core records from `PostToolUse` (idempotent on `tool_use_id`), realpath inside the session's root, index row only; bytes read on demand with re-check, ≤20 MiB, inline only for the listed types, `nosniff` + `CSP: sandbox`. Spine deferred row settled: nothing beyond the hook is needed for attribution.
- **Why:** spike c: PostToolUse carries `session_id`, `cwd`, `tool_use_id` and `tool_input` from both settings and SDK hooks.

### AD-46 — Answer origin for OKR-1
- **Binds:** E02, E03 (adds approval and question kinds)
- **Prevents:** OKR-1 counted outside `domain/metrics`; storing message text to match it.
- **Rule:** every hub-sent message, launch and continue writes `hub_messages` (SHA-256 only); these and every interrupt write an `answer.*` metric with `origin=hub`. A `UserPromptSubmit` whose `promptSha256` matches an unmatched hub message of that session within 60 s is that message; any other `UserPromptSubmit` of a non-host session is `answer.message` with `origin=elsewhere`. The weekly read reports `answers`.

### AD-47 — Installer and plist additions
- **Binds:** E02 (extends E01 AD-28)
- **Prevents:** hand edits of `~/.claude.json`; hosts killed when launchd restarts the core; residue after uninstall.
- **Rule:** MCP server added and removed only through `claude mcp add|remove --scope user`; allow rule inside the atomic, backed-up settings write; plist `AbandonProcessGroup: true`; manifest records what was added; uninstall leaves running hosts alone unless `--stop-hosts`.

### AD-48 — Rendering of agent content
- **Binds:** E02, E05, E06
- **Prevents:** script or tracking content from transcripts and artifacts running in the hub's origin.
- **Rule:** one Markdown renderer for conversation and artifacts with raw HTML off and URL schemes limited to `http`, `https`, `mailto` (shown, opened only on click, `rel="noopener noreferrer"`); images in Markdown are not fetched; artifact bytes only through the content route with its headers.

### AD-49 — E02 drift checks and end-to-end
- **Binds:** E02, extends E01 AD-35 and AD-36
- **Prevents:** a Claude Code or SDK update silently breaking conversation mapping, launch or the plugin route.
- **Rule:** doctor adds: SDK version equals the pinned 0.3.333 range in `supported-versions.json`; a recorded conversation fixture maps with zero `unrecognized` items and the live census of `unrecognized` types is empty; the host protocol version matches; Swttch `capabilities` lists `send_message` and `interrupt`; `claude mcp get agent-hub` points at this checkout and the allow rule exists. The e2e additions run in `sandbox/e2e/` only.

## Stack

| Name | Version | Use |
|---|---|---|
| @anthropic-ai/claude-agent-sdk | 0.3.333 (spine pin; verified in e02-probe) | session host, transcript adapter |
| @modelcontextprotocol/sdk | 1.32.2 (spine pin; verified in e02-probe) | `mcp-share` server, its tests |
| react-markdown | [ASSUMPTION: latest 10.x at build time, pinned in the lockfile] | AD-48 renderer, raw HTML off by default |

No other dependencies; the host uses `node:net` for its socket.

## Spine impact and deferred

**Spine deferred rows owned by E02, settled:**

| Deferred row | Settled |
|---|---|
| Session host protocol, idle policy, how hub-hosted sessions show in `claude agents --json` | Protocol: AD-44 + contract.yaml. Idle stop 60 min, never with a pending request (AD-39). They show as `kind: interactive` with real `status`/`waitingFor` and a random `name`; the hub keys them by session id and host socket (AD-43). |
| Messaging terminal or `--bg` sessions | Not built; `unsupported` with a reason (AD-40). |
| Whether the CLI refuses a second writer when PhpStorm resumes a session a host holds | No (spike e, terminal resume): the second CLI runs, the conversation forks and the SDK read follows one branch. The AD-9 warning stays; the hub never creates a second writer (AD-42) and flags one created elsewhere (HL6, `warning: second_writer`). |
| `send_message` through the plugin route, proven live | Proven on agent-hub's own PhpStorm session (AD-40). |
| Whether the MCP share tool needs anything beyond the hook for attribution | No: `PostToolUse` carries `session_id`, `cwd`, `tool_use_id`, `tool_input` (AD-45). |
| Whether `getSessionMessages` spawns the CLI, and its latency | No spawn; ~1.5 ms for 26 messages, fresh mid-turn (AD-38). The in-adapter JSONL fallback is not needed. |

**Spine updates to register** (a headless run does not edit the parent; the architect or PO applies them):

1. Contract index: "Conversation items, commands for message, interrupt, launch, resume, artifacts" → designed, E02, [contract.yaml](contract.yaml) until `packages/contract/src/v1/steer.ts` exists; add a row "Session-host socket protocol — designed — E02 — contract.yaml `x-session-host-protocol` / `packages/contract/src/host/v1.ts`".
2. AD-9 table: the `--bg`/terminal row is final ("not supported"); add `stop` for host-held sessions.
3. AD-2: add the clean-env rule and the socket-as-lock rule (AD-39).
4. AD-4 table: "Held by a hub session host" — authority is the host socket, and host frames drive state for those sessions (AD-43).
5. Directory scaffold: `packages/session-host`, `packages/mcp-share`, `packages/contract/src/host/`.

**E01 impacts** (additive, for E01's remaining stories or E02's own):

- AD-27 whitelist gains `transcript_path`, `agent_transcript_path`, the UserPromptSubmit hash and the share fields (E02 story owns the change).
- AD-28 plist gains `AbandonProcessGroup: true`; manifest gains two flags (E02 story owns the change).
- AD-25 table gains rows HL1–HL6 and P1′; E01's P1 origin rule is unchanged for non-host sessions.
- Contract: `Holder` enum gains `host`; `Session` gains `steer` and `warning`; `WeeklyMetrics` gains `answers`.

### Suggested story slicing (vertical, for the PO)

| # | Slice | Delivers | After |
|---|---|---|---|
| S1 | Follow a conversation | transcript conversation mapping + fixtures, conversation and subagent routes, subscribe frames, watch/poll reads, whitelist `transcript_path`, conversation panel and subagent view, AD-48 renderer | E01 S5 (hooks), E01 S9 (history adapter) |
| S2 | Launch and talk to a hub agent | `session-host` package, host protocol, host-link, launcher, router (host rows), `sendMessage`/`interrupt`/`stop`, holder `host`, `steer`, rows HL1–HL4, P1′, launch form, composer | S1 |
| S3 | Hub agents outlive the core and park when idle | reconnect and reconcile step, pending replay, HL5, idle stop, signals, plist `AbandonProcessGroup`, uninstall `--stop-hosts`, `hosts` retention | S2, E01 S6, E01 S7 |
| S4 | Continue a session from history | `sessions.continue`, holder guard, `warning` (`continued_in_hub`, HL6 `second_writer`), history "Open/Continue" | S2, E01 S8, E01 S9 |
| S5 | Steer PhpStorm sessions through the plugin | router plugin rows, `capabilities` gating, `unsupported` reasons, origin matching for plugin messages | S2, E01 S8 |
| S6 | Agents share artifacts for review | `mcp-share` package, ingress share fields, `artifacts` table, routes, viewer, mentioned files, installer MCP + allow rule | S1, E01 S6 |
| S7 | Answer origin measured and the E02 gate | `hub_messages` matching, `answer.*` metrics, weekly `answers`, doctor E02 checks, e2e additions, manual acceptance | S3, S4, S5, S6, E01 S10, E01 S11 |

S3–S6 can run in parallel after S2 (S6 after S1). The PO serialised S3 → S4 → S5 (shared router and reducer code) and put S6 after S2 and S3; see the epic Notes.

### Deferred to `bmad-build`

- File layout inside each module and web components.
- The exact tool description text of `share_artifact`.
- Log message texts and host log rotation details.
- The fake-CLI fixture script for host tests.
- Which Markdown plugins (tables, task lists) are enabled.

## Open questions

- **OQ-E02-1 — `interrupt()` while `canUseTool` is pending, and `canUseTool` for subagent tool calls** (S2, E03). Not exercised. The host closes pending requests on interrupt (`permission.closed {interrupted}`) whatever the SDK does; S2 records the actual behaviour in a fixture.
- **OQ-E02-2 — User-scope MCP server inside plugin and terminal sessions** (S6). Only the SDK `mcpServers` path was tested; the env and PostToolUse are expected to match because the CLI spawns the server either way. S6's manual acceptance step proves it.
- **OQ-E02-3 — Large transcripts** (S1). `getSessionMessages` latency was measured on 26 messages only; S1 measures a large agent-hub session and, if a read exceeds 200 ms, switches live updates to `offset` reads plus a longer debounce.

## Assumptions

- [ASSUMPTION: hosts idle for 60 min stop and their sessions show asleep; continuing costs one user command (AD-39)]
- [ASSUMPTION: `maxHosts` 12 is enough for one user (AD-41)]
- [ASSUMPTION: thinking text is not shown, only a marker (conversation model)]
- [Settled by story 2.2: the launch `title` is passed with the SDK `title` option at launch, not `renameSession` after the first turn; the hub keeps it even if the CLI later renames the session]
- [ASSUMPTION: uninstall leaves running hosts alone unless `--stop-hosts` (AD-47)]
- [ASSUMPTION: launchd does not kill a detached child in another process group; `AbandonProcessGroup` is belt and braces, proven by the manual `kickstart -k` step]
- [ASSUMPTION: a same-user agent reading `host.token` stays out of the threat model, as in E01 AD-30]
- [ASSUMPTION: `getSessionMessages` scales roughly linearly; a 5 000-message session reads under 100 ms (OQ-E02-3)]
- [ASSUMPTION: react-markdown is the renderer (AD-48)]
- [ASSUMPTION: `bypassPermissions` launches are refused unless the user enables them in config]
