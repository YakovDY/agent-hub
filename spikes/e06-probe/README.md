# Spike: remote origin, PWA and Web Push without a tunnel (2026-12-02)

Goal: settle what the E06 arch-epic needs before building remote interfaces and the phone app (spine AD-12, AD-13, AD-19, AD-21; deferred rows "push path" and "tunnel setup"), using only what can be checked on this Mac **without installing anything system-wide**. Tailscale and WireGuard are not installed (`which tailscale wg` finds nothing; no app in `/Applications`) and were not installed; no network setting changed, no port opened, nothing listened beyond 127.0.0.1. Facts that need the user's Tailscale install are listed separately at the end, each with the design branch the arch-epic takes for either answer.

Setup: Node 26.13.0, OpenSSL 4.1.0, Google Chrome present, the agent-hub worktree at the E02 gate (commit 5968899). `web-push` 3.6.7 (2024-01-16, the long-stable line; 4.0.0 is from 2026-11-06) was installed into the session scratch dir only, never into the repo.

Script: `push-probe.cjs` (run from a folder where `web-push` is installed): generates VAPID keys and a device key pair plus auth secret as a browser would, encrypts `{"id":"att_01J9ZQ","title":"An agent needs attention"}` with `generateRequestDetails`, posts it to a fake push service on 127.0.0.1 that logs what it receives, and decrypts the body with the device's keys (`http_ece`). No real push service was contacted.

## Verified on this Mac

| # | Question | Result |
|---|---|---|
| 1 | What a push service sees of a content-free push (AD-19, RFC 8291) | Headers `ttl`, `urgency`, `topic`, `content-encoding: aes128gcm`, `content-type`, `content-length` (157 bytes for the 55-byte payload) and `authorization: vapid t=<JWT>, k=<VAPID public key>`. The JWT's claims are readable: `aud` (the push service origin), `exp`, `sub` (the contact the hub sets, here `mailto:hub@invalid.example`). The body did not contain the id or the title in plain text. |
| 2 | Does the device get the payload back? | Yes: decrypting with the device's private key and auth secret gave the exact JSON. End-to-end encryption needs no third party besides the push service that only relays ciphertext. |
| 3 | Can the hub send Web Push with no SaaS? | Yes: `web-push` builds the whole request locally (VAPID signing and aes128gcm); the hub posts it straight to the endpoint the browser gave (on Android Chrome an FCM URL). `sendNotification` itself insists on `https:` endpoints, so tests use `generateRequestDetails` plus a fake push service. |
| 4 | Does the core accept a request proxied from a tailnet name? | Not today. `packages/core/src/api/host-guard.ts` answers 421 `host_not_allowed` unless `Host` is `localhost:<apiPort>`, `127.0.0.1:<apiPort>` or an exact entry of `config.allowedHosts` (default `[]`), compared with the port; a WebSocket `Origin` must have its `host` in the same set. A tailnet origin on 443 sends `Host: <name>.ts.net` (no port) and `Origin: https://<name>.ts.net`, so the name must be added to `allowedHosts` as sent. |
| 5 | Is there a redirect that would break a proxy that rewrites Host? | Yes: an HTML `GET` with `Host: 127.0.0.1:<apiPort>` is redirected to `http://localhost:<apiPort>` (the host guard's canonical-origin rule). If `tailscale serve` rewrote `Host` to the backend address, the phone would be bounced to its own localhost. See open fact U2. |
| 6 | Does a device paired on `localhost` carry over to the tailnet origin? | No. The device key lives in IndexedDB (`agent-hub` / `device` / `self`, `packages/web/src/auth/device-store.ts`), which is per origin. Opening the hub on `https://<name>.ts.net`, even on the Mac, is a new device that must pair. |
| 7 | Can an already-paired interface pair another device? | Yes: Settings creates a code with a QR (`devices.createPairingCode`, 8 Crockford characters, 5 min, single use), lists and revokes devices. But the QR URL is built as `http://localhost:<apiPort>/pair#code=…` (`packages/core/src/api/auth/state.ts`), which a phone cannot open; a remote origin needs its own URL in the QR. Typing the code on the phone's `/pair` page works with any origin. |
| 8 | Is the web client already a PWA? | Mostly: `public/manifest.webmanifest` (`display: standalone`, icons 192, 512 and maskable 512), a hand-written `public/sw.js` (app-shell cache, never `/api`, a `notificationclick` handler), registered in production only; `index.html` has `viewport-fit=cover`, theme colour and the manifest link. There is one manifest (one install); no `push` handler; one 720 px breakpoint that only collapses `.split`. |
| 9 | Is there any push path today? | No: E03 notifications are in-page (`packages/web/src/notify/desktop.ts`, AD-57), shown only while a hub window is open; no push table, no VAPID, no `core/api/push`. |
| 10 | Can the e2e suite drive a browser? | No: `e2e/` is vitest against the real core and `claude`, with no browser; web tests run in vitest with a DOM emulation. Phone layout checks are render tests in `packages/web`; installability and real push are manual (hitl). |
| 11 | A TLS-terminating stand-in for `tailscale serve` | Possible without installing anything: OpenSSL 4.1.0 can make a throwaway self-signed certificate, and a Node `https` proxy on 127.0.0.1 can forward to the core with `Host` set as Serve would. It proves the host guard, pairing and WebSocket path; it cannot prove Android installability or a trusted certificate. |

## Desk facts (from the architecture-facts research, Q5; not re-verified here)

- Chrome installs a manifest PWA over HTTPS with name, 192 and 512 icons, `start_url` and `display`. A `*.ts.net` name served by `tailscale serve` gets a Let's Encrypt certificate, so it is a secure, trusted origin on the phone.
- `tailscale serve` shares only within the tailnet; Funnel is the separate public feature and stays off. `serve --bg` survives reboots. Proxying to a local port needs no root.
- Machine and tailnet names appear in public Certificate Transparency logs: the Mac needs a neutral machine name before HTTPS is turned on.
- Only the open-source `tailscaled` runs before login on macOS; the App Store and Standalone apps run after login, like the hub's LaunchAgent.
- The Tailscale coordination server and DERP relays do not see content (WireGuard end to end); what DERP logs is not documented.
- The push service still sees endpoint, timing, size, TTL, Urgency, Topic and the VAPID claims (row 1 confirms the header set).

## Needs the user's Tailscale install (checked in E06's manual acceptance)

| # | Fact | Design branch either way |
|---|---|---|
| U1 | The exact `Host` and `Origin` the core sees behind `tailscale serve --bg https / http://127.0.0.1:47800` (expected: `Host: <name>.<tailnet>.ts.net`, `Origin: https://<name>.<tailnet>.ts.net`, plus `X-Forwarded-For` and `Tailscale-User-*` headers) | The hub learns the remote name from `tailscale status --json` (`Self.DNSName`) or from the user, and adds it to `allowedHosts`; doctor reports the Host the core last saw from a non-loopback proxy. |
| U2 | Whether Serve keeps the client's `Host` or rewrites it to `127.0.0.1:47800` | If kept: nothing more. If rewritten: the host guard takes the remote name from `X-Forwarded-Host` only when the request comes from the loopback proxy and the name is in `allowedHosts`, and the `127.0.0.1` redirect is skipped for it. |
| U3 | Chrome on Android installs the hub from the tailnet name and shows it as a separate app | If not: the phone uses the site in Chrome (all functions work, no Home Screen app); push still works in a Chrome tab. |
| U4 | Web Push from FCM reaches the Android PWA with the app closed, and the tap opens `/attention/<id>` through the tailnet | If the phone's battery saver delays it: the user exempts Chrome from battery optimisation (documented in the setup guide). |
| U5 | The Windows PC reaches the hub through the tailnet in Chrome or Edge and pairs | No design branch: same as the Mac. |
| U6 | `tailscale serve status --json` and `tailscale funnel status` output shapes for doctor | Doctor parses only what it needs and reports unknown shapes as drift, as E01 doctor does. |

## Checked in E06's manual acceptance (2026-12-06)

Tailscale 1.106.4 (Standalone app) on the Mac, the Android phone and a Windows PC in one tailnet; machine name chosen by the user (neutral), random tailnet name kept, HTTPS turned on by the first `tailscale serve`, the tailnet policy's `funnel` node attribute removed (OQ-E06-4: the Mac's `CapMap` no longer lists `funnel`).

