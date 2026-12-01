---
type: epic
title: "Attention & approvals"
parent: initiative-agent-hub-mvp
covers: [R3]
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
after: []
refined: false
risk: high
---

# Attention & approvals

## Description

E03: sessions waiting for the user are highlighted, and their questions and permission prompts are answered in the hub; an answer given in PhpStorm is picked up and clears the hub (INV-2, first answer wins). Scope is agreed from the PRD epic map; detail lands when the epic is refined.

## Outcome

No agent waits unnoticed at the desk, and the user answers it in the hub or in PhpStorm, whichever is closer (moves OKR-1, OKR-2, OKR-4).

## Done when

- An agent waiting on a permission is highlighted, the user approves it in the hub, and an answer given in PhpStorm clears the hub within 5 s (PRD E03; OKR-4 Passable).
- The core records wait start, wait end and answer origin per attention request (OKR-1, OKR-2; AD-22), and the median wait at the desk is ≤5 min (OKR-2 Passable).
- The epic's "done when" passes as a scripted end-to-end check on this Mac in agent-hub's own sandbox folder.

## Boundaries

- Belongs to E01: the roster's "waiting for the user" state, the hook shim and the hook ingress.
- Belongs to E02: the conversation view and the session-host channel that questions are answered through.
- Belongs to E06: phone push; E03 owns desktop notifications only.
- Out: the hub approving anything on its own or applying rules of its own to permission requests.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md, section Requirements (R3)
- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, section Epic map (E03 — Attention & approvals, incl. Saved for this epic)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Capability map (E03 row: AD-10, 19), Explicitly deferred decisions (E03 arch-epic rows)

## Notes

- Waits on epic-session-roster because: it needs E01's roster, hook shim, hook ingress and core interface.
- Waits on epic-steer-and-launch because: questions are answered in E02's conversation view and through its session-host channel.
