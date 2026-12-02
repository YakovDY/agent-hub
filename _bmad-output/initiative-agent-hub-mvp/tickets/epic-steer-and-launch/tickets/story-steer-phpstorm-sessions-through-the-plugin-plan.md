---
title: 'Steer PhpStorm sessions through the plugin (E02 story 5)'
type: feature
ticket: '5'
created: '2026-12-02'
status: built
baseline_revision: 'ece2ef05b359894817e8b5daafff4f60042b49e8'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/tickets/story-steer-phpstorm-sessions-through-the-plugin.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** A session the PhpStorm plugin (Swttch) holds shows `steer.reason: plugin_route_missing` and cannot be messaged or interrupted from the hub, although the plugin's control route offers `send_message` and `interrupt` (spike d). Sessions with no channel must keep saying why.

**Approach:** The Swttch adapter, the only caller of `/internal/session-control`, gains a send path for `send_message` and `interrupt` (only when that backend's `capabilities` lists the action) and reports each admitted entry's route state; the roster feeds that state to the router, which publishes `steer` for plugin sessions and routes `sessions.sendMessage`/`sessions.interrupt` with `delivery: plugin` and the story's error mapping. The conversation panel shows no composer when nothing can be sent.

## Boundaries & Constraints

**Always:**
- Only `packages/core/src/adapters/swttch/*` calls the control route; every send re-checks that the backend's last `capabilities` lists the action (C6, AD-8).
- The body's `text` is exactly the user's text (C5, AD-20): `{sessionId, action: "send_message", text, messageUuid}` / `{sessionId, action: "interrupt"}`, header `x-ccg-token`, `POST http://127.0.0.1:<port>/internal/session-control`, `redirect: "error"`, 5 s timeout.
- The control token never reaches a signal, log line, event, store row or response; message text is never logged (AD-18).
- Accepted means the route took the message (HTTP 2xx): state keeps following hooks and the poll; the hub never calls `activity` or `await_turn_end` (AD-40, spike d).
- Ports in tests: ephemeral (`127.0.0.1:0`) or offsets 2200–2299; temp dirs under /tmp; never the real registry dir, `~/.agent-hub`, `~/.claude/settings.json` or ports 47800/47801.

**Never:**
- Inbox socket, keystroke injection, `claude --resume` or a session host on a plugin-held session (C3, C6).
- `answer_tool`, `release`, `start_session` (E03 decides `answer_tool`).
- Changing the registry's discovery and health rules (story 1.8): which entries are admitted, the AD-4 drop, `health.swttch` precedence.
- `hub_messages`, `answer.*` metrics or origin matching of plugin messages: story 2.7.
- A live call to a real Swttch route from tests (story 2.7 manual acceptance).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Message | plugin-held live session, `capabilities` lists `send_message` | route gets the body above; 200 `{delivery:"plugin", messageId:"msg_…"}`; `steer.message` true | — |
| Interrupt | same, state `working`/`waiting`, lists `interrupt` | route gets `{sessionId, action:"interrupt"}`; 200 `{delivery:"plugin", messageId:null}` | idle → 409 `session_not_working`, route not called |
| Busy | route answers 409 | 409 `channel_busy` | — |
| Not holding | route answers 404 | `registry.rescan()` awaited; session no longer plugin-held → 409 `session_not_live`; still listed → 502 `channel_failed` | — |
| Route down | connection refused / timeout | adapter re-runs `capabilities` for that backend at once (awaited); 502 `channel_failed` `details.reason: plugin_route_failing`; `session.updated` with `steer.reason: plugin_route_failing`, `health.swttch: failing` | other non-2xx → 502 `channel_failed`, no recheck |
| No `send_message` | `capabilities` lacks it (or capabilities pending, or entry without `control`) | `steer.message` false, `reason: plugin_route_missing`; command 422 `unsupported` `details.reason` | route never called |
| Capabilities failed | backend `failed` | `steer` all false, `reason: plugin_route_failing`; 422 `unsupported` | route never called |
| Activity lags | send accepted, route `activity` says idle | no failure, no state change from the send; a later `UserPromptSubmit` hook sets `working`; the conversation shows the user text once the transcript has it | — |
| No channel | live holder none origin cli / origin background | `steer.reason` `terminal_session` / `background_session`; 422 `unsupported` with that reason; panel shows the reason, no textarea | — |

</intent-contract>

## Code Map

- `packages/core/src/adapters/swttch/capabilities.ts` -- `callCapabilities` (fetch shape, timeout, error→reason) is the model for the new control call; keep its file to `capabilities` only.
- `packages/core/src/adapters/swttch/registry.ts` -- `Backend` map keyed by `backendKey(ownerPid, port, tokenHash)`; `scan()` builds `admitted` and `lastEntries` (L291-298, drops `control`); `callBackend` L317-345 emits only when health changes; `health()`, `signalOf`, `emit`. Must keep: admission, AD-4 drop, health precedence, `rescan()` queueing.
- `packages/core/src/adapters/swttch/entry.ts` -- `RegistryEntryFile` (`control {port, token}` nullish).
- `packages/core/src/domain/signals.ts:84-107` -- `RegistryEntry {pid, sessionId, ownerPid}`, `RegistrySignal`.
- `packages/core/src/actuators/message-router.ts` -- `steerOf(record, view, registryListed)` L52-74 (plugin row → `plugin_route_missing`), `route()` L104-132, `Route` only has `channel: "host"`; header comment names story 2.5.
- `packages/core/src/domain/roster.ts` -- `wire()` L358-372 calls `steerOf`; `registryListed` L375; `applyRegistry` L670-698 (touches on listing flips, then `followRegistry`); `registryHolds` L704-710 (pid match when `record.pid` known, else sessionId); `holderOf` L849; `touch`/`finish` L1597-1640 emit `session.updated` on any wire diff.
- `packages/core/src/api/steer-commands.ts` -- `hostFor()` and the `sessionsSendMessage`/`sessionsInterrupt` handlers (host only); `SteerContext {launcher, links}`; `rejected`/`accepted` from `api/commands.ts`.
- `packages/core/src/main.ts:427-440` -- `SwttchRegistry` built after `launcher`/`links`; `buildApi` gets `steer` later in the same function. `test/support/api.ts` builds `steer: {launcher, links}` (L281) and no registry.
- Fixtures: `packages/core/fixtures/swttch-0.39.1/{registry-entry.json,capabilities.json}` (recorded, token `<token>`); spike d's recorded replies in `spikes/e02-probe/out/plugin-route-send.jsonl` (`send_message` → `{"ok":true}`, `activity` → `{"ok":true,"activity":"idle","turnStartedAt":null,"inputMode":"auto"}`).
- Tests to model: `adapters/swttch/registry.test.ts` (`setup()` fake fs/fetch/clock, `entryText()`, token-leak test L491), `actuators/message-router.test.ts`, `domain/roster-registry.test.ts`, `test/api/steer.test.ts` (router-table rejections L368), `test/swttch-e2e.test.ts` (spawned core, `startControlServer()` L82, leak scan of every file under home).
- Web: `packages/web/src/pages/ConversationPage.tsx` `STEER_REASON_TEXT` L235, `STEER_CODE_TEXT` L250, `composerMode` L300, `SteerControls` L332-428; `pages/LaunchPage.test.tsx` L145-166 currently expects a disabled textarea when everything is disabled (changes with criterion 5).

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/src/adapters/swttch/control.ts` (new) -- `controlBody(sessionId, request)` and `callControl(fetch, target, request, timeoutMs=5000)` → `{ok:true} | {ok:false, kind:"busy"(409)|"not_holding"(404)|"status"|"refused"|"timeout"}`; body bytes per Always; never throws -- the one send path.
- [x] `packages/core/src/domain/signals.ts`, `adapters/swttch/registry.ts` -- add optional `RegistrySignal.routes?: RegistryRoute[]` (`{pid, sessionId, state: "ok"|"pending"|"failing"|"missing", actions: string[]}`, actions only when `ok`; absent = every entry `missing`), keeping `entries` unchanged; remember each admitted entry's backend key in memory; emit a signal when health or any route's state/actions change after a `capabilities` result; add `send(target: {sessionId, pid: number|null}, request)` that finds the admitted entry (by pid when known, else sessionId), checks the backend is `ok` and lists the action (else `{ok:false, kind:"missing"|"failing"}` with no call), calls `callControl` with the entry's `sessionId`, and on `refused`/`timeout` re-runs `capabilities` for that backend awaited before returning; logs `swttch_control` with action, outcome and HTTP status only. Update the header comment -- adapter side (C6).
- [x] `packages/core/src/actuators/message-router.ts` -- `steerOf`/`route` take an optional plugin route `{state, actions}`; plugin rows per the matrix (`interrupt` true only when listed and state `working`/`waiting`); `Route` gains `channel: "plugin"` -- AD-40 router.
- [x] `packages/core/src/domain/roster.ts` -- keep the last signal's routes; `pluginRoute(sessionId)` by the `registryHolds` pid/sessionId rule; `wire()` passes it; `applyRegistry` touches every plugin-held entry before updating so a steer change emits `session.updated` -- steer follows route state.
- [x] `packages/core/src/api/steer-commands.ts`, `api/server.ts`, `main.ts`, `test/support/api.ts` -- `SteerContext.plugin: {send, rescan}` (main: the registry; test API: an optional `swttch {fs, isAlive?}` option builds a real `SwttchRegistry` with `onSignal` → `apply`, else a stub that is never reached); sendMessage/interrupt branch on `route().channel`; plugin path generates `messageId = msg_<ULID>` and `messageUuid = randomUUID()`, maps outcomes per the matrix; nothing logs the text -- endpoint.
- [x] `packages/core/fixtures/swttch-0.39.1/{send-message.json,activity.json}` (new) -- the replies recorded in spike d (copied, no token) -- fixtures for criterion 7.
- [x] `packages/core/src/adapters/swttch/registry.test.ts`, `control.test.ts` (new), `actuators/message-router.test.ts`, `domain/roster-registry.test.ts` -- exact bodies and header, only listed actions sent, refused send rechecks capabilities, routes in signals, `send` with a missing/failed backend makes no call, plugin steer rows, `session.updated` on route change, token absent from signals/logs -- unit coverage.
- [x] `packages/core/test/api/plugin.test.ts` (new) -- createTestApi with the fixture entry (workingDir = a registered temp root, port = a fake control server on `127.0.0.1:0` serving the fixture replies, token = a random marker), a live poll row with the entry's pid: every matrix row (message, interrupt working/idle, 409, 404 with entry kept and removed, closed port, capabilities without `send_message`, activity idle then hook `working` and a `FakeConversationSdk` user message shown by the conversation route, terminal and background rows); asserts the fake route saw only `capabilities`/`send_message`/`interrupt`, `text` byte-equal to the input (multi-byte), and the marker token in no log line, bus event or response -- criteria 1–6.
- [x] `packages/core/test/swttch-e2e.test.ts` -- one spawned-core case: `sessions.sendMessage` to the plugin session reaches the fake route with `delivery: plugin`; the existing leak scan covers the token -- criterion 1 end to end.
- [x] `packages/web/src/pages/ConversationPage.tsx` (+ `LaunchPage.test.tsx`, `ConversationPage.test.tsx`) -- in `SteerControls`, mode `none` renders no textarea and no Send, Interrupt/Stop only when one of them is enabled, and always the reason; reason texts: `plugin_route_missing` "The IDE plugin does not offer messaging for this session", `plugin_route_failing` "The IDE plugin's control route does not answer"; `channel_failed` "The session's channel did not answer"; tests for terminal and background (reason, no `<textarea`) and a plugin session with `steer.message` (composer) -- criterion 5 web.
- [x] `docs/decisions.md` -- "Steer PhpStorm sessions through the plugin: build-time calls (E02 story 5)" (route state in signals, pending = missing, recheck on transport failure, 404 rescan rule, entry `sessionId` in the body, `messageUuid` per message, interrupt gated by state, 5 s timeout, no composer when nothing can be sent); amend the E01 story 8 line "No other action … is called in E01" with a pointer -- record decisions.

**Acceptance Criteria:**
- Given a plugin-held session whose fake route lists `send_message`, when the web panel opens it, then the composer is enabled and sending posts `sessions.sendMessage` answered with `delivery: plugin`.
- Given any run of the new tests, when every log line, bus event and response body is searched, then the control token appears in none of them.
- Given `npm test`, when it runs, then no test opens a connection to a port other than its own fake route, the core's ephemeral API port or offsets 2200–2299.

## Implementation Notes

- Resumed from a partial run: adapter (`control.ts`, `registry.ts` `send` and `routes`), router, roster, steer commands, test API `swttch` option and unit tests were already in place and green; this run added `test/api/plugin.test.ts`, the e2e send case, the web composer change, and `docs/decisions.md`.
- `plugin.test.ts` polls the session first and admits the entry after, then waits until the route state leaves `pending` (`rescan` does not await `capabilities`).
- Web: mode `none` renders no textarea/Send; Interrupt/Stop appear only when enabled (or when the composer is writable, to keep the row stable). `continue.test.tsx` and `LaunchPage.test.tsx` expectations of a disabled textarea changed accordingly.
- The e2e send case was added to the existing spawned-core test (shared setup) rather than a second spawn.

## Plan Change Log

## Review Triage Log

### 2026-12-02 — Review pass
- verdicts: 3 findings — high 0, medium 0, low 3, false 0, maybe-false 0
- findings:
  - `[low]` `[patch]` A timed-out send whose `capabilities` re-run succeeds still answers `details.reason: plugin_route_failing` while `steer`/`health` stay `ok`, contradicting the decisions entry — the code follows the intent matrix (refused/timeout → `plugin_route_failing`), so the decisions wording was corrected to say health/steer show the failure only when the re-run fails.
  - `[low]` `[patch]` `docs/decisions.md` says Interrupt/Stop render only when enabled, but they also render disabled while the composer is writable — decision bullet amended to match the built behaviour (plan constrains only mode `none`, where the code complies).
  - `[low]` `[patch]` `swttch-e2e.test.ts` header claims the fake route "takes a `send_message`" though it answers every action with the capabilities reply; line too long — header comment rewritten (any 2xx accepted, recorded replies covered by `plugin.test.ts`) and reflowed.

## Design Notes

- **Route state, not health.** `steer` uses the session's own backend: `ok` + listed → enabled; `failing` (last `capabilities` failed) → `plugin_route_failing`; `pending`/`missing`/no route → `plugin_route_missing`. `health.swttch` keeps its E01 meaning; a refused send changes it only through the re-run `capabilities` call (existing rule).
- **Lookup rule** matches `registryHolds`: pid when the record has one, else sessionId, so holder and route never disagree. The body carries the entry's own `sessionId` (what Swttch keyed it by).
- **No new repetition.** One `send` in the adapter serves both actions; the API handlers share one plugin branch.
- Example plugin steer:
  ```ts
  if (record.holder === "plugin") {
    if (plugin?.state === "failing") return { ...NOTHING, reason: "plugin_route_failing" };
    const listed = (a: string) => plugin?.state === "ok" && plugin.actions.includes(a);
    const message = listed("send_message");
    return { message, interrupt: listed("interrupt") && WORKING.has(record.state),
             continue: false, stop: false, reason: message ? null : "plugin_route_missing" };
  }
  ```

## Verification

**Commands:**
- `npm run build && npm run typecheck && AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean.
- `npx biome check .` -- expected: clean.
- `AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npx vitest run packages/core/test/api/plugin.test.ts packages/core/test/swttch-e2e.test.ts packages/core/src/adapters/swttch packages/core/src/actuators/message-router.test.ts packages/web/src/pages` -- expected: pass.

## Auto Run Result

Status: built

- **Summary:** Plugin-held (PhpStorm/Swttch) sessions can be messaged and interrupted from the hub through the plugin's `/internal/session-control` route. The Swttch adapter owns the only send path (re-checks `capabilities`, rechecks the backend on refused/timeout), the registry signal carries per-entry route state, the router publishes plugin `steer` rows and routes with `delivery: plugin`, and the conversation panel shows no composer when nothing can be sent.
- **Files changed:** `adapters/swttch/control.ts` (new send call), `adapters/swttch/registry.ts` (routes in signal, `send`), `domain/signals.ts` (`RegistryRoute`), `actuators/message-router.ts` (plugin steer/route), `domain/roster.ts` (`pluginRoute`, touch on route change), `api/steer-commands.ts` + `api/server.ts` + `main.ts` (plugin branch and error mapping), `test/support/api.ts` (`swttch` option), fixtures `send-message.json`/`activity.json`, unit tests, new `test/api/plugin.test.ts`, `test/swttch-e2e.test.ts` send case, web `ConversationPage.tsx` + tests, `docs/decisions.md`.
- **Review:** one quick pass (Opus): 3 low findings, all patched (doc/comment accuracy); 0 deferred; 0 rejected.
- **Follow-up review recommended:** false (patched: high 0, medium 0, low 3).
- **Verification:** `npm run build`, `npm run typecheck`, `npx biome check .` clean; `AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npm test` — 119 files passed / 12 skipped, 1163 tests passed / 25 skipped; `npm run contract:check` clean, schema unchanged; gated real-`claude` e2e (`AGENT_HUB_E2E=1 … vitest run e2e --no-file-parallelism`) — 22 files, 54 tests passed. Matrix audit: every row covered by `test/api/plugin.test.ts` (9 cases) plus adapter/router/roster unit tests.
- **Residual risks:** no live call to a real Swttch route (story 2.7 manual acceptance); `registry.rescan()` does not await the `capabilities` call, so a freshly admitted entry is `plugin_route_missing` until it answers.
