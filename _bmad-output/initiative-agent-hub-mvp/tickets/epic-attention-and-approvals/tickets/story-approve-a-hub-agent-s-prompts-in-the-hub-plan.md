---
title: "Approve a hub agent's prompts in the hub (E03 story 1)"
type: feature
ticket: '1'
created: '2026-12-02'
status: built
baseline_revision: 'f0bb28819c10cf21a4ed2cc2c7d4744a58034671'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/tickets/story-approve-a-hub-agent-s-prompts-in-the-hub.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** A hub-launched agent's permission prompt reaches the core as a host `permission.request` frame but is kept only in `HostLink.pending`: nothing shows it, and no interface can answer it (E02 rule, lifted by the user's 2026-12-01 decision).

**Approach:** Add the attention domain (lifecycle with an internal `answering` claim, compare-and-set, AD-50) fed by host frames, the `attention_requests` table, `Snapshot.attention`, `Session.attentionCount`, `GET /api/v1/attention[/{id}]`, the async command `attention.answer` routed to the host's `permission.answer` (AD-54, with one session-scope suggestion as `updatedPermissions`), `attention.*` events carrying summaries only (AD-51), and in the web client the "Attention (n)" list, the request card and the sidebar mark. The story file's requirements 1–12 are the acceptance criteria and all must pass.

## Boundaries & Constraints

