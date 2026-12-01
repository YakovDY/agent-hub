---
title: 'One command installs and uninstalls the hub'
type: feature
ticket: '6'
created: '2026-12-01'
status: built
baseline_revision: '0964d518d319a9c153b2f1e8625836b72d6f74c5'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/tickets/story-one-command-installs-and-uninstalls-the-hub.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The hub has no installer: the hook block, the LaunchAgent (start at login, R4) and the state dir must be set up by hand, and nothing can remove them exactly (R8).

**Approach:** Add `agent-hub install [--dry-run] [--yes] [--rotate-token]` and `agent-hub uninstall [--yes] [--keep-data]` to `packages/cli`, following arch-epic "Installer and uninstaller (AD-28)" step by step, with every path derived from `HOME`/`AGENT_HUB_HOME` and every system call (launchctl, node version, core main path) injectable so tests run on a temp `HOME` with a recording `launchctl` stub.

## Boundaries & Constraints

**Always:**
- Order: preflight (read-only) → plan print → confirm → state dir → settings → plist → `launchctl bootout` (errors ignored) then `bootstrap gui/<uid> <plist>` → wait ≤10 s for `GET /api/meta`.
- The `agent-hub` block = every matcher group with ≥1 hook whose `command`s all start with the absolute shim path `<stateDir>/bin/agent-hub-hook` (or its shell-quoted form). No marker keys. One group per `events.json` entry, no `matcher` key: `{"hooks":[{"type":"command","command":"<shim> <Event> <maxTimeSec> <stateDir>","async":true?,"timeout":<timeoutSec>}]}` (`async` only when true; args shell-quoted only when needed).
- Settings writes: 2-space JSON + `\n`, temp file in the same dir, fsync, rename, original mode kept (0600 when the file was absent); if mtime or bytes changed between read and rename, redo the edit, up to 3 attempts, then fail with nothing changed. A symlinked `settings.json` is edited at its target; the link stays.
- Uninstall byte-restores only when `sha256(current) == manifest.postSha256` and the backup holds no `agent-hub` group; otherwise it removes only `agent-hub` groups (dropping an event array or `hooks` object that this removal emptied) and prints "restored semantically".
- A re-install whose current settings hash equals the manifest's `postSha256` carries forward `preSha256`, `backupPath`, `settingsWasAbsent` (so uninstall still restores the first pre-install bytes); every run still writes its own backup.
- Install-time strip keeps an emptied event array or `hooks` object in place (so a re-run is byte-identical).
- No content in output or files beyond paths, event names, hashes; nothing is written under any project dir.

**Never:**
- Touch the real `~/.claude/settings.json`, `~/.agent-hub`, `~/Library/LaunchAgents`, ports 47800/47801, or run the real install/uninstall (user step, story 1.11).
- Add the MCP server or allow rule (E02), doctor (story 1.11), reconcile/recovery (1.7).
- Change the shim, `events.json`, or the core's behaviour; the CLI does not depend on `@agent-hub/core`.
- Use `AGENT_HUB_LAUNCHCTL`-style production env hooks for tests: injection goes through the context object.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Dry run | `install --dry-run` | plan printed (events, files, plist, launchctl calls, link); no file created | exit 0 |
| TTY confirm | `install` on TTY, answer `n` | plan, `Proceed? [y/N]`, nothing changed | exit 1 |
| Non-TTY | `install` without `--yes`, no TTY | plan printed, nothing changed | exit 1 |
| Preflight fail | Node 25 / claudeBin fails `--version` / core main missing / port held by non-hub / non-link file at `~/.local/bin/agent-hub` / unparsable settings | names the failing check; nothing changed | exit 1 |
| Port held by our core | port bound and `/api/meta` answers a valid `Meta` | passes preflight | — |
| Settings absent | no `~/.claude/settings.json` | created with block; manifest `settingsWasAbsent: true`, `backupPath: null`; uninstall deletes it (and `~/.claude` if install created it and it is empty) | — |
| Core never answers | stub launchctl, no core | files left installed; error names `<stateDir>/logs/launchd.err.log` | exit 1 |
| Re-install | installed hub | settings + plist byte-identical, one block | exit 0 |
| Foreign edit | settings edited after install | only `agent-hub` groups removed, edit kept, "restored semantically" | exit 0 |
| `--keep-data` | uninstall | `hub.db*` and `backup/` stay; rest of state dir gone | — |
| No manifest | uninstall on a home without manifest | semantic strip, plist/link/state dir removed if present | exit 0 |

</intent-contract>

## Code Map

