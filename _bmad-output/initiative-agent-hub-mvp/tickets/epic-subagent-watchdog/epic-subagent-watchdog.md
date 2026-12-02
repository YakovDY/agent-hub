---
type: epic
title: "Subagent watchdog"
parent: initiative-agent-hub-mvp
covers: [R4]
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - docs/requirements.md
  - docs/decisions.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/contract.yaml
after: []
refined: true
risk: high
---

# Subagent watchdog

## Description

E04: each session's subagent tree, detection of silent subagents, a status ask where one can reach anything, and the stuck flag. Scope comes from the [PRD epic map](../../prd-agent-hub-mvp/prd-agent-hub-mvp.md#e04--subagent-watchdog) and the [architecture spine](../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md#capability-map) (AD-15, AD-9); it builds on E01's roster, hook ingress and process probe, E02's message router and transcript adapter, and E03's attention requests. The [E04 arch-epic](arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md) and its [contract](arch-epic-subagent-watchdog/contract.yaml) settle the spine's deferred watchdog rows from the [e04-probe spike](../../../../spikes/e04-probe/README.md) and bind every story.

## Outcome

Stuck subagents are caught quickly while long legitimate work is left alone, so the user stops checking on agents by hand (moves OKR-3).

## Requirements

- R1 (parent R4; PRD E04; AD-15, AD-3): Subagent tree — each session in the sidebar shows the subagents it spawned (type, foreground or background, state, activity, since), tracked only after `SubagentStart` and keyed by session id and agent id; helper agents with no `SubagentStart` never appear; a finished subagent stays listed until its session leaves the roster. Met when a sandbox subagent appears ≤5 s after it starts and shows finished ≤5 s after it stops (OKR-4 Passable).
- R2 (parent R4; PRD E04 done-when; AD-15; decisions.md 2026-12-01 "Stuck detection asks before it flags"): Silence detection — a subagent with no sign of life (no hook event of its own, no growth of its trace, no CPU growth in the tool it is running) for the silent threshold is marked silent; a subagent inside a tool call whose process tree keeps using CPU is shown as in a long tool, never silent, and after 60 min in one tool call gets an informational long-running mark, never a stuck flag by time alone; a subagent waiting on a permission prompt or question is calling the user, not silent. Met when a scripted subagent that stops showing life turns silent at the threshold while one in a CPU-busy tool past the flag threshold stays unflagged.
- R3 (parent R4; INV-6; AD-15, AD-9; OQ-3 settled by e04-probe): Status ask — the user can ask a silent or flagged subagent's session for status from the hub with one action; an automatic ask before the flag is sent only when the user turns it on, only to the parent of a background subagent that is live, not asleep and reachable through the message router, once per silence episode and within a daily cap; a parent inside a foreground subagent call is never asked (the ask cannot arrive before the subagent returns) and the reason is recorded; the ask is fixed hub text and never counts as a sign of life. Met when a manual ask reaches a hub-hosted parent, an automatic ask (turned on) goes once to a background subagent's parent and never to a foreground one or an asleep session, and the daily cap stops further asks.
- R4 (parent R4; PRD E04 done-when; OKR-3 Passable; AD-15): Stuck flag — a silent subagent with no sign of life by the flag threshold is flagged stuck within 10 min of its silence starting, with the reason (no output, or waiting in a named tool for N min with no CPU), marked in the sidebar tree and on its session row; a sign of life clears the flag and ends the episode; the user can mark a flag as a false alarm. Met when the scripted silent subagent is flagged ≤10 min after silence starts and a false-alarm mark is recorded.
- R5 (PRD OKR-3 and counter-metric; AD-15, AD-22): Watchdog log and weekly read — every watchdog transition (silence start, ask with its outcome, flag, clear, false-alarm mark, long-running mark) is written with its time to the watchdog log, readable per session in the hub; the weekly read shows the time from silence start to flag (median, p90), flags, and false alarms per working day. Met when the weekly read shows those numbers after a scripted run with one flag and one false-alarm mark.
- R6 (OQ-4; AD-15; spine deferred thresholds row): Tunable thresholds — the silent mark, the flag threshold, the long-running mark, the automatic ask with its delay and daily cap are configuration the user changes without code; start values silent at 6 min, flag at 9 min, long-running at 60 min, automatic ask off (delay 6 min, 20 a day when on); the hub refuses a flag threshold beyond the 10 min OKR-3 Passable band unless the user overrides it explicitly. Met when changed thresholds take effect after a core restart and the e2e runs on scaled-down values.
- R7 (INV-6; AD-17): Restart and wake — after a core restart or Mac wake the subagent tree is restored from hooks, transcripts and the store, silence clocks restart at the wake or restart time so time asleep never counts as silence, subagents of an asleep session are never asked or flagged, and a reconcile never sends an ask. Met when a core restart mid-run restores the tree and no flag or ask follows from the restart alone.
- R8 (spine pre-ship gates; E01 AD-35; AD-5): Install and drift — the installer adds the subagent hook events to the one hook block and uninstall restores the config; doctor checks the fields the watchdog relies on (subagent hook ids and types, trace file location). Met when doctor passes on the installed versions and reports a renamed subagent field as drift.