**Always:**
- Only `attention.answer` from a paired device answers (C3); the hub never edits tool input (`updatedInput` = the request's own `input`) and offers only suggestions whose `destination` is `session`; `updatedPermissions` = exactly the one chosen suggestion object as received.
- AD-18/AD-51: tool input, description and suggestions live in core memory and `attention_requests.detail_json` only while the row is `open`; the resolving transaction nulls `detail_json`; the daily retention step nulls any non-open `detail_json`. Deny messages are never stored (not in `commands`, rows, logs). Events, snapshot and the ring buffer carry `AttentionSummary` only. Logs: ids, states, codes, durations.
- API changes additive (`contract:check` green); every route and the command need a paired-device token.
- Tests: ports only through `AGENT_HUB_TEST_PORT_OFFSETS=2300-2399` or ephemeral; temp homes under `/tmp` (socket paths ≤103 bytes); never `~/.agent-hub`, ports 47800/47801, or write the real `~/.claude/settings.json`. Real-`claude` runs only under git-ignored `sandbox/`, haiku, harmless prompts, gated `AGENT_HUB_E2E=1`, `--no-file-parallelism`; every host stopped afterwards. Fixtures rewritten only with `AGENT_HUB_RECORD=1`.

**Never:**
- No change to E02 host frames beyond the already present optional `permission.answer.updatedPermissions`; no change to `sessions.interrupt`/`stop` behaviour.
- No held hooks, ingress changes, `events.json`, matching, AD-53 elsewhere signals, poll-only requests (3.2); no `AskUserQuestion` requests, `answers` building or question form (3.3); no reload/re-classification of open rows across a restart, `answerAt` values, route `answer_tool` (3.4); no notifications, badge, `alert` (3.5); no `answer.*` metrics or weekly `attention` read (3.6). No hub permission rules, no suggestion with any other destination.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Open | host `permission.request` (tool ≠ AskUserQuestion) on a host-held session | row `open`, `channel host`, `answerable true`, `toolUseId`/`agentId` from the frame; `attention.opened`; `session.updated` with `attentionCount` +1 | — |
| Allow | `{behavior: allow}` | `permission.answer {allow, updatedInput: input}`; on ack ok → `answered_in_hub`, `decision allow`, `resolvedBy hub`, device name; `attention.resolved`; detail null | — |
| Allow for session | `{behavior: allow, suggestionId}` offered | as Allow plus `updatedPermissions: [suggestion]` | unknown id, or with `deny` → 400 `bad_request`, row stays open, nothing sent |
| Deny | `{behavior: deny, message?}` | `permission.answer {deny, message ?? "Denied in agent-hub"}` → `answered_in_hub`, `decision deny` | — |
| Race | two answers at once | first claims `answering`; the second awaits that outcome, then runs the compare-and-set again | resolved → 409 `already_resolved {state, resolvedBy}`; exactly one `permission.answer` |
| Channel fails | ack timeout (`hostCommandTimeoutMs`), link closed or missing | request back to `open`, `channel_failed` | 502; later answer can win |
| Closed during answering | host `permission.closed {cancelled\|interrupted}` or `exiting` while `answering` | held; applied only if the channel then fails | ack ok wins; else row `gone` and 409 `already_resolved` |
| Gone | host `permission.closed {interrupted}` / `{cancelled}` / `exiting` or `link_lost {hostAlive:false}` | `gone`, `resolvedBy interrupt` / `session_end`; `attention.resolved` | — |
| Lookups | unknown id; resolved id | — / `{summary, detail: null}` | 404 `attention_not_found` / 200 |
| Payload | `answers` present (no question kinds yet) | — | 400 `bad_request` |
| Boot | `open` rows left from a previous core run | resolved `gone`, `resolvedBy reconcile`, detail nulled (3.4 replaces this) | — |

</intent-contract>

## Code Map

- `packages/contract/src/host/v1.ts` -- `PermissionRequestFrame` (84: `suggestions: unknown[]|null`, `decisionReason`, no description/title), `PermissionAnswerFrame` (250: `updatedPermissions` already optional), `PermissionClosedFrame` (151), `ReadyFrame.pending` (126). Do not change.
- `packages/contract/src/v1/{index,events,sessions,snapshot,commands,errors}.ts`, `schema/v1.json`, `scripts/contract-check.ts` -- `v1Schemas` (index 205), `EventTypes` (events 19), `CommandNames` (commands 33), `ErrorCodes` (errors 7), `Snapshot` (snapshot 11), `Session` (sessions 39–69). New required props on existing objects pass the check; regenerate via `npm run contract:check`; `test/steer-commands.test.ts` is the test model.
- `packages/core/src/adapters/host-link/link.ts` -- `HostLink.receive` (192–237) keeps `pending` (82) for `permission.request`/`closed` but raises no signal; `adoptReady` (240); `command(frame, timeoutMs) → {kind:"ack",ack}|{kind:"failed",why}` (120); `onClose` (248) → `link_lost`; `HostLinks.get(sessionId)` (295). Add an `onPermission` (request/closed) callback and surface `ready.pending`.
- `packages/core/src/domain/{roster,roster-sink,signals}.ts` -- `applyAndCommit` (sink 43) → `publishChanges` (67); `wire()` (roster 286) = `toWireSession` + steer + warning; `touch`/`finish` (1334/1351) emit `session.updated` only on wire diff inside a roster change; `hostEnded` (804) for HL4; `load` (271) turns stored `host` into `none`.
- `packages/core/src/store/{sessions,commands,migrate,retention,devices}.ts` -- `StoredWireSession` (sessions 108), `inTransaction` (commands 59, sync only), migrations `0001`/`0002` (gapless numbering; tests `migrate.test.ts:19,67`, `test/boot.test.ts:208,~220`), retention `delete_rows` array (79–110; `retention.test.ts:87` asserts `deleted`), `getDevice(db,id)?.name` (devices 62).
- `packages/core/src/api/{commands,steer-commands,server,snapshot-route,conversation-routes,errors}.ts` -- `registerAsyncCommand` (commands 115; `run(body, {deviceId, bodyHash})`, `accepted`/`rejected(…, details?)`; `afterCommit` without `withOrigin`), `sessions.interrupt` (steer 147) as the model; `ApiContext` (server 37–69), registration (134–144); GET model (conversation 65), `ApiError`.
- `packages/core/src/events/bus.ts` (`publish` 110, ring 2000/15 min, no validation), `api/events-socket.ts` (connected clients, for `desk`).
- `packages/core/src/main.ts` -- boot order (store 194, roster 223, bus 245, sink 269, `HostLinks` 438 with `onSignal` 443, launcher 453, `buildApi` 476), shutdown 631; `config.ts` `hostCommandTimeoutMs` (5000).
- `packages/core/test/support/{api,ws,device-client}.ts`, `fake-host.mjs` -- `createTestApi` (api 102), `pairedDevice(api, name)` (api 282) twice for two devices; `fake-host.mjs` has no permission support (pending always `[]`, line 100): add markers.
- `packages/session-host/src/host.ts` -- `canUseTool` (380–417), `answer` (261–288) already forwards `updatedPermissions`; `test/fake-claude.mjs` `[[perm]]` sends a `setMode acceptEdits` `session` suggestion and records responses to `${FAKE_CLAUDE_RECORD}.answers`.
- `packages/web/src/{router.ts,App.tsx,pages/HomePage.tsx,components/SessionRow.tsx,state/roster.ts,api/client.ts,pages/ConversationPage.tsx,styles.css}` -- regex routes + `*Path` helpers; App split layout (69–98); sidebar header (HomePage 38–47, `useNow`); row chips (SessionRow 156–163), project colour via `projects[].color`; `load()` (roster 209–217) and `fold()` (264–304); `sendCommand`/`requestJson`/`ApiError.details`; `STEER_CODE_TEXT` pattern (ConversationPage 251); tests are node `renderToStaticMarkup` and `FakeSocket`. Full-object `Session` fixtures (core and web tests) need `attentionCount: 0`.
- `e2e/src/launch.e2e.test.ts`, `e2e/src/support/{dev-core,hub-client,hook-settings,paths}.ts` -- gated real-CLI pattern: `/tmp` home, `sandbox/e2e/<proj>`, `HubClient.pair`, `sessions.launch` haiku `permissionMode: default`, host log, teardown.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/attention.ts` (+ `events`, `sessions`, `snapshot`, `commands`, `errors`, `index`, `schema/v1.json`, `test/attention.test.ts`) -- per E03 contract.yaml: `AttentionKind/State/Channel/AnswerAt/ResolvedBy`, `AttentionSummary` (+ `deviceName`), `AttentionDetail`, `Attention`, `AttentionAnswer` body, `AnswerResult`, `AttentionList`, event data for `attention.opened|updated|resolved`; `Snapshot.attention`, `Session.attentionCount`; command `attention.answer`; error codes `attention_not_found`, `already_resolved`, `not_answerable`, `invalid_answers`. `Session.alert/alertAt` stay for 3.5.
- [x] `packages/core/migrations/0003-e03-attention.sql`, `src/store/attention.ts` -- table and indexes per arch Data schema (STRICT, "numbered at merge" header); insert, resolve (state, times, decision, device, `detail_json = NULL` in one statement), list open/recent, get; retention step nulling non-open `detail_json` and deleting rows >400 days; update migrate/boot/retention tests.
- [x] `packages/core/src/domain/attention/{domain,suggestions,input-text}.ts` (+ `*.test.ts`) -- lifecycle and compare-and-set per Design Notes; suggestion filter and labels; `inputText` builder (Bash `command`; Edit/Write/MultiEdit `file_path` + text; else pretty JSON; ≤64 KiB, `cut`); in-memory detail and counts; boot sweep of open rows; `desk` from connected event sockets.
- [x] `packages/core/src/adapters/host-link/link.ts`, `domain/roster.ts`, `store/sessions.ts`, `domain/roster-sink.ts` -- deliver `permission.request`, `permission.closed`, `ready.pending` and HL4 to the domain after the roster rows; `wire()` adds `attentionCount` from the domain; a roster method that re-emits `session.updated` when only the count changed.
- [x] `packages/core/src/actuators/approval-responder.ts` -- `channel host`: build `permission.answer` and await `link.command`; map ack/failure to outcomes (Design Notes).
- [x] `packages/core/src/api/{attention-routes,attention-commands,snapshot-route,server}.ts`, `main.ts` -- routes, the async command (body validation → 400 `bad_request`), snapshot field, wiring; nothing of the body but its hash is stored for idempotency (prove the deny message is absent from `commands`).
- [x] `packages/core/test/support/fake-host.mjs` -- markers: a permission request with given suggestions (incl. all five destinations), answer → ack + `permission.closed {answered, core}`, a no-ack mode, interrupt → `closed {interrupted}`, pending in `ready`.
- [x] Core tests: domain unit (lifecycle, two answers, answer vs host close, channel failure revert, suggestion filter dropping every non-`session` destination, boot sweep, AD-18 nulling); `test/api/attention.test.ts` against the fake host (criteria 1–6, 8, 9, 11 incl. two `pairedDevice`s, ring buffer and log scan, `hub.db` scan for input/message bytes after resolve).
- [x] `packages/session-host/test/host.test.ts` -- allow with `updatedPermissions` equal to the offered suggestion reaches the fake CLI's recorded response; deny message reaches it (extend existing cases if already covered).
- [x] `e2e/src/attention.e2e.test.ts` -- gated real-CLI run in `sandbox/e2e/proj-att` (haiku, default mode): criterion 1 timings, 2 (file exists), 3 (deny message in the tool result, no file, agent finishes its turn and answers a follow-up), 10 (Write prompt: record which suggestions arrived, keys and destinations only, in Implementation Notes; allow with the session suggestion; a second write in that session raises no `permission.request`; a second launched session in the project still asks; sha256 of every settings file in the project `.claude/` and of `$HOME/.claude/settings*.json` unchanged, read-only); stop every host.
- [x] `packages/web/src/{router.ts,App.tsx,api/attention.ts,state/roster.ts,pages/AttentionPage.tsx,components/AttentionCard.tsx,components/SessionRow.tsx,pages/HomePage.tsx,styles.css}` (+ tests) -- `/attention` list (oldest first: project colour, session title, kind, tool, "waiting since"), `/attention/:id` card (subagent label, description, input in `<pre>` as text, Allow, Deny + optional message, one button per suggestion, error text per code), fade "Answered in the hub on <device>" / "Answered elsewhere" / "No longer waiting" on resolve; "Attention (n)" in the sidebar header; row mark when `attentionCount > 0`; roster state folds snapshot `attention` and `attention.*` events.
- [x] `docs/decisions.md` -- build-time calls: description = `decisionReason`, boot sweep, AskUserQuestion not opened until 3.3, second-answer wait, suggestion ids and labels.

**Acceptance Criteria:**
- Given the story file's requirements 1–12, when the Verification commands run, then each is proven by the layer its requirement 12 names, and the real-CLI run's timings and the suggestions it saw are in Implementation Notes.
- Given the high-risk manual notes, when the real-CLI run finishes, then a denied prompt left no file and the agent kept working, and no settings file in the sandbox project or `$HOME/.claude` changed or appeared after the session-scope allow.

## Implementation Notes

**Real-CLI run** (`e2e/src/attention.e2e.test.ts`, Claude Code 2.1.333, haiku, default permission mode, `sandbox/e2e/proj-att`, 2026-12-02; full record in `sandbox/e2e/attention-timings.json`, git-ignored):

- Criterion 1: `attention.opened` reached the test client 3 ms after the host logged `permission_request` (limit 2 s); the snapshot held the one summary and `attentionCount: 1`; the event had no input; `GET …/attention/{id}` returned the command in `detail.inputText`.
- Criterion 2: `attention.answer allow` accepted in 5 ms; the file existed 409–612 ms after the answer (three runs); `detail` null afterwards.
- Criterion 3: deny with "use the tmp folder" → the agent's error `tool_result` carried the message, no file, the agent made no further prompt in that turn (`promptsAfterDeny: 0`) and replied to a follow-up ("AFTER"); the message was in none of the files scanned as raw bytes after the run: `hub.db`, `hub.db-wal` and `hub.db-shm`, and every file under the dev core's `<home>/logs/` (the core log and the session's host log). It was also absent from the core's stderr log lines.
- Criterion 10: suggestion shapes Claude Code sent (types, destinations and field names only, from the core's `attention_opened` log):
  - `Bash` (`touch att-allow.txt`): `addRules:localSettings[behavior,destination,rules,type]`, `addDirectories:session[destination,directories,type]`, `setMode:session[destination,mode,type]` → the hub offered `sug_1` "Allow access to <project root> for this session" and `sug_2` "Allow all edits for this session".
  - `Write` (`att-write-1.txt`): `setMode:session[destination,mode,type]` only → offered `sug_0` "Allow all edits for this session"; the story's assumption holds, no other prompt was needed.
  - Allow with `sug_0` wrote the file; a second Write in that session raised no `permission.request` (host log: one request); a new session in the project still asked; every settings file (none in the project `.claude/`, none in the repo `.claude/`, `$HOME/.claude/settings.json`) hashed byte-for-byte equal before and after, and none appeared.
- Every host the test started was stopped (`pgrep -f agent-hub-host` empty afterwards).
- One earlier run timed out waiting for the follow-up reply "AFTER" (prompt "Reply with only the word AFTER."); the follow-up now says "Do not use any tool. …" and the test accepts any reply after it, recording whether it was the word (`followUpSaidAfter`) and any prompt it had to deny (`promptsInFollowUp`).
- Ticket notes for later stories of this epic (`tickets.py note`): story 4 — replace the boot sweep (`AttentionDomain.boot`, `sweepOpenAttention`) with the AD-56 re-classification; story 6 — `attention_requests` rows cascade with their session, which retention deletes after `historyDays` (90), so the AD-59 source lives ~90 days, not 400.
- Review patch: `permission.closed {cancelled}` (the real host sends it for every open request before `exiting`, on stop and on any end) is `gone`/`session_end`; `{interrupted}` stays `gone`/`interrupt`. The fake host now closes pending requests in the real host's order; criterion 6 is proven for stop without interrupt (`session_end`), default stop (`interrupt`) and `sessions.interrupt` (`interrupt`).
- Test runs on this Mac flaked three times on spawned-core tests unrelated to this diff (`pair.test.ts` core exit 75, `boot.test.ts` and `swttch-e2e.test.ts` admin.sock ENOENT, `session-host` stale-socket teardown ENOTEMPTY) while the sibling story-2.3 worktree ran its suite in the same 2300–2399 port range; each passed in isolation and the full suite passed once the sibling run ended.

## Plan Change Log

- `domain/roster-sink.ts` is unchanged: host frames reach the domain through one `hostSignal` function in `main.ts` (and `test/support/api.ts`) that runs `applyAndCommit` and then `AttentionDomain.hostSignal`, plus the new `HostLinksOptions.onPermission` for `permission.request`/`permission.closed`. The roster gained `setAttentionCounter` (for `wire()`) and `wireIfInRoster` (the domain publishes `session.updated` when only the count changed).
- Added `AttentionDomain.forgetProject` (called from `projects.remove`) and the web fold drops a removed project's requests; `attention_opened` logs `suggestionShapes` (metadata only) to record criterion 10's suggestions.

## Review Triage Log

### 2026-12-02 — Review pass
- verdicts: 4 findings — high 0, medium 1, low 3, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` A real host exit ended open requests `gone`/`interrupt`, not `session_end` (criterion 6): the host closes every pending request `cancelled` before `exiting`, the domain mapped `cancelled` to `interrupt`, and the fake host never closed pending on stop/exit so the core test passed only against the fake — fixed: `cancelled` → `session_end`, `interrupted` → `interrupt`; fake host closes pending like the real one; domain and API tests cover stop without interrupt, default stop and interrupt; decisions.md bullet updated.
  - `[low]` `[reject]` A hub answer whose ack times out but which the host applied later is recorded `answered_elsewhere` (the `by: core` of `permission.closed {answered}` is ignored), and a close without its ack reverts the request to `open` — needs an ack lost or later than 5 s while the host's `closed` frame, sent just before the ack on the same socket, arrives; unlikely in use, and the fix adds attempt tracking and new branches to the claim.
  - `[low]` `[reject]` `attention_requests` rows cascade with their session, which retention deletes after `historyDays` (90), so AD-59's 400-day retention does not hold — the arch-epic's own schema sets the cascade; no reader of rows older than a week exists before story 6; settling it needs a schema or retention design choice, recorded as a ticket note for story 6.
  - `[low]` `[patch]` The real-CLI deny check scanned only `hub.db` (not the WAL) and the core's stderr (not host logs), less than Implementation Notes claimed — fixed: the e2e scans `hub.db`, `-wal`, `-shm` and every file under `<home>/logs/` as raw bytes; rerun passed 3/3; the notes line states exactly what is checked.

## Design Notes

- **Claim.** `answer()` is synchronous up to the claim: unknown → 404; `answering` → await that in-flight promise, then retry once; not `open` → 409 `{state, resolvedBy}`; validate body (400 leaves it `open`); set `answering`, remember elsewhere signals arriving meanwhile, then `await responder`. Ack ok → `answered_in_hub` (ignore the held signal). Failure (`timeout`/`closed`/no link) → apply a held signal (then 409 `already_resolved`) else revert to `open` and 502 `channel_failed`. Not-ok ack `no_such_request`/`already_closed` → `gone` (`resolvedBy` from the held signal, else `session_end`) and 409; other codes → revert and 502.
- **Persist then await.** Each state move is one synchronous `inTransaction`; never across an await. Events published after commit.
- **Suggestion ids** are `sug_<index in the original suggestions array>`; label: `setMode acceptEdits` → "Allow all edits for this session"; other `setMode` → "Switch to <mode> for this session"; `addRules` allow → "Allow <Tool>(<ruleContent>) for this session"; `addDirectories` → "Allow access to <dirs> for this session"; any other session entry → "Apply for this session: <type>".
- **Description.** The host frame carries no Claude Code description (frames unchanged per Boundaries); `detail.description = decisionReason`, `title = null`.
- **Boot.** Open rows from a previous run become `gone`/`reconcile` at boot; a reconnecting host's `ready.pending` (2.3) then opens fresh requests. Story 3.4 replaces this with re-classification.
- **HL4 vs link loss.** `link_lost {hostAlive:true}` keeps requests open (answering fails as `channel_failed`); `exiting`, `link_lost {hostAlive:false}` → `gone`/`session_end`; `ready` with `pending` → open unknown requestIds, `gone` the rest of that session.

## Verification

**Commands:**
- `npm run build && npm run typecheck && AGENT_HUB_TEST_PORT_OFFSETS=2300-2399 npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean after the committed regen.
- `npx biome check .` -- expected: clean.
- `AGENT_HUB_E2E=1 AGENT_HUB_TEST_PORT_OFFSETS=2300-2399 npx vitest run --no-file-parallelism e2e/src/attention.e2e.test.ts` -- expected: pass against real `claude` (haiku) in `sandbox/e2e/proj-att`; afterwards `pgrep -f agent-hub-host` lists none of the test's hosts.

**Manual checks (if no CLI):**
- Built web client against a dev core on a `/tmp` home (offset in 2300–2399): open "Attention (1)", the card shows a `<script>` command literally, Allow/Deny/suggestion work, a resolved card fades.

## Auto Run Result

Status: built

**Summary.** E03 story 1 (R1, R2, R4): a hub-launched agent's permission prompt opens an attention request (AD-50) from the host's `permission.request`; the snapshot (`attention`), `Session.attentionCount` and `attention.opened|updated|resolved` events carry summaries only (AD-51); `GET /api/v1/attention[/{id}]` serves the list and the open request's detail; the async idempotent `attention.answer` claims the request by compare-and-set (a second answer waits, then gets `already_resolved`), routes allow / deny with message / one session-scope suggestion as `updatedPermissions` to the host's `permission.answer` (AD-54), and maps ack failure to 502 `channel_failed` with the request open again. Interrupt makes requests `gone`/`interrupt`, host end `gone`/`session_end`. Only `destination: session` suggestions are offered. Display text lives in memory and `detail_json` only while open. The web client gains "Attention (n)", the `/attention` list, the `/attention/:id` card (input as text, Allow, Deny with message, suggestion buttons, fade with who answered) and the sidebar row mark.

**Files changed.**
- `packages/contract/src/v1/{attention,commands,errors,events,index,sessions,snapshot}.ts`, `schema/v1.json`, `test/attention.test.ts`: API v1 E03 additions (additive).
- `packages/core/migrations/0003-e03-attention.sql`, `src/store/{attention,retention,sessions}.ts`: table, store, AD-18 retention step (migration numbered at merge).
- `packages/core/src/domain/attention/{domain,suggestions,input-text}.ts` (+ tests): lifecycle, claim, suggestion filter and labels, input text.
- `packages/core/src/actuators/approval-responder.ts` (+ test): host channel routing.
- `packages/core/src/adapters/host-link/link.ts`, `domain/roster.ts`, `main.ts`, `api/{attention-routes,attention-commands,snapshot-route,server,project-commands}.ts`: wiring, routes, command, count on the wire.
- `packages/core/test/{api/attention.test.ts,support/fake-host.mjs,support/api.ts}` and fixture updates: API tests against a fake host that behaves like the real one.
- `packages/session-host/test/host.test.ts`: `updatedPermissions` reaches the CLI.
- `e2e/src/attention.e2e.test.ts`: gated real-CLI run (criteria 1, 2, 3, 10).
- `packages/web/src/{App.tsx,router.ts,api/attention.ts,state/roster.ts,pages/AttentionPage.tsx,pages/HomePage.tsx,components/AttentionCard.tsx,components/SessionRow.tsx,styles.css}` (+ tests).
- `docs/decisions.md`: build-time calls; ticket notes added to stories 4 and 6.

**Review findings.** Quick lens, 4 findings: 2 patched (medium: host exit ended requests as `interrupt` because `cancelled` was mapped to `interrupt` and the fake host diverged from the real one; low: e2e "stored nowhere" scan missed the WAL and host logs), 2 rejected (low: a late-ack hub answer recorded `answered_elsewhere` — needs a lost or >5 s ack after the host's close arrived, fix adds branches; low: attention rows cascade with sessions deleted after 90 days, against AD-59's 400 — the arch-epic's own schema, no reader before story 6, recorded as a ticket note for story 6). Deferred: none.

**Follow-up review recommendation.** false — first pass patched 0 high, 1 medium, 1 low.

**Verification.** After the patches: `npm run build`, `npm run typecheck`, `AGENT_HUB_TEST_PORT_OFFSETS=2300-2399 npm test` (906 passed, 20 skipped), `npm run contract:check` (schema unchanged after the regen), `npx biome check .` — all clean. Real-CLI e2e (`AGENT_HUB_E2E=1 … e2e/src/attention.e2e.test.ts`, Claude Code 2.1.333, haiku, `sandbox/e2e/proj-att`) passed 3/3 twice after the patches; no host of this worktree left running. Matrix audit: every I/O row is covered by a domain, responder or API test that ran and passed.

**Residual risks.** Manual browser click-through not done (render tests only). A request reopened from `ready.pending` after the boot sweep is unit-tested only (host reconnect is story 2.3). Resolved text may linger in SQLite free pages until overwritten (`secure_delete` off). Migration `0003` must be renumbered if 2.3 lands a `0003` first. Spawned-core tests flake when another worktree uses the same 2300–2399 port range at the same time.
