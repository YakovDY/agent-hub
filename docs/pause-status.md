# Pause status — overnight run of 2026-12-03/04 (temporary)

Temporary note: where the run stands and how to resume. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

Last updated 2026-12-03 23:50, run still going (deadline 2026-12-04 09:00).

## Where things are

- Branch `epic-session-roster` holds everything merged; nothing is pushed.
- Merged this run: FB-7 research, FB-8, 3.2, 3.3, 3.4, 4.3 (with FB-9), 4.4, 6.1a, 6.2, 6.5, FB-13, flaky-test fixes.
- Last full verification, on the tip before the 3.4 merge: `npm test` 1627 pass, `npm run e2e` 34/34 (E01, E02, E04), gated vitest e2e 83 pass. The 3.4 branch passed the same suites on its own (E01+E02 gate 25/25, gated e2e 88). The full run on the merged tip is in progress.
- The user's hub runs the build of 2026-12-03 22:59 (core restarted 23:41, schema 11). Database copy from before the restart: `~/.agent-hub/hub.db.before-0011-20261203-2341`.

## In progress

| Item | State |
|---|---|
| Full verification of the merged tip | running |
| E06 6.3 Phone alerts without session content | not started; planning starts after the usage window resets (00:50), then stops for the user's plan approval |
| E03 3.6 Waits are measured and the E03 gate passes | not started; build starts after the reset, manual acceptance is the user's |

## Waiting on the user

1. `node packages/cli/dist/main.js install`: `doctor` reports 2 FAIL, the installed `PermissionRequest` hook still has the old 30 s timeout instead of 24 h.
2. 4.4 manual acceptance: 8 items in its plan, including a one-hour run with `watchdogAutoAsk`.
3. 4.3: accept the three deviations in its plan (mainly: a parent counts as idle when its turn has ended); visual check of FB-9.
4. FB-7: manual PhpStorm check (`cd spikes/fb7-probe && ../e02-probe/clean-env.sh node holder-shim.mjs manual`) and two approvals: writing into `~/.claude-code-gui/cli-registry`, and using `release` for "Continue in hub" (reverses AD-42).
5. 3.6: manual check of `answer_tool` against a real PhpStorm session with `pluginAnswerFallback` on (off by default, D1 b).
6. 6.4: needs the Tailscale install; the on-phone checks of 6.2 are part of it.

## Known open technical items

- `WatchdogDomain` in-memory maps are never pruned (deferred from 4.1).
- `doctor` warns that no conversation is recorded for the installed Claude Code version (`conversation.sdk`).
- The E02 share step of `npm run e2e` failed once on the 6.2 branch and passed on rerun; cause not investigated.
- `held-hook.e2e.test.ts` failed twice on the FB-13 branch and passes on the merged tip; load from parallel runs is the likely cause, not proven.

## How to resume

1. `git switch epic-session-roster && git status`, then `uv run _bmad/method/scripts/tickets.py --project-root . next`.
2. Build each story in its own worktree from the tip and merge back with `--no-ff`; then build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run e2e`, and the gated vitest e2e with `--no-file-parallelism`.
3. After a merge, restart the user's core so it matches the rebuilt web client: `launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`.
4. Unattended runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` (see docs/environment.md).
