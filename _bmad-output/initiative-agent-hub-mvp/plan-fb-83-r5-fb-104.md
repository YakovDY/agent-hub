# FB-83 R5 with FB-104: story plans (2026-12-22)

The user approved the work on 2026-12-22. The two questions at the end are built as recommended unless the user says otherwise.

Binds AD-119 to AD-125 and `plan-fb-83-stage-1.md`. **A** is the hub the user looks at (Mac), **B** the other one (Windows, WSL). Paths are under `packages/`. Read from the code at 0.3.1; nothing was run.

## Two findings that change the brief

1. **Hubs paired by code already agreed to launching and writing.**
   - The confirmation in 0.3.0 and in 0.3.1 says "…відповідати на запити, запускати агентів і писати їм" (`web/src/i18n/uk.ts:1268`, same text at tag v0.3.0).
   - The `core` role already has `sessions.launch/sendMessage/interrupt/stop/continue/setModel` (`core/src/api/access.ts:62-67`, also in v0.3.0).
   - So R5 widens nothing and needs no new consent. **Only FB-104 is a new right**: `GET /folders` and `projects.register` are `person` (`access.ts:30,87`).
2. **`commandId` alone does not give exactly-once today.** The async commands store their answer only after the run, and never a 500 (`core/src/api/commands.ts:180-217`). If a core dies between "the host took the text" and the store, a repeat of the same id sends it again. The web already repeats twice by itself (`web/src/api/client.ts:103-127`). S1 closes this for local sessions too.

## 1. Path of a command

`web → A: POST /commands/sessions.* → gatewayControl → gateway → plugin worker → POST the same command on B → B's own agent → back`

| Step | In place | Missing |
|---|---|---|
| A's route and owner routing | `steer-commands.ts:88-314`; `launch.ts:40-50` (only the owner launches) | `commandId` is not passed to `ControlPort` or the v2 ops (`v2.ts:296-357`) |
| Gateway | `providerOf`/prefix, capability gates (`gateway.ts:19-26`) | timeout and `gone` become `channel_failed` (`:137`), which reads as "failed" |
| Plugin | authorised requests, `urgent`, whole-time limit (`link.ts:289-360`); id mapping (`forward.ts:58-68`) | no control ops (`plugin.ts:156-185`); steer all false (`forward.ts:106-113`); `launch.describe` says unavailable (`reads.ts:265`) |
| B | role allowlist, depth one (`commands.ts:114-130`), 24 h answers | start records, outcome query |
| Result on A | `steer-commands.ts:117` answers `launch_failed` when the roster lacks the new session | the plugin must hand over the session **before** the op answers |
| Folder trust | B asks and refuses by itself (`steer-control.ts:156-185`) | A would answer from its own records and drops `trustFolder` (`:163-167`) |
| Web | capability-driven composer | guards: `ConversationPage.tsx:1436,1514-1515`, `PhoneConversation.tsx:159,206-207`, `LaunchPage.tsx:773-781,863`, `HomePage.tsx:185`, `PhoneSessions.tsx:95`, `HistoryPage.tsx:542,754`, `SessionRow.tsx:171`, `prompt.ts:97` |

## 2. Exactly-once delivery

**One id, end to end.** The web's `commandId` goes through A and is the `commandId` of the POST on B. The body for B is a pure function of A's body, so its hash is equal on a repeat.

**Start records (both cores).** Migration 0030, table `command_starts(command_id PK, name, body_hash, device_id, machine NULL, state 'started'|'closed', created_at)`, kept 24 h.
- A steer command commits its start row before it runs. If that write fails, it does not run.
- A repeat with a stored answer gets that answer. A repeat while it runs waits for it.
- A repeat with only a start row gets 502 `unknown_outcome` and never runs. This covers a crash, a 500 and a failed store.

**Outcome query.** `POST /api/v1/command-outcomes {commandId}` answers `done` (with status and response), `running`, `unknown` or `never`; `core` may call it for its own commands only.
- `never` also writes a `closed` row, so the original request arriving late is refused (409 `command_closed`). Without this, "it did not arrive" could become false a second later.
- An id older than 12 h is `unknown`, never `never`.
- On A, a row with `machine` set is asked on B through the new op `command.outcome`; nothing is cached.

**Plugin rule.** Link not `online`: refuse at once with `machine_offline`, nothing sent. Otherwise POST. On a lost answer, wait for the link and repeat the same id and body until the deadline, then `unknown_outcome`. Nothing is sent after the deadline and nothing is queued. Deadlines: 13 s for message, interrupt, stop, model; 55 s for launch and continue. The runtime limits for a machine are 15 s and 60 s (`runtime.ts:1690-1703`), the web's launch limit 70 s (today 30 s, `sessions.ts:68`).

| Case | Result |
|---|---|
| Link breaks, returns in time | same id again; B answers from its store or its running command |
| Link stays away | `unknown_outcome`; settled by the query when the link returns |
| B restarts | start row: `unknown`; answer stored: `done`; neither: runs once |
| A restarts | A's start row stops a second run; the query asks B |
| B answers late | the op is over; the query says `done` |
| B is 0.3.x | no start records, so control stays off (section 3) |

