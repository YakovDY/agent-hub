# Pause status — handover of 2026-12-06 (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- Branch `epic-session-roster`, running in the user's core (schema 13, `doctor` 0 failures). Nothing is pushed.
- Verification at the tip (2026-12-05): `npm test` 1823 pass; gated vitest e2e 83/83 and `npm run e2e` 45/45 last ran on 2026-12-04 (FB-3 touched only the web view).
- MVP: 32 of 33 stories are built. Left: 6.4.
- Tailscale is installed on the Mac (2026-12-06); the phone side is not set up yet.
- `.idea/vcs.xml` is modified by PhpStorm; it is not ours to commit.

## Accepted by the user

- 2026-12-05: FB-16, FB-17 (conversation view).
- 2026-12-06: 6.3 on the Mac (push alerts in Notification Center under Chrome's icon; a tap opens the request in the agent-hub app; the phone check stays with 6.4). FB-3 ("Actions" groups, hidden injected messages). 4.3 and its three deviations. 4.4 (all items, seen in everyday use). 3.6 items 1–4, 7 (metrics recorded, values not counted), 8.
- 2026-12-06: FB-7 design and both decisions approved (`docs/decisions.md`).

## Next work, in order

1. **6.4 "Away-from-desk measures and the E06 gate pass"**, with the on-phone checks of 6.2 and 6.3. Tailscale is on the Mac; the user installs it on the Android phone when the story asks. Read the E06 technical design and `spikes/e06-probe/README.md` first.
2. **FB-7 story "Session host announces itself to Swttch"** (`spikes/fb7-probe/README.md`, section 5). Its first acceptance step is the manual PhpStorm check (`cd spikes/fb7-probe && ../e02-probe/clean-env.sh node holder-shim.mjs manual`, run from the repo root; the shim now creates `/tmp/fb7-sandbox` itself).
3. **FB-18** inactive projects, before E05.
4. **E05 Meadow**: FB-14 status animations (art loop with the user), then the epic's refinement and architecture (rendering library after research; PixiJS 8 proposed).
5. **UI polish pass**: FB-1 Ukrainian interface, FB-4 GitHub-flavoured Markdown, FB-6 HTML comments hidden, FB-5 readable titles.

## Waiting on the user

1. 3.6 items 5–6: stop the core, ask for a command, start it again; then `pluginAnswerFallback` with a restart while a prompt is open (full commands were given in chat on 2026-12-06).
2. FB-15: acceptance of the provider interface (nothing visible changes; a look at `docs/providers.md` is enough).
3. 6.4: install Tailscale on the phone when the story reaches that step.

## Known open technical items

- `WatchdogDomain` in-memory maps are never pruned (deferred from 4.1).
- Claude Code 2.1.336/2.1.337 are not in `supported-versions.json`; `doctor` warns that no conversation is recorded for them (`conversation.sdk`).
- Provider plugins can only watch; the other parts come with the first real second agent.
- Story 4.3: the automatic ask relies on hook order (a late async `Stop` could let an ask land at the next tool round).

## How to resume

1. `uv run _bmad/method/scripts/tickets.py --project-root . next`.
2. Start the session in the main checkout and do not `cd` into a worktree from the orchestrating session: it then stays confined there. Give subagents the worktree path instead.
3. Build each story in its own worktree from the tip and merge back with `--no-ff`; then build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run e2e`, and the gated vitest e2e with `--no-file-parallelism`.
4. Do not work around a permission denial: ask the user.
5. Unattended runs: `python3 scripts/overnight/overnight.py start "YYYY-MM-DD HH:MM"` with the deadline the user gives (see `docs/environment.md`).
