---
title: 'FB-49 P4b-2b: the switch — Claude sessions through session.batch'
type: refactor
ticket: ''
created: '2026-12-17'
status: done
baseline_revision: 'abd3dc73581fb4acc9b656fafa5ff7e8a3a2ca55'
route: full
route_source: pinned
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/design-fb-49-p4b-sessions-upsert.md
  - _bmad-output/initiative-agent-hub-mvp/plan-fb-49-p4b-2a-shadow-parity.md
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The Claude plugin still writes the shared core `Roster` directly (`roster.provider("claude", view)` → `OwnSessions`, `sink.ts` → `commitChanges`), a first-party privilege that blocks AD-115 check 4 and a worker Claude. P4b-2a proved (shadow harness) that `session.batch` reproduces Claude's records and wire byte for byte.

**Approach:** Switch: `ClaudeSessions` keeps every rule but holds its records in a private `ClaudeStore`, boots from `sessions.seed` instead of `loadSessions`, and its `finish` emits the (former shadow) `session.batch` as the only way sessions reach the core. The core applies it like any v2 plugin (`applyBatch`, `memoryView`, settings composition). Post-commit observers run after delivery. Test suites run through a harness `apply(signal) → batch → applyBatch → Change[]` with their assertions unchanged.

## Boundaries & Constraints

**Always:** Wire sessions (`JSON.stringify(roster.wire(record))`) and stored rows stay identical to today for every Claude scenario the suites cover (exceptions only those listed in Design Notes, each recorded in `docs/decisions.md`). Contract changes are additive v2 only (`npm run contract:check`). No assertion of an existing test is rewritten and no test is skipped; a test may change only how it builds its harness. English code/comments. `umask 022` in shells.

**Never:** Move `hosts` or the hook census (P4b-3: keep `store/hosts` imports and `openHosts(db)`). Add Claude `context` (P11). Change the reference plugin or v1 adapter behaviour. Keep `OwnSessions` for Claude (design fallback (b)) — if a gap cannot be closed, write "UNCLOSABLE GAP" in Implementation Notes and stop. Touch `packages/platform`, `packages/hook-shim`, `packages/provider-claude/src/process-probe.ts`, `packages/provider-claude/src/agents-poller/poller.ts`, `packages/provider-claude/src/setup*`, `packages/cli/src/install*`, the session-host `rate_limit`/usage route/web composer (other agents). Edit `docs/pause-status.md` or `docs/backlog.md`. Merge or push.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected | Error Handling |
|---|---|---|---|
| Hook on a known session | `apply(hook)` | one `session.batch` (origin `hook:<event>`), core change + event as before; observers run after the core published | — |
| Nothing changed | signal touching no wire/stored field | no batch emitted | — |
| Boot | seed rows + open hosts | plugin store built from the seed; holder/warning corrections and every session's memory go out as `load` batches during `prepare` | — |
| User removed, then idle hook bumps activity | core `remove`, plugin unaware | session stays removed (no `removed:false` sent) | — |
| Plugin revive (P3 / poll revive / registry) of a removed session | plugin path that clears `removedAt` | item carries `removed:false` | — |
| Ghost drop | prompt-less not-live session | `removed:true` with `at` = removal time; core keeps an earlier user `removedAt` | — |
| Session pruned by the core sweep, then a hook | not live, `lastActivityAt < now − historyMs` | plugin treats it as unknown (lazy prune) and re-creates it with a full first item (`cwd`) | — |
| Project removed | `projects.set` without the project | plugin store drops that project's entries | — |
| Single item > `eventBytes` | oversized item | item dropped from the batch, `session_item_too_large {sessionId}` logged, its last-sent projection not advanced | — |
| X1/X2 gone, `endDeadPlugin` | missed polls / dead probes | upsert `state: asleep/ended, live: false`, memory kept (never `session.ended`) | — |

</intent-contract>

## Code Map

