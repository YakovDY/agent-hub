---
title: 'FB-49 P6b — attention answer and status ask through the gateway, partial setModel record'
type: refactor
ticket: ''
created: '2026-12-17'
status: in-review
baseline_revision: 'dc07603c54a21c3240c0ed60490353b61c92dfa0'
route: full
route_source: pinned
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-49-p6-control.md'
  - '{project-root}/spikes/e03-probe/README.md'
  - '{project-root}/spikes/e04-probe/README.md'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** After P6 the core still delivers attention answers by calling the Claude producer in process (`AttentionProducer.vet`/`deliver`), the watchdog's status ask runs on the plugin's own sender instead of the gateway, and a setModel whose model frame took but whose effort frame failed forgets the model switch.

**Approach:** Make `attention.answer` a real Claude plugin op reached through `ProviderGateway` (vet + delivery in one op, run while the core holds the `answering` claim); give the watchdog a core-supplied ask port that sends `session.message` (origin `watchdog`) through the gateway; carry the applied model on a partial setModel refusal and record it in the core.

## Boundaries & Constraints

**Always:** E03 semantics stay identical: first answer wins, a concurrent answer waits on the claim and re-compares, a resolution arriving during the claim is held (ack ok beats it; failure applies it as 409; none → still open, 502), `deliveryFailed` runs only for a real delivery failure. API status/codes/messages of `attention.answer`, `subagents.askStatus` and `sessions.setModel` stay byte-identical for every case that worked before. Existing tests stay verbatim except where an interface they construct changed. Message text, deny messages and answers are never logged.

**Never:** touch `packages/provider-claude/src/plugin.ts` manifest `texts` (only add op lines in `ops`), `packages/platform`, the hook shim, `process-probe.ts`; move `senderControl`/`steer-ports.ts` into the plugin; consume worker `attention.*` / `subagent.*` events in the core (P4b); move the `SubagentWatchdog` instantiation into the core (P4b); change `OP_TIMEOUT_MS`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Answer ok | open request, host/hook/route delivery acks | 200 accepted, `answered_in_hub` | — |
| Bad suggestion / route answer with suggestion | plugin vet refuses | 400 `bad_request` (same message); request stays open; no `deliveryFailed`, no `attention_channel_failed` log | — |
| Route pins no longer hold | plugin re-classifies, refuses | 422 `not_answerable` with `answerAt` | request open with new channel |
| Vet refusal while a resolution signal was held | refused + held | held resolution applied; caller gets the vet refusal | — |
| Delivery gone (`not_holding`) | plugin returns gone | 409 `already_resolved`, `resolvedBy: elsewhere` | — |
| Delivery failed / op timeout / plugin gone | plugin failed, or gateway 502 | 502 `channel_failed`; `deliveryFailed(key,{channel, why})` with the plugin's why (`busy` kept) | — |
| Status ask (manual/auto) | live session | sent via gateway `session.message` origin `watchdog`; `subagent.ask` metric and outcome as before | refusals mapped to the same API shape |
| setModel model ok, effort refused (host) | `{model, effort}` | rejection as before, but the model switch is recorded (`recordModel` + `hostReported` model) | `details.applied` stripped from the API rejection |

</intent-contract>

## Code Map

- `packages/core/src/domain/attention/requests.ts` -- `AttentionProducer` (lines ~99–130), `answer()` (~376) calls sync `producer.vet` then `claimAndSend` (~418) which awaits `producer.deliver`. `attach(producer)` one producer per store.
- `packages/core/src/domain/attention/requests.test.ts` -- `FakeProducer` with `veto`/`deliver`; adapt minimally.
- `packages/provider-claude/src/attention/domain.ts` -- `AttentionDomain`: `producer()` (~205), `vet()` (~418), `deliver()` (~439); builds its own `AttentionRequests` when `options.requests` is absent (tests, API harness).
- `packages/provider-claude/src/plugin.ts` -- `ops` map (~110–140); manifest already has `capabilities.attention`.
- `packages/provider-claude/src/wiring.ts` -- builds `AttentionDomain`, `WatchdogDomain` (~215, `send` → `messageSender.send(origin watchdog)`), exposes `ClaudeWiring`.
- `packages/provider-claude/src/watchdog/domain.ts` -- `WatchdogOptions.send`, passed to core `SubagentWatchdog.message`.
- `packages/core/src/providers/claude-seam.ts` -- `ClaudeCoreDeps` (add the ask port), `ClaudeWiring`, `absentClaudeWiring`.
- `packages/core/src/providers/gateway.ts` -- `ProviderGateway.call`, `mapProviderError` (`refused` passes status/code/message/details).
- `packages/core/src/api/steer-control.ts` -- `gatewayControl.message` (mints `hubMessageId`), `senderControl.setModel` (model frame then effort frame).
- `packages/core/src/api/steer-commands.ts` -- `sessionsSetModel` run (~240): records only on ok; `SteerContext.sender` doc mentions the watchdog.
- `packages/core/src/main.ts` -- builds `AttentionRequests` (~345), `claudeDeps` (~368), `gateway` (~470), `gatewayControl` inside `buildApi` (~728).
- `packages/contract/src/provider/v2.ts` -- `OpSchemas["attention.answer"]` value `NoArgs`; `AttentionAnswerArgs`.
- `packages/core/test/support/api.ts`, `test/support/plugin-gateway.ts` -- API harness builds `AttentionDomain` standalone and `WatchdogDomain` with its own `send`.
- `packages/core/src/boundary.test.ts` -- `KNOWN_IMPORTS`, `KNOWN_NAMES` ratchets (must only shrink; update if a file stops offending).
- `examples/provider-reference/plugin.ts` -- its `attention.answer` returns nothing; must stay valid against the extended value schema.

