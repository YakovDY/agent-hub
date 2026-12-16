---
title: 'FB-49 P5 — Claude read side on provider API v2'
type: refactor
ticket: ''
created: '2026-12-16'
status: built
baseline_revision: '73ba01b40e1b9a88eb448fb365ded52df53b4f79'
route: full
route_source: pinned
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-49-p4-claude-package.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-49-p9-reference-plugin.md'
  - '{project-root}/packages/contract/src/provider/v2.ts'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** After P4 the core still reads Claude through the temporary `ClaudeWiring` seam: `commands`, `models`, `conversationReader` and `transcriptReader` are handed to the API and to `ConversationService` / `ConversationHub`, which hold Claude transcript logic (SDK offsets, `transcript_path` fs watching, hook notify). The `ProviderGateway` (P2) is built but wired to nothing.

**Approach:** The Claude plugin serves `conversation.page` (also `agentId`, `before`, `after`), `conversation.outline`, `commands.list`, `models.list`, `history.list` as v2 ops and emits `conversation.changed` and `artifact.shared`; the core builds one `ProviderGateway`, reaches the read side only through it (`commands`, `models`, conversation page/outline/subagent page, live catch-up via `page{after}`), and keeps what is hub-generic (setting-record merge, hub-message origin and attachment state, subscriptions, debounce, error mapping). API v1 responses stay byte-compatible.

## Boundaries & Constraints

**Always:** API v1 JSON and error codes unchanged (`session_not_found`, `subagent_not_found`, `transcript_unavailable`, `bad_request`, `project_not_found`, `unsupported`). Contract additive only (`npm run contract:check`): at most an optional `reset` on `ConversationPage` and an optional idempotency `key` on the `artifact.shared` event. Content-bearing results never enter logs, store or event ring buffer (AD-18). A session of a provider without `capabilities.conversation` answers `transcript_unavailable` as today (FB-15 rule); without `commands` / `models` capability: 422 `unsupported` from the gateway, except the Claude-absent case keeps today's empty answers (`source: "none"`). Acyclic project references (plugin imports `@agent-hub/core/internal/*`, core never imports the package). Dedupe of artifact shares survives (a replayed hook adds no second artifact).

**Never:** Control ops, launch/steer ports, `ClaudeWiring.steer`, host/launcher/sender, `watchdog`, `census`, `health` (P6). Sessions via `session.upsert` and `hosts` into `provider_state` ("P4b"). Web changes (P7 done). `docs/pause-status.md`, `docs/backlog.md`. The history merge in the core (`ProjectHistory`, `/projects/:id/history`) keeps reading Claude's listing through `transcriptReader` (the `history.list` op exists in the plugin and is tested, but the core join needs the `customTitle`/`summary` split the v2 entry drops; deferred, see Design Notes).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Page, newest | `GET /sessions/:id/conversation` | identical body as before (items, `olderCursor`, `headItemId`, `live`, `truncated`; hub setting records merged) | unknown id 404; no transcript, not live 503 |
| Page, older | `before=<olderCursor>` | previous page; cursor opaque to the client | bad cursor 400 `bad_request` |
| Subagent page | `/subagents/:agentId/conversation` | page of the trace via `conversation.page{agentId}` | unknown agent 404 `subagent_not_found` |
| Outline | `/conversation/outline[?q]` | via `conversation.outline`, hub setting items included | q length 400 |
| Live subscribe | socket subscribe `after=X` | `subscription active`, then items after X from `page{after}`; `reset:true` when X unknown or catch-up > 500 items / 512 KiB | refused `session_not_found` / `transcript_unavailable` |
| Live update | plugin `conversation.changed` (or hook, fs.watch, safety poll inside the plugin) | debounced `page{after: head}`; frames as before | read failure: no frame, logged |
| Compaction / rewrite | `after` anchor gone | `page` answers `reset: true` with the full conversation; hub sends `reset: true` | — |
| Commands / models | project or session route | gateway `commands.list` / `models.list`; same body and caching (plugin caches per cwd) | no Claude: empty `source: "none"` as before; other provider without capability 422 `unsupported` |
| Artifact share | PostToolUse of `share_artifact` | plugin emits `artifact.shared`; core `ArtifactService` stores it (path confinement, mime, dedupe by key) | outside project: not stored, logged |
| Plugin crash mid-read | provider off | 503 `transcript_unavailable` for conversation, 502 `channel_failed` otherwise (gateway map AD-106) | — |

</intent-contract>

## Code Map

