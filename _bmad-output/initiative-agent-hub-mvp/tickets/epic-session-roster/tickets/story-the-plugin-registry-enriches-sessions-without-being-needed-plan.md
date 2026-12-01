---
title: 'The plugin registry enriches sessions without being needed'
type: feature
ticket: '8'
created: '2026-12-01'
status: built
baseline_revision: '0964d518d319a9c153b2f1e8625836b72d6f74c5'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/tickets/story-the-plugin-registry-enriches-sessions-without-being-needed.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The roster never learns which sessions the Swttch plugin holds: `origin` is never `plugin`, `holder` is always `none`, `health.swttch` is a constant `absent`, and the process probe has no CPU sampling for E04.

**Approach:** Add `adapters/swttch` (watch + periodic rescan of `swttch.registryDir`, drop entries outside registered roots, keep control tokens in adapter memory, call only the `capabilities` route per backend) feeding a new `registry` signal into the roster reducer, which sets `holder`, upgrades `origin`, and owns `health.swttch`; extend `adapters/process-probe` with one `ps -A -o pid=,ppid=,time=` per tick giving per-session process-tree CPU kept in memory.

## Boundaries & Constraints

**Always:**
- Only `adapters/swttch` reads the registry dir and calls `POST http://127.0.0.1:<control.port>/internal/session-control` (header `x-ccg-token`), and only with body `{"sessionId": <an admitted entry's sessionId>, "action": "capabilities"}`. No other action, route or method (C6, story criterion 3).
- Entries whose `workingDir` is not equal to or under a registered root (realpath, same `Membership.admit` rule) are dropped inside the adapter in the same scan: never in a signal, the store, a log line, an event, the snapshot, a fixture or a capabilities call.
- Control tokens live only in adapter memory: never in a `Signal`, `hub.db`, logs, events, snapshot or fixtures (fixtures hold `"<token>"`).
- Discovery and state never depend on the registry: every degrade (dir missing/empty, unreadable entry, failing route, `enabled: false`) leaves stories 4–5 behaviour unchanged except `origin`, `holder`, `health.swttch`.
- `swttch.enabled: false` → the dir is never read or watched; `health.swttch = disabled` from start.
- Tests use synthetic entries built to the 0.39.1 schema, ephemeral ports or `AGENT_HUB_PORT_OFFSET` 1800–1899, temp homes and temp registry dirs only; never `~/.claude/settings.json`, `~/.agent-hub`, ports 47800/47801. Content-free logs (ids, counts, codes only).

