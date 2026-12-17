---
title: 'FB-82 X3: FileGuard (confined open, private modes, atomic write)'
type: refactor
ticket: ''
created: '2026-12-17'
status: built
baseline_revision: 'b8fde1dbd88a5f0f821c7eb7c83346fc24b55c28'
route: full
route_source: pinned
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/research-fb82-cross-platform-core/research-fb82-cross-platform-core.md'
  - '{project-root}/_bmad-output/research-fb82-cross-platform-core/plan-fb-82-x1-platform.md'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** The hub's file defences are POSIX-only: four opens rely on `constants.O_NOFOLLOW`, which is `undefined` on Windows, so OR-ing it in silently drops the symlink defence; `chmod 0600/0700` and the uploads `mode & 0o077` self-heal are no-ops (or run every time) on win32; the installer's atomic write fsyncs a directory and renames once, which fails or races on Windows (inventory R30–R33, R40).

**Approach:** Add a `fs` module to `@agent-hub/platform` with `createFileGuard({platform, ...})` (X1 factory/injection rule) providing `openConfined`, `secureDir`/`secureFile`, `hasLooseMode`, `renameReplace` (win32 retry), `fsyncDir` (no-op on win32) and `writeAtomic`; route the four `O_NOFOLLOW` sites, the uploads modes and the core/session-host chmod sites, and the installer's atomic write through it. darwin/linux behaviour stays byte-for-byte the same.

## Boundaries & Constraints

**Always:**
- darwin and linux keep exactly today's syscalls and outcomes: `open(path, flags | O_NOFOLLOW, mode)`, `mkdir 0700` + `chmod 0700`, `chmod 0600`, a single `rename`, best-effort directory fsync. Same error codes (`ELOOP` from a final symlink), same refusal codes (`path_outside_project`, `not_found`, `not_regular`, `unsafe_folder`), same messages.
- Every existing test passes unchanged (security tests in `artifacts`, `uploads`, `images`, cli `atomic` tests); do not edit existing assertions.
- `packages/platform` imports only `node:*` (its `boundary.test.ts`); new tests cover darwin, linux and win32 branches by injecting `platform` and fake fs functions, never by running on those OSes.
- win32 `openConfined`: when flags contain `O_CREAT|O_EXCL`, open directly (exclusive create refuses an existing name, link or not); otherwise `lstat` (bigint) → refuse a symlink (libuv reports junctions as symlinks too) with an `ELOOP`-coded error → open → `handle.stat({bigint:true})` → `dev`+`ino` must equal the lstat's, else close and throw `ELOOP`. Errors from `lstat` (e.g. `ENOENT`) propagate as-is, so callers' `ENOENT` branches still work.
- win32 `secureDir` = recursive `mkdir` only; `secureFile` = no-op; `hasLooseMode` = false. This is a documented best effort: confidentiality relies on the profile ACL until X10 adds the `icacls` grant and doctor check.
- win32 `renameReplace` retries on `EPERM`/`EBUSY`/`EACCES` (5 attempts, backoff 10, 20, 40, 80 ms), then throws the last error; POSIX renames once.

**Never:**
- No `icacls`/ACL code (X10); no change to path containment or case-insensitive compare (`isUnder`, X6); no hook shim or `cli/install/settings-block` (X2); no `process-probe.ts` (X5); no CI (X4).
- No edits to FB-49 areas (roster, provider-claude session reducer, attention, watchdog, steer). Leave `provider-claude` token/record files and `session-host/src/swttch-holder.ts` chmods for X7/X8 (macOS-only or rewritten there); `process.umask(0o077)` stays.
- No npm packages (`write-file-atomic` etc.).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Regular file, any OS | `openConfined(file, O_RDONLY)` | handle to the file | none |
| Final symlink, darwin/linux | path is a symlink | open called with `O_NOFOLLOW` | `ELOOP` from the OS |
| Final symlink/junction, win32 | lstat says symlink | open never called | throws `ELOOP` error naming the path |
| Swap after lstat, win32 | fstat dev/ino differ from lstat | handle closed | throws `ELOOP` |
| Missing file, win32 | lstat `ENOENT` | open never called | `ENOENT` propagates |
| Exclusive create, win32 | flags include `O_CREAT|O_EXCL` | no lstat; open with mode | OS error (`EEXIST`) propagates |
| Loose dir mode | mode `0o755` | darwin/linux `hasLooseMode` true; win32 false | none |
| Rename locked, win32 | rename throws `EBUSY` twice then succeeds | replaced after 3 attempts | after 5 failures the last error is thrown |
| Rename fails, POSIX | rename throws `EBUSY` | no retry | error thrown at once |
| fsyncDir | any dir | POSIX opens + fsyncs best effort; win32 does nothing | errors swallowed |

