# Pause status — handover of 2026-12-04, evening run (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- Merged into `epic-session-roster` on 2026-12-05 and running in the user's core (schema 13, `doctor` 0 failures). The worktree and its branches are removed. Nothing is pushed.
- Verification at the tip (2026-12-04 21:20): `npm test` 1814 pass, gated vitest e2e 83/83, `npm run e2e` 45/45 (E01-E04).
- MVP: 32 of 33 stories are built. Left: 6.4.
- `.idea/vcs.xml` is modified by PhpStorm; it is not ours to commit.

## Built in this run

| Item | Plan |
|---|---|
| 6.3 phone alerts without session content | the story's plan in the E06 ticket folder |
| FB-16, FB-17 conversation: own scrolling, latest first, anchors, search; closes with its session | `plan-fb-16-17-conversation-view.md` |
| FB-15 agent providers, all three steps | `plan-fb-15-1…3-*.md`; guide in `docs/providers.md` |
| FB-14, first slime shapes | `tickets/epic-meadow-view/ux-slimes/slime-shapes-1.html` |

## Next work

1. FB-14: shapes chosen (all four selectable per project, dome default, 10% translucent); next the animations of every status.
2. FB-18 (inactive projects), before E05.
3. E05 refinement: the rendering library (PixiJS proposed) is decided in its architecture, after research.
4. 6.4, once Tailscale is installed.

## Accepted by the user

- 2026-12-05: FB-16, FB-17 (conversation view).
- 2026-12-06: 6.3 on the Mac (Chrome 158, installed app): push alerts arrive in Notification Center under Chrome's icon, and a tap opens the request in the agent-hub app. The on-phone check stays with 6.4.

## Waiting on the user

1. FB-3: look at the "Actions" groups and the hidden `<agent-message>` texts in the conversation (built 2026-12-05).
2. 3.6 manual acceptance: items 4-8 of the checklist in its plan, including `answer_tool` with `pluginAnswerFallback` on. The sign-off table is still empty.
3. 4.4 manual acceptance: 8 items in its plan, including a one-hour run with `watchdogAutoAsk`.
4. 4.3: accept the three deviations in its plan; visual check of FB-9.
5. FB-7: manual PhpStorm check (`cd spikes/fb7-probe && ../e02-probe/clean-env.sh node holder-shim.mjs manual`) and two approvals: writing into `~/.claude-code-gui/cli-registry`, and using `release` for "Continue in hub" (reverses AD-42).
6. 6.4: needs the Tailscale install; the on-phone checks of 6.2 and 6.3 are part of it.

## Known open technical items

- `WatchdogDomain` in-memory maps are never pruned (deferred from 4.1).
- Claude Code 2.1.336 is not in `supported-versions.json`, and `doctor` warns that no conversation is recorded for it (`conversation.sdk`).
- Provider plugins can only watch; the other parts come with the first real second agent.

## How to resume

1. `uv run _bmad/method/scripts/tickets.py --project-root . next`.
2. Start the session in the main checkout and do not `cd` into a worktree from the orchestrating session: it then stays confined there. Give subagents the worktree path instead.
3. Build each story in its own worktree from the tip and merge back with `--no-ff`; then build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run e2e`, and the gated vitest e2e with `--no-file-parallelism`.
4. Do not work around a permission denial: ask the user.
5. Unattended runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` with the deadline the user gives (see `docs/environment.md`).
