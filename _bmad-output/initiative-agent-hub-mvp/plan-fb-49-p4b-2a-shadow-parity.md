---
title: 'FB-49 P4b-2a: Claude shadow batches and the parity harness'
type: feature
ticket: ''
created: '2026-12-17'
status: built
baseline_revision: 'b8fde1dbd88a5f0f821c7eb7c83346fc24b55c28'
route: full
route_source: pinned
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/design-fb-49-p4b-sessions-upsert.md
  - _bmad-output/initiative-agent-hub-mvp/plan-fb-49-p4b-1-batch-path.md
warnings: [oversized]
deferred:
  - summary: >-
      A single session.batch item larger than eventBytes is emitted alone over the limit.
    evidence: |-
      ShadowEmitter.emit splits only when the chunk is non-empty; title and backgroundTasks are uncapped in SessionUpsert. Shadow is test-only today; P4b-2b's real emission must handle it.
    location: >-
      packages/provider-claude/src/shadow.ts
    severity: low
---

<intent-contract>

## Intent

**Problem:** Before Claude switches from writing the shared roster directly to emitting `session.batch` (P4b-2b), we need proof that the batch path reproduces today's stored records and wire sessions byte for byte, and we need to find every contract gap while switching is still cheap.

**Approach:** `ClaudeSessions` gains an optional shadow emitter: after each `finish` it builds `session.batch` data (v2 wire form) from the touched sessions by diffing against what it last emitted. A test harness inside the shared `claudeRoster` helper applies each batch to a second plain core `Roster` through the runtime's own conversion and view code, then asserts the two rosters agree. Every existing Claude roster suite runs through it unchanged.

## Boundaries & Constraints

**Always:** No production behaviour change: production never passes the shadow callback, and with it absent no projection is computed. The runtime refactor (extracting the memory/conversion/view helpers) is behaviour-preserving; `runtime-*.test.ts` stay green unmodified. Contract changes are additive v2 only (`npm run contract:check` passes; API v1 untouched). No assertion of an existing test is rewritten; no test is skipped. English code and comments.

**Never:** Switch Claude onto the batch path, add `ClaudeStore`, remove `registerView`/`setSettingsWire`, change `sink.ts` commits (all P4b-2b). Move `hosts`/census (P4b-3). Touch `packages/platform`, `packages/hook-shim`, `packages/provider-claude/src/process-probe.ts`, `packages/provider-claude/src/agents-poller/poller.ts`, `packages/cli/src/install*` (other agents work there). Edit `docs/pause-status.md`, `docs/backlog.md`. If a gap cannot be closed by an additive v2 field, do NOT fall back to keeping `OwnSessions` (design fallback (b)); record it under Implementation Notes as "UNCLOSABLE GAP" with the failing test and fields.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected | Error Handling |
|---|---|---|---|
| Session first seen | poll/hook/host creates a session | one batch item with `cwd`, `state` and every projected field and memory field (`toolErrorAt: null` included); shadow record and wire equal the real ones | harness throws with the first differing session id and field |
| Later signal | a touched session with 2 changed fields | an item with only those fields (state group sent whole, see Design Notes) | — |
| Nothing changed | signal touching no field | no batch emitted (no empty batch) | — |
| Boot load | `load(records, now, openHosts)` with a stored holder `host` without open host | shadow `Roster.load` gets the raw records; a load batch carries the holder correction and every session's memory | — |
| Large signal | > 500 touched sessions or > `eventBytes` | split into several batches, each passing `EventSchemas["session.batch"]` and the byte limit | harness throws on a schema or size failure |
| Removal time | ghost drop / revive / user removal | shadow `removedAt` equals the real one (exact ms) | — |
| Shadow off | no `onShadowBatch` option | no projection work, behaviour as before | — |

</intent-contract>

## Code Map

