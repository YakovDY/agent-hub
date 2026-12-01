# Requirements

Hard gates (G) must all hold. Weighted requirements (R) score candidate solutions; weights sum to 100.

## Hard gates

- **G1 — Platform.** Runs on macOS with the Claude Code CLI, including sessions created by the PhpStorm plugin "Claude Code with GUI".
- **G2 — No third-party data path.** Session content (prompts, transcripts, tool output) never passes through or is stored on a third-party relay or service for monitoring or remote access — including Anthropic Remote Control. Remote access, local or global, only through a private tunnel authenticated by keys (e.g. self-hosted WireGuard on the user's static IP, or Tailscale) to the core hosted on this Mac; the hub never listens on a public port. Model inference traffic to the Anthropic API is the one accepted exception, because Claude Code needs it to work.
- **G3 — Client project footprint.** No changes to tracked (git) files in client projects. Local, untracked files (e.g. `.claude/settings.local.json`) may be added or changed for hub integration. User-level config (`~/.claude/`) may be changed.
- **G4 — Isolation.** No context, transcript or memory flows between sessions of different projects through the hub.

## Weighted requirements

| ID | Requirement | Weight |
|---|---|---|
| R1 | Auto-discover working sessions in hub-registered project directories, including subagents, without per-session manual steps | 20 |
| R5 | Highlight sessions that need attention (permission prompt, question, idle waiting, error) | 20 |
| R2 | Live activity per session and subagent; detect hung, sleeping or stuck subagents | 15 |
| R6 | Remote interfaces (another PC, the mobile app) reach all working sessions from anywhere, through a private tunnel only | 15 |
| R3 | Interact from any interface: follow the full conversation, send messages, answer questions, approve permissions | 15 |
| R4 | Launch a new agent scoped to a chosen registered project (working directory = project root, project rules loaded) | 10 |
| — | Ecosystem health of any adopted component | 5 |

The MVP's outcomes, invariants (INV-1…INV-6) and epic map refine these requirements: see the [initiative PRD](../_bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md).