## Constraints

- C1 (spine AD-15): Tracked only after `SubagentStart`; states `running → silent → status_asked → flagged_stuck | running`, and `finished`; never a stuck flag by elapsed time alone; thresholds are configuration.
- C2 (INV-6; spine AD-9, AD-17; E02 AD-40): The status ask is the hub's only automatic message; it goes through the message router to live, non-asleep sessions only, at most once per silence episode and within the daily cap; a reconcile never asks.
- C3 (spine AD-20, AD-18): The ask text is fixed hub text naming no other session; the watchdog log and store keep ids, states, times and reason codes only, never the parent's reply or any trace content.
- C4 (spine AD-4, AD-7): Subagent lifecycle comes from `SubagentStart`/`SubagentStop` hooks with trace presence as reconcile; only `adapters/transcript` reads trace files; the process probe owns CPU sampling.
- C5 (spine AD-5, E01 AD-27): Hooks only through the one shim and `events.json`; the installer owns the block.
- C6 (spine AD-22): OKR-3 numbers and false alarms come only from `domain/metrics`.
- C7 (spine AD-11, AD-12): API v1 grows only additively; the ask and false-alarm commands need a paired-device token.
- C8 (counter-metric hub load): Watchdog sampling stays inside the ≤5% of one core budget with the existing poll and probe.
- C9 (E01 AD-24…AD-36, E02 AD-37…AD-49, E03 AD-50…AD-60 and their contracts): bind E04, which extends them additively; parent C1–C7 bind.
- C10 (E04 arch-epic AD-61…AD-70, contract.yaml): the subagent model, signs of life, the silence clock, the ask rules, the watchdog log and the metrics rules bind every story.

## Done when

- A subagent silent past the threshold is flagged within 10 min of silence starting (OKR-3 Passable), while a long legitimate operation such as a 40-minute database import is not (PRD E04): in the e2e a CPU-busy tool held past the flag threshold stays unflagged.
- The watchdog log records silence start, ask and flag times, and the user can mark a flag as false; false alarms per working day are readable in the weekly read (counter-metric).
- No ask goes to an asleep session or to the parent of a foreground subagent, and a core restart causes no ask or flag (INV-6).
- Install then uninstall restore the user config (a test against a temp `HOME`), and doctor passes on the installed versions.
- The checks above pass as a scripted end-to-end check on this Mac in agent-hub's own sandbox folder (thresholds scaled down), and the user's one-time manual acceptance with a real PhpStorm session and the installed app passes.
- At the epic's closure, after the first week of use, the user reads OKR-3 and the false alarms per working day and sets the thresholds and the false-alarm cap (OQ-4); the reading goes into Notes.

## Boundaries

