---
title: 'Open the hub from another device through the tunnel'
type: feature
ticket: '1'
created: '2026-12-03'
status: ready-for-dev
baseline_revision: '392001f014939577138f37dc2e76c5687499eef7'
route: full
route_source: auto
risk: high
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/tickets/story-open-the-hub-from-another-device-through-the-tunnel.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/contract.yaml'
  - '{project-root}/spikes/e06-probe/README.md'
warnings: [oversized]
deferred: []
---

## For the user's approval

`plan_checkpoint: true`: no code is written until you approve this plan.

**What changes in the hub's exposure.** The core still binds `127.0.0.1` only. Nothing new listens and no port opens.
- **Host guard (AD-71).** The core can accept one extra host name: the `remoteOrigin` you configure, e.g. `https://desk.<tailnet>.ts.net`. It accepts `X-Forwarded-Host` only in these cases:
  - the request arrives on a loopback `Host` from a loopback peer;
  - its value is that configured name;
  - `trustForwardedHost` is on.

  It refuses with 421 any other host, any duplicate or comma-separated `X-Forwarded-Host`, and any loopback name in it. It never sends CORS headers and ignores `Tailscale-User-*` headers.
- **Origin checks.** Every request that carries `Origin` must name exactly the origin the request arrived on (`https://` for the remote name, `http://` for loopback), otherwise 421. Today only the WebSocket checks `Origin`; this extends the check to every POST, including the unauthenticated `pair` and `auth/*` routes.
- **Pairing per origin (AD-72).** A pairing code is bound to its target: a `local` code works only on `localhost`, a `remote` code only through the tunnel name. A mismatch looks exactly like a wrong code and counts toward the lock-out. Codes stay single use and valid for 5 min, created only from a paired screen or `agent-hub pair`. A new device stores `origin` and `formFactor` (migration `0008-e06-devices.sql`, existing devices become `local`/`desktop`). Revoke already deletes the key, tokens and sockets at once; this story proves it through the tunnel within 5 s.
- **Headers (AD-80).** Every response gets a strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`, and every `/api/` response gets `Cache-Control: no-store`. The artifact route keeps its own `sandbox; default-src 'none'`. A build step fails if the built client has an inline script, an inline handler or `eval`.

**Nothing changes on your machine until you install Tailscale.** With `remoteOrigin` unset (the default), the remote set is empty: the hub behaves as today on `localhost`, apart from the headers and stricter `Origin`/`X-Forwarded-Host` refusals. `agent-hub remote setup` only prints steps. Doctor's new `remote` section runs only the read-only `tailscale status/serve status/funnel status` and `lsof`, and says "not set up" when there is no `tailscale` CLI. No network setting, Tailscale state or client project is touched. Tests use a local TLS proxy on 127.0.0.1 with a throwaway certificate.

**Risks.**
1. The CSP could block something the client does today: an inline style attribute is allowed, but an unexpected inline script or an external URL would break. Mitigations are the dist scan, the existing render tests, and story 4's browser check.
2. The stricter `Origin` check could refuse a legitimate local client that sends an unusual `Origin`. The CLI and hooks use `admin.sock` or the hook port and are not affected.
3. The guard rewrite is the first code path that lets a non-loopback host name in. It is covered by a unit matrix of every row in requirement 1 and by the TLS-proxy e2e in both Host variants.
4. The Tailscale output shapes are not yet observed (U6). The doctor fixtures are hand-written from Tailscale's documented JSON, unknown shapes report drift, and story 4 replaces the fixtures with recorded output.

**Rollback.** Revert the merge commit. Migration 0008 only adds two defaulted columns. If an older core refuses the newer schema version, restore `~/.agent-hub/hub-pre-0008.db`, the backup the migrator writes, and remove `remoteOrigin`/`trustForwardedHost` from `config.json`. Until you run `set-origin`, there is nothing remote to roll back.

**Decisions for you (with recommendations).**
1. **Split the story? (plan is oversized, review note L5.)**
   - Recommendation: split it into **6.1a "Remote origin, guard, pairing and headers"** (requirements 1–6, tasks A–E) and **6.1b "Tunnel setup and doctor"** (requirement 7, task F). 6.1b has no code dependency on 6.1a beyond the `remoteOrigin` config key, so it can run right after it.
   - If you prefer one story, it is built as written, with doctor and setup in a separate commit.
2. **`trustForwardedHost` default `true` (arch-epic).**
   - Recommendation: keep `true` until story 4 observes whether `tailscale serve` keeps `Host` (U2), then set it to `false` if it does.
   - Risk while it is `true`: any local process could pose as the remote name. It would still need a device token, so the only effect is a device labelled `remote`.
3. **`set-origin` takes effect on the next core restart.** The core reads config only at start. Recommendation: accept this; the command prints the restart command, and no hot reload is added.

<intent-contract>

## Intent

**Problem:** The hub answers only on `localhost`, so a browser on another device cannot reach it through `tailscale serve`. The host guard rejects the tunnel name, a proxy that rewrites `Host` would be redirected to `localhost`, the pairing QR names `http://localhost`, and nothing proves the tunnel is private.

