---
type: epic
title: "Remote interfaces & mobile app"
parent: initiative-agent-hub-mvp
covers: [R6]
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - docs/decisions.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
after: []
refined: false
risk: medium
---

# Remote interfaces & mobile app

## Description

E06, the last epic: the hub's interface on another device (e.g. a Windows PC) and on the user's Android phone as an installable web app, both clients of the Mac's core over the private Tailscale tunnel (INV-3). Remote interfaces watch, answer agents and grant permissions. Scope is agreed from the PRD epic map; detail lands when the epic is refined.

## Outcome

Away from the desk the user keeps control of running agents and is alerted when one needs attention (moves OKR-1 and OKR-2 away from the desk).

## Done when

- From the phone, outside the home network, the user sees all sessions and approves a permission (PRD E06).
- The interface API is reachable only through the tailnet with `tailscale serve`, never Funnel or a public port, and every remote device is paired by key (AD-12, AD-13).
- Phone alerts carry no session content (AD-19).

## Boundaries

- Belongs to E01: API v1, device pairing and the web client; E06 adds the phone layout and PWA install.
- Belongs to E03: attention requests and approval commands; desktop notifications.
- Out: a native mobile app (UQ-2); any third-party relay of session content, Anthropic Remote Control included.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md, section Requirements (R6)
- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, section Epic map (E06 — Remote interfaces & mobile app, incl. Saved for this epic)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Capability map (E06 row: AD-12, 13, 19, 21), Explicitly deferred decisions (push path, tunnel setup)

## Notes

- Waits on epic-session-roster because: it needs the web client, API v1 and device pairing.
- Waits on epic-steer-and-launch because: remote interfaces answer agents through E02's conversation, messaging and artifact views.
- Waits on epic-attention-and-approvals because: approving from the phone uses E03's attention requests and approval commands.
- Decision: 2026-12-01 — Tailscale with `tailscale serve` and a neutral machine name, never Funnel (UQ-1); Android phone with the PWA installed from Chrome (UQ-2); content-free Web Push through Google's service accepted (UQ-7).
