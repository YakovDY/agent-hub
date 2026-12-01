---
type: initiative
title: 'agent-hub MVP'
parent: none
sources:
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - docs/requirements.md
  - docs/decisions.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
after: []
risk: high
---

# agent-hub MVP

## Description

A hub on the user's Mac that finds the Claude Code agents working in registered client projects, shows their activity (subagents included), flags the ones that wait or look stuck, lets the user answer, approve and launch them, and extends all of this to another PC and an Android phone over a private tunnel. Scope, journeys and the epic map come from the final [initiative PRD](prd-agent-hub-mvp/prd-agent-hub-mvp.md); stack, module boundaries and AD-1…AD-23 come from the final [architecture spine](arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md), under which every epic's arch-epic is written.

## Outcome

The user runs several agents across different client projects through the hub without switching to PhpStorm, so no agent waits unnoticed and stuck subagents are caught (acceptance floor: several agents in ≥2 projects led start to finish without opening PhpStorm).

## Requirements

- R1 (E01): Session roster — the core, its interface and the sidebar show every session of the registered projects however it was started, with live status and activity (asleep included), restore statuses after a hub restart or Mac wake, let the user remove a session and keep the session history; met when agents started in PhpStorm in two registered projects show the right status within 5 s (OKR-4 Passable) and are still right after the hub restarts.
- R2 (E02): Steer & launch — the user follows a session's full conversation, sends messages, interrupts, reviews artifacts the agent shares, launches an agent in a registered project and continues a session from history; met when the user launches an agent from the hub, follows its whole conversation, messages it and reviews a shared artifact without PhpStorm.
- R3 (E03): Attention & approvals — sessions waiting for the user are highlighted, and questions and permission prompts are answered in the hub, with answers given in PhpStorm picked up (INV-2); met when a waiting permission is highlighted and approved in the hub, and a PhpStorm answer clears the hub within 5 s.
- R4 (E04): Subagent watchdog — each session's subagent tree, silent-subagent detection, a status ask to working (never asleep) agents and a stuck flag; met when a subagent silent past the threshold is flagged within 10 min (OKR-3 Passable) while a 40-minute legitimate operation is not.
- R5 (E05): Meadow view (later) — the meadow visualisation as a second interface over the same core data; met when every session and subagent state the sidebar shows is also visible on the meadow.
- R6 (E06): Remote interfaces & mobile app — the hub's interface on another device and on the phone, both clients of the Mac's core over the private tunnel, able to watch, answer and approve; met when, from the phone outside the home network, the user sees all sessions and approves a permission.

## Constraints

- C1 (INV-1): One core on the Mac holds all hub logic; every interface is a network client of its interface and holds no logic; no capability exists only inside an interface.
- C2 (INV-2): Answer anywhere — the first answer wins, and an answer given elsewhere is picked up within the OKR-4 Passable band (5 s); a resolved question is never still shown.
- C3 (INV-3; G2): Private links only — every device reaches the core through a private, key-authenticated tunnel; no public port; session content never passes through a third-party relay, Anthropic Remote Control included.
- C4 (INV-4; G4): Sessions stay isolated — no context, transcript or memory flows between sessions through the hub.
- C5 (INV-5; G3): Client projects untouched in git — never change tracked files; local untracked files only for integration, with the project named first.
- C6 (INV-6): Agents never depend on the hub — after a hub failure, restart or Mac sleep the hub re-reads agent processes and restores statuses, never resumes an agent, and shows an agent asleep with the Mac as asleep.
- C7 (G1): Runs on macOS with the Claude Code CLI, including sessions spawned by the PhpStorm plugin "Claude Code with GUI".

## Done when

- OKR-1 at least Passable: several agents in ≥2 projects taken from start to finish of a task through the hub without opening PhpStorm; answer origin recorded by the core and read weekly.
- OKR-2 at least Passable: median time from a wait starting to the user's answer at the desk ≤5 min, from core timestamps, against the baseline E01 measures in its first week.
- OKR-3 at least Passable: a silent subagent flagged ≤10 min after silence starts, from the watchdog log, with false stuck alarms per working day recorded (cap set from practice, OQ-4).
- OKR-4 at least Passable: ≤5 s from a session change to the hub showing it, per event type, read on each release.
- Counter-metric: hub CPU averaged over an hour ≤5% of one core with 10 live sessions and RSS ≤300 MB (spine operational envelope), read weekly.
- E01–E04 and E06 each pass their own "done when" in a scripted end-to-end check on this Mac; E05 follows when taken up.

