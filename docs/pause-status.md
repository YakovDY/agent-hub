# Pause status — handover of 2026-12-09, late evening (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- **`main` holds the MVP** (merge 234f0ab, 2026-12-10, after build, typecheck, biome, contract, `npm test` 2474, golden, `npm run e2e` 54/54 and vitest e2e 97/97). Work continues on the integration branch **`post-mvp`** (from `main`); story branches come from `post-mvp` and merge back with `--no-ff`; `post-mvp` merges into `main` after the full gate (AGENTS.md). Nothing is pushed (no remote).
- The user's core runs from this checkout's `dist/`; `doctor` 0 failures. Claude Code 2.1.341 supported.
- Tailscale on the Mac, the Android phone and the Windows PC; hub on HTTPS port 47843. The phone still has no push subscription.

## Waiting on the user

1. A look at FB-39 (side choice now in "Вигляд"), FB-40 (question dialog), FB-42 (marks in the results list); FB-34.
2. FB-36: close it? (the probe shows failing Bash commands already arrive as `PostToolUseFailure`; the user saw the flinch).
3. FB-49: the go to start the technical design.

## Next work, in order

1. **FB-50** per-project idle and noise settings (ignored subfolders, auto-sweep of asleep sessions after N — default 24 h, collapsed "Сплячі (N)" group), building now.
2. **FB-49** full provider plugins with Claude as a plugin: technical design first, on the user's go.
3. **FB-46** app optimisation (future plan).

## Known open technical items

- E01 gate step 10 "Core down" once saw one hook notice; on 2.1.339 the cause was `commands_changed` (its command list contains `/hooks`), now excluded.
- Provider plugins can only watch; the other parts come with the first real second agent.
- Story 4.3: the automatic ask relies on hook order (a late async `Stop` could let an ask land at the next tool round).
- FB-24 review lows: core shutdown does not abort a listing run in flight explicitly; a pasted `/path` with no space triggers one listing per cwd per 10 min.
- FB-26 review lows: a turn ending while its conversation is open blinks the dot for under a second; a marker set by a core restart carries the restart time; poll-only sessions get a marker per working→idle flap.

## How to resume

1. `uv run _bmad/method/scripts/tickets.py --project-root . next`.
2. Start the session in the main checkout and do not `cd` into a worktree from the orchestrating session. Give subagents the worktree path instead.
3. Build each story in its own worktree from the tip and merge back with `--no-ff`; then build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run e2e`, and the gated vitest e2e (`AGENT_HUB_E2E=1 npx vitest run e2e/src --no-file-parallelism`).
4. After merging core changes restart the user's core: `launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`, then `node packages/cli/dist/main.js doctor`.
5. Do not work around a permission denial: ask the user.
6. Unattended runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` with the deadline the user gives (see `docs/environment.md`).
