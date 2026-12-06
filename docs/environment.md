# Environment

Observed on this Mac on 2026-12-01. Re-check versions before relying on them.

- macOS, Claude Code CLI 2.1.333 at `~/.local/bin/claude`, Claude Max subscription.
- Toolchain available: git, uv, node (via nvm), docker, tmux.
- PhpStorm 2026.3 with the "Claude Code with GUI" plugin (`claude-code-gui` 0.39.2; 0.39.1 also supported). Its Node backend spawns one headless CLI process per chat: `claude -p --output-format stream-json --input-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --session-id <uuid>`. Permission prompts are answered by the plugin over stdio.
- The plugin is third-party (JetBrains Marketplace 30313, renamed **Swttch**, source github.com/Swttch/swttch), not Anthropic's "Claude Code [Beta]". It writes one registry file per live CLI at `~/.claude-code-gui/cli-registry/<pid>.json` (`pid`, `sessionId`, `workingDir`, `startedAt`, `owner.pid`, `control.port`, `control.token`) and serves an undocumented localhost control route `POST /internal/session-control` (header `x-ccg-token`). Never start a second `claude --resume` on a session the plugin holds — only its owning backend may write to the CLI's stdin.
- Never enable the plugin's remote access: it uses a Cloudflare quick tunnel (`*.trycloudflare.com`), which violates G2 in `docs/requirements.md`.
- Those plugin sessions appear in `claude agents --json` as `kind: "interactive"` with `status` busy/idle, and each has a `~/.claude/sessions/<pid>.json` file.
- PhpStorm also runs JetBrains' `air-plugin`, which can start its own `claude --resume <id> --settings <generated hooks file>` processes.
- Sessions the plugin spawns run with `CLAUDE_CODE_ENTRYPOINT=swttch-jetbrains`, `TERM=dumb`, `CI=true`, and an inbox socket at `/tmp/cc-socks/<pid>.sock`.
- `claude agents --json` (2.1.333) rows: `cwd`, `kind`, `name`, `pid`, `sessionId`, `startedAt`, `status`, `waitingFor`; background rows add `id` and `state`. One call costs ~0.13 s CPU.
- `claude --bg` hands the session to a pre-warmed `claude bg-spare` daemon process, which ignores `--settings`.
- Neither Tailscale nor WireGuard is installed yet.
- The Claude Code auto-mode classifier refuses agent edits to `~/.claude/settings.json`; the user runs or approves those steps. It refused a plugin-route `send_message` in the launch probe, but allowed one to agent-hub's own PhpStorm session in the e02-probe after the user's approval (UQ-4).
- Sessions the Agent SDK starts (`query()`) run the installed CLI as `claude --output-format stream-json --input-format stream-json --permission-prompt-tool=stdio …` with `CLAUDE_CODE_ENTRYPOINT=sdk-ts`, appear in `claude agents --json` as `kind: interactive` with a random per-process `name`, and inherit the parent's `CLAUDE_CODE_*` variables unless the host strips them (`spikes/e02-probe/README.md`).
- Unattended overnight runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` keeps the Mac awake (`caffeinate -ims`: the system, not the display, so `pmset displaysleepnow` works) until the deadline and runs a watchdog that writes `~/Library/Logs/agent-hub-overnight/STOP` at the deadline, or earlier when the five-hour usage window resets after the deadline with the floor or less left. An optional second argument sets the floor (default 0.30, e.g. `start "2026-12-07 09:00" 0.40`). `check` prints CONTINUE/STOP; `stop` ends both processes. Usage comes from the `rate_limit_event` of a one-turn headless Haiku run (reading the OAuth credentials directly is refused by the auto-mode classifier).
