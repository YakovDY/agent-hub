---
id: 1
type: story
title: "Approve a hub agent's prompts in the hub"
parent: epic-attention-and-approvals
covers: [R1, R2, R4]
after: ['2.2']
refined: true
hitl: false
risk: high
---

# Approve a hub agent's prompts in the hub

## Description

A permission prompt of a hub-launched agent shows in the hub's attention list and on its sidebar row, and the user allows it once, allows it for the rest of the session with one of Claude Code's own session-scope suggestions, or denies it there; a second answer to the same prompt is refused.

It is the tracer for the whole epic: the attention domain with its compare-and-set (AD-50), the `attention_requests` table, the snapshot field, the attention routes and `attention.answer` command, the `attention.*` events (summaries only, AD-51), the host channel of the answer router (AD-54) with the session-scope suggestions (`AttentionDetail.suggestions`, `suggestionId` on `attention.answer`; user decision 2026-12-01), and the attention list, request card and sidebar mark in the web client. It lifts the E02 rule that hub-launched prompts are unanswerable (user decision 2026-12-01, option a). Held hooks (story 2), questions (story 3), recovery (story 4), notifications (story 5) and metrics (story 6) build on it.

## Requirements

1. **A host prompt opens a request** (R1, R2; AD-50, AD-51)
   **Given** a hub-launched sandbox agent asked to `touch` a file in default permission mode
   **When** its host sends `permission.request`
   **Then** within 2 s the snapshot and an `attention.opened` event carry one `AttentionSummary` with `kind: permission`, `toolName: Bash`, the host's `toolUseId`, `channel: host`, `answerable: true`, and the session's row shows the attention mark and `attentionCount: 1`
   **And** the event carries no tool input; `GET /api/v1/attention/{id}` returns the command in `detail.inputText`.

2. **Allow in the hub** (R2; AD-54)
   **Given** that open request
   **When** a paired client sends `attention.answer {behavior: allow}`
   **Then** the host receives `permission.answer` with `updatedInput` equal to the request's input, the file exists, the request becomes `answered_in_hub` with `decision: allow` and the device's name, `attention.resolved` is emitted, and `GET …/attention/{id}` returns `detail: null`.

3. **Deny with a message** (R2; AD-54)
   **Given** another open request
   **When** the client sends `attention.answer {behavior: deny, message: "use the tmp folder"}`
   **Then** the agent's tool result is an error carrying that message, the file does not exist, and the message is stored nowhere (`hub.db`, logs).

4. **First answer wins** (R4; AD-50)
   **Given** one open request and two paired test clients
   **When** both send `attention.answer` at once
   **Then** exactly one is accepted, the other is rejected `409 already_resolved` with `details.state` and `details.resolvedBy`, and the host received exactly one `permission.answer`.

5. **Channel failure** (AD-50)
   **Given** an open host request whose host does not ack within 5 s (fake host)
   **When** the client answers
   **Then** the command is rejected `502 channel_failed`, the request is `open` again and a later answer can still win.

6. **Interrupt and session end** (AD-53)
   **Given** an open host request
   **When** the user interrupts the session (E02), or the host exits
   **Then** the request becomes `gone` with `resolvedBy: interrupt` or `session_end`, and the card shows "No longer waiting".

7. **The attention list and card** (R1, R2; C11)
   **Given** open requests in two projects
   **When** the user opens "Attention (n)"
   **Then** the list shows them oldest first with project colour, session title, kind, tool and "waiting since"; the card shows the subagent label when a subagent asked, Claude Code's description and the input as text (a `<script>` in the command is shown literally), Allow and Deny with an optional message; a card resolved while shown fades with who answered.

8. **No content at rest** (C6; AD-18)
   **Given** the run above
   **When** `hub.db`, the logs and the event ring buffer are inspected
   **Then** tool input and suggestions appear only in `attention_requests.detail_json` of open rows, and nowhere once resolved.

