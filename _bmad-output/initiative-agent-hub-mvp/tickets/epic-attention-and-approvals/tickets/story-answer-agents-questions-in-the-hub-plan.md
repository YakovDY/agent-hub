---
title: "Answer agents' questions in the hub (E03 story 3)"
type: feature
ticket: '3'
created: '2026-12-03'
status: in-review
baseline_revision: 'a708629b463e64d32be6c0058f800441a0ae7c24'
route: full
route_source: pinned
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/tickets/story-answer-agents-questions-in-the-hub.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md'
  - '{project-root}/spikes/e03-probe/README.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** An agent's `AskUserQuestion` is not answerable in the hub: the held hook releases it at once (`refuse("question")`), the host producer skips it, `attention.answer` refuses `answers`, and the card has no question form; the conversation view does not show open requests.

**Approach:** Open `kind: question` requests from both producers (host `permission.request`, held hook) with `detail.questions` parsed from the tool input; accept `answers` on allow, validate them against the questions (`400 invalid_answers`), and route `updatedInput = {...input, answers}` over the existing host and hook channels (AD-55); add row P5′; give the card a question form and pin each open request of a session above the E02 composer. The story file's requirements 1–8 are the acceptance criteria and all must pass.

## Boundaries & Constraints

**Always:**
- The hub adds only `answers` to an `AskUserQuestion` input and never edits any other tool's input (AD-54); `answers` on a permission request stays `400 bad_request`.
- Question text, headers and options are content: in memory and `detail_json` only while open, never in summaries, events, logs or metrics (AD-18, AD-51); rendered as plain text (C11), never as HTML.
- Every resolution path of story 3.2 (CAS, `already_resolved`, AD-53 elsewhere signals, release `204`) applies unchanged to questions.
- Tests use temp `HOME`s and claim-file ports; real `claude` only gated (`AGENT_HUB_E2E=1`), haiku, under `sandbox/e2e/`, never pressing Enter on start-up dialogs; every session and shim gone afterwards.

**Never:**
- No change to `e2e/src/held-hook.e2e.test.ts`, `e2e/src/harness.ts` (another build fixes a flake there) or to E04 watchdog files; no change to E02 conversation reading/streaming (AD-38) or host frames; no contract change beyond docs (it already has `answers`, `questions`, `invalid_answers`).
- No restart reload, `channel: route`, `answer_tool` (3.4); no notifications changes (3.5); no metrics `byKind` (3.6); no migration; no new dependency.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Open (hook or host) | `AskUserQuestion` with `questions[{question, header, multiSelect, options[{label, description}]}]` | request `kind: question`, `toolName AskUserQuestion`; detail `questions` mirrors the input (missing header/description → null, missing multiSelect → false); `suggestions` as for any request | malformed entries skipped; no valid question → `questions: []` and allow is impossible (invalid_answers) |
| Answer | allow + `answers` keyed by every question text | channel gets `updatedInput = {...input, answers}` → `answered_in_hub` | — |
| Invalid | allow with no `answers`, a missing key, or an unknown key | `400 invalid_answers`, request still open, nothing sent | — |
| Decline | deny (no `answers`) | deny decision with message or default | deny + `answers` → `400 bad_request` |
| Permission + answers | `answers` on `kind: permission` | `400 bad_request` (unchanged) | — |
| Poll P5′ | open question request; poll `waiting`/`input needed` | `waitingFor` stays `question` (also when the roster held another label) | — |
| Answered at host | `PostToolUse` of the matched `AskUserQuestion` | `answered_elsewhere` ≤5 s, hold released | — |
| Poll-only question | `input needed`, no request | unchanged from 3.2: `channel none`, `questions: []`, card shows `answerAt` with disabled form | `422 not_answerable` |

</intent-contract>

## Code Map

