---
title: "E01 Session roster — epic technical design"
template: arch-epic
label: "Epic Technical Design"
version: 1.0.0
category: delivery
status: final
created: "2026-12-01"
updated: "2026-12-01"
companions:
  - contract.yaml
sources:
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/research-agent-hub-architecture-facts/research-agent-hub-architecture-facts.md
  - AGENTS.md
  - docs/decisions.md
  - docs/environment.md
  - spikes/hook-probe/README.md
  - spikes/launch-probe/README.md
  - spikes/launch-probe/receiver.py
  - spikes/launch-probe/hub-hook.sh
  - spikes/launch-probe/events.jsonl
---

# E01 Session roster — epic technical design

## Table of Contents

- [Context and inherited spine](#context-and-inherited-spine) — epic, OKR bands, invariants, binding AD-n
- [Codebase grounding](#codebase-grounding) — greenfield; facts verified in this run (SDK, `node:sqlite`, `agents --json`, TS 7)
- [Story seam contracts](#story-seam-contracts) — scaffold, API v1, events, errors, field lists, hook shim, admin socket, config
- [Data schema and migrations](#data-schema-and-migrations) — SQLite tables, migrations, retention
- [Component and state flows](#component-and-state-flows) — state machine, activity table, reconcile, auth, installer, web client, metrics, tests
- [Invariants and decisions](#invariants-and-decisions) — AD-24…AD-36
- [Stack](#stack) — pinned additions
- [Spine impact and deferred](#spine-impact-and-deferred) — spine updates, slicing order, build-time details
- [Open questions](#open-questions) — what blocks or needs the user
- [Assumptions](#assumptions) — guesses to confirm

## Context and inherited spine

Designs [E01 Session roster](../epic-session-roster.md) (R1–R12, C1–C16) under the final [architecture spine](../../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md) and the [initiative PRD](../../../prd-agent-hub-mvp/prd-agent-hub-mvp.md). No epic PRD and no UX epic exist (ticket decisions). The spine's [Explicitly deferred decisions](../../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md#explicitly-deferred-decisions) row 1 (endpoints, payload fields, event types, store columns) is settled here.

Bounds every decision below must clear:

| Target | Passable | Good | Where E01 meets it |
|---|---|---|---|
| Hub state is fresh (OKR-4) | ≤5 s | ≤2 s | Hook path ≪1 s; poll path ≤4.2 s while busy (AD-25); measured per event type (AD-33) |
| No agent waits unnoticed (OKR-2) | median ≤5 min | ≤2 min | E01 records the baseline only: wait start/end per session (AD-33) |
| Counter-metric: hub load | ≤5% of one core hourly, RSS ≤300 MB, 10 live sessions | — | Sampled every minute; see the CPU accounting conflict in [Spine impact](#spine-impact-and-deferred) |

Invariants, by handle: one core, interfaces as clients (INV-1); private links only (INV-3); sessions stay isolated (INV-4); client projects untouched in git (INV-5); agents never depend on the hub (INV-6). INV-2 (first answer wins) starts with E03.

Binding spine decisions, cited and not re-derived: one core under launchd (AD-1); session id is identity, missing process means asleep (AD-3); four sources, one precedence (AD-4); command hooks through one silent shim (AD-5); separate loopback hook ingress (AD-6); one read-only transcript adapter, history part in E01 (AD-7); plugin as enhancer (AD-8); API v1 HTTP plus one WebSocket (AD-11); paired device keys (AD-12); loopback only (AD-13); activity kind and colour are core data (AD-16); recovery re-reads, never resumes (AD-17); metadata-only store (AD-18); no content between sessions (AD-20); one web client (AD-21); core-recorded metrics (AD-22); TypeScript on Node 26 (AD-23).

## Codebase grounding

Greenfield: no code exists. What this design builds on:

- **Spikes on this Mac** (Claude Code 2.1.333, Swttch 0.39.1): [hook probe](../../../../../spikes/hook-probe/README.md) and [launch probe](../../../../../spikes/launch-probe/README.md). Their logs give the real payload field names E01 relies on:
  - `SessionStart`: `session_id, cwd, model, source, session_title, transcript_path`.
  - `UserPromptSubmit`: adds `permission_mode, prompt, prompt_id`.
  - `PreToolUse` / `PostToolUse`: `tool_name, tool_input, tool_use_id, prompt_id, effort`, plus `tool_response, duration_ms` after.
  - `PermissionRequest`: `tool_name, tool_input, permission_suggestions, prompt_id`, and no `tool_use_id`.
  - `Notification`: `notification_type, message`.
  - `Stop`: `stop_hook_active, background_tasks, session_crons, last_assistant_message`.
  - `SessionEnd`: `reason`. A background session that stopped on its own reported `other`.
  - Subagent events carry `agent_id`, `agent_type`.
- **The plugin parks an idle session.** It fires `SessionEnd` about 75 s after the last reply. The next message resumes the same `sessionId` under a new PID (hook parent PID 98758 → 1975 for one session).
- **The launch-probe shim** (`hub-hook.sh`, curl with `exit 0` on failure) is the proven model for the E01 shim. The `http` hook variant showed a visible "hook problem" notice when the hub was down.

Verified in this run (scratchpad only, agent-hub data only):

| Check | Result |
|---|---|
| SDK `listSessions({dir: agent-hub})`, 0.3.333 | Reads files in-process. **No `claude` process is spawned.** With `includeWorktrees` (default `true`) it runs one `git worktree list` per call; with `false` it spawns nothing. 7 sessions: 6 ms (no worktrees), 15–38 ms (with). Sorted by `lastModified` descending. |
| `listSessions({dir: <subdir of agent-hub>})` | Returns **0**. `dir` matches the session's exact start directory, not a prefix (drives AD-26). |
| SDK `getSessionInfo(id, {dir})` | ~1 ms, no spawn; works without `dir`; returns `undefined` for an unknown id (~11 ms). |
| Fields returned | Always set here: `sessionId, summary, lastModified (epoch ms), fileSize, customTitle, firstPrompt, gitBranch, cwd, createdAt (epoch ms)`. Present but `undefined`: `tag, archived`. |
| `node:sqlite` on Node 26.13.0 | SQLite 3.54.0. Exports `Database` (`DatabaseSync` is the deprecated alias), `Statement`, `Session`, `backup`, `constants`. `new Database(path, {timeout, enableForeignKeyConstraints})`; `exec`, `prepare` → `run/get/all/iterate`, `isOpen`, `isTransaction`; `run()` returns `{changes, lastInsertRowid}`. No transaction helper: use `BEGIN IMMEDIATE … COMMIT`. `STRICT` tables, WAL, `PRAGMA user_version` and `backup(db, path)` (Promise of page count) all work. |
| `claude agents --json` (agent-hub row only) | 0.11 s wall, ~0.12 s CPU. Top level is an array. Interactive row keys: `pid, cwd, kind, startedAt (epoch ms), sessionId (36-char UUID), name, status`; `waitingFor` appears only while waiting. Flags: `--all` adds completed background sessions; `--cwd` filters background sessions only. |
| TypeScript 7.0.2 | `tsc -b` with project references works. `rewriteRelativeImportExtensions` + `erasableSyntaxOnly` compile `.ts`-extension imports to `.js` and reject enums. Node 26 runs workspace sources directly with `--conditions=development` through the npm-workspace symlink (`process.features.typescript = "strip"`). |
| curl | `/usr/bin/curl` 8.7.1; `-H @file` (header file) is supported. |

## Story seam contracts

These are the shared contracts that stories build against independently. The machine-readable API is the companion [contract.yaml](contract.yaml) (OpenAPI 3.1, with the WebSocket frames as schemas). At build time `packages/contract/src/v1/` (zod) replaces it as the source of truth (AD-11).

### Repo scaffold (AD-24)

| Package (workspace) | Path | Role in E01 | Build output |
|---|---|---|---|
| `agent-hub` (root, private) | `/` | npm workspaces, scripts, Biome, Vitest projects | — |
| `@agent-hub/contract` | `packages/contract` | zod schemas + inferred types for API v1; generated `schema/v1.json` | `dist/` via `tsc -b` |
| `@agent-hub/core` | `packages/core` | the core: `src/{adapters,domain,api,store}`, `migrations/`, `fixtures/` | `dist/` via `tsc -b` |
| `@agent-hub/cli` | `packages/cli` | bin `agent-hub`: `install`, `uninstall`, `pair`, `doctor`, `status` | `dist/` via `tsc -b` |
| `@agent-hub/hook-shim` | `packages/hook-shim` | `agent-hub-hook` (POSIX sh) and `events.json`; no TS build | files only |
| `@agent-hub/web` | `packages/web` | React 19 + Vite 8 client (AD-21) | `dist/` via `vite build`, served by core |
| `@agent-hub/e2e` (private) | `e2e/` | scripted end-to-end check (see [Verification gates](#verification-gates-and-end-to-end-check)) | not built; run from source |

Later epics add `packages/session-host` and `packages/mcp-share` the same way. `sandbox/` (end-to-end working folders) is git-ignored.

- **Module format.** All packages are `"type": "module"` with version `0.1.0` at E01.
- **Imports.** Sources import relative files with `.ts` extensions. `tsconfig.base.json` sets `target es2024`, `module nodenext`, `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, `rewriteRelativeImportExtensions`, `customConditions: ["development"]`, `composite`, `declaration` and `skipLibCheck`.
- **Web settings.** `packages/web` uses `moduleResolution bundler`, `jsx react-jsx`, the `dom` lib and `noEmit`.
- **Package exports:** `{"development": "./src/index.ts", "types": "./dist/index.d.ts", "default": "./dist/index.js"}`.

| Root script | Command |
|---|---|
| `build` | `tsc -b packages/contract packages/core packages/cli && npm run build -w @agent-hub/web` |
| `typecheck` | `tsc -b packages/contract packages/core packages/cli e2e && tsc -p packages/web` |
| `lint` / `format` | `biome check .` / `biome format --write .` |
| `test` | `vitest run` (root `vitest.config.ts`, `test.projects: ["packages/*", "e2e"]`; e2e tests are tagged and skipped unless `AGENT_HUB_E2E=1`) |
| `contract:check` | regenerate `packages/contract/schema/v1.json` with `z.toJSONSchema` and fail on any non-additive diff against the committed file |
| `dev` | `AGENT_HUB_HOME=~/.agent-hub-dev AGENT_HUB_PORT_OFFSET=100 AGENT_HUB_DEV=1 node --conditions=development --watch packages/core/src/main.ts` plus `vite` for the web client, with `/api` proxied to 47900 |
| `e2e` | `AGENT_HUB_E2E=1 node --conditions=development e2e/src/run.ts` |
| `doctor` | `node packages/cli/dist/main.js doctor` |

The LaunchAgent runs the built `packages/core/dist/main.js` from this checkout. `npm run build` does not affect the running core until `agent-hub install` (re-run) or `launchctl kickstart -k` restarts it.

### Internal seam: signals into the roster reducer (AD-25)

Every source feeds one synchronous reducer in `domain/roster`. Adapters never write state themselves.

```ts
type Stamp = { wall: number; mono: number };          // Date.now(), performance.now()
type Signal =
  | { kind: "hook"; event: HookEventName; meta: HookMeta; pid: number | null; at: Stamp }
  | { kind: "poll"; rows: AgentRow[]; startedAt: Stamp; endedAt: Stamp }   // already filtered to registered roots
  | { kind: "registry"; entries: RegistryEntry[]; at: Stamp }              // filtered, tokens kept in adapter memory
  | { kind: "probe"; alive: Map<number, boolean>; at: Stamp }
  | { kind: "command"; name: string; payload: unknown; at: Stamp }
  | { kind: "reconcile"; phase: "begin" | "end"; trigger: "start" | "wake"; at: Stamp };
// apply(signal) -> Change[]  (each Change = new wire object + sourceAt + source label)
// Changes go to: store writer (write-through), event bus (seq++), metrics (freshness, waits).
```

`HookMeta` is the ingress whitelist (AD-27). Anything not listed is dropped at parse time and never reaches the domain: `hook_event_name, session_id, cwd, agent_id, agent_type, prompt_id, tool_name, tool_use_id, notification_type, source, reason, session_title, permission_mode`. `AgentRow` is the zod-parsed `claude agents --json` row: `cwd, kind, startedAt` required; `pid, sessionId, name, status, waitingFor, id, state` optional; unknown keys kept only for doctor's census.

### API v1 endpoints

Base `http://localhost:47800`, loopback only. Full schemas are in [contract.yaml](contract.yaml).

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /` and client routes | none (static shell, no data) | Web client; unknown non-`/api` paths serve `index.html` |
| `GET /api/meta` | none | `apiVersion`, `minClientVersion`, `coreVersion`, `epoch` |
| `POST /api/v1/pair` | pairing code | Register a device public key → `Device` |
| `POST /api/v1/auth/challenge` | none | `{deviceId}` → single-use nonce (60 s) |
| `POST /api/v1/auth/token` | device signature | `{deviceId, nonce, signature}` → bearer token (12 h) |
| `GET /api/v1/snapshot` | token | `Snapshot` at `(epoch, seq)` |
| `GET /api/v1/projects/{projectId}/history?limit&cursor` | token | Not-live sessions of a project, newest first, 90 days |
| `GET /api/v1/devices` | token | Paired devices |
| `GET /api/v1/metrics/weekly?week=YYYY-Www` | token | Freshness, waits, load, reconcile timings |
| `POST /api/v1/commands/projects.register` | token | `{commandId, path, name?, color?}` → `{project}` |
| `POST /api/v1/commands/projects.update` | token | `{commandId, projectId, name?, color?}` → `{project}` |
| `POST /api/v1/commands/projects.remove` | token | `{commandId, projectId}` → `{}` |
| `POST /api/v1/commands/sessions.remove` | token | `{commandId, sessionId}` → `{}` |
| `POST /api/v1/commands/devices.createPairingCode` | token | `{commandId}` → `{code, expiresAt, url}` |
| `POST /api/v1/commands/devices.revoke` | token | `{commandId, deviceId}` → `{}` |
| `GET /api/v1/events` (WebSocket) | token in first frame | Event stream (AD-31) |

- **Command results.**
  - Accepted: HTTP 200 `{commandId, status: "accepted", result}`.
  - Rejected: 4xx `{commandId, status: "rejected", error: {code, message, details?}}`.
  - Every other error: `{error: {code, message, details?}}`.
  - A repeated `commandId` with the same body returns the stored first response for 24 h. With a different body it returns 409 `command_id_reused`.
  - Exception: `devices.createPairingCode`. Its result holds a secret, so it is never written to `commands`. A repeat within the code's 5-minute life returns the same code from memory; after that the repeat is answered as a new command.
- **Limits.** Request bodies are capped at 64 KiB. `pair` is limited to 10 requests per minute and `auth/*` to 30 per minute (in-memory token bucket).
- **Host check (DNS rebinding).** The `Host` header must be in `allowedHosts`: `localhost:<apiPort>`, `127.0.0.1:<apiPort>`, plus config entries for E06. Anything else gets 421 `host_not_allowed`. A WebSocket upgrade also needs a matching `Origin`. The core sends no CORS headers.

### Error codes (closed list per endpoint)

| Endpoint | Codes (HTTP) |
|---|---|
| any route | `bad_request` 400, `host_not_allowed` 421, `rate_limited` 429, `internal` 500, `not_found` 404 (unknown `/api` path) |
| any token route | `unauthenticated` 401, `token_expired` 401 |
| `pair` | `pairing_code_invalid` 401, `pairing_code_expired` 401, `pairing_locked` 429, `key_invalid` 400, `rate_limited` 429 |
| `auth/challenge`, `auth/token` | `device_unknown` 401, `nonce_invalid` 401, `signature_invalid` 401, `rate_limited` 429 |
| `projects.register` | `path_not_found` 400, `path_not_directory` 400, `path_forbidden` 400 (`/` or `$HOME` itself), `path_already_registered` 409, `path_overlaps` 409 (inside or above a registered root), `color_invalid` 400 |
| `projects.update` / `projects.remove` | `project_not_found` 404, `color_invalid` 400 |
| `sessions.remove` | `session_not_found` 404, `session_active` 409 (state `working` or `waiting`) |
| `devices.revoke` | `device_not_found` 404 |
| `history` | `project_not_found` 404, `history_unavailable` 503 (SDK read failed) |
| all commands | `command_id_reused` 409 |

### Field lists

| Type | Fields (all required; `?` = nullable) |
|---|---|
| **Project** | `projectId` (`prj_…`), `name`, `rootPath` (realpath), `color` (`#RRGGBB`), `createdAt`, `updatedAt` |
| **Session** | `sessionId`, `projectId`, `title?` (≤200), `cwd`, `relativeCwd`, `origin` (`plugin\|cli\|background\|hub\|unknown`), `holder` (`plugin\|none`; E02 adds `host`), `state` (`working\|waiting\|idle\|asleep\|ended`), `stateSince`, `waitingFor?`, `activity`, `live`, `pid?`, `backgroundId?`, `backgroundState?`, `startedAt?`, `lastActivityAt`, `endReason?` (`clear\|resume\|logout\|prompt_input_exit\|other`) |
| **Activity** | `kind` (`thinking\|writing\|searching\|running\|calling_user\|idle\|sleeping`), `since`, `tool?` |
| **SessionHistoryItem** | `sessionId`, `projectId`, `title?`, `relativeCwd`, `state` (`asleep\|ended`), `removed`, `lastActivityAt`, `createdAt?`, `origin?`, `gitBranch?` |
| **Device** | `deviceId` (`dev_…`), `name`, `createdAt`, `lastSeenAt?`, `current` |
| **Health** | `agentsPoll` (`ok\|failing`), `swttch` (`ok\|absent\|failing\|disabled`), `history` (`ok\|failing`), `lastPollAt?`, `lastHookAt?` |
| **Snapshot** | `epoch`, `seq`, `generatedAt`, `core {version, startedAt, reconciledAt}`, `health`, `projects[]`, `sessions[]` |

- **Subagents.** The E01 contract carries **no Subagent type and no `snapshot.subagents`**. E04 adds both additively. Freezing an untested shape now would only constrain E04 (this answers the ticket's first assumption).
- **Origin and holder.** `origin` is `unknown` when a hook sees the session first (rows H1, H3), because a hook cannot tell plugin, terminal and background apart. The first poll row sets it (P1, P4). After that it is sticky, except `cli → plugin` when a registry entry appears later. `holder` follows the live registry entry.
- **Title precedence.** Hook `session_title`, else the poll row's `name`, else null. History items use SDK `customTitle`, else `summary`.
- **`lastActivityAt`.** Set by every hook for the session and by every row that changes `state` (see the [transition table](#session-state-machine-ad-25)). Unchanged poll rows do not set it.
- **`Device.current`.** True only in HTTP responses, for the calling device. It is always false inside events, which are broadcast; clients compare `deviceId` themselves.
- **History titles.** `title` for history items is `customTitle`, else `summary`, cut to 200 characters. `firstPrompt` is never read into the hub (AD-18).

### Event stream (AD-31)

Event envelope (spine AD-11): `{epoch, seq, type, at, data}`.

| Event type | `data` | Emitted when |
|---|---|---|
| `project.registered` | `{project}` | `projects.register` accepted |
| `project.updated` | `{project}` | name or colour changed |
| `project.removed` | `{projectId}` | `projects.remove` accepted; emitted after one `session.removed {project_removed}` per roster session of the project |
| `session.added` | `{session}` | a session enters the roster: discovered, un-removed, or back inside the roster window |
| `session.updated` | `{session}` (full object) | any wire-visible field of a roster session changed |
| `session.removed` | `{sessionId, projectId, reason: user\|project_removed\|aged_out}` | it leaves the roster |
| `device.paired` | `{device}` | a pairing completed |
| `device.revoked` | `{deviceId}` | a device was revoked |
| `health.updated` | `{health}` | a `Health` field changed |

The protocol has three kinds of frames: client frames, control frames from the core, and event envelopes.

- **Client frames.** The first frame must arrive within 5 s: `{op:"auth", token, resume?:{epoch, seq}}`. After that only `{op:"ping"|"pong"}`.
- **Control frames.** These have `op` and no `seq`:
  - `{op:"ready", epoch, seq, replayed}` answers `auth`.
  - `{op:"resync", epoch, seq, reason: epoch_changed|gap|reconcile}`: the client reloads the snapshot.
  - Heartbeat: the core sends `ping` every 25 s and either peer answers a `ping` with `pong` within 10 s. The core closes with 4408 after 60 s without any client frame.
  - Token expiry: when the token behind a socket reaches its 12 h end, the core closes the socket with 4401. The client re-authenticates and reconnects with `resume`, so nothing is missed.
  - Close codes: 4401 unauthenticated or expired, 4403 revoked, 4408 no auth frame or silent client, 4429 slow consumer (`bufferedAmount` > 1 MiB).
- **Ring buffer.** The last 2,000 events or 15 minutes, whichever is smaller. A `resume` with the current epoch and `seq` ≥ oldest−1 replays; anything else gets `resync`.
- **Client order.**
  1. `GET /snapshot` → `(epoch, S)`.
  2. Open the WebSocket and send `auth` with `resume {epoch, S}`.
  3. Apply the replayed events and live events.
  4. On `resync`, reconnect, or `epoch` change, go back to step 1.

### Hook shim protocol (AD-27)

`packages/hook-shim/events.json` is the one event list (AD-5). E01 contents:

| Event | `async` | settings `timeout` (s) | shim `--max-time` (s) | E01 use |
|---|---|---|---|---|
| `SessionStart` | true | 10 | 3 | live, new PID, title, discovery |
| `SessionEnd` | true | 10 | 3 | asleep / ended by `reason` |
| `UserPromptSubmit` | true | 10 | 3 | working, thinking |
| `PreToolUse` | true | 10 | 3 | working, tool, activity |
| `PostToolUse` | true | 10 | 3 | thinking, clears a wait |
| `PostToolUseFailure` | true | 10 | 3 | as `PostToolUse` |
| `PermissionDenied` | true | 10 | 3 | thinking (auto-mode denial) |
| `PermissionRequest` | **false** | 30 | 5 | waiting `permission_prompt`; ingress answers "no decision" at once. E03 sets the hold timeout. |
| `Notification` | true | 10 | 3 | wait hints + debounced poll |
| `Stop` | true | 10 | 3 | idle |
| `StopFailure` | true | 10 | 3 | idle |

The file is `{"version": 1, "events": [{"event", "async", "timeoutSec", "maxTimeSec", "epic", "requiredFields": [...]}]}`. `requiredFields` lists the field names doctor expects per event (AD-35). `SubagentStart`/`SubagentStop` are left to E04.

**Settings entry** written by the installer, one matcher group per event, with no `matcher` key:

```json
{"hooks": [{"type": "command", "command": "/Users/<user>/.agent-hub/bin/agent-hub-hook PreToolUse 3", "async": true, "timeout": 10}]}
```

**Shim** `~/.agent-hub/bin/agent-hub-hook <Event> <maxTimeSec> [home]` (POSIX sh, mode 0755):

```sh
#!/bin/sh
ev="$1"; mt="${2:-3}"; home="${3:-$HOME/.agent-hub}"
if [ ! -r "$home/hook.token" ] || [ ! -r "$home/hook.url" ]; then cat >/dev/null 2>&1; exit 0; fi
read -r url < "$home/hook.url" || exit 0
curl -s --fail --connect-timeout 1 --max-time "$mt" -X POST \
  -H @"$home/hook.token" -H 'content-type: application/json' -H "x-agent-hub-pid: $PPID" \
  --data-binary @- "$url/$ev" 2>/dev/null || exit 0
exit 0
```

- **Files the shim reads.**
  - `hook.token` (0600) holds one header line, `Authorization: Bearer <43-char base64url>`, so the token never appears in `argv`.
  - `hook.url` holds `http://127.0.0.1:<hookPort>/hook/v1`. The core writes it atomically at every start.
- **No-output rule.** `--fail` means a non-2xx body is never printed to stdout, where Claude Code would read it as hook output. The shim prints only a 2xx body: in E01 that is empty, which means "no decision".
- **PID header.** `$PPID` is the `claude` process (hook-probe `hook_ppid` matched the poll's `pid`). The core uses it only after `process.kill(pid, 0)` succeeds.
- **Ingress (`127.0.0.1:47801`).** It accepts only `POST /hook/v1/<Event>` with the token, compared in constant time. Responses:
  - 204 on success.
  - 400 when the path event differs from `hook_event_name` or the JSON is invalid.
  - 401 for a bad token; 404 for other paths; 413 above 8 MiB.

  It parses, keeps the `HookMeta` whitelist, replies at once and only then applies the signal. A payload whose `cwd` is outside every registered root, and whose `session_id` is not already known to the hub index, is dropped without logging.

### Local admin socket (AD-29)

Unix-domain HTTP at `~/.agent-hub/admin.sock` (mode 0600). The CLI uses it; it is never a TCP port and never proxied.

| Route | Purpose |
|---|---|
| `POST /admin/v1/pairing-codes` | create a pairing code for `agent-hub pair` |
| `GET /admin/v1/status` | version, epoch, ports, counts, health |
| `GET /admin/v1/census` | hook field census, last poll row keys, Swttch `capabilities` per backend (for doctor) |
| `POST /admin/v1/debug/clock-jump` `{ms}` | dev only (`AGENT_HUB_DEV=1`): fake a wall-clock jump to trigger the wake reconcile |

### Config (`~/.agent-hub/config.json`, defaults in code, validated on load)

| Key | Default |
|---|---|
| `apiPort`, `hookPort` | `47800`, `47801` (+`AGENT_HUB_PORT_OFFSET`) |
| `claudeBin` | `~/.local/bin/claude`, else `PATH` |
| `pollBusyMs`, `pollIdleMs`, `pollDebounceMs`, `pollMinGapMs`, `pollTimeoutMs`, `reconcilePollTimeoutMs` | `4000`, `15000`, `300`, `1000`, `4000`, `2000` |
| `hookGraceMs`, `endTombstoneMs` | `1000`, `10000` |
| `wakeJumpMs`, `wakeTickMs` | `30000`, `1000` |
| `rosterWindowHours`, `historyDays` | `48`, `90` |
| `swttch.enabled`, `swttch.registryDir` | `true`, `~/.claude-code-gui/cli-registry` |
| `allowedHosts` | `[]` (added to the two loopback hosts) |

The state dir is `AGENT_HUB_HOME`, default `~/.agent-hub`.

## Data schema and migrations

One SQLite file, `$AGENT_HUB_HOME/hub.db`, opened with `new Database(path, {timeout: 2000, enableForeignKeyConstraints: true})`, then `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL`. All tables are `STRICT`; times are epoch ms integers.

```mermaid
erDiagram
  PROJECTS ||--o{ SESSIONS : contains
  PROJECTS |o--o{ METRIC_EVENTS : "tags (nullable)"
  SESSIONS |o--o{ METRIC_EVENTS : "tags (no FK)"
  DEVICES ||--o{ COMMANDS : issued
```

| Table | Columns (type, constraint) | Indexes |
|---|---|---|
| `projects` | `id TEXT PK`, `root_path TEXT NOT NULL UNIQUE`, `name TEXT NOT NULL`, `color TEXT NOT NULL CHECK (color GLOB '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]')`, `palette_index INTEGER NULL`, `created_at INTEGER NOT NULL`, `updated_at INTEGER NOT NULL` | unique `root_path` |
| `sessions` | `session_id TEXT PK`, `project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE`, `cwd TEXT NOT NULL`, `title TEXT`, `origin TEXT NOT NULL`, `kind TEXT`, `state TEXT NOT NULL`, `state_since INTEGER NOT NULL`, `waiting_for TEXT`, `activity_kind TEXT NOT NULL`, `activity_since INTEGER NOT NULL`, `current_tool TEXT`, `live INTEGER NOT NULL`, `pid INTEGER`, `bg_id TEXT`, `bg_state TEXT`, `holder TEXT NOT NULL`, `end_reason TEXT`, `removed_at INTEGER`, `first_seen_at INTEGER NOT NULL`, `started_at INTEGER`, `last_activity_at INTEGER NOT NULL`, `last_hook_at INTEGER`, `updated_at INTEGER NOT NULL` | `(project_id, last_activity_at DESC)`; `(live)` |
| `devices` | `id TEXT PK`, `name TEXT NOT NULL`, `public_key_jwk TEXT NOT NULL`, `key_thumbprint TEXT NOT NULL UNIQUE` (RFC 7638), `created_at INTEGER NOT NULL`, `last_seen_at INTEGER` | unique thumbprint |
| `commands` | `command_id TEXT PK`, `name TEXT NOT NULL`, `body_hash TEXT NOT NULL`, `http_status INTEGER NOT NULL`, `response_json TEXT NOT NULL`, `device_id TEXT`, `created_at INTEGER NOT NULL` | `(created_at)` |
| `metric_events` | `id INTEGER PK AUTOINCREMENT`, `name TEXT NOT NULL`, `session_id TEXT`, `project_id TEXT REFERENCES projects(id) ON DELETE SET NULL`, `started_at INTEGER NOT NULL`, `ended_at INTEGER`, `origin TEXT`, `detail TEXT`, `censored INTEGER NOT NULL DEFAULT 0` | `(name, started_at)`; partial `(session_id) WHERE ended_at IS NULL` |
| `freshness_hourly` | `hour_start INTEGER`, `event_type TEXT`, `source TEXT`, `count INTEGER`, `sum_ms INTEGER`, `max_ms INTEGER`, `b100 … b10000, b_over INTEGER` (buckets ≤100, 250, 500, 1000, 2000, 3000, 5000, 10000 ms, >10 s); `PRIMARY KEY (hour_start, event_type, source)` | PK |
| `load_samples` | `at INTEGER PK`, `cpu_self_ms INTEGER`, `cpu_poll_ms INTEGER`, `rss_bytes INTEGER`, `heap_used_bytes INTEGER`, `live_sessions INTEGER`, `polls INTEGER`, `hook_events INTEGER`, `ws_clients INTEGER` | PK |
| `meta` | `key TEXT PK`, `value TEXT NOT NULL` | — keys: `install_id`, `hook_field_census`, `last_clean_shutdown_at`, `swttch_capabilities` |

- **Not stored.**
  - Pairing codes, nonces, bearer tokens and Swttch control tokens live in core memory only.
  - Hook payload content (`prompt`, `tool_input`, `tool_response`, `message`, `last_assistant_message`) never passes the ingress whitelist (AD-18).
  - `title` is the only free text; it is metadata the spine names.
- **`metric_events` names in E01.**
  - `session.wait`: `detail` = `waitingFor`, `origin` = the start source.
  - `core.reconcile`: `detail` = `start|wake`, duration = `ended_at − started_at`.

  Later epics add names (answer origin, silence, flags) without schema change.
- **Migrations.**
  - Files: `packages/core/migrations/NNNN-<name>.sql`, forward-only; `0001-init.sql` holds the table above.
  - The runner compares `PRAGMA user_version` with the highest file number.
  - Before applying, it copies the DB with `backup()` to `backup/hub-pre-<NNNN>.db`. Each file runs inside `BEGIN IMMEDIATE … COMMIT` together with `PRAGMA user_version = NNNN`.
  - A DB newer than the code makes the core refuse to start: exit 78, log `store_too_new`.
  - Rollback means restoring the pre-migration backup. Later epics append files and never edit shipped ones.
- **Retention.** A daily job, plus one at start, deletes:
  - `commands` older than 24 h;
  - `load_samples` older than 90 days;
  - `freshness_hourly` and `metric_events` older than 400 days;
  - `sessions` not live whose `last_activity_at` is older than `historyDays`.

  It also writes a daily `backup()` to `backup/hub-YYYY-MM-DD.db` and keeps 7 (spine operational envelope).
- **Logs.** The core writes JSON lines to `logs/core-YYYY-MM-DD.jsonl` and switches file at UTC midnight. The daily job deletes logs older than 14 days and truncates `launchd.{out,err}.log` above 10 MB. Logs hold ids, states and codes only (spine Consistency conventions).
- **Write path.** The reducer's changes are written through synchronously, one small transaction per signal (≈50 µs). Metrics histograms are held in memory and upserted every 5 minutes and at shutdown.

## Component and state flows

### Core modules for E01

| Module | Owns |
|---|---|
| `main.ts` | boot order, lock, config, signal handling, shutdown |
| `store/` | `Database` wrapper, migration runner, repositories |
| `adapters/hook-ingress` | listener 47801, token, whitelist, census |
| `adapters/agents-poller` | scheduler, `/usr/bin/time -p <claudeBin> agents --json`, zod parse, root filter, child CPU (AD-33) |
| `adapters/swttch` | registry dir watch and rescan, `capabilities` call, degrade to `absent`/`failing` |
| `adapters/process-probe` | `process.kill(pid,0)` liveness; at 10 s cadence one `ps -A -o pid=,ppid=,time=` for process-tree CPU (kept in memory for E04) |
| `adapters/transcript` | history only: `listSessions` / `getSessionInfo` (AD-7, AD-26) |
| `domain/roster` | reducer, membership, roster window, removal |
| `domain/activity` | the mapping table below |
| `domain/metrics` | freshness histograms, wait episodes, load sampler, weekly read |
| `api/` | Fastify on 47800: auth, pairing, commands, snapshot, history, metrics, WebSocket, static web; admin socket |

### Session state machine (AD-25)

The **transition table below is normative**. The diagram, the activity table and every other mention of session state are derived from it; where they seem to differ, the table wins.

**Per-session reducer state** (in memory; the persisted columns are in [Data schema](#data-schema-and-migrations)):

- `state`, `live`, `pid`, `waitingFor`, `endReason`, `removed`.
- `openTools`: a map from `tool_use_id` to `{name, agentId, startedMono}`.
- `closedToolIds`: an LRU of the last 256 ids.
- `waitOwner`: `main`, an `agent_id`, or `poll`.
- `lastStoppedPromptId`.
- `lastStateHookMono`: the monotonic time of the last hook that **changed `state` or `waitingFor`**. Hooks that change nothing else do not move it.
- `tombstone {pid, untilMono}`.
- `missCount`: successful polls in a row that did not list the session.

**Notation.** "Main" means the hook has no `agent_id`; `A` is the hook's agent (main or an `agent_id`). Every hook for a session sets `lastActivityAt`; so does every row below that changes `state`. Unchanged poll rows do not (this answers what moves the 48 h roster window).

| # | Signal | Guard | Result |
|---|---|---|---|
| H1 | `SessionStart` | session unknown or not live | Create the session if needed (`origin=unknown`). `live=true`, `pid`=header PID, `state=idle`, clear `endReason`, tombstone, `openTools`, `waitOwner` and `removed`. `title` ← `session_title`. |
| H2 | `SessionStart` | session live | Update `pid` if it differs; `title` ← `session_title`. State unchanged (e.g. `source=compact`). |
| H3 | any other hook | session unknown, event ≠ `SessionEnd`, header PID alive | Create it as live with `state=idle`, `origin=unknown`, `pid`=header PID, then apply the row for this event. This covers a core that missed `SessionStart`. |
| H4 | any other hook | session not live, and a tombstone is active or the header PID is dead | Only `lastActivityAt`. Late async hooks of an ended process never revive it. |
| H5 | any other hook | session not live, no tombstone, header PID alive | `live=true`, `pid`=header PID, clear `removed`, `state=idle`, then apply the row for this event. |
| H6 | `UserPromptSubmit` (main) | live, `prompt_id` ≠ `lastStoppedPromptId` | `state=working`, clear `waitingFor`, `waitOwner` and `openTools`. |
| H7 | `PreToolUse` (main) | live, `tool_use_id` ∉ `closedToolIds`, `prompt_id` ≠ `lastStoppedPromptId` | Add to `openTools`. If `tool_name=AskUserQuestion`: `state=waiting`, `waitingFor=question`, `waitOwner=main`, debounced poll. Otherwise: `idle` → `working`; `working`/`waiting` unchanged. |
| H8 | `PreToolUse` (subagent) | live | Only `lastActivityAt` (E04 tracks subagent tools). |
| H9 | `PostToolUse`, `PostToolUseFailure`, `PermissionDenied` (A) | live | Remove `tool_use_id` from `openTools` and add it to `closedToolIds`. If `state=waiting` and `waitOwner=A`: `state=working`, clear `waitingFor` and `waitOwner`. Otherwise state unchanged. |
| H10 | `PermissionRequest` (A) | live, `state` ∈ {idle, working, waiting} | `state=waiting`, `waitingFor=question` when `tool_name=AskUserQuestion` (Claude Code 2.1.333 routes questions through `PermissionRequest` ~4 ms after `PreToolUse`), else `permission_prompt`; `waitOwner=A`, debounced poll. A subagent's prompt blocks the session too. |
| H11 | `Notification` `permission_prompt` (A) | live, `state ≠ waiting` | As H10. |
| H12 | `Notification` `idle_prompt` | live, `state` ∈ {idle, working} | `state=idle`. |
| H13 | `Notification`, any type | live | Debounced poll (after H11/H12 if they applied). |
| H14 | `Stop`, `StopFailure` (main) | live | `state=idle`; `lastStoppedPromptId` ← `prompt_id`; clear `openTools`, `waitingFor` and `waitOwner`. |
| H15 | `SessionEnd` | live | `live=false`, `endReason` ← `reason`. `state=ended` if `reason` ∈ {`clear`, `logout`, `prompt_input_exit`}, else `asleep` (including `resume`, `other` and a missing reason). Tombstone `{pid, now + endTombstoneMs}`; clear `openTools`. |
| P1 | poll row, unknown `sessionId` under a registered root | `pid` alive | Create it: `state` from `status`, `live=true`. `origin`: `plugin` if a registry entry has this PID; else `background` if `kind=background`; else `cli`. `title` ← `name`. |
| P2 | poll row, known session | tombstone active and row `pid` = tombstone PID | Ignored. |
| P3 | poll row, known session | not live | Revive: `live=true`, `pid`, `state` from `status`, clear `endReason` and `removed`. |
| P4 | poll row, known live session | — | `missCount=0`. Always set `pid`, `backgroundId`, `backgroundState`. If `origin=unknown`, set it as in P1; `cli` becomes `plugin` when a registry entry appears. `title` ← `name` only while `title` is null. |
| P5 | poll row, known live session | `status` maps to the current `state` | Update `waitingFor` only, except that `input_needed` never replaces `question` (the CLI's coarser label for an open question). This is how a debounced poll confirms a hook's wait. |
| P6 | poll row, known live session | `status` maps to another `state`, and `poll.startedMono ≥ lastStateHookMono + hookGraceMs` | `state` and `waitingFor` from `status`. Leaving `waiting` by poll clears `waitOwner`. |
| P7 | poll row, known live session | `status` maps to another `state` within the grace | No change. `agents --json` lags hooks by about 1 s (hook probe), so a lagging poll never moves state back. |
| P8 | poll row, unknown `status` value | — | State unchanged; the census records the value for doctor. |
| P9 | two rows with one `sessionId` | — | The row with the latest `startedAt` wins; a warning is logged. |
| X1 | live session missing from a **successful** poll that started after its `lastStateHookMono` | — | `missCount += 1`. If `missCount ≥ 2`, or `process.kill(pid, 0)` fails: `live=false`, `state=ended` if `endReason` ∈ {`clear`, `logout`, `prompt_input_exit`}, else `asleep`. |
| X2 | `health.agentsPoll=failing` | — | Polls do not count. A live session whose PID fails `kill(pid, 0)` on two process-probe ticks in a row becomes not live as in X1. |
| R1 | `removed` session | it goes from not live to live (H1, H5, P3), or from {idle, asleep, ended} to {working, waiting} by any row | Clear `removed` and emit `session.added`. |

`status` maps as `busy` → `working`, `waiting` → `waiting` (with `waitingFor` = snake_case of the row's `waitingFor`), and `idle` → `idle`. An unknown `status` at P1 or P3 gives `idle`. `removed` is otherwise orthogonal to `state` (AD-26).

```mermaid
stateDiagram-v2
  [*] --> idle: H1 SessionStart / H3 first hook
  [*] --> working: P1 first poll row (state from status)
  idle --> working: H6 prompt, H7 tool, P6 busy
  idle --> waiting: H10 PermissionRequest, P6 waiting
  working --> waiting: H7 AskUserQuestion, H10, H11, P6 waiting
  waiting --> working: H9 owner's tool done, H6 prompt, P6 busy
  working --> idle: H14 Stop, H12 idle_prompt, P6 idle
  waiting --> idle: H14 Stop, P6 idle
  idle --> asleep: H15 other/resume, X1/X2 gone
  working --> asleep: H15 other/resume, X1/X2 gone
  waiting --> asleep: H15 other/resume, X1/X2 gone
  idle --> ended: H15 clear/logout/prompt_input_exit
  working --> ended: H15 clear/logout/prompt_input_exit
  waiting --> ended: H15 clear/logout/prompt_input_exit
  asleep --> idle: H1, H5 new process
  ended --> idle: H1, H5 resumed
  asleep --> working: P3 revive (state from status)
  ended --> working: P3 revive (state from status)
```

The diagram is illustrative. P3 can revive into any live state, and P1 can create one.

**Worked cases.**

- **Plugin parking.** `SessionEnd(other)` (H15) → `asleep`, and the PID is tombstoned. The resume brings `SessionStart` with a new PID (H1) → `idle`, then H6 → `working`. It stays one row because the key is `sessionId`.
- **Reboot.** No `SessionEnd` is seen, so X1 makes every live session `asleep` on the first successful polls after start.
- **Out-of-order async hooks.** H4, the `closedToolIds` guard in H7 and the `lastStoppedPromptId` guards in H6/H7 make late `Stop`, `PreToolUse` and `UserPromptSubmit` from a finished turn or an exited process harmless. Unit tests replay every row in shuffled order within a 500 ms window.
- **Subagent waits.** A subagent's `PermissionRequest` sets `waitOwner` to that `agent_id`, and that subagent's next `PostToolUse` ends the wait (H9). The poll (P6) is the backstop.

**Membership.** A session is admitted when its first observed `cwd` (hook or poll, realpath, cached per string) equals or lies under exactly one registered root. Roots cannot nest (AD-34). Its `projectId` is then fixed. The ingress and poller drop any signal whose `cwd` is outside every root, unless its `sessionId` is already known to the hub index. Dropped signals are never stored or logged (AD-4).

**Waits (OKR-2 baseline).**

- Every entry into `waiting` (any `waitingFor`: `permission_prompt`, `question`, `input_needed`, …) opens a `session.wait` metric event; leaving it closes the event.
- Scope: the ticket's "idle input" is read as `waitingFor=input_needed`. The `idle` state after a finished turn (`Stop`, `idle_prompt`) is **not** a wait. That is the agent being done, not blocked. It is recorded on the ticket as a narrowed assumption.
- Start time: the hook receive time. For a poll-detected wait it is the previous poll's start, a conservative bound.
- A wait still open when the core stops is closed by the next reconcile. If the session is still waiting it stays open; otherwise it closes at the reconcile time with `censored=1`.

### Activity kind (AD-16 table, `domain/activity`)

`activity` is derived from `state` and `openTools`, never set directly by a row. `tool` is the most recently started open **main-agent** tool, or null.

| Condition (first match) | `kind` | `tool` |
|---|---|---|
| state `asleep` | `sleeping` | null |
| state `ended` | `idle` | null |
| state `waiting` | `calling_user` | open main tool or null |
| state `idle` | `idle` | null |
| `working`, tool ∈ {Edit, Write, MultiEdit, NotebookEdit} | `writing` | tool |
| `working`, tool ∈ {Read, Grep, Glob, WebSearch, WebFetch} | `searching` | tool |
| `working`, any other tool (Bash, Agent, `mcp__*`, …) | `running` | tool |
| `working`, no open main tool | `thinking` | null |

`activity.since` resets when `kind` or `tool` changes. Open tools survive a change between `working` and `waiting`. Only H9, H6, H14 and H15 remove them, so parallel tool calls are handled by the map.

### Roster, removal and history (AD-26)

- **Roster** = sessions of registered projects where `removed_at IS NULL` and either `live` or `last_activity_at ≥ now − rosterWindowHours` (48 h).
  - An hourly sweep emits `session.removed {reason: aged_out}` for rows that leave the window.
  - Rows older than the window remain in history.
- **`sessions.remove`.**
  - Allowed when state ∈ {idle, asleep, ended}; otherwise `session_active`.
  - It sets `removed_at` and emits `session.removed {reason: user}`. Nothing is sent to the agent, its process or its files.
  - The flag clears only by row R1:
    - A not-live session clears when it becomes live again: a resume in PhpStorm, a terminal or the plugin (R5).
    - A session removed while live and idle clears when it starts work again, which is the same act of resuming.
- **`projects.remove`.**
  - It emits `session.removed {reason: project_removed}` for each of the project's roster sessions, then `project.removed`.
  - It deletes the project, its `sessions` rows (cascade) and its history access. Nothing in Claude Code's data changes.
  - Re-registering later starts fresh.
- **History** (`GET …/history`, `adapters/transcript`). Dirs are the root plus every distinct `sessions.cwd` under it (exact-dir semantics, verified above).
  1. Call `listSessions({dir, includeWorktrees: true})` for each dir.
  2. Merge by `sessionId` and drop entries with `lastModified` older than `historyDays`.
  3. Drop **every live session** (removed or not), so history holds only `asleep` and `ended` items.
  4. Join the hub index for `state`, `removed` and `origin`. Unknown sessions get `state=asleep` (AD-3 default) and `origin=null`.
  5. `lastActivityAt` = max(`lastModified`, `last_activity_at`).
  6. Sort descending and page with a keyset cursor (`base64url({t, id})`).

  The merged list is cached for 30 s per project, and an SDK failure gives 503 `history_unavailable`. History is read on request only, never polled.
  - **Known limit:** a session started in a *subfolder* that the hub never saw live (before install, or while the core was down) is missing from history. Listing all projects without `dir` would read every other project's session metadata, which this design avoids. See [Assumptions](#assumptions).

### Startup, reconcile and sleep detection (AD-28, AD-17)

```mermaid
sequenceDiagram
  participant L as launchd
  participant C as core main
  participant S as store
  participant H as hook ingress :47801
  participant P as poller / registry / probe
  participant A as API :47800
  L->>C: start (RunAtLoad, KeepAlive)
  C->>C: read lock file; refuse if live agent-hub-core holds it (exit 75)
  C->>S: open, migrate, load projects + sessions
  C->>H: bind 127.0.0.1:47801 (EADDRINUSE → exit 75); write lock {pid, epoch}; write hook.url
  Note over H: hooks accepted and applied from here
  C->>P: reconcile(start): poll, registry rescan, probe, rows P1–P9 and X1–X2, close stale waits
  C->>A: bind 127.0.0.1:47800 + admin.sock; serve snapshot
  C->>P: start schedulers (poll, registry watch, wake tick, sampler, retention)
```

- **Single instance.**
  - `$AGENT_HUB_HOME/core.lock` holds `{pid, epoch, startedAt}`. A lock whose PID is alive and whose `ps -o comm=` is `agent-hub-core` (`process.title`) means another copy runs: exit 75.
  - A stale lock is replaced. The exclusive bind of the hook port is the second guard.
  - On SIGTERM: stop listeners, flush metrics, write `last_clean_shutdown_at`, remove the lock, exit 0.
- **Reconcile** (`trigger` = `start` | `wake`). Never sends a message, launches or resumes anything (INV-6).
  1. Emit `reconcile begin`. Event frames are held from clients but still get `seq` numbers.
  2. Poll `agents --json` with a 2 s timeout (`reconcilePollTimeoutMs`) and one retry after 300 ms, so this step takes ≤4.3 s. On failure, `health.agentsPoll=failing`, states stay as stored, and X2 takes over absence detection.
  3. Rescan the Swttch registry.
  4. Run the process probe.
  5. Apply poll rows (P1–P9), then X1 to every stored live session. On a successful reconcile poll, X1 counts a stored live session that is missing and whose PID is dead as gone at once.
  6. Close or censor open waits.
  7. Record `core.reconcile`, then `reconcile end`: send `{op:"resync", reason:"reconcile"}` to connected clients.

  The budget is ≤5 s after the core is up (measured: poll 0.11 s, Node start ~0.3 s).
- **Wake detection.**
  - A `wakeTickMs` (1 s) timer compares `ΔDate.now()` with `Δperformance.now()`. On macOS the monotonic clock pauses during sleep.
  - A difference above `wakeJumpMs` (30 s) starts `reconcile(wake)`, so detection happens ≤1 s after the event loop resumes.
  - All ordering (hook grace, tombstones, debounce) uses monotonic time. Wall time is used for display and storage only.
- **Poll scheduling.** One poll in flight at a time. The next poll is due at `lastStart + (any registered session working|waiting ? pollBusyMs : pollIdleMs)`.
  - After `PermissionRequest`, `Notification` or `PreToolUse(AskUserQuestion)`, it is brought forward to `max(now + pollDebounceMs, lastEnd + pollMinGapMs)`.
  - A timeout counts as a failed poll: `health.agentsPoll=failing` after 2 in a row, `ok` after the next success.
- **Swttch degrade (AD-8).** `ENOENT` on the registry dir → `swttch: absent`. An unreadable entry or a failing `capabilities` call → `failing` for that backend. Discovery and states never depend on it (C6). Control tokens stay in adapter memory and are never logged.

### Pairing and authentication (AD-30)

```mermaid
sequenceDiagram
  participant U as user (Mac terminal)
  participant CLI as agent-hub pair
  participant C as core
  participant W as web client (browser)
  U->>CLI: agent-hub pair (stdin+stdout must be a TTY)
  CLI->>C: POST admin.sock /admin/v1/pairing-codes
  C-->>CLI: {code K7QM-2XRT, expiresAt +5 min, url}
  CLI-->>U: prints code, URL and terminal QR
  U->>W: opens http://localhost:47800/pair#code=…
  W->>W: generateKey(ECDSA P-256, extractable=false); export public JWK
  W->>C: POST /api/v1/pair {code, name, publicKey}
  C-->>W: {device}; emits device.paired
  W->>W: IndexedDB: {deviceId, keyPair, name}
  W->>C: POST /auth/challenge {deviceId}
  C-->>W: {nonce, expiresAt +60 s}
  W->>C: POST /auth/token {deviceId, nonce, sign("agent-hub/v1/auth\n"+deviceId+"\n"+nonce)}
  C-->>W: {token (12 h, memory only), expiresAt, device}
  W->>C: WS /api/v1/events {op:auth, token, resume}
```

- **Pairing code.** 8 Crockford base32 characters (~40 bits), shown as `K7QM-2XRT`. It is single use, lasts 5 minutes and is burned after 5 wrong tries. The CLI prints a terminal QR with `qrcode`; the sidebar's "Pair a device" dialog draws the same URL as an SVG QR.
- **Signature.** The core verifies with Node WebCrypto: `importKey("jwk", …, {name: "ECDSA", namedCurve: "P-256"})`, then `verify({name: "ECDSA", hash: "SHA-256"})` over the exact UTF-8 string.
- **Token.** 32 random bytes, stored only as a SHA-256 hash in a memory map. A core restart invalidates all tokens; clients silently redo challenge and token, so the user sees nothing. The client refreshes at 11 h or on 401 `token_expired`.
- **Revocation.** Deletes the device row and its tokens, closes its WebSockets with 4403 and emits `device.revoked`. A client getting `device_unknown` wipes its IndexedDB record and shows the pairing screen. Any device may revoke any device, including itself.
- **Residual risk.** Any process of the same macOS user (including an agent) can open the 0600 admin socket or drive `agent-hub pair` under a pseudo-TTY. AD-12's guarantee holds for credential-less loopback callers, for web pages (Host and Origin checks) and for other OS users. A deliberate same-user attack is out of scope: every pairing is visible as `device.paired` and in the device list (see [Assumptions](#assumptions)).

### Installer and uninstaller (AD-28)

`agent-hub install [--dry-run] [--yes]`, run by the user (UQ-3):

1. **Preflight.** Node ≥ 26; `claudeBin --version`; `packages/core/dist/main.js` exists; ports free or held by our core.
2. **Plan.** Print every change: settings events, files, plist, `launchctl` calls, the `~/.local/bin/agent-hub` symlink. Without `--yes`, ask y/N on a TTY. A non-TTY run without `--yes` prints the plan and exits 1.
3. **State dir.** Create `~/.agent-hub/` (0700) with `bin/`, `logs/`, `backup/`. Create `hook.token` (0600) if missing; `--rotate-token` replaces it. Create `config.json` if missing. Copy the shim to `bin/agent-hub-hook` (0755). Symlink `~/.local/bin/agent-hub` to `packages/cli/bin/agent-hub`.
4. **Settings.**
   - Read `~/.claude/settings.json` (absent is recorded as `absent`). Copy its bytes to `backup/claude-settings.<UTC>.json` (0600).
   - Remove every matcher group whose hooks all have a `command` starting with the absolute shim path; that is the `agent-hub` block (AD-5). Append one group per `events.json` entry. Leave every other key and hook untouched.
   - Write with 2-space JSON to a temp file in the same dir, fsync, then rename, keeping the file mode. If the file's mtime changed during the edit, retry up to 3 times.
   - Write `install-manifest.json` (0600): `{version, installedAt, preSha256, postSha256, backupPath, settingsWasAbsent, events, plistPath, label}`.
5. **LaunchAgent.** Write `~/Library/LaunchAgents/local.agent-hub.core.plist`:
   - `Label` `local.agent-hub.core`.
   - `ProgramArguments` `[<absolute node path>, <repo>/packages/core/dist/main.js]`.
   - `RunAtLoad` true; `KeepAlive` true; `ThrottleInterval` 10.
   - `EnvironmentVariables {PATH: "<dir of claudeBin>:/usr/bin:/bin:/usr/sbin:/sbin", AGENT_HUB_HOME}`.
   - `StandardOutPath` / `StandardErrorPath` `~/.agent-hub/logs/launchd.{out,err}.log`.

   Then run `launchctl bootout gui/<uid>/local.agent-hub.core` (errors ignored) and `launchctl bootstrap gui/<uid> <plist>`.
6. **Verify.** Wait ≤10 s for `GET /api/meta`, then print the next step: `agent-hub pair`.

Re-running `install` is the update path and is idempotent.

`agent-hub uninstall [--yes] [--keep-data]`:

1. `launchctl bootout`, then delete the plist.
2. Settings:
   - If `sha256(current) == postSha256`, write the backup bytes back, which is **byte-exact** (R8 met-when). If `settingsWasAbsent`, delete the file.
   - Otherwise remove only the `agent-hub` groups and report "restored semantically".
3. Remove the symlink.
4. Remove `~/.agent-hub/`. With `--keep-data`, keep `hub.db` and `backup/`.

Automated tests never touch the real files: every path comes from `--home`/`HOME` overrides on a temp dir. The live install is the user's step; the auto-mode classifier blocks agent edits to `~/.claude/settings.json`.

### Doctor (AD-35)

`agent-hub doctor [--json] [--fixture <dir>]` exits 0 when everything passes, 1 on drift, 2 if doctor itself fails.

- **Versions.** `claude --version` and the Swttch version (from `capabilities`, else "unknown" as a warning) against `packages/core/src/adapters/supported-versions.json` (`claude: ["2.1.333"]`, `swttch: ["0.39.1"]`). Another version is a warning; drift checks still run.
- **`agents --json`.** The current output, plus the last rows from the census, against the `AgentRow` zod schema. A missing required key fails; an unknown key or enum value warns.
- **Hook fields.** The census (union of top-level field names per event, from the ingress, persisted in `meta`) against `events.json` `requiredFields`. A missing required field is drift. Events not yet observed report "not observed".
- **Swttch.** `capabilities` responds, and its action list holds the actions E01–E03 expect (`interrupt, send_message, answer_tool, activity`). A missing action is a warning naming the epic that needs it.
- **SDK history.** `listSessions({dir: <first registered root>, limit: 1})` returns `sessionId, summary, lastModified`.
- **Install.** The hook block equals `events.json`; the plist is loaded; the node path in the plist exists; `/api/meta` is reachable; the shim is executable.
- **`--fixture`.** Runs the same checks against recorded files instead of live sources. This is how the "deliberately renamed field" test works (R9).

### Metrics (AD-33)

- **Freshness (R10, OKR-4).**
  - Each reducer change carries `sourceAt` and `source`:
    - `hook:<Event>`: the ingress receive time. This is a **lower bound**: hook dispatch, shim start and curl are excluded. The end-to-end check measures that gap once per release (harness stream-json event time against ingress receipt) and the weekly read shows it beside the histogram.
    - `poll`: the previous poll's start time, an upper bound on delay.
    - `registry`: the fs event time.
    - `command`: request receipt.
    - `reconcile`: the reconcile start.
  - When the resulting event frame is first written to an authenticated socket, `leftAt − sourceAt` goes into the hourly histogram for `(eventType, source)`. Events with no connected client are not sampled.
- **Waits (R11, OKR-2 baseline).** `session.wait` events. The weekly read gives the median and p90 over uncensored episodes, overall and per `waitingFor`.
- **Load (R12).**
  - Every 60 s, a `load_samples` row records:
    - `process.cpuUsage()` delta (`cpu_self_ms`);
    - poll child CPU (`cpu_poll_ms`, the user+sys that `/usr/bin/time -p` reports for each poll in the minute);
    - `rss` and `heapUsed`;
    - the live session count;
    - poll, hook-event and client counts.
  - The weekly read gives hourly `cpuSelfPct`, `cpuPollPct`, average and maximum RSS, and average live sessions.
  - The E01 gate (≤5% of one core, RSS ≤300 MB) is checked on the total: `cpuSelfPct` plus `cpuPollPct` (settled by the architect, see OQ-E01-1). Both parts are still reported separately.
- **Reconcile.** `core.reconcile` durations give the R4 evidence (≤5 s).

### Web client (E01 sidebar)

- **Routes.** History API with a 40-line internal router, no router dependency. `/` (`index.html`) is served for every non-`/api` path.

  | Route | View |
  |---|---|
  | `/pair` | Pairing: code from `#code=` or typed, device name (default "Mac sidebar"), Pair button; errors by code |
  | `/` | The sidebar: one group per project (colour bar, name, session count), sessions ordered `waiting`, `working`, `idle`, `asleep`, `ended`, then by `lastActivityAt` |
  | `/projects/:projectId/history` | History list: title, relative cwd, last activity (relative + absolute on hover), state, "removed" tag; "load more" by cursor |
  | `/settings` | Register a project (absolute path text field, optional name, palette picker); rename, recolour, remove a project; device list with "Pair a device" (code + QR) and revoke; core versions |
  | `/metrics` | Weekly read as plain tables |

- **Session row.** Coloured bar in the project colour (from `projectId`), title (else short `sessionId`), state chip, activity kind + tool + "since" (relative, ticking every 15 s on the client), origin glyph (plugin/cli/background). Remove action only when state ∈ {idle, asleep, ended}.
- **Banner.** Connection banner for `connecting`, `reconnecting (n)`, `resyncing`, and `stale` (no frame for 60 s). A health banner appears when `agentsPoll=failing` or no hook has arrived for 10 min while sessions are live.
- **State.** One store module (`useSyncExternalStore`) holds the snapshot plus applied events. Commands are sent with a fresh `cmd_<ULID>` and retried with the same id on network failure.
- **Key holding.** IndexedDB database `agent-hub`, store `device`, one record `{deviceId, keyPair, name, pairedAt}`. The private key is non-extractable. The bearer token lives in memory only. The canonical origin is `http://localhost:47800`; the core redirects `127.0.0.1` HTML requests there, because the two origins have separate IndexedDBs.
- **PWA.** `manifest.webmanifest` with `name` "agent-hub", `short_name` "Hub", `start_url` "/", `scope` "/", `display` "standalone", `theme_color`, `background_color`, and 192 px, 512 px and maskable 512 px PNG icons. A hand-written service worker caches the app shell only and never `/api`. Installing from Chromium at `localhost` is enough for E01.
- **Rendering.** Agent-supplied strings (`title`, tool names) are rendered as text only.

### Verification gates and end-to-end check

| Gate | What | Where |
|---|---|---|
| Unit | the transition table (every row H1–H15, P1–P9, X1–X2, R1, plus shuffled-order replays of hook sequences) and the activity table, membership, roster window, remove/un-remove, metrics bucketing, wake detection with an injected clock | `packages/core/src/**/*.test.ts` |
| Contract | API responses via `fastify.inject` validated by `@agent-hub/contract`; the web API layer parses with the same schemas; `contract:check` rejects non-additive change | `packages/core/test/api`, `packages/web/src/api` |
| Adapter fixtures | `agents --json` rows, hook payloads, registry entries, `listSessions` output for Claude Code 2.1.333 and Swttch 0.39.1, recorded **only from agent-hub's own sessions** by `e2e/src/record-fixtures.ts`: the dev ingress in record mode keeps field names and metadata values and replaces content fields with `"<redacted>"`; registry control tokens are replaced | `packages/core/fixtures/claude-2.1.333/`, `…/swttch-0.39.1/` |
| Shim | core down: exit 0, empty stdout and stderr, < 1.5 s; 401 → empty stdout; 204 → empty stdout | `packages/hook-shim/test` (Vitest spawning `sh`) |
| Installer | temp `HOME` with a settings file holding foreign hooks: install keeps them, a repeat install is idempotent, uninstall is byte-identical, absent file → absent again, foreign edit in between → semantic restore | `packages/cli/test` |
| Load | fake `claudeBin` (fixture script, 10 rows, burns a calibrated ~0.12 s CPU per call like the real CLI) + hook replay at 10 sessions × 1 event/2 s for 10 min. Asserts `cpuSelfPct` + `cpuPollPct` ≤5% (poll at 4 s busy, ~3% from polls) and RSS ≤300 MB, reporting both parts separately (OQ-E01-1 settled). | `e2e/src/load.ts` |
| End-to-end | script below | `e2e/src/run.ts` |

**Scripted end-to-end check** (`npm run e2e`, on this Mac, agent-hub data only, ≤ about 8 short model turns):

1. **Set up.** Build; start a dev core with `AGENT_HUB_HOME=$TMPDIR/agent-hub-e2e-<ts>`, `AGENT_HUB_PORT_OFFSET=200`, `AGENT_HUB_DEV=1`.
2. **Pair.** Get a code over the admin socket and pair a Node WebCrypto test client.
3. **Register projects.** Create `sandbox/e2e/proj-a`, `sandbox/e2e/proj-b` and `sandbox/e2e/outside`; register the first two.
4. **Start sessions.** The harness plays the plugin's role: one `claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio --permission-mode default --session-id <uuid> --settings <e2e hooks → dev shim home>` per folder, cwd set to that folder. Assert: proj-a and proj-b sessions appear ≤5 s; `outside` never appears in a snapshot or in `hub.db`.
5. **Walk the states.** Ask the proj-a agent to `touch` a file in its folder.
   - Assert `waiting`/`permission_prompt` ≤5 s.
   - The harness answers `allow` after 3 s; assert `working`, then `idle`.
6. **Park and resume.** Close stdin: assert `asleep` (`endReason` `other`). Resume with `--resume <id>` (new PID): assert one row, `idle`/`working`, same `sessionId`.
7. **Restart.** `kill -9` the core and restart it: statuses right ≤5 s after `/api/meta` answers. Call `debug/clock-jump {ms: 60000}`: client gets `resync`, statuses right ≤5 s. Assert no session got input from the hub: harness stream logs show only harness-sent user messages.
8. **Remove and history.** Remove the asleep proj-b session: gone from the snapshot. History shows it `removed` with title and last activity. Resume it: it returns.
9. **Swttch hidden or failing.** Restart the core with `swttch.registryDir` → an empty temp dir: `health.swttch=absent`, and discovery and states still pass steps 4–5. Repeat with a fixture registry entry for the harness PID whose `control.port` is closed: `health.swttch=failing`, and the same steps pass.
10. **Core down.** Stop the core and run one harness turn with `--include-hook-events`: no `hook_response` with `outcome: error` and no hook notification in the stream.
11. **Auth.** An unauthenticated `GET /snapshot` → 401. Revoke the test device: its WebSocket closes 4403. A second device reconnects with `resume` after a dropped socket and catches up (replay, no `resync`).
12. **Metrics.** The weekly read has freshness rows for `hook:*` and `poll`, one wait episode and load samples.
13. **Doctor.** `doctor --fixture` with a renamed `session_id` reports drift; `doctor` passes on installed versions.
14. **Clean up.** Assert `git status --porcelain` of agent-hub is unchanged (`sandbox/` is ignored).

**Manual acceptance** (the user, once): two PhpStorm chats in two registered projects appear ≤5 s with the right states; a real Mac sleep/wake; `agent-hub install` then `uninstall` on the real `~/.claude/settings.json` (diff empty); one week of use, then read `/metrics`; `git status` unchanged in the registered client projects.

## Invariants and decisions

New decisions start at AD-24. Each was checked against OKR-4 (≤5 s / ≤2 s), the load counter-metric, and INV-1, INV-3, INV-4, INV-5 and INV-6.

### AD-24 — Repo scaffold: workspaces run from source in dev, `tsc -b` for release
- **Binds:** E01, all later packages
- **Prevents:** stories inventing package names, module formats or build commands; dev and built runs diverging.
- **Rule:**
  - Packages and scripts as in [Repo scaffold](#repo-scaffold-ad-24).
  - Sources use `.ts` import extensions under `erasableSyntaxOnly`.
  - Dev and tests run sources (`--conditions=development`); the LaunchAgent runs `dist/`.
  - Lint and format are Biome only; tests are Vitest projects only.
- **Why:** verified here, TS 7 `-b` and Node 26 type stripping work across workspace symlinks, so there is no bundler or `tsx` for Node packages.

### AD-25 — One reducer, monotonic precedence
- **Binds:** E01, E03, E04
- **Prevents:** flicker between hook and poll; a parked session shown as ended; two modules deriving state.
- **Rule:**
  - All sources become `Signal`s into `domain/roster`'s synchronous reducer. The [transition table](#session-state-machine-ad-25) (rows H1–H15, P1–P9, X1–X2, R1) is the only definition of session state, and `activity` is derived from it.
  - A poll may move `state` away from a hook-set value only if it started ≥ `hookGraceMs` (1 s) after `lastStateHookMono`, the last hook that changed `state` or `waitingFor`. A poll that agrees with the state may always refine `waitingFor`.
  - Late async hooks are neutralised by the tombstone (10 s after `SessionEnd`), `closedToolIds` and `lastStoppedPromptId`.
  - A live session leaves `live` by `SessionEnd`, by two successful polls that miss it, or by one such poll plus a dead PID. Failed polls never count.
  - Ordering uses monotonic time.
- **Why:** `agents --json` lags hooks by about 1 s; the plugin's exiting process may still be listed right after `SessionEnd`; async hooks may arrive out of order. OKR-4: hooks ≪1 s; poll path ≤4.2 s busy.

### AD-26 — Roster window, removal flag, history by known directories
- **Binds:** E01, E02 (continue from history), E05
- **Prevents:** a roster filling with every parked chat; removed rows reappearing by accident; history missing subfolder sessions.
- **Rule:**
  - The roster is live sessions plus those active in the last 48 h (configurable), not removed.
  - Remove is allowed only when not working or waiting. It clears only by row R1, which means the session was resumed (R5).
  - History is `listSessions` per directory: the root plus every observed session `cwd` under it, with `includeWorktrees: true`.
  - History is merged with the hub index, holds no live session (states `asleep` and `ended` only), and is read on request only.
  - `projects.remove` emits `session.removed {project_removed}` per session before `project.removed`.
- **Why:** the plugin parks every idle chat, so "asleep" accumulates. `listSessions({dir})` matches the exact directory (verified: a subdir returns 0).

### AD-27 — Hook shim and ingress protocol
- **Binds:** E01, E02, E03, E04
- **Prevents:** a hook printing an error body as a decision; tokens in `argv`; content entering the core.
- **Rule:**
  - Shim, `events.json` and ingress as in [Hook shim protocol](#hook-shim-protocol-ad-27).
  - `POST /hook/v1/<Event>` with the header-file token, `x-agent-hub-pid`, and `curl --fail` with per-event `--max-time`; exit 0 always.
  - The ingress keeps only the `HookMeta` whitelist and answers 204.
  - In E01 `PermissionRequest` is synchronous (`timeout` 30 s) and gets 204 at once ("no decision"). E03 changes only its timeout and response.
  - Later epics extend the whitelist and `events.json` additively.

### AD-28 — Installer owns the block by shim path; launchd label `local.agent-hub.core`
- **Binds:** E01, E02 (adds MCP server and allow rule to the same installer)
- **Prevents:** overwriting foreign hooks; an uninstall that leaves residue; two installers.
- **Rule:**
  - The block is identified as every matcher group whose commands all start with the absolute shim path. No marker keys are added to settings.
  - Install backs up the settings bytes and writes `install-manifest.json`. Uninstall restores the bytes when the post-install hash still matches, else removes the groups.
  - The LaunchAgent is `~/Library/LaunchAgents/local.agent-hub.core.plist` (`RunAtLoad`, `KeepAlive`, `ThrottleInterval` 10), loaded with `launchctl bootstrap gui/<uid>`.
  - The single-instance guard is the lock file plus the exclusive bind of the hook port, with exit 75.

### AD-29 — Local admin socket for the CLI
- **Binds:** E01, later CLI commands
- **Prevents:** the CLI needing a paired device key to bootstrap; admin actions on a TCP port that a tunnel could expose.
- **Rule:**
  - `~/.agent-hub/admin.sock` (0600), HTTP over a Unix socket, routes as in [Local admin socket](#local-admin-socket-ad-29).
  - It is never bound to TCP and never proxied. Debug routes exist only with `AGENT_HUB_DEV=1`.
  - `agent-hub pair` requires a TTY.
- **Why:** AD-12 needs a first-device path from the Mac terminal; AD-6's two TCP listeners stay unchanged.

### AD-30 — Auth details: signed challenge, memory-only tokens, Host and Origin checks
- **Binds:** all interfaces (E06 phone pairs the same way)
- **Prevents:** replayed signatures; tokens surviving revocation or a restart; DNS-rebinding pages reaching the API.
- **Rule:**
  - Pairing codes are 8 base32 characters, single use, 5 minutes, at most 5 tries.
  - The challenge string is `agent-hub/v1/auth\n{deviceId}\n{nonce}` (nonce 32 bytes, 60 s, single use), signed with ECDSA P-256/SHA-256 in P1363 form.
  - Tokens are 32 random bytes, valid 12 h, kept as hashes in memory only.
  - The WebSocket authenticates with its first frame within 5 s.
  - Host allow-list on HTTP, Origin check on WebSocket, no CORS.
  - Revoke deletes the key, drops its tokens and closes with 4403.

### AD-31 — Event stream semantics
- **Binds:** all interfaces and epics adding events
- **Prevents:** clients diverging on resume, ordering or partial updates.
- **Rule:**
  - Event frames follow the spine envelope; control frames carry `op` (`ready`, `resync`, `ping`, `pong`) and are not sequenced.
  - Entity events carry the full object (`session.updated {session}`), never patches.
  - Ring buffer: 2,000 events or 15 minutes.
  - Clients follow the snapshot-then-resume order.
  - During a reconcile, frames are held and end in `resync`.
  - Slow consumers are closed with 4429.

### AD-32 — Store: STRICT tables, `user_version` migrations, write-through
- **Binds:** all epics (append migrations only)
- **Prevents:** schema drift between epics; a failed migration corrupting `hub.db`.
- **Rule:**
  - `node:sqlite` `Database` (not the deprecated `DatabaseSync`), WAL, foreign keys on.
  - Forward-only numbered SQL files; each runs in `BEGIN IMMEDIATE` with `PRAGMA user_version`.
  - Back up before migrating; refuse to start on a newer DB (exit 78).
  - Tables and retention as in [Data schema and migrations](#data-schema-and-migrations).
  - The fallback to `better-sqlite3` (spine Stack) is needed only if the API shifts; the repository layer isolates it.

### AD-33 — Metrics schema for OKR measurement
- **Binds:** E01; E02–E04 add `metric_events` names
- **Prevents:** OKR numbers computed outside `domain/metrics` (AD-22); unbounded per-event rows.
- **Rule:**
  - Episode metrics go in `metric_events` (`session.wait`, `core.reconcile` in E01). `session.wait` covers every `waiting` episode; the `idle` state is not a wait.
  - Freshness goes in hourly histograms per `(eventType, source)`, measured from `sourceAt` to the first socket write.
  - Load goes in per-minute `load_samples`, with core self CPU and poll child CPU (via `/usr/bin/time -p`) kept apart.
  - Everything is read only through `GET /api/v1/metrics/weekly`.

### AD-34 — Project registration rules
- **Binds:** E01, E02 (launch targets), E05 (colours)
- **Prevents:** a session belonging to two projects; colours chosen per interface.
- **Rule:**
  - The root is stored as realpath and must be an existing directory, not `/` or `$HOME` itself, and must not lie inside or above another root.
  - Colour: the first palette index not in use; if all are used, the least-used index with the lowest number. Any `#RRGGBB` is accepted on update.
  - A session's project is fixed by its first observed `cwd`.
  - Projects are registered and removed only through API commands in E01; the CLI offers no project command.

### AD-35 — Doctor drift baseline
- **Binds:** E01; each epic adds its checks
- **Prevents:** a Claude Code or Swttch update silently breaking discovery.
- **Rule:**
  - `supported-versions.json`, the `AgentRow` schema, `events.json` `requiredFields` and the persisted hook field census are the baseline.
  - `doctor` compares live and recorded signals against it and exits 1 on drift.
  - `--fixture` makes it testable.

### AD-36 — End-to-end fixtures come from a stream-json harness in `sandbox/`
- **Binds:** E01; E02–E04 reuse the harness
- **Prevents:** tests touching client projects or the real hook block; flaky dependence on PhpStorm.
- **Rule:**
  - The end-to-end check and fixture recording run `claude -p` stream-json sessions that the harness hosts (the plugin's role), with cwd under `<repo>/sandbox/e2e/`.
  - Hooks come from a `--settings` file pointing at a dev state dir.
  - A dev core runs on offset ports.
  - PhpStorm and real sleep checks are manual acceptance.

## Stack

The spine's pinned versions apply unchanged (Node 26.13.0, TypeScript 7.0.2, Fastify 5.12.8, @fastify/websocket 11.3.8, @fastify/static 11.0.0, zod 4.6.7, Agent SDK 0.3.333, React 19.3.1, Vite 8.4.0, Vitest 5.1.2, ulid 3.0.2). E01 adds these, checked against the npm registry on 2026-12-01:

| Name | Version | Use |
|---|---|---|
| @biomejs/biome | 2.6.9 | lint + format (dev) |
| qrcode | 1.5.4 | pairing QR: terminal in CLI, SVG in web |
| @types/qrcode | 1.5.6 | dev |
| @types/node | 26.6.11 | dev |
| @vitejs/plugin-react | 6.3.0 | web build (dev) |
| @types/react / @types/react-dom | 19.3.3 / 19.3.0 | dev |
| curl (system) | 8.7.1 | shim; `-H @file` verified |

No router, state or PWA plugin libraries are added; ESLint is not used.

## Spine impact and deferred

Spine updates to register. A headless run does not edit the parent, so the architect or PO applies these:

1. **Contract index.** Add a row: "API v1 E01 baseline (OpenAPI sketch) — E01 — `tickets/epic-session-roster/arch-epic-session-roster/contract.yaml` until `packages/contract/schema/v1.json` exists." Set the E01 rows to "designed".
2. **Explicitly deferred decisions, "Whether SDK session reading spawns the CLI".** This is now answered for `listSessions` and `getSessionInfo`: no CLI spawn, 6–38 ms and ~1 ms. They spawn `git worktree list` when `includeWorktrees` is true. `getSessionMessages` stays open for E02.
3. **AD-4, history row.** Add a note: `listSessions({dir})` matches the exact start directory. E01 lists per known directory under the root (AD-26).
4. **AD-6.** Add a note: the CLI admin channel is a Unix socket (AD-29), not a third TCP listener.
5. **Operational envelope, Load: conflict.** Polling at 2 s costs ~0.12 s CPU per call, about 6% of one core from children alone while any session is busy. The spine's own estimate is 0.065. Resolved: the spine's AD-4 now polls at 4 s busy / 15 s idle, and the gate counts the poll children ([Open questions](#open-questions), OQ-E01-1).
6. **Directory scaffold.** Adds the `e2e/` workspace, `packages/core/fixtures/`, the git-ignored `sandbox/`, and `packages/contract/schema/v1.json`.
7. **Core entities.** The ERD adds the operational tables `commands`, `freshness_hourly`, `load_samples` and `meta`.
8. **Epic ticket.** Answers to its notes: no Subagent type in E01; no CLI project commands; `PermissionRequest` is synchronous with an immediate "no decision"; the process probe is delivered. Two refinements to record on the ticket:
   - The roster window (AD-26) refines R4's "every session": sessions inactive for over 48 h are restored into history, not the sidebar.
   - The OKR-2 baseline counts `waiting` episodes (including `input_needed`) but not the `idle` state after a finished turn.
9. **Small spine deviations made here.**
   - The history read "on start" (AD-4 table) is skipped, because nothing consumes it before a client asks.
   - The boot epoch uses a new id prefix `ep_`, not in the spine's prefix list (additive).

### Suggested story slicing (vertical, for the PO)

| # | Slice | Delivers | After |
|---|---|---|---|
| S1 | Scaffold and core boot | AD-24 repo, `contract` skeleton, config, lock, store + `0001-init`, `GET /api/meta`, static web shell | — |
| S2 | Pairing and auth | admin socket, `agent-hub pair`, `/pair`, challenge/token, WebSocket auth + `ready`, Host/Origin checks, devices list/revoke/pairing code, web pairing + settings devices | S1 |
| S3 | Projects and live stream | `projects.*` commands, palette, snapshot, event bus + ring buffer + resume/resync, sidebar project groups | S2 |
| S4 | Poll-driven roster | agents-poller, membership, rows P1–P9, X1–X2 and R1, discovery, sidebar session rows | S3 |
| S5 | Hooks fast path | shim, `events.json`, ingress + whitelist + census, rows H1–H15, activity table, debounced poll, `PermissionRequest` no-decision | S4 |
| S6 | Install and uninstall | installer/uninstaller, manifest, plist, `~/.local/bin` link; dev home and ports | S5 |
| S7 | Recovery | reconcile on start and wake, tombstones, `SessionEnd` reasons, parked-session single row, `debug/clock-jump` | S5 |
| S8 | Plugin enhancer | Swttch adapter (registry, holder/origin, `capabilities`, degrade), process probe | S4 |
| S9 | Remove and history | `sessions.remove`, roster window sweep, transcript adapter (history), history view | S4 |
| S10 | Metrics | freshness histograms, waits, load sampler with poll CPU, weekly read, `/metrics` view, load test | S5 |
| S11 | Doctor and end-to-end gate | doctor + fixtures recorder, `e2e/src/run.ts`, manual acceptance checklist | S6–S10 |

S6–S10 can run in parallel after S5 (S8 and S9 after S4).

### Deferred to `bmad-build`

- File-level layout inside each module.
- Component breakdown in `packages/web`.
- Exact Biome rules.
- Icon artwork.
- Log message texts.
- The Swttch `capabilities` request body, recorded from the plugin's source/fixture when S8 is built.
- The terminal QR rendering options.

## Open questions

- **OQ-E01-1 — CPU accounting** — settled 2026-12-01 by the architect: the ≤5% counter-metric includes the `claude agents --json` children, and spine AD-4 was amended to a 4 s busy / 15 s idle cadence (~3% of one core from polls), keeping OKR-4 Passable through the poll path and Good through hooks.
- **OQ-E01-2 — `SessionEnd.reason` for plugin parking** (S7 fixture recording). Expected `other`, as seen for a background session; not yet recorded for Swttch. The design treats every reason outside the ended set as asleep, so a different value changes nothing unless it is `prompt_input_exit`.
- **OQ-E01-3 — `waitingFor` value while `AskUserQuestion` is open** (S5 fixture recording). The hub maps it to `question` from the hook; the poll's own value is recorded and kept as the open enum.
- **OQ-E01-4 — Can the harness produce `clear` / `prompt_input_exit` ends in stream-json mode?** (S11). If not, the ended path is covered by fixture-driven reducer tests only.
- **OQ-E01-5 — Swttch version source for doctor** (S8). It comes from `capabilities` if present, else it reports "unknown" as a warning.
- **OQ-E01-6 — Hook events not yet seen on this Mac** (S5 fixture recording). These were never observed in the spikes:
  - `PostToolUseFailure`, `PermissionDenied`, `StopFailure`, `Notification(idle_prompt)`;
  - `PostToolUse` from a Swttch plugin session (the hook probe's `probe.py` logged no `PostToolUse` there).

  Rows H9, H12 and H14 depend on them. If one does not fire, P6 corrects the state within one poll (≤4 s busy), so OKR-4 Passable still holds. S5 records fixtures for each, and doctor's census flags any that never appear.

## Assumptions

- [ASSUMPTION: a 48-hour roster window fits daily use; sessions idle longer live in history (AD-26)]
- [ASSUMPTION: removing a session is allowed only when it is idle, asleep or ended (AD-26)]
- [ASSUMPTION: a same-user process deliberately pairing itself is out of AD-12's threat model; pairings are visible and revocable (AD-30)]
- [ASSUMPTION: the LaunchAgent runs the built core from this checkout; a broken build shows up on the next restart, throttled by launchd (AD-28)]
- [ASSUMPTION: LaunchAgent label local.agent-hub.core; no reverse-DNS domain is owned (AD-28)]
- [ASSUMPTION: `title` (custom title or SDK summary, ≤200 chars) is the metadata AD-18 permits, although a summary can echo the first prompt]
- [ASSUMPTION: a session's project is fixed by its first observed cwd (AD-34)]
- [ASSUMPTION: registering `/` or `$HOME` itself is refused (AD-34)]
- [ASSUMPTION: history may miss subfolder sessions the hub never saw live; listing all projects to find them is not worth reading other projects' metadata (AD-26)]
- [ASSUMPTION: the `idle` state after a finished turn is not an OKR-2 wait (AD-33)]
- [ASSUMPTION: the e2e run's model turns (≤ about 8, Max subscription) are an acceptable cost per release]
