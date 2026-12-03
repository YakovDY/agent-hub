---
id: 4
type: story
title: "Away-from-desk measures and the E06 gate pass"
parent: epic-remote-interfaces-and-mobile-app
covers: [R1, R2, R3, R6, R7]
after: [3, 5, '1.10', '2.7', '4.4']
refined: true
hitl: true
risk: medium
---

# Away-from-desk measures and the E06 gate pass

## Description

Answers from the phone and the other device are counted by device kind in the weekly read, the scripted end-to-end run passes without a tunnel, and the user installs Tailscale and proves the epic from the phone over mobile data and from the other device.

It delivers the `metric_events.device_kind` column and migration, `byDeviceKind` in the weekly read and the `/metrics` view (AD-79), `e2e/src/run-e06.ts` with the arch-epic's steps 1–8 in both Host variants, and the manual acceptance checklist. The user installs Tailscale and runs the manual acceptance (a person does part of the work).

## Requirements

1. **Device kind recorded** (R7; AD-79)
   **Given** hub answers from a `desk`, a `remote` and a `phone` device
   **When** each answers, approves or sends a message
   **Then** each `answer.*` metric with `origin hub` and each attention wait end carries the device's kind; answers given outside the hub carry none.

2. **Weekly split** (R7; OKR-1, OKR-2)
   **When** `GET /api/v1/metrics/weekly` is read after the e2e run
   **Then** `byDeviceKind.answers` counts the phone approval under `phone`, `byDeviceKind.waitMedianMs` shows `desk` and `away`, and the `/metrics` view shows both.

3. **End-to-end** (Done when; AD-81)
   **Given** `npm run e2e` on this Mac
   **When** the E06 steps 1–8 run through the local TLS proxy in variant A and variant B with the fake push service, in `sandbox/e2e/`
   **Then** all pass and `git status` of agent-hub is unchanged.

4. **Manual acceptance** (Done when; hitl)
   **Given** the user has installed Tailscale on the Mac (Standalone app, OQ-E06-2), the Android phone and the other device, set the machine name (OQ-E06-1), turned on HTTPS for the tailnet, run the printed `tailscale serve` command and `agent-hub remote set-origin`
   **When** the user walks the checklist: doctor passes; the Mac pairs the phone by QR; the phone installs the `/m/` app from Chrome; with Wi-Fi off (mobile data) the phone sees all sessions and approves a sandbox permission; with the app closed an alert arrives and opens the request; the other device pairs and approves; Chrome's DevTools console on the other device shows no CSP violation on `/` and `/m/`; revoking the phone from the Mac stops its access and alerts
   **Then** each step behaves as written, U1–U6 of the spike are recorded in `spikes/e06-probe/README.md`, `trustForwardedHost` is set from U2, and the result goes into the epic's Notes.

## Boundaries

- Must not change: E01–E04 metric names and blocks (additive only).
- Must not touch: registered client projects; any network setting by the hub itself (the user runs every Tailscale command).
- Must not include: Funnel, a public port or a self-hosted WireGuard setup.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/epic-remote-interfaces-and-mobile-app.md, sections Requirements (R1, R2, R3, R6, R7), Done when, Open questions
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md, sections End-to-end, Tunnel setup and doctor; AD-79, AD-81; Open questions (OQ-E06-1…5)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/contract.yaml, schema `WeeklyMetricsAdditions`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md (AD-33 metrics, AD-36 sandbox harness)
- spike — spikes/e06-probe/README.md, section Needs the user's Tailscale install (U1–U6)
