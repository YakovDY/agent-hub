---
title: 'FB-49 P10: CLI setup through the plugin'
type: refactor
ticket: 'P10'
created: '2026-12-17'
status: built
baseline_revision: '60deb2c1a21fffb9efae7342f074e836387192ec'
route: full
route_source: pinned
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
warnings: [oversized]
deferred:
  - summary: >-
      Install preflight prints Claude's settings check before core/ports/link (it used to be last) and runs Claude's claudeBin/mcpServer checks even when config.json is invalid.
    evidence: |-
      packages/cli/src/install/preflight.ts runs every setup's preflight right after the config check, ungated. Only the order of several failure lines changes and one extra harmless `claude --version` / `claude mcp get` can run on a broken config; each line's text is unchanged. Restoring the exact order needs a placement hint on the setup interface.
    location: >-
      packages/cli/src/install/preflight.ts:120
    severity: low
---

<intent-contract>

## Intent

**Problem:** `agent-hub install`, `uninstall` and `doctor` still hold every Claude-specific piece (the hook block in `~/.claude/settings.json`, the hook token and shim copy, the `agent-hub` MCP server and its allow rule, the Claude drift checks and fixtures) inside `packages/cli`, so the CLI only works for Claude and the design's boundary (AD-115, story P10) is not met. `agent-hub status` does not say which plugins are connected.

**Approach:** Define a small CLI-side **setup module** interface that a plugin package may export at `<package>/setup` (types in a new contract subpath `@agent-hub/contract/provider/setup`); move all Claude-specific install/uninstall/doctor code and its tests into `packages/provider-claude/src/setup/`, exported as `@agent-hub/provider-claude/setup`. The CLI keeps the generic shell (state dir, `config.json` + explicit providers, link, LaunchAgent/launchctl, manifest file, session hosts, remote checks), finds the connected providers from `config.json` (`explicitProviderConfig`, default Claude), loads each one's setup module dynamically, and calls its `preflight`, `plan`, `install`, `uninstall` and `diagnose`. `status` prints a `providers` line from `GET /admin/v1/providers`.

## Boundaries & Constraints

