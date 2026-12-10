---
id: 4
type: story
title: "Prompts survive restart, wake and hook expiry"
parent: epic-attention-and-approvals
covers: [R5]
after: [3, '1.7', '2.3', '2.5']
refined: true
hitl: false
risk: high
---

# Prompts survive restart, wake and hook expiry

## Description

A prompt still waiting when the core restarts, the Mac wakes or the hook expires stays in the hub, answerable where a channel exists and otherwise showing where to answer, and the hub never answers on its own.

It delivers the reload of persisted open requests before the reconcile's first poll, their re-classification (AD-56), `answerAt` for every holder, the host replay mapping, and the capability-gated plugin route `answer_tool` fallback (reusing E02 story 5's control-route client and fake route). The live `answer_tool` check on agent-hub's own PhpStorm session is approved (epic Notes, OQ-E03-1) and is in story 6's manual acceptance.

## Requirements

1. **Core killed mid-hold** (R5; AD-52, AD-56; INV-6)
   **Given** a harness session whose prompt is held by the dev core
   **When** the core is killed with `kill -9`
   **Then** the harness stream shows the `PermissionRequest` hook ending with `outcome: success` and no notice, and the harness can still answer its `can_use_tool`.

2. **Restart re-classifies** (R5; AD-56)
   **Given** that prompt still pending at the harness
   **When** the core restarts and reconciles
   **Then** within 5 s of `/api/meta` answering, the request is `open` with `channel: none`, `answerAt: terminal`, `attention.updated` was sent, and the harness's later answer resolves it `answered_elsewhere`.

3. **Host prompts across a restart** (R5; AD-56, E02 AD-44)
   **Given** a hub-launched agent waiting on a permission while the core restarts
   **When** the host replays `ready.pending`
   **Then** the same `att_` id is `open` with `channel: host`, and an Allow in the hub runs the tool.

4. **Hook expiry** (R5; AD-52)
   **Given** a dev core with `attentionHoldSec = 20`
   **When** a harness prompt is held for 20 s
   **Then** the request turns `channel: none` and stays `open`; the harness answer then resolves it.

5. **Plugin route fallback** (R5; AD-56)
   **Given** a released request of a session with a fixture registry entry whose fake route lists `answer_tool`, and a known `toolUseId`
   **When** the user allows it in the hub
   **Then** the fake route receives `{sessionId, action: "answer_tool", toolUseId, approved: true, updatedInput}` with `x-ccg-token`, and the request is `answered_in_hub`; without the capability, or with `pluginAnswerFallback: false`, it is `channel: none, answerAt: phpstorm`. Route errors follow `x-plugin-route-use`: a `404` makes the request `gone` after a registry rescan; a `409` returns `channel_failed` and the request is `open` again; any other error returns `channel_failed` and the request is `open` with `channel: none` and `answerAt: phpstorm`.

6. **Gone while away** (R5; AD-56)
   **Given** a persisted open request whose session is no longer waiting or not live at the reconcile
   **When** the reconcile runs
   **Then** it becomes `answered_elsewhere` with `resolvedBy: reconcile`, or `gone` when the session is not live, and its `detail_json` is dropped.

7. **Wake** (R5; spine AD-17)
   **Given** a held hook and `debug/clock-jump {ms: 60000}`
   **When** the wake reconcile runs
   **Then** the request keeps `channel: hook` and stays answerable.

8. **Nothing sent on recovery** (C8; INV-6)
   **Given** criteria 1–7
   **When** the harness and host logs are read
   **Then** no answer, message or resume came from the core except the user's own commands.

9. **Verification**
    Unit tests cover re-classification per holder and the route mapping against a fake route; the harness runs criteria 1, 2, 4 and 8; a host test runs criterion 3.

## Boundaries

- Must not change: E01's reconcile order and its 5 s restore bound (AD-17), E02's host replay (AD-44).
- Must not add: `release`, `start_session` or any other plugin route action.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/epic-attention-and-approvals.md, section Requirements (R5), Constraints (C8, C10)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md, sections Restart, wake and hook expiry, Answer routing; AD-52, AD-56; Open questions (OQ-E03-1)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml, `x-plugin-route-use`, schema `AnswerAt`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, section Startup, reconcile and sleep detection
- research — _bmad-output/research-claude-code-agent-hub-tools/digests/d4-gui-plugin-r1-1.md (`answer_tool` body)
- spike — spikes/e03-probe/README.md (scenarios a2, d1)

## Notes

- High risk: also check by hand that a real PhpStorm prompt answered through `answer_tool` closes the plugin's card (story 6 manual acceptance, approved under OQ-E03-1).
- From 3.1: at boot every open attention row is swept to gone/reconcile (AttentionDomain.boot, store sweepOpenAttention); replace it with the AD-56 re-classification.
