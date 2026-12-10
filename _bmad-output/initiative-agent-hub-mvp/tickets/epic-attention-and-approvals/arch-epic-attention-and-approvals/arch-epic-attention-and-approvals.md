---
title: "E03 Attention & approvals — epic technical design"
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
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/epic-attention-and-approvals.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/research-agent-hub-architecture-facts/research-agent-hub-architecture-facts.md
  - _bmad-output/research-claude-code-agent-hub-tools/digests/d4-gui-plugin-r1-1.md
  - docs/decisions.md
  - docs/environment.md
  - spikes/e03-probe/README.md
  - spikes/e02-probe/README.md
  - spikes/launch-probe/README.md
  - spikes/hook-probe/README.md
---

# E03 Attention & approvals — epic technical design

## Table of Contents

- [Context and inherited spine](#context-and-inherited-spine) — epic, OKR bands, invariants, binding AD-n
- [Codebase grounding](#codebase-grounding) — what E01/E02 provide; e03-probe facts (hold, race, questions, restart)
- [Story seam contracts](#story-seam-contracts) — attention request model, API additions, ingress hold protocol, host use, events.json, config
- [Data schema and migrations](#data-schema-and-migrations) — `attention_requests`, `sessions.alert`, metric names
- [Component and state flows](#component-and-state-flows) — lifecycle, matching, answer routing, elsewhere signals, restart and expiry, notifications, web client, gates
- [AI and probabilistic boundaries](#ai-and-probabilistic-boundaries) — only a human approves
- [Invariants and decisions](#invariants-and-decisions) — AD-50…AD-60
- [Stack](#stack) — no new dependencies
- [Spine impact and deferred](#spine-impact-and-deferred) — settled deferred rows, spine and E01/E02 updates, slicing
- [Open questions](#open-questions) — what blocks stories or needs the user
- [Assumptions](#assumptions) — guesses to confirm

## Context and inherited spine

Designs [E03 Attention & approvals](../epic-attention-and-approvals.md) (R1–R8, C1–C13) under the final [architecture spine](../../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md), the final [E01 arch-epic](../../epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md) and the final [E02 arch-epic](../../epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md). API v1 is extended additively in the companion [contract.yaml](contract.yaml) on top of the [E01 baseline](../../epic-session-roster/arch-epic-session-roster/contract.yaml) and the [E02 additions](../../epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml). No epic PRD and no UX epic exist (epic ticket assumptions). The spine's deferred rows owned by E03 are settled in [Spine impact and deferred](#spine-impact-and-deferred) from the [e03-probe spike](../../../../../spikes/e03-probe/README.md).

| Target | Passable | Good | Where E03 meets it |
|---|---|---|---|
| Work stays in the hub (OKR-1) | ≥2 projects start to finish without PhpStorm | ≥80% of answers in the hub | Every approval and question is answerable in the hub for host sessions always, and for plugin and terminal sessions while the hook is held (AD-54); origin recorded per request (AD-59) |
| No agent waits unnoticed (OKR-2) | median ≤5 min at the desk | ≤2 min | Highlight ≤1 s after the hook (AD-50), attention list, desktop notification and Dock badge (AD-57); wait start and end per request (AD-59) |
| Hub state is fresh (OKR-4) | ≤5 s | ≤2 s | Hub answer → agent ≪1 s (probe: control_cancel 10 ms after the hook answer); answered elsewhere → hub ≤0.5 s when a resolution hook fires, ≤4.3 s worst case through the poll (AD-53) |
| Counter-metric: hub load | ≤5% of one core hourly, RSS ≤300 MB | — | A held prompt costs one idle socket plus one `sh` and one `curl` process outside the core; no extra polling |

Invariants, by handle: one core, interfaces as clients (INV-1); answer anywhere, first answer wins (INV-2, built here); private links only (INV-3); sessions stay isolated (INV-4); client projects untouched in git (INV-5); agents never depend on the hub (INV-6).

Binding spine decisions, cited and not re-derived: one core (AD-1); session id is identity (AD-3); four sources, one precedence (AD-4); command hooks through one shim (AD-5, hold timeout fixed here); separate loopback hook ingress (AD-6); plugin as enhancer (AD-8); control routed by holder (AD-9); held hook, first answer wins (AD-10, built here); API v1 (AD-11); paired device keys (AD-12); recovery re-reads, never resumes (AD-17); metadata-only store, open request text allowed while open (AD-18); content-free push (AD-19); no content between sessions (AD-20); one web client (AD-21); core-recorded metrics (AD-22). From E01: one reducer (AD-25), shim and ingress (AD-27), installer (AD-28), event stream (AD-31), store (AD-32), metrics schema (AD-33), doctor (AD-35), sandbox harness (AD-36). From E02: host contract (AD-37), host process (AD-39), router and `steer` (AD-40), host frames drive state (AD-43), host protocol with `permission.answer` (AD-44), answer origin (AD-46), one Markdown renderer (AD-48), drift checks (AD-49).

User decision recorded 2026-12-01 (option a): permission prompts of hub-launched agents stay unanswerable in E02; E03 makes them answerable through the host channel.

## Codebase grounding

**Code at planning time.** E01 stories 1–4 are built on `epic-session-roster` (scaffold, pairing, projects and live sidebar, poll-driven roster): `packages/contract/src/v1/{sessions,commands,events}.ts`, `packages/core/src/{api,domain,events,store}`, `packages/web` (`state/roster.ts`, pages Home, Pair, Settings), `e2e/src/run.ts`. The hook shim, ingress, installer, recovery, plugin adapter, metrics and doctor (E01 stories 5–11) and all of E02 are designed but not built. E03 builds on them as designed; its stories name the E01 and E02 stories they need in `after`.

**Spike facts** ([e03-probe](../../../../../spikes/e03-probe/README.md), Claude Code 2.1.333, sandbox data only, hooks only through `--settings` on `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio` sessions the spike drove as their stdio host, exactly as the plugin does):

| Check | Result | Drives |
|---|---|---|
| Order of host prompt and hook | The CLI sends `control_request can_use_tool` to the host and starts the `PermissionRequest` hook in the same millisecond; both are pending together | AD-52, AD-53 |
| `can_use_tool` request keys | `tool_name, tool_use_id, input, permission_suggestions, blocked_path, description, display_name` (+ `agent_id` for a subagent, `requires_user_interaction` for AskUserQuestion). The plugin knows `tool_use_id`; the hook does not | AD-50, AD-54 |
| Hook answers first (allow or deny) | The CLI sends `control_cancel_request {request_id}` to the host 2–10 ms after the hook response; the tool runs (allow) or returns the deny message as an error `tool_result` (deny) | AD-54 |
| Host answers first | The hook process is **not** killed and its connection stays open: the shim and curl lived on until the CLI exited (allow and deny alike). A hook answer sent later (deny, 4 s after the host's allow) was ignored: no effect on the tool, no new turn | AD-52, AD-53 |
| Resolution hooks after a host answer | Allow: `PostToolUse` with the `tool_use_id` 0.35–0.4 s later. Deny: **no** `PostToolUse`, `PostToolUseFailure` or `PermissionDenied`; the next hook was `Stop` (2.2 s) | AD-53 |
| `claude agents --json` | `waiting`/`permission prompt` within one poll of the request; cleared (`busy`) in the first poll after any answer (≤0.3 s at a 300 ms probe cadence) | AD-53 |
| Subagent prompt | `PermissionRequest` and `PreToolUse` carry `agent_id`; `can_use_tool` carries `agent_id` and `tool_use_id`; hook allow answered it | AD-50 |
| AskUserQuestion through the hook | `PermissionRequest` fires for it; a hook `allow` with `updatedInput: {...input, answers: {[question]: label}}` answered it, the host got `control_cancel_request`, and the agent continued with the hook's answer. `waitingFor` was `"input needed"`, not a question value | AD-55 |
| AskUserQuestion through the host | `control_response` with the same `updatedInput.answers` answered it (as the SDK does in e02-probe) | AD-55 |
| Hold length | `timeout: 86400` in settings was accepted without warning; a hook held for **15 min** (900 s) with the host silent was honoured: the session stayed `waiting`, the hook's allow ran the tool and the host got `control_cancel_request` 23 ms later (probe a1) | AD-52 |
| Expiry | With `timeout: 30`, at 30 s the hook was cancelled (`hook_response outcome: cancelled, exit_code 1`, the receiver saw the connection close); no notice in the stream; the host prompt stayed pending and a host allow 15 s later ran the tool | AD-52, AD-56 |
| Receiver killed mid-hold | The shim exited 0 at once with empty output (`outcome: success`); no notice; the host prompt stayed answerable and the host's allow 10 s later ran the tool | AD-52, AD-56 |
| `Notification permission_prompt` | Fires ~6 s after `PermissionRequest` while nothing answered | AD-53 |

## Story seam contracts

The machine-readable additions are the companion [contract.yaml](contract.yaml) (OpenAPI 3.1 additions plus `x-hook-ingress-hold` and `x-session-host-use`). At build time `packages/contract/src/v1/attention.ts` (spine contract index) becomes the source of truth; `contract:check` must stay green (additive only).

### Attention request model (AD-50, AD-51)

```mermaid
erDiagram
  SESSION ||--o{ ATTENTION_REQUEST : raises
  ATTENTION_REQUEST }o--o| DEVICE : "answered by"
  ATTENTION_REQUEST ||--o| HELD_HOOK : "held connection (memory)"
  ATTENTION_REQUEST ||--o| HOST_REQUEST : "host requestId"
```

| Field (wire, `AttentionSummary`) | Meaning |
|---|---|
| `id` | `att_<ULID>` |
| `sessionId`, `projectId`, `agentId` | `agentId` null for the main agent |
| `kind` | `permission` \| `question` (open enum) |
| `toolName`, `toolUseId` | `toolUseId` null until matched (AD-50) |
| `state` | `open` \| `answered_in_hub` \| `answered_elsewhere` \| `gone` |
| `channel` | `host` \| `hook` \| `route` \| `none` — how a hub answer would travel now |
| `answerable` | true when `state=open` and `channel ≠ none` |
| `answerAt` | when not answerable: `phpstorm` \| `terminal` \| `background` \| `host` (where the user can still answer) |
| `openedAt`, `resolvedAt`, `resolvedBy` | `resolvedBy`: `hub` \| `elsewhere` \| `session_end` \| `interrupt` \| `reconcile` |
| `decision` | `allow` \| `deny` \| null (only for hub answers) |

`AttentionDetail` (by GET only, never in events or the ring buffer) adds `title`, `description` (Claude Code's own, from the host or `can_use_tool` fields when known), `inputText` (the tool input as text, ≤64 KiB, `cut: true` beyond), `questions[]` (`question, header, multiSelect, options[{label, description}]`) for questions, and `suggestions[]` (only those with `destination: session`, AD-54).

### Interface API v1 additions (AD-11, additive)

| Method and path | Purpose | Errors (beyond E01 common) |
|---|---|---|
| `GET /api/v1/snapshot` | gains `attention: AttentionSummary[]` (open requests) | — |
| `GET /api/v1/attention?state=open\|recent&limit` | open requests, or those resolved in the last 24 h | — |
| `GET /api/v1/attention/{attentionId}` | `AttentionDetail` (content, AD-51) | `attention_not_found` 404 (also once resolved and its text dropped: `detail` null) |
| `POST /api/v1/commands/attention.answer` | `{attentionId, behavior: allow\|deny, message?, answers?, suggestionId?}` → `{state, channel}` | `attention_not_found` 404, `already_resolved` 409 (`details.state`, `details.resolvedBy`), `not_answerable` 422 (`details.answerAt`), `invalid_answers` 400, `channel_failed` 502 |

**Session additions.** `Session.alert` (`turn_error` or null) and `Session.alertAt` (AD-58); `Session.attentionCount` (open requests). `session.updated` fires when they change.

**Events** (sequenced, metadata only): `attention.opened {attention: AttentionSummary}`, `attention.updated {attention}` (channel, answerability or `toolUseId` changed), `attention.resolved {attention}`. `WeeklyMetrics` gains `attention` and `answers.byKind` gains `approval` and `question` (AD-59).

### Hook ingress hold protocol (AD-52, extends E01 AD-27)

| Change | Rule |
|---|---|
| `events.json` `PermissionRequest` | `async: false`, `timeoutSec: 86400`, `maxTimeSec: 86400` (settings `timeout` and shim `--max-time` equal); `epic: E03`; `requiredFields` adds `tool_input`, `permission_suggestions` |
| `HookMeta` whitelist | `PermissionRequest`: keeps `tool_input` and `permission_suggestions` **in memory only** for the open request; `PreToolUse` and `PermissionRequest`: the ingress computes `toolInputSha256` (SHA-256 of canonical JSON: sorted keys, no whitespace) and drops `tool_input` for `PreToolUse`; `PostToolUseFailure` keeps `is_interrupt` |
| Response to `PermissionRequest` | Held. Hub answer → `200` with `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{…}}}`. Release (no decision) → `204`. Sessions with `holder=host`, or not admitted, or a parse failure → `204` at once |
| Server limits | The ingress sets no response timeout on held requests (Fastify `requestTimeout` 0 for the hook listener; the body arrives at once); at most `attentionMaxHeld` (200) held at once, beyond that `204` and a logged `hold_refused` |
| Release | The core answers `204` to a held connection as soon as its request leaves `open` without a hub answer (AD-53), so no shim lingers |
| Shim | Unchanged (E01 AD-27); only its `--max-time` argument for `PermissionRequest` changes through `events.json` |

### Session-host use (E02 AD-44, no protocol change)

E03 is the first user of `permission.answer {id, requestId, behavior, updatedInput|null, message|null, interrupt:false}`. For `allow` the core sends `updatedInput` = the request's `input` (plus `answers` for questions); for `deny` a `message` (the user's text, or "Denied in agent-hub"). `permission.closed {answered, by: core}` confirms; `{cancelled|interrupted}` makes the request `gone`. Pending requests come back in `ready.pending` after a reconnect (E02 AD-44).

### Config additions (`~/.agent-hub/config.json`)

| Key | Default |
|---|---|
| `attentionHoldSec` | `86400` (written into the hook block by the installer from `events.json`; doctor compares) |
| `attentionMaxHeld` | `200` |
| `attentionMatchWaitMs` | `500` (how long an unmatched `PermissionRequest` waits for its `PreToolUse`) |
| `attentionRecentHours` | `24` |
| `pluginAnswerFallback` | `true` (use route `answer_tool` for released plugin prompts when `capabilities` lists it, AD-56) |

## Data schema and migrations

One forward-only migration per story that adds storage (`packages/core/migrations/NNNN-e03-<name>.sql`, numbered at merge): `attention_requests` (story 1), `sessions.alert`, `sessions.alert_at` (story 5). No E01 or E02 table changes shape otherwise.

| Table | Columns | Indexes |
|---|---|---|
| `attention_requests` | `id TEXT PK` (`att_…`), `session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE`, `project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE`, `agent_id TEXT`, `kind TEXT NOT NULL`, `tool_name TEXT NOT NULL`, `tool_use_id TEXT`, `prompt_id TEXT`, `input_sha256 TEXT`, `host_request_id TEXT`, `channel TEXT NOT NULL`, `state TEXT NOT NULL`, `opened_at INTEGER NOT NULL`, `resolved_at INTEGER`, `resolved_by TEXT`, `decision TEXT`, `device_id TEXT`, `desk INTEGER NOT NULL`, `detail_json TEXT` (AD-18: set while open, `NULL` on resolve) | `(state)`; `(session_id, opened_at)`; unique `(session_id, tool_use_id)` where `tool_use_id` not null |
| `sessions` | adds `alert TEXT`, `alert_at INTEGER` | — |

- **What is not stored (AD-18).** `detail_json` holds the request's display text only while the request is open and is cleared in the same transaction that resolves it; a daily retention step also nulls any `detail_json` of a non-open row. Answers the user types (deny messages, free-text answers) are never stored; only `decision`. Logs carry ids, states and codes.
- **Metric names added** to `metric_events` (AD-33): `answer.approval` and `answer.question` with `origin` `hub|elsewhere` and `detail` = channel (`host|hook|route|poll`). `session.wait` (E01) is unchanged; OKR-2 is read from `attention_requests` (AD-59).
- **Retention.** `attention_requests` rows 400 days with the metrics.
- **Rollback.** Restore the pre-migration backup (E01 AD-32); E01 and E02 code does not read the new table or columns.

## Component and state flows

### Core modules

| Module | Owns |
|---|---|
| `domain/attention` | request lifecycle, compare-and-set, matching, elsewhere detection, metrics hooks; fed by the same `Signal`s after the roster reducer applied them |
| `adapters/hook-ingress` | holds `PermissionRequest` responses in a `HeldHooks` map keyed by `att_` id; writes decisions and releases |
| `actuators/approval-responder` | routes an answer by channel (AD-54): host `permission.answer`, held hook decision, route `answer_tool` |
| `adapters/swttch` | adds the `answer_tool` call (capability-gated) |
| `api` | snapshot field, attention routes, `attention.answer` command, events |
| `web` | attention list, request card, question form, sidebar marks, notifications, badge |

### Attention request lifecycle (AD-50)

```mermaid
stateDiagram-v2
  [*] --> open: PermissionRequest held (hook) / host permission.request / poll-only wait (channel none)
  open --> answering: attention.answer wins the compare-and-set
  answering --> answered_in_hub: channel confirmed (hook response written, host ack, route 200)
  answering --> open: channel failed (channel_failed to the caller)
  open --> answered_elsewhere: AD-53 signal
  open --> gone: session ended or asleep, interrupt, host closed (cancelled), reconcile finds no wait
  answered_in_hub --> [*]
  answered_elsewhere --> [*]
  gone --> [*]
```

- **Compare-and-set.** The domain is single-threaded: `attention.answer` checks `state=open` and sets the internal `answering` (not on the wire) in one synchronous step. A second command for the same request gets `already_resolved` with the current state; an elsewhere signal that arrives during `answering` is held until the channel confirms, then wins only if the channel failed. `answering` lasts at most `hostCommandTimeoutMs` (5 s).
- **Producers.**
  - **Host** (`holder=host`): `permission.request` opens the request with `toolUseId`, `agentId`, `host_request_id`, `channel=host`. The ingress answers that session's `PermissionRequest` with `204` at once and opens nothing (AD-10).
  - **Hook** (any other admitted session): `PermissionRequest` opens the request with `channel=hook` and the held connection; `kind=question` when `tool_name=AskUserQuestion`.
  - **Poll only:** a session the poll shows `waiting` with no open request (hub restarted, or a hook that never reached the hub) gets a request. `waitingFor` `permission prompt` opens `kind=permission` with `channel=none` (or `route`, AD-56) and `toolName` from the last `PreToolUse` if any, else `unknown`. `waitingFor` `input needed` opens `kind=question` with `channel=none`, empty `questions` and no answer payload, and `answerAt` names the session's host: Claude Code reports an open `AskUserQuestion` as `input needed` (probe c1), and without the held hook the hub has neither the questions nor a channel to answer them (architect decision 2026-12-01, E03 validation).
- **Matching** (`tool_use_id` for a hook request). Candidate = the latest `PreToolUse` of the same `session_id`, `agent_id`, `prompt_id`, `tool_name` and `toolInputSha256` whose `tool_use_id` is not closed and not already matched. If none has arrived yet (async hooks may land after the `PermissionRequest`; probe: 15–20 ms before it), the request waits up to `attentionMatchWaitMs` (500 ms) for one, then opens unmatched and matches later when it arrives. An unmatched request relies on the non-id signals of AD-53.

### Answer routing (AD-54, extends E02 AD-40)

| Request `channel` | Allow | Deny | Question answer |
|---|---|---|---|
| `host` | `permission.answer {behavior: allow, updatedInput: input}` | `permission.answer {behavior: deny, message}` | `permission.answer {allow, updatedInput: {...input, answers}}` |
| `hook` (held connection open) | 200 `decision {behavior: allow, updatedInput: input}` | 200 `decision {behavior: deny, message}` | 200 `decision {allow, updatedInput: {...input, answers}}` |
| `route` (plugin-held, hook released, `capabilities` lists `answer_tool`) | `answer_tool {toolUseId, approved: true, updatedInput}` | `answer_tool {toolUseId, approved: false, reason: message}` | `answer_tool {toolUseId, approved: true, updatedInput: {...input, answers}}` |
| `none` | `not_answerable {answerAt}` | same | same |

- `suggestionId` adds `updatedPermissions: [suggestion]` to an allow, only for suggestions whose `destination` is `session` (AD-54); others are not offered.
- The hub never changes a tool's input beyond adding `answers` to an `AskUserQuestion`.
- A hook answer makes the CLI cancel the plugin's card (`control_cancel_request`, probe b2/b4/c1; hook probe on the real plugin).
- `channel` changes are published with `attention.updated`: `hook → route|none` when the connection closes while the session still waits (AD-56).

### Answered-elsewhere detection (AD-53)

```mermaid
sequenceDiagram
  participant P as PhpStorm plugin (host)
  participant C as claude CLI
  participant S as shim
  participant I as hook ingress
  participant A as domain/attention
  participant W as web client
  C->>P: can_use_tool (tool_use_id)
  C->>S: PermissionRequest (no tool_use_id)
  S->>I: POST /hook/v1/PermissionRequest (held)
  I->>A: open att_ (matched to PreToolUse tool_use_id)
  A-->>W: attention.opened
  P->>C: control_response allow (user clicked in PhpStorm)
  Note over S,I: the CLI leaves the hook running (probe b1)
  C->>S: PostToolUse (tool_use_id) ~0.4 s later
  S->>I: POST /hook/v1/PostToolUse
  I->>A: signal → answered_elsewhere
  A->>I: release held connection (204)
  A-->>W: attention.resolved (answered_elsewhere)
```

A request leaves `open` as `answered_elsewhere` on the first of:

1. `PostToolUse`, `PostToolUseFailure` or `PermissionDenied` with its matched `tool_use_id` (allow elsewhere: ~0.4 s).
2. A later hook of the **same agent** of the session that cannot happen while it waits: `PreToolUse` with another `tool_use_id`, `PostToolUse` of another tool, `Stop`/`StopFailure` (main agent), `UserPromptSubmit` (deny elsewhere: the next hook is usually `Stop`, 2.2 s in the probe).
3. The poll: the session's row is not `waiting` in a poll that started ≥ `hookGraceMs` after the request opened, while no other open request of the session explains a wait (worst case one busy poll interval, 4 s, plus the call: ≤4.3 s, inside OKR-4 Passable).
4. The held connection closing **and** the next poll (brought forward by 300 ms) showing no wait. A closing connection alone is not an answer: the probe showed the CLI keeps the hook alive after the host answers, and closes it only at the hook timeout or when the CLI exits (AD-52).
5. Host `permission.closed {answered, by: signal}` for host sessions (not expected; the host has no other answerer).

It becomes `gone` on `SessionEnd`, a session turning asleep or not live (E01 X1/X2, E02 HL4), host `permission.closed {cancelled|interrupted}`, or `PostToolUseFailure` with `is_interrupt`. Every non-hub resolution releases the held connection with `204` (a late hook answer is ignored by the CLI, probe b1b, so the release only frees the shim).

### Reducer additions (extend E01 AD-25)

| # | Signal | Guard | Result |
|---|---|---|---|
| P5′ | poll row `waiting` / `input needed` | session has an open `question` request | `waitingFor` stays `question` (the poll reports AskUserQuestion as `input needed`, probe c1; settles E01 OQ-E01-3) |
| A1 | `StopFailure` (main) | live | as H14, plus `alert=turn_error`, `alertAt` |
| A2 | host `turn ended` with `isError` and `resultSubtype ≠ interrupted` (or `error_during_execution` not caused by a hub interrupt) | `holder=host` | as HL3, plus `alert=turn_error` |
| A3 | `UserPromptSubmit`, host `turn started` | — | clear `alert` |

Attention rows run after the roster rows for the same signal, so a request never shows `open` on a session the reducer has made asleep.

### Restart, wake and hook expiry (AD-56)

```mermaid
flowchart TD
  A[Open request without a held connection<br/>core restarted · hook expired · shim lost] --> B{Session still waiting<br/>in the reconcile poll?}
  B -- no --> G[answered_elsewhere by reconcile<br/>or gone if not live]
  B -- yes --> C{holder}
  C -- host --> H[replaced by ready.pending<br/>channel host]
  C -- plugin, capabilities lists answer_tool,<br/>toolUseId known --> R[channel route]
  C -- plugin otherwise --> N1[channel none, answerAt phpstorm]
  C -- none: terminal or background --> N2[channel none, answerAt terminal / background]
```

- Open requests are persisted (`attention_requests`, `detail_json`) and loaded before the reconcile's first poll (E01 reconcile step order; E02's host step replays `ready.pending`).
- A hook cannot be re-raised: the CLI fires `PermissionRequest` once per prompt. After a restart, a plugin prompt is answerable from the hub only through the route (when proven, OQ-E03-1); a terminal or background prompt only at its own host.
- The reconcile never answers, messages or resumes (INV-6, AD-17); it only re-classifies.
- Mac sleep does not close loopback connections; held hooks survive a wake and the wake reconcile only re-checks them.

### Desktop notifications (AD-57)

- The Mac interface (installed PWA or a tab of `http://localhost:47800`) shows a notification through its service worker (`registration.showNotification`) when `attention.opened` arrives and the window is not focused. Title "An agent needs you", body `<project name> · permission` or `· question`, tag = `att_` id, `requireInteraction: false`. No tool input, question text, session title or command is put in it (AD-19 spirit; R6).
- `attention.resolved` closes the notification with that tag. A click focuses the app and opens `/attention/:attentionId`.
- `navigator.setAppBadge(openCount)` shows the open count on the Dock icon of the installed app; cleared at 0.
- Opt-in per device: Settings → "Desktop notifications" asks `Notification.requestPermission()` on the click; the choice lives in the device's IndexedDB record (`notify: bool`). Only one connected client per device shows it.
- No Web Push in E03: with every hub window closed there is no notification. Push (desktop and phone) is E06's (spine AD-19, deferred push row).

### Web client additions

| Route / place | View |
|---|---|
| Sidebar session row | Attention mark (permission or question glyph, "waiting 3 m", ticking) when `attentionCount > 0`; a weaker red dot for `alert=turn_error`; rows with open requests sort first (E01 order already puts `waiting` first) |
| Sidebar header | "Attention (n)" button opening the list; the document title gets `(n)` |
| `/attention` | Open requests oldest first, each a card; "recent" tab with the last 24 h resolved (state, who, when) |
| `/attention/:attentionId` | One request card: project colour, session title, subagent label, tool name, Claude Code's description, input as text (Bash command in `<pre>`, Edit/Write path plus text, others as JSON), buttons Allow / Deny (with an optional message), session-scope suggestions, `answerAt` hint and disabled buttons when not answerable; question form for `question` (radio or checkbox per question, "Other" free text, Submit, Decline) |
| `/sessions/:sessionId` (E02) | Open requests of the session pinned above the composer as the same card |
| Settings | Desktop notifications toggle |

A card that resolves while shown fades with "Answered in PhpStorm" / "Answered in the hub on <device>" / "No longer waiting". All agent text is rendered as text through the E02 renderer rules (AD-48).

### Verification gates and end-to-end check

| Gate | What | Where |
|---|---|---|
| Unit | lifecycle and compare-and-set (two answers, answer vs elsewhere race, channel failure revert), matching (both arrival orders, timeout, duplicates, subagents), every AD-53 signal, rows P5′ and A1–A3, routing table, answer building (answers keyed by question text, multiSelect join), AD-18 nulling | `packages/core/src/domain/attention/*.test.ts` |
| Ingress | held response written once; release 204; client close; `holder=host` immediate 204; `attentionMaxHeld`; a 6-minute hold through Fastify (opt-in slow test) | `packages/core/test/hook-ingress` |
| Contract | snapshot `attention`, routes, command errors, events validate; `contract:check` additive | `packages/contract/test`, `packages/core/test/api` |
| Host | `permission.answer` against the fake CLI (E02): allow, deny, answers, replay after reconnect | `packages/session-host/test` |
| Web | card and question form render agent text as text; notification and badge logic with a mocked `ServiceWorkerRegistration` | `packages/web/src/**` |
| End-to-end | script below | `e2e/src/run-e03.ts` (called from `npm run e2e`) |

**Scripted end-to-end additions** (`npm run e2e`, this Mac, sandbox only, the E01 harness plays the plugin's stdio host as the e03-probe driver did, haiku-class model, ≤ about 10 short turns):

1. **Hub answers a hook-held prompt.** Harness session in `sandbox/e2e/proj-a` asked to `touch` a file; the harness holds its own `can_use_tool`. Assert `attention.opened` ≤2 s with `toolUseId` matched; `attention.answer allow` → harness receives `control_cancel_request`, file exists, `answered_in_hub`, `session.wait` closed.
2. **Answered elsewhere (allow).** Harness answers its `can_use_tool` itself after 3 s → `answered_elsewhere` ≤5 s; the held connection was released; a hub `attention.answer` afterwards → `already_resolved`.
3. **Answered elsewhere (deny).** Harness denies → `answered_elsewhere` ≤5 s (Stop or poll).
4. **Two devices.** Two paired test clients answer the same request at once → one accepted, one `already_resolved`.
5. **Question through the hook.** Harness session asked to use AskUserQuestion with options Red and Blue; the hub answers Blue → the reply names Blue.
6. **Hub-launched agent.** Launch in proj-b (E02); its permission prompt and an AskUserQuestion are answered through the host; deny with a message reaches the agent as the tool error.
7. **Core killed mid-hold.** `kill -9` the dev core while a harness prompt is held → the harness sees `hook_response outcome: success`, no notification; the restarted core shows the request with `channel none`, `answerAt terminal`; the harness answers and the request resolves `answered_elsewhere` by reconcile or poll. A host prompt held across the restart is answered in the hub afterwards.
8. **Expiry.** A run with `attentionHoldSec=20` (dev): at 20 s the request turns `channel none` and stays open; the harness answer then resolves it.
9. **Metrics.** The weekly read shows `attention.count`, median and p90 wait, `answers.byKind` approval and question with hub and elsewhere counts.
10. **Doctor.** E03 checks pass; `--fixture` with a renamed `tool_input` in `PermissionRequest` reports drift.

**Manual acceptance** (the user, once): with `agent-hub install` (hold 86400), a PhpStorm session in agent-hub's own repo asks for a permission: the hub shows it ≤2 s, Allow in the hub closes the plugin's card and runs the tool; another prompt answered in PhpStorm clears the hub ≤5 s; a question asked in PhpStorm is answered in the hub; the installed PWA shows a desktop notification and a Dock badge with the window unfocused; with the user's approval (OQ-E03-1), one released plugin prompt is answered through `answer_tool` after `launchctl kickstart -k`.

## AI and probabilistic boundaries

The hub still runs no model. E03 is the surface where an agent's request meets a human decision, so the boundaries are tight:

| Surface | Agent's reach | Guard |
|---|---|---|
| Permission request content | Arbitrary tool input, descriptions, paths, text that may try to persuade | Rendered as text only (AD-48); the hub never decides; no "allow all" in the hub; suggestions limited to `session` scope |
| AskUserQuestion | Arbitrary questions and option labels | Rendered as text; answers are only what the user picked or typed |
| Hook ingress | An agent of the same user could POST a fake `PermissionRequest` with the hook token (E01 AD-30 residual risk) | It can only create a card the user sees and must answer; it can never obtain a decision for another session, and the answer goes to that one connection |
| Notifications | — | Carry no agent text (AD-57) |

**Spend.** E03 starts no agent and sends no message; answers are user commands only. The e2e run costs a few cents of a haiku-class model.

## Invariants and decisions

New decisions start at AD-50 (spine AD-1…AD-23, E01 AD-24…AD-36, E02 AD-37…AD-49). Each was checked against OKR-1, OKR-2, OKR-4 and INV-1…INV-6.

### AD-50 — One attention domain, compare-and-set, matched by tool_use_id
- **Binds:** E03, E05 (calling-the-user state), E06
- **Prevents:** two answers applied; requests that cannot be correlated with their tool call; attention state invented per interface.
- **Rule:** `domain/attention` owns every request, fed by host frames, hooks and the poll after the roster reducer. States `open → answered_in_hub | answered_elsewhere | gone` move only through one synchronous compare-and-set with an internal `answering` claim; a losing command gets `already_resolved`. Host requests carry `tool_use_id` directly; hook requests match the preceding `PreToolUse` on `session_id`, `agent_id`, `prompt_id`, `tool_name` and the input hash, waiting ≤500 ms for a late `PreToolUse`.
- **Why:** spine AD-10; probe: `PermissionRequest` has no `tool_use_id` but carries `agent_id` and `prompt_id`.

### AD-51 — Attention content travels only by request
- **Binds:** E03, E05, E06
- **Prevents:** tool input and question text in the event ring buffer, in push payloads or in replayed frames.
- **Rule:** snapshot and `attention.*` events carry `AttentionSummary` (ids, kind, tool name, states, times); the card's text comes from `GET /api/v1/attention/{id}`. `detail_json` is stored only while the request is open (AD-18) and dropped in the resolving transaction.

### AD-52 — The PermissionRequest hold: 24 h, released by the hub
- **Binds:** E03 (installer and ingress), E01 AD-27 (`events.json`)
- **Prevents:** prompts that fall out of the hub after the default 600 s; shims lingering after an answer elsewhere; hub failures that block an agent.
- **Rule:** `PermissionRequest` is installed with `timeout: 86400` and shim `--max-time 86400`. The ingress holds the response with no timeout of its own and releases it with `204` when the request is resolved without a hub answer. At expiry Claude Code cancels the hook and the prompt stays pending at its own host; the core then treats the request as released (AD-56). The hold never blocks anything: the host prompt runs alongside it from the first millisecond.
- **Why:** probe a1 (15 min hold honoured with `timeout: 86400`), a2 (expiry: `cancelled`, host prompt unaffected), b1 (host answer leaves the hook running), d1 (hub death: shim exits 0, no notice). Settles the spine's deferred timeout row.

### AD-53 — Answered elsewhere: resolution hooks, the agent's next hook, the poll
- **Binds:** E03, E06
- **Prevents:** a hub still showing a prompt PhpStorm answered (INV-2); treating a closed hook connection as an answer.
- **Rule:** the signals in [Answered-elsewhere detection](#answered-elsewhere-detection-ad-53), first one wins: resolution hooks with the matched `tool_use_id`; a later hook of the same agent; the poll showing no wait after the grace; connection close only when the next poll agrees; host `permission.closed`. Every non-hub resolution releases the held hook.
- **Why:** probe b1/b3: the CLI keeps the hook alive after a host answer, and a host deny fires no resolution hook; `agents --json` clears `waitingFor` in the first poll after the answer, so the poll bounds the worst case at ≤4.3 s (OKR-4 Passable). This refines AD-10's "shim connection closing" signal (spine impact 1).

### AD-54 — Answers are routed by channel and never change the tool call
- **Binds:** E03, E06 (answers from the phone)
- **Prevents:** the hub acting as a permission engine; answers sent to the wrong process; rule files written in client projects.
- **Rule:** `actuators/approval-responder` implements the [routing table](#answer-routing-ad-54-extends-e02-ad-40). The hub's answers are allow once, deny with an optional message, and the session's own suggestions whose `destination` is `session`; it never edits tool input except adding `answers` to an AskUserQuestion, and never writes permission rules. A session with `channel none` shows where to answer (`answerAt`).

### AD-55 — AskUserQuestion is answered through `updatedInput.answers` on every channel
- **Binds:** E03, E02 (conversation view shows the open question), E06
- **Prevents:** a second question-answering path; plugin questions only answerable in PhpStorm.
- **Rule:** a request with `tool_name=AskUserQuestion` has `kind=question`; the answer is `allow` with `updatedInput = {...input, answers: {[question text]: answer}}`, where `answer` is the chosen label, the chosen labels joined with ", " for `multiSelect`, or the user's own text; "Decline" is a deny. Host sessions send it in `permission.answer`, held hooks in the decision, released plugin prompts in `answer_tool`. While a question is open the session's `waitingFor` stays `question` although the poll says `input needed` (row P5′). A poll-only wait with `waitingFor` `input needed` enters the attention list as `kind=question` with `channel none` and no answer payload; the user answers it at its host (`answerAt`).
- **Why:** probe c1 (hook answer worked and cancelled the host's request), c2 and e02-probe (host answer). Settles the spine's deferred AskUserQuestion row: the hook path, with the route only as a fallback.

### AD-56 — Released prompts fall back, never get lost, never get answered by the hub alone
- **Binds:** E03, E01 AD-17 (reconcile), E02 AD-44 (replay)
- **Prevents:** a request vanishing after a core restart while the agent still waits (OKR-2); the hub answering on recovery (INV-6).
- **Rule:** open requests are persisted; the reconcile re-classifies them by the [restart flow](#restart-wake-and-hook-expiry-ad-56): host requests are replaced by `ready.pending`; plugin-held prompts with a known `toolUseId` use route `answer_tool` when `capabilities` lists it and `pluginAnswerFallback` is on; every other released prompt stays visible with `answerAt`. Hook expiry and a lost shim connection follow the same path. Nothing is sent by the reconcile.

### AD-57 — Desktop notifications come from the hub's own Mac interface
- **Binds:** E03, E06 (push path for the phone and closed windows)
- **Prevents:** session content in notifications; a push service in the desktop path.
- **Rule:** the web client's service worker shows a content-free notification (project name and kind) per opened request while unfocused, closes it on resolve, and sets the Dock badge to the open count; opt-in per device. No Web Push, no core-side `osascript` notifications in E03.
- **Why:** the Mac interface runs on the same Mac; a local notification needs no third party. Push for closed windows stays with E06 (OQ-E03-2).

### AD-58 — A turn that ended in error is a mark, not a request
- **Binds:** E03, E05 (meadow mood)
- **Prevents:** errors counted as OKR-2 waits; error ends missed for host sessions (no hooks on some ends).
- **Rule:** `Session.alert = turn_error` from `StopFailure` or a host turn ended with an error other than an interrupt; cleared at the next turn start (rows A1–A3). It opens no attention request and no notification.

### AD-59 — Attention requests are the OKR-1 and OKR-2 source for approvals and questions
- **Binds:** E03, extends E01 AD-33 and E02 AD-46
- **Prevents:** waits measured differently from what the user answered; a desk median polluted by waits nobody could see.
- **Rule:** every request records open and resolve times, `resolvedBy`, `decision`, `device_id` and `desk` (1 when at least one paired interface was connected when it opened). Hub answers write `answer.approval` / `answer.question` with `origin=hub`; `answered_elsewhere` writes them with `origin=elsewhere`; `gone` writes none. The weekly read gains `attention {count, medianMs, p90Ms, deskMedianMs, byKind, byResolution}` and `answers.byKind` gains `approval` and `question`.

### AD-60 — E03 drift checks and end-to-end
- **Binds:** E03, extends E01 AD-35 and E02 AD-49
- **Prevents:** a Claude Code or plugin update silently breaking holds, matching or question answers.
- **Rule:** doctor adds: the installed `PermissionRequest` entry has `timeout` = `attentionHoldSec` and `async` false; the census shows `tool_name`, `tool_input`, `prompt_id` on `PermissionRequest` and `tool_use_id` on `PostToolUse`/`PreToolUse`; Swttch `capabilities` lists `answer_tool` (warning only); a recorded `can_use_tool`/hook fixture matches. The e2e additions run in `sandbox/e2e/` only.

## Stack

No new dependencies. The service worker and Notification API are browser built-ins; `navigator.setAppBadge` is feature-detected.

## Spine impact and deferred

**Spine deferred rows owned by E03, settled:**

| Deferred row | Settled |
|---|---|
| `PermissionRequest` hook timeout value and behaviour after it expires | 86400 s, released early by the hub; at expiry the hook is cancelled and the prompt stays at its host; the request falls back (AD-52, AD-56) |
| Answering `AskUserQuestion` in plugin sessions (hook `updatedInput` or route `answer_tool`) | Hook `updatedInput.answers` (verified); route only for released prompts (AD-55) |
| Push path … and Mac notifications (E03 for desktop) | Desktop: local notifications from the Mac interface, no push service (AD-57). Phone and closed-window push stay with E06 |

**Spine updates to register** (a headless run does not edit the parent; the architect or PO applies them):

1. AD-10: "the shim's connection closing" counts only together with a poll that shows no wait (the CLI keeps the hook running after the host answers, probe b1); add "a later hook of the same agent" as a signal (AD-53).
2. AD-5: the `PermissionRequest` timeout is 86400 s (AD-52).
3. Contract index: "Attention request and answer commands" → designed, E03, [contract.yaml](contract.yaml) until `packages/contract/src/v1/attention.ts` exists.
4. Explicitly deferred decisions: mark the three E03 rows settled as above.

**E01 and E02 impacts** (additive, owned by E03 stories):

- E01 AD-27: `PermissionRequest` becomes held; whitelist adds the in-memory `tool_input`/`permission_suggestions` for it, `toolInputSha256` for `PreToolUse`, `is_interrupt`; `events.json` timeout 86400.
- E01 AD-25: rows P5′, A1–A3; E01 OQ-E01-3 is settled (`input needed` while a question is open).
- E01 contract: `Snapshot.attention`, `Session.alert`, `alertAt`, `attentionCount`; `WeeklyMetrics.attention`.
- E02 AD-46: `answers.byKind` gains `approval`, `question`. E02 OQ-E02-1 (interrupt while `canUseTool` pending) is handled as `gone`.

### Suggested story slicing (vertical, for the PO)

| # | Slice | Delivers | After |
|---|---|---|---|
| S1 | Approve a hub agent's prompts in the hub | `domain/attention` (lifecycle, CAS), `attention_requests` + migration, host producer and `permission.answer` route, snapshot `attention`, routes, `attention.answer`, events, attention list and card, sidebar mark | E02 S2 |
| S2 | Approve PhpStorm and terminal prompts through the held hook | ingress hold and release, `events.json` 86400, whitelist and input hash, matching, AD-53 signals, poll-only requests, installer re-run of the block, doctor hold checks | S1, E01 S5, E01 S6, E01 S8 |
| S3 | Answer agents' questions in the hub | question kind, answers building for host and hook, question form, pinned card in the conversation view, row P5′ | S2, E02 S1 |
| S4 | Prompts survive restart, wake and hook expiry | persisted reload, reconcile re-classification, `answerAt`, route `answer_tool` fallback (capability-gated) | S3, E01 S7, E02 S3 |
| S5 | Waiting agents call the user on the desktop | notifications, Dock badge, settings toggle, `alert` and rows A1–A3 | S1 |
| S6 | Waits measured and the E03 gate passes | AD-59 metrics and weekly read, doctor E03 checks, `run-e03.ts`, manual acceptance | S4, S5, E01 S10, E01 S11, E02 S7 |

S1 → S2 → S3 → S4 share `domain/attention` and the ingress, so they form one serial lane; S5 can run beside S2–S4 after S1.

### Deferred to `bmad-build`

- File layout inside `domain/attention`, `approval-responder` and the web components.
- Card layout details per tool (diff preview for Edit is out; input as text only).
- Log message texts.
- The fake-host fixtures for ingress tests.

## Open questions

- **OQ-E03-1 — Route `answer_tool` on a real plugin session** (S4, needs the user). Its body comes from the plugin's source (digest d4 F10) and was never exercised; UQ-4 allowed only `send_message`. S4 builds it against a fake route; the manual acceptance step answers one released prompt of agent-hub's own PhpStorm session through it, with the user's approval. Until then `pluginAnswerFallback` may stay on but every failure falls back to `answerAt phpstorm`. Settled 2026-12-01: the user's standing permission for project operations approves that one call (docs/decisions.md, "User approvals during the E01 build").
- **OQ-E03-2 — Desktop alerts with every hub window closed** (user). AD-57 alerts only while the Mac interface runs. Options: keep it so (recommended); a core-side macOS notification (`osascript`, attributed to Script Editor, click does not open the hub); Web Push to desktop Chrome through Google's push service (content-free, the UQ-7 acceptance extended to the desktop).
- **OQ-E03-3 — How the plugin UI shows a cancelled hook at expiry** (S2 manual check). The probe's stream showed nothing visible (`hook_response` only with `--include-hook-events`, which the plugin does not pass); a held prompt in a real PhpStorm chat for >24 h was not tested.
- **OQ-E03-4 — Desktop notifications from the installed PWA on macOS** (S5 manual check): not testable headlessly; macOS may list the PWA or Chrome under Notifications and needs it allowed once.

## Assumptions

- [ASSUMPTION: a 24 h hold is long enough; a prompt older than that is answered at its host or through the route (AD-52)]
- [ASSUMPTION: the plugin behaves like the spike's stdio host: it receives `control_cancel_request` when the hook answers and leaves the hook running when the user answers in PhpStorm (hook probe showed the first on the real plugin)]
- [ASSUMPTION: "at the desk" = at least one paired interface connected when the wait opened (AD-59)]
- [ASSUMPTION: multiSelect answers are the chosen labels joined with ", " (SDK convention; single-select verified)]
- [ASSUMPTION: Claude Code suggestions with `destination: session` change nothing on disk and are safe to offer; others are not offered (AD-54)]
- [ASSUMPTION: an `AttentionDetail` stays readable for the life of the open request only; resolved requests show metadata only]
- [ASSUMPTION: at most 200 held hooks at once is far above real use (≤30 live sessions)]
