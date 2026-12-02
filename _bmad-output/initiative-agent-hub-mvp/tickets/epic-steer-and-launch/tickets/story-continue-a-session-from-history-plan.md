---
title: 'Continue a session from history (E02 story 4)'
type: feature
ticket: '4'
created: '2026-12-02'
status: built
baseline_revision: 'fbbbec254242a86bf772ab67ff79283493dfea73'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/tickets/story-continue-a-session-from-history.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/tickets/story-hub-agents-outlive-the-core-and-park-when-idle-plan.md'
warnings: [oversized]
deferred:
  - summary: >-
      AGENTS.md still says every hub-launched agent starts at the project root, while a continue starts in the session's recorded cwd (AD-39, AD-42).
    evidence: |-
      packages/core/src/actuators/launcher.ts run() spawns with cwd = plan.cwd (the recorded cwd for mode continue, which may be a subdirectory of the root); SDK resume needs the original start directory because transcripts are keyed by it. The arch-epic sanctions this, but the AGENTS.md convention line was not amended; changing it edits an agent-context file.
    location: >-
      AGENTS.md (Conventions that differ from defaults)
    severity: low
---

<intent-contract>

## Intent

**Problem:** An asleep or ended session (hub-launched, harness, plugin, or one listed only in a registered project's history) cannot be picked up again from the hub; nothing guards against the hub becoming a second writer, and a second writer started elsewhere (terminal or PhpStorm resume of a host-held session) forks the conversation silently.

**Approach:** Add `sessions.continue {sessionId, text, permissionMode?}`: a one-step holder guard (not live, no live Swttch registry entry, no live host socket, no launch/continue in flight), then the existing launcher path in `mode: continue` (SDK `resume`, cwd = the session's recorded cwd) with `text` as first message. Persist `Session.warning`: `continued_in_hub` for plugin-origin sessions while a continue host holds them, and reducer row HL6 `second_writer` while another live process runs a host-held session. Web: "Continue" on history items and in the asleep conversation composer, and a warning banner.

## Boundaries & Constraints

**Always:**
- Guard and start are one step: no `await` between the final synchronous guard check and reserving the session as in flight (`launcher.isLaunching`), so two concurrent continues (or continue racing a launch/host watcher) never start two hosts. Async pre-checks (socket probe, registry rescan, transcript check) run before that final check.
- The continued host runs with `mode: "continue"`, spawn cwd, spec `cwd` and `PWD` = the session's recorded `cwd` (AD-39), `projectRoot` = the registered root; spec has no `title`/`model` (SDK `sessionId` is not passed; `resume` is, host.ts:176 already does it). `hosts.origin = 'continue'`. Clean env rules of story 2.2 unchanged.
- Session keeps its `sessionId` and `origin` (HL1 never upgrades origin for `origin: continue`); `holder` becomes `host`; a removed session re-enters the roster (E01 R1, already in HL1).
- Acceptance as launch: `ready`, first message `ack ok`, `turn started`, within `launchTimeoutMs`; failures → 502 `launch_failed {stage}` with the same cleanup; `maxHosts` → 409 `host_limit_reached`.
- `warning` is derived and stored: `second_writer` (while a foreign live pid is known) wins over `continued_in_hub` (host view from `ready.origin = continue` and session origin `plugin`); null otherwise. Every path that ends host holding or liveness (HL4, `gone`, `endProcess`, `dropUnlinkedHostView`) clears it. `session.updated` fires on change (wire diff).
- HL6 never stops or signals any process; for a host-held session, hooks and poll rows from a foreign pid never change `pid`, `live`, `state` or end the session — state follows the host.
- Store holds only the warning code (AD-18). Logs carry ids and codes only.
- Every route needs a paired-device token; API grows additively; regenerate and commit `packages/contract/schema/v1.json`.

**Never:**
- No automatic continue of any kind (INV-6); a message to an asleep session is only a *user-pressed* Continue — `sessions.sendMessage` on it stays 409 `session_not_live`.
- Never use the plugin route's `release` or `start_session`, keystrokes, inbox socket, or `claude --resume` from the core (the host's SDK `resume` only).
- Never pass another session's content into the continued session (AD-20); `text` only.
- Do not change E01 history listing/removal rules (story 1.9) or the history-only-inside-root rule.
- Not in this story: plugin route steering (story 2.5), artifacts (2.6), `hub_messages` / `answer.continue` metrics and doctor checks (2.7).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Continue roster session | asleep `hub` session, transcript present, cwd under root | 200 `{sessionId (same), session}`; holder `host`, origin unchanged, `hosts` row origin `continue`, host spawned in recorded cwd with `--resume <id>` | — |
| Continue history-only | id only in a registered project's history (`conversation.locate`) | Same as above; HL1 creates it from `ready.cwd` (origin `unknown`) and it shows in roster (`session.added`) | — |
| Live harness | roster `live: true`, holder `none` | 409 `session_live`, `details.holder: "none"`, no host spawned | — |
| Registry entry | not live in roster, last registry signal (after a best-effort rescan) lists the id | 409 `session_live`, `details.holder: "plugin"`, no host | rescan error → use last signal |
| Host socket alive | `<hostsDir>/<id>.sock` accepts a connection (or link/held view/in flight) | 409 `session_live`, `details.holder: "host"`, no host | — |
| Concurrent continue | two continues (different commandIds) same id | one 200, the other 409 `session_live` (`holder: host`) | — |
| Unknown id / bad id | not in roster nor any history; id fails `^[A-Za-z0-9_-]{1,128}$` | 404 `session_not_found` | — |
| cwd left root | recorded cwd not under its project's root, or project unregistered | 404 `session_not_found` | — |
| Transcript gone | uncached `listSessions(cwd)` lacks the id | 404 `transcript_unavailable` | SDK/history error → 404 `transcript_unavailable` |
| Plugin origin | asleep `origin: plugin`, no registry entry | after continue `warning: continued_in_hub`; after HL4 null | — |
| HL6 hook | host-held, `SessionStart` with alive header pid ≠ host `claudePid` (fallback `record.pid` when null) | `warning: second_writer`; `pid`/state unchanged; host untouched | pid dead → ignored |
| HL6 poll | host-held, poll row(s) for the id with alive pid ≠ reference pid | `second_writer`; P9 dedupe/followRow never adopt the foreign pid | — |
| HL6 clear | foreign pid absent from a successful poll, dead at probe tick, or its `SessionEnd` hook | warning back to `continued_in_hub` or null; session still live/held | — |
| Asleep sendMessage | `sessions.sendMessage` on asleep session | 409 `session_not_live` (unchanged) | — |
| Core restart | stored `warning` | `load`: keep `continued_in_hub` only for a kept held host view; drop `second_writer` (re-detected) | — |

</intent-contract>

## Code Map

- `packages/contract/src/v1/{commands.ts,errors.ts,sessions.ts,steer.ts,index.ts}` -- add `CommandNames.sessionsContinue = "sessions.continue"`, `SessionsContinue` (= `CommandBase.extend({sessionId, text: min1 max MESSAGE_TEXT_MAX, permissionMode: PermissionMode.optional()})`), `SessionsContinueAccepted` (same shape as `SessionsLaunchAccepted`, commands.ts:121-134), `ErrorCodes.sessionLive = "session_live"`, a frozen `SessionWarning` open-enum const modelled on `SessionAlert` (sessions.ts:43); update the `warning` doc comment (sessions.ts:72-73). Register in `index.ts` exports and `v1Schemas`. `packages/contract/test/steer-commands.test.ts` checks names/codes; `contract-check.test.ts` asserts `schema/v1.json` is committed regenerated (`npm run contract:check`).
- `packages/contract/src/host/v1.ts` -- `HostSpec.mode` and `ReadyFrame.origin` already have `continue`; no change expected.
- `packages/session-host/src/host.ts:161-202` -- continue already handled (`resume`, no `sessionId`/`title`); only add a host test (fake CLI records argv via `FAKE_CLAUDE_RECORD`, `test/fake-claude.mjs:42` accepts `--resume`).
- `packages/core/src/actuators/launcher.ts` -- `launch()` L155-212 (project, bypass, maxHosts, `inFlight`, `expectHost`, `run`, error→502, finally), `run()` L214-352 (spec L228-243 hardcodes `mode:"launch"`, `cwd: projectRoot`; spawn `cwd` L248; `cleanHostEnv(env, projectRoot)` L57-67/L251 sets PWD; `insertHost({origin:"launch"})` L290-297), `cleanup()` L381-428 (`rmSync(socketPath)` L409-413). Parameterise `run` by `{mode, cwd}`; add `continue()`.
- `packages/core/src/actuators/message-router.ts` -- `steerOf` L40-58 (`continue: true` for any not-live); `route` L87-114 already 409 `session_not_live` for not-live message/interrupt. Header comment L5 mentions story 2.4.
- `packages/core/src/api/steer-commands.ts` -- `registerAsyncCommand` usage for launch L87-122 (mapping outcome → `rejected`/`accepted(id, {sessionId, session: roster.wireSession(id)})`); `SteerContext {launcher, links}` L24-27. `api/commands.ts` `registerAsyncCommand` L96-200 (idempotency, persistence). `api/body-limits.ts` `LARGE_BODY_PATHS` L11-14. `api/server.ts:145` registration.
- `packages/core/src/domain/conversation.ts:150-165` `ConversationService.locate` (roster record with registered project → `{dir: record.cwd}`, else `history.locate` → `{projectId, dir}`; `HistoryUnavailable` → `TranscriptUnavailable`); `domain/history.ts:161-185` `ProjectHistory.locate` (30 s cache). `adapters/transcript/history.ts` `TranscriptReader.listSessions(dir)` (uncached SDK call). `domain/membership.ts:25` `isUnder`.
- `packages/core/src/domain/roster.ts` -- `SessionRecord` (no warning yet); `wire()` L340-347 hardcodes `warning: null`; `load` L287-311; `expectHost` L384-401 (for continue pass `title: null`; HL1 L865 copies only non-null title); `applyHost` L754-813; HL1 `hostReady` L816-881 (origin upgrade only for `frame.origin==="launch"` L862-864; `createFromHost` L908-946 for unknown sessions); HL4 `hostEnded` L884-905; `hookRows` L983-1023 (H1 L991, H2 pid overwrite L994-998, H4/H5 for not-live); `applyPoll` L538-587 → `admitRows` L1207-1235 (P9 dedupe latest `startedAt`) → `refresh`/`followRow` L1300-1339 (adopts `row.pid` L1325-1328); `livePids()` L451-457 and `applyProbe` L600-620; `registrySessionIds` L264-267 set in `applyRegistry` L627-646; liveness enders `gone()` L1367-1377, `endProcess()` L1116-1132, `dropUnlinkedHostView` L673-676; `touch`/`finish` L1431-1469 emit on wire diff. Record literals needing `warning`: `createFromHost` L914, `createFromHook` L1142, `discover` L1250. `HostView` type in message-router.ts L11-23.
- `packages/core/src/store/sessions.ts` -- mirror `alert` mapping (`SessionRecord` L46-48, `RawSessionRow` L76-77, `fromRaw` L108-109, `toWireSession` L144-145, `upsertSession` L174-216; `StoredWireSession` Omit L118). `packages/core/migrations/0004-e03-alert.sql` is the template.
- `packages/core/src/adapters/swttch/registry.ts:187-202` `rescan()`; constructed in `main.ts` ~L403, after the launcher (~L380). `adapters/host-link/{link.ts,watch.ts}`: no socket probe exists; model on `packages/session-host/src/server.ts:38-55` `probeSocket` (core must not import session-host).
- Tests to model: `packages/core/src/domain/roster-host.test.ts` (`setup()` L24-94 with `host/hook/poll/apply/record/wire/dead`, `ready(extra)` L96-116, constants `S1`, `HOST_PID=900`, `CLAUDE_PID=901`), `roster-registry.test.ts`, `actuators/message-router.test.ts`, `packages/core/test/api/steer.test.ts` (real launcher + `test/support/fake-host.mjs`, helpers `setup`, `launch`, `rejection`, `poll`, `until`, `hostPids`; `createTestApi` `test/support/api.ts:107` exposes `roster`, `apply`, `deadPids`, `history`/`conversationSdk`, `links`, `launcher`, `hostHome`), `store/sessions.test.ts`, `store/migrate.test.ts:169`, `test/boot.test.ts:208` (`user_version`).
- Web: `packages/web/src/pages/HistoryPage.tsx` (`HistoryList` L49-103, "Open" link L73-80, `historyFailureText`), `pages/ConversationPage.tsx` (`SteerControls` L263-342, `STEER_REASON_TEXT`/`STEER_CODE_TEXT` L226-251, `ConversationPanel` L348-424 renders controls only for roster sessions), `api/sessions.ts` (`launchSession` with `LAUNCH_TIMEOUT_MS`, `sendMessage`), `api/client.ts` `sendCommand`, `ApiError`. Tests are node-env `renderToStaticMarkup` + `vi.stubGlobal("fetch")` (`api/client.test.ts:13-31`, `pages/LaunchPage.test.tsx` `session()`/`controls()`/`disabled()`, `pages/HistoryPage.test.tsx` `item()`/`render()`); no jsdom.
- e2e: `e2e/src/launch.e2e.test.ts` (gate `AGENT_HUB_E2E==="1"`, `describe.skipIf`, `beforeAll` builds `sandbox/e2e/proj-a` with CLAUDE.md + `.claude/settings.local.json` hooks, `startDevCore` on `mkdtempSync("/tmp/ah-e2e-")`, helpers `until`, `sessionEvent`, `snapshotSession`, `conversation`, `hostLog`, `hostPids`, `afterAll` stops hosts), `e2e/src/harness.ts` `HarnessSession.start({cwd, settingsPath, resume, extraArgs})` (`--resume` supported), `support/{dev-core,hub-client,hook-settings,paths}.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/*`, `packages/contract/test/*`, `packages/contract/schema/v1.json` -- add `sessions.continue` schemas, `session_live`, `SessionWarning`; regenerate schema -- additive API v1.
- [x] `packages/core/migrations/0005-e02-warning.sql`, `packages/core/src/store/sessions.ts` (+ tests, `migrate.test.ts`, `boot.test.ts` version) -- `ALTER TABLE sessions ADD COLUMN warning TEXT;` and map it like `alert` -- warning survives in the store.
- [x] `packages/core/src/domain/roster.ts` (+ `message-router.ts` `HostView`) -- add `warning` to the record and `wire()`; host view remembers `continued` (from `ready.origin`) and `secondWriterPid`; derive warning per Design Notes; HL6 in `hookRows` (before H1/H2, for `hostHolds`) and in `applyPoll` (raw rows before P9 dedupe; exclude foreign rows from dedupe/`followRow` for host-held sessions); clearing via successful poll without the pid, `applyProbe` (add the pid to `livePids()`), foreign `SessionEnd`; foreign hooks never touch pid/live/state; clear at every liveness end; `load` rule; add accessors `registryListed(sessionId)` and whatever the launcher guard needs; `steerOf.continue` false while the registry lists the session -- HL6 + warning lifecycle.
- [x] `packages/core/src/adapters/host-link/probe.ts` (new) -- `probeHostSocket(path): Promise<"live"|"absent"|"stale">` (lstat + connect, destroy at once; `busy`/accepted = live) -- guard's socket check without session-host import.
- [x] `packages/core/src/actuators/launcher.ts` -- `continue({sessionId, text, permissionMode})`: validate id pattern; locate (roster record with registered project → its `cwd`/`projectId`; else `conversation.locate`/history) → 404 `session_not_found`; `isUnder(cwd, root)` else 404 `session_not_found`; uncached transcript check → 404 `transcript_unavailable`; best-effort registry rescan (optional injected `rescanRegistry`, bounded ~1 s); socket probe; then synchronous final guard (roster live → `session_live {holder: record.holder}`; registry listed → `{holder:"plugin"}`; in flight / linked / held view / probe live → `{holder:"host"}`), then bypass check, maxHosts, `inFlight.add`, `expectHost(id, {title:null, projectId})`, `run` with `mode:"continue"`, `cwd`, origin `continue`. In `cleanup` remove the socket only when the linked/ready host pid is our spawned child (never another host's socket) -- AD-42 start path.
- [x] `packages/core/src/api/steer-commands.ts`, `api/body-limits.ts`, `main.ts`, `test/support/api.ts` -- register `sessions.continue` (async, `LARGE_BODY_LIMIT_BYTES`, outcome mapping like launch); add path to `LARGE_BODY_PATHS`; wire `rescanRegistry` from the Swttch registry after it is built -- endpoint.
- [x] `packages/core/src/domain/roster-host.test.ts` (or new `roster-warning.test.ts`), `actuators/message-router.test.ts`, `store/sessions.test.ts` -- HL6 hook/poll set, clear by poll/probe/SessionEnd, foreign hooks do not change pid/state/live, precedence, `continued_in_hub` only for plugin+continue, cleared at HL4, `load`, `steer.continue` with registry -- reducer coverage.
- [x] `packages/core/test/api/continue.test.ts` (new; extend `test/support/fake-host.mjs` only if needed) -- every API row of the I/O matrix with the fake host, fixture registry signals (`api.apply({kind:"registry",...})`) and a fake live socket (`net.createServer` on `<hostHome>/hosts/<id>.sock`); assert no host spawned on refusals; `sendMessage` on asleep → 409 `session_not_live` -- guard tests (criterion 4, 7).
- [x] `packages/session-host/test/host.test.ts` -- continue spec → fake CLI argv has `--resume <id>`, no `--session-id`, cwd = spec cwd, `ready.origin` `continue` -- host side.
- [x] `packages/web/src/api/sessions.ts` (+ test) -- `continueSession(token, {sessionId, text, permissionMode?})` with the launch timeout -- client.
- [x] `packages/web/src/pages/{HistoryPage.tsx,ConversationPage.tsx}`, `components/SessionWarning.tsx` (new), `styles.css` (+ tests) -- history item "Continue" (inline text + button, navigates to the session on success, error text via code map incl. `session_live`, `transcript_unavailable`, `host_limit_reached`, `launch_failed`); `SteerControls`: when `!steer.message && steer.continue` the textarea stays enabled and the action button is "Continue" (calls continue, never `sendMessage`); a session opened from history but absent from the roster also gets a continue-only composer; warning banner above the composer (`continued_in_hub` → "Do not continue this session in PhpStorm while the hub holds it"; `second_writer` → "Another process is also writing to this session. Its conversation may fork; the hub stops neither process."; other → generic) -- criteria 2, 3, 5.
- [x] `e2e/src/continue.e2e.test.ts` (new, gated) -- sandbox run with real `claude` haiku per Design Notes -- criteria 1, 3, 6.
- [x] `docs/decisions.md` -- "Continue a session from history: build-time calls (E02 story 4)" entry (guard order and one-step reservation, holder values in `details`, `transcript_unavailable` 404 per contract, HL6 reference pid and foreign-hook rule, warning precedence and `load` rule, cleanup socket rule) -- record decisions.

**Acceptance Criteria:**
- Given a hub-launched sandbox session told "remember the word KIWI" and then stopped, when `sessions.continue {sessionId, text: "Which word did I ask you to remember?"}` is sent, then it is accepted, the session keeps its id, `holder` is `host`, `origin` is still `hub`, and the conversation's newest assistant text contains KIWI.
- Given a session listed only in a registered project's history, when the user presses Continue on its history item and sends text, then the core accepts `sessions.continue`, the session appears in the roster snapshot (`session.added`), and the page navigates to its conversation.
- Given an asleep session open in the conversation panel, when the user types, then the button reads "Continue" and posts `sessions.continue` with that text, and `sessions.sendMessage` on it answers 409 `session_not_live`.
- Given a live harness session, a not-live session listed by a fixture registry signal, and a session whose host socket accepts connections, when `sessions.continue` is sent for each, then each answers 409 `session_live` with `details.holder` `none`/`plugin`/`host` and no host process is spawned.
- Given an asleep `origin: plugin` session with no registry entry, when it is continued, then it carries `warning: continued_in_hub` and the panel shows "Do not continue this session in PhpStorm while the hub holds it"; when its host exits, `warning` is null.
- Given a host-held sandbox session, when a terminal `claude -p --resume <id>` runs, then the session shows `warning: second_writer` within 5 s of that process's `SessionStart` hook or poll row, both processes keep running, and the warning clears once that process exits.
- Given a session whose transcript was deleted or whose cwd is not under its root, when it is continued, then it answers 404 `transcript_unavailable` / `session_not_found` and no host is spawned.

## Implementation Notes

- **Real-CLI run** (`e2e/src/continue.e2e.test.ts` with `launch.e2e.test.ts`, haiku, `sandbox/e2e/proj-continue`; 9/9): continue accepted 511 ms after the request; the reply named KIWI; `second_writer` arrived 267 ms after the terminal-style `claude -p --resume` was spawned (so well within 5 s of its `SessionStart`/poll row); the warning cleared 36 ms after the harness was closed (its `SessionEnd`); the host stayed alive throughout. Timings in `sandbox/e2e/continue-timings.json`. No `agent-hub-host` or harness `claude` was left.
- **`model: haiku` in the e2e project's `settings.local.json`:** a continue passes no model (plan), so the project settings keep the resumed CLI (and the harness) on haiku.
- **Additions beyond the plan's file list:** `Launcher.setContinueSources({locate, listSessions, rescanRegistry?})` (the launcher exists before history and the registry at boot); `pages/continueFailure.ts` (shared refusal text, kept out of the lazily loaded `ConversationPage` chunk); `composerMode`/`composerAction` exported from `ConversationPage.tsx` so the node-env tests can prove the Continue button posts `sessions.continue` and never a message (no DOM in the web tests); the fake host writes `<logDir>/fake-<id>.spec.json` (`{spec, cwd, pwd}`); `probe.test.ts`; a fast-path holder check before the SDK reads (the final synchronous check still runs).
- **HL1 on a revived session without `claudePid`** drops the stale stored PID, so the host's own first hook is adopted instead of being taken for a second writer.
- **Not covered by a test:** the launcher's cleanup rule for a socket another host holds (`socket_held`, keep the socket, no HL4): the guard prevents that state, and no seam lets a test create a foreign listener between the probe and the spawn.

## Plan Change Log

## Review Triage Log

### 2026-12-02 — Review pass
- verdicts: 6 findings — high 0, medium 3, low 2, false 1, maybe-false 0
- findings:
  - `[false]` `[reject]` Early `holderRefusal` before `locate` answers 409 `plugin` and logs a foreign id for a registry entry outside every registered root — refuted: `SwttchRegistry.scan` drops every entry whose `workingDir` is outside the registered roots (`adapters/swttch/registry.ts` "AD-4: an entry outside every registered root leaves no trace") before `registrySessionIds` is built, so `registryListed` can only be true for in-root sessions, which are live plugin sessions (409 is correct).
  - `[medium]` `[patch]` Host watcher's stale-socket rule can unlink a freshly continued host's socket and apply HL4: `refused()` awaits `ps` and then removes the file without re-checking `isLaunching`; continue reuses the id, so a stale file at the same path is exactly the continue-after-crash case — fixed: after the `ps` await the watcher re-checks `isLaunching`/an existing link and keeps the socket; watch.test.ts case added.
  - `[low]` `[reject]` A foreign `SessionEnd` clears `second_writer`, then a poll that still lists the exiting process sets it again (flap) — real but needs a poll whose liveness check lands in the few ms between the CLI's `SessionEnd` and its exit; the fix adds a per-view tombstone (new state and guard), not a direct correction.
  - `[medium]` `[patch]` e2e asserts criterion 6's 5 s bound only when the `hook_received SessionStart` line is found (it was not in the real run) — fixed: the test now always asserts the bound, by spawn time when the hook time is unknown (stricter).
  - `[medium]` `[patch]` Web tests never exercise criterion 2's continue-then-navigate path nor the panel's choice of the continue-only composer and warning banner — fixed: both extracted into small exported pure helpers used by the components and tested in `continue.test.tsx`.
  - `[low]` `[defer]` AGENTS.md says agents start at the project root, but a continue starts in the session's recorded cwd (AD-39/AD-42 sanction it; resume needs the start directory) and the convention text is not updated — the fix edits an agent-context file.

### 2026-12-02 — Review pass (follow-up)
- verdicts: 3 findings — high 0, medium 1, low 2, false 0, maybe-false 0
- findings:
  - `[low]` `[defer]` AGENTS.md "start at the project root" rule vs continue's recorded cwd (`launcher.ts` `continue()` → `run()` spawn cwd/PWD/spec) — carried: same location and claim as the first pass's deferred row; already in `deferred`, not deferred again.
  - `[medium]` `[patch]` e2e criterion 6: the wait for `warning: null` after closing the harness matches the foreign `SessionEnd`'s `session.updated` even when the warning had already cleared early, so a premature clear passes — fixed: the test asserts the session still shows `second_writer` with the harness running right before the close.
  - `[low]` `[patch]` `socket_held` path: HL1 was already applied for the other host, then `cleanup()` closed that link intentionally (no `link_lost`), leaving the roster linked to a host with no link (sendMessage 502 until the 10 s rescan) and answering 502 `launch_failed` — fixed: a foreign link stays open and the failure answers 409 `session_live {holder: host}`.

## Design Notes

- **Guard order (one step).** async: locate → root check → transcript check → registry rescan → socket probe; then sync, no await until `inFlight.add`: roster `live` → `session_live {holder}`; `roster.registryListed(id)` → `plugin`; `isLaunching(id) || links.get(id) || roster.hostView(id)?.held || probe === "live"` → `host`. The host's own socket lock (exit 75) is the last line; `cleanup` must not unlink a socket our child does not own.
- **Warning derivation** (recomputed whenever view/record changes):
  ```ts
  warning = view?.secondWriterPid != null ? "second_writer"
          : view?.continued && record.origin === "plugin" && hostHolds(record) ? "continued_in_hub"
          : null;
  ```
  Reference pid for HL6 = `view.claudePid ?? record.pid`; if both null, no HL6 (the first hook pid is adopted as today).
- **Foreign pid rule.** For `hostHolds(record)`, a hook whose header pid is non-null, ≠ reference pid: `SessionStart` with the pid alive → HL6 set; `SessionEnd` → clear if it is the second writer; every other hook from it only updates `lastActivityAt`/`lastHookAt`. Hooks with no pid header apply as today.
- **Existing repetition.** Do not duplicate `run()` for continue: parameterise it (mode, cwd, hosts origin) so launch and continue share spawn/accept/cleanup.
- **e2e flow** (own project dir `sandbox/e2e/proj-continue` with `.claude/settings.local.json` = `hookSettings(home)`; dev core on `/tmp/ah-e2e-*`, `pollIdleMs/pollBusyMs: 2000`, `model: "haiku"`): launch "Remember the word KIWI. Reply only OK." → wait idle → `sessions.stop` → asleep → `sendMessage` → 409 `session_not_live` → `continue` with the question → same id, holder host, origin hub, reply contains KIWI → `HarnessSession.start({cwd: project, resume: id, extraArgs: ["--model","haiku"]})` (no extra hook settings; the project's own fire) and send "Reply only OK." → `second_writer` ≤ 5 s after its `SessionStart`/poll, host pid still alive → close harness → warning null within poll interval + 5 s → stop host; `afterAll` kills every spawned host and the harness. ≤ 4 short turns.

## Verification

**Commands:**
- `npm run build && npm run typecheck && AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean after the commit.
- `npx biome check .` -- expected: clean.
- `AGENT_HUB_E2E=1 AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npx vitest run --no-file-parallelism e2e/src/continue.e2e.test.ts e2e/src/launch.e2e.test.ts` -- expected: pass against real `claude` (haiku) in the worktree's `sandbox/e2e`; afterwards `pgrep -f agent-hub-host` lists none of the test's hosts and no harness `claude` remains.

## Auto Run Result

Status: built

**Summary.** `sessions.continue` resumes an asleep or ended session (roster or history-only) in a new session host with SDK `resume` in its recorded cwd, after a holder guard whose final check and in-flight reservation are one synchronous step (not live, no registry entry, no live host socket, nothing in flight). `Session.warning` is stored (migration 0005) and derived: `continued_in_hub` for a plugin-origin session a continue host holds, HL6 `second_writer` while another live process runs a host-held session (hooks and poll rows from that process never change pid, liveness or state). Web: "Continue" on history items and in the asleep composer, a continue-only composer for history-only sessions, and a warning banner.

**Files changed.**
- `packages/contract/src/v1/*`, `test/steer-commands.test.ts`, `schema/v1.json` — `sessions.continue` schemas, `session_live`, `SessionWarning`.
- `packages/core/migrations/0005-e02-warning.sql`, `src/store/sessions.ts` (+ tests) — `sessions.warning` column.
- `packages/core/src/domain/roster.ts`, `actuators/message-router.ts` — warning derivation, HL6 (hook, poll, probe, foreign `SessionEnd`), `load` rule, `steer.continue` follows the registry.
- `packages/core/src/actuators/launcher.ts` — `continue()` guard, shared `run()` for launch and continue, cleanup never removes another host's socket.
- `packages/core/src/adapters/host-link/probe.ts` (new), `watch.ts` — socket probe; the stale rule re-checks a launch/continue started during its `ps`.
- `packages/core/src/api/steer-commands.ts`, `body-limits.ts`, `main.ts`, `test/support/{api.ts,fake-host.mjs}` — endpoint and wiring.
- Tests: `roster-warning.test.ts`, `probe.test.ts`, `watch.test.ts`, `test/api/continue.test.ts`, `session-host/test/host.test.ts`, web `api/sessions.test.ts`, `pages/continue.test.tsx`; gated `e2e/src/continue.e2e.test.ts`.
- `packages/web/src/{api/sessions.ts, components/SessionWarning.tsx, pages/HistoryPage.tsx, pages/ConversationPage.tsx, pages/continueFailure.ts, styles.css}` — UI.
- `docs/decisions.md` — build-time calls of story 2.4.

**Review (quick lens, first pass).** 6 findings: patched 3 (medium: watcher stale-socket race with continue; e2e 5 s bound not always asserted; web criterion-2 navigation and panel choice untested); deferred 1 (low: AGENTS.md "start at the project root" wording vs continue's recorded cwd — agent-context file); rejected 2 (false: registry entries outside registered roots never reach `registryListed`; low: a `second_writer` flap needs a poll landing between a foreign `SessionEnd` and that process's exit, and the fix adds a tombstone).

First pass recommended a follow-up (patched medium 3), which ran.

**Review (quick lens, follow-up pass).** 3 findings: patched 2 (medium: the e2e now asserts `second_writer` still shows right before the terminal process closes, so a premature clear fails; low: when another host answers on the socket, its link stays open so roster and links agree, and the answer is 409 `session_live {holder: host}` instead of 502 — covered by a fake-host `ready.pid` test); deferred 1 carried (AGENTS.md wording, not deferred again).

**Follow-up review recommendation: false** (follow-up pass patched: high 0, medium 1, low 1 — no high, so the work has converged).

**Verification.** After the follow-up patches: `npm run build && npm run typecheck && AGENT_HUB_TEST_PORT_OFFSETS=2200-2299 npm test && npm run contract:check` exit 0 (1052 passed, 24 skipped; schema unchanged); `npx biome check .` clean; real-`claude` haiku e2e (`continue.e2e.test.ts` + `launch.e2e.test.ts`, `--no-file-parallelism`) 9/9 — continue accepted in 536 ms, the reply named KIWI, `second_writer` 269 ms after the terminal resume spawned and still shown right before it closed, cleared 38 ms after it exited; no test host or harness `claude` left.

**Residual risks.** HL6's foreign-pid rule is proven for a terminal resume only, not a PhpStorm resume (story 2.7 manual acceptance); that the foreign link stays open on `socket_held` is not directly testable with the fake host; `second_writer` may flap once if a poll lands between a foreign `SessionEnd` and the process exit (rejected low); AGENTS.md wording deferred.
