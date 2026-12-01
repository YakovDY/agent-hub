---
title: 'Only paired devices reach the core'
type: feature
ticket: '2'
created: '2026-12-01'
status: built
baseline_revision: 'c4c33fcdf8415745675ef7693ae899d9b216ecb6'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/tickets/story-only-paired-devices-reach-the-core.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The core built in story 1 answers anyone on loopback. R7 needs the Mac sidebar to be a paired device: first pairing from the Mac terminal with a one-time code, signed-challenge sign-in, a refused caller without a paired key (loopback included), immediate revocation, idempotent commands, an admin socket for the CLI, and an authenticated event socket.

**Approach:** Add to the core an in-memory auth state (pairing codes, nonces, token hashes, rate buckets), device and command repositories on the existing `devices`/`commands` tables, a Host/Origin guard, the pair/auth/devices/command routes, an event bus with `epoch`/`seq`, the `/api/v1/events` WebSocket with auth and liveness, and a Unix-socket admin app; add `agent-hub pair` and `agent-hub status` to the CLI; add `/pair` and `/settings` (devices) plus a signed-in session and socket to the web client. All shapes live in `@agent-hub/contract`.

## Boundaries & Constraints

**Always:**
- The story file's 13 requirements are the acceptance bar; arch-epic sections API v1 endpoints (results, limits, host check), Error codes, Event stream, Local admin socket, Pairing and authentication (AD-29, AD-30, AD-31), Web client (key holding, routes) and contract.yaml shapes are binding.
- Pairing codes, nonces and tokens live in core memory only: never in `hub.db`, logs, errors' `details` or stderr. Devices are stored as public JWK + RFC 7638 thumbprint. Log fields stay ids/codes/numbers.
- Every request on the API port passes the Host check, including `/api/meta` and the static shell; only `/api/meta`, the shell, `pair` and `auth/*` skip the token. No loopback exemption.
- Admin socket: `$AGENT_HUB_HOME/admin.sock`, mode 0600, HTTP over Unix socket only, never TCP; removed on clean shutdown; a stale file is unlinked only after the lock check passed.
- Tests use temp `AGENT_HUB_HOME` (short path: macOS Unix socket paths max 103 bytes) and non-zero port offsets or port 0; never `~/.agent-hub`, ports 47800/47801 or `~/.claude/`.
- New contract schemas are additive; `schema/v1.json` is regenerated and committed.
- Pinned versions: `@fastify/websocket` 11.3.8, `qrcode` 1.5.4, `@types/qrcode` 1.5.6, `ulid` 3.0.2 (web). No other new libraries.

