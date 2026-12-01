# Digest Q4 + Q6: official session reading (Agent SDK) and core runtime (r1-1)

Research run 2026-12-01. All claims trace to sources retrieved this run. Downloaded packages were treated as untrusted data (grepped, never executed).

## Sources

1 | https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk (`npm view` + `npm pack` of 0.3.333, `sdk.d.ts`, `package.json`) | Anthropic / npm registry | modified 2026-11-30 | accessed 2026-12-01
2 | https://pypi.org/project/claude-agent-sdk/ (PyPI JSON + `pip download --no-deps` wheel 0.2.189, `_internal/sessions.py`, METADATA) | Anthropic / PyPI | uploaded 2026-11-25 | accessed 2026-12-01
3 | https://code.claude.com/docs/en/agent-sdk/sessions | Anthropic | undated | accessed 2026-12-01
4 | https://code.claude.com/docs/en/agent-sdk/typescript | Anthropic | undated | accessed 2026-12-01 (first 100k of 340k chars read)
5 | https://code.claude.com/docs/en/agent-sdk/python | Anthropic | undated | accessed 2026-12-01 (first 100k of 166k chars read)
6 | https://code.claude.com/docs/en/sessions | Anthropic | undated | accessed 2026-12-01
7 | https://nodejs.org/api/sqlite.html | OpenJS / Node.js (doc for v26.14.0) | undated | accessed 2026-12-01
8 | https://raw.githubusercontent.com/nodejs/Release/main/schedule.json | Node.js Release WG | undated | accessed 2026-12-01
9 | npm registry `npm view` for fastify, @fastify/websocket, hono, @hono/node-server, @hono/node-ws, ws; `npm pack hono@4.13.23` | npm registry | per-package `time.modified` below | accessed 2026-12-01
10 | `man launchd.plist`, `man launchctl` on this Mac (macOS 27.2.1) | Apple (local man pages) | undated | accessed 2026-12-01
11 | https://developer.apple.com/documentation/servicemanagement/smappservice (via JSON data endpoint) | Apple | undated | accessed 2026-12-01

## Claims

### Q4 Session listing and reading through the Agent SDK

