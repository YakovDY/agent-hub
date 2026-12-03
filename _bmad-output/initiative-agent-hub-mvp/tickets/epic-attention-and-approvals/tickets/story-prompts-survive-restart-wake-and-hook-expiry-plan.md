---
title: 'Prompts survive restart, wake and hook expiry (E03 story 4)'
type: feature
ticket: '4'
created: '2026-12-03'
status: built
baseline_revision: 'a0bf5ac8034d7c82385b6ef9b555670f62306835'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/tickets/story-prompts-survive-restart-wake-and-hook-expiry.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml'
  - '{project-root}/spikes/e03-probe/README.md'
  - '{project-root}/spikes/fb7-probe/README.md'
warnings: [oversized]
deferred: []
---

## For the user's approval

**Approved by the user on 2026-12-03 with D1 (b):** `pluginAnswerFallback` defaults to `false`; the user turns it on for the 3.6 manual acceptance, and 3.6 flips the default after one real `answer_tool` call passes (`docs/decisions.md`, 2026-12-03 "Story 3.4 D1 and FB-13"). Implementation continues from this plan.

The ticket has `plan_checkpoint: true`. The plan stops here (status `ready-for-dev`) and no code is written until you approve it. To approve, tell the orchestrator to continue story 3.4, with your answer to D1. It then re-runs `bmad-build-auto` on this plan, which goes straight to implementation.

**What the hub does that it does not do today.**
1. **A core restart keeps open prompts.** Today every request left open is marked `gone` at boot. After this story the open requests are loaded back before the first reconcile poll, then sorted out:
   - a prompt that is still waiting stays in the attention list;
   - a prompt answered while the core was down is marked "answered elsewhere";
   - a prompt whose session ended is marked "gone".
2. **A prompt stays in the hub when the held hook expires or its connection drops.** It used to be held by the hook. Now it shows "answer in PhpStorm / in the terminal". It no longer silently loses its answer path.
3. **A hub-launched agent's prompt is answerable again after a restart.** The session host replays it under the same id.
4. **New and never yet used on a real session: PhpStorm prompts answered through Swttch's `answer_tool`.** The hub can answer a PhpStorm (Swttch) prompt whose held hook was released by calling the plugin's control-route action `answer_tool {toolUseId, approved, updatedInput | reason}` on `127.0.0.1`, with the plugin's own token. A hook is released by the 24 h expiry, by a core restart or by a lost connection. It is also released after 5 s while your installed hook block is still the old one from before 3.2. This happens only when you click Allow, Deny or Submit in the hub.

