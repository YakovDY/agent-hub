---
title: 'Phone alerts without session content'
type: feature
ticket: '3'
created: '2026-12-04'
status: built
baseline_revision: 'dac73a9e84237ac4d33e17202bfd00d92df4fa12'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/tickets/story-phone-alerts-without-session-content.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/contract.yaml'
warnings: [oversized]
deferred: []
---

## The user's approval

**Approved by the user on 2026-12-04, including that Google may see the hub's address.** The approval lets the hub send its first data off the Mac: an alert that says only "something is waiting", through Google's push service. Nothing is sent until you turn "Alerts" on for a device.

**The question asked: may Google see the hub's address? Answer: yes.**

When you turn alerts on, Chrome registers that browser with Google. According to Chrome's source code, the registration includes the address of the page, for example `https://desk.tail1234.ts.net`. The earlier design did not list this.

- **Recommendation: yes.** You already chose the neutral name `desk` and a random network name, so the address names no client or project. It opens only from your own Tailscale devices, and it becomes public in certificate logs anyway once HTTPS is on.
- **If not:** this story is not built. The phone then shows waiting requests only while the hub app is open.

**Already decided, so not asked again** (`docs/decisions.md`):

- Alerts without session content may go through Google (2026-12-01, UQ-7).
- Alerts are also available on the Mac, off until you turn them on (2026-12-03, OQ-E06-3).
- The `web-push` 3.6.7 library, the fixed alert text and the 3-second wait (2026-12-02). In practice the phone alerts for every request left open longer than 3 seconds, also while you sit at the Mac. `pushDelayMs` in `config.json` raises the wait to at most 60 seconds.

## What leaves the Mac

The core makes one HTTPS request per waiting request and subscribed device (plus at most one retry), straight to the address the browser gave it. For Chrome that is `fcm.googleapis.com`. The whole request is:

| Part | Content |
|---|---|
| Request line | `POST` and the endpoint path: a random device address issued by Google |
| `Host`, `Connection`, `Content-Length` | `fcm.googleapis.com`, the connection setting, always `231` |
| `TTL`, `Urgency` | `3600`, `high` |
| `Content-Type`, `Content-Encoding` | `application/octet-stream`, `aes128gcm` |
| `Authorization` | the hub's public key and a signed token holding `aud` (`https://fcm.googleapis.com`), `exp` (expiry) and `sub` (`mailto:agent-hub@localhost.invalid`) |
| Body, 231 bytes | 86 bytes of encryption header (salt, record size, one-time public key), then 145 bytes of ciphertext |

Only the subscribed browser can decrypt the body. Inside is `{"v":1,"t":"attention","id":"att_…"}`, padded with spaces to 128 bytes. There is no `topic` header.

**Why it cannot carry session content or a project name:** the sending code receives only the request's random `att_` id and its opening time. It has no access to the request summary, session, project or prompt. The e2e test also fails on any header outside this table and on any project name, path, session id, tool name or prompt text in the bytes.

**What Google still learns:** the device address, the Mac's public IP address, and when an agent waits. From the browser's own registration it also learns the hub's address and the hub's public key. The alert text is fixed in the hub's service worker, and the request is fetched from the Mac over the tunnel after the tap.

<intent-contract>

## Intent

**Problem:** With the hub app closed, nothing tells the user that an agent is waiting.

**Approach:** The core sends standard Web Push itself (AD-74) with its own VAPID keys, one subscription per device (AD-75). The service worker shows a fixed text, and a tap opens the request through the hub. Story requirements 1–6 are the acceptance criteria.

## Boundaries & Constraints

**Always:**
- The push module takes ids and times only, never an `AttentionSummary`.
- Endpoints, subscription keys, the VAPID private key and `web-push` error objects (they carry the endpoint) are never logged. Log `deviceId` and the status or error code only.
- An endpoint is `https:`, has no user info, and its hostname matches `pushEndpointHosts`. It is checked on subscribe and again before each send. Redirects are not followed.
- API changes are additive. Alerts are off on every device until its user turns them on.

