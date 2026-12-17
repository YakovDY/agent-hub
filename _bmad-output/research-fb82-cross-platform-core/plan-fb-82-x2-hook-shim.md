---
title: 'FB-82 X2: hook shim in Node plus a per-OS settings block'
type: feature
ticket: 'FB-82-X2'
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
followup_review_recommended: true
context:
  - '{project-root}/_bmad-output/research-fb82-cross-platform-core/research-fb82-cross-platform-core.md'
  - '{project-root}/spikes/launch-probe/README.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** Every Claude Code hook runs `packages/hook-shim/agent-hub-hook`, a POSIX `sh` + `curl` script written into `~/.claude/settings.json` as a `sh`-quoted command string (inventory R41-R42). On native Windows there is no `sh` without Git Bash, so attention, approvals and the held `PermissionRequest` would all fail.

**Approach:** Add a Node shim `agent-hub-hook.mjs` with the same contract as the POSIX shim, and make the settings block per OS: darwin/linux keep the POSIX shim and the current command string byte for byte; win32 gets exec form `{command: <node.exe>, args: [<shim.mjs>, Event, maxTimeSec, stateDir]}`. Recognition (install re-run, uninstall, doctor) accepts both forms on every OS.

## Boundaries & Constraints

**Always:**
- macOS (and linux) output identical to today: same shim file, same `command` strings, same install plan text, same doctor results. Existing tests keep passing unchanged except where a signature gains an optional argument.
- Node shim contract = POSIX shim contract: always exit 0; never write to stderr; stdout only the core's response body on a status < 400 (`curl -s --fail`); drain stdin in every path; connect timeout 1 s; total timeout `maxTimeSec` (arg 2, default 3); home = arg 3, default `<home>/.agent-hub`; headers from `hook.token` lines (`Name: value`), `content-type: application/json`, `x-agent-hub-pid: <process.ppid>`; POST to `<first line of hook.url>/<Event>`. The token never appears in any argv.
- The shim is standalone: `node:*` built-ins only (it is copied into `<stateDir>/bin/`), no `@agent-hub/*` imports.
- Mode selection follows the X1 pattern: a `create*`/pure function taking `platform`, tested for darwin, linux and win32 by injection.

**Never:**
- Do not re-run `agent-hub install` on this Mac and do not touch `~/.claude` or `~/.agent-hub`.
- No service/launchd changes (X9), no `FileGuard`/atomic-write changes (X3), no CI (X4), no `process-probe.ts` (X5), no contract path changes (X6). No FB-49 areas (roster, provider-claude reducer, attention, watchdog, steer, `hook-ingress`).
- Do not change `e2e/src/support/hook-settings.ts` or `processes.ts` (macOS e2e keeps the POSIX shim).
- No `fetch`-only implementation without a 1 s connect timeout; no streaming partial bodies to stdout.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Posted | token+url, core 204/200 | one POST with payload byte-exact, auth header, pid = parent pid; 200 body written to stdout verbatim; exit 0 | — |
| Held PermissionRequest | maxTimeSec 86400, core answers after N s | waits (no early timeout), prints the decision JSON | — |
| Core down | closed port | exit 0, empty stdout/stderr, < 1.5 s | swallow |
| Core error | 401/500 with body | stdout empty, exit 0 | body discarded |
| Not installed | no `hook.token` or `hook.url` or no home | stdin drained, exit 0, no request | — |
| Slow core | answer after maxTimeSec | exit 0 silently at ~maxTimeSec, nothing printed | abort |
| Bad args | maxTimeSec not a positive number | stdin drained, exit 0, no request | — |
| CRLF files | `hook.url`/`hook.token` with `\r\n` | trimmed, works | — |
| Recognition | settings with POSIX string group, or exec-form group with `args[0] = <shim>.mjs` | both count as agent-hub groups on every platform; foreign hooks untouched | — |

</intent-contract>

## Code Map

