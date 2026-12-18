# Pause status — handover of 2026-12-14 evening (temporary)

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Overnight run 2026-12-17 → 2026-12-18 09:00 (FB-49 rest + FB-82 batch A)

- Guard: `scripts/overnight/overnight.py start "2026-12-18 09:00"` (caffeinate, 5 h floor 30%); weekly cap for this run **40%** (12% at start, 19:59); STOP flag `~/Library/Logs/agent-hub-overnight/STOP`; usage log `~/Library/Logs/agent-hub-overnight/usage-poll.log`. Nothing merges into `main` (after the user's acceptance).
- Plan: FB-49 P6 rest → P4b-2a → P4b-2b → P4b-3 → P8 → P10 → P11 → epic gate (full `npm run e2e` + full vitest e2e); in parallel FB-82 X1 → X2, X3, X4, X5; plus the Claude text catalogue bug (below, "To check").
- **2026-12-18 18:17: evening and night run (the user's word).** Session guard until 2026-12-19 09:00, weekly cap 60% (37% at the start), no five-hour floor; it resumes the work after every reset. In flight, a worktree each: FB-87 + FB-85 (one agent), FB-90, FB-82 X4, the installed Claude Code version. Then one Opus review per story, one joint `npm test` and `e2e:changed`, then FB-82 X6, X7, X8. **Another session collects the user's feedback on bugs in parallel (docs, backlog): never revert or restore files changed by others; commit by path only.**
- **2026-12-18 evening: FB-91 and FB-92 merged by the feedback session** (web client and `provider-claude/src/usage/snapshot.ts` only). FB-91: the limit battery is in the chat header and shows the five-hour session window; the model name is never cut. FB-92: the think bulb is an unlit loop while thinking and a one-second lit exit after it. `npm test` 3802, golden no drift, `providers` e2e 33. The evening run's integration branch must merge `master` before it lands (expect conflicts only in `docs/`, perhaps `styles.css`).
  - To check: the battery beside "активна" on desktop and `/m/`, its panel opens downwards, the weekly limit is in the panel; on the meadow a thinking slime with the bulb sweeps its eyes and lights the bulb once when it stops thinking.
- **2026-12-18: FB-88 follow-up merged** (c3023e9): a removed session came back because PhpStorm's plugin started a short `claude` for an old tab. A process that starts and ends with no work no longer clears a removal, renews the 24 h window or leaves a first-seen session in the list (`docs/decisions.md`). `npm test` 3683; gate E01+E04 23/23; vitest e2e history, metrics, recovery, roster, swttch green (swttch once red from a racy wait in the test, fixed). **For FB-49 P4b-2b:** its branch rewrites `provider-claude/src/sessions.ts`; merge `master` and carry over `ClaudeEntry.rest` and the removed pid rules.
  - To check: remove an asleep PhpStorm session, reopen its project window in PhpStorm: it stays away; a prompt brings it back.
- **2026-12-18 16:16: FB-49 is built completely; the epic gate is green; it waits for the user's acceptance.** On the merged tree: `npm test` 3770, `npm run e2e` 54/54, full vitest e2e 34 files / 152, first run, no reruns. Nothing merged into `main` (after the acceptance).
  - **P4b-3 merged** (3eaf254): session hosts and the hook census live in the Claude plugin's storage; schema 25. One Opus review, no high. On the user's hub: migrated, the running hub session relinked, no warnings, `doctor` 0 failed.
  - **Rollback from schema 25:** stop the core, `PRAGMA user_version = 24`, start the older build (keeps the data), or restore `~/.agent-hub/backup/hub-before-p4b3-20261218.db`.
  - **Owed after the acceptance:** a cleanup migration that drops `hosts` and `meta.hook_field_census`; smaller leftovers: 32 core modules the Claude package still imports (a ratchet test lists them), the Claude-only settings composition, the upload steps of the reference plugin (`it.todo`).
  - **To accept:** (1) sessions from PhpStorm, a terminal and the hub appear, work, wait and fall asleep as before; (2) launch, continue, message, interrupt, stop, model switch from the hub; (3) permission and question cards, desktop and phone; (4) the limits battery and its panel; (5) the context ring and its popover ("≈" is an estimate); (6) words, not codes, in the launch form's "Дозволи"; (7) `agent-hub status` lists the provider.
  - **Next, on the user's word:** FB-87, FB-85, FB-90; FB-82 X4, then X6-X8 (unblocked by P4b); Claude Code 2.1.352 support.
  - The daytime run that led here:
    - **15:42 P11 merged** (8cdfaca): context-window ring in the composer row (desktop and `/m/`) with a category popover; session host 0.5.0. `npm test` 3751, gate 54/54, vitest e2e 25 files / 99; one Opus review, no high. The model's window is learned from the first session on a 0.5.0 host, so sessions on older hosts show nothing until then, and an "≈" estimate afterwards. Screens: `~/Library/Logs/agent-hub-overnight/p11-shots/`.
    - **14:45 P4b-2b merged** (6ab5cb2): Claude sessions reach the core through `session.batch`. `npm test` 3703, gate 54/54, full vitest e2e 34 files / 150, no reruns; Opus review: 1 high (a hub-continued session in an ignored folder never reached the core) fixed, follow-up pass clean. On the user's hub the roster is the same before and after the restart, no warnings, `doctor` 0 failed. Database copy from before: `~/.agent-hub/backup/hub-before-p4b2b-20261218.db`; rollback = revert the merge and rebuild (no schema change).
  - To check: sessions from PhpStorm, a terminal and the hub appear, work, wait and fall asleep as before.
- **2026-12-18 11:51: FB-88 and FB-84 merged**, one Opus review each (no high; every finding fixed), verified together: `npm test` 3666, gate 54/54, vitest e2e 25 files / 97. Core restarted (stop 0.02 s), `doctor` 0 failed.
  - FB-88: a removal holds across core restarts until the session really works again (rules in `docs/decisions.md`). The session the user missed on 2026-12-17: no defect found; most likely the project's 2 h sleep sweep, not provable (the continue cleared the flag).
  - FB-84: the listing is retried (5 s, then 15 s), the launch form keeps its model field with "Спробувати ще", the chat chip recovers by itself.
  - To check: remove an idle hub session, restart the core, it stays away; a prompt sent to it from PhpStorm brings it back. The model field on the launch form works as before.
  - New FB-90 (a removed session that still runs is in neither the sidebar nor the history) and FB-87, FB-85 wait for the user's word.
- **2026-12-18 11:13: session guard merged** (`scripts/guard/guard.mjs`, replaces `scripts/overnight/overnight.py`; `docs/environment.md`). Two Opus review passes (4 high, then 1 high; all fixed, each second-pass fix proved by a test that fails without it), `npm test` 3606, integration test on a throwaway core green. **Paired with the user's hub 2026-12-18 13:58 and tried there** on a throwaway haiku session with a simulated usage sample: two resets in a row (asleep session continued, live one messaged), the deadline stop with its wrap-up, `done`, single instance, and a real usage probe all worked. Not yet tried over a real limit or a whole night. Found and fixed there: a guard that lost its lock file kept running unseen; it now exits (`lock_lost`).
- **2026-12-18 10:55: FB-49 P8 and P10 merged** after joint verification on an integration branch: `npm test` 3518, gate 54/54, vitest e2e 25 files (3 failed first, all in the tests: `conversation` did not know P8's usage run, the new P8 throttle test assumed the connect had already asked, `question` did not accept "Синя"; fixed and green). Core restarted, `doctor` 0 failed.
  - P10 had a second review pass after a high finding (uninstall could delete the backups); it found 2 medium and 1 low more, fixed (e54f26c).
  - The E01 step 5 timeouts of both branches at ~01:00 match the exhausted 5 h limit; both passed in the daytime runs.
  - To check: the battery indicator with the limits beside the model chip (desktop and `/m/`), its panel and refresh; `agent-hub status` lists the connected providers.
  - Left after FB-49: FB-82 X4, Claude Code 2.1.352 support.
- **2026-12-18 daytime (user: no new stories; build a proper session guard and bring the current work to a stable hub).** Cause of the lost night found: the hub's session host closed the idle session at 01:57 (`idle_stop`), 23 min before the 02:20 reset. FB-82 X5 merged (3a0291d): the failed watchdog e2e file passed alone 3/3 (the night run overlapped the exhausted 5 h limit); on `master` `npm test` 3453, core restarted, `doctor` 0 failed. Running: FB-49 P8 and P10 verification, and the guard (`scripts/guard/`, research in `_bmad-output/research-session-guard/`). P4b-2b stays on its branch, unmerged (high risk; needs its review and the full gate).
- **Run ended 2026-12-18 09:00 (deadline, STOP flag set).** The resumed agents hit the 5 h limit before 01:00 and nobody resumed them after the 02:20 reset: the orchestrator had armed no wake-up, so 02:20–09:00 was lost. Weekly usage at 09:46: 22% of the 40% cap. State of the branches (none merged; no agent running):
  - FB-82 X5 `worktree-agent-a9a554ae3ea1f8356` (c814028, `master` merged in): `npm test` 3453, gate 54/54, vitest e2e 94 passed and **1 failed**: `watchdog.e2e.test.ts` case C, "timed out: an ask_sent row". Cause not proven: the run overlapped the 5 h limit (real `claude`), but X5 changes the process probe the watchdog uses. Rerun that file alone, then merge only if green.
  - FB-49 P8 `worktree-agent-a79ed4c29b3b1dd96` (5af9374, `master` merged in): checks after the merge and `e2e:changed` not recorded.
  - FB-49 P10 `worktree-agent-a5587f0398a74a65f` (b64cb1e): built, review fixes in; `e2e:changed` not recorded.
  - FB-49 P4b-2b `worktree-agent-af8ba923e8bcbd544` (WIP on 5c499de): implementation far along (batch emitter, boundary check, ordering test, decisions entry); Opus review and full gate still owed.
  - Then: P4b-3, P11, the FB-49 epic gate, FB-82 X4.
- **Resumed 00:35** (the user: work until the weekly cap or 09:00; an external agent kill is not a stop): X5 branch updated with `master`, its `e2e:changed` running; P4b-2b, P8, P10 resumed on their branches by fresh agents. X4 after the 02:20 5 h reset.
- **Stopped 2026-12-17 ~23:55:** all four running agents (P4b-2b, P8, P10, FB-82 X5) were stopped externally (by the user or the app); nothing new launched since. Usage at the stop: weekly 21%, 5 h 89% (resets ~02:20). Stale `e2e.lock` removed (no e2e process alive). Uncommitted work saved as WIP commits on the branches; none merged:
  - FB-82 X5 `worktree-agent-a9a554ae3ea1f8356` (e50f310): built and reviewed (two passes, last patched no high), `npm test` 3400; its `e2e:changed` result is not recorded → run `e2e:changed` on the branch, then merge.
  - FB-49 P8 `worktree-agent-a79ed4c29b3b1dd96` (8276f39 WIP on 7af7007 "review fixes"): built, review fixes in; verification after the fixes unknown.
  - FB-49 P10 `worktree-agent-a5587f0398a74a65f` (26c0f8c WIP on db9fc17 "install, uninstall and doctor move…"): mid-implementation.
  - FB-49 P4b-2b `worktree-agent-af8ba923e8bcbd544` (cd0a52e WIP on 31418d6 "plan"): early implementation (25 files changed, uncommitted until the WIP).
- Resume: per branch, a fresh agent reads the plan (`_bmad-output/initiative-agent-hub-mvp/plan-fb-49-p8-usage.md`, `plan-fb-49-p10-cli-setup.md`, `plan-fb-49-p4b-2b-switch.md`, `_bmad-output/research-fb82-cross-platform-core/plan-fb-82-x5-process-table.md`) and the WIP diff, finishes and verifies. Then P4b-3 → P11 → epic gate; FB-82 X4.
- Merged:
  - 20:40 **Claude text catalogue** (107e04e): all 41 `LEGACY_CLAUDE.texts` codes in `packages/provider-claude/src/texts.ts` → manifest; `agents-poll-failing` → `poll_failing`; web test renders the launch form with the plugin manifest. On `master`: build, typecheck, biome, contract, `npm test` 3354; branch `e2e:changed` (full set) gate 54/54, vitest e2e 25 files / 95. Core restarted, `doctor` 0 failed.
  - 21:00 **FB-49 P6 rest** (52550ba): `attention.answer` is a Claude plugin op reached only through the gateway (`domain/attention/gateway-delivery.ts`; op value `{}`/`{gone}`/`{failed}`, plugin checks run under the `answering` claim); the watchdog status ask goes through the core control port (origin `watchdog`); a partial setModel (model took, effort refused) still records the model. On `master`: `npm test` 3361. Batch `e2e:changed` (catalogue + P6 rest, full set): gate 54/54, vitest e2e 25 files / 95. Core restarted, `doctor` 0 failed. Risks noted: `contract:check` does not track v2 op values; `attention.answer` op timeout 10 s vs host timeouts.
  - 21:15 **FB-82 X1** (merge after 52550ba): `packages/platform` (`paths`: homeDir/stateDir/expandHome/samePath/isUnder/resolveExecutable/isAbsoluteAnyOs; `power`: wake detector, drift on win32), `packages/cli/bin/agent-hub.mjs` launcher (old sh `bin/agent-hub` kept as a legacy link target), `cross-env` for `npm run e2e`. On `master`: `npm test` 3381; branch `e2e:changed` full set gate 54/54, vitest 95. Core restarted, `doctor` 0 failed.
  - 21:40 **Claude Code 2.1.351 supported**: fixtures `packages/core/fixtures/claude-2.1.351/` (E03 11/11), no drift against 2.1.348. `npm test` 3381; core restarted, `doctor` 0 failed, 4 warnings (was 6).
  - 22:10 **FB-82 X2**: Node hook shim `packages/hook-shim/agent-hub-hook.mjs` (same contract as the POSIX shim, parity test), `cli/src/install/hook-form.ts` (darwin/linux keep the POSIX shim byte-identical; win32 exec form), install/uninstall/doctor recognise both forms. `npm test` 3407; branch `e2e:changed` gate 54/54, vitest 95. `doctor` 0 failed. Not re-installed on this Mac (nothing changes here). To verify on the PC in X12: exec form gives Claude's pid as ppid; Node start time per hook.
  - 22:25 **FB-82 X3**: `@agent-hub/platform/fs` FileGuard (`openConfined`, `secureDir/File`, `renameReplace` with win32 retry, `writeAtomic`); the 4 `O_NOFOLLOW` opens, uploads self-heal, chmod sites and the installer's atomic writes go through it; darwin/linux syscalls unchanged. `npm test` 3424; branch `e2e:changed` gate 54/54, vitest 95. Core restarted, `doctor` 0 failed.
  - 22:50 **FB-49 P4b-2a**: shadow parity harness — `provider-claude/src/shadow.ts` builds `session.batch` items per signal (off in production: no callback, no projection), `core/test/support/claude-shadow.ts` applies them to a second plain `Roster` and compares stored records and exact wire JSON in every `roster*`/`background`/`reconcile` suite (no assertion changed); no contract gap that additive fields could not close (`StoredOwnSession` gains optional `removedAt`/`activityKind`/`activitySince`/`currentTool`). Only real-wire change: `steer` keys in schema order. `npm test` 3434; branch `e2e:changed` gate 54/54, vitest 95. Core restarted, `doctor` 0 failed.
  - Batch 2 on `master` (X1, 2.1.351, X2, X3, P4b-2a; `e2e:changed --since 52550ba`, 76 paths): gate 54/54, vitest e2e 25 files / 95.
  - Deferred (medium, pre-existing): with `providers` present the "no hooks for 10 min" notice is never raised (only the web's legacy path raised it; the plugin never emits it).

### To check in the morning (this run)

- Answering a permission/question card from the hub (desktop and phone) still reaches the agent (now through the plugin op).
- Launch form ("Запустити"): the "Дозволи" picker shows words (Питати перед інструментами …), not `option.permissions.*` codes.

## Where things are

- **Branches.** `master` is the working branch and is pushed to `origin` (`git@github-personal:YakovDY/agent-hub.git`); push it after merges without asking (the user, 2026-12-10). The local `main` holds the MVP merge 234f0ab (all six MVP epics, the meadow, FB-1…FB-48) and is an ancestor of `master`; it is not pushed. Story branches come from `master` and merge back with `--no-ff`.
- **Verification at the MVP merge:** build, typecheck, biome, contract, `npm test` 2474, `meadow:golden --check`, `npm run e2e` 54/54, vitest e2e 97/97 (parallel files). Since then FB-36 closed and FB-50 merged into `master` (npm test 2533; its branch ran `e2e:changed`: gate 54/54, 23 vitest e2e files green); the core migrated to schema 20 and the first auto-sweep removed 6 sessions asleep over 24 h.
- The user's core runs from this checkout's `dist/`; `doctor` 0 failures. Claude Code 2.1.348 supported (2026-12-16: no drift against 2.1.347); 2.1.347 supported earlier (no drift against 2.1.346); 2.1.346 supported earlier (2026-12-14: additive hook drift only; core restarted on schema 21, `doctor` 0 failures). After merging core changes: `launchctl kickstart -k gui/$(id -u)/local.agent-hub.core`, then `node packages/cli/dist/main.js doctor`.
- Tailscale on the Mac, the Android phone and the Windows PC; hub on HTTPS port 47843. The phone still has no push subscription.

## Done and accepted on 2026-12-09/10

E05 meadow (gate 19/20, epic closed), FB-20…FB-31, FB-33, FB-37, FB-38, FB-41, FB-43 (three themes), FB-45, FB-47, FB-48 accepted; FB-36 closed (failing Bash already arrives as `PostToolUseFailure`); FB-44 closed (stay on Chrome); FB-35 test infra (haiku everywhere in e2e, `npm run e2e:changed`, parallel vitest e2e files).

## Done since

- 2026-12-12: FB-54 (background-wait animations, both parts) built and accepted on the desktop; FB-67 phone chip fix built.
- 2026-12-14: backlog checked; a duplicate id fixed (the launch-form pickers are FB-68).
- 2026-12-14 evening: verification of the batch on `master`: build, typecheck, biome, contract, `npm test` 2649; `e2e:changed` (full set, shared paths changed): gate 54/54, vitest e2e 60/61 with `conversation` failing once on a nameless zombie child (passed twice alone; the check now skips `<defunct>`).
- 2026-12-15 morning: FB-72 (S1, S2a, S2b), FB-73 (S3–S5), FB-74 (S6–S8, S11, S12) merged; `npm test` 2985; `e2e:changed` full set: gate 54/54, vitest e2e 66/66 (after S2a/S11; S2b web only). Core restarted on schema 23.
- 2026-12-15 night: FB-58 S3 and FB-70 S1–S7 merged (three Sonnet branches); `npm test` 2864, `meadow:golden --check` no drift; `e2e:changed` selected nothing (web only). The overnight guard (`caffeinate`) runs until 09:00.
- 2026-12-14 late evening: second batch (FB-69, FB-71, FB-55 puddle, FB-58 S1 art + S2, FB-62 S0–S5 with one Opus review per core story, 2.1.346 `can-use-tool` fixture) merged; `npm test` 2839; `e2e:changed` full set twice: gate 54/54, vitest e2e 61/61 and then 66/66 (with the new `uploads` file). Core restarted on schema 22.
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

### Built later on 2026-12-14 (second batch), to check (restart the core first; schema migrates to 22)

- **FB-69** rename: no button on the sidebar row (only "Перейменувати" in its ⋯ menu); in the chat, double-click the title (or focus it and press F2/Enter); no label.
- **FB-71** colour: Settings → Проєкти → Змінити → «Інший колір…» → palette and hex; the bar and the slimes follow; a preset still works.
- **FB-55** puddle: GIF `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/gif/fb-55-puddle-appear-shadow.gif`; in the hub, launch an agent and watch the shadow arrive with the dome.
- **FB-58 S2** asleep pile: with nobody asleep, the first agent to fall asleep sleeps where it stands; the next one walks to it; reload → one pile; a woken slime steps out; Settings → Галявина has the two new fields.
- **FB-62** uploads: paperclip in the composer, the launch form and `/m/` (drag-and-drop and paste too) → chips and thumbnails in the chat, "термін минув" after 12 h; the agent reads the file with no permission card in hub-hosted sessions; PhpStorm-held sessions ask once (allow for this session).
- **Claude Code 2.1.346** fixtures complete (`can-use-tool.json` recorded; doctor no longer warns `permission.prompt` for the fixture).

### Built overnight 2026-12-15 (third batch), to check (web only; reload the hub tab)

- **FB-58 S3** yawn: a slime that falls asleep ≥ 40 px from the pile yawns (wide yawn or nodding, at random), then walks and sleeps; the founder, nearby sleepers and slimes that appear asleep do not yawn. Production contact sheet `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/gif/fb-58-yawn-production-contact-sheet.png`.
- **FB-70 sidebar** (S1–S3, S5): each row has one "⋯" menu (Продовжити в хабі / Перейменувати / Прибрати per state); long titles wrap to 2 lines, in full on the selected row, full name in the tooltip; one orange chip "! чекає · дозвіл · N" instead of a separate mark; no files count; project names wrap to 2 lines, launch is "＋"; no "Ви увійшли як" line; Метрики and Налаштування on the attention line.
- **FB-70 chat header** (S4, desktop): row 1 back + title (up to 3 lines) with the project crumb and a short "активна" chip; tabs on row 2; rename by double click / F2 / Enter or "Перейменувати" in Інструменти; under 400 px Інструменти becomes ☰.
- **FB-70 phone** (S6, S7): sessions rows with the project line above a 16 px title (3 lines) and a "⋯" menu (44 px targets); chat header with "←" and the title, "Перервати" only while the session works, ☰ for the tools.

### Built 2026-12-15 (fourth batch), to check (core restarted on schema 23; start a NEW hub session to get session host 0.3.0)

- **FB-72** model and effort in the chat: in a hub-launched session, the chip after the paperclip ("Opus 5.5 · Високе"); ⌥M or a click opens the picker; pick Sonnet and an effort → the chip spins, then shows the new value, and dashed pills "Модель змінено: … → …" / "Зусилля змінено: … → …" appear on the right at their time (they stay after a reload). Terminal and PhpStorm sessions: no caret, the tooltip says why. A resting session: the choice goes with "Продовжити". The launch form uses the same picker.
- **FB-73** launch page (`Запустити` / "＋"): the card with the project head, a composer-like prompt box (⌘↵ launches), model/effort and "Дозволи" fields with one-line explanations, the foot with «Запустити» stays visible. History ("Історія" in the project menu): rows like the sidebar with "⋯" (Відкрити, Продовжити…), day groups, the Усі/Сплячі/Завершені filter, title search, auto-load.
- **FB-74** metrics (`/metrics`): section cards, ‹ › week stepper (`?week=`), stat tiles with 8-week sparklines, bar and segmented charts, hourly CPU/memory lines, answers per day by device, turns per day (counted from today on), p90 per wait reason; every card has "Таблиця".
- Known: `packages/web/src/api/events.test.ts` is timing-flaky under a loaded full run (passes alone).

### Built 2026-12-15 afternoon (fifth batch, web only), to check (reload the hub tab)

- **FB-75** composer: paperclip, the model chip (effort as a rising 4–12 px ladder) and icon buttons ⏸ Перервати / ■ Зупинити / ➤ Надіслати in one row with names on hover; the picker opens above everything; "Зусилля змінено" items are one line in an even column; "⋯" menu items left-aligned.
- **FB-76** metrics: hover the last row of a chart near a card's bottom → the tooltip shows in full above the next card.
- **FB-77** no sideways scroll: paste long code into the launch prompt → it wraps, the fields stay in the card; in a chat only code blocks and tables scroll sideways; Settings at the narrowest sidebar shows everything. Open choices: auto-widen the sidebar (recommended no); desktop "Дії" tool input/output keep wrapping (recommended yes).
- **FB-79** drafts: type and attach in chat A, open chat B, back to A → text and files are back; reload, project off/on, remove and return through History → the draft stays; send → cleared. Per device.
- Known flaky under a loaded full `npm test` (pass alone): `packages/web/src/api/events.test.ts`, `packages/session-host/test/host.test.ts` "a stale socket file is replaced" (temp dir ENOTEMPTY).
- New backlog: FB-78 (phone chat header at 320 px: "Перервати" breaks mid-word, the chip is cut).

### Built 2026-12-15 evening (sixth batch), to check

- **FB-80** stale spyglass: a monitor that ends by its timeout now drops after timeout + 60 s (core restarted; the OrionMarket "Оновлення залежностей - R4" spyglass should be gone).
- **FB-81** phone (`/m/`): Сесії → "Метрики" link in the head and a "Проєкти" section under the sessions (＋ launch, ˅ → Історія); launch with the model sheet and attachments → opens the new chat; History rows open the phone chat; metrics charts show tooltips on tap; chat header at 320 px: Interrupt is the pause icon, the chip reads in full (FB-78); Налаштування: "Проєкти" card (rename, colours incl. the palette, ignored folders, sleep) and "Спарити інший пристрій" in "Пристрої". The projects section under the session list: accepted by the user 2026-12-15.
- Known small: at 320 px the "Налаштування" tab label touches the right edge; the phone metrics page keeps the large desktop "← Сесії" button.

### Built 2026-12-15 night (FB-72 follow-up, core only), to check (core restarted)

- **FB-72 PhpStorm model switch:** in any PhpStorm-held session the chat's model chip now opens the picker (model only; the effort line is read-only, "змінюють у PhpStorm"); pick a model → one "Модель змінено" item, the next reply comes from that model. PhpStorm's own selector does not follow. PhpStorm and terminal sessions show the effort of their latest reply read-only. `set_model` body verified on a live session (`spikes/fb72-probe/README.md` 4c). Merge 11eee7e: npm test 3074, `e2e:changed` full set: gate 50/51 with E06 push timing out once under the FB-49 load (E06 alone 9/9), vitest e2e 32 files / 103 tests.
- FB-49 P6 (control on API v2) must carry this route over: the plugin channel of `sessions.setModel` in `steer-commands.ts` and `SessionSettings.pluginModelSent`.
- `doctor` warns that Claude Code 2.1.347 is not in `supported-versions.json` yet (fixtures not recorded).

## FB-49 run (started 2026-12-15 17:40, stops at the weekly reset 2026-12-16 07:00)

- Design: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md` (AD-99…AD-118), user answers in `docs/decisions.md`.
- P1 contract merged into `master` (510a96d).
- The first orchestrating session (PhpStorm) died at 21:10 with P2/P3a/P3b committed and P7 uncommitted; session `4b654fdb` took over at 02:25.
- Merged into `master` 2026-12-16 night: P3a, P3b, P2 (gate 54/54, vitest e2e 103/103), then Claude Code 2.1.347 fixtures (no drift), P7 (web; one Opus review, 6 fixes, 3 deferred low/medium noted in its plan) and P9 (reference plugin `examples/provider-reference`, `providers.e2e.test.ts` with 17 `it.todo` steps waiting on P4/P5/P6/P8/P11, `docs/providers.md` rewritten) — gate 54/54, vitest e2e 33 files / 120 tests. Core restarted on the new schema; `doctor` 0 failures.
- P4 merged (73ba01b): `packages/provider-claude` is a first-party inline plugin (`npm install` links it; without the link the core boots WITHOUT Claude, only a `provider_off` log line — deferred review finding). Branch gate 54/54, vitest e2e 120/120; the user's core restarted on it: `provider_prepared`/`provider_started` logged, live sessions tracked, `doctor` 0 failures. Temporary seam `core/src/providers/claude-seam.ts` (`inlineServices`) to shrink in P5/P6.
- **P4b (designed, not built; `_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/design-fb-49-p4b-sessions-upsert.md`: P4b-1 contract + batch path, P4b-2a shadow parity harness, P4b-2b the switch (full gate), P4b-3 `hosts`/census to storage; order P5 → P6 → P4b-1…3, P11 after P4b-2b; no user questions):** the two P4 items left out — Claude sessions and activity through `session.upsert` (today still `ClaudeSessions`, a 2 000-line reducer: a rewrite, needs a short design pass first) and `hosts` + census into `provider_state` (`hosts` has an FK to `sessions` and is read by retention, ghost removal and uploads; fits with P6). Also: the core's `legacyConfigKeys` is still a constant duplicated in the package (parity test pins it).
- P5 merged (db952c2): commands, models, conversation page/outline/live stream and artifacts reach the Claude plugin through the gateway; branch gate 54/54, vitest 124; on `master` gate 54/54, vitest 137/138 with `conversation` tripping on the core's own `ps` child (test fixed to skip it, passes alone). Core restarted, `doctor` 0 failures. Left for P6/P4b: the history join (`HistoryEntry` lacks `customTitle`/`summary`), project-level commands/models routes still Claude-only, upload step `it.todo`. Behaviour change: hub setting items at a page boundary end on the older page's tail (order unchanged).
- P6 merged (partial, status in its plan `plan-fb-49-p6-control.md`): message, interrupt, stop, setModel (FB-72 plugin channel kept), launch (no `provider` with one candidate, `provider_required` with two, `GET /api/v1/projects/:id/launch` with `markersMatch`) and continue with takeOver are Claude plugin ops through the gateway; `agent-hub install` writes `configVersion: 2` + explicit `providers` (backs up `config.json`; the user's install was NOT re-run); boundary test with ratchets (check 4 pending P4b). One Opus review: 1 high (gateway timeouts) patched and re-reviewed by the orchestrator. On `master`: gate 54/54, vitest 34 files / 145 tests. Core restarted, `doctor` 0 failures.
- **Left from P6:** `attention.answer` and the watchdog status ask are not gateway ops yet (need a gateway-backed producer with async `vet`); `senderControl`/`steer-ports.ts` stay in the core until the API harness uses a fake gateway; upload e2e step `it.todo`; a partial setModel failure can lose the model record (medium, noted).
- P4b-1 merged: additive `session.upsert` fields, memory-only `display`, `session.batch` (one commit per batch), `sessions.seed`; Claude NOT switched yet. On `master`: gate 54/54, vitest 147/147 (+6 todo). Open for P4b-2a (medium, design gap): `StoredOwnSession` lacks `removedAt`/`activityKind`/`activitySince`/`currentTool`, and `removed:false` also clears a removal the user made — decide in P4b-2a. Low: `origin.source` not namespaced per provider; an empty `backgroundTasks` is now omitted from the wire.
- **To check (user bug 2026-12-17, not fixed): the Claude plugin's manifest has no text catalogue.** The launch form's permissions picker shows raw codes (`option.permissions`, `option.permissions.ask`, `.accept_edits`, `.plan`, `.auto`). Cause: since the core's snapshot carries `providers`, the web reads texts from the plugin manifest (`packages/provider-claude/src/plugin.ts` `texts`), which holds only `poll_failing`; the catalogue still lives in the web's `packages/web/src/providers/legacy-claude.ts`, used only when `providers` is absent. P4 was meant to copy it into the manifest (`plan-fb-49-p7-web.md`), and P6's `launch.describe` assumed "codes already in the web catalogue". Check every `LEGACY_CLAUDE.texts` code, not just permissions (`assistant.name`, `answer_at.*`, `take_over.*`, `steer_reason.*`, `settings_reason.*`, `chip.*`, `no-hooks`, `agents-poll-failing` vs the manifest's `poll_failing`), move the catalogue into the manifest before P6 deletes `legacy-claude.ts`, and add a test that renders the launch form (and the other users of `providerText`) with the plugin's manifest instead of `LEGACY_PROVIDER`, so a missing code fails a test.
- **Next session, in order:** P6 rest (attention answer + status ask through the gateway), P4b-2a (shadow parity harness), P4b-2b (the switch, full gate), P4b-3 (`hosts`/census to storage), P8 (usage in the chat), P10 (CLI setup via the plugin), P11 (context ring), then the FB-49 epic gate (full `npm run e2e` + full vitest e2e) and the user's acceptance.
- E2e runs share a lock: `.claude/worktrees/e2e-lock.md`.

## Other work merged the same night (to check)

- **FB-81 leftovers:** at 320 px the phone tab labels keep a margin; `/m/metrics` has the phone "←" header instead of the desktop button.
- **FB-46 S1:** Налаштування → Вигляд → "Галявина" Увімкнено/Вимкнено (per device, desktop); off → no meadow, the sidebar takes the width; a tab hidden for over 60 s frees the meadow and rebuilds it on return (slimes fade in ~300 ms). Worth a `footprint` check of the Chrome GPU process with the meadow off vs on.
- **FB-46 S2+S3** (merged): the decoded sprite copy is released once on the GPU; extra parts bake only when a slime needs them; an unused colour's atlas drops after 120 s. Checked in the showcase (real meadow renders). A colour's first arrival before an idle turn fades in instead of playing `appear`.
- **FB-46 S4** (merged): `npm run memory` (Chrome `--app` footprint, meadow on/off, typical and busy). Measured on `master`: meadow on ~417–433 MB (was ~530–564 before S2+S3), off ~268–290 MB; the meadow's share fell from ~265 to ~145 MB. Limits lowered to on 500 / off 360 / share 180.

## Next work, in order

1. The 2026-12-14 queue, FB-62 (S0–S5), FB-58 S2, FB-69, FB-71 and the FB-55 puddle fix are built and merged; they wait only on the user's look (lists above).
2. FB-58 S3 and FB-70 S1–S7 built overnight 2026-12-15 (list above).
3. **FB-49** full provider plugins (the big epic; its own session, design by the Opus architect first), then FB-64; FB-46 app optimisation; FB-10, FB-11 after the MVP.
4. **User bug reports of 2026-12-17 (diagnosed, details in `docs/backlog.md`), to build when the user says continue:**
   - **FB-88** (first: it loses sessions) — a removed hub-hosted session comes back after a core restart: `sessions.remove` leaves its host running and the host relink clears `removedAt` (`provider-claude/src/sessions.ts` ~1255); part 2 open: the bug-report session missing from the sidebar after its host idle-stopped and the core restarted (reproduce first).
   - **FB-87** — status ask also for an agent waiting on background work (an open permission/question still opens the request); the ask text in English with "answer in this conversation's language" (meadow `STATUS_PROMPT` and watchdog `askText`); status asks hidden from the hub's chat, answers kept.
   - **FB-84** — one failed model listing (5 s timeout) hides the launch form's model field and locks the chat model chip: retry once, no hidden field (show "unavailable · retry"), no web caching of a `none` answer, log the project id.
   - **FB-85** — the agent's `AskUserQuestion` questions and the user's choices shown in the chat (a conversation item in the contract, so other plugins can fill it).
   - **FB-3 follow-up** — subagent reports show in the chat as "Ви" again and catch the message navigation: hide them (the user's decision) by the transcript's `origin.kind: "peer"`, text rule as the fallback. Touches the same mapping as FB-85 and FB-87: build the three together.
   - **FB-86** built and merged 2026-12-17 (239936e): a session continued from History plays the slime's arrival animation (waits up to 1.5 s for its art, else fades in) — to check: continue an ended session from History with the meadow open.

## Designs waiting on the user's answers (2026-12-16 night)

- **FB-10 menu-bar icon** (`_bmad-output/initiative-agent-hub-mvp/design-fb-10-menu-bar-status.md`): a native Swift `NSStatusItem` app as a paired device (snapshot + events), autostart by its own LaunchAgent, `agent-hub menubar install|uninstall|status`; ~1.5–2.5 h in 3 stories. Questions: U1 add Swift to the repo (recommended) vs SwiftBar with a 5 s poll and a non-revocable identity; U2 a click opens the installed Chrome app window if a spike shows it can be targeted, else the default browser (recommended); U3 the icon shows only what needs the user, the working count stays in the menu (recommended).
- **FB-11 author → reviewer** (`_bmad-output/initiative-agent-hub-mvp/design-fb-11-author-reviewer.md`): "Рецензія змін…" on a session in a git tree; the reviewer is a fresh read-only launch at the project root that gets only a git diff (safe git flags, ignored/binary/large files and secrets excluded) as an upload; findings shown in the hub; "Надіслати автору…" only prefills the author's composer for the user to edit and send. Questions: U1 is the prefilled composer acceptable under "never pass one session's context into another" (recommended yes; stricter: a copy button only); U2 default reviewer Opus medium, remembered per project (recommended); U3 start the reviewer with auto memory off (recommended yes).

## Known open technical items
- Security note (FB-10 design): any process of the user (agents included) can mint pairing codes through the admin socket (`~/.agent-hub/admin.sock`, mode 0600). Existing exposure, worth its own ticket.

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

> Починаємо FB-49 — повноцінні плагіни провайдерів (будь-який LLM-агент працює в хабі як Claude, а сам Claude теж виноситься з ядра в плагін). Спершу прочитай docs/pause-status.md, у docs/backlog.md розділ FB-49 разом із доповненнями від 2026-12-15 (ліміти використання з плагіна; вибір агента для нової сесії, з одним зареєстрованим плагіном — він за замовчуванням; моделі й зусилля як логіка плагіна), а також `_bmad-output/initiative-agent-hub-mvp/brief-agent-providers.md`, `docs/providers.md`, рішення FB-15 у docs/decisions.md і архітектурний spine. Головне правило розподілу: плагін — джерело даних і логіки, ядро й інтерфейс лише передають і відображають; якщо плагін нічого не дає для елемента, елемент у хабі не показується зовсім. Перший крок — лише технічний дизайн від архітектора (Opus, скіл bmad-agent-architect): provider API v2 (операції, події, можливості, життєвий цикл, ізоляція, версіонування, загальні види віджетів для лімітів), перенесення Claude на цей API першим плагіном, еталонний плагін і документація, e2e з тестовим плагіном, розбивка на історії. Покажи мені дизайн і план до будь-якої збірки; питання, які вирішую лише я, збери разом із рекомендаціями. Перед кожним запуском бери свіжий замір ліміту; поточний тижневий ліміт можна використати повністю, але як тільки він оновиться на новий тиждень (момент `seven_day.resets_at` із заміру, зараз ~2026-12-16 07:00), не запускай нічого нового: скажи агентам закомітити роботу, збережи статус у docs/pause-status.md і зупинись. E2e на гілках дозволяю, пуш у master без підтверджень.
