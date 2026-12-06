---
title: "E06 Remote interfaces & mobile app — epic technical design"
template: arch-epic
label: "Epic Technical Design"
version: 1.0.0
category: delivery
status: final
created: "2026-12-02"
updated: "2026-12-03"
companions:
  - contract.yaml
sources:
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/epic-remote-interfaces-and-mobile-app.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/research-agent-hub-architecture-facts/research-agent-hub-architecture-facts.md
  - docs/decisions.md
  - spikes/e06-probe/README.md
---

# E06 Remote interfaces & mobile app — epic technical design

## Table of Contents

- [Context and inherited spine](#context-and-inherited-spine) — epic, OKR bands, invariants, binding AD-n
- [Codebase grounding](#codebase-grounding) — what E01–E03 provide; e06-probe facts
- [Story seam contracts](#story-seam-contracts) — remote origin, devices, push, phone entry, config
- [Data schema and migrations](#data-schema-and-migrations) — `devices` columns, `push_subscriptions`, metric column
- [Component and state flows](#component-and-state-flows) — request path, pairing, push, phone layout, link health, doctor, gates
- [Invariants and decisions](#invariants-and-decisions) — AD-71…AD-81
- [Stack](#stack) — one new dependency
- [Spine impact and deferred](#spine-impact-and-deferred) — settled deferred rows, updates, slicing
- [Open questions](#open-questions) — what needs the user
- [Assumptions](#assumptions) — guesses to confirm
- [Review notes](#review-notes) — low findings of the 2026-12-03 architecture review

## Context and inherited spine

Designs [E06 Remote interfaces & mobile app](../epic-remote-interfaces-and-mobile-app.md) (R1–R7, C1–C7) under the final [architecture spine](../../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md) and the final arch-epics of [E01](../../epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md), [E02](../../epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md), [E03](../../epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md) and [E04](../../epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md). API v1 is extended additively in the companion [contract.yaml](contract.yaml). No epic PRD and no UX epic exist (epic Notes). The spine's deferred rows "push path" and "tunnel setup" are settled in [Spine impact and deferred](#spine-impact-and-deferred) from the [e06-probe spike](../../../../../spikes/e06-probe/README.md); facts the spike could not check without Tailscale (U1–U6) are designed for both answers.

| Target | Passable | Where E06 meets it |
|---|---|---|
| OKR-1 away from the desk (answers given in the hub) | ≥80% over a working week | Remote and phone answers count as hub answers and carry `deviceKind` (AD-79) |
| OKR-2 away from the desk (median wait to answer) | ≤5 min | Content-free Web Push at `attention.opened`, also with the app closed (AD-74); the weekly read splits waits by desk and remote (AD-79) |
| Hub state is fresh (OKR-4) on the phone | ≤5 s | Same event stream through the tunnel; a phone returning to the foreground pings at once instead of waiting 60 s (AD-77) |
| Counter-metric: hub load | ≤5% of one core | One push request per opened attention request per subscribed device; no polling added |

Invariants, by handle: one core, interfaces as clients (INV-1); first answer wins (INV-2, phone answers race like any other); private links only (INV-3, the core of this epic); sessions stay isolated (INV-4); client projects untouched (INV-5); agents never depend on the hub (INV-6: a dead tunnel changes nothing for agents).

Binding spine decisions, cited and not re-derived: API v1 (AD-11); paired device keys (AD-12); loopback only, tunnel terminates TLS (AD-13); metadata-only store (AD-18); content-free push (AD-19, push path settled here); no content between sessions (AD-20); one web client, phone entry point (AD-21); core-recorded metrics (AD-22). From E01: host guard and pairing (AD-30), event stream and stale rule (AD-31, decisions.md 2026-12-01), store (AD-32), metrics (AD-33), doctor (AD-35). From E02: answer origin (AD-46). From E03: attention requests (AD-50), in-page desktop notifications (AD-57).

User decisions in force: UQ-1 Tailscale with `tailscale serve`, neutral machine name, never Funnel; UQ-2 Android, PWA from Chrome; UQ-7 content-free Web Push through Google's service accepted (docs/decisions.md 2026-12-01).

## Codebase grounding

What E01–E03 already provide (worktree at commit 5968899):

- **Binding and host guard:** the API listens on `127.0.0.1:<apiPort>` only (`packages/core/src/main.ts`). `packages/core/src/api/host-guard.ts` refuses with 421 any `Host` other than `localhost:<port>`, `127.0.0.1:<port>` or an exact `config.allowedHosts` entry (default `[]`), checks a WebSocket `Origin` against the same set, and redirects an HTML `GET` on `127.0.0.1` to `localhost`.
- **Pairing:** `POST /api/v1/pair`, `/auth/challenge`, `/auth/token` (`api/auth-routes.ts`); `devices.createPairingCode` and `devices.revoke` (`api/commands.ts`); `GET /api/v1/devices`; Settings shows a code and QR and lists and revokes devices; `agent-hub pair` prints a code over `admin.sock`. The QR URL is fixed to `http://localhost:<apiPort>/pair#code=…` (`api/auth/state.ts`). The device key is a non-extractable ECDSA P-256 key in IndexedDB per origin; tokens (12 h) live in core memory and page memory.
- **PWA:** one `manifest.webmanifest` (standalone, 192/512/maskable icons), a hand-written `public/sw.js` (shell cache, `notificationclick`), registered in production builds. One 720 px breakpoint. No security headers besides `cache-control`.
- **Notifications:** in-page only (`packages/web/src/notify/desktop.ts`), title "An agent needs you", body `<project> · <kind>`, tag = attention id, opt-in in IndexedDB. No push.
- **Metrics:** `metric_events` with `origin` (`hub` \| `elsewhere`) for `answer.*` (`domain/metrics/answers.ts`, AD-46); `commands.device_id` records which device sent each command.
- **e2e:** vitest against the real core and `claude`, no browser; web tests are vitest render tests.

From the e06-probe spike: a Web Push built locally with `web-push` and VAPID shows the push service only headers (`ttl`, `urgency`, `topic`, VAPID JWT with `aud`, `exp`, `sub`) and ciphertext; the device decrypts the exact payload. A tailnet origin needs its name in the host set, a device paired on `localhost` does not carry over to the tailnet origin, and the QR URL must name the remote origin.

## Story seam contracts

The machine-readable additions are the companion [contract.yaml](contract.yaml). At build time `packages/contract/src/v1/remote.ts` and additions to `devices.ts`, `commands.ts`, `events.ts`, `metrics.ts` and `errors.ts` become the source of truth; `contract:check` must stay green (additive only).

### Remote origin (AD-71)

| Config key | Default | Meaning |
|---|---|---|
| `remoteOrigin` | `null` | The tunnel's HTTPS origin, e.g. `https://desk.<tailnet>.ts.net`; its `URL.host` (the default `:443` omitted, any other port kept) joins the remote host set; set by `agent-hub remote set-origin` or by hand. Config load and `set-origin` refuse anything but `https:` with no path, query, fragment or user info, and refuse a loopback name or an IP literal as host |
| `allowedHosts` | `[]` | Unchanged (E01); still accepted for other private tunnels |
| `trustForwardedHost` | `true` | Accept `X-Forwarded-Host` on a loopback `Host` only as AD-71 says; set `false` once U2 shows Serve keeps `Host` |
| `pushEnabled` | `true` | Web Push on for subscribed devices |
| `pushTtlSec` | `3600` | TTL header of attention pushes |
| `pushDelayMs` | `3000` | An attention request must stay open this long before a push goes |
| `pushEndpointHosts` | the browser push services: `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com` | Hosts a subscription endpoint may name (AD-74); the e2e config adds `127.0.0.1` |

`GET /api/meta` gains `remoteOrigin` (string or null) so an interface can build pairing links.

### Devices (AD-72, AD-79)

`Device` gains `origin` (`local` \| `remote`, from the request host at pairing) and `formFactor` (`desktop` \| `phone`, declared by the client at pairing: the phone entry point sends `phone`), and `kind` derived as `desk` (local) \| `remote` (remote desktop) \| `phone`. `devices.createPairingCode` gains optional `target` (`local` default \| `remote`) and `formFactor`; its result `url` is `<remoteOrigin>/pair#code=…` (`/m/pair#code=…` for `phone`) for `remote` (rejected `remote_origin_unset` without `remoteOrigin`). A code is bound to its target: `POST /api/v1/pair` accepts a `remote` code only on the remote effective host and a `local` code only on a loopback host, and answers a mismatch exactly like an unknown code (`pairing_code_invalid`, counted by the rate limit). `PairRequest` gains optional `formFactor`, accepted from story 1 on so story 2 needs no core change. `agent-hub pair --remote` prints the remote URL and QR.

### Push (AD-74, AD-75)

- `GET /api/v1/push/key` → `{vapidPublicKey}` (base64url, the application server key).
- Commands `push.subscribe {subscription: {endpoint, keys: {p256dh, auth}}}` (endpoint must be `https:` on a host matching `pushEndpointHosts`, else `push_endpoint_invalid`; one subscription per device, replacing the previous) and `push.unsubscribe {}`; `push.test {}` sends one generic push to the calling device.
- `Device` gains `push` (`on` \| `off`), shown in Settings.
- Push payload (encrypted, aes128gcm): `{"v":1,"t":"attention","id":"att_…"}`, padded with trailing spaces to exactly 128 bytes of plaintext before encryption (`JSON.parse` ignores them; `web-push` 3.6.7 has no padding option); the notification title is fixed in the service worker ("An agent needs attention") with no body; the tag is the id.
- Events: `device.updated` (push or kind changed).

### Phone entry point (AD-73)

Paths under `/m/` serve the phone layout: `/m/` (attention first, then sessions), `/m/s/<sessionId>` (conversation, composer, interrupt), `/m/a/<attentionId>` (one request), `/m/pair`, `/m/settings`. A second manifest `/m/manifest.webmanifest` (`id: /m/`, `start_url: /m/`, `scope: /m/`, `display: standalone`, name "agent-hub mobile") makes it a separate Home Screen app; the desktop manifest gets `id: /` and `scope: /`. The one service worker at `/sw.js` (scope `/`) serves both.

## Data schema and migrations

One migration per story, numbered at merge (`NNNN-e06-*.sql`):

| Story | Migration | Change |
|---|---|---|
| S1 | `e06-devices` | `ALTER TABLE devices ADD COLUMN origin TEXT NOT NULL DEFAULT 'local'`; `ADD COLUMN form_factor TEXT NOT NULL DEFAULT 'desktop'` |
| S3 | `e06-push` | `CREATE TABLE push_subscriptions (device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL, last_ok_at INTEGER, failures INTEGER NOT NULL DEFAULT 0) STRICT` |
| S4 | `e06-metrics` | `ALTER TABLE metric_events ADD COLUMN device_kind TEXT` (`desk` \| `remote` \| `phone`, null for answers given outside the hub) |

The VAPID key pair is not in the database: `~/.agent-hub/vapid.json` (mode 0600, directory 0700), created at first start, never logged. Push endpoints are device addresses at the push service, not session content (AD-18 holds); they are deleted on unsubscribe, revoke (cascade) and a 404/410 answer.

## Component and state flows

### Request path through the tunnel (AD-71)

```mermaid
flowchart LR
  P[Phone / PC browser] -- WireGuard, tailnet only --> TS[tailscale serve on the Mac<br/>TLS for desk.tailnet.ts.net]
  TS -- http://127.0.0.1:47800 --> HG[host guard]
  HG --> API[API v1 + static client]
  API -- Bearer token per device --> CORE[core domains]
```

Host guard order (amended 2026-12-03 by review: as first written, step 1 matched a loopback `Host` before the forwarded branch was reached, so variant B was served as loopback, redirected to `localhost` and paired as `local`). The *remote set* is the `remoteOrigin` host plus `allowedHosts`; the *loopback set* is `localhost:<port>` and `127.0.0.1:<port>`.

1. More than one `X-Forwarded-Host` header, or a value with a comma → 421.
2. `Host` in the remote set → effective host = `Host`. An `X-Forwarded-Host`, if present, must equal it (Serve may send both, U1), else 421.
3. `Host` in the loopback set with an `X-Forwarded-Host` → effective host = `X-Forwarded-Host` only when `trustForwardedHost` is on, the TCP peer is loopback and the value is in the remote set; otherwise 421 (a loopback name in `X-Forwarded-Host` is never accepted).
4. `Host` in the loopback set, no `X-Forwarded-Host` → effective host = `Host` (local).
5. Anything else → 421.

The `127.0.0.1` → `localhost` redirect applies only when the effective host is `127.0.0.1:<port>` (step 4). Every request that carries an `Origin` header (WebSocket upgrades and every non-GET route, the unauthenticated `pair` and `auth/*` routes included) must name exactly the effective origin: `https://<effective host>` for a remote effective host, `http://<effective host>` for a loopback one; otherwise 421. The core never sends CORS headers. Identity headers from Tailscale (`Tailscale-User-*`) are ignored (AD-13). Because `tailscale serve` connects from loopback, the peer check only keeps a future non-loopback bind from widening trust; any local process can still claim the remote host, which gains it nothing (it still needs a device token) beyond pairing a device labelled `remote`.

### Pairing a remote device (AD-72)

On the Mac (local origin), Settings → "Pair a phone or another computer" creates a code with `target: remote`; the QR holds `https://desk.<tailnet>.ts.net/m/pair#code=K7QM-2XRT` (phone) or `/pair#code=…` (PC). The device opens it over the tailnet, creates its key, posts `{publicKey, name, code, formFactor}`; the core accepts the code because it was made for `remote` and the effective host is the remote host, and stores `origin: remote`. A device can also pair by typing the code. The Mac opening the tailnet name is a separate `remote` device (IndexedDB is per origin).

### Push (AD-74)

```mermaid
sequenceDiagram
  participant D as domain/attention
  participant P as core/api/push
  participant F as FCM (Google)
  participant SW as phone service worker
  participant UI as phone app
  D->>P: attention.opened(id)
  P->>F: POST endpoint (VAPID, aes128gcm {v,t,id}, TTL 3600, Urgency high)
  F->>SW: push
  SW->>SW: showNotification("An agent needs attention", tag=id)
  SW-->>UI: notificationclick → open /m/a/<id>
  UI->>P: sign in with device key, GET request over the tunnel
```

What the push service (Google's FCM for Android Chrome) can learn: the endpoint (tied to the phone's Chrome install and Google account), the Mac's public IP address (the core posts directly), the time of every push (when agents wait), the constant ciphertext size, TTL, `Urgency` and the VAPID claims (`aud`, `exp`, the neutral `sub`). It cannot read the id or the type (encrypted, constant size). UQ-7 accepted this.

Rules: one push per opened request per subscribed device, sent only after the request has stayed open for `pushDelayMs` (default 3000 ms, so requests answered at once in PhpStorm send nothing); never for requests resolved before the delay; failures retried once after 30 s (unit-tested with a fake clock), 404/410 delete the subscription, other failures count `failures` and doctor reports a subscription failing for a day. The in-page notifier (AD-57) skips a request when this device holds a push subscription, so one device never shows two alerts. When a page of the app is open and sees `attention.resolved`, it closes the notification with that tag (`registration.getNotifications({tag})`); a resolved request's notification still on the lock screen opens a page that says it was answered. No push is sent on resolve (Chrome requires every push to show a notification), so with every page of the app closed an answered request's alert stays until it is tapped or dismissed; epic R3 is worded to match. The service worker's `push` and `notificationclick` handlers live in a module that `sw.js` imports and that vitest drives with a fake `self`, `registration` and `clients`, since the e2e has no browser.

### Phone layout (AD-73)

One column, bottom tab bar: **Attention** (open requests, newest first, `AttentionCard` reused with touch targets ≥44 px), **Sessions** (roster rows with status, project colour, waiting badge; tap opens the conversation), **Settings** (devices, alerts on/off, link state). The conversation view reuses the E02 renderer and composer, with interrupt in the header. Launch, history, artifacts and metrics stay desktop-only in the phone entry (a link opens the desktop layout in the same app). The layout is chosen by entry path, not by width; the desktop layout keeps its 720 px collapse.

### Link health (AD-77)

The stale rule stays (60 s without a frame → `stale` + ping; 10 s more → reconnect with resume). The phone also pings at once on `visibilitychange` to visible and on `online`. While stale or reconnecting, a banner shows "Hub unreachable — last update <time>", rows are greyed and answer buttons are disabled; a command already sent is retried with the same `commandId` after reconnect, so a double tap or retry acts once (E01 idempotency). A `401` after a core restart re-signs with the device key without user action.

### Tunnel setup and doctor (AD-78)

`agent-hub remote setup` prints the steps and the exact commands, never runs them: install Tailscale (Standalone app), set the machine name, turn on HTTPS in the admin console, `tailscale serve --bg --https=443 http://127.0.0.1:<apiPort>`, then `agent-hub remote set-origin https://<name>.<tailnet>.ts.net`. Doctor's new `remote` section (read-only commands only): Tailscale CLI found; `tailscale serve status --json` maps 443 of `Self.DNSName` to `http://127.0.0.1:<apiPort>` (pass) or not (fail), and fails if any serve mapping targets `hookPort` (the hook ingress must never be reachable from the tailnet); `tailscale funnel status` shows no Funnel on any port of this machine (Funnel on → fail); `remoteOrigin` equals `https://<Self.DNSName without dot>`; the core's listening sockets are loopback only (`lsof -iTCP -sTCP:LISTEN -a -p <pid>`, parsed by a function tested on recorded output fixtures); the machine name contains no configured project name (warn). Unknown output shapes report drift (U6). The hub never calls `tailscale funnel` or any mutating `serve` command.

### End-to-end (AD-81)

`run-e06.ts` without Tailscale: a TLS proxy on 127.0.0.1 with a throwaway self-signed certificate (generated per run in a temp dir) forwards to a dev core with `Host: desk.e2e-tailnet.ts.net` (variant A) or rewrites `Host` to `127.0.0.1:<port>` with `X-Forwarded-Host` (variant B); a fake push service on 127.0.0.1 captures pushes; it serves HTTPS with the same per-run certificate, and the dev core starts with `NODE_EXTRA_CA_CERTS` naming that certificate and with `127.0.0.1` added to `pushEndpointHosts`, so the core's real sender (not the test) posts to it through the normal `https:` check. Steps: (1) unknown Host → 421, a loopback `Host` with an `X-Forwarded-Host` outside the remote set → 421, a mismatched `Origin` on a `POST` → 421; (2) unpaired request → 401; (3) remote pairing with `target: remote` through the proxy, device stored `origin: remote, formFactor: phone`; a `local` code redeemed through the proxy and a `remote` code redeemed on `localhost` → `pairing_code_invalid`; (4) snapshot and event stream through the proxy; (5) a sandbox agent's permission request → one push captured within 5 s, decrypted with the test subscription keys to `{v,t,id}` only, with no project name, path or tool text anywhere in headers or body; (6) approve through the proxy, agent proceeds; replayed approve with the same `commandId` acts once; (7) revoke → the device's socket closes within 5 s and the next attention sends no push; (8) weekly read shows the phone approval with `deviceKind: phone`. Phone layout tests are vitest render tests at 390×844. The real tailnet, install and phone push are the manual acceptance (U1–U6).

## Invariants and decisions

### AD-71 — One configured remote origin; the host guard trusts nothing else
- **Binds:** E06, all
- **Prevents:** DNS rebinding through the tunnel name; a proxy header letting a local process pose as a remote host; tunnel identity replacing device keys.
- **Rule:** The core accepts a remote host only from `remoteOrigin` (validated: `https:`, origin only, not a loopback name or IP) or `allowedHosts`. `X-Forwarded-Host` is evaluated before the loopback match: on a remote `Host` it must equal it; on a loopback `Host` it counts only from a loopback peer, only while `trustForwardedHost` is on and only when its value is in the remote set, else 421 (U2 branch; [Request path](#request-path-through-the-tunnel-ad-71) gives the order). A request carrying `Origin` must name the effective origin exactly; no CORS headers are sent. Tailscale identity headers are never read. The core still binds 127.0.0.1 only.

### AD-72 — Remote devices pair per origin, from a paired interface, with a remote link
- **Binds:** E06
- **Prevents:** a QR that a phone cannot open; a device that silently shares another origin's key; pairing without a person at a paired screen.
- **Rule:** Pairing codes stay single use, 5 min, created only by a paired device or `agent-hub pair`; a `remote` code's link names `remoteOrigin`, and a code is redeemable only on its target's origin (a mismatch looks like an unknown code). Each origin pairs its own device; the device records `origin` from the effective host and `formFactor` from the client. All devices keep equal rights (spine AD-12).

### AD-73 — The phone is a second entry point and a second installable app of the same client
- **Binds:** E06, E05
- **Prevents:** a second codebase; a desktop layout squeezed onto a phone; phone logic the desktop lacks (INV-1).
- **Rule:** `/m/` is the phone entry with its own manifest (`id`, `scope`, `start_url` `/m/`) and layout over the same stores, API client and components; the layout is chosen by path, never by width. Strings come from the same place as the desktop (FB-1 translates both at once).

### AD-74 — Push path: standard Web Push from the core, content-free, VAPID keys owned by the hub
- **Binds:** E06, E03
- **Prevents:** session content at Google's push service; a third-party push SaaS; double alerts.
- **Rule:** The core sends RFC 8030/8291/8292 Web Push itself (`web-push` library) straight to each subscription endpoint. The payload is `{v, t, id}` padded to a fixed size; the title is fixed text in the service worker; no body, no `topic` header; VAPID `sub` is a non-identifying `mailto:` address. A push goes only for an attention request still open after `pushDelayMs`. A subscription endpoint must be `https:` on a host in `pushEndpointHosts`, so a paired device cannot make the core post to arbitrary or LAN addresses. A device with a push subscription gets no in-page notification for the same request.

### AD-75 — Push subscriptions belong to a device and die with it
- **Binds:** E06
- **Prevents:** a lost phone still getting alerts; dead endpoints retried forever.
- **Rule:** One subscription per device, in `push_subscriptions` with `ON DELETE CASCADE`; revoke, unsubscribe and a 404/410 answer delete it. The VAPID private key stays in `~/.agent-hub/vapid.json` (0600); rotating it drops every subscription and devices re-subscribe on next open.

### AD-76 — Revoke is immediate on every path
- **Binds:** E06, E01
- **Prevents:** a revoked phone keeping a live stream, a valid token or alerts.
- **Rule:** `devices.revoke` deletes the key, invalidates the device's tokens, closes its sockets and deletes its push subscription in one transaction, then emits `device.revoked`; a revoked device's next request gets 401 and its app shows the pairing page.

### AD-77 — A remote interface never shows old state as live
- **Binds:** E06, E05
- **Prevents:** the user approving from a stale screen; a phone that wakes and waits 60 s to notice a dead link.
- **Rule:** The E01 stale rule holds on every device; the phone also pings on becoming visible or online; while not live, answers are disabled and a banner names the last update time; retries reuse the `commandId`.

### AD-78 — The hub checks the tunnel, the user sets it up
- **Binds:** E06
- **Prevents:** the hub turning on Funnel or opening a port; a silent misconfiguration exposing the hub.
- **Rule:** The hub only prints setup commands and runs read-only Tailscale commands in doctor; Funnel on any port of the machine fails doctor; a non-loopback listening socket of the core fails doctor. Any other tunnel that terminates TLS on the Mac and proxies to loopback works by setting `remoteOrigin` (AD-13), without doctor's Tailscale checks.

### AD-79 — Device kind is recorded with every hub answer
- **Binds:** E06, all
- **Prevents:** OKR-1/OKR-2 readings that cannot tell desk from away.
- **Rule:** `answer.*` metrics with `origin hub` and attention wait ends record the answering device's `kind` in `metric_events.device_kind`; the weekly read adds `byDeviceKind` counts for OKR-1 and the OKR-2 median per `desk` and `away` (`remote` + `phone`).

### AD-80 — Security headers on every response
- **Binds:** E06, all
- **Prevents:** script injection or framing of a page now reachable from other devices.
- **Rule:** Every response carries `Content-Security-Policy: default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`; `/sw.js` and manifests are `no-cache`; every `/api/` response is `Cache-Control: no-store`, so session content never lands in a phone's HTTP cache. A route that already sets a stricter CSP keeps it: the E02 artifact route's `sandbox; default-src 'none'` is never replaced or merged away (agent-written HTML must not run on the hub's origin). The built client needs no inline script and no `eval`, which a build-time scan of `dist/` proves. HSTS is left to the TLS terminator.
- *2026-12-07: amended by E05 AD-84 (PixiJS `Function` allowlist in `meadow-pixi*` chunks only; `eval` still forbidden).*

### AD-81 — E06 end-to-end runs with a local TLS proxy and a fake push service
- **Binds:** E06
- **Prevents:** a gate that needs Tailscale or Google to pass; a gate that never touches the remote path.
- **Rule:** `npm run e2e` runs the E06 steps of [End-to-end](#end-to-end-ad-81) in both Host variants; the real tailnet, phone install and FCM delivery are checked once in the user's manual acceptance.

## Stack

| Dependency | Version | Why |
|---|---|---|
| `web-push` (core) | 3.6.7 pinned in the lockfile | VAPID and aes128gcm Web Push without a SaaS; the long-stable line (4.0.0 is from 2026-11-06, too new to adopt now); its deps (`http_ece`, `jws`, `asn1.js`, `https-proxy-agent`) are reviewed at build |

No web dependency: the Push API and service worker are used directly.

## Spine impact and deferred

**Spine deferred rows owned by E06, settled:**

| Deferred row | Settled |
|---|---|
| Push path | Standard Web Push from the core with the hub's VAPID keys straight to the browser's push service (on Android: FCM), content-free payload `{v,t,id}`, no SaaS (AD-74, AD-75) |
| Tunnel setup | The user installs Tailscale and runs `tailscale serve` from the hub's printed steps; the hub stores `remoteOrigin` and checks the setup read-only in doctor; Funnel fails doctor (AD-71, AD-78) |

**Spine updates to register** (applied to the spine 2026-12-03 by the architecture review):

1. AD-13: add "the core accepts the tunnel's host only from `remoteOrigin` or `allowedHosts`, and `X-Forwarded-Host` only from a loopback peer (E06 AD-71)".
2. AD-19: "Which push path the phone uses is settled in E06" → "standard Web Push from the core with the hub's VAPID keys (E06 AD-74)".
3. AD-21: the phone entry point is `/m/` with its own manifest (E06 AD-73).
4. Explicitly deferred decisions: mark "push path" and "tunnel setup" settled.

**E01–E03 impacts** (additive, owned by E06 stories): E01 host guard (AD-71), pairing link and device columns (AD-72), doctor `remote` section (AD-78), security headers (AD-80), metrics column (AD-79); E03 AD-57: in-page notifications skip requests a push covers on that device (AD-74).

### Suggested story slicing (vertical, for the PO)

| # | Slice | Delivers | After |
|---|---|---|---|
| S1 | Open the hub from another device through the tunnel | `remoteOrigin` config and `set-origin`, host guard AD-71, remote pairing link and device columns, security headers, `remote setup` and doctor `remote`, TLS-proxy e2e steps 1–4 and 6–7 for the desktop client | E01 pairing, E03 S1 |
| S2 | Use the hub from the phone | `/m/` entry, manifest, phone layout (attention, sessions, conversation, settings), link health on the phone, render tests | S1, E02 S1, E03 S3 |
| S3 | Phone alerts without session content | VAPID keys, `push_subscriptions`, `push.*` commands, push sender with delay and failure rules, service worker `push`, alerts toggle, revoke cascade, e2e step 5 and fake push service | S2 |
| S4 | Away-from-desk measures and the E06 gate | `device_kind` metric and weekly split, `run-e06.ts` complete, manual acceptance through the real tailnet on the phone and the PC | S3, E04 S4 |

S1 → S2 → S3 → S4 form one serial lane (shared host guard, client entry and service worker).

### Deferred to `bmad-build`

- File layout of the phone components and the push module.
- The phone app's icon variant and name text.
- Exact banner and empty-state wording (FB-1 translates later).

## Open questions

- **OQ-E06-1 — Machine name** (user, before `tailscale serve`). The machine name and the tailnet DNS name are public in certificate logs. Recommendation: a neutral name such as `desk`, and keep Tailscale's random tailnet name (`tail1234.ts.net`) rather than a custom one carrying a person's or client's name.
- **OQ-E06-2 — Mac Tailscale variant** (user, at install). Recommendation: the Standalone app from tailscale.com (runs after login like the hub's LaunchAgent); `tailscaled` only if the user wants access before login.
- **OQ-E06-3 — Push on the Mac too** (user; revisits E03 OQ-E03-2). Recommendation: allow the same per-device opt-in on the Mac's Chrome PWA, so alerts arrive with every hub window closed; built either way, off until the user turns it on.
- **OQ-E06-4 — Funnel elsewhere on the tailnet** (user). Doctor fails on Funnel on this machine; Funnel on other machines of the tailnet is not the hub's concern. Recommendation: keep Funnel off for the whole tailnet via the ACL `nodeAttrs` (no `funnel` attribute).
- **OQ-E06-5 — Self-hosted WireGuard instead** (user; AGENTS.md allows it). Not built: it needs an open UDP port on the router and a private CA certificate trusted on the phone for a PWA. Recommendation: stay with Tailscale (UQ-1); AD-13 keeps the switch possible later.

## Assumptions

- [ASSUMPTION: `tailscale serve` keeps the client's `Host` (U1/U2); if not, AD-71's forwarded-host branch covers it]
- [ASSUMPTION: Chrome on Android installs two PWAs from one origin with different `id` and `scope` (`/` and `/m/`); if it installs only one, the phone uses the `/m/` app and opens the desktop layout in Chrome when needed]
- [ASSUMPTION: FCM accepts a VAPID `sub` of `mailto:agent-hub@localhost.invalid`; if refused, the user gives a neutral address]
- [ASSUMPTION: `pushDelayMs` 3 s does not hurt OKR-2 (waits are measured in minutes)]
- [ASSUMPTION: the Windows PC uses Chrome or Edge on the same tailnet]

## Review notes

Architecture review, 2026-12-03 (one pass, headless). High and medium findings were fixed in place above, in [contract.yaml](contract.yaml), the stories and the epic: host-guard order (high: the loopback match short-circuited the forwarded branch), `X-Forwarded-Host` equal to a remote `Host`, `Origin` checks on every request, `remoteOrigin` validation, pairing codes bound to their target origin, a push endpoint host allowlist and an HTTPS fake push service that the core's real sender posts to, AD-80 keeping the artifact route's sandbox CSP and adding `no-store` on `/api/`, a browserless CSP check, doctor failing on a serve mapping to `hookPort`, `PairRequest.formFactor` moved into story 1, service worker handlers testable without a browser, and epic R3 aligned with no push on resolve. Low findings, left for build or later:

- **L1 — Pairing lock-out from the tailnet.** The `pair` rate limit and `pairing_locked` are global (every tunnelled request arrives from 127.0.0.1), so any tailnet device could keep pairing locked. It is the user's own tailnet; accept, and keep `agent-hub pair` over `admin.sock` usable while locked.
- **L2 — Push lands on the phone entry.** `notificationclick` opens `/m/a/<id>`; a Mac subscription (OQ-E06-3) should open the desktop route. Store the subscribing entry (`/` or `/m/`) in the service worker's IndexedDB at subscribe time.
- **L3 — Lost push means no alert.** A device with a subscription skips the in-page alert; when FCM is down or delayed, an open hub window on that device shows nothing. Acceptable for the MVP; revisit if the manual acceptance shows delays.
- **L4 — HSTS.** `tailscale serve` is not known to send HSTS; harmless while the user opens only `https://` links and the installed app's `start_url`, so the core does not add it.
- **L5 — Story 1 size.** Story 1 carries the host guard, pairing, revoke, headers, setup and doctor; it stays one story because every part gates the first remote request, and `plan_checkpoint` keeps it reviewed. The builder may land doctor and setup as a separate commit within the story.
- **L6 — `kind` is client-declared.** `formFactor` comes from the client, so a desktop can pair as `phone`; it only shifts the OKR split (one user), not rights.
- **L7 — The peer-loopback check is defence in depth only.** Every tunnelled request arrives from 127.0.0.1, so it never separates the proxy from another local process; the request path says so.
