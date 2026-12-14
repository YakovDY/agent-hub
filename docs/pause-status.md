# Pause status — handover of 2026-12-14 (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- **Branches.** `master` is the working branch and is pushed to `origin` (`git@github-personal:YakovDY/agent-hub.git`); push it after merges without asking (the user, 2026-12-10). The local `main` holds the MVP merge 234f0ab (all six MVP epics, the meadow, FB-1…FB-48) and is an ancestor of `master`; it is not pushed. Story branches come from `master` and merge back with `--no-ff`.
- **Verification at the MVP merge:** build, typecheck, biome, contract, `npm test` 2474, `meadow:golden --check`, `npm run e2e` 54/54, vitest e2e 97/97 (parallel files). Since then FB-36 closed and FB-50 merged into `master` (npm test 2533; its branch ran `e2e:changed`: gate 54/54, 23 vitest e2e files green); the core migrated to schema 20 and the first auto-sweep removed 6 sessions asleep over 24 h.
- The user's core runs from this checkout's `dist/`; `doctor` 0 failures. Claude Code 2.1.341 supported. After merging core changes: `launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`, then `node packages/cli/dist/main.js doctor`.
- Tailscale on the Mac, the Android phone and the Windows PC; hub on HTTPS port 47843. The phone still has no push subscription.

## Done and accepted on 2026-12-09/10

E05 meadow (gate 19/20, epic closed), FB-20…FB-31, FB-33, FB-37, FB-38, FB-41, FB-43 (three themes), FB-45, FB-47, FB-48 accepted; FB-36 closed (failing Bash already arrives as `PostToolUseFailure`); FB-44 closed (stay on Chrome); FB-35 test infra (haiku everywhere in e2e, `npm run e2e:changed`, parallel vitest e2e files).

## Done since

- 2026-12-12: FB-54 (background-wait animations, both parts) built and accepted on the desktop; FB-67 phone chip fix built.
- 2026-12-14: backlog checked; a duplicate id fixed (the launch-form pickers are FB-68).

## Waiting on the user

1. A look at FB-34 (prompt-less sessions hidden), FB-39 fix (side choice in "Вигляд"), FB-40 (question dialog), FB-42 fix (marks in the results list), FB-50 (per-project idle and noise settings).
2. Turn alerts on again on the phone.
3. FB-67: a look at the background-wait chip on the phone.

## Next work, in order (backlog, user's go 2026-12-14)

Each item is its own story from `master` (≤100 changed lines → `oneshot`), merged in batches with `npm run e2e:changed`; details and design points in `docs/backlog.md`.

1. **Bugs:** FB-52 (conversation shows only its last messages after a broken parent chain), FB-63 (mid-turn progress updates missing), FB-59 (finished subagents missing from the row; reproduce first), FB-51 (History and Metrics outside the themes), FB-53 (clipped project action menu), FB-55 (no ground shadow while landing; audit every animation), FB-66 (ignored folders match only from the project root).
2. **Small UI:** FB-60 (drop the app name from the header), FB-61 (project name in the open chat), FB-56 (click on empty ground clears the selection and closes the chat), FB-57 (rename a session), FB-65 (notice when remote access is down).
3. **FB-68** model and effort pickers on the launch form (short spike: SDK `supportedModels()`, how the CLI takes an effort level).
4. **Design first, plans shown to the user before any build:** FB-62 (uploads into a session, 12 h store), FB-58 (asleep slimes gather: yawn, walk, sleep).
5. **FB-49** full provider plugins (the big epic; its own session, design by the Opus architect first), then FB-64; FB-46 app optimisation; FB-10, FB-11 after the MVP.

## Known open technical items

- Story 4.3: the automatic ask relies on hook order (a late async `Stop` could let an ask land at the next tool round).
- FB-24 review lows: core shutdown does not abort a listing run in flight explicitly; a pasted `/path` with no space triggers one listing per cwd per 10 min.
- FB-26 review lows: a turn ending while its conversation is open blinks the dot for under a second; a marker set by a core restart carries the restart time; poll-only sessions get a marker per working→idle flap.
- FB-43 review: `/theme-init.js` is cached by the service worker; bump `CACHE` in `sw.js` whenever it changes. L2 forced-colors outline, L3 theme-card edge, L4 theme-color meta in system mode left open.
- `tty-hold` e2e failed once in a baseline run (cause unknown); never run two real-`claude` runs at once, and never edit tracked files while an e2e runs (the gate checks `git status`).

## How to resume

1. Read this file, `docs/backlog.md` (FB-49) and the memory note on the provider plugins plan.
2. Start the session in the main checkout; give subagents worktree paths, never `cd` the orchestrator into a worktree.
3. Merges: build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, then `npm run e2e:changed`; the full gate and full vitest e2e per epic gate (AGENTS.md). Push `master` afterwards.
4. Do not work around a permission denial: ask the user.

## Prompt for the next session

Start a fresh session in `/Users/someone/Projects/agent-hub` (main checkout) with:

> Продовж роботу над беклогом хабу за docs/pause-status.md (handover 2026-12-14), розділ «Next work»: спершу баги (FB-52, FB-63, FB-59, FB-51, FB-53, FB-55, FB-66), потім дрібні правки інтерфейсу (FB-60, FB-61, FB-56, FB-57, FB-65), потім FB-68. Кожен пункт — окрема історія з master, дрібні — маршрутом oneshot; деталі в docs/backlog.md. Для FB-62 і FB-58 лише підготуй дизайн і план та покажи мені. Перед кожним запуском бери свіжий замір ліміту; працюй, поки тижневий ліміт не досягне 80%, потім збережи роботу в docs/pause-status.md і зупинись. Готові пункти не чекають мого прийняття: іди далі по черзі, а в docs/pause-status.md веди список того, що я маю переглянути, з короткими кроками перевірки — я спитаю про нього пізніше. E2e на гілках дозволяю, пуш у master без підтверджень. Питання, які вирішую лише я, збирай разом із рекомендаціями.
