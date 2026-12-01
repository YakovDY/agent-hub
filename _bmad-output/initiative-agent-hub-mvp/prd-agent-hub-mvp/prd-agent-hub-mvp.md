---
title: "agent-hub MVP"
template: prd
label: "Initiative PRD"
version: 1.4.0
status: final
created: "2026-12-01"
updated: "2026-12-01"
sources:
  - docs/product-context.md
  - docs/requirements.md
  - docs/decisions.md
  - docs/environment.md
  - _bmad-output/research-claude-code-agent-hub-tools/research-claude-code-agent-hub-tools.md
  - spikes/hook-probe/README.md
---

# agent-hub MVP

## Table of Contents

- [Problem and users](#problem-and-users)
- [OKRs](#okrs)
- [Scope and non-goals](#scope-and-non-goals)
- [Invariants](#invariants)
- [Shared nouns and seams](#shared-nouns-and-seams)
- [Journeys](#journeys)
- [Epic map](#epic-map)
- [Deferred decisions and risks](#deferred-decisions-and-risks)

## Problem and users

For the builder of agent-hub, human or coding agent. Builds on [product context](../../../docs/product-context.md), [requirements](../../../docs/requirements.md), [decisions](../../../docs/decisions.md), the [hub tools research](../../research-claude-code-agent-hub-tools/research-claude-code-agent-hub-tools.md) and the [hook probe spike](../../../spikes/hook-probe/README.md).

**Problem.** The user runs Claude Code in many separate client projects at once, mostly through the PhpStorm plugin "Claude Code with GUI" (Swttch). Following several sessions from the IDE is hard, and the subagents a session spawns are the hardest to follow. Subagents often hang, sleep or get stuck, and the user loses time waiting for answers that never come. Leaving the desk means losing control of running work.

**What this is.** A hub on the user's Mac with four jobs:
- It finds working agents in registered project directories automatically.
- It shows their activity, including subagents, and flags the ones that need attention or look stuck.
- It lets the user answer, approve and launch agents.
- It extends all of this to the user's phone, over a private network only.

**Why now.** No existing tool covers this under the user's constraints: sensitive client data, no third-party relays, and the PhpStorm plugin as the entry point. The spike confirmed that official hooks and `claude agents --json` work for the plugin's sessions.

**Who it serves.** One user: a developer driving AI-led development across several client projects on one Mac. Non-users: other people and other machines; the hub is personal.

## OKRs

Judged by the user alone: a personal project for personal use.

**Objective: the user runs several agents across different projects through the hub, without switching to PhpStorm.** The user's acceptance floor: leading several agents in different projects through the hub without opening PhpStorm.

_Bands proposed by John and accepted by the user as a starting point; they will be tuned in practice, since when agents hang is not yet known._

| ID | Measure | Today | Passable | Good | Excellent | How measured, when read | Epics |
|---|---|---|---|---|---|---|---|
| **OKR-1 — Work stays in the hub** | Share of the user's answers, approvals and messages to agents given in the hub rather than PhpStorm | 0% (no hub) | Several agents in ≥2 projects taken from start to finish of a task without opening PhpStorm | ≥80% over a working week | ≥95%, launches from the hub included | Core records where each answer came from; read weekly | E01, E02, E03 |
| **OKR-2 — No agent waits unnoticed** | Median time from an agent starting to wait for the user to the user's answer, while at the desk | Unknown; measure in the first week of E01 | ≤5 min | ≤2 min | ≤30 s | Core timestamps the start and end of each wait; read weekly | E01, E03 |
| **OKR-3 — Stuck subagents caught** | Time from a subagent going silent to the hub flagging it | Not detected; the user grows uneasy after ~60 min of one agent working and asks it for a status by hand | ≤10 min | ≤5 min | ≤2 min | Watchdog log; read weekly | E04 |
| **OKR-4 — Hub state is fresh** | Delay between a change in a session (new session, answer given in PhpStorm, wait starts) and the hub showing it; sets the number for "immediately" in INV-2 | — | ≤5 s | ≤2 s | ≤1 s | Core compares event time with display time; read on each release | E01, E03 |

**Counter-metrics:**
- False stuck alarms per working day: keeps OKR-3 from being met by flagging everything. Measured from day one; the cap is set from practice (OQ-4).
- The hub's own CPU and memory load on the Mac: keeps OKR-4 from being met by aggressive polling.

## Scope and non-goals

**In now (MVP):**
- E01 Session roster, E02 Steer & launch, E03 Attention & approvals, E04 Subagent watchdog, with the structured sidebar as the MVP's UI.
- The hub shows the agent's full conversation stream, not only its status.
- The hub shows only the artifacts an agent chooses to share for review (e.g. a document with the results of its work, documents it refers to in chat). It never lists every file the agent changed: there can be countless, and they would overload the hub.
- E06 Remote interfaces & mobile app, as the last epic: the same interface on another device (e.g. a Windows PC) and a separate mobile app, both clients of the Mac's core. They watch, answer agents and grant permissions.
- Each epic carries both its core part and its interface part, so the two can be built as parallel streams inside the epic; no epic is core-only or interface-only.

**Later:**
- E05 Meadow view: comes after the base epics.

**Never:**
- Other people as users; the hub is personal.
- Session content passing through third-party relays or services (see [decisions](../../../docs/decisions.md)).

## Invariants

- **INV-1 — One core, interfaces as clients:** All hub logic lives in the core, which runs on the machine where the agents run (the Mac) and reads them directly. Interfaces hold no hub logic: each one (the Mac's own UI, a Windows PC, the mobile app, a later richer visualisation) only exchanges data with the core over the network, through the core's interface. No capability exists only inside an interface.
- **INV-2 — Answer anywhere:** The user may answer an agent in the hub or in PhpStorm. Whichever place answers first wins, and the hub picks up an answer given elsewhere within the Passable band of hub state is fresh (OKR-4); it never keeps showing a question that is already resolved.
- **INV-3 — Private links only:** Every connection from a device to the hub, on the local network or from anywhere, goes through a private tunnel (e.g. self-hosted WireGuard on the user's static IP, or Tailscale) and is authenticated by keys. The hub never listens on a public port, and session content never passes through a third-party relay.
- **INV-4 — Sessions stay isolated:** No context, transcript or memory flows between sessions of different projects through the hub; the hub observes sessions and never merges them. Inherits isolation (G4) from [requirements](../../../docs/requirements.md).
- **INV-5 — Client projects untouched in git:** The hub never changes tracked files in a client project; it may add or change local, untracked files there (e.g. `.claude/settings.local.json`) for integration. Inherits client project footprint (G3) from [requirements](../../../docs/requirements.md).
- **INV-6 — Agents never depend on the hub:** Agents do not react to the hub's state; only the hub reads agents and answers them when the user acts through it. If the hub fails or restarts, or the Mac sleeps, agents behave as if there were no hub. Once running again, the hub re-reads the agents' processes at once and restores their statuses. It never resumes an agent on its own: an agent that went to sleep with the Mac is shown as asleep.

## Shared nouns and seams

| Noun | What it is | Major states | Record held by |
|---|---|---|---|
| **Project** | A client project directory registered in the hub, with its own colour | registered, removed | Core |
| **Session** | One Claude Code session (main agent) in a registered project, wherever it was started | working, waiting for the user, idle, asleep (parked by the plugin or the Mac), ended, removed from the hub | Claude Code (session id, transcript); core holds the hub's view and removals |
| **Subagent** | An agent spawned by a session | running, silent, status asked, flagged stuck, finished | Claude Code events; core holds watchdog state |
| **Activity** | What a session or subagent is doing right now, derived by the core from tool events | thinking, writing, searching, sleeping, calling the user | Core (derived) |
| **Attention request** | A permission prompt or question waiting for the user | open, answered in the hub, answered elsewhere, gone | Claude Code session; core mirrors it |
| **Conversation** | The full message stream of a session | — | Claude Code transcripts; core reads only |
| **Artifact** | A file the agent chose to share for review | shared | Core keeps the index; the file stays where the agent wrote it |
| **Interface** | A paired client of the core: the Mac UI, another PC, the mobile app | paired, connected, revoked | Core (keys) |

**Seams:**

| System | What crosses | Owner of the other side |
|---|---|---|
| Claude Code CLI | Session list and status (`claude agents --json`), hook events, transcripts, messages into sessions | Anthropic |
| PhpStorm plugin "Claude Code with GUI" (Swttch) | Session registry, activity, answers and messages through its local control route | Third-party vendor (yhk1038) |
| macOS | Start at login, sleep and wake | Apple / the user's settings |
| Private tunnel | Interface ↔ core traffic from other devices | The user (WireGuard on the static IP, or Tailscale) |

```mermaid
flowchart LR
  CC[Claude Code sessions] -- status, hook events, transcripts --> CORE[agent-hub core on the Mac]
  PL[PhpStorm plugin] -- registry, activity --> CORE
  CORE -- answers, messages, launches --> CC
  CORE -- answers, messages --> PL
  CORE <-- core interface --> UI[Mac interface]
  CORE <-- private tunnel --> REM[Other PC / mobile app]
```

## Journeys

**UJ-1 — A working day at the desk.** The user works at the Mac and wants every agent's state in one place, so that none sits waiting unnoticed.

1. The hub starts automatically with the Mac. It shows the agents that have not finished their work and are paused or asleep. (E01)
2. The user starts new agents in PhpStorm and describes their tasks there; the agents appear in the hub by themselves. Alternatively, the user launches an agent for a chosen project from the hub. (E01, E02)
3. The user watches the agents' progress in the hub and checks that all of them are working. (E01, E04)
4. An agent stops and waits for the user, which is visible in the hub. The user goes to it and resolves its question, and the agent continues. (E03, E02)
5. When an agent has finished, or the user decides it is no longer needed, the user removes it from the hub. (E01)
6. Later, the user can bring an agent back by starting a new session from the session history, continuing that session. (E01, E02)

```mermaid
flowchart LR
  A[Mac starts: hub shows paused agents] --> B{New work}
  B -->|PhpStorm plugin| C[Agent appears in hub]
  B -->|Launch from hub| C
  C --> D[Watch progress]
  D -->|Agent waits for user| E[Highlighted: user resolves it]
  E --> D
  D -->|Done or not needed| F[Remove from hub]
  F -.->|Later| G[Continue from session history]
  G --> C
```

UJ-2, away from the desk on the phone or another PC, follows the same steps through E06 and is described when that epic is taken up.

## Epic map

Order as the user set it: Session roster and Steer & launch first, the meadow after the base epics, remote interfaces and the mobile app last. The core and its interface arrive with E01 and grow epic by epic (INV-1). The user kept Steer & launch as one epic. **First epic: E01**, because the core, its interface and the roster are what every other epic builds on, and it is the user's top priority.

### E01 — Session roster
Delivers the core, its interface and the sidebar. It shows the sessions of registered projects, however they were started, with live status and activity, including asleep sessions. It restores statuses after a hub restart or Mac wake, lets the user remove a session from the hub, and keeps the session history.
Done when: agents started in PhpStorm in two registered projects appear with the right status within the Passable band of hub state is fresh (OKR-4), and are still right after the hub restarts.
Moves OKR-2, OKR-4; lays the ground for OKR-1. Needs: nothing; settles core interface shape (OQ-1) first.
Saved for this epic:
- The hub starts automatically with the Mac and shows agents that have not finished their work and sit paused or asleep.
- Agents started in PhpStorm appear in the hub by themselves.
- The user removes an agent from the hub when it has finished or is no longer needed.
- Session history lets the user bring an agent back by continuing its session.

### E02 — Steer & launch
Delivers the full conversation stream, sending messages, interrupting, the artifacts an agent shares, launching an agent in a registered project, and continuing a session from history.
Done when: the user launches an agent in a project from the hub, follows its whole conversation, sends it a message and reviews an artifact it shared, all without PhpStorm.
Moves OKR-1. Needs: E01's roster and core interface; settles artifact sharing mechanism (OQ-2).
Saved for this epic:
- Launch an agent for a chosen project from the hub.
- Continue a session from the session history.

### E03 — Attention & approvals
Delivers the highlighting of sessions that wait for the user, and answering questions and permission prompts in the hub, with answers given in PhpStorm picked up (INV-2).
Done when: an agent waiting on a permission is highlighted, the user approves it in the hub, and an answer given in PhpStorm clears the hub within the Passable band of OKR-4.
Moves OKR-1, OKR-2, OKR-4. Needs: E01; E02's conversation view for answering questions.
Saved for this epic:
- An agent that stopped and waits for the user is visibly marked; the user goes to it and resolves its question.
- The user answers right in the hub; answering in PhpStorm stays possible, and the hub catches that answer at once.

### E04 — Subagent watchdog
Delivers each session's subagent tree, detection of silent subagents, a status ask to agents that are working (never to asleep ones, INV-6), and the stuck flag.
Done when: a subagent silent past the threshold is flagged within the Passable band of stuck subagents caught (OKR-3), while a long legitimate operation such as a 40-minute database import is not.
Moves OKR-3. Needs: E01; E02's messaging for the status ask.
Saved for this epic:
- Long silent work is normal: a large database import during checks can take about 40 minutes, and long autonomous operations about 30 minutes; the hub should still see activity in such cases.
- The user grows uneasy when one agent has worked for about 60 minutes in a session, then asks it for a status to learn whether it hangs or quietly finished and waits for an answer.
- Before marking an agent as stuck, the hub asks the agent for its status, if that is possible, to cut false alarms.

### E05 — Meadow view (later)
Delivers the meadow visualisation as another interface over the same core data (INV-1).
Done when: every session and subagent state the sidebar shows is also visible on the meadow.
Moves no OKR directly. Needs: E01–E04 data through the core interface only.
Saved for this epic:
- A 2D meadow map instead of a dry page of status panels. Agents are slimes coloured by project; subagents are smaller slimes circling their main slime.
- Animations: moving around; working, in several kinds (bubbling = thinking, writing on paper = writing code or docs, searching); sleeping; calling the user; appearing when a session starts and vanishing when it ends.
- Comes after the base epics; until then the hub's UI is the structured sidebar view alone.
- A sidebar with a structured view: agent statuses grouped by project, each project in its colour. Selecting an agent on the map highlights its slime and its subagent slimes.

### E06 — Remote interfaces & mobile app
Delivers the hub's interface on another device and a separate mobile app, both clients of the Mac's core over a private tunnel (INV-3).
Done when: from the phone, outside the home network, the user sees all sessions and approves a permission.
Moves OKR-1 and OKR-2 away from the desk. Needs: E01–E03.
Saved for this epic:
- The hub's interface opened on another device, e.g. a Windows PC, connected to the Mac's core.
- The mobile app is a separate app, a client of the core like any other interface.
- Connections work over the local network, protected by key signatures. The app must also be able to connect globally; the user's network has a static IP. Without global access the app loses its point.
- Remote interfaces (Windows PC, mobile app) can answer agents and grant permissions, not only watch.

## Deferred decisions and risks

| OQ | Decision or question | Settled by | Needed by |
|---|---|---|---|
| **OQ-1 — Core interface shape** | Protocol and contract of the core's interface (e.g. HTTP + event stream), its versioning, and how interfaces authenticate to it | Winston (architecture) | Before E01 build starts |
| **OQ-2 — Artifact sharing mechanism** | How an agent shares an artifact with the hub (e.g. a hub tool available in every session) without changing tracked project files | Winston (architecture) | Before E02 build starts |
| **OQ-3 — Status ask** | Whether and how the hub can ask a working agent or subagent for its status before flagging it stuck | E04 | Before E04 build starts |
| **OQ-4 — Stuck thresholds** | Silence thresholds and the false-alarm cap | User, from practice | During E04 use |
| **OQ-5 — Mobile app form and alerts** | Native app or installable web app, and how the phone is alerted without session content leaving the private path | Winston, with E06 | Before E06 build starts |

**Risks to the whole:**

| Risk | What is being done |
|---|---|
| The full conversation stream comes from Claude Code transcripts, whose format Anthropic says changes between versions | Winston isolates transcript reading behind one adapter that can be updated alone |
| The PhpStorm plugin's control route is undocumented and the plugin ships every 1–3 days | Official hooks carry attention and approvals; the plugin route is an optional enhancer behind an adapter |
