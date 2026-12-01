# D5 control r1-1: Observing and steering headless stream-json Claude Code sessions from a private hub

Research run 2026-12-01. Web only. 10 sources fetched, 1 search used for leads. The current Claude Code release is 2.1.333 per the CHANGELOG (date not shown).

## Findings

1. Permission rules are evaluated deny, then ask, then allow, and the first match wins. A PreToolUse hook's decision does not bypass deny or ask rules: "a matching deny rule blocks the call, and a matching ask rule still prompts even when the hook returned `"allow"`". A hook that exits with code 2 blocks the call before rules are evaluated, so the block holds even over allow rules. | https://code.claude.com/docs/en/permissions | Anthropic | living doc | accessed 2026-12-01 | high | primary-doc
2. The documented order is: 1 hooks, 2 deny rules, 3 ask rules (which fall through to canUseTool), 4 permission mode, 5 allow rules, 6 canUseTool / permission prompt tool. A hook can deny outright. A hook "allow" does not skip steps 2 and 3. Auto-approved calls never reach canUseTool. | https://code.claude.com/docs/en/agent-sdk/permissions | Anthropic | living doc | accessed 2026-12-01 | high | primary-doc
3. PermissionRequest hook: "For a call that reaches a `--permission-prompt-tool` or the Agent SDK's `canUseTool` callback, the hooks run alongside your host, and whichever decides first applies." The decision is `hookSpecificOutput.decision.behavior` allow or deny, with optional `updatedInput`, `updatedPermissions`, `message` and `interrupt`. Exit code 2 is not read as a decision. Supported hook types are command, http, mcp_tool and prompt. | https://code.claude.com/docs/en/hooks | Anthropic | living doc | accessed 2026-12-01 | high | primary-doc
4. PreToolUse `permissionDecision`: "allow" skips the prompt, except for actions no mode auto-approves and reads from network paths. "deny" blocks the call. "ask" prompts. "defer" works only in `-p` with a single tool call in the turn: the turn ends with `stop_reason: "tool_deferred"` and the caller resumes with `--resume`. When hooks disagree, the precedence is deny > defer > ask > allow. | https://code.claude.com/docs/en/hooks | Anthropic | living doc | accessed 2026-12-01 | high | primary-doc
5. HTTP hooks POST the JSON input with `Content-Type: application/json`, and the response uses the command-hook JSON format. The default timeout is 600 s for command, http and mcp_tool hooks (30 s on UserPromptSubmit and model-switch events). A non-2xx status, a connection failure or a timeout is a non-blocking error, so the action goes ahead (fail-open). `"onFailure": "block"` (v2.1.295+) makes failure block the action instead. The visible text states no maximum timeout. | https://code.claude.com/docs/en/hooks | Anthropic | living doc | accessed 2026-12-01 | high (max timeout: not found) | primary-doc
6. A `-p` session binds an inbox socket "like an interactive one, so a long-running `-p` worker can receive messages and appears in the listing". A `--bare` session does not bind one. A `-p` session cannot show the hold dialog, so default-held messages expire after `dialogExpiry`, which defaults to 5 minutes. To accept messages unattended, start the session with `crossSessionInbound: "accept"` in `--settings`. | https://code.claude.com/docs/en/cross-session-messaging | Anthropic | living doc (feature v2.1.224+) | accessed 2026-12-01 | high | primary-doc
7. Message delivery: "The receiving Claude reads the message between tool calls during an active turn. When the receiving session is idle, Claude Code starts a new turn with the message." | https://code.claude.com/docs/en/cross-session-messaging | Anthropic | living doc | accessed 2026-12-01 | high | primary-doc
8. Inbound messages "can't approve anything" and "can't answer a pending permission prompt on your behalf". Slash commands in a message do not run, and the receiving session's own permission prompts still apply. | https://code.claude.com/docs/en/cross-session-messaging | Anthropic | living doc | accessed 2026-12-01 | high | primary-doc
9. Socket details: on macOS it is a Unix domain socket restricted to the OS user, with a fallback directory of `/tmp/cc-socks-<uid>`. The path is exported to hooks and Bash as `CLAUDE_CODE_MESSAGING_SOCKET`, set before SessionStart. An optional first line `{"type":"auth","token":"$CLAUDE_CODE_MESSAGING_TOKEN"}` marks the sender as an own child. The connection closes if no complete line arrives within 30 s. When no `crossSessionInbound` value applies, a receiver that prompts for permissions delivers each message; one held only if the sender says it bypasses permissions. The receiver queues at most 50 accepted messages and caps message size at about 1M characters. Same-machine messages never go through Anthropic servers. | https://code.claude.com/docs/en/cross-session-messaging | Anthropic | living doc | accessed 2026-12-01 | high | primary-doc
10. `claude agents --json` "prints active sessions as a JSON array ... every live session". Fields: `kind` (interactive or background), `pid`, `status` (busy, waiting or idle), `waitingFor` (`permission prompt`, `input needed`, `sandbox request`, `worker request` or `dialog open`), `sessionId` and `name`. It is "the supported way to read session state from outside Claude Code". The page does not say whether `-p`, SDK or IDE-spawned sessions are listed, or how a permission-prompt-tool wait is reported. `--bg` combined with `-p` is rejected. | https://code.claude.com/docs/en/agent-view | Anthropic | living doc | accessed 2026-12-01 | medium (on whether `-p` sessions appear) | primary-doc
11. SubagentStart passes `agent_id` and `agent_type`. It cannot block, but it can inject `additionalContext`. SubagentStop passes `agent_id`, `agent_type`, `agent_transcript_path` (a nested `subagents/` folder), `last_assistant_message` and `stop_hook_active`. `decision: "block"` keeps the subagent running. The docs note nothing specific to headless mode, except that async hooks are killed at `-p` teardown and that `-p` treats the folder as trusted, so project hooks run. | https://code.claude.com/docs/en/hooks | Anthropic | living doc | accessed 2026-12-01 | high | primary-doc
12. CHANGELOG 2.1.331–2.1.333 covers held-message expiry notices, VS Code Deny/Deliver buttons for held messages, PermissionRequest `Skill()` rule saving, and stream-json `keep_alive` lines for SDK sessions. The fetched range has no entry on `agents --json` covering `-p` or on `--permission-prompt-tool`. Only the top about 100k characters were checked. | https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md | Anthropic | 2.1.333 (undated) | accessed 2026-12-01 | medium | primary-changelog
13. Tailscale Serve proxies tailnet traffic to a local service such as `http://127.0.0.1:3000` and needs tailnet HTTPS certificates enabled. It adds `Tailscale-User-Login`, `Tailscale-User-Name` and `Tailscale-User-Profile-Pic`, and strips spoofed copies. These headers are not set for tagged devices or Funnel traffic. Best practice is to listen only on localhost. `Tailscale-App-Capabilities` needs `--accept-app-caps` and v1.92+. | https://tailscale.com/kb/1312/serve | Tailscale | last validated 2026-01-20 | accessed 2026-12-01 | high | primary-doc
14. ntfy on iOS: a self-hosted server can deliver instantly only by setting `upstream-base-url` (for example `https://ntfy.sh`), which forwards a poll request upstream to APNs. That request carries only the message ID (`X-Poll-ID`) and the SHA256 of the topic URL, with the generic text "New message", and the phone then fetches the content from your server. Without it, delivery can take hours, or about 20–30 minutes while the phone is in use. ntfy also supports Web Push (VAPID keys via `ntfy webpush keys`, HTTPS with a valid certificate required). | https://docs.ntfy.sh/config/ | ntfy | living doc | accessed 2026-12-01 | high | primary-doc
15. iOS/iPadOS 16.4+ supports Web Push only for web apps added to the Home Screen, with manifest `display` set to standalone or fullscreen. The permission request must come from a direct user gesture. It uses the standard Push API, Notifications API and Service Workers, and needs no Apple Developer Program membership. Allow `*.push.apple.com` endpoints. | https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ | WebKit (Apple) | 2023-02-16 (older than 2 years, but still the canonical requirement) | accessed 2026-12-01 | high on requirements, medium on freshness | primary-vendor
16. siteboon/claudecodeui (CloudCLI) "auto-discovers every session from your `~/.claude` folder", can resume sessions, and has a Sessions plugin to "View, manage, and kill active Claude Code sessions". It does not claim to attach to or steer a live external process, and it contrasts itself with Remote Control, which does that. It does not mention Tailscale. A paid hosted "CloudCLI Cloud" also exists. | https://github.com/siteboon/claudecodeui | siteboon | repo (© 2026, release date not visible) | accessed 2026-12-01 | medium | primary-repo