**Never:**
- A push SaaS or relay, or the real FCM in automated tests.
- A push on resolve; a change to E03 attention rules, or to the in-page notifier on devices without push.
- `device_kind` metrics, `run-e06.ts`, or on-phone acceptance (story 6.4).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Subscribe | valid subscription | row replaced, `Device.push: on`, `device.updated` | bad scheme, host, length or keys → 400 `push_endpoint_invalid` |
| Same browser, new device | endpoint already stored for another device | the row moves to the calling device; both emit `device.updated` | — |
| Request waits | still open after `pushDelayMs` | one push per subscribed device | answered earlier → none |
| Opened during a reconcile | the bus is held, so no event is delivered | found among open requests on release, then scheduled | — |
| Core restart | request was already open | no second push; one opened in the last 60 s before boot is scheduled again (same tag, so it replaces the first) | — |
| Delivery fails | 5xx, 429, other 4xx, timeout or network error | one retry after 30 s if the request is still open and the row still exists; `failures` +1 per failed attempt, 0 on success | 404/410 → row deleted, `device.updated` |
| Keys new or unreadable | `vapid.json` missing or malformed | new pair (0600); all subscriptions dropped | devices with alerts on subscribe again when next opened |
| Push turned off | `pushEnabled: false` | all subscriptions dropped at boot, so in-page alerts work again; `push.subscribe` and `push.test` → `push_disabled` | — |
| Malformed push | no data, or data that does not parse | the fixed title still shows; a tap opens the entry's start page | — |

</intent-contract>

## Code Map

