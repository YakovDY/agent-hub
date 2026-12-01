---
type: epic
title: "Attention & approvals"
parent: initiative-agent-hub-mvp
covers: [R3]
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - docs/requirements.md
  - docs/decisions.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml
after: []
refined: true
risk: high
---

# Attention & approvals

## Description

E03: sessions waiting for the user are highlighted, and their permission prompts and questions are answered in the hub; an answer given in PhpStorm is picked up and clears the hub (INV-2, first answer wins). Scope comes from the [PRD epic map](../../prd-agent-hub-mvp/prd-agent-hub-mvp.md#e03--attention--approvals) and the [architecture spine](../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md#capability-map) (AD-10, AD-19); it builds on E01's roster, hook shim and ingress and on E02's conversation view and session-host channel. The final [E03 arch-epic](arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md) and its [contract](arch-epic-attention-and-approvals/contract.yaml) settle the spine's deferred rows owned by E03 from the [e03-probe spike](../../../../spikes/e03-probe/README.md) and bind every story.

## Outcome

No agent waits unnoticed at the desk, and the user answers it in the hub or in PhpStorm, whichever is closer (moves OKR-1, OKR-2, OKR-4).

## Requirements

- R1 (parent R3; PRD E03 saved note 1; requirements.md R5): Highlight — every session that waits for the user is visibly marked in the sidebar and listed in one attention list (project, session, kind, waiting since), oldest first; kinds are permission prompt and question, and a wait the poll reports as input needed with no open request is listed as a question answered at its own host (Claude Code reports an open AskUserQuestion as input needed); a turn that ended in an error gets its own weaker mark. Met when a wait is marked ≤5 s after it starts and unmarked ≤5 s after it ends (OKR-4 Passable).
- R2 (parent R3; PRD E03 done-when; AD-10, AD-54; user decision 2026-12-01): Approve or deny — the user sees a waiting permission prompt (tool, its input shown as text, the subagent if any) and allows it once, allows it with one of Claude Code's own session-scope suggestions (it applies for the rest of that session and writes no settings file; a suggestion that would write a rule file is never offered), or denies it with an optional message, in the hub, for hub-hosted sessions and for plugin-held or terminal sessions while the hub holds their prompt. Met when an allowed prompt runs its tool and a denied one does not, for a hub-hosted and a plugin-style session, and an allow with a session-scope suggestion stops that prompt recurring in the same session while every settings file stays unchanged.
- R3 (parent R3; PRD E03 saved note 1; spine deferred AskUserQuestion row; AD-10): Answer questions — a session's `AskUserQuestion` is shown with its questions and options in the hub beside the conversation view, and the options the user picks (or a typed answer) reach the agent as its answers. Met when the answer picked in the hub is what the agent continues with.
- R4 (parent R3; INV-2; PRD E03 saved note 2; OKR-4): First answer wins — an answer given elsewhere (PhpStorm or the session's own prompt) clears the hub within 5 s; a hub answer to a request already resolved is refused as already resolved and never reaches the agent; between two hub interfaces the first answer wins. Met when a PhpStorm-style answer clears the hub ≤5 s and a late hub answer gets `already_resolved`.
- R5 (INV-6; spine AD-17; AD-10 fallback): Restart and wake — after a core restart or Mac wake every session still waiting is marked again and stays answerable in the hub where a channel exists, otherwise the hub says where to answer; an agent never waits longer, or is answered, because the hub restarted. Met when a prompt left open across a core restart is answered in the hub afterwards.
- R6 (spine AD-19 and deferred push row: E03 owns desktop notifications): Desktop notification — when a session starts waiting, the Mac shows a notification that names no prompt, tool input or question text and opens the request when clicked; the user can turn it off. Notifications come only while the hub's Mac interface runs; with every hub window closed E03 alerts nothing (user decision 2026-12-01; E06 revisits with push). Met when a new wait raises a notification ≤5 s after it starts while the hub's Mac interface is running.
- R7 (PRD OKR-1, OKR-2; AD-22; E02 AD-46): Instrumentation — the core records per attention request its kind, open time, resolution (answered in the hub, answered elsewhere, gone), origin and end time; the weekly read shows the median and p90 wait and the share of approvals and answers given in the hub. Met when the weekly read shows both after a run with hub and elsewhere answers.
- R8 (spine Structural seed: pre-ship gates; E01 AD-35; AD-5 hold timeout fixed in E03): Install and drift — the user-run installer writes E03's `PermissionRequest` hold settings into the one hook block and uninstall restores the config; doctor checks the signals E03 relies on (`PermissionRequest` and resolution hook fields, the installed hold timeout, the plugin's answer capability). Met when doctor passes on the installed versions and reports a deliberately changed field as drift.

## Constraints

- C1 (spine AD-10): Held hook, first answer wins: state moves only by compare-and-set `open → answered_in_hub | answered_elsewhere | gone`; the answered-elsewhere signals (resolution hooks with the matched `tool_use_id`, the shim's connection closing, `waitingFor` clearing in the poll) stay.
- C2 (spine AD-9, E02 AD-40): Every answer goes through the holder-based router; no keystroke injection, no inbox socket.
- C3 (spine AI and probabilistic boundaries): Only a human approves; the hub never auto-approves, applies no rules of its own to permission requests, and returns "no decision" for anything it does not hold.
- C4 (spine AD-5, E01 AD-27): Hooks only through the one shim and `events.json`; the installer owns the block.
- C5 (spine AD-19): No session content in any push or notification payload that leaves the Mac.
- C6 (spine AD-18): The store keeps the text an open attention request displays only while it is open; logs hold ids and states only.
- C7 (spine AD-11, AD-12): API v1 grows only additively and every answer command needs a paired-device token.
- C8 (INV-6, spine AD-17): A reconcile re-reads and restores requests but never answers, messages or resumes; with the hub down every prompt falls back to the session's own host.
- C9 (spine AD-22, E02 AD-46): OKR numbers come only from `domain/metrics`; origin is matched without storing text.
- C10 (spine AD-8): The plugin route is an enhancer used only for actions `capabilities` lists.
- C11 (E02 AD-48; spine AI boundaries): Tool input, question text and options are rendered as text (Markdown without raw HTML).
- C12 (E01 AD-24…AD-36, E02 AD-37…AD-49 and their contracts): bind E03, which extends them additively.
- C13 (parent C1–C7): The initiative's constraints bind E03.
- C14 (E03 arch-epic AD-50…AD-60, contract.yaml): the attention lifecycle and compare-and-set, the ingress hold protocol, the answered-elsewhere signals, answer routing, the restart fallback, and the notification and metrics rules bind every story.

## Done when

- An agent waiting on a permission is highlighted, the user approves it in the hub, and an answer given in PhpStorm clears the hub within 5 s (PRD E03; OKR-4 Passable).
- A question asked by a hub-hosted agent is answered in the hub and the agent continues with that answer; a hub answer to an already-resolved request is refused (INV-2).
- A prompt left open across a core restart is still answerable afterwards, and no agent was answered or messaged by the hub on its own (INV-6).
- The core records wait start, wait end and answer origin per attention request, and the weekly read shows the median wait and the hub's share of answers (OKR-1, OKR-2; AD-22).
- Install then uninstall restore the user config (a test against a temp `HOME`), and doctor passes on the installed versions.
- The first four checks and doctor pass as a scripted end-to-end check on this Mac in agent-hub's own sandbox folder (a harness plays PhpStorm), and the user's one-time manual acceptance with a real PhpStorm session and the installed app passes.
- At the epic's closure, after the first week of use, the user reads the median wait at the desk against ≤5 min (OKR-2 Passable) and the hub's share of approvals and answers (OKR-1), and the reading goes into Notes.

## Boundaries

- Belongs to E01: the roster's "waiting for the user" state, the hook shim and the hook ingress.
- Belongs to E02: the conversation view and the session-host channel that questions are answered through.
- Belongs to E06: phone push and any push for a closed desktop window; E03 owns desktop notifications only.
- Out: the hub approving anything on its own or applying rules of its own to permission requests.
- Out: permission rules that the hub writes into settings files (including Claude Code suggestions whose destination is not the session; user decision 2026-12-01).
- Must not change: an agent's behaviour when the hub is down or restarts (INV-6).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md, section Requirements (R3)
- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, sections Epic map (E03 — Attention & approvals, incl. Saved for this epic), OKRs (OKR-1, OKR-2, OKR-4), Invariants (INV-2, INV-6)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Capability map (E03 row: AD-10, 19), Explicitly deferred decisions (E03 rows)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md (AD-25 reducer rows H7, H9–H11, AD-27 shim, AD-33 waits), contract.yaml (API v1 baseline)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md (AD-40 router, AD-43 rows HL1–HL3, AD-44 host protocol `permission.request` / `permission.answer`, AD-46 answer origin), contract.yaml
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md (AD-50…AD-60), contract.yaml (API v1 E03 additions, ingress hold protocol)
- spike — spikes/e03-probe/README.md (held hook vs host race, hold length and expiry, questions through the hook, hub death mid-hold)
- requirements — docs/requirements.md (R5: highlight kinds)

## Notes

- Decision: 2026-12-01 — permission prompts of hub-launched agents stay unanswerable until E03 (user, option a); E03 makes them answerable through the session-host channel (E02 AD-44 `permission.answer`). Recorded in docs/decisions.md, "User approvals during the E01 build".
- Decision: 2026-12-01 — attention kinds and "at the desk" are as the E03 arch-epic states them: waits are `permission` and `question` requests, and a poll-only wait the poll reports as `input needed` is a `question` with no answer payload, answered at its host (architect, binding; AD-50, AD-55); the idle state after a finished turn is not a wait (E01 AD-33); an error end gets a weaker mark, not a request (AD-58); "at the desk" means at least one paired interface was connected when the wait opened, and the weekly read also shows all waits (AD-59).
- Decision: 2026-12-01 — no ux-epic for E03 (personal stakes); the attention UI follows the sidebar and panel pattern of E01 and E02: the attention list is a panel of the E01 sidebar, and questions open beside the E02 conversation view.
- Decision: 2026-12-01 — the first-week OKR-2 reading belongs to the epic's closure, not to story 6; story 6 does not stay open a week.
- Decision: 2026-12-01 — OQ-E03-1 approved: the manual acceptance in story 6 may call the plugin route `answer_tool` once on agent-hub's own PhpStorm session, under the user's standing permission for project operations (docs/decisions.md, "User approvals during the E01 build").
- Decision: 2026-12-01 — stories are sliced only after the E03 arch-epic settles the spine's deferred rows owned by E03 (hold timeout and expiry, `AskUserQuestion` in plugin sessions, desktop notifications), using the e03-probe spike.
- Decision: 2026-12-01 — stories adopt the arch-epic's suggested slicing S1–S6 verbatim (headless run); E03 stories name the E01 and E02 stories they need in `after`.
- Decision: 2026-12-01 — stories 1 → 2 → 3 → 4 form one serial lane (shared `domain/attention` and ingress); story 5 waits only on story 1 and may run beside 2–4. Files the parallel builds share: each story adds its own `NNNN-e03-*.sql` migration, numbered at merge; story 5's reducer rows A1–A3 sit in the same E01 reducer table as story 3's row P5′; story 5's error mark and the attention mark of stories 1–3 share the sidebar session row. Whichever merges second rebases onto the first.
- Decision: 2026-12-01 — `plan_checkpoint` on story 2 (it changes the installed `PermissionRequest` hook for every Claude Code session on the Mac) and story 4 (first use of the plugin route `answer_tool`); story 6 is `hitl` for the user's manual acceptance.
- Decision: 2026-12-01 — story 4 also waits on E02 story 5 (`after` 2.5), beyond the arch-epic's S4 row: its `answer_tool` fallback reuses that story's plugin control-route client and fake route, and both change `adapters/swttch`.
- Assumption: OQ-E03-3 (how a real PhpStorm chat shows a hook Claude Code cancelled at the 24 h expiry) stays an accepted, untested risk; the prompt itself stays answerable in PhpStorm (AD-52, probe a2).
- Decision: 2026-12-01 — OQ-E03-2 answered (user, option a): no desktop alert in E03 while every hub window is closed; notifications come only while the hub's Mac interface runs (AD-57); revisit in E06 with push. Recorded in docs/decisions.md, "User answers to E03 questions".
- Decision: 2026-12-01 — persistent "always allow" rules answered (user, option a): the hub offers only Claude Code's own session-scope permission suggestions (destination `session`; they change nothing on disk) and never one that writes a rule file (AD-54). Story 1 builds them for hub-hosted prompts and story 2 for held hooks; the Boundaries line on rules written into settings files stands. Recorded in docs/decisions.md, "User answers to E03 questions".
- Waits on epic-session-roster because: it needs E01's roster, hook shim, hook ingress, installer, doctor and core interface.
- Waits on epic-steer-and-launch because: questions are answered in E02's conversation view and hub-hosted prompts through its session-host channel.