**Which sessions.** Only PhpStorm sessions in registered projects, and only when all of these hold:
- the backend's `capabilities` lists `answer_tool`;
- the backend runs Swttch 0.39.x (read from the registry entry's backend path, `…/claude-code-gui/0.39.2/backend/backend.mjs`);
- the hub knows the prompt's `tool_use_id`;
- `pluginAnswerFallback` is on.

Terminal and background sessions only show where to answer. Hub-launched sessions use their own host, as before. The hub never sends anything on its own: the reconcile only re-reads and re-sorts (INV-6).

**Risks.**
1. `answer_tool` is an undocumented third-party route. Its body comes from Swttch's source and no real session has received it yet (OQ-E03-1). The guards:
   - every condition above must hold, so any other version, or an unreadable one, fails closed and the prompt shows "answer in PhpStorm";
   - a route error other than "busy" switches that prompt to "answer in PhpStorm" for good;
   - a `404` marks it gone;
   - no other route action is added (no `release`, no `start_session`).
2. The PhpStorm card may not close after a route answer. This is untested and is checked by hand in 3.6 (OQ-E03-1, already approved).
3. While your hook block still has the old 5 s limit (3.2's D1: you re-run `agent-hub install`), every PhpStorm prompt is released after 5 s. With the fallback on, all of them would go through `answer_tool` before it was ever checked by hand. That is why D1 exists.
4. The raw tool input of an open request is now stored in a new column, `input_json` (migration `0011`), so the hub can send the exact input after a restart. It is held only while the request is open and is cleared when the request resolves, like `detail_json` (AD-18).

**Rollback.**
- Set `"pluginAnswerFallback": false` in `~/.agent-hub/config.json` and restart the core: prompts show "answer in PhpStorm" again.
- Or revert the merge. Migration 0011 only adds a nullable column, which older code ignores. Restoring the pre-migration backup (AD-32) also removes it.
- Restart re-sorting has no switch. Reverting brings back the boot sweep to `gone`.

**Decision for you.**
- **D1: `pluginAnswerFallback` default until the 3.6 manual check.**
  - (a) On, as the arch-epic designed.
  - (b) Off by default. You turn it on in `~/.agent-hub/config.json` for the 3.6 manual acceptance, where one released prompt of agent-hub's own PhpStorm session is answered through `answer_tool`. Story 3.6 then flips the default once that check passes.
  - **Recommendation: (b).** Because of risk 3, (a) would put the untested route on every PhpStorm prompt in your client projects at once. With (b), nothing changes for real sessions until you have seen the route work once. The tests cover both settings either way.

Decided technically, no answer needed: route requests offer no session-scope suggestions (an allow sends none; a `suggestionId` gets `400`); the pin accepts any `0.39.<n>`; raw input is stored in migration `0011` (next free number on the tip, after `0010-e06-devices`).

<intent-contract>

## Intent

**Problem:** Every open attention request is swept to `gone` at boot (`AttentionDomain.boot`, `sweepOpenAttention`), so a prompt still waiting after a core restart disappears from the hub. A held hook that expires or loses its connection falls to `channel: none` even for PhpStorm sessions whose plugin route could answer it. Nothing re-checks requests on wake.

**Approach:** Persist each open request's raw input and suggestions. Reload open rows at boot instead of sweeping them. Add a reconcile step `attention`, after the hosts replay `ready.pending`, that settles reloaded rows (`answered_elsewhere`/`gone` by `reconcile`, or kept) and re-classifies every non-host request's channel by AD-56 (`hook` while held, else `route` when eligible, else `none` with `answerAt`). Add the capability- and version-gated `answer_tool` path to the Swttch adapter and the approval responder. The story file's requirements 1–9 are the acceptance criteria and all must pass.

## Boundaries & Constraints

**Always:**
- The reconcile, reload and re-classification never answer, message, resume or call any route (C8, INV-6). `answer_tool` is called only from a paired device's `attention.answer`.
- Route eligibility requires all of the following, checked both at classify time and again in `SwttchRegistry.send`: roster holder `plugin`; route state `ok`; `actions` includes `answer_tool`; backend version matching `^0\.39\.\d+$`, parsed from `owner.argv1` (`/claude-code-gui\/(\d+\.\d+\.\d+)\/backend\//`); `toolUseId` known; `pluginAnswerFallback` on; no route failure recorded on this request. Anything else gives `none`.
- The route body is byte-exact, in key order: allow `{sessionId, action:"answer_tool", toolUseId, approved:true, updatedInput}` (a question's input with `answers`); deny `{sessionId, action:"answer_tool", toolUseId, approved:false, reason}` (the user's message or `DEFAULT_DENY_MESSAGE`). Header `x-ccg-token`. Token, input and reason are never logged.
- `input_json` and `detail_json` are set only while the row is `open` and are nulled in the resolving statement and by retention (AD-18). Logs carry ids, channels and codes only.
- The existing reconcile steps keep their order and the 5 s budget. The new step is appended after `subagents` and before `waits`. E02's `ready.pending` replay is unchanged.
- Tests use temp `HOME`s and claim-file ports. Real `claude` runs only gated (`AGENT_HUB_E2E=1`), with haiku, under `sandbox/e2e/`, never pressing Enter on start-up dialogs. Every session and shim is gone afterwards. No call is made to the user's real Swttch backends.

**Never:**
- No `release`, `start_session`, `activity`, `await_turn_end` or other route action. No change to the hook shim or `events.json`.
- No change to `e2e/src/harness.ts` beyond what a new test needs from its existing API, and none to `held-hook.e2e.test.ts`.
- No notifications or badge (3.5). No `answer.*` metrics, weekly `attention` read, doctor `answer_tool` check, `run-e03.ts` or flipping the D1 default (3.6). No new dependency. No contract schema change (`route`, `AnswerAt` already exist).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Restart, still waiting | reloaded non-host row; reconcile poll ok, session `waiting` with a matching `waitingFor` | stays `open`; channel `route` if eligible, else `none` + `answerAt`; `attention.updated` when the channel changed | — |
| Restart, answered while down | reloaded row; poll ok, session live and not waiting (or waiting for the other kind) | `answered_elsewhere`, `resolvedBy: reconcile`, `detail_json`/`input_json` NULL | — |
| Restart, session gone | reloaded row; session not live, asleep or ended | `gone`, `resolvedBy: reconcile` | — |
| Restart, poll failed | reloaded row; reconcile poll `failed`/`skipped` | kept `open`, re-classified; later AD-53 rules apply (`closedMono` = boot) | — |
| Host replay | reloaded host row; host `ready.pending` has its `requestId` | same `att_` id, `channel host`; Allow sends `permission.answer` with the persisted input | not in `pending` → `gone` (unchanged E02 rule) |
| Hook expiry / connection lost | `connectionClosed` while open | `hook → route` or `none` per eligibility; stays `open` | — |
| Wake | held hook, wake reconcile | channel stays `hook`, answerable | — |
| Registry change | route appears or disappears for a released plugin request | channel `none ↔ route`, `attention.updated` | — |
| Route answer | allow/deny/question on `channel route` | fake route gets the exact body → `answered_in_hub` | `suggestionId` → `400 bad_request` |
| Route 404 | `not_holding` | registry rescan, then `gone`; command → `409 already_resolved` | — |
| Route 409 | `busy` | `502 channel_failed`; request `open`, still `route` | — |
| Route other | 5xx, refused, timeout, `missing`/`failing` | `502 channel_failed`; request `open`, `channel none`, `answerAt phpstorm`, sticky | — |
| Not eligible | no capability, version not 0.39.x or unreadable, fallback off, no `toolUseId` | `channel none`, `answerAt phpstorm` | answer → `422 not_answerable` |

</intent-contract>

## Code Map

- `packages/core/src/domain/attention/domain.ts`:
  - `boot()` (~231) sweeps; replace it with a reload.
  - `Live` (~77) gains `reloaded: boolean` and `routeFailed: boolean`.
  - `connectionClosed` (~602) and `setChannel` (~622, typed `"none"` only) must widen.
  - `liveness` (~769) and `pollSignal` (~786) must skip `reloaded` rows.
  - `signal` (~519) ignores `registry` today.
  - `claimAndSend` (~409) maps the outcome; `answer` (~365) handles the suggestion rule.
  - `hostSignal` `ready` (~341) already resolves host rows missing from `pending` and dedupes by `hostRequestId` in `open` (~1004). Keep it.
- `packages/core/src/store/attention.ts`:
  - `insertAttention` and `reopenAttention` write `input_json`; `resolveAttention` nulls it.
  - Remove `sweepOpenAttention` (~237). Add `listOpenAttention(db)` returning row, detail and input.
- `packages/core/migrations/0011-e03-attention-input.sql` (new): `ALTER TABLE attention_requests ADD COLUMN input_json TEXT;`. `src/store/migrate.test.ts:72` pins `user_version` 10, so it becomes 11. `src/store/retention.ts:152` nulls `detail_json` of non-open rows; null `input_json` there too.
- `packages/core/src/adapters/swttch/control.ts`: `ControlRequest` and `controlBody` gain `answer_tool`. `registry.ts`: `Backend` (~130) gains `version`, parsed from the entry's `owner.argv1` (memory only, version string only); `routes()` (~488) carries it; `send` (~438) refuses `answer_tool` with `missing` unless the version is pinned. `entry.ts` keeps `argv1` optional.
- `packages/core/src/domain/signals.ts:117` `RegistryRoute` gains `version: string | null`. `domain/roster.ts:443` `pluginRoute` and `actuators/message-router.ts:42` `PluginRoute` gain optional `version`.
- `packages/core/src/actuators/approval-responder.ts`: `RoutedRequest` gains `toolUseId` and `pid`; options gain `plugin: PluginChannel` (from `message-sender.ts:23`). For the 404 rescan pattern, see `MessageSender.viaPlugin` (~107).
- `packages/core/src/reconcile.ts`: add the optional `reconcileAttention(trigger, poll)` step after `subagents`. `reconcile.test.ts` pins the step order.
- `packages/core/src/main.ts`:
  - attention construction (~428): the responder needs a late-bound `plugin` (the registry is created at ~513), plus `routeOf: (id) => roster.pluginRoute(id)` and `pluginAnswerFallback`;
  - `attention.boot()` (~449);
  - Reconciler (~549).
  - `packages/core/test/support/api.ts` (~303) needs the same wiring.
- `packages/core/src/config.ts` (~76): add `pluginAnswerFallback` (default `false`, D1 (b) approved).
- Test models:
  - `test/api/plugin.test.ts` (fake registry fs and route server on `:0`);
  - `test/question-host-e2e.test.ts` and `test/launch-e2e.test.ts` (dev core, session host, fake CLI);
  - `test/support/core-process.ts` (`holdPorts`, restart on the same offset);
  - `e2e/src/held-hook.e2e.test.ts` and `recovery.e2e.test.ts` (`core.kill()`, `startDevCore(…, {reuse})`, `adminRequest` clock-jump);
  - `e2e/src/support/hook-settings.ts` (add `holdSec`);
  - `e2e/src/support/processes.ts`.
- `packages/web/src/components/AttentionCard.tsx` (~259): suggestions list. Hide it when `summary.channel === "route"`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/migrations/0011-e03-attention-input.sql`, `src/store/attention.ts`, `src/store/retention.ts` (+ `migrate.test.ts`, `retention.test.ts`):
  - `input_json` holds `{input, suggestions}` (raw) and is written on insert and reopen;
  - it is nulled with `detail_json` on resolve and by retention;
  - `listOpenAttention`; drop `sweepOpenAttention`.
- [x] `src/config.ts` (+ test): `pluginAnswerFallback` boolean, default from the approved D1 (recommended `false`).
- [x] `src/adapters/swttch/{control,registry}.ts`, `domain/signals.ts`, `domain/roster.ts`, `actuators/message-router.ts` (+ `control.test.ts`, `registry.test.ts`):
  - the `answer_tool` body, byte-exact for allow, deny and question;
  - version parse (0.39.1/0.39.2 paths pass; 0.40.0, `<argv1>` or missing → null);
  - `send` refuses `answer_tool` without the pin;
  - routes carry `version`.
- [x] `src/actuators/approval-responder.ts` (+ test): `channel route` → `plugin.send({sessionId, pid}, answer_tool…)`. Outcomes:
  - `ok`;
  - `not_holding` → `rescan()`, then `{kind:"gone", code:"not_holding"}`;
  - `busy` → `failed why busy`;
  - anything else → `failed why route_failed`;
  - a missing `toolUseId` → `failed no_channel`.
- [x] `src/domain/attention/domain.ts` (+ new `domain-restart.test.ts`, per Design Notes):
  - reload, `reconcile(trigger, poll)`, `classify`, registry re-classification, `connectionClosed` → `classify`;
  - route outcomes (busy keeps `route`; other failures → sticky `routeFailed`, `channel none`, `attention.updated`; `gone`);
  - `suggestionId` on `route` → 400;
  - unit tests for every matrix row and per holder (`host`, `plugin` eligible and each ineligible reason, `none` terminal and background).
- [x] `src/reconcile.ts` (+ test), `src/main.ts`, `test/support/api.ts`: append the step; wire `plugin`, `routeOf`, `pluginAnswerFallback`; `boot()` stays before `reconciler.run("start")`.
- [x] `test/api/attention-route.test.ts` (new): criterion 5 through the API.
  - The setup is a fake registry entry with `argv1 …/claude-code-gui/0.39.2/backend/backend.mjs`, a fake route listing `answer_tool`, and a matched hook request whose connection the fake shim closes.
  - Allow → exact body and token → `answered_in_hub`.
  - Each refusal reason (no capability, fallback off, version `0.40.0`) → `channel none`, `answerAt phpstorm`.
  - Route 404 / 409 / 500 → per the matrix.
  - Assert no route request carries anything but `capabilities` and `answer_tool`.
- [x] `test/attention-restart-host-e2e.test.ts` (new): criterion 3 and the host half of 8, with a spawned dev core, a session host and the fake CLI (`[[perm]]`).
  - Kill the core with `kill -9` and restart it on the same home and ports (`holdPorts`).
  - The same `att_` id is `open`, `channel host`.
  - Allow → the fake CLI's recorded `updatedInput` equals the original input, and the tool runs.
  - The fake CLI got no answer or message before the Allow.
- [x] `e2e/src/support/hook-settings.ts` (+ test): `holdSec?: number` overrides `PermissionRequest` `timeout` and `maxTimeSec`.
- [x] `e2e/src/restart-attention.e2e.test.ts` (new, gated real CLI, `sandbox/e2e/restart-a`): criteria 1, 2, 4, 7, 8 per Design Notes. Record timings in Implementation Notes. No leftover shims (counted before cleanup).
- [x] `packages/web/src/components/AttentionCard.tsx` (+ test): no suggestions on `channel route`.
- [x] `docs/decisions.md`: build-time calls:
  - `input_json` (migration 0011);
  - reload and the reconcile step (`resolvedBy reconcile` only when the poll succeeded);
  - pin by the `argv1` path;
  - sticky route failure;
  - no suggestions on the route;
  - the D1 answer.

**Acceptance Criteria:**
- Given the story file's requirements 1–9, when the Verification commands run, then each is proven at the layer requirement 9 names:
  - unit tests for re-classification and route mapping;
  - the gated harness for 1, 2, 4 and 8, plus 7;
  - the host test for 3;
  - the API test for 5;
  - unit and store tests for 6.
- Given the core restarted with an open request, when `hub.db`, the logs and the event stream are read after it resolves, then neither `detail_json` nor `input_json` is set and no tool input, reason or token appears in logs or events.
- Given any restart or wake test, when the harness, fake CLI and fake route records are read, then the only answers they received came from an `attention.answer` the test sent.

## Implementation Notes

- Built to the plan; D1 (b) applied (`pluginAnswerFallback` default `false`). `RegistryRoute.version` is the version named by the entry's `owner.argv1` path (the `capabilities` reply's own `version` field is separate and unused for the pin).
- Gated harness timings (`sandbox/e2e/restart-attention-timings.json`, haiku, Claude Code 2.1.335): re-classified 11 ms after `/api/meta`; harness answer resolved `answered_elsewhere` 478 ms after it; a 20 s hold expired at 19996 ms and turned `channel none`; 0 leftover shims. Wake (criterion 7) kept `channel hook`, hub Allow ran the tool.
- Reload: `listOpenAttention` + `reconcile(trigger, poll)` on `AttentionDomain`; a stored `hook` channel is shown as such until the step re-classifies it (so `attention.updated` is emitted in the new core's replay ring).

## Plan Change Log

## Review Triage Log

### 2026-12-03 — Review pass
- verdicts: 7 findings — high 0, medium 3, low 4, false 0, maybe-false 0
- all 7 findings fixed in commit `b0d52f5`; full verification re-run on the fixed code (see Auto Run Result).
- findings:
  - `[low]` `[patch]` Domain value-imports `answerToolVersionOk` from the Swttch adapter (arch spine dependency rule) — move the pin to a pure domain module; patched by the implementer (fixed in commit `b0d52f5`; full verification passed).
  - `[medium]` `[patch]` `restart-attention.e2e` counts leftover shims but never asserts them; criteria 1+2 never wait for held shims to drain — assert 0 before cleanup, wait in 1+2; patched by the implementer (fixed in commit `b0d52f5`; full verification passed).
  - `[low]` `[patch]` Route eligibility unit matrix misses "no `toolUseId`" — add the case; patched by the implementer (fixed in commit `b0d52f5`; full verification passed).
  - `[medium]` `[patch]` Route 404 (`not_holding`) resolves with `resolvedBy: session_end` while the session lives — use `elsewhere` for that code; patched by the implementer (fixed in commit `b0d52f5`; full verification passed).
  - `[low]` `[patch]` Stale comments still cite the removed boot sweep — reword; patched by the implementer (fixed in commit `b0d52f5`; full verification passed).
  - `[low]` `[patch]` decisions.md says the `capabilities` reply has no version, but the adapter parses an optional one — reword; patched by the implementer (fixed in commit `b0d52f5`; full verification passed).
  - `[medium]` `[patch]` Released requests are re-classified only on registry signals though `holder` changes on poll/hook signals, and send does not re-check holder — re-classify after every signal and re-check eligibility before a route send; patched by the implementer (fixed in commit `b0d52f5`; full verification passed).

## Design Notes

- **Reload.** `boot()` reads `listOpenAttention`. Each row becomes a `Live` with:
  - `detail` from `detail_json`, `input` and `offered = sessionSuggestions(raw)` from `input_json` (the same `sug_<i>` ids);
  - `source`: `host` when `hostRequestId`, `hook` when `inputSha256`/`promptId`, else `poll`;
  - `holdId: null`, `openedMono: -Infinity`, `closedMono` = the boot mono, `reloaded: true`.

  It emits nothing. A row with no stored input (written before 0011) reloads with `input: {}` and can never take an allow through `route` (`classify` needs input). Its host row still works, because `ready.pending` re-sends the input: refresh `live.input` from the frame when `open` dedupes.
- **Reconcile step** `attention.reconcile(trigger, poll)`, synchronous, sends nothing:
  1. For each `reloaded` non-host row: if the session is not live, asleep or ended → `gone`/`reconcile`. Else if `poll === "ok"` and the roster record is not `waiting`, or its `waitingFor` does not match (`explains`) → `answered_elsewhere`/`reconcile`. Then clear `reloaded`.
  2. For each reloaded host row whose session is not live → `gone`/`reconcile`. Live host rows are left to E02's `ready` rule.
  3. For every remaining non-host row, `classify` and publish `attention.updated` on change.
- **`classify(live)`:** `holdId !== null` → `hook`. Else `eligibleRoute(live)` → `route`. Else `none`. `answerAt` stays computed in `summary()`. Also run it on `connectionClosed` and on every `registry` signal (released rows only).
- **Route failure:** in `claimAndSend`, a `route` outcome other than `ok`/`busy`/`gone` sets `routeFailed = true` and `setChannel(live, "none")` before returning 502.
- **E2E flow** (one harness session per criterion, `HarnessSession` with `onPermission` → null):
  - (1) Kill the core with `kill -9` mid-hold. The stream shows `hook_response outcome: success` and no notice.
  - (2) Restart with `reuse`. Within 5 s of `upAt` the snapshot has the same id `open`, `channel none`, `answerAt terminal`, and the WS resume from seq 0 holds `attention.updated` for it. The harness allows, then → `answered_elsewhere` ≤5 s.
  - (4) A new core and session with `hookSettings(home, {holdSec: 20})`. At ~20 s → `channel none`, still `open`. The harness answer resolves it.
  - (7) Held hook, then `adminRequest` clock-jump 60000. After `resync {reconcile}` the channel is still `hook`, and a hub allow runs the tool.
  - (8) The harness records no `control_cancel_request` or user message other than those the hub answers caused.
- **No consolidation:** the 404 → rescan handling repeats `MessageSender.viaPlugin`'s pattern in the responder. Keep it repeated: the outcome types differ, and it is three lines.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check` -- expected: exit 0, contract schema unchanged.
- `npm test` -- expected: pass (known load flake `agents-poller/poller.test.ts`: rerun it alone).
- `npx vitest run packages/core/src/domain/attention packages/core/src/adapters/swttch packages/core/src/actuators packages/core/test/api/attention-route.test.ts packages/core/test/attention-restart-host-e2e.test.ts packages/core/src/reconcile.test.ts` -- expected: pass.
- `npm run e2e` -- expected: pass.
- `AGENT_HUB_E2E=1 npx vitest run --no-file-parallelism e2e/src/restart-attention.e2e.test.ts e2e/src/held-hook.e2e.test.ts e2e/src/question.e2e.test.ts e2e/src/recovery.e2e.test.ts` -- expected: pass (known flakes: 3 tests in `held-hook.e2e.test.ts`, rerun alone). Afterwards no `agent-hub-hook` or `agent-hub-host` process of the test homes.

**Manual checks (if no CLI):**
- Story 3.6 manual acceptance, not here: with `pluginAnswerFallback` on, one released prompt of agent-hub's own PhpStorm session is answered through `answer_tool` after `launchctl kickstart -k`, and the plugin's card closes.

## Auto Run Result

Status: built

- Branch `epic-attention-and-approvals-s4`, review fixes in `b0d52f5`; stray tracked `e2e/src/held-hook.e2e.test.ts-E` removed.
- `npm ci`, `npm run build` (csp:scan clean), `npm run typecheck`, `npx biome check .` (451 files, no fixes), `npm run contract:check` (schema unchanged): all pass.
- `npm test`: 150 files passed, 19 skipped (169); 1603 tests passed, 54 skipped (1657). No flakes.
- `npm run e2e`: 25 passed, 0 failed, 0 not run (124 s).
- `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism`: 32 files passed, 88 tests passed (711 s). No flakes.
- Open: the real Swttch `answer_tool` check (`pluginAnswerFallback` on, after `launchctl kickstart -k`) is manual acceptance for story 3.6, not ticked here.
