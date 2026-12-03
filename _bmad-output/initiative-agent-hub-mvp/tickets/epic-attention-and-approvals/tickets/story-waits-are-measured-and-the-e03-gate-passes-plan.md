---
title: 'Waits are measured and the E03 gate passes'
type: feature
ticket: '6'
created: '2026-12-04'
status: blocked
baseline_revision: 'fd85d95f515c7497654f31ec60ab7a473ba25bba'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/tickets/story-waits-are-measured-and-the-e03-gate-passes.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml'
warnings: [oversized]
deferred: []
blocked_at: "2026-12-04"
blocked_reason: "implementation verification failed: npm run e2e was denied by the permission system, so the E03 gate has never run"
---

<intent-contract>

## Intent

**Problem:** `attention_requests` rows already carry wait times, `desk` and `device_id`, but nothing writes `answer.approval`/`answer.question` metrics, the weekly read shows no approval or question numbers, doctor does not check the hook and `can_use_tool` fields E03 relies on, and `npm run e2e` has no E03 gate.

**Approach:** Write the answer metrics when a request resolves, add `WeeklyMetrics.attention` and its `/metrics` section, extend doctor, add `e2e/src/run-e03.ts` (arch-epic steps 1–10) to `npm run e2e` between E02 and E04, and leave the manual acceptance checklist for the user.

## Boundaries & Constraints

**Always:** the story's Requirements 1–5 are the acceptance criteria, each proven by a test naming it. Contract changes are additive. Metric rows hold ids, kinds, origins, channels and times only (AD-18). Real `claude` only under `sandbox/e2e/`, haiku, tiny prompts, ≤10 turns in E03. No step depends on what the model chooses to do: every prompt after the one under test is denied automatically, no step awaits a turn result after a deny, and an answer is checked in the `tool_result`, not in the model's reply (commit `fd85d95`). The e2e run leaves agent-hub's `git status --porcelain` unchanged.

**Never:** changing `session.wait` or the E02 `answer.*` names; flipping `pluginAnswerFallback`'s default or calling `answer_tool` on a real plugin; running `agent-hub install`/`uninstall` against the real `~/.claude`; touching port 47800, `~/.agent-hub` or other `~/Projects/*` folders; the first-week OKR-2 reading (epic closure); recording a result in the manual acceptance.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Hub answer | request answered in the hub (allow or deny) | one `answer.approval` (or `answer.question`) row, `origin hub`, `detail` = channel (`host`, `hook`, `route`), `started_at` = `resolved_at` | a metric write error is logged by code; the resolve stands |
| Answered elsewhere | permission allowed at its host | one row, `origin elsewhere`; `detail` `poll` for a poll-only request, else the channel it came through (also after its hold was released) | — |
| Gone | session ended, interrupt | no `answer.*` row; counted in `byResolution.gone` | — |
| Desk | a paired socket is connected at open / none is | row `desk` 1 / 0 | — |
| Weekly, data | rows opened in the week | `count`, `medianMs`, `p90Ms`, `byKind` over answered rows; `deskCount`, `deskMedianMs` over answered desk rows; `byResolution` over resolved rows | open rows are left out |
| Weekly, no data | none | zeros, nulls, `byKind` lists `permission` and `question` with 0 | — |
| Doctor, hook drift | fixture `PermissionRequest` with `tool_input` renamed | FAIL `hooks.fields`: `PermissionRequest: missing tool_input (E03)` | — |
| Doctor, prompt drift | fixture `can-use-tool.json` request without `tool_use_id` | FAIL `permission.prompt`: `can_use_tool: missing tool_use_id (E03)` | invalid JSON or shape → exit 2 like the other fixture files |
| Doctor, no recording | the installed Claude version has no recorded `can-use-tool.json` | WARN | — |
| Doctor, capability | `capabilities` without `answer_tool` | WARN naming E03 (exists; assert it) | — |

</intent-contract>

## Code Map

