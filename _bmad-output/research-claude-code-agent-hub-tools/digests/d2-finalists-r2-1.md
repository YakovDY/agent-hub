# D2 finalists, round 2: claudectl vs agent-deck (deep evaluation)

Accessed 2026-12-01. Repos verified by search plus the GitHub API: **mercurialsolo/claudectl** (Rust) [F1] and **asheshgoplani/agent-deck** (Go) [F15]. The name "claudectl" is also used by an unrelated Python/PyPI project from babarmuhammad. This digest does not cover that one.

Budget note: the "≤10 sources" budget was counted by origin, not by file: 2 searches, the GitHub API, and the raw repo files of each project (README, docs and source were fetched with curl and grepped). Each finding below cites the exact file it came from.

## claudectl

**Q1 Discovery: yes for any Claude Code process, including IDE terminals. Method: file and process scan, no hooks needed.**
- `scan_sessions()` reads every `~/.claude/sessions/*.json` file. Claude Code writes these pid files for every interactive session, whatever launched it.
- It then calls `ps -o pid=,tty=,%cpu=,rss=,command= -p <pids>` to check liveness and get the TTY, CPU and arguments.
- It resolves each session's transcript at `~/.claude/projects/<slug>/<sessionId>.jsonl`. If that fails, it tries the `--resume` UUID, then the newest jsonl, then a search of all projects [F4][F5].
- So sessions in PhpStorm, plain terminals and tmux should all show up, because discovery does not depend on the terminal.
- Caveats:
  - In the default scan mode, the sweep deletes stale pid files it judges dead.
  - Liveness uses `kill(pid,0)`, and issue #474 says this "cannot survive PID reuse" [F11].
- Codex sessions are also scanned [F4].

**Q2 Subagents and stuck detection**
- Subagents: `scan_subagents()` reads subagent task `.jsonl` files from `/tmp/claude-{uid}/{project_slug}/{sessionId}/tasks/` and sets `active_subagent_count` plus a list of paths per session [F4]. I did not confirm whether the TUI shows each subagent as its own row; the code I read only shows a count and paths attached to the parent.
- Stuck detection comes from the transcript plus CPU [F6]:
  - **NeedsInput**: a `tool_use` with no matching tool_result and CPU below 2%, or low CPU for more than 5 seconds after the last message. This is how it infers a permission prompt.
  - **WaitingInput**: the last turn ended with `end_turn` within the last 10 minutes.
  - **Idle**: `end_turn` more than 10 minutes ago.
- Health checks [F3]:
  - "Stall detection — sessions spending money but producing no edits"
  - loop detection (repeated tool failures)
  - cost spikes
  - a "cognitive decay" score
  - file conflicts between sessions

**Q3 Interacting with sessions it didn't start: partly. It drives the terminal from outside, with no Claude-side channel.**

The terminal matrix [F7]:

| Terminal | Input and approve | Method |
|---|---|---|
| tmux | yes | pane control |
| Kitty | yes | `kitty @` |
| Ghostty | yes | AppleScript |
| iTerm2 | yes | AppleScript plus System Events |
| Terminal.app | yes | AppleScript plus System Events |
| Warp | yes | Command Palette plus System Events |
| WezTerm | no | switching only |

- iTerm2, Terminal.app and Warp need macOS Automation and Accessibility permissions.
- **JetBrains/PhpStorm terminals are not in the matrix**, so input and approval for those sessions is very likely unsupported. This is an inference from their absence.
- Separately, the Claude Code plugin's "brain gate" PreToolUse hook answers permission requests automatically [F8].
- There is also an MCP "agent bus" mailbox (`/inbox`, `/role`). It only works for sessions that have the plugin [F3].

**Q4 Launch**
- `launch::prepare(cwd, …)` checks that the directory exists and launches `claude` there [F9].
- A visible launch (`--new` / `n`) works only in tmux, Kitty, WezTerm, GNOME Terminal and Windows Terminal. It does **not** work in iTerm2, Terminal.app or Ghostty [F7].
- A plain launch creates no worktree.
- The supervisor/task queue does create worktrees when a task sets `git_ref` [F3].
- The optional team policy file `.claudectl/policy.toml` goes into the repo [F3].

