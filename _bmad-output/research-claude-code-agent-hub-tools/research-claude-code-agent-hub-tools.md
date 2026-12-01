---
title: 'technical research: Hub tools for managing and monitoring Claude Code agent sessions'
type: 'technical'
topic: 'Hub tools for managing and monitoring Claude Code agent sessions'
decision: 'Choose which existing tool(s) to install on this Mac to discover, monitor, steer, launch and remotely (phone) control Claude Code sessions incl. subagents, and identify gaps to build'
source: 'native run'
status: complete
preset: 'standard'
validation: 'normal'
created: '2026-12-01'
updated: '2026-12-01'
---

# technical research: Hub tools for managing and monitoring Claude Code agent sessions

**Decision this research serves:** Choose which existing tool(s) to install on this Mac to discover, monitor, steer, launch and remotely (phone) control Claude Code sessions incl. subagents, and identify gaps to build

## Executive summary

_Revised 2026-12-01 after a Deepen pass: the user rejected Anthropic Remote Control (session transcripts are stored on Anthropic servers; sessions carry sensitive client data) and works in PhpStorm through the third-party "Claude Code with GUI" plugin (now Swttch), not a terminal. Section 4 holds the new evidence; the original official-stack verdict is superseded._

**Do this:** build agent-hub as a small local service on this Mac. Use the official Claude Code mechanisms plus the plugin's own local control channel, and give it a phone web app reachable only over Tailscale Serve. No existing hub meets the new constraints. Each one either sees only sessions it launched, or reaches the phone through a third-party relay [22][16][18][33].

**What drives it:**

- **Discovery is already solved locally.** The plugin writes one registry file per live session with its `workingDir`, and `claude agents --json` is the supported way to read session state from outside [33][2]. Filtering either source by hub-registered project directories gives automatic pickup.
- **Approvals from the hub are officially possible.** A `PermissionRequest` hook runs alongside the plugin's stdio prompt: "whichever decides first applies". An `http` hook can wait on the hub for a human decision (600 s by default) and fails open to the IDE prompt if the hub is down [4]. The plugin also exposes an undocumented localhost route that can answer tools, send messages and report running/awaiting/idle [33].
- **Stuck subagents still need our own watchdog.** No official stall signal exists [4][5]. Use `SubagentStart` without `SubagentStop`, plus a trace file that stops growing [4][9].

**Biggest caveats:**

- The plugin's control route is internal and undocumented, and the plugin ships every 1–3 days [32][33]. Wrap it in an adapter, with official hooks as the fallback.
- The plugin's own remote access uses a Cloudflare quick tunnel, which breaks the no-third-party rule [33].
- iOS push needs either a Home-Screen web app on iOS 16.4+ [39] or ntfy's upstream relay. That relay sees only a message ID and a topic hash [38].

## 1. Official Claude Code capabilities

Anthropic now ships most of the hub primitives inside the CLI itself; what it does not ship is one desktop view that joins them.

**Remote Control (phone/web steering).** Remote Control mirrors a locally running session to claude.ai/code and the Claude iOS/Android app; execution and files stay on the Mac, and subagent progress syncs to the connected device, which can stop running subagents [1]. It is opt-in per session by default, but `remoteControlAtStartup: true` in user-level `~/.claude/settings.json` (or `/config` → "Enable Remote Control for all sessions") auto-connects every interactive `claude` process, each registering its own remote session [1]. Transport is outbound HTTPS only via the Anthropic API — no inbound ports — and the transcript is held on Anthropic servers while connected; optional Trusted Devices adds device enrolment and biometric step-up [1]. Two push toggles exist: "Push when actions required" (permission prompts, questions) and "Push when Claude decides" [1]. Limits: one remote session per process, the process must stay alive, `/resume` and `/plugin` are local-only, and it requires a Pro/Max/Ultra/Team/Enterprise login — API keys, long-lived tokens and non-Anthropic gateways are not supported [1]. The changelog shows active fixes to RC state reporting through v2.1.333 (e.g. sessions shown "running" while waiting on a dialog), so expect occasional status glitches (medium confidence) [7]. Server mode `claude remote-control` hosts up to 32 sessions per directory (`--spawn same-dir|worktree|session`) and can start sessions from the phone [1].

