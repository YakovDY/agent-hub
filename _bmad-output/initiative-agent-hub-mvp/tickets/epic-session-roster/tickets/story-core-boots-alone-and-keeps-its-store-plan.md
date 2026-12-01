---
title: 'Core boots alone and keeps its store'
type: feature
ticket: '1'
created: '2026-12-01'
status: built
baseline_revision: '2f0f76b142d7a1dabc5fa89e39de69195a618be3'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: true
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/tickets/story-core-boots-alone-and-keeps-its-store.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The repo has no code. E01 needs a single `agent-hub-core` that boots with nothing else running, refuses a second copy, owns a migrated and backed-up SQLite store, and serves `GET /api/meta`, the error envelope and a static PWA shell: the scaffold every later story builds on.

**Approach:** Lay the AD-24 npm-workspaces repo (contract, core, cli, hook-shim, web, e2e) with the arch-epic's root scripts, then build the core's boot path (env settings, config, lock, store + `0001-init.sql`, hook-port guard listener, API listener, logger, retention job, clean shutdown) and a minimal React shell served by the core.

## Boundaries & Constraints

**Always:**
- Story file's 11 requirements are the acceptance bar; arch-epic sections Repo scaffold, Config, Data schema and migrations, Startup (single instance), Web client (PWA), Stack and AD-24/28/32 are binding; exact pinned versions from the arch-epic Stack and spine Stack tables.
- Both listeners bind `127.0.0.1` only. Ports = (config or default 47800/47801) + `AGENT_HUB_PORT_OFFSET`. Home = `AGENT_HUB_HOME`, default `~/.agent-hub`, mode 0700 (subdirs `logs/`, `backup/`).
- Tests and dev never use `~/.agent-hub` or ports 47800/47801: every test sets a temp `AGENT_HUB_HOME` and a non-zero port offset (or port 0).
- Logs and store hold ids, states, codes, numbers only: no session data at all in this story.
- `node:sqlite` `Database` (not `DatabaseSync`), `STRICT` tables, WAL, foreign keys on; each migration file in `BEGIN IMMEDIATE … COMMIT` with `PRAGMA user_version`.
- Sources import relative files with `.ts` extensions; `erasableSyntaxOnly` (no enums, no namespaces, no parameter properties).

**Never:**
- Touch `~/.claude/`, `~/Library/LaunchAgents/`, `~/.agent-hub/` (installer is story 1.6), or any tracked file in other `~/Projects/` folders; never touch `.idea/claudeCodeEditorTabs.xml`.
- Auth, tokens, `/api/v1/*` routes, Host/Origin check (421), the `127.0.0.1` redirect, `admin.sock` (story 1.2); snapshot/event stream (1.3); hook ingress routes, shim and `events.json` contents (1.5); reconcile, wake tick, `debug/clock-jump` (1.7); metrics writers and sampler (1.10); doctor and e2e harness (1.11).
- CORS headers, extra libraries beyond the Stack tables (no router, state, PWA plugin, ESLint, tsx, concurrently).
- Edit `0001-init.sql` after this story ships.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Fresh boot | empty temp home, no network | `/api/meta` 200 ≤5 s: `apiVersion` 1, `minClientVersion`, `coreVersion` (core `package.json` version), `epoch` `ep_<ULID>`; `hook.url` = `http://127.0.0.1:<hookPort>/hook/v1`; `core.lock` `{pid, epoch, startedAt}`; `hub.db` at `user_version` 1 | — |
| Second core | lock held by live process whose `ps -o comm=` is `agent-hub-core` | second exits 75 without opening the store or writing files; first keeps serving | hook-port `EADDRINUSE` also → 75 |
| Stale lock | lock PID dead, or alive but not `agent-hub-core` | lock replaced, normal start | — |
| Restart | stop + start | new epoch | — |
| Pending migration | `user_version` N, file N+1 present | `backup/hub-pre-<NNNN>.db` written before applying; ends at N+1 | failed migration rolls back, logs code, exits non-zero |
| Store too new | `user_version` > highest file | exit 78, log `store_too_new`, file bytes unchanged (check before any pragma that writes, incl. WAL) | — |
| SIGTERM (and SIGINT) | running core | close both listeners, `meta.last_clean_shutdown_at` (epoch ms), remove own `core.lock`, exit 0 | — |
| Unknown `/api` path | `GET /api/nope` | 404 `{error:{code:"not_found",message}}` | — |
| Big body | any request with body > 64 KiB (declared or streamed) | 400 `{error:{code:"bad_request",message}}` | framework 4xx → `bad_request`, 5xx → `internal` envelope |
| Web path | `/`, `/anything` (non-`/api`) | `index.html`; `/manifest.webmanifest`, `/sw.js`, icons served as files | web not built → 503 plain text, core still boots |
| No config | no `config.json` | arch-epic Config defaults | — |
| Bad config | e.g. `{"apiPort":"x"}` | exit 1 before binding any port; log line with the failing key path | unknown keys ignored (logged by name) |
| Retention | rows past each limit, injected clock | deletes per story req. 9; writes `backup/hub-YYYY-MM-DD.db`, keeps 7 newest of those (never touches `hub-pre-*`); deletes `logs/core-*.jsonl` older than 14 days; truncates `logs/launchd.{out,err}.log` > 10 MB | job errors logged, never crash the core |

