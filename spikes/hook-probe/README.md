# Spike: hook probe against Swttch plugin sessions (2026-12-01)

Goal: answer the open questions from the hub tools research before fixing the architecture.

Setup: Claude Code 2.1.333; PhpStorm 2026.3 with "Claude Code with GUI" (Swttch) 0.39.1; temporary command hooks in `~/.claude/settings.json` running `probe.py` (logs metadata for agent-hub sessions only, never tool input); `claude agents --json` polled every second. Hooks were removed and the original settings restored after the run. Raw logs: `events.jsonl`, `agents-poll.jsonl`.

## Results

| Question | Result |
|---|---|
| Do user-level hooks fire inside plugin-spawned `-p` sessions? | Yes. `SessionStart`, `PreToolUse`, `PermissionRequest`, `Notification`, `SubagentStart`/`SubagentStop`, `Stop`, `SessionEnd` all fired. Hooks added to `settings.json` were picked up by an already-running session without restart. |
| Do subagent events carry identity? | Yes. `SubagentStart`/`SubagentStop` carry `agent_id` and `agent_type`; `PreToolUse` inside a subagent carries the same `agent_id`. |
| Does `claude agents --json` report a plugin session waiting on its stdio permission prompt? | Yes. `status: "waiting"`, `waitingFor: "permission prompt"` appeared within ~1 s of `PermissionRequest`, and returned to `busy` after the decision. |
| Does a `PermissionRequest` hook decision win over the plugin's approval card? | Yes. The hook answered `allow` after 20 s; the plugin's pending card resolved and the command ran without a click. |
| When does `Notification` `permission_prompt` fire? | ~6 s after `PermissionRequest` (matches the docs). |

## Behaviours the hub must handle

- Read-only commands (e.g. `echo`) never raise `PermissionRequest`; only actions that need approval do.
- The plugin parks idle sessions: `SessionEnd` fired ~75 s after the last reply. The next message resumes the same `sessionId` under a new PID. Key sessions by `sessionId`, never by PID, and show "parked" rather than "ended".
- The plugin's own background helper agents emit `SubagentStop` with an empty `agent_type` and no matching `SubagentStart`. The subagent watchdog must track only agents that had a `SubagentStart`.
- Global `permissions.defaultMode` is `auto` on this machine; under auto mode many actions are approved without a prompt, so approval routing matters only for sessions in an asking mode.
