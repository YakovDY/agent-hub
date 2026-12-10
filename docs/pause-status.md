# Pause status — handover of 2026-12-09, late evening (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- Branch `epic-session-roster` (latest tip + this file), running in the user's core (restarted 2026-12-09 evening); `doctor` 0 failures. Nothing is pushed.
- Verification at the tip: build, typecheck, biome, contract check, `npm test` 2352 pass, `meadow:golden --check` no drift, `npm run e2e` 54/54, vitest e2e 86/86. Never edit tracked files while an e2e runs (step E04 "git status unchanged" fails), and never run two e2e suites at once (E01 step 6 sees extra rows).
- Tailscale on the Mac, the Android phone and the Windows PC; hub on HTTPS port 47843. The phone still has no push subscription.
- `.idea/vcs.xml` may be modified by PhpStorm; it is not ours to commit.

## Built on 2026-12-09

- FB-34 (2026-12-10): sessions that ended without ever getting a prompt (PhpStorm plugin probes, e2e sandbox runs) are hidden; migration 0019; 7 ghost rows removed at the restart.
- E05 meadow complete: S1a, S1b, stories 2–5, FB-30 parts 1–2 (smooth movement, half-size Z, which states move, end on removal, walk hop+creep), FB-31 (one shared field, no project regions), story 5 follow-ups, FB-33 (hover a slime → its sidebar row highlights and scrolls into view). Stories 2 and 3 accepted; story 4 and 5 and story 1 await the manual acceptance.
- Earlier today: FB-27, 2.1.339 support, UI compaction FB-20/22/23/25, FB-26, FB-24, FB-28, FB-29 (all accepted except FB-27 not yet looked at), art rounds 3–5 with picks.

## Waiting on the user

1. A look at the 2026-12-10 builds: FB-36 not yet; FB-38 think cycle, FB-39 sidebar drag and side, FB-40 question dialog, FB-41 project rows, FB-42 sticky search, FB-43 three themes (Settings → "Вигляд"), FB-45 launch-form autocomplete, FB-47 meadow freeze while resizing. FB-37 accepted.
2. FB-27, FB-21 looks; phone alerts.

## Next work, in order

1. **FB-35 faster, cheaper test runs** (haiku everywhere in e2e, suites mapped to changes, load-proof tests) — first, it cuts the cost of everything below.
2. **Claude Code 2.1.341 support** (auto-updated 2026-12-10; record fixtures on haiku, e2e).
3. **FB-36** tool-error flinch for failed Bash commands (spike on the `PostToolUse` payload, then the fix).
4. **FB-46** app optimisation (future plan; meadow on/off, memory diet, memory check).
5. Then: merge `epic-session-roster` into `main` (after the user's go) and plan what comes after the MVP.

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
