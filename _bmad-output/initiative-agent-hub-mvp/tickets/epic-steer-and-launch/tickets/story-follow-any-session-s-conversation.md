---
id: 1
type: story
title: "Follow any session's conversation"
parent: epic-steer-and-launch
covers: [R1]
after: ['1.5', '1.9']
refined: true
hitl: false
risk: medium
---

# Follow any session's conversation

## Description

The user opens any roster or history session, or one of its subagents, and reads its whole conversation in the hub, with new messages appearing live while it is open.

It delivers the conversation part of the transcript adapter (the `ConversationItem` mapping and its fixtures), the conversation and subagent routes, the `subscribe`/`conversation` socket frames, watch-triggered reads, the `transcript_path` whitelist addition, the safe Markdown renderer and the conversation panel. It is the read-only base every later E02 story writes into: story 2 adds the composer and buttons to this panel.

## Requirements

1. **A page matches the transcript** (R1; AD-38)
   **Given** a finished harness session in sandbox proj-a with user and assistant text, a Bash tool call and result, a thinking block and one subagent
   **When** the client reads `GET /api/v1/sessions/{id}/conversation`
   **Then** the items follow the transcript order one per content block with the kinds of the arch-epic's conversation item table (`user_text`, `assistant_text`, `thinking` as a marker only, `tool_call`, `tool_result`, `subagent_link`, `system_notice`)
   **And** every item validates against the contract schema, and an unknown message shape yields an `unrecognized` item, never an error.

2. **Paging back** (R1; contract `ConversationPage`)
   **Given** a session with more items than `limit`
   **When** the client follows `olderCursor` until it is null
   **Then** the pages join into the full conversation with no gap or duplicate `itemId`, and `itemId`s are equal across two reads of the same transcript.

3. **Limits and cuts** (AD-38)
   **Given** a fixture with a 100 KiB assistant text, a 10 KiB tool input and a 10 KiB tool result
   **When** it is mapped
   **Then** text is cut at 64 KiB, the input preview and the result summary at 2 KiB, each cut item has `cut: true` and the page has `truncated: true`.

4. **Live while open** (R1; OKR-4)
   **Given** a client subscribed with `{op:"subscribe", sessionId, after: headItemId}` to a live harness session
   **When** the harness sends a new message that produces a reply and a tool call
   **Then** each new item reaches the client in an `op: "conversation"` frame within 5 s of being written to the transcript (target ≤2 s), in order, with no item twice.

5. **Resubscribe and rewrite** (AD-38)
   **Given** a subscribed client whose socket drops while the session writes two more messages
   **When** it reconnects and subscribes with the last `itemId` it holds
   **Then** it receives exactly the missed items; if that `itemId` is no longer in the transcript it gets `reset: true` and reloads the page
   **And** a fifth subscription on one socket is answered `{op: "subscription", status: "refused", reason: "too_many_subscriptions"}`.

6. **Subagent trace** (R1; AD-38)
   **Given** a `subagent_link` item whose subagent has a trace
   **When** the client opens `GET /api/v1/sessions/{id}/subagents/{agentId}/conversation`
   **Then** it gets that subagent's items in the same model; an unknown `agentId` gets 404 `subagent_not_found`.

7. **History sessions and errors** (R1; AD-26)
   **Given** an asleep session listed only in a project's history, a session outside every registered root, and a session whose transcript was deleted
   **When** each conversation is requested
   **Then** the history session reads like a roster session with `live: false`, the outside one gets 404 `session_not_found`, and the deleted one gets 503 `transcript_unavailable`.

8. **No content kept** (C9; AD-18, AD-38)
   **Given** a session whose messages carry a marker string
   **When** its conversation is read, subscribed and streamed
   **Then** the marker is absent from `hub.db`, the logs, every sequenced event and the ring buffer; the core's in-memory cursor for it is dropped 60 s after its last subscriber leaves.

9. **Load stays bounded** (counter-metric; AD-38)
   **Given** one subscribed session that is idle
   **When** 10 minutes pass
   **Then** the core performs at most one safety read per 5 s for it and spawns no `claude` process for reading; the read time of the largest agent-hub transcript available is measured and recorded in the plan, and above 200 ms live updates switch to the OQ-E02-3 fallback (offset reads, longer debounce).

10. **Safe rendering** (C12; AD-48)
    **Given** items whose text contains raw HTML, a `<script>` tag, a `javascript:` link, a Markdown image and an `https` link
    **When** the conversation panel renders them
    **Then** no HTML is rendered as markup, no script runs, no image is fetched, the `javascript:` link is inert, and the `https` link opens only on click with `noopener noreferrer`.

11. **The panel** (R1; arch-epic Web client additions)
    **Given** the paired sidebar
    **When** the user selects a session, or "Open" on a history item
    **Then** `/sessions/:sessionId` shows the items in order with thinking, tool calls and results collapsed, "load earlier" by cursor, subagent links that open `/sessions/:id/subagents/:agentId`, and new items appended live.

12. **Verification**
    Mapping fixtures recorded from agent-hub's own sandbox sessions only cover criteria 1, 3 and every item kind; API tests via `fastify.inject` cover 2, 6 and 7; a socket test covers 4 and 5 against a harness session; a web test covers 10 and 11.

## Constraints

- Only `adapters/transcript` reads session data, through the SDK session functions; no JSONL parsing in this story (C2).
- Conversation content travels only in unsequenced `op: "conversation"` frames, never in the ring buffer (AD-38).
- Every read is scoped to one session id (C5).

## Boundaries

- Must not change: E01 history listing (story 1.9) and the roster snapshot; this story only adds reads.
- Must not add: a composer, buttons or any command (stories 2, 4, 5); subagent trace streaming or watchdog (E04).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/epic-steer-and-launch.md, section Requirements (R1), Constraints (C2, C5, C9, C12)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md, sections Conversation item model (AD-38), Conversation reading and streaming (AD-38), Hook and ingress additions, Web client additions, Verification gates, AD-38, AD-48, Open questions (OQ-E02-3)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml, paths `/api/v1/sessions/{sessionId}/conversation`, `/api/v1/sessions/{sessionId}/subagents/{agentId}/conversation`; schemas `ConversationPage`, `ConversationItem`, `ClientFrameE02`, `ConversationFrame`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Hook shim protocol (AD-27 whitelist), Event stream (AD-31)
- spike — spikes/e02-probe/README.md (SessionMessage shape, latency, freshness, subagent link)

## Notes

- Assumption: thinking text is shown only as a marker (arch-epic Assumptions).
- Fixture folder: `packages/core/fixtures/claude-2.1.333/conversation/` (arch-epic Conversation item model).
