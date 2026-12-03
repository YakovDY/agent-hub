---
title: 'Remote origin, guard, pairing and headers'
type: feature
ticket: '1'
created: '2026-12-03'
status: built
baseline_revision: '37803de768be05eff26f6b8fccdd0351bd15cc2a'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/tickets/story-remote-origin-guard-pairing-and-headers.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/contract.yaml'
  - '{project-root}/spikes/e06-probe/README.md'
warnings: []
deferred: []
---

## For the user's approval

**Approved by the user on 2026-12-03** with the recommendations below (recorded in `docs/decisions.md`, 2026-12-03 entry): split into 6.1a (this plan, requirements 1–6) and 6.1b "Tunnel setup and doctor" (story 5, requirement 7); `trustForwardedHost` defaults to `true` until story 4; `set-origin` takes effect on the next core restart.

**What changes in the hub's exposure.** The core still binds `127.0.0.1` only. Nothing new listens and no port opens.
- **Host guard (AD-71).** The core can accept one extra host name: the `remoteOrigin` you configure, e.g. `https://desk.<tailnet>.ts.net`. It accepts `X-Forwarded-Host` only in these cases:
  - the request arrives on a loopback `Host` from a loopback peer;
  - its value is that configured name;
  - `trustForwardedHost` is on.

  It refuses with 421 any other host, any duplicate or comma-separated `X-Forwarded-Host`, and any loopback name in it. It never sends CORS headers and ignores `Tailscale-User-*` headers.