**Never:**
- Snapshot, ring buffer, replay, `projects.*`, `sessions.remove`, sidebar roster (story 1.3); hook ingress (1.5); installer, `~/.local/bin` symlink, LaunchAgent (1.6); `debug/clock-jump` (1.7); census route and doctor (1.11 / 1.8); `health.updated` and the `Health` type (later stories).
- Change `0001-init.sql` (no new migration is needed); touch `~/.claude/settings.json`, `.idea/claudeCodeEditorTabs.xml` or any other `~/Projects/` folder.
- CORS headers; a token in a URL, query string or log; persisting `createPairingCode` results.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| No / forged token | `GET /api/v1/devices` or a command, no `Authorization` or unknown bearer | 401 `unauthenticated` (checked before body parsing) | expired known token → 401 `token_expired` |
| Pair | valid code (dash optional, any case), name 1–64, EC P-256 JWK | 200 `{device}`, code burned, `device.paired {device}` broadcast (`current:false`) | bad body 400 `bad_request`; key not EC P-256 / not on curve / already paired 400 `key_invalid` (checked before the code, code not consumed) |
| Bad code | used / expired / unknown code | 401 `pairing_code_invalid` / `pairing_code_expired` / `pairing_code_invalid` | 5th wrong try since the last code was created burns every outstanding code; then that code → 429 `pairing_locked` |
| Rate | 11th `pair` or 31st `auth/*` in a minute | 429 `rate_limited` | token buckets, injectable clock |
| Challenge | `{deviceId}` | `{nonce (32 B base64url), expiresAt +60 s}` | unknown device 401 `device_unknown`; malformed id 400 |
| Token | signature over `agent-hub/v1/auth\n{deviceId}\n{nonce}` (P1363, base64url) | `{token, expiresAt +12 h, device(current:true)}`; `lastSeenAt` set | nonce reused/expired/other device → `nonce_invalid` (nonce consumed on any attempt); bad or non-64-byte signature → `signature_invalid`; unknown device → `device_unknown` |
| Revoke | `devices.revoke {commandId, deviceId}` | 200 accepted `{}`; row and tokens gone; its sockets close 4403; `device.revoked {deviceId}` | unknown → 404 rejected `device_not_found` |
| Idempotency | same `commandId` + same body within 24 h | stored status + body | other body (or other command name) → 409 rejected `command_id_reused`; body failing schema → 400 envelope, not stored |
| Pairing code command | `devices.createPairingCode` repeated with same id within 5 min | same `{code, expiresAt, url}` from memory, nothing in `hub.db` | after 5 min → new code |
| Host | `Host` not `localhost:<apiPort>`, `127.0.0.1:<apiPort>` or `allowedHosts` | 421 `host_not_allowed` | case-insensitive compare |
| Redirect | GET/HEAD non-`/api`, `Accept` has `text/html`, Host `127.0.0.1:<apiPort>` | 302 to `http://localhost:<apiPort><path+query>` | — |
| WS upgrade | `Origin` present and its host not in the allowed set | refused with 421 `host_not_allowed`, no upgrade | missing `Origin` (non-browser client) allowed; still needs the token |
| WS auth | first frame | valid → `{op:"ready", epoch, seq, replayed:0}` | no frame in 5 s → 4408; bad JSON / not `auth` / bad or expired token → 4401 |
| WS resume | `auth` with `resume` | `ready`, then `resync` reason `epoch_changed` (other epoch) or `gap` (same epoch, seq ≠ current); nothing when equal | — |
| WS liveness | authenticated socket | `{op:"ping"}` every 25 s; core answers client `ping` with `pong`; no client frame 60 s → 4408; token end → 4401; `bufferedAmount` > 1 MiB after a send → 4429 | timings injectable for tests |
| `agent-hub pair` | TTY on stdin+stdout, core up | prints `XXXX-XXXX`, `http://localhost:<apiPort>/pair#code=XXXX-XXXX`, terminal QR | no TTY → exit 2, no code; core down → exit 1 |
| `agent-hub status` | core up | version, epoch, pid, ports, counts, health | core down (no/stale socket) → exit 1 |

</intent-contract>

## Code Map

Baseline: story 1 scaffold (commits `2183e47`, `c4c33fc`). Node 26.13.0; npm registry reachable.

