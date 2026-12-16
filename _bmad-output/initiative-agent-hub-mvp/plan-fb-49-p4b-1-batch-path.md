---
title: 'FB-49 P4b-1: provider contract additions and the core batch path'
type: feature
ticket: ''
created: '2026-12-16'
status: done
baseline_revision: '2e03b02a0993331b56406b40e5bc05af08b90940'
route: full
route_source: auto
risk: medium
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/design-fb-49-p4b-sessions-upsert.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** API v2 `session.upsert` cannot carry what Claude writes (alert, kind, background ids, prompted, ghost removal, explicit times, shown-never-stored overlay), one signal cannot be one commit and one metrics origin, and a plugin cannot see its stored sessions.

**Approach:** Additive contract and core only (design `design-fb-49-p4b-sessions-upsert.md`, story P4b-1, sections 2.1-2.3): extra optional `session.upsert` fields, memory-only `display`, event `session.batch`, note `sessions.seed`, `Roster.applyBatch`, runtime/main handling. Claude is NOT switched (that is P4b-2b).

## Boundaries & Constraints

**Always:** API v1 `Session` byte-identical (`npm run contract:check` passes). Absent new fields keep today's P2 derivation exactly (reference plugin, v1 adapter, existing tests unchanged in behaviour). Explicit time fields win over derived ones. Everything JSON-only; times on the wire are ISO `Time`, in `ProviderUpsert` epoch ms. English code/comments.

**Never:** touch `packages/provider-claude` behaviour, `ClaudeSessions`, the `registerView` exception for Claude, hosts/census storage (P4b-3), `docs/pause-status.md`, `docs/backlog.md`. No new third-party deps.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected | Error Handling |
|---|---|---|---|
| Batch of N upserts/ended | one `session.batch` event, 3 sessions | one `roster.applyBatch` call, one transaction and one `commitChanges` with one origin; one event against the flood counter | n/a |
| Batch origin | `origin {source:"hook:Stop", at}` | metrics origin source `hook:Stop`, sourceAt = at | settle:true while reconciling: source `reconcile` |
| Explicit times | upsert with `stateSince`, `activitySince`, `lastActivityAt`, `lastTurnEndAt`, `at` | stored as given; `at` replaces receive time for derived times | absent: P2 derivation |
| New fields stored | `alert`, `alertAt`, `kind`, `backgroundId`, `backgroundState`, `prompted` | written to the record, nullable ones clearable by `null` | n/a |
| Removed flag | `removed:true` on a not-live session | `removedAt` set, one `removed aged_out` change if it was in roster; `removed:false` clears it; `removed:true` on a live session is ignored | n/a |
| Display overlay | `display {title,state,waitingFor,stateSince,activity}` | wire shows them, record never stores them; title = `hubTitle ?? display.title ?? record.title`; `display:null` clears | n/a |
| Empty backgroundTasks | `backgroundTasks: []` or not live | key omitted from the wire | n/a |
| Invalid item in batch | schema violation or >500 items | whole event dropped with `provider_event_invalid` (once) | n/a |
| Seed | plugin with stored sessions | `sessions.seed` chunks of <=500 (`done` on the last, one empty chunk with `done:true` when none) sent after `welcome`, before `prepare` (inline) / before `start` (worker); own unprefixed ids; persisted metadata only (no hubTitle, no seen marks) | plugin ignoring it is unaffected |

</intent-contract>

## Code Map

- `packages/contract/src/provider/v2.ts` -- `SessionUpsert` (extend), `EventSchemas` (add `session.batch`), `NoteSchemas` (add `sessions.seed`), new schemas `SessionDisplay`, `StoredOwnSession`; limit `batchItems: 500`.
- `packages/core/src/domain/roster.ts` -- `ProviderUpsert` (extend), `ProviderView.wire` (unchanged signature), `upsert`/`ended` (extend; explicit times, new fields, `removed`), new `applyBatch(provider, items, at)` sharing one `TouchedSessions` and one `finish`, new `recordsOf(provider)` for the seed. `createFromProvider` defaults stay.
- `packages/core/src/providers/runtime/runtime.ts` -- `SessionChange` (add `batch` kind), `apply` (case `session.batch`), `applyUpsert` (map new fields to `ProviderUpsert`; keep `display` in `entry.sessions` memory), `viewOf` (display overlay, title composition, omit empty `backgroundTasks`, optional settings composition), seed sender (`RuntimeOptions.seed`), `countEvent` already counts one per message.
- `packages/core/src/domain/metrics/index.ts` -- `MeasuredSignal` (add `source?`, `settle?`), `originOf` (case `batch`).
- `packages/core/src/main.ts` -- `onSession` handles `batch` via `roster.applyBatch` + `commitChanges(sink, {kind:"batch", source, settle, at}, ...)`; pass `seed` to the runtime from `roster.recordsOf`.
- `examples/provider-reference/plugin.ts` -- emit one `session.batch` where several sessions change at once (e.g. a new note/agent event that lists sessions) and handle `sessions.seed` (store the seeded ids and report them in a diagnose or storage key the e2e can read).
- `e2e/src/providers.e2e.test.ts` -- one batch step, one seed step (run: `AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/providers.e2e.test.ts`).
- Tests to extend: `packages/contract/test/provider-v2.test.ts`, `packages/core/src/providers/runtime/runtime-v2.test.ts`, `runtime-inline.test.ts`, a roster test for `applyBatch`/new fields (find the existing roster provider-upsert tests with `grep -rn "roster.upsert" packages/core`).

