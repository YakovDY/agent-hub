# Pause status — handover of 2026-12-09, evening (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- Branch `epic-session-roster` (tip a9b2bc7 + this file), running in the user's core (restarted 2026-12-09 ~17:10); `doctor` 0 failures. Nothing is pushed.
- Verification at the tip: build, typecheck, biome, contract check, `npm test` 2219 pass (twice), `meadow:golden --check` no drift, `meadow:bench` pass (500 + 500). Last real-`claude` e2e: `npm run e2e` 54/54 and vitest e2e 86/86 after FB-24 (later merges are web-only or tests).
- Tailscale on the Mac, the Android phone and the Windows PC; hub on HTTPS port 47843. The phone still has no push subscription (alerts not turned on again).
- `.idea/vcs.xml` is modified by PhpStorm; it is not ours to commit.

## Built on 2026-12-09

Accepted or looked at by the user: UI compaction FB-20/22/23/25 (accepted), FB-26 (accepted), FB-24 and FB-28 (worked; fixes built: FB-29 toggle, "Десктоп:" toggle in the title row, readable autocomplete list), E05 S1a (looked at). Awaiting a look: FB-27, FB-29 and the FB-24/FB-28 fixes, E05 S1b, E05 story 2 (selection, subagents, unseen dot), FB-30 part 1 (smooth movement, half-size Z, which states move, end on removal), FB-21.

Also built: Claude Code 2.1.339 support; FB-24 skill autocomplete (listing run allowed by the user); FB-28 layout switch; animation rounds 3 (appear from a puddle / from a cloud) and 4 (walk takes, half-size Z, search on the move), shared in the hub for picks; E05 story 3 refined and planned (plan checkpoint).

## Waiting on the user

1. **Picks:** one take of each appear variant (round 3: puddle 1–3, cloud 1–3) and one walk take (round 4: hop, creep, bounce).
2. **E05 story 3 plan checkpoint** (`_bmad-output/.../tickets/story-pick-up-shake-and-slam-to-ask-for-status-plan.md`), recommendations in brackets: S key as a keyboard nudge [yes]; round-1 lift stand-ins now, round-2 picks in story 5 [yes]; slam = fast downward throw only [yes]; a carried slime stays where dropped [yes]. One build with a stop rule (orchestrator).
3. A look at the items above; turn alerts on again on the phone.

## Next work, in order

1. **E05 story 3** build after the checkpoint answers (Sonnet, one Opus review).
2. **FB-30 part 2:** the picked walk cycle for moving slimes (idle wander, search hops), after the user's pick.
3. **E05 story 4** "Meadow settings and project shapes" and **story 5** "Chosen animations and the E05 gate" (refine and plan each; story 5 wires the appear/lift picks, the tool-error flash, the 2–4 min idle alternation; its gate is a HITL checkpoint).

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
