# Pause status — handover of 2026-12-14 evening (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- **Branches.** `master` is the working branch and is pushed to `origin` (`git@github-personal:YakovDY/agent-hub.git`); push it after merges without asking (the user, 2026-12-10). The local `main` holds the MVP merge 234f0ab (all six MVP epics, the meadow, FB-1…FB-48) and is an ancestor of `master`; it is not pushed. Story branches come from `master` and merge back with `--no-ff`.
- **Verification at the MVP merge:** build, typecheck, biome, contract, `npm test` 2474, `meadow:golden --check`, `npm run e2e` 54/54, vitest e2e 97/97 (parallel files). Since then FB-36 closed and FB-50 merged into `master` (npm test 2533; its branch ran `e2e:changed`: gate 54/54, 23 vitest e2e files green); the core migrated to schema 20 and the first auto-sweep removed 6 sessions asleep over 24 h.
- The user's core runs from this checkout's `dist/`; `doctor` 0 failures. Claude Code 2.1.346 supported (2026-12-14: additive hook drift only; core restarted on schema 21, `doctor` 0 failures). After merging core changes: `launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`, then `node packages/cli/dist/main.js doctor`.
- Tailscale on the Mac, the Android phone and the Windows PC; hub on HTTPS port 47843. The phone still has no push subscription.

## Done and accepted on 2026-12-09/10

E05 meadow (gate 19/20, epic closed), FB-20…FB-31, FB-33, FB-37, FB-38, FB-41, FB-43 (three themes), FB-45, FB-47, FB-48 accepted; FB-36 closed (failing Bash already arrives as `PostToolUseFailure`); FB-44 closed (stay on Chrome); FB-35 test infra (haiku everywhere in e2e, `npm run e2e:changed`, parallel vitest e2e files).

## Done since

- 2026-12-12: FB-54 (background-wait animations, both parts) built and accepted on the desktop; FB-67 phone chip fix built.
- 2026-12-14: backlog checked; a duplicate id fixed (the launch-form pickers are FB-68).
- 2026-12-14 evening: verification of the batch on `master`: build, typecheck, biome, contract, `npm test` 2649; `e2e:changed` (full set, shared paths changed): gate 54/54, vitest e2e 60/61 with `conversation` failing once on a nameless zombie child (passed twice alone; the check now skips `<defunct>`).
- 2026-12-14 evening: FB-52, FB-63, FB-59, FB-51, FB-53, FB-55, FB-66, FB-60, FB-61, FB-56, FB-57, FB-65, FB-68 built and merged into `master` (one Sonnet story each from `master`); FB-62 and FB-58 designed (plans above, waiting on the user).

## Waiting on the user

1. A look at FB-34 (prompt-less sessions hidden), FB-39 fix (side choice in "Вигляд"), FB-40 (question dialog), FB-42 fix (marks in the results list), FB-50 (per-project idle and noise settings).
2. Turn alerts on again on the phone.
3. FB-67: a look at the background-wait chip on the phone.

### Built 2026-12-14, to check (restart the core first: `launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`; schema migrates to 21)

- **FB-52** stitched history: open OrionMarket "plan-r2.md для runtime-upgrade" → full history (not 8 messages) with a muted "відповідь не збережена Claude Code" between 11:26 and 12:13; an intact session shows no such line.
- **FB-63** mid-turn updates: open an agent-hub session where PhpStorm showed short notes between tool calls → they appear as muted text outside the "Дії" group (desktop and `/m/`).
- **FB-59** subagents line: a session with finished subagents that leaves the sidebar (removed/swept/ignored) and comes back shows "N субагенти" without a reload. The cause the user saw is not proven; after the next occurrence look for `subagents_loaded` in the core log.
- **FB-51** themes: "Історія" (project menu) and "Метрики" pages in a card like Settings, in all three themes, light and dark.
- **FB-53** project menu: the arrow beside "Запустити" in a project with no agents → the menu floats over the sidebar, opens upward near the bottom, closes on Escape/outside click/scroll.
- **FB-55** landing shadow: pick a slime up, let go → the shadow stays under it through the landing. Audit: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/fb-55-shadow-audit.md` and its contact sheet `ux-slimes/gif/fb-55-shadow-audit-contact-sheet.png`.
- **FB-66** ignored patterns: Settings → Проєкти → agent-hub → type `**/sandbox` → hint and "сховає N сесій"; save → worktree e2e sessions leave the sidebar.
- **FB-60** no "agent-hub" text in the header (desktop and `/m/`); the tab title stays.
- **FB-61** chat header: a small "● Project" line above the session title; a subagent trace reads project, then "title › субагент …".
- **FB-56** click bare grass with a chat open → the chat closes; a drag or a held press does not.
- **FB-57** rename: hover a sidebar row → "Перейменувати" (also in the row menu and the chat header) → Enter saves; "Повернути назву Claude" clears.
- **FB-65** remote check: `node packages/cli/dist/main.js status` shows `remote ok`; with Tailscale stopped the desktop shows the toast "Віддалений доступ вимкнено" with `tailscale up` within 60 s.
- **FB-68** launch form: model select ("за замовчуванням проєкту (…)" first) and an effort select; a model without effort hides it.

### Questions for the user (recommendation first)

- **FB-62 uploads** (plan `_bmad-output/initiative-agent-hub-mvp/plan-fb-62-uploads.md`): file types (any type up to the cap); images also straight to the model, which keeps them in the client transcript for good (yes); limits 200 MB video / 50 MB other / 300 MB per message / 2 GB total (keep); 12 h counted from upload (yes); PhpStorm-held sessions get one read approval per session, no global rule (yes). Go-ahead for S0 spike, then S1…S5.
- **FB-58 asleep gather** (plan `_bmad-output/initiative-agent-hub-mvp/plan-fb-58-asleep-gather.md`): one pile for all projects (yes); fixed bottom-right spot (yes); a waking slime steps just outside the pile (yes); a sleeper carried away stays where dropped (yes); far walks at 2× speed, capped ~10 s with a fade (yes); a selected sleeper stays in its spot (yes); yawn: pick one or two of three takes, yawn only before a walk (art round 8 first). Go-ahead for S1 (art) and S2 (placement) in parallel.
- **FB-55 follow-up:** the puddle `appear` shows the dome rising without a shadow (frames 13–16, `noShadow: Bk < 0.6`); lower the threshold to ~0.35 (re-bake, golden update, a GIF for the user)? Recommended: yes.
- **FB-57:** should the hub also send `/rename` into hub-hosted sessions so `claude --resume` shows the name? Recommended: no (it costs a turn and risks a second writer; a rename made inside Claude Code already reaches the hub as its title).
- **Claude Code 2.1.346 `can-use-tool.json` fixture:** not recorded; the auto-mode classifier denied the subagent's real-claude gate run `AGENT_HUB_RECORD=1 AGENT_HUB_E2E=1 node --conditions=development e2e/src/run.ts --only E03` (in `/Users/someone/Projects/agent-hub`). Doctor only warns `permission.prompt`. Allow that run (recommended), or leave the warning.
- **FB-63:** the SDK strips `thinkingDisplay`, so any non-empty thinking text is shown as an update; with "summarized" thinking turned on, that text would show too. Accept (recommended) or hide until the SDK exposes the field.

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
