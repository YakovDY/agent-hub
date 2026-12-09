# Pause status — handover of 2026-12-09 (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- Branch `epic-session-roster` (tip 5c86d69 + this file), running in the user's core (restarted 2026-12-09 ~11:10, store migration 0017 applied); `doctor` 0 failures, 2 usual warnings (`StopFailure` and subagent `finished` not observed). Nothing is pushed.
- Verification at the tip (2026-12-09): build, typecheck, biome, contract check, `npm test` 2062 pass, `npm run e2e` 54/54, gated vitest e2e 85/85 (run before the FB-26 merge; the gate e2e ran again after it). Known flake under machine load: `agents-poller/poller.test.ts` "/usr/bin/time" can time out at 5 s; it passes alone.
- MVP: E01–E04 and E06 stories are done in the ticket tree (accepted 2026-12-07); E05 has 5 planned stories, story 1 plan approved.
- Tailscale on the Mac, the Android phone and the Windows PC; hub on **HTTPS port 47843** (`docs/decisions.md` 2026-12-08). Both remote devices re-paired on 2026-12-08 17:30–17:33 at the new port; no older remote device records remain, so nothing to revoke. The phone has **no push subscription** yet (alerts not turned on again).
- `.idea/vcs.xml` is modified by PhpStorm; it is not ours to commit.

## Built on 2026-12-09 (awaiting the user's look)

- **FB-27** false empty question for an idle PhpStorm session: a main-agent `Stop`/`StopFailure` makes a later poll `input needed` the idle prompt (roster `idle`, no poll-only question, an open one resolves `gone`).
- **Claude Code 2.1.339 supported**: fixtures recorded, e2e 54/54 on it; new stream-only `system/commands_changed` message (harness check excludes it).
- **UI compaction FB-20, FB-22, FB-23, FB-25**: `DropButton` for project and session actions, two-row conversation header with an "Інструменти" panel, compact permission card ("Дозволити / Дозволити (All) / Відхилити / Пояснити…"; suggestions gain `scope`/`subject`, additive API v1), hub notices as dismissible toasts. One Opus review pass; its two medium findings fixed. Not checked in a real browser yet: the user's look is the check.
- **FB-26** unseen-update marker: project-colour dot before the status in the sidebar and `/m/` lists; core seen state per session (migration 0017, command `sessions.markSeen`), cleared by viewing the conversation in a visible hub page or sending from the hub. The meadow dot stays in E05 story 2.
- **FB-24 spike** (`spikes/fb24-probe/README.md`): hosted sessions get the command list with descriptions from the SDK (`supportedCommands()`, refreshed by `commands_changed`); Swttch exposes none; a no-prompt SDK `query()` at the session's cwd lists commands in ~0.2 s with no tokens.

## Waiting on the user

1. **FB-24 decision:** may the hub briefly run `claude` (SDK, no prompt, no tokens) in a PhpStorm or terminal session's project folder to read its skill list? It fires that project's `SessionStart` hooks; the hub would ignore that run in its roster. Recommended: yes. Otherwise PhpStorm/terminal sessions only get the last list seen from a hub-hosted session of the same folder, or none.
2. Turn alerts on again in the phone app (no push subscription since the re-pair).
3. A look at FB-27, FB-20/22/23/25 and FB-26 in the hub; FB-21 (multi-line message) still awaits a look.
4. The status prompt text adopted with a small addition (see `docs/decisions.md` 2026-12-07): the user may change it.

## Next work, in order

1. **FB-24 skill autocomplete** after the user's answer (design from the spike: `GET` command list per session, `session.commands.changed` event, memory-only cache, never stored or logged).
2. **E05 S1a "The meadow on the main screen"**, then **S1b "Status animations without flicker"** (`.claude/worktrees/e05-s1`, branch `epic-meadow-view-s1`; plan approved; merge the tip into the branch first). Oversized: one story per run.
3. **Animation round 3** (art, small): appear variant 1 reworked as a slime gathering from a puddle at ground level; appear variant 2 with a cloud that fades in and drops the slime. Share GIFs in the hub for picks.
4. Then E05 stories 2–5 (refine and plan each; story 2 also carries the FB-26 meadow dot; S5 wires the picked variants, the tool-error flash, the 2–4 min idle alternation, "selected = awake" and asleep 10–30 s after the conversation closes).

## Known open technical items

- E01 gate step 10 "Core down" once saw one hook notice; on 2.1.339 the cause was `commands_changed` (its command list contains `/hooks`), now excluded.
- Provider plugins can only watch; the other parts come with the first real second agent.
- Story 4.3: the automatic ask relies on hook order (a late async `Stop` could let an ask land at the next tool round).
- FB-26 review lows: a turn ending while its conversation is open blinks the dot for under a second; a marker set by a core restart carries the restart time; poll-only sessions get a marker per working→idle flap.

## How to resume

1. `uv run _bmad/method/scripts/tickets.py --project-root . next`.
2. Start the session in the main checkout and do not `cd` into a worktree from the orchestrating session. Give subagents the worktree path instead.
3. Build each story in its own worktree from the tip and merge back with `--no-ff`; then build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run e2e`, and the gated vitest e2e (`AGENT_HUB_E2E=1 npx vitest run e2e/src --no-file-parallelism`).
4. After merging core changes restart the user's core: `launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`, then `node packages/cli/dist/main.js doctor`.
5. Do not work around a permission denial: ask the user.
6. Unattended runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` with the deadline the user gives (see `docs/environment.md`).
