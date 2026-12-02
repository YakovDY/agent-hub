---
title: 'Doctor and the end-to-end gate prove E01'
type: feature
ticket: '11'
created: '2026-12-02'
status: built
baseline_revision: '0eea19f70211444cc857819b8c6cd5326b49a8c9'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/tickets/story-doctor-and-the-end-to-end-gate-prove-e01.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
warnings: [oversized]
deferred:
  - summary: >-
      Live doctor cannot see a hook field renamed after its old name was recorded: the hook field census is a persisted union per event that never forgets.
    evidence: |-
      packages/core/src/adapters/hook-ingress/census.ts only adds names, persists them in meta.hook_field_census and reloads them at boot; nothing clears them, not even a Claude Code version change. doctor's live hooks.fields checks requiredFields as a subset of the union, so after an update that renames session_id the old name keeps the check passing. --fixture mode (one set per payload) does catch it. Found by the quick review of story 1.11; the union design is story 5's and arch AD-35's. A fix would key the census by Claude Code version or keep per-payload sets since the last core start.
    location: >-
      packages/core/src/adapters/hook-ingress/census.ts; packages/cli/src/commands/doctor.ts liveReport
    severity: medium
---

<intent-contract>

## Intent

**Problem:** E01 has no drift check (`agent-hub doctor` says "not available yet", no `supported-versions.json`, no admin census route) and no pre-ship gate (`e2e/src/run.ts` is a stub that exits 1). Spawned-core tests also race: `main.ts` binds the API before `admin.sock`, so `/api/meta` can answer while the admin socket is missing (connect ENOENT, deferred from story 1.10).

**Approach:** Bind the admin socket before the API listens; add `GET /admin/v1/census` (names only); add `agent-hub doctor [--json] [--fixture <dir>]` in the CLI with pure checks over live or recorded sources; make `npm run e2e` the 14-step scripted gate over the existing harness; add a registry-entry recorder for the user; write the manual acceptance checklist below for the user (hitl).

## Boundaries & Constraints

**Always:**
- The story file's requirements 1–6 are the automated acceptance bar; requirement 7 is the user's manual step (checklist below), recorded as pending in `## Auto Run Result`.
- Doctor exit codes: 0 no `fail` (warnings and skips allowed), 1 any `fail` (drift), 2 doctor itself cannot run (usage, unreadable baseline, unusable fixture dir, unexpected throw).
- Census and doctor carry names only: field and key names, enum values of `kind`/`status` (≤32 printable chars, like `censusValue`), action names, versions. Never paths, titles, prompts, `name` values or tokens in output, logs, the store or fixtures. Raw `claude agents --json` output stays in memory and is dropped after key/value extraction.
- Doctor reads `~/.claude/settings.json` and calls `launchctl print` only when `<stateDir>/install-manifest.json` is a valid manifest; otherwise every install check is `warn` "not installed in this home" and those files are never opened.
- Tests and the e2e gate: temp homes, port 0 or offsets from `AGENT_HUB_PORT_OFFSET` / `AGENT_HUB_TEST_PORT_OFFSETS=1000-1099` (story 2.2 builds in parallel), never 47800/47801, `~/.agent-hub`, `~/Library/LaunchAgents` or a write to `~/.claude/settings.json`; harness cwd only under `<repo>/sandbox/e2e/`; hooks only via `--settings`; gated real-`claude` runs with `--no-file-parallelism`.
- No new runtime dependencies. Contract changes are additive and outside `v1Schemas` (`schema/v1.json` unchanged).

