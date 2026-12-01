# Q2 digest — Claude Code hooks (http/command) for monitoring and remote permission answers — r1-1

Research run 2026-12-01. Installed CLI v2.1.333; changelog top entry is 2.1.333; npm `@anthropic-ai/claude-agent-sdk` 0.3.333.

## Sources

1 | https://code.claude.com/docs/en/hooks.md | Anthropic (Claude Code docs) | undated (live page) | accessed 2026-12-01
2 | https://code.claude.com/docs/en/headless.md | Anthropic (Claude Code docs) | undated (live page) | accessed 2026-12-01
3 | npm `@anthropic-ai/claude-agent-sdk@0.3.333`, file `sdk.d.ts` (via `npm pack`, grepped, not executed) | Anthropic | package version 0.3.333 (matches CLI 2.1.333) | accessed 2026-12-01
4 | https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md | Anthropic | top entry 2.1.333 | accessed 2026-12-01
5 | local `claude --help` (CLI v2.1.333) | Anthropic | 2.1.333 | accessed 2026-12-01
6 | https://github.com/anthropics/claude-code/issues/99964 | GitHub issue (user report, CLI 2.1.289) | 2026-10-06 | accessed 2026-12-01
7 | https://github.com/pingdotgg/t3code/issues/24690 (title only, via search result) | third-party GitHub issue | undated in result | accessed 2026-12-01

## Claims

### Timeouts
- [Q2] Default `timeout` is 600 s for `command`, `http` and `mcp_tool` hooks: "Defaults: 600 for `command`, `http`, and `mcp_tool`; 30 for `prompt`; 60 for `agent`." Lowered to 30 on `UserPromptSubmit`, `PreModelSwitch`, `PostModelSwitch` and to 10 on `MessageDisplay`. — src 1 — high — config — stated
- [Q2] No maximum `timeout` value is documented for command/http hooks (none found on the hooks page or in the changelog). Changelog 2.1.3: "Changed tool hook execution timeout from 60 seconds to 10 minutes" (that is the default). 2.1.312: "a `timeout` under 1 second now counts as 1 second" (prompt/agent hooks context). — src 1, 4 — medium — config — stated (absence of max is a not-found)
- [Q2] SessionEnd has its own budget: "SessionEnd hooks have a default timeout of 1.5 seconds"; budget "rises automatically to match the highest per-hook `timeout` in your settings files, up to 60 seconds"; override `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS`. — src 1 — high — config — stated
- [Q2] On timeout, Claude Code "cancels a `command`, `http`, or `mcp_tool` hook that reaches its `timeout`, discarding the hook's output, so on most events a timed-out hook renders no decision." Async command hooks are exempt from `timeout`. — src 1 — high — behavior — stated

### Input schemas (exact field names)
- [Q2] Common input: `session_id`, `transcript_path`, `cwd`, `hook_event_name`, optional `prompt_id`, `permission_mode`, `agent_id`, `agent_type` (subagent context); docs also list `scratchpad_dir`, `effort`. — src 1, 3 (`BaseHookInput`) — high — schema — stated
- [Q2] `PermissionRequest`: `tool_name`, `tool_input`, optional `permission_suggestions` (PermissionUpdate[]), optional `mcp_server`. **No `tool_use_id`** — docs: receives `tool_name` and `tool_input` like PreToolUse "but no `tool_use_id`"; SDK type `PermissionRequestHookInput` has no such field. — src 1, 3 — high — schema — stated
- [Q2] `PermissionRequest` output: `hookSpecificOutput.decision` = `{behavior:"allow", updatedInput?, updatedPermissions?}` or `{behavior:"deny", message?, interrupt?}`. "Exit code 2 isn't read as a decision on this event." Agent-type hooks don't run on PermissionRequest (changelog 2.1.280). — src 1, 3, 4 — high — schema — stated
- [Q2] `PostToolUse`: `tool_name`, `tool_input`, `tool_response`, `tool_use_id`, optional `duration_ms`, optional `mcp_server`. `PostToolUseFailure`: `tool_name`, `tool_input`, `tool_use_id`, `error`, optional `is_interrupt`, optional `duration_ms`. — src 1, 3 — high — schema — stated
- [Q2] `PermissionDenied`: `tool_name`, `tool_input`, `tool_use_id`, `reason`, optional `mcp_server`; output `hookSpecificOutput.retry?: boolean`. Fires only for auto-mode classifier denials; "doesn't fire for dialog denials, `PreToolUse` blocks, or `deny` rules." — src 1, 3 — high — schema/behavior — stated
- [Q2] `SessionEnd`: `reason` ∈ `clear`, `resume`, `logout`, `prompt_input_exit`, `other` (SDK `EXIT_REASONS` identical). `bypass_permissions_disabled` "Removed in v2.1.234". — src 1, 3 — high — schema — stated
- [Q2] `Notification`: `message`, optional `title`, `notification_type` (typed `string`). Documented values: `permission_prompt`, `idle_prompt`, `auth_success`, `auth_storage_failure`, `elicitation_dialog`, `elicitation_url_dialog`, `elicitation_complete`, `elicitation_response`, `agent_needs_input`, `agent_completed`, `quota_auto_resume_fired`, `quota_auto_resume_stale`, `quota_auto_resume_disabled`, `plugin_notification`. `permission_prompt` Notification fires "only after the prompt has waited about six seconds"; use PermissionRequest for the immediate signal. — src 1, 3 — high — schema/behavior — stated
- [Q2] `Stop`: `stop_hook_active`, optional `last_assistant_message`, optional `background_tasks`, optional `session_crons`. `SubagentStop`: `stop_hook_active`, `agent_id`, `agent_type`, `agent_transcript_path`, optional `last_assistant_message`, `background_tasks`, `session_crons`. — src 1, 3 — high — schema — stated