- `packages/core/src/domain/attention/domain.ts` -- `resolve()` (~l.1293) is the single exit from `open`; write the metric there, after the store write, through a new optional `answers` option (`{attention(...)}`). Origin from `resolution.state`; detail = `row.channel !== "none" ? row.channel : live.source`. `desk`, `device_id`, `resolved_*` are already stored.
- `packages/core/src/domain/metrics/answers.ts` -- `AnswerLedger` is the only writer of `answer.*`: add `attention({kind, origin, channel, sessionId, projectId, at})` (kind `permission` → `approval`, `question` → `question`) and append both to `ANSWER_KINDS`. Tests and e2e that assert the full `byKind` list or totals (`answers.test.ts`, `weekly.test.ts`, `test/api/answers.test.ts`, `run-e02.ts`) may need the new kinds; an E02 flow with a permission prompt now counts it.
- `packages/core/src/domain/metrics/weekly.ts` -- add `readAttention(db, week)` (rows by `opened_at`, `nearestRank`); leave the other readers alone.
- `packages/core/src/main.ts` (~l.431), `packages/core/test/support/api.ts` (~l.306) -- wire `answers` into `AttentionDomain`.
- `packages/core/src/store/retention.ts` -- `attentionMs` 400 → 90 days (Design Notes); `retention.test.ts`.
- `packages/contract/src/v1/metrics.ts`, `schema/v1.json` -- `AttentionMetrics` per contract.yaml (pattern: `WatchdogMetrics`); regenerate the schema.
- `packages/hook-shim/events.json` -- `PermissionRequest.requiredFields` gains `prompt_id`, `tool_name`, `tool_input`. `test/events.test.ts` has the table and a whitelist (the census keeps every top-level field name, so `tool_input` is legal there as a name; confirm in the ingress).
- `packages/cli/src/doctor/{checks,fixture,sources}.ts`, `commands/doctor.ts` -- new check `permission.prompt`; `subagentTraceCheck`/`subagent-meta.json` is the fixture pattern, `readRecordedConversation` the live pattern (recording of the installed version, else WARN).
- `packages/web/src/pages/MetricsPage.tsx` (+ test) -- the "Subagent watchdog" section is the pattern; `minutesSeconds` for waits.
- `e2e/src/run-e04.ts` -- gate pattern (`E04Run`, `e04Steps`, cleanup, porcelain); its step 8 is the installer round-trip. `e2e/src/run.ts` (~l.790) calls the gates.
- `e2e/src/{held-hook,question,attention,restart-attention}.e2e.test.ts` -- working prompts, waits and event helpers of every E03 scenario; `attention.e2e.test.ts` `settle()` denies stray prompts. `e2e/src/support/processes.ts` counts held shims.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/metrics.ts`, `index.ts`, `schema/v1.json`, contract test -- `AttentionMetrics`, `WeeklyMetrics.attention`.
- [x] `packages/core/src/domain/metrics/{answers,weekly}.ts`, `domain/attention/domain.ts`, `main.ts`, `test/support/api.ts` + unit tests -- Req 1 and the weekly part of Req 3, every core row of the matrix.
- [x] `packages/core/test/api/` (new or existing attention API test) -- Req 2 with a real event socket connected, then none; Req 3 over `GET /api/v1/metrics/weekly`.
- [x] `packages/core/src/store/retention.ts`, `retention.test.ts`, `docs/decisions.md` -- attention retention (Design Notes), plus the other build-time calls of this story under one new `## 2026-12-04 — E03 story 6 …` heading.
- [x] `packages/hook-shim/events.json` + test, `packages/cli/src/doctor/*`, `commands/doctor.ts`, `test/doctor.test.ts` -- Req 4, every doctor row of the matrix.
- [ ] `packages/core/fixtures/claude-<installed>/can-use-tool.json` -- `{claudeVersion, recordedBy, requests: [{<every key the CLI sent>: "<redacted>"}]}`, written by `run-e03.ts` only when `AGENT_HUB_RECORD=1` (pattern: `share.e2e.test.ts`); record it once. Keep the raw request keys in the harness's `PermissionPrompt`.
- [x] `packages/web/src/pages/MetricsPage.tsx`, its test -- "Approvals and questions" section with every number of the block.
- [ ] `e2e/src/run-e03.ts`, `e2e/src/run.ts` -- Req 5, steps in Design Notes; runs after E02 and before E04 on its own core; step counts, turn summary and header comment updated.
- [ ] `e2e/src/run-e04.ts` step 8 -- also assert the installed `PermissionRequest` group (`timeout` 86400, not `async`, command ending `PermissionRequest 86400`); name the step for E03 and E04. No second round-trip.
- [ ] Manual acceptance checklist (below) -- left for the user.

