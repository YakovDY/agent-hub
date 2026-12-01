---
title: 'Hooks make state and activity fast'
type: feature
ticket: '5'
created: '2026-12-01'
status: built
baseline_revision: '181b3bdbaff07625cc377cd8e7dad4e15b259b79'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/tickets/story-hooks-make-state-and-activity-fast.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml'
warnings: [oversized]
deferred:
  - summary: >-
      With the real CLI a question never shows as waiting/question: Claude Code 2.1.333 sends a PermissionRequest (tool AskUserQuestion) about 4 ms after the AskUserQuestion PreToolUse, and H10 unconditionally sets waitingFor=permission_prompt; the next poll refines it to input_needed.
    evidence: |-
      Recorded fixture packages/core/fixtures/claude-2.1.333/hooks.json shows PreToolUse(AskUserQuestion) followed by PermissionRequest(tool_name AskUserQuestion); roster.ts hookRow case "PermissionRequest" follows the normative arch-epic row H10, which has no AskUserQuestion guard. Fixing it (e.g. H10 keeps question when tool_name=AskUserQuestion) changes the binding transition table, so the architect must amend the arch-epic first.
    location: >-
      packages/core/src/domain/roster.ts (hookRow, PermissionRequest); arch-epic transition table H10
    severity: medium
---

<intent-contract>

## Intent

**Problem:** After story 4 the roster moves only by polling (4–15 s), the hook port answers 404 to everything and no shim exists. R3's fast transitions, activity kinds with the current tool, R2's hook-side discovery and R8's "hooks stay silent while the core is down" need the hook path.

