---
title: 'Remove sessions and browse project history'
type: feature
ticket: '9'
created: '2026-12-01'
status: built
baseline_revision: '0964d518d319a9c153b2f1e8625836b72d6f74c5'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/tickets/story-remove-sessions-and-browse-project-history.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml'
warnings: [oversized]
deferred:
  - summary: >-
      A history title can be the user's prompt text: SDK 0.3.333's `summary` is custom title, AI title, last prompt, summary hint or first prompt, so a session without a custom or AI title shows a prompt as `title` in the history response and view.
    evidence: |-
      node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts documents SDKSessionInfo.summary as "custom title, auto-generated summary, or first prompt"; sdk.mjs builds it as `f||sO(i,"lastPrompt")||sO(i,"summary")||m||sF(c)` with m = firstPrompt. The code follows the binding arch-epic rule (title = customTitle, else summary) and its recorded assumption that a summary can echo the first prompt; it never reads `firstPrompt` itself. Narrowing the title (e.g. customTitle only, or dropping a summary equal to a prompt) changes the arch-epic's Field lists, so the architect must decide.
    location: >-
      packages/core/src/adapters/transcript/history.ts (historyTitle); arch-epic Field lists (History titles) and Assumptions
    severity: low
---

<intent-contract>

## Intent

