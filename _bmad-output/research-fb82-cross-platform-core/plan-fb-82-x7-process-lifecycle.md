---
title: 'FB-82 X7: ProcessLifecycle'
type: feature
ticket: ''
created: '2026-12-18'
status: built
baseline_revision: '579b2ed0ff4621c634768e24460bc11effc19e15'
route: full
route_source: pinned
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/packages/platform/src/process.ts'
  - '{project-root}/packages/platform/src/paths.ts'
  - '{project-root}/packages/provider-claude/src/host-link/watch.ts'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** Killing process trees, starting detached hosts, stopping the core and recognising "our" process rely on POSIX groups, SIGTERM and `process.title`, which Windows does not have. A bare pid can be reused and then taken for ours.

**Approach:** Add the process lifecycle primitives to `packages/platform`, use a pid plus start time as the identity of the core lock and the session hosts, add `POST /admin/v1/shutdown`, resolve `claude.exe`/`claude.cmd`, and gate Swttch to macOS. macOS behaviour does not change.

## Boundaries & Constraints

**Always:**
- macOS: same signals, order, timeouts and lock outcomes as today. POSIX `killTree` is `process.kill(-pid, signal)`, done synchronously.
- A lock or host record without a start time (previous build) is still recognised; both stay readable by the previous build (additive field only).
- Never signal a process whose identity is `other` or `unknown`. Reading the start time never throws.
- Platform code imports only `node:*`; every OS branch is testable on macOS by injection (`platform`, runners).
- Session ids, codes and pids only in logs.

**Never:** named pipes or token handshake (X8); service manager, `launchctl` changes, a `stop` command (X9); `tailscale` or doctor lookups (X10); `packages/core/src/domain/paths.ts` (X6); edits to `docs/backlog.md`, `docs/pause-status.md`; `git stash`; the user's running hub, lock or hosts.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Lock, same process | pid alive, start time equal | `held` | - |
| Lock, reused pid | pid alive, start time differs, title even `agent-hub-core` | `stale` | - |
| Lock of the previous build | no `startTime`, pid alive, title `agent-hub-core` | `held`; another title or none: `stale` (as today) | - |
| Lock, start time unreadable now | recorded, probe answers null | POSIX: title rule as today; win32 (no title): `held` | - |
| Host record of the previous build | no `startTime`, host relinks | relinked, record gets `startTime` | probe null: record stays as it is |
| HL5 retry, pid reused | identity `other` | session ended (`link_lost`), no signal sent | - |
| Vanished check, win32 | identity `gone`/`other` / `same`/`unknown` | ended / kept | - |
| `killTree` bad pid | 0, 1, negative, NaN, undefined | no call, resolves false | - |
| `killTree` win32 | SIGTERM / SIGKILL / child exited | `taskkill /PID n /T` / plus `/F` / no call | failure resolves false |
| `uninstall --stop-hosts` after grace | `same` / `other`,`gone` / `unknown` | SIGTERM / `stopped` / `still_running`, no signal | - |
| Shutdown request | core ready / still starting | 202 `{pid, epoch}`, then the same clean stop as SIGTERM, exit 0 / 503 | second request or signal: no second stop |
| `claude.cmd` of npm | shim points at `%dp0%\...\claude.exe` that exists | that exe | no exe target: null (`claude_bin_missing`) |

</intent-contract>

## Code Map