**What the user sees.** The text stays in the composer and Send is off: "Невідомо, чи дійшло. Перевірю, щойно «Windows» відповість."
- `done`: the text is cleared.
- `never`: "Не дійшло. Можна надіслати ще раз."
- `unknown`: "Не вдалося дізнатися, чи дійшло. Подивіться в розмові, перш ніж надсилати ще раз." Send is on again; a second send is only ever the user's own press.
- The pending id is kept with the draft (`state/drafts.ts`), or a reload would lose it and invite a double send.

## 3. Rights and consent

- **Control** needs only a B with feature `core-control-1`. An older B stays read-only with "оновіть хаб на «Windows»".
- **Folders and projects** are a separate right, `projects`, per device. Migration 0031: `devices.rights TEXT NOT NULL DEFAULT ''`. Every existing pairing starts without it. The access table gets a third value, `core:projects`, for `GET /folders` and `projects.register`; the right is read from the store on every request, as the role is (`request-auth.ts:69`). Without it: 403 `right_missing`.
- **New pairing:** `PairRequestCreate.rights?: ["projects"]`. The dialog names it only when asked: "Після дозволу він бачитиме ваші проєкти й розмови, відповідатиме на запити, запускатиме агентів і писатиме їм, переглядатиме назви тек і додаватиме проєкти на цьому комп'ютері." An older B ignores the field and grants nothing. A pairing by link gets no right, because nobody read that text.
- **Already paired (the user's Windows hub):** nothing is widened by the update. The first use on A offers "Попросити дозвіл"; B shows a dialog on every page: "«Mac» просить ще один дозвіл: переглядати назви тек і додавати проєкти на цьому комп'ютері, також із пристроїв, під'єднаних до нього." It keeps the protections of the pairing dialog (no focus, Enter dead, 1 s). No new code: the key is already proven.
- The right can be taken back in the device's row menu on B.
- **Unchanged:** `bypassPermissions` is refused by B's own `allowBypassLaunch` (`provider-claude/src/control/launcher.ts:601`). For a machine, A skips its trust records and passes `trustFolder` on; B asks once, records it and refuses without it. Depth one holds: the new routes on A are person-only, so a hub that sees A cannot reach a third one through it.

## 4. Adding a project there (FB-104)

- **On A, person only:** `GET /api/v1/machines/:id/folders?path=&hidden=` and command `machines.registerProject {id, path, name?, color?, shape?}`. Separate names: an older route would ignore an extra parameter and list **this** computer.
- **v2 ops, `ownsProjects` packages only:** `folders.list`, `project.register {commandId, …}`, `rights.request`.
- **Paths are strings on A.** No `resolveProjectRoot`, `folderRunner`, `node:path` or `node:fs`; `owner-boundary.test.ts` gets the new files. The form checks the text with that computer's `os` (`project-path.ts`, `ProviderMachine.os`), so `C:\…`, `/mnt/c/…` and `/Users/…` each get the right hint. B decides. Paths are not logged.
- **Appears at once:** the plugin puts the returned project into its mirror, the forwarder reports it, and only then does the op answer. `applyProjectsReport` mints the local id (`foreign-projects.ts:164-177`). Name, colour and shape chosen in the form are set on A's copy; what was not chosen follows the first-sight rule.
- `projects.register` on B is transactional, so its id repeats safely. `registerCommand` must also honour `closed` rows.
- **Phone:** yes, like FB-97. B sees only A, and the consent text names A's devices.

## 5. Web and what stays R6

- **Picker** "Комп'ютер" in the project form, only when another computer is paired; this computer first and selected; full names, wrapped, never cut. A computer that cannot be used is listed but disabled with its reason (`не в мережі з 14:05`, `оновіть хаб на «…»`, `доступ відкликано`). A missing right leaves it selectable and shows the request. Changing the computer clears the path and closes the browser.
- **Launch** by owner: the machine's project is the choice, as in the design. One agent on B: its options pass through. Several: an extra choice `agent`; the options shown are those of the chosen one.
- **Texts:** option and trust labels are codes of B's plugins, and the link's texts are fixed at hello (`plugin.ts:74-92`). New event `texts.changed` (machine packages) carries them.
- **Composer, model chip, interrupt, stop, continue, take-over** follow `steer`, as for local sessions. The "read only" line becomes only the state line (offline, outdated, revoked). Row actions stay in menus; no new visible text buttons in lists.
- **R6 stays off:** the plugin declares no `uploads`, so attach and drop are absent by capability (`ConversationPage.tsx:805`, `LaunchPage.tsx:484,634`). An image paste shows one line: "Файли на «Windows» поки не надсилаються." The core still refuses files (`steer-control.ts:145-150`). Shared files and file links stay hidden or plain text.

## Stories

Sizes are changed lines with tests **as merged**; earlier plans in this repo were 3.5 to 4.3 times too low, so these are already raised.

### S1 — Contract and exactly-once base (~1 400, high risk, first)

- **First commit, all contract changes** (others branch from it): `commandId?` in the six control ops; `trustFolder?` in `session.launch`; ops `command.outcome`, `folders.list`, `project.register`, `rights.request`; event `texts.changed`; error codes `unknown_outcome`, `command_closed`, `right_missing`; `Device.rights?`, `PairRequestCreate.rights?`, `PendingPairRequest.rights?`, `PairRequestList.rightsRequests?`; commands `devices.requestRights`, `devices.setRights`, `machines.registerProject`; feature names `core-control-1`, `core-projects-1`; regenerated `schema/v1.json`; `docs/providers.md`. All optional or new: API v1 and plugin API v2 stay compatible.
- **Core:** migration 0030, `store/commands.ts`, `api/commands.ts` (`once` for the steer commands), the outcomes route, `access.ts`, `retention.ts`. `commandId` through `ControlPort`. The feature `core-control-1` is announced only here.
- **Tests:** kill between delivery and store, then repeat: the fake sender got one message. Store failure and 500: a repeat does not run. `never`, then the late original: refused. Another device's id: 404. Old id: `unknown`. The previous release opens the migrated database.

### S2 — Control through the link (~2 600, high risk, after S1)

- **Plugin:** new `control.ts` (section 2), `plugin.ts` capabilities, `forward.ts` (real `steer`; `adopt(session)`), `reads.ts` (`launch.describe` from `GET /projects/:id/launch`), `texts.changed`.
- **Mapping traps:** continue on B reads `permissionMode`, not `options` (`steer-commands.ts:143-152`). B's refusals go back as `refused` with status and code, and only `reason`, `stage` and `holder` of the details.
- **Core:** `gateway.ts` (timeout, gone and internal of a machine's control op become `unknown_outcome`), `runtime.ts` limits and texts, trust by owner in `steer-control.ts` and `launch.ts:78` (B's answer is not overruled by A's records), `sessions.setModel` for a machine writes no settings row on A (`steer-commands.ts:276-302`).
- **Tests, unit:** fake server that drops the answer, drops the request, returns after the deadline, answers 401 once, sends a tunnel's 502; old B keeps steer false; trust and bypass refusals arrive with their codes.
- **Tests, two real cores** (`machines.e2e.test.ts`, reference plugin, no real `claude`): launch starts in B only and its session is on A when the command answers; message, interrupt, stop, continue, model and effort. A small TCP proxy between A and B cuts after the request and before the answer: `script.inbox` holds exactly one message. B killed after delivery: one message, outcome `unknown`. A killed mid-command and the same id repeated: one message. The marker scan of A's home covers prompts sent from A.

### S3 — Projects of another computer (~2 700, medium risk, after S1's contract commit)

- **Core:** migration 0031, `store/devices.ts`, `access.ts` and `request-auth.ts` (rights), rights requests in memory beside `auth/pair-requests.ts`, `machines-routes.ts` (folders, register), `foreign-projects.ts` (the user's choices), `machines-client.ts` (asks for the right when pairing). Announces `core-projects-1`.
- **Plugin:** new `projects.ts` (list, register, request).
- **Web:** `ProjectsSettings.tsx` register form with the picker, `FolderBrowser.tsx` with a loader passed in, `PairRequestDialog.tsx`, the devices' row menu in `SettingsPage.tsx`, own i18n block.
- **Tests:** an existing `core` device is refused until granted, and again after the right is taken back; an old request without `rights` grants nothing; `access.test.ts` covers the new value; a spy proves no local file call for `C:\`, `/mnt/c` and a path that exists on both; picker hidden without machines, order, disabled reasons; 320 and 390 px. E2e: browse and register on B from A, project on A at once, twice with one id gives one project, A as seen by B offers no third computer.

### S4 — Web control (~1 800, low to medium risk, after S1's contract commit; built on fixtures)

- Lift the guards of section 1; `LaunchPage` by owner with the trust question; `command-text.ts` for the new codes; pending outcome in the composer, launch form, `drafts.ts` and the meadow bubble; phone; paste notice; "read only" text removed.
- **Tests:** render tests per link state; send, unknown, `done`/`never`/`unknown`; reload with a pending id; no automatic second send; local sessions unchanged; provider boundary test green.

**Order:** S1's contract commit, then S1, S3 and S4 in parallel; S2 starts when S1 is merged. S2 and S3 both touch `plugin.ts`, `runtime.ts` and `machines.e2e.test.ts`: S3 merges first and S2 rebases. S4's last check needs S2. Total about 8 500 lines. Afterwards: full gate, one look in a browser on two cores, release, update of the Mac and both PC hubs.

## Known limits

- When B dies in the moment of delivery, nobody can know; the user is told so.
- An offline computer takes no commands; nothing waits for it.
- A second `Interrupt` pressed by the user is a new command and may stop the next turn, as today.
- Not provable here: Windows drives and WSL paths over a real tunnel. Add to the PC check list: launch, message, sleep the PC mid-send, browse from drives, register, WSL.

## Questions for the user

1. **One more confirmation on Windows and on WSL for folders and projects?** Each hub would show the dialog once, after its update. Recommendation: yes. They agreed to launching and writing, not to browsing folders. Without it, only the FB-104 part stays off.
2. **May the phone also add projects on another computer?** Recommendation: yes, the same as for this one.