**Q5 Attention**
- Dashboard states: NeedsInput, WaitingInput and Idle [F6].
- `claudectl --notify` sends desktop notifications when a session is blocked [F3].
- Issue #475: "Orchestrator notification is macOS-only" [F11].

**Q6 Remote/phone: no web UI and no mobile app.**
- `relay serve --http-port 9876 --auth-token …` exposes a JSON `GET /api/sessions` API.
- It "Binds 127.0.0.1 — it is plaintext with a bearer token, so forward the port" [F3].
- Machine-to-machine traffic uses its own relay mesh: invite codes, LAN discovery, and hive gossip every 12 seconds. I did not verify whether that traffic is encrypted.
- I found no Tailscale guidance.

**Q7 Footprint (heavy)**
- `claudectl init` merges global hooks into **`~/.claude/settings.json`** [F8]:
  - `PreToolUse[Bash]`, `PostToolUse[*]` and `Stop`, each running `claudectl --json`
  - a project mode writes `.claude/settings.local.json` instead
- The optional Claude Code plugin adds:
  - a brain-gate hook on every Bash, Write, Edit and NotebookEdit call. **With no local LLM it falls back to built-in rules that auto-approve calls it rates low-risk and deny ones it rates critical** [F3].
  - skills, slash commands and an MCP server [F3].
- State lives in `~/.claudectl/` (coord.db, bus.db, hive, relay, access secrets) [F11].
- Telemetry: the README says the only thing that leaves the machine is the optional question classifier, when `TYPESAFE_API_KEY` is set [F3]. I found no usage telemetry.

**Q8 Health** [F1][F2][F11]
- MIT licence, 205 stars, 23 forks.
- Created 2026-04-03.
- Latest release v0.92.4 on 2026-11-02, about 4 weeks with no push since then. Before that, about 12 releases between 2026-10-09 and 11-02.
- **102 open issues**, mostly filed by the author as roadmap items.
- Contributors: 2 (anon included).
- Scope drift: the repo description is now "Hive compute for coding agent swarms".
- Notable open bugs:
  - #575: "supervisor and relay docs describe behaviour that is not implemented"
  - #619: zombie hook child processes in long TUI runs
  - #618: budget kill is marked done before the kill runs
  - #474: PID reuse
  - #603 and #553: the test suite writes to the real `~/.claudectl`

## agent-deck

**Q1 Discovery: no. It manages only sessions it creates.**
- Every session is a tmux session named `agentdeck_*`, recorded in its `state.db`.
- The TUI "loads sessions from state.db, polls tmux" [F17].
- The FAQ says "Agent Deck creates its own tmux sessions with the prefix `agentdeck_*`. Your existing sessions are untouched" [F18].
- I found no import or adopt command for live external sessions (searched the CLI reference, FAQ and architecture doc).
- "Recall" (`G`) searches *transcripts* of every conversation on the machine, not live sessions [F19]. So **PhpStorm or plain-terminal sessions won't appear as live sessions**.

**Q2 Subagents and stuck detection**
- I found no per-subagent display. Its "sub-agents" are agent-deck child sessions that report to parent and conductor sessions [F17][F18].
- Status is Running, Waiting, Idle or Error. It comes from tmux `capture-pane` frames plus Claude hook events written to `hooks/<instance-id>.json` [F17][F20]:
  - PermissionRequest and Stop mean waiting
  - SessionEnd means dead
  - a synchronous PreToolUse hook means running
- Stuck handling: the conductor "never lets a `waiting` worker rot". Heartbeats run every 15 minutes by default as a safety net [F21]. I found no explicit stall or hang heuristic beyond this.

**Q3 Interaction (own sessions only)**
- It types with tmux `send-keys` and reads with `capture-pane` [F17].
- Messages between sessions go through an inbox delivered at Stop. The synchronous Stop hook returns `decision:"block"` so the pending messages get handled [F20].
- Open bug #3389: with `send_transport = "auto"`, the inbox wake is still typed into the pane [F16].
- Approvals happen by attaching (web terminal or TUI) or through the conductor auto-responding.

