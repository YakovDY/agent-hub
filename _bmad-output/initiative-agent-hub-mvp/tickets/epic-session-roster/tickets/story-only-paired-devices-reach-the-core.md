---
id: 2
type: story
title: "Only paired devices reach the core"
parent: epic-session-roster
covers: [R7]
after: [1]
refined: true
hitl: false
risk: high
---

# Only paired devices reach the core

## Description

The Mac sidebar becomes a paired device: the user pairs it from the Mac terminal with a one-time code, it signs in with its device key, and the core refuses every caller without a paired key, loopback included, and cuts off a revoked device at once.

It delivers R7's pairing and authentication part, the command envelope with idempotency, the local admin socket the CLI uses, and the event stream's authenticated socket with its envelope and control frames. Story 3 adds the snapshot, the ring buffer and resume on top of this socket.

## Requirements

1. **Unpaired callers are refused, loopback too** (R7; C8, AD-30)
   **Given** a running core and no token
   **When** a client on `127.0.0.1` calls `GET /api/v1/devices` without `Authorization`, or with a made-up token
   **Then** it gets 401 `unauthenticated`
   **And** a WebSocket on `/api/v1/events` whose first frame carries no valid token is closed with 4401, and one that sends no frame within 5 s is closed with 4408.

2. **The first device is paired from the Mac terminal** (R7; AD-29)
   **Given** a running core and a TTY on stdin and stdout
   **When** the user runs `agent-hub pair`
   **Then** it prints an 8-character code shown as `XXXX-XXXX`, the URL `http://localhost:<apiPort>/pair#code=<code>` and a terminal QR of that URL, obtained over `admin.sock` (mode 0600)
   **And** without a TTY the command exits non-zero and prints no code.

3. **The browser pairs and signs in** (R7; AD-12, AD-30)
   **Given** a fresh code
   **When** the user opens its URL, keeps or edits the device name (default "Mac sidebar") and presses Pair
   **Then** the page creates a non-extractable ECDSA P-256 key, `POST /api/v1/pair` returns the `Device`, the IndexedDB database `agent-hub` store `device` holds `{deviceId, keyPair, name, pairedAt}`, the page gets a token through `auth/challenge` and `auth/token`, and the event socket answers `auth` with `{op: "ready", epoch, seq, replayed}`
   **And** every other connected device receives `device.paired {device}`.

4. **Pairing codes resist guessing** (R7; AD-30)
   **Given** a code
   **When** it is used a second time, used after 5 minutes, or tried wrongly 5 times
   **Then** the core answers `pairing_code_invalid`, `pairing_code_expired` or `pairing_locked` and the code no longer pairs
   **And** more than 10 `pair` or 30 `auth/*` requests a minute get 429 `rate_limited`, and a public key that is not an EC P-256 JWK gets 400 `key_invalid`.

5. **Signed challenge, short-lived token** (R7; AD-30)
   **Given** a paired device
   **When** it signs the UTF-8 string `agent-hub/v1/auth\n{deviceId}\n{nonce}` (P1363, base64url) and calls `auth/token`
   **Then** it gets a token valid 12 h
   **And** a reused or expired nonce gets `nonce_invalid`, a wrong signature `signature_invalid`, an unknown device `device_unknown`
   **And** after a core restart every token is invalid and the web client signs in again without showing the pairing screen.

6. **Revocation is immediate** (R7; C8)
   **Given** two paired devices with open sockets
   **When** one calls `devices.revoke` for the other (or for itself)
   **Then** the revoked device's row and tokens are gone, its sockets close with 4403 at once, `device.revoked {deviceId}` is broadcast
   **And** the revoked web client, on `device_unknown`, deletes its IndexedDB record and shows the pairing screen.

7. **Commands are idempotent** (R7; C7)
   **Given** an accepted `devices.revoke` with `commandId` X
   **When** the same body is sent again with X within 24 h, or a different body with X
   **Then** the first sends back the stored response, the second gets 409 `command_id_reused`
   **And** `devices.createPairingCode` repeated within the code's 5 minutes returns the same code from memory and is never written to `commands` or anywhere in `hub.db`.