**Agent view and `claude agents --json` (local discovery).** `claude agents` (research preview) is a TUI over background sessions across all projects, grouped Needs input / Working / Ready / Completed, with peek-and-reply and dispatch [2]. It does **not** show interactive sessions open in other terminals (PhpStorm, tmux) until they are backgrounded with `/bg`, and subagents are not rows [2]. Its machine form, `claude agents --json [--all]`, does list interactive sessions too, with `cwd`, `pid`, `status` (busy/waiting/idle) and `waitingFor` (permission prompt, input needed, dialog open…), and the docs recommend polling it from supervisors and status bars; `~/.claude/jobs/*` is explicitly not a stable interface [2]. Background sessions are created with `claude --bg "<prompt>"` from the project directory and managed with `claude attach|logs|stop|rm` under a supervisor daemon that survives terminal close and sleep [2][8].

**Cross-session messaging.** On macOS, sessions see each other via `ListAgents` / `/list-agents` (subagents, teammates, other live local sessions with cwd) and exchange plain-text messages with `SendMessage` over per-session Unix sockets that never leave the machine; external scripts can post into a session's inbox via `CLAUDE_CODE_MESSAGING_SOCKET`, governed by `crossSessionInbound` (accept/hold/refuse) [3]. This is on by default — relevant to the isolation requirement (see Cross-dimension insights).

**Hooks, statusline, telemetry (signals).** Hooks in `~/.claude/settings.json` apply to every project without touching project files and also fire inside subagents with `agent_id`/`agent_type` [4]. Attention signals: `PermissionRequest` (immediate), `Notification` `permission_prompt` (~6 s), `idle_prompt` (~60 s after finishing), `elicitation_dialog`, `StopFailure` (`rate_limit`, `server_error`…) [4]. Subagent lifecycle: `SubagentStart` / `SubagentStop` (with `agent_transcript_path`) [4]. `"type": "http"` hooks POST straight to a local server and `"async": true` avoids blocking [4]. OpenTelemetry exposes session, tool and API events but no "stalled" or "waiting for input" event (medium confidence — heading-level check) [5].