- `packages/core/src/main.ts` -- `boot()` named steps; add auth/bus creation after the store, admin socket after the API listen (arch sequence: "bind 47800 + admin.sock"), close/unlink both in `shutdown()`. Keep exit codes and lock order.
- `packages/core/src/api/server.ts` -- `buildApi(ctx)`; keep body cap, static serving and not-found handler. `ApiContext` grows (see Design Notes). Note `inject` defaults `Host: localhost:80`: existing `test/api/meta.test.ts` must send an allowed Host.
- `packages/core/src/api/errors.ts` -- `ApiError`, `envelope`, `installErrorHandling`; reuse for every new route and the admin app.
- `packages/core/src/hook-guard.ts` -- `boundPort(app)` reusable for the API port.
- `packages/core/src/settings.ts` -- `HomePaths`: add `adminSock`. `expandHome`/`readSettings` env rules are mirrored by the CLI.
- `packages/core/src/store/db.ts` -- `Db`; no transaction helper: use `BEGIN IMMEDIATE … COMMIT`/`ROLLBACK`.
- `packages/core/migrations/0001-init.sql` -- `devices(id, name, public_key_jwk, key_thumbprint UNIQUE, created_at, last_seen_at)` and `commands(command_id, name, body_hash, http_status, response_json, device_id, created_at)` already exist; retention already deletes `commands` > 24 h.
- `packages/contract/src/v1/{index.ts,errors.ts,meta.ts}` -- `v1Schemas` map drives `schema/v1.json`; `ErrorCodes` constant to extend.
- `packages/cli/src/main.ts` -- placeholder to replace; `packages/cli/package.json`/`tsconfig.json` need deps and a contract reference.
- `packages/web/src/{App.tsx,main.tsx,api/meta.ts}`, `vite.config.ts` -- shell to extend; dev proxy must also proxy WS.
- `packages/core/test/boot.test.ts` -- `startCore(home, offset)` spawn pattern to reuse for real-process tests.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/{errors.ts,common.ts,devices.ts,commands.ts,events.ts,admin.ts,index.ts}`, `schema/v1.json` -- zod `Time` (ISO UTC with ms), `DeviceId`, `CommandId`, `PublicKeyJwk`, `Device`, `PairingCode`, pair/challenge/token request+response, `DevicesList`, `CommandBase`, `CommandAccepted(result)`, `CommandRejected`, `DevicesRevoke`, `EventEnvelope`, `DevicePairedData`, `DeviceRevokedData`, `ClientFrame`, `ControlFrame`, close-code constants, all E01 error codes in `ErrorCodes`; admin `AdminStatus`/`AdminPairingCode` exported but outside `v1Schemas`; regenerate schema -- C7, req 13.
- [x] `packages/core/package.json`, root `package-lock.json` -- add `@fastify/websocket`.
- [x] `packages/core/src/api/auth/{codes.ts,tokens.ts,keys.ts,rate-limit.ts}` -- pairing-code registry; nonce and token-hash maps with revoke-by-device; JWK validation (WebCrypto import), RFC 7638 thumbprint, P1363 verify, base64url; token buckets. All take an injected `now`.
- [x] `packages/core/src/store/{devices.ts,commands.ts}` -- device CRUD and `lastSeenAt`; command lookup (≤24 h) and insert.
- [x] `packages/core/src/events/bus.ts` -- `epoch`, `seq` (+1 per event), `publish(type, data)` → envelope to subscribers.
- [x] `packages/core/src/api/{host-guard.ts,auth-routes.ts,commands.ts,devices-routes.ts,events-socket.ts,admin.ts,server.ts}` -- Host check + 127.0.0.1 redirect (`onRequest`, first), token hook for token routes, pair/challenge/token, `GET /api/v1/devices`, generic command runner with idempotency, `devices.createPairingCode`/`devices.revoke`, WebSocket route (Origin check, auth frame, ready/resync, ping/pong, 4401/4403/4408/4429, socket registry by device), admin Fastify app (`POST /admin/v1/pairing-codes`, `GET /admin/v1/status`).
- [x] `packages/core/src/main.ts`, `settings.ts` -- wire auth state, bus, admin socket (unlink stale, listen, chmod 0600), shutdown closes sockets and unlinks `admin.sock`.
- [x] `packages/cli/{package.json,tsconfig.json,bin/agent-hub,src/main.ts,src/admin-client.ts,src/commands/pair.ts,src/commands/status.ts}` -- `qrcode` dep, contract reference, `bin` launcher (POSIX sh → `dist/main.js`), HTTP over `admin.sock` with `node:http` `socketPath`, home from `AGENT_HUB_HOME`; responses parsed with contract admin schemas; exit 0/1/2.
- [x] `packages/web/{package.json,vite.config.ts,src/router.ts,src/App.tsx,src/api/client.ts,src/api/devices.ts,src/auth/device-store.ts,src/auth/session.ts,src/api/events.ts,src/pages/PairPage.tsx,src/pages/SettingsPage.tsx,src/pages/HomePage.tsx,src/styles.css}` -- `qrcode`/`ulid` deps; vite proxy `/api` with `ws: true`, `changeOrigin: true` and Origin rewritten to the core; history router; IndexedDB `agent-hub`/`device` record; sign-in (challenge, token in memory, refresh at 11 h or on `token_expired`/`unauthenticated` once); event socket client (auth frame, pong, 4401 → re-sign-in + reconnect with backoff, 4403/`device_unknown` → wipe record, go `/pair`); `/pair` (code from `#code=` or typed, name default "Mac sidebar", errors by code); `/settings` devices list (current marked), "Pair a device" (code, URL, SVG QR via `qrcode` as `<img>` data URL), revoke per device, list refreshed on `device.*` events; every response parsed with the contract.
- [x] tests: `packages/core/src/api/auth/*.test.ts` (codes incl. lock/expiry/normalising, tokens, keys incl. thumbprint vector and P1363, rate limit with clock); `packages/core/test/api/{auth.test.ts,devices.test.ts,host.test.ts,events.test.ts,admin.test.ts}` via `inject` (+ listened server for WS) covering every route and every error code of each closed list, response bodies validated with the contract; `test/support/device-client.ts` (Node WebCrypto client); `packages/core/test/auth-e2e.test.ts` (spawned core: pair over admin socket, sign in, list, revoke; no-header / forged / revoked-token curl-equivalents refused; restart invalidates the token; `hub.db` (+`-wal`) bytes, all table rows and `logs/` contain no code, nonce or token; `admin.sock` mode 0600); `packages/cli/test/{pair.test.ts,status.test.ts}` (pseudo-TTY via `script -q /dev/null`, no-TTY exit 2 with no code, status up/down); `packages/core/test/api/meta.test.ts` updated for Host; `packages/web/src/api/*.test.ts` (contract parsing with stubbed `fetch`).