## Per-question answers

**Q1. Permission precedence with `--permission-prompt-tool stdio`.**
- **Order:** PreToolUse hooks, then deny rules, then ask rules, then permission mode, then allow rules, then the prompt tool or canUseTool (findings 1–2).
- **PreToolUse hooks:**
  - They run before everything else.
  - `deny` decides on its own, without the prompt tool.
  - `allow` skips the prompt tool unless a deny or ask rule matches, or the call is one no mode auto-approves (AskUserQuestion, `requiresUserInteraction` MCP tools, network-path reads, critical-path rm).
  - `ask` sends the call to the prompt tool.
- **PermissionRequest hooks** fire only when a prompt would be shown. With a prompt tool present, they run concurrently with it, and "whichever decides first applies" (finding 3). That is the official way for a hub to win the race against the IDE-owned stdio prompt from a phone without touching the IDE's stdin.
- **Long-polling the hub:** an `http` hook can hold the request open up to its timeout. The default is 600 s, it is configurable per hook, and the visible text gives no documented maximum.
- **Failure semantics:** fail-open by default. A non-2xx response, a connection failure or a timeout is a non-blocking error, and the flow continues. For PermissionRequest, the IDE prompt still stands. `onFailure: "block"` (v2.1.295+) makes failure block.
- **Design consequence:** a hub that is down silently degrades to the normal IDE approval, which is safe.
- **Not documented:** whether the IDE plugin is told to dismiss its dialog when a hook decides first, or whether a late IDE answer is ignored. Verify empirically.
- **Hook loading:** the hooks must be in settings the IDE-spawned process loads, such as `~/.claude/settings.json`. That fails if the plugin uses `--bare` or narrows `--setting-sources`. This is an unverified assumption about the specific plugin.