**Launching scoped sessions.** No `--cwd` flag exists for `claude` itself; the supported pattern is to start the process in the project directory (`claude --bg`, interactive `claude`, or `claude -p` without `--bare`, which loads that directory's CLAUDE.md, hooks and MCP) [2][6].
**Other surfaces.** A global statusline script receives `session_id`, `cwd`, `transcript_path`, cost and context usage on each assistant message (plus an optional `refreshInterval`), so it works as a liveness and cost heartbeat — but it carries no pid and no waiting/permission state, and it goes quiet when idle [27]. Deep links (`claude-cli://open?cwd=<path>&q=<prompt>`) open a new terminal session in a chosen directory with the prompt pre-filled and never auto-sent [28]. Channels push external messages into a running session, but only for sessions launched with `--channels` and, during the preview, only allowlisted plugins [29]. Claude Desktop's cross-session tools see only sessions the desktop app runs itself, not terminal-started CLI sessions (whether its sidebar lists them was not established), and its worktree toggle is off by default (medium) [30].

## 2. Integration mechanics for any custom layer

**Transcripts are not an API.** Transcripts live at `~/.claude/projects/<cwd-slug>/<session-id>.jsonl` for 30 days by default, but Anthropic states the record format "changes between versions, so scripts that parse these files directly can break on any release" [8]. Subagent traces sit in `<session>/subagents/agent-<id>.jsonl` with a `.meta.json` (agentType, toolUseId, spawnDepth) and no back-pointer to the parent — the link exists only in the parent's `toolUseResult.agentId` (medium confidence; reverse-engineered on v2.1.233) [9][10]. Third-party tools discover live processes via the undocumented `~/.claude/sessions/<pid>.json` plus `kill(pid,0)` liveness checks (medium) [11].

**Stalled subagents are a real, unfixed problem.** Issue #107017 (subagents stuck 30–90 min on v2.1.317, filed 2026-11-03) was closed "not planned" by a bot for lack of a repro, and several other 2026 issues describe Task/subagent hangs without timeouts (medium — search snippets) [12]. No official stall signal exists [4][5], so a watchdog must infer it: process alive + `SubagentStart` without `SubagentStop` + subagent trace file not growing for N minutes (pattern, not a documented feature) [4][9].

**Input injection.** Ranked by support: Remote Control (official, any connected session) [1]; inbox socket / `SendMessage` (official, plain text only, ≤50 queued) [3]; `claude --resume <id> "prompt"` to a live *background* session (refuses piped I/O and `/`-prompts) [8]; `claude -p --resume` (docs warn two writers on one transcript can lose messages — use `--fork-session`) [6][8]. A `PermissionRequest` hook can hold an approval for the hook's timeout (600 s by default) and answer it from a hub (inferred from docs, untested) [4].

**Private phone access.** Tailscale Serve publishes a localhost port to `https://<device>.<tailnet>.ts.net` for tailnet members only (Funnel is the public variant — not allowed here), injects verified `Tailscale-User-Login` headers and recommends the backend bind to localhost [13].

## 3. Third-party landscape and finalists

**Screen.** Sixteen candidates were mapped [25]. Cut: claude-squad (git worktree per session, no external discovery, no release since 2026-08-20) [21]; CloudCLI/claudecodeui (reads `~/.claude` history, but live control of foreign sessions and auth undocumented; AGPL) [20]; Opcode (no release since 2025-08-31), Crystal (frozen, renamed Nimbalyst), VibeTunnel (no push since 2026-08-05), Omnara (pivoted to managed agents) [25]; CCManager, vibe-kanban, Sculptor (worktree/launch-oriented or unverified fit — READMEs not read, low confidence) [25]; cltop/ccmon/ccmonitor (0–2 stars hobby projects) [25]. The only practitioner retrospective found (HN, ~2026-04, stale) shows people mostly juggling plain worktrees, mentioning none of these hubs (low) [31].

**claudectl** (mercurialsolo/claudectl, Rust, MIT). The only candidate that discovers *every* session regardless of terminal: it reads `~/.claude/sessions/*.json` pid files, checks liveness with `ps -p`, and maps transcripts under `~/.claude/projects` [11]. Status is heuristic — "needs input" when a tool call is pending and CPU < 2%, "idle" after 10 min — plus README-claimed stall and loop detection [11][14]. Input and approvals are typed into the terminal via tmux, Kitty or AppleScript for iTerm2/Terminal.app/Ghostty/Warp; JetBrains terminals are absent from the support table, so input there is likely unsupported (inference), and visible launch works only in tmux/Kitty/WezTerm/GNOME Terminal [14]. No web UI or phone surface: a localhost JSON API with a plaintext bearer token [14]. `init` writes global hooks to `~/.claude/settings.json`; its optional plugin "brain gate" **auto-approves low-risk calls by built-in rules** when no local LLM is configured [11][14]. Health: 205 stars, 2 contributors, created 2026-04, last release 2026-11-02, 102 open issues including #575 "docs describe unimplemented behaviour" and #474 PID reuse [15][25].

**agent-deck** (asheshgoplani/agent-deck, Go, MIT). A tmux-based fleet manager that sees **only the `agentdeck_*` sessions it launched**; existing sessions are left untouched [22]. Strong on launch (`agent-deck launch . -c claude`), attention (tmux status bar, desktop notifications, web push) and phone access: web UI on 127.0.0.1:8420, refuses a non-loopback bind without a token, documented Tailscale Serve HTTPS, `--read-only` mode [22][23]. Its phone "Conductor" is a supervising Claude session bridged to Telegram/Slack/Discord/Mattermost — third-party servers, which fails G2 if used [23]. Footprint: global hooks auto-repaired by the TUI, `~/.tmux.conf` edit (skippable), and the optional skills manager writes `.agent-deck/skills.toml` and `.claude/skills` *into projects* (avoid for G3); telemetry opt-in, off by default [24]. Health: 1,342 stars, ~200 contributors, release v1.16.42 on 2026-11-29, 3 open issues [25].

**cmux** (manaflow-ai/cmux, macOS terminal, GPL-3.0 core / BSL relay). Best attention UX and the only tool rendering subagents and teammates as native panes, but it sees only sessions running inside its own panes [16]. Its iOS app (TestFlight beta) streams directly phone→Mac over Tailscale or WireGuard with a "Tailscale Only" option; account and pairing metadata live on cmux servers, and notification content passes through cmux servers and APNs unless "Hide content" is on (medium) [17]. Adopting it means moving agent terminals out of PhpStorm.

**Happy** (slopus/happy, MIT). E2E-encrypted phone client with a self-hostable relay, but only for sessions started through `happy claude`; 1,115 open issues signal doc–reality gaps [18][19][25]. Its default hosted relay is not a private network, so it passes G2 only self-hosted on the tailnet.

**Decision matrix** (scores 0–5; weight × score / 5; re-weight freely):

| Criterion (weight) | A. Official stack | B. claudectl | C. agent-deck | D. cmux | E. Happy |
|---|---|---|---|---|---|
| R1 discover all sessions (20) | 4 — `claude agents --json` lists interactive + bg; RC lists all on phone [2][1] | 4 — terminal-agnostic pid scan, unofficial files [11] | 1 — own sessions only [22] | 1 — own panes only [16] | 1 — `happy claude` only [18] |
| R5 attention (20) | 4 — `waitingFor`, push, hooks [2][1][4] | 3 — CPU heuristic [11] | 3 — good, own sessions only [23] | 4 — native notifications, own panes [16] | 3 [18] |
| R2 activity + stall detection (15) | 2 — status only, no stall signal [2][5] | 3 — stall/loop claimed, subagent rows unconfirmed [14] | 2 [24] | 3 — subagent panes [16] | 1 |
| R6 phone, private (15) | 5 — auto-connect + push, official relay allowed by policy [1] | 1 — localhost API only [14] | 3 — web UI via Tailscale Serve, own sessions [23] | 3 — Tailscale beta app [17] | 3 — E2E, self-host needed for G2 [19] |
| R3 interact/approve (15) | 4 — RC reply/approve; `attach` locally [1][2] | 2 — JetBrains not in support list [14] | 3 — own sessions [22] | 4 — it is the terminal [16] | 4 [18] |
| R4 scoped launch (10) | 3 — `cd && claude --bg`, deep link; no phone picker [2][28][1] | 2 — limited terminals [14] | 4 [22] | 3 [16] | 3 [18] |
| Ecosystem health (5) | 4 — official, parts in research preview [2] | 1 — 2 contributors, #575 [15] | 4 [25] | 4 [25] | 3 [25] |
| **Weighted total /100** | **75** | **51** | **52** | **60** | **52** |

Gates: all five pass G1. G2 fails for agent-deck Conductor and Happy's hosted relay (avoidable). G3 passes for all when project-writing options are left off (agent view worktrees, agent-deck skills manager, claudectl project hooks).

## 4. Deepen — revised constraints, the PhpStorm plugin, and private control (2026-12-01)

**Revised constraints.** G2 now excludes every third-party data path for session content, Anthropic Remote Control included. Phone access must come from a hub on this Mac over a private network. G3 is relaxed: untracked local files in client projects (e.g. `.claude/settings.local.json`) may change. R1 is scoped to project directories registered in the hub.

**The PhpStorm plugin.** "Claude Code with GUI" is a third-party plugin (JetBrains Marketplace 30313, vendor yhk1038), now renamed Swttch. Version 0.39.1 shipped on 2026-11-30, about 20 releases in the six weeks before it [32]. The license is AGPL-3.0 per the repo and GPL-3.0 per the Marketplace [32][33]. For each chat it spawns `claude -p --output-format stream-json --input-format stream-json --permission-prompt-tool stdio`, without `--bare` and without narrowing setting sources. It answers permission prompts, questions and plan approvals itself over stdin [33].

It records every live CLI in `~/.claude-code-gui/cli-registry/<pid>.json`, with the session ID, working directory, owning backend PID and a control port and token. It also serves `POST 127.0.0.1:<port>/internal/session-control` with these actions [33]:
- `activity`: running / awaiting / idle;
- `send_message`, `answer_tool`, `interrupt`, `start_session`, `await_turn_end`.

Only the owning backend may write to a session's stdin, so a hub must never run its own `claude --resume` on a held session [33]. Idle sessions are stopped after 60 s with no visible screen and no activity, then resumed with `--resume` on next use [33]. A companion MIT MCP server, `@swttch/session-manager-mcp`, lists and steers sessions through `claude agents --json` and transcripts [35]. The plugin's own remote access runs over a Cloudflare quick tunnel, so it must stay off under G2 [33]. Open issues include a chat stuck on "Crafting…" forever and about 500% CPU while idle [34].

**Official control paths for these sessions.**
- *Evaluation order:* permission evaluation runs hooks → deny → ask → mode → allow → the prompt tool [37]. A `PreToolUse` decision cannot override deny or ask rules [36].
- *Approvals:* a `PermissionRequest` hook races the host's prompt tool, and whichever decides first applies [4].
- *Hub-side waiting:* an `http` hook POSTs its input and waits up to its timeout, 600 s by default, with no documented maximum. A timeout or connection failure is non-blocking unless `onFailure: "block"` is set [4].
- *Messages into a session:* `-p` sessions bind the cross-session inbox socket unless started with `--bare` [3]. Messages arrive between tool calls, or start a new turn when the session is idle. They cannot approve anything, and held messages expire after 5 minutes in `-p` unless the session's `crossSessionInbound` is `accept` [3].
- *Subagent visibility:* `SubagentStart` and `SubagentStop` work in `-p` with no documented exception. `SubagentStop` carries the subagent's transcript path [4].

**Private phone access.** Tailscale Serve puts tailnet-only HTTPS in front of a localhost app and injects verified `Tailscale-User-Login` headers [13]. Two push options:
- *Web Push on iOS* works only for a Home-Screen web app on iOS/iPadOS 16.4+, with permission requested by a direct user gesture [39].
- *Self-hosted ntfy* needs an upstream relay such as ntfy.sh for instant iOS delivery. That relay sees only the message ID, a SHA-256 hash of the topic URL and the text "New message"; the phone fetches the content from your own server [38].

CloudCLI discovers sessions from `~/.claude` history and can resume them, but does not claim to attach to a live process it did not start [20].

**Decision matrix v2** (same weights, revised gates; "Custom hub" scores are design potential over documented and observed primitives, not a built product):

| Criterion (weight) | A′. Official only, no RC | D. cmux | F. Custom hub (official + Swttch route) |
|---|---|---|---|
| R1 discover in registered dirs (20) | 4 — `agents --json` [2] | 1 — own panes; requires leaving the plugin [16] | 5 — registry `workingDir` + `agents --json` [33][2] |
| R5 attention (20) | 3 — status only; no phone [2] | 4 — own panes only [16] | 4 — hooks + `activity` (awaiting) [4][33] |
| R2 activity + stall (15) | 2 [2][5] | 3 [16] | 4 — watchdog to build on hooks [4][9] |
| R6 phone, private (15) | 0 — RC excluded | 2 — Tailscale beta app; notification content via cmux servers unless hidden [17] | 4 — PWA over Tailscale Serve; iOS push limits [13][39][38] |
| R3 interact/approve (15) | 1 — local attach only [2] | 3 — own sessions [16] | 4 — `PermissionRequest` race + `answer_tool`/`send_message` [4][33] |
| R4 scoped launch (10) | 3 [2][28] | 3 [16] | 3 — `start_session` (internal) or `cd && claude` [33][2] |
| Ecosystem health (5) | 4 [2] | 4 [25] | 3 — own code + undocumented, fast-moving plugin API [32][33] |
| **Weighted total /100** | **47** | **48** | **81** |

## Cross-dimension insights

- **The official feed beats every third-party discovery method, yet no tool uses it.** `claude agents --json` reports interactive and background sessions with `waitingFor` [2]; claudectl instead parses undocumented pid files and transcripts whose format Anthropic says changes between releases [8][11], and neither claudectl nor agent-deck consumes the official JSON. A thin custom layer on the official feed is cheaper and more durable than adopting a young parser.
- **Isolation needs two global switches, not a tool.** Dispatched background sessions write worktrees into `<project>/.claude/worktrees/` by default — fixable globally with `worktree.bgIsolation: "none"` [2][26]. Cross-session messaging is on by default and lets any session list others' working directories and message them [3]; `crossSessionInbound` governs inbound messages, but whether listing can be disabled was not found — this matters for the "agents must not see each other" requirement.
- **Phone coverage depends on process type.** Remote Control auto-connect is documented for interactive processes only, one remote session each, and the process must stay alive [1]; agent view's TUI only lists background sessions [2]. Whether a `claude --bg` session also auto-connects to Remote Control is not documented — if it does not, hub-launched agents should be interactive sessions (e.g. in tmux) to reach the phone. This is an open question that shapes the launcher design.
- **Stall detection is the real gap.** Hangs are reported and unfixed [12]; no official signal exists [4][5]; claudectl's needs-input status is a CPU heuristic [11] and its stall check is cost-based ("spending money but producing no edits") [14]; neither is confirmed at subagent level. Only hook events (`SubagentStart` without `SubagentStop`) plus trace-file growth give a subagent-level signal [4][9].

- **The constraint change flips the verdict.** Remote Control was the official stack's phone surface [1]. It is also documented only for interactive processes, while the plugin runs `-p` sessions [1][33]. With RC out, nothing off the shelf delivers private phone control, and the build path wins (matrix v2).
- **Two control channels with different durability.** Official hooks are documented and work for any session that loads user settings [4]. The plugin's route is richer (`activity`, `answer_tool`) but internal [33]. Design the hub so official hooks carry approvals and attention, and the plugin route is an optional enhancer.
- **Parked is not ended.** The plugin stops idle sessions after 60 s and resumes them later [33]. A session vanishing from the registry and `agents --json` therefore does not mean the work is finished, so the hub needs a "parked" state keyed by session ID.
- **Isolation versus the inbox.** Cross-session messaging is accepted by default for sessions that prompt [3]. Setting `crossSessionInbound: "accept"` globally would let any local session inject text into any other, which is the opposite of G4. Prefer the plugin's `send_message` for plugin sessions, and consider `refuse` globally once the hub's channels are proven [3][33].

## Recommendations

_Revised after the Deepen pass. The earlier recommendation to enable Remote Control is withdrawn (G2)._

1. **Build agent-hub as a local service with a phone web app (confidence: medium — design over documented primitives plus one undocumented API).**
   - *Discovery:* plugin registry ∪ `claude agents --json`, filtered by registered project directories [33][2].
   - *Events:* global async `http` hooks (`SessionStart/End`, `SubagentStart/Stop`, `Notification`, `StopFailure`) [4].
   - *Approvals:* a blocking `PermissionRequest` http hook with fail-open fallback to the IDE [4].
   - *Subagent watchdog:* start without stop, plus a silent trace file [4][9].
   - *Steering plugin sessions:* through the plugin's localhost route, behind an adapter [33].
   - *UI:* localhost only, published with `tailscale serve`, never Funnel [13].
   - Feeds the PRD and architecture of agent-hub.
2. **Keep the PhpStorm plugin and leave its remote access off.** It already exposes the hooks the hub needs. Its Cloudflare tunnel violates G2 [33].
3. **Phone notifications without content leakage (confidence: medium).** Prefer Web Push from a Home-Screen web app (iOS 16.4+) [39]. Otherwise use self-hosted ntfy with content-free pushes ("session X needs attention"), so the iOS upstream sees only IDs [38].
4. **Global settings only (confidence: high).**
   - `worktree.bgIsolation: "none"` before using any background dispatch [2][26].
   - No `remoteControlAtStartup` [1].
   - Hub hooks in `~/.claude/settings.json`. Use per-project `.claude/settings.local.json` only if a project needs an override (allowed by G3).
5. **Runner-up: none off the shelf.** cmux becomes relevant only if you leave the GUI plugin for a terminal workflow [16]. CloudCLI is a history viewer, not a live controller [20].
6. **Reversibility hedge.** Hooks are user-level keys, and the plugin adapter is one module. If the plugin's route changes, the hub degrades to official hooks plus the inbox without losing discovery.

## Open questions

Each is a short local test on this Mac before the architecture is fixed:

- When a `PermissionRequest` hook decides first, does the plugin's approval card close, or does it stay as a stale prompt? Not documented [4][33].
- Does `claude agents --json` report `waitingFor` while a plugin session waits on `--permission-prompt-tool stdio`? It lists plugin sessions locally, but `waitingFor` was not observed [2].
- Do user-level hooks fire inside plugin-spawned sessions? Expected, since there is no `--bare` and setting sources are not narrowed, but not confirmed [33].
- Does an idle `-p` stream-json session start a new turn when an inbox message arrives [3]?
- Does an iOS Home-Screen web app served from a `*.ts.net` origin get Web Push [39][13]?
- Is cross-session listing (`ListAgents`) itself disableable, or only inbound messages [3]?

Staleness note: a selection report older than two quarters should be refreshed before anyone acts on it.

## Source appendix

Docs pages on code.claude.com carry no publication date; "2026-12 (live)" means current as of access.

| # | Supports | Publisher | Pub date | Accessed | Confidence |
|---|---|---|---|---|---|
| [1] | Remote Control: auto-connect, transport, push, plans, server mode, subagent sync | [Anthropic — Remote Control docs](https://code.claude.com/docs/en/remote-control) | 2026-12 (live) | 2026-12-01 | high |
| [2] | Agent view, `claude agents --json` fields, `--bg`, worktree default | [Anthropic — Agent view docs](https://code.claude.com/docs/en/agent-view) | 2026-12 (live, research preview) | 2026-12-01 | high |
| [3] | Cross-session messaging, inbox socket, `crossSessionInbound` | [Anthropic — Cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging) | 2026-12 (live) | 2026-12-01 | high |
| [4] | Hook events, fields, global config, http/async hooks | [Anthropic — Hooks reference](https://code.claude.com/docs/en/hooks) | 2026-12 (live) | 2026-12-01 | high |
| [5] | OpenTelemetry metrics/events, no stall event | [Anthropic — Monitoring usage](https://code.claude.com/docs/en/monitoring-usage) | 2026-12 (live) | 2026-12-01 | medium |
| [6] | Headless `-p`, `--bare`, stream-json, resume caveats | [Anthropic — Headless mode](https://code.claude.com/docs/en/headless) | 2026-12 (live) | 2026-12-01 | high |
| [7] | Recent Remote Control state-reporting fixes | [Anthropic — claude-code CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md) | v2.1.330–2.1.333 (undated) | 2026-12-01 | medium |
| [8] | Transcript location, format instability, resume to bg session | [Anthropic — Sessions docs](https://code.claude.com/docs/en/sessions) | 2026-12 (live) | 2026-12-01 | high |
| [9] | Subagent trace files and meta.json layout | [F. D. Pearce — Inside the subagent trace file](https://frederick-douglas-pearce.github.io/blog/2026/inside-the-subagent-trace-file/) | 2026-06-11 | 2026-12-01 | medium |
| [10] | No parent pointer in subagent traces; request closed | [GitHub anthropics/claude-code #32175](https://github.com/anthropics/claude-code/issues/32175) | 2026-03-08 | 2026-12-01 | medium |
| [11] | claudectl discovery, liveness, status heuristic, hooks | [mercurialsolo — claudectl source](https://github.com/mercurialsolo/claudectl/tree/main/crates/claudectl-core/src) | 2026-11 (main) | 2026-12-01 | high |
| [12] | Subagent hangs unfixed | [GitHub anthropics/claude-code #107017](https://github.com/anthropics/claude-code/issues/107017) | 2026-11-03 | 2026-12-01 | high (others in snippets: medium) |
| [13] | Tailscale Serve tailnet-only, identity headers | [Tailscale — Serve docs](https://tailscale.com/kb/1312/serve) | 2026-01-20 | 2026-12-01 | high |
| [14] | claudectl features, terminal support, brain gate, API | [mercurialsolo — claudectl README & terminal-support](https://github.com/mercurialsolo/claudectl) | 2026-11-02 | 2026-12-01 | medium |
| [15] | claudectl open issues (#575, #619, #474) | [GitHub API — claudectl issues](https://api.github.com/repos/mercurialsolo/claudectl/issues?state=open) | 2026-10/11 | 2026-12-01 | high |
| [16] | cmux features, subagent panes, notifications, license | [manaflow-ai — cmux repo](https://github.com/manaflow-ai/cmux) | 2026-12 (push) | 2026-12-01 | medium |
| [17] | cmux iOS direct Tailscale/WireGuard transport, beta | [Manaflow — cmux iOS docs](https://cmux.com/docs/ios) | 2026 (undated) | 2026-12-01 | medium |
| [18] | Happy wrapper model, E2E relay | [slopus — happy repo](https://github.com/slopus/happy) | 2026-12 (push) | 2026-12-01 | medium |
| [19] | Happy self-hosted relay | [Happy — self-hosting guide](https://happy.engineering/docs/guides/self-hosting) | undated | 2026-12-01 | medium |
| [20] | CloudCLI/claudecodeui discovery and access | [siteboon — claudecodeui repo](https://github.com/siteboon/claudecodeui) | 2026-11-27 | 2026-12-01 | medium |
| [21] | claude-squad worktree model, release recency | [smtg-ai — claude-squad repo](https://github.com/smtg-ai/claude-squad) | 2026-08-20 | 2026-12-01 | high |
| [22] | agent-deck own-sessions-only, launch, architecture | [asheshgoplani — agent-deck README/architecture/FAQ](https://github.com/asheshgoplani/agent-deck) | 2026-11-29 | 2026-12-01 | high |
| [23] | agent-deck web UI, Tailscale Serve, Conductor bridges | [asheshgoplani — agent-deck remote & conductor docs](https://github.com/asheshgoplani/agent-deck/tree/main/docs/guide) | 2026-11 (main) | 2026-12-01 | high |
| [24] | agent-deck hooks, worktrees, skills manager, telemetry | [asheshgoplani — agent-deck hooks/sessions/TELEMETRY docs](https://github.com/asheshgoplani/agent-deck/tree/main/docs) | 2026-11 (main) | 2026-12-01 | high |
| [25] | Repo metrics snapshot for all candidates | [GitHub REST API](https://api.github.com/) | 2026-12-01 snapshot | 2026-12-01 | high (metadata) |
| [26] | `worktree.bgIsolation` scope "Any file" | [Anthropic — Settings reference](https://code.claude.com/docs/en/settings-reference) | 2026-12 (live) | 2026-12-01 | high |
| [27] | Statusline JSON fields and timing | [Anthropic — Statusline docs](https://code.claude.com/docs/en/statusline) | 2026-12 (live) | 2026-12-01 | high |
| [28] | Deep links launch in chosen cwd, prompt not auto-sent | [Anthropic — Deep links docs](https://code.claude.com/docs/en/deep-links) | 2026-12 (live) | 2026-12-01 | high |
| [29] | Channels push into running sessions (preview) | [Anthropic — Channels docs](https://code.claude.com/docs/en/channels) | 2026-12 (live, research preview) | 2026-12-01 | high |
| [30] | Desktop sees only its own sessions; worktree toggle off | [Anthropic — Desktop docs](https://code.claude.com/docs/en/desktop) | 2026-12 (live) | 2026-12-01 | medium |
| [31] | Practitioner retrospective on parallel sessions | [Hacker News thread](https://news.ycombinator.com/item?id=47573483) | ~2026-04 | 2026-12-01 | low |
| [32] | Plugin identity, versions, cadence, downloads, license | [JetBrains Marketplace — plugin 30313](https://plugins.jetbrains.com/api/plugins/30313) | 2026-11-30 | 2026-12-01 | high |
| [33] | Plugin spawn flags, stdio approvals, registry, `/internal/session-control`, idle stop, Cloudflare tunnel | [Swttch — swttch repo (README and source)](https://github.com/Swttch/swttch) | 2026-12-01 (push) | 2026-12-01 | high |
| [34] | Plugin stuck-session and CPU issues | [GitHub — Swttch/swttch issues](https://github.com/Swttch/swttch/issues) | 2026 | 2026-12-01 | high |
| [35] | `@swttch/session-manager-mcp` capabilities | [npm — @swttch/session-manager-mcp](https://www.npmjs.com/package/@swttch/session-manager-mcp) | v0.5.6 | 2026-12-01 | high |
| [36] | Permission rule order; PreToolUse cannot override deny/ask | [Anthropic — Permissions docs](https://code.claude.com/docs/en/permissions) | 2026-12 (live) | 2026-12-01 | high |
| [37] | Full evaluation order ending at the prompt tool | [Anthropic — Agent SDK permissions](https://code.claude.com/docs/en/agent-sdk/permissions) | 2026-12 (live) | 2026-12-01 | high |
| [38] | ntfy iOS upstream relay sees only ID and topic hash | [ntfy — Configuration docs](https://docs.ntfy.sh/config/) | live | 2026-12-01 | high |
| [39] | Web Push on iOS requires a Home-Screen web app on 16.4+ | [WebKit — Web Push for Web Apps on iOS and iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) | 2023-02-16 | 2026-12-01 | high (old but canonical) |

## Staleness map

Windows: versions/features 1 month · ecosystem signals 6 months · AI landscape 3 months · patterns 24 months.

| Claim group | Class | Re-check by |
|---|---|---|
| Remote Control, agent view, `bgIsolation`, cross-session messaging, hooks [1][2][26][3][4] | version | 2027-01-01 |
| Candidate landscape and screen [25] | landscape | 2027-03-01 |
| claudectl capabilities and health [11][14][15] | ecosystem | 2027-05-02 |
| Subagent hang issues [12] | ecosystem | 2027-05-03 |
| agent-deck capabilities and health [22][23] | ecosystem | 2027-05-29 |
| cmux capabilities and iOS transport [16][17] | ecosystem | 2027-06-01 |
| Swttch plugin flags, registry, control route [32][33][35] | version | 2027-01-01 |
| Permission order, PermissionRequest race, inbox for `-p` [4][36][37][3] | version | 2027-01-01 |
| ntfy iOS relay behaviour [38] | pattern | 2028-12-01 |
| Tailscale Serve [13] | pattern | 2028-01-20 |

Earliest re-check: **2027-01-01** — the official Claude Code features and the Swttch plugin (released every 1–3 days) move fastest; re-check the plugin's control route on every plugin update.