**Acceptance Criteria:**
- Given Requirements 1–5 of the story, when the unit, API, web and `npm run e2e` checks run, then each requirement has a passing check naming it.
- Given the weekly read before this change, when it is read after it, then every existing field keeps its meaning and `answers.byKind` only gains `approval` and `question`.

## Manual Acceptance (hitl; the user, once, after merge)

Prerequisites: the branch is merged and built (`npm run build`); `agent-hub install` re-run (writes the 24 h `PermissionRequest` hold); `agent-hub doctor` has no `FAIL` and `install.hold` passes; the hub open in Chrome and as the installed app, Settings → Desktop notifications on; PhpStorm open on agent-hub's own repo with a **new** Claude chat (a chat started before the install keeps the old hooks).

1. **Allow in the hub.** In the PhpStorm chat: "Use the Bash tool to run exactly `touch /tmp/agent-hub-a`". The hub shows the request ≤ 2 s after PhpStorm's card. Press Allow in the hub: the PhpStorm card closes and the command runs.
2. **Answer in PhpStorm.** Ask for `touch /tmp/agent-hub-b` and allow it in PhpStorm: the request leaves the hub ≤ 5 s later.
3. **Question.** Ask: "Use AskUserQuestion to ask me Red or Blue, then say which I chose". Answer Blue in the hub: the PhpStorm card closes and the agent names Blue.
4. **Notification and badge.** Put another window in front of the hub app and ask for `touch /tmp/agent-hub-c`: macOS shows "An agent needs you" with only the project and kind, and the Dock icon shows 1. Click the notification: the request opens. Answer it: the badge clears.
5. **Hub stopped.** `launchctl bootout gui/$(id -u)/local.agent-hub.core`, then ask for `touch /tmp/agent-hub-d`: PhpStorm shows its normal card and no hook notice or error. Answer it there. Start the hub again: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.agent-hub.core.plist`.
6. **`answer_tool` (approved once, OQ-E03-1).** It is off by default. Set `"pluginAnswerFallback": true` in `~/.agent-hub/config.json` and run `launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`. Ask for `touch /tmp/agent-hub-e` and leave the card open. Run the same `kickstart` command again: this releases the hold. The hub still shows the request with Allow available. Press Allow in the hub: the PhpStorm card closes and the command runs. If it fails, the hub says to answer in PhpStorm: do that, set the key back to `false` and restart the core again.
7. **Weekly read.** `/metrics` → "Approvals and questions" shows the count, the median wait and the desk median; "Answers" lists `approval` and `question` with hub and elsewhere counts.
8. **Finish.** `rm /tmp/agent-hub-?`. Record the result here and in the epic's Notes. If item 6 passed, the default of `pluginAnswerFallback` can be turned on (decision 3.4 D1 b).

| Date | Result | Signed off by |
|---|---|---|
|  |  |  |

## Implementation Notes

- `run-e03.ts` and the changed `run-e04.ts` step 8 are written and type-check but have never run (see Auto Run Result). Their tasks, and recording `can-use-tool.json`, stay unticked.
- Gate step 6 uses two launches instead of two turns of one session, so no turn end is awaited.
- Unproven until the first run: the conversation's `AskUserQuestion` `tool_result` summary and the harness's `tool_result` both contain "Blue".

## Plan Change Log

## Review Triage Log

### 2026-12-04 — Review pass
- verdicts: 5 findings — high 0, medium 2, low 3, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` `packages/core/fixtures/claude-<installed>/can-use-tool.json` was never recorded, so live `permission.prompt` can only warn — open: recording needs `npm run e2e`, which was denied.
  - `[low]` `[patch]` `docs/decisions.md` says a week is "complete or gone"; the week crossing the 90-day cutoff is partial and a smaller `historyDays` shortens the range — wording corrected; the limit stays.
  - `[low]` `[patch]` The comment above `attentionMs` still said "kept with the metrics" — corrected.
  - `[medium]` `[patch]` Matrix rows without a test through the domain: metric write error, poll-only detail, detail after a released hold, a question answer — five tests added in `domain-hook.test.ts`.
  - `[low]` `[patch]` `E03Run.restartCore()` is never called — removed.