- `packages/hook-shim/agent-hub-hook` -- POSIX shim, the contract reference; unchanged.
- `packages/hook-shim/package.json` -- `files`: add `agent-hub-hook.mjs`; description mentions both shims.
- `packages/hook-shim/test/shim.test.ts` -- POSIX shim tests (stub server, closed port, argv check); pattern to reuse for the Node shim tests.
- `packages/hook-shim/test/events.test.ts:79` -- asserts mode 0755 of the POSIX shim.
- `packages/cli/src/install/settings-block.ts` -- `startsWithShim`, `isAgentHubGroup(group, shim)`, `buildBlock(events, shim, stateDir)`, `stripBlock`, `applyBlock`, `hasBlock`. `shim` is `<stateDir>/bin/agent-hub-hook`; the Node shim is always `${shim}.mjs`, so recognition needs no new parameter.
- `packages/cli/src/install/context.ts` -- `InstallContext` (add optional `platform`, `nodeShimSource`), `installPaths` (`shim` stays the POSIX path; add `nodeShim`).
- `packages/cli/src/commands/install.ts:142,157,226,299` -- plan text lines, `prepareStateDir` shim copy, `applyBlock` call.
- `packages/cli/src/commands/uninstall.ts:80` -- `HUB_FILES` (add `bin/agent-hub-hook.mjs`); strip/restore use `isAgentHubGroup` via `stripBlock`/`hasBlock`.
- `packages/cli/src/doctor/checks.ts:607-670` -- `blockProblems` (uses `buildBlock`), `holdProblems` (regex on `command` only).
- `packages/cli/src/doctor/sources.ts:279,305,332` -- `isExecutable(paths.shim)`, `blockProblems` call.
- `packages/cli/test/settings-block.test.ts`, `install.test.ts`, `doctor.test.ts`, `install-support.ts` -- existing tests and the temp-HOME `testContext`.
- `packages/provider-claude/src/hook-ingress/ingress.ts:101` -- consumer of `x-agent-hub-pid` (read-only).

## Tasks & Acceptance

**Execution:**
- [x] `packages/hook-shim/agent-hub-hook.mjs` -- new Node shim (`#!/usr/bin/env node`, mode 0755 in git) per Design Notes -- the Windows hook path.
- [x] `packages/hook-shim/test/node-shim.test.ts` -- run the Node shim with `process.execPath` for every matrix row (reuse the stub/closed-port helpers by copying them, or extract them to `test/support.ts` and use from both files); assert pid header = test pid, body byte-exact for a 200 KB payload, 200 body on stdout, slow core (stub delays past `maxTimeSec` 1) exits ~1 s silently, held answer after 2 s with `maxTimeSec` 5 is printed, CRLF files, bad `maxTimeSec`, and that the token is absent from the child's argv (`process.argv` given to the shim).
- [x] `packages/cli/src/install/hook-form.ts` -- `hookForm({platform, nodePath})` returning `{kind:"posix"}` (darwin, linux, anything not win32) or `{kind:"node", nodePath}` (win32) -- the X1-style per-OS selector.
- [x] `packages/cli/src/install/settings-block.ts` -- `buildBlock(events, shim, stateDir, form = {kind:"posix"})`: posix unchanged; node → `{type:"command", command: nodePath, args:[`${shim}.mjs`, event, String(maxTimeSec), stateDir], async?, timeout}`. `applyBlock` gains the same optional `form`. `isAgentHubGroup` accepts a hook when its `command` starts with the POSIX shim (as today) OR it has `args` array whose first item equals `${shim}.mjs` and a string `command` -- on every platform.
- [x] `packages/cli/src/install/context.ts` -- `platform?: string` and `nodeShimSource` (`packages/hook-shim/agent-hub-hook.mjs`) on the context; `nodeShim` on `InstallPaths`.
- [x] `packages/cli/src/commands/install.ts` -- form from `hookForm({platform: ctx.platform ?? process.platform, nodePath: ctx.nodePath})`; copy only the shim of that form (posix: unchanged; node: `nodeShim` from `nodeShimSource`, mode 0755); pass the form to `applyBlock`; plan text on win32 shows `<nodePath> <nodeShim> <Event> <maxTimeSec> <stateDir>` (exec form) and the node shim file line; darwin text unchanged.
- [x] `packages/cli/src/commands/uninstall.ts` -- `HUB_FILES` gains `bin/agent-hub-hook.mjs`.
- [x] `packages/cli/src/doctor/checks.ts`, `sources.ts` -- `blockProblems` takes the optional form and passes it to `buildBlock`; `holdProblems` also finds exec-form hooks (`args[0]` ends with `agent-hub-hook.mjs`, `args[1] === "PermissionRequest"`); `shimExecutable` checks `nodeShim` is a file on the node form, `isExecutable(shim)` otherwise.
- [x] `packages/cli/test/hook-form.test.ts`, `settings-block.test.ts`, `doctor.test.ts`, `install.test.ts` -- darwin/linux/win32 form selection; exec-form block shape; recognition of both forms (strip removes both, leaves a foreign hook whose `args[0]` is another `.mjs`); `holdProblems` on exec form; one install run with `platform: "win32"` in a temp HOME writes the exec-form block and `agent-hub-hook.mjs`, and uninstall removes it (if launchd steps make a win32 install run impossible in tests, cover install+uninstall through the settings functions and state it in Implementation Notes).
- [x] `docs/decisions.md` -- top entry `2026-12-17 — FB-82 X2: Node hook shim, per-OS settings block` (AD-23 amendment: POSIX shim default on darwin/linux, Node shim exec form on win32; node:http instead of fetch for the connect timeout; whole-body buffering; doctor flags a moved node.exe as block drift).

