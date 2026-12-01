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

A permission prompt of a hub-launched agent shows in the hub's attention list and on its sidebar row, and the user allows or denies it there; a second answer to the same prompt is refused.

It is the tracer for the whole epic: the attention domain with its compare-and-set (AD-50), the `attention_requests` table, the snapshot field, the attention routes and `attention.answer` command, the `attention.*` events (summaries only, AD-51), the host channel of the answer router (AD-54), and the attention list, request card and sidebar mark in the web client. It lifts the E02 rule that hub-launched prompts are unanswerable (user decision 2026-12-01, option a). Held hooks (story 2), questions (story 3), recovery (story 4), notifications (story 5) and metrics (story 6) build on it.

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

7. **The ingress stays out of host sessions** (AD-10)
   **Given** the same prompt also fires the `PermissionRequest` hook
   **When** the hook reaches the ingress
   **Then** it gets `204` at once and no second request opens.

8. **The attention list and card** (R1, R2; C11)
   **Given** open requests in two projects
   **When** the user opens "Attention (n)"
   **Then** the list shows them oldest first with project colour, session title, kind, tool and "waiting since"; the card shows Claude Code's description and the input as text (a `<script>` in the command is shown literally), Allow and Deny with an optional message; a card resolved while shown fades with who answered.

9. **No content at rest** (C6; AD-18)
   **Given** the run above
   **When** `hub.db`, the logs and the event ring buffer are inspected
   **Then** tool input appears only in `attention_requests.detail_json` of open rows, and nowhere once resolved.

10. **Verification**
    Unit tests cover the lifecycle, the compare-and-set races (two answers; answer vs host close; channel failure) and routing for `channel: host`; contract tests cover the routes, command errors and events; a host test answers through the fake CLI (E02); a web test covers criterion 8.

## Constraints

- No hub rule decides anything; only `attention.answer` from a paired device answers (C3).
- Events and snapshot carry `AttentionSummary` only (AD-51).

## Boundaries

- Must not change: E02's `sessions.interrupt`, `stop` and host protocol frames (AD-44).
- Must not add: held hooks, questions, notifications or metrics (stories 2, 3, 5, 6).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/epic-attention-and-approvals.md, section Requirements (R1, R2, R4), Constraints (C1–C3, C6, C7, C11)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md, sections Attention request model, Attention request lifecycle, Answer routing, Data schema and migrations, Web client additions; AD-50, AD-51, AD-54
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml, paths `/api/v1/attention`, `/api/v1/attention/{attentionId}`, `attention.answer`; schemas `AttentionSummary`, `AttentionDetail`, `SnapshotAdditions`, `SessionAdditionsE03`; `x-session-host-use`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml, `x-session-host-protocol` (`permission.request`, `permission.answer`, `permission.closed`)

## Notes

- High risk: also check by hand that a denied launch-agent prompt leaves no file in the sandbox and that the agent keeps working after the deny.