**Q2. Messaging into `-p` sessions.**
- **Works for `-p` / stream-json:** yes. A `-p` session binds the inbox socket, and `--bare` does not (finding 6).
- **Delivery timing:** between tool calls during an active turn, or a new turn if the session is idle (finding 7). The doc doesn't say whether a new turn starts for a `-p` session idle between stream-json inputs. Probably yes, given "long-running `-p` worker", but that is unverified.
- **Getting the socket path:** an external hub isn't a child process, so it has to learn the path, for example from a SessionStart hook that reports `$CLAUDE_CODE_MESSAGING_SOCKET` (and the token) to the hub.
- **Delivery defaults:** with no `crossSessionInbound` set and a receiver that doesn't bypass permissions, messages are delivered by default. A bypass-mode receiver holds them, and in `-p` a held message expires after 5 minutes.
- **Hard limit:** messages cannot answer permission prompts (finding 8). Approvals must go through hooks (Q1).
- **`claude agents --json`:** it lists "every live session" with `waitingFor: "permission prompt"`. The docs don't say that `-p` sessions are included, or that a wait on a `--permission-prompt-tool` counts as "permission prompt". Treat both as unverified and test them.
- **Wire format:** the line format of a message body on the socket, beyond the auth line, is not documented on that page.

**Q3. Subagent visibility.**
- SubagentStart and SubagentStop work in `-p`. Nothing in the docs says otherwise, and hooks run in `-p`, with project hooks auto-trusted.
- SubagentStop gives `agent_transcript_path` (under `subagents/`) and `last_assistant_message`.
- Only async hooks have a headless-specific note: they are killed at teardown.
- This run did not fetch confirmation of `parent_tool_use_id` on stream-json events (see Looked for, not found). Hooks plus the subagent transcript files are the documented way to see subagents.

