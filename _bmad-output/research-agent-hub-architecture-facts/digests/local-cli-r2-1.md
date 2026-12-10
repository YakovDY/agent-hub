# Digest: local CLI help (lead check), round 2

## Sources
L1 | local `claude daemon --help` (CLI 2.1.333) | Anthropic CLI | 2.1.333 | accessed 2026-12-01
L2 | local `claude respawn --help` (CLI 2.1.333) | Anthropic CLI | 2.1.333 | accessed 2026-12-01

## Claims
- [Q3] `claude daemon` exists in 2.1.333 (subcommands run, status, logs, uninstall, stop [--any, --keep-workers]) though it is not in the top-level command list — src L1 — high — version-flag — stated
- [Q3] "Service install is disabled in this version — the daemon runs on demand and exits once no client is connected and no background session is running." => no supervisor autostart at login/reboot in 2.1.333 — src L1 — high — lifecycle — stated
- [Q3] "Idle background sessions usually stop after about an hour"; a session backgrounded before typing anything stops after ~5 minutes — src L1 — high — lifecycle — stated
- [Q3] `claude respawn <id>|--all`: "Restart a background session (or all of them) so it picks up the current Claude binary." — src L2 — high — behavior — stated

## Not found
- Daemon config schema (~/.claude/daemon.json) not documented in help.
