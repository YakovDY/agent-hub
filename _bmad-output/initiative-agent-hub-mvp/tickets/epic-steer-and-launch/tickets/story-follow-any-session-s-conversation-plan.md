---
title: 'Follow any session''s conversation (E02 story 1)'
type: feature
ticket: '1'
created: '2026-12-01'
status: built
baseline_revision: '450cb37396af063628a7f07162c8c387f304fc5c'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/tickets/story-follow-any-session-s-conversation.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md'
  - '{project-root}/spikes/e02-probe/README.md'
warnings: [oversized]
deferred:
  - summary: >-
      History lists git-worktree sessions whose cwd lies outside the registered root, and their "Open" link always answers session_not_found.
    evidence: |-
      E01 history reads listSessions({dir, includeWorktrees: true}) and join() keeps entries whose cwd is outside the root (relativeOf maps them to the listing dir); ProjectHistory.locate skips such entries so conversation reads never leave the root (C5). Either the listing drops them or the reading rule admits worktrees of the registered repo: an architect call on story 1.9's listing.
    location: >-
      packages/core/src/domain/history.ts (join, locate); packages/web/src/pages/HistoryPage.tsx
    severity: low
---

<intent-contract>

## Intent

**Problem:** The hub shows who is running but not what a session says; the user cannot read any roster or history session's conversation (or a subagent's trace) in the hub, live.

**Approach:** Add the conversation half of `adapters/transcript` (SDK `getSessionMessages`/`listSubagents`/`getSubagentMessages` → `ConversationItem`), two paged read routes, a per-session in-memory `conversation-hub` that streams new items in unsequenced `op:"conversation"` frames to subscribed sockets (triggered by hooks, a `transcript_path` watch and a 5 s safety poll), and a web conversation panel with one safe Markdown renderer. The story file's 12 requirements are the acceptance criteria and all must pass.

## Boundaries & Constraints

