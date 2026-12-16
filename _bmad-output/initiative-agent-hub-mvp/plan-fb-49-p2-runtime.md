---
title: 'FB-49 P2 — Provider runtime in the core'
type: feature
ticket: ''
created: '2026-12-15'
status: in-review
baseline_revision: '510a96d620a7dd049259fbeb998c8da899bb248f'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
  - '{project-root}/packages/contract/src/provider/v2.ts'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** P1 defined provider API v2, but the core still runs plugins through the FB-15 watch-only `ProviderPlugins` (worker, v1 reports only). P4 needs a runtime that speaks v2 over an inline or worker transport, fits the boot order, and keeps v1 plugins working, before Claude can move onto it.

**Approach:** Add `packages/core/src/providers/runtime/` (resolve + first-party detection, inline and worker channels, v1 adapter, lifecycle, negotiation, op calls with timeouts and the error map, flood/size limits, restart policy, write-behind storage, project-marker matcher) plus a `ProviderGateway`, config `providers` specifiers/`providerOptions`/`configVersion` legacy lift, migration `0024` (`provider_state`), `Snapshot.providers` and admin `GET /admin/v1/providers`. Built-in Claude stays hand-wired; it is listed as a static built-in entry. No user-visible change.

## Boundaries & Constraints

**Always:** Design sections "Provider API v2" (envelope, lifecycle, isolation, data boundaries, privacy, versioning, errors/limits), AD-99…AD-106, AD-111 markers, AD-117 config. Validate every plugin message with the v2 zod schemas (`EventSchemas`, `OpSchemas[op].value`, `HelloMessage`); invalid → drop, log `provider_event_invalid {provider, ev}` once per plugin+event name. Logs carry provider id, op/event name, code, duration, index — never args, values, data, marker names or option values (AD-105). Plugin stdout/stderr discarded. v1 plugins behave exactly as `docs/providers.md` says today (same log lines `provider_off {index, provider, reason}`, `provider_report_invalid`, same reasons, no restart, config-order id settlement, reserved `claude`). `main.ts` edits only in clearly commented `// FB-49 runtime:` blocks. English comments in the existing style.

**Never:** Move or change Claude code under `providers/claude/**` beyond adding `providers/claude/info.ts` (P4). Touch attention/watchdog domains (P3a/P3b), API steer/conversation/history routes (P5/P6), web (P7), usage routes/indicator (P8), reference plugin/docs rewrite/skeleton removal (P9), CLI `status`/`doctor`/`install` (P10), context ring (P11). No wake reconcile wiring and no generic `reconcile.ts` rewrite (P4). No new API error codes. Do not copy `hosts` rows into `provider_state` (P4 adds that migration when Claude starts using storage).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| No config.json | — | effective `providers = ["@agent-hub/provider-claude"]`, `providerOptions = {}`, built-in Claude listed in `Snapshot.providers` | — |
| Legacy config | `{hookPort: 47901, providers: ["/abs/x.mjs"]}` (no `configVersion`) | providers `["@agent-hub/provider-claude", "/abs/x.mjs"]`; `providerOptions.claude = {hookPort: 47901}`; `config.hookPort` still 47901 (+offset) | — |
| v2 config | `{configVersion: 2, providers: ["/abs/x.mjs"], providerOptions: {claude: {hookPort: 47901}}}` | providers as written (Claude absent → see Design Notes); top-level `config.hookPort` = 47901 for today's wiring | — |
| Bad specifier | `"./x.mjs"` or `"~/x.mjs"` | `ConfigError` at `providers.N` (core stops at start, as today) | — |
| v1 plugin | FB-15 module | `session` report → session shown watch-only, same as today | v1 off reasons unchanged |
| v2 worker plugin | `defineProvider` module, `api: 2` | hello → welcome (options, projects, storage) → `start` → `state: on`; `session.upsert` admitted by membership; `steer`/`model`/`effort` reach the wire | first upsert without `cwd`/`state` → invalid |
| api too new | `api: 3` or `{min: 3, max: 4}` | off `api_unsupported` | one `provider_off` line |
| v2 worker crash | uncaught error after `on` | sessions asleep, `restarting`, respawn after 1 s, 5 s, 30 s; 4th crash within 10 min → off `crash_loop` | — |
| Hung worker | busy loop | 3 missed pings (30 s interval, 5 s answer) → treated as a crash (restart policy) | — |
| Op timeout / error | `call("x", "models.list", …)` | value; plugin `busy` → `ApiError 409 channel_busy` with `details.reason`; timeout or unknown code → 502 `channel_failed {provider, code}` | per table AD-106 |
| Flood | > 1000 events / 10 s from a worker | off `flood` | inline exempt, counted |
| Storage | `storage.put` 20 KiB value, or 10 001st key | dropped, logged `provider_storage_refused {provider, code}` | — |
| First-party inline | package in hub `packages/` with `agentHub.firstParty` | loaded inline; under `NODE_ENV=test` every message JSON round-trips | `required` + `prepare` → `lock_held` → `BootExit(anotherCore)`; other fail → `fatal` |
| Markers | plugin `projectMarkers: [".demo", "DEMO.md", "*.demo"]`, root has `DEMO.md` | `markersMatch(projectId, provider) === true`; nothing opened or read | missing root → false |

