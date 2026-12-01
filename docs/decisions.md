# Decisions

Newest first. Each entry: date, decision, reason. Supersede an entry by adding a new one that names it; do not edit history.

## 2026-12-01 — MVP scope, epic order and acceptance floor (PRD)

The agent-hub MVP is defined in the [initiative PRD](../_bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md). Acceptance floor: the user leads several agents in different projects through the hub without opening PhpStorm. Epic order:
1. E01 Session roster.
2. E02 Steer & launch.
3. E03 Attention & approvals.
4. E04 Subagent watchdog.
5. E05 Meadow view (later).
6. E06 Remote interfaces & mobile app (last).

The user alone judges success; OKR bands are a starting point to tune in practice.

## 2026-12-01 — One core on the Mac, every UI is a network client

All hub logic lives in a core that runs where the agents run (the Mac) and reads them directly. Interfaces hold no logic and talk to the core only over the network: the Mac UI, a Windows PC, the mobile app, and later richer visualisations. This replaces the earlier idea of hubs switching between sending and receiving modes. Each epic carries both its core and its interface part. Reason: one protocol for every device, and a UI can be replaced later without touching the logic.

## 2026-12-01 — The hub is a full conversation client

The hub shows each agent's full conversation stream, not only its status. Remote interfaces can answer agents and grant permissions, not only watch.

## 2026-12-01 — Answer anywhere

The user may answer an agent in the hub or in PhpStorm. The first answer wins, and the hub picks up an answer given elsewhere within seconds (PRD OKR-4). Verified feasible: a `PermissionRequest` hook decision resolves the plugin's card (`spikes/hook-probe/README.md`).

## 2026-12-01 — Artifacts are shared explicitly by the agent

The hub shows only the artifacts an agent chooses to share for review: a results document, or documents it refers to in chat. It never lists every changed file, since there can be countless and they would overload the hub.

## 2026-12-01 — Agents never depend on the hub

Agents do not react to the hub's state. When the hub fails or restarts, or the Mac sleeps, agents behave as if there were no hub. On recovery the hub re-reads agent processes and restores statuses. It never resumes an agent on its own: an agent asleep after Mac sleep is shown as asleep.

## 2026-12-01 — Stuck detection asks before it flags

Long silent work is normal: database imports take about 40 min, and autonomous runs about 30 min. The user grows uneasy around 60 min. Before flagging a working agent as stuck, the hub asks it for its status where possible, and it never messages an asleep agent. Thresholds are tuned in practice.

## 2026-12-01 — Meadow view comes after the base epics

The planned rich UI is a 2D meadow:
- agents appear as slimes coloured by project, and subagents as small slimes circling them;
- animations show thinking, writing, searching, sleeping, calling the user, and appearing or vanishing;
- a sidebar groups agents by project.

Until then the MVP UI is the structured sidebar alone. The core must expose each agent's activity kind and each project's colour.

## 2026-12-01 — Hub start at login is configured by the user

The hub must start cleanly at login. The user sets up the macOS autostart separately.

## 2026-12-01 — Global access only through a private tunnel

Remote interfaces (another PC, the mobile app) must work from anywhere, or they lose their point. They connect through a private tunnel authenticated by keys, e.g. self-hosted WireGuard on the user's static IP, or Tailscale. The hub never listens on a public port. Refines "Anthropic Remote Control is not used".

## 2026-12-01 — Anthropic Remote Control is not used

Remote Control stores the session transcript on Anthropic servers while connected. The user's sessions handle security-sensitive client data, so phone access must come from the hub itself over a private network. See G2 in [requirements.md](requirements.md).

## 2026-12-01 — Discovery is scoped to registered project directories

The user registers project directories in the hub. The hub picks up any agent started in those directories automatically; it does not need to track sessions elsewhere.

## 2026-12-01 — Local untracked project files may be changed

For hub integration, agents may add or change local, untracked files in client projects (e.g. `.claude/settings.local.json`). Tracked files stay untouched. Name the project before touching it.

## 2026-12-01 — The PhpStorm entry point is the "Claude Code with GUI" plugin

The user works through this plugin, not the IDE terminal. Integration must support the sessions it spawns (see [environment.md](environment.md)).

## 2026-12-01 — Research before building

Adopt an existing tool where one fits; build only the gaps. Hub tools research: `_bmad-output/research-claude-code-agent-hub-tools/`.

## 2026-12-01 — Languages

Code, comments, commits and documents in English; conversation with the user in Ukrainian.

## 2026-12-01 — Global machine changes are allowed

Agents may install global tools and change `~/.claude/` settings, hooks and MCP config without asking first.