</intent-contract>

## Code Map

Greenfield (baseline has only docs, `_bmad*`, `.claude/`, `.idea/`, `spikes/`). No `.gitignore` exists. Toolchain verified: Node 26.13.0, npm 11.20.0; all pinned packages resolve on npm. `process.title = "agent-hub-core"` makes `ps -o comm= -p <pid>` print `agent-hub-core` (verified). `node:sqlite` exports `Database`, `backup`.

- `_bmad-output/.../arch-epic-session-roster.md` lines 91–121 (scaffold, scripts), 302–315 (Config), 317–363 (schema, migrations, retention, logs), 515–538 (boot order, single instance), 657–674 (PWA), 840–854 (Stack) -- read these sections before coding.
- `contract.yaml` `Meta`, `ErrorBody`, `ErrorEnvelope` -- mirror in zod.

## Tasks & Acceptance

**Execution:**
- [x] `package.json`, `package-lock.json`, `tsconfig.base.json`, `biome.json`, `vitest.config.ts`, `.gitignore`, `scripts/dev.ts` -- root workspace with the arch-epic's exact root scripts (`dev` runs `scripts/dev.ts`, which spawns the dev core with `--watch` and `~/.agent-hub-dev`/offset 100/`AGENT_HUB_DEV=1` plus `vite`, forwarding signals); Biome limited to `packages/**`, `e2e/**`, `scripts/**` and root config files; `.gitignore` covers `node_modules/`, `dist/`, `*.tsbuildinfo`, `sandbox/` -- AD-24.
- [x] `packages/contract/{package.json,tsconfig.json,src/index.ts,src/v1/*.ts,schema/v1.json,scripts/contract-check.ts}` -- zod `Meta`, `ErrorBody`, `ErrorEnvelope`; generated `schema/v1.json` via `z.toJSONSchema`; `contract-check.ts [committedPath]` regenerates, exits 1 listing non-additive changes (removed schema, property, enum/const value, changed type, property newly required) and leaves the file, otherwise writes the regenerated file and exits 0 -- C7, req. 10.
- [x] `packages/core/package.json`, `tsconfig.json`, `migrations/0001-init.sql` -- all 8 tables, columns, checks, indexes exactly per Data schema, `STRICT`; PK `TEXT` columns also `NOT NULL`.
- [x] `packages/core/src/settings.ts`, `config.ts` -- env (`AGENT_HUB_HOME`, `AGENT_HUB_PORT_OFFSET`, `AGENT_HUB_DEV`) and zod-validated `config.json` with all arch-epic Config keys and defaults; returns failing key path on error.
- [x] `packages/core/src/log.ts` -- JSON-line logger `{at, level, event, ...fields}` to `logs/core-YYYY-MM-DD.jsonl`, file chosen by the UTC date of each line; also stderr for errors before logs exist.
- [x] `packages/core/src/lock.ts` -- read/validate/replace/write/remove `core.lock`, injectable liveness and `comm` probes for tests.
- [x] `packages/core/src/store/{db.ts,migrate.ts,retention.ts}` -- open (read `user_version` first; too new → typed error), backup + apply migrations from an injectable dir (default `new URL("../../migrations/", import.meta.url)`), WAL/synchronous NORMAL/FK; `meta` get/set; retention + daily backups + log cleanup with injected `now`.
- [x] `packages/core/src/api/{server.ts,errors.ts}` -- `buildApi(ctx)` Fastify app: `GET /api/meta`, error handler + not-found handler producing the envelope, 64 KiB cap → 400, static `packages/web/dist` with SPA fallback via `@fastify/static`; no CORS.
- [x] `packages/core/src/hook-guard.ts` -- bare Fastify listener on the hook port (404 to everything; story 1.5 replaces it with ingress routes).
- [x] `packages/core/src/main.ts` -- `process.title`, home 0700, logger, config, lock check (exit 75), store (exit 78 on too new), hook bind (EADDRINUSE → 75), write lock + atomic `hook.url`, API bind, retention at start + every 24 h, SIGTERM/SIGINT shutdown, exit codes as constants.
- [x] `packages/cli`, `packages/hook-shim`, `e2e` -- empty skeletons (`package.json`, `tsconfig.json` where TS, one placeholder source that does nothing harmful) so build, typecheck and test pass.
- [x] `packages/web/{package.json,tsconfig.json,vite.config.ts,index.html,src/main.tsx,src/App.tsx,src/api/meta.ts,public/manifest.webmanifest,public/sw.js,public/icons/*.png}` -- shell that fetches `/api/meta` (parsed with `@agent-hub/contract`) and shows the core version; manifest fields per arch-epic PWA; real 192, 512 and maskable 512 PNGs; hand-written service worker caching the shell and bypassing `/api`; registered from `main.tsx`; Vite dev proxy `/api` → `127.0.0.1:47900`.
- [x] tests: `packages/core/src/**/*.test.ts` (lock, migrate incl. backup and too-new byte equality, config, retention with injected clock, logger date switch), `packages/core/test/api/meta.test.ts` (inject: meta validates against contract `Meta`; 404 and 400 envelopes; no `access-control-*` headers; SPA fallback with a temp web dist), `packages/core/test/boot.test.ts` (spawn real core: fresh boot ≤5 s with ports/`hook.url`/0700/tables STRICT/WAL, second core 75, stale lock, new epoch on restart, SIGTERM 0 with lock removed and `last_clean_shutdown_at`, bad config exit before bind, too-new 78), `packages/contract/test/*.test.ts` (contract-check fails on a removed field).

