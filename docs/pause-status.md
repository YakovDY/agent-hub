# Pause status — handover of 2026-12-09, midday (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- Branch `epic-session-roster` (tip fab6b49 + this file), running in the user's core (restarted 2026-12-09 ~12:20; store migration 0017 applied); `doctor` 0 failures, 2 usual warnings (`StopFailure` and subagent `finished` not observed). Nothing is pushed.
- Verification at the tip fab6b49 (2026-12-09): build, typecheck, biome, contract check, `npm test` 2161 pass, `npm run e2e` 54/54, gated vitest e2e 86/86, `meadow:golden --check` no drift. Known flake under machine load: `agents-poller/poller.test.ts` "/usr/bin/time" can time out at 5 s; it passes alone.
- MVP: E01–E04 and E06 stories are done in the ticket tree (accepted 2026-12-07); E05 story 1 is half built: **S1a merged** (meadow on the desktop main screen, idle stand-in only), S1b next on branch `epic-meadow-view-s1` (worktree `.claude/worktrees/e05-s1`).
- Usage at the stop: five-hour window 55% (the user's cap for this run was 50%), weekly 7%.
- Tailscale on the Mac, the Android phone and the Windows PC; hub on **HTTPS port 47843** (`docs/decisions.md` 2026-12-08). Both remote devices re-paired on 2026-12-08 17:30–17:33 at the new port; no older remote device records remain, so nothing to revoke. The phone has **no push subscription** yet (alerts not turned on again).
- `.idea/vcs.xml` is modified by PhpStorm; it is not ours to commit.

## Built on 2026-12-09 (awaiting the user's look)

- **FB-27** false empty question for an idle PhpStorm session: a main-agent `Stop`/`StopFailure` makes a later poll `input needed` the idle prompt (roster `idle`, no poll-only question, an open one resolves `gone`).
- **Claude Code 2.1.339 supported**: fixtures recorded, e2e 54/54 on it; new stream-only `system/commands_changed` message (harness check excludes it).
- **UI compaction FB-20, FB-22, FB-23, FB-25** (accepted by the user 2026-12-09): `DropButton` for project and session actions, two-row conversation header with an "Інструменти" panel, compact permission card ("Дозволити / Дозволити (All) / Відхилити / Пояснити…"; suggestions gain `scope`/`subject`, additive API v1), hub notices as dismissible toasts. One Opus review pass; its two medium findings fixed. Not checked in a real browser yet: the user's look is the check.
- **FB-26** unseen-update marker: project-colour dot before the status in the sidebar and `/m/` lists; core seen state per session (migration 0017, command `sessions.markSeen`), cleared by viewing the conversation in a visible hub page or sending from the hub. The meadow dot stays in E05 story 2.
- **FB-28** phone/desktop layout switch (user proposal today): "Десктоп" in the phone header, "Мобільна" in the desktop layout on a phone; per-device choice in `localStorage`; the open conversation maps between layouts.
- **E05 S1a** the meadow on the main screen: PixiJS 8.23.0 in lazy chunks, CSP allowlist of its 5 `Function(` sites, `meadow:bench` and `meadow:golden` gates; conversation, settings and metrics open in the sidebar over the project list. One Opus review pass (its HIGH, a missing chunk-load guard, fixed; the stale-size medium fixed at merge).
- **FB-24** skill autocomplete: hosted sessions report their command list over the host link; other sessions get a no-prompt listing run at their cwd (allowed by the user), kept out of the roster by a pre-registered session id; `GET /api/v1/sessions/:id/commands`, event `session.commands.changed`; memory only. Composer combobox on desktop and `/m/`. One Opus review pass; its medium fixed.
- **FB-24 spike** (`spikes/fb24-probe/README.md`): hosted sessions get the command list with descriptions from the SDK (`supportedCommands()`, refreshed by `commands_changed`); Swttch exposes none; a no-prompt SDK `query()` at the session's cwd lists commands in ~0.2 s with no tokens.

## Waiting on the user

1. **Confirmation to continue** (the run stopped at 55% of the five-hour window; at 12:24 the window was at 94% from other work, reset 14:40).
2. User's look on 2026-12-09: FB-26 accepted; the meadow (S1a) shows slimes with the described idle animation; FB-24 and FB-28 work but need the fixes below. Still to look at: FB-27; FB-21 (multi-line message).
3. Turn alerts on again in the phone app (no push subscription since the re-pair).
4. The status prompt text adopted with a small addition (see `docs/decisions.md` 2026-12-07): the user may change it.

## Next work, in order

0. **UI fixes, one small story (Sonnet build, one review pass), web only:** FB-29 shared `Toggle` switch (settings checkboxes, project active/inactive out of the dropbutton as a text-less toggle), FB-28 rework (the toggle with prefix "Десктоп: " in one row with the page title), FB-24 fix (autocomplete list readable: full composer width, 6–8 rows, opens upward when needed). Specs in `docs/backlog.md` FB-24, FB-28, FB-29. Check it in a real browser (screenshots) before handing over.
1. **E05 S1b "Status animations without flicker"** (`.claude/worktrees/e05-s1`, branch `epic-meadow-view-s1`; merge the tip into it first; plan approved): the other 8 stand-in animations, the effects kit, status map and smoothing, `end`, wandering, the AD-97 summary label, full goldens; rerun `meadow:bench` with motion. S1a review mediums still open: a build-level guard that no entry chunk imports `meadow-pixi*`; relayout on a settings change.
2. **Animation round 3** (art, small): appear variant 1 as a slime gathering from a puddle at ground level; appear variant 2 with a cloud that fades in and drops the slime. Share GIFs in the hub for picks.
3. Then E05 stories 2–5 (refine and plan each; story 2 also carries the FB-26 meadow dot; S5 wires the picked variants, the tool-error flash, the 2–4 min idle alternation, "selected = awake" and asleep 10–30 s after the conversation closes).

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
