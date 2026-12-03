---
title: "Ask a silent subagent's session for status"
type: feature
ticket: '3'
created: '2026-12-03'
status: built
baseline_revision: 'bfcf8a3e932244ec20dd87adcecf10e1e417e465'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/tickets/story-ask-a-silent-subagent-s-session-for-status.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/contract.yaml'
  - '{project-root}/spikes/e04-probe/README.md'
warnings: [oversized]
deferred: []
---

## For the user's approval

**Approved 2026-12-03** by the user with all three recommendations: automatic ask off by default behind `watchdogAutoAsk` with the manual "Ask for status" button (OQ-E04-1 a), the ask text as written, 6 min and 20 per day when on; thresholds 6/9/60 min kept (docs/decisions.md, 2026-12-03 entry). Folded in: backlog FB-9 (subagent counts/flag glyph on every session row and the subagent tree status whether or not the session is selected), see the web task below.

Plan checkpoint (story 4.3): this is the first message the hub sends to an agent without a user command. No code is written until you approve.

**What is sent.** One fixed English line, nothing else:
`agent-hub status check: your background agent <agentType> (started <HH:MM>) has shown no activity for <N> min. Check on it with your own tools and reply in one line; change nothing else.`
It names only that subagent's type (e.g. `general-purpose`), its local start time and the silent minutes. Nothing from any other session, project, transcript or memory goes in (AGENTS.md: never pass one session's context into another). The hub never reads, stores or interprets the reply; the ask never counts as a sign of life, so it cannot hide a stuck subagent.

**To which sessions.** Only the parent session of a **background** subagent that is `silent` or flagged stuck, when that parent is live (never asleep or ended, INV-6), has a message channel (hub-launched host or the PhpStorm plugin route with `send_message`; never a terminal session) and is not waiting for you on a prompt or question, and not itself blocked in a foreground subagent call. Foreground subagents are never asked: the spike showed the message would wait until the subagent returns and could not help. Delivery is local only (host socket or plugin route on this Mac); no relay or third party.

**When.**
- **Manual:** an "Ask for status" button on a silent or flagged subagent row (and the `subagents.askStatus` command, so the phone gets it later). Shown only when the ask can go; otherwise the row says why.
- **Automatic:** only with `watchdogAutoAsk: true` in `~/.agent-hub/config.json`. **Default off** (open decision OQ-E04-1). When on: at `watchdogAskMs` (6 min) of silence, before the flag (9 min), only while the parent is idle.

**Limits.** At most one ask per silence episode (manual and automatic together); automatic asks at most `watchdogAskDailyCap` (20) per local day over all sessions (manual asks are not capped); never sent by a restart or wake reconcile, and the first silence after a core restart or Mac wake gets no automatic ask; never to an asleep agent.

