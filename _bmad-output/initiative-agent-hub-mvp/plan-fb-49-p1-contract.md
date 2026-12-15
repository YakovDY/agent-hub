---
title: 'FB-49 P1 — Contract: provider API v2 subpath + additive API v1 changes'
type: feature
ticket: ''
created: '2026-12-15'
status: built
baseline_revision: '13125c502ecae31af801d2756dca8ce9127f4e08'
route: full
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: true
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** FB-49 needs a complete provider plugin protocol (API v2) and the API v1 shapes the web will use for providers, usage limits, context fill and agent choice; today the contract only has the watch-only `provider` v1 subpath.

**Approach:** Add `@agent-hub/contract/provider/v2` (zod schemas + types for envelope, manifest, capabilities, ops, events, limits, error codes, plus the tiny `defineProvider()` helper) and additive API v1 schemas (`providers.ts`), registered in `v1Schemas`; regenerate `schema/v1.json` with `contract:check`. Nothing in core/web uses them yet.

## Boundaries & Constraints

**Always:** Follow the design sections "Provider API v2", "Usage limits", "Context-window fill", "Launch…", "Contract changes". Every v1 change additive (new optional fields, new schemas, appended enum/const entries). v2 schemas are JSON-only (no `Date`, functions, transforms or defaults) so input = output. Shapes used by both the API and v2 (capabilities, texts, notices, usage, context, option descriptors) are defined once in `src/v1/providers.ts` and imported by v2. English comments in the existing style (short doc comment per schema naming the AD).