- `packages/core/src/domain/attention/domain.ts` -- `holdPermission` (~500: drop the `AskUserQuestion` refuse), `openHook` (~824: `kind`, `questions`), `open` (~961: drop the skip, `kind`, `questions`), `answer` (~341: `answers` rule), `claimAndSend` (~372: pass `input` with `answers`), `hasRequest` (~796: a pending hook `AskUserQuestion` counts as `question`). `Live.input` holds the raw input.
- `packages/core/src/domain/attention/input-text.ts`, `suggestions.ts` -- reuse unchanged.
- `packages/core/src/actuators/approval-responder.ts` -- no logic change: it sends `request.input` as `updatedInput` on both channels; update its header comment only.
- `packages/contract/src/v1/attention.ts` -- `AttentionQuestion`, `AttentionAnswer.answers`, `ErrorCodes.invalidAnswers` (errors.ts:50) already exist; doc comment only.
- `packages/core/src/domain/roster.ts` -- `RosterOptions` (171); P5 in `refresh` (~1707) and P6/P7 `setState` there; writer rows (~963) untouched. Late-bound option `hasOpenQuestion?: (sessionId) => boolean`.
- `packages/core/src/main.ts`, `packages/core/test/support/api.ts` -- wire `hasOpenQuestion` to the attention domain (constructed after the roster: use a closure over a `let`).
- `packages/core/test/api/attention.test.ts` (fake host `[[perm-ask]]`, `test/support/fake-host.mjs:104`), `test/api/attention-hook.test.ts` (fake shim) -- API test models; the test at attention.test.ts:461 asserts "opens no AskUserQuestion yet" and must flip.
- `packages/core/test/launch-e2e.test.ts` -- model for a spawned dev core + real session host + `packages/session-host/test/fake-claude.mjs` (`[[ask]]` at ~204, records answers to `${FAKE_CLAUDE_RECORD}.answers`, tool result `allowed <updatedInput JSON>`).
- `e2e/src/held-hook.e2e.test.ts` -- read-only model for a real-CLI held-hook test (dev core, `HarnessSession` with `onPermission` returning null, `hookSettings`, `HubClient`, `processes.ts` cleanup). `e2e/src/harness.ts` already records `cancels` and supports `answer(prompt, {behavior:"allow", updatedInput})`.
- `packages/web/src/components/AttentionCard.tsx` -- card; add the question form branch. `packages/web/src/pages/AttentionPage.tsx` -- `AttentionCardPage` (load detail + send) to extract as a reusable component. `packages/web/src/api/attention.ts` -- `AttentionAnswerRequest` gains `answers`. `packages/web/src/pages/ConversationPage.tsx` -- `ConversationPanel` (~428): pin cards above `SteerControls`. `packages/web/src/components/SessionRow.tsx` (~175) -- attention mark glyph. `useRoster().attention` holds open summaries.

## Tasks & Acceptance