**Approach:** Add `packages/hook-shim` (`events.json` + the arch-epic's POSIX shim), replace `hook-guard.ts` with a token-checked hook ingress (whitelist → `HookMeta`, 204 before apply, census of admitted hooks), extend the `Roster` reducer with rows H1–H14 on the same entries (openTools, closedToolIds, waitOwner, lastStoppedPromptId, lastStateHookMono) and tool-based activity, let the poller take a debounced "poll soon", publish `lastHookAt` and show the no-hook health banner. A dev-only record mode plus the e2e recorder produce redacted hook fixtures; one gated harness check runs criteria 6–8 and the core-down silence check.

## Boundaries & Constraints

**Always:**
- The story file's 14 requirements are the acceptance bar; the arch-epic's Hook shim protocol, `HookMeta` whitelist, transition table rows H1–H14 (+P4, P7), Activity table, Poll scheduling and Config are binding.
- Only `HookMeta` fields (`hook_event_name, session_id, cwd, agent_id, agent_type, prompt_id, tool_name, tool_use_id, notification_type, source, reason, session_title, permission_mode`) leave the ingress handler; the raw body is never logged, stored, put in a signal, event or error. Logs carry ids, event names, codes and counts only.
- A hook whose `session_id` is unknown and whose `cwd` is under no registered root is dropped in the reducer in the same tick: no store row, log line, census entry, `lastHookAt`, event or record-mode line.
- Every response from the ingress has an empty body. `PermissionRequest` gets 204 at once with no decision.
- Tests: temp `AGENT_HUB_HOME`, port 0 or offset ports (never 47800/47801, never `~/.agent-hub`), `fastify.inject` for the ingress, a stub HTTP server or closed port for the shim. Only the gated harness check and the recorder run the real `claude`, cwd under `<repo>/sandbox/e2e/`, hooks only through the harness `--settings` file pointing at the dev shim and a temp home. Never write `~/.claude/settings.json`, `.idea/claudeCodeEditorTabs.xml`, `.claude/worktrees/` or any other `~/Projects/` folder.
- No new runtime libraries; contract stays unchanged (Health already has `lastHookAt`), `contract:check` must stay additive-clean.

**Never:**
- `SessionEnd` state effects (H15), setting tombstones, the ended/asleep split, reconcile (1.7); clearing or setting `removedAt` / row R1 on H1/H5 (1.9); installing the shim into `~/.agent-hub/bin` or settings, `hook.token` handling in the installer (1.6); freshness/wait metrics (1.10); doctor, `/admin/v1/census`, `e2e/src/run.ts` (1.11); Swttch origin (1.8).
- `http` hooks, holding `PermissionRequest`, any decision body; changing poll rows P1–P9/X1/X2 beyond what hooks feed them (`lastStateHookMono`, origin `unknown` → P4).
- Subagent tool tracking beyond H8/H9/H10 (E04); `SubagentStart`/`SubagentStop` in `events.json`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Shim, no files | home lacks `hook.token` or `hook.url` | stdin drained, exit 0, no output | — |
| Shim, core down / 401 / 204 | closed port; stub answering 401 with a body; stub answering 204 | exit 0, empty stdout+stderr; down < 1.5 s | curl failure swallowed |
| Ingress ok | `POST /hook/v1/PreToolUse`, right token, valid JSON | 204 empty, then signal applied | — |
| Ingress refusals | event ≠ `hook_event_name`, bad JSON, non-object, missing `session_id` → 400; bad/missing token → 401 (checked before the body is read); other path/method or event not in `events.json` → 404; body > 8 MiB → 413 | empty body; nothing applied | log `hook_rejected {status}` only |
| Outside | unknown `session_id`, `cwd` outside roots | nothing anywhere | — |
| H1/H2 | `SessionStart` unknown / not live; live | create/revive live `idle`, `origin` unknown, pid from header, title ← `session_title`; live: pid/title only | — |
| H3/H5/H4 | other hook, unknown or not live; header PID alive / dead or missing | create or revive live `idle` then apply the row / only `lastActivityAt` | `SessionEnd` never creates or revives |
| H6–H14 | per table | states, waitingFor, waitOwner, openTools, activity kind+tool | late/duplicate hooks harmless |
| Debounced poll | H7 AskUserQuestion, H10, any Notification | poll due `max(now+pollDebounceMs, lastEnd+pollMinGapMs)`, never later than already due | in flight → runs after it, same bound |
| P7 | poll started < `hookGraceMs` after the last state-changing hook | state not moved back | — |
| Census / lastHookAt | admitted hooks | `meta.hook_field_census` union of names per event (persisted when it grows); `health.lastHookAt` | names > 64 chars or > 100 per event ignored |
| No-hook banner | live sessions, `max(lastHookAt, core.startedAt)` older than 10 min | sidebar health banner | — |
| Record mode | dev core with `AGENT_HUB_HOOK_RECORD_DIR` | admitted payloads appended, whitelisted values kept, all other values `"<redacted>"` | ignored unless `AGENT_HUB_DEV=1` |

</intent-contract>

## Code Map

Baseline: story 4 (`689214e`) and `181b3bd`. Story 4's Code Map and Design Notes still hold (signals seam, `applyAndCommit`, `RosterStore`, `createTestApi`, e2e harness and hub client).

- `packages/hook-shim/package.json` -- skeleton; add `agent-hub-hook` (mode 0755), `events.json`, `test/`.
- `packages/core/src/hook-guard.ts` -- 404-only Fastify on the hook port; replace with `adapters/hook-ingress/` (keep `boundPort`). `test/boot.test.ts:197-200` expects 404 for an unauthenticated POST: becomes 401.
- `packages/core/src/main.ts` -- boot: create `epoch` and `EventBus` before the hook-port step so the ingress applies from bind on; ensure `hook.token` before binding; pass sink, roster, census, poller (`requestSoon`) to the ingress; close it in `shutdown`. `writeHookUrl` already writes `hook.url`.
- `packages/core/src/settings.ts` -- `HomePaths`: add `hookToken`; `Settings`: add `hookRecordDir` (from `AGENT_HUB_HOOK_RECORD_DIR`, only when `dev`).
- `packages/core/src/config.ts` -- `pollDebounceMs`, `pollMinGapMs`, `hookGraceMs` already parsed.
- `packages/core/src/domain/signals.ts` -- add `HookSignal {kind:"hook", event, meta: HookMeta, fields: string[], pid, at}` to `Signal`.
- `packages/core/src/domain/roster.ts` -- `RosterEntry` already has `lastStateHookMono`, `tombstone`; `setState` calls `deriveActivity(state, null, …)`: pass the open main tool. `followRow` already sets `origin` from `unknown` (P4); `refresh` already guards P6/P7; X1 already requires `startedAt.mono > lastStateHookMono`. `health` getter: add `lastHookAt`.
- `packages/core/src/domain/activity.ts` -- `activityKindOf(state, openTool)` is ready; no change expected.
- `packages/core/src/domain/roster-sink.ts` -- add handling of new change kinds (`pollSoon`, `hookSeen`).
- `packages/core/src/adapters/agents-poller/poller.ts` -- `schedule`/`tick`; add `requestSoon()` with `lastEnd` tracking.
- `packages/core/src/store/db.ts` -- `getMeta`/`setMeta` for `hook_field_census`. `store/sessions.ts` -- `last_hook_at` column already mapped (`lastHookAt`).
- `packages/web/src/{state/roster.ts,components/HealthBanner.tsx,pages/HomePage.tsx}` -- `RosterState` has `health`; add `coreStartedAt` from the snapshot; banner rule.
- `e2e/src/{harness.ts,record-fixtures.ts,fixture-filter.ts,support/dev-core.ts}` -- harness spawn args (add `extraArgs`, stream-json control handling), `writeHarnessSettings(settings)`, `$SANDBOX` replacement, `startDevCore(config)` (add env for record mode).

## Tasks & Acceptance

**Execution:**
- [x] `packages/hook-shim/{events.json,agent-hub-hook}` -- the 11 events with `async`, `timeoutSec`, `maxTimeSec`, `epic: "E01"`, `requiredFields` (the whitelisted fields the reducer reads for that event, checked against recorded fixtures); the arch-epic shim verbatim (header file token, `--fail`, `x-agent-hub-pid: $PPID`, `exit 0`) -- criteria 1, 2.
- [x] `packages/hook-shim/test/{events.test.ts,shim.test.ts}` -- events.json exact table, no Subagent events; shim via `sh` with temp homes: missing token, missing url, closed port (< 1.5 s), stub 401 with a body, stub 204; stdout/stderr empty, exit 0; a fake `curl` first on `PATH` records argv and the token is absent from it -- criteria 1, 2, 14.
- [x] `packages/core/src/adapters/hook-ingress/{token.ts,meta.ts,ingress.ts,census.ts,record.ts}` -- `ensureHookToken(path)` (create `Authorization: Bearer <43-char base64url>` 0600 if missing or malformed, return the token); `parseHookMeta` (whitelist, strings only, bounded lengths, top-level field names); Fastify listener on `127.0.0.1:hookPort`, token in `onRequest` compared in constant time (SHA-256 digests + `timingSafeEqual`), any content type parsed as JSON, 8 MiB limit, empty bodies; reply 204 then apply via `applyAndCommit` on the next tick; `HookCensus` (load from/persist to `meta.hook_field_census`); dev-only record writer -- criteria 3, 4, 5, 8, 12, 13.
- [x] `packages/core/src/domain/roster.ts` (+ `signals.ts`) -- hook path: membership for unknown sessions (same `Membership`), H1–H14 per the table with memory-only `openTools` (Map `tool_use_id` → name, agentId, startedMono), `closedToolIds` (LRU 256), `waitOwner`, `lastStoppedPromptId`; `lastStateHookMono` moves only when `state` or `waitingFor` changed; every hook sets `lastActivityAt` and `lastHookAt`; title ← non-empty `session_title`; activity tool = most recently started open main tool; `SessionEnd` only touches `lastActivityAt`/`lastHookAt` of a known session; changes `pollSoon` (H7 AskUserQuestion, H10, H11, H13) and `hookSeen {event, fields}` for admitted hooks; `health.lastHookAt` -- criteria 5, 6, 7, 9, 10, 11.
- [x] `packages/core/src/domain/roster-sink.ts` -- `pollSoon` → injected callback; `hookSeen` → census; publish `health.updated` when `lastHookAt` was null or the last published value is ≥ 60 s older -- criteria 9, 12.
- [x] `packages/core/src/adapters/agents-poller/poller.ts` -- `requestSoon()`: no-op while stopped or without projects; due = `max(now + debounceMs, lastEnd + minGapMs)`; reschedule only if earlier than the pending timer; while in flight, remember and apply after the poll ends -- criterion 9.
- [x] `packages/core/src/{main.ts,settings.ts}`, delete `hook-guard.ts` -- wiring per Code Map; dev-only `hook_received {event, sessionId}` debug line (for the harness latency check) -- criteria 3, 6, 7.
- [x] `packages/web/src/{state/roster.ts,components/HealthBanner.tsx,pages/HomePage.tsx}` -- keep `core.startedAt` from the snapshot; banner also when any live session and `now − max(lastHookAt, coreStartedAt) > 10 min` (re-evaluated on the existing 15 s tick) -- criterion 12.
- [x] tests: `domain/roster.test.ts` (or a new `roster-hooks.test.ts`): every row H1–H14, H3/H4/H5 PID guards, P4 origin after H3, P7 after hooks, outside hooks leave no trace, activity kinds incl. parallel tools and `waiting` keeping the tool, shuffled replays (see Design Notes) of recorded sequences; `poller.test.ts` debounce cases; `hook-ingress/*.test.ts` via `inject` (all statuses, empty bodies, token not timing-dependent on length, 204 before apply, marker strings in `prompt`, `tool_input`, `tool_response`, `message`, `last_assistant_message` absent from `hub.db`, logs, events and snapshot, census persisted); `test/boot.test.ts` (401, `hook.token` 0600 created and reused); web banner tests -- criteria 3–5, 9–12, 14.
- [x] `e2e/src/{harness.ts,support/hook-settings.ts,support/dev-core.ts}` -- settings builder from `events.json` (`<repo>/packages/hook-shim/agent-hub-hook <Event> <maxTimeSec> <devHome>`, `async`, `timeout`) plus `permissions.allow` option; harness: extra args, parse stream-json control requests and answer permission prompts (allow after a delay) per the CLI's stdio protocol (verify on the installed CLI); dev core record env -- criteria 6, 7, 13.
- [x] `e2e/src/hooks.e2e.test.ts` (gated `AGENT_HUB_E2E=1`) -- proj-a registered, `Read`/`Edit` allowed: criterion 6 (`session.added` live `idle` ≤ 1 s after `hook_received SessionStart`), criterion 7 (listed states as a subsequence of `session.updated`, each ≤ 1 s after its `hook_received`), criterion 8 (permission prompt reaches the harness, ingress answered 204); then stop the core and run one turn with `--include-hook-events`: no hook error outcome, no hook notification -- criteria 6, 7, 8, high-risk note.
- [x] `e2e/src/record-fixtures.ts`, `packages/core/fixtures/claude-2.1.333/hooks.json` -- record mode run: provoke every E01 event the harness can (incl. a failing tool, AskUserQuestion if available), record the poll's `waitingFor` while `AskUserQuestion` is open, `$SANDBOX` prefix, list never-provoked events in Implementation Notes (OQ-E01-6) -- criterion 13.
- [x] `docs/decisions.md` -- one entry for this story's design calls (Design Notes marked "decision").

**Acceptance Criteria:**
- Given the repo, when `npm run build`, `typecheck`, `test`, `contract:check` and `biome check` over the repo's own includes run, then all pass and the contract schema is unchanged.
- Given a dev core and the harness in proj-a with hooks to the dev shim, when the gated check runs, then criteria 6, 7 and 8 hold within the stated times and no `hub.db` row, log line, event or snapshot contains a marker prompt string sent by the harness.
- Given the dev core stopped, when one harness turn runs with `--include-hook-events`, then the stream holds no hook error outcome and no hook notice.
- Given the recorder, when it runs, then `packages/core/fixtures/claude-2.1.333/hooks.json` holds only `$SANDBOX` paths, `"<redacted>"` for every non-whitelisted value, and the reducer replays it to the in-order end state.

## Implementation Notes

- **Stdio permission protocol (verified on 2.1.333).** `--permission-prompt-tool stdio` sends `{"type":"control_request","request_id","request":{"subtype":"can_use_tool","tool_name","input",…}}`; the harness answers `{"type":"control_response","response":{"subtype":"success","request_id","response":{"behavior":"allow","updatedInput"}}}`. `AskUserQuestion` arrives the same way and is answered with `updatedInput.answers` (`{question text: option label}`).
- **`SessionStart` fires about 250 ms after an idle `-p` stream-json session starts**, before any message, so criterion 6 sees a live `idle` session without a model turn. No payload carried `session_title` in `-p` mode.
- **OQ-E01-3 answered:** while `AskUserQuestion` is open the poll row is `status: "waiting"`, `waitingFor: "input needed"` (recorded in `hooks.json` as `askUserQuestionPollWaitingFor`).
- **Finding: `AskUserQuestion` also fires `PermissionRequest` (tool `AskUserQuestion`) 3 ms after its `PreToolUse`.** By the normative table, H7 sets `waiting`/`question` and H10 then sets `waitingFor=permission_prompt`; the next poll (P5) refines it to `input_needed`. The hub-derived `question` therefore lasts only until that `PermissionRequest`. The table was left unchanged; an H10 guard for `tool_name=AskUserQuestion` would need an arch-epic change.
- **Finding: the table is not order-independent mid-turn.** A main `PostToolUse` of an earlier tool delivered after a `PermissionRequest` (possible within the 500 ms window when the next tool follows within 500 ms) clears the wait (H9, owner `main`) until `Notification(permission_prompt)` (H11, about 6 s later) or the debounced poll restores it. Recorded and synthetic sequences that end with `Stop` still converge (all 300 shuffles per sequence pass). The arch-epic table was not changed.
- **OQ-E01-6:** recorded `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure` (Read of a missing file; payload adds `error`, `is_interrupt`), `PermissionRequest`, `Notification(permission_prompt)`, `Stop`, `SessionEnd` (`reason: other` on stdin close). Never provoked by the harness: `PermissionDenied` (auto-mode classifier only), `StopFailure` (API error), `Notification(idle_prompt)` (not fired within a 70 s idle wait in `-p` mode). They are listed in `hooks.json` `notObserved` for doctor (story 1.11). Their `requiredFields` (`tool_use_id` for `PermissionDenied`, `prompt_id` for `StopFailure`) are assumptions until observed.
- **`requiredFields`** are the whitelisted fields the reducer reads per event plus `reason` for `SessionEnd` (E01's H15 reads it in story 1.7); a core test checks every recorded payload carries them.
- **Ingress details.** Token check in `onRequest` (before the body is read; it applies to unknown paths too, so an unauthenticated caller always gets 401). The signal applies from Fastify's `onResponse` hook via `setImmediate`, so the 204 is sent first. The dev log line is `hook_received {hook, sessionId, receivedAt}` (`event` is the logger's own key), written after an admitted hook applied; `receivedAt` is the ingress receive stamp, and the e2e latency checks measure from it, matching each event to the last hook received before its publish. Router-level refusals (bad percent-escape, over-long param) go through Fastify's `frameworkErrors` to the same empty-body `refuse` (401 without the token, else 404).
- **Harness settings files are named** (`.harness/<name>.json`), and the hooks check runs in `sandbox/e2e/hooks-a`, so it can run in parallel with `roster.e2e.test.ts` (which registers `proj-a` in its own core) without one core discovering the other's sessions.
- **Poll interplay beyond the hook rows (small):** P4 also fills `startedAt` while it is null (hook-created sessions), and X1/X2 clear the gone process's open tools and wait owner. Both are recorded in `docs/decisions.md`.
- **Verification run on this Mac (2026-12-01):** build, typecheck, `npm test` (384 passed, 2 gated skipped), `contract:check` (schema unchanged), `biome check packages e2e scripts docs` clean; `AGENT_HUB_E2E=1` hooks + roster harness checks pass (hooks check ≈15 s, two short model turns); the recorder (run twice; the second run produced the committed fixtures) wrote both fixtures with `$SANDBOX` paths only. The recorder now formats its outputs with the repo's Biome; that last step was added after the final recorder run and checked by formatting the files with the same binary.

## Plan Change Log

## Review Triage Log

### 2026-12-01 — Review pass
- verdicts: 5 findings — high 0, medium 1, low 4, false 0, maybe-false 0
- findings:
  - `[low]` `[patch]` Malformed percent-escape paths (400) and over-long event params (414) are answered by Fastify's router with a JSON body before the token check, unlogged — confirmed in node_modules/fastify/fastify.js onBadUrl/onMaxParamLength (used when `frameworkErrors` is unset); fixed: the ingress sets Fastify `frameworkErrors` to the same `refuse` (empty body, `hook_rejected`, 401 without the token, else 404); inject test for both URL shapes added.
  - `[medium]` `[defer]` Criterion 9's waiting/question does not survive with the real CLI: AskUserQuestion is followed 4 ms later by a PermissionRequest and H10 overwrites waitingFor with permission_prompt — confirmed by the recorded fixture; the change follows the normative H10 row, so the fix is an arch-epic amendment (deferred for the architect).
  - `[low]` `[patch]` `SessionEnd` on a live known session still sets `title` from `session_title` (hookRows runs the title update after hookRow returns) — confirmed in roster.ts, though 2.1.333's SessionEnd carries no session_title; fixed: `hookRows` skips the title update for `SessionEnd`; the SessionEnd test now sends a `session_title`.
  - `[low]` `[reject]` The no-hook banner compares the browser clock with the core's wall times, so a client clock skewed by more than ~10 min shows or hides the banner wrongly — real, but NTP-synced devices rarely drift that far and the fix needs a server-offset estimate (new state and logic), more than a direct correction.
  - `[low]` `[patch]` The e2e latency checks for criteria 6/7 start at the `hook_received` log line, written after apply and publish, so the core's receive-to-publish time is outside the measured interval — confirmed in ingress.ts apply() and hooks.e2e.test.ts; fixed: `hook_received` logs `receivedAt` (the ingress receive stamp) and the e2e measures criteria 6/7 from it, matching each event to the last hook received before its publish (publish ≤ 50 ms after receipt, client ≤ 1 s after receipt).

## Design Notes

- **Shuffle model (decision).** A replay gives each hook a random delivery delay in [0, 500 ms) after its recorded fire time; a synchronous `PermissionRequest` is delivered before any hook fired after it (Claude Code waits for its response). Under this model the normative table is order-independent; a fully free permutation is not (a `PermissionRequest` after its own `PostToolUse` would leave a false wait), which cannot happen in reality. Compare end `state`, `waitingFor`, `live`, `activity.kind`, `activity.tool`.
- **Reducer order for a hook:** known session? else membership (drop) → H1/H2 for `SessionStart`; H3/H4/H5 guards (PID alive via `isAlive`, header absent = not alive) → event row → `lastActivityAt`/`lastHookAt` → activity → `finish`. "Main" = no `agent_id`; `waitOwner` is `"main"` or the `agent_id`.
- **Decision: census and `lastHookAt` count admitted hooks only** (outside hooks leave no trace). **Decision: `health.updated` for `lastHookAt` at most once per 60 s**, so the client's view lags ≤ 60 s against a 10-minute threshold. **Decision: a core with no valid `hook.token` creates one (0600)**; the installer (1.6) reuses it.
- **Decision: any hook carrying a non-empty `session_title` sets `title`** (arch-epic title precedence), not only H1/H2.
- **Decision: dev record mode** (`AGENT_HUB_DEV=1` + `AGENT_HUB_HOOK_RECORD_DIR`) appends admitted payloads as JSON lines with whitelisted values kept and every other top-level value replaced by `"<redacted>"`; the recorder filters to `$SANDBOX` paths.
- The path's event name must be one of the 11 E01 events, held as a constant list in `adapters/hook-ingress/meta.ts`; a core test asserts it equals the events in `packages/hook-shim/events.json`. Any other name → 404.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean.
- `npx biome check packages e2e scripts docs` (or `npm run lint` when `.claude/worktrees/` is absent) -- expected: clean.
- `npx vitest run packages/hook-shim` -- expected: shim and events tests pass.
- `AGENT_HUB_E2E=1 npx vitest run e2e/src/hooks.e2e.test.ts e2e/src/roster.e2e.test.ts` -- expected: pass.
- `node --conditions=development e2e/src/record-fixtures.ts` -- expected: writes `agents-json.json` and `hooks.json` with `$SANDBOX` paths only.

## Auto Run Result

Status: built

**Summary.** R3's fast path, R2's hook-side discovery and R8's silent hooks. `packages/hook-shim` holds `events.json` (the 11 E01 events, `PermissionRequest` synchronous 30 s / 5 s) and the arch-epic's POSIX shim (header-file token, `--fail`, PID header, always exit 0, silent). The core's hook ingress replaces the 404-only hook guard: token checked in constant time before the body is read, every response empty, 204 sent before the signal applies, only the `HookMeta` whitelist leaves the handler, outside hooks leave no trace, a field-name census of admitted hooks persists in `meta.hook_field_census`, and a dev-only record mode writes redacted payloads. The roster reducer gains rows H1–H14 (openTools, closedToolIds LRU, waitOwner, lastStoppedPromptId, `lastStateHookMono` for P7), tool-based activity kinds and `health.lastHookAt` (published at most once per 60 s); attention hooks bring the next poll forward (`max(now+300 ms, lastEnd+1 s)`). The sidebar shows a no-hook banner when sessions are live and no hook arrived for 10 minutes. The e2e harness answers stdio permission prompts; a gated check covers criteria 6–8 and the core-down silence check; the recorder produced redacted `hooks.json` fixtures.

**Files changed.**
- `packages/hook-shim/{agent-hub-hook,events.json,package.json,test/*}`: shim, event list, shim and list tests.
- `packages/core/src/adapters/hook-ingress/{token,meta,ingress,census,record}.ts` (+ tests): token, whitelist, listener, census, record mode; `hook-guard.ts` deleted.
- `packages/core/src/domain/{roster,signals,roster-sink}.ts` (+ `roster-hooks.test.ts`, `roster-sink.test.ts`, `test/support/hook-replay.ts`): hook rows, activity, health, sink handling.
- `packages/core/src/adapters/agents-poller/poller.ts` (+ test): `requestSoon`.
- `packages/core/src/{main,settings}.ts`, `config.test.ts`, `test/boot.test.ts`: wiring, token, record dir, 401 at the hook port.
- `packages/web/src/{state/roster.ts,components/HealthBanner.tsx,pages/HomePage.tsx}` (+ tests): `coreStartedAt`, no-hook banner.
- `e2e/src/{harness,record-fixtures,fixture-filter,hooks.e2e.test}.ts`, `e2e/src/support/{hook-settings,dev-core,hub-client}.ts` (+ tests): harness permissions, hook settings, gated check, recorder.
- `packages/core/fixtures/claude-2.1.333/{hooks.json,agents-json.json}`: recorded from agent-hub's own sandbox sessions.
- `docs/decisions.md`: the story's build-time calls.

**Review findings.** One quick-lens pass, 5 findings: 3 patched (low: router-level bad URLs bypassed the token check with a JSON body; `SessionEnd` could set the title; e2e latency measured from after publish), 1 deferred (medium: a real `AskUserQuestion` is followed by a `PermissionRequest` that H10 turns into `permission_prompt`, so `question` barely shows; needs an arch-epic change to H10), 1 rejected (low: no-hook banner compares the client clock with core times; skew over 10 min is rare and the fix needs a clock-offset estimate).

**Follow-up review recommendation:** false. Patched: high 0, medium 0, low 3.

**Verification.** After the patches: `npm run build`, `typecheck`, `npm test` (48 files, 385 passed, 2 gated skipped), `contract:check` (schema unchanged), `npx biome check packages e2e scripts docs` (clean); `AGENT_HUB_E2E=1 npx vitest run e2e/src/hooks.e2e.test.ts e2e/src/roster.e2e.test.ts` passed (real `claude`, criteria 6–8, marker leak scan, core-down turn with `--include-hook-events` showing no hook error or notice). The recorder ran during implementation (fixtures committed); not re-run at verification to avoid fixture churn. Matrix audit: every I/O row has a passing test.

**Residual risks.** The deferred `AskUserQuestion`/H10 conflict (criterion 9's `question` holds only until the CLI's own `PermissionRequest`). The table is not order-independent mid-turn: a late main `PostToolUse` of an earlier tool arriving after a `PermissionRequest` clears the wait until `Notification(permission_prompt)` or the debounced poll restores it; sequences ending in `Stop` converge (shuffle model recorded in `docs/decisions.md`). OQ-E01-6: `PermissionDenied`, `StopFailure` and `Notification(idle_prompt)` were never provoked; listed as `notObserved` in `hooks.json` for doctor (story 1.11). `npm run lint` over `.` still trips on another agent's untracked `.claude/worktrees/` (not touched).