### Failure handling
- [Q2] HTTP hook: non-2xx → "non-blocking error"; connection failure → "non-blocking error"; 2xx with non-JSON body → handled like non-2xx; timeout → canceled. A non-blocking error means "the action goes ahead unless the hook is one whose failure blocks the action." — src 1 — high — behavior — stated
- [Q2] Fail-open is the default: "On most events, when a hook fails or times out, Claude Code still carries out the action." `"onFailure": "block"` (v2.1.295+, command and HTTP; mcp_tool 2.1.328) makes failure act like exit code 2, "except on `PermissionRequest`, where it denies the request." — src 1, 4 — high — behavior/version-flag — stated
- [Q2] For a failed/timed-out PermissionRequest hook without `onFailure`, the request falls through to the normal permission path (the host's `can_use_tool` prompt in stdio sessions). — src 1 — medium — behavior — inferred from the general fail-open rule; stated explicitly only for PreToolUse ("The call continues through the normal permission flow").
- [Q2] User-visible surfacing: on events such as PreToolUse the user sees "a `<hook name> hook error` notice in the transcript"; changelog 2.1.98 adds first stderr line; 2.1.326 renders failures/timeouts red with the reason. — src 1, 4 — high — behavior — stated
- [Q2] stream-json surfacing: with `--include-hook-events` ("only works with --output-format=stream-json") or SDK `includeHookEvents`, CLI emits `system` messages `hook_started`, `hook_progress`, `hook_response`; `hook_response` has `hook_id`, `hook_name`, `hook_event`, `output`, `stdout`, `stderr`, `exit_code?`, `outcome: 'success' | 'error' | 'cancelled'`. Without the flag only SessionStart/Setup hook events are emitted. A hook's `systemMessage` "can arrive as an `SDKInformationalMessage`" (`system/informational`, `level`, `content`). — src 1, 2, 3, 5 — high — schema/version-flag — stated
- [Q2] Whether the "hook error" transcript notice itself appears as a stream-json message (beyond `hook_response.outcome:'error'`) is not stated. — src 1, 3 — low — behavior — not found

### Hook vs host race; signalling "resolved elsewhere"
- [Q2] "For a call that reaches a `--permission-prompt-tool` or the Agent SDK's `canUseTool` callback, the hooks run alongside your host, and whichever decides first applies." — src 1 — high — behavior — stated
- [Q2] `control_cancel_request` {`type`, `request_id`} "Tells the other side that the sender no longer needs the answer to one of its own in-flight control_requests (for example a pending can_use_tool prompt after the turn was interrupted, or one that another client already answered)… There is no reply to the cancel itself." — src 3 — high — schema — stated
- [Q2] When a PermissionRequest hook answers first, the stdio host receives `control_cancel_request` for the pending `can_use_tool`: reporter on CLI 2.1.289: "the hook ran, returned `allow`, the host received `control_cancel_request` for the pending `can_use_tool`, and the tool ran." Third-party trackers (t3code #24690, "Claude approval stays pending after the CLI withdraws its request (PermissionRequest hook, Auto mode)") corroborate. Not in official docs explicitly. — src 6, 7 — medium — behavior — stated by user reports (doc/reality gap: docs say only "whichever decides first")
- [Q2] The stdio `can_use_tool` request carries `tool_use_id` (required), `tool_name`, `input`, `permission_suggestions?`, `agent_id?`, `decision_reason?`, `decision_reason_type?` (includes `'hook'`), `title?`, `display_name?`, `description?`. So the host can correlate a prompt to PostToolUse/PostToolUseFailure by `tool_use_id`; the PermissionRequest hook itself cannot (no `tool_use_id`). — src 3 — high (schema) / medium (correlation inferred) — schema — stated + inferred
- [Q2] `initialize` response lists pending `can_use_tool` requests (v2.1.268+): "can_use_tool requests this CLI process has issued and not yet resolved"; inherited prompts may lack a cancel. — src 3 — high — schema/version-flag — stated
- [Q2] `system/permission_denied` stream-json message (`tool_name`, `tool_use_id`, `agent_id?`, `decision_reason_type?`, `decision_reason?`, `message`) covers auto-denials; "neither is the MCP --permission-prompt-tool surface" covered; "result.permission_denials is the authoritative record." — src 2, 3 — high — schema — stated
- [Q2] No hook event signals "permission resolved by another path" directly; the only hook-side evidence after the fact is `PostToolUse`/`PostToolUseFailure` (with `tool_use_id`) or `PermissionDenied` (classifier only). — src 1, 3 — medium — behavior — inferred from schemas (no such event found)
- [Q2] PermissionRequest hooks fire in `-p`/print mode (fixed in 2.1.268: "Fixed PermissionRequest hooks not firing in `--print` mode"). In `-p` with no host, a would-prompt call "is denied there unless something approves it, such as a PermissionRequest hook." — src 1, 4 — high — version-flag/behavior — stated
- [Q2] `--permission-prompts none` (v2.1.259+): "Permission rules, `PermissionRequest` hooks, and the permission mode you set still decide every call first". — src 2 — high — config — stated

### HTTP hook config
- [Q2] Fields: `url` (POST target; body is hook JSON, `Content-Type: application/json`), `headers` ("Values support environment variable interpolation using `$VAR_NAME` or `${VAR_NAME}` syntax. Only variables listed in `allowedEnvVars` are resolved"), `allowedEnvVars` ("References to unlisted variables are replaced with empty strings. Required for any env var interpolation to work"), `timeout`, `onFailure`. Doc example: `"headers": { "Authorization": "Bearer $MY_TOKEN" }, "allowedEnvVars": ["MY_TOKEN"]` — so a bearer token from env is supported. — src 1 — high — config — stated
- [Q2] Restrictions: no HTTPS-only or localhost-only rule found. Managed settings may restrict: `allowedHttpHookUrls` ("runs an HTTP hook handler only if its URL matches the merged allowlist") and `httpHookAllowedEnvVars`; unreadable managed lists "admit nothing" (2.1.267). HTTP hooks ignore `Content-Length`/`Transfer-Encoding` in `headers` (2.1.326). HTTP hooks added in 2.1.63. — src 1, 4 — high — config/version-flag — stated

## Not documented / not found
- Maximum allowed `timeout` for command/http hooks (searched hooks.md all three segments; changelog grep for hook+timeout/600/10 minutes). Only defaults found.
- Whether a still-running PermissionRequest hook (e.g. long-polling http hook) is cancelled/aborted when the host's `can_use_tool` answer wins (searched hooks.md for cancellation/abort; sdk.d.ts for "decides first"/withdraw; changelog). Unknown — spike needed.
- Official doc statement that the CLI sends `control_cancel_request` to the stdio host when a hook decides first (only user reports, src 6/7).
- Explicit statement of PermissionRequest behaviour on hook failure/timeout without `onFailure` (only general fail-open rule).
- Whether the transcript "hook error" notice appears in stream-json other than as `hook_response` with `outcome:"error"` (requires `--include-hook-events`, which the IDE plugin's spawn command does not pass).
- Any HTTPS / loopback / private-IP restriction on `url` (searched hooks.md segment 1 and changelog for ssrf/localhost/proxy).
- A dedicated "permission resolved" hook event or stream-json message type (searched sdk.d.ts subtypes, hooks.md).
- hooks-guide and Agent SDK hooks pages were not fetched (budget); hooks.md covered the reference.

## Leads
- Spike: PermissionRequest http hook that long-polls (> host answer time) — observe whether Claude Code aborts the HTTP request when the IDE answers first, and whether the hook's late `allow` is ignored.
- Spike: kill the hub (connection refused) during a pending PermissionRequest — confirm fall-through to the IDE prompt and the visible "hook error" notice.
- Correlation design: PermissionRequest hook lacks `tool_use_id`; key pending prompts on (`session_id`, `tool_name`, `tool_input` hash, `agent_id`) and close them on PostToolUse/PostToolUseFailure/PermissionDenied/Stop.
- Check `onFailure` on PermissionRequest: `"block"` would deny when the hub is down — likely wrong for IDE-hosted sessions (fail-open to IDE is desirable).
- Issue #99964 (open, label `area:agent-view`) tracks an official way for another local process to see/answer a pending prompt — watch it.
- Changelog 2.1.304: SessionStart command hook time doesn't count toward VSCode 60 s subprocess init limit "up to 10 minutes in total".