**Approach:** Add a validated `remoteOrigin` and `trustForwardedHost`, and rewrite the host guard to AD-71's ordered rules with an effective origin per request. Bind pairing codes to `local`/`remote` and record `origin`/`formFactor` on devices. Add AD-80 headers globally, plus `remote setup`/`set-origin`/`pair --remote` and a read-only doctor `remote` section. Prove all of it with a TLS-proxy e2e in both Host variants.

## Boundaries & Constraints

**Always:**
- The core listens on `127.0.0.1` only.
- E01 pairing rules hold: single use, 5 min, signed sign-in, global rate limit.
- Every contract change is additive (`contract:check` green).
- A code/origin mismatch answers exactly like an unknown code.
- The artifact route's CSP is never replaced.
- Doctor runs only `tailscale status --json`, `tailscale serve status --json`, `tailscale funnel status` and `lsof`.
- Logs carry names only: no host values from requests and no tokens.

**Never:**
- Install or run Tailscale, `tailscale serve`/`funnel` (mutating), or touch network settings or client projects.
- Send CORS headers, or read `Tailscale-User-*` for identity.
- Exempt loopback from device tokens.
- Build the `/m/` phone layout or manifest (6.2), push or VAPID (6.3), `device_kind` metrics or the full `run-e06.ts` gate (6.4).

## I/O & Edge-Case Matrix

`remoteOrigin = https://desk.e2e-tailnet.ts.net`, `P` = apiPort, loopback peer.

| Scenario | Input | Expected |
|---|---|---|
| Variant A | `Host: desk.e2e-tailnet.ts.net` (± equal XFH) | served, effective `https://desk…` |
| Variant B | `Host: 127.0.0.1:P`, `XFH: desk…` | served remote, no redirect |
| B with trust off | same, `trustForwardedHost:false` | 421 `host_not_allowed`; A still served |
| Unknown host | `Host: evil.example` (± XFH desk) | 421 |
| XFH mismatch | `Host: desk…`, `XFH: other` | 421 |
| Loopback/evil XFH | `Host: 127.0.0.1:P`, `XFH: localhost:P` or `evil.example` | 421 |
| Two XFH / comma | duplicate header or `a,b` | 421 |
| Local | `Host: 127.0.0.1:P`, HTML GET, no XFH | 302 → `localhost` (unchanged) |
| Origin | POST/WS on A with `Origin: https://desk…` | accepted |
| Bad origin | `http://desk…`, `https://evil.example` | 421 |
| Pair mismatch | `remote` code on localhost; `local` code via proxy | `pairing_code_invalid`, counts as a wrong try |
| Bad config | `http://…`, a path, an IP literal, `localhost` | config load and `set-origin` refuse |

</intent-contract>

## Code Map