9. **Only session-scope suggestions are shown** (R2; AD-54; C3)
   **Given** a fake-host `permission.request` whose `suggestions` hold one entry each with `destination` `session`, `localSettings`, `projectSettings`, `userSettings` and `cliArg`, and a second request with no `session` entry
   **When** a client reads `GET /api/v1/attention/{id}` for each and opens their cards
   **Then** the first `detail.suggestions` lists exactly one entry, for the `session` suggestion, with a `suggestionId` and a label the core built from it, and its card shows it as a button beside Allow and Deny; the second lists none and its card shows no suggestion button.

10. **Allow for the session** (R2; AD-54)
    **Given** a hub-launched sandbox agent in default permission mode waiting on a prompt to write a file whose `detail.suggestions` offers a session-scope suggestion, and a byte copy of every settings file of the sandbox project and the test `HOME`
    **When** a paired client sends `attention.answer {behavior: allow, suggestionId}`
    **Then** the host receives `permission.answer` with `updatedInput` equal to the request's input and `updatedPermissions` equal to exactly that one suggestion as Claude Code sent it, the file is written, the request is `answered_in_hub`; the same kind of write again in that session raises no new `permission.request`, a new session in the same project still asks, and every settings file is byte-for-byte unchanged.

11. **Rule-writing suggestions are never applied** (R2; AD-54; C3)
    **Given** an open request
    **When** a client sends `attention.answer` with a `suggestionId` its detail did not offer, or with `behavior: deny` and a `suggestionId`
    **Then** the command is rejected `400 bad_request`, the request stays `open`, the host receives no `permission.answer`, and a later valid answer can still win.

12. **Verification**
    Unit tests cover the lifecycle, the compare-and-set races (two answers; answer vs host close; channel failure), routing for `channel: host` and the suggestion filter (every non-`session` destination dropped); contract tests cover the routes, command errors (criterion 11) and events; a host test answers through the fake CLI (E02), including `updatedPermissions`; the sandbox run proves criterion 10 with a real agent; web tests cover criteria 7 and 9. The ingress `204` for host sessions is proven in story 2 (criterion 9).

## Constraints

- No hub rule decides anything; only `attention.answer` from a paired device answers (C3).
- Events and snapshot carry `AttentionSummary` only (AD-51).

## Boundaries

- Must not change: E02's `sessions.interrupt`, `stop` and host protocol frames (AD-44), except adding the optional `updatedPermissions` to `permission.answer`, which the host passes into the SDK's allow result.
- Must not offer or apply: a suggestion whose `destination` is not `session`, or any permission rule of the hub's own (user decision 2026-12-01).
- Must not add: held hooks, questions, notifications or metrics (stories 2, 3, 5, 6).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/epic-attention-and-approvals.md, section Requirements (R1, R2, R4), Constraints (C1–C3, C6, C7, C11)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md, sections Attention request model, Attention request lifecycle, Answer routing, Data schema and migrations, Web client additions; AD-50, AD-51, AD-54
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml, paths `/api/v1/attention`, `/api/v1/attention/{attentionId}`, `attention.answer`; schemas `AttentionSummary`, `AttentionDetail`, `SnapshotAdditions`, `SessionAdditionsE03`; `x-session-host-use`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml, `x-session-host-protocol` (`permission.request`, `permission.answer`, `permission.closed`)

## Notes

- High risk: also check by hand that a denied launch-agent prompt leaves no file in the sandbox and that the agent keeps working after the deny, and that after an allow with a session-scope suggestion no settings file in the sandbox project or the test `HOME` changed or appeared.
- Decision: 2026-12-01 — the hub offers only Claude Code's own session-scope suggestions and never one that writes a rule file (user, option a; epic Notes, docs/decisions.md "User answers to E03 questions").
- Assumption: the host's `permission.answer` frame gains an optional `updatedPermissions` (additive to E02 AD-44): the E03 routing table (AD-54) adds it to an allow on every channel, while the arch-epic's session-host section and `x-session-host-use` list the frame without it. Architect to confirm and amend the contracts.
- Assumption: which prompts carry a session-scope suggestion is not recorded (the e03-probe kept payload keys only); criterion 10 uses a file write, which in current Claude Code offers "allow all edits during this session" (`setMode acceptEdits`, destination `session`). If the sandbox run shows no session-scope suggestion for it, the builder picks a prompt that has one and records it in the plan.
