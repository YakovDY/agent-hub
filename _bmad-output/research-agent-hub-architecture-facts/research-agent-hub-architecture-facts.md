---
title: 'technical research: agent-hub architecture facts'
type: 'technical'
topic: 'agent-hub architecture facts: Claude Code session control surfaces, client UI and private access stack, core runtime'
decision: 'Fix the initiative architecture of agent-hub: a local core on a Mac that discovers, monitors and steers Claude Code CLI sessions (plugin-spawned stream-json or hub-launched), plus thin UI clients (Mac, Windows, phone) reaching the core only over a private tunnel; no third-party relays.'
source: 'native run (web fan-out)'
status: complete
claims_verified: 12
claims_unverified: 8
claims_disputed: 1
preset: 'standard (modest)'
validation: 'normal'
created: '2026-12-01'
updated: '2026-12-01'
---

# technical research: agent-hub architecture facts

**Decision this research serves:** Fix the initiative architecture of agent-hub: a local core on a Mac that discovers, monitors and steers Claude Code CLI sessions (plugin-spawned stream-json or hub-launched), plus thin UI clients (Mac, Windows, phone) reaching the core only over a private tunnel; no third-party relays.

## Executive summary

The facts support a **hooks-first, socket-second, SDK-read** core, with a **PWA served over Tailscale Serve** as the client. They also show where that design has gaps.

- **Monitoring and approvals:** these can rest on documented hooks. An `http` hook can carry a bearer token from an env var [7]. PostToolUse, PostToolUseFailure and PermissionDenied all carry `tool_use_id` [7][19]. For `--permission-prompt-tool stdio` sessions, a PermissionRequest hook runs alongside the host and "whichever decides first applies" [7].
  - **Caveat:** PermissionRequest itself has **no `tool_use_id`** [7][19]. No documented event says the host resolved a prompt first [7].
- **Reading transcripts:** use the Agent SDK's stable `listSessions` / `getSessionMessages` (TS 0.3.333, Py 0.2.189) [19][20][21]. Do not parse JSONL directly: the docs call the format "internal" and say it "changes between versions" [24].
- **Steering a running session from outside:** this is the weakest point.
  - The inbox socket's message line is **undocumented**. A user-reported shape works, but the CLI sends no ack and wraps the text as a peer message [1][12][13].
  - Background (`--bg`) sessions have **no documented non-TTY way** to send a prompt, interrupt a turn, or answer a permission prompt [5]. An open bug says PermissionRequest hook decisions are discarded in `--bg` sessions [14].
  - The supervisor does not autostart at login in 2.1.333 [11].
  - So the hub should drive sessions it launches as its own `-p` stream-json children, not as `--bg` sessions.
- **Biggest caveat:** iOS Web Push from a `*.ts.net` origin has only contradictory anecdotes [40][41]. It needs a device spike before the phone UX relies on it.

## Q1 — Cross-session messaging

**Socket and auth.** Each session that has messaging on binds a Unix domain socket, exported as `CLAUDE_CODE_MESSAGING_SOCKET` [1][4].
- Access is restricted to the OS user. The fallback directory is `/tmp/cc-socks-<uid>` [1][9].
- The documented first line is `{"type":"auth","token":"<CLAUDE_CODE_MESSAGING_TOKEN>"}`. It is optional on macOS and Linux [1][4].
- A connection that sends no complete line within 30 s is closed [1]. Framing is therefore newline-delimited JSON (inferred from "line"; high).

**Message line: not documented.** Open docs issue #103048 confirms the gap [12].
- Users report that this line works: `{"type":"user","message":{"role":"user","content":"…"}}` (2.1.287–2.1.326) [12][13][17]. Medium confidence.
- The socket sends **no ack** [12].
- A `from` field is ignored [13].
- The text arrives wrapped in a "Another Claude session sent a message" envelope plus a safety paragraph (open bug) [13].
- A message "can't approve anything" (high) [1]. A peer message to a stream-json session blocked on `can_use_tool` is only queued (medium) [15].
- **Sender classification:** with no `crossSessionInbound` set, messages from the session's own child processes are delivered. On macOS this needs the poster to still be running or to present the token. Otherwise the message "asserts no permission class" [1].

**Disabling `ListAgents`.** Add permission deny rules with the bare names `"ListAgents"` and `"SendMessage"`, e.g. in managed settings `permissions.deny` (high) [1][8].
- No dedicated setting or env var exists (medium, inferred from absence) [1][4].
- Denying `SendMessage` also removes messaging to subagents and teammates [1].
- `--bare` and `--restricted` sessions do not bind a socket [1][10].

