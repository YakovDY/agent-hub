---
title: 'FB-82 X5: ProcessTable (macOS ps, Linux /proc, Windows persistent PowerShell CIM)'
type: feature
ticket: 'FB-82 X5'
created: '2026-12-17'
status: built
baseline_revision: 'b8fde1dbd88a5f0f821c7eb7c83346fc24b55c28'
route: full
route_source: pinned
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/research-fb82-cross-platform-core/research-fb82-cross-platform-core.md'
  - '{project-root}/spikes/e04-probe/README.md'
warnings: [oversized]
deferred:
  - summary: >-
      On win32 runAgentsJson spawns claudeBin without a shell, so an npm-installed claude.cmd fails with EINVAL.
    evidence: |-
      Node refuses .cmd/.bat spawns without shell since CVE-2024-27980; the native installer's claude.exe is unaffected. Settle in X7 (claude.exe resolution).
    location: >-
      packages/provider-claude/src/agents-poller/poller.ts
    severity: medium
---

<intent-contract>

## Intent

**Problem:** `provider-claude` samples process-tree CPU with `ps -A -o pid=,ppid=,time=,etime=` (inventory R11) and polls `claude agents --json` under BSD `/usr/bin/time -p` (R14). Neither exists on Windows, and `/usr/bin/time` is not reliable on Linux, so the probe and the poller fail off macOS.

**Approach:** A new `process` module in `@agent-hub/platform` exposes `createProcessTable({platform, ...})` whose `snapshot()` returns `{pid, ppid, cpuMs, elapsedMs}` rows per OS: darwin runs the same `ps` and parsing as today, linux reads `/proc`, win32 talks to one lazily started PowerShell child that answers a CIM query per request. `ProcessProbe` uses it; `runAgentsJson` skips the `time` wrapper off macOS and reports `cpuMs: null`.

## Boundaries & Constraints

**Always:**
- macOS stays byte-for-byte the same in behaviour: the same `ps` argv, `execFile` options (5 s timeout, SIGKILL, 8 MiB buffer), the same parse (`parsePsTime`/`parsePs` move verbatim), the same failure codes (`timeout`, errno/signal, `unknown`), the same `ps_failed {code}` log, the same sample timing (wall taken before the snapshot), so the E04 watchdog CPU sign (`watchdog/cpu.ts`) sees identical rows.
- `packages/platform` imports only `node:*` and relative files (its `boundary.test.ts`); one `create*({platform, ...})` factory with injectable runners; darwin/linux/win32 branches are unit-tested by injection with recorded sample outputs, never by running on those OSes.
- `snapshot()` never throws; it resolves `{ok:false, code}` on failure.
- The win32 helper is started on the first `snapshot()`, reused, restarted after it exits or times out, spawned with `windowsHide: true`, and killed by `close()`; `ProcessProbe.stop()` closes a table the probe created itself.
- Existing provider exports keep working: `PsRow`, `parsePs`, `parsePsTime`, `runPs`, `PsResult`, `treeCpu`, `isAlive`, and the `runPs` option of `ProcessProbe` (tests and `watchdog/*` import them).