**Q4 Launch**
- `agent-deck launch . -c claude` creates and starts a session in the chosen directory [F15].
- Worktrees are optional (`--worktree`). The `subdirectory` location creates `repo/.worktrees/<branch>` **inside the repo**; the `sibling` location puts them next to it. `.worktreeinclude` and `.agent-deck/worktree-setup.sh` are read from the repo [F22].
- The skills manager, when you apply it, writes `.agent-deck/skills.toml` and `<project>/.claude/skills` [F19].

**Q5 Attention**
- Status glyphs and filters in the TUI.
- A tmux status-bar list of waiting sessions (`Ctrl+b 1–6`) [F19].
- A notify-daemon that raises desktop notifications [F17].
- Web push notifications with `web --push` (VAPID; they fire only when the tab is unfocused) [F23].
- A conductor that escalates to your phone [F21].

**Q6 Remote/phone: yes.**
- `agent-deck web` serves a web UI with the Command Center, a terminal websocket, costs and settings. Default bind is `127.0.0.1:8420` [F17][F23].
- A non-loopback bind is refused without `--token` or `--token-file`; without a token it "would expose an unauthenticated remote-code-execution surface".
- A tokened visit sets an HttpOnly cookie.
- The docs explicitly cover HTTPS through **Tailscale Serve**, and push requires a secure context [F23].
- Touch devices get a cropped tmux view.
- `--read-only` mode is available.
- Remote machines are reached over SSH [F17].

**Q7 Footprint**
- `agent-deck hooks install` writes Claude hooks into the settings of the active `CLAUDE_CONFIG_DIR`, which defaults to `~/.claude`, so they are **global**. It keeps existing user hooks [F20]. The exact file name `settings.json` is inferred from the phrases "installed settings" and "preserve user hooks".
- The TUI and the daemon "repair" drifted hooks automatically at startup [F20].
- The installer can change `~/.tmux.conf`; it backs the file up first and `--skip-tmux-config` skips it [F18].
- Config lives in `~/.config/agent-deck/config.toml`.
- `conductor setup` installs a launchd agent [F17].
- Telemetry: opt-in usage telemetry to **PostHog EU**, off by default. It asks once in the TUI, and `DO_NOT_TRACK=1` or `telemetry off` disables it. After consent there is also a daily `install.tick`, which can be suppressed with `owner = true`. Optional crash reports are off by default [F24].

**Q8 Health** [F15][F16]
- MIT licence, **1,342 stars**, 242 forks.
- Created 2025-12-03.
- Last release **v1.16.42 on 2026-11-29**, with about 12 releases between 10-18 and 11-29; last push 2026-12-01.
- **3 open issues** and 53 open PRs.
- About 203 contributors (anon included, from the pagination count).
- Open bugs, all from the last 2 days:
  - #3389: inbox wake is typed into the pane
  - #3359: `session fork` omits the environment preamble
  - #3338: a coordinator that quotes a worker's done line marks itself done

## agent-deck Conductor (phone feature)

- A conductor is a persistent Claude Code session, run by agent-deck, that monitors and orchestrates the other agent-deck sessions. It answers routine questions, escalates the rest, and runs a 15-minute heartbeat [F21].
- Phone access goes through a `bridge.py` daemon to a **Telegram bot** (`@BotFather` token), a **Slack** app (Socket Mode), **Discord** or **Mattermost**.
- Routing uses a `name: message` prefix. `NEED:` and `[urgent]` lines are pushed immediately; `[info]` lines are batched into a digest [F21].
- Transport is therefore those third-party chat platforms' servers. It is not end-to-end encrypted. That is an inference: Telegram bot chats and Slack/Discord are not E2E.
- "Watchers" (doorbells) let GitHub events, Gmail or ntfy wake the conductor [F21].
- It only supervises sessions agent-deck started.

## Findings

