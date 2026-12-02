# Pause status — work stopped 2026-12-03 01:45 (temporary)

Temporary note: where the overnight run of 2026-12-02/03 stopped and how to resume. Delete this file once work resumes and the items below are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

The run ended before its 09:00 deadline because every remaining story waits on the user (plan approvals, manual acceptance, decisions). The overnight guard (`scripts/overnight/overnight.py`) was stopped at the end.

## Where things are

- Branch `epic-session-roster` holds everything merged; working tree clean (except the untracked `_bmad-output/pixel-office.zip` the user added). Nothing is pushed.
- Tests on the last merged code (4.2 branch after merging the tip): build, typecheck, biome, `contract:check` clean; `npm test` 1318 pass (twice, no flakes); `npm run e2e` (E01+E02 gate) 25/25; gated vitest e2e 59 pass.
- Spawned-core tests now claim ports through claim files in `<tmpdir>/agent-hub-test-ports/` (offsets 2–1349, ports 47802–49150); `AGENT_HUB_TEST_PORT_OFFSETS` is gone, plain `npm test` is enough, and parallel worktrees no longer collide.
- Migrations on the tip: 0007-e02-hub-messages, 0008-e04-subagents, 0009-e04-watchdog. The 6.1 plan names `0008-e06-devices` — renumber to 0010 when 6.1 is built.
- The user's machine: the hub is installed from an older build. Re-running `agent-hub install` is needed for 4.1's `SubagentStart`/`SubagentStop` hooks (and later 3.2's held hook) — the user does it (decision D1 below).

## Done overnight

| Item | Result |
|---|---|
| E02 2.5 Steer PhpStorm sessions through the plugin | built, reviewed, merged |
| E02 2.7 Answer origin + E02 gate | built, reviewed, merged; gate 25/25; **manual acceptance (criterion 6) open** — checklist and empty sign-off table in its plan |
| E04 planning | refined, spike `spikes/e04-probe/`, arch-epic AD-61…AD-70, stories 4.1–4.4, merged |
| E04 4.1 Subagent tree | built, reviewed, merged |
| E04 4.2 Silent subagents flagged | built, two review passes (all findings fixed; AD-64 amended 2026-12-03), merged |
| E06 planning | refined, spike `spikes/e06-probe/`, arch-epic AD-71…AD-81 + architect review (1 high, 10 medium fixed), spine updated, stories 6.1–6.4, merged |
| Test infrastructure | port-claim files, `host.test.ts` race fixed, merged |
| Housekeeping | all merged worktrees and branches removed |

## Plans waiting for the user's approval (not merged; each in its own worktree)

| Story | Branch / worktree | Plan's questions (recommendation) |
|---|---|---|
| E03 3.2 Held `PermissionRequest` hook | `epic-attention-and-approvals-s2`, `.claude/worktrees/agent-a95b76e70bf83a272` | D1 who re-runs `agent-hub install` (the user); D2 if the terminal probe fails: hold only PhpStorm/background sessions (a) |
| E04 4.3 Ask a silent subagent's session | `epic-subagent-watchdog-s3`, `.claude/worktrees/agent-aa4674f1770a73add` | automatic ask off by default + manual button (OQ-E04-1); approve the ask text; 6 min / 20 per day when on |
| E06 6.1 Open the hub through the tunnel | `epic-remote-interfaces-and-mobile-app-s1`, `.claude/worktrees/agent-a7d2fff3677b2d523` | split into 6.1a/6.1b (yes); `trustForwardedHost` on by default (yes); `set-origin` needs a core restart (yes) |

Each plan has a "For the user's approval" section at its top. After approval: run `bmad-build-auto` on the ticket inside that worktree (it continues at implement), merge the current tip into the branch first.

## Waiting on the user (other)

1. Manual acceptance of E02 story 2.7 (8 items in its plan).
2. E04 decisions: OQ-4 thresholds (keep 6/9/60 min for a week); confirm the watchdog watches subagents only; accept OQ-E04-2 (tools working outside the Mac's process tree get flagged, "Not stuck" clears).
3. E06 decisions OQ-E06-1…5: neutral machine name and keep the random tailnet name; Tailscale Standalone app on the Mac; Web Push on the Mac too (built, off until enabled); Funnel off via ACL; stay with Tailscale rather than WireGuard. Tailscale install is needed only before story 6.4 (earlier after 6.1 settles the `Host` header question).
4. Still open from before: may `AGENTS.md` say that a session continued from history starts in its recorded working directory, not always at the project root?
5. Backlog FB-1…FB-5 (`docs/backlog.md`): build only after the user says to continue. Possible new items from the reviewed `pixel-office.zip` (menu-bar status icon, author→reviewer pairing, tool→activity mapping for E05) were offered to the user, not yet recorded.

## Known open technical items

- Record a 2.1.334 conversation fixture (doctor's `conversation.sdk` warns on 2.1.334; the E02 gate accepts that warn).
- `WatchdogDomain` in-memory maps are never pruned (deferred from 4.1).
- An expired E03 hold ends a subagent's silence pause even if a terminal prompt is still open (4.2).
- `registry.rescan()` does not wait for `capabilities`: a new plugin session shows `plugin_route_missing` until it answers (2.5).
- Builder agents running `bmad-build-auto` were cut off after ~33 minutes twice; finishing work was handed to a fresh agent. Commit WIP after each step.

## How to resume

1. `git switch epic-session-roster && git status`, `uv run _bmad/method/scripts/tickets.py --project-root . next` (ready: 3.2, 4.3, 6.1 — all at plan checkpoints).
2. Get the user's approvals above; build each approved story in its worktree after merging the tip into it; merge back (union-resolve `docs/decisions.md`, renumber clashing migrations, then `npm ci`, build, typecheck, `npx biome check .`, `npm test`, `npm run e2e`, gated vitest e2e with `--no-file-parallelism`).
3. Next unblocked after approvals: 3.3 (after 3.2), 6.2 (after 6.1), 4.4 (after 4.3; hitl), 3.4 (plan checkpoint), 6.3 (plan checkpoint), then the gates 3.6 and 6.4 (hitl).
4. Unattended runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` (see docs/environment.md).