- `packages/core/src/api/host-guard.ts`: `allowedHostSet`, `originAllowed`, `installHostGuard` (onRequest, 421, the 127.0.0.1 redirect), `requireAllowedOrigin` (WS only today). This is the rewrite target. The peer is read from `request.raw.socket.remoteAddress`; no `trustProxy`.
- `packages/core/src/api/server.ts` (`buildApi`, `ApiContext` l.42-81). The guard is installed at l.133; static serving at l.164-175 with `NO_CACHE_FILES`; the SPA fallback at l.205. A global `onSend` header hook goes next to the guard.
- `packages/core/src/api/artifact-routes.ts:59-75`: the artifact CSP/no-store to preserve.
- `packages/core/src/api/events-socket.ts:219-233`: the WS route with `preValidation: requireAllowedOrigin`. Auth comes from the first frame; 4401 and 4403 closes.
- `packages/core/src/api/auth/codes.ts` (`PairingCodes.create/check/consume`, in-memory `CodeEntry`) and `auth/state.ts` (`createPairingCode(apiPort)` builds the localhost URL at l.115-123; `afterDeviceDeleted` closes sockets).
- `packages/core/src/api/auth-routes.ts:57-99`: `POST /api/v1/pair` with the local `PairBody` (not the contract `PairRequest`).
- `packages/core/src/api/commands.ts:285-315`: `devices.createPairingCode` (`persist:false`, `rememberPairingCommand` replay) and `devices.revoke`.
- `packages/core/src/api/admin.ts:66-68`: `POST /admin/v1/pairing-codes` (no body today).
- `packages/core/src/store/devices.ts`: `DeviceRow`, `insertDevice` (explicit columns), `toWireDevice`. Migrations live in `packages/core/migrations/` (the latest is 0007; `migrate.ts` enforces contiguous numbers).
- `packages/core/src/config.ts`: `ConfigFile` zod with `allowedHosts`, `apiPort`, `hookPort`. The core is read once at start (`main.ts:192`); `meta` is built at `main.ts:564-569`.
- `packages/contract/src/v1/`: `devices.ts` (`Device`, `PairingCode`, `PairRequest`), `commands.ts:50-58`, `meta.ts`, `errors.ts`, `index.ts` (exports plus `v1Schemas`); `scripts/contract-check.ts`.
- `packages/cli/src/main.ts` holds the if-chain dispatch; `pair`/`status` reject args before dispatch. Related files:
  - `commands/pair.ts` (TTY, `qrcode` terminal).
  - `admin-client.ts` (`adminRequest` has no body).
  - `install/atomic.ts`, `install/context.ts` (`InstallContext` is the test seam; `readInstallConfig`).
- `packages/cli/src/doctor/` holds `checks.ts` (`TITLES`, `checkFrom`, `skipped`), `sources.ts` (private `run` via execFile) and `report.ts` (`Check` with pass/warn/fail/skip). `commands/doctor.ts` provides `liveReport`, with census and status from admin.
- `packages/web/src/pages/SettingsPage.tsx`: `PairDialog` l.29-72, the devices list l.157-175 and the "Pair a device" button. Related: `api/devices.ts` (`createPairingCode`), `api/meta.ts`, `auth/session.ts` (`deviceUnknown` → unpaired → `/pair`). Tests use `renderToStaticMarkup`; there is no DOM emulation.
- `packages/core/test/api/host.test.ts` holds the existing guard tests and the raw `upgrade()` helper; `test/support/api.ts` provides `createTestApi`.
- `e2e/src/support/dev-core.ts` (`startDevCore(config)`) and `hub-client.ts` (`HubClient.pair/signIn/command/events`). `attention.e2e.test.ts` shows the approval flow. Gating is `AGENT_HUB_E2E=1` with `describe.skipIf`.

## Tasks & Acceptance

**Execution (A–E = exposure; F = setup/doctor, a separate commit):**
- [ ] A1 `packages/contract/src/v1/remote.ts` (new) plus `devices.ts`, `commands.ts`, `meta.ts`, `errors.ts`, `index.ts`. Add:
  - `RemoteOrigin`, a zod string refined per AD-71 (`https:`, origin only, no userinfo; host not `localhost`/`*.localhost`/an IPv4/IPv6 literal), plus `remoteHostOf(origin)` returning `URL.host` lower-cased;
  - `Meta.remoteOrigin` (nullable, optional);
  - `Device.origin`/`formFactor`/`kind` (optional);
  - `PairRequest.formFactor`, and `DevicesCreatePairingCode` `target`/`formFactor`;
  - `ErrorCodes.remoteOriginUnset`.

  Run `contract:check` and commit the regenerated `schema/v1.json`. These are the shared validator and the additive API.
