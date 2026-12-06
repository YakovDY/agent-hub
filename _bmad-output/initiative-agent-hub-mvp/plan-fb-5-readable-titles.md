---
title: 'FB-5 Readable session titles'
type: feature
ticket: 'FB-5'
created: '2026-12-06'
status: built
baseline_revision: 'ef0e409d6b898d54bf7c48b1e499900750ea5fcb'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/docs/backlog.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** Roster rows show the random `claude agents --json` `name` (`<cwd basename>-<2 hex>`, e.g. `record-0a`) or a bare id, and the hook `session_title` is persisted although it may echo prompt text (AD-18, history-title decision of 2026-12-01).

**Approach:** The core resolves one best title per session at read time, `customTitle` → hub launch title → hook `session_title` → SDK `summary`, from memory-only sources refreshed through the Agent SDK's `getSessionInfo`; the store keeps only the title the user typed into the hub's launch form. The web client falls back to "<project name> · <short id>" everywhere a session is named.

## Boundaries & Constraints

**Always:** The hub never generates a title (no model). `sessions.title` in SQLite holds only the hub launch title; hook, `customTitle` and `summary` values live in `ClaudeEntry` memory only and never reach the store or a log line (log ids, counts, error names only). SDK reads always pass `dir` = the session's stored `cwd` (never a dir-less search). `firstPrompt` is never read. Titles are trimmed, empty → null, cut to 200 chars. Contract changes are additive or doc-only (`npm run contract:check` green). UI strings stay English. The reducer stays synchronous: SDK reads are async outside it and enter as a signal.

**Never:** No title from the poll row `name`. No change to the FB-15 report path (`domain/roster.ts` `report`, `providers/skeleton.ts`). Stay out of `packages/session-host`, `providers/claude/swttch`, `control/launcher.ts`, `supported-versions.json`, fixtures and `watchdog/` (built in parallel: FB-7, maintenance). No Ukrainian strings (FB-1). No title in push payloads or notification bodies.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Hub launch | launch title "Fix login", later hooks/SDK report "Fix login" | `title` "Fix login"; stored title "Fix login" | — |
| Renamed | SDK `customTitle` "Mine", hook title "Gen" | `title` "Mine" | — |
| Plugin/`-p` session, first turn done | no hook title, SDK `customTitle` null, `summary` "Answer ok" | `title` "Answer ok" (memory only) | — |
| Fresh session, nothing read yet | only poll row `name` "proj-3f" | `title` null → web shows "proj · 1a2b3c4d" | — |
| SDK read fails / returns undefined | `getSessionInfo` throws or `undefined` | sources unchanged, no event | log `title_read_failed` with name only |
| Core restart | stored non-hub title from before FB-5 | migration nulls it; boot refresh refills from SDK | — |
| History item | `customTitle` null, hub memory hook title "H", `summary` "S" | history `title` "H" | — |

</intent-contract>

## Code Map