- `packages/core/src/providers/gateway.ts` -- `ProviderGateway`; wire it in `main.ts` next to `runtime`; add `target: {sessionId} | {provider}` use; a session unknown to the roster but found by history locate is called as `{provider: "claude"}` (Claude is the only history source).
- `packages/core/src/providers/runtime/runtime.ts` -- add public `note(provider, op, args)` (wraps `sendNote`, only `conversation.watch`), route `conversation.changed` and `artifact.shared` to `options.onEvent` (they already fall to `default`; confirm sessionId is core-prefixed, test it).
- `packages/core/src/providers/claude-seam.ts`, `api/steer-ports.ts` -- remove `commands`, `models`, `conversationReader` from `ClaudeWiring`/`absentClaudeWiring`; keep `transcriptReader` (history merge) and everything control-side.
- `packages/core/src/api/project-commands-route.ts`, `session-commands-route.ts`, `server.ts` (`ApiContext.commands/models`) -- `SessionCommandsPort`/`ProjectModelsPort` get gateway-backed implementations (new `packages/core/src/providers/gateway-reads.ts`): `commands.list{projectRoot|sessionId}`, `models.list{projectRoot}`; Claude-not-connected maps to the existing empty answers.
- `packages/core/src/domain/conversation.ts` -- `ConversationService` becomes the hub-generic layer: `locate` (roster record, else `ProjectHistory.locate`), `page` / `outline` / `subagentPage` call the gateway, then merge `settingItems` (FB-72) and return the same shapes; error classes, `PageRequest`, cursor helpers that the plugin and tests still use stay exported. Setting merge on a plugin-paged result: items of the page window only (see Design Notes).
- `packages/provider-claude/src/conversation.ts` (new, `git mv` of the transcript-reading half of `domain/conversation.ts`: `pageItems` with itemId cursors, `outlineItems`, `isOutlineItem`, `isPlainId`, locate-by-roster/history, `readAll`, subagent trace) -- `ClaudeConversation` class + tests moved (`conversation.test.ts`).
- `packages/provider-claude/src/read-ops.ts` (new) -- op handlers `conversation.page` (supports `agentId`, `before`, `after`; `after` returns items strictly after that itemId oldest first, `headItemId` set, `reset: true` with the full conversation when the anchor is unknown), `conversation.outline`, `commands.list`, `models.list`, `history.list` (title = customTitle ?? summary, `lastActivityAt` = lastModified); errors as `ProviderError("session_not_found" | "transcript_unavailable" | "bad_request" | "subagent_not_found")` (add to the core error map: `transcript_unavailable` -> 503, `subagent_not_found` -> 404; keep the AD-106 table otherwise).
- `packages/provider-claude/src/conversation-watch.ts` (new, moved out of `domain/conversation-hub.ts`: `watchTranscriptFile`, `validTranscriptPath`, `defaultTranscriptRoot`, path memory) -- note `conversation.watch{on}` arms/disarms; the hook path (`wiring.ts:275`, `:415` `conversationHub()?.notify(...)`) now calls the plugin's watcher, which emits `conversation.changed` on a hook, an fs.watch event and a safety poll while watched.
- `packages/provider-claude/src/plugin.ts`, `wiring.ts` -- register ops and the `conversation.watch` note; `artifacts.onHook(signal)` replaced by `ctx.emit("artifact.shared", {sessionId, path, title, note, key: toolUseId})`; the plugin keeps the per-cwd commands/models caches it already has (`wiring.ts:640ff`).
- `packages/core/src/domain/conversation-hub.ts` -- generic: per-session cursor = last itemId; read = `service.page(after)` loop; `notify(sessionId)` becomes `changed(sessionId, {agentId, reset})`; subscribe/last-leave send `conversation.watch` through an injected `watchNote(sessionId, on)`; debounce, slow-read switch, safety poll in the core stay as they are (the plugin poll is a second safety net), frames, reset and size bounds unchanged. No `fs`, no Claude paths left.
- `packages/core/src/domain/artifacts.ts` -- `onShared({sessionId, path, title, note, key})` (idempotent on `key`; the hook path `onHook` delegates to it until removed); `main.ts` `onEvent` handler routes `artifact.shared` and `conversation.changed`.
- `packages/contract/src/provider/v2.ts`, `v1/steer.ts` -- `ConversationPage.reset?: boolean`, `artifact.shared.key?: string`; `npm run contract:check`.
- `e2e/src/providers.e2e.test.ts` -- implement the `it.todo` steps tagged P5: conversation page / outline / live (`conversation.changed`), artifact shared and confined, commands and models routes, upload attachment (enrichment in the conversation: where the reference plugin supports it; otherwise keep the todo with the reason). `examples/provider-reference/plugin.ts` -- extend only if a step needs it (e.g. `after`/`reset` in its `conversation.page`).
- Tests: runtime (note, event routing), gateway-reads, `ConversationService` (gateway fake), hub (page{after} catch-up, reset, 500-item bound, watch notes, last-leave), plugin read-ops (moved tests), artifacts `onShared` idempotency, `select-map` if a path rule needs it.

## Tasks & Acceptance

