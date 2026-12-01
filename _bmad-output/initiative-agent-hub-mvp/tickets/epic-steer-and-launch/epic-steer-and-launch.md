---
type: epic
title: "Steer & launch"
parent: initiative-agent-hub-mvp
covers: [R2]
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - docs/decisions.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/contract.yaml
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml
after: []
refined: true
risk: high
---

# Steer & launch

## Description

E02: the user works with agents from the hub instead of PhpStorm — the full conversation stream of any session, sending messages, interrupting, the artifacts an agent shares, launching an agent in a registered project, and continuing a session from history. Scope comes from the [PRD epic map](../../prd-agent-hub-mvp/prd-agent-hub-mvp.md#e02--steer--launch) and the [architecture spine](../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md#capability-map) (AD-2, 7, 9, 14, 20); it builds on E01's core, API v1, store, hook shim, installer and history list. The final [E02 arch-epic](arch-epic-steer-and-launch/arch-epic-steer-and-launch.md) and its [contract](arch-epic-steer-and-launch/contract.yaml) settle the spine's deferred rows from the [e02-probe spike](../../../../spikes/e02-probe/README.md) and bind every story.

## Outcome

The user steers and starts agents in any registered project from the hub without opening PhpStorm (moves OKR-1).

## Requirements

- R1 (parent R2; PRD Shared nouns: Conversation; AD-7): Conversation — the user opens any roster or history session and follows its full conversation (user and assistant text, thinking marker, tool calls with result summaries, subagent links, system notices), updated live while it is open. Met when a session's conversation in the hub matches its transcript and a new message shows within 5 s (OKR-4 Passable).
- R2 (parent R2; PRD E02; AD-9, AD-20): Send message — the user sends a typed message to a live session the hub can reach (hub-hosted through its session host, plugin-held through the plugin route); a session the hub cannot reach gets a stated reason; a message to an asleep session is a continue request (R5). Met when a message sent from the hub starts a turn in a hub-hosted session and shows in its conversation, and a terminal session gets `unsupported` with a reason.
- R3 (parent R2; PRD E02; AD-9): Interrupt — the user interrupts the running turn of a reachable live session; the session stops working and accepts the next message. Met when an interrupted hub-hosted session leaves `working` within 5 s and answers a following message.
- R4 (parent R2; PRD E02 saved note 1; AD-2; UQ-5): Launch — the user launches an agent with a first prompt in a registered project; it runs in a detached session host with its working directory at the project root and the project's own settings and CLAUDE.md, keeps running when the core stops, and appears in the roster as hub-launched and hub-held. Met when a launched agent answers from its project's CLAUDE.md, shows in the roster within 5 s, and finishes its turn while the core is stopped.
- R5 (parent R2; PRD E02 saved note 2, UJ-1 step 6; AD-2, AD-9, AD-26): Continue from history — the user continues an asleep or ended session from history, or by messaging it, only when no live holder exists; a new session host resumes the same conversation; a plugin-origin session continued in the hub carries a warning not to continue it in PhpStorm at the same time. Met when a session continued from history keeps its `sessionId` and prior conversation and a session with a live holder is refused.
- R6 (parent R2; PRD Scope: shared artifacts, OQ-2; AD-14): Shared artifacts — an agent shares a file for review through the hub tool; the hub lists each session's shared artifacts and the user opens one; only files inside the session's project are accepted; nothing is written into client projects. Met when an artifact shared by a hub-launched agent opens in the hub and a share of a file outside its project is refused.
- R7 (parent R2; AD-14, E01 AD-28; UQ-3): Install the share tool — the user-run installer adds the user-scope MCP server `agent-hub` and its allow rule beside the E01 hook block, and uninstall removes them. Met when install then uninstall restore the user config exactly and the tool runs without a permission prompt while installed.
- R8 (parent R2; PRD OKR-1; AD-22): Answer-origin instrumentation — the core records the origin (hub or elsewhere) and time of every message, interrupt, launch and continue. Met when the weekly read shows the share of messages given in the hub.
- R9 (parent R2; spine Structural seed: pre-ship gates; E01 AD-35): Drift check — doctor adds checks for the signals E02 relies on (SDK conversation message shapes, the session-host protocol version, the plugin's `send_message` and `interrupt` capabilities, the share tool's registration). Met when doctor passes on the installed versions and reports a renamed SDK message field as drift.

## Constraints

- C1 (AD-2): Hub-launched and continued agents run in one detached session host per session (Agent SDK `query()` with streaming input, the installed `claude` binary, `settingSources` user + project + local, the `claude_code` preset), serving a Unix socket under `~/.agent-hub/hosts/`; the host has no dependency on the core and exits when its agent ends; never `claude --bg` or the plugin's `start_session`.
- C2 (AD-7): Only `adapters/transcript` reads session data, through the SDK session functions, mapping to the hub's `ConversationItem` model with `unrecognized` for unknown shapes; direct JSONL parsing only inside it as a tested fallback.
- C3 (AD-9): Every message, interrupt and continue goes through `actuators/message-router`, which picks the channel from the session's holder; no keystroke injection, no inbox socket; automatic messages only to live, non-asleep sessions.
- C4 (AD-14): Artifacts are shared only through `share_artifact` on the user-scope MCP server `agent-hub`; the core records a share from its `PostToolUse` hook, accepts only realpaths inside the calling session's registered root, and stores an index, never file copies.
- C5 (AD-20): No core command takes a source and a target session; every content read is scoped to one session; messages carry only what the user typed.
- C6 (AD-8): The plugin route is an enhancer used only for actions `capabilities` lists; the hub never writes to a CLI a live plugin backend holds except through that route.
- C7 (AD-5, E01 AD-27): New hook events go only into `packages/hook-shim/events.json` and the ingress whitelist; no hooks of E02's own.
- C8 (AD-11, AD-12): API v1 grows only additively and every route needs a paired-device token.
- C9 (AD-18): The store never holds message text, tool input or output, or file contents; conversation content lives in core memory only while a view is open.
- C10 (INV-6, AD-17): A reconcile reconnects to live hosts but never launches, resumes or messages; hosts keep their agents running while the core is away.
- C11 (AD-22): OKR numbers come only from `domain/metrics`.
- C12 (spine AI and probabilistic boundaries): Conversation text, tool input, artifact names and contents are rendered as text (Markdown without raw HTML, links not auto-followed).
- C13 (E01 AD-24…AD-36, E01 contract.yaml): E01's decisions, store, API and transition table bind E02, which extends them additively.
- C14 (parent C1–C7): The initiative's constraints bind E02.
- C15 (AGENTS.md conventions): Every agent the hub launches runs the `claude` CLI with its working directory at the target project's root; no session's transcript, memory or context is passed into another.
- C16 (E02 arch-epic AD-37…AD-49, contract.yaml): the E02 arch-epic's router table, host protocol, reducer rows HL1–HL6, conversation model, artifact rules, schema and API additions bind every story.

## Done when

- The user launches an agent in a registered project from the hub, follows its whole conversation, sends it a message and reviews an artifact it shared, all without PhpStorm (PRD E02).
- An interrupt stops a working hub-hosted session; a session continued from history keeps its conversation; a hub-launched agent keeps working through a core restart and the hub reconnects to it (INV-6).
- Conversation changes and launches reach the hub within 5 s (OKR-4 Passable).
- Answer origin for messages is recorded by the core and readable weekly (OKR-1, AD-22).
- Install then uninstall restore the user config, and no registered project's `git status` changes.
- All of the above pass as a scripted end-to-end check on this Mac in agent-hub's own sandbox folder, with doctor passing on the installed versions.

## Boundaries

- Belongs to E01: the roster, the core interface, pairing, the store, the hook shim and the session history list.
- Belongs to E03: highlighting waits and answering permission prompts and questions; E02 forwards hub-hosted requests and provides the conversation view E03 answers questions in.
- Belongs to E04: the subagent tree and watchdog; E02 shows subagent links in the conversation only.
- Out: listing every file an agent changed; only shared artifacts are shown.
- Out: making hub-launched agents visible in PhpStorm (UQ-5).
- Out: messaging terminal or `--bg` sessions the user started (spine deferred row; unsupported unless the user asks).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md, section Requirements (R2)
- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, section Epic map (E02 — Steer & launch, incl. Saved for this epic), Journeys (UJ-1)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Capability map (E02 row: AD-2, 7, 9, 14, 20), Explicitly deferred decisions (E02 arch-epic rows)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md (AD-24…AD-36), contract.yaml (API v1 baseline)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md (AD-37…AD-49), contract.yaml (API v1 E02 additions, session-host protocol)
- spike — spikes/e02-probe/README.md (session host, session reading, MCP attribution, plugin route, second writer)

## Notes

- Assumption: the conversation view covers sessions of every origin read through the transcript adapter; sessions not live are read-only until continued.
- Assumption: launch starts at the registered project root with a first prompt; the permission mode defaults to the user's settings unless picked in the launch form.
- Assumption: permission prompts and `AskUserQuestion` of hub-hosted sessions are forwarded by the host and shown as waiting in E02; answering them in the hub is E03; until then the user can interrupt.
- Assumption: messaging terminal or `--bg` sessions the user started stays unsupported.
- Assumption: the artifact viewer shows Markdown and text as safe text, images inline, and other types as a download, with a size cap set by the arch-epic.
- Assumption: an elsewhere-origin message for OKR-1 is a `UserPromptSubmit` seen for a session without a matching hub-sent message.
- Assumption: no ux-epic (personal stakes); the conversation view is a panel beside the E01 sidebar.
- Decision: 2026-12-01 — stories are sliced only after the E02 arch-epic settles the spine's deferred rows owned by E02, using the e02-probe spike.
- Decision: 2026-12-01 — stories adopt the arch-epic's suggested slicing S1–S7 verbatim (headless run); E02 stories name the E01 stories they need in `after`.
- Decision: 2026-12-01 — no closing end-to-end story beyond story 7, which carries the epic's gate as E01 story 11 does.
- Decision: 2026-12-01 — stories 3, 4 and 5 form one serial lane (3 → 4 → 5) because they edit the same router `steer` rules and reducer rows; story 6 waits on stories 2 and 3 (its share check needs a hub-launched agent, and it edits the installer after story 3's plist change) and may run beside 4 and 5. Each story adds its own `NNNN-e02-*.sql` migration, numbered at merge (validation finding, headless call).
- Decision: 2026-12-01 — the user allowed a plugin-route `send_message` test at E02 start, limited to agent-hub's own PhpStorm sessions (UQ-4); hub-launched agents run in the session host and are not visible in PhpStorm (UQ-5).
- Waits on epic-session-roster because: it needs E01's roster, core interface (API v1, pairing), store, hook shim (the share tool's `PostToolUse` hook), installer (E02 adds the MCP server to it) and session history list.