**Acceptance Criteria:**
- Given an empty temp home and no `claude`/PhpStorm, when the dev core starts, then requirements 1–9 of the story hold as observed through HTTP, exit codes and files on disk.
- Given the scaffold, when `npm run build`, `typecheck`, `lint`, `test`, `contract:check` run, then all pass, workspaces and root scripts match the arch-epic Repo scaffold tables, and `contract:check` against a committed schema with an extra field exits non-zero.

## Implementation Notes

- `@types/node` 26.6.11 declares only `DatabaseSync`; `packages/core/src/types/node-sqlite.d.ts` adds the `Database` name (runtime export verified on Node 26.13.0). Drop it when the types catch up.
- `schema/v1.json` is generated with `z.toJSONSchema(..., {io: "input"})`, so objects carry no `additionalProperties: false` (clients ignore unknown fields). The file is excluded from Biome because it is generated.
- `contract-check.ts` exports its functions for tests and runs only under `import.meta.main`. Breaking = removed schema, removed property, changed type, removed const or enum value, removed `anyOf`/`oneOf`/`allOf` branch, existing property newly required. A brand-new required property is additive.
- `minClientVersion` lives in `packages/core/package.json` under `agentHub.minClientVersion`.
- `core.lock` is `{pid, epoch, startedAt}` with `startedAt` as UTC ISO; written atomically (temp + rename, 0600) and removed only while it still holds our pid and epoch. A lock naming the current PID counts as stale.
- The losing second core logs `another_core_running` to stderr only, so it writes nothing to the home (lock, `hook.url`, store and log files untouched); other boot failures log to `logs/`.
- Migrations: the runner (not the file) wraps each file in `BEGIN IMMEDIATE ... COMMIT` with `PRAGMA user_version`; one `backup/hub-pre-NNNN.db` per applied file; numbering gaps refuse to start.
- Retention writes today's `hub-YYYY-MM-DD.db` only if it does not exist yet (dev `--watch` restarts do not rewrite it).
- Static web: `@fastify/static` with `wildcard: false` (one route per built file, read at boot) so directories and client routes fall through to the SPA handler; `index.html`, `sw.js` and the manifest are sent with `cache-control: no-cache`. A declared `content-length` > 64 KiB is refused in `onRequest` for every path; streamed bodies hit Fastify's `bodyLimit` on routes that parse bodies.
- `tsBuildInfoFile` sits in each package's `dist/`, so deleting `dist/` never leaves `tsc -b` believing it is up to date.
- `hook-shim` is a `package.json`-only skeleton (no TS, no placeholder script): the shim and `events.json` belong to story 1.5. `cli` and `e2e` placeholders print "not available yet" and exit 1 so an unfinished gate never reads as a pass.
- Verify (orchestrator): the matrix's big-body row covers streamed bodies on every path, but an unrouted path returned 404 for a streamed body under `inject`. The not-found handler now drains and measures any unconsumed body and answers 400 `bad_request` above 64 KiB; `meta.test.ts` covers a streamed and a small body to an unknown `/api` path. A real-socket chunked 80 KB POST to `/api/nope` answers 400.