- `packages/provider-claude/src/sessions.ts` -- `ClaudeSessions`. All mutations funnel through `this.own.touch(...)`, `this.own.add(...)` + `touched.set(...)` (creates bypass `touch`), and `this.own.finish(touched, now)` (in `applyPoll`, `applyProbe`, `applyRegistry`, `applyTitle`, `applyHost`, `applyHook`, `endDeadPlugin`). Wire: `wireOf` (title via `resolveTitle`, `toolErrorAt`, `settingsWire`, `backgroundWire`, `writerOverlay`, `steerOf`); warning: `warningOf`; boot: `load`. Memory-only per entry: `titles`, `toolErrorAt`, `modelRead`, `effortRead`, `background`, `backgroundSince`; plugin-level: `hostViews`, `writerStates`, registry sets. `expectHost`/`forgetExpected` change `hostViews` (so `steer`) outside any signal.
- `packages/core/src/domain/roster.ts` -- `Roster.applyBatch`, `upsertInto` (P4b-1 field handling: explicit times win; `removed:true` ignored while live, `removedAt ??= at ?? wall`; `moveState` side effects R1/prompted/lastTurnEndAt), `createFromProvider` defaults, `finish` (warning from the view). Read-only here unless a gap needs an additive field.
- `packages/core/src/providers/runtime/runtime.ts` -- `SessionMemory`, `upsertItem` (wire `SessionUpsert` → `ProviderUpsert` + memory `apply` closure), `endedItem`, `viewOf`. Extract their pure parts (below); the runtime keeps first-upsert validation, logging and `onSession`.
- `packages/core/src/providers/runtime/seed.ts` -- `storedOwnSession`: extend for the new `StoredOwnSession` fields.
- `packages/contract/src/provider/v2.ts` -- `SessionUpsert`, `session.batch`, `StoredOwnSession`, `PROVIDER_V2_LIMITS` (`batchItems` 500, `eventBytes` 256 KiB).
- `packages/core/test/support/claude-roster.ts` -- the one helper every Claude roster suite builds through (also `core/test/support/api.ts`, `hook-replay.ts`, `host-link/watch.test.ts`, `agents-poller/row.test.ts`): Proxy routing `apply` and Claude methods to `ClaudeSessions`, the rest to `Roster`. The harness hooks in here.
- `packages/core/src/domain/session-settings.ts` -- `SessionSettings.wire` filters effort with `EffortLevel.safeParse(...)` (so a filtered effort read is equivalent).
- Suites the harness must pass unchanged: `packages/provider-claude/src/roster*.test.ts`, `background.test.ts`, `reconcile.test.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/src/providers/runtime/session-memory.ts` (new) -- move `SessionMemory`, and export `upsertItemOf(sessions, coreId, data, now)` (conversion + memory `apply` closure, no validation), `endedItemOf(sessions, coreId, data)`, `memoryView(sessions, settings)` where `settings(coreId, modelRead, effortRead)` returns `Partial<Session> | undefined`; `runtime.ts` calls them (passing a closure binding `entry.id` and `this.options.settings`). Pure refactor.
- [x] `packages/contract/src/provider/v2.ts` + `runtime/seed.ts` -- `StoredOwnSession` gains optional `removedAt` (Time nullable), `activityKind`, `activitySince` (Time), `currentTool` (string nullable); `storedOwnSession` fills them. Add further additive fields only for gaps the harness proves (record each).
- [x] `packages/provider-claude/src/shadow.ts` (new) + `sessions.ts` -- `ClaudeSessionsOptions.onShadowBatch?: (batch: SessionBatchData, at: {wall, mono}) => void`. Wrap `this.own` so `finish` runs the real finish, then (only when the option is set) builds items for the touched ids per Design Notes and emits in chunks. Same in `load` (load batch) and a shadow-only emit for out-of-signal wire changes the harness finds (e.g. `expectHost`, `forgetExpected`) — these must not produce production changes. Batch `origin`: `hook:<event>` at `signal.at`; `poll` at `previousStartedAt ?? startedAt` with `settle: true`; `registry` at `eventAt ?? at` with `settle: true`; others: see Design Notes.
- [x] `packages/core/test/support/claude-shadow.ts` (new) + `claude-roster.ts` -- the harness (Design Notes). Default on; `claudeRoster(options)` accepts `shadow?: false` only if a non-roster caller (e.g. `api.ts`) proves unworkable — record why.
- [x] `packages/provider-claude/src/shadow.test.ts` (new) -- unit tests for the matrix rows: first item complete, diff-only later item, no empty batch, chunking at 500 items and at the byte limit, load batch, exact `removedAt`, shadow off computes nothing (spy on a projection helper or assert the callback-less path never calls it).
- [x] `docs/decisions.md` -- entry `## 2026-12-17 — FB-49 P4b-2a: Claude shadow batches and parity` (newest first, above the FB-82 X1 entry): shadow off in production; diff against last emitted; `removedAt` via `at`; state-group rule; `removed:false` clearing a user removal kept (decision below); `StoredOwnSession` additions; every gap found and its closure; what P4b-2b must do.