**`crossSessionInbound`.**
- Values are `accept`, `hold` and `refuse`. Unset means a per-message decision based on the permission classes of the two sessions [1][2][3].
- **Precedence:** managed settings, then `--settings`, then user settings. Project and local values are honoured only when stricter (refuse > hold > accept), so a project-level `accept` never takes effect (high; verified [3]).
- **Unattended `-p` workers:** the docs recommend passing `accept` via `--settings` [1].
- **Held messages:** a default-held message in a `-p` session is dropped after `dialogExpiry`, which defaults to 5 min. An explicit `hold` never expires.
- **Caps:** 100 held messages, 50 queued messages, and about 1 MiB per message [1][2][4].

**Idle `-p` stream-json.** `-p` sessions bind the socket "like an interactive one" (high) [1].
- The docs say generically: "When the receiving session is idle, Claude Code starts a new turn with the message" [1].
- headless.md notes that a stream-json message "can follow a result and start another turn" [6].
- Users report the same for stream-json hosts [12].
- Medium confidence for stream-json `-p` specifically: not stated explicitly.

## Q2 — Hooks

**Timeouts** [7].
- The default is 600 s for `command`, `http` and `mcp_tool` hooks.
- UserPromptSubmit and the model-switch events default to 30 s, and MessageDisplay to 10 s.
- SessionEnd defaults to 1.5 s, raised to the largest per-hook `timeout` up to 60 s.
- A hook that times out is cancelled and its output discarded.
- **No maximum `timeout` is documented.**

**Input fields** (high: docs [7] and `sdk.d.ts` [19] agree).

| Event | Fields |
|---|---|
| Common to all events | `session_id`, `transcript_path`, `cwd`, `permission_mode`, `agent_id?`, `agent_type?`, `prompt_id?` |
| PermissionRequest | `tool_name`, `tool_input`, `permission_suggestions?`, `mcp_server?`. **No `tool_use_id`** (verified [7]) |
| PostToolUse | `tool_name`, `tool_input`, `tool_response`, `tool_use_id`, `duration_ms?` |
| PostToolUseFailure | adds `error`, `is_interrupt?` |
| PermissionDenied | `tool_name`, `tool_input`, `tool_use_id`, `reason` |
| SessionEnd | `reason` |
| Notification | `message`, `title?`, `notification_type` |
| Stop | `stop_hook_active`, `last_assistant_message?`, `background_tasks?`, `session_crons?` |
| SubagentStop | the Stop fields plus `agent_id`, `agent_type`, `agent_transcript_path` |

- **PermissionRequest output:** `hookSpecificOutput.decision`, either `{behavior:"allow", updatedInput?, updatedPermissions?}` or `{behavior:"deny", message?, interrupt?}`.
- **PermissionDenied** fires only for auto-mode classifier denials.
- **SessionEnd `reason` values:** `clear`, `resume`, `logout`, `prompt_input_exit`, `other`.
- **`notification_type`:** 14 documented values, including `permission_prompt`, `idle_prompt`, `agent_needs_input` and `agent_completed`. `permission_prompt` fires only after about 6 s of waiting.

**HTTP hook failures** [7].
- A non-2xx response, a refused connection and a non-JSON 2xx body are all a "non-blocking error", and execution continues (fail-open).
- `onFailure: "block"` (v2.1.295+) makes failures deny instead (verified).
- That a failed PermissionRequest hook falls through to the host prompt is inferred; the docs state it only for PreToolUse (medium).
- **How a failure shows:**
  - In the transcript it appears as "`<hook name>` hook error", in red with the reason since 2.1.326 [7][10].
  - In stream-json it appears only with `--include-hook-events`, as `system/hook_response` with `outcome: success|error|cancelled` [6].
  - A `command` hook that exits 0 with no output is silent.

**Resolution signal.** No dedicated "permission resolved" event is documented [7].
- The stdio `can_use_tool` request carries `tool_use_id`, and `control_cancel_request {request_id}` withdraws a pending request [19].
- That the CLI sends `control_cancel_request` to the host when a hook decides first rests on user reports only (CLI 2.1.289) [15][18]. Medium confidence.
- Since 2.1.268, the `initialize` response lists pending `can_use_tool` requests [10].

