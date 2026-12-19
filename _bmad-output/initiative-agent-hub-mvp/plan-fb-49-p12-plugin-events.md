---
title: 'FB-49 P12: attention, subagents and turns of any plugin'
type: feature
ticket: ''
created: '2026-12-19'
status: built
baseline_revision: '53d055ed34a674bce06fcd8fb17a53359daae39a'
route: full
route_source: pinned
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/AGENTS.md'
  - '{project-root}/docs/providers.md'
warnings: [oversized, multiple-goals]
deferred:
  - summary: >-
      attention.answer names only the key, so an answer under way can reach new content under a reused key.
    evidence: |-
      Needs a plugin that breaks the documented key rule. Closing it takes an additive op field (a content hash) that the plugin checks.
    location: packages/contract/src/provider/v2.ts
    severity: low
  - summary: >-
      Files attached to a launch are neither bound to the session nor marked sent for plugins other than Claude.
    evidence: |-
      The session id is known only after the launch, and binding moves the file whose path the plugin already got.
    location: packages/core/src/api/steer-control.ts
    severity: medium
  - summary: >-
      Worker plugins never get the reconcile op, so nothing asks them to resync after the Mac wakes.
    evidence: |-
      ProviderRuntime.reconcile calls inline plugins only. Predates P12.
    location: packages/core/src/providers/runtime/runtime.ts
    severity: medium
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
- [x] `packages/contract/src/provider/v2.ts` -- bound the strings and arrays of the attention, subagent and turn events (design notes) -- the plugin author sees the same limits as the core.
- [x] `packages/contract/src/v1/attention.ts`, `AttentionCard.tsx` -- optional `answerAtCode` on the summary, worded from the provider's texts before `answerAt`; regenerate the schema with `npm run contract:check`.
- [x] `packages/core/src/domain/attention/requests.ts` -- several producers.
- [x] `packages/core/src/domain/attention/plugin-producer.ts` (+ test) -- the generic producer.
- [x] `packages/core/src/store/attention.ts` -- find a row by session and plugin key; end other providers' rows left open at boot.
- [x] `packages/core/src/providers/plugin-events.ts` (+ test), `main.ts` -- the one consumer, wired.

M2, subagents:
- [x] `packages/core/src/domain/watchdog/watchdog.ts` -- options `owns`, `steer`, `watches` with today's behaviour as default; `packages/provider-claude` passes `owns`.
- [x] `packages/core/src/domain/watchdog/plugin-subagents.ts` (+ test), `plugin-events.ts`, `main.ts` -- signs half and the composite `WatchdogApi` routed by the session's provider.

M3, turns and ledger:
- [x] `packages/core/src/domain/plugin-turns.ts` (+ test), `packages/core/src/api/steer-control.ts` (+ tests), `plugin-events.ts`, `main.ts`.

M4, reference plugin, e2e, docs:
- [x] `examples/provider-reference/*` -- requests kept in the agent until answered and re-sent on `watch`; suggestions, questions, `gone` for an unknown key; background workers with signs; `turn` events with the prompt hash; attachments given to the agent beside the text and shown in the conversation.
- [x] `e2e/src/providers.e2e.test.ts` -- every `it.todo` becomes a real step; also crash with an open request and reopen, and a core restart. Update the file header.
- [x] `e2e/src/select-map.ts` (+ its test) -- the new files and `domain/watchdog/` also select `providers`.
- [x] `docs/providers.md`, `docs/decisions.md` (entry at the top, 2026-12-19) -- correct what differs.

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

### 2026-12-19 — Review pass
- verdicts: 7 findings — high 1, medium 4, low 2, false 0, maybe-false 0
- findings:
  - `[high]` `[patch]` Changed content reopened under the old id when a `toolUseId` was given — true: the fallback by tool call ignored the hash, so an answer to the old card could approve unseen content. Both lookups now need an equal hash; otherwise a new id opens without the tool-use id. Test added.
  - `[medium]` `[patch]` A request re-sent while an answer is in flight was lost when the delivery failed — `reaffirm` drops the held resolution. Test added.
  - `[medium]` `[patch]` `answerable` changes were dropped during an answer — applied at once. Test added.
  - `[medium]` `[patch]` An idle `cpu` sample used up the second of a real sign — idle samples skip the limit. Test added.
  - `[low]` `[patch]` Withdrawing only `watchdog` left subagents silent or flagged — their clock restarts. Test added.
  - `[medium]` `[patch]` A turn without a hash inherited the previous origin — its origin is set at the start. Test added.
  - `[low]` `[patch]` `e2e:changed` did not select `providers` for `store/attention` and uploads — added to both rules.