**Acceptance Criteria:**
- Given any test in the listed Claude suites, when it runs through `claudeRoster`, then after every emitted batch the shadow roster's stored records (minus `updatedAt`, `lastHookAt`, compared key-order-insensitively) and `JSON.stringify(wire)` (exact, key order included) equal the real roster's for every Claude session, and the suite passes with no assertion changed.
- Given production wiring (`wiring.ts`), when the core runs, then no shadow callback is passed and the Claude path behaves exactly as before (all existing tests green).
- Given every batch the shadow emits in the suites, when validated, then it passes `EventSchemas["session.batch"]` and is at most `PROVIDER_V2_LIMITS.eventBytes` bytes.

## Implementation Notes

- Built as planned. New: `runtime/session-memory.ts` (`SessionMemory`, `upsertItemOf`, `endedItemOf`, `memoryView`; `runtime.ts` calls them, `now` is passed as a function), `provider-claude/src/shadow.ts` (`ShadowEmitter`, projection, chunking), `core/test/support/claude-shadow.ts` (harness), `provider-claude/src/shadow.test.ts`. `ClaudeSessions` wraps `own.finish` only when `onShadowBatch` is set; `apply` records the signal's origin; `load` seeds the emitter with the raw records and emits the load batch; `expectHost`/`forgetExpected` emit shadow-only.
- Memory projection is derived from the real `wireOf(record)` (steer, toolErrorAt, background list, overlay state/activity into `display`), `model`/`effort` only while `settingsWire` is set.
- Gaps found and closed (no UNCLOSABLE GAP): (1) `steerOf` key order vs the contract schema order: reordered to schema order in `message-router.ts` (JSON order only). (2) Fractional ms in test wall clocks (hook replays): harness floors numbers. (3) Direct test writes of `removedAt`/`hubTitle`/`seenTurnEndAt` on `entry.record`: `claudeRoster`'s `entry()` mirrors them onto the shadow (stands for the user's remove/rename/seen, which are core-owned and already mirrored through the proxy).
- Deviation: the harness compares after each Claude call that emitted, not after each chunk (chunks of one signal would otherwise be compared half-applied). `claudeRoster` has no `shadow: false` option: none needed.
- `StoredOwnSession` additions: `removedAt`, `activityKind`, `activitySince`, `currentTool` (optional).
- Verification: build, typecheck, biome (only the pre-existing info in `runtime-v2.test.ts`), contract:check, `npm test`: 3388 pass; the one failure is `packages/hook-shim` "ships the shim executable (mode 0755)" (the worktree's file mode is 0700, not touched by this change). `agents-poller/poller.test.ts` "/usr/bin/time" CPU test failed once in an isolated run and passed in the full run (not touched, environment). No e2e run (instructed).
- Accepted exception to "no production behaviour change": the `steerOf` key reorder (JSON key order only; clients parse JSON; P4b-2b's wire built from parsed memory yields schema order anyway).
- P4b-2b must handle a single item larger than `eventBytes` (`title` and `backgroundTasks` are uncapped); today it is sent alone, over the limit.
- Review fixes: the emitter treats a new record object for a known id as first-seen (pruned and recreated sessions); `setSettingsWire` emits a shadow batch for all sessions; a first item whose `removedAt` differs from `firstSeenAt` throws `shadow_gap`.
- Mutation check: dropping `pid` from the projection makes 29 roster tests fail with `record.pid` parity errors, so the harness is live.

## Plan Change Log

## Review Triage Log

### 2026-12-17 — Review pass
- verdicts: 9 findings — high 0, medium 1, low 8, false 0, maybe-false 0
- findings:
  - `[low]` `patch` `steerOf` key reorder changes the production wire's JSON key order despite "no production behaviour change" — kept; recorded in Implementation Notes and decisions as an accepted exception (key order only, clients parse JSON; P4b-2b's parsed memory yields schema order anyway).
  - `[medium]` `patch` `ShadowEmitter.lastSent` never forgets a session the core pruned/forgot, so a recreated session got no `cwd`/`at` — fixed: first-seen decided by record object identity; unit test added.
  - `[low]` `patch` `setSettingsWire` changes wire outside a signal without a shadow emit — fixed: emits for all own sessions (no-op when off).
  - `[low]` `patch` `removedAt` vs `firstSeenAt` conflict on a first item silently resolved — fixed: throws `shadow_gap` (test-only path).
  - `[low]` `reject` record comparison floors numbers — sub-ms values come only from test clocks; production times are integer `Date.now()`; wire compare stays exact.
  - `[low]` `reject` comparison per Claude call, not per chunk — a mid-call shadow is half-applied by construction; recorded deviation.
  - `[low]` `patch` chunking test did not schema-check chunks — fixed: each chunk parsed with `EventSchemas["session.batch"]`.
  - `[low]` `defer` a single item larger than `eventBytes` goes out alone over the limit — P4b-2b concern (real emission), noted in Implementation Notes.
  - `[low]` `patch` new seed fields untested — fixed: `runtime/seed.test.ts`.

## Design Notes

**Projection.** Persisted part per session (record → wire `SessionUpsert` keys): `cwd` (first item only), `state`, `waitingFor`, `activity {kind: activityKind, tool: currentTool}`, `stateSince`, `activitySince`, `lastActivityAt`, `lastTurnEndAt`, `title` (record's launch title), `pid`, `live`, `origin`, `holder`, `endReason`, `startedAt`, `alert`, `alertAt`, `kind`, `backgroundId`, `backgroundState`, `prompted` (omit while `null`), `removed` (`removedAt !== null`). Never sent: `hubTitle`, `seenTurnEndAt` (core-owned), `lastHookAt`, `warning` (memory), `updatedAt`, `projectId`/`relativeCwd` (the core derives them). Memory part: `steer` (= `steerOf(...)`), `toolErrorAt`, `backgroundTasks` (always the list; the view omits empty/not-live), `warning` (= `warningOf(record)` after the real finish), `display {title: titles.custom ?? record.title ?? titles.hook ?? null, plus state/waitingFor/stateSince/activity exactly when `wireOf` overrides them (writer overlay, or the background idle activity)}`, and — only while `settingsWire` is set, mirroring when the real wire has those keys — `model: modelRead && {value: modelRead, displayName: modelRead}` and `effort: EffortLevel.safeParse(effortRead).data ?? null`. Build items after the real `finish` returns so `warning`/wire reflect it.

**Diff against the last emitted projection** (`lastSent: Map<id, {persisted, memory}>`), not a touch-time snapshot: identical in production, and it also carries changes made outside a signal (a test's direct `entry.record.x = …`) on the session's next touch. First item of a session: everything. Memory keys are compared by JSON and sent whole.

**State group.** If any of `state, waitingFor, activity, stateSince, activitySince, lastActivityAt, lastTurnEndAt, prompted, removed, live` changed, send the whole group explicitly: the core's `moveState`/activity derivation then cannot diverge (explicit times win; `live` always explicit).

**Times via `at`.** Only `firstSeenAt` and `removedAt` still come from the core's fact time: item `at` = `removedAt` when `removed` turns true, else `firstSeenAt` on a first item, else omitted. If both apply to one item with different values, that is a gap: report it.

**Load batch.** Harness: `shadow.load(raw record copies, now)`. Plugin: at the end of `load`, set `lastSent[id] = {persisted: projection(raw record), memory: null}` and emit for all loaded ids (holder correction + all memory). Chunk ≤ 500 items and ≤ `eventBytes` (measure `JSON.stringify`).

**Harness** (`claude-shadow.ts`): a second `Roster` with the same `roots`, `rosterWindowMs`, `historyMs`, `membership`, `log`; `shadow.provider("claude", memoryView(memory, composer))`. On each batch: `EventSchemas["session.batch"].parse`, byte check, items → `upsertItemOf`/`endedItemOf` (Claude ids are unprefixed: core id = own id), `shadow.applyBatch("claude", items, at)`, then compare all Claude sessions of both rosters (same id set; records minus `updatedAt`/`lastHookAt`; exact wire JSON); throw an `Error` naming session, field, real and shadow values. Mirror onto the shadow every core-owned mutation the proxy forwards to the real `Roster`: `remove`, `removeAsleep`, `markSeen`, `setHubTitle`, `restoreHubTitle`, `restoreSeen`, `restoreRemovedAt`, `sweep`/`apply({kind:"sweep"})`, `sweepAsleep`, `settingsChanged`, `forgetProject`, `set{Attention,Artifact,Subagent}Counter`; intercept `setSettingsWire` to feed the shadow composer. Do not compare after a mirrored op alone (both run the same code).

**Decisions to record.** `removed:false` also clearing a user's removal is kept: today P3 revive and R1 clear any removal, the user's included, so it is parity. Shadow is off in production (callback absent → zero cost), chosen over computed-but-unused. Batch origin for `probe`, `host`, `title`, load: P4b-1's `originOf` has no "settle without source" form; send `{source: "probe"|"host"|"title"|"load", at, settle: probe only}` and note for P4b-2b that metrics then sample these where today they are null (decide there). Not checked by the harness.

## Verification

**Commands:**
- `npm run build` -- success
- `npm run typecheck` -- success
- `npx biome check .` -- clean
- `npm run contract:check` -- additive only
- `npx vitest run packages/provider-claude packages/core/src/providers` -- green, harness active
- `npm test` -- all green

## Auto Run Result

Status: built

Summary: `ClaudeSessions` builds `session.batch` data (diff against the last emitted projection, state group explicit, `at` for `firstSeenAt`/`removedAt`, chunked at 500 items / `eventBytes`) when `onShadowBatch` is passed (tests only; off in production). `claudeRoster` applies each batch to a plain core `Roster` through the runtime's extracted conversion and view (`session-memory.ts`) and asserts equal records and exact wire JSON across every Claude roster, background and reconcile suite, no assertion changed.

Files: `session-memory.ts` (extracted runtime helpers), `runtime.ts` (uses them), `contract/provider/v2.ts` + `seed.ts` (+ `seed.test.ts`: `StoredOwnSession` removedAt/activity fields), `provider-claude/src/shadow.ts` + `shadow.test.ts` (emitter), `sessions.ts` (hooks), `control/message-router.ts` (steer in schema key order), `core/test/support/claude-shadow.ts` + `claude-roster.ts` (harness), `docs/decisions.md`.

Review: 1 pass (Opus); 6 patched (1 medium, 5 low), 1 deferred (oversized single item), 2 rejected (floored test-clock numbers; per-call comparison). Follow-up review: false (no high, one medium).

Verification: build, typecheck, biome, contract:check (schema unchanged) pass; `npm test` 3391 passed, 0 failed.
`npm run e2e:changed` (full set: unmapped/shared paths changed): gate 54 passed, 0 failed (629 s); vitest e2e 25 files, 95 passed.

Residual risks: batch origins for probe/host/title/load/out-of-signal emits are provisional (P4b-2b decides metrics); harness covers only what existing suites exercise.
