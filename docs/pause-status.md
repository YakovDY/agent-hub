# Pause status — handover of 2026-12-04, evening run (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- **The finished work of this run is on branch `fb-15-agent-providers` and is not merged.** It is in the worktree `.claude/worktrees/agent-ab99d3dcf1666ffa4`. The session was confined to that worktree, so it could not merge into `epic-session-roster` or restart the user's core. The branch contains all of `epic-session-roster` and merges without conflicts. Nothing is pushed.
- The user's hub still runs the previous build (schema 11).
- Verification at the tip (2026-12-04 21:20): `npm test` 1814 pass, gated vitest e2e 83/83, `npm run e2e` 45/45 (E01-E04).
- MVP: 32 of 33 stories are built. Left: 6.4.
- `.idea/vcs.xml` is modified by PhpStorm in the main checkout; it is not ours to commit.

## First step: merge and restart

In the main checkout, after checking that no request is open in the hub:

```
git merge --no-ff fb-15-agent-providers
npm ci && npm run build
launchctl kickstart -k gui/$(id -u)/local.agent-hub.core
node packages/cli/dist/main.js doctor
```

`npm ci` is needed: 6.3 adds `web-push`. The core migrates the database to schema 13 at start and saves copies as `~/.agent-hub/backup/hub-pre-0012.db` and `hub-pre-0013.db`. Remove the worktree and the merged branches afterwards.

## Built in this run

| Item | Plan |
|---|---|
| 6.3 phone alerts without session content | the story's plan in the E06 ticket folder |
| FB-16, FB-17 conversation: own scrolling, latest first, anchors, search; closes with its session | `plan-fb-16-17-conversation-view.md` |
| FB-15 agent providers, all three steps | `plan-fb-15-1…3-*.md`; guide in `docs/providers.md` |
| FB-14, first slime shapes | `tickets/epic-meadow-view/ux-slimes/slime-shapes-1.html` |

## Next work

1. FB-14: the user picks one of the four slime shapes (or sends corrections); then its animations, one set per status.
2. FB-18 (inactive projects), before E05.
3. E05 refinement: the rendering library (PixiJS proposed) is decided in its architecture, after research.
4. 6.4, once Tailscale is installed.

## Waiting on the user

1. The slime shape (1-4).
2. 6.3: turn "Alerts" on in Chrome on the Mac and send a test alert. This is the first delivery through Google's real service.
3. FB-16, FB-17: look at the new conversation view, also on the phone layout (`/m/`).
4. 3.6 manual acceptance: items 4-8 of the checklist in its plan, including `answer_tool` with `pluginAnswerFallback` on. The sign-off table is still empty.
5. 4.4 manual acceptance: 8 items in its plan, including a one-hour run with `watchdogAutoAsk`.
6. 4.3: accept the three deviations in its plan; visual check of FB-9.
7. FB-7: manual PhpStorm check (`cd spikes/fb7-probe && ../e02-probe/clean-env.sh node holder-shim.mjs manual`) and two approvals: writing into `~/.claude-code-gui/cli-registry`, and using `release` for "Continue in hub" (reverses AD-42).
8. 6.4: needs the Tailscale install; the on-phone checks of 6.2 and 6.3 are part of it.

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
