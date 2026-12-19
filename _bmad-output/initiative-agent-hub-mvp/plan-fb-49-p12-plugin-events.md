---
title: 'FB-49 P12: attention, subagents and turns of any plugin'
type: feature
ticket: ''
created: '2026-12-19'
status: in-progress
baseline_revision: '53d055ed34a674bce06fcd8fb17a53359daae39a'
route: full
route_source: pinned
risk: high
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/AGENTS.md'
  - '{project-root}/docs/providers.md'
warnings: [oversized, multiple-goals]
deferred: []
---

<intent-contract>

## Intent

**Problem:** Provider API v2 defines `attention.open/update/resolved`, `subagent.upsert/sign` and `turn.started/ended`, and `docs/providers.md` describes them as working, but the core drops them for every plugin except Claude.

**Approach:** Give the core one generic consumer of these events for every v2 plugin that has no in-process producer of its own: an attention producer on the existing request store, a signs half on the existing watchdog, and a turn and hub-message ledger. Claude keeps its own producers.

## Boundaries & Constraints

**Always:**
- Claude's behaviour does not change: its producers stay, and every existing E03/E04 test stays green with its assertions unedited.
- A plugin sees and changes only its own sessions. Its requests, subagents and turns need a session the roster holds under that provider.
- Request content is kept (memory and store) only while the request is open. Logs carry provider id, event name and a code, never ids of unknown sessions, keys, content or values.
- Sizes and counts are bounded. A flood, a malformed event or an exception hurts only that plugin. A v1 plugin keeps working.
- Capability rules (AD-100): an event whose capability the plugin does not declare is dropped.
- Answers keep the store's claim, first-answer-wins, held resolutions and idempotency.
- No provider name in new core files (`boundary.test.ts`). The contract stays additive for API v1.

**Never:**
- No `attention.detail`, `subagent.report` or anything else of FB-83. No new migration. No change of `docs/backlog.md` or `docs/pause-status.md`. No push, metrics or snapshot code that names a plugin.
- Never `git stash`, never `guard.mjs done|stop`, never merge or push, never touch the running hub.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Open and answer | `attention.open`, then `attention.answer` twice at once | one op reaches the plugin; first 200, second 409 `already_resolved`; detail and input NULL in the store | plugin failure: 502, still open |
| Two producers, same key | two providers open key `k` | two requests; each resolves only its own | none |
| Repeated open, same key and content | still open | no new request; only answerability refreshed | none |
| Same key, other content or session | still open | the old one ends `gone`, a new id opens (nobody approves what they did not see) | none |
| Session asleep/ended, plugin crashed or off | open requests | all end `gone` by `session_end`; a claimed one holds it | in-flight answer: 409 |
| Plugin back, same key and content | resolved row | reopened under the same id | none |
| Core restart | rows left open by a plugin | ended `gone` by `reconcile` at boot, before anything is served; the plugin's re-send reopens them | store error logged |
| Attention capability withdrawn | open requests | end `gone` by `reconcile` | none |
| Open for an unknown, foreign, not-live or ignored session, or over the cap of 100 open | | dropped, one log line per provider, event and code | none |
| Unknown suggestion | `suggestionId` not in the detail | 400, request stays open, nothing delivered | none |
| Subagent silent | no sign for `watchdogSilentMs`/`FlagMs` | `silent`, `flagged_stuck`, false-alarm mark, history; ask goes to the parent as `session.message` origin `watchdog` | no `message` capability or steer: `no_message_channel` |
| Subagents without `watchdog` | tree only | never silent or flagged | none |
| Tool open, plugin declares no `cpu` sign | long tool | `longRunning` only, never flagged | none |
| Session ends or plugin off | running subagents | `session_gone`; `running` again reopens the row | none |
| `turn.started` with the hash of a hub message | within 60 s | counted as hub once; any other hash is `elsewhere` | no hash: not counted |
| Launch, `turn.started` before the op's result | same hash | counted as hub | failed launch: nothing counted |
| `turn.ended` | `at` newer than the session's | `lastTurnEndAt`, unseen mark, one `turn.end` row with its origin | a repeated or older `at` is ignored; a future `at` is now; older than 24 h is dropped |

