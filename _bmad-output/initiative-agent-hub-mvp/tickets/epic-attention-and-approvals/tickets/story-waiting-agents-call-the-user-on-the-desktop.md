---
id: 5
type: story
title: "Waiting agents call the user on the desktop"
parent: epic-attention-and-approvals
covers: [R1, R6]
after: [1]
refined: true
hitl: false
risk: low
---

# Waiting agents call the user on the desktop

## Description

When an agent starts waiting, the Mac interface shows a content-free notification within 5 s, unless the user turned them off, and a Dock badge with the open count, and a session whose turn ended in an error gets its own mark.

It delivers AD-57 in the web client (service worker notification, close on resolve, click to open, badge, opt-in per device) and AD-58 in the core (`Session.alert`, rows A1–A3, the migration for `sessions.alert`). The check in the installed PWA is in story 6's manual acceptance.

## Requirements

1. **Opt-in** (R6; AD-57)
   **Given** a paired Mac interface
   **When** the user turns on "Desktop notifications" in Settings
   **Then** the browser asks for permission on that click, and the choice is kept in the device's IndexedDB record.

2. **Notify on a new wait** (R6; AD-57; C5)
   **Given** notifications on and the window not focused
   **When** `attention.opened` arrives
   **Then** one notification shows with title "An agent needs you", body `<project name> · permission` (or `· question`), tag = the `att_` id; no tool name, input, question text or session title is in it.

3. **Within 5 s** (R6; AD-57)
   **Given** notifications on, the window not focused, and the dev core with a fake-host prompt
   **When** the agent's prompt starts waiting
   **Then** the notification shows ≤5 s after the wait started: the request opens ≤2 s after it (story 1) and the client shows the notification ≤1 s after `attention.opened` arrives.

4. **Turned off** (R6; AD-57)
   **Given** notifications on and a request open
   **When** the user turns "Desktop notifications" off in Settings, and then another request opens
   **Then** no notification shows for it, and the setting stays off after a reload of the app.

5. **Close, click, focus** (R6; AD-57)
   **Given** a shown notification
   **When** its request resolves, or the user clicks it
   **Then** it closes; a click focuses the app on `/attention/:attentionId`; with the window focused no notification is shown.

6. **Badge** (R1; AD-57)
   **Given** the installed app and `navigator.setAppBadge` available
   **When** open requests go 0 → 2 → 0
   **Then** the badge shows 2, then clears; the document title shows `(2)`; without the API nothing fails.

7. **Error mark** (R1; AD-58)
   **Given** a session whose turn ends with `StopFailure`, or a hub-launched session whose turn ends with an error other than an interrupt
   **When** the signal is applied
   **Then** `Session.alert = turn_error` with `alertAt`, the row shows the weaker error mark, no attention request or notification is created, and the next prompt clears it.

8. **Verification**
   Web tests with a mocked `ServiceWorkerRegistration` and `Notification` cover criteria 1–6 (criterion 3 against the dev core's event stream with a timer); reducer tests cover rows A1–A3 with fixtures.

## Boundaries

- Must not add: Web Push, a push subscription, or core-side macOS notifications: with every hub window closed E03 alerts nothing (E06; epic Decision 2026-12-01 on OQ-E03-2).
- Must not change: the E01 sidebar's ordering rules.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/epic-attention-and-approvals.md, section Requirements (R1, R6), Constraints (C5)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md, sections Desktop notifications, Reducer additions (A1–A3), Web client additions; AD-57, AD-58
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml, schema `SessionAdditionsE03`, `EventTypesE03`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, section Web client (E01 sidebar) (PWA and key holding)
- spike — spikes/e03-probe/README.md (e: manual check)