**Acceptance Criteria:**
- Given a darwin or linux install context, when the block is built and the install plan printed, then the bytes equal those on `master` (existing tests unchanged pass).
- Given a win32 context, when the block is built, then each event's hook is exec form with `command` = the context's node path and `args` = `[<stateDir>/bin/agent-hub-hook.mjs, Event, maxTimeSec, stateDir]`, `PermissionRequest` synchronous with timeout 86400, and doctor's block and hold checks pass on it.
- Given settings holding a POSIX-form block and/or an exec-form block plus foreign hooks, when uninstall strips on any platform, then only agent-hub groups go.
- Given the Node shim and the POSIX shim run against the same stub cores, when every matrix row is exercised, then exit code, stdout, stderr and the received request match.

## Implementation Notes

- Node shim `packages/hook-shim/agent-hub-hook.mjs` (mode 0755) built per Design Notes; also hardened against a throwing `process.stdout`/`stderr` (EPIPE) and a bad URL.
- `hookForm` in `packages/cli/src/install/hook-form.ts`; `buildBlock`/`applyBlock`/`blockProblems` take an optional form (default posix, output unchanged). `isAgentHubGroup` accepts exec-form groups on every OS. `InstallContext` gained `nodeShimSource` and optional `platform`; `InstallPaths.nodeShim`. Install copies only the shim of the active form; uninstall's `HUB_FILES` lists the `.mjs`. Doctor derives the form from `ctx.platform ?? process.platform`.
- A full win32 install/uninstall round trip runs in `install.test.ts` through `ctx.platform = "win32"` (launchctl stubs still apply; only the hook form differs).
- Node shim tests cover every matrix row; the "token absent from argv" row is structural (the shim receives only Event, maxTimeSec, home) plus the auth header being read from the file.
- Intended divergence from the POSIX shim: a non-positive or non-numeric `maxTimeSec` makes the Node shim drain stdin and exit without a request; curl treats `--max-time 0` as no limit and fails on a non-numeric value without draining stdin. The installer writes only positive values from `events.json`.
- `test/parity.test.ts` runs both shims against the same stub cores (204, 200, 401, 500, closed port, no token, no url); the argv test reads the live child's command line with `ps`.
- e2e not run (orchestrator's job); e2e support files untouched.

## Plan Change Log

## Review Triage Log

### 2026-12-17 — Review pass
- verdicts: 4 findings — high 0, medium 2, low 2, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` Node-shim "token not in argv" test asserts on a local array, never the child's real argv — fix sent to the implementer (read the held child's command line with `ps`); applied after hand-back (ps-based argv check; parity.test.ts; decisions note).
  - `[medium]` `[patch]` AC4 (POSIX and Node shims match on the same stub cores) has no side-by-side test; bad-maxTimeSec row intentionally diverges and is not recorded — fix sent (parity test + decisions note); applied after hand-back (ps-based argv check; parity.test.ts; decisions note).
  - `[low]` `[reject]` Doctor text says "executable" on win32 where only file existence is checked — cosmetic, fixing needs a per-OS message branch; X10 reworks doctor per OS.
  - `[low]` `[reject]` `holdProblems` exec-form match uses `endsWith` while `isAgentHubGroup` is exact — mirrors the existing POSIX regex rule; the plan asked for it.

## Design Notes

**Why POSIX stays default on macOS:** proven on the hottest path (every hook event), no Node start-up (~40 ms) per event, and the user asked for identical macOS behaviour; the research recommends it (AD-23 amendment). The Node shim is a sibling, not a replacement.

**Node shim shape (≈60 lines):**
```js
process.on("uncaughtException", () => process.exit(0));
const [ev, mtArg = "3", home = join(homeDir(), ".agent-hub")] = process.argv.slice(2);
const stdin = await readAll(process.stdin);          // always drain first
// missing/unreadable token or url, or mt not > 0 → exit 0
// headers: each non-empty token line split at the first ":" (trim, drop \r)
// http/https.request(url + "/" + ev, {method:"POST", headers:{..., "content-length"}})
//   connect timer 1000 ms cleared on socket "connect"; total timer mt*1000 → destroy, exit 0
//   status >= 400 → resume() and exit 0; else buffer body, then stdout.write(body, () => exit 0)
```
`homeDir()` mirrors X1: win32 `USERPROFILE`, else `HOME`, else `os.homedir()`. `fetch` is not used: it has no connect timeout without an undici dispatcher, which is not importable from a standalone file. Buffering the whole body differs from curl only on a body cut by the timeout (curl would print a partial JSON; we print nothing, which Claude treats like no hook answer: fail-open is unchanged).

**Recognition:** keyed on the one POSIX path `shim`; the Node path is derived (`${shim}.mjs`), so every existing call site keeps its signature. Exact string compare on `args[0]` (the installer wrote it).

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: pass
- `npx biome check .` -- expected: no errors
- `npm run contract:check` -- expected: pass
- `npx vitest run packages/hook-shim packages/cli` -- expected: all pass
- `npm test` -- expected: all pass
- `npm run e2e:changed` (under the machine-wide e2e lock) -- expected: pass

## Auto Run Result

Status: built

- Summary: Node hook shim (`agent-hub-hook.mjs`) with the POSIX shim's contract; per-OS hook form (darwin/linux POSIX string unchanged, win32 exec form); recognition of both forms in install, uninstall and doctor.
- Review: 4 findings; 2 medium patched (argv test now reads the live child's command line; POSIX/Node parity test), 2 low rejected (doctor wording on win32; endsWith hold match mirrors the POSIX regex).
- Verification: build, typecheck, biome, contract:check pass; hook-shim + cli vitest 167/167; full npm test 3399 passed, 1 unrelated flake (poller CPU test, passed on rerun). e2e:changed passed (gate 54/54, vitest e2e 25 files, 95 passed, 6 todo).
- Follow-up review: recommended by the workflow rule (2 medium patched); per the orchestrator's rule (second pass only after a high) not needed.
- Residual risks: win32 path unit-tested only (exec form ppid = claude.exe and Node start-up cost to check on the PC in X12); a moved node.exe shows as doctor block drift until re-install.