</intent-contract>

## Code Map

- `packages/platform/src/{os,paths}.ts`, `paths.test.ts` -- X1 pattern to copy: `osKind`, `create*(deps)` with injectable functions, defaults bound at call time.
- `packages/platform/package.json`, `src/index.ts` -- add the `./fs` export (development/types/default) and re-export.
- `packages/core/src/domain/artifacts.ts:180` -- the core's own `openConfined` (realpath containment, keeps its name and logic); only the `open(...)` call becomes the guard's, flags `O_RDONLY | O_NONBLOCK` (use `constants.O_NONBLOCK ?? 0`).
- `packages/core/src/domain/uploads.ts:193-196` (constructor mkdir/chmod root), `:378` (exclusive `.part` create), `:449` (self-heal `if ((info.mode & 0o077) !== 0) await chmod(dir, 0o700)` → `hasLooseMode`), `:549` (`openImage`).
- `packages/session-host/src/images.ts:62` -- read open; session-host has no platform dependency yet: add `"@agent-hub/platform": "0.1.0"` to its `package.json` and `{ "path": "../platform" }` to its `tsconfig.json` references (core is the model), then `npm install` to refresh the lockfile workspace link.
- `packages/core/src/main.ts:137-142,165`, `store/db.ts:46`, `api/push/vapid.ts:55,61`; `packages/session-host/src/main.ts:68-69`, `server.ts:112` -- chmod sites → `secureDirSync`/`secureFileSync`. Plain `mkdir {mode}` calls without chmod and `writeFileSync/appendFileSync {mode:0o600}` stay.
- `packages/cli/src/install/atomic.ts` -- keep its API (`writeAtomic`, `editAtomically`, symlink-following `resolveTarget`, temp naming `.<name>.agent-hub-<pid>-<hex>.tmp`); replace its `fsyncDir` and the two `renameSync` calls with the guard's `fsyncDir`/`renameReplace`. The platform `writeAtomic(path, bytes, mode)` is the generic temp+fsync+renameReplace+fsyncDir (no symlink following); cli `writeAtomic` calls it on the resolved target.

## Tasks & Acceptance

**Execution:**
- [x] `packages/platform/src/fs.ts` -- `createFileGuard(deps)` returning `FileGuard` (`openConfined`, `secureDir`, `secureDirSync`, `secureFile`, `secureFileSync`, `hasLooseMode`, `renameReplace` (sync), `fsyncDir` (sync), `writeAtomic` (sync)); deps: `platform`, fs functions, `sleepSync` (default `Atomics.wait`); export a default `fileGuard` bound to the real process. JSDoc states the win32 best effort and the X10 follow-up.
- [x] `packages/platform/src/fs.test.ts` -- every matrix row for darwin, linux, win32 via injection, plus real-fs tests on this Mac: symlink refused with `ELOOP`, 0700/0600 modes applied, `writeAtomic` replaces content and mode.
- [x] `packages/platform/package.json`, `src/index.ts` -- export `./fs`.
- [x] `packages/core/src/domain/{artifacts,uploads}.ts`, `packages/session-host/src/images.ts` -- use `fileGuard.openConfined`, `secureDirSync`, `hasLooseMode` as in the Code Map.
- [x] `packages/core/src/{main.ts,store/db.ts,api/push/vapid.ts}`, `packages/session-host/src/{main.ts,server.ts}` -- chmod sites through the guard.
- [x] `packages/session-host/{package.json,tsconfig.json}`, `package-lock.json` -- platform dependency.
- [x] `packages/cli/src/install/atomic.ts` -- delegate rename/fsyncDir/write to the guard.
- [x] `docs/decisions.md` -- top entry "2026-12-17 — FB-82 X3: FileGuard" (API, win32 semantics, deferred sites and their stories).