- `packages/core/src/store/migrate.ts` (`listMigrations`) -- **migration numbers must run 1..N without gaps**, so this one is 0012 (see Design Notes).
- `packages/core/src/store/devices.ts` -- `DeviceRow`, `toWireDevice`; used in `api/devices-routes.ts` and `api/auth-routes.ts`. Foreign keys are on, so `deleteDevice` cascades.
- `packages/core/src/api/commands.ts` -- `registerCommand` (subscribe, unsubscribe), `registerAsyncCommand` (test). `commands` stores a body hash and the response, so no endpoint is persisted there.
- `packages/core/src/domain/attention/domain.ts` -- `openSummaries()`; read-only. Publishes `attention.opened`.
- `packages/core/src/events/bus.ts` -- `subscribe`, `onControl`; listeners get nothing while a reconcile holds the bus.
- `packages/core/src/main.ts` -- create the sender after `attention.boot()` and before `reconciler.run("start")`; stop it in `shutdown` and on boot failure.
- `packages/core/src/adapters/hook-ingress/token.ts` -- model for an atomic 0600 key file. `settings.ts` `homePaths` gains `vapid`.
- `packages/core/src/api/server.ts` `NO_CACHE_FILES`, `api/admin.ts` `health` (a loose object, so no schema change).
- `packages/web/public/sw.js` -- `notificationclick` follows only `/attention/:id` today. `notify/desktop.test.ts` runs the file against a fake `self`.
- `packages/web/src/notify/desktop.ts` -- `allowed()` is where a push-covered device skips; `resolved()` already closes notifications by tag; `openPathOf`.
- `packages/web/src/auth/{session,device-store}.ts`, `pages/SettingsPage.tsx`, `phone/PhoneSettings.tsx`, `phone/PhoneAttention.tsx` (`PhoneRequestPage`).
- `e2e/src/support/{dev-core,tls-proxy,hub-client}.ts` -- `startDevCore({…}, {env})` and `makeCertificate` are reused; `remote.e2e.test.ts` is the model for a gated file.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/{remote,devices,commands,events,errors}.ts`, `schema/v1.json` -- `PushKey`, `PushSubscriptionIn` (endpoint as a plain string, so the core can answer `push_endpoint_invalid`), `PushPayload`, `Device.push`, three commands, `device.updated`, three error codes -- per contract.yaml.
- [x] `packages/core/migrations/0012-e06-push.sql` -- `push_subscriptions` from the arch-epic plus `failing_since INTEGER` -- without it doctor cannot tell a day of failures from one. Update `user_version` in `test/boot.test.ts`.
- [x] `packages/core/src/config.ts`, `settings.ts` -- `pushEnabled`, `pushTtlSec`, `pushDelayMs`, `pushEndpointHosts` (bounds from contract.yaml) and the key path.
- [x] `packages/core/src/store/push.ts`, `store/devices.ts` -- subscription rows; `DeviceRow.push` from an `EXISTS` query.
- [x] `packages/core/package.json`, lockfile, `src/types/web-push.d.ts` -- `web-push` pinned to `3.6.7`, with local types for the calls used.
- [x] `packages/core/src/api/push/{vapid,endpoint,payload,sender}.ts` -- key file; endpoint and key validation; the 128-byte payload; a sender taking `{openRequests: () => {id, openedAt}[], send, timers, now}`. It checks that the request is still open when the delay ends instead of relying on the resolve event.
- [x] `packages/core/src/api/push-routes.ts`, `api/server.ts`, `main.ts` -- `GET /push/key` (token required), the commands, wiring. `push.test` makes one attempt and answers `{delivered}`.
- [x] `packages/core/src/api/admin.ts`, `packages/cli/src/doctor/checks.ts`, `packages/cli/src/commands/doctor.ts` -- `health.push`; doctor warns when a subscription has failed for a day.
- [x] `packages/web/public/sw-push.js`, `packages/web/public/sw.js` -- `push` and `notificationclick` move to a module loaded with `importScripts`; the file joins `NO_CACHE_FILES`. Fixed titles: "An agent needs attention" and, for `t: test`, "Test alert from the hub". No body; tag = id.
- [x] `packages/web/src/notify/push.ts`, `api/push.ts`, `auth/*`, `app-state.ts`, `components/AlertsSwitch.tsx` (all under `packages/web/src/`) -- turn on, off and test; re-subscribe on open when this device wants alerts but the core has no subscription; apply `device.updated` to the signed-in device. The switch goes in both Settings pages.
- [x] `packages/web/src/notify/desktop.ts`, `main.tsx`, `phone/PhoneAttention.tsx` -- skip when the core reports `push: on` for this device; accept `/m/a/:id` in the open message; show "Already answered" for an answered request.
- [x] Tests beside each module, `packages/core/test/api/push.test.ts`, `e2e/src/support/fake-push.ts`, `e2e/src/push.e2e.test.ts` -- the matrix and the criteria below. The test decrypts with `node:crypto`, independently of the library under test.
- [x] `docs/decisions.md` -- build-time calls and the user's answer above.

**Acceptance Criteria:**
- Given a paired device, when it subscribes twice and then unsubscribes, then one row exists and then none, `Device.push` follows, and `https://192.168.1.10/` is refused (req. 1).
- Given the HTTPS fake service and a real sandbox permission request, when it stays open past `pushDelayMs`, then exactly one push arrives within 5 s of opening, its headers are only those in "What leaves the Mac", no secret appears in any byte, and it decrypts to exactly 128 bytes of the expected JSON; `attention` and `test` bodies have equal length; an early answer sends none (req. 2).
- Given `sw-push.js` with a fake `self`, when a push arrives and is tapped, then the fixed title shows with no body and tag = id, and a matching window is focused or `/m/a/<id>` opens (`/attention/<id>` on a device that subscribed from the desktop layout). An answered request shows "Already answered" (req. 3).
- Given an open window on a device with `push: on`, when a request opens, then the in-page notifier shows nothing; with `push: off` its existing tests pass unchanged (req. 4).
- Given two devices, when one endpoint answers 410 and the other 500 twice, then the first row is deleted and the second is retried once after 30 s (fake clock) with `failures` raised; after revoke its row is gone and neither a pending retry nor the next request reaches it (req. 5).
- Given two subscribed devices, when one presses "Send a test alert", then only that device gets one `t: test` push (req. 6).

## Implementation Notes

Built as planned. Build-time calls are in `docs/decisions.md` ("E06 story 3: phone alerts, build-time calls").

## Plan Change Log

## Review Triage Log

### 2026-12-04 — Review pass
- verdicts: 10 findings — high 1, medium 7, low 2, false 0, maybe-false 0
- findings:
  - `[high]` `[patch]` turning Alerts off turns them back on — `markPush("off")` runs the listener that calls `reconcile()` while the choice is still set; the choice is now cleared first and read from the stored record
  - `[medium]` `[patch]` endpoint host allowlist bypass through `%2E` — confirmed: `new URL()` gives `192.168.1.10.notify.windows.com`, `url.parse` gives `192.168.1.10`; only a plain authority is accepted now
  - `[medium]` `[patch]` a subscription dropped after 404/410 is stored again with the same dead endpoint — registering always makes a new browser subscription
  - `[medium]` `[patch]` a request answered while the core was down can be pushed during the boot reconcile — the sender starts after the start reconcile
  - `[medium]` `[patch]` `corePush()` stays `on` after a missed `device.updated` — the device is read again on a resync
  - `[medium]` `[patch]` a late 404/410 can delete a newer subscription — bookkeeping is bound to the endpoint sent to
  - `[medium]` `[patch]` with push off, `GET /push/key` answers an empty key and the user sees the wrong note — 409 `push_disabled`
  - `[medium]` `[patch]` `/attention/<id>` does not show "Already answered" — passed on the desktop page too
  - `[low]` `[patch]` "Already answered" shows for a `gone` request — only for answered states
  - `[low]` `[patch]` a tap on a test or malformed alert does not open the start page in an open window — `/` and `/m/` are accepted
### 2026-12-04 — Follow-up pass (fixes only, because the first pass fixed a high finding)
- verdicts: 5 findings — high 0, medium 2, low 3, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` a host name over 253 characters passes the allowlist and `url.parse` drops it (request to localhost) — refused
  - `[medium]` `[patch]` two windows can destroy each other's browser subscription — registering and turning off run under one Web Lock
  - `[low]` `[patch]` a re-subscribe in flight can undo "off" from another window — the choice is read again inside the lock
  - `[low]` `[patch]` a late `GET /devices` answer can overwrite a newer push state — dropped when the state changed meanwhile
  - `[low]` `[patch]` a doubled comment and an unused field — cleaned up

## Design Notes

**Dependency: `web-push` 3.6.7** (settled in AD-74 and `docs/decisions.md` 2026-12-02; checked against npm on 2026-12-04).
- *What it does:* signs the VAPID token and encrypts the payload (RFC 8291/8292).
- *Why not the Node standard library:* `node:crypto` has the primitives but no Web Push, so the hub would own its own encryption code. The project policy is to adopt an existing tool where one fits.
- *Maintenance:* one listed maintainer, at Mozilla; MPL-2.0. 3.6.7 is from 2024-01-16. 4.0.0 came out on 2026-11-06 and is too new to adopt now.
- *Dependencies:* `jws`, `asn1.js`, `http_ece`, `https-proxy-agent`, `minimist`. At build, run `npm audit` and check that `jws` resolves to 4.0.1, the current release.
- *Research:* the e06-probe spike verified local encryption and decryption on this Mac. It did not run `sendNotification`; the e2e does.

**Google sees the page address.** Chromium's `components/push_messaging/app_identifier.h` defines the id passed to the push service as `wp:<origin>#<guid>`. This was read in the source, not captured from traffic.

**Migration order.** The file is `0012-e06-push.sql`: story 3.6 merged without a migration, and 0011 is the last one on the branch.

**Which layout a tap opens.** The payload is fixed at `{v,t,id}`, so the device record in IndexedDB keeps `alerts: "phone" | "desktop"`, set when alerts are turned on. The service worker reads it and falls back to the phone path. The same field records that this device wants alerts.

**In-page alerts follow the core, not the browser.** The browser keeps its subscription after the core has dropped it. Skipping on the browser's word would then leave the device with no alerts at all.

**Rollback.** Revert the merge and restore `~/.agent-hub/backup/hub-pre-0012.db` (an older core refuses the newer schema). Changes since that backup are lost.

## Verification

**Commands (no phone, no Tailscale, no Google):**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check` -- expected: green, `csp:scan` included.
- `npm test` -- expected: green.
- `AGENT_HUB_E2E=1 npx vitest run e2e/src/push.e2e.test.ts e2e/src/remote.e2e.test.ts --no-file-parallelism` -- expected: green, with a fake push service on 127.0.0.1.

**Manual check on the Mac, optional after merge (no phone or Tailscale; uses Google's real service):**
- Restart the core, open the hub in Chrome on `localhost`, turn "Alerts" on, press "Send a test alert", then close every hub window and let an agent wait. This is the first real delivery, and it shows whether Google accepts the `sub` address.

**Needs the phone and Tailscale (story 6.4, not this build):**
- Turning alerts on from the installed `/m/` app at the tailnet address.
- An alert arriving with the app closed, on mobile data and after the phone has been idle (spike fact U4).
- A tap opening the request through the tunnel, and "Already answered" for an answered one.
- A revoked phone getting no further alerts.

## Auto Run Result

Status: built

**Change:** the core sends content-free Web Push itself to devices that turned alerts on; the service worker shows a fixed text and a tap opens the request through the hub.

**Review:** two passes on Opus, 15 findings, all patched (high 1, medium 9, low 5), none rejected or deferred. Follow-up recommended: no.

**Verification (2026-12-04):** build, typecheck, Biome and `contract:check` green; `npm test` 1766 pass; gated `push`, `remote` and `restart-attention` e2e green with a fake push service on 127.0.0.1. `npm audit`: 0 vulnerabilities.

**Residual risks:** Google's real service, the installed phone app and the tailnet address are untested (story 6.4). The Settings switch was not rendered in a real browser.
