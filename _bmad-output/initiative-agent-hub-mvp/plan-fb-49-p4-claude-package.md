---
title: 'FB-49 P4 — Claude package and monitoring on provider API v2'
type: refactor
ticket: ''
created: '2026-12-16'
status: built
baseline_revision: '6c35a68d001f1024ea17b8acb20b0044533f96d1'
route: full
route_source: pinned
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-49-p2-runtime.md'
  - '{project-root}/packages/contract/src/provider/v2.ts'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** After P1-P3b the provider runtime, the generic attention store and the generic watchdog exist, but Claude is still hand-wired inside `packages/core` (`main.ts` builds 30+ Claude parts, `reconcile.ts` drives Claude's poller and registry, the code lives in `packages/core/src/providers/claude/`). The governing rule says the core holds no Claude code and Claude is the first plugin.

**Approach:** Create the first-party package `packages/provider-claude`, `git mv` the Claude code into it, connect it through `providers` as an inline plugin (`prepare` takes the hook port, `reconcile` re-reads Claude's sources, `start` starts the schedulers, `stop` releases held hooks then closes the ingress), make `main.ts` and `reconcile.ts` generic. Behaviour, API error codes and ids stay identical.

## Boundaries & Constraints

**Always:** Boot order from AD-102: store and bus, core domains, plugin `load` + `prepare` (hooks apply from here; a bound hook port is `lock_held` → exit 75), the core's reconcile (plugins inside the 5 s budget) before the API binds, schedulers after the API binds, `stop` releases held hooks before the ingress closes (AD-52). Unprefixed Claude ids; no data migration. API error codes unchanged. FB-72 code (`message-router.ts`, `steer-commands.ts` plugin channel of `sessions.setModel`, `session-settings.ts`) keeps working. The package depends on the core, never the reverse (acyclic project references). Contract change additive only.

**Never:** Do not add `supported-versions.json` 2.1.347 or `packages/core/fixtures/claude-2.1.347/` (another branch). Do not touch other folders under `~/Projects`, the user's PhpStorm backends or `~/.agent-hub`. No gateway/API rewrite (P5/P6), no web change (P7), no CLI install/doctor move (P10), no reference plugin (P9).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Normal boot | legacy or missing `config.json` | log order `core_starting` → `provider_prepared` (hook port bound) → `reconcile_started` → `reconcile_finished` → `admin_listening` → `core_ready` → `provider_started`; `hook.url` and lock written after `prepare` | — |
| Hook port taken | another core or any process holds the port | core exits 75 with no lock and no `reconcile_started` | `lock_held` of a required first-party plugin |
| Other prepare failure | hook token unwritable | `ClaudePrepareError("prepare_failed")` → core exits 1 | ingress closed if it was bound |
| Claude not connected | v2 config `providers: []` | core boots, no hook port, no `hook.url`, steer/launch answer `unsupported` | `absentClaudeWiring()` |
| Wake reconcile | wake detector | `runtime.reconcile("wake", remaining)` runs registry/poll/probe/hosts, folded poll feeds attention settle | op failure or overrun = poll `skipped`, logged |
| Dist boot | `node packages/core/dist/main.js` | plugin resolved by package name through the `default` export condition | — |

</intent-contract>

## Code Map

- `packages/provider-claude/` -- new package: `package.json` (`agentHub`, exports `.` and `./*`), `tsconfig.json` (references contract and core), all of the former `providers/claude/**` with its tests and `supported-versions.json`.
- `packages/provider-claude/src/plugin.ts` -- manifest (capabilities, texts, `projectMarkers`), `connect(channel, services)`, ops `prepare`/`reconcile`/`start`/`stop`, notice `poll_failing`.
- `packages/provider-claude/src/wiring.ts` -- the construction that was in `main.ts`, as boot phases; builds `ClaudeWiring`.
- `packages/provider-claude/src/reconcile-steps.ts` -- registry rescan, poll with retry, probe, hosts (was in `Reconciler`).
- `packages/core/src/providers/claude-seam.ts` -- `ClaudeCoreDeps`, `ClaudeWiring`, `absentClaudeWiring()` (temporary seam).
- `packages/core/src/api/steer-ports.ts` -- structural ports and type declarations the API needs (moved out of the package).
- `packages/core/src/providers/runtime/runtime.ts` -- `inlineServices`, `reconcile` returns the folded poll.
- `packages/core/src/main.ts`, `reconcile.ts` -- generic.
- `packages/core/package.json` -- `./internal/*` export, dependency on the package instead of the SDK.
- `packages/cli`, `e2e/src/select-map.ts`, `docs/*` -- paths.

## Tasks & Acceptance

**Execution:**
- [x] `packages/provider-claude/**` -- `git mv` of `providers/claude/**`; imports of core internals rewritten to `@agent-hub/core/internal/*`; package metadata -- AD-101, AD-104, AD-117.
- [x] `packages/core/src/api/steer-ports.ts`, `api/steer-commands.ts`, `api/server.ts` -- core compiles against ports, not the package.
- [x] `packages/core/src/providers/claude-seam.ts`, `runtime.ts` -- services handoff, folded reconcile poll, absent-Claude stand-in.
- [x] `packages/provider-claude/src/plugin.ts`, `wiring.ts`, `reconcile-steps.ts` -- phases and ops.
- [x] `packages/core/src/main.ts`, `reconcile.ts` -- generic boot and reconcile.
- [x] Tests: `boot.test.ts` (boot-order, `lock_held` exit, no-Claude boot), core `reconcile.test.ts` (generic), package `reconcile.test.ts` (Claude steps through the generic reconciler, moved), `plugin.test.ts`, `runtime-inline.test.ts` (services handoff). All former Claude and core tests kept, imports rewritten.
- [x] `package.json`, `package-lock.json`, `packages/cli`, `e2e/src/select-map.ts(+test)`, `docs/decisions.md`, `docs/providers.md`, `docs/environment.md`.
- [ ] Claude sessions and activity through `session.upsert` -- NOT DONE, see Residual risks.
- [ ] `hosts` and hook census into `provider_state` -- NOT DONE, see Residual risks.

**Acceptance Criteria:**
- Given a legacy config, when the core boots, then `provider_prepared` precedes `reconcile_started` and `provider_started` follows `core_ready`, and every existing core, session-host, hook, attention and watchdog test passes unchanged in behaviour.
- Given the hook port is bound by another process, when the core starts, then it exits 75 before the reconcile.
- Given `npm run build`, `typecheck`, `npx biome check .`, `contract:check`, `npm test`, `npm run e2e` and the full vitest e2e, then all pass (environment-only failures excepted).

## Implementation Notes

- Implemented directly by the orchestrator agent (no Sonnet subagent): the work was a coupled move and rewiring, so splitting would have cost more than it saved.
- The worktree has no `node_modules`; `node_modules/@agent-hub/*` symlinks were created inside the worktree (untracked, ignored) so the new workspace resolves. After merging into `master`, run `npm install` in the main checkout once to link `@agent-hub/provider-claude`.
- Core internals reach the package through the wildcard export `@agent-hub/core/internal/*` (sources under the `development` condition, `dist` otherwise); the boundary test that forbids this direction in the other sense (core importing the package) is P6's AD-115.

## Plan Change Log

## Review Triage Log

### 2026-12-16 — Review pass
- verdicts: 11 findings — high 1, medium 4, low 6, false 0, maybe-false 0
- findings:
  - `[high]` `[patch]` Schedulers started twice (`claude.start()` in main plus the `start` op): `HostWatcher` leaked an fs watcher and a rescan interval — main no longer starts them; `start` is idempotent.
  - `[medium]` `[patch]` `poll_failing` that began before the `start` op was never emitted — emitted at `start` when already failing.
  - `[medium]` `[patch]` Boot failure after `prepare` did not release the bound hook port (held hooks) — the catch closes the ingress first.
  - `[medium]` `[defer]` Package not resolvable (no `npm install` after merge) boots silently without Claude — logged as `provider_off resolve_failed`; the merge note says to run `npm install`; a loud failure for a missing default package belongs with the P6 config rewrite.
  - `[medium]` `[defer]` The 1 s reconcile cut and 10 s prepare cut are new (old code had none) — recorded in decisions and residual risks; the cut only matters on a pathological overrun.
  - `[low]` `[reject]` Poll folding across several inline plugins — only one inline plugin exists; a per-producer settle is P5/P6 design.
  - `[low]` `[reject]` Absent-Claude stand-in drops remote health, census 500, stale `hook.url`, unloaded rows — a mode only reachable by hand-writing a v2 config; replaced wholesale in P6.
  - `[low]` `[reject]` `inlineServices` keyed by the exact specifier — a path-listed Claude is outside the supported config (package name); P6 rewrites config.
  - `[low]` `[reject]` Failure-log names changed on `prepare` failure paths; Claude rows load after other providers' — exit codes identical, log-only.
  - `[low]` `[reject]` npm dependency graph core ↔ provider-claude is cyclic — needed for runtime resolution until P6's boundary test; tsconfig references stay acyclic.
  - `[low]` `[reject]` Budget 0 replaced by 5000 in the plugin vs. the runtime cut — a zero budget never occurs (reconcile start passes 5 s).

## Residual risks

- **Sessions and activity still bypass `session.upsert`.** `ClaudeSessions` (2 069 lines, ~2 000 lines of tests) owns the Claude records in the roster's `OwnSessions` view and the sink commits its changes; making it emit upserts means rewriting the reducer around a plugin-private store, which is not a move and would break the "behaviour identical" rule at HIGH risk. Needs its own story (suggested: P4b, before P5), together with the activity kind table.
- **`hosts` and the hook census are not in `provider_state`.** `hosts` has a foreign key to `sessions`, is read by the core's retention, promptless-ghost removal and upload liveness, and is written by the launcher; it moves with the control ops (P6). The census blob stays in `meta`.
- **Seam.** `claude-seam.ts` and `steer-ports.ts` are deliberately temporary; until P5/P6 the core still reads Claude through `ClaudeWiring`.
- **`legacyConfigKeys` duplicated** in `config-defaults.ts` and the package's `package.json` (a parity test pins them); the config loader does not yet read the package's list.
- **Reconcile now has a time cut** for the plugin op (budget plus 1 s); the old code had none.

## Auto Run Result

Status: built

- Summary: Claude Code moved to `packages/provider-claude` (git mv, history kept) and runs as a first-party inline plugin with boot phases prepare/reconcile/start/stop; `main.ts` and `reconcile.ts` are generic; notice `poll_failing`; boot-order test added. NOT done (honest): Claude sessions/activity through `session.upsert`, and `hosts`/census into `provider_state` (see Residual risks).
- Review: 11 findings (1 high, 4 medium, 6 low); patched 3 (single scheduler start, ingress release on boot failure, early poll notice); deferred 2; rejected 6 (reasons in the triage log). Follow-up review recommended: false (the one high was a small guard).
- Verification (after merging master with P7/P9/2.1.347): build, typecheck, `npx biome check .`, `contract:check` (unchanged), `npm test` 3230 passed, 3 failed (cli doctor `sdk.version`, environment-only: worktree has no node_modules); `npm run e2e` 54 passed 0 failed (first run stopped at the same doctor env failure until `node_modules/@anthropic-ai` was linked in the worktree); `AGENT_HUB_E2E=1 npx vitest run e2e/src` 33 files, 120 passed, 17 todo (incl. providers e2e).
- Merge note: run `npm install` in the main checkout once to link `@agent-hub/provider-claude`.
