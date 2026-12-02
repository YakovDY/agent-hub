---
title: 'Launch an agent and talk to it from the hub (E02 story 2)'
type: feature
ticket: '2'
created: '2026-12-01'
status: built
baseline_revision: 'b5a9edf3c26915d353d8460a878ba4287f3a1cd3'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/tickets/story-launch-an-agent-and-talk-to-it-from-the-hub.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md'
  - '{project-root}/spikes/e02-probe/README.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The hub can follow any session's conversation but cannot start an agent or talk to one: no session host, no command reaches a CLI, and `Session` carries no statement of what the hub may do with it.

**Approach:** Add the detached `session-host` package (one Agent SDK streaming `query()` per session behind a 0600 Unix socket speaking the AD-44 NDJSON protocol), the core's `host-link` adapter and `launcher`, a `message-router` that publishes `steer` on every session and routes `sessions.launch|sendMessage|interrupt|stop`, reducer rows HL1–HL4 and P1′, the `hosts` table, and the launch form plus composer and buttons in the conversation panel. The story file's requirements 1–12 are the acceptance criteria and all must pass.

## Boundaries & Constraints

**Always:**
- The host imports only `@agent-hub/contract`, the Agent SDK, zod and `node:*` (C1, AD-37); host frames are zod schemas in `packages/contract/src/host/v1.ts`, used by both sides.
- Host spawn: `spawn(process.execPath, [...execArgv, entry], {cwd: projectRoot, detached: true, stdio: ['pipe','ignore','ignore'], env: cleanEnv})`, spec as one JSON line on stdin then EOF, `unref()`. Clean env = core env minus every `CLAUDE_CODE_*`, `CLAUDECODE`, `CLAUDE_AGENT_SDK_*`, `CLAUDE_PROJECT_DIR`, `AGENT_HUB_*`, with `PWD` = projectRoot; the host strips `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_MESSAGING_*`, `CLAUDECODE`, `AGENT_HUB_*` again from the SDK's spawn env (`spawnClaudeCodeProcess`, which also captures `claudePid`). No secret in argv or env; the token is read from `tokenPath`.
- `query()` with `sessionId` (launcher-chosen UUIDv4), `cwd`, `settingSources: ['user','project','local']`, `systemPrompt: {type:'preset', preset:'claude_code'}`, `pathToClaudeCodeExecutable: claudeBin`, `canUseTool`, optional `permissionMode`/`model`/`title`; `devMcpServers` → `mcpServers` only when the spec says the core ran with `AGENT_HUB_DEV=1`.
- Messages carry only the user's text (C5, AD-20). `permission.request` input lives in host and core memory only; logs (core and `logs/host-<sessionId>-YYYY-MM-DD.jsonl`) carry ids, states, codes, durations only — never text, input, env values or paths of user files (C9).
- API changes additive (`contract:check` green); every route needs a paired-device token; tests bind ephemeral ports or `AGENT_HUB_TEST_PORT_OFFSETS=2200-2299`, use temp homes under `/tmp` (socket paths ≤103 bytes), never `~/.agent-hub`, ports 47800/47801 or the real `~/.claude/settings.json`; real-`claude` runs only in `sandbox/` with haiku and harmless prompts, every host stopped afterwards.

**Never:**
- No `claude --bg`, plugin `start_session`, keystrokes or inbox socket (C1, C3).
- No answering UI for permissions or questions (E03; `permission.answer` is host-tested only); no `sessions.continue`, `warning` values, HL6 (2.4); no plugin-route sending — plugin sessions stay unsupported (2.5); no host reconnect, dir watch, reconcile step, idle stop, graceful signal handling, plist change or `hosts` retention (2.3); no `hub_messages`, `answer.*` metrics or `origin: hub` items (2.7); no `artifacts` (2.6).
- No change to E01 rows for sessions without a host.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Launch | registered project, prompt | accepted ≤`launchTimeoutMs` with `{sessionId, session}` after `ready`, first message `ack` and `turn started`; `session.added` origin hub, holder host | — |
| Launch refusals | unknown project / `bypassPermissions` without `allowBypassLaunch` / live hosts + in-flight launches = `maxHosts` | — | 404 `project_not_found` / 400 `bad_request` / 409 `host_limit_reached` |
| Launch failures | missing `claudeBin` or host spawn error or socket path >103 B / `exiting` or host exit before `turn started` / no `ready` or turn within timeout | — | 502 `launch_failed {stage: spawn / init / timeout}`; process group killed, socket file removed |
| sendMessage | host-held, linked | `{delivery: host, messageId: msg_<ULID>}` | ack not ok → 409 `channel_busy`; ack timeout 5 s or link down → 502 `channel_failed` |
| sendMessage/interrupt elsewhere | not live / live none / live plugin | — | 409 `session_not_live` / 422 `unsupported {reason: terminal_session\|background_session\|host_unreachable}` / 422 `unsupported {reason: plugin_route_missing}` |
| interrupt | host-held working or waiting | `{delivery: host, messageId: null}`; HL3 → idle; pending requests closed `interrupted` | idle → 409 `session_not_working` |
| stop | host-held | `{}` after ack; host exits ≤10 s, socket removed, HL4 → asleep, `steer.continue: true` | no host → 409 `not_hub_held` |
| Repeat | same `commandId` and body, during or after the first | first result; no second host or message | other body → 409 `command_id_reused` |
| Host socket | wrong/missing token first frame; second connection; second host same session | `error unauthenticated` + close; `error busy` + close; second host exits 75 | — |

