---
title: 'FB-49 P3a: attention split (generic request store vs Claude producers and delivery)'
type: refactor
ticket: ''
created: '2026-12-15'
status: built
baseline_revision: '510a96d620a7dd049259fbeb998c8da899bb248f'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md'
warnings: [oversized]
deferred:
  - summary: >-
      A reopen of a tool call whose earlier row is still open under another key overwrites it in memory and leaves a stale key entry.
    evidence: |-
      getAttentionByToolUse returns rows in any state; openHook refuses an open clash but the host open() path does not. The overwrite predates P3a (the old Live and its hold were lost the same way); P3a adds only a stale byKey entry.
    location: >-
      packages/core/src/domain/attention/requests.ts open()
    severity: low
---

<intent-contract>

## Intent

**Problem:** `packages/core/src/providers/claude/attention/domain.ts` (1420 lines) mixes the generic attention request store (ids, `open → answering → resolved` CAS, first-answer-wins, events, metrics, list/get, boot reload, reconcile settle) with Claude's producers (host frames, held `PermissionRequest` + `PreToolUse` matching, poll-only requests, answered-elsewhere hook/poll rules, Swttch route eligibility, `answerAt`) and delivery (`Responder`). FB-49 AD-107 needs the generic half in the core so a second provider can open requests, and P4/P6 must later route Claude through the v2 `attention.*` events and the `attention.answer` op.

**Approach:** Move the generic half into `packages/core/src/domain/attention/` as `AttentionRequests`, keyed by a producer `key` and driven through an `AttentionProducer` interface whose calls mirror the v2 shapes (`open` ≈ `attention.open`, `update`/`matchToolUse` ≈ `attention.update`, `resolve` ≈ `attention.resolved`, `producer.deliver` ≈ op `attention.answer`). The Claude `AttentionDomain` class keeps its name, constructor options and public methods (so the E03 tests run unchanged) and becomes the producer: it holds only Claude state and calls the generic store. Pure refactor, no behaviour change.

## Boundaries & Constraints

**Always:**
- Behaviour identical: same ids, events and their order, log event names and fields, store writes, metrics, error codes, messages and `details`.
- E03 test files (`domain.test.ts`, `domain-hook.test.ts`, `domain-restart.test.ts`, `questions/suggestions/input-text` tests, api tests under `packages/core/test`) stay byte-identical and green. `test/support/api.ts` may change only if unavoidable (prefer not).
- `packages/core/src/domain/attention/**` imports nothing from `src/providers/`, `@agent-hub/contract/host` or `@anthropic-ai/*` (`domain/boundary.test.ts` enforces).
- Nothing held across an await; every state move is one synchronous transaction; events after commit (AD-50).
- Content rules (AD-18/AD-51) unchanged: input/suggestions in memory and `detail_json`/stored input only while open; logs carry ids, states, codes.

**Never:**
- No v2 transport, gateway or `ProviderGateway` (P2), no move into `packages/provider-claude` (P4), no routing through the op (P6), no watchdog change (P3b), no web/contract change, no migration, no store schema change (Claude-only columns `prompt_id`, `input_sha256`, `host_request_id` stay; P4 decides).
- Do not rewrite or re-assert E03 tests; do not touch `sink.ts`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Two answers race | two `answer()` on one open request | first claims and delivers; second waits on the claim, then 409 `already_resolved` | — |
| Signal during claim | host close / HL4 / hook rule while delivering | held; ack ok wins; failed delivery applies the held resolution (409) | none held → stays open, 502 `channel_failed` |
| Route failure | `route` delivery fails, why ≠ `busy` | request moves to channel `none` for good | 502 |
| Unknown key / foreign | generic `update`/`resolve` with an unknown key | no-op | — |
| Boot reload + reconcile | open rows from a previous run | reloaded silently; reconcile settles via the producer's verdict, then re-classifies | store error logged |
| Project removed | `forgetProject` | open requests leave memory without events, holds released, Claude pending dropped | — |

</intent-contract>

## Code Map