**Never:** Edit `src/provider/v1.ts` (frozen). Add v2 schemas to `v1Schemas`. Touch `packages/core`, `packages/web`, `packages/cli`, session host or e2e (runtime is P2, splits P3a/b, web P7, reference plugin/docs P9, CLI P10). No new API error codes (design keeps today's). No admin-socket shapes (P2).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Old snapshot | `Snapshot` without `providers`, `Session` without `context` | parses | — |
| Old launch body | `sessions.launch` with `permissionMode`, no `provider`/`options` | parses unchanged | — |
| Manifest ok | Claude-like manifest, `api: 2`, 4 markers | `Manifest.parse` ok | — |
| Bad manifest | id `Claude`, 17 markers, a text > 160 chars, `api` missing | rejected | zod error |
| Partial upsert | `{sessionId, title: null}` | parses; absent ≠ null preserved | — |
| Usage too big | 7 sections or 13 rows or label > 12 chars | rejected | zod error |
| Unknown op | `defineProvider` gets `op: "x.y"` with no handler | result `{ok:false, code:"unknown_op"}` | — |
| Handler throws `ProviderError("busy")` | op handler | result `{ok:false, code:"busy", message, details?, retryable?}` | other throws → code `internal` |

</intent-contract>

## Code Map

- `packages/contract/src/provider/v1.ts` -- frozen v1; copy its `ProviderId` / own-session-id regexes into v2 (do not import-edit v1).
- `packages/contract/src/v1/{sessions,steer,commands,events,snapshot,project-models,session-commands,attention,watchdog,uploads}.ts` -- shapes to reuse: `SessionState`, `ActivityKind`, `Origin`, `Holder`, `EndReason`, `BackgroundTask`, `SessionModel`, `SteerCapabilities`, `ConversationPage`, `ConversationOutline`, `SessionCommands`, `ProjectModels`, `EffortLevel`, `AttentionSuggestion`, `AttentionQuestion`, `SubagentShape`, `SubagentEndReason`, `UploadId`, `UploadKind`, `Time`.
- `packages/contract/src/v1/index.ts` -- re-exports + `v1Schemas` map (append new schemas).
- `packages/contract/package.json` `exports` -- add `./provider/v2` like `./provider`.
- `packages/contract/scripts/contract-check.ts` -- run via `npm run contract:check`; it rewrites `schema/v1.json` (commit it).
- `packages/contract/test/*.test.ts` -- test style (vitest, plain parse assertions).

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/providers.ts` -- new: `ProviderCapabilities` (keys exactly as the design's capability block; `sessions: z.literal(true)`, rest optional), `TextCode` (`^[a-z0-9][a-z0-9_.-]{0,63}$`), `TextCatalogue` (record code → `{en, uk?}`, strings ≤ 160, ≤ 500 entries), `ProviderNotice {code, tone: info|warn|error, args?: record<string,string>}`, `ProviderState`, `ProviderInfo {id, name, version, state, capabilities, texts, notices[]}`, `OptionDescriptor` (discriminated on `kind`, one branch `choice` per design), `UsageRow` (text/bar/note), `UsageSnapshot` (design shape; `indicator` optional, ≤ 6 sections, ≤ 12 rows, label ≤ 12, strings ≤ 160, pct 0..100), `SessionContext {usedTokens, limitTokens, pct, approximate, at}`, `ContextCategory {id, label, tokens, kind: used|free|buffer}`, `SessionContextDetail {categories[]}`, `LaunchCandidate {provider, available, reasonCode?: string|null, markersMatch, options[]}`, `ProjectLaunch {providers[]}`, event data `ProviderUpdatedData {provider: ProviderInfo}`, `ProviderUsageData {provider, usage: UsageSnapshot|null}`, command `ProvidersRefreshUsage {provider}` + `ProvidersRefreshUsageAccepted {usage|null}` -- one home for shapes shared by API and v2.
- [x] `packages/contract/src/v1/{snapshot,sessions,commands,events}.ts` -- `Snapshot.providers?: ProviderInfo[]`; `Session.context?: SessionContext|null`; `SessionHistoryItem.provider?: string`; `SessionsLaunch.provider?` (ProviderId regex) and `.options?: record<string,string>`; `SessionsContinue.options?`; `CommandNames.providersRefreshUsage`; `EventTypes.providerUpdated: "provider.updated"`, `providerUsage: "provider.usage"`; doc comments name routes `GET /api/v1/providers/{id}/usage`, `GET /api/v1/sessions/{id}/context`, `GET /api/v1/projects/{id}/launch`, `?provider=` on `/models` and `/commands`, and that `permissionMode` is an alias of `options.permissions`. Watch import cycles (`providers.ts` must not import `sessions.ts` if sessions imports it; put `SessionContext` where it avoids a cycle).
- [x] `packages/contract/src/v1/index.ts` -- export the new names; append them to `v1Schemas`.
- [x] `packages/contract/src/provider/v2.ts` -- new subpath: `PROVIDER_API = {min:1,max:2}`, `PROVIDER_V2_LIMITS` (eventBytes 256 KiB, resultBytes 8 MiB, eventsPer10s 1000, storageValueBytes 16 KiB, storageBytesPerPlugin 1 MiB, storageKeysPerPlugin 10000, projectMarkers 16, contextMinIntervalMs 10000, usageRefreshMinIntervalMs 30000), `OP_TIMEOUT_MS` (design column; null where a plugin option decides), `ProviderErrorCodes`, `Manifest`, `ProviderPackageMeta` (package.json `agentHub` block), op arg/value schemas in `OpSchemas`, note schemas in `NoteSchemas`, event schemas in `EventSchemas`, envelope messages (`OpMessage`, `NoteMessage`, `HelloMessage`, `ResultMessage` ok/fail, `EventMessage`, `CoreToPlugin`, `PluginToCore`), helper types `OpName`, `OpArgs<O>`, `OpValue<O>`, `EventName`, `EventData<E>`, `NoteName`, `NoteArgs<N>`, and the runtime `ProviderError`, `ProviderChannel`, `ProviderModule`, `defineProvider()`.
- [x] `packages/contract/package.json` -- export `./provider/v2` (development/types/default).
- [x] `packages/contract/test/fixtures/provider-v2.ts` -- a full Claude-like manifest and a minimal one, a two-window `UsageSnapshot`, a `SessionContext` -- reused by the tests (P7 builds its own web fixtures from these types).
- [x] `packages/contract/test/provider-v2.test.ts` -- matrix rows for manifest, upsert, events, usage limits, envelope; `defineProvider`: hello on connect, op dispatch ok, `unknown_op`, `ProviderError` mapping, other throw → `internal`, notes dispatched, `ctx.emit` sends `{t:"event"}`, every message survives `JSON.parse(JSON.stringify())` unchanged.
- [x] `packages/contract/test/providers-api.test.ts` -- old snapshot/session/launch/continue bodies still parse; new fields parse; `ProjectLaunch`, `ProviderInfo`, event data, refresh command; `v1Schemas` holds the new names and no v2 name.
- [x] `packages/contract/schema/v1.json` -- regenerated by `npm run contract:check` (additive only).

**Acceptance Criteria:**
- Given the branch, when `npm run contract:check` runs, then it exits 0 and `schema/v1.json` contains `ProviderInfo`, `UsageSnapshot`, `SessionContext`, `ProjectLaunch` and `Snapshot.properties.providers`, with no breaking change reported.
- Given a module importing `@agent-hub/contract/provider/v2`, when `npm run build` and `npm run typecheck` run, then they pass and `dist/provider/v2.{js,d.ts}` exist.
- Given the repo, when `npm test` and `npx biome check .` run, then both pass with the new tests included.

## Implementation Notes

- Implemented by a Sonnet subagent; the orchestrating session then made `session.setModel` args/value nullable with `SessionModel` (the core can no longer resolve "default" itself), pointed the fixture at the v2 `Manifest` type (contract tests are outside `tsc -b`; checked with a temporary tsconfig over `src`+`test`), and added the `docs/decisions.md` entry "FB-49 P1: provider API v2 contract details".
- `attention.open` suggestions are defined inline (v1 `AttentionSuggestion` has a `.default()`, v2 is JSON-only).
- `OP_TIMEOUT_MS` is `null` for ops timed by a plugin option or their own budget; `ProviderErrorCodes` adds `lock_held`, `prepare_failed`, `internal`.

## Plan Change Log

## Review Triage Log

### 2026-12-15 — Review pass
- verdicts: 9 findings — high 0, medium 4, low 4, false 1, maybe-false 0
- findings:
  - `[medium]` `[patch]` defineProvider op/note lookup reaches `Object.prototype` (`constructor` answered ok) — `Object.hasOwn` lookup + test.
  - `[medium]` `[patch]` a throwing `channel.send` in the result callback becomes an unhandled rejection and no result — chain ends in `.catch` that sends `internal` once + test.
  - `[medium]` `[patch]` `Manifest.api` rejects `api: 3` at schema level, hiding `api_unsupported` — any positive int or `{min,max}` with `max >= min` + tests.
  - `[low]` `[reject]` `version` not checked as semver — FB-64 drift checks (later) own the semver parse; the field stays a bounded string.
  - `[low]` `[patch]` `?provider=` route docs missing on `/commands` and `/models` — comments added in `session-commands.ts` and `project-models.ts`.
  - `[false]` `[reject]` `providersRefreshUsage` inserted mid-object in `CommandNames` — key order of a const map is not part of the wire or of `schema/v1.json`; nothing is removed or narrowed.
  - `[low]` `[patch]` round-trip test normalised messages instead of asserting — helper asserts `toStrictEqual` on every sent message.
  - `[low]` `[patch]` old `sessions.continue` body untested — case added.
  - `[medium]` `[patch]` contract decisions beyond the design not in `docs/decisions.md` — entry added.

## Design Notes

Decisions beyond the design (record them as code comments where they bind):
- `UsageSnapshot.indicator` optional: the design allows an account-only snapshot ("indicator absent → the web shows nothing").
- `attention.answer` args mirror API `AttentionAnswer`: `{key, behavior: allow|deny, message?, answers?, suggestionId?, updatedInput?}` (the design's `decision?` = `behavior`).
- `session.upsert.state` takes the full `SessionState`; `ended`/`asleep` normally via `session.ended`. Nullable-optional fields: title, waitingFor, pid, activity, model, effort, context, toolErrorAt, endReason, warning, holder untouched (not nullable).
- `history.list` items: `HistoryEntry {sessionId, cwd, title|null, state: asleep|ended, lastActivityAt, createdAt|null, gitBranch|null}`; the core derives project, relativeCwd, removed, origin.
- Op attachments: `DeliveredAttachment {uploadId, name, kind, mime, bytes, path (absolute, in the hub's upload store), expiresAt}`.
- `commands.list` args: union `{sessionId}` | `{projectRoot}`.
- `legacyConfigKeys`, `firstParty`, `required`, `unprefixedIds` live in the package.json `agentHub` block (`ProviderPackageMeta`), read before the module loads; `projectMarkers` in the manifest.
- `defineProvider(def)` → `ProviderModule {api: 2, connect(channel)}`; `def = {manifest, ops?: Partial<{[O in OpName]: (args, ctx) => value | Promise<value>}>, notes?: Partial<…>}`; `ctx = {emit(ev, data)}`; on `connect` sends `hello`. No validation inside the helper (the core validates in P2). ~60 lines.

Golden example:
```ts
export default defineProvider({
  manifest: { id: "demo", name: "Demo", version: "0.1.0", api: 2, agent: { name: "demo" },
              capabilities: { sessions: true }, texts: {} },
  ops: { reconcile: async () => ({ poll: "ok" }) },
});
```

## Verification

**Commands:**
- `npm run contract:check` -- expected: exit 0, "wrote … (additive changes only)" once, then "schema unchanged"
- `npm run build && npm run typecheck` -- expected: exit 0
- `npx biome check .` -- expected: no errors
- `npx vitest run packages/contract` then `npm test` -- expected: all pass

## Auto Run Result

Status: built

- Summary: new subpath `@agent-hub/contract/provider/v2` (envelope, manifest incl. `projectMarkers`, capabilities, op/note/event schemas, limits, timeouts, error codes, `ProviderPackageMeta`, `defineProvider()`), additive API v1 shapes in `v1/providers.ts` and new optional fields (`Snapshot.providers`, `Session.context`, `SessionHistoryItem.provider`, launch/continue `provider`/`options`, `providers.refreshUsage`, events `provider.updated`/`provider.usage`); `schema/v1.json` regenerated additive-only.
- Files: `packages/contract/src/provider/v2.ts` (new), `packages/contract/src/v1/providers.ts` (new), `v1/{commands,events,index,sessions,snapshot,session-commands,project-models}.ts`, `package.json` (export), `schema/v1.json`, tests `test/provider-v2.test.ts`, `test/providers-api.test.ts`, `test/fixtures/provider-v2.ts`, `docs/decisions.md`.
- Review: 7 patched (4 medium incl. the decisions entry, 3 low), 2 rejected (semver low; key order false), 0 deferred.
- Follow-up review recommendation: true by the workflow rule (4 medium patched); named risk: the new `defineProvider` error paths. Not run: the orchestrator allows a second pass only after a high finding.
- Verification: `contract:check` exit 0 (schema unchanged after the first write), `npm run build` 0, `npm run typecheck` 0, `npx biome check .` clean, contract vitest 91/91; full `npm test` 3059 passed, 3 failed — environment only: `hook-shim` mode 0700 (worktree checked out under umask 077) and two timing tests in `web/src/api/events.test.ts` that pass alone (10/10).
- e2e: `npm run e2e:changed -- --since 13125c5` selected the full set (contract is a shared building block): gate groups E01–E04, E06 54/54 passed in 620 s, vitest e2e 24 files / 66 tests passed.
- Residual risks: P2 may still adjust op shapes (additive only inside v2); `defineProvider` validates nothing by design.