## Auto Run Result

Status: blocked
Blocking condition: implementation verification failed: `npm run e2e` was denied by the permission system, so the E03 gate has never run

- **Built:** answer metrics for approvals and questions, `WeeklyMetrics.attention` and its `/metrics` section, 90-day attention retention, the doctor hook-field and `permission.prompt` checks, `e2e/src/run-e03.ts` (11 steps), the hold assertion in the installer round-trip, and the manual acceptance checklist.
- **Passed (after the review fixes):** build; typecheck; `npx biome check .` (483 files); `contract:check` (schema unchanged); `npm test` 1695 passed, 54 skipped, 0 failed.
- **Not run:** `npm run e2e` (the auto-mode classifier denied it twice to the implementing agent, "Destructive or Unwanted Actions"; the orchestrator did not run it in its place) and `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism` (starts the same real `claude` sessions).
- **Requirements:** 1, 2 and 4 are proven by tests, except that live doctor warns on `permission.prompt` until a fixture is recorded. 3 is proven by API and web tests, not yet on an e2e run. 5 is written, not proven. 6 is the user's.
- **Review:** one quick pass, 5 findings; 4 fixed (medium 1, low 3), 1 medium open (the fixture recording). Follow-up review: false.
- **To resume:** once the user allows it, run `AGENT_HUB_RECORD=1 npm run e2e` (45 steps), commit the `can-use-tool.json` it writes, run the gated vitest suite, then set the status to `built`.

## Design Notes

- **Retention.** Rows cascade with their session, which goes `historyDays` (90) after its last activity, while the job kept rows 400 days: a week between 90 and 400 days old would show only the rows of sessions still in use, a wrong median. Set `attentionMs` to 90 days, so a week is complete or gone. The `answer.*` rows stay 400 days, so the hub's share keeps its long range. No migration.
- **Gate steps** (one harness project, one hub-launch project, own dev core on a `/tmp` home; turns in brackets):
  1. Hook-held `touch`, allowed in the hub; `attention.opened` ≤ 2 s with the `toolUseId`; cancel seen; file exists. [1]
  2. Allowed at the harness → `answered_elsewhere` ≤ 5 s, shim released, later hub answer `already_resolved`. [1]
  3. Denied at the harness → `answered_elsewhere` ≤ 5 s. [1]
  4. Two paired clients answer at once → one 200, one `already_resolved`. [1]
  5. `AskUserQuestion` answered Blue through the hook; the `tool_result` holds Blue. [1]
  6. Hub launch: its `touch` is denied with a message, which comes back as the tool error; then its `AskUserQuestion` is answered Blue through the host. [2]
  7. `kill -9` with a harness prompt and a newly launched host prompt open: `hook_response outcome success`, no notification; after the restart `channel none`, `answerAt terminal`, and the harness answer resolves it elsewhere; the host prompt is then allowed in the hub and its file exists. [2]
  8. 20 s hold (`hookSettings(home, {holdSec: 20})`), opened while no event stream is connected: turns `channel none`, stays open, the harness answer resolves it. The row has `desk 0`, step 1's has `desk 1`. [1]
  9. Weekly read: `attention` and `answers.byKind` equal what the `attention_requests` rows give; approval has hub and elsewhere ≥ 1, question hub ≥ 2.
  10. Live doctor has no fail; both fixture drifts fail naming E03.
  11. Clean (always runs): porcelain unchanged, no held shim left, turns ≤ 10.
- **Repetition.** The gates repeat `until`/`check`/`porcelain`; keep that pattern.

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: success
- `npx biome check .` -- expected: no errors
- `npm run contract:check` -- expected: exit 0 (additive)
- `npm test` -- expected: all green
- `npm run e2e` -- expected: every E01, E02, E03 and E04 step PASS
- `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism` -- expected: green (once, at the end)