- `packages/core/src/providers/claude/sessions.ts` -- reducer. Title writes: `titleOf` (l.203), HL1 `hostReady` keeps `view.title` (l.1051, keep), `hookRow` sets `record.title` from `session_title` (l.1206-1208 → memory), `discover` P1 `titleOf(row.name)` (l.1465 → `view ? view.title : null`), `followRow` P4 (l.1555 → drop). `wireOf` (l.325) is where memory fields override the wire: add `title`. `ClaudeEntry` (l.126) + `newEntry` (l.1658) get memory sources. `apply` (l.466) dispatches signals.
- `packages/core/src/providers/claude/signals.ts` -- `Signal` union (l.146): add the title signal.
- `packages/core/src/domain/roster.ts` -- shared store; `finish` emits `updated` when only the wire changed (so a memory title change already events). Do not change.
- `packages/core/src/store/sessions.ts` -- `toWireSession` maps `record.title`; unchanged.
- `packages/core/migrations/` -- last is `0015-fb18-inactive.sql`; add `0016-fb5-titles.sql`.
- `packages/core/src/providers/claude/transcript/history.ts` -- lazy SDK import pattern (`lazySdkListSessions`) to reuse for `getSessionInfo`; `toHistoryEntry`/`historyTitle`.
- `packages/core/src/domain/transcript.ts` -- `HistoryEntry` type. `packages/core/src/domain/history.ts` `join` (l.278) sets item title; its options give `session(id)` lookup.
- `packages/core/src/main.ts` -- wiring: sink `afterApply` (l.385), `applyAndCommit` callers, boot/stop. `packages/core/src/providers/claude/sink.ts` -- leave unchanged.
- `packages/contract/src/v1/sessions.ts` -- `Session.title` (l.63), history `title` doc (l.110): doc comments only.
- `packages/web/src/components/SessionRow.tsx` -- `sessionLabel` (l.59); callers: `SessionRow`, `AttentionCard.tsx` l.204, `pages/AttentionPage.tsx` l.44, `pages/ConversationPage.tsx` l.662, `phone/PhoneAttention.tsx` l.66, `phone/PhoneSessions.tsx` l.67, `phone/PhoneConversation.tsx` l.74, `pages/HistoryPage.tsx` l.60/135/140. Find how each gets project names (projects store/snapshot) and pass the name.
- Tests to adapt: `providers/claude/roster*.test.ts`, `transcript/history.test.ts`, `domain/history` tests, `packages/core/test/*-e2e.test.ts` asserting titles from poll `name` or stored hook titles.

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/migrations/0016-fb5-titles.sql` -- `UPDATE sessions SET title = NULL WHERE origin <> 'hub';` -- removes persisted hook/poll titles (AD-18).
- [x] `packages/core/src/providers/claude/signals.ts` -- add `TitleSignal {kind: "title"; sessionId; customTitle: string|null; summary: string|null; at: Stamp}` to `Signal`.
- [x] `packages/core/src/providers/claude/sessions.ts` -- `ClaudeEntry.titles {hook, custom, summary}` (memory); hooks write `titles.hook` not `record.title`; P1/P4 no longer use `row.name`; `applyTitle` stores SDK sources (unknown session → no change; touch + finish so a wire change events `updated`); `wireOf` adds `title: resolveTitle(record, titles)`; export `resolveTitle` and a `memoryTitle(sessionId)` (launch or hook title) for history. Remove `titleOf(row.name)` uses.
- [x] `packages/core/src/providers/claude/transcript/titles.ts` (new) -- `readSessionTitles(sessionId, dir, getSessionInfo = lazy)` → `{customTitle, summary}` (trim, 200 cap, never `firstPrompt`); and `TitleRefresher` (injected clock/timers/reader): `want(sessionId)` debounced 3 s per session, concurrency 2, one read in flight per session, `boot(ids)`, a 5-min sweep of live sessions, `stop()`; reads take `cwd` from the record; emits `TitleSignal` through `onSignal`; result equal to the last → no signal; failures logged as `title_read_failed {sessionId, name}`.
- [x] `packages/core/src/main.ts` -- create the refresher; `afterApply` also calls it: `want` on a session change with event `added` and on admitted hooks `SessionStart`, `UserPromptSubmit`, `Stop`; boot with every roster session; stop on shutdown.
- [x] `packages/core/src/domain/transcript.ts`, `transcript/history.ts`, `domain/history.ts` -- `HistoryEntry` carries `customTitle` and `summary`; `join` title = `customTitle ?? memoryTitle(sessionId) ?? summary` (optional `memoryTitle` option, wired in `main.ts`).
- [x] `packages/contract/src/v1/sessions.ts` -- doc comments: best available title, derived at read time, may be generated; null → client fallback.
- [x] `packages/web/src/components/SessionRow.tsx` + callers above -- `sessionLabel(session, projectName?)`: title, else `"<projectName> · <id8>"`, else id8; same fallback for history items and unknown-session attention items when a project name is known.
- [x] tests -- reducer (precedence table, hook title not in stored record, poll `name` ignored, title signal events `updated` once, unknown id no-op), migration, `readSessionTitles` mapping, refresher (debounce, dedupe, sweep, failure, stop), history join order, web label/fallback render tests; update existing tests that expected `name`/stored hook titles.
- [x] `docs/decisions.md` -- 2026-12-06 FB-5 entry (precedence, memory-only sources, migration, refresher triggers, source findings below; supersedes E01 "Title precedence" and the 2026-12-0x "any hook sets `title`" line for storage). `docs/backlog.md` -- FB-5 status "Built 2026-12-06; awaiting the user's acceptance".

**Acceptance Criteria:**
- Given a session with no title source, when the sidebar, conversation header, attention card and phone lists render it, then they show "<project name> · <first 8 of id>", never the poll `name`.
- Given a session whose hook carried `session_title`, when the core restarts, then `hub.db` `sessions.title` is null for it and the title returns after the boot SDK read.
- Given any title change, when `grep` runs over the core log, then no title text appears.
- Given a hub launch with a title, when the session runs and the core restarts, then the roster and history keep that title.

## Implementation Notes

- Built by a Sonnet implementer; review fixes by the same implementer. The SDK `summary` was dropped from the live roster after the gated hooks e2e (criterion 8, "no content gets in") showed the roster `title` carrying the prompt: in SDK 0.3.x `summary = customTitle || lastPrompt || compaction summary || firstPrompt` (read in `core-cw2q8350.mjs`). Orchestrator decision: live precedence is `customTitle` → launch title → hook `session_title`; history keeps `summary` last (2026-12-01 rule). This narrows the intent's source list; recorded in `docs/decisions.md` and reported to the user.
- `TitleRefresher` keeps no result cache (the reducer no-ops on equal sources); boot reads only roster sessions.
- Migration number 0016 may collide with a parallel branch at merge (renumber then).

## Plan Change Log

## Review Triage Log

### 2026-12-06 — Review pass
- verdicts: 8 findings — high 0, medium 3, low 4, false 0, maybe-false 0 (plus 1 medium found by the gated hooks e2e)
- findings:
  - `[low]` `[reject]` Migration keeps old titles on `origin = hub` sessions continued by the hub — HL1 upgrades origin to `hub` only for `ready.origin = launch` (sessions.ts ~l.1106), not for a continue; a pre-FB-5 hub launch could hold a hook title, but fixtures show untitled `-p` sessions send no `session_title` and titled ones send the launch title, and the hub keeps no other record of the launch title, so no direct fix exists.
  - `[medium]` `[patch]` `TitleRefresher.last` suppresses a title for a session that returns to the roster and grows without bound — removed the cache; the reducer already no-ops on equal sources.
  - `[medium]` `[patch]` AttentionCard shows the project name twice for untitled sessions — suffix only when the session has a title; render test added.
  - `[medium]` `[patch]` PhoneSessions shows the project name twice for untitled sessions — meta line repeats the project only with a title; render test added.
  - `[low]` `[reject]` Conversation header of a session outside the roster falls back to the bare id — the route carries only `sessionId`; a fix needs new plumbing (route or lookup), more than a direct correction, and history-opened sessions are rare.
  - `[low]` `[patch]` Boot reads every held entry, not only roster sessions — boot now uses `roster.rosterSessions(now)` ids.
  - `[low]` `[patch]` Missing render tests for the fallback — added AttentionCard and PhoneSessions render tests.
  - `[low]` `[patch]` Two stale comments (`HistoryEntry.title`, `TitleSources.hook`) — corrected.
  - `[medium]` `[patch]` (e2e) Live roster `title` carried the last prompt through SDK `summary` — live roster no longer reads `summary`; titles test asserts `summary`/`firstPrompt` never come back.

## Design Notes

**Source findings (fixtures, Claude Code 2.1.333/334, SDK 0.3.333):**
- `agents --json` `name` is `<cwd basename>-<2 hex>` for every kind recorded (`record-0a`, `sub-ab` in `claude-2.1.333/agents-json.json`; SDK-hosted `e02-spike-c6` in `spikes/e02-probe/out/agents-idle.json`): not a title.
- Hook `session_title` (SDK types: only `SessionStart` and `UserPromptSubmit`): absent on every hook of untitled `claude -p` stream-json sessions (`claude-2.1.333/hooks.json`, `claude-2.1.334/hooks.json`; the ingress whitelist keeps it, so absent means not sent); a hub launch with `title` gets it on `UserPromptSubmit` only, = the launch title (`share-hooks.json`, "E2E share"); a `--bg` terminal session sent the field on `SessionStart` and `UserPromptSubmit` (`spikes/launch-probe/events.jsonl`, values not logged).
- SDK `listSessions`: after one turn of an untitled `-p` session, `customTitle` = `summary` = a title Claude Code generated (not the prompt) (`claude-2.1.333/list-sessions.json`); so `customTitle` is not only `/rename`. `summary` may fall back to `firstPrompt` (SDK docs).
- Swttch registry entries and `activity` carry no title; a plugin rename (`rename` capability) can reach the hub only through the transcript (SDK `customTitle`); not recorded.
- Plugin sessions run `claude -p` stream-json like the harness, so the SDK read is the main source for plugin and terminal sessions; the hook title mainly for hub launches.

Resolution example: `resolveTitle(record, t) = t.custom ?? record.title ?? t.hook ?? t.summary ?? null` (record.title = stored launch title).

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: exit 0
- `npx biome check .` -- expected: no errors
- `npm run contract:check` -- expected: no breaking change
- `npm test` -- expected: all pass
- `npm run e2e` -- expected: green (reducer and hook path changed)

## Auto Run Result

Status: built

- Summary: roster and history show the best available title (`customTitle` → hub launch title → hook `session_title`; history adds `summary` last), resolved at read time from memory; the store keeps only the hub launch title (migration 0016 nulls the rest); poll `name` is no longer a title; the web shows "<project> · <id8>" when there is none.
- Files: core reducer (`sessions.ts`, `signals.ts`), new `transcript/titles.ts` (SDK `getSessionInfo` reader + refresher), `main.ts`/`index.ts` wiring, history join (`domain/history.ts`, `transcript.ts`, `transcript/history.ts`), migration 0016, contract doc comments, web labels (`SessionRow.tsx` and 8 callers), tests, `docs/decisions.md`, `docs/backlog.md`.
- Review: 1 quick pass (Opus) + gated e2e: 6 patched (3 medium incl. the e2e summary finding, 3 low), 2 rejected low (see triage log), 0 deferred.
- Follow-up review recommended: false (no high patched; the medium patches are small and covered by tests and the full e2e).
- Verification: build 0, typecheck 0, biome clean (541 files), contract:check "schema unchanged", npm test 1874 passed / 59 skipped (one earlier run had 1 timing flake in untouched `plugins.test.ts`, 3 isolated reruns and the next full run green), gated vitest e2e hooks/roster/history green, `npm run e2e` 54 passed, 0 failed in 608 s.
- Residual risks: plugin and interactive-terminal title sources are inferred from `-p` fixtures, not recorded live; a renamed idle session updates within the 5-min sweep; migration 0016 may need renumbering at merge; conversation header of a non-roster session shows the bare id.
