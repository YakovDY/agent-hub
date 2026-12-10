---
id: 3
type: story
title: "Answer agents' questions in the hub"
parent: epic-attention-and-approvals
covers: [R1, R3]
after: [2, '2.1']
refined: true
hitl: false
risk: medium
---

# Answer agents' questions in the hub

## Description

An agent's AskUserQuestion shows with its options in the hub, beside its conversation, and the options the user picks or types reach the agent as its answers, for hub-launched and hook-held sessions alike.

It builds on story 2's held hook: a question in a PhpStorm or terminal session reaches the hub as a held `PermissionRequest`. It delivers `kind: question` requests, the answer building of AD-55 for the host and hook channels, `invalid_answers`, the question form, the open request pinned in the E02 conversation view, and reducer row P5′.

## Requirements

1. **A question opens as a question** (R1, R3; AD-55)
   **Given** a harness session asked to use AskUserQuestion with "Which colour should the spike use?" and options Red and Blue
   **When** its `PermissionRequest` is held
   **Then** a request opens with `kind: question`, and its detail lists the question, header, `multiSelect: false` and both options with descriptions.

2. **Answer through the hook** (R3; AD-55)
   **Given** that request
   **When** the client sends `attention.answer {behavior: allow, answers: {"Which colour should the spike use?": "Blue"}}`
   **Then** the hook decision carries `updatedInput` = the tool input plus those `answers`, the harness receives `control_cancel_request`, and the agent's reply names Blue.

3. **Answer through the host** (R3; AD-55)
   **Given** a hub-launched agent asking the same question
   **When** the user answers Red
   **Then** the host gets `permission.answer` with the same `updatedInput` shape and the agent continues with Red.

4. **Multi-select, own text, decline** (R3; AD-55)
   **Given** a question with `multiSelect: true`, and another answered with free text
   **When** the user picks two options, or types an answer, or presses Decline
   **Then** the answer is the labels joined with ", ", or the typed text, or a deny; a missing or unknown question key is rejected `400 invalid_answers`.

5. **Waiting for a question** (R1; AD-55, row P5′)
   **Given** an open question request
   **When** the poll reports `waiting` with `waitingFor: "input needed"`
   **Then** the session keeps `waitingFor: question` and its row shows the question mark, until the request resolves.

6. **Answered elsewhere** (R1; AD-53)
   **Given** an open question request
   **When** the harness answers it itself
   **Then** the request is `answered_elsewhere` within 5 s (the `PostToolUse` of `AskUserQuestion`).

7. **In the conversation** (R3; C11)
   **Given** the session's conversation open (E02)
   **When** a question or permission request is open for it
   **Then** the same card is pinned above the composer and disappears when resolved; question and option text render as text only.

8. **Verification**
    Unit tests cover answer building (single, multi, free text, decline, invalid) and row P5′; the harness runs criteria 1, 2 and 6, and the host test criterion 3 against the fake CLI; a web test covers the form and criterion 7.

## Boundaries

- Must not change: the E02 conversation view's reading and streaming (AD-38).
- Must not add: answers for any tool other than `AskUserQuestion`; the hub never edits other tool input (AD-54).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/epic-attention-and-approvals.md, section Requirements (R1, R3), Constraints (C11)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md, sections Answer routing, Reducer additions (P5′), Web client additions; AD-55
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml, command `attention.answer` (`answers`), schema `AttentionDetail.questions`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md, section Web client additions (conversation panel)
- spike — spikes/e03-probe/README.md (scenarios c1, c2); spikes/e02-probe/README.md (AskUserQuestion answer shape)
