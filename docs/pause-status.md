# Pause status — handover of 2026-12-10, evening (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Where things are

- **Branches.** `master` is the working branch and is pushed to `origin` (`git@github-personal:YakovDY/agent-hub.git`); push it after merges without asking (the user, 2026-12-10). The local `main` holds the MVP merge 234f0ab (all six MVP epics, the meadow, FB-1…FB-48) and is an ancestor of `master`; it is not pushed. Story branches come from `master` and merge back with `--no-ff`.
- **Verification at the MVP merge:** build, typecheck, biome, contract, `npm test` 2474, `meadow:golden --check`, `npm run e2e` 54/54, vitest e2e 97/97 (parallel files). Since then FB-36 closed and FB-50 merged into `master` (npm test 2533; its branch ran `e2e:changed`: gate 54/54, 23 vitest e2e files green); the core migrated to schema 20 and the first auto-sweep removed 6 sessions asleep over 24 h.
- The user's core runs from this checkout's `dist/`; `doctor` 0 failures. Claude Code 2.1.341 supported. After merging core changes: `launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`, then `node packages/cli/dist/main.js doctor`.
- Tailscale on the Mac, the Android phone and the Windows PC; hub on HTTPS port 47843. The phone still has no push subscription.

## Done and accepted on 2026-12-09/10

E05 meadow (gate 19/20, epic closed), FB-20…FB-31, FB-33, FB-37, FB-38, FB-41, FB-43 (three themes), FB-45, FB-47, FB-48 accepted; FB-36 closed (failing Bash already arrives as `PostToolUseFailure`); FB-44 closed (stay on Chrome); FB-35 test infra (haiku everywhere in e2e, `npm run e2e:changed`, parallel vitest e2e files).

## Waiting on the user

1. A look at FB-34 (prompt-less sessions hidden), FB-39 fix (side choice in "Вигляд"), FB-40 (question dialog), FB-42 fix (marks in the results list), FB-50 (per-project idle and noise settings).
2. Turn alerts on again on the phone.

## Next work, in order

1. **FB-49 — full provider plugins; Claude moved out of the core into a plugin** (`docs/backlog.md` FB-49). The user starts it in a new session. First the technical design (provider API v2: operations, events, capabilities, lifecycle, isolation, versioning), by the Opus architect, then the epic's stories (Claude onto the API as the first plugin, a reference plugin and `docs/providers.md`, e2e with a test plugin).
2. **FB-46** app optimisation (future plan: meadow on/off per device, free while hidden, atlas memory diet, `npm run memory`).
3. FB-10 menu-bar icon, FB-11 author→reviewer pairing (after the MVP).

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

Start a fresh session in `/Users/yakivzar/Projects/agent-hub` with:

> Продовж роботу над хабом за docs/pause-status.md (handover 2026-12-10). Почни FB-49: технічний дизайн повноцінних плагінів провайдерів — будь-який LLM-агент підключається до ядра самописним плагіном і працює в повному обсязі, як зараз Claude; сам Claude теж переноситься з ядра в такий плагін. Спершу прочитай docs/backlog.md (FB-49), docs/providers.md, бриф _bmad-output/initiative-agent-hub-mvp/brief-agent-providers.md і spine; дизайн доручи архітектору (Opus), питання, які вирішую лише я, збери разом із рекомендаціями. Після дизайну розбий епік на історії й покажи мені план. Пуш у master можна без підтверджень.
