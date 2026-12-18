---
title: 'FB-49 P4b-3: hosts and the hook census in plugin storage'
type: refactor
ticket: ''
created: '2026-12-18'
status: built
baseline_revision: '6ab5cb2be1a4135a20581d23616ffa33318b4a47'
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
warnings: [oversized]
deferred:
  - summary: >-
      One-shot marks (`removed: false`, `workedAt`) are lost on a re-send when a second batch for the session was emitted before the note arrived.
    evidence: |-
      `BatchEmitter` keeps the marks of the last sent item only; two host frames in one socket chunk emit two batches in one synchronous run. Needs a throwing core item as well.
    location: >-
      packages/provider-claude/src/batch.ts
    severity: low
---

<intent-contract>

## Intent

**Problem:** The Claude plugin writes the core's `hosts` table and `meta.hook_field_census` directly, and the core reads `hosts` in three places; that breaks AD-104/AD-105 and keeps boundary check 4 an `it.todo`. Also, a `session.batch` the core failed to apply counts as sent, so the update is lost.

**Approach:** Migration 0025 copies open hosts and the census to `provider_state('claude', …)`; the plugin reads and writes them only through its own storage (`welcome.storage`, `storage.put`, `storage.delete`); the core's readers are replaced; check 4 becomes a ratchet test; the core asks for failed sessions again with a one-way note.

## Boundaries & Constraints

**Always:** The user upgrades with session hosts running: a host started by the previous build relinks (holder `host`, live, steerable) and is never orphaned or killed. Migration is forward-only, drops nothing, and can run again on a store put back to `user_version` 24. FB-88 removals survive a relink. Contract changes are additive v2 (`npm run contract:check`). Storage stays metadata only (AD-105). Existing assertions keep their meaning: only how a test reads a host row or the census may change, except the retention and ghost cases whose rule moves (the migration test takes them over). `umask 022`.

**Never:** Drop `hosts` or the meta key (cleanup migration after the epic gate). Move other plugin data (`swttch_*` meta, attention, watchdog, metrics). Touch P11's parts: `packages/session-host`, `host-link/link.ts`, `packages/contract/src/host`, web chat. Make the settings composition generic (Design Notes). Edit `docs/pause-status.md` or `docs/backlog.md`. Touch `~/.agent-hub`. Use `git stash`. Merge or push.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Upgrade, host running | v24 store, open `hosts` row, live host | key `host/<id>` `{hostPid, claudePid, socketPath, origin, startedAt}`; session held, then relinked | — |
| Upgrade, host died while down | v24 store, open row, no process | session asleep, key deleted (`vanished`) | — |
| Ended rows | v24 store, `ended_at` set | not copied; session gets `prompted = 1` | — |
| Ghost rule | `prompted` NULL or 0 with any `hosts` row | backfilled to 1, so `removePromptlessGhosts` keeps it | — |
| Census | v2 or E01 array shape in meta | same JSON under `hookFieldCensus` | invalid JSON: not copied |
| Second run of 0025 | store reset to 24, keys already there | the table's open rows replace their keys; no failure | — |
| Seed cleanup | key `host/X`, X not in the seed | key deleted at `prepare` | — |
| Malformed key | `host/X` with a wrong value | ignored and deleted at `prepare` | — |
| Host ends while core shuts down | after `mute()`, before `stop()` | `storage.delete` still applied and flushed | — |
| Batch item throws in the core | one of several items | the others commit and publish; the plugin gets `sessions.resend` with the failed id and sends it whole | a second failure in a row is not asked for again |

</intent-contract>

## Code Map