**Acceptance Criteria:**
- Given a running dev core on offset ports, when `curl` from the Mac shell calls `/api/v1/devices` with no header, a forged bearer, and a revoked device's token, then each answer is 401 `unauthenticated`.
- Given a code printed by `agent-hub pair` under a pseudo-TTY, when the Node WebCrypto test client pairs with it, signs in and opens `/api/v1/events`, then it gets `ready`, `GET /api/v1/devices` marks it current, and after another device revokes it its socket closes 4403 and its next challenge gets `device_unknown`.
- Given a TTY, when the user runs `agent-hub pair` and opens the printed URL in Chromium (manual, recorded in Verification), then pressing Pair stores the IndexedDB record, the page signs in, the event socket answers `ready`, and `/settings` lists the device marked as current; revoking it there returns the page to the pairing screen.
- Given the repo, when `npm run build`, `typecheck`, `lint`, `test`, `contract:check` run, then all pass and `contract:check` reports only additive changes.

## Implementation Notes

- Extra files beyond the Code Map: `core/src/api/auth/state.ts` (the one `AuthState`: codes, nonces, tokens, buckets, `SocketRegistry`, pairing-command memory, `afterDeviceDeleted`/`revokeDevice`), `core/src/api/request-auth.ts` (`requireToken`, `rateLimited`, `parseBody`), `core/test/support/{api.ts,core-process.ts}`, `cli/src/io.ts`, `cli/test/support.ts`, `web/src/app-state.ts`, `web/src/auth/session.test.ts`, `web/src/api/events.test.ts`.
- Token routes use route-level `onRequest` hooks (before body parsing), so unknown `/api` paths still answer 404 `not_found` without a token (story 1 behaviour kept).
- `@fastify/websocket` is registered before the Host guard: its own `onRequest` only marks upgrade requests, and without it a refused upgrade's raw socket was never destroyed (server close hung). The guard is still the first check.
- `pair` refuses a JWK carrying a private member (`d`) as `key_invalid`; only `{kty, crv, x, y}` is stored. Codes normalise Crockford look-alikes (I/L→1, O→0) besides dash and case.
- Admin socket: a stale path is unlinked only when it is a socket (a regular file there makes boot fail with `admin_bind_failed` instead of deleting it). Review fix: every cleanup path (failed bind, shutdown, uncaught exception) uses `removeSocketFile`, which removes only a socket and never throws.
- Review fix: the web session has a `failed` state (device name, error code) for sign-in failures other than `device_unknown` and network errors, and for an unreadable IndexedDB (`store_unavailable`); `App.tsx` shows it with Retry. `start()` never rejects.
- `@types/ws` is not added (no new libraries): the event socket uses a local `WsLike` interface.
- The web `/pair` route redirects home when the browser is already paired.

## Plan Change Log

## Review Triage Log

### 2026-12-01 — Review pass
- verdicts: 2 findings — high 0, medium 1, low 1, false 0, maybe-false 0
- findings:
  - `[low]` `[patch]` A failed admin bind ran `rmSync(admin.sock, {force: true})`, deleting a non-socket file `listenAdmin` meant to keep, and a directory there threw inside the catch, skipping listener/db/lock cleanup — confirmed in `main.ts` `admin_bind_failed` catch; fixed: `removeSocketFile` (socket only, never throws) on every cleanup path; boot test added (regular file kept, exit 1, lock removed, ports free).
  - `[medium]` `[patch]` Web sign-in failures other than `device_unknown`/network (e.g. `rate_limited` from the shared 30/min bucket, `nonce_invalid`, 500) left the page on "Signing in…" with no Retry, and a rejected IndexedDB load left it on "Loading…" with an unhandled rejection — confirmed in `session.ts` `doSignIn`/`start` and `App.tsx`; fixed: new `failed` state with Retry, `start()` never rejects; two session tests added.

