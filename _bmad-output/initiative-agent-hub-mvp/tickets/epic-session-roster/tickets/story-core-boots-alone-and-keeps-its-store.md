---
id: 1
type: story
title: "Core boots alone and keeps its store"
parent: epic-session-roster
covers: [R4, R7]
after: []
refined: true
hitl: false
risk: medium
---

# Core boots alone and keeps its store

## Description

A single agent-hub-core starts from the new repo with no network, tunnel, PhpStorm or agents, refuses a second copy, migrates and backs up its metadata store, and serves its meta endpoint and the web shell.

It lays the scaffold every later story builds in, owns the dev home and port settings (`AGENT_HUB_HOME`, `AGENT_HUB_PORT_OFFSET`, `AGENT_HUB_DEV`), the JSON-line logger and the daily retention job (each later table owner only relies on its row), and delivers the start-alone part of R4 (start at login itself arrives with story 6, restoring statuses with story 7) and the first piece of R7's versioned interface: `GET /api/meta`, the error envelope and the static web client. Every later story adds packages, routes, tables' use and views on this base.

## Requirements

1. **Boots with nothing else running** (R4; C1)
   **Given** no network, no `claude` process, no PhpStorm and an empty `AGENT_HUB_HOME`
   **When** the dev core starts (`npm run dev` or `node --conditions=development packages/core/src/main.ts`)
   **Then** within 5 s `GET /api/meta` answers 200 with `apiVersion` 1, `minClientVersion`, `coreVersion` and an `epoch` of the form `ep_<ULID>`
   **And** the API port and the hook port (defaults 47800 and 47801 plus `AGENT_HUB_PORT_OFFSET`) are bound on `127.0.0.1` only, and `hook.url` holds `http://127.0.0.1:<hookPort>/hook/v1`
   **And** `AGENT_HUB_HOME` exists with mode 0700 and `hub.db` has `user_version` 1 with every table of the arch-epic's Data schema as `STRICT` tables in WAL mode.

2. **One core only** (R4; C1, AD-28)
   **Given** a running core
   **When** a second core starts with the same `AGENT_HUB_HOME`
   **Then** the second exits with code 75 and the first keeps serving
   **And** given a `core.lock` whose PID is dead or is not an `agent-hub-core` process, a starting core replaces the lock and starts normally.

3. **A new epoch per start** (R7; AD-11)
   **Given** a core that answered `/api/meta` with epoch E
   **When** it is stopped and started again
   **Then** `/api/meta` answers with an epoch different from E.

4. **Migrations are backed up and forward-only** (AD-32)
   **Given** a `hub.db` at `user_version` N and a migration file numbered N+1
   **When** the core starts
   **Then** `backup/hub-pre-<N+1>.db` exists before the migration runs and the store ends at `user_version` N+1
   **And** given a `hub.db` whose `user_version` is higher than the highest migration file, the core exits 78, logs `store_too_new` and leaves the file unchanged.

5. **Clean shutdown** (C1)
   **Given** a running core
   **When** it receives SIGTERM
   **Then** it stops both listeners, writes `last_clean_shutdown_at` to `meta`, removes `core.lock` and exits 0.

6. **Interface basics** (R7; C7, C15)
   **Given** a running core
   **When** a client calls an unknown `/api` path, or sends a request body over 64 KiB
   **Then** it gets 404 `{error: {code: "not_found", message}}` or 400 `bad_request` in the contract's error envelope
   **And** the core sends no CORS headers.

7. **Web shell and PWA** (R7; C12, AD-21)
   **Given** a built web client
   **When** a browser opens `http://localhost:<apiPort>/` or any non-`/api` path
   **Then** the core serves `index.html`, a `manifest.webmanifest` with the arch-epic's name, short name, start URL, scope, display and 192/512/maskable icons, and a service worker that caches the app shell and never caches `/api`.

8. **Config** (C15)
   **Given** no `config.json`
   **When** the core starts
   **Then** it runs with the arch-epic's defaults
   **And** given a `config.json` with an invalid value, the core exits non-zero before binding any port and logs the failing key.

9. **Retention, backups and logs** (C11, C15)
   **Given** a store holding rows older than each limit and an injected clock
   **When** the daily job runs (also once at start)
   **Then** it deletes `commands` older than 24 h, `load_samples` older than 90 days, `freshness_hourly` and `metric_events` older than 400 days and not-live `sessions` older than `historyDays`, writes `backup/hub-YYYY-MM-DD.db` and keeps 7
   **And** logs are JSON lines in `logs/core-YYYY-MM-DD.jsonl` switching at UTC midnight, older than 14 days are deleted, `launchd.{out,err}.log` above 10 MB are truncated, and log lines hold ids, states and codes only.

10. **Repo gate** (AD-24)
    **Given** the scaffold
    **When** `npm run build`, `npm run typecheck`, `npm run lint`, `npm test` and `npm run contract:check` run
    **Then** all pass, the workspaces and root scripts match the arch-epic's Repo scaffold tables (with `cli`, `hook-shim` and `e2e` as empty skeletons that later stories fill), and `contract:check` fails when a field is removed from a committed schema (a non-additive change).

11. **Verification**
    Unit tests cover the lock, the migration runner (backup, refuse newer), config validation and retention with an injected clock; a contract test validates `/api/meta` through `fastify.inject` against `@agent-hub/contract`.

## Constraints

- Never read or change tracked files in other folders under `~/Projects/` (AGENTS.md Policy).
- No session content in logs or the store (C11, AD-18); this story writes no session data at all.
- Test fixtures come only from agent-hub's own sessions (C15); this story needs none.
- `~/.claude/settings.json` is not touched by this story; it changes only through `agent-hub install` run by the user (story 6).
- The web client holds no hub logic (INV-1): the shell only renders and calls the core.
- The dev core and tests use their own `AGENT_HUB_HOME` and port offset, never `~/.agent-hub` or 47800/47801.

## Boundaries

- Must not change: `~/.claude/` and `~/Library/LaunchAgents/` (installer, story 6).
- Must not add: auth (story 2); the hook ingress routes (story 5) — the hook port is bound here as the single-instance guard only.
- Must not change: the `0001-init.sql` schema once shipped; later stories append migrations.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md, section Requirements (R4, R7), Constraints (C1, C7, C11, C12, C14, C15)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Repo scaffold (AD-24), Config, Data schema and migrations (AD-32), Startup, reconcile and sleep detection (single instance, AD-28), Web client (E01 sidebar) (PWA), Stack, Invariants and decisions (AD-24, AD-28, AD-32)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml, `GET /api/meta` (`Meta`), `ErrorBody`, `ErrorEnvelope`, common responses in `info.description`
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections AD-1, AD-6, AD-13, AD-18, AD-23, Consistency conventions, Stack

## Notes

- Assumption: the API listener is bound here and returns only `/api/meta`, the error envelope and the static client; every token route arrives with story 2.
- Assumption: the exit code for an invalid `config.json` is any non-zero code other than 75 and 78; the arch-epic fixes none.