**Always:**
- Behaviour, output text, exit codes, file modes, backups, rollback and the on-disk manifest stay byte-for-byte what they are now: every existing test in `packages/cli/test/` keeps passing with **unchanged expected values**; tests move with the code they test (only imports, the context builder and the split of one mixed helper may change; see Design Notes).
- The manifest JSON stays flat (the user's real `~/.agent-hub/install-manifest.json` written by earlier installs must still uninstall exactly).
- Preserve FB-82 X2 exactly (POSIX shim on darwin/linux, Node shim exec form on win32; install, uninstall and doctor recognise both) — `hook-form.ts` moves into the setup folder unchanged, with its test.
- Preserve FB-82 X3 exactly: `packages/cli/src/install/atomic.ts` stays in the CLI unchanged; the setup module receives `readState`, `editAtomically`, `writeAtomic` through its context (dependency injection), never re-implements them.
- `packages/provider-claude/src` imports nothing from `packages/cli` or `packages/core/src` (boundary rule 4); the CLI imports nothing Claude-specific statically (no `@agent-hub/provider-claude/...` import in `packages/cli/src`).
- Tests use temp homes only.

**Never:**
- Never run `agent-hub install`/`uninstall` against the real home; never touch `~/.claude` or `~/.agent-hub`.
- Do not move the LaunchAgent/plist/launchctl code, the session-host code (`install/hosts.ts`, `--stop-hosts`) or the remote checks out of the CLI (FB-82 X9 builds a service manager on them).
- No core change: the wire `diagnose` op for worker plugins in `doctor` (an admin route) is deferred, not built here. No new fixed doctor check id.
- Stay out of P4b-2a (roster/session reducer), P8 (usage, host frames, web composer), FB-82 X5 (process probe) areas.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Install, default config | no `config.json` | same plan text, files, manifest as today; Claude's setup ran | none |
| Install, legacy config | config without `configVersion` | rewritten to explicit form (backup kept), Claude's setup ran | as today |
| Connected package without `./setup` | v2 config lists a package exporting no `./setup` | skipped silently by install/uninstall/doctor | `ERR_PACKAGE_PATH_NOT_EXPORTED`/`ERR_MODULE_NOT_FOUND` for that subpath means "no setup" |
| Setup module fails to load | import throws anything else | install: preflight check `providers` fails naming the specifier, nothing changes; doctor exits 2 "cannot run" | names only |
| Absolute-path plugin | `providers` entry is a path | no setup module looked up (documented) | none |
| `status`, core running | admin answers `/admin/v1/providers` | extra line `providers claude 0.1.0 (api 2, on)`; an off one shows `off: <reason>` | 404 or error → line omitted, exit unchanged |

</intent-contract>

## Code Map

- `packages/cli/src/commands/install.ts` -- generic steps stay; `installSettings`, token/shim writing, MCP add, the Claude plan lines move to the setup.
- `packages/cli/src/commands/uninstall.ts` -- `backupRestorable`, `canRestoreExactly`, `restoreSettings`, settings/MCP plan lines and MCP remove move; hosts, state dir, link, launchd stay.
- `packages/cli/src/commands/doctor.ts` -- report assembly stays; every Claude check, fixture mode and baseline reads come from the setup's `diagnose`.
- `packages/cli/src/doctor/checks.ts`, `fixture.ts`, `sources.ts` -- Claude checks/readers move; generic ones stay (`TITLES.core`? see Design Notes; `pushDeliveryCheck`, `plistNodePath`, `readStatus`, launchd/meta/node install facts, `skipped`).
- `packages/cli/src/install/settings-block.ts`, `mcp.ts`, `hook-form.ts` -- move whole to `packages/provider-claude/src/setup/`.
- `packages/cli/src/install/preflight.ts` -- `claudeBin`, `mcpShare`, `mcpServer`, `settings` checks move; `node`, `config`, `core`, `ports`, `link` stay.
- `packages/cli/src/install/manifest.ts` -- generic keys (`version`, `installedAt`, `plistPath`, `label`) stay; Claude keys parsed by the setup.
- `packages/cli/src/install/context.ts` -- `shimSource`, `nodeShimSource`, `eventsPath`, `supportedVersionsPath`, `sdkPackagePath`, `fixturesDir`, `mcpShareMain` leave `InstallContext` for `setupInputs.claude`; `claudeBin` leaves `InstallConfig` (Claude reads it); `hookPort` stays (port preflight, status).
- `packages/cli/src/install/plist.ts` -- `claudeBin` input renamed `pathBin` (supplied by setups' `servicePathBin`); output identical.
- `packages/core/src/config-defaults.ts` -- reuse `explicitProviderConfig`, `CLAUDE_PACKAGE` (read-only; do not edit).
- `packages/contract/src/provider/v2.ts` -- `DiagnoseCheck` exists (wire op); not changed.
- `packages/contract/package.json` -- add export `./provider/setup`.
- `packages/provider-claude/package.json` -- `./*` already maps `./setup` to `src/setup.ts`; add `@agent-hub/platform` dep only if used.
- `packages/cli/test/*` -- `install-support.ts` builds `setupInputs.claude`; Claude-only unit tests move to `packages/provider-claude/test/setup/` (or `src/setup/*.test.ts`, matching the package's convention: tests beside source).
- `e2e/src/select-map.ts` -- add a unit-only rule for `packages/provider-claude/src/setup/` before the Claude rules (it is CLI code, never loaded by the core).
- `docs/providers.md` -- add the setup module section; `docs/decisions.md` -- entry dated 2026-12-17.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/provider/setup.ts` (+ export) -- types only plus identity `defineSetup()`: `SetupContext`, `SetupFiles`, `PreflightCheck {name, ok, detail}`, `SetupCheck {id, title, status: pass|warn|fail|skip, details[]}` (the CLI's doctor `Check` shape), `ProviderSetup` (see Design Notes) -- generic contract every plugin's setup implements.
- [x] `packages/provider-claude/src/setup/` -- move `settings-block.ts`, `mcp.ts`, `hook-form.ts`, Claude checks, fixture reader, Claude sources; add `inputs.ts` (defaults from `repoRoot` + `setupInputs.claude` overrides, `claudeBin` resolution moved from `readInstallConfig`), `install.ts`, `uninstall.ts`, `diagnose.ts`; `packages/provider-claude/src/setup.ts` exports `default defineSetup({...})`.
- [x] `packages/cli/src/install/providers.ts` (new) -- `connectedSetups(ctx, paths)`: effective `providers` via `explicitProviderConfig`, dynamic `import(\`${spec}/setup\`)` for package specifiers, "no setup" for not-exported subpaths, typed load error otherwise.
- [x] CLI commands, preflight, context, manifest, plist, doctor -- call the setups; remove the moved code.
- [x] `packages/cli/src/commands/status.ts` -- `providers` line from `GET /admin/v1/providers` (`AdminProviders`), tolerant of 404/failure; test in `status.test.ts` (new expectations only added).
- [x] Tests -- move with code; add tests for `connectedSetups` (no setup, load failure, absolute path) and the status line.
- [x] `e2e/src/select-map.ts` + its test -- setup folder unit-only.
- [x] `docs/providers.md`, `docs/decisions.md`, `packages/cli/src/main.ts` usage text (doctor line: "Check the connected providers and the install").

**Acceptance Criteria:**
- Given the moved code, when `npm test` runs, then every pre-existing install/uninstall/doctor/settings-block/hook-form assertion passes with its original expected values.
- Given `packages/cli/src`, when grepped for `provider-claude`, `settings-block`, `mcp__agent-hub`, `claude mcp`, then nothing matches outside comments.
- Given a temp home and a fake core, when `agent-hub status` runs, then it prints the connected providers.
- Given `npm run build`, typecheck, `npx biome check .`, `npm run contract:check`, when run, then all pass.

## Implementation Notes

## Plan Change Log

- 2026-12-18 (resume after an external stop): the review's fixes add a `setups` key to the manifest (packages whose setups wrote fields; absent = Claude, the pre-P10 form), so uninstall undoes a setup the config no longer lists and keeps the manifest and state dir when a recorded setup cannot load. A package in `providers` that is not installed is a load failure, not "no setup" (deviation from the I/O matrix's `ERR_MODULE_NOT_FOUND` row, kept on purpose: a typo must not silently install nothing); a recorded package or Claude whose `./setup` resolves to a missing file is a failure too. Recorded in `docs/decisions.md`.

## Review Triage Log

### 2026-12-17 — Review pass (first, quick)
- Inferred from `lenses_ran: [quick]` at the external stop: a pass ran and its triage rows were lost. The WIP commit 26c0f8c appears to hold its fixes (manifest `setups`, recorded setups undone on uninstall, idle setups' keys kept on re-install, Claude preflight independent of config gating, `writeTokenAndShim` failures named as `state dir`, status `formatProviders` with tests). At least one was high (uninstall losing Claude's restore when the config dropped Claude), so a follow-up pass ran.

### 2026-12-18 — Review pass (follow-up, quick)
- verdicts: 7 findings — high 1, medium 3, low 3, false 0, maybe-false 0
- findings:
  - `[low]` `[patch]` Manifest key order changed and `setups` added; docs and contract comment list only four reserved keys, so a plugin recording `setups` fails install — added `setups` to the reserved keys in docs/providers.md and the contract comment; decisions entry now states the key and order change (readers parse by key).
  - `[medium]` `[patch]` No manifest written when connected setups record nothing — `writeManifest()` now always runs after the setups loop.
  - `[high]` `[patch]` A recorded setup (or Claude with an unbuilt dist) resolving to "no setup" is skipped silently; uninstall then deletes the state dir and backups, install exits 0 without hooks — `connectedSetups` now reports a failure when NO_SETUP comes back for a manifest-recorded package or `@agent-hub/provider-claude`; unit test added.
  - `[low]` `[defer]` Preflight order/gating changed (Claude's settings check before core/ports/link; claude checks run on invalid config) — line text unchanged, only order with several failures; exact order needs new interface surface. Deferred.
  - `[medium]` `[patch]` `doctor --fixture` depends on the home's config (unloadable provider exits 2; v2 config without Claude gives no Claude checks) — fixture mode now passes an empty config override, so the default providers run; unit test added.
  - `[medium]` `[patch]` `ERR_MODULE_NOT_FOUND` treated as a failure, contrary to the plan's I/O matrix — kept the behaviour (safer) and recorded the deviation in the Plan Change Log and docs/decisions.md.
  - `[low]` `[patch]` No test that a pre-P10 manifest (no `setups`) still uninstalls through Claude — added an install.test.ts case that strips `setups` and checks the exact restore.

## Design Notes

**Setup interface (contract, types only):**
```ts
interface SetupContext { env; platform; nodePath; uid; repoRoot; now(): Date;
  stateDir; userHome; backupDir; binDir;
  inputs: Record<string, unknown>;          // InstallContext.setupInputs[id] (tests); plugin validates
  options: Record<string, unknown>;          // effective providerOptions.<id> (+ legacy top-level keys for Claude)
  files: { readState; editAtomically; writeAtomic } }   // from cli/src/install/atomic.ts
interface ProviderSetup { id: string;
  preflight(ctx): Promise<{ checks: PreflightCheck[]; state: unknown }>;
  plan(ctx, state, flags): { settings: string[]; files: string[] };   // plan text slices
  install(ctx, state, flags, record: (fields) => void): Promise<string[]>;  // output lines; record() persists manifest fields after each sub-step
  uninstallPlan(ctx, manifest): string[]; uninstall(ctx, manifest): Promise<string[]>;
  servicePathBin?(ctx): string | null;       // first dir on the LaunchAgent PATH (Claude: claudeBin)
  diagnose(ctx, input: { mode: "live" | "fixture"; fixtureDir?; adminSocket; status }): Promise<SetupCheck[]>;
  reportLayout?: readonly string[]; }        // historical check order, may name generic ids
```
`flags` is an opaque `{rotateToken}`-style record the CLI passes through (`--rotate-token` is Claude's hook token).

**Manifest stays flat.** The CLI writes `{version, installedAt, ...setupFields, plistPath, label}`; a setup's fields must not collide with the generic keys (CLI throws if they do). `readManifest` validates the generic keys only and hands the whole record to the setups; Claude's part parser keeps today's defaults (`mcpServerAdded === true`, etc.). Write-order and rollback (backup removed, `~/.claude` removed when created and the edit failed, manifest rewritten after `mcp add`) stay inside Claude's `install`.

**Report order.** Today's doctor order interleaves generic and Claude checks (`core` after `versions`; `push.delivery`; `install.launchagent/node/meta` between `install.block` and `install.shim`). The CLI collects generic checks and each setup's checks, then orders them by the first setup's `reportLayout` (Claude exports today's id list); ids outside the layout keep their order after it. The `core` check (census answered over admin.sock) is Claude's: the census route serves Claude's data. Install checks split: CLI `serviceChecks(facts)` → `install.launchagent`, `install.node`, `install.meta`; Claude → `install.block`, `install.shim`, `install.mcp`, `install.hold`. The unit test of the mixed `installChecks` is split into the two helpers with the same per-check expected statuses and details (the one allowed test-shape change). With no valid manifest the CLI passes `null` to both (each warns "not installed in this home"); fixture mode skips the generic three and Claude skips/runs its four as today.

**Plan text** keeps today's line order: the CLI prints the header, then Claude's `settings` slice (Settings… and MCP server lines), then `Files:` with generic lines and the setup's `files` slice in today's positions (token after the state dir, shim before the manifest), then LaunchAgent, launchctl, Link. Same for uninstall's plan (Settings and MCP server lines from the setup between LaunchAgent and Link).

**Dynamic loading** keeps the CLI generic; `@agent-hub/provider-claude` stays a CLI dependency only so the workspace resolves it.

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- expected: no errors (check the root `package.json` for the typecheck script name)
- `npx biome check .` -- expected: clean
- `npm run contract:check` -- expected: pass (additive subpath)
- `npx vitest run packages/cli packages/provider-claude/src/setup e2e/src/select-map.test.ts` -- expected: all pass
- `npm test` -- expected: all pass
- `npm run e2e:changed` (under the e2e lock, after committing) -- expected: pass

## Auto Run Result

Status: built

- **Summary:** Claude's install, uninstall and doctor code moved from `packages/cli` into `packages/provider-claude/src/setup/` behind the new `@agent-hub/contract/provider/setup` interface; the CLI loads each connected package's `<package>/setup` dynamically and keeps the generic shell (state dir, config, link, LaunchAgent/launchctl, manifest, session hosts, remote checks). `agent-hub status` prints a `providers` line.
- **Files:** `packages/contract/src/provider/setup.ts` (interface); `packages/cli/src/install/providers.ts` (loading); `packages/cli/src/commands/{install,uninstall,doctor,status}.ts`, `install/{context,manifest,plist,preflight}.ts`, `doctor/{checks,sources}.ts` (generic shell); `packages/provider-claude/src/setup/*` (Claude setup, checks, fixtures, hook-form, settings-block, mcp, tests); `e2e/src/select-map.ts`; `docs/providers.md`, `docs/decisions.md`.
- **Review:** follow-up pass patched 1 high, 2 medium, 2 low plus a recorded deviation (medium); 1 low deferred (preflight order). No rejects.
- **Follow-up review recommended:** false (follow-up pass; the high it patched is covered by a unit test and the install/uninstall suites).
- **Verification (2026-12-18, after merging master with FB-82 X5):** build, typecheck, biome (1 info), contract:check (schema unchanged) pass; `npm test` under the machine lock: 338 files / 3472 tests passed, 25 files / 97 tests skipped (umask 022; under umask 077 three file-mode assertions fail).
- **Against the installed hub (read-only):** `status` equals master's plus the new `providers claude 0.1.0 (api 2, on)` line. `doctor` run with the installed checkout as `repoRoot` is byte-identical to master's (0 failed, 5 warnings). Run from this worktree it reports `install.mcp` FAIL ("foreign"), because the check compares the registered server path with the CLI's own checkout; pre-P10 code run from another worktree reports the same FAIL.
- **E2E:** the first `e2e:changed` (2026-12-18 00:59, before the merge) failed E01 step 5, "timed out: A's permission prompt" after 180 s, with 48 steps not run; cause not established. The re-run after the merge (`e2e:changed -- --since master`, under the lock, 10:18-10:32) ran the full set and passed: gate 54/54 steps, 0 not run (E01 step 5 included), vitest e2e 25 files / 95 tests passed, 6 todo.
- **Residual risks:** preflight line order differs when several checks fail (deferred); the manifest key order changed (parsed by key).

## Follow-up review (2026-12-18, one pass on the high fix only)

The high is fixed for every readable manifest. Found and fixed:

- **Medium:** with no readable manifest the guard was off (state dir and backups deleted, hooks left). Claude's setup is now always tried then, and a failure to load it keeps the state dir.
- **Medium:** a re-install that failed in one of several setups dropped that setup's recorded fields. The previous fields now stay until each setup records again.
- **Low:** an uninstall that could not undo a setup said "agent-hub is uninstalled." with exit 0. It now says "partly uninstalled", names the setup and how to retry, and exits 1.

Tests inject a setup loader (`InstallContext.setupLoader`).
