---
type: epic
title: "Meadow view (later)"
parent: initiative-agent-hub-mvp
covers: [R5]
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
after: []
refined: false
risk: low
---

# Meadow view (later)

## Description

E05, taken up after the base epics: a 2D meadow visualisation as another interface over the same core data (INV-1). Agents are slimes coloured by project and subagents smaller slimes around them, animated by activity. Scope is agreed from the PRD epic map; detail lands when the epic is refined.

## Outcome

The user reads the state of every agent at a glance on a living map instead of a page of status panels (moves no OKR directly).

## Done when

- Every session and subagent state the sidebar shows is also visible on the meadow (PRD E05).
- The meadow reads only the core interface; no meadow-only capability exists in the core or the client (INV-1, AD-16).

## Boundaries

- Belongs to E01–E04: all data the meadow shows, including activity kind and project colour as core data.
- Out: any hub logic in the meadow; colours or activity derived in the client.
- Out before E01–E04 are done: until then the structured sidebar is the only UI.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md, section Requirements (R5)
- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, section Epic map (E05 — Meadow view (later), incl. Saved for this epic)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Capability map (E05 row: AD-16, 21), Explicitly deferred decisions (meadow rendering)

## Notes

- Waits on epic-session-roster, epic-steer-and-launch, epic-attention-and-approvals and epic-subagent-watchdog because: the meadow shows their data through the core interface only.
