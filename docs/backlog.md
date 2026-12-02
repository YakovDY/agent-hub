# Backlog: user feedback to schedule

Feedback the user gave on the running hub. Each item is planned, not built: it is taken up only when the user says to continue and the trigger below is reached. When an item is built, move it to the story that delivered it and delete it here.

| # | Item | Where it belongs | Take up when |
|---|---|---|---|
| FB-1 | Ukrainian interface | All web client strings | Before E05 (meadow), or earlier as one sweep story once E03 is built |
| FB-2 | Attention list stays empty for PhpStorm prompts | E03 stories 3.2 and 3.3 (already planned) | E03 story 3.2 is approved and built |
| FB-3 | Group tool calls and results in the conversation | E02 conversation view (story 2.1 code), new small story | After E02 story 2.7, before E03 story 3.3 (questions in the conversation) |
| FB-4 | Full Markdown in the conversation (tables and the rest) | E02 renderer (AD-48) | Together with FB-3 |
| FB-5 | Readable session titles | E01 roster titles (AD-25 title precedence), E02 history | With FB-1 (one UI polish pass) |

## FB-1 — Ukrainian interface (2026-12-02)

The hub has one user, so its interface is in Ukrainian: every visible string in the web client (sidebar, conversation, attention, metrics, settings, launch, pairing pages, errors shown to the user, notification titles). Code, identifiers, logs, API error `code`s, docs and commits stay in English (AGENTS.md). Plan: move the strings into one Ukrainian message file in `packages/web` with a single lookup function, so no component holds literal UI text; date, time and number formatting use `uk-UA`. Agent content (conversation text, tool names, file paths) is shown as the agent wrote it, never translated.

## FB-2 — Attention list empty while an agent waits (2026-12-02)

Observed in E01 manual acceptance: a PhpStorm session waited for a permission, the sidebar showed it as waiting, and the Attention list stayed empty. This is expected at this stage. The Attention list built so far (E03 story 3.1) holds only prompts of agents the hub launched. PhpStorm and terminal prompts enter it through the held `PermissionRequest` hook and the poll-only waits of E03 story 3.2, which waits for the user's plan approval. Their questions come with story 3.3. No new work: check it again in E03's manual acceptance.

## FB-3 — Tool calls and results grouped as "Події" (2026-12-02)

The conversation shows every `Tool · Bash`, `Tool · Read` and `Result` item on its own line, which buries the agent's text. Wanted: consecutive tool calls and their results between two text messages fold into one collapsed group, "Події (N)", that opens to the full list; user and assistant text stays in the main flow. A tool call that waits for the user (permission or question) stays visible outside the group. Plan: a pure grouping step over `ConversationItem`s in the web client (no core or contract change), with render tests.

## FB-4 — Markdown like Claude's default (2026-12-02)

An agent's table came out as raw text. The E02 renderer (AD-48, `react-markdown` 10.1.0) has no GitHub-flavoured Markdown. Wanted: the formatting Claude shows by default — tables, strikethrough, task lists, autolinks, fenced code with syntax highlighting, headings and lists — while keeping AD-48's rules (raw HTML off, links not auto-followed, file paths only through `/file`). Plan: add `remark-gfm` and a code-highlighting plugin that needs no raw HTML, pinned in the lockfile, with render tests for a table and a code block.

## FB-5 — Readable session titles (2026-12-02)

Sessions in the hub should carry readable names wherever possible, not ids or the random names `claude agents --json` gives. Pull the best title Claude Code already has, in this order: a title the user set (plugin rename, `customTitle`), the `session_title` Claude Code generates (hooks, SDK), the SDK `summary`; only then fall back to "project · short id". Constraints: the hub runs no model of its own (spine, AI boundaries), so it never generates titles itself; a title that may echo prompt text stays out of the store and logs, as decided for history titles (AD-18). Check which of these sources fill for plugin, terminal and hub-launched sessions before building.