1. claudectl repo is mercurialsolo/claudectl: MIT, 205★, 23 forks, created 2026-04-03, pushed 2026-11-02 | https://api.github.com/repos/mercurialsolo/claudectl | GitHub API | live | accessed 2026-12-01 | high | primary
2. claudectl's latest release is v0.92.4 (2026-11-02); 12 releases from 10-09 to 11-02; 2 contributors | https://api.github.com/repos/mercurialsolo/claudectl/releases | GitHub API | live | accessed 2026-12-01 | high | primary
3. The claudectl README covers: init writes hooks; the plugin brain gate auto-approves low-risk calls when no LLM is set; stall/loop/cost health checks; `--notify`; relay HTTP API on 127.0.0.1 with a plaintext bearer token; supervisor worktrees; the only off-machine send is the `TYPESAFE_API_KEY` classifier | https://raw.githubusercontent.com/mercurialsolo/claudectl/main/README.md | mercurialsolo | main @ 2026-11 | accessed 2026-12-01 | high (self-description) | primary-doc
4. claudectl discovery scans `~/.claude/sessions/*.json`, maps transcripts in `~/.claude/projects`, and counts subagents from `/tmp/claude-{uid}/…/tasks/` | https://raw.githubusercontent.com/mercurialsolo/claudectl/main/crates/claudectl-core/src/discovery.rs | mercurialsolo | main | accessed 2026-12-01 | high | source
5. claudectl gets liveness, TTY, CPU and arguments via `ps -p`, with `kill(pid,0)` as fallback | https://raw.githubusercontent.com/mercurialsolo/claudectl/main/crates/claudectl-core/src/process.rs | mercurialsolo | main | accessed 2026-12-01 | high | source
6. claudectl's `infer_status`: NeedsInput when a tool_use is pending and CPU <2% (or low CPU >5s); WaitingInput when end_turn ≤10 min ago; Idle when >10 min | https://raw.githubusercontent.com/mercurialsolo/claudectl/main/crates/claudectl-core/src/monitor.rs | mercurialsolo | main | accessed 2026-12-01 | high | source
7. claudectl terminal matrix: input/approve via tmux, Kitty, Ghostty, iTerm2, Terminal.app, Warp; launch only via GNOME Terminal, Kitty, tmux, WezTerm, Windows Terminal; no JetBrains entry | https://raw.githubusercontent.com/mercurialsolo/claudectl/main/docs/terminal-support.md | mercurialsolo | main | accessed 2026-12-01 | high | primary-doc
8. claudectl init hooks are PreToolUse[Bash], PostToolUse[*] and Stop, running `claudectl --json`, written to `~/.claude/settings.json` (global) or `.claude/settings.local.json` (project) | https://raw.githubusercontent.com/mercurialsolo/claudectl/main/src/init/hooks.rs | mercurialsolo | main | accessed 2026-12-01 | high | source
9. claudectl launch checks the cwd exists, then runs claude there | https://raw.githubusercontent.com/mercurialsolo/claudectl/main/crates/claudectl-core/src/launch.rs | mercurialsolo | main | accessed 2026-12-01 | medium (grep only) | source
10. (reserved: the docs.rs/PyPI search result shows a second, unrelated "claudectl" on PyPI) | https://pypi.org/project/claudectl/ | search snippet | n/a | accessed 2026-12-01 | medium | lead
11. claudectl open issues (102), including #575 docs describing unimplemented behaviour, #619 zombie hooks, #618 budget kill, #474 PID reuse, #475 macOS-only notify, #603/#553 tests writing to the real `~/.claudectl` | https://api.github.com/repos/mercurialsolo/claudectl/issues?state=open | GitHub API | 2026-10/11 | accessed 2026-12-01 | high | issues
15. agent-deck repo is asheshgoplani/agent-deck: MIT, 1,342★, 242 forks, created 2025-12-03; README covers `agent-deck launch . -c claude`, web, conductor | https://api.github.com/repos/asheshgoplani/agent-deck + https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/README.md | GitHub / asheshgoplani | live | accessed 2026-12-01 | high | primary
16. agent-deck's latest release is v1.16.42 (2026-11-29); 3 open issues (#3389, #3359, #3338), 53 open PRs; about 203 contributors | https://api.github.com/repos/asheshgoplani/agent-deck/issues?state=open | GitHub API | live | accessed 2026-12-01 | high | issues
17. agent-deck architecture: tmux `agentdeck_*` sessions; capture-pane and send-keys; state.db; hook files `hooks/<id>.json`; web on 127.0.0.1:8420; notify-daemon as a launchd agent; SSH remotes | https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/docs/architecture.md | asheshgoplani | main | accessed 2026-12-01 | high | primary-doc
18. agent-deck FAQ: creates its own `agentdeck_*` tmux sessions, existing sessions untouched; installer backs up and edits `~/.tmux.conf` (skippable) | https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/docs/guide/faq.md | asheshgoplani | main | accessed 2026-12-01 | high | primary-doc
19. agent-deck sessions guide: Running/Waiting/Idle/Error status; tmux status-bar notifications; Recall over every conversation on the machine; skills manager writes `.agent-deck/skills.toml` and `.claude/skills` into the project; telemetry summary | https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/docs/guide/sessions.md | asheshgoplani | main | accessed 2026-12-01 | high | primary-doc
20. agent-deck Claude hooks: synchronous PreToolUse; PermissionRequest/Stop mean waiting; Stop-block inbox delivery; `hooks install` per CLAUDE_CONFIG_DIR; TUI auto-repairs hooks | https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/docs/claude-status-hooks.md | asheshgoplani | main | accessed 2026-12-01 | high (settings.json file name inferred) | primary-doc
21. agent-deck conductor: a persistent session supervising the fleet; Telegram/Slack/Discord/Mattermost bridge; 15-minute heartbeat; watchers | https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/docs/guide/conductor.md | asheshgoplani | main | accessed 2026-12-01 | high | primary-doc
22. agent-deck worktrees: sibling, subdirectory (`repo/.worktrees/`) or custom location; `.worktreeinclude`; `.agent-deck/worktree-setup.sh` | https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/docs/guide/worktrees.md | asheshgoplani | main | accessed 2026-12-01 | high | primary-doc
23. agent-deck web: default 127.0.0.1:8420; non-loopback bind refused without a token; Tailscale Serve HTTPS; `--push` VAPID web push; touch-device view; `--read-only` | https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/docs/guide/remote-and-web.md | asheshgoplani | main | accessed 2026-12-01 | high | primary-doc
24. agent-deck telemetry: opt-in, off by default, PostHog EU, `DO_NOT_TRACK`; daily install.tick after consent; crash reports off by default | https://raw.githubusercontent.com/asheshgoplani/agent-deck/main/TELEMETRY.md | asheshgoplani | main | accessed 2026-12-01 | high | primary-doc

