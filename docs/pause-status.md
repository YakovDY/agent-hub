# Pause status — handover of 2026-12-06 (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- Branch `epic-session-roster`, running in the user's core (schema 13, `doctor` 0 failures). Nothing is pushed.
- Verification at the tip (2026-12-06): `npm test` 1829 pass; `npm run e2e` 54/54 (with the new E06 gate module) on the 6.4 branch, which sat on the tip.
- MVP: all 33 stories are built. 6.4 merged and accepted 2026-12-06.
- Tailscale runs on the Mac, the Android phone and the Windows PC; `tailscale serve` maps the tailnet HTTPS name to 127.0.0.1:47800; `remoteOrigin` set, `trustForwardedHost: false`; doctor 0 failures.
- `.idea/vcs.xml` is modified by PhpStorm; it is not ours to commit.

## Accepted by the user

- 2026-12-05: FB-16, FB-17 (conversation view).
- 2026-12-06: 6.3 on the Mac (push alerts in Notification Center under Chrome's icon; a tap opens the request in the agent-hub app; the phone check stays with 6.4). FB-3 ("Actions" groups, hidden injected messages). 4.3 and its three deviations. 4.4 (all items, seen in everyday use). 3.6 (all items; item 7: metrics recorded, values not counted), so `pluginAnswerFallback` now defaults to on.
- 2026-12-06: FB-7 design and both decisions approved (`docs/decisions.md`).
- 2026-12-06: 6.4 manual acceptance passed (phone over mobile data, push with the app closed, Windows PC, revoke; 6.2 and 6.3 on the phone with it). U1–U6 in `spikes/e06-probe/README.md`. New feedback: FB-19, built and accepted the same day.

## In flight (night of 2026-12-06 → 07; overnight guard: stop 09:00, floor 40%)

- FB-7 part 2 "Continue in hub" via `release` merged (795b3ae); checks green (1999 unit tests; its branch ran e2e 54/54 and the gated Swttch suites); core restarted. AD-42 amended. Awaits the user's PhpStorm check with the FB-7 holder.
- `e05-s1` (branch `epic-meadow-view-s1`): E05 story 1 refined and planned up to its plan checkpoint (no code); needs the user's plan approval.
- Merged and running in the core: 6.4, FB-19 (accepted), FB-4/FB-6, FB-18, FB-7 holder, FB-5, FB-1, maintenance (Claude Code 2.1.337, watchdog prune), follow-ups (doctor Swttch version, run-e06 clean-up, plugin worker race). e2e 54/54 on the merged tree before FB-1 (FB-1 is web-only). DB backups: `~/.agent-hub/backup/hub.db.before-0015-20261206`, `hub.db.before-0016-20261207`.
- E05 planned (epic, arch AD-82…AD-98, 5 stories); research `_bmad-output/research-meadow-rendering/`. Animation picks recorded (FB-14); round 2 (appear, lift-and-carry, silent subagent) shared in the hub, waiting for picks.
- Awaiting the user's acceptance: FB-7 holder in PhpStorm, FB-4/FB-6, FB-18, FB-5, FB-1 (steps in `_bmad-output/initiative-agent-hub-mvp/plan-fb-*.md`). After the FB-7 check: add Swttch 0.39.4 to `supported-versions.json`. E01–E04 stories still in `review` in the ticket tree (E05 story 1 waits on that).
- User questions for E05 (recommendations in `docs/decisions.md` 2026-12-07): OQ-E05-1 phone meadow, OQ-E05-3 "stuck" for a main agent, OQ-E05-4 status prompt text, OQ-E05-5 waking an asleep agent.

## Next work, in order

1. **FB-7 story "Session host announces itself to Swttch"** (`spikes/fb7-probe/README.md`, section 5). Its first acceptance step is the manual PhpStorm check (`cd spikes/fb7-probe && ../e02-probe/clean-env.sh node holder-shim.mjs manual`, run from the repo root; the shim now creates `/tmp/fb7-sandbox` itself).
2. **FB-18** inactive projects, before E05.
3. **E05 Meadow**: FB-14 status animations (art loop with the user), then the epic's refinement and architecture (rendering library after research; PixiJS 8 proposed). The meadow is the hub's main screen with the sidebar beside it (decision 2026-12-06).
4. **UI polish pass**: FB-1 Ukrainian interface, FB-4 GitHub-flavoured Markdown, FB-6 HTML comments hidden, FB-5 readable titles.

## Waiting on the user

1. FB-15: acceptance of the provider interface (nothing visible changes; a look at `docs/providers.md` is enough).
2. (none: FB-19 is scheduled right after FB-7, user 2026-12-06)

## Known open technical items

- Swttch 0.39.4 is not in `supported-versions.json` (not verified on this Mac); `doctor` rightly warns about it.
- E01 gate step 10 "Core down" once saw one hook notice; cause unknown, the failure message now lists notice subtypes and keys.
- Provider plugins can only watch; the other parts come with the first real second agent.
- Story 4.3: the automatic ask relies on hook order (a late async `Stop` could let an ask land at the next tool round).

## How to resume

1. `uv run _bmad/method/scripts/tickets.py --project-root . next`.
2. Start the session in the main checkout and do not `cd` into a worktree from the orchestrating session: it then stays confined there. Give subagents the worktree path instead.
3. Build each story in its own worktree from the tip and merge back with `--no-ff`; then build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run e2e`, and the gated vitest e2e with `--no-file-parallelism`.
4. Do not work around a permission denial: ask the user.
5. Unattended runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` with the deadline the user gives (see `docs/environment.md`).