- `packages/platform/src/process.ts` -- X5 process table; new code goes to a new `lifecycle.ts`, exported from `index.ts` and as `./lifecycle` in `package.json` (development, types, default like its siblings).
- `packages/platform/src/paths.ts` -- `resolveExecutable`, private `envValue`; `stateDir` reads `env.AGENT_HUB_HOME` case-sensitively.
- `packages/core/src/lock.ts`, `main.ts` (`checkLock` ~203, lock built ~556, `buildAdmin` ~812, `shutdown` ~948, `main`), `api/admin.ts`; `packages/contract/src/v1/admin.ts` (admin shapes are not in `schema/v1.json`).
- `packages/provider-claude/src/process-probe.ts` `isAlive`; `packages/session-host/src/swttch-holder.ts`, `packages/cli/src/install/hosts.ts` and `lock.ts` hold copies.
- `packages/provider-claude/src/agents-poller/poller.ts` `killGroup`; `control/launcher.ts` `cleanHostEnv`, `claudeBinUsable`, `run`, `cleanup`; `host-store.ts`; `host-link/watch.ts` (`refused`, `startRetry`, `closeVanished`); `wiring.ts` ~500-600; `setup/inputs.ts` `resolveClaudeBin`; `setup/checks.ts`, `setup/diagnose.ts`.
- `packages/core/src/config.ts` `defaultClaudeBin` and `claudeBin` ~279. `packages/session-host/src/host.ts` `killCli`, `spawnCli`.
- `packages/cli/src/install/hosts.ts` `stopHost`; `packages/cli/src/admin-client.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/platform/src/lifecycle.ts` + test -- `createProcessLifecycle({platform, kill, exec, readText, ...})` and real-process default functions: `isAlive(pid)` (the `process-probe.ts` rule), `startTimeOf(pid): Promise<string | null>`, `identify({pid, startTime}): Promise<"same" | "other" | "gone" | "unknown">`, `commandNameOf(pid)`, `killTree(pid, signal, {exited?}): Promise<boolean>`, `spawnDetached(command, args, options)` (`detached: true, windowsHide: true`). See Design Notes.
- [x] `packages/platform/src/paths.ts` + test -- export `envValue(env, key, platform?)`, use it for `AGENT_HUB_HOME`; add `resolveProgram(name)`: `resolveExecutable`, and on win32 a `.cmd`/`.bat` hit is unwrapped to the existing `.exe` its text names relative to `%dp0%` or `%~dp0` (else null).
- [x] `packages/core/src/lock.ts` + test, `main.ts` -- `LockInfo.startTime?: string`; `checkLock` async per the matrix; own start time read right after the lock check and written with the lock (omitted when null).
- [x] `packages/contract/src/v1/admin.ts`, `packages/core/src/api/admin.ts`, `main.ts` + tests -- `AdminShutdown = {pid, epoch}`; `POST /admin/v1/shutdown` answers 202 with `connection: close`, and only once that response finished runs the same `stopping`-guarded stop as a signal (`signal: "admin"` in the log). 503 until boot finished.
- [x] `packages/cli/src/admin-client.ts` + test -- `requestShutdown({socketPath?, timeoutMs?})`: sends it and waits until that pid's identity (read before sending the request, from `GET /admin/v1/status`) is gone; returns `stopped | not_running | unsupported` (404 of an older core) `| timeout`; never signals. No command uses it on macOS (Design Notes).
- [x] `packages/provider-claude/src/host-store.ts`, `control/launcher.ts`, `host-link/watch.ts`, `wiring.ts` + tests -- `HostRecord.startTime: string | null` (missing or malformed reads as null, the record stays valid); written without delaying a launch; backfilled after a relink, only while the link is open and record, link and probed pid agree. Watcher per matrix: POSIX keeps the `ps` title rule, win32 uses `identify`; the HL5 retry asks `identify` on its first and every 10th tick. `spawnDetached` and `killTree` in the launcher.
- [x] `packages/provider-claude/src/agents-poller/poller.ts` + test -- `killTree`; win32 kills the tree, still settles at once.
- [x] `packages/session-host/src/host.ts` + test -- `windowsHide: true` for the CLI; `killCli` on win32 goes straight to `killTree(SIGKILL)` (a `SIGTERM` there is already a hard kill that leaves the tools running).
- [x] `packages/cli/src/install/hosts.ts` + test -- identity read right after `ready`, checked before SIGTERM per matrix; win32 uses `killTree(SIGKILL)`.
- [x] `launcher.ts` `cleanHostEnv`/`claudeBinUsable`, `core/src/config.ts`, `setup/inputs.ts` + tests -- win32: prefixes matched and `PWD` replaced case-insensitively; the claude binary found as `~/.local/bin/claude.exe`, else `resolveProgram`; the host spec and the poller get the resolved exe. POSIX code paths unchanged.
- [x] Swttch gate (`wiring.ts`, `setup/checks.ts`, `setup/diagnose.ts`) + tests -- one `swttchSupported(platform)` (darwin only) in `packages/provider-claude/src/swttch/`; elsewhere the registry is disabled whatever the config says, no `swttchHolder` in a spec, and doctor prints no Swttch check, version or text.
- [x] Replace the four `isAlive` copies with the platform one (keep `process-probe.ts`'s export name).

**Acceptance Criteria:**
- Given a running core, when `POST /admin/v1/shutdown` is sent over `admin.sock`, then the client gets 202, the core exits 0, `core.lock` and `admin.sock` are gone and `last_clean_shutdown_at` is set, as after SIGTERM (real-process test beside `core/test/boot.test.ts`).
- Given a core and a host with no start time in lock and record, when a new core starts, then it exits 75 while the old core lives, and after that core dies the new one relinks the host and the record gains a start time (real-process test).
- Given macOS, when a launch fails or a poll times out, then the signals and their order are those of today (existing tests pass unchanged except for awaited calls and the additive field).

## Implementation Notes

- `lifecycle.ts`: `killTree` also refuses pid 1 on every OS (`-1` would address every process); `spawnDetached` takes an injectable `spawn`. `identify` is exported both as a method of `createProcessLifecycle` and as free functions on the real one. `./os` was added to the platform package exports (the watcher needs `osKind`).
- `paths.ts`: `resolveProgram` skips `node.exe` targets of an npm shim (its first `%dp0%` line names `node.exe`) and takes the first existing other exe. `PathsDeps.readText` is new for tests.
- Lock: `LockProbes` gained `startTimeOf?` and `platform?`; `commandName` may be async. A lock with a recorded start time and win32 and an unreadable probe is `held`.
- Admin: `POST /admin/v1/shutdown` is registered only when `ctx.shutdown` is given; `main.ts` wires `requestStop` (set in `main()` after boot, so 503 until then) to the same `onSignal` guard as SIGTERM, so a second request or signal is a no-op. The answer is 202 with `connection: close`; the stop starts on the response's `finish`.
- `requestShutdown` reads the pid and its start time (status, then the OS) before the request; `other` and `gone` both count as stopped. Not wired to any command (macOS keeps `launchctl bootout`).
- `HostRecord.startTime` is backfilled by `HostStore.backfillStartTime` (same pid, still null). The launcher starts the read right after spawn and never waits for it: the record is put with the value if it already arrived, else backfilled when it does.
- Launcher: `resolveClaudeBin` of the launcher module was named `resolveClaudeExe` to avoid a clash with `setup/inputs.ts`. On win32 `cleanup` sends `stop {interrupt:true}` on its own link before closing it, then `killTree(SIGTERM)`, the grace, `killTree(SIGKILL)`; a final `killTree(SIGKILL)` is a no-op there once the root exited.
- Watcher: HL5 asks `identify` on its first tick and every 10th; `closeVanished` on win32 uses `identify` per candidate and never calls `ps`. `closeVanished` also skips a row that got a link or a launch during its awaits (POSIX too; it can only avoid a wrong close).
- `stopHost` takes `lifecycle` and `platform` arguments (tests). `identify` `unknown` after the grace gives `still_running` with no signal.
- Doctor off macOS: `versionsCheck({swttch: undefined})` also changes its title to "Claude Code version". The wiring-level gate (`swttchSupported()` in `wiring.ts`) reads the real platform, so it has no off-macOS unit test; `swttchSupported` and the doctor gate are tested by injection.
- `setup/inputs.ts` win32 branch is covered only through the launcher and config tests (the checks need real `C:\` paths); a configured absolute path stays as configured unless it is a `.cmd`/`.bat`.
- Tests added: platform (lifecycle, paths), lock, admin shutdown route, `boot.test.ts` (shutdown, start time), `identity-e2e.test.ts` (acceptance 2), admin-client, host-store, watcher, launcher helpers, poller, config, `kill-cli`, `stopHost` matrix, doctor off macOS. Existing tests changed only for the additive `startTime` field and awaited `checkLock`.

- After the review: `swttchConfigFor(config, platform)` replaced the two direct `swttchSupported()` calls in `wiring.ts`, so the gate is tested by injection; `setup/inputs.test.ts` covers the win32 lookup.
- Upgrade check with two real builds (the one of `579b2ed` and this one, fake `claude`, temp home): the new core exits 75 beside the old one; after the old core stops the new one relinks the old host (same pid) and adds `startTime`, equal to `ps lstart`; the old core exits 75 beside the new one; the old core, started last, relinks the same host. Stop to exit: 8 ms by request, 8 ms by SIGTERM.

## Plan Change Log

## Review Triage Log

### 2026-12-18 — Review pass
- verdicts: 13 findings — high 0, medium 4, low 9, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` `refused()` still asked `ps` on win32, so a stale endpoint was never ended — now `identify` against the record; tested.
  - `[medium]` `[patch]` `requestShutdown` answered `not_running` for a core that is there but does not answer — only ENOENT, ECONNREFUSED and ENOTSOCK do now, the rest throws.
  - `[low]` `[patch]` 503 of a booting core is thrown and undocumented — documented and tested (throwing is right: nothing was stopped).
  - `[low]` `[patch]` `requestShutdown` comment did not match the code — rewritten.
  - `[low]` `[patch]` core `readSettings` read `AGENT_HUB_HOME` case-sensitively — uses `envValue`.
  - `[low]` `[patch]` stale comment in the poller timeout — rewritten.
  - `[medium]` `[patch]` a failed `taskkill` left the poll child running — falls back to `child.kill()`; tested.
  - `[low]` `[patch]` misplaced comment in the launcher's `cleanup` — moved back.
  - `[low]` `[patch]` no test of the win32 branches of `setup/inputs.ts` — added `inputs.test.ts`.
  - `[low]` `[patch]` no test of the launcher's stop sequence — added for win32 and macOS.
  - `[medium]` `[patch]` the wiring part of the Swttch gate could not be tested — one injectable `swttchConfigFor`, tested.
  - `[low]` `[patch]` no decisions entry — added.
  - `[low]` `[patch]` two finished tasks unticked — ticked.

## Design Notes

- **`startTime` is an opaque string, compared by equality only.** darwin: `/bin/ps -o lstart= -p <pid>` with `LC_ALL=C TZ=UTC`, as an ISO second (the kernel stores it at fork; a clock change does not move it). linux: `<boot_id>:<starttime ticks>` from `/proc` (no conversion to wall time, which drifts). win32: `(Get-Process -Id n).StartTime.ToFileTimeUtc()` in a one-shot hidden PowerShell. 5 s timeout, null on any failure or unexpected text. The pid goes into a command line only after the integer check.
- **`identify`:** dead pid `gone`; no recorded start time `unknown`; probe null → `gone` if the pid died meanwhile, else `unknown`; equal `same`; else `other`.
- **`killTree` on win32** needs a living root (children of a dead root cannot be found, and its pid may be reused), so callers pass `exited` and it does nothing then. A hidden console process ignores the polite `taskkill`, so the launcher's cleanup on win32 also sends the host `stop {interrupt: true}` on its own open link before the grace.
- **Detached hosts have no console on win32**, so a console child would open a window of its own: hence `windowsHide` on the CLI spawn.
- **macOS CLI keeps `launchctl bootout`:** the agent has `KeepAlive`, so a core stopped by request would be started again before `bootout`.

## Verification

**Commands:**
- `npm run build` -- expected: exit 0
- `npm run typecheck`, `npx biome check .`, `npm run contract:check` -- expected: exit 0
- `npx vitest run <affected files>` while developing -- expected: pass. The orchestrator runs the full `npm test` and e2e.

## Auto Run Result

- Status: built
- Summary: process lifecycle primitives in `packages/platform`, pid plus start time as the identity of the core lock and the session hosts, the admin `shutdown` request, `claude.exe`/`claude.cmd` resolution, Swttch gated to macOS.
- Files: `platform/src/{lifecycle,paths}.ts`; `core/src/{lock,main,config,settings}.ts`, `core/src/api/admin.ts`; `contract/src/v1/admin.ts`; `provider-claude/src/{host-store,wiring,plugin,process-probe}.ts`, `control/launcher.ts`, `host-link/watch.ts`, `agents-poller/poller.ts`, `swttch/supported.ts`, `setup/{inputs,checks,diagnose}.ts`; `session-host/src/{host,swttch-holder}.ts`; `cli/src/{admin-client,install/hosts}.ts`; tests beside them and `core/test/identity-e2e.test.ts`.
- Review: one Opus pass, 13 findings, all patched (4 medium, 9 low), none deferred or rejected. Follow-up review: the workflow's count rule (two or more patched mediums) would recommend one; the brief allows a second pass only after a high finding, so none was run.
- Verification: build, typecheck, biome, `contract:check` exit 0; `npm test` 3835 passed, 102 skipped, 4 todo; `e2e:changed --since master` selected the full set: gate 54 passed, 0 failed (E01, E02, E03, E04, E06), vitest e2e 25 files, 99 passed, 4 todo.
- Earlier failures: `session-host/test/context.test.ts` "replays the last frame" failed in two full runs and passed alone (a known reconnect race, fixed on `integrate-evening` in d6708fb; X7 does not touch the host's socket server); the shim mode test failed until the worktree's checkout mode was set to 0755.
- Residual risks: no win32 or linux branch ran on a real machine. `taskkill`, the PowerShell start time and the `.cmd` unwrapping are tested with fakes only.