</intent-contract>

## Code Map

- `packages/contract/src/v1/{sessions,commands,errors,steer,index}.ts`, `schema/v1.json` -- `Holder` += `host`; `Session` += `steer: SteerCapabilities`, `warning: string|null` (required; additive per `contract-check.ts`: only pre-existing props may not become required); `PermissionMode`, `SendResult`, four command bodies + `…Accepted` (launch result `{sessionId, session}`, stop `{}`), `CommandNames`, eight E02 error codes; register in `v1Schemas`; regen schema with `npm run contract:check`.
- `packages/contract/package.json` -- add `"./host"` export (development → `src/host/v1.ts`, dist) for the host protocol; not part of `v1Schemas`.
- `packages/core/src/api/commands.ts` -- `registerCommand` runs `run` synchronously inside `inTransaction`; `rejected()` has no `details` (add an optional one). Async commands need their own variant (Design Notes).
- `packages/core/src/domain/roster.ts` -- `toWireSession` is called only here (`rosterSessions`, `touch`, `finish`); `followRegistry` overwrites `holder` with plugin|none on every hook/poll (must keep `host`); `followRow` fills `title` and `origin` from rows (P1′ guard); `discover` (P1); `endProcess` tombstone pattern for HL4; `setState`; `finish` diff by wire JSON (so steer changes emit `session.updated`).
- `packages/core/src/domain/signals.ts` -- add `HostSignal` to `Signal`; `roster-sink.ts` `applyAndCommit` is the only commit path.
- `packages/core/src/store/sessions.ts` -- `toWireSession(record)` (keep pure; roster adds `steer`/`warning`); `migrations/0001-init.sql` pattern; new `migrations/0002-e02-hosts.sql` (renumbered at merge) per arch Data schema `hosts` row.
- `packages/core/src/main.ts` -- boot wiring (`sink`, `roots`, `onHook` → `conversationHub.notify`), shutdown; `settings.ts` `homePaths` (add `hosts`, `hostToken`), `config.ts` `ConfigFile` (add `maxHosts` 12, `launchTimeoutMs` 20000, `hostCommandTimeoutMs` 5000, `allowBypassLaunch` false, `hostIdleStopMin` 60, `sessionHostEntry` optional); `adapters/hook-ingress/token.ts` (`ensureHookToken` pattern for `host.token`).
- `packages/core/src/adapters/hook-ingress/ingress.ts` -- already answers every hook 204 with no body (= no decision for `PermissionRequest`); only a test for a host session is needed.
- `packages/core/test/support/{api,core-process,sandbox}.ts` -- `createTestApi` (inject roster, fake clock), spawned-core helper, short `/tmp` homes.
- `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` -- `Options.sessionId/title/canUseTool/spawnClaudeCodeProcess/env`, `Query.interrupt()/initializationResult()`, `SpawnOptions`/`SpawnedProcess`; `spikes/e02-probe/host.mjs` shows a working streaming host.
- `e2e/src/support/{dev-core,hub-client,hook-settings,paths}.ts`, `e2e/src/conversation.e2e.test.ts` -- dev core on a temp home with offsets (pass a `/tmp` home), hub client commands and frames, dev-shim hook settings (write them to `sandbox/e2e/proj-a/.claude/settings.local.json`).
- `packages/web/src/{router.ts,App.tsx,pages/HomePage.tsx,pages/ConversationPage.tsx,components/SessionRow.tsx,api/client.ts,api/sessions.ts,state/roster.ts}` -- path router, lazy panel, project header links (`historyPath`), `sendCommand` (retries with the same `commandId`; launch needs a ≥25 s timeout), `ORIGIN_GLYPH` (`hub` ⌂); web tests are `renderToStaticMarkup` in node.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/*`, `src/host/v1.ts`, `package.json`, `schema/v1.json` (+ `test`) -- schemas above; host frames per contract.yaml `x-session-host-protocol` (all host→core and core→host frames incl. `permission.answer`, `set_permission_mode`, ack codes, `HOST_PROTOCOL_VERSION = 1`, 4 MiB line cap) and the stdin `HostSpec` -- one source of truth for both sides.
- [x] `packages/session-host/{package.json,tsconfig.json,src/main.ts,src/host.ts,src/server.ts,src/spec.ts,src/log.ts}`, root `package.json` (workspace, `build`/`typecheck`), `vitest` project -- read spec; mkdir `hostsDir` 0700; socket lock (connectable → exit 75, stale file unlinked); listen, chmod 0600; `process.title = "agent-hub-host <first 8>"`; one core connection (second → `error busy`), `hello` within 5 s with token (else `error unauthenticated`), unknown major version → error; `ping/pong` 25 s, drop silent peer after 60 s; streaming `query()`; state machine starting→idle (`initializationResult`)→working (first SDK message after a push = `turn started`)→waiting (`canUseTool` pending)→idle on `result` (`turn ended` with subtype); `canUseTool` → `permission.request` with `requestId`/`toolUseId`, kept pending without timeout, resolved by `permission.answer` (allow/deny, `updatedInput`, `updatedPermissions` passthrough) or closed `interrupted` on interrupt/stop; `message` → SDKUserMessage with fresh uuid, ack `detail.uuid`; `interrupt` → `Query.interrupt()`; `stop` → interrupt if asked, end input, wait ≤10 s, SIGTERM the CLI, `exiting {stop_command}`; CLI/SDK failure → `exiting {claude_exit|sdk_error}` exit 1; normal end → `agent_ended` exit 0; uncaught → exit 70; socket removed on every exit -- AD-39, AD-44.
- [x] `packages/session-host/test/fake-claude.mjs` (+ `host.test.ts`, `protocol.test.ts`) -- a stream-json fake CLI (record one real exchange in `sandbox/` with a logging wrapper first) driven by markers in the prompt (reply, long turn honouring interrupt, `can_use_tool` request, exit before init, exit mid-turn) that writes its argv and env to a file named by a non-stripped env var; tests cover frames, acks and codes, pending replay in `ready.pending`, interrupt while pending (closed `interrupted`), `permission.answer` allow and deny by `requestId`, stop timing, exit codes 0/1/75, socket mode 0600, token refusal, busy refusal, clean CLI env, no secret in argv/env.
- [x] `packages/core/migrations/0002-e02-hosts.sql`, `src/store/hosts.ts` -- `hosts` table and index; insert at HL1 of a launch (after the session row is written, FK), set `ended_at`/`exit_reason` on HL4.
- [x] `packages/core/src/adapters/host-link/{link,token}.ts` -- `ensureHostToken`; one connection per session: hello → ready, frame parse via contract schemas (bad frame logged by code, connection kept), commands with ids and a `hostCommandTimeoutMs` ack timeout, frames → `HostSignal`s through the sink, conversation-hub nudge per frame, pending `permission.request`s kept in memory (for E03), close → `link_lost {hostAlive}` by `kill(hostPid, 0)`.
- [x] `packages/core/src/actuators/launcher.ts` -- validate, count (live links + in-flight), `roster.expectHost(sessionId, {title, projectId})`, spawn as above (entry: `sessionHostEntry`, else `src/main.ts` with `--conditions=development` when the core runs from `.ts` sources, else built `dist/main.js`), connect+hello retry 100 ms, first message, wait for `turn started`, failure cleanup (`process.kill(-pid, 'SIGTERM')`, SIGKILL after 2 s, unlink socket, `forgetExpected`) -- AD-41.
- [x] `packages/core/src/actuators/message-router.ts` -- pure `steerOf(record, view)` per Design Notes table and `route(command, session)` deciding channel or rejection; used by the roster (wire) and the commands.
- [x] `packages/core/src/domain/{roster,signals}.ts` (+ `roster-host.test.ts`) -- host view map (expected/linked/claudePid/hostPid/title); rows HL1–HL4, P1′, holder `host` kept by `followRegistry` while linked, `load` turns stored `host` into `none` (2.3 reconnects), wire session = `toWireSession` + `steer` + `warning: null`; shuffled hook/host interleavings (seeded) end in the same state.
- [x] `packages/core/src/api/{steer-commands,commands,server}.ts`, `main.ts`, `config.ts`, `settings.ts` -- async idempotent command runner; the four commands; wiring and shutdown (close links, never stop hosts).
- [x] Core tests: `actuators/message-router.test.ts` (criterion 8 table), `test/api/steer.test.ts` (criteria 9, 10 and every matrix row against a fake host), `test/launch-e2e.test.ts` (spawned dev core + built-from-source host + fake CLI: criteria 3, 6, 9, `ps -o pgid` differs from the core's, CLI env clean when the core's env holds `CLAUDE_CODE_SESSION_ID`/`CLAUDECODE`/`AGENT_HUB_X`) and the ingress no-decision answer for a host session; fixtures with `Session` objects gain `steer`/`warning`.
- [x] `e2e/src/launch.e2e.test.ts` (gated `AGENT_HUB_E2E=1`, `--no-file-parallelism`) -- dev core (started from this Claude Code session's env) on a `/tmp` home, `sandbox/e2e/proj-a` with a CLAUDE.md codeword and dev-shim hooks in `.claude/settings.local.json`, model haiku: criteria 1, 2, 4, 5, 6, 7; records OQ-E02-1 (what `interrupt()` does while `canUseTool` is pending) to `packages/core/fixtures/claude-2.1.333/host/interrupt-while-pending.json` (ids and subtypes only); stops every host.
- [x] `packages/web/src/{router.ts,App.tsx,pages/LaunchPage.tsx,pages/HomePage.tsx,pages/ConversationPage.tsx,components/SessionRow.tsx,api/sessions.ts,styles.css}` (+ tests) -- `/projects/:projectId/launch` (prompt, optional title, permission mode with "from your settings" default and no bypass option, optional model; on accept navigate to `/sessions/:id`; show the error code), "Launch" link per project, composer + Send/Interrupt/Stop driven only by the roster session's `steer` with `steer.reason` text when disabled (none for history-only sessions), hub glyph for `holder: host`.
- [x] `docs/decisions.md` -- this story's build-time calls (plugin placeholder reason, title via SDK `title` option, stage mapping, load normalisation, socket-path limit, OQ-E02-1 answer).

**Acceptance Criteria:**
- Given the story file's requirements 1–12, when the Verification commands run, then each is proven by the layer its requirement 12 names, and the real-CLI run's timings (accept, `session.added`, working, idle after interrupt, stop) are in Implementation Notes.
- Given a launched host, when the dev core is stopped, then the host and its CLI keep running and the test stops them itself (no orphan left by any test).

## Implementation Notes

- **Fake CLI recording.** One real exchange (haiku, `sandbox/rec/`, logging wrapper around `claude`) shaped `packages/session-host/test/fake-claude.mjs`: `initialize` control request carries `title`; `system/init` comes only after the first user message; `can_use_tool` is a `control_request` with `tool_use_id`; an interrupt makes the CLI send `control_cancel_request` for a pending request.
- **Real-CLI run** (`e2e/src/launch.e2e.test.ts`, Claude Code 2.1.333, haiku, `sandbox/e2e/proj-a`, dev core started inside a Claude Code session): launch accepted in 433 ms, `session.added` (origin hub, holder host, title) 211 ms after the command, `working` 10 ms after `sendMessage` was sent, `idle` 22 ms after the interrupt of the 30 s wait, `waiting/permission_prompt` 2 ms after the host's `permission.request`, stop → host and CLI gone in 608 ms. All five checks passed; no `agent-hub-host` process was left.
- **OQ-E02-1** recorded in `packages/core/fixtures/claude-2.1.333/host/interrupt-while-pending.json` and `docs/decisions.md`.
- **Deviations:** the spec's log field is `logDir` (a directory) plus `coreDev`; the host log's `permission_request` line also carries `toolUseId` (the e2e matches it against the conversation's tool call); `toWireSession` now returns the stored part of `Session` (`StoredWireSession`), the roster's `wire()` adds `steer`/`warning`; the roster's `finish` also emits when only the wire form (`steer`) changed.
- **Turn-start rule against the real CLI** (second review round; run of 2026-12-02, 7/7 passed, haiku): launch accepted 424 ms, `session.added` 213 ms, `working` 29 ms after a message, `idle` 30 ms after the interrupt, `waiting` 1 ms after the permission request, stop 406 ms. (a) A second message sent while a turn ran the 30 s python3 wait: the session ended `idle` after both answers, no `working` followed in the next 5 s, and an interrupt of the idle session was refused `session_not_working` (asserted). (b) The agent started a 5 s python3 wait with `run_in_background` and ended its turn; 4.5 s after `idle` the CLI started a turn of its own, which showed `working` and then `idle`. Seen in one run only, so (b) is recorded as an observation in `sandbox/e2e/launch-timings.json`, not asserted.
- **Deviation (criterion 5, real-CLI run):** the long turn runs `python3 -c 'import time; time.sleep(30)'` allowed by an exact rule in `sandbox/e2e/proj-a/.claude/settings.local.json` instead of `sleep 30`: Claude Code 2.1.333 blocks a bare foreground `sleep` (decisions.md, E01 story 7).

## Plan Change Log

## Review Triage Log

### 2026-12-02 — Review pass
- verdicts: 7 findings — high 0, medium 4, low 3, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` A launch whose HL1 created no roster entry (cwd refused by membership, e.g. the project removed mid-launch) ran to "turn started", then answered `launch_failed` while the host kept running unlinked — fixed: the launcher fails at stage `init` right after connect when the roster has no entry, so the normal cleanup kills the process group and removes the socket; `steer.test.ts` case with a fake host reporting a cwd outside every root.
  - `[low]` `[patch]` `maxHosts` counted a launch twice from `ready` to its first turn (`links.size + inFlight`) and did not count a host whose link dropped while it lived — fixed: `hostCount` = hosts the roster holds (`heldHostCount`, linked or not) + in-flight launches not yet held; test covers the window and the unlinked host.
  - `[medium]` `[patch]` `runStop` could take ~14.5 s (2 s interrupt + 10 s SDK close + 2 s kill + close), over requirement 6's 10 s — fixed: one 10 s deadline from the command; SIGTERM to the CLI 2.5 s before it, SIGKILL 0.5 s before it.
  - `[medium]` `[patch]` Turn start from a pushed-message counter drifts (a folded mid-turn message leaves a phantom turn; a CLI-started turn never shows working, so interrupt is refused) — fixed: while idle a turn starts on `system/init` or any `assistant`/`user`/`stream_event` message (`startsTurn`); fake CLI gained self-started and folded turns, with host tests for both; decisions.md updated.
  - `[medium]` `[patch]` A parent Claude Code session's `CLAUDE_PID` and `CLAUDE_EFFORT` reached hub-launched CLIs (AD-39 intent) — fixed per the Architect's binding decision: the host builds the SDK `env` from its env minus every `CLAUDE_*`, `CLAUDECODE` and `AGENT_HUB_*` (the SDK adds what the CLI needs), the launcher strips the same set; host test proves the parent variables absent and SDK-set `CLAUDE_CODE_ENTRYPOINT=sdk-ts` present; decisions.md records the rule (user-set `CLAUDE_*` such as `CLAUDE_CONFIG_DIR` no longer reach hub agents).
  - `[low]` `[patch]` Criterion 5's real-CLI run uses a python3 30 s wait instead of `sleep 30`, undocumented — fixed: deviation line added to Implementation Notes (a bare `sleep` is blocked, E01 story 7 decision).
  - `[low]` `[patch]` `launchFailureText` promised the stage but showed only the code — fixed: web `ApiError` keeps `details`; the text shows `launch_failed: <stage>`; tests added.
- notes from the coordinator and the step-03 audit (not lens findings):
  - `[low]` `[patch]` 60 s silent-peer drop untested — fixed: in-process `HostServer` test with short timings (core dropped, host keeps listening, a new connection gets `ready`).
  - `[low]` `[patch]` Socket path >103 bytes refusal untested — fixed: `steer.test.ts` case, stage `spawn`, nothing spawned.
  - `[low]` `[reject]` The global 64 KiB request body limit (E01 arch Limits) refuses a message whose JSON body exceeds 64 KiB, below the contract's 100 000-character `text` maxLength — the refusal is an explicit 400 `bad_request`, such messages are rare in typing, and lifting it means per-route limit exceptions in the server guard; an architect call between the two documents.
  - `[low]` `[reject]` Host exit 70 on an uncaught error is untested — triggering it needs a fault-injection hook in production code; the path is three lines (log, kill CLI, exit).
  - `[low]` `[reject]` Spec field names `logDir`/`coreDev` differ from the arch's `logPath` — recorded deviation in decisions.md; the host and core share one zod `HostSpec`, so nothing diverges.

### 2026-12-02 — Review pass (follow-up)
- verdicts: 7 findings — high 1, medium 1, low 4, false 0, maybe-false 0 (+1 rejected low)
- findings:
  - `[high]` `[patch]` After a Mac sleep over ~60 s the first heartbeat tick on either side saw a stale `lastSeen` and dropped the link, leaving every hub session `host_unreachable` (no reconnect before 2.3) — fixed: a tick more than 2× `pingMs` late resets the silence baseline and pings; a peer is dropped only after a full timeout of silence while timers ran; simulated late-tick tests on both sides (`link.test.ts`, `host.test.ts`).
  - `[medium]` `[patch]` A held host view survived `link_lost {hostAlive:true}` followed by the host's death through E01 rows, so `heldHostCount` stayed high (eventual `host_limit_reached`) and a revival showed holder `host` — fixed: `gone()`/`endProcess` delete an unlinked held view; `heldHostCount` counts live sessions only; roster test of the sequence.
  - `[low]` `[reject]` A hook or poll arriving before HL1 emits `session.added` with origin `unknown`/holder `none`, then HL1 sends `session.updated` — the arch-epic designs exactly this ("a hook that still arrives before ready creates the session with origin unknown, and row HL1 fixes it"), holder `host` cannot exist before `ready`, `ready` beats the CLI's first hook in every run (≈200 ms vs ≥333 ms CLI start), and the fix would add pre-HL1 branches to E01 rows.
  - `[low]` `[patch]` The launch deadline did not bound the hello wait or the first message's ack, so a launch could be answered after `launchTimeoutMs` — fixed: both waits take the remaining time; reaching the deadline before `turn started` is `timeout`; tests with a late-ready and a late-ack fake host.
  - `[low]` `[patch]` An `sdk_error` ack (and any non-ok stop ack) was answered 409 `channel_busy` instead of the contract's 502 `channel_failed` — fixed: only `not_accepting` maps to `channel_busy`/`session_not_working`, every other failure is 502 `channel_failed`; tests for all three commands.
  - `[low]` `[patch]` `sessions.stop`'s 502 `channel_failed` (host unreachable) was undocumented in the contract — fixed: `SessionsStop` doc comment and the E02 `contract.yaml` stop path list it (no schema change).
  - `[low]` `[patch]` After a core restart a hub session without a title took the poll row's random SDK name — fixed: `followRow` takes no origin/title from rows when `origin` is `hub`; test after `load`.
- Architect decisions applied (binding): `sessions.launch` and `sessions.sendMessage` take bodies up to 512 KiB (`api/body-limits.ts`), 64 KiB elsewhere, tested both ways; the `logDir`/`coreDev` spec naming is accepted and the arch-epic's "Spec on stdin" text amended; exit 70 stays untested. All recorded in `docs/decisions.md`.
- Real-CLI check of the turn-start rule (coordinator focus): a message sent mid-turn is asserted in `e2e/src/launch.e2e.test.ts` (ends idle, no phantom `working`, a later interrupt is `session_not_working`); a turn the CLI starts itself after a background task is recorded, not asserted, and showed `working` then `idle` in both real runs (4.5 s and 4.1 s after idle).

### 2026-12-02 — Review pass (follow-up 2)
- verdicts: 5 findings — high 0, medium 1, low 3, false 1, maybe-false 0
- findings:
  - `[medium]` `[patch]` A `bypassPermissions` launch (config `allowBypassLaunch`) set only `permissionMode`; the SDK needs `allowDangerouslySkipPermissions: true` for that mode (sdk.d.ts) or the CLI lacks `--allow-dangerously-skip-permissions` — fixed: the host sets it exactly for bypass; host test checks the CLI argv for bypass, `default` and no mode.
  - `[false]` `[reject]` Stripping every `CLAUDE_*` deviates from the plan's narrower list — the Architect's binding decision (docs/decisions.md, 2026-12-02) supersedes the plan list; the code follows it.
  - `[low]` `[patch]` The arch-epic's "Clean env" and "Title" bullets (and the title assumption) still described the superseded rules — fixed: amended to the Architect's env rule and the SDK `title` option, marked as story 2.2 build-time decisions.
  - `[low]` `[patch]` The criterion 5 e2e wait also accepted a raw `user_text` `[Request interrupted`, so an AD-38 mapping regression would pass — fixed: it requires a `system_notice` with subtype `interrupted`; the real-CLI run passes with it.
  - `[low]` `[reject]` A `hosts` row stays open when the link dropped with the host alive and the host then died (the view is forgotten without `endHost`) — needs link loss then host death, the row has no reader in 2.2, story 2.3's reconcile marks vanished hosts as ended, and the fix needs a new roster change kind into the store.
- Focus areas re-checked (heartbeat late tick, host accounting after link loss, launch deadline): no further findings.

## Design Notes

- **Steer (router table, story-2 scope).** Linked host: `message` true; `interrupt` true only in working/waiting; `stop` true; `continue` false; reason null. Holder host with the link lost but the host alive: all false (every command needs the link), reason `host_unreachable`. Live, holder none: origin background → `background_session`; origin hub (unattached after a core restart) → `host_unreachable`; else `terminal_session`. Plugin → `plugin_route_missing` (2.5 replaces). Not live: `continue` true, reason `not_live`. `warning` always null.
- **Async commands.** `registerAsyncCommand`: in one transaction look up `commands` (same name+hash → stored answer, else 409); else an in-memory `inFlight` map by `commandId` (same name+hash awaits the same promise, else 409); run async; persist the outcome (accepted or rejected) with `insertCommand`; drop from `inFlight`. Never hold a transaction across an await.
- **Launch acceptance** waits for `ready`, the first message's `ack ok` and `turn started` (a CLI dying before its first turn is then always `init`, never a dead accepted host). Stages: pre-check `claudeBin` (absolute and executable, or found on `PATH`) and socket path ≤103 bytes → `spawn`; host spawn error → `spawn`; `exiting`/host exit/link close before `turn started` → `init`; deadline → `timeout`.
- **HL rows.** `ready` (HL1): create if unknown (project from `projectRoot` via membership), `live`, `pid = claudePid` (when known), holder host, origin hub for a launch when origin ∈ {unknown, cli}, title = launch title when given, state from `ready` (`starting` → idle; pending → waiting). `state` (HL2): follow, set `lastStateHookMono`. `turn ended` (HL3): idle, clear `openTools`, `waitOwner`. `exiting`/`link_lost {hostAlive:false}` (HL4): holder none, not live, asleep, tombstone `claudePid` like H15. `link_lost {hostAlive:true}`: unlinked → `host_unreachable` (2.3 reconnects). P1′: no `origin`/`title` from rows of an expected or linked session; `discover` keeps origin `unknown` for them.
- **Title** via the SDK `title` option at launch (documented for new sessions) instead of `renameSession` after the first turn; the hub stores it at HL1 and keeps it.

## Verification

**Commands:**
- `npm run build && npm run typecheck && AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean after the committed regen.
- `npx biome check .` -- expected: clean.
- `AGENT_HUB_E2E=1 AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npx vitest run --no-file-parallelism e2e/src/launch.e2e.test.ts` -- expected: pass against real `claude` (haiku) in `sandbox/e2e/proj-a`; afterwards `pgrep -f agent-hub-host` lists none of the test's hosts.

**Manual checks (if no CLI):**
- Built web client against a dev core on a `/tmp` home (offset in 2200–2299): launch in a sandbox project, see the hub glyph, send, interrupt, stop; disabled buttons show `steer.reason`.

## Auto Run Result

Status: built

**Summary.** E02 story 2 (R2, R3, R4): the user launches an agent in a registered project from the hub and talks to it. A new `@agent-hub/session-host` package runs one detached host per session (own process group, clean env, spec on stdin, one streaming Agent SDK `query()` with `settingSources` user+project+local and the `claude_code` preset) behind a 0600 Unix socket `<home>/hosts/<sessionId>.sock` that is also the session's lock, speaking the AD-44 NDJSON protocol (token `hello`, `ready` with pending requests, acked commands, ping/pong, `permission.request`/`permission.answer`, interrupt, stop within 10 s). The core gains the `host-link` adapter, the launcher (accepted after `ready`, the first message's ack and the first turn; `launch_failed {spawn|init|timeout}` with full cleanup; `maxHosts`; bypass guard), the message router publishing `steer` on every session, reducer rows HL1–HL4 and P1′, holder `host`, the `hosts` table, and the async idempotent commands `sessions.launch|sendMessage|interrupt|stop`. The web client gets the launch form, a composer with Send/Interrupt/Stop driven only by `steer` (reason shown when disabled) and the hub glyph.

**Files changed.**
- `packages/contract/src/v1/{sessions,commands,errors,steer,index}.ts`, `src/host/v1.ts`, `package.json` (`./host` export), `schema/v1.json`, `test/steer-commands.test.ts`: API additions (additive) and the host protocol schemas.
- `packages/session-host/` (new): `src/{main,host,server,spec,log}.ts`, fake CLI and host/protocol tests.
- `packages/core/src/actuators/{launcher,message-router}.ts`, `adapters/host-link/{link,token}.ts`, `api/{steer-commands,commands,server}.ts`, `domain/{roster,signals}.ts`, `store/{hosts,sessions}.ts`, `main.ts`, `config.ts`, `settings.ts`, `migrations/0002-e02-hosts.sql` (renumber at merge): core side.
- `packages/core/test/{api/steer.test.ts,launch-e2e.test.ts,support/*}`, `src/**/*.test.ts`, `fixtures/claude-2.1.333/host/interrupt-while-pending.json`: tests and the OQ-E02-1 fixture.
- `e2e/src/launch.e2e.test.ts`: gated real-CLI check (criteria 1, 2, 4, 5, 6, 7).
- `packages/web/src/{pages/LaunchPage,pages/ConversationPage,pages/HomePage,components/SessionRow,api/sessions,api/client,router,App}.tsx|ts`, `styles.css` (+ tests).
- `package.json`, `package-lock.json` (workspace), `docs/decisions.md` (build-time calls incl. the Architect's env rule).

**Review findings.** First quick pass: 7 lens findings, all patched (medium: unlinked host after a launch with no roster entry; stop over 10 s; turn-start counter drift; parent `CLAUDE_PID`/`CLAUDE_EFFORT` leak, fixed per the Architect's binding env rule; low: `maxHosts` double count; undocumented python3 wait; launch stage not shown), plus 2 low test gaps patched. Follow-up quick pass: 7 findings — 6 patched (high: heartbeat dropped every host link after a Mac sleep; medium: unlinked host views never forgotten; low: launch deadline not bounding hello/first ack, `sdk_error` mapped to `channel_busy`, stop's 502 undocumented, random SDK title after a core restart), 1 rejected (low: a hook before HL1 emits `session.added` with origin `unknown` — designed so by the arch-epic, `ready` wins the race in practice, the fix would add pre-HL1 branches to E01 rows). Architect decisions applied: 512 KiB body limit for `sessions.launch`/`sessions.sendMessage` (64 KiB elsewhere), `logDir`/`coreDev` naming accepted (arch-epic amended), exit 70 untested (accepted). Deferred: none. Follow-up pass 2: 5 findings — 3 patched (medium: bypass launches lacked `allowDangerouslySkipPermissions`; low: stale arch-epic env/title text, criterion 5 e2e accepted raw text), 2 rejected (false: the `CLAUDE_*` strip follows the Architect decision; low: a `hosts` row left open after link loss then host death — rare, no reader, 2.3 reconcile ends it).

**Follow-up review recommendation.** false — follow-up pass 2 patched no `high` (1 medium, 2 low); the work has converged.

**Verification.** After follow-up pass 2: `npm run build`, `npm run typecheck`, `AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npm test` (753 passed, 15 skipped), `npm run contract:check` (schema unchanged), `npx biome check .` — all clean. `AGENT_HUB_E2E=1 AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npx vitest run --no-file-parallelism e2e/src/launch.e2e.test.ts` passed 7/7 against Claude Code 2.1.333 (haiku, `sandbox/e2e/proj-a`, dev core started inside a Claude Code session); no `agent-hub-host` process left. Earlier runs: accept 409 ms, `session.added` 212 ms, working 26 ms, idle 30 ms after the interrupt, waiting 2 ms, stop 406 ms; the CLI-started turn after a background task showed working then idle in two runs (recorded, not asserted). The sleep/wake heartbeat fix is proven with simulated late ticks only. A real bypass launch was not run. The manual browser click-through was not done; web behaviour is covered by static-render tests.

**Residual risks.** User-set `CLAUDE_*` variables (e.g. `CLAUDE_CONFIG_DIR`) no longer reach hub-launched agents by design. A hook arriving before `ready` makes `session.added` carry origin `unknown` (HL1 corrects it in a `session.updated`). The CLI-started turn is observed, not asserted. The migration is `0002` and must be renumbered if story 1.10 lands a `0002` first. A core restart leaves hosts running but unattached until story 2.3.
