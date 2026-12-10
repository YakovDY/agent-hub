# FB-24 probe: command and skill list for the composer (2026-12-09)

Setup: Claude Code 2.1.339, `@anthropic-ai/claude-agent-sdk@0.3.333` (root `node_modules`), real `claude` only in `sandbox/fb24-spike` (a project skill `probe-skill`, a project command `probe-cmd`, and `late-skill` added mid-run), `ANTHROPIC_MODEL=haiku`, through `../e02-probe/clean-env.sh`. One one-word turn per run; model cost negligible. Nothing was sent to PhpStorm and no hub code read any project file: the lists below are what the `claude` process reported.

Scripts (run from this directory): `probe.mjs` (hosted-session shapes, `commands_changed` timing, mid-session add, `reloadSkills`), `no-turn.mjs` (a fresh `query()` with no prompt; run after `probe.mjs`, which creates the sandbox).

## Q1. Hosted sessions (Agent SDK)

Three carriers, same content in different shapes.

| Carrier | When | Shape |
|---|---|---|
| `query.initializationResult().commands` / `query.supportedCommands()` | Before any turn (about 170 ms after spawn, no model call); `supportedCommands()` tracks the latest push | `SlashCommand[]`; keys `name, description, argumentHint, descriptionEnding?, builtin?, aliases?` |
| `system/init` message | First message of the first turn | `slash_commands: string[]` (names only), `skills: string[]` (names only), `terminal_slash_commands: string[]` (4 names: terminal-bound, hide on phone) |
| `system/commands_changed` (stream only) | Mid-session; keys `commands, session_id, subtype, type, uuid, written_at` | `commands: SlashCommand[]`, the full replacement list (the SDK doc says to REPLACE the cache) |

- `SlashCommand` carries name, description and argument hint on every item (`argumentHint` is `""` when none). `builtin: true` marks Claude Code's own (56 of 134 here; includes bundled skills such as a "dynamic workflow" one). Source is **not a field**, but the optional `descriptionEnding` is the label and is already appended to `description`: `" (user)"`, `" (project)"`, `" (claude.ai sync)"`, `" (dynamic workflow)"`; absent for real builtins. Plugin and MCP entries are recognisable by name (`plugin:...`, a `(MCP)` suffix). `reloadSkills()` returns `{skills}` whose items lack `descriptionEnding`; do not use it as the source.
- Redacted samples (verbatim keys; descriptions are the sandbox's own or generic built-ins):
  - `{"name":"probe-skill","description":"Probe skill one (sandbox) (project)","argumentHint":"<thing>","descriptionEnding":" (project)"}`
  - `{"name":"design","description":"Grant or revoke Claude agent access to your Design projects","argumentHint":"consent | revoke","builtin":true}`
  - a user-level skill: `{"name":"<user-skill>","description":"<redacted> (user)","argumentHint":"","descriptionEnding":" (user)"}`
- **The list includes the user's own `~/.claude` skills and every project skill visible from the cwd** (134 commands in the sandbox, 78 non-builtin). Names and descriptions of private skills: sensitive.
- **`commands_changed` timing:** (a) once during the first turn, about 0.5 s after `init`, when an MCP command appeared (+1 item); (b) about 1 s after a skill file was created in the project mid-session, **without** `/reload` or `reloadSkills()` (file watcher): `added: late-skill`, and `supportedCommands()` already returned it. It is not sent at plain start (the start list is `initializationResult`/`init`). No removal was provoked.
- **No turn is needed:** `no-turn.mjs`: a `query()` whose input never yields; `initializationResult()` returned 135 commands in 210 ms, no model call, then `close()`.

## Q2. PhpStorm (Swttch) sessions

Nothing exposes a command list. Swttch's control route (`/internal/session-control`) reports `capabilities` of `interrupt, send_message, answer_tool, activity, set_model, set_permission_mode, rename, start_session, await_turn_end, release` (`spikes/fb7-probe/README.md`, doctor `swttch.capabilities`; the hub pins `SWTTCH_PINNED_ACTIONS` in `packages/contract/src/host/v1.ts`): no commands, skills or completion action, and `packages/core/src/providers/claude/swttch/` has no command code. The plugin's own autocomplete is internal to it. The plugin binary was not inspected (out of scope). Answer: not available.

## Q3. Hooks and fallbacks

- **No hook carries commands.** In the 2.1.339 hook fixture (`packages/core/fixtures/claude-2.1.339/hooks.json`) and `spikes/hook-probe/README.md`, `SessionStart` has `source` only and `UserPromptSubmit` the prompt text; no event has a command or skill field.
- **Best source per session kind**
  - Hub-hosted: the host's own `query()`: `supportedCommands()` right after `ready`, then replace on each `commands_changed` (the host already sees every SDK message). Exact for that session, includes mid-session skills.
  - PhpStorm, terminal and any other session: a **short-lived listing process**: the same SDK `query()` with no prompt at the session's recorded `cwd` (project root), read `initializationResult().commands`, close (`no-turn.mjs`: 210 ms, no tokens). It is a fresh `claude` process loading the project's own settings and skills, so the hub reads no project file itself (FB-24 constraint) and never touches the live session. It is not that session's process, so skills it discovered later (subdirectory skills) or a different `--plugin-dir` may be missing; label it a project list.
  - Cheaper secondary fallback: the last list seen from a hosted session with the same `cwd`; stale only for dynamic skills.
- **Caveat for the listing process:** it loads user and project settings, so their `SessionStart` hooks fire in it (`hook_started` was seen even in the sandbox). The hub's hook ingress must recognise and ignore these (the process is launched by the hub with a marker env var such as `AGENT_HUB_LISTING=1` and its session id is registered as a listing session), so no phantom session appears in the roster.

## Recommendation for the story

- **Contract:** `GET /v1/sessions/:id/commands` returns `{ source: "host" | "listing" | "cache", fetchedAt, commands: [{ name, description, argumentHint?, kind: "builtin" | "user" | "project" | "plugin" | "mcp" | "other", terminalOnly? }] }`. `description` has the trailing `descriptionEnding` stripped; `kind` is derived from `builtin`, `descriptionEnding` and the name; `terminalOnly` comes from `terminal_slash_commands`. A change event on the existing stream (`session.commands.changed`, carrying only the session id and `fetchedAt`) makes clients refetch; the list itself is not pushed over the event stream.
- **Caching:** core memory only, keyed by session id for hosted sessions (replaced on `commands_changed`) and by `cwd` for listing results (TTL about 10 min, refreshed lazily when a composer first sees `/`; at most one listing process per cwd at a time, 5 s timeout). Clients fetch when the composer first sees `/` and keep the result per session.
- **Privacy:** the list holds private user and project skill names and descriptions, so treat it like conversation content (AD-18 title rule): **never persisted to the store, never logged, never in the census, doctor or fixtures** (log only counts and `source`). Serve it only on the authenticated API like other session content. Test fixtures use synthetic lists.
- **Client:** filter by prefix first, then substring, on `name`; hide `terminalOnly` entries on `/m/`.