- `packages/core/migrations/` -- last is 0024 (`user_version` 24); 0024 made `provider_state` (no size check in SQL; the runtime enforces 16 KiB a value, 1 MiB and 10 000 keys a plugin in `storagePut`). `hosts` in 0002, census in `meta.hook_field_census`.
- `packages/core/src/store/hosts.ts` -- `insertHost/endHost/getHost/openHosts`; delete the file. Users: `provider-claude/src/wiring.ts` (load, `endHostRow`, watcher `openHosts`), `control/launcher.ts` (~709 insert, ~876 end), `core/src/main.ts` (uploads `isLive`), `core/test/support/api.ts`, `core/test/api/{continue,steer}.test.ts`, `core/src/store/sessions.test.ts`.
- `packages/core/src/store/{retention,sessions}.ts` -- the `hosts` delete (and `RETENTION.hostsMs`); the `NOT EXISTS hosts` clause and its doc comment.
- `packages/core/src/providers/runtime/runtime.ts` -- `onMessage` (`lastBatch` rule after `mute`), `onEvent` (catch, `provider_event_failed`), `applyBatch`, `sendNote`, `storagePut/Delete`, `flushStorage`.
- `packages/core/src/domain/roster.ts` -- `applyBatch`: a throw skips `finish`, leaving earlier items changed in memory but never stored or published.
- `packages/contract/src/provider/v2.ts` -- `NoteSchemas` (~394); `defineProvider` ignores notes with no handler.
- `packages/provider-claude/src/plugin.ts` -- `welcome` note (gets `storage` before the seed and `prepare`), `context.emit`; `wiring.ts` -- `ClaudePluginEvents`, `claude.load(...)`, `HookCensus(db, log)`.
- `packages/provider-claude/src/{batch,sessions}.ts` -- `BatchEmitter` (`lastSent`, marks `unremove`/`workedAt` cleared by `accepted`), `emitIds`.
- `packages/provider-claude/src/host-link/watch.ts` -- already takes `endHost`/`openHosts` as callbacks; only comments change.
- `packages/core/test/outlive-e2e.test.ts` -- spawned core, real hosts, fake CLI, `kill -9` and restart; reads the `hosts` table.
- `packages/core/src/boundary.test.ts` -- `KNOWN_NAMES` (has `store/hosts.ts`), check 4 part and `it.todo`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/migrations/0025-fb49-p4b-plugin-storage.sql` -- upsert open hosts (`json_object`) and the census (`json_valid` only) into `provider_state`; `prompted = 1` for sessions with any `hosts` row and `prompted IS NOT 1`. Update the version and table expectations that name 24.
- [x] `packages/core/src/store/migrate.test.ts` -- build a real v24 store (migrations dir with 0001–0024), fill it, open with the current code: every matrix row on migration, `hosts`/meta unchanged, ghost rule keeps hosted sessions, second run after `PRAGMA user_version = 24`.
- [x] `packages/provider-claude/src/storage.ts` (+ test) -- `PluginStorage {get, keys(prefix), put, delete}` over a local map filled from `welcome.storage` (reads see own writes at once); writes also emit `storage.put`/`storage.delete`. Export an in-memory variant for tests.
- [x] `packages/provider-claude/src/host-store.ts` (+ test) -- host records over `PluginStorage`: put, get, end (delete), open (valid ones, oldest first), `keepOnly(sessionIds)` (also drops malformed keys).
- [x] `packages/provider-claude/src/{plugin,wiring}.ts`, `control/launcher.ts`, `hook-ingress/census.ts`, `sink.ts`, `host-link/watch.ts` -- use them instead of `db`; at `prepare`, `keepOnly` the seed's ids before `claude.load`; log `host_record_ended {sessionId, reason}` (the reason was a column). The census keeps its JSON shape (an object value, not a string).
- [x] `packages/core/src/main.ts`, `store/retention.ts`, `store/sessions.ts`, remove `store/hosts.ts` -- `isLive: record.live || holder === "host"`; drop the two clauses; fix their tests and the API test harness.
- [x] `packages/core/src/providers/runtime/runtime.ts` -- an inline plugin's `storage.put`/`storage.delete` also apply between `mute()` and `stop()`.
- [x] re-send: `contract/provider/v2.ts` note `sessions.resend {sessionIds: OwnSessionId[] (1..batchItems)}`; `Roster.applyBatch` isolates a throwing item, always finishes, and reports failed ids (`onError` callback); `onSession` may return failed core ids; the runtime asks with the note for those (all of the batch's ids when `onSession` throws), once per session until an apply of it succeeds, never while stopping or muted; `ClaudeSessions.resend(ids)` sends full items with the marks of the last sent item; tests at each layer; `docs/providers.md` row.
- [x] `packages/core/src/boundary.test.ts` -- replace the `it.todo` with a ratchet like checks 1 and 2: `KNOWN_CLAUDE_IMPORTS` lists the core modules non-test files of the package still import; a new one fails, a stale entry fails; `store/hosts` and relative imports into `packages/core` are refused outright. Remove `store/hosts.ts` from `KNOWN_NAMES`.
- [x] `packages/core/test/outlive-e2e.test.ts` -- read keys instead of rows; add the upgrade case: after `kill -9`, turn the store back into v24 (open rows into `hosts` from the keys, keys deleted, `user_version` 24) with one running idle host whose session the user removed, one running waiting host, one dead; restart; the running ones relink, the removal holds, the dead one is asleep and its key gone.
- [x] `docs/decisions.md` -- entry at the top dated 2026-12-18: keys, migration and real rollback steps, replaced readers, re-send, check 4 as a ratchet and what is left, settings composition left and why, what the cleanup migration drops.

**Acceptance Criteria:**
- Given a store and a running host made by the previous build, when the new core starts, then the session is live with holder `host` and takes a message.
- Given that migrated store put back to `user_version` 24, when the previous build starts, then it boots and the running host relinks.
- Given the package sources, when the boundary test runs, then no `it.todo` is left and a new core import in the Claude package fails it.

## Implementation Notes

- Schema facts: the store was at `user_version` 24 (now 25). `provider_state` has no size check in SQL; the runtime refuses a put over 16 KiB a value, 1 MiB or 10 000 keys a plugin.
- `host_row_failed` is now `host_record_failed`; the end reason is logged (`host_record_ended`), no longer stored.
- Real two-build check (2026-12-18, temp home, fake CLI, production `dist` of 6ab5cb2 and of this branch, real session hosts): previous build started two hosts, one session removed by the user; this build migrated 24 to 25, relinked the host with the same pid, took a message (200), kept the removal; the previous build refused the v25 store with exit 78; after `PRAGMA user_version = 24` it booted, relinked both the old host and one started by this build, messages 200, removal kept; this build upgraded the same store again and relinked both.

## Plan Change Log

## Review Triage Log

### 2026-12-18 — Review pass
- verdicts: 10 findings — high 0, medium 4, low 6, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` a throw inside `finish` loses the whole batch and the re-send then finds no difference — `finish` is guarded per session; a failed session is remembered (`Roster.unsent`) and its next touch always counts as a change; tested with a failing wire.
  - `[low]` `[patch]` the runtime's catch comment names a refused commit, which `commitChanges` handles itself — comment fixed.
  - `[medium]` `[patch]` a failed item could go out half applied — the failed session leaves the batch and goes out only with its re-send; the test now checks the exact ids.
  - `[medium]` `[patch]` a re-sent removal carried the first-seen time — it carries `removedAt`; tested.
  - `[low]` `[defer]` a second batch emitted before the note arrives replaces the one-shot marks — needs a throwing item and two frames in one socket chunk; the fix would add a time window or acknowledgements for a removal the user can undo by a prompt.
  - `[medium]` `[patch]` the upgrade test does not send a message — it now does, to the relinked removed session.
  - `[low]` `[patch]` the relink of the removed host was not proven — the test waits for the second `core_connected` in the host's log.
  - `[low]` `[patch]` the ghost rule was not run on a migrated store — added to `migrate.test.ts`.
  - `[low]` `[patch]` no evidence for the previous build on the store put back to 24 — checked with the two real builds (Implementation Notes).
  - `[low]` `[patch]` stale doc comment on `AdminCensus.hookFields` — fixed.

