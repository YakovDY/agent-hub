# Pause status — handover of 2026-12-07 (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- Branch `epic-session-roster` (tip 533f1f9), running in the user's core; `doctor` 0 failures (Swttch 0.39.4 now supported). Nothing is pushed.
- Verification at the tip (2026-12-07): build, typecheck, biome, contract check, `npm test` 2001 pass. Last full `npm run e2e` 54/54 on the FB-7 part 2 branch.
- MVP: E01–E04 and E06 stories are done in the ticket tree (accepted 2026-12-07); E05 has 5 planned stories, story 1 plan approved.
- Tailscale on the Mac, the Android phone and the Windows PC; `tailscale serve` maps the tailnet HTTPS name to 127.0.0.1:47800; `remoteOrigin` set, `trustForwardedHost: false`.
- `.idea/vcs.xml` is modified by PhpStorm; it is not ours to commit.

## Accepted by the user

- 2026-12-05: FB-16, FB-17. 2026-12-06: 6.3, FB-3, 4.3, 4.4, 3.6, FB-7 design, 6.4 manual acceptance, FB-19.
- 2026-12-07: FB-1, FB-4/FB-6, FB-5, FB-7 (holder and "Continue in hub"), FB-15, FB-18; every E01–E04 and E06 story. E05 answers and story 1 plan approval: `docs/decisions.md` 2026-12-07 "E05 answers".
- 2026-12-07: FB-21 (single line breaks) built and merged at once (small fix); awaiting the user's look.

## Budget hold (user, 2026-12-07)

The weekly limit was 79% used on 2026-12-07 11:00 and resets on **Wednesday 2026-12-09 07:00**. The user chose to keep all further work planned, not built, until then ("Збережи все в запланованих діях"). Before Wednesday: answers and small bookkeeping only.

## Next work, in order (from the night of 2026-12-09)

0. **FB-27 bug: false empty question for an idle PhpStorm session** (`docs/backlog.md` FB-27), small fix first. With it: support Claude Code 2.1.339 (installed 2026-12-08; record its fixtures, run the e2e).
1. **UI compaction story: FB-20, FB-22, FB-23, FB-25** (FB-25: hub notices become dismissible toasts over the layout; add its section to the UX spec first) from the UX spec `_bmad-output/initiative-agent-hub-mvp/ux-fb-20-22-23.md` (dropbutton for project and session actions, two-row conversation header with an "Інструменти" panel, compact permission card with "Дозволити / Дозволити (All) / Відхилити / Пояснити…" (UX questions answered 2026-12-07); FB-23 adds `scope`/`subject` to approval suggestions, additive to API v1). One Sonnet build, one review pass.
2. **FB-24 skill autocomplete in the composer** (`docs/backlog.md` FB-24): a short spike on where the session's command list with descriptions comes from (SDK for hosted sessions, Swttch for PhpStorm ones), then one story.
3. **FB-26 unseen-update marker** (`docs/backlog.md` FB-26): core seen state per session synced across devices, project-colour dot in the sidebar and `/m/` lists; the meadow's blinking dot goes into E05 story 2.
4. **E05 S1a "The meadow on the main screen"**, then **S1b "Status animations without flicker"** (`.claude/worktrees/e05-s1`, branch `epic-meadow-view-s1`; plan approved; merge the tip into the branch first). Oversized: one story per night.
5. **Animation round 3** (art, small): appear variant 1 reworked as a slime gathering from a puddle at ground level; appear variant 2 with a cloud that fades in and drops the slime. Share GIFs in the hub for picks.
6. Then E05 stories 2–5 (refine and plan each; S5 wires the picked variants, the tool-error flash, the 2–4 min idle alternation, "selected = awake" and asleep 10–30 s after the conversation closes).

## Waiting on the user

1. FB-21: a look at a multi-line message in the hub.
2. The status prompt text adopted with a small addition (see `docs/decisions.md` 2026-12-07): the user may change it.

## Known open technical items

- E01 gate step 10 "Core down" once saw one hook notice; cause unknown, the failure message now lists notice subtypes and keys.
- Provider plugins can only watch; the other parts come with the first real second agent.
- Story 4.3: the automatic ask relies on hook order (a late async `Stop` could let an ask land at the next tool round).

## How to resume

1. `uv run _bmad/method/scripts/tickets.py --project-root . next`.
2. Start the session in the main checkout and do not `cd` into a worktree from the orchestrating session: it then stays confined there. Give subagents the worktree path instead.
3. Build each story in its own worktree from the tip and merge back with `--no-ff`; then build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run e2e`, and the gated vitest e2e with `--no-file-parallelism`.
4. Do not work around a permission denial: ask the user.
5. Unattended runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` with the deadline the user gives (see `docs/environment.md`).