| # | Result |
|---|---|
| U1 | Behind `tailscale serve --bg --https=443 http://127.0.0.1:47800` the core receives `Host: <name>.<tailnet>.ts.net` (no port): with `trustForwardedHost: false` every page, API call, WebSocket and pairing through the tailnet is served, so `Host` is in the remote set; browser `POST`s pass the `Origin` check, so `Origin` is `https://<name>.<tailnet>.ts.net`. |
| U2 | Serve keeps the client's `Host`; it does not rewrite it to `127.0.0.1:47800`. The user's `config.json` now has `trustForwardedHost: false` (the code default stays `true` for other tunnels that rewrite `Host`, AD-13). |
| U3 | Chrome on Android installs `/m/` as a separate Home Screen app ("agent-hub mobile"). |
| U4 | With the app closed, an alert arrived through FCM and a tap opened the request over the tailnet; the phone approved over mobile data with Wi-Fi off. |
| U5 | The Windows PC opened the hub through the tailnet, paired as `remote`/`desktop` and approved a permission; DevTools showed no CSP violation on `/` and `/m/`. |
| U6 | `tailscale serve status --json` is `{"TCP":{"443":{"HTTPS":true}},"Web":{"<name>.<tailnet>.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:47800"}}}}}` (`{}` with no config); `tailscale funnel status --json` has the same shape. Doctor parsed both: `remote.*` all pass. |

Revoking the phone from the Mac cut its access and alerts at once; it was then paired again.

Since 2026-12-08 the hub is served on HTTPS port 47843 instead of 443 (DDEV needs 443; `docs/decisions.md`). Checked the same day: `/` and `/m/` answer 200 and `/api/v1/snapshot` 401 through `https://<name>.<tailnet>.ts.net:47843`, so Serve passes `Host: <name>.<tailnet>.ts.net:47843` and the host guard accepts it from `remoteOrigin`; port 443 has no listener.