- [ ] A2 `packages/core/src/config.ts`. Add `remoteOrigin: RemoteOrigin.nullable().default(null)` and `trustForwardedHost: z.boolean().default(true)`. Cover them in `config.test.ts` with every refused shape.
- [ ] B1 `packages/core/src/api/host-guard.ts`. Replace the logic with AD-71 steps 1–5:
  - compute `request.effectiveHost` and `request.originKind` (`local`|`remote`), declared with `decorateRequest`;
  - redirect only on step 4 with `127.0.0.1`;
  - add an `Origin` check on every request carrying `Origin`, against `http(s)://<effective host>`;
  - make `requireAllowedOrigin` reuse the effective origin;
  - read the peer from `request.raw.socket.remoteAddress` (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`).

  Wire `remoteOrigin` and `trustForwardedHost` through `ApiContext` and `main.ts`.
- [ ] B2 `packages/core/test/api/host.test.ts`. Add one test per I/O-matrix row, including WS upgrades with good and bad `Origin`, an absent `Access-Control-Allow-Origin`, and `Tailscale-User-Login` giving no access (401 without a token).
- [ ] C1 `packages/core/src/api/server.ts`. Add a global `onSend` hook that sets the AD-80 CSP, nosniff and Referrer-Policy only when they are absent, and `no-store` on `/api/`. Keep `no-cache` on `sw.js` and the manifest. Test it on the shell, a static file, an API response, a 421/404 error and an artifact.
- [ ] C2 `packages/web/scripts/csp-scan.ts` (new) plus root `package.json` (`csp:scan`, chained after the web build in `build`). Scan `packages/web/dist/**/*.html|js` for `<script>` without `src`, `on*=` attributes and `eval(`/`new Function(`; exit 1 on a hit. Unit-test the scanner on inline fixtures.
- [ ] D1 `packages/core/migrations/0008-e06-devices.sql`: the two `ALTER TABLE devices` lines from the arch-epic. Update `store/devices.ts` (row fields, insert, `toWireDevice` with `kind`).
- [ ] D2 `auth/codes.ts`, `auth/state.ts`, `commands.ts`, `admin.ts`, `auth-routes.ts`:
  - `create(target)` stores the target, and `check(input, originKind)` treats a mismatch as invalid plus a wrong try;
  - `createPairingCode({target, formFactor})` builds `<remoteOrigin>/pair#code=` (or `/m/pair#code=` for a phone), or rejects `remote_origin_unset`;
  - the admin route parses an optional body;
  - `pair` accepts `formFactor` and stores `origin` from `request.originKind`.

  Tests go in `test/api/auth.test.ts`/`devices.test.ts`/`admin.test.ts`, including the existing replay of `createPairingCode` keeping the target.
- [ ] D3 `packages/web/src/pages/SettingsPage.tsx`, `api/devices.ts`, `api/meta.ts`:
  - when `meta.remoteOrigin` is set, a "Pair a phone or another computer" button with a phone/computer choice opens `PairDialog` with `target: remote`;
  - the device list shows the kind (desk/remote/phone);
  - on a socket close 4403, the client re-signs, gets `device_unknown` and shows `/pair`. Add this in `auth/session.ts` or the roster socket if it is not already done.

  Add render tests.
- [ ] D4 `packages/cli/src/main.ts`, `admin-client.ts` (an optional JSON body) and `commands/pair.ts`. Add `pair --remote [--phone]`; the core's `remote_origin_unset` becomes a clear error and exit 1. Test against a real core.
- [ ] E1 `e2e/src/support/tls-proxy.ts` (new). Generate a per-run self-signed cert in a temp dir with `openssl`, and run a `node:https` proxy on 127.0.0.1 (HTTP and WS upgrade) in mode `A` (keeps `Host: desk.e2e-tailnet.ts.net`) or `B` (`Host: 127.0.0.1:P` + `X-Forwarded-Host`). Test clients trust the cert by CA; never `NODE_TLS_REJECT_UNAUTHORIZED=0`. Extend `HubClient` to take a base URL plus the CA.
- [ ] E2 `e2e/src/remote.e2e.test.ts` (new, gated `AGENT_HUB_E2E=1`). Run arch-epic steps 1–4, 6 and 7 for both variants:
  - 1: the 421 cases;
  - 2: unpaired 401 and socket 4401;
  - 3: pairing with `target: remote, formFactor: phone`, then the mismatch cases;
  - 4: shell, snapshot and events through the proxy;
  - 6: a sandbox agent's permission approved through the proxy; the agent proceeds and a replayed `commandId` acts once;
  - 7: revoke closes the socket within 5 s and the token gets 401.
- [ ] F1 `packages/cli/src/commands/remote.ts` (new) plus `main.ts` USAGE:
  - `remote setup` prints the AD-78 steps and commands and runs nothing;
  - `remote set-origin <url>` validates with `RemoteOrigin`, read-modify-writes `config.json` atomically (`install/atomic.ts`, other keys preserved) and prints the restart command.

  Tests cover refused inputs and preserved keys.
- [ ] F2 `packages/cli/src/doctor/remote.ts` (new) plus `sources.ts`/`InstallContext` (an injectable `exec`), `commands/doctor.ts` (a section in both live branches) and fixtures in `packages/cli/test/fixtures/remote/`.
  - Pure parsers check four things:
    - the serve mapping of `Self.DNSName:443` to `http://127.0.0.1:<apiPort>` passes, and a missing mapping fails;
    - any target on `hookPort` fails;
    - Funnel on fails;
    - an unknown shape is drift.
  - `remoteOrigin` must equal the DNSName (without the trailing dot).
  - `lsof` must show the core's pid listening only on 127.0.0.1; a `*:` or LAN listener fails.
  - The machine name containing a registered project name warns.
  - No CLI means "not set up" (skip).
  - A recording stub asserts that only the four allowed argv shapes ran.

**Acceptance Criteria:**
- Given the I/O matrix rows, when each request is sent through the e2e TLS proxy, then each gets the listed outcome in both variants, and no response carries `Access-Control-Allow-Origin`.
- Given an unpaired client through the proxy, when it calls the snapshot, a command or the event stream (with or without `Tailscale-User-Login`), then it gets 401, or a 4401 socket close.
- Given a paired Mac UI on `localhost` with `remoteOrigin` set, when the user picks "Pair a phone or another computer" or runs `agent-hub pair --remote --phone`, then the link is `https://desk.e2e-tailnet.ts.net/m/pair#code=…` (`/pair#…` without `--phone`), a client pairing through the proxy with `formFactor: phone` is listed as kind `phone`, the cross-origin redemptions give `pairing_code_invalid`, and without `remoteOrigin` the command gives `remote_origin_unset`.
- Given the remote-paired client, when it loads the shell, reads the snapshot, subscribes and approves a sandbox agent's permission, then the agent proceeds and the answer is recorded with origin `hub`.
- Given the remote client with an open stream, when the Mac revokes it, then its socket closes within 5 s, its token gets 401, and the web client shows the pairing page.
- Given any response (shell, static file, API, error), then it carries the AD-80 headers, `/api/` responses carry `no-store`, an artifact keeps `sandbox; default-src 'none'`, and `npm run csp:scan` passes on the built client.
- Given doctor with each fixture and with no `tailscale`, then it passes, fails, reports drift or reports "not set up" as listed in story requirement 7, `remote setup` runs no command, and the recording stub saw no mutating `tailscale` call.

## Implementation Notes

## Plan Change Log

## Review Triage Log

## Design Notes

- The effective origin is computed once by the guard and decorated on the request; pairing, the WS `Origin` check and the redirect all read it, never `Host` again. This removes the E01 split between `installHostGuard` and `requireAllowedOrigin` instead of repeating the host logic.
- `allowedHosts` entries join the remote set (always `https:` origins for the `Origin` check). This matches the arch-epic: a loopback `Host` is local only when no `X-Forwarded-Host` is present.
- Code binding keeps codes in memory: `CodeEntry` gains `target`, and `check(input, originKind)` returns `pairingCodeInvalid` on a mismatch after calling `wrongTry()`, identical to an unknown code.
- The header hook sets a header only when the route has not set it (`reply.hasHeader`), except `no-store`, which is the artifact route's value already.
- The CSP is exactly AD-80's string. `connect-src 'self'` covers same-origin `ws:`/`wss:` in Chromium.
- The doctor fixture shapes follow Tailscale's documented `ServeConfig` (`TCP`, `Web["host:443"].Handlers["/"].Proxy`, `AllowFunnel`). Story 6.4 replaces them with recorded output (U6).

## Verification

**Commands:**
- `npm run build && npm run typecheck && npm run lint` -- expected: green, and `csp:scan` passes within `build`
- `npm run contract:check` -- expected: additive, exit 0
- `npx vitest run packages/core packages/cli packages/web packages/contract` -- expected: all pass, including the new host, header, pairing, migration, doctor and remote tests
- `AGENT_HUB_E2E=1 npx vitest run e2e/src/remote.e2e.test.ts --no-file-parallelism` -- expected: steps 1–4, 6 and 7 pass in variants A and B

**Manual checks (if no CLI):**
- `git diff --stat` touches no file outside this repo, and `lsof` during the e2e run shows only 127.0.0.1 listeners.

## Auto Run Result

Status: ready-for-dev
Halted after planning: `plan_checkpoint: true`, so the user approves this plan (and the proposed 6.1a/6.1b split) before the implement step runs. No production code was written.
