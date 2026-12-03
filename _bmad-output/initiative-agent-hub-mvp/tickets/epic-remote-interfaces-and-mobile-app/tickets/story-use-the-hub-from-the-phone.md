---
id: 2
type: story
title: "Use the hub from the phone"
parent: epic-remote-interfaces-and-mobile-app
covers: [R2, R5]
after: [1, '2.1', '3.3']
refined: true
hitl: false
risk: medium
---

# Use the hub from the phone

## Description

The phone opens its own entry of the hub, installable as a separate app, and from it the user sees every session and open request, follows a conversation, answers, approves, sends a message and interrupts; a dropped link shows as unreachable and recovers on its own.

It delivers the `/m/` entry point with its manifest (AD-73), the phone layout (Attention, Sessions, Settings tabs; conversation view with composer and interrupt; one-request view `/m/a/<id>`; `/m/pair` sending `formFactor: phone`), touch targets of at least 44 px, and the phone link health of AD-77 (ping on visible and online, banner, disabled answers while not live, retries with the same `commandId`). It reuses the existing stores, API client, `AttentionCard` and the E02 renderer; no core change beyond what story 1 delivered.

## Requirements

1. **Separate installable entry** (R2; AD-73)
   **Given** the built client
   **When** `/m/` is loaded
   **Then** its document links `/m/manifest.webmanifest` with `id`, `scope` and `start_url` `/m/`, `display: standalone`, the 192/512/maskable icons and its own name; the desktop manifest gains `id: /` and `scope: /`; the one service worker serves both.

2. **See everything** (R2)
   **Given** a snapshot with sessions of two projects, one waiting with a permission request and one with a question, rendered at 390×844
   **When** the Attention and Sessions tabs are opened
   **Then** Attention lists both requests newest first, Sessions lists every session with status, project colour and waiting badge, and no element overflows horizontally.

3. **Act on a session** (R2)
   **Given** the phone layout
   **When** the user approves the permission, answers the question, opens a session's conversation, sends a message and presses interrupt
   **Then** each issues the same command as the desktop (`attention.answer`, `sessions.sendMessage`, `sessions.interrupt`) and shows its result; launch, history, artifacts and metrics are reached through a link to the desktop layout.

4. **Unreliable link** (R5; AD-77)
   **Given** the phone layout with a live stream
   **When** frames stop for 60 s, when the document becomes visible after being hidden, and when the link returns
   **Then** after 60 s the banner "Hub unreachable — last update <time>" shows and answer buttons are disabled, becoming visible sends a ping at once, and after reconnect and resume the view is live again within 5 s; an approve sent before the drop is retried with the same `commandId` and the core accepts it once.

5. **Phone pairing** (R2; AD-72)
   **Given** a remote pairing link with `/m/pair`
   **When** the phone pairs
   **Then** the page sends `formFactor: phone` (accepted by the core since story 1) and the device is stored `formFactor: phone`, `kind: phone`.

## Boundaries

- Must not change: the desktop layout and its 720 px collapse; E02 renderer rules (AD-48).
- Must not touch: core routes beyond what story 1 delivered.
- Must not include: push (story 3); translation (FB-1); the FB-3/FB-4 conversation changes (they apply to both layouts when built).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/epic-remote-interfaces-and-mobile-app.md, sections Requirements (R2, R5), Constraints (C4)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md, sections Phone entry point, Phone layout, Link health; AD-72, AD-73, AD-77
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/contract.yaml, schemas `PairRequestAdditions`, `DeviceAdditions`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md (AD-48 renderer)
- spike — spikes/e06-probe/README.md, rows 6–8 and 10, open fact U3
- backlog — docs/backlog.md (FB-1, FB-3, FB-4)
