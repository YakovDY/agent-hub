---
id: 6
type: story
title: "Waits are measured and the E03 gate passes"
parent: epic-attention-and-approvals
covers: [R7, R8]
after: [4, 5, '1.10', '1.11', '2.7']
refined: true
hitl: true
risk: medium
---

# Waits are measured and the E03 gate passes

## Description

The core records each request's wait, resolution and origin and shows them in the weekly read, doctor checks E03's signals, and the scripted end-to-end run plus the user's one-time manual acceptance prove the epic's Done when; the first-week reading is taken at the epic's closure, not in this story.

It delivers AD-59 (metric events, `desk`, `WeeklyMetrics.attention`, `answers.byKind` approval and question), AD-60's hook-field doctor checks (story 2 owns the hold checks), `e2e/src/run-e03.ts`, and the manual checklist. The user runs the manual acceptance (a person does part of the work). It takes over the manual checks of story 2 (a live PhpStorm prompt allowed in the hub and one answered in PhpStorm; with the hub stopped, a PhpStorm chat shows no hook notice), story 4 (one released PhpStorm prompt answered through `answer_tool` closes the plugin's card, approved under epic OQ-E03-1) and story 5 (a notification and the Dock badge in the installed app).

## Requirements

1. **Per-request record** (R7; AD-59)
   **Given** requests answered in the hub, answered elsewhere and gone
   **When** they resolve
   **Then** each `attention_requests` row has `opened_at`, `resolved_at`, `resolved_by`, `decision`, `device_id` (hub answers), `desk`, and `answer.approval` / `answer.question` metric events exist with `origin hub` or `elsewhere` (none for `gone`).

2. **Desk flag** (R7; AD-59)
   **Given** one request opened while a paired client was connected and one while none was
   **When** they are recorded
   **Then** `desk` is 1 and 0.

3. **Weekly read** (R7; AD-59)
   **Given** the e2e run
   **When** `GET /api/v1/metrics/weekly` is read
   **Then** `attention` shows `count`, `medianMs`, `p90Ms`, `deskMedianMs`, `byKind`, `byResolution`, and `answers.byKind` has `approval` and `question` with hub and elsewhere counts; the `/metrics` view shows them.

4. **Doctor hook-field checks** (R8; AD-60)
   **Given** the installed versions
   **When** `agent-hub doctor` runs, and with `--fixture` holding a renamed `tool_input` or a `can_use_tool` fixture without `tool_use_id`
   **Then** it passes, then reports drift; a `capabilities` list without `answer_tool` is a warning naming E03.

5. **End-to-end** (Done when; AD-60)
   **Given** `npm run e2e` on this Mac
   **When** the E03 steps 1–10 of the arch-epic run in `sandbox/e2e/`
   **Then** all pass, the run uses ≤ about 10 short haiku-class turns, and `git status` of agent-hub is unchanged
   **And** the same `npm run e2e` runs the installer round-trip against a temp `HOME` (install writes the 86400 s `PermissionRequest` group, uninstall restores the settings file byte for byte); it is a test step, not a session step.

6. **Manual acceptance** (Done when; hitl)
   **Given** `agent-hub install` with the 86400 s hold
   **When** the user walks the arch-epic's manual acceptance list (PhpStorm prompt allowed in the hub, one answered in PhpStorm, a PhpStorm question answered in the hub, a desktop notification and badge in the installed PWA, with the hub stopped no hook notice in a PhpStorm chat, and one `answer_tool` answer after `launchctl kickstart -k`, approved under OQ-E03-1)
   **Then** each step behaves as written, and the user records the result in the epic's Notes.

## Boundaries

- Must not change: E01 `session.wait` episodes and E02 `answer.*` names (AD-33, AD-46).
- Must not touch: registered client projects; the e2e runs only in `sandbox/e2e/`.
- Must not include: the first-week OKR-2 reading; it is taken at the epic's closure (epic Notes).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/epic-attention-and-approvals.md, sections Requirements (R7, R8), Done when
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md, sections Data schema and migrations, Verification gates and end-to-end check; AD-59, AD-60; Open questions (OQ-E03-1, OQ-E03-3, OQ-E03-4)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml, schemas `AttentionMetrics`, `AnswersByKindE03`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Metrics (AD-33), Doctor (AD-35)
- spike — spikes/e03-probe/README.md

## Notes

- From 3.1: attention_requests.session_id cascades on session delete, and retention deletes non-live sessions after historyDays (90), so attention rows (AD-59 source) live ~90 days, not 400; settle this before the weekly read relies on long-range rows.