**Problem:** After stories 4 and 5 the roster only grows: the user cannot remove a finished session, nothing announces a session leaving the 48 h roster window, removed sessions never come back (row R1 is missing), roster memory is never pruned after retention deletes rows older than `historyDays` (story 1.4's rejected finding), and there is no project history (R6), which E02 later continues sessions from.

**Approach:** Add the `sessions.remove` command (hub-only `removed_at` flag), row R1 in the reducer on the poll and hook paths, an hourly roster sweep signal that emits `session.removed {aged_out}` and prunes memory past `historyDays`, and `adapters/transcript` (history part only) behind `GET /api/v1/projects/{projectId}/history`, merged with the hub index, cached 30 s, with `health.history`. The sidebar gets a remove action and a history link; a new `/projects/:projectId/history` view lists items with "load more". Fixtures for `listSessions` come from agent-hub's sandbox harness sessions; one gated harness check runs criteria 1, 3 and 5.

## Boundaries & Constraints

**Always:**
- The story file's 8 requirements are the acceptance bar; the arch-epic's AD-26, row R1, Field lists (`SessionHistoryItem`, history titles, `lastActivityAt`), Error codes (`sessions.remove`, `history`), Config (`rosterWindowHours`, `historyDays`) and contract.yaml shapes are binding.
- Removing touches only the hub's `removed_at`: nothing is sent to the agent, its process or its files. Claude Code's transcripts and session data are never written.
- `listSessions` is called only through `adapters/transcript`, always with `dir` (a registered root or a stored session `cwd` under it) and `includeWorktrees: true`. `firstPrompt` is never copied out of the adapter: not into memory structures, the store, logs, fixtures, responses or events. Titles are `customTitle`, else `summary`, trimmed and cut to 200 characters.
- History is read only on request (never at start or on a timer), cached 30 s per project; logs carry ids, codes and counts only (no titles, paths or SDK error messages).
- The web client holds no hub logic (INV-1): items, states, `removed` and the window come from the core; it only renders and pages by `nextCursor`. Agent-supplied strings render as text.
- Tests: temp `AGENT_HUB_HOME`, ports from `AGENT_HUB_PORT_OFFSET` 1900–1999 or 0 (never 47800/47801, never `~/.agent-hub`), fake transcript readers in unit/contract tests; only the gated harness check and the recorder run the real `claude` and SDK, with cwd under `<repo>/sandbox/e2e/`. Never touch `~/.claude/settings.json` or any other `~/Projects/` folder.
- Contract changes are additive; regenerate and commit `schema/v1.json`. The only new runtime dependency is `@anthropic-ai/claude-agent-sdk` pinned to exactly `0.3.333` in `packages/core` (spine Stack table), loaded lazily on the first history read.

**Never:**
- Continuing a session from history (E02); removing a whole project (story 3 owns it, unchanged).
- H15 `SessionEnd` effects, tombstones, reconcile on start/wake (1.7); Swttch origin/holder, registry (1.8); metrics (1.10); doctor's `listSessions` check, `e2e/src/run.ts` (1.11); installer (1.6).
- `listSessions` without `dir`, reading `~/.claude/sessions/*.json`, a history poll or start-up read, storing history results in `hub.db`.
- Changing rows other than adding R1, or changing `0001-init.sql` (`removed_at` already exists).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Remove ok | `sessions.remove` for an `idle` (live), `asleep` or `ended` roster session | 200 `{}`; `removed_at` = now (stored); `session.removed {sessionId, projectId, reason:"user"}`; gone from snapshot | — |
| Remove busy / unknown | state `working`/`waiting`; unknown `sessionId` | 409 `session_active`; 404 `session_not_found`; nothing changes | repeat `commandId` → stored answer |
| Remove again / out of window | already removed, or aged-out not-removed session | 200; flag set (kept); no event unless it was in the roster | — |
| Removed stays off | removed session; polls (listed live idle, or not listed), core restart | no event, not in snapshot | — |
| R1 not live → live | removed session; H1, H5 or P3 | `removed_at` cleared, `session.added` | — |
| R1 start work | removed live `idle` (or asleep/ended) → `working`/`waiting` by any row (H6, H7, H10, H11, P6) | `removed_at` cleared, `session.added` | — |
| Window at start | not-live 49 h old; live idle 49 h | first absent from snapshot; second present | — |
| Sweep | hourly `sweep` signal; a session in the roster at the previous sweep (or load) and outside it now | `session.removed {aged_out}`; row stays stored; still in history | removed or live sessions never age out |
| Unchanged poll rows | known live session, same state | `lastActivityAt` unchanged | — |
| Back in window | aged-out session gets a hook or a state-changing row | `session.added` | — |
| Memory prune | sweep; not-live entry with `lastActivityAt` older than `historyDays` | dropped from roster memory (same rule as retention) | — |
| History ok | registered project: root + known subfolder cwds; ended, asleep, removed, aged-out and live sessions | non-live items only, newest `lastActivityAt` first, fields per contract; `lastActivityAt` = max(SDK `lastModified`, hub `last_activity_at`); unknown-to-hub → `state:"asleep"`, `origin:null`, `removed:false` | — |
| History 90 days | an item whose merged `lastActivityAt` is older than `historyDays` | not listed | — |
| Paging | `limit` 1–200 (default 50), `cursor` from `nextCursor` | keyset pages, no duplicates or gaps; last page `nextCursor:null` | `limit` out of range or bad cursor → 400 `bad_request` |
| History errors | unknown `projectId`; reader throws | 404 `project_not_found` (no SDK call); 503 `history_unavailable`, `health.history` `failing` + `health.updated` | next success → `ok` + `health.updated` |
| Cache | two requests within 30 s; after 30 s | one SDK read set; then re-read | failures are not cached |

</intent-contract>

## Code Map

Baseline: story 5 tip. Stories 4 and 5 Code Maps and Design Notes still hold (signals seam, `applyAndCommit`, `registerCommand` with `afterCommit`, `createTestApi`, e2e harness, dev core, hub client, recorder).

- `packages/core/src/domain/roster.ts` -- `Roster`: `inRoster`, `rosterSessions`, `finish` (computes `added` when an entry enters the roster, so clearing `removedAt` yields `session.added` for free), `setState`, `startProcess` (H1/H5), `revive` (P3), `forgetProject`, `health` getter (spreads `DEFAULT_HEALTH`, so `history` is always `ok` today). Add R1, `remove`, the `sweep` signal, `history` health and the `historyMs` option here.
- `packages/core/src/domain/signals.ts` -- `Signal` union; add `SweepSignal {kind:"sweep", at}` and `HistoryHealthSignal {kind:"historyHealth", ok, at}`.
- `packages/core/src/domain/roster-sink.ts` -- publishes `session` / `health` changes; add a `removed` change kind → `session.removed`.
- `packages/core/src/store/sessions.ts` -- `SessionRecord.removedAt`, `upsertSession`, `loadSessions`, `toWireSession`; add a query for distinct stored `cwd`s of a project.
- `packages/core/src/store/retention.ts` -- deletes not-live `sessions` older than `historyDays` (unchanged; the sweep mirrors its rule in memory).
- `packages/core/src/api/{server.ts,commands.ts,project-commands.ts,snapshot-route.ts,request-auth.ts,errors.ts}` -- `ApiContext`, `registerCommand`/`accepted`/`rejected`, `requireToken`, `ApiError`; mirror `project-commands.ts` for a new `session-commands.ts` and `snapshot-route.ts` for a new `history-route.ts`.
- `packages/core/src/main.ts` -- boot steps: pass `historyMs` to the roster, call `roster.load(records, now)`, build the history service (reader + `onHealth` through `applyAndCommit`), add it to `buildApi`, start an hourly sweep timer (unref) at "Step: schedulers", clear it in `shutdown`.
- `packages/core/src/config.ts` -- `rosterWindowHours`, `historyDays` already parsed; nothing to add.
- `packages/core/test/support/api.ts` -- `createTestApi`: add a controllable fake transcript reader and the history service.
- `packages/contract/src/v1/{sessions,commands,index}.ts` -- add `SessionHistoryItem`, `ProjectHistory {items, nextCursor}`, `SessionsRemove`, `SessionsRemoveAccepted`, `CommandNames.sessionsRemove`; register in `v1Schemas`.
- `packages/web/src/{App.tsx,router.ts,pages/HomePage.tsx,components/SessionRow.tsx,api/projects.ts,styles.css}` -- routes by `usePath`, `linkTo`; `session.authed((token) => …)` for commands (see `ProjectsSettings.tsx`); `state/roster.ts` already folds `session.removed`.
- `e2e/src/{record-fixtures.ts,fixture-filter.ts,harness.ts,support/dev-core.ts,support/hub-client.ts}` -- recorder, `$SANDBOX` replacement, harness (extra args for `--resume`), dev core, hub client.

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/package.json`, `package-lock.json` -- add `@anthropic-ai/claude-agent-sdk` `0.3.333` (exact) -- criterion 6.
- [x] `packages/contract/src/v1/{sessions,commands,index}.ts`, `schema/v1.json` -- history item and page, `sessions.remove` body and result, command name -- criteria 1, 2, 5.
- [x] `packages/core/src/adapters/transcript/{history.ts,index.ts}` -- `TranscriptReader { listSessions(dir: string): Promise<HistoryEntry[]> }`; the SDK implementation imports the SDK lazily, calls `listSessions({dir, includeWorktrees: true})` and maps each entry to `{sessionId, title, lastModified, createdAt, gitBranch, cwd}` (title rule above, `firstPrompt` never read) -- criteria 5, 6.
- [x] `packages/core/src/domain/history.ts` -- `ProjectHistory`: dirs = project root + distinct stored `cwd`s under it; reads all dirs, merges by `sessionId` (latest `lastModified` wins), caches the merged list 30 s per project (in-flight reads shared, failures not cached), and per request joins the roster entries: drops live ones, `state`/`removed`/`origin` from the entry (unknown → `asleep`, `false`, `null`), `lastActivityAt` max, cuts at `historyDays`, sorts by `lastActivityAt` desc then `sessionId`, keyset cursor `base64url(JSON {t, id})`; reports success/failure through `onHealth(ok)` -- criteria 5, 6, 7.
- [x] `packages/core/src/domain/{roster,signals,roster-sink}.ts` -- R1 (clear `removedAt` in `startProcess`, `revive`, and in `setState` when moving from idle/asleep/ended to working/waiting); `remove(sessionId, now)` → `not_found` | `active` | `{record, wasInRoster}`; `load(records, now)` sets `lastSweepWall`; `sweep` → `removed {aged_out}` changes for entries in the roster at `lastSweepWall` and not at `at`, then drops not-live entries older than `historyMs`; `historyHealth` signal → `health` change when `history` flips; `health` getter includes `history` -- criteria 1–4, 7.
- [x] `packages/core/src/api/{session-commands.ts,history-route.ts,server.ts}` -- `sessions.remove` (persisted; the roster change and `upsertSession` inside the command transaction, `session.removed {user}` in `afterCommit` whenever the call newly sets the flag, per the review patch); `GET /api/v1/projects/:projectId/history` with token, query validation (400 `bad_request`), 404, 503 -- criteria 1, 2, 5, 7.
- [x] `packages/core/src/main.ts` -- wiring per Code Map; sweep every hour -- criterion 4.
- [x] `packages/web/src/{api/sessions.ts,api/history.ts,pages/HistoryPage.tsx,components/SessionRow.tsx,pages/HomePage.tsx,App.tsx,styles.css}` -- remove button on rows in `idle`/`asleep`/`ended` (error shown inline by code); "History" link per project group; history view: title (else short id), `relativeCwd`, relative time and absolute local time both visible, state, "removed" tag, "load more" while `nextCursor`, messages for 404 and 503 -- criteria 1, 2, 5.
- [x] `e2e/src/record-fixtures.ts` (+ `fixture-filter.ts`), `packages/core/fixtures/claude-2.1.333/list-sessions.json` -- a `list-sessions` step runnable on its own (e.g. `--only list-sessions`, so the other fixtures do not churn): one short harness turn in `sandbox/e2e/record` and a subfolder, `listSessions` per those dirs, keep only entries under `<repo>/sandbox/`, drop `firstPrompt`, `$SANDBOX` prefix -- criterion 8.
- [x] tests: `domain/roster-remove.test.ts` (remove results, R1 on H1/H5/P3 and H6/H7/H10/H11/P6, stays off on polls and after `load`, window at load, sweep `aged_out` once, back in window → `added`, unchanged rows keep `lastActivityAt`, memory prune, history health), `domain/history.test.ts` (fixture-driven merge root+subfolder, live dropped, unknown defaults, title cut, 90-day cut, ordering, paging across pages, cache 30 s with fake clock, failure not cached, every reader call has a `dir`), `adapters/transcript/history.test.ts` (mapping drops `firstPrompt`), `test/api/sessions-remove.test.ts` and `test/api/history.test.ts` (contract-parsed responses, every error code incl. `command_id_reused`, 401, 400, 404, 503 and `health.updated`), web tests for the remove button visibility and the history page rendering (escaped title, removed tag, load more), `e2e/src/history.e2e.test.ts` gated by `AGENT_HUB_E2E=1` -- criteria 1–8.
- [x] `docs/decisions.md` -- one entry for this story's build-time calls (Design Notes marked "decision").

**Acceptance Criteria:**
- Given a dev core (temp home, offset ports 1900–1999) with `sandbox/e2e/history-b` registered, an asleep harness session that ran one turn and a live idle one, when the gated check removes both, then each removal is accepted, `session.removed {user}` arrives, both are absent from the snapshot, the live harness process still runs and both transcript files have the same SHA-256 as before.
- Given that run, when the core is killed and restarted and polls run, then neither returns; when the history of `history-b` is read, then the asleep one is listed with `removed: true`, title and `lastActivityAt`, and the live one is not; when the asleep one is resumed with `--resume` and the live one starts a turn, then each returns through `session.added`.
- Given the built client, when a roster session is idle, asleep or ended, then its row offers remove (working and waiting rows do not), and the project's history view lists the core's items with "load more".
- Given the repo, when `npm run build`, `typecheck`, `test`, `contract:check` and `biome check` over the repo's own includes run, then all pass and `contract:check` reports additive changes only.

## Implementation Notes

- Extra files beyond the Code Map: `core/test/support/transcript.ts` (fake reader, fixture loader with `$SANDBOX` substitution), `e2e/src/record-fixtures.test.ts` (`--only` parsing, `firstPrompt` drop). `harness.ts` gained a `resume` option (`--resume <id>`); `dev-core.ts` gained `home`/`offset` reuse and `kill()` (SIGKILL restart in the gated check, which takes its offset from `AGENT_HUB_PORT_OFFSET`, checked to be 1900–1999).
- The SDK is also an `e2e` dependency (same exact pin): the recorder calls `listSessions` directly to capture the raw shape. npm installed the SDK's declared peer dependencies (`package-lock.json` +1365 lines). No other runtime library.
- `Roster.remove` returns `previousRemovedAt`; `restoreRemovedAt` undoes memory when the command's `upsertSession` throws. `load(records, now)` now requires `now` (two existing callers updated). One existing H1 test now expects R1 to clear `removedAt`.
- History: a merged item the hub knows under another project is left out; an unknown session's `relativeCwd` comes from its own `cwd` when under the root, else from the listed dir (a git worktree outside the root). Both recorded in `docs/decisions.md`. A newly stored `cwd` invalidates the 30 s cache.
- `list-sessions.json` was recorded once with `--only list-sessions` (two sandbox sessions, one short turn each); its titles are Claude Code's auto-generated summaries of the harness prompt (in the user's configured language). Not re-recorded at verification to avoid fixture churn.
- Review patch: `session.removed {user}` now goes out whenever `sessions.remove` newly sets the flag (see Review Triage Log); the Design Notes decision below is corrected accordingly.

## Plan Change Log

## Review Triage Log

### 2026-12-01 — Review pass
- verdicts: 5 findings — high 0, medium 1, low 4, false 0, maybe-false 0
- findings:
  - `[low]` `[defer]` A history `title` can be the user's prompt text: SDK 0.3.333's `summary` falls back to the last or first prompt — confirmed in `sdk.d.ts` (`SDKSessionInfo.summary`) and `sdk.mjs`; the code follows the binding arch-epic rule (`customTitle`, else `summary`) and its recorded assumption that a summary can echo the first prompt, and never reads `firstPrompt`; narrowing the title changes the arch-epic's Field lists, so it is deferred to the architect (frontmatter `deferred`).
  - `[medium]` `[patch]` A session that crossed the 48 h window after the last sweep is still shown on clients; removing it sent no `session.removed` (`wasInRoster` false at `now`) and the next sweep sent no `aged_out` (`removedAt` set), so the row stayed until a reload — confirmed in `Roster.remove`/`applySweep` and the web fold; fixed: `session-commands.ts` sends `session.removed {user}` whenever the call newly sets the flag (`previousRemovedAt === null`), an already removed session stays silent; API test and `docs/decisions.md` bullet updated.
  - `[low]` `[reject]` If `insertCommand` throws after `upsertSession` in the same command transaction, memory keeps `removedAt` while the store rolls back — real, but needs a failing command insert after a successful row write in one SQLite transaction (disk full mid-transaction), and the fix (apply memory only after commit) restructures `remove` beyond a direct correction; a restart reloads the store.
  - `[low]` `[patch]` An unknown `projectId` with a malformed `cursor` answered 400 `bad_request` instead of 404 `project_not_found` (`decodeCursor` ran before the lookup) — confirmed in `ProjectHistory.read`; fixed: the project is looked up first; assertion added to `domain/history.test.ts`.
  - `[low]` `[reject]` History reads hub fields from roster memory, so a session pruned by the sweep (hub activity older than `historyDays`) but with a newer transcript shows as unknown (`asleep`, `removed:false`, `origin:null`) while its stored row still exists — real only in the gap before retention, which deletes that row by the same rule hourly and at start; the fix (reading the store per request) adds a second join source, more than a direct correction.

## Design Notes

- **Decision: history `lastActivityAt` and the 90-day cut use the merged value** (max of SDK `lastModified` and hub `last_activity_at`), so no listed item shows a time older than `historyDays`.
- **Decision: the cache holds the SDK merge only; the hub join runs per request**, so a removal or a session going live shows at once while the SDK is read at most every 30 s per project.
- **Decision: a removal emits `session.removed {user}` whenever it newly sets the flag** (amended by the review: a client may still show a session that left the window since the last sweep); removing an already removed session is accepted silently. A removed session keeps its flag through polls and restarts; only R1 clears it.
- **Decision: `aged_out` bookkeeping by the previous sweep time.** `lastSweepWall` starts at `load`; each sweep emits for entries with `inRoster(record, lastSweepWall) && !inRoster(record, at)`, then sets `lastSweepWall = at`. A snapshot taken between sweeps already omits a session past the window; the later event is a harmless no-op for that client.
- **Decision: the sweep prunes roster memory with retention's rule** (not live, `lastActivityAt` older than `historyDays`), closing story 1.4's rejected finding without a retention-to-roster hook.
- **Decision: `health.history` lives in the roster** next to `agentsPoll` so one `health` getter and one `health.updated` path serve snapshots and events; the history service reports through a `historyHealth` signal.
- History service golden shape:
  ```ts
  const page = await history.read(projectId, { limit: 50, cursor: null, now });
  // → { items: SessionHistoryItem[], nextCursor: string | null } | "project_not_found"
  //   throws HistoryUnavailable → 503 history_unavailable
  ```
- Log events: `session_removed {sessionId}`, `history_read {projectId, dirs, items}`, `history_failed {projectId, name}`, `roster_swept {agedOut, pruned}`.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean afterwards.
- `npx biome check packages e2e scripts docs` -- expected: clean.
- `node --conditions=development e2e/src/record-fixtures.ts --only list-sessions` -- expected: writes `packages/core/fixtures/claude-2.1.333/list-sessions.json` with `$SANDBOX` paths only and no `firstPrompt`.
- `AGENT_HUB_E2E=1 AGENT_HUB_PORT_OFFSET=1990 npx vitest run e2e/src/history.e2e.test.ts` -- expected: pass (criteria 1, 3, 5).

**Manual checks (if no CLI):**
- Built client over headless Chrome/CDP against a dev core with a fake `claudeBin` and seeded sessions: remove button only on idle/asleep/ended rows, row disappears after remove, history view shows relative and absolute time, removed tag and "load more".

## Auto Run Result

Status: built

**Summary.** R5, R6 and R4's roster-window refinement. `sessions.remove` sets the hub-only `removed_at` flag on an idle, asleep or ended session (409 `session_active` for working/waiting, 404 `session_not_found`) and broadcasts `session.removed {user}`; nothing reaches the agent, its process or its transcript. Row R1 clears the flag when a not-live session goes live (H1, H5, P3) or a resting session starts work (any row to working/waiting), and `finish` then sends `session.added`. An hourly sweep signal emits `session.removed {aged_out}` for sessions that left the 48 h window since the previous sweep and prunes roster memory with retention's `historyDays` rule (closing story 1.4's rejected finding). `adapters/transcript` reads history through the Agent SDK's `listSessions({dir, includeWorktrees: true})` per project root and stored `cwd` (lazy import, `firstPrompt` never read); `ProjectHistory` merges by `sessionId`, caches 30 s per project, joins the hub per request (live dropped, `state`/`removed`/`origin`, merged `lastActivityAt`, 90-day cut), pages by keyset cursor and drives `health.history`. `GET /api/v1/projects/{projectId}/history` answers 400/401/404/503 per contract. The sidebar gets a Remove action on idle/asleep/ended rows and a History link; `/projects/:projectId/history` lists items with relative and absolute time, state, "removed" tag and "Load more".

**Files changed.**
- `packages/contract/src/v1/{sessions,commands,index}.ts`, `schema/v1.json`: `SessionHistoryItem`, `ProjectHistory`, `HISTORY_LIMIT`, `sessions.remove` (additive).
- `packages/core/package.json`, `e2e/package.json`, `package-lock.json`: `@anthropic-ai/claude-agent-sdk` 0.3.333 (exact) plus its peers.
- `packages/core/src/adapters/transcript/{history,index}.ts`: SDK-backed history reader.
- `packages/core/src/domain/{history,roster,signals,roster-sink}.ts`: history service, R1, remove, sweep, `historyHealth`, `removed` change.
- `packages/core/src/api/{session-commands,history-route,server}.ts`, `store/sessions.ts`, `main.ts`: command, route, `projectSessionCwds`, wiring and the hourly sweep timer.
- `packages/core/fixtures/claude-2.1.333/list-sessions.json`: recorded from agent-hub's sandbox harness sessions (`$SANDBOX`, no `firstPrompt`).
- `packages/web/src/{api/sessions.ts,api/history.ts,pages/HistoryPage.tsx,components/SessionRow.tsx,pages/HomePage.tsx,App.tsx,styles.css}`: remove action, history link and view.
- `e2e/src/{record-fixtures,harness,history.e2e.test,record-fixtures.test}.ts`, `e2e/src/support/dev-core.ts`: `--only list-sessions` recorder step, `--resume`, gated check, dev-core restart.
- Tests: `roster-remove`, `history` (domain and adapter), `sessions-remove` and `history` API tests, test support, web history and session tests; small updates to existing roster and snapshot tests.
- `docs/decisions.md`: the story's build-time calls.

**Review findings.** One quick-lens pass, 5 findings: 2 patched (medium: removing a session that crossed the window since the last sweep sent no event, so its row stayed; low: an unknown project with a bad cursor answered 400 instead of 404), 1 deferred (low: SDK `summary` can be the last or first prompt, so a history title can echo prompt text; it follows the arch-epic's title rule and assumption, so the architect decides), 2 rejected (low: memory/store drift if the command-result insert fails after the row write in the same transaction, which needs a restructure for a near-impossible failure; low: history shows a sweep-pruned session as unknown in the gap before retention deletes its row by the same rule).

**Follow-up review recommendation:** false. Patched: high 0, medium 1, low 1.

**Verification.** After the patches: `npm run build`, `typecheck`, `npm test` (56 files, 453 passed, 3 gated skipped), `npm run contract:check` (schema unchanged on re-run; additive on first generation), `npx biome check packages e2e scripts docs` clean; `AGENT_HUB_E2E=1 AGENT_HUB_PORT_OFFSET=1993 npx vitest run e2e/src/history.e2e.test.ts` passed (also before the patches at offsets 1990–1992): removal of an asleep and a live idle session with `session.removed {user}`, live process still running, transcript SHA-256 unchanged, nothing returns after a SIGKILL restart and polls, history lists the asleep one as removed and omits the live one, `--resume` and a new turn each bring a session back via `session.added`. The recorder ran once during implementation (`--only list-sessions`); not re-run to avoid fixture churn. Matrix audit: every I/O row has a passing test.

**Residual risks.** The deferred title finding (prompt text can appear as a history title through SDK `summary`). The headless-browser check of the built client was not run; web unit tests cover remove visibility, escaped titles, the removed tag and "Load more". The SDK adds about 87 peer packages and a large optional platform binary to `node_modules`. The two rejected edge cases above. Parallel stories 1.6 and 1.8 touch `domain/roster`, `Health`, `main.ts` and the lockfile, so a rebase may conflict there.