**Always:**
- Only `adapters/transcript` touches session data, only through the SDK session functions, always with `dir` (a registered root's session cwd); never JSONL parsing in core code (C2). Every read is scoped to one session id (C5).
- Conversation content (text, tool input/result, thinking) lives only in core memory while subscribed and in HTTP/`op:"conversation"` responses; never in `hub.db`, logs, sequenced events or the ring buffer (C9, AD-18, AD-38). Logs carry ids, counts, durations, codes only. `transcript_path` stays in conversation-hub memory (not store, log, event, census, record-mode output).
- API v1 changes are additive (`contract:check` green); every new route and frame needs a paired-device token.
- Agent content renders as text: Markdown without raw HTML, URL schemes `http`/`https`/`mailto` only, links open only on click with `target="_blank" rel="noopener noreferrer"`, Markdown images never fetched (AD-48).
- Fixtures and harness sessions come only from agent-hub's own `sandbox/`; tests bind ephemeral ports or offsets from `AGENT_HUB_TEST_PORT_OFFSETS=2100-2199`, temp homes only.

**Never:**
- No composer, buttons, commands, `steer`, `holder: host`, host frames (stories 2.2–2.5); no artifacts or `/file` route (2.6); no `hub_messages`/`origin: hub` matching (2.7); no subagent streaming or watchdog (E04).
- No change to E01 history listing results or the roster snapshot (story 1.9 behaviour); this story only adds reads.
- No `claude` process spawned for reading; no SDK call without `dir`; never read other projects' transcripts.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Roster session page | `GET …/conversation` | newest `limit` (default 200, max 500) items, `olderCursor`, `headItemId`, `live` from roster | — |
| History-only session | asleep, known only via project history | same page, `live: false` | — |
| Outside roots / unknown | not in roster nor any registered project's history | — | 404 `session_not_found`, no SDK read |
| Transcript gone | SDK throws, or returns `[]` for a not-live session | — | 503 `transcript_unavailable` |
| Bad `before`/`limit` | cursor itemId not in transcript, or malformed | — | 400 `bad_request` |
| Unknown subagent | `agentId` not in `listSubagents` | — | 404 `subagent_not_found` |
| Subscribe | `{op:"subscribe", sessionId, after}` | ack `subscription active`, then items after `after` (none if head), then live items once each | unknown session → `refused session_not_found` |
| Rewrite | `after` unknown, or anchor uuid at `knownCount-1` changed | frame with `reset: true` | client reloads page |
| 5th subscription | 4 active on socket | `{op:"subscription", status:"refused", reason:"too_many_subscriptions"}` | — |
| Unknown shape | unknown message type or block type | `unrecognized {raw:{type, subtype}}` | never an error |

</intent-contract>

## Code Map

- `packages/contract/src/v1/{events,errors,index}.ts`, `schema/v1.json` -- `ClientFrame` is a discriminated union (append branches at the end: `contract:check` compares `anyOf` by index); `ErrorCodes`; `v1Schemas` map; schema regenerated by `npm run contract:check`.
- `packages/core/src/adapters/transcript/{index,history}.ts` -- E01 history part; copy its lazy SDK import pattern (`lazySdkListSessions`). SDK types: `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` (`getSessionMessages` returns `[]` when not found; `SessionMessage` also carries `timestamp` at runtime per spike).
- `packages/core/src/domain/history.ts` -- `ProjectHistory` (30 s cached merge per project); add a lookup by `sessionId` for history-only sessions without changing `read()`.
- `packages/core/src/api/{server,history-route,events-socket,errors}.ts` -- `ApiContext`, route pattern (`requireToken`, `ApiError`), socket `serveSocket`/`sendFrame` (1 MiB `maxBufferedBytes` closes 4429; incoming 64 KiB cap).
- `packages/core/src/adapters/hook-ingress/meta.ts` -- `HOOK_META_LIMITS` whitelist and `redactPayload` (record mode).
- `packages/hook-shim/events.json`, `packages/hook-shim/test/events.test.ts` -- `requiredFields` and the test's `BASE`/`WHITELIST` copies.
- `packages/core/src/main.ts` -- wiring: `onHook` → `applyAndCommit`; `roster.entry(id)?.record` (`cwd`, `projectId`, `live`); shutdown.
- `packages/core/src/config.ts` -- add `conversationReadDebounceMs` (300) and `conversationSafetyPollMs` (5000).
- `packages/core/test/support/{api,transcript,ws,sandbox}.ts` -- `createTestApi` (fake reader, `listen: true` on port 0, fake clock), WS helper; extend with a fake conversation reader.
- `e2e/src/{harness,record-fixtures,history.e2e.test}.ts`, `e2e/src/support/{dev-core,hub-client,hook-settings,paths}.ts` -- harness `send`, recorder `--only` steps and `$SANDBOX` substitution, dev core (honours `AGENT_HUB_TEST_PORT_OFFSETS`).
- `packages/web/src/{App.tsx,router.ts,app-state.ts,api/events.ts,api/client.ts,pages/HomePage.tsx,pages/HistoryPage.tsx,components/SessionRow.tsx,styles.css,testing/fake-socket.ts}` -- path router, shell, the one `EventSocket` (parses `ControlFrame` then `EventEnvelope`), sidebar, history items; web tests use `renderToStaticMarkup` (node env, no DOM).

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/steer.ts` (+ `events.ts`, `errors.ts`, `index.ts`, `schema/v1.json`) -- `ConversationItem`, `ConversationPage`, `SubscribeFrame`, `UnsubscribeFrame` (appended to `ClientFrame`), `ConversationFrame`, `SubscriptionFrame`, limits constants (64 KiB text, 2 KiB preview/summary, page limit 1–500 default 200), error codes `transcript_unavailable`, `subagent_not_found` -- per contract.yaml.
- [x] `packages/core/src/adapters/transcript/conversation.ts` (+ `index.ts`) -- pure `mapMessages(messages, {agentId?})` per the arch-epic item table and Design Notes, plus an SDK-backed `ConversationReader {read(sessionId, dir, {offset?}), listSubagents, readSubagent}` with lazy import and `includeSystemMessages: true` -- the only content reader.
- [x] `packages/core/src/domain/conversation.ts` -- locate a session (roster record if its project is registered, else `ProjectHistory` lookup → dir), page by itemId cursor, subagent page -- shared by routes and the hub.
- [x] `packages/core/src/domain/conversation-hub.ts` -- per-session cursor `{knownCount, lastUuid, lastBlocks, readAt}`, subscribers, triggers (hook notify, `fs.watch` on a validated `transcript_path`, safety poll), 300 ms debounce, no overlapping reads per session, ≤4 sessions read concurrently, reset on rewrite, cursor and watcher dropped 60 s after the last subscriber, OQ-E02-3 fallback -- AD-38.
- [x] `packages/core/src/api/conversation-routes.ts` (+ `server.ts`, `events-socket.ts`) -- the two GET routes; socket `subscribe`/`unsubscribe` handling (≤4 per socket, released on close) sending frames straight to the socket, never through the bus.
- [x] `packages/core/src/adapters/hook-ingress/meta.ts`, `packages/hook-shim/events.json` (+ its test) -- whitelist `transcript_path` and `agent_transcript_path` (4096); `transcript_path` added to every event's `requiredFields`; `redactPayload` keeps both redacted.
- [x] `packages/core/src/main.ts`, `config.ts` -- build reader/service/hub, notify the hub on admitted hooks with the session id and `transcript_path`, stop it on shutdown; new config keys.
- [x] `e2e/src/record-fixtures.ts` (`--only conversation`), `packages/core/fixtures/claude-2.1.333/conversation/` -- record one sandbox harness session (thinking enabled, e.g. `MAX_THINKING_TOKENS`; user and assistant text, one allowed Bash call and result, one Agent subagent) as raw SDK `SessionMessage[]` (with system rows) plus the subagent's messages, paths replaced by `$SANDBOX`/`$HOME`.
- [x] `packages/core/src/adapters/transcript/conversation.test.ts`, `domain/conversation-hub.test.ts`, `packages/core/test/api/conversation.test.ts` -- fixture mapping (every kind; `unrecognized` and limits from mutated/enlarged copies of recorded messages), itemId stability, paging, all route errors, subscribe/catch-up/reset/refusal, read bounds over 10 simulated minutes, cursor drop at 60 s, marker absent from db/logs/events/ring buffer.
- [x] `e2e/src/conversation.e2e.test.ts` (gated `AGENT_HUB_E2E=1`) -- dev core + harness in `sandbox/e2e/conversation`: criteria 4, 5, 8 and the no-spawn part of 9 against a real session.
- [x] `e2e/src/measure-conversation-read.ts` -- times a full SDK read of the largest agent-hub session (from `listSessions` of agent-hub's own dirs; prints counts and ms only); record the result in Implementation Notes.
- [x] `packages/web/package.json` -- `react-markdown` 10.1.0 exact.
- [x] `packages/web/src/components/Markdown.tsx`, `api/conversation.ts`, `api/events.ts`, `state/conversation.ts`, `pages/ConversationPage.tsx`, `App.tsx`, `components/SessionRow.tsx`, `pages/HistoryPage.tsx`, `styles.css` (+ tests) -- renderer, fetchers, socket `send` and conversation-frame listeners, a store (page → subscribe after head → append deduped by itemId → reset reloads → load earlier → resubscribe with last itemId on every `ready`), `/sessions/:sessionId` panel beside the sidebar and `/sessions/:id/subagents/:agentId` read-only view, row and history "Open" links.
- [x] `docs/decisions.md` -- record this story's build-time decisions.

**Acceptance Criteria:**
- Given the story file's requirements 1–12, when the Verification commands run, then each requirement is proven by the test layer its requirement 12 names, and the measured read time is in Implementation Notes.
- Given a roster session open at `/sessions/:id`, when the harness session writes a new message, then the panel appends it without reload and the sidebar stays visible beside it.

## Implementation Notes

- **Measured read (criterion 9, OQ-E02-3):** `node --conditions=development e2e/src/measure-conversation-read.ts` on 2026-12-01: 7 agent-hub sessions; the largest transcript is 5,620,775 bytes / 560 messages; full `getSessionMessages` read 37.3, 25, 24.6, 20.9, 22.4 ms (median 24.6 ms); offset read (`count - 1`) 21.4 ms. Far under 200 ms, so live updates stay on the 300 ms debounce; the 1000 ms fallback remains as a per-session guard (unit-tested).
- **Live latency (criterion 4, e2e):** 5 live items per turn, lag from transcript `timestamp` to socket receipt max 447 ms, median 352 ms (two runs: 418/322 and 447/352).
- **Fixture:** `packages/core/fixtures/claude-2.1.333/conversation/session.json`, 8 messages (user text, thinking, assistant text, Bash call and result, Agent call and result naming the agentId, assistant text) and 1 subagent trace (2 messages). The session wrote no `system` rows, so `system_notice` and `unrecognized` are proven from mutated copies. The recorded thinking block's text is empty (the API returns a signature only).
- **Test layers (criterion 12):** mapping fixtures `packages/core/src/adapters/transcript/conversation.test.ts` (1, 3, every kind); `packages/core/test/api/conversation.test.ts` via `inject` (2, 6, 7) plus listened-socket checks of 5 and 8; `packages/core/src/domain/conversation-hub.test.ts` (4, 5, 8 cursor drop, 9 bounds over 10 simulated minutes, OQ-E02-3); `e2e/src/conversation.e2e.test.ts` against a harness session (4, 5, 8, no-spawn part of 9); web `Markdown.test.tsx`, `ConversationPage.test.tsx`, `state/conversation.test.ts`, `api/events.test.ts` (10, 11).
- **Build-time decisions** are in `docs/decisions.md` ("Follow a conversation: build-time calls (E02 story 1)").
- The conversation panel and its Markdown renderer load as a separate chunk (`React.lazy`), keeping the main bundle under Vite's 500 kB warning.

## Plan Change Log

## Review Triage Log

### 2026-12-01 — Review pass
- verdicts: 5 findings — high 0, medium 1, low 4, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` The conversation hub reused a session's first `locate` and never re-checked its project, so after `projects.remove` the socket path kept reading and streaming a session outside every registered root (C5), and a resubscribe within the 60 s drop window skipped the root check — fixed: `subscribe` always locates, and every read first checks that the project is still registered, else it ends the subscriptions (`subscription ended`) and drops the cursor; hub test added.
  - `[low]` `[defer]` History lists git-worktree sessions whose `cwd` lies outside the root (E01 `includeWorktrees` listing), and their new "Open" link always answers `session_not_found` — the listing is story 1.9 behaviour that this story must not change, and making those sessions readable would read outside the registered root; deferred to the architect (listing vs. reading rule).
  - `[low]` `[patch]` A live-streamed subagent link stayed "running … trace not available yet" and the main panel had no Reload control, so the user had to reload the browser to open the trace — fixed: the main panel has Reload too, and a link's displayed status follows a later `tool_result` with the same `toolUseId`; static-render test added.
  - `[low]` `[reject]` The 512 KiB catch-up bound is per subscription while the 1 MiB send buffer is per socket, so four large simultaneous catch-ups could close a socket with 4429 — the bundled client holds one subscription at a time, the close is AD-31's slow-consumer rule with a normal reconnect, and a per-socket budget adds new accounting for a rare case.
  - `[low]` `[patch]` `watchTranscriptFile` did not close on `rename` as its comment says, and `arm` never re-armed a watcher whose file was replaced while subscribed (fallback: hooks and the 5 s poll) — fixed: a `rename` event triggers a read and closes the handle, `arm` re-arms a closed handle; test with a fake watchFile.

## Design Notes

- **Mapping.** One item per content block, `itemId = <uuid>:<blockIndex>` (string `content` = block 0). User text with `parent_tool_use_id` or in a subagent trace → `origin: "agent"`, else `"elsewhere"` (`hub` arrives with story 2.7). User text starting `[Request interrupted by user` → `system_notice {subtype:"interrupted"}`. `system` rows → `system_notice {subtype: row.subtype ?? "system"}` with `text` when the row has string content. `thinking`/`redacted_thinking` → `{redacted, chars}`; thinking text never leaves the adapter. `tool_use` `Agent`/`Task` → `subagent_link`: status from the matching `tool_result` in the same read (`running` none, `failed` isError, else `done`), `agentId` from `agentId: <id>` in the result text, else by matching `listSubagents` traces' `parent_tool_use_id` (only when unresolved links exist), else null. `filePaths` from input keys `file_path`, `path`, `notebook_path`. `at` = message `timestamp` normalised to contract `Time`, else null.
- **Cuts.** Cut by UTF-8 bytes at a character boundary; any cut sets item `cut: true` and page `truncated: true`.
- **Cursor.** `olderCursor = base64url(JSON {b: itemId})` of the page's first item; `headItemId` only on the newest page.
- **Catch-up size.** Frames carry ≤256 KiB of serialized items each; a catch-up above 512 KiB or 500 items sends `reset: true` instead (the 1 MiB socket buffer cap would otherwise close the socket).
- **Fallback (OQ-E02-3).** A session whose last read took >200 ms switches to a 1000 ms debounce; live reads always use `offset: knownCount-1` and full re-read only on reset.
- **Locate.** A transcript's absence is ambiguous: `[]` for a live session is an empty page; for a not-live one, 503.
- A subagent link streamed before its trace exists may carry `agentId: null`; reloading the page resolves it (no re-sent items).

## Verification

**Commands:**
- `npm run build && npm run typecheck && AGENT_HUB_TEST_PORT_OFFSETS=2100-2199 npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean after the committed regen.
- `npx biome check .` -- expected: clean.
- `node --conditions=development e2e/src/record-fixtures.ts --only conversation` -- expected: fixture under `packages/core/fixtures/claude-2.1.333/conversation/` with no `/Users/`, `/private/`, `/var/folders` strings.
- `AGENT_HUB_E2E=1 AGENT_HUB_TEST_PORT_OFFSETS=2100-2199 npx vitest run e2e/src/conversation.e2e.test.ts` -- expected: pass (items ≤5 s after their transcript `timestamp`, exact catch-up, marker absent).
- `node --conditions=development e2e/src/measure-conversation-read.ts` -- expected: prints message count and read ms.

**Manual checks (if no CLI):**
- Built web client against a dev core on a temp home (offset in 2100–2199): open a sandbox session from the sidebar and from history; thinking/tool items collapsed, "load earlier" works, subagent link opens the trace, a `<script>`/`javascript:` sample renders inert.

## Auto Run Result

Status: built

**Summary.** E02 story 1 (R1): the hub reads any roster or history session's conversation, and its subagents' traces, through the Agent SDK session functions (`getSessionMessages`/`listSubagents`/`getSubagentMessages`, always with `dir`, no CLI spawn, no JSONL parsing) and maps them to the contract's `ConversationItem` model (one item per content block, `<uuid>:<block>` ids, thinking as a marker only, 64 KiB / 2 KiB cuts, `unrecognized` for unknown shapes). `GET /api/v1/sessions/{id}/conversation` and `…/subagents/{agentId}/conversation` page newest-first by itemId cursor (404 `session_not_found` / `subagent_not_found`, 503 `transcript_unavailable`). A per-session in-memory conversation hub streams new items in unsequenced `op:"conversation"` frames to subscribed sockets (≤4 per socket), triggered by hooks, a validated `transcript_path` watch and a 5 s safety poll (300 ms debounce, ≤4 concurrent reads, reset on rewrite, cursor dropped 60 s after the last subscriber, subscriptions ended when the project is unregistered). The web client gets one safe Markdown renderer (react-markdown 10.1.0, raw HTML as text, http/https/mailto only, no image fetch) and a conversation panel at `/sessions/:id` beside the sidebar plus a read-only subagent view.

**Files changed.**
- `packages/contract/src/v1/{steer,events,errors,index}.ts`, `schema/v1.json`: conversation schemas, subscribe frames, two error codes (additive).
- `packages/core/src/adapters/transcript/{conversation,index}.ts`: SDK conversation reader and mapping.
- `packages/core/src/domain/{conversation,conversation-hub,history}.ts`: locate/page service, live hub, `ProjectHistory.locate`.
- `packages/core/src/api/{conversation-routes,events-socket,server}.ts`, `main.ts`, `config.ts`: routes, socket subscriptions, wiring, two config keys.
- `packages/core/src/adapters/hook-ingress/meta.ts`, `packages/hook-shim/events.json`: `transcript_path`/`agent_transcript_path` whitelist (redacted in record mode).
- `packages/core/fixtures/claude-2.1.333/conversation/session.json`: recorded sandbox session (`$SANDBOX`/`$HOME` paths only).
- `packages/web/src/`: `components/Markdown.tsx`, `pages/ConversationPage.tsx`, `state/conversation.ts`, `api/conversation.ts`, `api/events.ts`, `App.tsx`, `router.ts`, `SessionRow.tsx`, `HomePage.tsx`, `HistoryPage.tsx`, `styles.css`; `packages/web/package.json`.
- `e2e/src/{conversation.e2e.test,measure-conversation-read,record-fixtures,fixture-filter,harness}.ts`, `e2e/src/support/hub-client.ts`: gated e2e, measurement, recorder step.
- Tests for adapter, hub, API, socket, Markdown, panel, store, events; `docs/decisions.md` entry.

**Review findings.** One quick pass, 5 findings: 3 patched (medium: hub kept streaming a session after its project was unregistered; low: no Reload in the session panel and stale subagent-link status; low: transcript watcher not re-armed after a rename); 1 deferred (low: history lists worktree sessions outside the root whose "Open" answers 404 — E01 listing, architect call); 1 rejected (low: the 512 KiB catch-up bound is per subscription while the 1 MiB send buffer is per socket — the bundled client holds one subscription and the close follows AD-31 with reconnect; a per-socket budget adds accounting for a rare case).

**Follow-up review recommendation.** false — first pass patched 1 medium and 2 low (no high, fewer than two medium).

**Verification.** After the patches: `npm run build`, `npm run typecheck`, `AGENT_HUB_TEST_PORT_OFFSETS=2100-2199 npm test` (601 passed, 7 skipped), `npm run contract:check` (schema unchanged), `npx biome check .` — all clean. `AGENT_HUB_E2E=1 AGENT_HUB_TEST_PORT_OFFSETS=2100-2199 npx vitest run e2e/src/conversation.e2e.test.ts` passed against real `claude` (live lag max 413 ms, median 324 ms). `measure-conversation-read.ts`: largest agent-hub transcript (5.85 MB, 598 messages) reads in a median 25 ms full, 22 ms from the offset. The fixture recorder ran once during implementation (not re-run, to avoid churn). The manual browser click-through was not done; web behaviour is covered by static-render and store tests.

**Residual risks.** One full-suite run before the patches had a single failure that did not reproduce in 7 later runs (unidentified, possibly timing). Streamed subagent links can carry `agentId: null` until Reload. The real `fs.watch` test relies on a 50 ms settle pause.