**Risks.** Each ask costs one turn of the parent agent (your shared token budget; the spike's reply took 1.3 s, answered from memory). The parent is an LLM: despite "change nothing else" it could act on the ask (e.g. stop the subagent). In a PhpStorm session the ask appears in the chat as a prompt you did not type. An ask answered "still running" can give false comfort; the flag logic ignores it.

**Rollback.** Automatic asks: leave or set `watchdogAutoAsk: false` and restart the core. The whole story: revert its merge commit. No database migration is added (columns and tables from 0008/0009 suffice), so nothing to restore; a few `hub_messages` rows of kind `watchdog` stay harmless.

**Decisions for you (recommendation in bold):**
1. OQ-E04-1 automatic ask: (a) **off by default, manual button, switchable in config** · (b) on by default for background subagents · (c) no ask at all, flag only.
2. The ask text above: **approve as written** (or give your wording; only the type, start time and minutes may vary).
3. When on, delay 6 min and cap 20 per day (part of OQ-4): **keep for the first week, tune from the watchdog log**.

<intent-contract>

## Intent

**Problem:** Story 4.2 marks subagents silent and flags them, but the user cannot ask the session what is going on from the hub, and the arch-epic's optional automatic ask (AD-66) does not exist; every summary says `ask {possible:false, reason:"not_silent"}`.

**Approach:** Extract the `sessions.sendMessage` send path into one router-backed sender with an `origin` (`user` default, `watchdog`); add the AD-66 reach decision to `domain/watchdog` (live `SubagentSummary.ask`), the manual `subagents.askStatus` command, the automatic ask behind `watchdogAutoAsk` with `watchdogAskMs` and `watchdogAskDailyCap`, the `status_asked` state, `ask_sent`/`ask_skipped` log rows, a `subagent.ask` metric via `domain/metrics`, and the "Ask for status" action on the subagent row.

## Boundaries & Constraints

**Always:** the story's Requirements 1–8 are the acceptance criteria, each proven by a test naming it (unit with injected clock and fake sender, integration through `createTestApi` with the fake host link or the fake plugin route of `test/api/plugin.test.ts`, or the gated e2e). The ask text is built only from the subagent's `agentType` (control characters stripped, max 128), `startedAt` (local `HH:MM`) and `max(1, floor(silentMs/60000))`. The text, the reply and any transcript content are never logged or stored (only the SHA-256 in `hub_messages`, as E02). A user `sessions.sendMessage` behaves exactly as before (same outcomes, `answer.message` metric, `hub_messages` row). The router table (`steerOf`, `route`) is unchanged. A reconcile never asks. `askStatus` needs a paired-device token (via `registerAsyncCommand`, idempotent by `commandId`). Contract changes additive (`npm run contract:check` exit 0). Tests that start a core use `AGENT_HUB_TEST_PORT_OFFSETS=2600-2699`. Real `claude` only in `sandbox/e2e/`, haiku, tiny prompts.

**Never:** reading or interpreting the parent's reply; treating an ask (or the parent's reply turn) as a sign of life; asking foreground/`unknown` subagents or asleep/ended sessions; retrying an automatic ask within an episode; an `answer.*` metric for a watchdog ask (OKR-1 counts the user's answers only); a new migration; `subagents.markFalseAlarm`, the log GET route, `watchdog.logged`, the log panel, the weekly `watchdog` block (story 4.4); stopping or interrupting a subagent; running `agent-hub install` on the real `~/.claude`; touching other `~/Projects/*` folders.

## I/O & Edge-Case Matrix

Decision order (first hit wins). Manual: unknown subagent → 404 `subagent_not_found`; parent not live or `asleep`/`ended` → 409 `session_not_live`; shape `foreground`/`unknown` → 422 `parent_in_subagent_call`; state not `silent`/`flagged_stuck` → `not_silent`; episode already asked or an ask in flight → `already_asked`; `steer.message` false → `no_message_channel` + `details.steerReason`; parent `waiting`, or an open main-agent `Agent` call, or a non-finished foreground/`unknown` sibling → `parent_busy`. Automatic: `auto_ask_off` first, then the same rows, then `after_restart`, then `daily_cap`; and additionally a `working` parent defers.

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Manual, host | silent bg subagent, parent idle or working, host linked | `{delivery:"host", messageId}`; state `status_asked` (a flagged one stays flagged), `episode.askedAt`; `ask_sent` row `detail {origin:"manual", channel:"host"}`; one `subagent.ask` metric origin `manual`; `lastSignAt` unchanged | host ack `not_accepting` → 409 `channel_busy`; link failure → 502 `channel_failed`; no ask recorded, episode stays askable |
| Manual, plugin | plugin-held, route lists `send_message` | `{delivery:"plugin", messageId}`, channel `route` in the row | plugin outcomes as `sessions.sendMessage` (busy 409, failing 502/422) |
| Terminal / missing route | holder none or plugin without `send_message` | 422 `ask_not_possible` `{reason:"no_message_channel", steerReason:"terminal_session"\|"plugin_route_missing"\|…}`; `ask.possible` false | — |
| Auto due | `watchdogAutoAsk`, silence ≥ `watchdogAskMs`, < flag, parent `idle`, cap not reached | one ask, origin `auto`, `status_asked`; cap slot reserved while in flight | send rejected → one `ask_skipped` (channel_busy→`parent_busy`, session_not_live→`session_not_live`, other→`no_message_channel`), no retry, slot released |
| Auto deferred | parent `working` at due time | re-checked on every evaluation until the flag; if never idle: one `ask_skipped parent_busy` at the flag | — |
| Auto never | off / fg / no channel / waiting / first episode after a reconcile / cap reached | one `ask_skipped` row with the reason per episode at due time (`episode.askSkipped` set) | manual still allowed (cap and `after_restart` do not apply to it) |
| Second ask | any ask sent in this episode | manual → `already_asked`; auto never | — |
| Episode ends | sign of life / finish / reset | next episode askable again; metric `subagent.silence` detail `asked` when asked, else `not_asked` | — |

</intent-contract>

## Code Map

- `packages/core/src/api/steer-commands.ts` -- `sessions.sendMessage` body (~l.272–335) with `channelFor`, `viaPlugin`, `answers.begin/commit/abort`. Move this into a reusable sender; the command keeps its exact outcomes.
- `packages/core/src/actuators/message-router.ts` -- `steerOf`, `route`: read-only (table unchanged). The new sender lives beside it: `actuators/message-sender.ts`.
- `packages/core/src/domain/metrics/answers.ts` -- `AnswerLedger.begin/commit/prompt`; `HubMessageKind` gains `watchdog`; `commit` writes the `hub_messages` row for it (so the parent's `UserPromptSubmit` matches as hub, not `elsewhere`, and the conversation view marks it hub-sent) but no `answer.*` metric.
- `packages/core/src/domain/metrics/index.ts` -- add `metrics.asks` (new `asks.ts`, pattern `silence.ts`): `record({sessionId, projectId, at, origin:"auto"|"manual", channel})` writes `subagent.ask` (`started_at=ended_at=at`, `origin`, `detail`=channel); `autoSince(wall)` counts origin `auto` rows (index `metric_events_name_started`). Only writer of `subagent.ask`.
- `packages/core/src/domain/watchdog/model.ts` -- `WatchdogConfig` + `DEFAULT_WATCHDOG_CONFIG` gain `autoAsk false`, `askMs 360000`, `askDailyCap 20`; add pure `askDecision(input) → {ok:true} | {ok:false, reason, steerReason?}` and `askText({agentType, startedAt, silentMs})`. `silenceTarget` already keeps `status_asked`.
- `packages/core/src/domain/watchdog/domain.ts` -- `Episode` gains `askedAt`, `askSkipped`; `Tracked` gains `askInFlight`, `afterReconcile` (set in `reconcile()`/`restartClock`, cleared at the first real sign); `summary()` fills `ask` from `askDecision` (manual rules) and the episode ask fields; `evaluateOne`/`silence` call the automatic ask step; `observe` marks a session's silent/flagged subagents dirty on any `session` change (parent state, live, holder, steer) so `ask` re-publishes; `mainHook` keeps a per-session set of open main-agent `Agent` call ids (PreToolUse add, PostToolUse/Failure remove, `Stop` and session end clear); `episodeOf` and `claimMetric` treat `status_asked` as open; `closeMetric` detail `asked`/`not_asked`. New option `send?: (sessionId, text) => Promise<SendOutcome>` (late-bound in `main.ts`). Public `askStatus(sessionId, agentId): Promise<AskOutcome>` for the command.
- `packages/core/src/store/watchdog-events.ts` -- `WatchdogEventKind` gains `ask_sent`, `ask_skipped` if missing; `loadEpisodes` rebuilds `askedAt`/`askSkipped`.
- `packages/core/src/store/subagents.ts` -- `asked_at` column exists (0008); write it.
- `packages/core/src/main.ts` (~l.301 watchdog construction, ~l.637 steer context) -- pass `autoAsk/askMs/askDailyCap`, `asks: metrics.asks`, and a late-bound `send` closure over the sender once links and the plugin registry exist.
- `packages/core/src/api/server.ts` (~l.155) -- `registerWatchdogCommands(app, ctx)`; `ApiContext` gains `watchdog` (or reuse an existing field if 4.1 added one).
- `packages/contract/src/v1/{watchdog.ts,commands.ts,errors.ts,index.ts}` -- `SubagentsAskStatus` (`CommandBase` + `sessionId`, `agentId`), accepted result `{delivery, messageId}` (reuse `SessionsSendMessage` accepted schema), `CommandNames.subagentsAskStatus`, `ErrorCodes.askNotPossible`; `AskReason` gains `after_restart` (additive).
- `packages/core/test/support/api.ts` (~l.178) -- wire the new watchdog options with test defaults.
- `packages/web/src/api/sessions.ts` (`sendMessage` ~l.83 = pattern) -- add `askSubagentStatus(token, sessionId, agentId)` (new `api/subagents.ts` is fine).
- `packages/web/src/components/SubagentTree.tsx` (+ test), `styles.css` -- "Ask for status" button when `ask.possible`; else, on silent/flagged rows, the reason as text; "asked HH:MM" when `episode.askedAt`; result inline (sent / refused with its reason).
- `e2e/src/watchdog.e2e.test.ts` -- scenarios A, B (4.2) stay; add C.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/*` + `packages/contract/test/watchdog.test.ts` -- command schema, names, error code, `after_restart`; `contract:check` additive.
- [x] `packages/core/src/actuators/message-sender.ts` (new) + test; `api/steer-commands.ts` -- `sendRouted({sessionId, text, origin})` returning the `CommandOutcome` pieces (`{ok:true, delivery, messageId}` or `{ok:false, status, code, message, details}`); `origin` `user` keeps the `message` answer path byte-for-byte; `watchdog` commits kind `watchdog`. `steer.test.ts` and `plugin.test.ts` stay green unchanged.
- [x] `packages/core/src/domain/metrics/{answers.ts,asks.ts,index.ts}` + tests -- `watchdog` kind without `answer.*`; `subagent.ask` writer and auto count per local day.
- [x] `packages/core/src/domain/watchdog/{model.ts,domain.ts}`, `store/watchdog-events.ts` + tests (`domain/watchdog/ask.test.ts` new) -- every I/O row; Req 3 timeline with injected clock (ask at 20 s, flag at 30 s, second episode `daily_cap`, manual accepted); Req 4 default `auto_ask_off`; Req 5 asleep session and restart (`after_restart`, no ask within the first `watchdogFlagMs`, reconcile never calls `send`); Req 7 parent waiting/working/idle, `already_asked`, `not_silent`; concurrent manual + auto → exactly one send; Req 8 text contains only type, `HH:MM`, minutes; `lastSignAt` unchanged after an ask.
- [x] `packages/core/src/api/watchdog-commands.ts` (new), `server.ts`, `main.ts`, `test/support/api.ts` + `packages/core/test/api/watchdog-ask.test.ts` -- Req 1 (host fake link: accepted, `ask_sent` manual, metric, `lastSignAt` same), Req 2 (foreground 422), Req 6 (plugin fake route delivery `plugin`; terminal 422 with `steerReason terminal_session`), Req 5 asleep → 409, `subagent.updated` carries `ask`/`askedAt`; Req 8 store search: no row in `watchdog_events`, `metric_events`, `hub_messages` holds the text.
- [x] `packages/web/src/api/*`, `components/SubagentTree.tsx`, `styles.css` + tests -- button, reason text, asked mark, result.
- [x] FB-9 (`packages/web/src/components/` sidebar session row + subagent tree) + render test -- the subagent counts/flag glyph show on every session row and the subagent tree status shows whether or not the session is selected (subagent data kept for all sessions, not only the selected one).
- [x] `e2e/src/watchdog.e2e.test.ts` -- scenario C (gated): config `watchdogSilentMs 15000`, `watchdogAskMs 20000`, `watchdogFlagMs 30000`, `watchdogAutoAsk true`, `watchdogAskDailyCap 1`; a hub-launched agent (E02 `sessions.launch` on the sandbox project) starts a background subagent running `python3 -c "import time; time.sleep(25)"; echo x; python3 -c "import time; time.sleep(60)"` and ends its turn (bare `sleep` is backgrounded by 2.1.334, see 4.2 notes); expect one `ask_sent` origin `auto` channel `host` and `status_asked` in episode 1, `cleared` after the echo, `ask_skipped daily_cap` then `flagged_stuck` in episode 2, then a manual `subagents.askStatus` accepted.

**Acceptance Criteria:**
- Given Requirements 1–8 of the story, when unit, integration and the gated e2e run, then each has a passing test naming it.
- Given a user `sessions.sendMessage` before and after this change, when the E02 steer and plugin tests run, then outcomes, `hub_messages` rows and `answer.message` metrics are unchanged.
- Given the verification list, when run, then all pass.

## Implementation Notes

- The sender is `actuators/message-sender.ts` (`MessageSender`, also owns `PluginChannel`); `sessions.interrupt` and `sessions.stop` use its `channelFor`/`viaPlugin` too, so every outcome stays as before. `SteerContext` gains `sender`.
- `summary().ask` follows the plan's decision order (shape before state), so a `running` foreground or `unknown` subagent reads `parent_in_subagent_call`, not `not_silent`; two 4.1/4.2 tests were updated for that. The web shows the reason only on silent, asked and flagged rows.
- `subagent.silence` `detail` is `asked` only when the ask went before the episode's metric row closed (a flag closes it at flag time, so a manual ask after the flag is logged and metered as `subagent.ask` but leaves that row `not_asked`).
- FB-9: the roster already kept subagents and `subagentCounts` for every session; the row now also shows `· N quiet` in the collapsed summary and opens the tree by default while a subagent is quiet or flagged, with a render test for selected and unselected rows.
- Tests: `domain/watchdog/ask.test.ts`, `test/api/watchdog-ask.test.ts` (host fake and Swttch fake route), `domain/metrics/asks.test.ts`, `test/support/ask-harness.ts` (fake host records the messages it receives in `logs/fake-<id>.messages.jsonl`).

## Plan Change Log

- Idle rule: the e2e showed a hub-launched session stays `working` while its background subagent runs, so the plan's "working parent defers, idle asks" could never ask. For the automatic ask a `working` parent whose turn ended (`Stop`, no main-agent hook since) now counts as idle (`AskInput.turnEnded`); a mid-turn parent still defers. Recorded in docs/decisions.md.
- Scenario C: the subagent makes three separate Bash calls (`sleep 45`, `echo x`, `sleep 60`) instead of one command: an `echo` inside one Bash call is no sign of life, and 25 s is shorter than the flag plus tick lag, so the ask could land after the tool ended. Episode 1 now ends flagged after the ask, then the echo clears it.

## Review Triage Log

### 2026-12-03 — Review pass
- verdicts: 7 findings — high 0, medium 2, low 4, false 1, maybe-false 0
- findings:
  - `[low]` `[patch]` docs/decisions.md: the new "Status ask … counts as idle" entry sits among old entries in a newest-first file — moved to the top.
  - `[low]` `[patch]` SubagentTree `<details open>` is React-controlled, so the tree collapses on its own when the last quiet/flagged subagent recovers, even if the user opened it — now opened imperatively on the transition to quiet/flagged and never closed by the component; render test added.
  - `[low]` `[patch]` AskControl's inline result survives into the next silence episode and reads as current — keyed by the episode id; render test added.
  - `[medium]` `[patch]` An automatic ask dispatched at the flag tick closes `subagent.silence` with `not_asked` though it lands in that episode (matrix: `asked` when asked) — `closeMetric` treats an in-flight ask as asked; unit test added.
  - `[medium]` `[patch]` The automatic path does not publish the in-flight state (`ask.possible` stays true during the send) and its `.then` chain has no `.catch`, so a store throw in `applyAsk`/`skipAsk` is an unhandled rejection that can stop the core — `commitOne` after dispatch and a `.catch` that logs the code and releases the in-flight flag and cap slot.
  - `[low]` `[reject]` fake-host.mjs writes received message text to `logDir` — test-only harness; no current test scans the log directory for the text, and moving the file changes the harness used by the ask tests, more than a direct correction.
  - `[false]` `[reject]` Plan still names `AGENT_HUB_TEST_PORT_OFFSETS=2600-2699` while pause-status says plain `npm test` suffices — names no defect in the code (both commands pass; the variable is harmless).

## Design Notes

- **Sender.** `createMessageSender({roster, links, plugin, answers})` → `send({sessionId, text, origin})`. It reuses `route()` and the existing outcome mapping; the steer command becomes `accepted/rejected` over its result. The watchdog only sees `{ok, delivery, messageId} | {ok:false, code, details}`.
- **Ask decision.** One pure function with input `{shape, state, episodeAsked, inFlight, live, sessionState, steer, openAgentCall, fgSibling, origin, autoAsk, afterReconcile, capLeft}`; `summary().ask` calls it with origin manual. The domain re-evaluates `ask` whenever the parent session changes, so the button appears and disappears live.
- **In-flight guard.** Both origins set `t.askInFlight` (and auto reserves a cap slot) before awaiting the send; on resolve they re-check the subagent is in the same episode before applying (`status_asked` only from `silent`). A resolved send whose episode already ended still records `ask_sent` and the metric (it went), without a state change.
- **Restart rule.** Reconcile sets `afterReconcile` on every running subagent; the episode that follows gets `ask_skipped after_restart` at due time; a real sign of life clears it. This keeps arch-epic e2e step 5 ("no ask and no flag within the first `watchdogFlagMs`") while hosts relink after a restart.
- **Cap day.** Local midnight of the core's wall clock (`new Date(wall).setHours(0,0,0,0)`), counted from `metric_events` so it survives restarts.

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: success
- `npx biome check .` -- expected: no errors
- `npm run contract:check` -- expected: exit 0 (additive)
- `AGENT_HUB_TEST_PORT_OFFSETS=2600-2699 npm test` -- expected: all green
- `AGENT_HUB_E2E=1 npx vitest run e2e/src/watchdog.e2e.test.ts e2e/src/subagents.e2e.test.ts --no-file-parallelism` -- expected: green incl. scenario C (touches the session host path: run once at the end)

**Manual checks (if no CLI):**
- Risk-high check beyond criteria (user, after merge): `watchdogAutoAsk true` on the dev core, one hub-launched agent with a hanging background subagent for an hour; the watchdog log shows one ask, then the flag, and no further messages.

## Auto Run Result

- Status: built
- Summary: the user can ask the session of a silent or flagged background subagent for status ("Ask for status", `subagents.askStatus`); the automatic ask (AD-66) runs only with `watchdogAutoAsk` (default off), once per silence episode, within `watchdogAskDailyCap`, at `watchdogAskMs`; foreground/unknown subagents, asleep or ended sessions, terminal sessions and reconcile never get one. The `sessions.sendMessage` send path became one router-backed sender with an `origin`; a watchdog ask writes a `hub_messages` row of kind `watchdog` and no `answer.*` metric. FB-9: every session row shows its subagent status (`N subagents · N flagged · N quiet`, tree open while any is quiet/flagged) whether or not it is selected.
- Files: contract (`commands.ts`, `errors.ts`, `index.ts`, `watchdog.ts`, `schema/v1.json`, test); core `actuators/message-sender.ts` (new sender), `api/steer-commands.ts` (uses it), `api/watchdog-commands.ts` (new command), `server.ts`, `main.ts`, `domain/metrics/{answers,asks,index}.ts` (watchdog kind, `subagent.ask`), `domain/watchdog/{model,domain}.ts` (decision, text, auto/manual ask, episode fields), `store/watchdog-events.ts`, tests and `test/support/{api,ask-harness}.ts`, `fake-host.mjs`; web `api/subagents.ts`, `components/{SubagentTree,SessionRow}.tsx`, `pages/HomePage.tsx`, `styles.css`, tests; `e2e/src/watchdog.e2e.test.ts` scenario C; `docs/decisions.md`, `docs/backlog.md`.
- Review (one quick pass, Opus): 7 findings; 5 patched (medium 2: flag-tick auto ask metric detail, auto in-flight state unpublished and missing `.catch`; low 3: decisions.md order, tree self-collapse, stale inline ask result); 2 rejected (fake host writes message text into the test log dir: test-only, low; plan names a test env variable: no code defect). No deferrals.
- Follow-up review recommendation: false. The workflow formula (two medium patches) would say true; AGENTS.md allows a follow-up pass only after a high fix, so none is run. Patched counts: high 0, medium 2, low 3.
- Verification (after fixes, 8a9a580): build, typecheck, `npx biome check .`, `contract:check` (additive) pass; `npm test` 135 files, 1371 passed, 28 skipped; `npm run e2e` 25 passed; `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism` 25 files, 60 tests passed (incl. scenario C, real claude haiku in sandbox).
- Residual risks: the automatic-ask idle rule deviates from the plan (a `working` parent whose turn ended counts as idle; recorded in docs/decisions.md, needs the user's acceptance); it relies on hook order (a late async `Stop` could let an ask land at the next tool round). A manual ask after the flag leaves that episode's `subagent.silence` row `not_asked` (logged and metered as `subagent.ask`). The web "stays open after recovery" and episode-keyed result are checked without a DOM. FB-9's original cause was not reproduced; the user should confirm it by eye. The one-hour real check with `watchdogAutoAsk` on (risk-high) is for after the merge.