8. **Host and Origin checks** (AD-30, AD-13)
   **Given** a running core
   **When** a request carries a `Host` outside `localhost:<apiPort>`, `127.0.0.1:<apiPort>` and the config's `allowedHosts`, or a WebSocket upgrade carries a non-matching `Origin`
   **Then** the request gets 421 `host_not_allowed` and the upgrade is refused
   **And** an HTML request to `127.0.0.1` is redirected to `http://localhost:<apiPort>`.

9. **Socket liveness** (AD-31)
   **Given** an authenticated socket
   **When** 25 s pass, the client sends nothing for 60 s, its token reaches its end, or more than 1 MiB is buffered for it
   **Then** the core sends `{op: "ping"}`, closes with 4408, closes with 4401 (the client signs in again and reconnects), or closes with 4429.

10. **Settings shows devices** (R7; AD-21)
    **Given** a paired sidebar
    **When** the user opens `/settings`
    **Then** it lists the paired devices with the calling one marked from `Device.current`, offers "Pair a device" showing a fresh code and its URL as an SVG QR, and a revoke action per device.

11. **No secret is kept or logged** (C11, C15)
    **Given** a pairing, a sign-in and a revoke have run
    **When** `hub.db` is dumped and the logs are searched for the code, nonce and token strings
    **Then** none is found; devices are stored as public JWK plus RFC 7638 thumbprint only.

12. **Local status** (AD-29)
    **Given** a running core
    **When** the user runs `agent-hub status`
    **Then** it prints version, epoch, ports, counts and health from `GET /admin/v1/status` over `admin.sock`, and exits non-zero when the core is not running.

13. **Verification**
    Contract tests through `fastify.inject` cover each route and each error code of the closed list; a Node WebCrypto test client pairs, signs in and is revoked; `agent-hub pair` runs under a pseudo-TTY in a test; the web API layer parses responses with `@agent-hub/contract`.

## Constraints

- Never read or change tracked files in other folders under `~/Projects/`.
- No session content in logs or the store (C11, AD-18); pairing codes, nonces and tokens live in core memory only.
- The web client holds no hub logic (INV-1): it keeps its own key and token and renders what the core returns; every check above happens in the core.
- The admin socket is never bound to TCP and never proxied (AD-29); no loopback exemption anywhere (C8).
- Tests use a temp `AGENT_HUB_HOME` and offset ports; `~/.claude/settings.json` is not touched (it changes only through `agent-hub install` run by the user).

## Boundaries

- Must not add: snapshot, ring buffer or resume replay (story 3). Until then a `resume` in the `auth` frame is answered with `resync`.
- Must not change: `GET /api/meta` and the static shell, which stay unauthenticated (story 1).
- Must not expose: any admin route over TCP.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md, section Requirements (R7), Constraints (C5, C7, C8, C12)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections API v1 endpoints (command results, limits, host check), Error codes, Event stream (AD-31: client and control frames, close codes), Local admin socket (AD-29), Pairing and authentication (AD-30), Web client (E01 sidebar) (`/pair`, `/settings` devices, key holding), Invariants and decisions (AD-29, AD-30, AD-31)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml, `/api/v1/pair`, `/api/v1/auth/challenge`, `/api/v1/auth/token`, `/api/v1/devices`, `/api/v1/commands/devices.createPairingCode`, `/api/v1/commands/devices.revoke`, schemas `CommandBase`, `CommandAccepted`, `CommandRejected`, `Device`, `PairingCode`, `PublicKeyJwk`, `EventEnvelope`, `ClientFrame`, `ControlFrame`, events `device.paired`, `device.revoked`
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections AD-11, AD-12, AD-13

## Notes

- Assumption: the event bus with `epoch` and `seq` is created here so `device.*` events have a home; story 3 adds the ring buffer and replay.
- High risk: beyond the criteria, a reviewer runs one manual probe — `curl` from the Mac's own shell to three token routes with no header, a forged header and a revoked device's token — and checks all are refused.