- Belongs to E01: the roster, hook ingress and process probe the watchdog reads.
- Belongs to E02: the message router the status ask goes through, and the subagent trace view.
- Belongs to E03: permission prompts and questions a subagent raises (they make it "calling the user", not silent).
- Belongs to E05: the meadow's subagent slimes (E04 serves the data through the core interface).
- Out: any message to an asleep agent; more than one status ask per silence episode; a stuck flag by elapsed time alone.
- Out: watching main sessions for silence (a main agent's waits and idles are E01/E03 states).
- Out: the hub stopping, interrupting or restarting a stuck subagent on its own; the user acts on a flag.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md, section Requirements (R4)
- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, sections Epic map (E04 — Subagent watchdog), OKRs (OKR-3 and the false-alarm counter-metric), Invariants (INV-6), Deferred decisions and risks (OQ-3, OQ-4)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Capability map (E04 row: AD-15, 9), Explicitly deferred decisions (watchdog thresholds, status ask)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md (AD-25 reducer, AD-27 shim, AD-33 metrics, AD-35 doctor)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md (AD-38 transcript reading, AD-40 router)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md (AD-50 attention requests with `agentId`)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-subagent-watchdog/arch-epic-subagent-watchdog/arch-epic-subagent-watchdog.md (AD-61…AD-70), contract.yaml (API v1 E04 additions)
- spike — spikes/e04-probe/README.md (subagent hooks, trace growth, tool CPU, status ask reach); spikes/hook-probe/README.md (helper agents with no `SubagentStart`)
- requirements — docs/requirements.md (R2: detect hung, sleeping or stuck subagents)

## Notes

- Waits on epic-session-roster because: it needs E01's roster, hook ingress and process probe.
- Waits on epic-steer-and-launch because: the status ask is sent through E02's message router, and trace growth is read through E02's transcript adapter.
- Waits on epic-attention-and-approvals because: a subagent waiting for the user (an E03 request carrying its `agentId`) is not silent.
- Decision: 2026-12-02 — refined headless from the parent R4, the PRD E04 section, OKR-3, INV-6, spine AD-15 and the e04-probe spike; personal stakes, so no prd-epic and no ux-epic: the subagent tree, flag and false-alarm mark follow the E01 sidebar row and E02 panel pattern.
- Decision: 2026-12-02 — the epic stays buildable while OQ-E04-1 is open: the manual ask and the switchable automatic ask are both built, the default is the recommendation (automatic ask off) until the user answers.
- Decision: 2026-12-02 — stories adopt the arch-epic's suggested slicing S1–S4 verbatim (headless); stories 1 → 2 → 3 → 4 form one serial lane (shared `domain/watchdog`); cross-epic `after` follow the arch-epic table plus 1.6 (installer) for story 1. Each story adds its own `NNNN-e04-*.sql` migration, numbered at merge.
- Decision: 2026-12-02 — `plan_checkpoint` only on story 3 (the first message the hub sends without a user command; the user can answer OQ-E04-1 there); story 1 changes the installed hook block only by two async events, which cannot block a session (the shim exits 0 silently, INV-6), so it takes no checkpoint; story 4 is `hitl` for the user's manual acceptance.
- Decision: 2026-12-02 — architecture review findings applied to the arch-epic before slicing was final (headless): CPU attributed per tool by process start time, the open tool persisted across restarts, the ask only to a parent that is not busy (automatic: idle), one ask per episode for both origins, a per-subagent pause for the user, dedicated hook extractors, `watchdog*Ms` config keys with a 580 s flag guard.
- Check beyond criteria (risk high): before the gate, run the arch-epic e2e steps 2–5 against the dev core with thresholds lowered only by config and look at the sidebar marks by eye; then run one real PhpStorm session with a background subagent for a day at the default thresholds and read the log.
- Assumption: the watchdog watches subagents only; a silent main session is not flagged by E04 (the PRD's stuck noun is the subagent; a main agent's waits and idles are E01/E03 states).
- Open question: OQ-E04-1 (OQ-3; user decision 2026-12-01 "ask before it flags") — the e04-probe spike shows an ask cannot reach a stuck subagent or a parent blocked in a foreground subagent call, and a background subagent's parent answers from memory at the cost of a turn of the user's tokens; keep an automatic ask? Recommendation: automatic ask off by default, a one-click manual ask on a silent or flagged subagent, the automatic ask for background subagents only, switched on in config if the user wants it.
- Open question: OQ-4 thresholds — accept the start values (silent mark 6 min, flag 9 min, long-running 60 min, automatic ask 6 min and 20 a day when on) and set the false-alarm cap from the first week's reading? Recommendation: yes; tuned by the user from practice.
