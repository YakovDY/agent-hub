# Verify round 1, run 1: spot-check of architecture facts

Fresh-context verifier. Every verdict below rests on a page retrieved on 2026-12-01; nothing is concluded from training data.

## Sources

| n | URL | Publisher | Date | Accessed |
|---|---|---|---|---|
| S1 | https://code.claude.com/docs/en/settings.md | Anthropic (Claude Code docs) | not shown | 2026-12-01 |
| S2 | https://code.claude.com/docs/en/settings-reference.md (chars 0–200000 only; the detailed `crossSessionInbound` entry was not reached) | Anthropic | not shown | 2026-12-01 |
| S3 | https://code.claude.com/docs/en/cross-session-messaging.md | Anthropic | not shown | 2026-12-01 |
| S4 | https://code.claude.com/docs/en/hooks.md (chars 0–200000) | Anthropic | not shown | 2026-12-01 |
| S5 | https://code.claude.com/docs/en/sessions.md | Anthropic | not shown | 2026-12-01 |
| S6 | https://code.claude.com/docs/en/agent-sdk/sessions.md | Anthropic | not shown | 2026-12-01 |
| S7 | https://nodejs.org/en/about/previous-releases | OpenJS Foundation / Node.js | rows last updated Nov 30, 2026 | 2026-12-01 |
| S8 | https://nodejs.org/api/sqlite.html | Node.js | docs v26.14.0 | 2026-12-01 |
| S9 | https://tailscale.com/kb/1065/macos-variants | Tailscale | last validated Jan 5, 2026 | 2026-12-01 |
| S10 | https://tailscale.com/kb/1242/tailscale-serve | Tailscale | last validated Jan 26, 2026 | 2026-12-01 |
| S11 | https://webkit.org/blog/17333/webkit-features-in-safari-26-0/ | WebKit (Apple) | Sep 15, 2025 | 2026-12-01 |
| S12 | WebSearch "WebKit Safari 26 release notes Web Push Home Screen web app iOS 26" (webkit.org, developer.apple.com): returned the posts for Safari 26.0–26.6 and "Meet Declarative Web Push" | n/a | n/a | 2026-12-01 |

## Verdicts

### 1. `crossSessionInbound` values and precedence: verified (exact phrase "first value wins" not retrieved)
- Values: S3 has a table with `accept` ("delivers each message to Claude"), `hold` ("shows a notice for each message and doesn't deliver it") and `refuse` ("drops each message without delivering it"). S1 also names "the `accept` < `hold` < `refuse` ladder".
- Order managed, then `--settings`, then user: S3 says "from your user settings it applies unless managed settings or the `--settings` flag set a value". S3 also says the `/config` row "doesn't appear while managed settings or the `--settings` flag sets the key".
- Project/local only when stricter: S1's exceptions table says "A stricter value from `.claude/settings.json` or `.claude/settings.local.json` … Honored over managed, `--settings`, and user values; a project or local value that isn't stricter is ignored". S3 adds: "From project or local settings, `refuse` applies over every other source".
- Caveat: the key's own entry in S2 lies beyond character 200000 and was not read, so the literal wording "read first … first value wins" is unconfirmed. The behaviour it describes is confirmed by S1 and S3.

### 2. Hooks claims (S4): all verified
- No `tool_use_id`: "PermissionRequest hooks receive `tool_name` and `tool_input` fields like PreToolUse hooks, but without `tool_use_id`."
- Run alongside the host: "For a call that reaches a `--permission-prompt-tool` or the Agent SDK's `canUseTool` callback, the hooks run alongside your host, and whichever decides first applies." The page scopes this to `--permission-prompt-tool` and `canUseTool`. It does not say it for stream-json in general.
- `allowedEnvVars`: headers "support environment variable interpolation using `$VAR_NAME` or `${VAR_NAME}` syntax. Only variables listed in `allowedEnvVars` are resolved". Unlisted references "are replaced with empty strings".
- `onFailure`: "Whether the action that triggered the hook goes ahead when the hook fails: `"continue"` or `"block"`." It applies to command, http and mcp_tool hooks and requires v2.1.295 or later (v2.1.328 or later on mcp_tool). It has no effect on Stop, SubagentStop, TaskCompleted, TeammateIdle or background command hooks.

### 3. Transcript format and SDK session APIs: verified
- S5: "The entry format is internal to Claude Code and changes between versions, so scripts that parse these files directly can break on any release."
- S6: "Both SDKs expose functions for enumerating sessions on disk and reading their messages: `listSessions()` and `getSessionMessages()` in TypeScript, `list_sessions()` and `get_session_messages()` in Python." S6 also lists `getSessionInfo`, `renameSession` and `tagSession`.

### 4. Node.js
- Node 26 / 24 / 22 LTS phases: partly verified. S7 marks v26 (Lithium, first released May 05, 2026), v24 (Krypton) and v22 (Jod) all as "LTS". It shows v25 and v20 as "EOL" and v27 as "Alpha". S7 does not separate Active LTS from Maintenance LTS, so the claim "26 Active, 24 and 22 Maintenance" is **unverified on this page**. It does not conflict with S7.
- `node:sqlite`: **verified**. S8 (docs v26.14.0) reads "Stability: 1.2 - Release candidate."

### 5. Tailscale macOS variants: verified
- In the comparison table row "Run before login", S9 gives the App Store variant as "no; sandboxed", Standalone as "no" and open-source tailscaled as "yes".
- On the App Store variant, S9 says the "Tailscale app and its Network Extension are sandboxed and running as the local user". The Standalone system extension "run[s] with root privileges but remain[s] within a sandbox". The page does not call Standalone a "user-session app", but it does say Standalone does not run before login. tailscaled is CLI-only and "only recommended for unattended installs managed by experienced macOS system administrators."

## Gap fills

### 6. Web Push for Home Screen web apps on iOS/iPadOS 26 and Safari 26: no change found (confidence: medium)
- The Safari 26.0 post (S11) mentions Web Push only in passing, in a Service Worker fix: "with Web Push events where the Service Worker has already handled the incoming push." It announces no new Web Push or Notifications feature.
- The Home Screen change in Safari 26.0, from the S12 result summaries: every site added to the Home Screen now opens as a web app by default, behind an "Open as Web App" toggle. No manifest is required. The bearing on push is unclear because push still requires a Home Screen web app.
- The posts for Safari 26.1, 26.2, 26.4, 26.5 and 26.6 were found but not opened, which is why confidence is medium rather than high. Declarative Web Push, which needs no service worker, predates the 26 cycle.

### 7. Does `tailscale serve --bg` persist across a reboot or tailscaled restart: yes across a reboot (confidence: high); for a bare tailscaled restart, very likely but not stated (medium)
- S10 says that with `--bg` it "runs persistently in the background until you disable it", and on a reboot or restart: "Serve automatically resumes sharing." Without `--bg`: "you must restart Serve manually to resume sharing."
- To turn it off, append `off` to the original command or run `tailscale serve reset`.
- The fetch summary says the page doesn't explicitly cover a restart of the `tailscaled` daemon alone, apart from the reboot and `tailscale down`/`up` cases.

## Not found
- The detailed `crossSessionInbound` entry in settings-reference.md, beyond character 200000, and so the literal "first value wins" wording.
- An official source separating Node 26 Active LTS from Node 24/22 Maintenance LTS. previous-releases labels all three "LTS", and the Release WG schedule.json was out of scope.
- An explicit Tailscale statement about serve config surviving a restart of the tailscaled daemon alone.
- The Safari 26.1–26.6 release notes were not read individually for Web Push changes.
