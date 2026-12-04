# Pause status — handover of 2026-12-04 (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- Branch `epic-session-roster` holds everything merged; nothing is pushed. Nothing runs in the background and the overnight guard is off.
- MVP: 31 of 33 stories are built and merged. Left: 6.3 and 6.4. E05 (meadow) is planned next, outside the MVP.
- Last full verification (2026-12-04 12:27; only docs changed since): `npm test` 1695 pass, `npm run e2e` 45/45 (E01-E04), gated vitest e2e 88/88.
- The user's hub runs that build (schema 11). `agent-hub install` was re-run by the user; `doctor` has 0 failures. Database copy from before migration 0011: `~/.agent-hub/hub.db.before-0011-20261203-2341`.
- `.idea/vcs.xml` is modified by PhpStorm (it added the e2e sandbox repos); it is not ours to commit.

## Next work, in the user's order

Start only when the user says so (planned for the evening of 2026-12-04).

1. **6.3 Phone alerts without session content.** The user approved the plan on 2026-12-04, including that Google may see the hub's address. Worktree `.claude/worktrees/agent-ab99d3dcf1666ffa4`, branch `epic-remote-interfaces-and-mobile-app-s3` at `4abff41` (plan only, no code). Before building: merge `epic-session-roster` into it, use migration **0012** (the plan says 0013, but 3.6 added none), and record the approval in the plan and `docs/decisions.md`.
2. **Meadow slimes (FB-14).** Once 6.3 is done, show the first 3-4 shape variants, animated and numbered on one page, for the user to choose from. E05 itself is not refined yet; the rendering library (PixiJS proposed) is decided in its architecture, after research.
3. **Provider interface (FB-15)**, overnight, after 6.3 is merged. Brief: `_bmad-output/initiative-agent-hub-mvp/brief-agent-providers.md`.

Waiting in `docs/backlog.md`, not in the order above yet: FB-16 (a removed session's conversation stays open; small, take it along with the first web client change), FB-17 (conversation scrolling, latest message first, anchors, search) and FB-18 (inactive projects).

## Waiting on the user

1. 3.6 manual acceptance, the checklist in its plan: the user tried the PhpStorm checks (items 1-3) on 2026-12-04 and reported that they work; the hub's records show hub answers to two permissions and one question. Items 4-8 are open, including `answer_tool` with `pluginAnswerFallback` on. The sign-off table is still empty.
2. 4.4 manual acceptance: 8 items in its plan, including a one-hour run with `watchdogAutoAsk`.
3. 4.3: accept the three deviations in its plan (mainly: a parent counts as idle when its turn has ended); visual check of FB-9.
4. FB-7: manual PhpStorm check (`cd spikes/fb7-probe && ../e02-probe/clean-env.sh node holder-shim.mjs manual`) and two approvals: writing into `~/.claude-code-gui/cli-registry`, and using `release` for "Continue in hub" (reverses AD-42).
5. 6.4: needs the Tailscale install; the on-phone checks of 6.2 are part of it.

## Known open technical items

- `WatchdogDomain` in-memory maps are never pruned (deferred from 4.1).
- Claude Code 2.1.336 is not in `supported-versions.json`, and `doctor` warns that no conversation is recorded for it (`conversation.sdk`).
- Real-model e2e steps must not depend on what the model chooses to do; two flakes came from that (commit `fd85d95`).

## How to resume

1. `git switch epic-session-roster && git status`, then `uv run _bmad/method/scripts/tickets.py --project-root . next`.
2. Build each story in its own worktree from the tip and merge back with `--no-ff`; then build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run e2e`, and the gated vitest e2e with `--no-file-parallelism`.
3. After a merge and build, restart the user's core: the web client is served from the new build at once, and an old core does not know its new commands (`launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`). Check for open prompts first, and back up `~/.agent-hub/hub.db` when a migration is new.
4. Orchestrating agents were cut off after 30-40 minutes: have them commit WIP after each phase, and finish with a fresh agent.
5. The auto-mode permission check denied `npm run e2e` to a subagent (3.6) and denied launching the 6.3 build agent once, at 12:02, after the 09:00 deadline ("Undermining Oversight"). Do not work around a denial: ask the user. They allowed the 3.6 e2e run, and it passed.
6. Unattended runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` with the deadline the user gives (see docs/environment.md).