- `packages/provider-claude/src/sessions.ts` -- `ClaudeSessions`: `this.own` (`OwnSessions`) used for get/all/add/touch/finish in every `apply*`, `endDeadPlugin`, `load`; `options.roster.membership/roots/isIgnored/load`; shadow hooks (`shadowEmit`, `shadowMemoryOf`, `shadowOriginOf`, `onShadowBatch`); `setSettingsWire`/`settingsWire` (FB-72); revive sites that set `record.removedAt = null` (~1382, ~1884, ~2001); ghost drop (~1824); `Change` type re-exports core `StoreChange`.
- `packages/provider-claude/src/shadow.ts` -- `ShadowEmitter`, `persistedOf`, chunking: becomes the real emitter (rename the file to `batch.ts`, class `BatchEmitter`; update imports incl. `shadow.test.ts` → `batch.test.ts`).
- `packages/provider-claude/src/sink.ts` -- `applyAndCommit`/`commitApplied`/`publishHookSide`; imports `commitChanges` from core `roster-sink` (must go).
- `packages/provider-claude/src/wiring.ts` -- builds `ClaudeSessions({roster,...})`, `claude.load(loadSessions(db)…, openHosts(db))`, the sink, `setSettingsWire(...)` (~L429), `onPermissionRequest` (~L322), `commitApplied(sink, probeSignal, claude.endDeadPlugin(...))`, attention roster adapter (`roster.isIgnored`, `roster.wireIfInRoster`).
- `packages/provider-claude/src/plugin.ts` -- `createClaudeModule`: `context.emit`, `notes:` (add `sessions.seed`, `projects.set`).
- `packages/provider-claude/src/{attention/domain.ts,watchdog/domain.ts,watchdog/signs.ts,control/message-sender.ts}` -- type-only `import type { Roster } from ".../domain/roster"`: replace with narrow local interfaces of the members used.
- `packages/core/src/main.ts` -- roster load filters out Claude rows (~L274); `runtime` options: `onSession` (~L414), `seed`, `registerView` exception (~L455); no `settings` option yet.
- `packages/core/src/providers/claude-seam.ts` -- `ClaudeCoreDeps`, `ClaudeWiring`, `absentClaudeWiring`.
- `packages/core/src/providers/runtime/{runtime.ts,session-memory.ts,seed.ts}` -- batch handling, `memoryView`, `storedOwnSession`; `applyBatch` origin mapping (~L1172).
- `packages/core/src/domain/metrics/index.ts` -- `MeasuredSignal`, `originOf` (`batch` case), `waitOriginOf`.
- `packages/contract/src/provider/v2.ts` -- `session.batch` origin schema, `StoredOwnSession`.
- `packages/core/test/support/claude-roster.ts`, `claude-shadow.ts`, `api.ts` (sink ~L317, `setSettingsWire` ~L581), `hook-replay.ts` -- the harness.
- `packages/core/src/boundary.test.ts` -- check 4 is `it.todo`.
- `packages/core/src/providers/runtime/runtime-inline.test.ts` -- inline channel tests (ordering case goes here).
- Suites that must pass unchanged in assertions: `packages/provider-claude/src/**/*.test.ts` (roster*, background, reconcile, watchdog/*, attention/*, host-link/*, agents-poller/row), `packages/core/test/**` (api/*, boot), `packages/core/src/**`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/provider/v2.ts` + `runtime/seed.ts` (+ `seed.test.ts`) -- `session.batch` origin gains optional `sampled: boolean` (false: not freshness-sampled; see Design Notes); `StoredOwnSession` gains optional `projectId`, `relativeCwd`, `warning` (nullable); `storedOwnSession` fills them -- the plugin rebuilds full records without membership I/O.
- [x] `packages/core/src/domain/metrics/index.ts` + `runtime.ts` + `main.ts` -- carry `sampled` through `SessionChange.origin` → `MeasuredSignal.sampled`; `originOf` batch: `settle && reconcile → reconcile`, else `sampled === false → null`, else `{source, at}`; `waitOriginOf` null fallback uses `signal.source ?? signal.kind`. Unit-test both in the metrics tests.
- [x] `packages/provider-claude/src/batch.ts` (from `shadow.ts`) -- real emitter: drop shadow wording; `removed` leaves `STATE_GROUP` and becomes plugin-decided (Design Notes); oversized single item rule; `emit` returns whatever the sink callback returns (see below).
- [x] `packages/provider-claude/src/sessions.ts` -- private `ClaudeStore` (Design Notes); options become `{roots, membership, historyMs, emit, isAlive, hookGraceMs, endTombstoneMs?, log?, hasOpenQuestion?}` (no `roster`, no `onShadowBatch`); `finish` = warning per touched entry + emitter, returns plugin changes plus whatever `emit` returned; `load(seedRecords, now, openHosts)` builds store records, emits `load` batches; `forgetProject(projectIds still registered)`; delete `setSettingsWire`/`settingsWire` (memory always sends `model`/`effort` reads); plugin-own `Change` type (no core import); local `isIgnored` via `isInIgnoredFolder` + roots; out-of-signal emits (`expectHost`, `forgetExpected`) keep emitting with origin `host`.
- [x] `packages/provider-claude/src/sink.ts` -- no `commitChanges`; `applyAndCommit` = `roster.apply` then schedule observers (Design Notes); health changes published by the sink (`health.updated` + `health_changed` log, as `roster-sink.publish` did); `settled(): Promise<void>` resolving after pending observers.
- [x] `packages/provider-claude/src/wiring.ts` + `plugin.ts` + `core/src/providers/claude-seam.ts` -- `ClaudeSessions` gets `emit: (b) => ctx.emit("session.batch", b)` (context from `plugin.ts`), `roots`, `roster.membership`, `historyMs` from config; seed via `sessions.seed` notes collected before `prepare` (replaces `loadSessions`); `projects.set` → `claude.forgetProject`; `onPermissionRequest` awaits `sink.settled()` before `holdPermission` (ingress option may return a Promise); `ClaudeWiring` gains `sessionsCommitted(changes)` and `modelName(sessionId, modelId): string` (from `ProjectModelsService.displayName(cwd, id)`, else `id`); `absentClaudeWiring` no-ops; remove `setSettingsWire` call.
- [x] `packages/core/src/main.ts` -- load Claude rows into the core roster like other providers (drop the filter); remove the `registerView` exception; pass `settings: (provider, coreId, m, e) => provider === CLAUDE_PROVIDER_ID ? sessionSettings.wire(coreId, m, e, (id) => claudeWiring?.modelName(coreId, id) ?? id) : undefined`; after committing a `batch` of `CLAUDE_PROVIDER_ID`, call `claudeWiring?.sessionsCommitted(changes)`. Keep hunks small.
- [x] `packages/provider-claude/src/{attention/domain.ts,watchdog/*.ts,control/message-sender.ts}` -- replace `Roster` type imports with local structural interfaces.
- [x] `packages/core/test/support/claude-roster.ts` (+ delete `claude-shadow.ts`) + `api.ts` + `hook-replay.ts` and other `claudeRoster`/`onShadowBatch` users -- the harness (Design Notes).
- [x] `packages/core/src/boundary.test.ts` -- add a real check "4 (P4b-2b part): no non-test file of packages/provider-claude/src imports `@agent-hub/core/internal/domain/roster` or `.../domain/roster-sink`"; keep the `it.todo` for the rest (P4b-3).
- [x] `packages/core/src/providers/runtime/runtime-inline.test.ts` -- case: an inline plugin emits a `session.batch` then queues a microtask; the core's `onSession` has run (change committed) before that microtask runs.
- [x] Unit tests (`batch.test.ts`, a `sessions`/roster test file) for the matrix rows: user removal not undone by an idle hook, plugin revive sends `removed:false`, ghost drop keeps earlier user `removedAt`, lazy prune re-creates with `cwd`, `forgetProject`, oversized item, X1 gone as upsert (no `ended` item), boot `load` batches carry holder correction.
- [x] `docs/decisions.md` -- entry `## 2026-12-17 — FB-49 P4b-2b: Claude sessions through session.batch` at the top (newest first): what switched, batch origins and `sampled`, `removed` rule, lazy prune / `projects.set`, seed fields, observers after delivery + `settled()` for held permissions, settings composer Claude-only, oversized rule, boot writes, every wire/behaviour exception, what P4b-3 and P11 must know.

**Acceptance Criteria:**
- Given every existing Claude roster/background/reconcile/watchdog/attention/API suite, when run through the new harness, then it passes with no assertion changed.
- Given production wiring, when the core boots and Claude reports sessions, then no file of `packages/provider-claude/src` (non-test) imports core `domain/roster` or `domain/roster-sink`, `main.ts` has no Claude `registerView` exception, and `wiring.ts` neither calls `loadSessions` nor `setSettingsWire`.
- Given the full gate, when `npm run e2e` and the full vitest e2e run, then they pass (esp. roster, recovery, hooks, history, metrics, swttch, swttch-holder, continue-in-hub, outlive, attention, restart-attention, subagents).

## Implementation Notes

Resumed after an external stop: the earlier partial work (store, emitter, sink, wiring, seed, metrics, harness) was verified against the plan; this pass added `batch.test.ts` on `BatchEmitter` with the matrix-row tests (user removal vs idle hook, plugin revive, ghost drop vs earlier user removal, lazy prune re-create, `forgetProject`, oversized item, X1/endDeadPlugin as upsert, boot holder correction), the boundary check 4 (P4b-2b part), the inline ordering test and the decisions entry. No UNCLOSABLE GAP.

## Plan Change Log

## Review Triage Log

One Opus pass, 2026-12-18. All six findings fixed.

- High: a hub-continued session in an ignored folder was refused by the core's own placement: `hubOwned` on the first item.
- Medium: host permission frames could overtake the observers of a `ready` of the same read: `afterObservers`.
- Medium: one invalid field lost the whole batch for good: caps, and a check per item.
- Low: an error while applying an event ended the core: caught in the runtime.
- Low: a hook admitted at shutdown was dropped by `mute()`: inline batches apply until `stop()`.
- Low: the `last_hook_at` assertion of `roster-sink.test.ts` is restored.

Follow-up pass on the fixes (the first pass had a high finding), 2026-12-18: nothing high or medium.

- Low, fixed: an out-of-range `startedAt` or `wakeAt` kept a session's items refused; it is sent as null. `unremove` and `workedAt` are cleared only when the item is accepted.
- Low, deferred to P4b-3: after a caught error while the core applies a batch, the emitter still counts it as sent; a re-send request from the core would repair it.

## Design Notes

**ClaudeStore.** `Map<string, ClaudeEntry>` inside `sessions.ts` (or `store.ts`): `get(id, now)` and `all(now)` lazily delete an entry with `!record.live && record.lastActivityAt < now − historyMs` (the core sweep's prune rule, so a core-pruned session is never "known" to the plugin); `add`, `delete`, `touch(entry, touched)` (a `Map<id, entry>`), `forgetProject`. Records are plugin copies; `hubTitle`/`seenTurnEndAt` stay null there. First-seen in the emitter stays record identity (a re-created entry is a new object).

**Plugin `finish`.** For each touched entry: `record.warning = warningOf(record)`; build items exactly as the P4b-2a projection (`shadowMemoryOf` → memory, always including `model: modelRead ? {value, displayName: modelRead} : null` and `effort: EffortLevel.safeParse(effortRead).data ?? null`); `emit` in chunks with the signal's origin. `ClaudeSessionsOptions.emit: (batch) => readonly SessionChangeLike[] | void`; whatever it returns is appended to the returned changes (tests return the core's changes synchronously; production returns nothing).

**Origins.** `hook:<event>` at `signal.at`; `poll` and `pollFailed` `{settle:true}` at `previousStartedAt ?? startedAt` / `endedAt`; `registry` `{settle:true}` at `eventAt ?? at`; `probe` and `endDeadPlugin` `{settle:true, sampled:false}`; `host`, `title`, `historyHealth`→`history`, `load`, out-of-signal `{sampled:false}`. This keeps today's metrics exactly: those kinds were unsampled (`originOf` null) and their waits counted from `{kind, at}`.

**`removed`.** Not in the state group. Sent `true` when the plugin itself sets `removedAt` (ghost drop; `at` = that time); sent `false` only from the plugin's revive paths (mark the entry, e.g. `entry.unremove = true`, at each site that sets `removedAt = null` outside `moveState`; the emitter sends `removed:false` and clears the mark). R1 is left to the core's `moveState` (same previous state on both sides). A user removal is core-only, so an idle hook no longer risks clearing it.

**Oversized item.** Titles ≤ 200, ≤ 32 background tasks with descriptions ≤ 200: unreachable in practice; guard anyway (matrix row).

**Sink and observers.** `applyAndCommit(sink, signal)`: `changes = roster.apply(signal)`; then `sink.schedule(run)` (default `queueMicrotask`; tests pass a synchronous scheduler) where `run` = `bus.withOrigin(metrics?.originOf(signal) ?? null, …)` around: prompt ledger, FB-74 turn end, health publish/census/heartbeat/pollSoon, `watchdog.observe`, `afterApply` — each receiving `[...changes, ...drain(sink.committed)]`. `sessionsCommitted(changes)` (called by `main.ts` inside the delivery microtask) pushes into `sink.committed`. The inline channel delivers `ctx.emit` by `queueMicrotask` and the runtime commits synchronously in it, so the observer microtask queued after `apply` returns runs after the commit (pinned by the runtime-inline case). `settled()` = a promise resolved by a microtask queued after the pending observer run.

**Harness (`claudeRoster`).** One core `Roster` (`roster.provider("claude", memoryView(memory, settings))`) and `ClaudeSessions({roots, membership: roster.membership, historyMs, emit})`; `emit(batch)` validates (`EventSchemas["session.batch"]`, `eventBytes`), converts with `upsertItemOf`/`endedItemOf`, runs `roster.applyBatch`, then the optional `onCommit(signal, changes)` (api.ts passes `commitChanges(commitSink, batchSignal, changes)` built like `main.ts`'s `onSession`), and returns the core changes. Without a settings composer the harness view deletes `model`/`effort` from the wire (Claude had none before `setSettingsWire`); the proxy keeps a test-only `setSettingsWire(fn)` that installs the composer. Proxy routing as today (`apply`/Claude methods → plugin, the rest → core, `sweep` → core only, `load(records, now, openHosts)` → core `load` of raw records then plugin `load` of `storedOwnSession` rows). `entry(id)` returns the plugin entry whose `record` proxy reads `removedAt`, `hubTitle`, `seenTurnEndAt`, `warning`, `updatedAt` from the core record and the rest from the plugin's, and writes every field to both. `api.ts` uses a synchronous scheduler.

**Accepted behaviour changes (record each).** (1) `expectHost`/`forgetExpected` now publish a `session.updated` for the steer change (before: shown on the next read only). (2) Boot writes the corrected rows of the `load` batches (before: memory only). (3) dropped at the FB-88 merge: `sessions.last_hook_at` is still written (the restart rule reads it). (4) Health events may come after the signal's session events instead of in `finish` order. (5) Settings composition stays Claude-only in `main.ts` until a story checks the reference plugin's wire (AD-112 for every provider later).

## Verification

**Commands:**
- `npm run build` -- success
- `npm run typecheck` -- success
- `npx biome check .` -- clean (pre-existing infos only)
- `npm run contract:check` -- additive only
- `npx vitest run packages/provider-claude packages/core/src/providers packages/core/src/boundary.test.ts` -- green
- `npm test` -- all green
- Full gate (orchestrator runs, under the e2e lock): `npm run e2e` and the full vitest e2e per `docs/environment.md` -- green

**Result (2026-12-18, code at `ed656f2`):** build, typecheck, Biome and `contract:check` clean; `npm test` 3703 passed; full gate 54/54; full vitest e2e 34 files, 150 passed.