**Auth headers.** `headers` interpolate `$VAR` and `${VAR}` only for names listed in `allowedEnvVars`; unlisted names become empty strings (verified [7]).
- So `"Authorization": "Bearer $HUB_TOKEN"` works.
- Managed settings can restrict hook URLs (`allowedHttpHookUrls`) and env vars (`httpHookAllowedEnvVars`).
- No HTTPS or localhost requirement is documented [7].

## Q3 — Background sessions

**Lifecycle** (high) [5][11].
- **Terminal close:** sessions keep running under the supervisor.
- **Sleep:** processes resume on wake. A turn that was mid-response may need a restart, which happens when the session is opened.
- **Shutdown or reboot:** running sessions stop.
  - A session that made progress within the last 48 h shows as failed; reply or attach to resume it.
  - Older sessions show as stopped.
- **Idle reaping:** an idle, unattached session's process stops after about 1 h and resumes on reply. `Ctrl+T` pins a session.
- **Supervisor death:** sessions stop unless a new supervisor connects within about 1 min.
- **No autostart at login.** Local `claude daemon --help` says: "Service install is disabled in this version — the daemon runs on demand and exits once no client is connected and no background session is running" [11].

**No-TTY follow-up and interrupt: not documented.**
- `claude --resume <id> --bg "prompt"` starts a copy if the session is already running [5][11].
- The undocumented socket line reaches background sessions, but only as a peer message (medium) [1][16].
- Interrupting is documented only as `Ctrl+C` while attached. `/stop`, `Ctrl+X` and `claude stop|kill` end the session [5].

**Permissions.**
- Prompts are answered only by attaching: "replying doesn't answer it" [5].
- Hooks fire in `--bg` sessions [5]. Open bug #88698 reports that the PermissionRequest decision is discarded and the session stays `blocked` (medium) [14].

**`claude agents --json`** [5][11].
- Always present: `cwd`, `kind` (interactive|background), `startedAt`.
- Background sessions add `id` and `state` (working|blocked|done|failed|stopped).
- A live process adds `pid` and `status` (busy|waiting|idle).
- A waiting session adds `waitingFor` (permission prompt|input needed|sandbox request|worker request|dialog open).
- `sessionId` and `name` appear when set.
- `--all` adds completed background sessions.
- `~/.claude/jobs/` is "not a stable interface".

**Other commands and settings.**
- **`claude respawn <id>|--all`:** restarts a session, running or stopped, onto the current binary and resumes its saved conversation. With no transcript, it re-runs the original prompt [5][11].
- **`worktree.bgIsolation`:** defaults to `"worktree"`. `Edit` and `Write` are blocked until the session enters a worktree under `<project-root>/.claude/worktrees/`, so **yes, it writes into the client project**. `"none"` edits in place [2][5].

## Q4 — Official session and transcript reading

**TypeScript** `@anthropic-ai/claude-agent-sdk` 0.3.333 (2026-11-30; bundles CLI 2.1.333; node >=18.14) exports standalone functions [19][21][22]:
- `listSessions(options?)`, returning `SDKSessionInfo[]`.
  - Options: `dir`, `limit`, `offset`, `includeWorktrees`, `includeProgrammatic`, and `sessionStore` (@alpha).
  - Fields: `sessionId`, `summary`, `lastModified`, `fileSize?`, `customTitle?`, `firstPrompt?`, `gitBranch?`, `cwd?`, `tag?`, `createdAt?`, `archived?`.
- `getSessionInfo(id, {dir?})`.
- `getSessionMessages(id, {dir?, limit?, offset?, includeSystemMessages?})`, returning `SessionMessage[]` with `type`, `uuid`, `session_id`, `parent_tool_use_id`, `parent_agent_id`, and `message: unknown`.
- `listSubagents` and `getSubagentMessages`.

**Python** `claude-agent-sdk` 0.2.189 (2026-11-25) has synchronous equivalents: `list_sessions`, `get_session_info`, `get_session_messages`, `list_subagents`, `get_subagent_messages` [20][23].

**Stability.** The functions carry no alpha or `unstable_` marker; only `sessionStore` is @alpha [19]. The sessions guide endorses them for "transcript viewers" [21].
- Whether the TS functions spawn the CLI is not stated. Medium confidence that they do not: the Python version reads the files directly [20].
- No shape guarantee exists for `message` [19].
- No live-tail or subscribe API was found.