## Tasks & Acceptance

**Execution:**
- [ ] `v2.ts` -- add to `SessionUpsert`: `at` (Time), `stateSince`, `activitySince`, `lastActivityAt` (Time), `lastTurnEndAt` (Time nullable), `alert` (string nullable), `alertAt` (Time nullable), `kind` (string nullable), `backgroundId`, `backgroundState` (string nullable), `prompted` (boolean), `removed` (boolean), `display` (`{title?: string|null, state?: SessionState, waitingFor?: string|null, stateSince?: Time, activity?: {kind, tool:string|null, since: Time}} | null`). Add `session.batch` `{origin?: {source (max 64), at: Time, settle?: boolean}, items: array max 500 of `{upsert: SessionUpsert}` or `{ended: ...}`}` (reuse the `session.ended` shape). Add note `sessions.seed {sessions: StoredOwnSession[] (max 500), done: boolean}`; `StoredOwnSession`: sessionId, cwd, title, origin, kind, state, stateSince, waitingFor, live, pid, holder, endReason, startedAt, lastActivityAt, lastTurnEndAt, alert, alertAt, backgroundId, backgroundState, prompted, firstSeenAt (Time/nullable as fit).
- [ ] `roster.ts` -- implement the new `ProviderUpsert` fields in `upsert` (explicit times override derivation after the derived pass; `at` replaces `now` for derived times), `removed` handling, `applyBatch`, `recordsOf`.
- [ ] `runtime.ts` + `metrics/index.ts` + `main.ts` -- batch event, origin to metrics, `display` memory and wire overlay, empty-list rule, seed sender in chunks, optional `RuntimeOptions.settings?: (provider, coreSessionId, modelRead: string|null, effortRead: string|null) => Partial<Session>` composing model/effort/effortSource over the memory ones when present (unused until P4b-2b).
- [ ] reference plugin + e2e + unit tests as listed above.

**Acceptance Criteria:**
- Given a v2 plugin emitting one `session.batch` of three sessions, when the core applies it, then exactly one DB transaction and one `commitChanges` happen, events publish once per changed session, and the flood counter advances by one.
- Given an upsert without any new field, when applied, then the record and wire equal what the pre-change code produced (all existing tests pass unmodified).
- Given `display.title`, when no `hubTitle`, then the wire title is the display title while `record.title` is unchanged; with `hubTitle` the hub title wins.
- Given a plugin with stored sessions, when the core boots it, then `sessions.seed` arrives before `prepare` (inline) with those sessions, in chunks of at most 500, last chunk `done:true`.
- `npm run contract:check`, build, typecheck, `npx biome check .` and the full `npm test` pass.

## Implementation Notes

## Plan Change Log

## Review Triage Log

## Design Notes

Seed rows come from `roster.recordsOf(provider)` mapped to `StoredOwnSession` with the provider prefix stripped (`runtime.ownSessionId`). `session.batch` is validated whole; per-item apply order is the array order; an `ended` item and an `upsert` item for one session in one batch both run through the shared touched map. Keep the old single `session.upsert`/`session.ended` events working exactly as before (they may now share the new field handling).

## Verification

**Commands:**
- `npm run build` -- success
- `npm run typecheck` -- success
- `npx biome check .` -- clean
- `npm run contract:check` -- additive
- `npm test` -- all green
- `AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/providers.e2e.test.ts` -- green

## Auto Run Result

Status: done

Review (one Opus pass): no HIGH. Patched: view key order (`steer` last, as Claude's wire), same-batch follow-up item for a session placed earlier in the batch, `removedAt` uses the fact time. Deliberate behaviour change: an empty or not-live `backgroundTasks` is omitted from the wire (plan matrix). Left for P4b-2a: `StoredOwnSession` lacks `removedAt` and the activity fields, and `removed:false` clears a user's removal too (decide: seed `removedAt` or restrict); batch `origin.source` is not namespaced per provider.
