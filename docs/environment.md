# Environment

Observed on this Mac on 2026-12-01. Re-check versions before relying on them.

- macOS, Claude Code CLI 2.1.333 at `~/.local/bin/claude`, Claude Max subscription.
- Toolchain available: git, uv, node (via nvm), docker, tmux.
- PhpStorm 2026.3 with the "Claude Code with GUI" plugin (`claude-code-gui` 0.39.1). Its Node backend spawns one headless CLI process per chat: `claude -p --output-format stream-json --input-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --session-id <uuid>`. Permission prompts are answered by the plugin over stdio.
- The plugin is third-party (JetBrains Marketplace 30313, renamed **Swttch**, source github.com/Swttch/swttch), not Anthropic's "Claude Code [Beta]". It writes one registry file per live CLI at `~/.claude-code-gui/cli-registry/<pid>.json` (`pid`, `sessionId`, `workingDir`, `startedAt`, `owner.pid`, `control.port`, `control.token`) and serves an undocumented localhost control route `POST /internal/session-control` (header `x-ccg-token`). Never start a second `claude --resume` on a session the plugin holds — only its owning backend may write to the CLI's stdin.
- Never enable the plugin's remote access: it uses a Cloudflare quick tunnel (`*.trycloudflare.com`), which violates G2 in `docs/requirements.md`.
- Those plugin sessions appear in `claude agents --json` as `kind: "interactive"` with `status` busy/idle, and each has a `~/.claude/sessions/<pid>.json` file.
- PhpStorm also runs JetBrains' `air-plugin`, which can start its own `claude --resume <id> --settings <generated hooks file>` processes.