- **Origin checks.** Every request that carries `Origin` must name exactly the origin the request arrived on (`https://` for the remote name, `http://` for loopback), otherwise 421. Today only the WebSocket checks `Origin`; this extends the check to every POST, including the unauthenticated `pair` and `auth/*` routes.
- **Pairing per origin (AD-72).** A pairing code is bound to its target: a `local` code works only on `localhost`, a `remote` code only through the tunnel name. A mismatch looks exactly like a wrong code and counts toward the lock-out. Codes stay single use and valid for 5 min, created only from a paired screen or `agent-hub pair`. A new device stores `origin` and `formFactor` (migration `0010-e06-devices.sql`, existing devices become `local`/`desktop`). Revoke already deletes the key, tokens and sockets at once; this story proves it through the tunnel within 5 s.
- **Headers (AD-80).** Every response gets a strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`, and every `/api/` response gets `Cache-Control: no-store`. The artifact route keeps its own `sandbox; default-src 'none'`. A build step fails if the built client has an inline script, an inline handler or `eval`.

**Nothing changes on your machine until you install Tailscale.** With `remoteOrigin` unset (the default), the remote set is empty: the hub behaves as today on `localhost`, apart from the headers and stricter `Origin`/`X-Forwarded-Host` refusals. No network setting, Tailscale state or client project is touched. Tests use a local TLS proxy on 127.0.0.1 with a throwaway certificate.

**Risks.**
1. The CSP could block something the client does today: an inline style attribute is allowed, but an unexpected inline script or an external URL would break. Mitigations are the dist scan, the existing render tests, and story 4's browser check.
2. The stricter `Origin` check could refuse a legitimate local client that sends an unusual `Origin`. The CLI and hooks use `admin.sock` or the hook port and are not affected.
3. The guard rewrite is the first code path that lets a non-loopback host name in. It is covered by a unit matrix of every row in requirement 1 and by the TLS-proxy e2e in both Host variants.

**Rollback.** Revert the merge commit. Migration 0010 only adds two defaulted columns. If an older core refuses the newer schema version, restore `~/.agent-hub/hub-pre-0010.db`, the backup the migrator writes, and remove `remoteOrigin`/`trustForwardedHost` from `config.json`. Until you run `set-origin`, there is nothing remote to roll back.

**Decisions (settled 2026-12-03, recommendations taken).**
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

**Approach:** Add a validated `remoteOrigin` and `trustForwardedHost`, and rewrite the host guard to AD-71's ordered rules with an effective origin per request. Bind pairing codes to `local`/`remote` and record `origin`/`formFactor` on devices. Add AD-80 headers globally, plus `remote set-origin` and `pair --remote`. Prove all of it with a TLS-proxy e2e in both Host variants.

## Boundaries & Constraints

**Always:**
- The core listens on `127.0.0.1` only.
- E01 pairing rules hold: single use, 5 min, signed sign-in, global rate limit.
- Every contract change is additive (`contract:check` green).
- A code/origin mismatch answers exactly like an unknown code.
- The artifact route's CSP is never replaced.
- Logs carry names only: no host values from requests and no tokens.

**Never:**
- Install or run Tailscale, `tailscale serve`/`funnel` (mutating), or touch network settings or client projects.
- Send CORS headers, or read `Tailscale-User-*` for identity.
- Exempt loopback from device tokens.
- Build `remote setup` or doctor's `remote` section (story 5).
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
- `packages/core/src/store/devices.ts`: `DeviceRow`, `insertDevice` (explicit columns), `toWireDevice`. Migrations live in `packages/core/migrations/` (the latest is 0009, so this story adds 0010; `migrate.ts` enforces contiguous numbers).
- `packages/core/src/config.ts`: `ConfigFile` zod with `allowedHosts`, `apiPort`, `hookPort`. The core is read once at start (`main.ts:192`); `meta` is built at `main.ts:564-569`.
- `packages/contract/src/v1/`: `devices.ts` (`Device`, `PairingCode`, `PairRequest`), `commands.ts:50-58`, `meta.ts`, `errors.ts`, `index.ts` (exports plus `v1Schemas`); `scripts/contract-check.ts`.
- `packages/cli/src/main.ts` holds the if-chain dispatch; `pair`/`status` reject args before dispatch. Related files:
  - `commands/pair.ts` (TTY, `qrcode` terminal).
  - `admin-client.ts` (`adminRequest` has no body).
  - `install/atomic.ts`, `install/context.ts` (`InstallContext` is the test seam; `readInstallConfig`).
- `packages/web/src/pages/SettingsPage.tsx`: `PairDialog` l.29-72, the devices list l.157-175 and the "Pair a device" button. Related: `api/devices.ts` (`createPairingCode`), `api/meta.ts`, `auth/session.ts` (`deviceUnknown` → unpaired → `/pair`). Tests use `renderToStaticMarkup`; there is no DOM emulation.
- `packages/core/test/api/host.test.ts` holds the existing guard tests and the raw `upgrade()` helper; `test/support/api.ts` provides `createTestApi`.
- `e2e/src/support/dev-core.ts` (`startDevCore(config)`) and `hub-client.ts` (`HubClient.pair/signIn/command/events`). `attention.e2e.test.ts` shows the approval flow. Gating is `AGENT_HUB_E2E=1` with `describe.skipIf`.

## Tasks & Acceptance

**Execution (A–E = exposure; F1 = `set-origin`):**
- [x] A1 `packages/contract/src/v1/remote.ts` (new) plus `devices.ts`, `commands.ts`, `meta.ts`, `errors.ts`, `index.ts`. Add:
  - `RemoteOrigin`, a zod string refined per AD-71 (`https:`, origin only, no userinfo; host not `localhost`/`*.localhost`/an IPv4/IPv6 literal), plus `remoteHostOf(origin)` returning `URL.host` lower-cased;
  - `Meta.remoteOrigin` (nullable, optional);
  - `Device.origin`/`formFactor`/`kind` (optional);
  - `PairRequest.formFactor`, and `DevicesCreatePairingCode` `target`/`formFactor`;
  - `ErrorCodes.remoteOriginUnset`.

  Run `contract:check` and commit the regenerated `schema/v1.json`. These are the shared validator and the additive API.
- [x] A2 `packages/core/src/config.ts`. Add `remoteOrigin: RemoteOrigin.nullable().default(null)` and `trustForwardedHost: z.boolean().default(true)`. Cover them in `config.test.ts` with every refused shape.
- [x] B1 `packages/core/src/api/host-guard.ts`. Replace the logic with AD-71 steps 1–5:
  - compute `request.effectiveHost` and `request.originKind` (`local`|`remote`), declared with `decorateRequest`;
  - redirect only on step 4 with `127.0.0.1`;
  - add an `Origin` check on every request carrying `Origin`, against `http(s)://<effective host>`;
  - make `requireAllowedOrigin` reuse the effective origin;
  - read the peer from `request.raw.socket.remoteAddress` (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`).

  Wire `remoteOrigin` and `trustForwardedHost` through `ApiContext` and `main.ts`.
- [x] B2 `packages/core/test/api/host.test.ts`. Add one test per I/O-matrix row, including WS upgrades with good and bad `Origin`, an absent `Access-Control-Allow-Origin`, and `Tailscale-User-Login` giving no access (401 without a token).
- [x] C1 `packages/core/src/api/server.ts`. Add a global `onSend` hook that sets the AD-80 CSP, nosniff and Referrer-Policy only when they are absent, and `no-store` on `/api/`. Keep `no-cache` on `sw.js` and the manifest. Test it on the shell, a static file, an API response, a 421/404 error and an artifact.
- [x] C2 `packages/web/scripts/csp-scan.ts` (new) plus root `package.json` (`csp:scan`, chained after the web build in `build`). Scan `packages/web/dist/**/*.html|js` for `<script>` without `src`, `on*=` attributes and `eval(`/`new Function(`; exit 1 on a hit. Unit-test the scanner on inline fixtures.
- [x] D1 `packages/core/migrations/0010-e06-devices.sql`: the two `ALTER TABLE devices` lines from the arch-epic. Update `store/devices.ts` (row fields, insert, `toWireDevice` with `kind`).
- [x] D2 `auth/codes.ts`, `auth/state.ts`, `commands.ts`, `admin.ts`, `auth-routes.ts`:
  - `create(target)` stores the target, and `check(input, originKind)` treats a mismatch as invalid plus a wrong try;
  - `createPairingCode({target, formFactor})` builds `<remoteOrigin>/pair#code=` (or `/m/pair#code=` for a phone), or rejects `remote_origin_unset`;
  - the admin route parses an optional body;
  - `pair` accepts `formFactor` and stores `origin` from `request.originKind`.

  Tests go in `test/api/auth.test.ts`/`devices.test.ts`/`admin.test.ts`, including the existing replay of `createPairingCode` keeping the target.
- [x] D3 `packages/web/src/pages/SettingsPage.tsx`, `api/devices.ts`, `api/meta.ts`:
  - when `meta.remoteOrigin` is set, a "Pair a phone or another computer" button with a phone/computer choice opens `PairDialog` with `target: remote`;
  - the device list shows the kind (desk/remote/phone);
  - on a socket close 4403, the client re-signs, gets `device_unknown` and shows `/pair`. Add this in `auth/session.ts` or the roster socket if it is not already done.

  Add render tests.
- [x] D4 `packages/cli/src/main.ts`, `admin-client.ts` (an optional JSON body) and `commands/pair.ts`. Add `pair --remote [--phone]`; the core's `remote_origin_unset` becomes a clear error and exit 1. Test against a real core.
- [x] E1 `e2e/src/support/tls-proxy.ts` (new). Generate a per-run self-signed cert in a temp dir with `openssl`, and run a `node:https` proxy on 127.0.0.1 (HTTP and WS upgrade) in mode `A` (keeps `Host: desk.e2e-tailnet.ts.net`) or `B` (`Host: 127.0.0.1:P` + `X-Forwarded-Host`). Test clients trust the cert by CA; never `NODE_TLS_REJECT_UNAUTHORIZED=0`. Extend `HubClient` to take a base URL plus the CA.
- [x] E2 `e2e/src/remote.e2e.test.ts` (new, gated `AGENT_HUB_E2E=1`). Run arch-epic steps 1–4, 6 and 7 for both variants:
  - 1: the 421 cases;
  - 2: unpaired 401 and socket 4401;
  - 3: pairing with `target: remote, formFactor: phone`, then the mismatch cases;
  - 4: shell, snapshot and events through the proxy;
  - 6: a sandbox agent's permission approved through the proxy; the agent proceeds and a replayed `commandId` acts once;
  - 7: revoke closes the socket within 5 s and the token gets 401.
- [x] F1 `packages/cli/src/commands/remote.ts` (new) plus `main.ts` USAGE: `remote set-origin <url>` validates with `RemoteOrigin`, read-modify-writes `config.json` atomically (`install/atomic.ts`, other keys preserved) and prints the restart command. Tests cover refused inputs and preserved keys.

**Acceptance Criteria:**
- Given the I/O matrix rows, when each request is sent through the e2e TLS proxy, then each gets the listed outcome in both variants, and no response carries `Access-Control-Allow-Origin`.
- Given an unpaired client through the proxy, when it calls the snapshot, a command or the event stream (with or without `Tailscale-User-Login`), then it gets 401, or a 4401 socket close.
- Given a paired Mac UI on `localhost` with `remoteOrigin` set, when the user picks "Pair a phone or another computer" or runs `agent-hub pair --remote --phone`, then the link is `https://desk.e2e-tailnet.ts.net/m/pair#code=…` (`/pair#…` without `--phone`), a client pairing through the proxy with `formFactor: phone` is listed as kind `phone`, the cross-origin redemptions give `pairing_code_invalid`, and without `remoteOrigin` the command gives `remote_origin_unset`.
- Given the remote-paired client, when it loads the shell, reads the snapshot, subscribes and approves a sandbox agent's permission, then the agent proceeds and the answer is recorded with origin `hub`.
- Given the remote client with an open stream, when the Mac revokes it, then its socket closes within 5 s, its token gets 401, and the web client shows the pairing page.
- Given any response (shell, static file, API, error), then it carries the AD-80 headers, `/api/` responses carry `no-store`, an artifact keeps `sandbox; default-src 'none'`, and `npm run csp:scan` passes on the built client.
- Given `agent-hub remote set-origin` with `http://…`, a path, an IP literal or `localhost`, then it refuses and `config.json` is unchanged; with a valid origin it writes only `remoteOrigin` and prints the restart command.

## Implementation Notes

- The remote origin reaches the guard through `meta().remoteOrigin`; `trustForwardedHost` through `ApiContext`. A pairing-code mismatch is checked before the lock-out state, so it cannot be told apart through `pairing_locked`.
- The 4403 close → forget → `/pair` path already existed in the web session; no code was added for it.
- `meta.test.ts` sent a foreign `Origin` on `GET /api/meta` and expected 200; it now expects 421 (every request carrying `Origin` is checked). A WS upgrade with `Origin: http://127.0.0.1:<port>` on a `localhost` Host now gets 421.
- E2E clients trust the throwaway CA with `tls.setDefaultCACertificates` for the test process instead of a per-`HubClient` CA option; `NODE_TLS_REJECT_UNAUTHORIZED` is never touched.
- Review fix: the web client sets zod's `jitless` in `src/zod-jitless.ts`, imported first in `main.tsx`, so zod never probes `Function` under the CSP; `csp:scan` now flags `Function(` with or without `new`, allowing only zod's dead `allowsEval` probe. `packages/web/scripts` is now typechecked, and `zod` is a direct dependency of the web package.
- Review fixes applied by the orchestrator directly (small patches) rather than by re-engaging the implementer.

## Plan Change Log

- 2026-12-03 — Split per the user's approval. Requirement 7 and task F2 (doctor's `remote` section: serve/funnel/lsof parsers, injectable `exec`, recording stub, fixtures in `packages/cli/test/fixtures/remote/`, shapes after Tailscale's documented `ServeConfig` `TCP`/`Web["host:443"].Handlers["/"].Proxy`/`AllowFunnel`) and `remote setup` moved to story 5 "Tunnel setup and doctor", which plans them at pickup. `remote set-origin` stays here (requirement 1 tests it). The migration becomes `0010-e06-devices.sql` (0007–0009 exist after merging epic-session-roster at ee112e6).

## Review Triage Log

### 2026-12-03 — Review pass
- verdicts: 8 findings — high 0, medium 1, low 6, false 1, maybe-false 0
- findings:
  - `[medium]` `[patch]` `csp:scan` misses a bare `Function(...)`; the built client holds zod's `allowsEval` probe, which the CSP would refuse (a console violation on every load) — set zod `jitless` before any schema is built (`src/zod-jitless.ts`, first import of `main.tsx`), scanner matches `Function(` with or without `new` and allows only the zod probe; scanner tests added.
  - `[low]` `[patch]` `headers.test.ts` test title claims an artifact check it does not make — retitled; the sandbox CSP stays asserted in `artifacts.test.ts` through the same `buildApi`.
  - `[false]` `[reject]` e2e step 6 does not assert the answer origin `hub` — the step asserts the request's recorded state `answered_in_hub`, which is the hub-answer record the criterion names.
  - `[low]` `[reject]` matrix rows go through the TLS proxy in `raw` mode with hand-set headers, and trust-off only in the unit matrix — every row still crosses the TLS proxy with the exact headers of both variants; a second dev core just for trust-off adds e2e cost for a branch the unit matrix covers.
  - `[low]` `[reject]` the test CA is trusted process-wide instead of per `HubClient` — test-only vitest worker, throwaway CA on 127.0.0.1, no `NODE_TLS_REJECT_UNAUTHORIZED`; no harm in practice (noted in Implementation Notes).
  - `[low]` `[patch]` `packages/web/scripts/csp-scan.ts` was never typechecked — `scripts` added to `packages/web/tsconfig.json` `include`; typecheck green.
  - `[low]` `[patch]` Phone/Computer choice stays enabled while a dialog is open and never resets, so a second click issues a second code — the choice buttons take `disabled` and close the choice on click.
  - `[low]` `[reject]` `https://desk.ts.net:443` or an IDN host gets the "origin only" message — Tailscale names are ASCII `*.ts.net` without a port; only the reason text is off, the refusal is safe.

## Design Notes

- The effective origin is computed once by the guard and decorated on the request; pairing, the WS `Origin` check and the redirect all read it, never `Host` again. This removes the E01 split between `installHostGuard` and `requireAllowedOrigin` instead of repeating the host logic.
- `allowedHosts` entries join the remote set (always `https:` origins for the `Origin` check). This matches the arch-epic: a loopback `Host` is local only when no `X-Forwarded-Host` is present.
- Code binding keeps codes in memory: `CodeEntry` gains `target`, and `check(input, originKind)` returns `pairingCodeInvalid` on a mismatch after calling `wrongTry()`, identical to an unknown code.
- The header hook sets a header only when the route has not set it (`reply.hasHeader`), except `no-store`, which is the artifact route's value already.
- The CSP is exactly AD-80's string. `connect-src 'self'` covers same-origin `ws:`/`wss:` in Chromium.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npm run lint` -- expected: green, and `csp:scan` passes within `build`
- `npm run contract:check` -- expected: additive, exit 0
- `npx vitest run packages/core packages/cli packages/web packages/contract` -- expected: all pass, including the new host, header, pairing, migration and set-origin tests
- `AGENT_HUB_E2E=1 npx vitest run e2e/src/remote.e2e.test.ts --no-file-parallelism` -- expected: steps 1–4, 6 and 7 pass in variants A and B

**Manual checks (if no CLI):**
- `git diff --stat` touches no file outside this repo, and `lsof` during the e2e run shows only 127.0.0.1 listeners.

## Auto Run Result

Status: built

**Summary.** Story 6.1a: a validated `remoteOrigin` and `trustForwardedHost` (default true), the AD-71 host guard with an effective origin per request and an `Origin` check on every request, pairing codes bound to `local`/`remote` with `origin`/`formFactor` on devices (migration 0010), remote pairing links in Settings and `agent-hub pair --remote [--phone]`, `agent-hub remote set-origin` (takes effect on the next core restart), the AD-80 headers on every response with `no-store` on `/api/`, a build-time `csp:scan`, and a TLS-proxy e2e for both Host variants. The core still binds 127.0.0.1 only; nothing on the machine was changed.

**Files changed.**
- `packages/contract/src/v1/remote.ts` (new) and `devices.ts`, `commands.ts`, `meta.ts`, `errors.ts`, `admin.ts`, `index.ts`, `schema/v1.json`: `RemoteOrigin`, device origin/formFactor/kind, pairing target, `remote_origin_unset` (additive).
- `packages/core/src/config.ts`, `main.ts`: the two config keys, wired into the API.
- `packages/core/src/api/host-guard.ts`, `server.ts`, `events-socket.ts`: AD-71 guard, global AD-80 header hook.
- `packages/core/src/api/auth/codes.ts`, `auth/state.ts`, `auth-routes.ts`, `commands.ts`, `admin.ts`; `store/devices.ts`; `migrations/0010-e06-devices.sql`: pairing per origin and device columns.
- `packages/web/src/pages/SettingsPage.tsx`, `api/devices.ts`, `auth/session.ts`, `zod-jitless.ts` (new), `main.tsx`, `scripts/csp-scan.ts` (new), `tsconfig.json`, `package.json`: remote pairing UI, device kind, zod jitless, CSP scan.
- `packages/cli/src/commands/remote.ts` (new), `commands/pair.ts`, `admin-client.ts`, `main.ts`: `remote set-origin`, `pair --remote [--phone]`.
- `e2e/src/support/tls-proxy.ts` (new), `e2e/src/remote.e2e.test.ts` (new), `hub-client.ts`: TLS proxy stand-in and steps 1–4, 6, 7 in variants A and B.
- Tests: `host.test.ts`, `headers.test.ts`, `remote-pairing.test.ts`, config, codes, migration counts, `SettingsPage.test.tsx`, `csp-scan.test.ts`, `cli/test/remote.test.ts`, `pair.test.ts`.

**Review (one quick pass, Opus).** 8 findings: 4 patched (1 medium: zod `Function` probe and the scan; 3 low: test title, scan typecheck, pair choice), 0 deferred, 4 rejected (1 false: the hub answer is asserted as `answered_in_hub`; 3 low: matrix rows through the raw proxy mode with trust-off only in the unit matrix, process-wide test CA, the `:443`/IDN refusal message). See the Review Triage Log.

**Follow-up review recommendation:** false (patched: high 0, medium 1, low 3).

**Verification.** `npm run build` (with `csp:scan`) green; `npm run typecheck` green; `npx biome check .` clean; `npm run contract:check` additive/unchanged; `npm test` 1358 passed, 39 skipped; `npm run e2e` 25 passed; `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism` 26 files, 71 tests passed (includes `remote.e2e.test.ts`, 12 tests, A and B). One unrelated flaky test (`agents-poller/poller.test.ts`, process-group kill) failed once during the implementer's run and passed on re-run and in both full runs here.

**Residual risks.** The CSP is only checked in a real browser at story 4's manual acceptance. `trustForwardedHost: true` lets a local process pose as the remote name (it still needs a device token) until story 4 observes U2. The e2e shell step needs a built web client. Not built here (story 5): `remote setup` and doctor's `remote` section.
