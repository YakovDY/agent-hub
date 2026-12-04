# Pause status — overnight run of 2026-12-03/04 (temporary)

Temporary note: where the run stands and how to resume. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

Last updated 2026-12-04 12:27. No run in progress; 6.3 starts in the evening when the user says so.

## Where things are

- Branch `epic-session-roster` holds everything merged; nothing is pushed.
- Merged this run: FB-7 research, FB-8, 3.2, 3.3, 3.4, 3.6, 4.3 (with FB-9), 4.4, 6.1a, 6.2, 6.5, FB-13, flaky-test fixes.
- Full verification of the merged tip (2026-12-04 12:27, same tree as the 3.6 branch): `npm test` 1695 pass, `npm run e2e` 45/45 (E01-E04), gated vitest e2e 88/88.
- The user's hub runs the tip with 3.6 (core restarted 2026-12-04 12:30, schema 11). Database copy from before the restart: `~/.agent-hub/hub.db.before-0011-20261203-2341`.

## Stopped, waiting on the user

| Item | State |
|---|---|
| E06 6.3 Phone alerts without session content | plan approved by the user on 2026-12-04, build postponed until the user starts it in the evening; branch `epic-remote-interfaces-and-mobile-app-s3`, worktree `.claude/worktrees/agent-ab99d3dcf1666ffa4`. 3.6 ended up with no migration, so renumber its 0013 to 0012; build it after 3.6 is merged |
| E03 3.6 Waits are measured and the E03 gate passes | built and merged; only the manual acceptance is left (the user) |

## Waiting on the user

1. 3.6 manual acceptance: the checklist in its plan (needs item 3 first).
2. 6.3: approved on 2026-12-04, including that Google may see the hub's address. Do not build it until the user says so (planned for the evening). Record the approval in the plan and `docs/decisions.md` when building starts.
3. `node packages/cli/dist/main.js install`: `doctor` reports 2 FAIL, the installed `PermissionRequest` hook still has the old 30 s timeout instead of 24 h.
4. 4.4 manual acceptance: 8 items in its plan, including a one-hour run with `watchdogAutoAsk`.
5. 4.3: accept the three deviations in its plan (mainly: a parent counts as idle when its turn has ended); visual check of FB-9.
6. FB-7: manual PhpStorm check (`cd spikes/fb7-probe && ../e02-probe/clean-env.sh node holder-shim.mjs manual`) and two approvals: writing into `~/.claude-code-gui/cli-registry`, and using `release` for "Continue in hub" (reverses AD-42).
7. 3.6: manual check of `answer_tool` against a real PhpStorm session with `pluginAnswerFallback` on (off by default, D1 b).
8. 6.4: needs the Tailscale install; the on-phone checks of 6.2 are part of it.

## Order for the evening of 2026-12-04 (the user's)

1. 6.3 (approved). 2. Meadow slimes: first shape variants for the user to choose from, once 6.3 is done (FB-14). 3. Overnight: the provider interface (FB-15).

## Known open technical items

- `WatchdogDomain` in-memory maps are never pruned (deferred from 4.1).
- `doctor` warns that no conversation is recorded for the installed Claude Code version (`conversation.sdk`).
- Fixed 2026-12-04: the E02 share step and `held-hook` criteria 2-4 failed now and then because of what the model chose to do (declined to share `/etc/hosts`; retried a denied command), not because of load.

## How to resume

1. `git switch epic-session-roster && git status`, then `uv run _bmad/method/scripts/tickets.py --project-root . next`.
2. Build each story in its own worktree from the tip and merge back with `--no-ff`; then build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run e2e`, and the gated vitest e2e with `--no-file-parallelism`.
3. After a merge, restart the user's core so it matches the rebuilt web client: `launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`.
4. Unattended runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` (see docs/environment.md).
