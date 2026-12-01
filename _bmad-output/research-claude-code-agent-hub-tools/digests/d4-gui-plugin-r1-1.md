# D4: JetBrains plugin "Claude Code with GUI" (now "Swttch"), research round 1

Accessed 2026-12-01. Sources used (6): JetBrains Marketplace API (plugin 30313 metadata + updates), GitHub repo Swttch/swttch (API metadata, tree, raw source, README), GitHub issue search API for Swttch/swttch, npm registry entry for @swttch/session-manager-mcp, two web searches (leads only).

## Findings

1. The Marketplace plugin "Claude Code with GUI" is id 30313, xmlId `com.github.yhk1038.claude-code-gui`, vendor `yhk1038` (unverified vendor, Organization type). It has 949,319 downloads and a 4.3 rating, and it is free. Its listing says it has been renamed to **Swttch** ("same product, by the same developer… to support a wider range of providers"). | https://plugins.jetbrains.com/api/plugins/30313 | JetBrains Marketplace (vendor-supplied text) | listing cdate 2026-11-30 | accessed 2026-12-01 | high | primary
2. Versions: 0.39.1 (2026-11-30) and 0.39.0 (2026-11-28). The plugin had 20 releases between 2026-10-22 and 2026-11-30, about one every 2 days. `since-build` is 242.0 (IDE 2024.2+) and there is no until-build. | https://plugins.jetbrains.com/api/plugins/30313/updates | JetBrains Marketplace | 2026-11-30 | accessed 2026-12-01 | high | primary
3. Source: github.com/Swttch/swttch (the old yhk1038/claude-code-gui-jetbrains now returns 301). The repo is AGPL-3.0, has 363 stars and 25 open issues, was created 2026-01-28 and last pushed 2026-12-01. The Marketplace lists the license as GPL-3.0, which does not match the repo's AGPL-3.0. | https://api.github.com/repos/Swttch/swttch | GitHub | 2026-12-01 | accessed 2026-12-01 | high | primary
4. This is a third-party plugin, not an Anthropic one. The listing says it is "Built on Anthropic's official extension… takes that official extension [Claude Code for VS Code] as its baseline". Requirements are the Claude Code CLI ≥1.0.0, Node.js ≥18 and IDE 2024.2+. Anthropic's own plugin is a separate listing, "Claude Code [Beta]" (plugins.jetbrains.com/plugin/27310). | Marketplace API (above), plus web search lead pointing at code.claude.com/docs/en/jetbrains | Marketplace / Anthropic docs | 2026-11-30 | accessed 2026-12-01 | high (third-party); medium (official listing details came only from the search snippet) | primary + lead
5. **Hypothesis confirmed (flags).** `buildClaudeArgs()` in `backend/src/core/claude-process.ts` builds `-p --output-format stream-json --input-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio`, then adds `--session-id <id>` for a new session or `--resume <id>` once the session has been spawned before or its JSONL already exists. Depending on the session it may also add `--permission-mode`, `--model`, `--effort`, `--thinking-display` and `--prompt-suggestions true`. | https://raw.githubusercontent.com/Swttch/swttch/main/backend/src/core/claude-process.ts | Swttch (source) | main @ 2026-12-01 | accessed 2026-12-01 | high | primary
6. The plugin does not pass `--bare`, `--setting-sources` or `--strict-mcp-config` (the last is "deliberately not passed: the user's own servers keep loading"). It does add `--settings <file>` holding the session's prior grants, so a respawned CLI keeps what the user allowed. It skips this when the user's own command already contains `--settings`. It also adds `--mcp-config CCG_HOME/mcp/<sessionId>.json`, but only when the session-manager MCP is installed. | same file | Swttch | 2026-12-01 | accessed 2026-12-01 | high | primary
7. Spawn env: `TERM=dumb`, `CI=true`, `CLAUDECODE` unset, and `CLAUDE_CODE_ENTRYPOINT` set to a Swttch-specific name unless the user already set it. When the user has not set them, the plugin also sets checkpointing and artifact env vars. On POSIX the CLI is spawned `detached` in its own process group, so a kill takes down the whole tree, including subagent shells. | same file (l.1075–1090, 520–527) | Swttch | 2026-12-01 | accessed 2026-12-01 | high | primary
8. Permissions and questions use the stdio control protocol. The backend reads `control_request` / `can_use_tool` from the CLI's stdout, keeps open requests so a screen that attaches later can answer them (`rememberOpenRequest` / `forgetOpenRequest` on `control_cancel_request`), auto-answers requests the session already granted, and writes `control_response` to stdin. It also sends `interrupt` and `set_model` control_requests. AskUserQuestion is answered through the same control_response path. | same file (l.1412–1660, 2015–2055) | Swttch | 2026-12-01 | accessed 2026-12-01 | high | primary
9. **Local control API exists.** Each CLI spawn writes one JSON file per CLI pid under `~/.claude-code-gui/cli-registry/` (`CCG_HOME`). Each entry has `pid`, owner `{pid, argv1}`, session info and `control: {port, token}`, and the file is user-readable only. Another program finds the "holding" backend there and calls `POST http://127.0.0.1:<port>/internal/session-control` with header `x-ccg-token`. | https://raw.githubusercontent.com/Swttch/swttch/main/backend/src/core/cli-registry.ts ; .../core/forward-to-holder.ts ; .../core/backend-endpoint.ts | Swttch | 2026-12-01 | accessed 2026-12-01 | high | primary
10. Actions on `/internal/session-control`: `capabilities`, `interrupt`, `send_message`, `answer_tool {toolUseId, approved, updatedInput?, updatedPermissions?, reason?}`, `activity` (returns `activity` running/awaiting/idle…, `turnStartedAt`, `inputMode`), `set_model`, `set_permission_mode`, `rename`, `start_session {sessionId, workingDir, text, title?, model?, effort?, permissionMode?}`, `await_turn_end {after, waitMs}` and `release`. If the CLI is not accepting input, the route returns 409. | https://raw.githubusercontent.com/Swttch/swttch/main/backend/src/ws/session-control-route.ts | Swttch | 2026-12-01 | accessed 2026-12-01 | high | primary
11. **Single-writer rule.** In the code's own words, "A session's CLI belongs to the backend that started it: only that backend can write to the CLI's stdin… starting a second CLI would put two writers on one session". The forwarder returns `forwarded`, `no_holder` or `held_but_unreachable`. | forward-to-holder.ts | Swttch | 2026-12-01 | accessed 2026-12-01 | high | primary
12. The companion package `@swttch/session-manager-mcp` (MIT, v0.5.6, repo Swttch/session-manager-mcp) is a standalone stdio MCP server with 11 "areas" and 70 tools. It can list, search, read, message, stop, rename, group and archive sessions and start new ones. It uses only `claude agents --json`, `claude --resume -p`, `claude mcp list` and the on-disk transcripts, and it does not need Swttch. The plugin injects it into each chat when it is installed (Settings > About > Dependencies) or when `SWTTCH_SESSION_MCP_BIN` is set. | https://registry.npmjs.org/@swttch%2fsession-manager-mcp | npm / Swttch | latest 0.5.6 (publish date not captured) | accessed 2026-12-01 | high | primary
13. Notifications: the backend has `system-notifications` (it bundles terminal-notifier as "Swttch Notifier.app" on macOS and ntfytoast on Windows) plus `showNotification` / `playNotificationSound` handlers. I did not read which events trigger them. | repo tree, backend/src/system-notifications | Swttch | 2026-12-01 | accessed 2026-12-01 | medium | primary (tree only)
14. Remote access goes through a cloudflared quick tunnel (`*.trycloudflare.com`), paired by QR code (`tunnel-pairing.ts`). The README says this is a community feature "unrelated to Claude's native Remote Control (planned for future support)". The same backend also runs standalone in a browser (`swttch browser`, http://localhost:19836, a WebSocket server; the old command name was `ccg`), and binding to a non-loopback address (`-b 0.0.0.0`) is supported. | https://raw.githubusercontent.com/Swttch/swttch/main/README.md ; tunnel-manager.ts | Swttch | 2026-12-01 | accessed 2026-12-01 | high | primary
15. Idle reaping: the CLI of any session whose screens have all been hidden for 60 s and that has been quiet for 60 s is stopped, unless a permission, plan or question card is open, a message is queued, or background work is running. Grants carry over to the next spawn, which uses `--resume`. Concurrent chats are supported, with one CLI per attached session (README: "Manage multiple conversations simultaneously with tab support"). | backend/src/core/features/idleSessions.ts | Swttch | 2026-12-01 | accessed 2026-12-01 | high | primary
16. Subagents and workflows: the source has `workflow-tracker`, `workflowAgentSnapshot`, `getAgentTranscript`, `loadWorkflowAgentTranscript` and `getNestedSessionsList`, so subagent transcripts are shown. Related issues: #782, Windows subagent transcript empty (closed 2026-11-29); #673, show command in subagent permission requests (closed 2026-11-10); #535, subagents streaming output into the main thread (closed 2026-10-08); #383, background agent stream misclassified (closed 2026-09-01). | GitHub issue search API, repo tree | GitHub | 2026-09…2026-11 | accessed 2026-12-01 | high | primary
17. Stuck or hung sessions: #291, chat stuck on "Crafting..." forever with Bedrock auth (OPEN, 2026-08-13). #479, the backend kept a dead session's CLI alive after a client disconnect, so Claude never responded (closed 2026-09-29). #456, tabs kept spinning while the CLI was actually waiting on AskUserQuestion or a permission (closed 2026-09-16). #605, the backend killed the live CLI 30 s after the webview websocket dropped (closed 2026-10-26). #190, a backend with no ws client lived forever (closed 2026-07-16). #477, ~500% CPU while idle (OPEN, 2026-09-21). #571, large hook output slowed CLI config refreshes (closed 2026-10-17). #629, `PORT=0` leaked into the Claude session env (closed 2026-11-03). | https://api.github.com/search/issues?q=repo:Swttch/swttch | GitHub | various | accessed 2026-12-01 | high (that they exist); medium (current state of open ones) | primary
18. The plugin has a license, sponsor and telemetry subsystem (`license.ts`, `sponsor-key.ts`, `telemetry.ts`) and a privacy policy at just-swttch.com. These files appeared in the tree; I did not read them. | repo tree; Marketplace urls | Swttch | 2026-12-01 | accessed 2026-12-01 | low-medium | primary (names only)

## Per-question answers

**Q1 Identity.**
- Name and vendor: "Claude Code with GUI", rebranded as **Swttch**. Marketplace id 30313, xmlId `com.github.yhk1038.claude-code-gui`, published by the individual developer yhk1038 under an unverified vendor account.
- Source: https://github.com/Swttch/swttch. The repo says AGPL-3.0 and the Marketplace says GPL-3.0.
- Version and cadence: currently 0.39.1 (2026-11-30). Releases come every 1–3 days.
- Popularity: about 949k downloads, rated 4.3.
- Status: third-party. It is modelled on Anthropic's VS Code extension UI and drives the real `claude` CLI.
- Contrast: Anthropic's official JetBrains plugin is "Claude Code [Beta]" (plugin 27310). Per its docs it is a diff/selection-context integration around the terminal CLI. That description came from a search snippet only, so treat it as medium confidence.

**Q2 Architecture.**
- The hypothesis is confirmed against source (F5). A Node backend (TypeScript in `backend/src`, built with esbuild) spawns one `claude -p … stream-json … --permission-prompt-tool stdio --session-id|--resume <uuid>` per session.
- The exact built filename `backend.mjs` was not verified. The repo has `backend/esbuild.mjs`; the output name was not checked.
- Permissions, AskUserQuestion and plan approval go over stdio `control_request` / `control_response`. Open requests are kept so any attached screen can answer them, and grants already given are auto-answered (F8).
- Subagents and workflow agents are tracked and their transcripts are viewable (F16).
- Several chats can run at once, each with its own CLI. Idle hidden sessions are reaped and later resumed with `--resume` (F15).
- No `--bare` and no `--setting-sources`. A per-session `--settings` grant file is added (F6).
- **Hooks:** because there is no `--bare` and no `--setting-sources`, user and project `settings.json` hooks should load normally. That is an inference from the args; I did not test it. Issue #571 ("large hook output") suggests hooks do run.
- Env sets `CI=true`, `TERM=dumb` and a custom `CLAUDE_CODE_ENTRYPOINT` (F7). A hub could use that entrypoint value to tell plugin sessions apart in hook payloads or transcripts. Not verified.

**Q3 Extension points.** There are three.
- (a) **On-disk CLI registry** `~/.claude-code-gui/cli-registry/<pid>.json` holds the session id, owner backend pid and `control {port, token}` (F9).
- (b) **Local HTTP control route** `POST 127.0.0.1:<port>/internal/session-control` with `x-ccg-token`. Through it you can send messages, interrupt, answer tool or permission prompts (`answer_tool`), read activity status (running/awaiting/idle), change model or permission mode, start sessions and wait for turn end (F10).
- (c) **@swttch/session-manager-mcp**, an MIT stdio MCP that lists, reads, messages and steers sessions via the CLI and transcripts (F12).

What this means for a hub:
- A hub can discover plugin-held sessions by reading the registry, check status with `activity`, and steer and approve through `answer_tool`.
- It must **not** run its own `claude --resume` on a session the plugin holds: the plugin's single-writer rule calls that "two writers on one session" (F11).
- The route is named `/internal`, so it is not a documented stable public API. Call `capabilities` first, because the plugin probes for version skew the same way.

Attention signals:
- OS notifications exist (F13).
- `activity: awaiting` shows when a session needs a person.
- An "unanswered user input" heuristic reads the transcript tail.
- I found no outbound webhook or event-push API for third parties. The WebSocket server on port 19836 could be another observation channel, but its auth and Origin rules were not examined in depth.

**Q4 Known issues.**
- Still open: #291, permanently stuck on "Crafting..." with Bedrock auth; #477, sustained high CPU while idle.
- Fixed, but relevant to a hub: orphaned or dead CLI kept alive after a client disconnect (#479), backends living forever (#190), live CLI killed after a websocket drop (#605), and spinners showing "running" while the session was actually awaiting input (#456).
- Subagent display bugs: #535, #383, #782. Hook-related: #571, large hook output slowing config refresh.
- Releases are fast and the developer claims about 1-day bug fixes, so behaviour shifts quickly. Pin and verify against the installed version.

**Q5 Remote/phone.** Yes:
- **Cloudflare quick tunnel** (cloudflared, installed automatically through brew or winget or downloaded, giving `*.trycloudflare.com` URLs) with QR-code pairing. This is separate from Anthropic's native Remote Control, which the README says is "planned for future support".
- A standalone browser mode (`swttch browser`, localhost:19836, WebSocket), optionally bound to 0.0.0.0 for LAN.
- Port forwarding for JetBrains Remote Development (PR #472, issue #473 open).

## Leads

- Read `backend/src/ws/ws-server.ts` in full to work out the WebSocket protocol on port 19836 and its token or Origin auth. It may be a richer, push-based observation channel than `/internal/session-control`.
- Read `backend/src/core/cli-registry.ts` in full for the exact registry entry schema: sessionId field name, cwd, and the container field.
- Read `backend/src/core/features/sessionEntrypoint.ts` for the exact `CLAUDE_CODE_ENTRYPOINT` value, so a hub can identify plugin-spawned sessions in hooks.
- Look at the repo for Swttch/session-manager-mcp, which shows how a third-party program is expected to steer sessions. Also check whether it uses `/internal/session-control` when a Swttch backend holds the session.
- Find out what triggers `system-notifications` (permission pending? turn end?).
- Check `docs/features/104-session_management_mcp/` in the repo for design docs.
- Issue #188 ("Proposal: explicit backend lifecycle policy – … browser access to the IDE-spawned backend").
- Official "Claude Code [Beta]" plugin 27310 page, for a direct comparison (not fetched).

## Looked for, not found

- A CHANGELOG file in the repo. None at the root; release notes may be on the Marketplace or in GitHub releases, which were not checked.
- The `backend.mjs` filename: not confirmed. The source is TypeScript bundled by `backend/esbuild.mjs`.
- A documented, stable public API or webhook for third-party monitoring. The control route is labelled `/internal`, and I found no outbound event push for external programs.
- Explicit handling of user `settings.json` hooks: none found. The plugin does not suppress them, so this is an inference.
- Install-count history or a review corpus beyond the rating (reviews not fetched).