**Never:**
- No edits to the session reducer, roster, attention, watchdog, steer code or `wiring.ts` (FB-49 P4b-2a is changing neighbouring code tonight); no npm dependencies.
- Not in this story: hook shim (X2), file guards (X3), CI workflow (X4), `killTree`/pid+start-time identity/lock owner `comm` (X7), Swttch gating (X7), e2e `pgrep`/`ps` helpers (X11).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| darwin sample | recorded `ps` stdout | rows equal to today's `parsePs` | non-parsing lines skipped |
| darwin ps fails | runner returns `{ok:false, code:"timeout"}` | `{ok:false, code:"timeout"}` | probe keeps previous sample, logs `ps_failed` |
| linux sample | fake `/proc` with `<pid>/stat` (comm with spaces and `)`), `/proc/uptime`, CLK_TCK 100 | `cpuMs = (utime+stime)*1000/ticks`, `elapsedMs = uptime*1000 - starttime*1000/ticks` (≥ 0), ppid from field 4 | a pid that vanishes between readdir and read is skipped; unreadable `/proc` → `{ok:false, code}` |
| win32 sample | fake helper answers lines `pid ppid cpuMs elapsedMs` then end marker | rows; `elapsedMs` -1 → null | error marker → `{ok:false, code:"query_failed"}` |
| win32 helper hangs | no end marker within timeout | `{ok:false, code:"timeout"}`, helper killed, next call starts a new one | — |
| win32 helper exits / fails to spawn | exit or `error` event | pending call resolves `{ok:false, code}`; next call restarts | — |
| close | `close()` with or without a helper | helper killed; later `snapshot()` resolves `{ok:false, code:"closed"}` | — |
| poll off macOS | `runAgentsJson` with platform linux/win32 | spawns `claudeBin agents --json` directly, `cpuMs: null`; missing bin → `spawn` `ENOENT` | win32 kill falls back to `child.kill` (negative pid throws there) |

</intent-contract>

## Code Map

- `packages/platform/src/process.ts` (new) -- `ProcessRow`, `SnapshotResult`, `ProcessTable {snapshot(), close()}`, `createProcessTable(options)`, `parsePsTime`, `parsePs`, `runPs`, `parseProcStat`, `parseWinRows`, the PowerShell script constant. Pattern to follow: `power.ts` (`osKind`, options with defaults bound to the real process).
- `packages/platform/src/index.ts`, `packages/platform/package.json` -- re-export and add the `./process` subpath export (same shape as `./power`).
- `packages/provider-claude/src/process-probe.ts` -- lines 18-130 hold `parsePsTime`/`parsePs`/`runPs`/`PsRow`/`PsResult`: replace the bodies with re-exports from `@agent-hub/platform/process` (`PsRow = ProcessRow`); `treeCpu` and `isAlive` stay here. `ProcessProbe.sample()` (line ~248) calls `table.snapshot()`; new option `table?: ProcessTable`; when `runPs` is given build a darwin table around it.
- `packages/provider-claude/src/agents-poller/poller.ts` -- `runAgentsJson(claudeBin, timeoutMs, timeBin = TIME_BIN, platform = process.platform)`; `killGroup` win32 fallback. `parseTimeOutput` unchanged.
- `packages/provider-claude/package.json`, `tsconfig.json`, root `package-lock.json` -- add `@agent-hub/platform` dependency and project reference (core already does: copy its form).
- `packages/provider-claude/src/process-probe.test.ts`, `agents-poller/poller.test.ts` -- existing tests must pass unchanged; add the probe-closes-its-table and off-macOS poll cases.
- Read-only consumers: `watchdog/cpu.ts` (uses `elapsedMs`, `cpuMs`), `wiring.ts:552,566` (constructs both with defaults; must not need changes), `index.ts:41-49` (probe start/stop).

## Tasks & Acceptance