## Boundaries

- Out: other people as users and other machines running agents; the hub is personal and single-Mac.
- Out: session content through any third-party relay or service; a public port; Tailscale Funnel.
- Out: listing every file an agent changed; only artifacts the agent chooses to share are shown.
- Out: a native mobile app; the phone uses the PWA (UQ-2, AD-21).
- Out: the hub launching, resuming or messaging agents on its own, except the watchdog status ask (AD-15).
- Later: E05 Meadow view; until then the structured sidebar is the only UI.
- Touch point: Claude Code CLI — `claude agents --json`, hook events, Agent SDK session reads and launches; owner: epic-session-roster (status, hooks), epic-steer-and-launch (transcripts, session host).
- Touch point: PhpStorm plugin "Claude Code with GUI" (Swttch) — session registry and local control route, used as an optional enhancer; owner: epic-session-roster (registry), epic-steer-and-launch (control route).
- Touch point: `~/.claude/settings.json` and user-scope MCP config — the one `agent-hub` hook block and the share tool with its allow rule; owner: epic-session-roster (hook block, installer), epic-steer-and-launch (MCP server).
- Touch point: macOS launchd — the core's LaunchAgent, start at login, sleep and wake; owner: epic-session-roster.
- Touch point: Tailscale (`tailscale serve`) — private tunnel to the interface API; owner: epic-remote-interfaces-and-mobile-app.
- Touch point: platform push service (Web Push via Google on Android) — content-free alerts only (AD-19); owner: epic-remote-interfaces-and-mobile-app (phone), epic-attention-and-approvals (desktop).
- Must not change: tracked files in any client project under `~/Projects/`.
- Tracer path: a PhpStorm agent in a registered project appears in the E01 roster, the user follows and messages it (E02), approves its permission (E03), sees its subagents watched (E04), and does the same from the phone (E06).

## References

- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, sections OKRs, Scope and non-goals, Invariants, Shared nouns and seams, Journeys, Epic map, Deferred decisions and risks
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Invariants and decisions (AD-1…AD-23), Consistency conventions, Stack, Structural seed and operations, Contract index, Capability map, Explicitly deferred decisions
- requirements — docs/requirements.md, Hard gates G1–G4
- decisions — docs/decisions.md, entry "User answers to the architecture questions (UQ-1…UQ-8)"

## Notes

- Assumption: Epics with no dependency path between them that touch the same shared files (E03 and E04: `packages/hook-shim/events.json`, store migrations, contract, sidebar; E05 and E06: `packages/web` shell and PWA; E03 desktop and E06 phone push) extend them additively and are built in table order; the PRD's dependencies are kept verbatim rather than adding E04 after E03 or E06 after E05.
- Open question: OQ-3 status ask — whether and how a working agent, or a parent blocked inside a subagent call, can be asked for its status; settled by the E04 arch-epic spike; waits: E04.
- Open question: OQ-4 stuck thresholds and the false-alarm cap — tuned by the user from practice during E04 use (spine start values: ask at 6 min, flag at 9 min, long-running mark at 60 min); waits: E04 tuning, not its build.
- Decision: 2026-12-01 — PRD OQ-1 (core interface) is settled by spine AD-11/AD-12, OQ-2 (artifact sharing) by AD-14, and OQ-5 (mobile form and alerts) by AD-21/AD-19 with UQ-2/UQ-7; the phone push path detail stays with the E06 arch-epic.
- Decision: 2026-12-01 — user answers to the spine's UQ-1…UQ-8 (docs/decisions.md): Tailscale with `tailscale serve`, neutral machine name, never Funnel; Android phone with the PWA from Chrome; the installer may change `~/.claude/settings.json`, add the user-scope MCP server and the LaunchAgent; plugin route test allowed at E02 start on agent-hub's own sessions only; hub-launched agents run in the session host and are not visible in PhpStorm; `crossSessionInbound: "refuse"`; content-free Web Push accepted; `cleanupPeriodDays: 90`.
- Decision: 2026-12-01 — epics adopted verbatim from the PRD epic map (E01–E06, its order and dependencies); headless run, no slicing questions raised.
- Decision: 2026-12-01 — E01 refined now; E02–E06 stay thin until each is taken up; E01 stories are sliced only after the E01 arch-epic exists (caller instruction).
