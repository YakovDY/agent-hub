---
title: 'FB-82 X3: FileGuard (confined open, private modes, atomic write)'
type: refactor
ticket: ''
created: '2026-12-17'
status: in-review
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
- [ ] `packages/platform/src/fs.ts` -- `createFileGuard(deps)` returning `FileGuard` (`openConfined`, `secureDir`, `secureDirSync`, `secureFile`, `secureFileSync`, `hasLooseMode`, `renameReplace` (sync), `fsyncDir` (sync), `writeAtomic` (sync)); deps: `platform`, fs functions, `sleepSync` (default `Atomics.wait`); export a default `fileGuard` bound to the real process. JSDoc states the win32 best effort and the X10 follow-up.
- [ ] `packages/platform/src/fs.test.ts` -- every matrix row for darwin, linux, win32 via injection, plus real-fs tests on this Mac: symlink refused with `ELOOP`, 0700/0600 modes applied, `writeAtomic` replaces content and mode.
- [ ] `packages/platform/package.json`, `src/index.ts` -- export `./fs`.
- [ ] `packages/core/src/domain/{artifacts,uploads}.ts`, `packages/session-host/src/images.ts` -- use `fileGuard.openConfined`, `secureDirSync`, `hasLooseMode` as in the Code Map.
- [ ] `packages/core/src/{main.ts,store/db.ts,api/push/vapid.ts}`, `packages/session-host/src/{main.ts,server.ts}` -- chmod sites through the guard.
- [ ] `packages/session-host/{package.json,tsconfig.json}`, `package-lock.json` -- platform dependency.
- [ ] `packages/cli/src/install/atomic.ts` -- delegate rename/fsyncDir/write to the guard.
- [ ] `docs/decisions.md` -- top entry "2026-12-17 — FB-82 X3: FileGuard" (API, win32 semantics, deferred sites and their stories).

**Acceptance Criteria:**
- Given the full unit suite, when `npm test` runs, then every pre-existing test passes with no edited assertion and the new `fs.test.ts` passes.
- Given the four former `O_NOFOLLOW` sites, when `grep -rn O_NOFOLLOW packages/*/src` runs, then the only hit is inside `packages/platform/src/fs.ts`.
- Given a symlink planted as an artifact, upload or image path on this Mac, when it is opened, then the refusal is the same as before (existing e2e/unit security tests green; `npm run e2e:changed` passes).

## Implementation Notes

## Plan Change Log

## Review Triage Log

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