</intent-contract>

## Code Map

- `packages/contract/src/provider/v2.ts` -- read-only: `Manifest`, `ProviderPackageMeta`, `OpSchemas`, `NoteSchemas`, `EventSchemas`, envelope messages, `PROVIDER_API`, `PROVIDER_V2_LIMITS`, `OP_TIMEOUT_MS`, `ProviderErrorCodes`, `defineProvider` (use it in test fixtures).
- `packages/contract/src/v1/providers.ts` -- read-only: `ProviderInfo`, `ProviderState`, `ProviderCapabilities`, `ProviderNotice`; `v1/events.ts` `EventTypes.providerUpdated/providerUsage`; `v1/snapshot.ts` `Snapshot.providers`.
- `packages/contract/src/v1/admin.ts` -- add `AdminProviders` (admin shapes are not in `v1Schemas`, see `v1/index.ts:458`).
- `packages/core/src/providers/plugins.ts`, `plugin-worker.ts`, `plugins.test.ts` -- FB-15 v1 runtime: its settle/flood/switch-off logic and tests are the base of the new runtime; `plugins.ts` is replaced, its tests ported (same scenarios and assertions).
- `packages/core/src/domain/roster.ts` -- `report()`/`providerOff()`/`providerSession()`/`createFromProvider()` (lines ~560-700), `ProviderView`, `provider(id, view)`, `WATCH_ONLY`; add `upsert`/`ended` and let `report` delegate via the v1 adapter so `roster-provider.test.ts` stays green unchanged.
- `packages/core/src/domain/activity.ts` -- `activityKindOf(state, tool)`: used only by the v1 adapter (v1 parity), never for v2 (AD-110: absent while working → `thinking`).
- `packages/core/src/config.ts`, `config.test.ts` -- `ConfigFile`, `parseConfig`, `findUnknownKeys`; `providers` today = absolute paths.
- `packages/core/src/main.ts` -- boot order: store/migrate → roster load (~l.300) → bus → hook ingress → `reconciler.run("start")` (~l.916) → API bind → `core_ready` → `ProviderPlugins` (l.1197-1211); shutdown (l.1233+) `plugins.mute()` / `plugins.stop()`.
- `packages/core/src/api/snapshot-route.ts`, `api/server.ts` (`ApiContext`) -- add optional `providers?: () => ProviderInfo[]`.
- `packages/core/src/api/admin.ts` (`AdminContext`) -- add optional `providers` read.
- `packages/core/src/api/errors.ts` -- `ApiError`, `ErrorCodes` for the error map.
- `packages/core/migrations/` -- next number `0024`; style of `0023-fb72-session-settings.sql`.
- `packages/core/src/domain/boundary.test.ts` -- existing boundary rules; new runtime files must pass them.

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/src/config-defaults.ts` (new), `config.ts`, `config.test.ts` -- `CLAUDE_PACKAGE = "@agent-hub/provider-claude"`, `CLAUDE_LEGACY_KEYS` (the AD-117 list, temporary until P4 reads `legacyConfigKeys` from the package); `ConfigFile` gains `configVersion?: 1|2`, `providers` = absolute path or package name (regex `^(@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*$`), `providerOptions: record<id, record<string, unknown>>` (default `{}`); legacy lift and v2 lowering per I/O matrix; effective `providers` deduplicated, Claude first for legacy -- AD-117 compatibility.
- [x] `packages/core/migrations/0024-fb49-provider-state.sql`, `packages/core/src/store/provider-state.ts` -- table `provider_state(provider, key, value_json, updated_at, PRIMARY KEY(provider,key)) STRICT`; `loadProviderState(db, provider)`, `putProviderState`, `deleteProviderState`, size/key accounting -- AD-105 storage.
- [x] `packages/core/src/providers/runtime/resolve.ts` -- specifier → `{specifier, modulePath, meta: ProviderPackageMeta, firstParty}`: package names via `import.meta.resolve` / nearest `package.json` (`exports` honoured), absolute paths as files; first-party = `realpath` under `hubPackagesDir` (default `<repo>/packages/`, injectable for tests) and `agentHub.firstParty === true`; `required`/`unprefixedIds` ignored unless first-party (and `unprefixedIds` for at most one plugin) -- AD-101, AD-104.
- [x] `packages/core/src/providers/runtime/channel.ts` -- `inlineChannel()` (pair of ends, async delivery via `queueMicrotask`; JSON round-trip of every message when `NODE_ENV=test` or `AGENT_HUB_E2E=1`) and the core end of a worker channel -- AD-99, AD-101.
- [x] `packages/core/src/providers/plugin-worker.ts` -- one worker entry for both versions: default export with `api === 2` and `connect` → v2 over `parentPort`; else today's v1 path unchanged; answers worker-level `{t:"ping"}` with `{t:"pong"}` outside the plugin envelope.
- [x] `packages/core/src/providers/runtime/v1-adapter.ts` -- v1 `ParsedReport` → v2 events: `session` → full-picture `session.upsert` (`cwd`, `state`, `waitingFor`, `title`, `pid`, `live: true`, `endReason: null`, `activity` from `activityKindOf`/report.activity exactly as `roster.providerSession`), `ended` → `session.ended`; capabilities `{sessions: true}`; steer stays `WATCH_ONLY` -- AD-103.
- [x] `packages/core/src/domain/roster.ts`, `roster-provider.test.ts` -- `upsert(provider, coreSessionId, data, at)` and `ended(provider, coreSessionId, data, at)` (absent = unchanged, null = cleared; new session needs `cwd`+`state` and membership; record fields only); `report()` becomes adapter + `upsert`/`ended` with identical results; add upsert cases (partial update, null clears, missing cwd on first upsert ignored).
- [x] `packages/core/src/providers/runtime/runtime.ts` -- `ProviderRuntime`: entries in config order; built-ins (static `ProviderInfo` per specifier, no transport, id reserved); id settlement in config order (port `settle` from `plugins.ts`), reserved `claude` unless the first-party unprefixed entry; v2 hello → manifest validation (`bad_hello`), negotiation (`api_unsupported`), `welcome` note; lifecycle `loadFirstParty()`, `prepare()`, `reconcile(trigger, budgetMs)` (inline only in P2), `startInline()`, `startWorkers()`, `mute()`, `stop()`; `call(provider, op, args)` with `OP_TIMEOUT_MS` (null → `providerOptions[id].launchTimeoutMs` 20 s / `hostCommandTimeoutMs` 5 s / budget), result validation against `OpSchemas[op].value`, result size ≤ 8 MiB; events: size ≤ 256 KiB, flood (workers; `manifest.limits.eventsPer10s` may only lower), schema validation, session id prefix `<id>:` (unless unprefixed first-party), `session.upsert`/`session.ended` → roster through `onSession`, a per-provider `ProviderView` (memory-only `steer` (absent → `WATCH_ONLY`), `model`, `effort`, `effortSource`, `backgroundTasks`, `toolErrorAt`, `context` throttled to 1/10 s per session), `notice`/`capabilities.changed` → `ProviderInfo` + `onProviderUpdated`, `usage.updated` → last snapshot in memory (`usage(provider)`) + `onUsage`, `storage.*` → write-behind via store module with limits, `load.sample` counted, every other event → optional `onEvent(provider, ev, data)` (absent → dropped); worker restart policy and ping health; `info()` → `ProviderInfo[]`; `adminInfo()` -- AD-99…AD-106.
- [x] `packages/core/src/providers/runtime/markers.ts` -- `MarkerMatcher`: per (projectId, provider) `lstat` of root-relative names, one-level glob = one `readdir` of the root (names only), cache refreshed on `projects.set`, on plugin `on`, or when older than 10 min on read; nothing logged or stored -- AD-111.
- [x] `packages/core/src/providers/gateway.ts` -- `ProviderGateway`: `providerOf(sessionId)` (roster record), `call(sessionId|provider, op, args)` strips/prefixes ids, checks plugin capability gate (absent → 422 `unsupported`), maps results/errors to `ApiError` per the AD-106 table; not wired to routes yet (P5/P6) -- AD-106.
- [x] `packages/core/src/providers/claude/info.ts` -- the built-in Claude `ProviderInfo` (id `claude`, name `Claude Code`, version = core version, state `on`, today's capabilities: sessions, subagents watchdog signs event/output/cpu, conversation outline/subagentTraces/live, history, launch, continue, message, interrupt, stop, takeOver, attention permission/question, commands, models effort/switchRunning, uploads images/files, artifacts, activity toolErrors/background; texts `{}`, notices `[]`); removed in P4.
- [x] `packages/core/src/main.ts` -- `// FB-49 runtime:` blocks: build the runtime with `builtins {[CLAUDE_PACKAGE]: claudeInfo}` replacing `new ProviderPlugins`; `loadFirstParty()`+`prepare()` after store+bus (map `lock_held` of a `required` plugin to `BootExit(anotherCore)`), `reconcile("start", …)` beside `reconciler.run("start")`, `startInline()` after API bind, `startWorkers()` where `plugins.start()` was; `onSession` → `commitChanges(sink, …)`; `onProviderUpdated`/`onUsage` → publish `provider.updated`/`provider.usage`; projects → `projects.set` notes on project changes; shutdown `mute()`/`stop()` where `plugins` was.
- [x] `packages/core/src/api/snapshot-route.ts`, `api/server.ts`, `api/admin.ts`, `packages/contract/src/v1/admin.ts` -- `Snapshot.providers` from `runtime.info()`; `GET /admin/v1/providers` → `AdminProviders {providers: [{index, id, name, version, api, agent, state, offReason}]}`.
- [x] `packages/core/src/providers/runtime/*.test.ts` (+ fixtures under `runtime/test-fixtures/`) -- port every `plugins.test.ts` scenario; v2 worker happy path, `api_unsupported`, crash → restart → `crash_loop`, missed pings, op timeout, error map, flood, storage limits, inline first-party with JSON round-trip and `lock_held`, markers, gateway, resolve (package name and path, first-party only inside the hub dir).
- [x] `docs/providers.md` -- short additions only (full rewrite is P9): `providers` accepts package names; `configVersion`/`providerOptions`; Claude is listed automatically; v2 plugins (`defineProvider`) restart with backoff, v1 do not.
- [x] `docs/decisions.md` -- new top entry "FB-49 P2: provider runtime details" with the Design Notes decisions.

**Acceptance Criteria:**
- Given today's `config.json` (no `configVersion`) and an FB-15 v1 plugin, when the core boots, then the plugin's sessions appear watch-only exactly as before and `GET /admin/v1/providers` lists `claude` (built-in) and the plugin.
- Given a `defineProvider` plugin by absolute path, when it upserts a session in a registered project with `steer.message: true`, then `GET /api/v1/snapshot` shows the session as `<id>:<sid>` with that `steer`, and `Snapshot.providers` lists the plugin `on`.
- Given the repo, when `npm run build`, `npm run typecheck`, `npx biome check .`, `npm run contract:check` and `npm test` run, then all pass.

## Implementation Notes

- Implemented by a Sonnet subagent. `Roster.report()` was removed instead of delegating (the domain may not import `providers/`); v1 reports go through `adaptV1Report` + `Roster.upsert`/`ended`, tests moved to `providers/runtime/v1-adapter.test.ts`. `plugins.ts`/`plugins.test.ts` removed, FB-15 scenarios ported to `runtime-v1.test.ts`. `provider_off`/admin `index` count the effective list (Claude 0). Project changes reach plugins through `bus.subscribe` on project events. CLI file-mode tests fail only under the worktree's umask 077 (pass with 022).

## Plan Change Log

## Review Triage Log

### 2026-12-15 — Review pass
- verdicts: 10 findings — high 1, medium 3, low 6, false 0, maybe-false 0
- findings:
  - `[high]` `[patch]` memory-only upsert fields written before `Roster.touch`, so no `session.updated` — `apply` callback run by `Roster.upsert`/`ended` after touch; real-roster test.
  - `[medium]` `[patch]` after `providerOff` an upsert with a state but no `live` stays not live forever — a non-asleep/ended state means live; test.
  - `[medium]` `[patch]` `session.ended` keeps per-session memory (stale steer, growth) — dropped inside the same change; test.
  - `[low]` `[patch]` `Roster.report()` dead, parity tests tested dead code — removed; tests moved onto adapter + upsert.
  - `[low]` `[reject]` `provider_off` index shifted by the implicit Claude entry — log number only; fixing needs a new parameter; recorded in decisions.
  - `[low]` `[patch]` `main.ts` `stopSources` line outside a `// FB-49 runtime:` block — comment added.
  - `[low]` `[reject]` pending storage lost on boot-failure exit paths — core is exiting; fix needs restructuring `stopSources`.
  - `[medium]` `[patch]` `switchOff` leaves queued storage writes until stop — flushed in `switchOff`.
  - `[low]` `[reject]` `call(…, "reconcile")` outside `runtime.reconcile` gets 5 s — no such caller (gateway never calls reconcile).
  - `[low]` `[patch]` lowered v2 config errors name the top-level key — reported as `providerOptions.claude.<key>`; tests.

### 2026-12-15 — Follow-up review pass (fixes only; a high was fixed)
- verdicts: 3 findings — high 0, medium 1, low 2, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` `live` inferred from any state contradicts "absent = unchanged" — rule made explicit on the v2 `live` field, roster comment and decisions (needed for respawn).
  - `[low]` `[patch]` stale `Roster.ended` doc comment — updated.
  - `[low]` `[reject]` `providerOff` clears a not-live session's memory without an event — rare; fix adds branches; noted in decisions.

## Design Notes

- **Built-in Claude until P4.** The effective `providers` list always names `@agent-hub/provider-claude` for legacy configs; the runtime maps it to a static built-in `ProviderInfo` (no transport). In P2 removing it from a v2 config does not disconnect Claude (its wiring is still by hand); documented, ends in P4.
- **v2 lowering.** With `configVersion: 2`, legacy keys found in `providerOptions.claude` are copied to top-level before parsing so today's wiring reads them; a key present in both places takes the `providerOptions.claude` value. Effective `providerOptions.claude` holds only keys the user wrote (the plugin applies its own defaults).
- **Restart only for v2 workers;** v1 keeps "off for good" (docs promise). Inline plugins: no restart (an escaping error is an op error; an uncaught one crashes the core, launchd restarts).
- **Worker ping** is the worker entry's own `ping/pong`, not a plugin op: it proves the worker's event loop is free, which is what a hang breaks.
- **Hosts copy deferred** to P4's own migration: copying now would go stale while Claude still writes `hosts`.
- **Workers get no `reconcile` op at boot** (design: their first reports after `start`); inline `reconcile(start)` shares the 5 s budget.
- Migration number `0024`; renumber at merge if P3a/P3b took it.

Golden test fixture:
```ts
export default defineProvider({
  manifest: { id: "demo", name: "Demo", version: "0.1.0", api: 2, agent: { name: "demo" },
              capabilities: { sessions: true, models: {} }, texts: {} },
  ops: { start: () => ({}), "models.list": () => { throw new ProviderError("busy", "x", { details: { reason: "warming" } }); } },
  notes: { welcome: (_a, ctx) => ctx.emit("session.upsert", { sessionId: "s1", cwd: ROOT, state: "idle" }) },
});
```

## Verification

**Commands:**
- `npx vitest run packages/core/src/providers packages/core/src/config.test.ts packages/core/src/domain/roster-provider.test.ts` -- expected: all pass
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check` -- expected: exit 0, schema additive only
- `npm test` -- expected: all pass (known flaky under load: `packages/web/src/api/events.test.ts`, session-host "a stale socket file is replaced")
- `npm run e2e:changed` (under the e2e lock in `.claude/worktrees/e2e-lock.md`) -- expected: selected groups pass
