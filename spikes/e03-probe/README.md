# Spike: held PermissionRequest hook racing the session's own host (2026-12-01)

Goal: settle what the E03 arch-epic needs before building approvals (spine AD-10, deferred rows owned by E03): how long a blocking `PermissionRequest` command hook can be held and what happens at expiry; what happens when the session's host (the PhpStorm plugin's role) and the hub's held hook race; whether `AskUserQuestion` can be answered through the hook; what a hub restart mid-hold does; whether desktop notifications can be checked headlessly.

Setup: Claude Code 2.1.333, Node 26.13.0, model `haiku`, `--permission-mode default`. Every session ran in a scratch git repo `sandbox/e03/` (git-ignored; its `CLAUDE.md` holds a codeword) as `claude -p --input-format stream-json --output-format stream-json --verbose --include-hook-events --permission-prompt-tool stdio --session-id <uuid> --settings <run>/settings.json`, with a clean environment (no inherited `CLAUDE*` variables). `driver.mjs` plays the plugin's role as the stdio host (answers or ignores `control_request can_use_tool` with `control_response`) and polls `claude agents --json`. Hooks came **only** from the `--settings` file: command hooks calling `shim.sh`, a copy of the E01 `agent-hub-hook` shim (curl with `--fail`, exit 0 on any failure), pointed at `receiver.mjs`, a stand-in hook ingress on spike ports 47911/47912 that logs metadata only and holds `PermissionRequest` until told to answer. `~/.claude/settings.json`, `~/.agent-hub` and ports 47800/47801 were not touched. Every session was stopped (stdin closed; exit 0). Model cost ≈ $0.03 in total.

Scripts: `driver.mjs <scenario>`, `receiver.mjs`, `shim.sh`. Outputs: `out/<scenario>/{driver.jsonl, receiver.jsonl, settings.json}` (the per-run `home/` with the dummy token is not kept).

## Results

| # | Question | Result |
|---|---|---|
| order | Does the host prompt wait for the hook? | No. `control_request can_use_tool` reached the host and the `PermissionRequest` hook started in the same millisecond, in every run. Both are pending together, so a held hook delays nothing. |
| keys | What does the host's `can_use_tool` carry? | `tool_name, tool_use_id, input, permission_suggestions, blocked_path, description, display_name`; `agent_id` for a subagent's call (b5); `requires_user_interaction` for AskUserQuestion. The `PermissionRequest` hook has no `tool_use_id` but carries `agent_id` (b5) and `prompt_id`. |
| a1 | Hold for 15 min with `timeout: 86400` (shim `--max-time 86400`), host silent | Accepted. The hook stayed held for 900 s (past the 600 s default) with the session in `waiting`/`permission prompt` throughout and no cancel; the receiver's allow at 900 s was applied: `control_cancel_request` to the host 23 ms later, the tool ran, `PostToolUse` 0.45 s later, `busy` in the next poll. No warning about the timeout value anywhere in the stream or stderr. |
| a2 | Expiry: `timeout: 30`, receiver never answers | At 30.0 s the CLI cancelled the hook: `hook_response outcome: cancelled, exit_code 1`, the receiver saw the connection close. Nothing visible in the stream (no `system/notification`). The host prompt stayed pending; the host's allow 15 s later ran the tool. |
| b1 | Host answers first (allow at +5 s), hook held | The tool ran; `PostToolUse` (with `tool_use_id`) fired 0.37 s after the host answer. The hook process was **not** killed: `shim.sh` and its `curl` were still alive 1 s later, and the receiver's connection stayed open until the CLI exited (stdin closed 3 s after the turn). `claude agents --json` showed `busy` in the first poll after the answer (0.07 s). |
| b1b | Late hook answer after the host answered | A hook `deny` sent 4 s after the host's allow (turn already ended) was accepted by the CLI (`hook_response outcome: success`) and ignored: no new `tool_result`, no new turn, the session stayed idle. |
| b2 | Hook answers first (allow at +5 s), host silent | The CLI sent `control_cancel_request {request_id}` to the host 10 ms after the hook response; the tool ran; `PostToolUse` 0.4 s later; `waitingFor` cleared in the next poll. |
| b3 | Host denies first | Tool result `is_error: true` with the host's message. **No** `PostToolUse`, `PostToolUseFailure` or `PermissionDenied`; the next hook was `Stop` 2.2 s later. Hook still held until the CLI exited. `waitingFor` cleared in the first poll (0.28 s). |
| b4 | Hook denies first | `control_cancel_request` to the host 2 ms after the hook; tool result `is_error: true` with the hook's message; no resolution hook. |
| b5 | A subagent's permission prompt | `PreToolUse` and `PermissionRequest` carry the subagent's `agent_id`; `can_use_tool` carries `agent_id` and `tool_use_id`; a hook allow answered it and the host got `control_cancel_request`. The session row showed `waiting` / `permission prompt`. |
| c1 | AskUserQuestion answered by the hook | `PermissionRequest` fires for it. A hook `allow` with `updatedInput: {...tool_input, answers: {"Which colour should the spike use?": "Blue"}}` answered it: the host got `control_cancel_request`, the tool result read `Your questions have been answered: "…"="Blue"`, and the agent replied "Blue". `claude agents --json` showed `waiting` with `waitingFor: "input needed"` (not "question"). |
| c2 | AskUserQuestion answered by the host | `control_response` with the same `updatedInput.answers` shape answered it ("Red"); `PostToolUse` followed. |
| d1 | Receiver killed (SIGKILL) 5 s into a hold | The shim exited at once with empty output (`hook_response outcome: success, exit_code 0`); no notice in the stream. `Notification permission_prompt` fired 6 s after the request (to the dead receiver, silently). The host prompt stayed answerable: the host's allow 10 s after the kill ran the tool. |
| e | Desktop notifications from an installed Chrome PWA | Not testable headlessly: it needs the app installed from Chrome, a permission prompt answered on a user gesture, and macOS notification settings. Google Chrome is installed. Recorded as a manual check (E03 story 5). |

## What the hub must do with this

- Hold `PermissionRequest` long (`timeout: 86400` works) and treat expiry as a release: the prompt is still pending at its host.
- Never treat the hook connection closing as "answered elsewhere": the CLI leaves the hook running after the host answers and closes it only at the timeout or on exit. Use `PostToolUse`/`PostToolUseFailure`/`PermissionDenied` with the matched `tool_use_id`, the agent's next hook (`Stop` after a deny), and the poll (`waitingFor` clears at once). Release the held connection (204) as soon as the request is resolved elsewhere.
- A hub answer through the hook closes the host's prompt (`control_cancel_request`); a late hook answer is harmless.
- Answer `AskUserQuestion` through the same hook (or host) with `updatedInput.answers`; map the poll's `input needed` to the open question.
- A dead hub costs the agent nothing: the shim exits 0 silently and the host prompt stays answerable.

## Not verified here

- The real PhpStorm plugin as host (the hook probe showed a hook decision closes its card; the late-hook and host-first behaviour is assumed identical because it is the CLI's behaviour).
- How the plugin's UI shows a hook cancelled at expiry (the plugin does not pass `--include-hook-events`; nothing reached the stream here).
- The plugin route `answer_tool` (not called: limited to sandbox sessions).
- Holds longer than 15 min, and `timeout` values above 86400.
- Terminal (TTY) and `--bg` sessions as hosts.