- `packages/cli/src/main.ts` -- `run(argv, io)` dispatch; `LATER` set lists install/uninstall/doctor; USAGE text. Add `install`, `uninstall` (keep `doctor` in LATER); `run` gains an optional context param.
- `packages/cli/src/io.ts` -- `Io {out, err, isTty}`, `Exit {ok 0, error 1, usage 2}`. Add `ask(question): Promise<string>` (process impl reads one stdin line).
- `packages/cli/src/admin-client.ts` -- `agentHubHome(env)` (reuse for state dir).
- `packages/cli/bin/agent-hub` -- link target for `~/.local/bin/agent-hub` (resolves symlinks already).
- `packages/hook-shim/agent-hub-hook`, `packages/hook-shim/events.json` -- shim source copied to `<stateDir>/bin/agent-hub-hook` (0755); events list (`event, async, timeoutSec, maxTimeSec`). Read-only.
- `packages/core/src/config.ts` -- config defaults (`apiPort` 47800, `hookPort` 47801, `claudeBin` `~/.local/bin/claude` else `PATH`) and `+AGENT_HUB_PORT_OFFSET`; mirror the three keys in the CLI, do not import core.
- `packages/core/src/adapters/hook-ingress/token.ts` -- `hook.token` format `Authorization: Bearer <43-char base64url>\n`, 0600; the installer writes the same format.
- `packages/core/src/main.ts` `prepareHome` -- core also creates home 0700, `logs/`, `backup/`; installer must tolerate an existing home.
- `packages/contract` `Meta` -- parse `/api/meta` for "our core" and verify.
- `packages/cli/test/support.ts`, `packages/core/test/support/core-process.ts` (`startCore`, `waitForMeta`, `stopCore`, `adminRequest`), `packages/core/test/support/device-client.ts`, `packages/core/test/support/sandbox.ts`, `e2e/src/harness.ts` (`HarnessSession`, `writeHarnessSettings`), `e2e/src/support/paths.ts` (`e2eDir`) -- test reuse.

## Tasks & Acceptance

**Execution:**
- [x] `packages/cli/src/install/context.ts` -- `InstallContext {env, nodeVersion, nodePath, uid, repoRoot, coreMain, cliBin, shimSource, eventsPath, launchctl, now, metaTimeoutMs}` + `defaultInstallContext()`; `installPaths(ctx)` (user home from `env.HOME`, state dir from `AGENT_HUB_HOME` else `<HOME>/.agent-hub`, settings, plist, link, manifest, backup dir); minimal config read (ports + offset, claudeBin resolved absolute) -- one injectable seam for tests.
- [x] `packages/cli/src/install/settings-block.ts` -- pure: `isAgentHubGroup`, `buildBlock(events, shim, stateDir)`, `applyBlock(json)`, `stripBlock(json, {dropEmptied})` -- C4/AD-28 ownership rule.
- [x] `packages/cli/src/install/atomic.ts` -- read-with-stat, atomic write (temp, fsync, rename, mode), mtime/bytes retry ×3, symlink target -- criterion 4.
- [x] `packages/cli/src/install/plist.ts` -- deterministic XML (escaped) with Label `local.agent-hub.core`, ProgramArguments `[nodePath, coreMain]`, RunAtLoad, KeepAlive, ThrottleInterval 10, EnvironmentVariables `PATH` (`<dir of claudeBin>:/usr/bin:/bin:/usr/sbin:/sbin`), `AGENT_HUB_HOME`, plus `AGENT_HUB_PORT_OFFSET` only when non-zero, Standard{Out,Error}Path `<stateDir>/logs/launchd.{out,err}.log` -- criterion 5.
- [x] `packages/cli/src/install/preflight.ts` -- node ≥26, `claudeBin --version` (5 s timeout), core main exists, each port free or held by a process answering a valid `Meta`, link path free/ours/a symlink, settings parse as a JSON object -- criterion 2.
- [x] `packages/cli/src/commands/install.ts` -- flags, plan text, confirm, state dir (0700; `bin/ logs/ backup/`; token/config only if missing, `--rotate-token`; shim 0755; link), settings + backup (0600) + manifest (0600, fields per story plus `claudeDirCreated`), plist, launchctl, meta wait, next step `agent-hub pair` -- criteria 1, 3–6.
- [x] `packages/cli/src/commands/uninstall.ts` -- confirm like install, bootout + delete plist, settings restore (exact or semantic), remove link if it points to our `cliBin`, remove state dir or keep `hub.db*` + `backup/` -- criteria 7, 8.
- [x] `packages/cli/src/main.ts`, `packages/cli/src/io.ts`, `packages/cli/package.json` (description) -- wire commands, usage, `ask`.
- [x] `packages/cli/test/install-support.ts` -- temp `HOME`, launchctl stub script appending argv to `calls.log`, fake `claudeBin` (prints a version) via pre-written `config.json`, fake core main file, fake `Io` with scripted `ask`, port-offset picker restricted to 1600–1699 with both ports free.
- [x] `packages/cli/test/settings-block.test.ts` -- unit: identification (empty group, mixed group, quoted path), apply/strip idempotency, emptied containers.
- [x] `packages/cli/test/install.test.ts` -- criteria 1–8 end to end via `run()`, plus the three fixture files (absent, `{}`, foreign hooks on several events + other keys) install→uninstall byte equality, the symlink case and `--rotate-token`.
- [x] `packages/cli/test/install-projects.test.ts` -- criterion 9: two git repos (one commit each) under `sandbox/e2e/install-*/`, a dev core (`startCore`) on the temp state dir, projects registered through a paired `DeviceClient`, install, then (only with `AGENT_HUB_E2E=1`) one harness session per repo with `--settings` holding the `hooks` of the temp-installed `settings.json` until it appears in the snapshot, then uninstall; `git status --porcelain` unchanged in each.
- [x] `docs/decisions.md` -- entry "Installer: build-time calls (E01 story 6)" for the calls in Design Notes.