</intent-contract>

## Code Map

- `packages/core/src/main.ts` -- `onSession`, `onOff`, `onProviderUpdated`, `onEvent`, the reconciler, the `watchdog:` given to `buildApi`, `gatewayControl(...)`, `setSubagentCounter`, stop paths. Only wiring goes here.
- `packages/core/src/domain/attention/requests.ts` -- the store; `attach` takes one producer; key-taking methods serve Claude's `AttentionDomain`.
- `packages/core/src/domain/attention/gateway-delivery.ts` -- delivery by provider and key; reuse as is.
- `packages/core/src/store/attention.ts` -- `reopenAttention`, `getAttentionByToolUse`; columns `host_request_id` (put the plugin key there) and `input_sha256` (put the content hash there) are opaque producer columns.
- `packages/core/src/domain/watchdog/watchdog.ts` -- `SubagentWatchdog` (`SubagentPort`, `WatchdogApi`). `boot()` loads every stored subagent and `closeOrphans` closes every unclaimed metric: both need scoping.
- `packages/provider-claude/src/watchdog/{domain,signs}.ts`, `wiring.ts` (`new WatchdogDomain`) -- how Claude drives the port; `reconcile` and `observe` in `signs.ts` are the model to follow.
- `packages/core/src/domain/metrics/answers.ts` -- `begin/commit/abort/prompt/turnEnd/interrupt`. Claude calls them itself (`provider-claude/src/control/message-sender.ts`, `control-ops.ts`, `sink.ts`); nobody does for other plugins.
- `packages/core/src/api/steer-control.ts` -- `gatewayControl`, the one way messages, launches and interrupts reach a plugin.
- `packages/core/src/domain/attachments.ts` -- `prepare/markSent/finish/release`; for other plugins only `precheck` runs today, so an upload is never bound or marked sent.
- `packages/core/src/domain/roster.ts` -- `upsert(provider, id, {lastTurnEndAt}, stamp)` already stores a turn end; commit with `commitChanges`.
- `packages/contract/src/provider/v2.ts`, `packages/contract/src/v1/attention.ts`, `packages/web/src/components/AttentionCard.tsx` (`answerAtText`).
- `examples/provider-reference/{plugin,fake-agent,plugin.test}.ts`, `e2e/src/providers.e2e.test.ts`, `e2e/src/select-map.ts`.

## Tasks & Acceptance

