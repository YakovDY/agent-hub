---
title: 'FB-82 X7: ProcessLifecycle'
type: feature
ticket: ''
created: '2026-12-18'
status: ready-for-dev
baseline_revision: '579b2ed'
route: full
route_source: pinned
risk: high
review: quick
review_source: pinned
lenses_ran: []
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
- [ ] `packages/platform/src/lifecycle.ts` + test -- `createProcessLifecycle({platform, kill, exec, readText, ...})` and real-process default functions: `isAlive(pid)` (the `process-probe.ts` rule), `startTimeOf(pid): Promise<string | null>`, `identify({pid, startTime}): Promise<"same" | "other" | "gone" | "unknown">`, `commandNameOf(pid)`, `killTree(pid, signal, {exited?}): Promise<boolean>`, `spawnDetached(command, args, options)` (`detached: true, windowsHide: true`). See Design Notes.
- [ ] `packages/platform/src/paths.ts` + test -- export `envValue(env, key, platform?)`, use it for `AGENT_HUB_HOME`; add `resolveProgram(name)`: `resolveExecutable`, and on win32 a `.cmd`/`.bat` hit is unwrapped to the existing `.exe` its text names relative to `%dp0%` or `%~dp0` (else null).
- [ ] `packages/core/src/lock.ts` + test, `main.ts` -- `LockInfo.startTime?: string`; `checkLock` async per the matrix; own start time read right after the lock check and written with the lock (omitted when null).
- [ ] `packages/contract/src/v1/admin.ts`, `packages/core/src/api/admin.ts`, `main.ts` + tests -- `AdminShutdown = {pid, epoch}`; `POST /admin/v1/shutdown` answers 202 with `connection: close`, and only once that response finished runs the same `stopping`-guarded stop as a signal (`signal: "admin"` in the log). 503 until boot finished.
- [ ] `packages/cli/src/admin-client.ts` + test -- `requestShutdown({socketPath?, timeoutMs?})`: sends it and waits until that pid's identity (read before sending the request, from `GET /admin/v1/status`) is gone; returns `stopped | not_running | unsupported` (404 of an older core) `| timeout`; never signals. No command uses it on macOS (Design Notes).
- [ ] `packages/provider-claude/src/host-store.ts`, `control/launcher.ts`, `host-link/watch.ts`, `wiring.ts` + tests -- `HostRecord.startTime: string | null` (missing or malformed reads as null, the record stays valid); written without delaying a launch; backfilled after a relink, only while the link is open and record, link and probed pid agree. Watcher per matrix: POSIX keeps the `ps` title rule, win32 uses `identify`; the HL5 retry asks `identify` on its first and every 10th tick. `spawnDetached` and `killTree` in the launcher.
- [ ] `packages/provider-claude/src/agents-poller/poller.ts` + test -- `killTree`; win32 kills the tree, still settles at once.
- [ ] `packages/session-host/src/host.ts` + test -- `windowsHide: true` for the CLI; `killCli` on win32 goes straight to `killTree(SIGKILL)` (a `SIGTERM` there is already a hard kill that leaves the tools running).
- [ ] `packages/cli/src/install/hosts.ts` + test -- identity read right after `ready`, checked before SIGTERM per matrix; win32 uses `killTree(SIGKILL)`.
- [ ] `launcher.ts` `cleanHostEnv`/`claudeBinUsable`, `core/src/config.ts`, `setup/inputs.ts` + tests -- win32: prefixes matched and `PWD` replaced case-insensitively; the claude binary found as `~/.local/bin/claude.exe`, else `resolveProgram`; the host spec and the poller get the resolved exe. POSIX code paths unchanged.
- [ ] Swttch gate (`wiring.ts`, `setup/checks.ts`, `setup/diagnose.ts`) + tests -- one `swttchSupported(platform)` (darwin only) in `packages/provider-claude/src/swttch/`; elsewhere the registry is disabled whatever the config says, no `swttchHolder` in a spec, and doctor prints no Swttch check, version or text.
- [ ] Replace the four `isAlive` copies with the platform one (keep `process-probe.ts`'s export name).

**Acceptance Criteria:**
- Given a running core, when `POST /admin/v1/shutdown` is sent over `admin.sock`, then the client gets 202, the core exits 0, `core.lock` and `admin.sock` are gone and `last_clean_shutdown_at` is set, as after SIGTERM (real-process test beside `core/test/boot.test.ts`).
- Given a core and a host with no start time in lock and record, when a new core starts, then it exits 75 while the old core lives, and after that core dies the new one relinks the host and the record gains a start time (real-process test).
- Given macOS, when a launch fails or a poll times out, then the signals and their order are those of today (existing tests pass unchanged except for awaited calls and the additive field).

## Implementation Notes

## Plan Change Log

## Review Triage Log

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
