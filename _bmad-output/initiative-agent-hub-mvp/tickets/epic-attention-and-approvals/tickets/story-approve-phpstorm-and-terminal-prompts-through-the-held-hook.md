---
id: 2
type: story
title: "Approve PhpStorm and terminal prompts through the held hook"
parent: epic-attention-and-approvals
covers: [R1, R2, R4, R8]
after: [1, '1.5', '1.6', '1.8', '1.11']
refined: true
hitl: false
risk: high
---

# Approve PhpStorm and terminal prompts through the held hook

## Description

The hub holds every other session's permission prompt through the hook so the user can answer it in the hub, and an answer given in PhpStorm or at the session's own prompt clears the hub within 5 s.

It delivers the held `PermissionRequest` in the ingress (AD-52), the 86400 s hold in `events.json` and so in the installer's hook block, the whitelist and input hash for matching (AD-50), every answered-elsewhere signal and the release of held hooks (AD-53), poll-only requests, the hook channel of the router (AD-54) with the session-scope suggestions story 1 built (from the hook's `permission_suggestions`, applied as `updatedPermissions` in the decision; user decision 2026-12-01), and doctor's hold checks. The harness plays the plugin's stdio host exactly as the e03-probe driver did. The live PhpStorm check is in story 6's manual acceptance.

## Requirements

1. **A held hook opens a matched request** (R1, R2; AD-50, AD-52)
   **Given** a harness `claude -p` stream-json session in `sandbox/e2e/proj-a` with the dev shim from `--settings`, asked to `touch` a file
   **When** its `PreToolUse` and `PermissionRequest` reach the ingress, in either order within 500 ms
   **Then** one request opens with `channel: hook`, the `toolUseId` of that `PreToolUse`, the subagent's `agentId` when a subagent asked, and the shim's connection stays open.

2. **Allow and deny in the hub** (R2; AD-54)
   **Given** that open request
   **When** the client answers allow, or deny with a message
   **Then** the shim prints the decision JSON of `x-hook-ingress-hold`, the harness receives `control_cancel_request` for its pending `can_use_tool`, the tool runs (allow) or returns the message as an error (deny), and the request is `answered_in_hub`.

3. **Allowed elsewhere** (R4; AD-53)
   **Given** an open hook request
   **When** the harness answers its own `can_use_tool` with allow
   **Then** within 5 s the request is `answered_elsewhere` (by the matched `PostToolUse`), the held connection gets `204`, no shim of that prompt is still running, and a later hub answer is rejected `already_resolved`.

4. **Denied elsewhere** (R4; AD-53)
   **Given** an open hook request
   **When** the harness denies it (no resolution hook fires, probe b3)
   **Then** within 5 s the request is `answered_elsewhere` through the agent's next hook or the poll, and the held connection is released.

5. **A closed connection is not an answer** (AD-53)
   **Given** an open hook request whose shim connection closes while the session's next poll still shows `waiting`
   **When** the core processes the close
   **Then** the request stays `open` with `channel: none` and `answerAt: terminal` (story 4 adds the plugin route); with the next poll showing no wait it becomes `answered_elsewhere`.

6. **Poll-only waits** (R1; AD-50, AD-55)
   **Given** a session the poll shows `waiting` with no hook request (a hook that never reached the hub), once with `waitingFor: "permission prompt"` and once with `waitingFor: "input needed"`
   **When** the poll is applied
   **Then** the first opens `kind: permission` with `channel: none`, `toolName` from the last `PreToolUse` or `unknown`; the second opens `kind: question` with `channel: none`, empty `questions`, `answerable: false` and `answerAt` naming the session's host, and `attention.answer` on it is rejected `422 not_answerable`; each resolves when the wait ends.

7. **Hold settings installed** (R8; AD-52)
   **Given** a temp `HOME` with a settings file holding foreign hooks
   **When** `agent-hub install` runs, then `uninstall`
   **Then** the `PermissionRequest` group is `{type: command, command: "<shim> PermissionRequest 86400", timeout: 86400}` without `async`, the other groups are unchanged, and uninstall restores the file byte for byte.

8. **Doctor hold checks** (R8; AD-60)
   **Given** the installed block
   **When** `agent-hub doctor` runs, and again with `doctor --fixture` whose installed `PermissionRequest` entry has `timeout: 600` or `async: true`
   **Then** it passes, then reports each as drift. The hook-field checks are story 6's.

9. **Holder routing** (AD-10, AD-54)
   **Given** a hub-launched session (story 1) and a harness session at once
   **When** both raise prompts
   **Then** only the harness prompt is held; the host session's `PermissionRequest` hook gets `204` at once and opens no second request.

10. **Session-scope suggestions on held prompts** (R2; AD-54; C3)
    **Given** a harness session in default permission mode held on a prompt to write a file, whose `PermissionRequest` carries `permission_suggestions` with a `session` entry, and a byte copy of every settings file of the sandbox project and the test `HOME`
    **When** a client reads the request's detail and answers `attention.answer {behavior: allow, suggestionId}`
    **Then** the detail offers only the `session` suggestions; the shim prints the decision of `x-hook-ingress-hold` with `updatedPermissions` equal to exactly that suggestion; the file is written; the same kind of write again in that session raises no new `PermissionRequest` and no `can_use_tool`; and every settings file is byte-for-byte unchanged. Fed a fake `PermissionRequest` whose suggestions name `localSettings`, `projectSettings`, `userSettings` and `cliArg` only, the detail offers none.

11. **Verification**
    Ingress tests against a fake shim cover holding, the decision bodies (with and without `updatedPermissions`), release, client close, `attentionMaxHeld` and an opt-in 6-minute hold; unit tests cover matching (both orders, duplicates, subagents), every AD-53 signal and both poll-only kinds (criterion 6); the harness runs criteria 1–5 and 10 with real `claude -p` sessions in `sandbox/e2e/`.

## Constraints

- Hooks change only through `events.json` and the installer's one block (C4); nothing outside the agent-hub block of `~/.claude/settings.json`, and tests use a temp `HOME`.
- Tool input stays in memory and `detail_json` only while open (C6).

## Boundaries

- Must not change: the shim script (E01 AD-27) beyond its `PermissionRequest` arguments; an agent's behaviour with the core down (the shim still exits 0 silently, INV-6).
- Must not add: the plugin route `answer_tool` (story 4) or questions (story 3).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/epic-attention-and-approvals.md, section Requirements (R1, R2, R4, R8), Constraints (C1, C3, C4, C6, C8)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md, sections Hook ingress hold protocol, Attention request lifecycle (matching), Answer routing, Answered-elsewhere detection; AD-50, AD-52, AD-53, AD-54, AD-60
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml, `x-hook-ingress-hold`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Hook shim protocol (AD-27), Installer and uninstaller (AD-28)
- spike — spikes/e03-probe/README.md (scenarios a1, a2, b1–b5, d1)

## Notes

- High risk: once installed, this hold applies to every Claude Code session on the Mac; also check by hand that a PhpStorm chat in agent-hub with the hub stopped shows no hook notice (story 6 manual acceptance).
- Decision: 2026-12-01 — held prompts offer the same session-scope suggestions as story 1 and never one that writes a rule file (user, option a; epic Notes, docs/decisions.md "User answers to E03 questions").
- Assumption: Claude Code applies `updatedPermissions` from a `PermissionRequest` hook decision for the session, as its hook docs state; the e03-probe did not test it, so criterion 10 is its first proof. If it does not, the builder stops and reports instead of offering suggestions on held prompts.