- [Q4] `@anthropic-ai/claude-agent-sdk` latest is `0.3.333` (time.modified 2026-11-30T22:30Z), bundling `claudeCodeVersion` `2.1.333`; `engines.node` `>=18.14.0` — src 1 — high — version — stated
- [Q4] Python `claude-agent-sdk` latest is `0.2.189` (uploaded 2026-11-25), `Requires-Python: >=3.10` — src 2 — high — version — stated
- [Q4] TS exports standalone functions (no session/process needed in the signature): `listSessions(options?: ListSessionsOptions): Promise<SDKSessionInfo[]>`, `getSessionInfo(sessionId: string, options?: GetSessionInfoOptions): Promise<SDKSessionInfo | undefined>`, `getSessionMessages(sessionId: string, options?: GetSessionMessagesOptions): Promise<SessionMessage[]>`, `listSubagents(sessionId: string, options?: ListSubagentsOptions): Promise<string[]>`, `getSubagentMessages(sessionId: string, agentId: string, options?: GetSubagentMessagesOptions): Promise<SessionMessage[]>` — src 1, 4 — high — api — stated
- [Q4] Also exported: `renameSession`, `tagSession`, `archiveSession`, `unarchiveSession`, `deleteSession`, `forkSession`, `importSessionToStore` — src 1 — high — api — stated (the hub should not need these; they mutate sessions)
- [Q4] `ListSessionsOptions` = `{ dir?, limit?, offset?, includeWorktrees? (default true), includeProgrammatic? (default true; includes sdk-cli/sdk-ts/sdk-py and daemon sessions), sessionStore? (@alpha) }`; without `dir` it returns sessions "across all projects" — src 1 — high — api — stated
- [Q4] `GetSessionMessagesOptions` = `{ dir?, limit?, offset?, includeSystemMessages? (default false), sessionStore? (@alpha) }` — src 1, 4 — high — api — stated
- [Q4] `SDKSessionInfo` fields: `sessionId`, `summary`, `lastModified` (ms epoch), `fileSize?` (local JSONL only), `customTitle?`, `firstPrompt?`, `gitBranch?`, `cwd?`, `tag?`, `createdAt?`, `archived?` — src 1 (d.ts); docs table omits `archived` — src 4 — high — api — stated
- [Q4] `SessionMessage` = `{ type: 'user'|'assistant'|'system', uuid, session_id, message: unknown, parent_tool_use_id: string|null, parent_agent_id: string|null }`; `message` is the "Raw message payload from the transcript" (untyped) — src 1, 4 — high — api — stated
- [Q4] `getSessionMessages` "Reads a session's conversation messages from its JSONL transcript file. Parses the transcript, builds the conversation chain via parentUuid links, and returns user/assistant messages in chronological order"; returns empty array if not found — src 1 — high — behavior — stated
- [Q4] `getSessionInfo` "only reads the single session file"; returns undefined for not-found, sidechain sessions, or no extractable summary — src 1 — high — behavior — stated
- [Q4] Subagent transcripts are at `~/.claude/projects/<dir>/<sessionId>/subagents/agent-<agentId>.jsonl` (stated in `listSubagents` doc comment) — src 1 — high — behavior — stated
- [Q4] None of `listSessions`/`getSessionInfo`/`getSessionMessages` carries an `@alpha`/`unstable_` marker; only the `sessionStore` option is `@alpha`; no `unstable_`-prefixed functions in sdk.d.ts — src 1, 4 — high — stance — stated (d.ts grep) / docs page marks only `prewarm()`, `resolveSettings()`, `matchDeniedModels()` alpha — src 4
- [Q4] Sessions guide: "Both SDKs expose functions for enumerating sessions on disk and reading their messages ... Use them to build custom session pickers, cleanup logic, or transcript viewers." — src 3 — high — stance — stated
- [Q4] Python equivalents (all synchronous): `list_sessions(directory=None, limit=None, offset=0, include_worktrees=True) -> list[SDKSessionInfo]`, `get_session_info(session_id, directory=None) -> SDKSessionInfo | None`, `get_session_messages(session_id, directory=None, limit=None, offset=0) -> list[SessionMessage]`, plus `list_subagents`, `get_subagent_messages` in `claude_agent_sdk/_internal/sessions.py`, re-exported in `__init__` — src 2, 5 — high — api — stated
- [Q4] Python impl docstring: "Scans ~/.claude/projects/<sanitized-cwd>/ for .jsonl session files" and lists "with metadata extracted from stat + head/tail reads" — src 2 — high — behavior — stated. That the TS functions likewise read files in-process without spawning the CLI is inferred (d.ts wording "reads ... from its JSONL transcript file"; minified impl not traced) — src 1 — medium — behavior — inferred
- [Q4] TS `listSessions` docs table omits `offset`/`includeProgrammatic` that the d.ts has — docs lag the types — src 1 vs 4 — medium — api — inferred
- [Q4] Default store: `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl`, encoded = every non-alphanumeric char replaced by `-`; names >200 chars truncated + hash; `CLAUDE_CONFIG_DIR` moves it; `CLAUDE_CODE_PROJECT_DIR_NAME` (with `CLAUDE_CONFIG_DIR`) renames the project dir — src 3, 6 — high — config — stated
- [Q4] **Stance on parsing JSONL directly:** "The entry format is internal to Claude Code and changes between versions, so scripts that parse these files directly can break on any release. To build on session data, use `/export` or the script interfaces instead." — src 6 — high — stance — stated
- [Q4] Official "script interfaces" listed: `claude -p --output-format json|stream-json`, `claude -p --resume`, hook/status-line `transcript_path` input, and the Agent SDK — src 6 — high — stance — stated
- [Q4] Retention: transcripts have 30-day default retention, changed via `cleanupPeriodDays` in settings.json; `desktopSessionCleanupPeriodDays` for Desktop/Cowork transcripts; `CLAUDE_CODE_SKIP_PROMPT_HISTORY` suppresses writes — src 6 — high — config — stated
- [Q4] `claude agents --json` lists running sessions with display names (mentioned in passing) — src 6 — medium — api — stated (format not examined)
- [Q4] `claude -p` and Agent SDK sessions are excluded from the CLI picker; `listSessions` includes them by default (`includeProgrammatic: true`) — src 6, 1 — high — behavior — stated
- [Q4] Two processes resuming the same session write to one transcript and messages can be lost — src 6 — high — behavior — stated

### Q6 Core runtime

