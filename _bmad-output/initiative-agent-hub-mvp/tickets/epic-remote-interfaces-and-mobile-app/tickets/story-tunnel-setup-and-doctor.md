---
id: 5
type: story
title: "Tunnel setup and doctor"
parent: epic-remote-interfaces-and-mobile-app
covers: [R6]
after: [1]
refined: true
hitl: false
risk: medium
---

# Tunnel setup and doctor

## Description

The user gets the exact Tailscale steps printed by the hub, and doctor checks read-only that the tunnel is private: `tailscale serve` maps the HTTPS name to the API port, Funnel is off on this machine and the core listens on loopback only. Split from the original story 6.1 on 2026-12-03 (user-approved; requirement 7 of that story).

It delivers `agent-hub remote setup` (prints only, runs nothing) and doctor's read-only `remote` section (AD-78) with fixture-based tests of `tailscale serve status --json`, `tailscale funnel status` and `lsof`. It reads `remoteOrigin`, `apiPort` and `hookPort` from config, delivered by story 1. No Tailscale is installed or needed.

## Requirements

1. **Setup and doctor** (R6; AD-78)
   **Given** `agent-hub remote setup`, and doctor run with fixtures of `tailscale serve status --json` and `tailscale funnel status` (mapping present; mapping missing; a mapping to `hookPort`; Funnel on; unknown shape), with `lsof` output fixtures (loopback only; one `*:` or LAN listener) and with no `tailscale` CLI
   **Then** setup prints the steps and commands without running any; doctor passes the good fixture, fails missing mapping, a mapping to `hookPort` and Funnel on, reports drift on the unknown shape, reports "not set up" without the CLI, fails on the non-loopback `lsof` fixture, fails when `remoteOrigin` differs from the serve DNS name, and warns when the machine name contains a registered project name; doctor runs no mutating `tailscale` command (asserted by a recording stub that allows only `tailscale status --json`, `tailscale serve status --json`, `tailscale funnel status` and `lsof`).

## Boundaries

- Must not change: the core's bind address (127.0.0.1); the existing doctor sections.
- Must not touch: the user's network settings, Tailscale, any open port; registered client projects.
- Must not include: the host guard, pairing or headers (story 1); recorded Tailscale output (story 4 replaces the fixtures, U6).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/epic-remote-interfaces-and-mobile-app.md, sections Requirements (R6), Constraints (C1, C2)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md, section Tunnel setup and doctor; AD-78
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/contract.yaml, `x-cli-additions`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md (AD-35 doctor)
- plan — the original 6.1 plan's task F2 (now in story-remote-origin-guard-pairing-and-headers-plan.md, Plan Change Log) describes the parser and stub design
- spike — spikes/e06-probe/README.md, rows 4–7 and 11, open facts U1, U2, U6