### 2026-12-19 — Follow-up pass on the fixes (after the high finding)
- verdicts: 5 findings — high 0, medium 2, low 3, false 0, maybe-false 0
- findings:
  - `[low]` `[reject]` An answer crossing a reused key on the wire reaches the new content — real only for a plugin that breaks the key rule, and the op carries only the key. The rule in `docs/providers.md` now says why. Closing it needs a field in the op, which no plugin would check yet.
  - `[medium]` `[patch]` The hub-message mark never expired — valid for 60 s, as the hash. Test added.
  - `[medium]` `[patch]` A short turn without a hash that ends before the op's result, and a launch, were `elsewhere` — the origin is set at the start. Test added.
  - `[low]` `[patch]` A failed ask cleared another message's mark, and an ask counted differently with and without a hash — a send clears only its own mark, and an ask sets one too.
  - `[low]` `[reject]` `answerable: false` sent during a successful answer labels that metric row with the provider id instead of `host` — the weekly read never uses the label.

## Design Notes

**Store.** `attach(producer)` stays and names the in-process producer: the key-taking methods without a provider act for it, so Claude's code does not change. `connect(producer)` adds one for another provider and returns a port with the same methods bound to it. A request carries its provider; the key index is per provider; delivery, `answerAt`, `released`, `settle` and `reconciled` go to the request's own producer; `projectForgotten` to all. New optional producer hooks: `vet(row, detail, input)` (a refusal before the claim) and `answerAtCode(row)`. `open` takes `reopenId` for a resolved row. A tool-use id already used by another open request of the session is stored as null.

**Attention producer.** Channel `host` when answerable, else `none`; `source` is the provider id; wire `answerAt` falls back to `host`. Content hash = SHA-256 over session, agent, kind, tool and detail. Reopen candidates: the row with the same session and key when the hash is equal, else the resolved row of the same tool call with an equal hash. `by: elsewhere` gives `answered_elsewhere`; `by: gone` gives `gone` by `interrupt`. `inputText` is cut at `ATTENTION_INPUT_TEXT_BYTES` on a character boundary. A suggestion scope outside the v1 enum is `other`. The plugin reports the session's `waiting` state itself.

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

## Auto Run Result

Status: built

- **Summary:** every v2 plugin's attention, subagent and turn events reach the hub through one consumer; Claude keeps its own producers. The reference plugin uses all of it and no `it.todo` is left in `providers.e2e.test.ts`.
- **Files:** new in `packages/core/src`: `providers/plugin-events.ts`, `domain/attention/plugin-producer.ts`, `domain/watchdog/plugin-subagents.ts`, `domain/plugin-turns.ts`; changed: the request store, the watchdog options, the control port's ledger, upload folders, `main.ts`, the v2 contract's limits, the reference plugin, e2e, the select map and docs.
- **Review:** 7 findings (1 high, 4 medium, 2 low), all patched; a follow-up on the fixes found 5 (2 medium, 3 low): 3 patched, 2 rejected with reasons in the log.
- **Follow-up review recommendation:** false. The follow-up pass patched no high finding.
- **Verification:** build, typecheck, biome and contract:check pass. `npm test`: 4338 passed, 117 skipped, 0 failed at 88be8619. Providers e2e: 46 of 46 at 9123527c, before the last three code commits; not run again after them. `e2e:changed` was stopped at the coordinator's request a few seconds after it started; the coordinator runs the full gate on the merged branch.
- **Residual risks:** the deferred items above; the review fixes have unit tests but no e2e run on this branch.
