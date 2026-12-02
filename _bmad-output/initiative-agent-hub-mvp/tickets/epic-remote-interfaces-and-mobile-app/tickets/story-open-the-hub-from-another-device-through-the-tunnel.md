---
id: 1
type: story
title: "Open the hub from another device through the tunnel"
parent: epic-remote-interfaces-and-mobile-app
covers: [R1, R4, R6]
after: ['1.2', '1.11', '3.1']
refined: true
hitl: false
risk: high
---

# Open the hub from another device through the tunnel

## Description

A browser on another device reaches the hub through the tunnel's HTTPS name, pairs from a link the Mac shows and then does everything the Mac interface does, while unknown hosts and unpaired requests are refused and doctor checks that the tunnel is private.

It delivers the `remoteOrigin`, `trustForwardedHost` config keys and `agent-hub remote set-origin`, the host guard of AD-71 (remote host from config, `X-Forwarded-Host` only from a loopback peer), `GET /api/meta` `remoteOrigin`, remote pairing links (`devices.createPairingCode target` and `formFactor`, `agent-hub pair --remote`), pairing codes bound to their target origin, `PairRequest.formFactor`, the `devices.origin`/`form_factor` columns and migration, `devices.revoke` closing every path at once (AD-76), the security headers of AD-80, `agent-hub remote setup` (prints only) and doctor's read-only `remote` section (AD-78), and the e2e TLS proxy stand-in with steps 1–4, 6 and 7 of the arch-epic. No Tailscale is installed or needed.

## Requirements

1. **Remote host accepted only from config** (R4; AD-71)
   **Given** `remoteOrigin: https://desk.e2e-tailnet.ts.net` and a TLS proxy on 127.0.0.1 in front of the dev core
   **When** requests arrive with `Host: desk.e2e-tailnet.ts.net` (variant A, with and without an equal `X-Forwarded-Host`), with `Host: 127.0.0.1:<port>` plus `X-Forwarded-Host: desk.e2e-tailnet.ts.net` (variant B), with `Host: evil.example`, with `Host: evil.example` plus `X-Forwarded-Host: desk.e2e-tailnet.ts.net`, with `Host: desk.e2e-tailnet.ts.net` plus a different `X-Forwarded-Host`, with `Host: 127.0.0.1:<port>` plus `X-Forwarded-Host: localhost:<port>` or `evil.example`, and with two `X-Forwarded-Host` headers
   **Then** A and B are served with the remote host as effective host (B gets no redirect to `localhost`) and every other case gets 421 `host_not_allowed`; a WebSocket and a `POST` with `Origin: https://desk.e2e-tailnet.ts.net` are accepted and ones with any other origin (`http://desk…`, `https://evil.example`) refused 421; no response carries an `Access-Control-Allow-Origin` header; with `trustForwardedHost: false` variant B gets 421 and variant A is still served; `set-origin` and config load refuse `http://…`, a path, an IP literal and `localhost`.

2. **No access without pairing** (R4; AD-12)
   **Given** the proxy
   **When** an unpaired client calls the snapshot, a command or the event stream
   **Then** it gets 401 (socket closed), and `Tailscale-User-Login` headers change nothing.

3. **Pair another device from the Mac** (R1; AD-72)
   **Given** a paired Mac interface on `localhost` and `remoteOrigin` set
   **When** the user chooses "Pair a phone or another computer" in Settings (and `agent-hub pair --remote` on the CLI)
   **Then** the QR and text link is `https://desk.e2e-tailnet.ts.net/pair#code=…` (`/m/pair` when `formFactor: phone`), a client pairing through the proxy with `formFactor: phone` is stored `origin: remote, formFactor: phone`, the device list shows its kind, a `remote` code redeemed on `localhost` and a `local` code redeemed through the proxy both get `pairing_code_invalid`, and without `remoteOrigin` the command is refused `remote_origin_unset`.

4. **Full use through the tunnel** (R1)
   **Given** the remote-paired client through the proxy
   **When** it loads the app shell, reads the snapshot, subscribes to events, and approves a sandbox agent's permission request
   **Then** each works as on the Mac, the agent proceeds, and the answer is recorded as a hub answer.

5. **Revoke is immediate** (R4; AD-76)
   **Given** the remote client with an open event stream
   **When** the Mac revokes it
   **Then** its socket closes within 5 s, its token is rejected, and its app shows the pairing page.

6. **Security headers** (R4; AD-80)
   **Given** any response (shell, static file, API, error)
   **Then** it carries the AD-80 `Content-Security-Policy`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`; every `/api/` response is `Cache-Control: no-store`; an artifact response keeps its own `sandbox; default-src 'none'` policy unchanged; and a build-time scan of the built client finds no inline `<script>`, no inline event-handler attribute and no `eval`/`new Function` (the browser check for CSP violations is part of story 4's manual acceptance).

7. **Setup and doctor** (R6; AD-78)
   **Given** `agent-hub remote setup`, and doctor run with fixtures of `tailscale serve status --json` and `tailscale funnel status` (mapping present; mapping missing; a mapping to `hookPort`; Funnel on; unknown shape), with `lsof` output fixtures (loopback only; one `*:` or LAN listener) and with no `tailscale` CLI
   **Then** setup prints the steps and commands without running any; doctor passes the good fixture, fails missing mapping, a mapping to `hookPort` and Funnel on, reports drift on the unknown shape, reports "not set up" without the CLI, and fails on the non-loopback `lsof` fixture; doctor runs no mutating `tailscale` command (asserted by a recording stub).

## Boundaries

- Must not change: the core's bind address (127.0.0.1); E01 pairing rules (single use, 5 min, signed sign-in).
- Must not touch: the user's network settings, Tailscale, any open port; registered client projects.
- Must not include: the phone layout (story 2), push (story 3).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/epic-remote-interfaces-and-mobile-app.md, sections Requirements (R1, R4, R6), Constraints (C1, C2)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md, sections Remote origin, Devices, Request path through the tunnel, Pairing a remote device, Tunnel setup and doctor, End-to-end; AD-71, AD-72, AD-76, AD-78, AD-80
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/contract.yaml, schemas `MetaAdditions`, `DeviceAdditions`, `CreatePairingCodeAdditions`, `x-config-additions`, `x-cli-additions`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md (AD-30 pairing and host guard, AD-35 doctor)
- spike — spikes/e06-probe/README.md, rows 4–7 and 11, open facts U1, U2, U6
