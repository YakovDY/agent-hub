---
id: 3
type: story
title: "Phone alerts without session content"
parent: epic-remote-interfaces-and-mobile-app
covers: [R3, R4]
after: [2, '3.5']
refined: true
hitl: false
risk: high
---

# Phone alerts without session content

## Description

A device that turns alerts on gets a push when an agent waits for the user, even with the app closed; the push carries only an opaque id and a fixed title, opening it shows the request fetched through the tunnel, and a revoked device gets no more alerts.

It delivers the hub's VAPID key pair (`~/.agent-hub/vapid.json`, 0600), `web-push` 3.6.7 pinned in core, `GET /api/v1/push/key`, the `push.subscribe`, `push.unsubscribe` and `push.test` commands, the `push_subscriptions` table and migration with revoke cascade (AD-75), the push sender on `attention.opened` with `pushDelayMs`, TTL, failure and 404/410 rules (AD-74), the service worker `push` handler and the notification close on `attention.resolved`, the in-page notifier skipping requests a push covers, the "Alerts" switch in both layouts' Settings, `device.updated`, and e2e step 5 with a fake push service.

## Requirements

1. **Subscribe and unsubscribe** (R3; AD-75)
   **Given** a paired device
   **When** it turns alerts on (`PushManager.subscribe` with the key from `/push/key`, then `push.subscribe`), subscribes again, then turns alerts off
   **Then** one row exists per device (the second replaces the first), `Device.push` follows, `device.updated` is emitted, and a non-https endpoint or one whose host is not in `pushEndpointHosts` (e.g. `https://192.168.1.10/`) is refused `push_endpoint_invalid`.

2. **Content-free push** (R3; AD-74, AD-19)
   **Given** a subscribed test device whose endpoint is an HTTPS fake push service on 127.0.0.1 (per-run self-signed certificate passed to the dev core with `NODE_EXTRA_CA_CERTS`, `127.0.0.1` added to `pushEndpointHosts`), so the core's own sender posts to it
   **When** a sandbox agent's permission request stays open past `pushDelayMs`
   **Then** exactly one push reaches the fake service within 5 s; no header or body byte contains the project name, project path, session id, tool name or prompt text; there is no `topic` header; the body decrypts with the test keys to `{"v":1,"t":"attention","id":"att_…"}` padded with spaces to exactly 128 bytes (an `attention` and a `test` push have the same ciphertext length); and a request answered before `pushDelayMs` sends nothing.

3. **Opening the alert** (R3)
   **Given** the service worker's push module, driven in vitest with a fake `self`, `registration` and `clients` (no browser in the e2e)
   **When** a push arrives and its notification is tapped
   **Then** it shows "An agent needs attention" with no body and tag = id, focuses or opens `/m/a/<id>`, and the page signs in with the device key and fetches the request; a request already resolved shows "Already answered".

4. **One alert per device** (R3; AD-74)
   **Given** a device with a push subscription and an open window
   **When** a request opens
   **Then** the in-page notifier (AD-57) does not show its own notification for it; a device without a subscription keeps the E03 behaviour.

5. **Failures and revoke** (R4; AD-75, AD-76)
   **Given** subscriptions on two devices
   **When** the fake service answers 410 for one, 500 twice for the other, and then the other device is revoked
   **Then** the 410 subscription is deleted, the 500 one is retried once after 30 s (a unit test with a fake clock) and its `failures` count rises, and after revoke its row is gone and the next request sends no push to it.

6. **Test push** (R3)
   **When** the user presses "Send a test alert"
   **Then** one push with `t: test` goes to that device only.

## Boundaries

- Must not change: E03 attention rules and the in-page notifier for devices without push.
- Must not touch: any push SaaS or relay; the real FCM in automated tests.
- Must not include: Web Push on the Mac turned on by default (OQ-E06-3: built, off until the user turns it on).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/epic-remote-interfaces-and-mobile-app.md, sections Requirements (R3, R4), Constraints (C3)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md, sections Push, Data schema and migrations, Stack; AD-74, AD-75, AD-76; Open questions (OQ-E06-3)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/contract.yaml, paths `/api/v1/push/key`, `/api/v1/commands/push.subscribe`, `push.unsubscribe`, `push.test`; schemas `PushPayload`, `PushSubscriptionIn`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md (AD-50, AD-57)
- spike — spikes/e06-probe/README.md, rows 1–3 and 9, script `push-probe.cjs`, open fact U4
