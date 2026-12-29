# Pause status — handover of 2026-12-14 evening (temporary)

**2026-12-29: 0.17.3 = FB-133**: a slime is picked by its own shape. Web only; the touch points mapped over the real page in headless Chrome lie on the bodies alone. Published on GitHub the same day, the downloads equal the signed files.

**2026-12-29: 0.17.2 = FB-132**: a session started with a slash command or a skill shows its first message. Checked on seven real sessions (structure only) and by a launch in headless Chrome (`npm run controls:check`). 0.17.2 and 0.17.1 are on GitHub (8 files each equal the signed ones, the Windows update 0.16.0 to 0.17.1 passed). CI on macOS was red since 0.16.0 for a test only: GitHub's Macs are named by a UUID.

**2026-12-29: 0.17.1**: the line above the composer was drawn again at every update of the chat and its old copies stayed and did not close (0.17.0; the rail and the composer were siblings with one React key). `npm run controls:check` now counts the lines after updates and closes one; it failed on 0.17.0. Web only.

**2026-12-29: 0.17.0 = FB-128 to FB-131**, a quieter chat (read marks, the session's state as an icon, spelling, calm notices above the composer) and the false "another process" notice of WSL fixed at its cause.
Checked: build, typecheck, lint; `npm test` 6488 (one failure under load, green twice alone); `npm run controls:check` 323 panels; with real Claude the gate's E01 and E03 (25 steps) and ten vitest e2e files / 29 tests (the first runs failed on timeouts at a load of 50, green when it fell); all new states looked at in four themes. Not tried: the user's WSL, a real phone. Not published on GitHub: waits for the user's word.
To check: a message sent while the agent works (clock, then tick); a sleeping session (moon instead of the line below); a misspelt word; in WSL after its update the notice no longer comes and goes.

**2026-12-29: 0.16.1 = FB-127**: everything a control opens (lists, menus, popovers, dialogs) stays inside the window; the list of permissions in the form of a new agent ran past it.
Checked: build, typecheck, lint, `npm test` 6464, and the new `npm run controls:check` (headless Chrome: 306 panels, 5 window sizes, none cut). Web client only, so no run with real Claude. Not tried: a real phone. On the Mac. Not published on GitHub: waits for the user's word.
To check: a new agent, "Дозволи", in a low window.

**2026-12-28, 18:30: 0.16.0 = FB-126** (the computer's name in the settings, followed by linked hubs) **and FB-125** (icons in the header, a computer shown by its system and name).
Checked on the merged tree: build, typecheck, lint; `npm test` 6464; gate 54/54; vitest e2e 330 of 332 (both tests of `suggestion`: Claude Code sent no proposal within 20 s; green twice alone), with the name between two hubs and next to hubs of 0.3.1 to 0.15.0. Not tried: the PC, a real phone. Published on GitHub the same evening: release smoke on Linux, Windows and Windows under a Cyrillic folder, macOS on this Mac; the downloads equal the signed files. A real Windows update 0.12.0 to 0.16.0: passed.

To check, about 3 minutes:
1. Settings: "Ім'я пристрою"; the header's button shows it, when a computer is linked.
2. The header on the phone in the desktop view: everything in one line.
3. After the PC's update: a name set there. Computers linked before 0.16.0 keep the name they have here; only one linked anew follows.

**Accepted by the user on 2026-12-28 (evening): 0.13.0, 0.14.0 and 0.15.0** (FB-94 B1, FB-120 to FB-124). 0.15.0 is on GitHub: release smoke on Linux, Windows and Windows under a Cyrillic folder, macOS on this Mac, a real Windows update 0.14.0 to 0.15.0, the downloads equal the signed files.

**2026-12-28, 17:45: 0.15.0 = FB-121** (a context menu on the meadow), **FB-122** (the way to sleep after a sleeper was opened or handled) **and FB-124** (placeholders while a chat opens). Web client only.
Checked on the merged tree: build, typecheck, lint; `npm test` 6437 (one failure, a temp folder not empty at cleanup, now fixed); by the map of `e2e:changed` the web client needs no e2e. In headless Chrome: the menu on a slime and on empty ground, `/launch` after a reload, a carried sleeper walking back to its group. Not tried: "Продовжити" from the menu, Ctrl+click on a real Mac, the subagent's menu, touch. Not published on GitHub.

To check, about 3 minutes:
1. The right button (and Ctrl+click) on a working, an idle and a sleeping slime, on a subagent and on empty ground.
2. Carry a sleeper away, or open and close its chat: after a while it yawns, walks back and sleeps.
3. Open a chat of the PC: grey message shapes at the bottom instead of the small line.

**2026-12-28, evening: 0.14.0 = FB-120** (a sent message shows in the chat at once and waits there until the agent reads it) **and FB-123** (a removed session of another computer that still runs is in the history).
Checked on the merged tree: build, typecheck, lint; `npm test` 6417 (one failure, a file mode of the worktree, green after); gate 54/54; vitest e2e 45 files / 321 of 322 (`hooks`: under load the permission request overtook the "running Bash" state; green alone three times). The real agent's item carries the id of the answer, idle and mid-turn. Not tried: the waiting mark in the page with a real agent, a real phone, the PC. Published on GitHub the same day on the user's word, with the notes of 0.13.0: release smoke on Linux, Windows and Windows under a Cyrillic folder, macOS on this Mac; a real Windows update 0.12.0 to 0.14.0; the downloads equal the signed files.

To check, about 3 minutes:
1. While an agent works, send a second message, on the computer and on the phone: it stands under the chat with a clock and becomes an ordinary message once the agent has read it.
2. Remove a running session of the PC from the list: it is in that project's history with "Повернути в список". Only this Mac needs the update for that.
3. The mark in a chat of the PC needs 0.14.0 there too; until then that chat is as before.

**2026-12-28, afternoon: 0.13.0 = FB-94 B1** (messages, launch, continue, model and effort of Claude go through the same plugin protocol as any other agent's; nothing visible should change). No migration.
Checked on the merged tree: build, typecheck, lint; `npm test` 6391 (one failure, a temp folder not empty at cleanup, green alone); gate 54/54; vitest e2e 45 files / 321, with 0.5.0 to 0.12.0 linked on either side and a Claude session of 0.12.0 kept over an update and a rollback. Not tried: PhpStorm by hand, a real phone, the PC. Not published on GitHub.

To check in two days of ordinary use (then B2, permission requests, on the user's word):
1. A message from the hub shows once and as "Ви"; one typed in PhpStorm or a terminal is not marked as sent from the hub.
2. A file at launch and one with a later message: the agent reads both without asking.
3. Model and effort switched in a running chat, then the session stopped and continued: both stay.
If something is wrong: `agent-hub rollback` returns 0.12.0.

**2026-12-28: 0.12.0 = FB-116** (a computer through another one, the page can move to another hub), **FB-118** (one fixed node for the macOS service) **and FB-119** (messages between sessions, per project).
Checked on the merged tree: `npm test` 6313, gate 54/54, vitest e2e 36 files / 208 (three real cores in a row, releases 0.3.1 to 0.8.0 linked), the Mac updated and its core runs from `runtime/agent-hub`. Not tried: the road through a real `tailscale serve`, the PC, a real phone.
To check: section 7 of `_bmad-output/initiative-agent-hub-mvp/plan-fb-116-cores-as-gateways.md` (needs 0.12.0 on both hubs of the PC). FB-118: after the update macOS may ask for folders once more; then remove the old "node" rows in System Settings, Privacy, Files and Folders.
Published on GitHub on 2026-12-28 on the user's word, with the notes of 0.10.0 and 0.11.0, which have no release of their own; the downloads equal the signed files. If a workflow file changed on `master` after the release commit, `gh` refuses to make the tag: `git push origin <commit>:refs/tags/v<version>` first, then `release:publish`. Links stay one-way (the user, 2026-12-28).

FB-117 waits for the user.

**2026-12-28: 0.11.0 = FB-114** (a custom colour in both project forms) **and Claude Code 2.1.358 with Agent SDK 0.3.358.**
Checked: `npm test` 6163 (six failures: one real, the tested version of Claude Code not raised, fixed; five under load, green alone), gate 54/54, vitest e2e 34 files / 199, both forms in headless Chrome in three themes at 1200, 390 and 320 px. Not published on GitHub, on the user's word (nor is 0.10.0, which the user accepted).

To check, about 2 minutes: Settings, Projects: edit a project and register a new one; the multicoloured swatch at the end of the row opens the picker, HEX and R, G, B; all three show the same colour.

**2026-12-28: 0.10.0 = FB-115** (the agent's proposed next message in the empty composer: Tab, → or the small button takes it, Esc turns it down).
Checked: `npm test` 6159 (two failures: a file mode of the worktree, and a core start under load; both green after), gate 54/54, vitest e2e 34 files / 199, the page in headless Chrome with a real agent, desktop and phone size. Not tried: a real phone, a session of another computer. Not published on GitHub.

To check, about 3 minutes:
1. Launch a session from the hub, or continue one, and send two messages: about a second after the second answer the empty field shows a grey proposal; Tab puts it in, nothing is sent.
2. The same on the phone with the button in the field's corner.
3. A session that was already running before the update gets no proposals until it is stopped and continued.

**2026-12-23, night: 0.9.0 = FB-113** (the API says who wrote a message, the start of a conversation before a compaction is back, `createdAt`, `transcript_missing`) **and the FB-80 follow-up** (a finished background task leaves a session the hub hosts at once).
Checked: `npm test` 6121 (one run failed in `auth-e2e.test.ts`, whose file scan met a temporary file that vanished; green alone and in the full rerun), gate 54/54, vitest e2e 42 files / 257. The lost start was checked on a real transcript. Not tried: a real `Monitor` task in the SDK stream, the PC.

To check, about 5 minutes:
1. A long chat that was compacted: "Раніше" reaches its first message.
2. An agent launched from the hub that waited for a background command: the slime stops waiting when the command ends.
3. The PC's hubs (Windows, WSL) need 0.9.0 too: their sessions get the new fields only then.

FB-94 B1 is brought up to 0.9.0 on the branch `fb-94-b1`; it is a release of its own, on the user's word, after a day or two on 0.9.0. Checked there: `npm test` 6174, vitest e2e 42 files / 284, every gate group green (E03 step 5 failed once and passed alone: the poll saw the question 7 ms before the hook, and the test took the first, already replaced request; the test should take the open one).

The Mac runs 0.9.0; the user looked at it and had it published on GitHub on 2026-12-24. Checked for it: release smoke on Linux, Windows and Windows under a Cyrillic folder, a real Windows update 0.8.0 to 0.9.0, the downloads equal the signed files. The first CI run without `[skip ci]` found three tests that held on macOS only; fixed, Linux green. Once, in a container, a core of `install.test.ts` exited at start (cause unknown; green alone four times and in CI).

**2026-12-23, evening: released 0.8.0 = FB-109** (dates in the chat), **FB-110** (the permission mode switched from the chat) **and FB-112** (an update in WSL never stops a hub it could not start again; a slow Tailscale is not reported as stopped).
Checked: `npm test` 5952, gate 54/54, vitest e2e 42 files / 257, the rehearsal in Docker (all steps), release smoke on Linux, Windows and Windows under a Cyrillic folder, on macOS on this Mac (GitHub had no free macOS runner), a real Windows update 0.7.0 to 0.8.0. Not tried: a real WSL, a real phone, a live PhpStorm session.

To check, about 10 minutes:
1. A chat: day dividers; the full date when the mouse is on a time; on the phone a long press on a time.
2. The shield chip beside the model chip: switch a running session to "Лише план" and back; a resting session continues in the mode the chip shows.
3. A PhpStorm session (not one with important work): switch the mode from the hub. The route was read in the plugin's code and never tried on a live session; PhpStorm's own selector may keep showing the old mode.
4. In WSL after the update: `agent-hub doctor`. If WSL loses Windows programs again, the update must refuse and leave the hub running; `~/.agent-hub/logs/update-run.log` shows it.

**2026-12-23: 0.7.1 = FB-111** (permissions granted in the hub for a PhpStorm session in auto mode were denied: the hook `allow` no longer carries `updatedInput`; probe `spikes/fb111-probe`) **and Claude Code 2.1.357 checked** (fixtures, shapes, `testedUpTo`). `npm test` 5979, gate 54/54, vitest e2e 32 files / 196. To check: grant a git command for a PhpStorm session in auto mode from the hub; it runs.

Where work stopped and how the next session resumes. Delete this file once its items are picked up. The durable records stay in the ticket tree (`tickets.py status`), `docs/decisions.md` and `docs/backlog.md`.

## Morning list, 2026-12-23 (start here)

The run of 2026-12-22 evening to 2026-12-23 07:00 built everything open in the backlog that needs no decision of the user. The Mac's hub runs 0.6.3 (since 10:32); of the PC's hubs, the Windows one reports 0.3.0.

**1. Update the PC (Windows and WSL), then check.** Easiest once the repository is open: take `updates.source` out of each hub's `config.json` (it names a folder), then update from GitHub. Until then the files of release v0.6.3 go into that folder by hand. The step fetches the Agent SDK from npm, so the PC needs the internet. A session that was live before the update keeps running. An update from 0.3.0 on Windows may say "the run did not start" although it succeeded (fixed in 0.3.1): look at the version after two minutes, do not run `agent-hub restart`.

**Released as 0.7.0 on 2026-12-23: FB-108,** updates that install themselves while nobody uses the hub (a switch in Налаштування → Оновлення, off by default, per hub); README with Tailscale and the Chrome app step by step. Checked: gate 54/54 (E01 to E03 in one run, E04 and E06 in a second one after a test core was slow to start), vitest e2e 32 files (two of them timed out under load, green alone), `npm test` 5978, the rehearsal in Docker and its step `m` (the hub updated by itself 13 minutes after the last action, the session lived on), release smoke. To look at: the switch in the card.

**2. The check list for the PC:** `_bmad-output/initiative-agent-hub-mvp/plan-fb-83-r6-r8.md`, section 8, twelve steps in Ukrainian (files both ways, launching, writing, adding a project there). Besides it: a file over 50 MB that is not a video says "too large"; one permission of an agent on Windows answered from the Mac; a folder may ask for trust once more; adding a project of the PC asks for a confirmation there once.

**3. On the Mac, about 5 minutes:** Історія and old conversations (they now go the way every plugin's do), "Ви" marks on your messages, launching, continuing, a permission. `agent-hub doctor`: no failures. One's own interface: `agent-hub interface create ~/my-interface`, then `agent-hub interface try ~/my-interface/site` (nothing of the daily hub changes); the interface that another agent built from the kit is in `~/Library/Logs/agent-hub-overnight/kit-trial/`.

**4. Decisions only the user can make:**
- **The opening (2026-12-23).** Decided: Apache License 2.0; GitHub's noreply address in the commits; a new repository `agent-hub` with the cleaned history, the old one private as `agent-hub-private` (`docs/decisions.md`). Done: the history uploaded while the repository is still private, two scans of every object without a finding, release v0.6.3 built from it. Checked on that code: gate 54/54, vitest e2e 32 files / 196 tests, `npm test` in three parts (two failures under load, green alone; one test fixed), release smoke on macOS, Linux, Windows and Windows under a Cyrillic folder. **The user opened it on 2026-12-23;** the downloads work without a sign-in and equal the signed files.
- Smaller, with the recommendation: private vulnerability reports on GitHub (yes, when opening); removal of the old releases that carry the Agent SDK (yes, once all computers are updated); the full name in the README's credits (as it is now); npm packages for the client library (not now); an English interface before opening (the pages are Ukrainian only); publishing `_bmad-output/analysis-e2e-scaling/`, the usage figures of `spikes/p8-probe` and the fb-76 charts (harmless, but the user's own numbers); the interface from the trial as a second example (yes).
- May B1 of FB-94 go into the daily hub (as 0.7.0)? Recommended: after one or two days on 0.6.3. Then two days with it before B2 (permission requests).

**5. Changed from the accepted design:** section 2.4 of FB-83 (one usage reading merged from two computers) was dropped. Equal reset times do not prove the same account, so each chat shows the reading of its own computer with its age.

## Earlier lists, 2026-12-19 to 2026-12-22

Everything below is in `master` and runs on the user's hub; `main` equals `master` since 2026-12-19 14:05 (accepted by the user; full verification: `npm test` 4478, gate 54/54, vitest e2e 35 files / 180; the user's database is at schema 26, the copy before it is `~/.agent-hub/backup/hub-pre-0026.db`). Details per item are in the run log further down.

**To check, about 10 minutes in the hub:**
1. A chat where subagents reported: no reports signed "Ви"; the navigation through your messages skips them.
2. Permission and question cards, the subagent line, launching, continuing from Історія: as before (desktop and phone).
3. Launch a session with a file and leave the page at once: the agent can read the file.
4. The evening batch of 2026-12-18: questions as cards in the chat, slamming a slime, a removed session that still runs is in Історія with "Повернути в список".
5. Continue a session from Історія: the header says "активна" by itself.
6. GitHub → Actions, the run of the last push: macOS and Linux must be green, Windows may be red.

**Decided by the user 2026-12-19:** FB-49 accepted, FB-93 and the three chat details accepted (all merged, with the cleanup migration, schema 26), FB-95 accepted and next to build, FB-94 agreed after it.

**Seen and confirmed by the user 2026-12-19:** FB-93 (the divider and the earlier part), one scrollbar in "Інструменти", no code in the reason line.

**2026-12-21, evening: FB-95, FB-96 and FB-97 built and merged (accepted 2026-12-22)** (in `master`, not in `main`; schema 27, the copy before it is `~/.agent-hub/backup/hub-pre-0027.db`). `npm test` 4612; the last full e2e, on FB-96/97 with FB-95 in it: gate 54/54, vitest e2e 36 files / 189. In the run for FB-95 alone one watchdog e2e got `parent_busy` instead of `daily_cap` while builds ran beside it; it passed alone and in the later full run.

**To check (about 10 minutes):**
1. Налаштування → Проєкти: "Вибрати теку", on the computer and on the phone; walk to a folder and register it. A path like `C:\Users\me\proj` on the Mac gets a reason in words.
2. Launch an agent in that new project, in a folder Claude Code has never worked in: the hub asks about trust once; "Не зараз" keeps the text; the second launch does not ask. The other projects never ask.
3. The missing sign-in cannot be tried without signing out: look at the pictures, or run the throwaway check `AGENT_HUB_E2E=1 npx vitest run e2e/src/signed-out.e2e.test.ts` (no model request).
4. On the PC after the next update there: the folder browser starts with the drives (Windows) and takes `\\wsl$\...` in WSL. Only tested on the Mac with the Windows rules switched on.

**Known limits:** an expired sign-in is known only after a turn fails; in a folder that is not trusted yet the launch form does not offer the project's own commands (reading them would run its hooks); network folders on Windows are not offered. The first e2e runs of FB-95 made about 5 small haiku turns on the user's account before the test profile was isolated properly.

**2026-12-22: FB-95, FB-96, FB-97, FB-98 and FB-64 accepted by the user.** (Built 2026-12-21.) The hub now runs from a released bundle (0.2.8 since 2026-12-22; GitHub releases v0.2.1 to v0.2.8 published; `~/.local/share/agent-hub/current`); releases are made on this Mac (`AGENTS.md`). Full verification on the joined code: `npm test` 4876, gate 54/54, vitest e2e 36 files / 189, rehearsal with a real systemd 13/13. A real update 0.2.0 to 0.2.1 on this Mac through launchd kept the live session and the data. Database copy before the move: `~/.agent-hub/backup/hub-pre-bundle-0.2.0.db`.

**To check (about 10 minutes):**
1. Settings → Оновлення on the computer and the phone: version 0.2.1, "Це остання версія" after "Перевірити".
2. `agent-hub status` and `agent-hub doctor` in a terminal: the command now comes from the bundle.
3. **Done by the user 2026-12-22:** on the PC the Windows and WSL hubs were installed from 0.2.6 (taking over the checkout installs) and updated to 0.2.7 through the hub with a folder as the update source. Found on the way and fixed: tar.exe could not read a non-ASCII file name (0.2.6: test folders out, .NET and the hub's own zip reader); an old task made with administrator rights refused `/Create` (the user deleted it as administrator; since 5a235fce the hub removes and makes it again or says how); `install.sh` had CRLF in WSL (`.gitattributes`). While the repository is private, the hub cannot read GitHub releases (404, said so in 0.2.8); the PC hubs use a folder as `updates.source`.

**2026-12-22 fixes, each released and installed on the Mac:** agents launched by the hub get the login shell's PATH (0.2.2; before, a service PATH without nvm and Homebrew); the remote check runs the Tailscale app as the CLI (0.2.1); old versions are removed after an update again (0.2.3 to 0.2.5: hosts found by their title, `ps`/`lsof` by full path).
4. Before the repository goes public: its own check (personal data and history, licences, Anthropic's terms).

**Known limits:** a new version whose core exits at once is found after 150 s; `install.ps1` and the Windows switch have not run on Windows; publishing on GitHub needs `gh` signed in on this Mac (`brew install gh && gh auth login`).

**Run of 2026-12-22 evening to 2026-12-23 07:00 (the user's word at 18:05):** use the whole weekly limit until the morning and build everything open in the backlog, without stopping after the tasks in work.

- **Released as 0.5.0, on the Mac since 01:48 and on GitHub (private repository):** FB-83 R5 with FB-104 and R6, R7, R8 without the PC; FB-102, FB-103; FB-105 (no Agent SDK in the archives, it comes from npm and is checked); FB-106 whole (described API, `/own/`, client library, start kit, example, guide, `agent-hub interface try`); FB-107 (audit fixes). Database schema 31, the copy before the update `~/.agent-hub/backup/hub-update-0.4.0-to-0.5.0.db`.
- **Checked on that code:** `npm test` 5755; gate 54/54; vitest e2e 31 files (117 + 66 tests) and `machines-old`; the release smoke with a real hook on Windows, macOS (here) and Linux; real Windows updated from 0.3.1 to 0.5.0-rc.1.
- **Trial of the interface kit:** an agent that saw only the kit built another interface (one matter at a time, for a tablet) in seven minutes; the result and its pictures are in `~/Library/Logs/agent-hub-overnight/kit-trial/`.
- **Released as 0.6.0, on the Mac since 03:25:** FB-94 part A without A5 (default provider as data, Claude's settings, session host, history and conversation in its plugin; one bridge file left in the core). No migration; the copy before the update is `~/.agent-hub/backup/hub-update-0.5.0-to-0.6.0.db`. Checked: gate 54/54, vitest e2e 41 files / 256 tests, `npm test` 5909 (three failures under heavy load, green three times alone), the rehearsal in Docker with an update from 0.3.1 (one step ran out of its 90 s under load, all eight of that part green on the repeat), release smoke on macOS, Windows and Linux.
- **Released as 0.6.1, on the Mac since 04:13 and on GitHub (0.6.0 was not published there):** FB-94 A5 (health, logs, census, storage and the hook port). Checked: gate 54/54, vitest e2e 41 files / 256 tests, `npm test` 5921 (one wrong test fixed, one load failure green alone), release smoke on macOS, Windows and Linux. One gate step failed once and passed in 31 repeats, cause not found: "Open technical notes" in `docs/backlog.md`.
- **Released as 0.6.2, on the Mac since 05:30:** a hub that gets no hooks says so on the pages (computer and phone); after an update that went back by itself the Оновлення card asks to look through "Пристрої" when the list could not be compared; `agent-hub.cmd` for a Windows profile with letters outside ASCII; the phone's tab "Налаштування" fits at 320 px. Checked: gate 54/54, vitest e2e 41 files / 256 tests, `npm test` 5940, all green at the first run; release smoke on macOS.
- **Ready, not released: FB-94 B1** (sending, launching, continuing, model and effort through the protocol) on the local branch `fb-94-b1`, on top of 0.6.2. Reviewed (six medium defects in slow or failed operations fixed), gate 54/54, vitest e2e 41 files / 274 tests, `npm test` 5967, hosts of 0.5.0 and 0.6.1 driven and a rollback to 0.6.1 tested. It changes how every message leaves the hub, so it waits for the user's word and a day or two on 0.6.2.
- **Audit:** report outside the repository in `~/security-audit-skill/agent-hub/run-1`: nothing critical or high, 6 medium, 3 low; `npm audit` clean.
- **History and opening:** done on 2026-12-23, see the top of this file.

**2026-12-22, built: FB-83 with FB-99, first stage** (R1, R2, R3, R4 and the label part of R7; plan `_bmad-output/initiative-agent-hub-mvp/plan-fb-83-stage-1.md`). Released as 0.3.0, installed on the Mac; database schema 29, the copies before it are `~/.agent-hub/backup/hub-pre-0028.db` and `hub-pre-0029.db`. **Stopped here as the user answered (question 5): R5 to R8 and FB-94 start only on the user's word.** Local `main` = f65cf373 (everything accepted until 2026-12-22 and the support of Claude Code 2.1.355), not published; the first stage is only in `master` until the user accepts it. Full verification on the joined code: `npm test` 5220, gate 54/54, vitest e2e 37 files / 207; after the last small change (metrics) core and contract 1502, gate 54/54 and vitest e2e 28 files / 149 again.

What works: projects and sessions of another computer in the lists, with its name; reading their conversations live; permission requests, questions and subagents, with answers from here; states when the other computer is offline; pairing from the pages with a six-digit code. What does not yet (R5, R6): launching and writing to agents there, their files, pictures and shared artifacts. Checked on two temporary cores on this Mac, also through a real `tailscale serve` (`spikes/fb83-probe/README.md`).

**Confirmed by the user 2026-12-22:** the Windows hub runs 0.3.0 and is connected to the Mac's hub. Asked for on the way: FB-104 (add a project of another computer from here); new sessions there are R5.

**Found on the PC 2026-12-22, fixed in 0.3.1:** on Windows every write of `update.json` emptied it for about a second, so `agent-hub update` said "the run did not start" after an update that had succeeded; the `agent-hub restart` that followed stopped the core while its logon task was gone, and nothing could start it (`agent-hub install --yes` brought it back). Now the record is never emptied, `restart` leaves the core alone when the task is missing, `install` and `restart` wait 60 s instead of 10 (a start on that PC takes about 14 s), and the service runner dates its log lines. **How the task vanished is not known:** the same files on a GitHub Windows machine (`.github/workflows/windows-update.yml`: install 0.2.7, update to 0.3.0, three restarts) kept it. If it happens again, turn on the Task Scheduler's own log first.

**To check (about 15 minutes, needs the PC; the connection itself is confirmed for Windows):**
1. On the PC update both hubs, Windows and WSL, to 0.3.1: put the files of release v0.3.1 (`manifest.json`, `manifest.sig`, `agent-hub-0.3.1-win32-x64.zip`, `agent-hub-0.3.1-linux-x64.tar.gz`) into the folder set as the update source, then Налаштування → Оновлення → "Перевірити" and update, in each hub.
2. On the PC in each hub (`http://localhost:47800` and `http://localhost:47810`): Налаштування → Комп'ютери → turn on "Доступ з інших комп'ютерів". Never proven on Windows and WSL: send the text the card shows if it refuses.
3. On the Mac: Налаштування → Комп'ютери → "Додати комп'ютер", choose the hub, compare the six digits, press "Дозволити" on the PC. Pair one hub at a time: both share one tailnet address.
4. Rename them there ("Windows", "WSL") in the row menu. Their projects appear with that name beside the project.
5. Open a chat of the PC, let an agent there ask for a permission, answer it on the Mac or the phone.
6. Put the PC to sleep: its projects say "не в мережі з …" after about 30 s, an open request stays without buttons; wake it: all comes back by itself.

**Known limits of the first stage:** a computer with a session idle for more than 24 h drops it from the list while it is offline; restarting the Mac's hub while the PC is offline hides the PC's open requests until it returns; more than 500 projects of one computer are cut without a word; desktop notifications and metrics name the project without its computer.

**GitHub CI** was red before this work and had been for a long time; found and fixed 2026-12-22: tests that read this Mac's own folder trust, waits counted in event-loop turns, a formatter check broken by CRLF on Windows. The Linux sequence is green in the container. Still open, not caused by this stage: the Windows unit tests fail in great number and run over 25 minutes (does not block, the Windows half of FB-82 X11), and GitHub does not always give a macOS runner. 

**Old test cores:** about 57 orphaned `agent-hub-core` processes of earlier sessions (left by `update-bundle.test.ts`, fixed 2026-12-22) still hold ports between 47820 and 49150; they go with a restart of the Mac, or on the user's word.

**2026-12-21: FB-100 (command autocomplete anywhere in the message) and FB-101 (header of a chat from Історія) built, merged and accepted by the user** (`npm test` 4506, gate 54/54, vitest e2e 26 files / 125; in `master`, not in `main`).

**FB-83 answered 2026-12-19** (section 9 of its design; Windows and WSL both).

**FB-10 and FB-11 are not built** (2026-12-19, `docs/decisions.md`). No open design questions are left; FB-64 (updates) waits for the user's go to plan it.

**Windows and WSL checked by the user on their PC 2026-12-19, every check of the guide passed** (`_bmad-output/research-fb82-cross-platform-core/install-windows-wsl.uk.md`): two cores side by side, native on 47800/47801 and WSL on 47810/47811, autostart, restart with a live session, restart after a crash, hooks. No `tailscale serve` on the PC. Both stay installed for FB-83. Feedback from it: FB-96, FB-97.

**Can be deleted on this Mac:** the Docker images `agent-hub-linux*` and `agent-hub-x11*` and the stopped container `x11-dev`; the logs in `~/Library/Logs/agent-hub-overnight/`. Keep the database copies in `~/.agent-hub/backup/` until FB-49 is accepted.

## Overnight run 2026-12-17 → 2026-12-18 09:00 (FB-49 rest + FB-82 batch A)

- Guard: `scripts/overnight/overnight.py start "2026-12-18 09:00"` (caffeinate, 5 h floor 30%); weekly cap for this run **40%** (12% at start, 19:59); STOP flag `~/Library/Logs/agent-hub-overnight/STOP`; usage log `~/Library/Logs/agent-hub-overnight/usage-poll.log`. Nothing merges into `main` (after the user's acceptance).
- Plan: FB-49 P6 rest → P4b-2a → P4b-2b → P4b-3 → P8 → P10 → P11 → epic gate (full `npm run e2e` + full vitest e2e); in parallel FB-82 X1 → X2, X3, X4, X5; plus the Claude text catalogue bug (below, "To check").
- **2026-12-19 08:12: the last code merge of the run.** Second FB-49 slice: three plain types moved from the core to the contract, the Claude plugin's list of core imports 29 to 26; the built JavaScript is the same but for one comma, so no e2e and no restart. `npm test` 4450.
- **2026-12-19 08:10: the two-agent screens checked in a real browser, one fix merged.** History, request cards, conversation, launch page and session lists with Claude (a stub) and the reference plugin, desktop and phone: nothing high or medium; answers and continues reach the right agent. Fixed, for Claude too: the header kept "неактивна" after a session was continued from the history until the page was reloaded; it now follows the session list (seen in the browser: about 0.5 s). `npm test` 4450. Pictures: `~/Library/Logs/agent-hub-overnight/two-agents/shots/`.
- **2026-12-19 07:23: the current master is green on Linux** (container run `night-master-1219`, 7601bb68): the static checks, `npm test` 4427, `providers.e2e` 50. Also merged: a fix of the rare failure in `session-host/test/host.test.ts` (the test removed a folder a second host still used).
- **2026-12-19 06:55: last merge of the night.** New `e2e/src/providers-mixed.e2e.test.ts`: Claude and the reference plugin connected to one core (history, lists, requests, continue, switching the plugin off); it found no defect. FB-49 leftover: the clock, the logger type and the activity rule moved out of the core (`@agent-hub/platform`, the contract); the Claude plugin's list of core imports went from 32 to 29. Full verification: `npm test` 4447 passed, gate 54/54, full vitest e2e 35 passed files / 180 passed, first run. This push runs the CI.
- **2026-12-19 06:30: the missing-hooks notice and Claude Code 2.1.353 merged.** Notice: the hub says "Хуки Claude Code не доходять" when a session outside the hub works for a minute or more and no hook of it arrives within 10 minutes; before, the Claude plugin never raised it. A probe on a real terminal session showed that open menus and `/context` send no hooks, so they do not count. Known limit: a shell command typed with `!` that runs longer than 10 minutes would raise it until the next hook. 2.1.353: fixtures identical in structure to 2.1.352. `npm test` 4446, gate 54/54, vitest e2e 25 files / 118.
  - **For the user, FB-93** (`docs/backlog.md`): after a context compaction the chat and "Мої повідомлення" show only the newer part. Built on a branch, not merged: see the morning list.
- **2026-12-19 05:55: FB-49 P14 and the FB-3 follow-up merged.** P14: project history, opening and continuing from it, and the project's command and model lists work for any plugin; a slow or failed agent does not hold the others back, and the history page names the agents whose sessions are missing. One Opus review: no high, 5 medium and 3 low, all fixed. FB-3: reports of subagents and other agents are hidden in the chat and the outline again, by the record's own marker. Together: `npm test` 4412, gate 54/54, full vitest e2e 34 files / 172, first run. With Claude alone the history looks as before. Not covered by e2e: Claude and a second agent connected at the same time (unit tests only).
  - To check: a chat where subagents reported shows no such reports signed "Ви", and the navigation through your messages skips them; Історія opens and continues a session as before.
- **2026-12-19 05:25: FB-49 P13 merged**: for plugins other than Claude, files attached to a launch are bound to the session and shown in its conversation, worker plugins are asked to resync after the Mac wakes, and an answer carries the request's `rev`, so it cannot reach changed content. For every agent, Claude included: a file that is being sent can no longer be deleted (leaving the launch page used to delete it under a starting session). One Opus review, no high; 1 medium and 1 low, fixed. `npm test` 4366, gate 54/54, vitest e2e 25 files / 116. Three install tests no longer depend on the shell's umask.
  - To check: launch a session with a file, leave the page at once; the agent can read the file.
- **2026-12-19 04:40: FB-49 P12 merged**: approvals, questions, subagents with the watchdog, turns and files sent from the chat now work for any v2 plugin, not only Claude. Claude's producers are unchanged. Opus review: 1 high (an answer on an old card could approve changed content), fixed; second pass clean of high. `npm test` 4345, gate 54/54, full vitest e2e 34 files / 168, first run, no `it.todo` left in `providers.e2e`. No migration. Proven with the fake agent only, not with a real second agent.
  - To check: Claude's approvals, questions and the subagent line look and behave as before (desktop and phone).
- **2026-12-19 04:15: FB-82 X11, the Linux half, merged**: no product source changed. The whole CI sequence runs green on a real Linux (Docker, node 26): `npm test` 4236, `providers.e2e` 33; a built hub there starts, pairs, hosts a session with the fake agent and finds it again after a restart (`packages/core/test/built-product.test.ts`). The Linux CI job now blocks. Repeat it with `scripts/linux-ci/run.sh [label]` (`docs/environment.md`). On this Mac: `npm test` 4256, gate 54/54, vitest e2e 25 files / 101. The Windows half of X11 and X12 need the user's PC or the CI results. Docker images `agent-hub-linux-*` and `agent-hub-x11-*` and the stopped container `x11-dev` can be deleted.
- **2026-12-19 01:45: FB-83 design written** (draft, nothing built): `_bmad-output/initiative-agent-hub-mvp/design-fb-83-several-cores.md`. Another core appears as a provider plugin that signs in to it as a paired device with fewer rights; only the main core dials; content stays in memory. Eight stories R1-R8, about 14 500 changed lines (the old guess was 2 500-3 500), 11-14 h of agent time; the first stage (see, read, approve) is R1-R4 plus the machine label. R1 is the FB-49 gap above and is built now as P12. **Five questions for the user are in its section 9.**
- **2026-12-19 01:33: FB-82 X10 merged** (a79313c8): doctor, the Tailscale lookup and the listener check per OS; on Windows the state dir and the secret files get an access list for the user, SYSTEM and Administrators only, set before a secret is written. One Opus review (no high; 4 medium and 7 low, all fixed and proven). `npm test` 4249, gate 54/54, vitest e2e 25 files / 101. On the user's hub the doctor output is identical line by line, token modes unchanged, no warnings.
  - **First run on a real Linux** (Docker, node 26, arm64, master at 2d5633ae): install, build, typecheck, lint and contract check green without a change; unit tests 4027 passed, 6 failed, mostly tools that differ (`script`, `lsof`, `time`). X11 fixes them.
  - **The Windows check for the user (about 30 minutes), in this order:** steps 1 to 9 of `_bmad-output/research-fb82-cross-platform-core/plan-fb-82-x9-service.md` (install, autostart, restart, sign out and in, uninstall), then steps 11, 12 and 17 of `plan-fb-82-x10-doctor.md` (private files, doctor, Tailscale). Everything else in the two lists is optional: step 10 and the WSL part only if agents run in WSL.
- **2026-12-19 01:07: FB-82 X9 merged** (93dd5c7c): `ServiceManager` for launchd, Task Scheduler, systemd user and WSL; `agent-hub restart` on every OS. macOS proven identical by a before/after run of six install scenarios. One Opus review, no high. X8 plus X9 together: `npm test` 4147, all gate groups green (E04 and E06 in a second run, see below), full vitest e2e 34 files / 154. On the user's hub: no warnings, the hub session relinked. **For the user:** a 30-minute check on the Windows PC is written in `_bmad-output/research-fb82-cross-platform-core/plan-fb-82-x9-service.md` (and `plan-fb-82-x10-doctor.md` after X10), to run when X10 is merged. WSL decision to know: the WSL core is started by a Windows logon task, because systemd services do not keep a WSL instance alive.
  - **The guard was ended early at 00:19**: a subagent ran `guard.mjs done` (it shares the session id), the Mac slept 00:20-00:54 and an E04 step timed out. The guard was started again with the same conditions; `done` is now refused while the session has running subagents.
- **2026-12-19 00:01: FB-82 X8 merged** (db16b1f8): admin and session-host connections go through `@agent-hub/platform/ipc`; Unix sockets on macOS and Linux as before, random named pipes with a mutual token handshake on Windows. Two Opus passes (1 high, fixed; the second clean of high). `npm test` 4091, gate 54/54, vitest e2e 25 files / 101; upgrade and downgrade with running hosts checked on two real builds. On the user's hub: same socket modes, the hub session relinked, no warnings. No pipe has run on a real Windows. Deferred: a confirmed storage write for the host record on Windows. Also merged: the causes of the last two unstable unit tests (`poller`, web `events`); all four are fixed, 0 failures in 36 to 72 runs each under load.
- **2026-12-18 23:26: FB-82 X7 merged** (e575d57): process lifecycle in `packages/platform`, pid plus start time for the core lock and the session hosts, `POST /admin/v1/shutdown` (the macOS CLI does not use it), `claude.exe`/`claude.cmd`, Swttch on macOS only. One Opus review, no high. `npm test` 4033, gate 54/54, vitest e2e 25 files / 101; upgrade and downgrade with a running host checked on two real builds. On the user's hub the running hub session relinked, no warnings. The Windows and Linux branches are tested with fakes only. Merged with it: the real causes of two unstable unit tests (`watchdog/ask`, `uploads` sweep).
- **2026-12-18 22:51: the evening batch is merged** (776edb1): FB-85, FB-87, FB-90, FB-82 X4 and X6, Claude Code 2.1.352. Opus reviews: FB-85 2 high and FB-90 1 high, all fixed, second passes clean of high. `npm test` 3968; gate 54/54 (E01, E02 and E03, E04, E06 in two runs on the same product code); full vitest e2e 34 files, its one failure (`hooks`) was the test taking a context-only update for a state change, fixed, 5 of 5. Core restarted, the roster unchanged, no warnings, `doctor` 0 failed.
  - Found on the way and fixed in tests: a reconnect to a session host right after a close gets `error: busy` (proved by slowing the release); gate E01 step 8 and E03 step 6 expected the old history and tool-result behaviour.
  - **To check:** (1) an agent's question appears in the chat as a card with your answer; a tab opened before the update needs one reload; (2) slam a slime: the ask is not in the hub's chat, the answer is, in your language; (3) remove an idle session that still runs, find it in Історія with "ще працює", "Повернути в список"; (4) GitHub → Actions: the first CI run (macOS must be green; Windows and Linux are expected red and do not block; nobody here can read the results: no `gh`).
- **2026-12-18 18:17: evening and night run (the user's word).** Session guard until 2026-12-19 09:00, weekly cap 60% (the user: stop when 40% is left), no five-hour floor. It woke the session at 22:41 after the reset, as designed. In flight: FB-82 X11, the Linux part (a worktree; proven in a Docker container on this Mac). Its Windows part and X12 need the user's PC or the CI results, which only the user can read. CI minutes: intermediate pushes carry `[skip ci]`, the last one of the night does not. **Another session collects the user's feedback in parallel: never revert or restore files changed by others; commit by path only.**
- **2026-12-18 evening: FB-91 and FB-92 merged by the feedback session** (web client and `provider-claude/src/usage/snapshot.ts` only). FB-91: the limit battery is in the chat header and shows the five-hour session window; the model name is never cut. FB-92: the think bulb is an unlit loop while thinking and a one-second lit exit after it. `npm test` 3802, golden no drift, `providers` e2e 33. The evening run's integration branch must merge `master` before it lands (expect conflicts only in `docs/`, perhaps `styles.css`).
  - To check: the battery beside "активна" on desktop and `/m/`, its panel opens downwards, the weekly limit is in the panel; on the meadow a thinking slime with the bulb sweeps its eyes and lights the bulb once when it stops thinking.
- **2026-12-18: FB-88 follow-up merged** (c3023e9): a removed session came back because PhpStorm's plugin started a short `claude` for an old tab. A process that starts and ends with no work no longer clears a removal, renews the 24 h window or leaves a first-seen session in the list (`docs/decisions.md`). `npm test` 3683; gate E01+E04 23/23; vitest e2e history, metrics, recovery, roster, swttch green (swttch once red from a racy wait in the test, fixed). **For FB-49 P4b-2b:** its branch rewrites `provider-claude/src/sessions.ts`; merge `master` and carry over `ClaudeEntry.rest` and the removed pid rules.
  - To check: remove an asleep PhpStorm session, reopen its project window in PhpStorm: it stays away; a prompt brings it back.
- **Correction, 2026-12-19:** until P12 (04:40, above) the core dropped `attention.*`, `subagent.*` and `turn.*` events of plugins other than Claude, although the docs described them as working. The acceptance list below stays valid for Claude.
- **2026-12-18 16:16: FB-49 is built for Claude; the epic gate is green; it waits for the user's acceptance.** On the merged tree: `npm test` 3770, `npm run e2e` 54/54, full vitest e2e 34 files / 152, first run, no reruns. Nothing merged into `main` (after the acceptance).
  - **P4b-3 merged** (3eaf254): session hosts and the hook census live in the Claude plugin's storage; schema 25. One Opus review, no high. On the user's hub: migrated, the running hub session relinked, no warnings, `doctor` 0 failed.
  - **Rollback from schema 25:** stop the core, `PRAGMA user_version = 24`, start the older build (keeps the data), or restore `~/.agent-hub/backup/hub-before-p4b3-20261218.db`.
  - **Owed after the acceptance:** a cleanup migration that drops `hosts` and `meta.hook_field_census`; smaller leftovers: 26 core modules the Claude package still imports (a ratchet test lists them), the Claude-only settings composition, the upload steps of the reference plugin (`it.todo`).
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
  - Deferred notice "no hooks for 10 min": built 2026-12-19 with a stricter rule (top of this list).

### To check in the morning (this run)

- Answering a permission/question card from the hub (desktop and phone) still reaches the agent (now through the plugin op).
- Launch form ("Запустити"): the "Дозволи" picker shows words (Питати перед інструментами …), not `option.permissions.*` codes.

## Where things are

- **Branches.** `master` is the working branch and is pushed to `origin` (`git@github-personal:YakovDY/agent-hub.git`); push it after merges without asking (the user, 2026-12-10). The local `main` holds the MVP merge 234f0ab (all six MVP epics, the meadow, FB-1…FB-48) and is an ancestor of `master`; it is not pushed. Story branches come from `master` and merge back with `--no-ff`. Since 2026-12-23 `origin` is the new repository with the cleaned history; the old one is `agent-hub-private`.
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

Start a fresh session in `~/Projects/agent-hub` (main checkout) with:

> Починаємо FB-49 — повноцінні плагіни провайдерів (будь-який LLM-агент працює в хабі як Claude, а сам Claude теж виноситься з ядра в плагін). Спершу прочитай docs/pause-status.md, у docs/backlog.md розділ FB-49 разом із доповненнями від 2026-12-15 (ліміти використання з плагіна; вибір агента для нової сесії, з одним зареєстрованим плагіном — він за замовчуванням; моделі й зусилля як логіка плагіна), а також `_bmad-output/initiative-agent-hub-mvp/brief-agent-providers.md`, `docs/providers.md`, рішення FB-15 у docs/decisions.md і архітектурний spine. Головне правило розподілу: плагін — джерело даних і логіки, ядро й інтерфейс лише передають і відображають; якщо плагін нічого не дає для елемента, елемент у хабі не показується зовсім. Перший крок — лише технічний дизайн від архітектора (Opus, скіл bmad-agent-architect): provider API v2 (операції, події, можливості, життєвий цикл, ізоляція, версіонування, загальні види віджетів для лімітів), перенесення Claude на цей API першим плагіном, еталонний плагін і документація, e2e з тестовим плагіном, розбивка на історії. Покажи мені дизайн і план до будь-якої збірки; питання, які вирішую лише я, збери разом із рекомендаціями. Перед кожним запуском бери свіжий замір ліміту; поточний тижневий ліміт можна використати повністю, але як тільки він оновиться на новий тиждень (момент `seven_day.resets_at` із заміру, зараз ~2026-12-16 07:00), не запускай нічого нового: скажи агентам закомітити роботу, збережи статус у docs/pause-status.md і зупинись. E2e на гілках дозволяю, пуш у master без підтверджень.
