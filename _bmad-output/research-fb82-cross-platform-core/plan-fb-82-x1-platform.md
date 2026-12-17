---
title: 'FB-82 X1: packages/platform skeleton (paths, power), node launcher, cross-env, os.homedir'
type: feature
ticket: 'FB-82-X1'
created: '2026-12-17'
status: built
baseline_revision: 'dc07603c54a21c3240c0ed60490353b61c92dfa0'
route: full
route_source: pinned
risk: low
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/research-fb82-cross-platform-core/research-fb82-cross-platform-core.md'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** OS-specific code (home dir, `~` expansion, executable lookup, wake detection, the `#!/bin/sh` CLI launcher, inline env in npm scripts) is scattered and macOS-only; FB-82 needs one hub-independent place that later stories (X2-X12) build on, for native Windows and Linux cores.

**Approach:** Add workspace package `@agent-hub/platform` (`packages/platform`, no hub dependencies) with `paths` and `power` modules that pick their implementation once from `process.platform` and accept injected fakes; wire the few existing call sites to it; add a node launcher `bin/agent-hub.mjs` and `cross-env`. macOS behaviour stays identical.

## Boundaries & Constraints

**Always:** `packages/platform` imports only `node:*` built-ins (no `@agent-hub/*`, no npm deps). Every module exposes a `create*({platform, env, ...})` factory plus defaults built from the real process. Tests cover darwin, linux and win32 by injection (never by running on those OSes). Behaviour on darwin is unchanged: same home, same state dir, same wake verdicts, same CLI output.