**Execution:**
- [ ] `packages/core/src/domain/attention/questions.ts` (+ `questions.test.ts`) -- `parseQuestions(input): AttentionQuestion[]` and `checkAnswers(questions, answers): "ok" | "invalid"` (every question text present as a key, no other key, non-empty values) and `answeredInput(input, answers)` = `{...input, answers}`; unit tests: single, multi (joined labels accepted as text), free text, missing key, unknown key, no answers, malformed input.
- [ ] `packages/core/src/domain/attention/domain.ts` (+ `domain.test.ts`, `domain-hook.test.ts`) -- question kind on both producers, `questions` in detail, `answer()` rules from the I/O matrix (`invalid_answers` via `ErrorCodes.invalidAnswers`, 400), routed input with `answers` for allow, pending hook question counted by `hasRequest`; unit tests for each matrix row on host and hook paths, incl. `answered_elsewhere` by the matched `PostToolUse`.
- [ ] `packages/core/src/domain/roster.ts`, `main.ts`, `test/support/api.ts` (+ roster test) -- P5′: in `refresh`, a poll `waiting`/`input_needed` for a session with `hasOpenQuestion(id)` keeps or sets `waitingFor: question` (both the P5 agree branch and the P6/P7 move); unit tests with and without an open question.
- [ ] `packages/core/test/api/attention.test.ts`, `attention-hook.test.ts` -- API: host `[[perm-ask]]` opens a question with detail `questions`, allow with answers → fake host's recorded `updatedInput` has `answers`; deny; `invalid_answers`; hook path with a fake shim: the decision body has `updatedInput = {...tool_input, answers}`; `PostToolUse` → `answered_elsewhere` and the hold released 204; snapshot/events carry no question text.
- [ ] `packages/core/test/question-host-e2e.test.ts` -- criterion 3: spawned dev core + session host + fake CLI (as `launch-e2e.test.ts`), launch with `[[ask]]`, the request opens `kind: question`, answer with the fake's option label → recorded answer `updatedInput.answers` equals the hub's, the turn ends `allowed …` with that label, request `answered_in_hub`.
- [ ] `e2e/src/question.e2e.test.ts` -- gated real CLI, harness as host in `sandbox/e2e/question-a`, prompt telling the agent to call AskUserQuestion with "Which colour should the spike use?", header, single select, options Red and Blue with descriptions; criterion 1 (detail), 2 (hub answers Blue: harness sees `control_cancel_request` for the prompt, final reply names Blue), 6 (new session, harness answers Red itself after ~1 s: request `answered_elsewhere` ≤5 s); no leftover shims; timings in Implementation Notes.
- [ ] `packages/web/src/components/question-form.ts` (+ test) -- pure `buildAnswers(questions, picks)`: single → label; multi → labels joined `", "` in option order; "Other" text → the trimmed text; null until every question has an answer.
- [ ] `packages/web/src/components/AttentionCard.tsx`, `pages/AttentionPage.tsx`, `api/attention.ts` (+ `AttentionCard.test.tsx`) -- question form for `kind: question` (fieldset per question: header and question as text; radios or checkboxes with label and description; "Other" free-text; Submit = allow with answers, disabled until complete; Decline = deny); permission requests keep today's buttons; `answerAt` hint and disabled controls when not answerable; extract `AttentionRequest({attentionId})` from `AttentionCardPage` (load detail, send, fade) for reuse.
- [ ] `packages/web/src/pages/ConversationPage.tsx` (+ `ConversationPage.test.tsx`) -- in the main-agent panel, every open request of the session (`useRoster().attention` filtered by `sessionId`, incl. subagents') rendered as `AttentionRequest` in a section directly above the composer; gone once it leaves the open list; a test that it renders, that question text with `<b>` markup renders as literal text, and that it disappears on resolve.
- [ ] `packages/web/src/components/SessionRow.tsx` (+ test) -- attention mark shows `?` when `session.waitingFor` is `question` or `input_needed`, else `!` (criterion 5's mark).
- [ ] `docs/decisions.md` -- build-time calls: answers validated as exact key set by question text; joining done by the client; deny+answers is `bad_request`; P5′ via `hasOpenQuestion`; pinned card in the conversation view.

**Acceptance Criteria:**
- Given the story file's requirements 1–8, when the Verification commands run, then each is proven at the layer requirement 8 names (unit, harness e2e for 1, 2, 6, fake-CLI host test for 3, web tests for the form and 7).
- Given an open question, when its snapshot, `attention.*` events, logs and `hub.db` metric rows are read, then no question or option text appears in them.

## Implementation Notes

- Real-CLI run of `e2e/src/question.e2e.test.ts` (haiku): request opened 20 ms after the CLI's prompt; answered at the harness, `answered_elsewhere` after 33 ms (limit 5 s); no leftover shims. Blue answered in the hub came back in the agent's reply.
- `PinnedRequests` takes an injectable `renderRequest` so the pinned-section test runs without the roster store; the live default is `AttentionRequest`.
- A poll-only question (`source: poll`) does not count for P5′, so it keeps the poll's `input needed` as in 3.2.

## Plan Change Log

## Review Triage Log

## Design Notes

- **Where `answers` are built.** The domain validates and builds `input` for the responder (`{...live.input, answers}`), so both channels share it and `approval-responder.ts` stays as is. The client turns picks into strings (labels joined `", "`), matching AD-55 and probe c1's shape: `answers: {"Which colour should the spike use?": "Blue"}`.
- **Validation is by key set only**: values are any non-empty text (the user may type their own), so a label check would reject "Other".
- **P5′** is a guard read from the attention domain, not roster state, so a question opened by the hook keeps `question` even after a poll moved the row from another state.
- **Reuse over copy**: the conversation view and `/attention/:id` render the same `AttentionRequest` component; no second answer path.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check` -- expected: exit 0.
- `npm test` -- expected: pass (known load flakes `agents-poller/poller.test.ts`: rerun alone).
- `npx vitest run packages/core/test/question-host-e2e.test.ts packages/core/src/domain/attention packages/web/src/components` -- expected: pass.
- `npm run e2e` -- expected: pass.
- `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism` -- expected: pass incl. `question.e2e.test.ts` (known flakes: 3 tests in `held-hook.e2e.test.ts`, rerun alone); afterwards no `agent-hub-hook` process of the test homes.