**Execution:** (commit after each milestone)
- [ ] M1 -- runtime `note()` + event routing; gateway constructed in `main.ts` and in `ApiContext`; plugin `commands.list` / `models.list`; gateway-backed ports; seam shrinks (`commands`, `models`).
- [ ] M2 -- plugin `conversation.page` / `outline` / `history.list` (moved Claude logic); core `ConversationService` on the gateway; contract `reset?`; error map additions; seam drops `conversationReader`.
- [ ] M3 -- live: `conversation.watch` note, plugin watcher + `conversation.changed`, generic hub on `page{after}`; `artifact.shared` event and `ArtifactService.onShared`.
- [ ] M4 -- e2e P5 steps; docs (`docs/providers.md` read-side notes, `docs/decisions.md` entry, plan result); full verification.

**Acceptance Criteria:**
- Given the existing core, conversation, outline, subagent, history, commands, models, artifact and upload tests, when run after the move, then they pass with only import/arrange changes (no expectation changes except page-boundary placement of hub setting records, documented).
- Given a plugin-only core (reference plugin), when a client calls the conversation, outline, commands and models routes and subscribes live, then it gets the plugin's data and a `conversation.changed` yields a conversation frame; an artifact the plugin shares appears under `GET /sessions/:id/artifacts` and a path outside the project is refused.
- Given `rg "conversationReader|claude\.commands|claude\.models" packages/core/src` then nothing outside tests/seam types remains; the core holds no `transcript_path`/fs.watch code.
- `npm run build`, `typecheck`, `npx biome check .`, `contract:check`, `npm test`, `npm run e2e`, full vitest e2e pass.

## Design Notes

- **Setting records vs plugin paging.** The plugin pages the transcript only. The core merges the FB-72 records whose time falls in the page window `[first.at, upper)` where `upper` is the `at` of the first item of the newer page (the core wraps `olderCursor` with that time) and unbounded for the newest page; the older page keeps records up to its newer neighbour. A record between two pages therefore ends on the older page's tail instead of the newer page's head; the concatenated order is identical. `outline` merges over the full list as before.
- **Efficiency.** The plugin keeps per watched session `{lastItemId, count, lastUuid, lastBlocks}` and reads from the offset when `after` equals `lastItemId` (as the old hub did); otherwise one full read (and `reset: true` if the anchor is gone).
- **Why `history.list` is not consumed.** `HistoryEntry` of the contract drops `customTitle`/`summary`, which `ProjectHistory` joins; consuming it moves with the history merge story (suggested P4b/P6).
- Keep repeating nothing: the two copies of the `Claude locate` logic collapse into the plugin's; the core keeps only the roster/provider locate.

## Verification

- `npm run build && npm run typecheck && npx biome check . && npm run contract:check && npm test`
- Under the shared e2e lock: `npm run e2e` and `AGENT_HUB_E2E=1 npx vitest run e2e/src`.

## Result (2026-12-16)

M1-M4 built. The core reads conversation, outline, subagent traces, commands, models and the live stream only through the `ProviderGateway`; the Claude plugin serves them and emits `conversation.changed` and `artifact.shared` (key = tool-use id). `ClaudeWiring` lost `commands`, `models`, `conversationReader`; `ClaudeCoreDeps` lost `artifacts`, `conversationHub`. `history.list` exists but is not consumed (see `docs/decisions.md`, 2026-12-16 FB-49 P5). Project-level commands and models still route to the Claude provider only. The e2e upload step stays `it.todo` (P6). Verification: build, typecheck, biome, contract:check, `npm test`, providers e2e; the full gate and full vitest e2e belong to the merge.

## Review Triage Log

### 2026-12-16 -- one Opus pass
- 8 findings: high 0, medium 3, low 5. Patched (bd67300): gap rule for `page{after}` (last item must equal `headItemId`, else reset; reference plugin fixed), reset answers carry no items, subscribe refused for a provider without the conversation capability, `conversation.watch` re-sent when a provider returns to `on`, artifact key scoped per session for non-Claude rows, v1 JSON key order and old `{b}` cursor kept, new error codes listed in `ProviderErrorCodes`, hub honours `reset`.
- Not patched: page byte-budget trim (8 MiB result cap vs 500 large items; low risk, noted), a record without a time repeated at one page boundary (low), `domain/conversation.ts` importing `api/errors.ts` (low), `ClaudeConversation.forget` unused (bounded at 64).

## Auto Run Result

Status: built

- Done: M1-M4 and the review patches (commits 12aa404, 5b1320a, d6d7191, d613cfa, 61c4dd3, bd67300). See Result above.
- Not done: upload-attachment e2e (todo, P6: the reference plugin has no `uploads`), core history merge via `history.list` (needs P4b/P6), project-level routes to non-Claude providers, page byte-budget trim.
- Verification: build, typecheck, `npx biome check .`, `contract:check` (additive), `npm test` 3273 passed; providers e2e 20 passed, 14 todo. Full gate `npm run e2e`: 54 passed, 0 failed; full vitest e2e: 33 files, 124 passed, 14 todo.