**Never:**
- Any Swttch action other than `capabilities` (E02/E03); writing to any CLI; touching the liveness rule of story 4's probe (`isAlive`, X1, X2 thresholds).
- Reconcile on start/wake, tombstones, H15 (story 1.7 — only expose `rescan()` and the probe's `tick()`/`sampleCpu()` for it); doctor and the admin `census` route (story 1.11); installer (1.6); remove/history (1.9); metrics freshness for `registry` (1.10).
- Putting CPU numbers in the API, contract, events or store.
- Reading `~/.claude/sessions/*.json`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Plugin session discovered | entry `{pid: P, sessionId, workingDir: <root>/sub, owner.pid alive, control}`, P alive; poll row pid P | P1 creates with `origin=plugin`, `holder=plugin`; one capabilities call for that backend; `health.swttch=ok`; `meta.swttch_capabilities` holds action names | — |
| Late entry | live session `origin=cli`, entry for its PID appears | within 5 s (watch, else rescan): `holder=plugin`, `origin=plugin`, `session.updated` | — |
| Hook-first session | `origin=unknown` (H1/H3), entry for its PID | `origin=plugin`, `holder=plugin` | — |
| Entry removed | file deleted (or CLI/owner PID dead) | `holder=none` within 5 s, `origin` stays `plugin` | — |
| Session not live | entry matches a not-live session | `holder=none` | — |
| Missing dir | `ENOENT` on readdir | `health.swttch=absent` + `health.updated`; holders `none`; discovery unchanged | rescan keeps trying; watch starts when dir appears |
| Empty dir | no `*.json` | `absent` | — |
| Unreadable/invalid entry | bad JSON or schema (pid int >1, sessionId string, owner object) on two scans in a row | `failing` | one bad read is ignored (plugin writes non-atomically) |
| Closed control port / non-2xx / bad reply / timeout 2 s | admitted backend | `failing`; holder still follows the entry | retry that backend ≥30 s later or when its port/token changes |
| Foreign entry | `workingDir` outside every root | dropped; no capabilities call; no trace anywhere | — |
| Disabled | `swttch.enabled=false` | `disabled`, dir never read/watched, holders `none` | — |
| No project registered | roots empty | no read; health unchanged | — |
| CPU sample | probe tick, live PIDs | one `ps` call; `treeCpuMs(pid)` = CPU of pid + all descendants | `ps` failure/timeout: keep previous sample, log `ps_failed {code}` |

</intent-contract>

## Code Map

Baseline `0964d51`. Stories 4 and 5 plans' Code Map and Design Notes still hold (signals seam, `applyAndCommit`, `Roster.finish` events, `createTestApi`, spawned-core support, e2e harness/hub client/dev core).

- `packages/core/src/domain/signals.ts` -- add `RegistrySignal {kind:"registry"; entries: RegistryEntry[]; swttch: Health["swttch"]; at: Stamp}`, `RegistryEntry {pid; sessionId; ownerPid}` (no token, no workingDir) to `Signal`.
- `packages/core/src/domain/roster.ts` -- `apply` switch: add `registry`. Keep `registryPids: Map<pid, sessionId>` + `registrySessionIds` from the last signal and `swttch` health (start `DEFAULT_HEALTH.swttch`). `health` getter returns it. `discover` (P1) and `followRow` (P4) and `createFromHook` (H1/H3) use a shared holder/origin helper. `gone()` sets `holder=none`. Changes via existing `touch`/`finish`; a health change pushes `{kind:"health"}`.
- `packages/core/src/domain/roster-sink.ts` -- `health_changed` log: add `swttch`.
- `packages/core/src/domain/membership.ts` -- reuse `Membership.admit(cwd, roots)` in the adapter (its own instance).
- `packages/core/src/adapters/swttch/` (new) -- `entry.ts` (zod schema of the 0.39.1 entry: `pid`, `sessionId`, `workingDir`, `startedAt`, `owner {pid, argv1}`, optional `control {port, token}`, passthrough ignored), `registry.ts` (`SwttchRegistry` class: `start()`, `stop()`, `rescan(): Promise<RegistrySignal>`, fs.watch with ~100 ms debounce, rescan every `REGISTRY_RESCAN_MS = 3000`, single-flight, injected `readDir/readFile/isAlive/fetch/clock/timers`, `onSignal`, `onCapabilities(backends)`, `roots()`), `capabilities.ts` (request + zod reply `{ok?, actions: string[], version?: string}`; names bounded ≤64 chars, ≤64 items).
- `packages/core/src/adapters/process-probe.ts` -- add `ps` sampling: `parsePsTime`, `treeCpu(psRows, pids)`, `ProcessProbe.sampleCpu()` (async, single-flight, `execFile("ps", ["-A","-o","pid=,ppid=,time="])`, timeout 5 s, skipped with no live PIDs), `treeCpuMs(pid): number | null`, `cpuSampledAt`; the 10 s tick triggers it after `tick()`; injected runner for tests. `isAlive` and `tick()` unchanged.
- `packages/core/src/config.ts` -- `swttch.enabled/registryDir` already parsed; nothing to add.
- `packages/core/src/main.ts` -- "Step: schedulers": create `SwttchRegistry` (enabled flag, dir, `roots`, `onSignal: applyAndCommit(sink, …)`, `onCapabilities: setMeta(db, "swttch_capabilities", JSON)`), start before the poller; stop in `shutdown`; add to `Running`.
- `packages/core/src/store/db.ts` -- `setMeta`/`getMeta` (key `swttch_capabilities` is in the arch-epic list; no migration).
- `packages/core/test/support/core-process.ts`, `e2e/src/support/dev-core.ts` -- `freeOffset()`: honour optional `AGENT_HUB_TEST_PORT_OFFSETS="<min>-<max>"` (even offsets in range, still bind-checked); default unchanged.
- `packages/core/test/poll-e2e.test.ts` -- model for a spawned-core test with a fake `claudeBin` and a sandbox root.
- `e2e/src/{harness.ts,support/hook-settings.ts,support/hub-client.ts,hooks.e2e.test.ts}` -- model for the gated harness check.
- `docs/decisions.md` -- new entry at the top.

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/src/domain/signals.ts`, `packages/core/src/domain/roster.ts`, `packages/core/src/domain/roster-sink.ts` -- registry signal and reducer handling per Design Notes -- criteria 1, 2, 4.
- [x] `packages/core/src/adapters/swttch/{entry,capabilities,registry}.ts` -- adapter per Design Notes -- criteria 2–6.
- [x] `packages/core/src/adapters/process-probe.ts` -- `ps` process-tree CPU -- criterion 7.
- [x] `packages/core/src/main.ts` -- wiring, shutdown -- criteria 1–4.
- [x] `packages/core/fixtures/swttch-0.39.1/{registry-entry.json,capabilities.json}` -- synthetic entry built to the 0.39.1 writer (`$SANDBOX/...` workingDir, `"token": "<token>"`, `argv1` placeholder) and the 0.39.1 reply `{"ok":true,"actions":["interrupt","send_message","answer_tool","activity","set_model","set_permission_mode","rename","start_session","await_turn_end","release"]}`; a test parses both through the adapter schemas -- criterion 8.
- [x] tests: `domain/roster-registry.test.ts` (P1 plugin origin, cli→plugin, unknown→plugin, background/hub untouched, holder none on entry gone / not live / X1 gone, health transitions emit `health` change once, outside-root sessions untouched, no change when nothing differs); `adapters/swttch/registry.test.ts` (fake fs + fake fetch + fake timers: absent ENOENT/empty, failing after 2 bad reads, 1 bad read ignored, failing route then retry after 30 s, port change → new call, foreign entry dropped and never fetched, only `capabilities` body sent, token absent from signal/log/capabilities payload, dead CLI or owner PID dropped, disabled never calls readDir/watch, no roots → no read, watch debounce + rescan); `adapters/process-probe.test.ts` (`parsePsTime` `0:07.90`, `113:50.02`, `1:02:03.45`, `2-01:00:00`; tree sums descendants, ignores unrelated; single `ps` per sample; failure keeps previous); `test/swttch-e2e.test.ts` (spawned core, fake `claudeBin` listing a row for a live `sleep` child under a sandbox root, temp registry with a marker-token entry for it + a foreign entry, fake control server on an ephemeral port: `origin/holder=plugin`, `health.swttch=ok`, server saw only `capabilities`, `meta.swttch_capabilities` names only; delete entry → `holder=none` ≤5 s, `origin=plugin`; marker token and foreign path/sessionId absent from every file under the home, stderr, snapshot and events; second core on an empty dir → `absent`, on `enabled:false` → `disabled`) -- criteria 1–7.
- [x] `packages/core/test/support/core-process.ts`, `e2e/src/support/dev-core.ts` -- `AGENT_HUB_TEST_PORT_OFFSETS` override -- parallel-safe test runs.
- [x] `e2e/src/swttch.e2e.test.ts` (gated `AGENT_HUB_E2E=1`) -- criterion 4 with the real CLI: in `sandbox/e2e/swttch-a`, three dev cores in turn (registryDir = empty temp dir → `absent`; temp dir with a synthetic entry for the harness CLI PID (`owner.pid` = test process) whose `control.port` is a closed ephemeral port → `failing`, `holder=plugin`; `enabled:false` with that same entry → `disabled`, `holder=none`); each: session `session.added` ≤5 s after start, then one short turn (`touch` via Bash, allowed after 1 s) shows `waiting`/`permission_prompt` → `working` → `idle`.
- [x] `docs/decisions.md` -- entry "Plugin enhancer: build-time calls (E01 story 8)" with the Design Notes decisions, incl. the capabilities request body (arch-epic deferred item) and OQ-E01-5 answer (0.39.1 reports no version).

**Acceptance Criteria:**
- Given the repo, when `npm run build`, `npm run typecheck`, `npm test`, `npm run contract:check` and `npx biome check packages e2e scripts docs` run, then all pass and `packages/contract/schema/v1.json` is unchanged.
- Given a spawned core with a registered sandbox root, a fake `claudeBin` row and a temp registry holding a marker-token entry for that session plus a foreign entry, when it runs, then the snapshot shows `origin=plugin`, `holder=plugin`, `health.swttch=ok`; deleting the entry gives `holder=none` within 5 s with `origin=plugin`; the fake control server saw only POSTs to `/internal/session-control` whose `action` is `capabilities`; and neither the marker token nor the foreign entry's `workingDir`/`sessionId` appears in any file under the core home, its stderr, the snapshot or the event stream.
- Given `AGENT_HUB_E2E=1`, when `npx vitest run e2e/src/swttch.e2e.test.ts` runs, then in each of `absent`, `failing`, `disabled` the harness session appears within 5 s and walks `waiting` → `working` → `idle`, with `health.swttch` equal to the mode.
- Given live sessions, when `ProcessProbe.sampleCpu()` runs, then exactly one `ps -A -o pid=,ppid=,time=` call is made and `treeCpuMs(pid)` returns the summed CPU ms of the process tree; no CPU value is in the snapshot or `hub.db`.

## Implementation Notes

- `SwttchRegistry.rescan()` works before `start()` (story 1.7's reconcile runs before the schedulers); `stop()` is final.
- The registry signal's `origin`/`holder` rule is also applied at the end of every hook row (covers H1, H2, H3, H5), not only H1/H3.
- Dev cores in e2e (`startDevCore`) and `poll-e2e` now default `swttch.registryDir` to a missing dir in the temp home, so no test reads the real registry.
- Verified: build, typecheck, `npm test` (with and without `AGENT_HUB_TEST_PORT_OFFSETS=1800-1899`), `contract:check` (schema unchanged), biome clean, and the gated `e2e/src/swttch.e2e.test.ts` (3/3: absent, failing, disabled).

## Plan Change Log

## Review Triage Log

### 2026-12-01 — Review pass
- verdicts: 6 findings — high 0, medium 0, low 6, false 0, maybe-false 0
- findings:
  - `[low]` `[patch]` After `stop()`, `degrade()` and the empty-roots branch still called `publishCapabilities()` (→ `setMeta` with `{"backends":[]}` during shutdown) and `logScanFailure()` still logged. Confirmed: `stop()` clears backends but not `lastPublished`, and these paths had no `stopped` guard. Fixed: both methods do nothing once stopped.
  - `[low]` `[patch]` With no live PIDs, `sampleCpu()` returned early and `treeCpuMs()` kept returning stale values for PIDs that are no longer live. Confirmed in `process-probe.ts`. Fixed: the CPU map is cleared when no session is live, and the test asserts that a previously sampled PID reads null.
  - `[low]` `[reject]` The harness check runs one project per mode rather than proj-a and proj-b, and `absent` mode sees no `health.updated`. Rejected for three reasons:
    - Discovery does not depend on how many projects are registered, and story 4's two-project harness check already covers it.
    - The registry signal never touches the discovery paths.
    - `absent` is the default health, so emitting no event there is the specified on-change behaviour.
    
    Adding a second harness project in each mode is new setup, not a direct correction.
  - `[low]` `[patch]` `HOLDER_MS = 20_000` with a comment saying the holder follows the poll. That contradicts the design (the holder follows the registry scan, at most 3 s) and would let a regression past the 5 s target pass. Fixed: set to 5000 with a corrected comment; the gated e2e passes 3/3 with it.
  - `[low]` `[patch]` `startDevCore` merged `swttch` shallowly, so a caller passing `swttch: {enabled: true}` would lose the temp `registryDir` and read the real registry. Latent: no caller does this today. Fixed: one-level merge with a temp `registryDir` default.
  - `[low]` `[reject]` The size bounds on the capabilities reply and on entry files are checked only after the whole body or file has been read. Rejected:
    - Only a misbehaving local plugin backend or registry file could trigger it, and the 2 s timeout bounds the reply read.
    - A streaming or stat-first limit would add new code paths, which is more than a direct correction.

## Design Notes

- **Registry signal = full state each scan.** The adapter emits `{entries, swttch, at}` after every scan and after a capabilities result changes health; the reducer is idempotent (`finish` emits only on change). `entries` = admitted, valid entries whose CLI `pid` and `owner.pid` are alive (`kill(pid,0)`), mapped to `{pid, sessionId, ownerPid}`.
- **Holder/origin rule (one helper).** A session matches when it is live and (`record.pid !== null` ? an entry has that `pid` : an entry has its `sessionId`). Match → `holder=plugin`, and `origin` `unknown|cli` → `plugin`; no match → `holder=none`, `origin` unchanged. Applied on the registry signal to every known session, at P1/P4 and H1/H3. `background` and `hub` origins never change. Decision: the registry signal also upgrades `origin` (field-list rule "cli → plugin when a registry entry appears"), so holder and origin never disagree for up to one poll.
- **Health.** `disabled` (config) > `absent` (dir `ENOENT`, or no `*.json`) > `failing` (dir read error other than ENOENT, a file invalid on two consecutive scans, an admitted entry with no `control`, or the last capabilities call of an admitted backend failed) > `ok`. Pending first calls count as not failing. `health.updated` only on change (sink already publishes `health` changes).
- **Capabilities per backend**, keyed `ownerPid:port:tokenHash` in memory; called once per new key, failed keys retried after `CAPABILITIES_RETRY_MS = 30000`; timeout 2 s; at most one call in flight per key. Body `{sessionId, action:"capabilities"}` (0.39.1 answers `capabilities` before checking `sessionId`; the plugin's own forwarder always sends `sessionId`). Stored: `meta.swttch_capabilities = {"backends":[{"ownerPid":n,"actions":[...],"version":string|null,"checkedAt":Time}]}` for current admitted backends with a successful reply. 0.39.1 sends no version → `null` (OQ-E01-5: doctor shows "unknown").
- **Logs**: `swttch_scan_failed {code}`, `swttch_capabilities_failed {reason}` (reason ∈ `refused|timeout|status|bad_reply`, plus `status` number), `health_changed {agentsPoll, swttch}`, `ps_failed {code}`. Never paths, session ids of foreign entries, tokens or entry contents.
- **CPU.** `time` parses as `[d-][h:]m:s[.ff]` → ms. Tree = pid plus all descendants by `ppid`, cycle-safe. Kept as `Map<pid, cpuMs>` replaced per sample; E04 reads `probe.treeCpuMs(pid)`.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npm test && npm run contract:check` (with `AGENT_HUB_TEST_PORT_OFFSETS=1800-1899`) -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean.
- `npx biome check packages e2e scripts docs` -- expected: clean.
- `AGENT_HUB_TEST_PORT_OFFSETS=1800-1899 npx vitest run packages/core/src/adapters packages/core/src/domain packages/core/test/swttch-e2e.test.ts` -- expected: pass.
- `AGENT_HUB_E2E=1 AGENT_HUB_TEST_PORT_OFFSETS=1800-1899 npx vitest run e2e/src/swttch.e2e.test.ts` -- expected: pass (three short model turns).

## Auto Run Result

Status: built

**Summary.**
- **`adapters/swttch`.** It watches `swttch.registryDir` with a ~100 ms debounce and also rescans it every 3 s. In the same scan it drops entries outside the registered roots, and entries whose CLI or owner PID is dead. Control tokens stay in its memory. It calls only `capabilities`, once per backend, and retries a failed backend after 30 s. It emits a `registry` signal carrying the full state.
- **The reducer.**
  - It sets `holder` and upgrades `origin` (`unknown` or `cli` becomes `plugin`). This happens on the registry signal, at P1, P3 and P4, and in the hook rows.
  - Sessions that are gone get `holder=none`.
  - It owns `health.swttch` (`ok`, `absent`, `failing` or `disabled`), and `health.updated` fires only when that changes.
- **Capabilities store.** `meta.swttch_capabilities` holds the action names per backend. `version` is null because 0.39.1 reports none (OQ-E01-5).
- **Process probe.** Each 10 s tick runs one `ps -A -o pid=,ppid=,time=`. The process-tree CPU per live session stays in memory and is read with `treeCpuMs(pid)`.

**Files changed.**
- `packages/core/src/domain/{signals,roster,roster-sink}.ts`: the registry signal, the holder/origin rule, `swttch` health and its log field.
- `packages/core/src/adapters/swttch/{entry,capabilities,registry}.ts`: the entry schema, the capabilities call and the adapter.
- `packages/core/src/adapters/process-probe.ts`: `ps` parsing, tree CPU, `sampleCpu` and `treeCpuMs`.
- `packages/core/src/main.ts`: wiring, the capabilities meta and shutdown.
- `packages/core/fixtures/swttch-0.39.1/*`: a synthetic entry and capabilities reply.
- Tests:
  - `domain/roster-registry.test.ts`
  - `adapters/swttch/registry.test.ts`
  - `adapters/process-probe.test.ts`
  - `test/swttch-e2e.test.ts`
  - `e2e/src/swttch.e2e.test.ts` (gated)
- Test support: `test/support/core-process.ts`, `e2e/src/support/dev-core.ts` and `test/poll-e2e.test.ts` get the `AGENT_HUB_TEST_PORT_OFFSETS` setting and a temp registry dir.
- `docs/decisions.md`: the story 8 entry.

**Review.** One quick pass found 6 findings, all low.
- 4 patched:
  - capabilities were written and logged after `stop()`;
  - CPU values went stale when no session was live;
  - `HOLDER_MS` was 20 s, now 5 s;
  - `startDevCore` merged the `swttch` config shallowly.
- 0 deferred.
- 2 rejected:
  - The harness check uses one project per mode. Discovery does not depend on the number of projects and story 4 already covers it; fixing this needs new setup.
  - Size bounds are checked only after the full read. That needs a misbehaving local plugin, and the fix is more than a direct correction.

**Follow-up review recommended:** false. Patched: high 0, medium 0, low 4.

**Verification.** Runs used port offsets 1800–1899, temp homes and temp registry dirs.
- Build, typecheck, `contract:check` and `biome check packages e2e scripts docs` pass; `contract:check` reports the schema unchanged.
- `npm test`: 51 files and 427 tests pass; the 5 gated tests are skipped.
- The gated `AGENT_HUB_E2E=1` `e2e/src/swttch.e2e.test.ts` passes 3 of 3 (absent, failing, disabled) with the real CLI, both before and after the patches.

**Residual risks.**
- The entry schema comes from the installed 0.39.1 plugin source (`registerCliProcess`). No real entry has been recorded yet; story 11 records the reference entry.
- `boot.test.ts` keeps random port offsets. It registers no project, so it never reads the registry.
- A registry dir that holds only foreign entries reports `ok`.