**Never:**
- Change transition rows, cadence, reconcile or metrics behaviour of stories 1–10 (a failing gate step is reported, not patched around); doctor checks for E02–E04 signals; a schema migration or new config key.
- Run the real `agent-hub install`/`uninstall`, touch the real `~/.agent-hub`, LaunchAgents, ports 47800/47801 or the real Swttch registry from an agent run (the recorder is the user's step).
- Keep or print anything from a Swttch registry entry outside the agent-hub checkout.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Versions supported | claude 2.1.333, Swttch 0.39.1 | `versions` pass | — |
| Other version | claude 2.1.400 or Swttch version null | `versions` warn ("unknown" for null); other checks still run | — |
| Row missing required key | a row/key set without `cwd`, `kind` or `startedAt` | agents check fail naming the key | exit 1 |
| Unknown row key / value | key `foo`, `status: "blocked"`, `kind: "sdk"` | warn naming it | — |
| Census rows absent | core polled nothing yet / empty list | agents census warn "not observed" | — |
| Hook field missing | an event's field set lacks a `requiredFields` name | fail `<Event>: missing <field>` | exit 1 |
| Event never seen | no field set for an `events.json` event | warn `<Event>: not observed` | — |
| Swttch actions | backend without `answer_tool` | warn naming E03; none answered → warn with `health.swttch` | — |
| SDK history | first root has a session | pass when keys hold `sessionId, summary, lastModified`, else fail | no project / no session → warn; SDK throw → fail |
| Core down (live) | no `admin.sock` / refused | `core` check fail "not reachable over admin.sock" | exit 1 |
| Installed home | manifest valid | block equals `events.json`, `launchctl print` 0, plist node path exists, `/api/meta` 200, shim `X_OK` → pass each, else fail | — |
| Dev/e2e home | no or invalid manifest | install checks warn, settings/launchctl untouched | — |
| `--fixture` drift | `session_id` renamed in one `SessionStart` payload | exit 1, output names `SessionStart` and `session_id` | — |
| `--fixture` unusable | missing dir, none of the known files, invalid JSON | message on stderr | exit 2 |
| Bad args | unknown flag, `--fixture` without dir | usage on stderr | exit 2 |
| Admin before API | core boot | `admin.sock` listens before the first `/api/meta` 200 | API bind fail closes admin and unlinks the socket |
| Registry recorder | entries inside and outside the checkout | writes only the newest entry whose `workingDir` is the checkout or under it, token/argv1 replaced; others never printed | none inside → exit 1, file untouched |

</intent-contract>

## Code Map

Baseline `0eea19f` (E01 1.1–1.10, E02 2.1). Earlier seams still hold: `applyAndCommit`, `Roster`, `EventBus`, `Reconciler`, `createTestApi`, spawned core `test/support/core-process.ts`, e2e `startDevCore`/`HubClient`/`HarnessSession`/`hookSettings`/`e2eDir`.

- `packages/core/src/main.ts` -- boot. Currently API `listen` then `listenAdmin` (~line 470–505). Reorder: build API, `listenAdmin`, then `api.listen`; the API-bind failure path also closes admin and `removeSocketFile`. Hoist `new HookCensus(db, log)` (sink, ~line 262) to a const for the census. Header comment and step comments follow the new order. `admin` gets `census` deps.
- `packages/core/src/api/admin.ts` -- `AdminContext`, `buildAdmin`; add `census?: () => Promise<AdminCensus>` and the route (404 when absent is fine for tests that omit it).
- `packages/core/src/adapters/hook-ingress/census.ts` -- `HookCensus.toJSON()` is the hook field union per event.
- `packages/core/src/adapters/agents-poller/{row.ts,poller.ts}` -- `parseAgentsJson` (row.ts:41), `AgentsPoller.signalOf` (poller.ts ~line 418). Add key-set capture; poller exposes `lastRowKeys`.
- `packages/core/src/domain/roster.ts` -- `unknownStatusCensus` (line 299), `health.swttch`.
- `packages/core/src/adapters/swttch/registry.ts` -- `BackendCapabilities` (line 67); main stores `{backends}` in meta `swttch_capabilities` (main.ts `onCapabilities`).
- `packages/core/src/adapters/transcript/history.ts` -- `ListSessionsFn`, private `lazySdkListSessions`; add the keys read here (AD-7: only this adapter calls the SDK).
- `packages/core/src/store/projects.ts` -- `listProjects(db)` for the first root.
- `packages/contract/src/{index.ts,v1/admin.ts}` -- admin shapes live here (not in `v1Schemas`).
- `packages/cli/src/{main.ts,io.ts,admin-client.ts}` -- dispatcher (`LATER` set holds `doctor`), `Exit`, `adminRequest`/`CoreUnreachableError`.
- `packages/cli/src/install/{context.ts,settings-block.ts,manifest.ts,launchd.ts,preflight.ts,plist.ts}` -- reuse `installPaths`, `readInstallConfig` (claudeBin, apiPort), `readEvents`, `buildBlock`/`isAgentHubGroup`, `readManifest`, `launchctl`/`serviceTarget`, `fetchMeta`. `InstallContext` is the test seam (temp `HOME`, stub `launchctl`, fake `claude`).
- `packages/cli/test/{install-support.ts,support.ts}` -- `createTempHome` (stub launchctl exits 0 except `bootout`; fake `claude --version` prints `2.1.333 (Claude Code)`, `agents` prints `[]`), scripted `Io`.
- `packages/core/fixtures/claude-2.1.333/{agents-json.json,hooks.json,list-sessions.json}`, `swttch-0.39.1/{capabilities.json,registry-entry.json}` -- fixture formats doctor `--fixture` reads (hooks: `{claudeVersion, sequences[].hooks[].payload}`; list-sessions: `{dirs[].sessions[]}`).
- `e2e/src/{harness.ts,support/*.ts}` -- `HarnessSession.start({cwd, settingsPath, resume, replayUserMessages, extraArgs, onPermission})`, `startDevCore(config, {offset, reuse, env})` (reuse ignores `config`: rewrite `<home>/config.json` before a reuse restart), `HubClient.pair/signIn/snapshot/command/events`, `adminRequest`, `hookSettings`, `writeHarnessSettings`, `e2eDir`, `assertUnderE2e`.
- `e2e/src/{recovery,swttch,hooks,history,metrics,roster}.e2e.test.ts` -- proven patterns to lift into the gate: settle loops, `userText` audit, closed-port registry entry, core-down silence, `hook_received` log pairing, history read `GET /api/v1/projects/:id/history`, `devices.revoke` → close 4403 (`packages/core/test/auth-e2e.test.ts:150`).
- `packages/core/test/{boot.test.ts,support/core-process.ts}` -- spawned-core helpers (`startCore`, `freeOffset`, `adminRequest`); boot test "admin.sock is a regular file" must keep passing.

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/src/main.ts`, `packages/core/test/boot.test.ts` -- admin socket before API (architect decision, binding); new spawned-core test: poll `/api/meta` every ≤10 ms; at the first 200, `GET /admin/v1/status` over `admin.sock` succeeds (no ENOENT); run it on 3 consecutive boots in one test -- deferred race.
- [x] `packages/contract/src/signals/agent-row.ts`, `packages/contract/src/index.ts`, `packages/core/src/adapters/agents-poller/row.ts` -- move the `AgentRow` zod schema to the contract unchanged; export `AGENT_ROW_REQUIRED_KEYS` (`cwd, kind, startedAt`), `AGENT_ROW_KNOWN_KEYS`, `AGENT_ROW_KNOWN_VALUES` (`kind: interactive, background`; `status: busy, waiting, idle`); `row.ts` re-exports it; `parseAgentsJson` also returns `keySets` (distinct sorted key arrays of every object item, valid or not; ≤32 sets, ≤64 keys, names ≤64 chars) -- req 1, 4.
- [x] `packages/core/src/adapters/agents-poller/poller.ts` -- `lastRowKeys: {at: number; keySets: string[][]} | null`, set on every parsed poll (scheduled and `pollNow`) -- req 4.
- [x] `packages/core/src/adapters/transcript/history.ts` (+ `index.ts`) -- `sessionKeys(dir, listSessions?)`: `listSessions({dir, limit: 1})`, returns the first item's top-level keys or null when empty; `ListSessionsFn` options gain optional `limit`, `includeWorktrees` optional -- req 1, 4.
- [x] `packages/contract/src/v1/admin.ts` -- `AdminCensus` per Design Notes; exported, not in `v1Schemas` -- req 4.
- [x] `packages/core/src/api/census.ts`, `api/admin.ts`, `main.ts` -- `buildCensus(deps)` and `GET /admin/v1/census` (wiring per Code Map; SDK call with a 5 s timeout, failure → `history.status: "failing"` logged by code only) -- req 4.
- [x] `packages/core/src/adapters/supported-versions.json` -- `{"claude": ["2.1.333"], "swttch": ["0.39.1"]}` -- req 1.
- [x] `packages/cli/src/doctor/{report.ts,checks.ts,sources.ts,fixture.ts}`, `packages/cli/src/commands/doctor.ts`, `packages/cli/src/main.ts`, `packages/cli/src/install/context.ts`, `packages/cli/package.json` -- doctor per Design Notes; `InstallContext.supportedVersionsPath`; USAGE lists `doctor [--json] [--fixture <dir>]`; drop the `LATER` set; package description -- req 1–3.
- [x] `packages/cli/test/doctor.test.ts` (+ `packages/core/test/api/census.test.ts`, `packages/core/src/api/census.test.ts`, row/poller/history test additions) -- every I/O matrix row: pure checks with inline inputs; live mode against a fake admin server on a temp Unix socket serving canned census JSON plus fake `claude` (versions, rows with unknown key/value, missing key); installed temp home made by `installCommand` with the stub `launchctl` (pass) and broken variants (block edited, plist node path missing, shim not executable, launchctl print failing, no core → meta fail); dev home with no manifest never opens `settings.json` (assert via a settings file made unreadable, mode 000); `--fixture` over a copy of the repo fixtures passes (exit 0) and with `session_id` renamed in one payload exits 1 naming both; exit 2 cases; `--json` parses to the same checks; census route via `buildAdmin(...).inject` holds only names -- req 1–4.
- [x] `e2e/src/support/hub-client.ts` -- `EventStream.closed: Promise<{code, reason}>` -- req 5 step 11.
- [x] `e2e/src/gate/{report.ts,checks.ts}`, `e2e/src/gate/checks.test.ts`, `e2e/src/run.ts` -- the gate per Design Notes; pure helpers unit-tested (step report and exit code, user-message audit, hook gap pairing and median/max, porcelain compare, fixture drift copy) -- req 5, 6.
- [x] `e2e/src/record-registry-entry.ts`, `e2e/src/fixture-filter.ts` (`scrubRegistryEntry`), `e2e/src/fixture-filter.test.ts`, `packages/core/src/adapters/swttch/registry.test.ts` -- recorder for the user's manual step; a test that parses `registry-entry.recorded.json` with `parseEntry` (after `$REPO` → a temp root) and compares its key set with the synthetic fixture's, skipped while the file is absent -- req 7 (tooling).
- [x] `docs/decisions.md` -- entry "Doctor and the end-to-end gate: build-time calls (E01 story 11)" with the Design Notes decisions.

**Acceptance Criteria:**
- Given the repo, when `npm run build`, `npm run typecheck`, `AGENT_HUB_TEST_PORT_OFFSETS=1000-1099 npm test`, `npm run contract:check` and `npx biome check packages e2e scripts docs` run, then all pass and `packages/contract/schema/v1.json` is unchanged.
- Given a dev core in a temp home, when `AGENT_HUB_HOME=<home> node --conditions=development packages/cli/src/main.ts doctor --json` runs, then it exits 0, every signal check is pass or warn and every install check is warn.
- Given `AGENT_HUB_TEST_PORT_OFFSETS=1000-1099`, when `npm run e2e` runs on this Mac, then all 14 steps report PASS, the ended path line says how it was covered, the turn count (≤8) and the hook dispatch gap are printed, and the exit code is 0.

## Implementation Notes

- The new boot test ("admin.sock answers as soon as /api/meta first does", 3 boots, 5 ms polls) passes on the new order; it also passed once against the baseline `main.ts`, because the old race window is sub-millisecond. It guards the order but cannot reliably reproduce the old race.
- `boot.test.ts` now takes its port offset from `test/support/core-process.ts` (honours `AGENT_HUB_TEST_PORT_OFFSETS`) instead of its own picker.
- Doctor reads `events.json` `requiredFields` through its own reader (`readEventFields`); the installer's `readEvents` is unchanged and still used for the block comparison.
- Doctor stderr cuts a `config.json` path to its file name (names-only rule); an admin socket error other than an HTTP status (e.g. a socket path too long to connect) counts as "not reachable over admin.sock".
- The gate's user-message audit skips the CLI's own echo of a local slash command (`<command-name>`, `<local-command-stdout>` …), since step 5 sends `/clear`.
- In the first full gate run `/clear` did end C as `ended/clear` within 5 s, so OQ-E01-4 is answered "producible" for Claude Code 2.1.333 in stream-json mode.

- Verification (orchestrator): added a boot test for the API-bind failure path (matrix row "API bind fail closes admin and unlinks the socket") and a recorder test for "no entry inside the checkout → exit 1, nothing written or printed".
- Review patches: doctor now runs `AgentRow.safeParse` on live and fixture rows and fails naming the field (never the value); the core logs `admin_listening` after `listenAdmin`, and the API-port-taken boot test asserts it precedes `api_bind_failed`, which pins the admin-first order; `sessionKeys` passes `includeWorktrees: false`; the config path is cut by its exact string; gate step 13 requires `FAIL hooks.fields` and the line `SessionStart: missing session_id`.
- The story-1.10 deferred admin-socket race is resolved by the reorder (see the story 1.10 plan's `deferred`).

## Auto Run Result

Status: built

**Summary.** E01's drift check and pre-ship gate. The core binds `admin.sock` before the API port (architect decision; fixes the spawned-core ENOENT race deferred from story 1.10) and serves `GET /admin/v1/census` (hook field names, last poll row key sets, unmapped statuses, Swttch actions/versions, SDK `listSessions` keys; names only). `agent-hub doctor [--json] [--fixture <dir>]` checks versions against `supported-versions.json`, rows against the contract's `AgentRow`, hook fields against `events.json` `requiredFields`, Swttch actions, SDK keys and, only on an installed home, the install (exit 0/1/2). `npm run e2e` runs the arch-epic's 14 steps against a dev core in a temp home with harness sessions under `sandbox/e2e/`. `e2e/src/record-registry-entry.ts` is the tool for the user's registry-entry step.

**Files changed.**
- `packages/core/src/main.ts`: admin socket first, `admin_listening` log, census wiring.
- `packages/core/src/api/{census.ts,admin.ts}` (+ tests): census builder and route.
- `packages/core/src/adapters/agents-poller/{row.ts,poller.ts}`, `transcript/{history.ts,index.ts}`, `supported-versions.json`: key sets, `lastRowKeys`, `sessionKeys`, version baseline.
- `packages/contract/src/{signals/agent-row.ts,index.ts,v1/admin.ts,v1/index.ts}`: `AgentRow` moved unchanged plus key/value lists; `AdminCensus` (not in `v1Schemas`).
- `packages/cli/src/{doctor/*,commands/doctor.ts,main.ts,install/context.ts}`, `packages/cli/package.json` (+ `test/doctor.test.ts`): doctor.
- `e2e/src/{run.ts,gate/*,record-registry-entry.ts,fixture-filter.ts,support/hub-client.ts}` (+ tests): the gate, recorder, `closed` on the event stream.
- `packages/core/test/boot.test.ts`, `packages/core/src/adapters/swttch/registry.test.ts`: boot-order tests, recorded-entry test (skipped until recorded).
- `docs/decisions.md`: "Doctor and the end-to-end gate: build-time calls (E01 story 11)".

**Review findings.** One quick pass, 7 findings: 5 patched (medium 1: rows were not validated against `AgentRow` values; low 4: admin-first order not pinned by a test, config path scrub with spaces, SDK keys read included outside worktrees, weak gate step-13 assertion), 1 deferred (medium: the persisted hook field census is a union that never forgets, so live doctor cannot see a field renamed after its old name was recorded), 1 rejected (low: the 64-key cut could hide a required key; rows hold ~8 keys, so nobody meets it).

**Follow-up review recommended:** false (patched: high 0, medium 1, low 4).

**Verification.** All with `AGENT_HUB_TEST_PORT_OFFSETS=1000-1099` and temp homes, after the patches: `npm run build`, `npm run typecheck` exit 0; `npx vitest run` 750 passed, 10 skipped; `npm run contract:check` "schema unchanged"; `npx biome check packages e2e scripts docs` clean. `npm run e2e` (real `claude` 2.1.333): 14 PASS, exit 0, 85 s; ended path covered by the harness (`/clear` → `ended`/`clear`, answering OQ-E01-4); 6 messages sent (≤8); hook gap n 6, median 18 ms, max 28 ms. Live doctor in the dev home: no fail, all `install.*` warn; warnings: Swttch version unknown, PostToolUseFailure/PermissionDenied/Notification/StopFailure not observed, no Swttch backend. Matrix audit: every row has a passing test.

**Pending for the user (requirement 7, hitl).** The Manual Acceptance Checklist at the end of this plan: real `agent-hub install`, pairing in a visible Chrome, two PhpStorm chats, `doctor` exit 0 on the installed hub, the real Swttch registry entry (`e2e/src/record-registry-entry.ts`), sleep/wake, login, a 10-minute run, `agent-hub uninstall` with an empty settings diff, client project status unchanged. Not run by the agent; results go in the checklist table.

**Residual risks.**
- Deferred: the hook field census is a persisted union (story 5 design), so live drift of a renamed hook field shows only in `--fixture` mode or on a fresh home.
- Live doctor and gate step 13 read the real `claude agents --json`; a row from any session on the Mac that breaks `AgentRow` fails them (drift by design).
- The "admin answers at first /api/meta" boot test cannot reproduce the sub-millisecond old race; the order is pinned by the `admin_listening` log order instead.
- The Swttch version is unknown on 0.39.1 (the reply has none), so doctor always warns on it (OQ-E01-5).

## Plan Change Log

## Review Triage Log

### 2026-12-02 — Review pass
- verdicts: 7 findings — high 0, medium 2, low 5, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` Doctor compared only key names and `kind`/`status`, never row values against `AgentRow`, so a type change (e.g. `startedAt` as a string) passed while the poller dropped every row — confirmed in `checks.ts` `rowFindings`; fixed: `rowCensusOf` runs `AgentRow.safeParse` and doctor fails `row field <name> does not match AgentRow` (names only); new test.
  - `[medium]` `[defer]` Live `hooks.fields` checks the persisted union census, which only grows, so a field renamed after the old name was seen still passes — confirmed in `hook-ingress/census.ts` (story 5 design, arch AD-35 "union … persisted"); changing census semantics is not a trivial patch; deferred.
  - `[low]` `[patch]` No test pinned the admin-first order (both boot tests also pass on the old order) — confirmed; fixed: `main.ts` logs `admin_listening` after `listenAdmin`, and the API-port-taken test asserts it precedes `api_bind_failed`.
  - `[low]` `[reject]` Cutting key sets to 64 names before the required-key check could hide `startedAt` — real only for rows with more than 64 keys (rows hold ~8–10); the fix adds branching for a case nobody meets.
  - `[low]` `[patch]` The config-path scrub `\S*/config.json` leaks the part of a path before a space — confirmed; fixed: the exact `installPaths(ctx).config` string is replaced; new test with a spaced `AGENT_HUB_HOME`.
  - `[low]` `[patch]` `sessionKeys` called `listSessions` with the SDK default `includeWorktrees: true`, reading worktrees outside the root against the 2026-12-01 history decision — confirmed; fixed: `includeWorktrees: false`, tests updated.
  - `[low]` `[patch]` Gate step 13 accepted any exit 1 whose output mentioned both words — confirmed in `run.ts`; fixed: requires a `FAIL hooks.fields` line and `SessionStart: missing session_id`.

## Design Notes

- **Admin first (decision).** Order: hook ingress → reconcile → build API → `listenAdmin` → `api.listen`. Before the API binds, the admin `apiPort` getter returns the configured port (equal to the bound one unless `apiPort` is 0, which only in-process tests use); acceptable, since a caller learns the core is up from either listener.
- **`AdminCensus`:**
  ```ts
  { hookFields: Record<string, string[]>,                 // HookCensus.toJSON()
    poll: { at: Time | null, rowKeySets: string[][], unknownStatuses: string[] },
    swttch: { health: "ok"|"absent"|"failing"|"disabled", backends: { actions: string[], version: string | null }[] },
    history: { status: "ok"|"no_project"|"empty"|"failing", keys: string[] } }
  ```
  Backends come from meta `swttch_capabilities` (`ownerPid`, `checkedAt` dropped). History uses the first row of `listProjects`.
- **Doctor model.** `Check = {id, title, status: "pass"|"warn"|"fail"|"skip", details: string[]}`; `DoctorReport = {mode: "live"|"fixture", exitCode, checks}`. Checks, in order: `versions`, `core` (live only), `agents.live` / `agents.fixture`, `agents.census` (live), `hooks.fields`, `swttch.capabilities`, `history.sdk`, `install.block`, `install.launchagent`, `install.node`, `install.meta`, `install.shim` (fixture mode: install checks `skip`). Hook fields take `Record<event, string[][]>` field sets: live = one set (the census union) per event, fixture = one set per payload, so a rename in a single payload is drift. Missing Swttch actions name epics: `send_message` E02, `interrupt` E02, `answer_tool` E03, `activity` E04. Text output: `PASS|WARN|FAIL|SKIP  <id>  <title>` plus indented details, then `doctor: <n> failed, <n> warnings` ; `--json` prints the `DoctorReport`.
- **Fixture dir.** Known files, each optional: `hooks.json` (payload field sets, `claudeVersion`), `agents-json.json` (rows), `list-sessions.json` (first session of the first dir with sessions), `capabilities.json` (`actions`, `version`), `versions.json` (`{claude?, swttch?}` overrides). A missing file makes its check warn "not in fixture"; none present → exit 2.
- **Gate (`e2e/src/run.ts`).** Exits 2 unless `AGENT_HUB_E2E=1`. Offset: `AGENT_HUB_PORT_OFFSET` if set (non-zero), else `startDevCore`'s picker (honours `AGENT_HUB_TEST_PORT_OFFSETS`). Every harness session uses `--replay-user-messages`; proj-a also `--include-hook-events`. Steps run in order; the first failure stops the remaining steps ("not run"), cleanup always runs (close sessions, stop core, remove temp dirs and files the turns made), step 14 is always evaluated. Steps:
  1. Set up: `git status --porcelain` baseline; dev core, temp home, empty temp `swttch.registryDir`.
  2. Pair a `HubClient`; assert `/admin/v1/census` answers.
  3. `e2eDir("proj-a"|"proj-b"|"outside")`; register the first two.
  4. Start A, B, O idle (no turn): A and B appear ≤5 s live/idle; O never appears (checked on every snapshot of the run and in `hub.db`: no `sessions` row, id absent from db+wal bytes at the end).
  5. A: `touch` via Bash (turn 1): `waiting`/`permission_prompt` ≤5 s of the harness prompt, allow after 3 s, then `working`, `idle`; B: one "reply ok" turn (turn 2). Ended path (OQ-E01-4): C in proj-b sends `/clear` (no model turn); pass when C's id reaches `ended`/`clear` ≤5 s, else report "not producible; covered by story 7's reducer tests" (not a failure). Print the hook gap: per event, i-th `system/hook_started` arrival vs i-th `hook_received.receivedAt` of A; median and max.
  6. Close A's stdin: `asleep`/`other`; resume A (`--resume`, new PID): one row, same id, live `idle|working`.
  7. `kill -9`, restart on the same home/offset: A, B live and right ≤5 s after `upAt`; clock jump 60 s → `resync` (`reason: reconcile`), statuses right ≤5 s.
  8. Close B: `asleep`; `sessions.remove` → gone from snapshot; history lists it `removed` with title and last activity; resume B → back in the snapshot.
  9. Stop; config `registryDir` → a new empty temp dir; restart: `health.swttch=absent`; new session D in proj-a appears ≤5 s and walks `waiting`→`working`→`idle` (turn 3). Stop; config → a temp dir; restart; start E in proj-a, write `<pid>.json` with `owner.pid = process.pid` and a closed `control.port`: `health.swttch=failing`, E `holder=plugin`, same walk (turn 4).
  10. Stop the core; one turn in proj-a with `--include-hook-events` (turn 5): no `hook_response` with `outcome: error`, no hook notice (hooks.e2e rule); restart.
  11. Unauthenticated `GET /api/v1/snapshot` → 401; pair client 2; client 2 drops its socket, client 2 recolours proj-b, reconnects with `resume` → replay (`ready.replayed ≥ 1`), no `resync`; client 2 revokes client 1 → client 1's socket closes 4403.
  12. Weekly read: a `hook:*` and a `poll` freshness row, `waits.count ≥ 1`, ≥1 hourly load row (the first core runs ≥65 s before step 7's kill; wait if needed).
  13. Copy the repo fixtures (claude-2.1.333 files + swttch `capabilities.json`) to a temp dir, rename `session_id` in one `SessionStart` payload: `doctor --fixture` exits 1 naming both; live `doctor --json` with `AGENT_HUB_HOME=<dev home>` exits 0, no `fail`, all `install.*` warn. Doctor runs from source: `node --conditions=development packages/cli/src/main.ts`.
  14. Porcelain equals step 1's; total `sent` ≤ 8, printed.
- **Recorder.** `node --conditions=development e2e/src/record-registry-entry.ts [--registry-dir <dir>]` (default `~/.claude-code-gui/cli-registry`); keeps entries whose `workingDir` realpath is `REPO_ROOT` or under it; newest by `startedAt`; `control.token` → `<token>`, `owner.argv1` → `<argv1>`, `workingDir` → `$REPO` + rest, values of unknown keys → `<redacted>`; writes `packages/core/fixtures/swttch-0.39.1/registry-entry.recorded.json`; prints only the written path and key names.
- Reuse the install helpers rather than re-implementing block comparison: equality = for each `events.json` event exactly one agent-hub group equal (deep) to `buildBlock`'s, and no agent-hub group under other events.

## Verification

**Commands:**
- `npm run build && npm run typecheck && AGENT_HUB_TEST_PORT_OFFSETS=1000-1099 npm test && npm run contract:check` -- expected: all exit 0; `git diff --stat packages/contract/schema` empty.
- `npx biome check packages e2e scripts docs` -- expected: clean.
- `AGENT_HUB_TEST_PORT_OFFSETS=1000-1099 npx vitest run packages/cli/test/doctor.test.ts packages/core/test/api/census.test.ts packages/core/src/api packages/core/test/boot.test.ts e2e/src/gate packages/core/src/adapters` -- expected: pass.
- `AGENT_HUB_TEST_PORT_OFFSETS=1000-1099 npm run e2e` -- expected: exit 0, 14 PASS lines, turns ≤8, gap printed.

## Manual Acceptance Checklist (user, requirement 7)

Run once on this Mac after merging, from the main checkout, in a terminal. Record each result in the table.

1. `npm ci && npm run build`. Save the settings: `cp ~/.claude/settings.json ~/settings.before.json` (note if it is absent).
2. In each of the two client projects you will register, run `git status --porcelain > ~/<name>.before.txt`.
3. `packages/cli/bin/agent-hub install`, read the plan, answer `y`. Then `agent-hub pair`; open the printed URL in a visible Chrome window, pair as "Mac sidebar".
4. In the sidebar Settings, register the two client project roots.
5. Open a PhpStorm (Swttch) chat in each project: both appear within 5 s with the right state; a prompt that asks permission shows waiting, then working, then idle.
6. `agent-hub doctor; echo $?` → 0.
7. Open a Swttch chat on agent-hub itself, then `node --conditions=development e2e/src/record-registry-entry.ts`; check the file shows `<token>`; commit it.
8. Sleep the Mac for at least a minute, wake it: statuses right within 5 s of wake; no agent received a message.
9. Log out and back in: the core starts by itself; statuses right within 5 s of it being up.
10. Leave the hub running for 10 minutes beside real work; then open `/metrics` and note the hour's CPU (self + poll) and RSS.
11. `agent-hub uninstall`, then `diff ~/settings.before.json ~/.claude/settings.json` → empty (or the file absent again).
12. In each client project, `git status --porcelain | diff ~/<name>.before.txt -` → empty.

| Step | Result (pass/fail, notes) |
|---|---|
| 5 two chats ≤5 s | pending |
| 6 doctor exit 0 | pending |
| 7 registry entry recorded | pending |
| 8 sleep/wake ≤5 s | pending |
| 9 login ≤5 s | pending |
| 10 10-minute run | pending |
| 11 settings diff empty | pending |
| 12 client git status unchanged | pending |