**Execution** (commit after each milestone; messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`):

M1, attention:
- [ ] `packages/contract/src/provider/v2.ts` -- bound the strings and arrays of the attention, subagent and turn events (design notes) -- the plugin author sees the same limits as the core.
- [ ] `packages/contract/src/v1/attention.ts`, `AttentionCard.tsx` -- optional `answerAtCode` on the summary, worded from the provider's texts before `answerAt`; regenerate the schema with `npm run contract:check`.
- [ ] `packages/core/src/domain/attention/requests.ts` -- several producers.
- [ ] `packages/core/src/domain/attention/plugin-producer.ts` (+ test) -- the generic producer.
- [ ] `packages/core/src/store/attention.ts` -- find a row by session and plugin key; end other providers' rows left open at boot.
- [ ] `packages/core/src/providers/plugin-events.ts` (+ test), `main.ts` -- the one consumer, wired.

M2, subagents:
- [ ] `packages/core/src/domain/watchdog/watchdog.ts` -- options `owns`, `steer`, `watches` with today's behaviour as default; `packages/provider-claude` passes `owns`.
- [ ] `packages/core/src/domain/watchdog/plugin-subagents.ts` (+ test), `plugin-events.ts`, `main.ts` -- signs half and the composite `WatchdogApi` routed by the session's provider.

M3, turns and ledger:
- [ ] `packages/core/src/domain/plugin-turns.ts` (+ test), `packages/core/src/api/steer-control.ts` (+ tests), `plugin-events.ts`, `main.ts`.

M4, reference plugin, e2e, docs:
- [ ] `examples/provider-reference/*` -- requests kept in the agent until answered and re-sent on `watch`; suggestions, questions, `gone` for an unknown key; background workers with signs; `turn` events with the prompt hash; attachments given to the agent beside the text and shown in the conversation.
- [ ] `e2e/src/providers.e2e.test.ts` -- every `it.todo` becomes a real step; also crash with an open request and reopen, and a core restart. Update the file header.
- [ ] `e2e/src/select-map.ts` (+ its test) -- the new files and `domain/watchdog/` also select `providers`.
- [ ] `docs/providers.md`, `docs/decisions.md` (entry at the top, 2026-12-19) -- correct what differs.

**Acceptance Criteria:**
- Given the reference plugin in a dev core, when its agent asks for permission, then `GET /api/v1/attention` lists it, the session's `attentionCount` is 1, and an answer through the API reaches the agent.
- Given a connected Claude and another plugin, when either plugin's subagents or requests change, then the other's rows, metrics and memory stay as they were.
- Given a plugin without the capability, when it sends the event, then nothing reaches the API and one log line says so.
- Given a hub message to a plugin session, when its turn starts and ends, then `hub_messages` has one matched row, `answer.message` one `hub` row and `turn.end` one `hub` row.
- Given all existing tests, when the suites run, then none was edited to pass.

## Implementation Notes

**2026-12-19 03:45, after the usage limit.** Commit 4316cc03 holds the first implementer's work; it typechecks. Written: the contract bounds, `requests.ts` (several producers), `plugin-producer.ts`, `plugin-subagents.ts`, `plugin-turns.ts`, `plugin-events.ts`, the store functions, the `steer-control.ts` ledger, `main.ts`, the web text. Missing: every test, most of the reference plugin, e2e, the select map, docs.

Part A, core (files under `packages/`), corrections found when judging the work against this plan:
- A1 `plugin-turns.ts` `ended`: it compares with `record.lastTurnEndAt`, which the roster already moved when the plugin's idle upsert arrived first, so a real turn is lost by a race of milliseconds. Keep the last counted end per session in its own bounded memory and count when `at` is newer than that. Call `setTurnEnd` only when `at` is newer than the record's. With no memory of the session, an `at` before this core started moves the mark but is not counted (a replay after a restart). `sessionGone` must not drop `lastStart` or the last counted end (a resync after a crash would count again), only `turnEnded`.
- A2 `started`: drop one older than 24 h, as `ended` does.
- A3 `plugin-subagents.ts`: a reopen uses `restartClock`, not `sign` (no automatic ask for the first silence after it). An opened or closed tool also calls `setActivity` (working, the tool or null), also at first sight.
- A4 `plugin-events.ts` `sessionsCommitted`: for a live session, `republish` when its change is `added`, else `askChanged`, as `signs.ts` `observe` does.
- A5 `providerUpdated`: attention is withdrawn per kind (`permission`, `question`); when `subagents` is withdrawn the plugin's running subagents end `reconciled`.
- A6 uploads of a session id with a provider prefix: check that `UploadService.bind` and `sessionDir` accept `reference:s1` safely on every OS (a colon is not allowed in a Windows file name); keep the folder of a UUID session as it is.
- A7 unit tests for every row of the matrix: `plugin-producer.test.ts`, `plugin-subagents.test.ts`, `plugin-turns.test.ts`, `plugin-events.test.ts`, new cases in `requests.test.ts`, `steer-control.test.ts`, `watchdog.test.ts`, the contract's `provider-v2.test.ts` and `AttentionCard.test.tsx`. Include both races: a session that ends while an answer is in flight (held, 409), and two providers with the same key.

Part B, reference plugin and e2e (files under `examples/` and `e2e/`): the M4 tasks except docs.

## Plan Change Log

## Review Triage Log

## Design Notes

**Store.** `attach(producer)` stays and names the in-process producer: the key-taking methods without a provider act for it, so Claude's code does not change. `connect(producer)` adds one for another provider and returns a port with the same methods bound to it. A request carries its provider; the key index is per provider; delivery, `answerAt`, `released`, `settle` and `reconciled` go to the request's own producer; `projectForgotten` to all. New optional producer hooks: `vet(row, detail, input)` (a refusal before the claim) and `answerAtCode(row)`. `open` takes `reopenId` for a resolved row. A tool-use id already used by another open request of the session is stored as null.

**Attention producer.** Channel `host` when answerable, else `none`; `source` is the provider id; wire `answerAt` falls back to `host`. Content hash = SHA-256 over session, agent, kind, tool and detail. Reopen candidates: the row with the same session and key when the hash is equal, else the resolved row of the same tool call. `by: elsewhere` gives `answered_elsewhere`; `by: gone` gives `gone` by `interrupt`. `inputText` is cut at `ATTENTION_INPUT_TEXT_BYTES` on a character boundary. A suggestion scope outside the v1 enum is `other`. The plugin reports the session's `waiting` state itself.

**Bounds.** key, agentId, toolUseId 200; toolName and openTool 256; agentType 128; at most 20 suggestions (label 300, subject 1000), 10 questions with 20 options (question text and descriptions 4000, header and labels 300); `promptHash` 64 lower-case hex. 100 open requests per plugin; 200 unfinished subagents per session and 1000 per plugin.

**Watchdog.** A second `SubagentWatchdog` for the sessions of other plugins. It boots before `runtime.prepare()`: sessions sleep then, so its running rows end `session_gone` and their metrics close, before Claude's instance closes orphans; its own `closeOrphans` is a no-op. `owns(sessionId)` scopes `boot`; a session the roster does not know stays Claude's, as today. `steer` narrows the ask by the plugin's `message` capability. `watches(t)` is false when no `watchdog` is declared, or a tool is open and `cpu` is not declared (time in a tool alone never counts, AD-65). `openAgentWaits` comes from the open requests. On wake, as Claude's: the clock restarts, subagents of sessions not live end.
- `subagent.upsert`: first sight `finished` is ignored; `running` after `finished` reopens with a restarted clock. A change (reopened, a tool opened or closed) is a sign of life; an identical repeat is not, so a periodic resync cannot hide silence. Default end reason `stopped`, shape `unknown`, type `agent`.
- `subagent.sign`: only declared kinds, only a running subagent, never backwards in time, future is now, the monotonic time shifted by the same delay; at most one a second. `cpu` without `toolBusy` means busy.

**Turns and ledger.** `gatewayControl` gets an optional `ledger(provider)`; null for a provider that keeps its own (Claude). Message and continue: `begin` before the op, `commit` or `abort` after; origin `watchdog` is kind `watchdog`; an accepted interrupt is recorded. A launch has no session id yet: the hash waits per provider and the first matching `turn.started` of a session first seen after the launch began binds it. The hash is of `text` exactly as the op carries it. `turnEnded` for the ask rule: set by `turn.ended`, cleared by `turn.started` or the session's end. For message and continue the same path binds the uploads and marks them sent (`prepare`, `markSent`, `finish`), passing paths, not the composed block.

## Verification

Run independent checks at the same time; never two heavy suites at once.

**Commands:**
- `npm run build` -- expected: exit 0
- `npm run typecheck`, `npx biome check .`, `npm run contract:check` (together) -- expected: exit 0, schema change additive
- `npm test` -- expected: all green
- `npm run e2e:changed -- --since master` (after the commit, under the machine-wide lock) -- expected: all selected suites green