**Never:** hook shim (X2), FileGuard/`O_NOFOLLOW`/modes (X3), CI workflow (X4), ProcessTable/`ps` (X5), contract `absolutePath`, core domain `isUnder`/`projects.ts` `~\` (X6), launcher/claudeBin resolution in provider-claude (X7), ServiceManager/launchd (X9). Do not touch `packages/core/src/roster*`, provider-claude session reducer, attention or watchdog code. Do not change `packages/core/src/main.ts` (WakeDetector keeps its constructor and methods).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| home darwin/linux | env `HOME=/Users/u` | `homeDir()` = `/Users/u`; empty/absent HOME -> `os.homedir()` | none |
| home win32 | env `USERPROFILE=C:\Users\u`, no HOME | `C:\Users\u` | absent -> `os.homedir()` |
| `~` expansion | `~`, `~/x`; win32 also `~\x` | home, `<home>/x`; `~\x` expands only on win32; `~user` untouched | none |
| state dir | `AGENT_HUB_HOME` unset / `~/h` / `/abs` | `<home>/.agent-hub` / expanded / resolved | none |
| isAbsoluteAnyOs | `/a`, `C:\a`, `c:/a`, `\\srv\s`, `\\?\C:\a`, `C:a`, `a/b` | true, true, true, false, false, false, false (same on every host OS) | none |
| samePath / isUnder | win32 `C:\A\b` vs `c:/a/B` | equal (case-insensitive, either separator); darwin/linux case-sensitive; `isUnder(x,x)` true; `/a/bc` not under `/a/b` | none |
| resolveExecutable posix | `claude` with PATH dirs | first PATH entry that is a file with X_OK; `a/b` or absolute checked directly | not found -> `null` |
| resolveExecutable win32 | `claude`, `Path=C:\bin`, PATHEXT `.EXE;.CMD` | `C:\bin\claude.EXE` (tries each PATHEXT ext; name already carrying a PATHEXT ext is tried as is); env key matched case-insensitively; default PATHEXT `.COM;.EXE;.BAT;.CMD` | not found -> `null` |
| wake darwin/linux | wall advances 40 s more than mono between ticks | one wake (strategy `monotonic`, today's rule) | handler throw logged, detector keeps running |
| wake win32 | wall advances 40 s more than `tickMs` since last tick, mono also advanced | one wake (strategy `drift`) | same |
| no wake | clocks in step, or wall moves backwards | no wake on any strategy | none |

</intent-contract>

## Code Map

- `package.json` -- workspaces list, `build`/`typecheck` `tsc -b` lists (add `packages/platform` first), `e2e` script uses `AGENT_HUB_E2E=1 node ...` (R63).
- `tsconfig.base.json` -- shared compiler options; copy `packages/mcp-share/{package.json,tsconfig.json}` shape for the new package (exports with `development` condition -> `src`, default -> `dist`).
- `vitest.config.ts` -- projects `packages/*`: new package is picked up automatically.
- `packages/core/src/wake.ts` + `wake.test.ts` -- `WakeDetector` (mono vs wall, `injectJump`, logs `wake_detected`/`wake_handler_failed`); keep its public API and tests green, delegate the jump computation and strategy to platform `power`.
- `packages/core/src/settings.ts:50-54` -- `expandHome` (exported; check callers with grep) -> delegate to platform.
- `packages/cli/src/admin-client.ts:6-11` -- duplicate `~` expansion -> platform `stateDir({env})`.
- `packages/cli/src/install/context.ts:121-128` -- `expandAgainst`, `ctx.env.HOME` (R04); tests inject `env.HOME` (`packages/cli/test/install-support.ts:159`), so home must come from the injected env via platform `homeDir({env})`, falling back to `os.homedir()`. `cliBin` at :69 and doc at :32.
- `packages/cli/bin/agent-hub` -- sh launcher (R64); `packages/cli/package.json` `bin`. `packages/cli/src/main.ts` ends `if (import.meta.main) ...`; `run(argv)` is exported.
- `packages/cli/src/install/preflight.ts:92` `linkPointsTo`; `commands/install.ts:126,229`, `commands/uninstall.ts:173,334` use `ctx.cliBin`.
- `packages/core/tsconfig.json`, `packages/cli/tsconfig.json`, their `package.json` -- add reference/dependency on platform.
- `e2e/src/select-map.ts` -- an unmapped path selects all e2e; leave as is (platform is a shared building block).

## Tasks & Acceptance

**Execution:**
- [x] `packages/platform/{package.json,tsconfig.json}` -- new package `@agent-hub/platform` 0.1.0, exports `.`, `./paths`, `./power`; no dependencies -- shared base.
- [x] `packages/platform/src/os.ts` -- `type OsKind = "darwin" | "linux" | "win32"`; `osKind(platform = process.platform)` maps any other POSIX platform to `"linux"`.
- [x] `packages/platform/src/paths.ts` -- `createPaths(deps?: {platform?, env?, homedir?, isFile?, isExecutable?})` returning `{homeDir, stateDir, expandHome, samePath, isUnder, resolveExecutable}` per the matrix (use `path.win32`/`path.posix` by kind); free functions `isAbsoluteAnyOs` (pure) and defaults bound to the real process (`homeDir()`, `stateDir()`, ... accepting optional `{env}`).
- [x] `packages/platform/src/power.ts` -- `WakeStrategy = "monotonic" | "drift"`, `wakeStrategyFor(kind)` (win32 -> drift, else monotonic), `wakeJump(strategy, prev, now, tickMs)`, `createWakeDetector({jumpMs, tickMs, onWake(jumpMs), onError?, clock?, timers?, platform?, strategy?})` with `start/stop/tick/injectJump`; 1 s timer via injectable `{set, clear}` (unref'd default).
- [x] `packages/platform/src/index.ts` -- re-exports.
- [x] `packages/platform/src/{paths,power,os}.test.ts` + `boundary.test.ts` -- matrix cases for all three kinds; boundary test asserts platform sources import only `node:*` and relative files.
- [x] `packages/core/src/wake.ts` -- keep `WakeDetector` class/options/log events; compute via platform (strategy from `process.platform`, overridable `strategy` option for tests); add a drift test to `wake.test.ts`.
- [x] `packages/core/src/settings.ts`, `packages/cli/src/admin-client.ts`, `packages/cli/src/install/context.ts` -- use platform `expandHome`/`stateDir`/`homeDir({env})`.
- [x] `packages/cli/bin/agent-hub.mjs` -- `#!/usr/bin/env node`, imports `../dist/main.js` and sets `process.exitCode = await run(process.argv.slice(2))`; mode 0755; `package.json` `bin` -> it; `ctx.cliBin` -> it. Keep `bin/agent-hub` (sh) as a legacy target: install re-points a link that targets it, uninstall removes a link that targets either.
- [x] `package.json` -- workspace + build/typecheck entries, `cross-env` devDependency (exact version), `e2e` script -> `cross-env AGENT_HUB_E2E=1 node ...`; `npm install` updates `package-lock.json`.
- [x] `docs/decisions.md` -- entry 2026-12-17 (newest first): the package, its no-dependency rule, the factory/injection rule, wake strategies per OS, launcher, cross-env.

**Acceptance Criteria:**
- Given a built checkout on macOS, when `node packages/cli/bin/agent-hub.mjs --help` runs (also through a symlink to it), then it prints the same usage as `packages/cli/bin/agent-hub --help`.
- Given `agent-hub install` in the temp-HOME test harness, when it runs, then the link points at `bin/agent-hub.mjs`; a pre-existing link to `bin/agent-hub` is re-pointed on install and removed on uninstall.
- Given the core started with no `AGENT_HUB_HOME`, when it reads settings, then its state dir is `~/.agent-hub` exactly as before.
- Given `npm run e2e`, when invoked, then `AGENT_HUB_E2E=1` reaches `e2e/src/run.ts` via cross-env.

## Implementation Notes

- Core `wake.ts` keeps `WakeDetector` (same options, log events, `injectJump`) and gains an optional `strategy`; computation lives in `createWakeDetector`.
- Install re-points any non-matching link already; uninstall uses a new `linkPointsToCli` (cliBin or legacy `bin/agent-hub`).
- `packages/hook-shim` `events.test.ts` (shim mode 0755) fails in this worktree only because the checkout was made under umask 077 (file is 0700 on disk, 100755 in git); unrelated to this change.

## Plan Change Log

## Review Triage Log

### 2026-12-17 — Review pass
- verdicts: 3 findings — high 0, medium 3, low 0, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` AC2 legacy link (re-point on install, remove on uninstall) had no test — added two tests in `packages/cli/test/install.test.ts`.
  - `[medium]` `[patch]` core drift test could not tell strategies apart (wall moved beyond mono) — replaced with both clocks advancing 41 s: drift wakes, monotonic does not.
  - `[medium]` `[patch]` `expandAgainst` ignored `userHome` on win32 (HOME passed, USERPROFILE read) — now `createPaths({ env: {}, homedir: () => userHome }).expandHome(path)`.

## Design Notes

Wake strategy per OS keeps macOS identical: darwin and linux keep today's wall-vs-monotonic rule (Linux `CLOCK_MONOTONIC` stops in suspend), win32 uses timer drift (`wallDelta - tickMs`) because QPC keeps counting through sleep (research §2, R49). Drift alone would also flag a 30 s event-loop stall as a wake; acceptable on win32, avoided on macOS.

Defaults read the real process lazily (call time), so tests that mutate env still work:
```ts
export const homeDir = (o?: { env?: NodeJS.ProcessEnv }) => createPaths({ env: o?.env }).homeDir();
```

## Verification

**Commands:**
- `npm install` -- expected: workspace link `node_modules/@agent-hub/platform` exists
- `npm run build && npm run typecheck` -- expected: exit 0
- `npx biome check .` -- expected: no errors
- `npm run contract:check` -- expected: exit 0
- `npx vitest run packages/platform packages/core/src/wake.test.ts packages/cli` -- expected: all pass
- `npm test` -- expected: all pass
- `npm run e2e:changed` -- run by the orchestrator under the machine-wide e2e lock; the implementer does NOT run any e2e

## Auto Run Result

Status: built

- Summary: new workspace package `@agent-hub/platform` (`paths`, `power`, `os`; node built-ins only, injectable factories, darwin/linux/win32 unit tests); core wake detection and `~`/state-dir expansion in core and CLI delegate to it; CLI launcher `packages/cli/bin/agent-hub.mjs`; `cross-env` for the `e2e` script; decisions entry.
- Files: `packages/platform/**` (new), `packages/core/src/{wake,settings}.ts`, `wake.test.ts`, `packages/cli/src/{admin-client,install/context,install/preflight,commands/uninstall}.ts`, `packages/cli/bin/agent-hub.mjs`, `packages/cli/test/install.test.ts`, package.json/tsconfig wiring, `package-lock.json`, `docs/decisions.md`.
- Review: 3 medium patched, 0 deferred, 0 rejected.
- Follow-up review recommended: false (no high; patches were test coverage and one latent win32 path, verified).
- Verification: build, typecheck, biome, contract:check pass; `npm test` 3368 passed, 1 failed (pre-existing worktree file mode of the hook shim, see Implementation Notes); `npm run e2e:changed --since <baseline>` selected the full set (shared paths): gate E01-E06 54 steps PASS, vitest e2e all passed, exit 0.
- Residual risk: launcher and legacy-link handling verified by unit tests and a `--help` diff, not by a real `agent-hub install` on this Mac.
