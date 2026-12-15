---
title: "FB-49 Provider plugins (Claude as a plugin too) — epic technical design"
template: arch-epic
label: "Epic Technical Design"
version: 0.10.0
category: delivery
status: draft-for-user-review
created: "2026-12-15"
updated: "2026-12-15"
sources:
  - docs/backlog.md  # FB-49 incl. the 2026-12-15 additions, FB-64, FB-68, FB-72, FB-24
  - _bmad-output/initiative-agent-hub-mvp/brief-agent-providers.md
  - docs/providers.md
  - docs/decisions.md  # 2026-12-04 FB-15 1/3..3/3; FB-24; FB-62 S2; FB-68; FB-72 S2a
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - spikes/e02-probe, e03-probe, fb7-probe, fb24-probe, fb62-probe, fb68-probe, fb72-probe (READMEs)
  - scripts/overnight/overnight.py  # probe_usage()
---

# FB-49 Provider plugins — epic technical design

## Table of Contents

- [Context and governing rule](#context-and-governing-rule)
- [Codebase grounding](#codebase-grounding) — what is Claude-specific today, file by file
- [Provider API v2](#provider-api-v2) — envelope, manifest, capabilities, operations, events, lifecycle, isolation, versioning, errors, limits, privacy
- [Usage limits: generic widget kinds](#usage-limits-generic-widget-kinds)
- [Context-window fill (AD-118)](#context-window-fill-ad-118)
- [Launch: agent choice, options, models and effort](#launch-agent-choice-options-models-and-effort)
- [Generic core vs Claude plugin](#generic-core-vs-claude-plugin) — attention and watchdog split, web hiding, contract changes
- [Migration plan for Claude](#migration-plan-for-claude)
- [Reference plugin and docs](#reference-plugin-and-docs)
- [End-to-end with a test plugin](#end-to-end-with-a-test-plugin)
- [Invariants and decisions](#invariants-and-decisions) — AD-99…AD-118
- [Spine impact](#spine-impact)
- [Story breakdown](#story-breakdown)
- [Open questions](#open-questions)

## Context and governing rule

FB-15 (2026-12-04) gave the core a watch-only plugin interface (`@agent-hub/contract/provider` v1: `session` and `ended` reports) and moved Claude's code into `packages/core/src/providers/claude/`, but Claude still talks to the core through direct object references, not through the interface. FB-49 makes the interface complete and moves Claude onto it.

**Governing rule (user, 2026-12-15), binding every AD below:** the plugin is the source of data **and** logic; the core and the web only carry and draw. If a plugin supplies nothing for an element, the hub hides that element entirely (no empty, disabled-forever or placeholder control). After the epic the core holds no Claude-specific code; Claude is the first plugin and proves the interface complete.

Bounds that stay: no third-party relay of session content (AGENTS.md); AD-18 (store holds metadata only), AD-19 (push carries no content), AD-20 (no content between sessions), AD-12/13 (auth, loopback only). No user-visible behaviour change for Claude sessions.

## Codebase grounding

Claude knowledge that the core still holds (tip `492795d`):

| Where | What is Claude-specific | Goes to |
|---|---|---|
| `packages/core/src/main.ts` (1299 lines) | Builds every Claude part by hand: hook token, `HeldHooks`, hook ingress (port = single-instance lock part 2), `AttentionDomain`, `HostLinks`, `Launcher`, `SwttchRegistry`, `AgentsPoller`, `ProcessProbe`, `TitleRefresher`, `SessionCommandsService`, `ProjectModelsService`, `TakeOver`, `MessageSender`; imports 30+ modules from `providers/claude` | Claude plugin `prepare`/`start`; `main.ts` builds the provider runtime only |
| `packages/core/src/reconcile.ts` | Steps registry → poll → probe → hosts → subagents (imports `PollSignal`) | Generic: hold bus → `reconcile` op per plugin → attention settle → waits → release |
| `packages/core/src/api/server.ts`, `steer-commands.ts`, `watchdog-routes.ts` | Import `AttentionDomain`, `WatchdogDomain`, `Launcher`, `MessageSender`, `HostLinks`, `ProjectModelsService`, `SessionCommandsService` | A `ProviderGateway` (core) that routes by `session.provider` |
| `packages/core/src/domain/activity.ts` | Tool-name sets `WRITING` (Edit, Write…), `SEARCHING` (Read, Grep…) | Plugin reports `activity.kind`; core keeps only the state-derived rows |
| `packages/core/src/domain/conversation-hub.ts:91` | `~/.claude/projects` transcript root | Plugin (`conversation.changed` nudge) |
| `packages/core/src/domain/conversation.ts` | Injected-text pattern (`<system-reminder>`…) | Plugin's reader |
| `packages/core/src/config.ts` | `hookPort`, `claudeBin`, `poll*`, `swttch`, `maxHosts`, `launchTimeoutMs`, `allowBypassLaunch`, `sessionHostEntry`, `devMcpServers`, `pluginAnswerFallback` | `providerOptions.claude` (legacy top-level keys lifted, AD-117) |
| `packages/core/package.json` | `@anthropic-ai/claude-agent-sdk` dependency | `packages/provider-claude` |
| `packages/core/migrations` | Tables `hosts` (Claude session hosts), hook census in `meta` | Plugin storage (AD-105) |
| `packages/contract/src/v1/sessions.ts` | `Health.agentsPoll`, `Health.swttch`, `lastHookAt`; `Origin`/`Holder` values `plugin` = IDE plugin | Kept for v1 clients, filled by the Claude plugin; new generic `ProviderInfo.notices` |
| `packages/contract/src/v1/steer.ts` | `PermissionMode` enum (Claude's modes) on `sessions.launch`/`continue` | Plugin launch-option descriptors (AD-111); field kept as an alias |
| `packages/web/src/i18n/uk.ts` | "PhpStorm", "Swttch", "Claude Code", "Повернути назву Claude", `claude agents --json` banner, steer-reason texts | Plugin text catalogue (AD-114) |
| `packages/web/src/components/HealthBanner.tsx` | `health.agentsPoll`, no-hooks banner | Generic provider notices |
| `packages/cli/src/install/*`, `doctor/*` | Hook settings block, MCP registration, fixtures, drift checks | Plugin `setup` module (story P10) |

Already generic and kept: `domain/roster.ts` store (`Roster`, `OwnSessions`, `ProviderView`), `domain/roster-sink.ts` `commitChanges`, sweep, metrics, event bus, auth, push, remote, uploads store, artifact index, session settings records (FB-72), hub titles (FB-57). `Session.steer` (`SteerCapabilities`) already drives most controls in the web (`SessionModelChip.tsx`, `TakeOverControl.tsx`, `PhoneConversation.tsx`, `meadow/model/prompt.ts`).

## Provider API v2

### Envelope (AD-99)

One message shape for every transport; every message is JSON-serialisable (no functions, no class instances, no `Date`, no `Buffer`), so a stdio transport can be added later without changing plugins.

```ts
// core -> plugin
{ t: "op",    id: number, op: OpName, args: object }        // expects one result
{ t: "note",  op: NoteName, args: object }                   // one-way notification
// plugin -> core
{ t: "hello", manifest: Manifest }
{ t: "result", id: number, ok: true,  value?: unknown }
{ t: "result", id: number, ok: false, code: string, message?: string, details?: object, retryable?: boolean }
{ t: "event", ev: EventName, data: object }
```

Session ids inside the envelope are the plugin's own (unprefixed); the core adds/strips `<provider>:` (AD-104).

### Manifest (sent in `hello`)

| Field | Rule |
|---|---|
| `id` | `^[a-z][a-z0-9-]{0,31}$` (v1 rule) |
| `name` | 1–64 chars; display name of the agent kind ("Claude Code") |
| `version` | semver of the plugin (FB-64) |
| `api` | `2` (or `{min, max}`); absent = v1 plugin (AD-103) |
| `agent` | `{name, supported?: semver range}` — the agent CLI it drives (FB-64 drift checks) |
| `capabilities` | see below |
| `texts` | catalogue `{code: {en: string, uk?: string}}`: reason codes, notices, option labels, holder labels, restore-title label (AD-114) |
| `options` | zod-free JSON schema subset for its `providerOptions` (validated by the plugin, shown by `doctor`) |
| `limits?` | `{eventsPer10s?}` — may only lower the core's default |
| `projectMarkers?` | up to 16 root-relative names or one-level globs that show a project is set up for this agent (Claude: `.claude`, `CLAUDE.md`, `CLAUDE.local.md`, `.mcp.json`); rank only (AD-111) |

### Capabilities (AD-100)

Three levels; a lower level can only narrow a higher one.

| Level | Where declared | Examples |
|---|---|---|
| Plugin | `manifest.capabilities`; changed by event `capabilities.changed` | `launch`, `attention`, `usage` |
| Project | op `launch.describe {projectRoot}` → `{available, reasonCode?, options[]}` | a plugin that works only in git repos |
| Session | `session.upsert.steer` (existing `SteerCapabilities` + `reason`, `settingsReason`) | watch-only because PhpStorm holds it; host too old |

Plugin-level capability keys (all optional except `sessions`; absent = false):

```ts
capabilities: {
  sessions: true,
  subagents?: { watchdog?: { signs: ("event" | "output" | "cpu")[] } },
  conversation?: { outline?: boolean; subagentTraces?: boolean; live?: boolean },
  history?: boolean,                    // non-live sessions per project; needed for "continue from history"
  launch?: boolean, continue?: boolean,
  message?: boolean, interrupt?: boolean, stop?: boolean, takeOver?: boolean,
  attention?: { permission?: boolean; question?: boolean },
  commands?: boolean,                   // composer autocomplete
  models?: { effort?: boolean; switchRunning?: boolean },
  uploads?: { images?: boolean; files?: boolean },
  artifacts?: boolean,
  usage?: boolean,
  context?: { categories?: boolean },   // context-window fill ring (AD-118)
  activity?: { toolErrors?: boolean; background?: boolean },
  diagnose?: boolean,                   // doctor / FB-64 drift checks
}
```

The status ask (watchdog, meadow) is not a capability of its own: it is `message` on a live session (AD-20 fixed texts).

### Operations (core → plugin)

| Op | Args → value | Gate | Timeout |
|---|---|---|---|
| `welcome` (note) | `{api, coreVersion, locale, projects[], options, storage{}}` | always | — |
| `prepare` | `{}` → `{}`; errors `lock_held`, `prepare_failed` | first-party only (AD-102) | 10 s |
| `projects.set` (note) | `{projects:[{projectId, root, ignoredFolders[], active}]}` | always; on every change | — |
| `reconcile` | `{trigger: start\|wake, budgetMs}` → `{poll: ok\|failed\|skipped}` | always | budget |
| `start` / `stop` | `{}` / `{graceMs}` | always | 10 s / grace |
| `session.message` | `{sessionId, text, attachments[], origin: user\|watchdog\|meadow, hubMessageId}` → `{delivery: string, messageId}` | `message` + session `steer.message` | `hostCommandTimeoutMs` |
| `session.interrupt` | `{sessionId}` → `{delivery}` | `interrupt` | same |
| `session.stop` | `{sessionId, interrupt}` → `{}` | `stop` | same |
| `session.launch` | `{projectRoot, prompt, attachments[], title?, model?, effort?, options{}}` → `{sessionId}` | `launch` + project `available` | `launchTimeoutMs` (plugin option, default 20 s) |
| `session.continue` | `{sessionId, text, attachments[], model?, effort?, options{}, takeOver?}` → `{sessionId}` | `continue` (+`takeOver`) | same |
| `session.setModel` | `{sessionId, model?, effort?}` → `{model?, effort?}` (applied values) | `models.switchRunning` + session `steer.model/effort` | 5 s |
| `session.forget` (note) | `{sessionId}` — the user removed it | always | — |
| `attention.answer` | `{key, decision?, message?, answers?, updatedInput?}` → `{}` | `attention` | 10 s |
| `conversation.page` | `{sessionId, agentId?, before?, after?, limit}` → `ConversationPage` | `conversation` | 10 s |
| `conversation.outline` | `{sessionId, q?}` → `ConversationOutline` | `conversation.outline` | 10 s |
| `conversation.watch` (note) | `{sessionId, on}` | `conversation.live` | — |
| `history.list` | `{projectRoot, cursor?, limit}` → `{items[], nextCursor}` | `history` | 10 s |
| `commands.list` | `{sessionId}` or `{projectRoot}` → `SessionCommands` | `commands` | 6 s |
| `models.list` | `{projectRoot}` → `ProjectModels` (FB-68 shape) | `models` | 6 s |
| `launch.describe` | `{projectRoot}` → `{available, reasonCode?, options: OptionDescriptor[]}` | `launch` | 3 s |
| `usage.refresh` | `{}` → `UsageSnapshot \| null` | `usage` | 15 s |
| `session.contextDetail` | `{sessionId}` → `{categories[]} \| null` | `context.categories` | 5 s |
| `diagnose` | `{}` → `{checks:[{id, status: ok\|warn\|fail, textCode, fixCode?}]}` | `diagnose` | 30 s |

### Events (plugin → core)

| Event | Data | Content-bearing |
|---|---|---|
| `session.upsert` | `{sessionId, cwd?, state?, waitingFor?, activity?{kind, tool}, title?, pid?, live?, origin?, holder?, steer?, model?, effort?, effortSource?, backgroundTasks?, toolErrorAt?, context?, endReason?, warning?, startedAt?}` — absent field = unchanged, `null` = cleared; first upsert needs `cwd` and `state` | no |
| `session.ended` | `{sessionId, state: asleep\|ended, endReason?}` | no |
| `turn.started` / `turn.ended` | `{sessionId, at, promptHash?}` (SHA-256, matched by the core against `hub_messages` for OKR origin) | no |
| `subagent.upsert` | `{sessionId, agentId, agentType?, shape?, parentToolUseId?, state: running\|finished, endReason?, openTool?}` | no |
| `subagent.sign` | `{sessionId, agentId, kind: event\|output\|cpu, at, toolBusy?}` | no |
| `attention.open` | `{key, sessionId, agentId?, kind: permission\|question, toolName, toolUseId?, answerable, answerAtCode?, detail{inputText, suggestions[], questions[]}}` | **yes** (AD-18 exception: kept while open) |
| `attention.update` | `{key, answerable?, answerAtCode?}` | no |
| `attention.resolved` | `{key, by: elsewhere\|gone, decision?}` | no |
| `conversation.changed` | `{sessionId, agentId?, reset?}` | no (nudge only) |
| `artifact.shared` | `{sessionId, path, title, note?}` | no (path checked by the core, AD-14) |
| `usage.updated` | `UsageSnapshot` | no (AD-113 rules) |
| `notice` | `{code, tone: info\|warn\|error, active, args?}` | no |
| `capabilities.changed` | `{capabilities}` | no |
| `storage.put` / `storage.delete` | `{key, value?}` (JSON ≤ 16 KiB) | no — metadata only (AD-105) |
| `load.sample` | `{cpuMs}` — CPU of children the plugin ran (e.g. `claude agents --json`) for the hub load budget | no |

Content-bearing results (`conversation.page`, `conversation.outline`, `commands.list`) and `attention.open` never enter the event ring buffer, the store (except AD-18's open-request exception), logs or census.

### Lifecycle and boot order (AD-102)

| Phase | First-party (`inline`, e.g. Claude) | Any other plugin (`worker`) |
|---|---|---|
| load | `import()` of the connected specifier (data from `providers`, not a static import) | `new Worker` with the module path |
| hello / welcome | before the store-dependent steps; manifest validated; `api` negotiated | same, after the API is up (never delays the core, as v1) |
| prepare | right after store + bus: acquires exclusive resources. A first-party plugin with `agentHub.required: true` (Claude): `lock_held` → core exits `anotherCore` (Claude's hook port is the single-instance lock part 2, AD-1); other failure → `fatal`. A plugin that is not connected is simply not loaded | not run |
| events | accepted from `prepare` on (hooks apply before reconcile, as today) | from `hello` on |
| reconcile(start) | inside the core's reconcile, before the API binds, sharing the 5 s budget (AD-17) | its first reports, after `start` |
| start | after API bind (schedulers) | 10 s budget (v1 rule) |
| health | `notice` events; no heartbeat for inline | worker ping every 30 s, 5 s answer, 3 misses → restart |
| stop | `stop {graceMs: 2000}`: Claude releases held hooks before its ingress closes (AD-52), closes host links without signals (AD-39) | `stop`, then `terminate()` after 1 s (v1) |
| crash | an exception escaping an inline handler becomes an op error; an uncaught one crashes the core (launchd restarts, as today) | restart with backoff 1 s, 5 s, 30 s; > 3 crashes in 10 min → off `crash_loop`; sessions asleep meanwhile |
| switch-off for good | — | `bad_hello`, `id_taken`, `api_unsupported`, `flood`, `crash_loop`, `start_timeout` (one `provider_off {index, provider, reason}` line, v1) |

### Isolation (AD-101)

| Need of the Claude plugin | Inline | Worker thread | Child process |
|---|---|---|---|
| Hook port as single-instance lock before reconcile | trivial | possible (workers bind ports) but boot must await a cross-thread `prepare` | possible, slower start |
| Held `PermissionRequest` HTTP connections (E03 AD-52) | as today | fine (sockets live in the worker) | fine |
| Session host sockets, `ps` CPU sampling, SDK calls | as today | fine | fine |
| Hook → state latency (OKR-4 good ≤ 2 s) | 0 hop | one `postMessage` (sub-ms) | JSON over pipe (~ms) |
| Store access (attention CAS, hosts rows) | direct today | needs async storage | needs async storage |
| Crash/loop containment | none (as today) | `terminate()` (FB-15 evidence, Node 26.13) | full |
| Behaviour change risk in this epic | none | boot-order rewrite + async store | high |

**Decision:** one protocol, two transports built now. Connecting is the same act for every plugin (an entry in `providers`, AD-117); the transport follows from what was connected, never from a setting. `inline` (same thread, a message channel object) is used only for a **first-party** plugin: a package whose realpath lies inside the hub's own installation (`<hub>/packages/`) and whose `package.json` has `"agentHub": {"firstParty": true}`; every other plugin runs in a `worker`. Claude is first-party and runs `inline` in this epic. To keep inline honest, under `NODE_ENV=test` and `AGENT_HUB_E2E=1` the inline transport JSON round-trips every message (a leaked object or function fails the suite), and the boundary test forbids imports both ways (AD-115). Moving Claude to `worker` later is a change of its package flag plus a measurement (deferred). A `process` (stdio JSON-lines) transport for non-JS plugins is deferred; the envelope already permits it.

### Data boundaries (AD-104)

- A plugin receives only its own session ids; the core rejects (drops and counts as invalid) any event naming a session another provider owns.
- Ids: the core prefixes `<id>:` (AD-3 amendment of FB-15). The first-party Claude plugin keeps unprefixed ids (`agentHub.unprefixedIds: true` in its package.json), honoured only for first-party packages and for at most one connected plugin, so stored Claude ids and history never migrate. The id `claude` stays reserved for that package.
- Projects: plugins get roots, ignored folders and active flags (`projects.set`); the core still drops sessions whose `cwd` is under no registered root (AD-4 membership rule, now applied in the core to `session.upsert`).
- No op takes two session ids (AD-20). The status-ask texts are fixed by the core and passed as `text` with `origin: watchdog|meadow`.

### Privacy (AD-105)

- Core logs: provider id, op/event name, result code, duration, index. Never args, values or event data. Plugin stdout/stderr is discarded (v1).
- Plugin storage: one table `provider_state(provider, key, value_json, updated_at)`, ≤ 1 MiB and 10 000 keys per plugin, loaded into `welcome.storage`, written by `storage.put/delete` events (write-behind, so plugin code stays synchronous). Metadata only (AD-18); the docs and the reference plugin say so; content found by review is a defect.
- Account data (usage panel): plan and auth method only; e-mail and organisation never leave the plugin (Claude plugin drops `AccountInfo.email`/`organization`).

### Versioning (AD-103)

- Contract subpaths: `@agent-hub/contract/provider` stays v1 (frozen); new `@agent-hub/contract/provider/v2` holds the envelope, manifest, ops and events as zod schemas plus types. `PROVIDER_API = {min: 1, max: 2}` exported.
- Negotiation: `hello.manifest.api` absent → v1; the core wraps it in a v1 adapter (`session` → `session.upsert` with `steer` = `WATCH_ONLY`, `ended` → `session.ended`; capabilities = `{sessions: true}`). `api` above `max` → off `api_unsupported`. Inside v2 only additive changes (new ops, events, optional fields, capability keys); an op the plugin does not know returns `unknown_op`, which the core treats as "capability absent".
- FB-64 room: `manifest.version`, `manifest.agent.supported`, the `diagnose` op and the admin-socket read `providers` (id, name, version, api, agent, state, last switch-off code; shown by `agent-hub status`/`doctor`) are what an update skill or an update check needs; distribution and auto-update stay FB-64.

### Errors, timeouts, limits (AD-106)

| Plugin result code | API rejection |
|---|---|
| `bad_request` | 400 `bad_request` |
| `not_found`, `session_not_found` | 404 `session_not_found` |
| `not_live` | 409 `session_not_live` |
| `busy` | 409 `channel_busy` (`details.reason` passed) |
| `not_working` | 409 `session_not_working` |
| `live` | 409 `session_live` |
| `limit` | 409 `host_limit_reached` |
| `unsupported`, `unknown_op` | 422 `unsupported` (`details.reason`) |
| `launch_failed` | 502 `launch_failed` (`details.stage`) |
| timeout, worker gone, any other code | 502 `channel_failed` (`details.provider`, `details.code`) |

Today's API codes are kept, so the web needs no new error handling. Flood: 1000 events / 10 s per worker plugin (v1), off `flood`; first-party plugins exempt but counted in `doctor`. Sizes: one event ≤ 256 KiB, one result ≤ 8 MiB; conversation items keep `CONVERSATION_LIMITS`; strings in usage and texts ≤ 160 chars. Invalid events are dropped and logged once per plugin and event name (`provider_event_invalid`).

## Usage limits: generic widget kinds

### Contract (AD-113)

```ts
UsageSnapshot = {
  indicator: { valuePct: number /* 0..100, share LEFT */, label?: string /* ≤ 12 chars, e.g. "91%" */,
               tone: "ok" | "warn" | "critical" },
  panel: {
    title: string,                                   // e.g. "Обліковий запис і використання"
    sections: { title?: string,
                rows: ( { kind: "text", label: string, value: string }
                      | { kind: "bar",  label: string, usedPct: number, valueText?: string,
                          resetsAt?: Time, tone?: "ok"|"warn"|"critical" }
                      | { kind: "note", text: string } )[] }[],   // ≤ 6 sections, ≤ 12 rows each
  },
  fetchedAt: Time,
  refreshable: boolean,
  nextRefreshAt?: Time,
}
```

All strings arrive already localised by the plugin (the snapshot is built for `welcome.locale`).

- **Core:** keeps the last snapshot per plugin in memory (and in plugin storage for a cold start); `GET /api/v1/providers/:id/usage` (404 when none; the chat asks for its session's `provider`), event `provider.usage` (sequenced, no content), command `providers.refreshUsage {provider}` → op `usage.refresh`, at most once per 30 s per plugin (later calls get the cached value).
- **Web:** the indicator lives in the **chat** (user, 2026-12-15): a chat belongs to one session of one provider, so it shows that provider's limits; with two or more providers a global indicator would have no context. It sits in the composer action row after the model chip and the context ring (AD-118), on the desktop chat and the `/m/` phone chat: battery glyph filled to `valuePct`, `label`, tone colour, tooltip = plugin name. Under 360 px the label is dropped and the glyph stays (FB-78 width). Click opens a popover: `title`, sections in order, `text` rows as label/value, `bar` rows as a bar with `valueText` and "скидається через 3 год · 07:00" computed by the web from `resetsAt`, `note` rows muted, foot "оновлено 2 хв тому" from `fetchedAt` and a refresh icon when `refreshable`. No snapshot for the session's provider → no indicator, no popover, no setting. No global indicator and no separate status page in this epic (a combined Метрики/Налаштування/Статус page would need its own UX pass; a possible later item, not a story here).

### Claude plugin source

| Source | Cost | Data | Use |
|---|---|---|---|
| `Query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({skipBehaviors: true})` in the FB-24 no-turn listing run (`sdk.d.ts` ~3427) | a control request, no model turn (spike P8.0 must confirm no tokens and ~0.2 s) | `subscription_type`, `rate_limits.five_hour/seven_day/seven_day_opus/seven_day_sonnet/model_scoped[]` with `utilization` (0–100) and `resets_at` | primary: on `usage.refresh` and every 5 min while any hub client is connected |
| `Query.accountInfo()` in the same run | none | `subscriptionType`, `tokenSource`/`apiKeySource`, `apiProvider` (`email`, `organization` dropped at once) | the "account" section |
| `rate_limit_event` in hub-hosted sessions' SDK stream (host protocol additive frame `rate_limit`, host 0.4.0) | free | one window per event (`rateLimitType`, `utilization`, `resetsAt`, `status`) | updates between refreshes |
| `claude -p … --model haiku` probe (`overnight.py probe_usage`) | spends a model turn from the user's limit | `rate_limit_event` | **rejected** for the hub |

`overnight.py` reads no credential itself (the CLI authenticates from its own keychain entry) and stores only utilisation and reset times; it logs failures by exception text, which never carries the account. The hub's plugin follows the same rule: nothing from `AccountInfo` is logged; the snapshot holds plan, auth method, percentages and times. If the experimental call fails or `rate_limits_available` is false, the plugin emits no snapshot (or only the account section with `indicator` absent → the web shows nothing): rule "nothing → hidden". The indicator value = share left of the tightest window (min over five-hour, seven-day and per-model windows).

## Context-window fill (AD-118)

Added by the user on 2026-12-15: a small ring with a percent in the chat, like the PhpStorm Claude plugin's "◌ 8%" beside the mode in the composer. Optional capability `context` under the same rule (no data → hidden).

### Contract

- `Session.context?` (additive, memory only, never stored): `{usedTokens, limitTokens, pct, approximate: boolean, at: Time}`. The plugin sends it in `session.upsert.context`, at most once per 10 s per session (the core drops faster updates); `null` clears it.
- Op `session.contextDetail {sessionId}` → `{categories: [{id, label, tokens, kind: used|free|buffer}]} | null`, timeout 5 s, gated by `capabilities.context.categories`. Category labels come localised from the plugin; no file paths, memory-file names or MCP tool names cross the boundary (only the category rows).
- Route `GET /api/v1/sessions/:id/context` → the detail (422 `unsupported` when the plugin has none).

### Web

A 14 px ring (stroke filled to `pct`, tone: < 70 % normal, 70–89 % warn, ≥ 90 % critical) and the percent, in the composer action row right after the model chip, on desktop and `/m/`. `approximate` → "≈8%". Tooltip: "42 100 з 200 000 токенів" (+ "оцінка з журналу" when approximate). Click: a popover with the category bars when `capabilities.context.categories` and the detail answers; otherwise no click target. No `session.context` → no ring.

### Claude source

| Session | Source | Window | `approximate` |
|---|---|---|---|
| Hub-hosted (session host) | `Query.getContextUsage()` (control request, `SDKControlGetContextUsageResponse`: `totalTokens`, `maxTokens`, `percentage`, `categories[]` with `kind`) called by the host after each `result` and after a model switch; new host frame `context` (host 0.4.0, additive, version-gated like FB-72's settings frames) | `maxTokens` from the same answer (the autocompact window Claude Code itself uses) | false |
| PhpStorm-held, terminal, background | the transcript's last main-agent assistant message `usage` (`input_tokens + cache_creation_input_tokens + cache_read_input_tokens + output_tokens`), read in the existing tail read that already finds the model (FB-72 `readLatestModel`) | `contextWindow` per canonical model, learned from `result.modelUsage[model].contextWindow` of any hosted session and kept in plugin storage (metadata); unknown model → no `context` (hidden) | true |

The `/context` command's `context_usage` twin (`sdk.d.ts` ~4069) is not used: it needs a turn. Spike P11.0 confirms that `getContextUsage()` costs no model turn and how long it takes while the agent is idle.

## Launch: agent choice, options, models and effort

### Agent choice (AD-111)

- `Snapshot.providers: ProviderInfo[]` (new, additive): `{id, name, version, state: starting|on|restarting|off, capabilities, texts, notices[]}` — only what the web needs to decide and label; no settings page reads it. A provider is available exactly when its plugin is connected (AD-117); the hub has no on/off or per-agent settings UI.
- Launch candidates for a project = providers with `state: on`, `capabilities.launch`, and `launch.describe(root).available`. The web asks `GET /api/v1/projects/:id/launch` → `{providers: [{provider, available, reasonCode?, markersMatch, options[]}]}` (the core fans out `launch.describe`, 3 s each, unavailable on timeout).
- Zero candidates → the launch control ("＋", "Запустити") is hidden for that project. One → no choice shown; the form is that plugin's. Several → a segmented "Агент" choice first in the form (default: the last used in this project on this device; else the first candidate whose `markersMatch`; else the order in `providers`), then that plugin's fields. Markers only rank; they never hide a candidate.
- **Project markers.** The core matches each plugin's `projectMarkers` against the project root: `lstat` of root-relative names (a one-level glob lists the root directory only), existence only, no file is opened or read, nothing recursive. Result `markersMatch: boolean` per (project, provider), memory only, cached and refreshed on `projects.set`, on plugin connect, and when the launch route is asked and the entry is older than 10 min. Names and contents are never logged or stored. This is the hub's own check of a registered project's root (like its realpath), not an agent reading tracked files.
- `sessions.launch` gains `provider?: string` (absent = the only candidate; ambiguous → 400 `bad_request` with `details.reason: provider_required`) and `options?: Record<string, string>`.

### Launch options as descriptors

```ts
OptionDescriptor = { id: string, kind: "choice", labelCode: string, helpCode?: string,
                     choices: {value: string, labelCode: string, helpCode?: string}[],
                     default: string | null }   // null = "as the agent's own settings"
```

Claude declares `permissions` (`default/acceptEdits/plan/auto/bypassPermissions`, with `bypassPermissions` only when its option `allowBypassLaunch` is true), with today's Ukrainian texts in its catalogue. The web renders choice descriptors with the FB-73 field style. `SessionsLaunch.permissionMode` and `SessionsContinue.permissionMode` stay as aliases of `options.permissions` for older clients. Only `choice` exists now; new kinds are additive.

### Models and effort (AD-112)

- `GET /api/v1/projects/:projectId/models?provider=<id>` keeps the `ProjectModels` shape (FB-68); the core calls `models.list`. Absent `provider` = the single launch candidate. A provider without `capabilities.models` → 422 `unsupported`; the web then shows **no** model and effort picker (replacing FB-68's free-text fallback: rule "nothing → hidden"; a plugin that wants free text declares a one-entry list or nothing).
- `ProjectModelsService`, the derive rules and the 11-min cache move into the Claude plugin unchanged.
- `sessions.setModel` → op `session.setModel`; the plugin reports the applied values through `session.upsert.model/effort`, and the session's `steer.model/effort/settingsReason` as today.
- Generic in the core (hub data, not agent logic): `session_settings` (the chosen effort, passed as `effort` to every `session.continue`), `session_setting_events` (hub switches with `deviceId`), the merge of hub records into conversation pages by time, and the 10 s relabel of a plugin `setting_change` item to `source: hub`. The Claude plugin's reader emits `setting_change` items from `/model` local-command rows as today.
- The FB-68/FB-72 picker, chip and change pills stay web display code fed by these values; chip hidden when `steer.model` and `steer.effort` are both absent and `session.model` is null.

## Generic core vs Claude plugin

### Split table (AD-107…AD-110)

| Concern | Core (generic) | Claude plugin |
|---|---|---|
| Sessions | `Roster` store, window, removal, sweep (`domain/sleep-sweep.ts`), wire form, membership, ignored folders, hub title, unseen marker, events, persistence | `ClaudeSessions` rules: hooks, `agents --json` poll, probe, Swttch registry, host frames, second writer, precedence (AD-4) |
| Activity (AD-16) | state rows (`asleep→sleeping`, `waiting→calling_user`, `idle`/`waiting_background`, `working` with no kind → `thinking`) and `since` | tool → kind table (`WRITING`, `SEARCHING`), `toolErrorAt`, background tasks (FB-54, FB-80) |
| Attention | request store (`attention_requests`), ids, CAS `open→answering→answered_in_hub\|answered_elsewhere\|gone`, first-answer-wins, `already_resolved`, events, snapshot, push (AD-19), inactive projects, metrics (`attention.wait`, `answer.*`), reconcile settle, list/get routes | producers: held hook + `PreToolUse` matching, host `canUseTool` frames, Swttch `answer_tool` fallback, answered-elsewhere signals (`PostToolUse`, `Stop`, poll), channel classification and `answerAt` (`phpstorm/terminal/background/host` codes with texts), delivery of the decision |
| Watchdog | subagent store, silence clock (monotonic, paused while waiting for the user), states `running→silent→status_asked→flagged_stuck`, `longRunning`, thresholds, ask decision and daily cap, fixed ask text, false-alarm mark, `watchdog_events`, metrics | signs of life: `SubagentStart/Stop` → `subagent.upsert`; hooks with `agent_id` and trace growth → `subagent.sign{event\|output}`; tool CPU by `ps` → `subagent.sign{cpu, toolBusy}`; `meta.json` linking/ending |
| Conversation | `ConversationHub` (subscriptions, 4 per socket, `reset`, catch-up via `conversation.page{after}` on each `conversation.changed`), hub-message origin by `hub_messages` hash, attachment enrichment from the upload store (`expired`, `preview`), setting-record merge | reading through the SDK, JSONL fallback, stitching (FB-52), item mapping, injected-text filter, transcript watching, outline |
| Steering | `ProviderGateway`: route by `session.provider`, idempotent commands, metrics, `hub_messages` hashes, upload binding | AD-9 routing table (host socket / Swttch route / terminal), launcher, session hosts, take-over (FB-7) |
| History | merge per project across plugins, paging | `listSessions` per start dir, titles |
| Artifacts (AD-14) | index, path confinement to the project root, file serving | `share_artifact` MCP server (`packages/mcp-share`) and its `PostToolUse` → `artifact.shared` |
| Uploads (FB-62) | store, limits, expiry, routes | delivery (`additionalDirectories`, image blocks, `<hub-attachments>` block) |
| Health | `ProviderInfo.notices` → toasts; v1 `Health` fields kept, filled by Claude | `agentsPoll`, `swttch`, `lastHookAt` notices (`poll_failing`, `no_hooks`) with texts |
| Reconcile (AD-17) | bus hold, `reconcile` op per plugin in parallel within the budget, attention settle, waits, `resync` | registry rescan, poll, probe, hosts, subagents |
| Install, doctor | CLI shell, launchd, admin socket | hook block, MCP registration, fixtures, drift checks (`setup` module, P10) |

Attention and watchdog were kept whole in FB-15 "until a second provider needs approvals"; the reference plugin is that second provider, so the split happens in P3. The cut follows the existing seams: `AttentionDomain.hostPermission`, `.signal`, `.connectionClosed` (producers) vs `.answer`, `.list`, `.get`, `.reconcile` (generic); `WatchdogDomain.observe` (signs) vs clock/ask/flag.

### Web: capability-driven hiding (AD-100)

One helper `can(session | provider, path)` in `packages/web/src/providers/capabilities.ts`; every element below checks it, and no element checks `provider === "claude"`.

| Element | Shown when |
|---|---|
| Launch "＋"/"Запустити", launch page | ≥ 1 launch candidate for the project |
| Agent choice | ≥ 2 candidates |
| Model/effort picker (launch, chat chip) | `capabilities.models` and the list is non-empty / `steer.model\|effort` or `session.model` |
| Permissions and other option fields | descriptor present |
| Composer, send | `steer.message` or `steer.continue` (as today) |
| Interrupt / stop | `steer.interrupt` / `steer.stop` |
| Paperclip, drop, paste | `capabilities.uploads` (images/files narrows the accept list) and the composer is shown |
| Autocomplete | `capabilities.commands` |
| Conversation tab, outline/search | `capabilities.conversation` / `.outline` |
| Attention cards, badge | requests exist (core only opens them for `attention` plugins) |
| Subagents line, watchdog | `capabilities.subagents` |
| "Продовжити в хабі" | `steer.takeOver` (as today) |
| History entry in the project menu | `capabilities.history` of any plugin with sessions in the project |
| Rename restore ("Повернути назву …") | the session has a plugin title; label from texts `rename.restore` |
| Usage indicator (chat composer row, desktop and `/m/`) | a usage snapshot exists for the open session's provider |
| Context ring (chat composer row, desktop and `/m/`) | `session.context` present; click target only with `capabilities.context.categories` |
| Meadow status prompt | `steer.message` (as today) |
| Health toasts | active `notice` |

Reason codes (`steer.reason`, `settingsReason`, `answerAt`, notices) are looked up in the session's provider `texts` (`uk`, then `en`), then in the web's generic table, then shown as the code. Claude's Ukrainian strings move from `uk.ts` into the Claude plugin's catalogue verbatim.

### Contract changes (all additive in API v1, AD-11)

`Snapshot.providers`, `ProviderInfo`, `UsageSnapshot`; events `provider.updated`, `provider.usage`; routes `GET /api/v1/providers/:id/usage`, `GET /api/v1/sessions/:id/context`, `GET /api/v1/projects/:id/launch` (with `markersMatch`), `?provider=` on `/models` and `/commands`; command `providers.refreshUsage`; `SessionsLaunch.provider`, `.options`; `SessionsContinue.options`; `Session.context?` (AD-118); `Session.provider` always set by new cores (schema stays optional); `SessionHistoryItem.provider?`. `npm run contract:check` must pass additive-only. Provider v2 lives in its own subpath and is not part of `v1Schemas`. Migrations: `0024-fb49-provider-state.sql` (`provider_state`; copies `hosts` rows into it under `claude`), `0025` drops `hosts` one release later (P6 leaves it unused but present).

## Migration plan for Claude

Each step merges on its own with `npm test`, `e2e:changed` and no user-visible change.

| Step | Change | Proof of no behaviour change |
|---|---|---|
| 1 (P1) | Contract v2 subpath + API v1 additions; nothing uses them | `contract:check` additive |
| 2 (P2) | Provider runtime beside the old wiring; v1 plugins move onto it through the v1 adapter | existing plugin unit tests and `docs/providers.md` behaviour |
| 3 (P3a/b) | Attention and watchdog split; Claude halves call the generic halves through in-process interfaces shaped like the v2 events | E03/E04 unit suites unchanged; `attention`, `held-hook`, `question`, `restart-attention`, `watchdog`, `subagents` e2e |
| 4 (P4) | `packages/provider-claude` created; `providers/claude/**` moved; Claude connected through `providers` (legacy lift, AD-117) as a first-party `inline` plugin with `required` and `unprefixedIds`; boot phases, reconcile op, sessions and activity through `session.upsert`; notices; storage; `main.ts` generic | full `npm run e2e` + vitest e2e (boot order test, recovery, roster, hooks) |
| 5 (P5) | Read-side ops: conversation, outline, history, commands, models, artifacts, attachments; API routes through the gateway | conversation, history, commands-listing, share, uploads e2e |
| 6 (P6) | Control ops: launch/continue/message/interrupt/stop/takeOver/setModel/attention answer/status ask; core drops the SDK dependency; boundary test extended | launch, continue, continue-in-hub, swttch, swttch-holder, tty-hold, outlive e2e; full gate |

**Boundary test (AD-115)**, extending `packages/core/src/domain/boundary.test.ts` into `packages/core/src/boundary.test.ts`:
1. No file under `packages/core/src` imports `@agent-hub/provider-*`, `@anthropic-ai/*` or `@agent-hub/contract/host`.
2. No file under `packages/core/src` (comments stripped) contains `/claude|swttch|phpstorm|anthropic/i`, except `config-defaults.ts` (the default `providers` entry `@agent-hub/provider-claude` and the reserved id) and test files.
3. `packages/core/package.json` has no `@anthropic-ai/*` dependency.
4. No file under `packages/provider-claude/src` imports from `packages/core/src` (it sees only `@agent-hub/contract*`).
5. In `packages/web/src`, no `"claude"` literal and no `provider ===` comparison outside `providers/`.

## Reference plugin and docs

- `examples/provider-reference/` (a workspace package, TypeScript run by Node's type stripping, imports only `import type` from `@agent-hub/contract/provider/v2` plus a tiny runtime helper `defineProvider()` from the same subpath):
  - `plugin.ts` — every capability implemented against a **fake agent**; commented section per capability ("delete this block if your agent has no X").
  - `fake-agent.ts` — a child process that plays an LLM agent: sessions with turns, tool calls (write/search/run kinds), a tool error, permission requests and questions, subagents that work or go silent, commands, models with effort, a usage window, an artifact share; driven by a scripted control socket (used by e2e) or a timer demo mode.
  - `README.md` is not added; the guide is `docs/providers.md`.
- `docs/providers.md` rewritten as a template-driven guide: (1) the rule "plugin = data and logic; nothing → hidden"; (2) copy the reference plugin, rename, delete what your agent lacks; (3) manifest, capability table with the UI element each one shows; (4) ops/events reference with timeouts and error codes; (5) ids, projects, privacy and storage rules; (6) config (`providers`, `providerOptions`); (7) lifecycle, restart and switch-off reasons; (8) testing your plugin with the reference e2e harness; (9) a prompt block "Write a plugin for agent X with AI" that names the files to read. `packages/core/src/providers/skeleton.ts` is removed (its role moves to the reference plugin).

## End-to-end with a test plugin

- One vitest e2e file `e2e/src/providers.e2e.test.ts` runs a dev core (harness `support/dev-core.ts`) with `providers: [examples/provider-reference/plugin.ts]` only (Claude simply not connected); **no real `claude`**, so it may run in parallel with anything and never counts against the one-real-`claude`-at-a-time rule.
- Steps (each asserts API results and event-stream frames): single plugin → `providers` length 1, launch needs no `provider`; launch with options/model/effort → `session.added`; activity kinds `thinking/writing/searching/running/calling_user/idle`; tool error → `toolErrorAt`; conversation page, outline, live subscribe with `conversation.changed`; upload attachment delivered and enriched; artifact shared and confined; commands list; models list; `setModel` → `steer` and `setting_change`; permission request answered in the hub (CAS, `already_resolved` on the second answer); question answered; answered elsewhere; subagent start, silence, ask (fixed text reaches the fake agent), flag, false alarm; interrupt, stop, continue from history; usage snapshot, refresh throttle; notice → `provider.updated`; plugin crash → restart → crash loop → off (sessions asleep); flood → off; a v1 plugin beside it stays watch-only; a second plugin instance → two launch candidates and `provider_required`.
- A second case connects Claude too but launches nothing real: checks `providers` lists both, `GET /projects/:id/launch` returns both, and `markersMatch` follows marker files created in a temp project root.
- The reference plugin also reports `session.context` (with categories) so the ring path is covered.
- `e2e/src/select-map.ts`: new rule (before the core catch-all) for `packages/core/src/(providers/runtime|gateway|domain/(attention|watchdog))`, `packages/contract/src/provider/`, `examples/provider-reference/` → file `providers`; the `CLAUDE` path constant moves to `packages/provider-claude/src/` and keeps today's Claude rules; `E2E_FILES` gains `providers`. Web hiding is covered by web unit tests with fixture `ProviderInfo` (no browser in e2e, E05 AD-98).

## Invariants and decisions

### AD-99 — Provider API v2 is one JSON message protocol
- **Rule:** Every plugin, first-party or not, talks to the core only through the v2 envelope (op/result, note, event), JSON-serialisable, defined in `@agent-hub/contract/provider/v2`.
- **Prevents:** a privileged back door for Claude that a third-party plugin cannot use.

### AD-100 — The plugin is the source; nothing supplied means hidden
- **Rule:** Capabilities at plugin, project and session level; the core forwards; the web shows an element only when its capability or data is present (table above). No `provider === "claude"` anywhere in the web.

### AD-101 — Transports: inline for first-party packages, worker for every other plugin
- **Rule:** Connecting is the same for all plugins; inline only for a connected first-party package (inside the hub's installation, `agentHub.firstParty`); JSON round-trip of every inline message under test; worker mandatory otherwise; child-process transport deferred.

### AD-102 — Lifecycle phases fit the boot order
- **Rule:** load → hello/welcome → prepare (first-party; a `required` plugin's `lock_held` exits the core as `anotherCore`) → events → reconcile(start) inside the core's budget → API bind → start → stop. Workers start after the API, restart with backoff, off after a crash loop.

### AD-103 — Version negotiation and v1 compatibility
- **Rule:** `manifest.api` decides; v1 plugins run through an adapter as watch-only; v2 is additive-only; `PROVIDER_API {min, max}`; `manifest.version`, `agent.supported`, `diagnose` and the admin-socket `providers` read (CLI `status`/`doctor`) serve FB-64.

### AD-104 — A plugin sees only its own sessions; ids are prefixed except Claude's
- **Rule:** core prefixes/strips `<id>:`; one first-party plugin may keep unprefixed ids; events for foreign sessions are dropped; membership by registered roots in the core.

### AD-105 — Privacy and plugin storage
- **Rule:** core logs codes only; content-bearing results/events stay in memory; `provider_state` holds metadata only, ≤ 1 MiB per plugin; account e-mail and organisation never leave the plugin.

### AD-106 — Errors map to today's API codes; per-op timeouts; flood limits
- **Rule:** table above; unknown → 502 `channel_failed` with `details.provider`; 1000 events/10 s per worker plugin.

### AD-107 — Attention: generic request store and CAS, plugin producers and delivery
- **Rule:** the core owns request ids, state, CAS, events, push, metrics; the plugin opens, updates and resolves by its own `key` and delivers answers via `attention.answer`. AD-10's mechanisms (held hook, `PreToolUse` matching, route fallback) are Claude plugin internals.

### AD-108 — Watchdog: generic clock and ask, plugin signs of life
- **Rule:** the core runs AD-15's states, thresholds, ask and flag on `subagent.upsert` / `subagent.sign`; signs are plugin facts (hook, output growth, tool CPU busy). A plugin without `subagents` has no subagent line, no watchdog.

### AD-109 — Conversation: plugin reads, core streams and enriches
- **Rule:** pages and outline via ops; live via `conversation.changed` + `page{after}`; the core adds hub origin, attachment state and setting records; nothing is stored (AD-7, AD-18).

### AD-110 — Activity kind comes from the plugin while working
- **Rule:** the core derives non-working kinds from state; a working session's kind and tool come from `session.upsert.activity` (absent → `thinking`). Amends AD-16's single table.

### AD-111 — Agent choice and launch options
- **Rule:** launch candidates per project; 0 → hidden, 1 → implicit, ≥ 2 → choice with default last used here on this device → marker match → `providers` order; markers are matched by the core (`lstat` of root names, memory-only cache) and only rank; launch options are plugin descriptors; `permissionMode` remains an alias.

### AD-112 — Models and effort are plugin operations; hub switch records stay generic
- **Rule:** `models.list`, `session.setModel`, upsert fields; `session_settings`/`session_setting_events` and the merge stay in the core; no list → no picker (FB-68 free-text fallback retired).

### AD-113 — Usage limits: one generic indicator + panel, in the chat
- **Rule:** `UsageSnapshot` schema above; shown in the chat of a session whose provider has a snapshot, never globally; refresh ≤ 1/30 s; Claude reads the SDK usage control request in its no-turn run, never spends a model turn.

### AD-114 — Plugin text catalogue
- **Rule:** all agent-specific display strings (reasons, notices, options, labels, restore title) come from `manifest.texts` (`en` required, `uk` optional); the web keeps generic strings only.

### AD-115 — The core holds no Claude code (tested)
- **Rule:** the five boundary checks above, in `npm test`.

### AD-116 — One reference plugin is also the e2e test plugin
- **Rule:** `examples/provider-reference` implements every capability against a fake agent; `providers.e2e.test.ts` drives it; docs are written from it.

### AD-117 — Connecting is the only switch
- **Rule:** a provider is on exactly when its plugin is connected, i.e. listed in `config.json` `providers` (a package specifier such as `@agent-hub/provider-claude`, or an absolute module path). There is no enable/disable flag, no Settings page and no per-agent setting in the hub; whatever an agent needs is configured inside its plugin (`providerOptions.<id>`, passed opaque, validated by the plugin).
- **Compatibility:** with no `config.json`, `providers` defaults to `["@agent-hub/provider-claude"]`. A config without `configVersion: 2` (every config today) is read as legacy: Claude is put first in the effective list, its old top-level keys (`hookPort`, `claudeBin`, `poll*`, `swttch`, `maxHosts`, `launchTimeoutMs`, `hostCommandTimeoutMs`, `allowBypassLaunch`, `sessionHostEntry`, `hostIdleStopMin`, `devMcpServers`, `pluginAnswerFallback`, `attentionMatchWaitMs`, `attentionMaxHeld`, `reconcilePollTimeoutMs`, `hookGraceMs`, `endTombstoneMs`, named by the plugin's `legacyConfigKeys`) are lifted into `providerOptions.claude`, and `agent-hub install` rewrites the file once to the explicit form (`configVersion: 2`, Claude listed, keys moved). Nothing changes for the user today; after that, removing the entry disconnects Claude like any plugin.
- **Privileges** (inline transport, `required` lock, unprefixed ids, the reserved id `claude`) come from the connected package being first-party (AD-101), never from config.

### AD-118 — Context-window fill is an optional session field
- **Rule:** `capabilities.context`; `session.upsert.context {usedTokens, limitTokens, pct, approximate, at}` at most every 10 s, memory only; categories on demand via `session.contextDetail` (category rows only, no paths or tool names). Claude: `getContextUsage()` through the session host for hub-hosted sessions; transcript `usage` against a learned per-model `contextWindow` (marked approximate) otherwise; unknown window → hidden.

## Spine impact

| AD | Amendment |
|---|---|
| AD-1 | The single-instance lock = lock file (core) + a `required` first-party plugin's `prepare` (Claude: hook port) |
| AD-2, AD-5, AD-6, AD-7, AD-8 | Unchanged in substance; they now bind the Claude plugin, not the core |
| AD-3 | Unprefixed ids are a first-party privilege (AD-104) |
| AD-4 | The precedence table is Claude plugin logic; the core keeps only membership |
| AD-9 | Routing by holder is plugin logic; the core routes by provider (gateway) |
| AD-10 | Split per AD-107 |
| AD-11 | Additive v1 changes listed above |
| AD-14 | Index and confinement in the core; the share tool is Claude's (`artifact.shared`) |
| AD-15 | Split per AD-108 |
| AD-16 | Per AD-110 |
| AD-17 | Reconcile orchestrates per-plugin `reconcile` ops |
| AD-18 | `provider_state` added, metadata only |
| AD-23 | Plugins are JS/TS modules on the core's Node; other runtimes wait for the stdio transport |

## Story breakdown

Implementers Sonnet, one Opus review per story; ≤ 100 changed lines → `oneshot`. Sizes are changed lines incl. tests (moves counted once).

| # | Story | Size | Depends on | Parallel | Route | Risk |
|---|---|---|---|---|---|---|
| P1 | Contract: `provider/v2` subpath (envelope, manifest incl. `projectMarkers`, capabilities incl. `context`, ops, events, usage, texts, options) + API v1 additions (`Session.context`, launch `markersMatch`, usage/context routes) + `contract:check` | ~750 | — | — | build-auto | Low; later churn is additive |
| P2 | Provider runtime: inline + worker transports, first-party detection, lifecycle, negotiation, v1 adapter, timeouts, error map, flood, restart policy, storage (`0024`), `ProviderGateway`, admin-socket `providers` read, project-marker matcher, config (`providers` specifiers, `providerOptions`, `configVersion` 2 legacy lift) | ~1200 | P1 | with P3a/P3b, P7 | build-auto | Medium: worker restart and id settle races (reuse FB-15 tests); legacy config lift must leave today's config working |
| P3a | Attention split: `domain/attention` (store, CAS, events, push, metrics, settle) vs Claude producers/delivery | ~900 | P1 | with P2, P3b, P7 | build-auto | **High**: E03 races (held hook vs host, `answering` claim); keep tests verbatim |
| P3b | Watchdog split: `domain/watchdog` (clock, states, ask, flag, log) vs Claude signs | ~800 | P1 | with P2, P3a, P7 | build-auto | High: silence clock pausing, CPU sign timing |
| P4 | Claude package + monitoring on v2: `packages/provider-claude` (first-party flags, `projectMarkers`, `legacyConfigKeys`), move, prepare/reconcile/start/stop, `session.upsert`, activity, notices, storage of hosts/census, generic `main.ts` and `reconcile.ts` | ~1500 (mostly moves) | P2, P3a, P3b | — | build-auto | **High**: boot order (lock, hooks before reconcile, reconcile before API); full gate required |
| P5 | Claude read side on v2: conversation (hub generic), outline, history merge, commands, models, artifacts, attachments; routes via gateway | ~900 | P4 | with P7, P9 | build-auto | Medium: live stream catch-up via `page{after}` |
| P6 | Claude control on v2: launch (options, provider), continue, message, interrupt, stop, takeOver, setModel, attention answer, status ask; SDK dep dropped from core; boundary test (5 checks); `agent-hub install` writes the explicit config | ~950 | P5 | with P7, P9 | build-auto | Medium: idempotency and AD-42 continue guard through the gateway |
| P7 | Web: `ProviderInfo` store, `can()`, hiding table, text catalogue lookup + Claude strings moved verbatim, provider notices, launch agent choice (last used → markers → order) and option descriptors. No settings page | ~800 | P1 (fixtures); live check after P6 | with P2–P6 | build-auto | Low–medium: string moves must stay verbatim |
| P8 | Usage limits in the chat: spike P8.0 (SDK usage call in a no-turn run: tokens, latency, shape), Claude source + host `rate_limit` frame (host 0.4.0), core cache/route/command, web indicator in the chat composer row (desktop and `/m/`) and panel | ~700 | P6, P7 | with P9 | build-auto | Medium: experimental SDK API can vanish (then hidden, by rule) |
| P9 | Reference plugin + fake agent (incl. markers, usage, context), `docs/providers.md` rewrite, `providers.e2e.test.ts`, select-map rule, skeleton removed | ~1250 | P2, P3a, P3b (full run after P6) | with P5–P8, P11 | build-auto | Medium: fake agent must cover every capability; e2e must stay < 90 s |
| P10 | CLI setup through the plugin: Claude's install block, MCP registration, doctor checks and fixtures move to `provider-claude/setup`, CLI calls `setup` and `diagnose`; `status` lists connected plugins | ~600 | P6 | with P8, P9, P11 | build-auto | Low–medium: installer atomicity (keep tests) |
| P11 | Context-window fill: spike P11.0 (`getContextUsage()` cost and latency when idle), host `context` frame (in host 0.4.0 with P8), transcript-derived value with learned per-model window, `session.contextDetail`, web ring + tooltip + category popover in the chat (desktop and `/m/`) | ~550 | P6, P7; after P8 (shared host bump and composer row) | with P9, P10 | build-auto | Low–medium: transcript `usage` fields differ by Claude Code version (fixture per version) |

Order: P1 → {P2, P3a, P3b, P7} → P4 → P5 → P6 → P8 → P11, with P9 and P10 alongside → epic gate (full `npm run e2e` + full vitest e2e, never two real-`claude` runs at once). Critical path P1→P3a→P4→P5→P6→P8→P11. Worktree branches: P2, P3a, P3b and P7 in parallel after P1 (P3a/P3b both touch `main.ts` wiring and `sink.ts`: merge P3a first, rebase P3b). Total ≈ 10 900 changed lines, about half moves. Not a story: a combined Метрики/Налаштування/Статус page (would need a UX pass first).

## Open questions

### (a) Answered by the user 2026-12-15

- **Q1 usage source:** the SDK's experimental usage request in the no-turn run (every 5 min while a hub page is open, on refresh) plus free updates from hub sessions; never a model call. Accepted.
- **Q2 indicator place:** changed — in the chat (composer row), for the open session's provider; no global indicator, no status page in this epic (AD-113).
- **Q3 switching Claude off:** changed — no flag anywhere; a provider is on exactly when its plugin is connected; Claude is connected like any plugin, listed automatically for today's config (AD-117).
- **Q4 Settings → Агенти:** changed — no page at all; per-agent settings live in the plugin; diagnostics in `agent-hub status`/`doctor`.
- **Q5 trust:** naming the module in `config.json` is the consent; docs warn. Accepted.
- **Q6 default agent:** last used in this project on this device, then a plugin whose project markers match, then `providers` order; markers only rank (AD-111).
- **New:** context-window fill ring in the chat (AD-118, story P11).

No new question for the user.

### (b) Taken technically (no answer needed)

Inline transport for Claude, worker for others, stdio deferred (AD-101); same API v2 for Claude as for others, JSON round-trip under test; unprefixed Claude ids kept (no data migration); attention and watchdog split now, along existing seams; generic hub switch records and effort re-apply stay in the core; FB-68 free-text model fallback retired (nothing → hidden); `permissionMode` kept as an alias; plugin text catalogue with `en` required; plugin storage as write-behind KV, `hosts` table moved into it; restart policy 1/5/30 s, off after 3 crashes in 10 min; API error codes unchanged; reference plugin doubles as the test plugin; no browser e2e; CLI install/doctor moved last (P10); e-mail never shown; usage refresh ≤ 1/30 s; v1 plugins keep working unchanged; first-party privileges from the package, not config; Claude markers `.claude`, `CLAUDE.md`, `CLAUDE.local.md`, `.mcp.json` (what Claude Code loads from a project root), matched by existence only; context from `getContextUsage()` for hosted sessions and approximate transcript usage elsewhere, hidden when the model's window is unknown.