**Stance on direct JSONL parsing.** The docs say the "entry format is internal to Claude Code and changes between versions, so scripts that parse these files directly can break on any release" (verified) [24].
- The documented alternatives are `/export`, `-p --output-format json|stream-json`, the hook `transcript_path` field, and the SDK [24].
- Retention is `cleanupPeriodDays`, default 30 [24].

## Q5 — UI and private access stack

**(a) Desktop client.**
- Current versions are Electron 45.5.0 [31] and Tauri 2.13.0 (2026-11-28; 3.0.0-alpha.6 exists) [32].
- Tauri claims a minimal app "can be less than 600KB" and uses the system webview. This is a vendor claim with no method given (medium) [33].
- **No Electron/Tauri memory or bundle benchmarks with numbers were retrieved.**
- **PWA install:** Chromium installs manifest PWAs "on all supported desktop operating systems", and Safari 17+ (Sonoma) has Add to Dock with or without a manifest [34]. Firefox does not install PWAs [34].
- **PWA requirements:** a manifest with name, 192px and 512px icons, start_url and display, served over HTTPS. A `*.ts.net` origin meets the HTTPS requirement (inferred).
- A PWA is therefore sufficient for install. Desktop PWA notification behaviour was **not checked**.

**(b) iOS Web Push.**
- **Requirements:** iOS/iPadOS 16.4+, the app added to the Home Screen with manifest display `standalone` or `fullscreen`, and permission requested on a user gesture. Delivery goes through APNs, and no Apple developer account is needed [35].
- **Declarative Web Push (Safari 18.4 / iOS 18.4):** the push carries `"web_push": 8030` and shows the notification without needing a service worker. It is backward compatible, and silent pushes are still not allowed [36].
- **iOS/Safari 26:** no Web Push change was found (medium) [50]. In 26.0, any site added to the Home Screen opens as a web app by default [50].
- **`*.ts.net` origin:** one open third-party PR reports a push arriving on an iPad from a Tailscale Serve origin, but a later comment in that PR contradicts it [40]. Another project lists Serve but never tested iOS [41]. **No first-party evidence either way** (low).
- **What the push service sees:** RFC 8291 hides payload content and protects its integrity from the push service [38]. The push service still sees:
  - the endpoint
  - timing and size (size can be hidden only with padding)
  - the TTL, Urgency and Topic headers, which are not encrypted
  - the VAPID public key and JWT claims (`aud`, `exp`, `sub`) [37][38][39]

**(c) Tailscale, WireGuard and Headscale.**
- **macOS variants:**
  - Only the open-source `tailscaled` variant runs before login. App Store says "no; sandboxed" and Standalone says "no" (verified) [42].
  - Tailscale recommends `tailscaled` only for "experienced macOS system administrators" [42].
  - The CLI is available in all three variants [42].
- **Serve:**
  - It shares only "within your tailnet" and adds identity headers [43].
  - It needs HTTPS turned on for the tailnet. Proxying a port needs no root [43].
  - `serve --bg` "runs persistently in the background until you disable it" and resumes after reboot (high). A restart of tailscaled alone is not stated [49].
- **Certificates:**
  - Issued by Let's Encrypt via DNS-01. Private keys stay local [44].
  - **Machine and tailnet names appear in public CT logs.** Tailscale warns against sensitive machine names [44].
  - Files fetched with `tailscale cert` must be renewed by hand every 90 days [44].
- **What Tailscale sees:**
  - The coordination server stores public keys, endpoint info and the ACL policy, and is not in the data path (medium-high; the source is a 2020 conceptual post) [45].
  - DERP relays "blindly forward already-encrypted traffic" [46].
  - What metadata DERP relays log is **not documented**.
- **Self-hosted WireGuard:** "the server does not even respond at all to an unauthorized client; it is silent and invisible" [47]. Whether an internet-reachable UDP port counts as a "public port" is a policy call, not a documented fact.
- **Headscale:**
  - v0.29.8 (2026-11-26) supports a single tailnet [48].
  - The official iOS, macOS and Windows apps accept a custom login server [48].
  - **Supported:** Serve, MagicDNS and ACLs.
  - **Not supported:** Funnel.
  - HTTPS certificates need your own domain plus an ACME DNS-01 provider; no free `*.ts.net` names [48].

## Q6 — Core runtime

