---
type: epic
title: "Steer & launch"
parent: initiative-agent-hub-mvp
covers: [R2]
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - docs/decisions.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
after: []
refined: false
risk: high
---

# Steer & launch

## Description

E02: the user works with agents from the hub instead of PhpStorm — the full conversation stream, sending messages, interrupting, the artifacts an agent shares, launching an agent in a registered project, and continuing a session from history. Scope is agreed from the PRD epic map; detail lands when the epic is refined.

## Outcome

The user steers and starts agents from the hub without opening PhpStorm (moves OKR-1).

## Done when

- The user launches an agent in a registered project from the hub, follows its whole conversation, sends it a message and reviews an artifact it shared, all without PhpStorm (PRD E02).
- Answer origin for messages is recorded by the core for OKR-1 (AD-22).
- The epic's "done when" passes as a scripted end-to-end check on this Mac in agent-hub's own sandbox folder.

## Boundaries

- Belongs to E01: the roster, the core interface, pairing, the store, the hook shim and the session history list.
- Belongs to E03: highlighting waits and answering permission prompts; E02 provides the conversation view E03 answers questions in.
- Out: listing every file an agent changed; only shared artifacts are shown.
- Out: making hub-launched agents visible in PhpStorm (UQ-5: they run in the session host).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md, section Requirements (R2)
- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, section Epic map (E02 — Steer & launch, incl. Saved for this epic)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Capability map (E02 row: AD-2, 7, 9, 14, 20), Explicitly deferred decisions (E02 arch-epic rows)

## Notes

- Waits on epic-session-roster because: it needs E01's roster, core interface (API v1, pairing), store, hook shim (the share tool's `PostToolUse` hook), installer (E02 adds the MCP server to it) and session history list.
- Decision: 2026-12-01 — the user allowed a plugin-route `send_message` test at E02 start, limited to agent-hub's own PhpStorm sessions (UQ-4); hub-launched agents run in the session host and are not visible in PhpStorm (UQ-5).