**Q4. Private phone access.**
- **Tailscale Serve** gives tailnet-only HTTPS in front of a localhost app. Authenticate requests with `Tailscale-User-Login`, which Serve strips if spoofed. Bind the app to 127.0.0.1 only, and note the headers are absent for tagged devices and Funnel (finding 13).
- **Self-hosted ntfy:**
  - Android: works without third parties, using the websocket/instant-delivery app path with no FCM.
  - iOS: instant delivery requires the `upstream-base-url` relay (ntfy.sh, then APNs). That relay sees only the message ID, the SHA256 of the topic URL and a generic "New message"; content is fetched from your server (finding 14).
- **Web Push:**
  - iOS 16.4+ requires a Home-Screen-installed PWA with standalone display and a permission request from a user gesture, with no Apple developer account needed (finding 15).
  - The push service (`*.push.apple.com`) carries the payload.
  - Unverified belief, as RFC 8291 was not fetched: RFC 8291 aes128gcm encryption means the push service sees only ciphertext plus metadata such as size, timing and endpoint.
  - The PWA's service worker can be served over the Tailscale Serve hostname. Unverified: whether iOS accepts a `*.ts.net` origin installed as a PWA.

**Q5. Existing UIs.**
- **CloudCLI (claudecodeui):** discovers sessions from `~/.claude` history and resumes them. It makes no claim of attaching to a live externally owned process (finding 16).
- **Search leads, unverified:**
  - agent-deck (asheshgoplani) has `agent-deck web` on 127.0.0.1:8420.
  - jinbe/deck recommends `tailscale serve` in front of loopback.
  - agentboard auto-binds to the Tailscale IP.
  - claude-deck has no authentication.
  - These appear to manage tmux sessions they spawn.
- **Conclusion:** none was shown to attach to a live `-p` stream-json process owned by an IDE. Since that process's stdin and stdout belong to the IDE, the only official side channels are hooks (observe and decide), the inbox socket (inject text) and transcript files (read).

## Leads
- Read `code.claude.com/docs/en/headless` and `/agent-sdk/user-input` for the stream-json `control_request` `can_use_tool` shape and `parent_tool_use_id` on subagent messages.
- Read the hooks doc sections "block the action when a hook fails" and "HTTP hook fields" in full (the 0–100k range was read only as a summary) to find any timeout maximum.
- Test `claude agents --json` while an IDE-spawned `-p` session is blocked on its stdio prompt tool, and check the `kind` and `waitingFor` values.
- Test the PermissionRequest race. If an http hook allows while the IDE shows a dialog, does the IDE receive a cancel `control_request`?
- Read RFC 8291 (https://www.rfc-editor.org/rfc/rfc8291) and the MDN Push API page to cite the encryption claim.
- Check the agent-deck, jinbe/deck and agentboard READMEs for attach semantics. Check the `/remote-control` and `/channels` docs for any local-only (no relay) channel mechanism that could push events into a session.

## Looked for, not found
- A documented maximum timeout for `http` hooks (only the 600 s default was found).
- An explicit statement that `claude agents --json` lists `-p` / SDK / IDE-spawned sessions, or that `waitingFor` covers a pending `--permission-prompt-tool` request.
- The wire format of a message line on `CLAUDE_CODE_MESSAGING_SOCKET`, beyond the auth line.
- CHANGELOG entries (top about 100k characters) about `agents --json` with `-p`, `--permission-prompt-tool`, or `parent_tool_use_id`.
- Any headless-specific caveat for SubagentStart or SubagentStop.
- Evidence that CloudCLI or any listed UI attaches to a live, externally owned Claude Code process.
- RFC 8291 text, which was not fetched because of the budget.