- **Node LTS lines:** on 2026-12-01, v26, v24 and v22 are LTS, and v25 and v20 are EOL [27]. The Release WG schedule marks 26 as Active LTS until 2029-04-30 end of life, and 24 and 22 as Maintenance [26]. The split between Active and Maintenance is single-source (medium).
- **`node:sqlite`:** "Stability: 1.2 - Release candidate" in the v26.14.0 docs (verified). It needs no flag since v22.13/23.4, and its API is synchronous. `DatabaseSync` is a deprecated alias of `Database` (DEP0210) [25].
- **Server libraries** (npm, all modified 2026-11) [28]:

  | Package | Version | Note |
  |---|---|---|
  | fastify | 5.12.8 | |
  | @fastify/websocket | 11.3.8 | built on `ws` |
  | hono | 4.13.23 | `streamSSE` in `hono/streaming` |
  | @hono/node-server | 2.1.11 | |
  | @hono/node-ws | 1.3.2 | |
  | ws | 8.23.1 | |

- **LaunchAgent** [29][30]:
  - The plist goes in `~/Library/LaunchAgents`, owned by the user with no group or world write.
  - `KeepAlive` implies `RunAtLoad`, and restarts are throttled (`ThrottleInterval`, default 10 s). The man page says `RunAtLoad` "should be avoided" for login and boot.
  - `launchctl bootstrap|bootout|enable gui/<uid>` replaces the legacy `load` and `unload`.
  - `SMAppService` (macOS 13+) registers agents only from inside an app bundle and needs user approval.

## Cross-dimension insights

- **Prompt correlation:** PermissionRequest has no `tool_use_id` (Q2). The stdio `can_use_tool` request and PostToolUse both have one. A hub that only sees hooks must key pending prompts on (session, tool_name, hash of tool_input) and close them on PostToolUse, PostToolUseFailure, PermissionDenied or Stop.
- **`--bg` is a poor fit for hub-launched sessions.** There is no non-TTY prompt, interrupt or approval path (Q3), the hook bug is open, and the supervisor does not autostart. `-p` stream-json children owned by the hub cover prompt, interrupt and approval through documented control messages. Inbox delivery to them can be enabled by passing `accept` via `--settings` (Q1).
- **Socket steering is out of reach:** the socket's message line is undocumented and sends no ack (Q1), so the hub cannot reliably steer plugin-spawned sessions it does not own. Treat socket posting as a best-effort, opt-in, experimental feature.
- **Hide content from the push service:** RFC 8291 hides the payload, but the push service still sees metadata (Q5b). Sending content-free pings and fetching details over the tailnet keeps session content off Apple's push service, which fits the no-relay rule. This is an inferred design rule.
- **Before-login availability:** only `tailscaled` runs before login, and a per-user LaunchAgent starts at login (Q5c, Q6). The core is reachable only after the user logs in unless `tailscaled` is used. For a personal Mac this is likely acceptable (inference).

## Recommendations

1. **Architecture spine:** the hub launches its own sessions as `claude -p --input-format stream-json --output-format stream-json` children with cwd at the project root, not as `--bg`. It uses `--settings` to inject http hooks and `crossSessionInbound: accept`. Confidence is high for the facts it rests on; the claim that the "idle turn" works is medium [1][5][6][7].
2. **Plugin-spawned sessions:** observe them via user-level http hooks with bearer auth [7] and read them with SDK `getSessionMessages` [19][21]. Answer prompts through the PermissionRequest race [7], noting that the cancel-to-host behaviour is medium confidence [15]. Do not use `onFailure: "block"`: when the hub is down, prompts should fall through to the IDE (inferred).
3. **Session listing:** use `claude agents --json` (documented fields) plus `listSessions`. Never parse `~/.claude/jobs/` or JSONL directly [5][24].
4. **Client:** one PWA served by the core over Tailscale Serve, with no Electron or Tauri for the MVP. Use content-free Web Push [34][35][38]. The iOS `*.ts.net` push needs a device spike first (low).
5. **Private access:**
   - Use Tailscale Standalone or App Store with `serve --bg` for the MVP [42][49], and give the Mac a non-sensitive name because of CT logs [44].
   - Use Headscale only if your own domain and ACME DNS-01 are acceptable [48].
   - Self-hosted WireGuard is viable but needs a written policy ruling on UDP exposure [47].
6. **Runtime:** Node 26 LTS, `node:sqlite` (RC, accepted risk), Fastify 5 + @fastify/websocket or Hono + @hono/node-ws, and a LaunchAgent with KeepAlive via `launchctl bootstrap gui/<uid>` [25][26][28][29].

