# Spike: hub-side hooks, background launch and messaging (2026-12-01)

Goal: settle the mechanics the initiative architecture depends on — how hub hooks behave when the hub is down, whether the hub can launch an agent that survives without it, answer its permission prompts, and message it.

Setup: Claude Code 2.1.333. Hooks pointed at `receiver.py` (127.0.0.1:47811, logs metadata and field names only, ignores payloads from outside agent-hub). Hooks were supplied first with `--settings` (`spike-settings.json` http variant, `spike-settings-cmd.json` command variant), then through agent-hub's own `.claude/settings.local.json`, which was removed afterwards. `~/.claude/settings.json` was not changed: the auto-mode classifier refused that edit. Raw logs: `events.jsonl`, `out/`.

## Results

| Question | Result |
|---|---|
| What does a session show when an `http` hook's hub is down? | A visible `system/notification` "stop hook problem · ctrl+o to see" in the stream, plus `SessionEnd hook … failed: ECONNREFUSED` on stderr (`out/t1-hub-down.*`). |
| Same with a `command` hook shim (`hub-hook.sh`: curl, exit 0 on failure)? | Silent: no notification, no stderr (`out/t1b-*`). |
| Does `claude --bg` apply `--settings` hooks? | No. The session is handed to a pre-warmed `claude bg-spare` process under the daemon, which ignored the flag. Hooks from settings files (here project-local) do apply. |
| Does `claude agents --json` show a hub-launched background session? | Yes: `kind: background`, plus `id` (short), `state` (`working` / `blocked` / `done`) and `status`/`waitingFor` (`waiting`, `permission prompt`). Background rows carry `state` and `id`; interactive rows do not. |
| Can a blocking `PermissionRequest` command hook answer a background session's prompt? | Yes. The shim held for 20 s, returned `allow`; the session went `blocked` → `working` → `done` and ran the command. `Notification` `permission_prompt` fired 6 s after `PermissionRequest`. |
| Does `PermissionRequest` carry `tool_use_id`? | No. The preceding `PreToolUse` (same `session_id`, `prompt_id`, `tool_name`, `tool_input`) and the following `PostToolUse` do. Correlate through them. |
| Does that match open bug #88698 (PermissionRequest decision discarded in `--bg`)? | Not on 2.1.333 here: the decision applied. Treat as version-dependent. |
| Can a program send a prompt to a running background session with `claude --resume <id> "…"` and no TTY? | No: exit 1, "That session is running in the background … Run `claude attach`". |
| Does a cross-session inbox message start a turn in an idle background session? | Yes. A `SendMessage` from another session (different permission mode) produced `UserPromptSubmit` → `Stop` within ~3 s. |
| Does `Authorization: Bearer $VAR` with `allowedEnvVars` reach an http hook? | Yes (`auth_header: true` on every event). |

Payload field names seen (2.1.333): `PreToolUse` and `PostToolUse` carry `tool_use_id`, `prompt_id`, `effort`; `PostToolUse` adds `duration_ms`, `tool_response`; `Stop` carries `background_tasks`, `session_crons`, `last_assistant_message`; `SessionStart` carries `session_title`, `model`, `source`, `transcript_path`.

## Not verified here

- Sending a message into a Swttch plugin session through `POST /internal/session-control` `send_message`: refused by the auto-mode classifier as access to another program's control channel. `capabilities` and `activity` on the hub's own plugin session did answer (actions: interrupt, send_message, answer_tool, activity, set_model, set_permission_mode, rename, start_session, await_turn_end, release; activity `running`, `inputMode: auto`). Re-run with the user's approval at the start of E02.
- The wire format an external (non-Claude) process uses on `CLAUDE_CODE_MESSAGING_SOCKET`.
- Hook behaviour with hooks installed in `~/.claude/settings.json` for background sessions (expected identical to project-local; spike 1 showed global hooks fire in plugin sessions).

Outcome: the architecture spine does not launch through `--bg`. Hub-launched agents run in a session host on the Agent SDK (spine AD-2), because `--bg` offers no documented non-TTY path to message or interrupt.