- [Q6] On 2026-12-01: Node 26 is Active LTS (lts 2026-10-28, maintenance 2027-10-20, EOL 2029-04-30); Node 24 (EOL 2028-04-30) and Node 22 (EOL 2027-04-30) are Maintenance LTS; Node 20 and 25 are EOL — src 8 — high — version — stated (status derived from dates)
- [Q6] `node:sqlite` is "Stability: 1.2 - Release candidate" (doc v26.14.0); history: v22.13.0/v23.4.0 "no longer behind `--experimental-sqlite` but still experimental", v25.7.0 "SQLite is now a release candidate" — src 7 — high — version — stated. So no flag needed on Node 26; Node 24 status is inferred experimental-without-flag (v24 predates 25.7.0) — medium — inferred
- [Q6] `node:sqlite` `Database` APIs "execute synchronously"; `DatabaseSync` is now a deprecated alias (DEP0210) — src 7 — high — api — stated
- [Q6] Versions (npm, time.modified): fastify 5.12.8 (2026-11-02); @fastify/websocket 11.3.8 (2026-12-01; deps `ws ^8.16.0`); hono 4.13.23 (2026-11-26; `streamSSE` in `hono/streaming` helper types); @hono/node-server 2.1.11 (2026-11-20; engines node >=20); @hono/node-ws 1.3.2 (2026-11-21; "WebSocket helper for Node.js", deps `ws ^8.17.0`, peer `@hono/node-server ^2.1.6`); ws 8.23.1 (2026-11-27) — src 9 — high — version — stated
- [Q6] Both Fastify and Hono WebSocket paths on Node sit on `ws` (dependency) — src 9 — high — version — stated
- [Q6] LaunchAgent plist location: `~/Library/LaunchAgents` "Per-user agents provided by the user" — src 10 — high — config — stated
- [Q6] `KeepAlive` (bool or dict) default false; "implicitly implies RunAtLoad"; quick-exit jobs are throttled; `ThrottleInterval` default 10 s — src 10 — high — config — stated
- [Q6] `RunAtLoad` default false; man page says it "should be avoided, as speculative job launches have an adverse effect on system-boot and user-login scenarios" — src 10 — high — stance — stated
- [Q6] `ProgramArguments` array (first element = program unless `Program` set); `StandardOutPath`/`StandardErrorPath` map stdout/stderr to files — src 10 — high — config — stated
- [Q6] `launchctl load|unload` are "LEGACY SUBCOMMANDS"; "Recommended alternative subcommands: bootstrap | bootout | enable | disable"; domain target for a user agent is `gui/<uid>` — src 10 — high — config — stated. Per-user plists must be owned by the user and disallow group/world write — src 10 — high — config — stated
- [Q6] `SMAppService` (macOS 13+) registers LoginItems, LaunchAgents, LaunchDaemons as helpers inside an app's main bundle; `register()` launches "subject to user approval"; `openSystemSettingsLoginItems()` opens Login Items pane; `SMLoginItemSetEnabled` and `SMJobBless` deprecated — src 11 — high — api — stated. Relevance: only applies if the hub ships as a .app bundle; a plain Node process can use a hand-installed ~/Library/LaunchAgents plist — inferred — medium

## Not documented / not found

- Whether the TS session-reading functions spawn the bundled CLI binary: not stated in docs (src 4) or d.ts; minified impl not traced. Python impl reads files directly (docstring).
- Any stability guarantee/semver promise for the `SessionMessage.message` payload shape (typed `unknown`/`Any`): none found.
- A live-tail/watch API (subscribe to new messages of a running session) in the SDK: none seen in the d.ts grep for session functions; not searched exhaustively.
- `listSubagents`/`getSubagentMessages` sections of the TS/Python doc pages: not read (truncation); signatures taken from d.ts / wheel.
- GitHub CHANGELOGs for claude-agent-sdk-typescript/python: not fetched (budget); the version when `listSessions` was introduced is therefore not established.
- Fastify engines field: `npm view fastify engines` returned nothing.
- Apple "Creating Launch Daemons and Agents" archive page: not fetched; man pages used instead.
- Whether a Node built-in `node:sqlite` on Node 24 LTS is stability 1.1 or 1.2: not checked against v24 docs.

## Leads

- Read `claude agents --json` docs (agent-view page) for a supported running-session listing with live state — complements `listSessions` (historical) for discovery.
- Hooks `transcript_path` + SessionStart/SessionEnd are an officially listed integration point (src 6) — cross-check with spikes/hook-probe.
- Check SDK CHANGELOG for `listSessions`/`getSessionMessages` introduction version and any breaking changes to `SessionMessage`.
- `includeProgrammatic: false` gives parity with terminal `/resume` (excludes SDK/`-p`/daemon sessions) — useful filter for the hub.
- Verify node:sqlite stability on the v24 docs if the hub must run on Node 24.