**Execution:**
- [x] `packages/platform/src/process.ts` -- implement the module per Design Notes -- one OS seam for process tables.
- [x] `packages/platform/src/process.test.ts` -- darwin/linux/win32 by injection with recorded samples (record a trimmed real macOS `ps -A -o pid=,ppid=,time=,etime=` output), every matrix row, plus a live test on the host OS: `snapshot()` lists `process.pid` with `ppid === process.ppid`; a cost measurement gated on `AGENT_HUB_PROCESS_COST=1` (N snapshots, prints wall ms per snapshot and, on win32, the helper's own CPU delta from its row) -- the X4 CI hook for the Windows probe cost.
- [x] `packages/platform/src/index.ts`, `package.json` -- exports.
- [x] `packages/provider-claude/src/process-probe.ts` -- re-exports + table use + close on stop.
- [x] `packages/provider-claude/src/agents-poller/poller.ts` -- off-macOS direct spawn, null CPU, win32 kill fallback; update the module comment.
- [x] provider-claude `package.json`/`tsconfig.json`/lock -- dependency.
- [x] tests in `process-probe.test.ts` and `poller.test.ts` -- new cases.
- [x] `docs/decisions.md` -- top entry `## 2026-12-17 — FB-82 X5: ProcessTable` (module, per-OS rules, poll CPU null off macOS, how to measure the Windows cost).

**Acceptance Criteria:**
- Given the repo on macOS, when `npm test` runs, then every existing `process-probe`, `watchdog` and `poller` test passes without edits to its expectations.
- Given `AGENT_HUB_PROCESS_COST=1 npx vitest run packages/platform/src/process.test.ts` on any OS, when it runs, then it prints the per-snapshot cost (and on win32 the helper CPU), and without the variable that test is skipped.
- Given the core running on this Mac after the change, when the watchdog samples CPU, then the `ps` command line seen in `ps` output is the same as before (`ps -A -o pid=,ppid=,time=,etime=`).

## Implementation Notes

- Implemented by a Sonnet subagent; orchestrator fixed the PowerShell loop variable (`$null = ReadLine()` would never loop), replaced the crude `tasklist` cost print with the helper row's CPU delta, and passed `win` into `killGroup` from the `platform` argument.
- `runAgentsJson` off macOS: direct spawn, `cpuMs: null`, not detached on win32; 126 maps to EACCES only under `time`.
- The cost test prints only with `--reporter=verbose` (the default reporter hides a passing test's stdout); `docs/decisions.md` names that command.
- `npm test` file-mode failures seen by the implementer were a umask artifact (worktree checked out under umask 077: `chmod 755 packages/hook-shim/agent-hub-hook` fixed it; nothing tracked changed). `outlive-e2e.test.ts` failed once under full-suite load and passed alone and in the next full run.
- First `e2e:changed` run failed only its git-cleanliness step because the plan file was edited during the run; rerun after all commits.

## Plan Change Log

## Review Triage Log

### 2026-12-17 — Review pass
- verdicts: 7 findings — high 1, medium 3, low 2, false 0, maybe-false 0; 1 rejected (plan bookkeeping)
- findings:
  - `[medium]` `[patch]` win32 poll can hang after a timeout/oversize kill (child.kill is no tree kill; a grandchild holds the pipes, `close` never fires) — win32 now settles `timeout`/`output_too_large` right after the kill.
  - `[medium]` `[defer]` win32 direct spawn of an npm `claude.cmd` throws EINVAL without `shell` — the default `claudeBin` on Windows is the native `claude.exe`; `.cmd` resolution belongs to X7 (claude.exe resolution, killTree).
  - `[high]` `[patch]` no `error` listener on the PowerShell helper's stdin: EPIPE on a dead helper becomes an uncaught exception in the core — listener added, drops the helper and settles `{ok:false, code}`; FakeHelper test.
  - `[medium]` `[patch]` linux: every per-pid read error counted as "vanished", so EMFILE drops live rows with ok:true — only ENOENT/ESRCH skip; other errors fail the snapshot; test added.
  - `[low]` `[patch]` probe test "closes its own table" asserted nothing — rewritten with a partial `vi.mock` spy: owned table closed on stop, fresh table after restart, given table never closed.
  - `[low]` `[patch]` win32 `ps_failed {code:closed}` logged on every stop with a sample in flight — skipped when stopped and the code is `closed`.
  - `[reject]` plan tasks unchecked / no implementation notes — plan bookkeeping, done at Finalize; names no code defect.

### 2026-12-17 — Follow-up review pass (a high was patched in pass 1)
- verdicts: 5 findings — high 0, medium 2, low 2, false 0, maybe-false 0; 1 rejected
- findings:
  - `[medium]` `[patch]` linux: EACCES/EPERM on one pid (`hidepid`, sandboxes) now failed every snapshot — EACCES and EPERM are skipped like ENOENT/ESRCH; test added.
  - `[medium]` `[patch]` linux: unbounded parallel `/proc` reads could themselves cause EMFILE — reads in batches of 64.
  - `[low]` `[reject]` stop() then start() while a win32 sample is in flight still logs `ps_failed {code:closed}` once — rare (the probe is only restarted at plugin restart) and only a log line; a fix adds per-sample table tracking.
  - `[low]` `[reject]` no unit test for the win32 poll settle branch — needs a win32 spawn; covered by the X4 Windows CI job later.
  - `[low]` `[reject]` no unit test for the quiet-on-stop path — a one-line guard; a test needs a hand-driven win32 table race for a log line.
  - The pass confirmed all five pass-1 patches fixed.

## Design Notes

- **Row type:** `{pid, ppid, cpuMs, elapsedMs: number | null}` -- the current `PsRow`, so `watchdog/*` is untouched.
- **Linux:** `readdir(/proc)` numeric names → `readFile(/proc/<pid>/stat)`; split after the last `)`; fields after it: `[0]` state, `[1]` ppid, `[11]` utime, `[12]` stime, `[19]` starttime. Ticks from `getconf CLK_TCK` once (cached; default 100 if it fails), uptime from `/proc/uptime` per snapshot. Inject `readDir`, `readText`, `clockTicks` for tests.
- **Windows helper:** `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <base64 UTF-16LE script>`, stdio pipes; the script loops on `[Console]::In.ReadLine()`; per request line it runs `Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,UserModeTime,KernelModeTime,CreationDate`, writes one line per process `"{pid} {ppid} {floor((user+kernel)/10000)} {elapsedMs or -1}"`, then `__AGENT_HUB_END__` (or `__AGENT_HUB_ERR__` in a catch), and flushes. Plain lines, not JSON (ConvertTo-Json is slow). Requests are serialised (one in flight; a concurrent call waits for the previous). Inject `spawnHelper` (returns a ChildProcess-like with stdin/stdout/kill/on) for tests. Timeout default 5000 ms (first start included; the timeout path restarts).
- **No consolidation of `treeCpu`:** it is Claude-probe logic, stays in the provider.

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: no errors
- `npx biome check .` -- expected: clean
- `npm run contract:check` -- expected: pass
- `npx vitest run packages/platform packages/provider-claude/src/process-probe.test.ts packages/provider-claude/src/agents-poller packages/provider-claude/src/watchdog` -- expected: pass
- `npm test` -- expected: pass
- `npm run e2e:changed` (under the machine-wide e2e lock) -- expected: pass

## Auto Run Result

Status: built

- **Change:** new `process` module in `@agent-hub/platform` (`createProcessTable`, `ProcessTable`, `ProcessRow`, `SnapshotResult`, `parsePs`, `parsePsTime`, `runPs`, `parseProcStat`, `parseWinRows`, `spawnPowerShell`, `WIN_SCRIPT`, markers); `ProcessProbe` samples through it (macOS unchanged: same `ps` argv, options, parse, codes, timing); `runAgentsJson` spawns `claude` directly off macOS with `cpuMs: null`.
- **Files:** `packages/platform/src/process.ts` (+test), `packages/platform/{package.json,src/index.ts}` (export), `packages/provider-claude/src/process-probe.ts` (+test), `packages/provider-claude/src/agents-poller/poller.ts` (+test), provider-claude `package.json`/`tsconfig.json`, `package-lock.json`, `docs/decisions.md`.
- **Review:** pass 1: 1 high + 3 medium + 2 low patched, 1 medium deferred (npm `claude.cmd` on win32, X7), 1 rejected. Follow-up pass: 2 medium patched, 3 low rejected (reasons in the triage log).
- **Follow-up review recommended:** false (the follow-up pass patched no high).
- **Verification:** build, typecheck, biome, contract:check pass; `npm test` 328 files passed / 25 skipped (3400 tests); targeted platform + probe tests pass; cost test on this Mac 11-15 ms wall per snapshot; `e2e:changed` (full set: platform is a shared path) result below.
- **Residual risks:** the win32 PowerShell helper (EncodedCommand + stdin loop, CIM fields) is tested only with fakes, never on Windows; the Windows probe cost needs the X4 CI run; win32 timeout leaves grandchildren alive until X7's tree kill.
