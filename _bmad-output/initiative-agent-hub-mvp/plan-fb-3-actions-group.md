---
title: 'Conversation view: consecutive actions fold into "Actions"; injected messages hidden'
type: feature
ticket: ''
created: '2026-12-05'
status: built
baseline_revision: '7dc9ce7'
route: oneshot
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/docs/backlog.md'
  - '{project-root}/packages/web/src/pages/ConversationPage.tsx'
  - '{project-root}/packages/web/src/components/ConversationScroll.tsx'
  - '{project-root}/packages/core/src/domain/conversation.ts'
warnings: []
deferred: []
notes: 'Interrupted notices and subagent links split a run into two groups; the group li carries data-group-id, not data-item-id.'
---

<intent-contract>

## Intent

**Problem:** (FB-3) Every `Tool · Bash`, `Tool · Read`, `Result` and `Thinking` item shows on its own line, burying the text between the user and the agent. Texts Claude Code injects into the user's turn — `<agent-message from="…">` replies from other agents, `<task-notification>`, `<system-reminder>` and the like — show as if the user had typed them.

**Approach:** A pure grouping step in the web client folds each run of consecutive action items into one collapsed `<details>` titled "Actions (N)"; each inner item keeps its own `<details>`. The injected-text rule moves from core `domain/conversation.ts` into the contract package so core (outline, search) and web (display) share one source; the web view drops machine-injected notes and folds user-side command echoes into the actions group. No core mapping, schema or API change.

## Boundaries & Constraints

**Always:**
- One rule for "injected text": export from `@agent-hub/contract` (e.g. `packages/contract/src/v1/conversation-text.ts` re-exported from the v1 index) `INJECTED_TAGS`, `COMPACTION_SUMMARY_PREFIX` and `injectedTag(text: string): string | null` (the tag name when the trimmed text starts with `<tag` followed by whitespace, `>` or `/`; else null). Core `isOutlineItem` uses it; behaviour of outline and search unchanged (existing tests stay green).
- Classification of a `user_text` item (web, pure function, e.g. `classifyItem` in a new `packages/web/src/state/conversation-groups.ts`):
  - hidden (not rendered at all): tags `agent-message`, `task-notification`, `system-reminder`, `user-prompt-submit-hook`, `local-command-caveat`;
  - action (folded into the group, rendered collapsed as `<details><summary>Command · {tag}</summary><pre>{text}</pre></details>`): the other injected tags (`command-*`, `local-command-stdout/stderr`, `bash-*`), and a text starting with the compaction summary (`<summary>Compaction summary</summary>`, text in a `<pre>`);
  - otherwise a message (main flow).
- Action kinds: `tool_call`, `tool_result`, `thinking`, `unrecognized`, `system_notice` except `notice.subtype === "interrupted"`, plus the folded user texts above. Main flow: other `user_text`, `assistant_text`, `subagent_link`, interrupted notices.
- `groupItems(items)` returns `Array<{ type: "item"; item } | { type: "actions"; items }>` in order; hidden items are dropped and do not break a run (actions on both sides of a hidden item join one group). A run of one action is still a group.
- Rendering in `ConversationItems`: a group is one `<li data-kind="actions" data-item-id={first item's id}>` holding `<details className="item item-actions"><summary>Actions ({n})</summary><ol>` with one `<li data-item-id data-kind>` per inner item rendered by `ConversationItemView`. Key the group by its first item's `itemId`, so a group that grows while streaming stays mounted and keeps its open state.
- `results` (subagent link status) is still built from all items, hidden or grouped.
- Desktop and phone share `ConversationView`, so both get it; the subagent trace page too.
- `ConversationScroll.scrollToItem`: when the target sits inside a closed `<details>`, open it (`target.closest("details")`, set `open`) before measuring.
- Styling: a small CSS rule for `.item-actions` in the existing stylesheet, matching `.item-collapsed`; nested list without bullets or extra indent beyond a small left padding.
- Biome clean; English code and comments.

**Never:**
- No change to the core mapper, the contract schemas (`npm run contract:check` must stay clean), the store or logs.
- No raw HTML rendering (AD-48); command echoes render as `<pre>` text.
- Do not touch pinned requests: a tool call waiting for the user stays visible through them.

## Acceptance

- Render tests (SSR, the style of the existing `ConversationPage` tests): a user text, then thinking, tool call, tool result, tool call, then assistant text renders user, one "Actions (4)" group, assistant; inner items still render their own `<details>` summaries (`Tool · Bash`, `Result`).
- A `<agent-message from="a39…">…` user text and a `<task-notification>` user text are not in the output; a hidden item between two actions leaves one group.
- A `<command-name>/clear</command-name>` user text renders inside the group as `Command · command-name`; a compaction-summary text renders inside the group.
- An interrupted notice and a subagent link stay in the main flow.
- Unit tests for `groupItems` / classification; core outline tests unchanged and green.
- `npm run build`, typecheck, `npx biome check`, `npm run contract:check`, `npm test` all pass.

</intent-contract>