- `packages/core/src/providers/claude/attention/domain.ts` -- the class to split. Generic parts: `Held`, `Claim`, `AnswerInput`, `AnswerOutcome`, `failure`, `RECENT_MS`, `count`, `openSummaries`, `list`, `get`, `forgetProject` (memory part), `answer` (generic checks), `claimAndSend`, `notOpen`, `alreadyResolved`, `setChannel`, `matchLate` (store part), `commitOpen`, `resolveOrHold`, `resolve`, `countChanged`, `summary`, `boot` (row loading + log), `reconcile` loop. Claude parts: `suggestionShapes`, `logWord`, `PendingRequest`, `Candidates`, `hostPermission`, `hostSignal`, `signal`, `holdPermission`, `connectionClosed`, `classify`, `routeEligible`, hook/poll rules, `liveness`, `idlePrompt`, `explains`, `hasRequest`, `hasOpenQuestion`, `openHook`, `openPollOnly`, `open` (host), `answerAt`, `stop`, `resolvedMono`, `lastMono`.
- `packages/core/src/store/attention.ts` -- `AttentionRow`, `AttentionResolution`, store functions; already outside providers; reuse as is.
- `packages/core/src/providers/claude/control/approval-responder.ts` -- `Responder`, `ChannelOutcome`, `RoutedRequest/Answer`: Claude delivery, unchanged.
- `packages/core/src/main.ts:544-595` -- builds `AttentionDomain`; `:853` `reconcileAttention`; `:892`/`:1055` pass `attention` to the API ctx; `:1165` `openRequests`.
- `packages/core/src/api/server.ts:17,95` -- ctx type `AttentionDomain` (a providers import in the API).
- `packages/core/src/api/{attention-routes,attention-commands,snapshot-route,project-commands}.ts` -- use `answer`, `list`, `get`, `openSummaries`, `forgetProject` only.
- `packages/core/src/providers/claude/index.ts:8,24,57` -- `parts.attention.stop()`.
- `packages/core/test/support/api.ts:23-25,383-413` -- builds `AttentionDomain` without a generic store; must keep working.
- `packages/contract/src/provider/v2.ts:194-202,375-440` -- v2 `attention.*` shapes the seam mirrors (read only).

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/src/domain/attention/requests.ts` -- new `AttentionRequests` + `AttentionProducer` + exported types (`AnswerInput`, `AnswerOutcome`, `Held`, `DeliveryOutcome`, `AttentionOpenInput`, `AttentionService`, `failure`, `RECENT_MS`); code moved from the Claude class with its comments -- generic half per AD-107.
- [x] `packages/core/src/domain/attention/requests.test.ts` -- new unit tests with a fake producer (no Claude types): open/answer/resolve, CAS race, held resolution during a claim, route-style `deliveryFailed`, `already_resolved`, unknown key no-op, reloaded settle verdict, forgetProject without events, proposed id vs reopen id -- proves the seam is provider-neutral.
- [x] `packages/core/src/providers/claude/attention/domain.ts` -- rewrite as the Claude producer over `AttentionRequests` (same class name, options, public methods; delegates generic ones); re-export `AnswerOutcome`, `AnswerInput`, `RECENT_MS` -- tests import them from here.
- [x] `packages/core/src/main.ts` -- construct `AttentionRequests` once, pass it as `requests` to `AttentionDomain`, give the generic one to the API ctx, `reconcileAttention`, roster counter and `openRequests`; one delimited block, no other edits -- P3b/P2 also edit main.
- [x] `packages/core/src/api/server.ts` -- ctx `attention: AttentionService` from `domain/attention` -- the API no longer imports the Claude class.
- [x] `docs/decisions.md` -- new top entry: the P3a seam and its in-process deviations from v2 (below).

**Acceptance Criteria:**
- Given the branch, when `npm test` runs, then every E03 test file passes with zero diff against baseline (`git diff 510a96d -- '*attention*/*.test.ts' packages/core/test` empty except new files) and `domain/boundary.test.ts` passes.
- Given the branch, when `npm run e2e:changed` runs, then the E03 groups it selects (attention, held-hook, question, restart-attention) pass.
- Given `packages/core/src/domain/attention/`, when grepped, then it has no `claude|swttch|phpstorm|PreToolUse|hostRequestId`-specific logic beyond the stored row columns passed through opaquely.

## Implementation Notes

- `domain/attention/requests.ts` declares its own `ReconcilePoll` word type: `reconcile.ts` reaches `providers/claude/signals.ts`, which the transitive boundary test forbids.
- `checkAnswers` moved to `domain/attention/answers.ts`; `questions.ts` re-exports it.
- `npm test` failures seen by the implementer (hook-shim mode 0755, CLI install modes) came from the worktree's umask 077; all pass under umask 022 (environment only; `packages/hook-shim/agent-hub-hook` chmod 755).

## Plan Change Log

## Review Triage Log

### 2026-12-15 — Review pass
- verdicts: 4 findings — high 0, medium 1, low 3, false 0, maybe-false 0
- findings:
  - `[low]` `[patch]` `domain/attention/` comments named Claude specifics (`PreToolUse`, host replay), failing the grep criterion — comments reworded provider-neutrally; the 502 text kept byte-identical as required.
  - `[medium]` `[patch]` `Live.row` getter returned undefined behind a cast once released (old code kept the resolved row) — `Live.lastRow` set in `released()`, getter falls back to it, no cast.
  - `[low]` `[patch]` main.ts passed `desk`/`deviceName`/`answers` to both the store and the Claude domain, which ignores them when `requests` is given (two sources of truth) — made optional ("only used when `requests` is absent") and dropped from the main.ts call.
  - `[low]` `[defer]` stale `byKey` entry when a reopen overwrites a still-open row under another key — pre-existing overwrite (old code lost the Live the same way); recorded in `deferred`.

## Design Notes

Generic store state per request: `{key, row, detail, claim, source, reloaded}`; `Map<id, Req>` (insertion order = open order) and `Map<key, id>`. `source` is the producer's label used only for the metrics channel fallback (`row.channel !== "none" ? row.channel : source`).

```ts
interface AttentionProducer {
  /** Producer checks after the generic ones, before the claim (Claude: route+suggestion 400,
   *  suggestion lookup 400, route eligibility → classify + 422 with answerAt). */
  vet(key: string, input: AnswerInput): AnswerOutcome | null;
  deliver(key: string, input: AnswerInput): Promise<DeliveryOutcome>; // ≈ op attention.answer
  deliveryFailed(key: string, failed: { channel: AttentionChannel; why: string }): void;
  answerAt(row: AttentionRow): AnswerAt;                 // ≈ answerAtCode
  released(key: string, why: "resolved" | "forgotten"): void; // called where the hold was released
  projectForgotten(projectId: string): void;             // drop pending
  settle(key: string, poll: ReconcilePoll): Held | null; // reloaded rows at reconcile
  reconciled(key: string): void;                         // classify after the settle step
}
type DeliveryOutcome = { kind: "ok" } | { kind: "gone"; code: string; resolvedBy: ResolvedBy }
                     | { kind: "failed"; why: string };