## Design Notes

- `ApiContext` (server.ts): `{meta, log, webDist?, db, bus, auth, apiPort: () => number, allowedHosts: string[], now?, wsTimings?}` where `auth` is one object built in `main.ts` (`createAuthState({db, bus, log, now, tokenTtlMs?})`) that owns codes, nonces, tokens, rate buckets, the socket registry and `revokeDevice()`. The admin app takes the same `auth`, `db`, `bus` and port getters. One object keeps revoke atomic across store, memory and sockets.
- Allowed host set = `localhost:<apiPort>`, `127.0.0.1:<apiPort>`, plus `config.allowedHosts`, compared lower-case. Origin rule: `new URL(origin).host` in that set (so the Vite proxy rewrite and a future tunnel name work; a rebinding page's origin never does).
- Wrong-try lock: one failure counter over all outstanding codes, reset when a code is created; the 5th wrong try marks every outstanding unexpired code locked. Expired and locked codes are remembered (≈1 h) so the answer can name them, then pruned.
- Command body hash = SHA-256 of `name` + canonical JSON (sorted keys) of the parsed body. Validation failures (`bad_request`) are not stored; accepted and command-level rejected answers are, inside the same `BEGIN IMMEDIATE` as the device delete. `createPairingCode` keeps `commandId → {hash, code}` in memory for the code's life; the generic lookup consults that map too, so reusing such an id for `revoke` gives 409.
- Token = 32 random bytes base64url; the map key is its SHA-256. `expiresAt` is fixed at issue; a sweep drops entries 12 h after expiry so `token_expired` can still be told from `unauthenticated` meanwhile.
- WebSocket: `@fastify/websocket` with `maxPayload` 64 KiB. The route's `preValidation` does the Origin check, so a refused upgrade gets an HTTP error and no socket. 4429 check is a small function over `socket.bufferedAmount` after each send, unit-tested with a fake socket.
- CLI exit codes: 0 ok, 1 core not reachable or error, 2 usage/no TTY.
- `AdminStatus` = `{coreVersion, apiVersion, epoch, pid, startedAt, ports {api, hook}, counts {devices, projects, sessions, sockets}, health {store: ok|failing}}`; `health` is an open object later stories extend with the `Health` fields. `POST /admin/v1/pairing-codes` returns `PairingCode`.
- Web QR: `QRCode.toString(url, {type: "svg"})` → `<img src="data:image/svg+xml;utf8,…">`; agent strings stay text-only.

## Verification

Results (2026-12-01): `npm install` + `npm ci` clean; build, typecheck, lint, test (24 files, 151 tests) and `contract:check` ("schema unchanged", additive vs HEAD) all exit 0. Manual curl probe on offset 300: no header / forged / revoked-device token on `/api/v1/devices` and both commands → 401 `unauthenticated`; `Host: evil.test` → 421; `admin.sock` 600; only `127.0.0.1` TCP listeners; no token in `hub.db`, `-wal` or logs. Browser: headless Chrome (temp profile, CDP) opened the URL printed by the built `bin/agent-hub pair` under a pseudo-TTY, pressed Pair → IndexedDB record with non-extractable key, socket live, `/settings` lists it as "this device", "Pair a device" shows code, URL and SVG QR; after a core restart a reload signed in again without the pairing screen; revoking itself, and separately being revoked by a Node device, both returned the page to `/pair`. Vite dev proxy: WS upgrade with Origin `http://127.0.0.1:5173` → 101 via the proxy (421 direct).

**Commands:**
- `npm install` then `npm ci` -- expected: lockfile updated with the pinned additions and installs cleanly.
- `npm run build && npm run typecheck && npm run lint && npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean after `contract:check`.

**Manual checks (if no CLI):**
- Start `AGENT_HUB_HOME=$(mktemp -d)/h AGENT_HUB_PORT_OFFSET=300 node --conditions=development packages/core/src/main.ts`; with port 48100: `curl -s -o /dev/null -w '%{http_code}' 127.0.0.1:48100/api/v1/devices` → 401; same with `-H 'Authorization: Bearer forged'` → 401; `curl -H 'Host: evil.test' 127.0.0.1:48100/api/meta` → 421; `stat -f %Lp $AGENT_HUB_HOME/admin.sock` → 600; `lsof -nP -iTCP -sTCP:LISTEN` shows only `127.0.0.1`.
- Browser (if one can be driven; else recorded as residual risk): after `npm run build`, open the `agent-hub pair` URL, press Pair, see the device on `/settings` as current, revoke it there, see the pairing screen.

## Auto Run Result

Status: built

**Summary.** R7's pairing and authentication part. The core refuses every caller without a paired device token on the API port, loopback included (401 `unauthenticated`/`token_expired`), checks Host (421) and WebSocket Origin, and redirects HTML requests on `127.0.0.1` to `localhost`. Pairing uses one-time 8-char Crockford codes (single use, 5 min, locked after 5 wrong tries) and a signed-challenge token flow (ECDSA P-256, P1363, 60 s nonces, 12 h memory-only tokens), with rate limits of 10/min for pair and 30/min for auth. `GET /api/v1/devices` and the idempotent `devices.createPairingCode` (memory only) and `devices.revoke` commands are in place; revoke drops tokens, closes sockets with 4403 and broadcasts `device.revoked`. The `/api/v1/events` socket handles the auth frame, `ready`/`resync`, ping/pong and the 4401/4403/4408/4429 closes on an `epoch`/`seq` event bus. There is an `admin.sock` (0600) with `pairing-codes` and `status` for `agent-hub pair` (TTY only, QR) and `agent-hub status`. The web client gets `/pair`, `/settings` devices (QR, revoke), an IndexedDB key, silent re-sign-in and the event socket. All shapes are in `@agent-hub/contract`, and `schema/v1.json` was regenerated additively.

**Files changed.**
- `packages/contract/src/v1/{common,devices,commands,events,admin,errors,index}.ts`, `schema/v1.json`: zod schemas, error codes, close codes, admin shapes.
- `packages/core/src/api/auth/{codes,tokens,keys,rate-limit,state}.ts`: in-memory auth state, crypto, revocation.
- `packages/core/src/api/{host-guard,request-auth,auth-routes,devices-routes,commands,events-socket,admin,server}.ts`: guards, routes, command runner, WebSocket, admin app.
- `packages/core/src/{events/bus.ts,store/devices.ts,store/commands.ts,main.ts,settings.ts}`: event bus, repositories, boot/shutdown wiring of the admin socket.
- `packages/cli/{bin/agent-hub,src/**}`: `pair` and `status` over `admin.sock`, launcher.
- `packages/web/src/**`, `vite.config.ts`: router, session, device store, event socket, Pair/Settings/Home pages, WS dev proxy.
- Tests: core unit and `inject` contract tests for every route and error code, real-socket WS tests, spawned-core `auth-e2e.test.ts`, CLI pseudo-TTY tests, web API and session tests. `package.json`/`package-lock.json`: the four pinned additions.

**Review findings.** One quick-lens pass with 2 findings, both patched (medium 1: web sign-in stuck without Retry; low 1: failed admin bind deleted a non-socket file and could skip cleanup). 0 deferred, 0 rejected.

**Follow-up review recommendation:** false. Patched: high 0, medium 1, low 1. No high and fewer than two medium.

**Verification.** `npm ci`, `build`, `typecheck`, `lint`, `test` (24 files, 154 tests) and `contract:check` (schema unchanged; additive vs baseline) all exit 0 after the patches. Manual probe on offset 337: no header and a forged bearer on `/api/v1/devices` got 401 `unauthenticated`; `Host: evil.test` got 421; an HTML GET on `127.0.0.1` got 302 to `localhost`; `admin.sock` mode 600; `agent-hub status` printed the core info; `agent-hub pair` without a TTY exited 2 with no code; only `127.0.0.1` listeners; SIGTERM exit 0 with `admin.sock` removed. A revoked token being refused is covered by `auth-e2e.test.ts` and the implementer's probe. Matrix audit: every I/O row has a passing test.

**Residual risks.** The browser flow was driven in headless Chrome over CDP only. The user's one-time manual Pair in a visible Chromium is still open. Token-end (12 h) closes and the 11 h web renewal rely on timers and were not exercised across a Mac sleep. The 30/min `auth/*` bucket is global, so a local process flooding it delays sign-in; the page now shows a retryable `failed` state. A same-user process can pair through `admin.sock` or a pseudo-TTY (accepted in arch-epic Assumptions). The 4429 close after `close()` on a stuck peer relies on `ws` close semantics without a forced terminate.

