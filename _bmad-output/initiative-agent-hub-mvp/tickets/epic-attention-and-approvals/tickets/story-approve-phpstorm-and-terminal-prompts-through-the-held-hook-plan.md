---
title: 'Approve PhpStorm and terminal prompts through the held hook (E03 story 2)'
type: feature
ticket: '2'
created: '2026-12-02'
status: built
baseline_revision: '8961475c86c46e722ced0df2cde43d7692c47030'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/tickets/story-approve-phpstorm-and-terminal-prompts-through-the-held-hook.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml'
  - '{project-root}/spikes/e03-probe/README.md'
warnings: [oversized]
deferred: []
---

## For the user's approval

**Approved 2026-12-03** by the user with the recommendations (docs/decisions.md, 2026-12-03): **D1 (b)** the user re-runs `agent-hub install` after the merge; the builder never runs install/uninstall against the real `~/.claude`. **D2 (a)** pre-approved: if the TTY probe shows the terminal's own dialog does not appear while the hook is held, the builder implements the variant (hold only plugin-held/PhpStorm and background sessions, release terminal sessions with `204` at once; their waits show as poll-only `answerAt: terminal`) instead of halting.

The ticket has `plan_checkpoint: true`. This plan is complete and stops here (status `ready-for-dev`, the skill's "halted after planning" state); no code is written until you approve it. To approve, tell the orchestrator to continue story 3.2: it re-runs `bmad-build-auto` on this plan, which goes straight to implementation.

**What changes on your machine.** Nothing while the story is built: every test uses a temp `HOME`, ports claimed through the shared claim files, and `--settings` files under `sandbox/e2e/`; `~/.claude/settings.json` and `~/.agent-hub` are not touched. The change reaches your machine only when `agent-hub install` runs again after the merge. That rewrites one group of the agent-hub hook block in `~/.claude/settings.json`:

| | Today | After `agent-hub install` |
|---|---|---|
| `hooks.PermissionRequest` agent-hub group | `<shim> PermissionRequest 5 <stateDir>`, `timeout: 30` | `<shim> PermissionRequest 86400 <stateDir>`, `timeout: 86400` |

No other group or key changes; the installer backs the file up to `~/.agent-hub/backup/claude-settings.<UTC>.json` first, as it does today. Effect: when a Claude Code session in a **registered project** (PhpStorm, terminal or background) asks for a permission, the hub holds the hook so you can answer in the hub; you can still answer in PhpStorm or the terminal, and the hub clears within 5 s. Sessions outside registered projects, and the hub's own launched sessions, get "no decision" at once, as today. With the hub stopped the shim fails to connect within 1 s and exits silently (verified, e03-probe d1).

**Risks.**
1. Terminal (TTY) sessions are unverified: the spike proved that the CLI shows the prompt to its stdio host (the PhpStorm plugin's role) in the same millisecond the hook starts, but did not test an interactive terminal. If the terminal's own dialog waited for the hook, a terminal user could answer only in the hub (up to 24 h). Task 12 runs a gated probe in a pseudo-terminal in `sandbox/e2e/` before anything else ships; if the dialog does not show while the hook is held, the builder stops and reports instead of finishing the story.
2. `updatedPermissions` in a hook decision is unproven (story note): criterion 10 is its first real test; if Claude Code ignores it, the builder stops and reports.
3. Until you re-run `agent-hub install`, the old block (5 s shim limit) stays: a held prompt is released after 5 s and the hub shows it as "answer in the terminal/PhpStorm"; doctor reports the block as drift. Nothing breaks.
4. A held hook keeps one idle `sh` + `curl` per open prompt until the prompt is answered anywhere (released ≤5 s after an answer elsewhere; at most 200 held, beyond that "no decision").

**Rollback.** Any one of: `agent-hub uninstall` (restores `~/.claude/settings.json` byte for byte to its pre-install bytes, AD-28); re-run `agent-hub install` from the previous commit (`bd3befb`), which writes the old 5 s / 30 s group back; or stop the core (`launchctl bootout gui/$(id -u)/local.agent-hub.core`): with no core the shim exits 0 at once and Claude Code behaves exactly as without the hub. Code rollback: revert the merge commit; no migration is added.

**Decision for you.**
- **D1 — When to re-install the hook block.** Options: (a) the orchestrator runs `agent-hub install` right after merging 3.2 under the standing permission for project operations; (b) you run it yourself when you next sit at the Mac, or at the E03 manual acceptance (story 3.6). **Recommendation: (b)**, because the change affects prompts of every registered client project in PhpStorm, so you should see the first held prompt yourself; nothing in 3.3–3.5 needs it before 3.6.
- **D2 — Only if the TTY probe (risk 1) fails.** Options: (a) hold only plugin-held (PhpStorm) and background sessions and release terminal sessions at once (the hub still lists their waits as "answer in the terminal"); (b) stop E03's held hook until a different design. **Recommendation: (a)**. The builder does not pick this alone; it stops and reports.

<intent-contract>

## Intent

**Problem:** Permission prompts of PhpStorm, terminal and background sessions reach the hub only as a `waiting` row: the installed `PermissionRequest` hook is answered 204 at once, so the user must go to the session's host to answer, and the hub cannot tell a prompt answered elsewhere from one still open.

**Approach:** Hold `PermissionRequest` in the hook ingress (AD-52) for admitted, non-host sessions, open a `channel: hook` attention request matched to its `PreToolUse` by input hash (AD-50), answer it by writing the decision on the held connection (AD-54, with one session-scope suggestion as `updatedPermissions`), detect answers elsewhere and release the hold (AD-53), open poll-only requests for waits no hook explains, and ship the 86400 s hold through `events.json`, the installer and doctor. The story file's requirements 1–11 are the acceptance criteria and all must pass.

## Boundaries & Constraints

**Always:**
- Only a paired device's `attention.answer` produces a decision (C3); `updatedInput` = the hook's own `tool_input`; only suggestions with `destination: session` are offered, sent as exactly the one chosen object.
- AD-18/AD-51: `tool_input` and `permission_suggestions` of a `PermissionRequest` live in core memory and `detail_json` only while open; `PreToolUse.tool_input` is hashed in the ingress handler and dropped; nothing of either in `HookMeta`, the census, logs, events, record mode or `metric_events`.
- Every non-hub resolution releases the held connection with `204`; core shutdown releases every held connection before `app.close()`; the ingress never answers a held hook with a decision except from `attention.answer`.
- Hooks change only through `events.json` and the installer's one block (C4); the shim script stays byte-identical.
- Tests: temp `HOME` under `/tmp`, ports from the claim-file helpers (`freeOffset`, `startDevCore`); never `~/.agent-hub`, ports 47800/47801, or the real `~/.claude/settings.json`. Real-`claude` runs only under git-ignored `sandbox/e2e/`, haiku, harmless prompts, gated `AGENT_HUB_E2E=1`, `--no-file-parallelism`; every session and held shim gone afterwards.

**Never:**
- No `AskUserQuestion` hold, question detail or answers (3.3): a hook `PermissionRequest` for `AskUserQuestion` is answered `204` at once and opens nothing; its wait shows up as a poll-only question.
- No reload or re-classification of open rows across a restart, no `channel: route`, no `answer_tool` (3.4); no notifications, badge or `alert` (3.5); no `answer.*` metrics, weekly `attention` read, hook-field census checks or `requiredFields` changes in `events.json` (3.6).
- No change to E02 host frames, to the story-1 host channel behaviour, or to the shim; no new dependency, no migration (the 0003 table already has `prompt_id`, `input_sha256`).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Hold | `PermissionRequest` (tool ≠ AskUserQuestion) from an admitted session with holder `plugin`/`none` | connection held; after matching, row `open`, `channel hook`, `toolUseId` and `agentId` set; `attention.opened` | — |
| Match order | `PreToolUse` before, or ≤500 ms after, the `PermissionRequest` | same `toolUseId` either way | no `PreToolUse` in 500 ms → opens unmatched, matched later when one arrives (`attention.updated`) |
| Duplicates | two identical `touch x` calls in a row | each request gets a distinct `tool_use_id` (latest unmatched, not closed) | — |
| Immediate 204 | holder `host`; not admitted; `AskUserQuestion`; parse failure; `attentionMaxHeld` (200) reached | `204` at once, no request (`hold_refused` logged for the limit) | — |
| Hub allow / deny | `attention.answer` on a `hook` request | `200` decision JSON on the held connection → `answered_in_hub` | connection already closed → `502 channel_failed`, request handled by the close rule |
| Allowed elsewhere | `PostToolUse`/`PostToolUseFailure`/`PermissionDenied` with the matched id | `answered_elsewhere`, held connection `204` | later `attention.answer` → `409 already_resolved` |
| Denied elsewhere | no resolution hook; next hook of the same agent (`Stop`, `UserPromptSubmit`, other `PreToolUse`/`PostToolUse`) or a poll not `waiting` after `hookGraceMs` | `answered_elsewhere`, released | — |
| Connection closed | shim gone (expiry, CLI exit, core-side) while open | next poll brought forward; poll still `waiting` → stays `open`, `channel none`, `answerAt terminal` (`attention.updated`); no wait → `answered_elsewhere` | — |
| Poll-only | poll `waiting` + `permission_prompt` or `input_needed`, no open request, last state hook ≥`hookGraceMs` old | `permission` (toolName from last `PreToolUse` or `unknown`) or `question` (`questions: []`), both `channel none`, `answerAt` from the session's host | `attention.answer` → `422 not_answerable {answerAt}` |
| Session ends | `SessionEnd`, session not live or asleep | `gone`/`session_end`, released | — |

</intent-contract>

## Code Map

- `packages/hook-shim/events.json` -- `PermissionRequest` entry (`async:false, timeoutSec:30, maxTimeSec:5, epic E01`) → 86400/86400, `epic: E03`. Tests that pin the old values: `packages/hook-shim/test/events.test.ts:28,83`, `packages/cli/test/{settings-block,install,doctor}.test.ts`, `e2e/src/support/hook-settings.test.ts`.
- `packages/hook-shim/agent-hub-hook` -- prints curl's body (the decision) and exits 0 on any failure; `--max-time` = 2nd arg. Do not change.
- `packages/core/src/adapters/hook-ingress/ingress.ts` -- handler (111–135) answers 204 and applies `onHook` in `onResponse` (146–151). Add the held path for `PermissionRequest` and a `HeldHooks` registry (`decide(id, body) → boolean`, `release(id)`, `releaseAll()`, close callback via `request.raw`/`reply.raw` `close`). Fastify `requestTimeout: 0` (and Node `server.requestTimeout`/`headersTimeout` checked so a held request outlives Node's 300 s default).
- `packages/core/src/adapters/hook-ingress/meta.ts` -- whitelist; add a canonical-JSON SHA-256 helper (sorted keys, no whitespace); `redactPayload` must keep `tool_input`/`permission_suggestions` `<redacted>`.
- `packages/core/src/domain/signals.ts` -- `HookSignal` (70) gains optional `toolInputSha256`; `PollSignal` (32).
- `packages/core/src/domain/attention/domain.ts` -- story-1 domain: `open` (396, host only), `resolveOrHold` (479), `resolve` (494), `answer` (264, `channel none` → 422 with `answerAt: null`), `summary` (539, `answerAt: null`), `hostSignal` (237). Extend with hook producer, matching, AD-53 signals, poll-only requests and `answerAt`.
- `packages/core/src/domain/attention/{suggestions,input-text}.ts` -- reuse `sessionSuggestions`, `inputText` unchanged.
- `packages/core/src/store/attention.ts` -- `AttentionRow`/raw mapping lack `prompt_id`, `input_sha256`; add them and an update for `tool_use_id`/`channel` of an open row.
- `packages/core/src/actuators/approval-responder.ts` -- `channel host` only (60); add `channel hook` through `HeldHooks.decide`.
- `packages/core/src/domain/roster-sink.ts` -- `applyAndCommit` (43); add an optional `afterApply(signal, changes)` so every signal reaches the domain after the roster.
- `packages/core/src/domain/roster.ts` -- `entry()` (337), `holder`/`origin`, `state`, `waitingFor` (snake case: `permission_prompt`, `input_needed`), `lastStateHookMono` (125), P5 (1473), H10 `PermissionRequest` (1234), `hookGraceMs` (1482).
- `packages/core/src/main.ts` -- ingress wiring (308–329), attention construction and `hostSignal` wrapper (344–370), poller (441–454, `requestSoon`), shutdown (591, 626–631).
- `packages/core/src/config.ts` -- add `attentionMaxHeld` (200), `attentionMatchWaitMs` (500); `hookGraceMs` (26), `pollDebounceMs`.
- `packages/cli/src/install/settings-block.ts` -- `buildBlock` (74) writes `<shim> <Event> <maxTimeSec> <stateDir>`, `async` only when true, `timeout`; no code change needed for the hold. `packages/cli/src/doctor/{checks,fixture}.ts` -- `blockProblems` (305), `installChecks` (356, `"skip"` in fixture mode), `FIXTURE_FILES` (17).
- `packages/core/test/support/{api.ts,fake-host.mjs}`, `test/api/attention.test.ts` -- story-1 API test harness; `packages/core/src/adapters/hook-ingress/ingress.test.ts` -- ingress test model.
- `e2e/src/harness.ts` -- stdio host (`onPermission` 64, `answer` 241); records no `control_cancel_request` and no `tool_use_id`: add both. `e2e/src/support/{dev-core,hub-client,hook-settings}.ts`, `e2e/src/attention.e2e.test.ts` (story-1 real-CLI model).

## Tasks & Acceptance

**Execution:**
- [x] `e2e/src/tty-hold.e2e.test.ts` -- FIRST, gated probe (risk 1): a dev core, `claude` (haiku, default mode) started in a pseudo-terminal with macOS `script -q /dev/null` in `sandbox/e2e/proj-tty` with `hookSettings(devHome)` on the new events.json values, asked to `touch` a file; assert the request opens held AND the terminal output shows Claude Code's permission dialog within 5 s while held; answer "Yes" on the terminal; assert the file exists and the request resolves `answered_elsewhere` ≤5 s. If the dialog does not appear while held, implement the approved D2 (a) variant: a session whose `origin` is `terminal` (holder `none`, not plugin, not background) is released 204 at once; record the evidence in Implementation Notes and docs/decisions.md; the probe then asserts the terminal session is not held.
- [x] `packages/hook-shim/events.json` -- `PermissionRequest`: `async:false`, `timeoutSec:86400`, `maxTimeSec:86400`, `epic:"E03"`; update the pinned-value tests listed in the Code Map.
- [x] `packages/core/src/adapters/hook-ingress/{ingress,meta,held}.ts` (+ tests) -- held path and `HeldHooks` per Design Notes; `toolInputSha256` on `PreToolUse` and `PermissionRequest` signals; `requestTimeout: 0`; tests with a real listening ingress and a node-http fake shim: hold, decision bodies (allow with and without `updatedPermissions`, deny), release 204, client close callback, holder-host and not-admitted 204, `attentionMaxHeld`, `releaseAll`, and an opt-in 6-minute hold (`AGENT_HUB_SLOW=1`).
- [x] `packages/core/src/store/attention.ts` -- `promptId`, `inputSha256` in rows; `updateOpenAttention(id, {toolUseId?, channel?})`.
- [x] `packages/core/src/domain/attention/{domain,matching,elsewhere}.ts` (+ tests) -- hook producer, matching, AD-53 signals, poll-only requests, `answerAt`, release on every non-hub resolution; unit tests for both arrival orders, the 500 ms timeout, duplicates, subagents, each AD-53 signal, the close rule (criterion 5), both poll-only kinds and their resolution (criterion 6), and that a host session's poll never opens a second request.
- [x] `packages/core/src/actuators/approval-responder.ts` (+ test) -- `channel hook`: build the decision JSON (`updatedInput` = input, `updatedPermissions: [suggestion]` when chosen; deny `message` or `DEFAULT_DENY_MESSAGE`) and `HeldHooks.decide`; written → `ok`, connection gone → `failed: closed`.
- [x] `packages/core/src/domain/roster-sink.ts`, `main.ts`, `config.ts`, `test/support/api.ts` -- `afterApply` routing every signal to the domain (host frames move into it; no double call), ingress `onPermissionRequest` wiring, `attentionMaxHeld`/`attentionMatchWaitMs`, `releaseAll()` before `hookIngress.close()` at shutdown and on every boot failure path.
- [x] `packages/core/test/api/attention-hook.test.ts` -- API + ingress together against a fake shim and a fake host: criteria 1, 2, 3 (with `already_resolved`), 4, 5, 6 (incl. `422 not_answerable`), 9 (host session's hook 204 at once, one request), 10 fake-suggestion part (only `session` offered; `localSettings`/`projectSettings`/`userSettings`/`cliArg` only → none), and a scan of `hub.db`/`-wal`/logs for the input bytes after resolve.
- [x] `packages/cli/src/doctor/{checks,fixture}.ts`, `src/commands/doctor.ts` (+ `test/doctor.test.ts`) -- new check `install.hold` "PermissionRequest is held 24 h": the installed agent-hub `PermissionRequest` hook has `timeout` = events.json `timeoutSec` and no `async: true`; live mode reads the installed settings; fixture mode reads an optional `settings.json` in the fixture dir (added to `FIXTURE_FILES`) and runs only this check on it; drift fixtures with `timeout: 600` and `async: true` (criterion 8).
- [x] `packages/cli/test/install.test.ts` -- criterion 7: temp `HOME` with foreign hooks (including a foreign `PermissionRequest` group), install → our group equals `{hooks:[{type:"command", command:"<shim> PermissionRequest 86400 <stateDir>", timeout:86400}]}` with no `async`, foreign groups deep-equal; uninstall → bytes equal.
- [x] `e2e/src/harness.ts`, `e2e/src/held-hook.e2e.test.ts` -- harness records `control_cancel_request` ids and `can_use_tool.tool_use_id`, can leave a prompt pending and answer it later; gated real-CLI run in `sandbox/e2e/proj-a` covering criteria 1, 2 (allow, deny with message), 3 (no shim left: `pgrep -f` on the dev home), 4, 5 (the core kills the held connection via a dev-only admin hook or the harness kills the shim's curl), and 10 (Write prompt, `session` suggestion, second write raises no `PermissionRequest` and no `can_use_tool`, sha256 of every settings file in the project `.claude/`, the repo `.claude/` and the test `HOME` unchanged); record timings and suggestion shapes in Implementation Notes. If `updatedPermissions` is ignored, HALT `blocked` (story note).
- [x] `docs/decisions.md` -- build-time calls: AskUserQuestion hooks released until 3.3; open-after-match-wait; `answerAt` mapping; doctor `install.hold` and fixture `settings.json`; `attentionHoldSec` read from events.json (no separate config key); the TTY probe result.

**Acceptance Criteria:**
- Given the story file's requirements 1–11, when the Verification commands run, then each is proven at the layer requirement 11 names, and the real-CLI timings (open ≤2 s after the prompt, elsewhere ≤5 s) are in Implementation Notes.
- Given the TTY probe, when it runs before the other e2e checks, then a terminal session held by the hub still shows its own permission dialog and accepts an answer there.
- Given the core is stopped mid-hold (`SIGTERM`), when shutdown finishes, then it finished within its normal time and the harness's shim exited 0 with no output.

## Implementation Notes

- **TTY probe (risk 1): passed.** In a real pty (`e2e/src/tty-hold.e2e.test.ts`) the terminal's own permission dialog stayed visible while the hub held the hook; answering in the terminal resolved the request `answered_elsewhere` and left no shim. D2 (a) was not needed; terminal sessions are held like PhpStorm and background ones (`holdTerminal` option, default true).
- **`updatedPermissions` works (criterion 10).** Claude Code applied the chosen `session` suggestion; a second write raised no `PermissionRequest`. Suggestion shape seen from the CLI: `setMode` with `destination`, `mode`, `type`.
- **Real-CLI timings** (`sandbox/e2e/held-hook-timings.json`, haiku): allowed elsewhere 471 ms, denied elsewhere 2311 ms, core shutdown mid-hold 12 ms, 0 leftover shims.
- Criterion 4's e2e no longer waits for the turn's final result after a deny elsewhere (the model may retry and leave a new prompt pending); the hub-side assertions are unchanged.
- The e2e harness scrubs inherited `CLAUDE*` env vars (an inherited `CLAUDE_CODE_CHILD_SESSION` hid the child from `claude agents --json`); the TTY test presses Enter on start-up dialogs (worktree external-CLAUDE.md import dialog).
- Raw `hub.db` pages may still hold `detail_json` bytes after resolve (no `secure_delete`), as in story 1; the scan covers the never-stored deny message. Recorded in docs/decisions.md.
- AD-53 rule 2: with parallel tool calls a `PreToolUse` of another id resolves an earlier open request of the same agent as answered elsewhere (by design).
- Matching lives in `domain/attention/matching.ts`; the elsewhere rules sit in `domain.ts` (no separate `elsewhere.ts`).

## Plan Change Log

- 2026-12-03 — Rebased on `epic-session-roster` `ee112e6` (merge `a075248`): E02 2.5/2.7, E04 4.1/4.2, test port-claim helpers. Effects on this plan: `AGENT_HUB_TEST_PORT_OFFSETS` is gone (tests claim ports via `<tmpdir>/agent-hub-test-ports/*.claim`; plain `npm test`); `roster-sink.ts` now has `publishAndObserve` calling `watchdog.observe(signal, changes)` after publish, so `afterApply` is added next to it (attention after the watchdog, each in its own try/catch); E04 reads `attention.openSummaries()` for `agentId` waits (AD-64), so hook requests must carry `agentId` there; the ingress already hashes `UserPromptSubmit.prompt` (`promptSha256`, AD-46), so `toolInputSha256` follows that pattern with canonical JSON; migrations now end at 0009 (this story still adds none); main.ts line numbers in the Code Map are approximate. Approval and D2 recorded above.
- 2026-12-03 — `baseline_revision` moved from `bd3befb` to `8961475c86c46e722ced0df2cde43d7692c47030` (the post-merge WIP commit) so the review diff holds only this story's changes.

## Review Triage Log

### 2026-12-03 — Review pass
- verdicts: 10 findings — high 0, medium 4, low 6, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` `toolDone()` applies AD-53 rule 2 to a `PostToolUse` of a call that started before the request (parallel batch; async PostToolUse lands late), releasing a hold the user could still answer — rule 2 now only for calls whose `PreToolUse` followed the request.
  - `[medium]` `[patch]` Shutdown: a `PermissionRequest` arriving after `releaseAll()` is held with no settler and Fastify `close()` waits on it — `stop()` sets a stopped flag; `holdPermission` releases afterwards.
  - `[medium]` `[patch]` TTY probe `afterAll` SIGKILLs only the `sh` wrapper; `script` and the raw-mode `claude` survive — kill the whole tree and assert none left.
  - `[low]` `[reject]` TTY probe presses Enter on start-up trust/external-import dialogs, recording trust for the git-ignored sandbox folder in the real `~/.claude.json` — limited to `sandbox/e2e/proj-tty`, needed for an interactive run with the user's real login; avoiding it needs a separate auth home (more than a direct fix).
  - `[low]` `[patch]` Candidates kept for hooks of non-admitted sessions, never pruned — hook tracking skipped when the roster has no entry.
  - `[low]` `[patch]` `matchLate()` ignores a refused `tool_use_id` update, so memory and store disagree — result checked as in `openHook`.
  - `[low]` `[patch]` `hold_refused` logged for prompts that would be released anyway — logged only when the domain would have held.
  - `[medium]` `[patch]` Criterion 9 test runs only the host session; the concurrent host + harness case is not asserted — test extended.
  - `[low]` `[patch]` SIGTERM mid-hold e2e does not assert the real shim exited 0 with no output — assertion added from the stream's hook response.
  - `[low]` `[patch]` `preToolUse()` returns before rule 2 when it matches a pending request — rule 2 now runs for the agent's other open requests.

## Design Notes

- **Held path.** For `PermissionRequest` the handler does not reply at once: it builds the signal (with `tool_input`, `permission_suggestions` and the hash kept only in a local object), calls `onPermissionRequest(signal, content, connection)` synchronously, and that returns `"hold"` or `"release"`. The domain applies the roster row (H10) first, then decides: not admitted, holder `host`, `AskUserQuestion`, or `HeldHooks.size ≥ attentionMaxHeld` → release (204 now). Held → the handler awaits a promise that `decide`/`release` settles; `close` on the raw request before settlement calls the domain's `connectionClosed(id)`.
- **Matching (AD-50).** The domain keeps per session a bounded list (last 32, ≤10 min) of `PreToolUse` {toolUseId, agentId, promptId, toolName, sha, closed}. A `PermissionRequest` matches the latest candidate with equal agent, prompt, tool and hash that is not closed and not matched; none → a pending entry waits `attentionMatchWaitMs`, matched by an arriving `PreToolUse`, else opens unmatched. The request opens (row, event) once matched or at the timeout; the connection is held throughout.
- **Elsewhere (AD-53)**, first wins, each releasing the hold: resolution hook with the matched id; a later hook of the same `agent_id` (`PreToolUse` with another id, `PostToolUse` of another id, `Stop`/`StopFailure` when main, `UserPromptSubmit`); a poll whose `startedAt` ≥ open + `hookGraceMs` with the session not `waiting`, or `waiting` with no `waitingFor` this open set explains; close + next poll (requested via `requestSoon`) not waiting. `SessionEnd`, not live, asleep → `gone`/`session_end`.
- **`answerAt`** (only when `channel none`): holder `host` → `host`; holder `plugin` or origin `plugin` → `phpstorm`; origin `background` → `background`; else `terminal`. Computed in `summary()` from the roster; not stored.
- **Decision body** (contract `x-hook-ingress-hold`): `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow","updatedInput":{…},"updatedPermissions":[…]}}}` (`updatedPermissions` only with a suggestion); deny `{"behavior":"deny","message":"…"}`.
- **One dispatch.** `afterApply(signal, changes)` on the sink calls the domain for `host`, `hook`, `poll`, `probe`, `sweep` signals; the current `hostSignal` wrapper in `main.ts` and `test/support/api.ts` shrinks to `applyAndCommit` so host frames are not handled twice.
- Criterion 7's command is `<shim> PermissionRequest 86400 <stateDir>`: the installer already appends the state dir (AD-28); the story's short form is that prefix.

## Verification

**Commands:**
- `AGENT_HUB_E2E=1 npx vitest run --no-file-parallelism e2e/src/tty-hold.e2e.test.ts` -- expected: pass (run first; failure → D2 (a) variant, approved).
- `npm run build && npm run typecheck && npm test && npm run contract:check` -- expected: all exit 0; contract schema unchanged.
- `npx biome check .` -- expected: clean.
- `AGENT_HUB_SLOW=1 npx vitest run packages/core/src/adapters/hook-ingress` -- expected: the 6-minute hold passes.
- `AGENT_HUB_E2E=1 npx vitest run --no-file-parallelism e2e/src/held-hook.e2e.test.ts e2e/src/attention.e2e.test.ts e2e/src/hooks.e2e.test.ts` -- expected: pass against real `claude` (haiku); afterwards `pgrep -f agent-hub-hook` and `pgrep -f agent-hub-host` list nothing of the test's homes.

**Manual checks (if no CLI):**
- Story 3.6 manual acceptance (not here): after `agent-hub install`, a PhpStorm prompt in agent-hub is answered in the hub and the plugin's card closes; a PhpStorm chat with the hub stopped shows no hook notice.

## Auto Run Result

Status: built (branch `epic-attention-and-approvals-s2`, `epic-session-roster` merged in; one conflict, `docs/decisions.md`, resolved as a union).

- Held `PermissionRequest` hook, matching, answered-elsewhere, doctor `install.hold` and install checks built per the plan; all 9 review fixes applied.
- Terminal probe (risk 1): in a pseudo-terminal the session's own permission dialog appears while the hub holds the hook (about 100 ms after the request opens) and answering there resolves it `answered_elsewhere`, so the D2 (a) variant is not needed.
- Config isolation: an isolated `CLAUDE_CONFIG_DIR` or `HOME` loses the login ("Not logged in", the credentials sit in the Keychain under the real config), so isolation is impossible. Instead `e2e/src/tty-hold.e2e.test.ts` no longer presses Enter on start-up dialogs: the sandbox sits under the already trusted checkout so none appears, and if one does the test fails fast with the dialog text rather than writing trust into the real `~/.claude.json`. A before/after comparison of `~/.claude.json` around the TTY test and the gated suite showed no new or changed sandbox entries, and none existed to remove.
- Merge follow-up: two `useOptionalChain` lint warnings in `domain.ts` fixed.
- Verification: build, typecheck, biome, contract:check clean; `npm test` 1449 passed, 48 skipped; `npm run e2e` 25/25 (first run failed step 5 "no refusal of /etc/hosts in the core log", passed on rerun: flake); gated `AGENT_HUB_E2E=1 vitest run e2e --no-file-parallelism` 79/79.