```

- `open(input)`: input carries `key`, optional proposed `id` (in-process only, keeps today's `newId` order: the Claude producer mints its pending/host ids as today and passes them; a v2 event never proposes one, the core mints), session/project/agent/kind/tool/toolUseId/channel/detail/stored and an opaque `match {promptId, inputSha256, hostRequestId}`, `source`, and `logFields` appended after `{id, sessionId, kind, toolName, channel}` in `attention_opened`. A reopened row keeps the earlier id (`Map<key,id>` absorbs it). The producer registers its own state **before** calling `open` (bus subscribers may call back synchronously). Generic sets `openedAt = now()`, `desk = desk()`.
- Answer order is today's: unknown → claimed wait → `none` 422 → answers/questions checks → suggestion only with allow → `producer.vet` → claim → `deliver`. Exceptions from `deliver` become `failed` with the error name. Claude maps `not_holding` → `elsewhere`, other gone → `session_end` inside its `deliver`. `deliveryFailed` is called after the `attention_channel_failed` log, only if the request is still open, with the channel captured at claim time.
- `resolve(key, held)` = today's `resolveOrHold`; `released(key,"resolved")` runs at the point today's code releases the hold (before the store transaction); Claude sets `resolvedMono` there and drops its state.
- `reconcile(trigger, poll)` stays the generic loop: for a reloaded request clear the flag, ask `settle`; a verdict resolves (or holds) it; otherwise `reconciled(key)`. The Claude `settle` keeps the `attention_session_gone` log and the poll rule. Claude's `liveness`/poll/re-classify skip reloaded requests via `requests.isReloaded(key)`.
- Accessors for the producer: `row(key)`, `detail(key)`, `claimed(key)`, `isReloaded(key)`, `keys()` / per-session iteration in open order.
- The Claude facade constructs `AttentionRequests` itself when `options.requests` is absent (tests, `test/support/api.ts`), else attaches to the given one; one producer per store for now (a second `attach` throws).
- In-process deviations from v2, recorded in decisions: rows keep v1 `channel` values (`host|hook|route|none`) and `resolvedBy` detail instead of `answerable`/`by`; proposed ids; Claude-only row columns passed opaquely. P4/P6 map them at the gateway.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check` -- expected: all pass
- `npx vitest run packages/core/src/providers/claude/attention packages/core/src/domain` -- expected: green
- `npm test` -- expected: green (known flaky alone-pass: `packages/web/src/api/events.test.ts`, session-host "a stale socket file is replaced")
- `git diff 510a96d620a7dd049259fbeb998c8da899bb248f --stat -- packages/core/src/providers/claude/attention/*.test.ts packages/core/test` -- expected: empty
- `npm run e2e:changed` (once, at the end, under the e2e lock rule) -- expected: E03 groups pass
