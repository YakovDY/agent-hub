# Spike: how the core can see a session's background tasks (FB-54, 2026-12-12)

Claude Code 2.1.346, `--model haiku`, scratch project outside the repo with a local logger registered for 29 hook event names (all accepted by the settings schema). Driven two ways: `drive.py` (SDK-host style: `-p --input-format stream-json --output-format stream-json --verbose --include-hook-events`, stdin kept open) and one interactive run under tmux. Samples in `out/` (trimmed: no cwd/transcript path/context fields).

## Headline

The `Stop` hook payload carries the answer: **`background_tasks`** (array) and **`session_crons`** (array). Every `Stop` lists the tasks still running at the end of that turn. No dedicated hook event for background tasks exists (no TaskCompleted/BackgroundTask event fired in any run; `TaskCreated`/`TaskCompleted` are the agent-teams task list, not shell tasks).

## Results

| # | Case | Signal |
|---|---|---|
| 1 | Background `Bash` (`run_in_background:true`) | `PreToolUse` has `tool_input.run_in_background:true`. `PostToolUse.tool_response.backgroundTaskId` (e.g. `b3jkrfg1e`) plus `backgroundOutputPath`. Transcript tool_result text: `Command running in background with ID: <id>. Output is being written to: <path>. You will be notified when it completes.` At turn end `Stop.background_tasks[] = {id, type:"shell", status:"running", description, command}`. `id` equals `backgroundTaskId`. No start time in hook payloads (SDK stream `task_started`/`background_tasks_changed` has `start_time`). |
| 2 | Foreground `Bash` outrunning `timeout` (3000 ms, `sleep 20`) | NOT moved to background: killed, `PostToolUseFailure` with `error:"Exit code 143\nCommand timed out after 3s"`, `duration_ms`. No task id, nothing in `Stop.background_tasks`. (Auto-backgrounding of long commands via a UI key was not tested.) |
| 3 | `Monitor` (deferred, loaded with ToolSearch) | `PreToolUse/PostToolUse` tool_name `Monitor`, `tool_input {description, command, timeout_ms}`, `tool_response {taskId, timeoutMs, persistent}`. `Stop.background_tasks[]` entry has `type:"monitor"`, same id. Each output line wakes the session with a `UserPromptSubmit` whose `prompt` is `<task-notification><task-id>..</task-id><summary>Monitor event: "<desc>"</summary><event>tick 1</event></task-notification>`; the stream end sends a final one with `<status>completed</status>` and `<summary>Monitor "<desc>" stream ended</summary>`. Beware: the last `Stop` before the end notification still lists the monitor as running. |
| 4 | Task finishes | Idle live session is woken into a **new turn**: `UserPromptSubmit` with `prompt` = `<task-notification><task-id>..</task-id><tool-use-id>..</tool-use-id><output-file>..</output-file><status>completed</status><summary>Background command "<desc>" completed (exit code 0)</summary></task-notification>`, then assistant turn, then `Stop` with `background_tasks: []`. Same in `-p` stream-json (stdin open) and interactive. Transcript: `queue-operation enqueue` with the same content, then a `user` entry with `origin:{kind:"task-notification", producer:"session-task", runId}` and the XML as string content. SDK stream additionally has `system` subtypes `task_started`, `task_updated {patch:{status,end_time}}`, `task_notification`, `background_tasks_changed {tasks:[{task_id,task_type:"local_bash",description,start_time}]}` (only available to a host that owns the stream). The wake turn costs an API call, so a hub-sent message is not needed. |
| 5 | Kill (`TaskStop {task_id}`) / session end | `PostToolUse` tool_name `TaskStop`, `tool_response {task_id, task_type:"local_bash", command, message}`. No notification user message followed; the next `Stop` simply no longer lists the task. On session end (stdin closed) the process exits, `SessionEnd reason:"other"`, and the running shell task is killed (no `sleep` left); no task-end hook fires. So a task cannot outlive its process: treat `SessionEnd` as clearing all tasks. |
| 6 | `ScheduleWakeup` | Available in a plain `-p` session (deferred; ToolSearch finds it). `PostToolUse.tool_response {scheduledFor:<epoch ms>, clampedDelaySeconds, wasClamped}` with `tool_input {delaySeconds, reason, prompt}`. Surfaces in `Stop.session_crons[]` as `{id, schedule:"<cron>", recurring:false, prompt, loop:true}` (minute-resolution cron, no ms). `CronCreate` entries appear there too (`recurring:true`, no `loop`) and its response has `nextFireAt` (epoch ms). The wake itself was not awaited (60 s); not verified that it wakes an idle session. |

## Gotchas

- Interactive tmux run matched `-p` stream-json behaviour (Stop lists tasks, notification wakes the session). One extra `SubagentStop` with the main Stop's payload (also carrying `background_tasks`) fired right after `Stop` in the interactive run: ignore `SubagentStop` without a prior `SubagentStart` (already a hub rule).
- Task ids are short per-session strings (`b...`), unique within the session only; key by `(session_id, id)`.
- `status` seen only as `running` in `Stop` (finished tasks are removed).
- A new turn started by a notification shows as `UserPromptSubmit` with a `<task-notification>` prompt: the core must not treat it as a user message nor as "user is active".
- Between a task's start and the turn's `Stop` the list is not available from hooks; the `PostToolUse` event is the earlier signal.

## Recommended detection rule (hooks only)

Per session keep `pendingBackground` = the `background_tasks` (and `session_crons` with `loop:true`/recurring, labelled separately) array of the **latest `Stop`** payload. Rules:
1. On `Stop`: replace the set wholesale (it is authoritative, includes description + command). Session is "idle waiting for background work" when it is idle and the set is non-empty.
2. Between events: add on `PostToolUse` of Bash with `tool_response.backgroundTaskId` or `Monitor` with `tool_response.taskId` (ids and `tool_input.description/command`; time = event receive time); remove on `PostToolUse` `TaskStop` (`tool_response.task_id`); remove on a `UserPromptSubmit` `<task-notification>` containing `<status>completed|failed|killed</status>` for that `<task-id>` (Monitor event notifications without `<status>` do not end the task).
3. Clear everything on `SessionEnd`.
Running time = now minus the receive time of the starting `PostToolUse` (or first `Stop` seen); not in payloads.

Transcript reading is needed only as a fallback after a core restart while a session is idle: nothing in hooks replays state. The transcript has the `Command running in background with ID` tool_results and `origin.kind == "task-notification"` entries, so tasks can be reconstructed (started minus ended by id, `<task-id>` in notification XML), but a task killed by `TaskStop` or session exit leaves no end entry besides the TaskStop tool_use; simpler and safe fallback: after a restart treat the set as unknown until the next `Stop`/`PostToolUse`, optionally cross-check with transcript scan.

Files: `drive.py` (stream-json host), `log-hook.py` (hook logger, `FB54_LOG` env selects the file), `out/` samples.