## Open questions

- **Socket line format and ack (#103048):** run a local spike with a throwaway `-p` stream-json session in a scratch dir. Test the line format, whether an idle session starts a turn, a post from a non-child process with and without the token, and `--settings` `accept`.
- **Hook racing the host:** is a long-polling PermissionRequest http hook aborted when the IDE answers first? Is a late `allow` ignored? Does a refused connection fall through to the IDE prompt? This needs a spike.
- **Live-tail API:** whether a live-tail API exists for a running session, and whether the TS `getSessionMessages` spawns the CLI.
- **Hook timeout:** the maximum `timeout` value is undocumented.
- **iOS push from `*.ts.net`:** needs an iPhone device spike.
- **Footprint and desktop notifications:** Electron/Tauri footprint numbers, and notification behaviour of desktop PWAs. Not retrieved.
- **DERP metadata:** what DERP relays log, and a current statement of coordination-server retention. Not documented.
- **Tailscale restarts:** whether `serve --bg` persists across a restart of tailscaled alone (not a reboot).

## Source appendix

Code.claude.com pages have no "last updated" date; they were read live on the access date. Confidence is the strongest use of each source.

| [n] | Supports | Publisher | Pub date | Accessed | Confidence |
|---|---|---|---|---|---|
| [1] | Inbox socket, auth line, deny rules, inbound controls, idle turn | [Anthropic — cross-session-messaging](https://code.claude.com/docs/en/cross-session-messaging.md) | undated (live) | 2026-12-01 | high |
| [2] | `crossSessionInbound`, `dialogExpiry`, `worktree.bgIsolation` | [Anthropic — settings reference](https://code.claude.com/docs/en/settings-reference.md) | undated (live) | 2026-12-01 | high |
| [3] | `crossSessionInbound` ladder and precedence (verification) | [Anthropic — settings](https://code.claude.com/docs/en/settings.md) | undated (live) | 2026-12-01 | high |
| [4] | `CLAUDE_CODE_MESSAGING_SOCKET`/`_TOKEN`, dialog timeout env | [Anthropic — env vars](https://code.claude.com/docs/en/env-vars.md) | undated (live) | 2026-12-01 | high |
| [5] | Background session lifecycle, `agents --json`, respawn, permissions | [Anthropic — agent view](https://code.claude.com/docs/en/agent-view.md) | undated (live) | 2026-12-01 | high |
| [6] | stream-json turns, `--include-hook-events`, hook_response | [Anthropic — headless](https://code.claude.com/docs/en/headless.md) | undated (live) | 2026-12-01 | high |
| [7] | Hook timeouts, input fields, http failure, headers/allowedEnvVars, host race | [Anthropic — hooks](https://code.claude.com/docs/en/hooks.md) | undated (live) | 2026-12-01 | high |
| [8] | Tool names (ListAgents, SendMessage) | [Anthropic — tools reference](https://code.claude.com/docs/en/tools-reference.md) | undated (live) | 2026-12-01 | medium |
| [9] | Socket fallback directory | [Anthropic — errors](https://code.claude.com/docs/en/errors.md) | undated (live) | 2026-12-01 | high |
| [10] | `--restricted` no socket; hook error rendering 2.1.326; initialize lists pending requests 2.1.268 | [Anthropic — CHANGELOG](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md) | head 2.1.333 | 2026-12-01 | high |
| [11] | `--bg`, `agents`, `respawn`, `daemon` help text (service install disabled) | [Anthropic — local `claude --help` 2.1.333](https://code.claude.com/docs/en/cli-reference) | 2.1.333 | 2026-12-01 | high |
| [12] | Socket message line undocumented; user-reported shape; no ack; idle turn reports | [GitHub issue #103048](https://github.com/anthropics/claude-code/issues/103048) | 2026-10-17 (upd. 2026-11-29) | 2026-12-01 | medium |
| [13] | Peer envelope wrapping; `from` ignored | [GitHub issue #93720](https://github.com/anthropics/claude-code/issues/93720) | 2026-09-11 | 2026-12-01 | medium |
| [14] | PermissionRequest hook decision discarded in `--bg` | [GitHub issue #88698](https://github.com/anthropics/claude-code/issues/88698) | 2026-08-21 (upd. 2026-10-10) | 2026-12-01 | medium |
| [15] | Hook-vs-host race; control_cancel_request; peer message queued not approving | [GitHub issue #99964](https://github.com/anthropics/claude-code/issues/99964) | 2026-10-06 | 2026-12-01 | medium |
| [16] | Background sessions bind inbox sockets (2.1.228 fix) | [GitHub issue #85886](https://github.com/anthropics/claude-code/issues/85886) | 2026-08-11 | 2026-12-01 | medium |
| [17] | Third-party tool using the user-reported socket line | [cc-peer 0.5.1 README (PyPI)](https://pypi.org/pypi/cc-peer/json) | undated | 2026-12-01 | low |
| [18] | Corroboration of control_cancel_request on hook decision (title only) | [t3code issue #24690](https://github.com/pingdotgg/t3code/issues/24690) | undated | 2026-12-01 | low |
| [19] | SDK session functions, hook input types, can_use_tool/control_cancel_request types | [npm @anthropic-ai/claude-agent-sdk 0.3.333 (`sdk.d.ts`)](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) | 2026-11-30 | 2026-12-01 | high |
| [20] | Python session functions, direct file scan | [PyPI claude-agent-sdk 0.2.189](https://pypi.org/project/claude-agent-sdk/) | 2026-11-25 | 2026-12-01 | high |
| [21] | Sessions guide endorses listSessions/getSessionMessages | [Anthropic — Agent SDK sessions](https://code.claude.com/docs/en/agent-sdk/sessions) | undated (live) | 2026-12-01 | high |
| [22] | TS function reference | [Anthropic — Agent SDK TypeScript](https://code.claude.com/docs/en/agent-sdk/typescript) | undated (live) | 2026-12-01 | high |
| [23] | Python function reference | [Anthropic — Agent SDK Python](https://code.claude.com/docs/en/agent-sdk/python) | undated (live) | 2026-12-01 | high |
| [24] | JSONL format internal; alternatives; cleanupPeriodDays | [Anthropic — sessions](https://code.claude.com/docs/en/sessions) | undated (live) | 2026-12-01 | high |
| [25] | `node:sqlite` stability 1.2 RC; DEP0210 | [Node.js — sqlite API](https://nodejs.org/api/sqlite.html) | v26.14.0 docs | 2026-12-01 | high |
| [26] | Active vs Maintenance LTS dates | [Node.js Release WG — schedule.json](https://raw.githubusercontent.com/nodejs/Release/main/schedule.json) | undated | 2026-12-01 | medium |
| [27] | LTS/EOL status per major | [Node.js — previous releases](https://nodejs.org/en/about/previous-releases) | 2026-11-30 | 2026-12-01 | high |
| [28] | fastify/hono/ws package versions | [npm registry](https://www.npmjs.com/package/fastify) | 2026-11 | 2026-12-01 | high |
| [29] | LaunchAgent keys, launchctl domains | [Apple — local man launchd.plist / launchctl](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html) | undated (macOS 27.2) | 2026-12-01 | high |
| [30] | SMAppService requires app bundle and approval | [Apple — SMAppService](https://developer.apple.com/documentation/servicemanagement/smappservice) | undated | 2026-12-01 | high |
| [31] | Electron version | [npm electron](https://www.npmjs.com/package/electron) | 2026-11-30 | 2026-12-01 | high |
| [32] | Tauri version and 3.0 alpha | [npm @tauri-apps/cli + GitHub releases](https://github.com/tauri-apps/tauri/releases) | 2026-11-28 | 2026-12-01 | high |
| [33] | Tauri "less than 600KB" claim | [Tauri — start](https://v2.tauri.app/start/) | 2026-11-05 | 2026-12-01 | medium |
| [34] | PWA installability on desktop | [MDN — Making PWAs installable](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable) | 2026-10-06 | 2026-12-01 | high |
| [35] | iOS Home-Screen Web Push requirements | [WebKit — Web Push for web apps on iOS and iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) | 2023-02-16 | 2026-12-01 | high |
| [36] | Declarative Web Push | [WebKit — Meet Declarative Web Push](https://webkit.org/blog/16535/meet-declarative-web-push/) | 2025-03-27 | 2026-12-01 | high |
| [37] | Push protocol, TTL/Urgency/Topic headers | [IETF RFC 8030](https://www.rfc-editor.org/rfc/rfc8030.html) | 2016-12 | 2026-12-01 | high |
| [38] | Payload encryption vs push service | [IETF RFC 8291](https://www.rfc-editor.org/rfc/rfc8291.html) | 2017-11 | 2026-12-01 | high |
| [39] | VAPID key and JWT claims | [IETF RFC 8292](https://www.rfc-editor.org/rfc/rfc8292.html) | 2017-11 | 2026-12-01 | high |
| [40] | Anecdote: iPad push via Tailscale Serve (contradicted in-thread) | [hermes-webui PR #8101](https://github.com/nesquena/hermes-webui/pull/8101) | 2026-10-08 (upd. 2026-11-18) | 2026-12-01 | low |
| [41] | Anecdote: Serve as HTTPS option, iOS untested | [cadre PR #9](https://github.com/BlaineHeffron/cadre/pull/9) | 2026-09-28 | 2026-12-01 | low |
| [42] | macOS variants; run-before-login | [Tailscale — macOS variants](https://tailscale.com/kb/1065/macos-variants) | validated 2026-01-05 | 2026-12-01 | high |
| [43] | Serve tailnet-only, identity headers, HTTPS requirement | [Tailscale — Serve](https://tailscale.com/kb/1312/serve) | validated 2026-01-20 | 2026-12-01 | high |
| [44] | `tailscale cert`, CT logs, manual renewal | [Tailscale — Enabling HTTPS](https://tailscale.com/kb/1153/enabling-https) | validated 2025-12-10 | 2026-12-01 | high |
| [45] | Coordination server role | [Tailscale — How Tailscale works](https://tailscale.com/blog/how-tailscale-works) | 2020-03-20 | 2026-12-01 | medium |
| [46] | DERP forwards encrypted traffic | [Tailscale — DERP servers](https://tailscale.com/kb/1232/derp-servers) | validated 2026-01-21 | 2026-12-01 | high |
| [47] | WireGuard silent to unauthenticated packets | [WireGuard — protocol](https://www.wireguard.com/protocol/) | undated | 2026-12-01 | high |
| [48] | Headscale version, clients, features, certs | [Headscale (GitHub + docs)](https://github.com/juanfont/headscale) | v0.29.8, 2026-11-26 | 2026-12-01 | high |
| [49] | `serve --bg` persistence across reboot | [Tailscale — tailscale serve](https://tailscale.com/kb/1242/tailscale-serve) | validated 2026-01-26 | 2026-12-01 | high |
| [50] | Safari/iOS 26.0: no Web Push change; Home Screen opens as web app | [WebKit — Safari 26.0 features](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) | 2025-09-15 | 2026-12-01 | medium |

## Staleness map

Computed with `recon_kit.py staleness` using these windows: versions, API, config, schema, wire-format and lifecycle 1 month; behaviour and stance 3 months; security standards 24 months. Claims whose source is month-dated land on a re-check date of today, which means re-check monthly.

| Claim | Class | Source date | Re-check by |
|---|---|---|---|
| Socket message line format (undocumented) [12] | wire-format | 2026-11 | 2026-12-01 (monthly; watch #103048) |
| Agent SDK session functions [19] | api | 2026-11 | 2026-12-01 (each SDK release) |
| Node LTS lines, `node:sqlite` RC [25][27] | version | 2026-11 | 2026-12-01 (monthly) |
| fastify/hono/ws/Electron/Tauri versions [28][31][32] | version | 2026-11 | 2026-12-01 (monthly) |
| Headscale v0.29.8 features [48] | version | 2026-11 | 2026-12-01 (monthly) |
| `crossSessionInbound`, PermissionRequest schema, daemon service install [3][7][11] | config/schema/lifecycle | 2026-12 | 2027-01-01 (or on each CLI update) |
| control_cancel_request on hook decision; `--bg` hook bug [14][15] | behavior | 2026-10 | 2027-01-01 |
| iOS Web Push from `*.ts.net` [40] | behavior | 2026-11 | 2027-02-01 |
| http hook fail-open; JSONL stance [7][24] | behavior/stance | 2026-12 | 2027-03-01 |
| Tailscale macOS variants [42] | behavior | 2026-01 (KB validation date) | already past its window: re-validate before adoption |
| RFC 8291 push-service visibility [38] | security | 2017-11 | standards-track RFC: stable, the computed window is not meaningful |

Earliest re-check: **2026-12-01**, meaning today. The Claude Code facts are pinned to CLI 2.1.333 and SDK 0.3.333, so re-run this set after any CLI upgrade.