## Design Notes

- **Put at `ready`, not before the spawn** (design §3 said before): the host pid and CLI pid are known only then, as today. If the core dies inside the 25 ms flush, the watcher still relinks by the socket file.
- **Rollback is not automatic:** an older core refuses a newer store (`StoreTooNewError`, exit 78). Steps: stop the core, `PRAGMA user_version = 24`, start the old build (keeps all data); or restore `backup/hub-pre-0025.db` (loses later data). The old build then sees the frozen `hosts` rows and ends the dead ones itself; hosts started since relink by their socket.
- **Check 4 cannot be "imports nothing" yet:** 36 files import ports, log, clock, metrics and stores through `@agent-hub/core/internal/*`. A ratchet is a real test and shrinks; moving the rest is not this story.
- **Settings composition stays Claude-only:** `SessionSettings.wire` needs a model-name lookup that is asynchronous and lives in the Claude wiring, and it returns `model: null`/`effortSource: "default"` for a plugin that reports none, which changes the reference plugin's wire. Not a small change.

## Verification

**Commands:**
- `npm run build` -- expected: clean
- `npm run typecheck`, `npx biome check .`, `npm run contract:check` (at the same time) -- expected: clean, additive
- `npm test` (under the machine lock) -- expected: all pass, no new todo
- `npm run e2e:changed -- --since master` (under the machine lock, after a commit) -- expected: green

## Auto Run Result

Status: built

- Summary: session hosts and the hook census live in the Claude plugin's storage (migration 0025); the core no longer reads `hosts`; failed batch items are asked for again; boundary check 4 is a ratchet test.
- Files: the migration, `provider-claude/src/{storage,host-store}.ts` (new), `plugin.ts`, `wiring.ts`, `launcher.ts`, `census.ts`, `batch.ts`, `sessions.ts`; core `roster.ts`, `runtime.ts`, `main.ts`, `retention.ts`, `sessions.ts`, `store/hosts.ts` (deleted); the additive note in `contract/provider/v2.ts`.
- Review: 10 findings, 9 patched (4 medium, 5 low), 1 low deferred, none rejected.
- Follow-up review recommended: false. The formula (two or more medium patches) says true, but the run pins a second pass to a high finding and there was none; the patched paths have tests and the full gate ran after them.
- Verification (after the review fixes): build, typecheck, biome and contract check clean; `npm test` 3722 passed, 0 failed; `e2e:changed` (full set) gate 54/54 and vitest e2e 25 files, 97 passed; the two-build upgrade and rollback check was repeated on the final build with the same result.
- Residual risks: a core killed within 25 ms of a host's `ready` loses the host's key (the socket still relinks it); a census over 16 KiB stops persisting, with a log line; a refused store write inside `commitChanges` is still only logged.
