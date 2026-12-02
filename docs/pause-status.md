# Pause status — work stopped 2026-12-02 (temporary)

Temporary note: where the build stopped and how to resume it. Delete this file once work resumes and the items below are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- Branch `epic-session-roster` (holds every merged epic so far), last commit `9ab1abb`, working tree clean. Nothing is pushed.
- Tests on that tip at the last merge (`ece2ef0`): 1121 unit tests pass, 43 gated real-`claude` e2e pass. A few spawned-core tests flake under full parallel load (port collisions); each passes alone.
- The user's machine: the hub is installed (`agent-hub install`, LaunchAgent `local.agent-hub.core`), Chrome is paired. `caffeinate` and the overnight heartbeat are stopped.

## Status by epic

| Epic | Built and merged | Not done |
|---|---|---|
| E01 Session roster | 1.1–1.11 (all); manual acceptance passed 2026-12-02 | — (close the epic through the PO when convenient) |
| E02 Steer & launch | 2.1, 2.2, 2.3, 2.4, 2.6 | **2.5** interrupted (see below); **2.7** gate + manual acceptance (hitl) |
| E03 Attention & approvals | 3.1, 3.5 | **3.2** waits for the user's plan approval; 3.3; **3.4** (plan checkpoint: first use of `answer_tool`); 3.6 gate + manual acceptance (hitl) |
| E04 Subagent watchdog | — | planned 2026-12-02 on branch `plan-e04` (refined, e04-probe spike, arch-epic AD-61…AD-70, stories 4.1–4.4); not merged; OQ-E04-1 (automatic status ask) and OQ-4 (thresholds) wait for the user; 4.3 has a plan checkpoint, 4.4 is hitl |
| E05 Meadow view | — | later (outside the MVP estimate) |
| E06 Remote & mobile | — | not planned yet; needs Tailscale installed by the user |

## Where the work stopped

- **E02 story 2.5** "Steer PhpStorm sessions through the plugin" was stopped by the user mid-run. Its worktree `.claude/worktrees/agent-a959bfcbf26059dd4` (branch `epic-steer-and-launch-s5`, base `ece2ef0`) holds the plan with `status: in-progress` and 16 uncommitted changed files; nothing of it is committed or merged. Resume by running `bmad-build-auto` on `ticket 2.5` inside that worktree (it continues at the implement step), or delete the worktree and branch and start the story again from the current tip.
- Next after 2.5: 2.7 (E02 gate). E03 continues once the user approves 3.2.

## Waiting on the user

1. Approve E03 story 3.2 (held `PermissionRequest` hook for PhpStorm and terminal prompts; changes the installed hook block). Later approve 3.4.
2. Answer: may `AGENTS.md` say that a session continued from history starts in its recorded working directory (a folder inside the project), not always at the project root?
3. Manual acceptances to come: E02 (story 2.7), E03 (story 3.6).

## Also pending (architect / PO)

- Backlog items FB-1…FB-5 in `docs/backlog.md` (Ukrainian UI, Attention for PhpStorm prompts, grouped tool events, full Markdown, readable session titles): build only after the user says to continue, at each item's trigger.
- Test infrastructure: move spawned-core tests to OS-assigned ports to end the port-collision flakes.
- Doctor's hook field census gets last-seen times (decided 2026-12-02, owner E02 story 2.7).
- Housekeeping: the merged story worktrees under `.claude/worktrees/` and their `epic-*-s<n>`, `plan-e02`, `plan-e03` branches can be removed (all merged except `epic-steer-and-launch-s5`).

## How to resume

1. `git switch epic-session-roster && git status` (clean), `uv run _bmad/method/scripts/tickets.py --project-root . next`.
2. Finish 2.5 in its worktree, merge it into `epic-session-roster` (union-resolve `docs/decisions.md`, renumber any migration that clashes, then `npm ci`, build, typecheck, `npx biome check .`, `AGENT_HUB_TEST_PORT_OFFSETS=2000-2099 npm test`, gated e2e with `--no-file-parallelism`).
3. Start ready stories each in its own worktree with a distinct port-offset range; stop at plan checkpoints and `hitl` stories for the user.

## Estimate of remaining work (2026-12-02)

About 19–20 stories plus the E04 and E06 planning runs: roughly 15–20 hours of build time, 4–5 usage-limit windows, realistically 3–5 calendar days with the user's approvals and acceptances (about 3–4 hours of the user's time in total). E05 Meadow adds about a day if taken up.