## Plan Change Log

## Review Triage Log

### 2026-12-01 — Review pass
- verdicts: 8 findings — high 0, medium 2, low 6, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` SPA fallback answers missing asset paths with 200 `index.html`, which the service worker caches under the asset URL for good (and a web build made after boot keeps 503 until restart) — confirmed: not-found handler served the shell for every non-`/api` GET and `sw.js` cache-first stores any `ok` response; fixed: paths whose last segment has a file extension now get 404, only extension-less client routes get the shell (test added). The 503-until-restart sub-claim is real but low: install and dev both build the client before the core runs; left as is.
  - `[low]` `[reject]` Offline start after only the first visit is blank because hashed bundles are not precached — real, but the worker caches them on the next online load (cache-first branch); offline start of a localhost shell whose core is down shows nothing useful anyway; fixing needs index parsing in the worker.
  - `[low]` `[patch]` Losing second core can write `config_unknown_key` to the logs before the lock check — confirmed at `main.ts` config step; fixed: unknown-key warnings are logged only after the lock check passes.
  - `[low]` `[reject]` Two cores started in the same instant can race the first migration (second exits 1 instead of 75, pre-migration backup overwritten) — real only for simultaneous starts before the lock is written; launchd starts one copy and dev starts one; the fix needs re-check guards inside the runner.
  - `[low]` `[reject]` Too-new check opens `hub.db` read-write, so a leftover `-wal` from a crashed newer core is checkpointed on close — real but needs a crashed newer core plus a downgrade; logical content is unchanged; fix needs a separate read-only probe connection.
  - `[low]` `[patch]` Body cap: streamed bodies on bodyless methods (GET/HEAD) of routed paths are not refused, and the unrouted-path drain reads an endless stream forever — GET-with-body part rejected (no client sends one; Fastify ignores bodies there); drain part fixed: it now decides as soon as the total passes 64 KiB without destroying the socket.
  - `[medium]` `[patch]` `contract:check` lets narrowing changes through (new `const`/`enum`/`pattern`, `additionalProperties: false`) — confirmed in `compareSchema`; fixed: each is reported as non-additive (tests added).
  - `[low]` `[reject]` `npm run typecheck` skips tests and the gate scripts — real, but Vitest and Node still execute them so breakage surfaces at run time, and closing it means changing the arch-epic's fixed `typecheck` script; recorded as a residual risk.

## Design Notes

- Boot order follows the arch-epic sequence diagram; reconcile and schedulers other than retention are later stories, so `main.ts` keeps one clear ordered function with named steps they can slot into.
- Exit codes: 75 another core, 78 store too new, 1 invalid config or fatal boot error (story Notes allow any non-zero except 75/78).
- A fresh DB at `user_version` 0 still gets `backup/hub-pre-0001.db`: one rule, no special case.
- `coreVersion` and `minClientVersion` (`0.1.0`) come from `packages/core/package.json` read via `new URL("../package.json", import.meta.url)` so `src/` and `dist/` resolve alike.
- Vitest projects: set `passWithNoTests` so empty skeletons do not fail `npm test`; ensure the `development` condition resolves workspace sources in tests.
- Test files are excluded from package build `tsconfig`s so `dist/` holds only runtime code.

## Verification

**Commands:**
- `npm ci` -- expected: installs from the lockfile.
- `npm run build && npm run typecheck && npm run lint && npm test && npm run contract:check` -- expected: all exit 0.
- `git status --porcelain` after `npm run contract:check` -- expected: `schema/v1.json` unchanged.

**Manual checks (if no CLI):**
- Start `AGENT_HUB_HOME=$(mktemp -d)/h AGENT_HUB_PORT_OFFSET=300 node --conditions=development packages/core/src/main.ts`; `curl -s 127.0.0.1:48100/api/meta` returns the Meta object; `lsof -nP -iTCP -sTCP:LISTEN | grep 481` shows only `127.0.0.1`; SIGTERM exits 0.

## Auto Run Result

Status: built

**Summary.** The AD-24 npm-workspaces repo (contract, core, cli, hook-shim, web, e2e) and a single `agent-hub-core` that boots alone on `127.0.0.1` (API port + hook-port guard), refuses a second copy (exit 75), migrates a STRICT/WAL `hub.db` to `user_version` 1 with pre-migration backups, refuses a newer store (exit 78), validates `config.json` before binding, serves `GET /api/meta`, the error envelope and the React PWA shell, writes JSON-line logs, runs the daily retention and backup job, and stops cleanly on SIGTERM.

**Files changed.**
- Root `package.json`, `package-lock.json`, `tsconfig.base.json`, `biome.json`, `vitest.config.ts`, `.gitignore`, `scripts/dev.ts` -- workspaces, pinned stack, arch-epic root scripts, dev runner.
- `packages/contract/` -- zod `Meta`/`ErrorBody`/`ErrorEnvelope`, generated `schema/v1.json`, `scripts/contract-check.ts` (non-additive diff gate) and tests.
- `packages/core/migrations/0001-init.sql` -- the 8 E01 tables, STRICT, with checks and indexes.
- `packages/core/src/` -- `main.ts` (boot order, exit codes, shutdown), `settings.ts`, `config.ts`, `log.ts`, `lock.ts`, `store/{db,migrate,retention}.ts`, `api/{server,errors}.ts`, `hook-guard.ts`, `core-info.ts`, `exit-codes.ts`, `types/node-sqlite.d.ts`, unit tests.
- `packages/core/test/api/meta.test.ts`, `packages/core/test/boot.test.ts` -- contract test via `inject` and real-process boot tests.
- `packages/web/` -- React shell, manifest, hand-written `sw.js`, 192/512/maskable icons, Vite config with `/api` proxy.
- `packages/cli`, `packages/hook-shim`, `e2e` -- empty skeletons.

**Review findings.** One quick pass, 8 findings: 4 patched (2 medium: missing-asset paths served the shell and the SW cached it; `contract:check` let narrowing through. 2 low: unknown-key warnings before the lock check; unbounded body drain on unrouted paths). 0 deferred. 4 rejected as low (blank offline start after only the first visit; migration race on simultaneous starts; WAL checkpoint on the too-new path; typecheck skips tests and scripts), reasons in the Review Triage Log.

**Follow-up review recommendation:** true. Two medium entries were patched this first pass (counts: high 0, medium 2, low 2). Unverified risk: the new not-found handler's extension heuristic and `bodyExceedsLimit` stream handling (listener removal without destroying the socket under keep-alive) were checked by tests but not by a second independent review.

**Verification.** `npm ci`; `npm run build`, `typecheck`, `lint`, `test` (8 files, 52 tests), `contract:check` (schema unchanged) all exit 0; core tests re-run twice green. Manual: built core on offset 311 answered `/api/meta`, refused an 80 KB chunked POST to `/api/nope` with 400, exited 0 on SIGTERM.

**Residual risks.** `npm run typecheck` does not cover test files or `scripts/`/`contract-check.ts` (Vitest and Node strip types without checking). A web build made after the core started is served as 503 until restart. `@types/node` lacks `node:sqlite` `Database`; a local declaration fills it. Service worker caching and PWA install were not exercised in a real browser.