(Numbers 12–14 are unused.)

## Leads
- claudectl `crates/claudectl-core/src/terminals/mod.rs` (46 KB): the exact send-keys/AppleScript approve path, and whether any approach works for a JetBrains terminal.
- claudectl TUI crate (`crates/claudectl-tui`): whether subagents get their own rows or only a count.
- claudectl relay transport: `docs/relay-protocol.md`, to check encryption and authentication on the peer mesh.
- agent-deck `docs/status-detection.md` and the `skills/agent-deck/references/sub-agents.md` reference.
- agent-deck `docs/conductor/telegram.md` and `slack.md`, for bridge security and allow-listing by user ID.
- agent-deck `install.sh`, for every file it writes and whether it calls `hooks install` automatically.

## Looked for, not found
- agent-deck importing or adopting **live** Claude sessions started outside it (searched the CLI reference, FAQ, architecture and sessions guide). None found; the FAQ implies it never touches them.
- agent-deck per-subagent display or an explicit hang/stall heuristic, beyond conductor escalation and the heartbeat.
- claudectl web UI, mobile UI or Tailscale guidance. Only the localhost JSON API.
- claudectl support for JetBrains/IDE terminals (for input or launch).
- Use of `claude agents --json` or `CLAUDE_CODE_MESSAGING_SOCKET` in either tool. claudectl uses the pid files plus `ps`; agent-deck uses tmux plus hooks.
- Usage telemetry in claudectl. None found.
