# Pause status — overnight run of 2026-12-03/04 (temporary)

Temporary note: where the run stands and how to resume. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

Last updated 2026-12-04 01:15. The run ended before its 09:00 deadline: every remaining item waits on the user. The overnight guard is stopped.

## Where things are

- Branch `epic-session-roster` holds everything merged; nothing is pushed.
- Merged this run: FB-7 research, FB-8, 3.2, 3.3, 3.4, 4.3 (with FB-9), 4.4, 6.1a, 6.2, 6.5, FB-13, flaky-test fixes.
- Full verification of the merged tip (2026-12-04 00:14): `npm test` 1678 pass, `npm run e2e` 34/34 (E01, E02, E04). Gated vitest e2e: 85 of 88 passed; the 3 failures were in `held-hook.e2e.test.ts`, which passes after its fix (the whole gated suite was not rerun).
- The user's hub runs the build of 2026-12-03 22:59 (core restarted 23:41, schema 11). Database copy from before the restart: `~/.agent-hub/hub.db.before-0011-20261203-2341`.

## Stopped, waiting on the user

| Item | State |
|---|---|
| E06 6.3 Phone alerts without session content | plan written, waiting for the user's approval (item 2 below); branch `epic-remote-interfaces-and-mobile-app-s3`, worktree `.claude/worktrees/agent-ab99d3dcf1666ffa4`. 3.6 ended up with no migration, so renumber its 0013 to 0012; build it after 3.6 is merged |
| E03 3.6 Waits are measured and the E03 gate passes | code built and reviewed, plan status `blocked`, not merged: the auto-mode permission check denied `npm run e2e` to the agent, so the new E03 gate has never run (item 1). Branch `epic-attention-and-approvals-s6` at `9625e7a`, worktree `.claude/worktrees/agent-a4578d9b1283a4228`. `npm test` 1695 pass |

## Waiting on the user

1. 3.6: allow the e2e runs, or run them yourself: `cd .claude/worktrees/agent-a4578d9b1283a4228 && AGENT_HUB_RECORD=1 npm run e2e`. Then: fix what the first run shows, commit the `can-use-tool.json` fixture it writes, run the gated vitest e2e, set the plan to `built`, merge.
2. 6.3 plan: may Google see the hub's address (for example `https://desk.<tailnet>.ts.net`)? Chrome registers it with Google when alerts are turned on. Recommended: yes; if not, 6.3 is not built.
3. `node packages/cli/dist/main.js install`: `doctor` reports 2 FAIL, the installed `PermissionRequest` hook still has the old 30 s timeout instead of 24 h.
4. 4.4 manual acceptance: 8 items in its plan, including a one-hour run with `watchdogAutoAsk`.
5. 4.3: accept the three deviations in its plan (mainly: a parent counts as idle when its turn has ended); visual check of FB-9.
6. FB-7: manual PhpStorm check (`cd spikes/fb7-probe && ../e02-probe/clean-env.sh node holder-shim.mjs manual`) and two approvals: writing into `~/.claude-code-gui/cli-registry`, and using `release` for "Continue in hub" (reverses AD-42).
7. 3.6: manual check of `answer_tool` against a real PhpStorm session with `pluginAnswerFallback` on (off by default, D1 b).
8. 6.4: needs the Tailscale install; the on-phone checks of 6.2 are part of it.

## Known open technical items

- `WatchdogDomain` in-memory maps are never pruned (deferred from 4.1).
- `doctor` warns that no conversation is recorded for the installed Claude Code version (`conversation.sdk`).
- Fixed 2026-12-04: the E02 share step and `held-hook` criteria 2-4 failed now and then because of what the model chose to do (declined to share `/etc/hosts`; retried a denied command), not because of load.

## How to resume

1. `git switch epic-session-roster && git status`, then `uv run _bmad/method/scripts/tickets.py --project-root . next`.
2. Build each story in its own worktree from the tip and merge back with `--no-ff`; then build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run e2e`, and the gated vitest e2e with `--no-file-parallelism`.
3. After a merge, restart the user's core so it matches the rebuilt web client: `launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`.
4. Unattended runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` (see docs/environment.md).