## Tasks & Acceptance

**Execution:**
- [ ] `packages/contract/src/provider/v2.ts` -- extend `attention.answer` value additively: optional `gone: {code (≤64), resolvedBy: "elsewhere"|"session_end"|"interrupt"|"reconcile"}` and optional `failed: {why (≤64)}`; empty object = delivered. Update `contract:check` baseline if it tracks this. -- the op must carry the three delivery outcomes without overloading error codes.
- [ ] `packages/core/src/domain/attention/requests.ts` -- remove `vet`/`deliver` from `AttentionProducer`, add `readonly provider: string`; add store option `deliver(provider, key, input) => Promise<DeliveryOutcome>` (or a setter) where `DeliveryOutcome` gains `{kind:"refused", outcome: AnswerOutcome}`; in `claimAndSend` a refused outcome clears the claim, applies a held resolution if any (as `resolveNow`, without the lost-answer log being misleading), never calls `deliveryFailed`, returns the refusal. Keep generic checks before the claim. -- vet moves under the claim; races unchanged.
- [ ] `packages/core/src/domain/attention/gateway-delivery.ts` (new) -- `gatewayDelivery(gateway)` → the store's `deliver`: calls `gateway.call({provider}, "attention.answer", {key, behavior, message?, answers?, suggestionId?})`; maps value → ok/gone/failed; `ApiError` from a `refused` result (4xx) → `refused`; other `ApiError` (502 timeout/gone/channel) → `failed` with `why` = `details.code` or `"error"`. Unit test it with a fake gateway. -- one generic adapter.
- [ ] `packages/provider-claude/src/attention/domain.ts` -- add public `answerOp(args)` = old vet then deliver, throwing `refusal(...)` (reuse `refusal` from `control-ops.ts`) for vet outcomes and returning `{}`/`{gone}`/`{failed}`; producer gets `provider: "claude"`; standalone store (no `options.requests`) wires `deliver` straight to `answerOp` through the same mapping (shared helper) so the API harness and domain tests keep working.
- [ ] `packages/provider-claude/src/plugin.ts` -- add `"attention.answer": (args) => phases.attentionAnswer(args)` (or equivalent) to `ops`; nothing else in the file.
- [ ] `packages/provider-claude/src/wiring.ts` -- expose the attention op on the phases; watchdog `send` uses `deps.watchdogAsk` (late-bound) instead of `messageSender`.
- [ ] `packages/core/src/providers/claude-seam.ts` -- `ClaudeCoreDeps.watchdogAsk(sessionId, text): Promise<SendOutcome>`.
- [ ] `packages/core/src/main.ts` -- give the store `gatewayDelivery(gateway)` (late-bound: gateway is built after the store); build the `ControlPort` once (outside `buildApi`) and pass `watchdogAsk: (sessionId, text) => control.message({sessionId, text, origin: "watchdog"})` (late-bound ref).
- [ ] `packages/core/src/api/steer-control.ts` + `packages/core/src/api/steer-commands.ts` -- in `senderControl.setModel`, an effort-frame refusal after an applied model returns the refusal with `details.applied = {model}`; in `sessionsSetModel`, on a refusal with `details.applied.model` (host delivery, `body.model !== undefined`), `recordModel` + `hostReported({model, effort: before})`, then return the rejection with `applied` removed from details. Add unit/API tests. Shrink `SteerContext.sender` doc and any boundary ratchet entry that no longer offends.
- [ ] Tests -- update `requests.test.ts` fake; add store tests for refused (no `deliveryFailed`, request open, held applied); keep `attention*.test.ts`, `watchdog-ask.test.ts`, `question-host-e2e` unchanged and green.
- [ ] `docs/decisions.md` -- 2026-12-17 entry (newest first): attention vet runs under the claim inside the `attention.answer` op; delivery outcomes as op value; status ask goes through gateway `session.message`; partial setModel carries `applied`.
- [ ] `_bmad-output/initiative-agent-hub-mvp/plan-fb-49-p6-control.md` -- in "Not done", mark the three items done by P6b (pointer to this plan).

**Acceptance Criteria:**
- Given a live core with the Claude plugin, when the web answers a permission request, then the answer reaches the agent via the `attention.answer` op (provider op metrics/log show `attention.answer`) and the API answers exactly as before.
- Given two simultaneous answers to one request, when both are sent, then one is accepted and the other gets 409 `already_resolved` (existing tests pass unchanged).
- Given a silent subagent, when the user asks its status, then the ask text arrives in the parent session through `session.message` origin `watchdog` and `watchdog-ask.test.ts` passes unchanged.
- Given a host session, when setModel switches the model but the effort frame fails, then the API returns the same rejection and the session's model shows the new value.

## Implementation Notes

## Plan Change Log

## Review Triage Log

## Design Notes

- Why vet under the claim: the op is one plugin call; a separate pre-claim async vet would need its own op and a re-check after the await. Under the claim, a concurrent answer simply waits and re-compares — the same outcome order as before, because a vetoed answer never changed state.
- Timeouts: `attention.answer` keeps its 10 s op timeout; responder and Swttch control time out at 5 s, so the plugin's answer reports failures. A timeout reaching the core is `failed` (502), as a responder timeout was.
- Target by provider, not session: a request reloaded at boot may belong to a session the roster no longer holds; the producer's `provider` id plus its opaque `key` always reach it.
- The watchdog still lives in the plugin (P4b moves it on `subagent.*` events); only its send moves to the gateway, so `ClaudeWiring.watchdog` stays.

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: success
- `npx biome check .` -- expected: no errors
- `npm run contract:check` -- expected: pass
- `npm test` -- expected: all pass (report count)
- `npm run e2e:changed` (under the machine-wide e2e lock) -- expected: selected groups pass
