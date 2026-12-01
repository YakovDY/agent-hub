---
type: epic
title: "Subagent watchdog"
parent: initiative-agent-hub-mvp
covers: [R4]
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
after: []
refined: false
risk: medium
---

# Subagent watchdog

## Description

E04: each session's subagent tree, detection of silent subagents, a status ask to agents that are working (never to asleep ones, INV-6), and the stuck flag. Scope is agreed from the PRD epic map; detail lands when the epic is refined.

## Outcome

Stuck subagents are caught quickly while long legitimate work is left alone, so the user stops checking on agents by hand (moves OKR-3).

## Done when

- A subagent silent past the threshold is flagged within 10 min of silence starting (OKR-3 Passable), while a long legitimate operation such as a 40-minute database import is not (PRD E04).
- The watchdog log records silence start, ask and flag times, and the user can mark a flag as false; false alarms per working day are readable (counter-metric).
- The epic's "done when" passes as a scripted end-to-end check on this Mac in agent-hub's own sandbox folder.

## Boundaries

- Belongs to E01: the roster, hook ingress and process probe the watchdog reads.
- Belongs to E02: the message router the status ask goes through.
- Out: any message to an asleep agent; more than one status ask per silence episode; a stuck flag by elapsed time alone.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md, section Requirements (R4)
- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, sections Epic map (E04 — Subagent watchdog, incl. Saved for this epic), Deferred decisions and risks (OQ-3, OQ-4)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Capability map (E04 row: AD-15, 9), Explicitly deferred decisions (watchdog thresholds, status ask)

## Notes

- Waits on epic-session-roster because: it needs E01's roster, hook ingress and process probe.
- Waits on epic-steer-and-launch because: the status ask is sent through E02's message router, and trace growth is read through E02's transcript adapter.
- Open question: OQ-3 and OQ-4 (status ask, thresholds and false-alarm cap) stay open at the initiative; the E04 arch-epic spike and the user's practice settle them.