**Acceptance Criteria:**
- Given the full unit suite, when `npm test` runs, then every pre-existing test passes with no edited assertion and the new `fs.test.ts` passes.
- Given the four former `O_NOFOLLOW` sites, when `grep -rn O_NOFOLLOW packages/*/src` runs, then the only hit is inside `packages/platform/src/fs.ts`.
- Given a symlink planted as an artifact, upload or image path on this Mac, when it is opened, then the refusal is the same as before (existing e2e/unit security tests green; `npm run e2e:changed` passes).

## Implementation Notes

- Sonnet implemented; orchestrator kept the uploads self-heal as `chmod(dir, 0o700)` behind `hasLooseMode` (no extra mkdir) and renamed the internal error helper.
- `npm test` under the worktree's 077 umask failed mode tests (cli install, hook-shim 0755): environment, not code; rerun with `umask 022` after `chmod 755 packages/hook-shim/agent-hub-hook` (git tracks only the x bit, no diff).
- One load flake: `provider-claude/src/agents-poller/poller.test.ts` `/usr/bin/time` CPU test timed out in the full run (other agents' builds on the machine), passed 31/31 alone; file untouched by this story.

## Plan Change Log

## Review Triage Log

### 2026-12-17 — Review pass
- verdicts: 4 findings — high 0, medium 0, low 4, false 0, maybe-false 0
- findings:
  - `[low]` `[reject]` AC2 grep also hits `platform/src/fs.test.ts` (test title and the assertion of the very flag) — production code names `O_NOFOLLOW` only in `fs.ts`, which is the AC's purpose; hiding the flag name from the assertion would make the test less clear.
  - `[low]` `[reject]` cli `atomic.ts` `writeTemp` duplicates the guard's temp write — out of the Code Map's scope; consolidating needs a new public temp-writer on the guard; both copies sit in one repo and have one caller each, drift is unlikely to bite.
  - `[low]` `[patch]` redundant win32 branch in `secureDirSync` — collapsed to one `mkdir` + `if (!win) chmod`.
  - `[low]` `[patch]` stray blank lines before the first import in `vapid.ts`, core `main.ts`, session-host `main.ts` — removed.

## Design Notes

One default instance (`export const fileGuard = createFileGuard()`) keeps call sites one-line; injection is only for platform tests. `renameReplace`/`fsyncDir`/`writeAtomic` are sync because their only caller (installer) is sync. The win32 identity check uses bigint stats so 64-bit file indexes never lose precision.

```ts
// call site after the change (artifacts.ts)
handle = await fileGuard.openConfined(real, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
```

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: no errors
- `npx biome check .` -- expected: clean
- `npm run contract:check` -- expected: pass
- `npm test` -- expected: all green
- `npm run e2e:changed` (under the e2e lock) -- expected: all selected groups pass

## Auto Run Result

Status: built

- **Change:** `@agent-hub/platform/fs` (`createFileGuard`, default `fileGuard`: `openConfined`, `secureDir(Sync)`, `secureFile(Sync)`, `hasLooseMode`, `renameReplace`, `fsyncDir`, `writeAtomic`); the four `O_NOFOLLOW` opens, uploads modes, core/session-host chmod sites and the installer's atomic write go through it; darwin/linux syscalls unchanged.
- **Files:** `packages/platform/src/fs.ts` (+ `fs.test.ts`, export), `core/src/domain/{artifacts,uploads}.ts`, `core/src/{main.ts,store/db.ts,api/push/vapid.ts}`, `session-host/src/{images,main,server}.ts` (+ platform dependency), `cli/src/install/atomic.ts`, `docs/decisions.md`.
- **Review:** 4 low findings: 2 patched, 2 rejected (reasons in the triage log), 0 deferred. Follow-up review: false (no high or medium patched).
- **Verification:** build, typecheck, biome (937 files clean), contract:check (unchanged), `npm test` 3397 passed / 1 load flake (passes alone); after review fixes: platform, core domain, session-host, cli tests 423/423; `npm run e2e:changed --since b8fde1d` (full set: shared path changed): gate 54/54 passed, vitest e2e 25 files, 95 passed, 6 todo (626 s). A first run failed only E01 step 14 because this plan file was uncommitted (git status check).
- **Residual risks:** win32 branches are tested only by injection (CI on Windows is X4/X11); win32 confidentiality is best effort until X10 (`icacls`); win32 path containment stays case-sensitive until X6.