**Acceptance Criteria:**
- Given a temp `HOME`, when the story's criteria 1–9 are run by `packages/cli/test`, then each passes with `launchctl` replaced by the recording stub, and no test reads or writes the real `~/.claude/settings.json`, `~/.agent-hub` or `~/Library/LaunchAgents`.
- Given the three fixture settings files, when install then uninstall run, then the `settings.json` bytes after uninstall equal those before install (absent stays absent).
- Given an approved install, when the stub's `calls.log` is read, then it holds `bootout gui/<uid>/local.agent-hub.core` before `bootstrap gui/<uid> <plistPath>`.
- Given `npm run typecheck`, `npm run lint` and `npm test`, when run, then all pass.

## Implementation Notes

- Extra modules beside the Code Map: `install/manifest.ts` (manifest type, read, sha256) and `install/launchd.ts` (`launchctl` calls, bootstrap retry ×3 at 1 s, meta wait).
- Ownership rule: the shim prefix must be followed by whitespace or the end of the command, so `agent-hub-hook-x` is not ours (C4 errs toward keeping foreign hooks).
- `hook.token` is also rewritten when present but not a valid token line (same rule as the core's `ensureHookToken`); a valid one is kept unless `--rotate-token`.
- Uninstall guards the state dir: it is removed only when it holds an agent-hub file and is neither the user's home nor above it. The link is removed only when it points to this checkout's `cliBin`.
- An exact restore of an absent file is skipped (semantic instead) when `settings.json` is now a symlink.
- `atomic.ts` takes a test-only `beforeCommit` callback to exercise the mtime/bytes retry; it is not reachable from the CLI.
- Tests: `install.test.ts` uses offsets 1600–1649 and `install-projects.test.ts` 1650–1699, so the two files never pick the same port pair. The plist is checked with `plutil -lint` and `plutil -convert json`.

## Plan Change Log

## Review Triage Log

### 2026-12-01 — Review pass
- verdicts: 5 findings — high 0, medium 1, low 4, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` Uninstall's state-dir guard accepted common names (`bin`, `config.json`), so a mistaken `AGENT_HUB_HOME` (e.g. a client project) could be removed recursively — fixed: `HUB_FILES` is now `install-manifest.json`, `bin/agent-hub-hook`, `hook.token`, `hub.db`; test "uninstall leaves a state dir holding only common names (bin/, config.json) in place".
  - `[low]` `[reject]` Install's meta wait can be answered by a pre-existing non-launchd core on the same ports (preflight accepts any agent-hub `Meta`), so install reports success while the launchd core exits 75 — real only when a hand-started core holds the configured ports (the dev core uses offset 100); the launchd core takes over once that core stops. The fix (epoch comparison plus a restarting launchctl stub in tests) adds branches and test machinery for a rare case.
  - `[low]` `[reject]` Install creates `~/.local/bin` and `~/Library/LaunchAgents` without recording them, so on a fresh `HOME` uninstall leaves those empty directories — both exist on this Mac already (`claude` lives in `~/.local/bin`; LaunchAgents is standard), and tracking them needs new manifest fields and branches for residue that is only empty folders.
  - `[low]` `[patch]` Exact restore did not check the backup against `manifest.preSha256`, so an altered backup was written back and reported as byte-exact — fixed: `backupRestorable` requires `sha256(backup) === preSha256` (unreadable → semantic strip); test "a backup altered after install is not restored exactly".
  - `[low]` `[reject]` A missing or malformed `events.json` throws out of `installCommand` as an unhandled rejection instead of a named check — the file is part of the checkout and validated by `packages/hook-shim/test/events.test.ts`; it breaks only with a broken checkout, still exits non-zero before any change, and the fix adds a guard branch.

## Design Notes

- **Shim home argument.** The installed command passes the state dir as the shim's third argument, unlike the arch-epic sample (two args). The shim's fallback `$HOME/.agent-hub` depends on the hooked `claude` process's `HOME` and ignores `AGENT_HUB_HOME`, while the core under launchd uses the plist's `AGENT_HUB_HOME`; the explicit argument keeps both on one home and lets criterion 9 run a real-`HOME` `claude` against the temp install. Record in `docs/decisions.md`.
- **Port offset in the plist.** Added only when `AGENT_HUB_PORT_OFFSET` is non-zero, so the launched core and the install's meta wait agree.
- **Manifest** adds `claudeDirCreated` (additive) so an absent `~/.claude` stays absent.
- **Config mirror.** The CLI reads only `apiPort`, `hookPort`, `claudeBin` from `config.json` with the core's defaults (three keys; importing core would pull Fastify into the CLI).
- **Tests and the meta wait.** Success-path tests start a dev core with `startCore(stateDir, offset)` before install (preflight then sees ports held by our core); the "never answers" path runs with no core and a short `metaTimeoutMs`. The core must be stopped before uninstall in tests, since the stub's `bootout` stops nothing.

## Verification

**Commands:**
- `npx vitest run packages/cli` -- expected: all pass (criterion 9 harness part skipped).
- `AGENT_HUB_E2E=1 npx vitest run packages/cli/test/install-projects.test.ts` -- expected: pass (real `claude`, no model turn).
- `npm run typecheck && npm run lint && npm test` -- expected: all pass.

## Auto Run Result

Status: built

**Summary.** `agent-hub install [--dry-run] [--yes] [--rotate-token]` and `agent-hub uninstall [--yes] [--keep-data]` follow arch-epic AD-28 step by step. Install runs a read-only preflight, prints the plan and asks to confirm. It then creates the state dir (with token, config, shim and the `~/.local/bin` link), writes the `agent-hub` hook block atomically with a byte backup and `install-manifest.json`, writes the LaunchAgent plist, runs `launchctl bootout` then `bootstrap`, and waits for `/api/meta`. Uninstall restores `settings.json` byte-exactly when the manifest and backup hashes match, otherwise semantically. Tests inject every system call through `InstallContext`, with a temp `HOME` and a recording `launchctl` stub.

**Files changed.**
- `packages/cli/src/install/{context,settings-block,atomic,plist,preflight,manifest,launchd}.ts`: the paths and injection seam, block ownership and apply/strip, atomic edits with retry, the plist, preflight, the manifest, and launchctl plus the meta wait.
- `packages/cli/src/commands/{install,uninstall}.ts`: the two commands.
- `packages/cli/src/{main,io}.ts`, `packages/cli/package.json`: wiring, usage text, `Io.ask`.
- `packages/cli/test/install-support.ts`, `install.test.ts`, `settings-block.test.ts`, `install-projects.test.ts`: criteria 1–9, the three byte round-trip fixtures, symlink, rotate-token, the altered backup and the state-dir guard.
- `docs/decisions.md`: entry "Installer: build-time calls (E01 story 6)".

**Review findings.**
- Patches applied: 2 (1 medium, 1 low): the state-dir guard now accepts only agent-hub-specific names, and the exact restore requires the backup hash.
- Deferred: 0.
- Rejected: 3 low, with reasons in the Review Triage Log:
  - the meta wait can be answered by a pre-existing core started outside launchd;
  - empty `~/.local/bin` and `~/Library/LaunchAgents` are left behind on a fresh `HOME`;
  - a malformed `events.json` throws instead of naming a check.

**Follow-up review recommendation:** false. Patched this pass: high 0, medium 1, low 1.

**Verification.**
- `npx vitest run packages/cli` passed (36 tests).
- `AGENT_HUB_E2E=1 npx vitest run packages/cli/test/install-projects.test.ts` passed: two real `claude` sessions ran with no model turn on the temp-installed hooks, and the projects' porcelain status was unchanged.
- `npm run typecheck`, `npm run lint` and `npm test` passed (415 passed, 2 gated skipped).

**Residual risks.**
- Real `launchctl` timing (the bootstrap retry) and the first real install and uninstall are unverified until the user's manual step in story 1.11. That step needs `npm run build` first.
- The installed hook command passes the state dir as a third shim argument, which differs from the arch-epic sample. It is recorded in `docs/decisions.md` for the architect.
- The existing `pair`/`status` tests still use the core's `freeOffset()` range, not 1600–1699.
