# FB-83 R6, and what is left of R7 and R8 without the PC: story plans (2026-12-22)

Binds AD-119 to AD-125, `plan-fb-83-stage-1.md` and `plan-fb-83-r5-fb-104.md`. **A** is the hub the user looks at (Mac), **B** the other one (Windows, WSL). Paths are under `packages/`. Read from the code at 0.4.0 (3c71f4e0); nothing was run. Build after `fb-106-client` is merged, and after any FB-107 fix that touches uploads, artifacts or the link.

**Wanted:** in a session of the PC, attach files and pictures, see the pictures and artifacts an agent shares, open the files it mentions, as with a session here.

## 1. Findings that shape the plan

1. **B already does the hard part.** Type sniffing, limits, quota, the 12 h life, "one upload, one message", the block with the paths, inline images and the session host's `additionalDirectories` all happen in the core that runs the session (`core/src/domain/uploads.ts`, `attachments.ts`). R6 only has to carry bytes and ids. `packages/session-host` does not change.
2. **`bytes.open` does not exist yet**, nor do `artifacts.list` or an artifact count on `session.upsert`. `DeliveredAttachment.path` is required.
3. **A would look for B's upload ids in its own store.** Every provider except Claude has a ledger in the core, so `withLedger` and `launch` call `delivery.prepare` and `uploads.reserve` (`api/steer-control.ts:239-360`). For a machine both must be skipped, or each message with a file fails with `upload_not_found`.
4. **A lost answer loses the files.** `holdDraft` stores `uploads: []` (`web/src/state/drafts.ts`), a late "delivered" clears only the text (`ConversationPage.tsx:848`), and the launch form deletes its uploads when it closes. Without files this did no harm.
5. **Node's own HTTP server ends a request after 300 s** (`requestTimeout`). A phone sending 200 MB needs longer, so the plugin's listener must set it to 0.
6. **An upload cannot be repeated after a 401**: its body is gone. A download can.

## 2. The way of the bytes

```
upload:    browser -> A's core -> 127.0.0.1 -> A's plugin worker -> tunnel -> B: POST /uploads
download:  browser <- A's core <- 127.0.0.1 <- A's plugin worker <- tunnel <- B: content route
```

**AD-124 stays:** the worker serves a one-time loopback address and the core pipes through it.
- Not chosen, the core calling B itself: B's token and B's TLS and HTTP answers would move to the core's main thread.
- Not chosen, chunks over the worker's message port: back-pressure, cancel and time limits would have to be written by hand.

**The op.** `bytes.open`, for `machine` packages only, takes one of:
- `{kind: "upload", name, length, sessionId?}` (no session: staged for a launch)
- `{kind: "uploadContent", uploadId, sessionId?}`
- `{kind: "artifact", sessionId, artifactId}`
- `{kind: "file", sessionId, path}`

It answers `{port, ticket}`, never an address: the core always calls `127.0.0.1`, so a plugin cannot send it elsewhere. The ticket is 256 random bits in a custom header, valid for 60 s and one request. The listener binds `127.0.0.1:0` at first use and closes after 60 s without a ticket or a transfer.

**Flat memory.** `stream.pipeline` on every hop, no body collected, no disk. The worker uses `node:http(s)` with `agent: false`, an explicit `Content-Length` and `Accept-Encoding: identity`. As for the link: `https:` only except loopback, redirects refused.

| Matter | Rule |
|---|---|
| Upload size | A refuses above 200 MiB or without a length before it dials. B decides by the real type (50 MiB for anything but video), quota and disk space |
| Download size | B's `Content-Length` is required. A refuses above its own `artifactMaxBytes` (20 MiB by default), and above 50 MiB for a thumbnail |
| Length does not match | more or fewer bytes than declared: the connection is destroyed, never a "complete" cut file |
| At once, per computer | 3 uploads (B's limit per device), 4 downloads, apart from the 6 request slots, so a video never holds back a message. The next 20 wait unread in the worker; more is 429 |
| Silence | browser sends nothing for 2 min: 408, as here. B takes or gives nothing for 60 s, or no answer 30 s after the last byte: `transfer_interrupted`. Waiting for a slot does not count |
| Slow reader | a browser that takes nothing of a download for 2 min loses it, so that four of them cannot hold all the slots |
| Cancel | the browser's abort destroys all hops; B removes its partial file as today. The slot of a cut upload is free 1 s later: until B has noticed, it would refuse the next one with 429 | A closed page aborts its download (new: `AbortSignal` in `fetchContent`) |
| Link lost | transfers end when the link becomes `offline` or `unpaired`, or the plugin stops. Not at `connecting`: a large upload can delay the link's ping without being dead |
| 401 | download: sign in again once. Upload: `transfer_interrupted` |

**A cut link in the middle.**
- Nothing sent yet: `machine_unreachable`. After that: `transfer_interrupted` (new code, 502). A download whose headers are out just breaks, and the page says so.
- Nothing is repeated by itself; the user adds the file again. If B stored the file and only its answer was lost, the file is attached to nothing and goes with B's 12 h sweep.

**One upload, one message.** A keeps no file and no row.
- The message, continue and launch ops get `uploadIds?: UploadId[]`; `attachments` stays empty for a machine. The plugin posts them as `attachments`, so they are in the body and its hash under the same `commandId`.
- B reserves, binds and marks them sent. Its refusals (`upload_expired`, `upload_sent`, `upload_bound_elsewhere`, `upload_not_found`, `upload_too_large`) come back by code.
- An id staged on A and sent to B, or the reverse, is only `upload_not_found`: no file crosses by mistake.
- `never`: the same ids can be sent again. `unknown`: B answers `upload_sent` if it had arrived.

## 3. Rights

**The pairing consent covers this; no new right, no new dialog.** The user of B agreed to "бачити проєкти й розмови, запускати агентів і писати їм". Attaching a file is writing; a shared artifact is part of the conversation. For files of a project: a hub that may start an agent there can already have it read any of them and print it in the chat. So reach does not grow. FB-104 differed: it lists folders **outside** every project and adds new ones. The dialog for **new** pairings gets three more words, "відкривати файли проєктів".

| Route on B | `core` today | After R6 |
|---|---|---|
| `GET /sessions/:id/artifacts` | refused | yes |
| `GET /artifacts/:id/content` | refused | yes |
| `GET /sessions/:id/file?path=` | refused | yes, by B's own rule: the real path must lie in the project of that session |
| `POST /uploads` | refused | yes |
| `DELETE /uploads/:id` | refused | only what this device uploaded, else 404 |
| `GET /uploads/:id/content` | refused | an image bound to a session, or staged by this device, else 404 |
| events `artifact.shared`, `artifact.updated` | not sent | still not sent: they carry titles, and the count arrives with the session |

- No route takes a path without a session. A never reads, joins or compares the path (AD-119).
- **Depth one:** `requireToken` already answers 404 when `sessionId` or `projectId`, in the path or the query, belongs to another machine. B stores no artifact or upload of a third hub. A test covers all six routes.

## 4. Hostile content

A sets every header itself, in `serveFile`, as for a local file: `sandbox; default-src 'none'`, `nosniff`, `no-store`.

- **Taken from B's answer:** the status, a known error code, the length as a number to check, and `X-Agent-Hub-Changed` as yes or no. Everything else is dropped. A `Content-Encoding` or a missing length is a bad answer.
- **Type.** Artifact and file: A's own extension table (`mimeOf`) on the name. SVG and unknown types stay downloads, HTML is plain text. Thumbnail: A sniffs the first 4 KiB; not an image means 404.
- **Name.** For a file, the last part of the path the user opened, split as a foreign path. For an artifact, the name in B's list. Both go through `safeName` (no control or bidi characters, 100 bytes) into `filename*=UTF-8''…`. This also stops `encodeURIComponent` from throwing on a broken character.
- **Artifact of another session.** B's content route takes only an artifact id, so the plugin first reads the session's list, checks the id is in it and takes the name there: one small request more.
- **Artifact list:** each item is checked by the schema, `mime` is worked out again here, at most 500 items. Titles and notes are drawn as text, not stored, not logged.
- **Upload answer:** `bytes` must equal what was sent, the name goes through `safeName`, `sessionId` is set here, times are shifted to A's clock.
- **Logs:** kind, bytes, duration, code. Never a name, path or title.

## 5. Old hub on either side

B announces `core-bytes-1` in `Meta.features`, from the release in which its routes answer a `core` device. **No database change.**

- **New A, old B** (0.3.x, 0.4.0): the plugin declares no `uploads` and no `artifacts`, `preview` stays false. The attach button is there but off, and a tap, paste or drop says "Щоб надсилати файли, оновіть хаб на «Windows»." File names stay plain text; the panel of shared files is not shown.
- **Old A, new B:** as today.
- `uploads` also needs `core-control-1`, and every agent of B that takes messages must take files (images only if one of them takes only images). Otherwise the plain "agent takes no files" state applies, not "update".
- The feature list is already in `ProviderInfo.machine.features`, so the page can tell "old" from "cannot".

## 6. Web and phone

- **Addresses.** Content and `DELETE` addresses always carry `?sessionId=` (or `?projectId=` for a launch form). A uses it only to find the owner; for a local session it changes nothing. `POST /uploads` learns `projectId`.
- **Composer:** by the capability `uploads`, as here. The R5 line "Файли … поки не надсилаються" (`components/no-files.ts`, `outcome.noFiles`) goes; the same hook now says the "update" line for an old hub.
- **Launch form:** staged on the project's computer. Another project or agent removes the files from the strip, as changing the agent does today.
- **Lost answer:** the draft keeps the uploads with the pending command. "Delivered" clears strip and text; "never" and "unknown" keep both. The launch form keeps its uploads while its command is unsettled.
- **Thumbnails:** `reads.ts` stops forcing `preview: false`.
- **Files a tool names** become links (`ConversationPage.tsx:357-362`). **Panel "Надані файли"** shows when `artifacts` is declared and reads again when `artifactCount` changes, since no artifact event comes. **Phone:** the same item view and composer; the link to the desktop layout, where the panel is, comes back.
- **Count:** `session.upsert` gains `artifactCount` (machine packages). The core keeps it in memory and sends `session.updated` when only it changed.
- **Progress:** the strip's bar is honest within a few buffers, because of back-pressure. At 100 % it says "Зберігається на «Windows»…" until B answers. A download shows "Завантаження…" (20 MiB at most, no bar).
- **Texts by code** (attach, viewer, send):

| Code | Text |
|---|---|
| `machine_unreachable`, `machine_offline` | «Windows» не в мережі. |
| `transfer_interrupted` | Зв'язок із «Windows» обірвався. Спробуйте ще раз. |
| `machine_outdated` | Оновіть хаб на «Windows». |
| `upload_quota` | На «Windows» немає місця для файлу. |
| `upload_too_large`, `artifact_too_large`, `path_outside_project`, `file_not_found`, `artifact_missing`, `upload_expired` | as today |

`fetchContent` must also turn a break while reading the body into a `NetworkError`; today that raw error reads as a general failure.

## 7. R7: what is really missing

Built: labels in the lists, chat, cards, history and settings; states; greyed requests; the "Комп'ютери" card; launch by owner. The metrics carry no projects, so no name is missing there (`docs/pause-status.md` is wrong on that). The meadow draws no project names at all (`engine.ts:787` only orders by them), so the design's "hover text" has no place to go.

| Gap | Decision |
|---|---|
| Models and commands of a second agent on B: the ops name no agent, so the chip uses the first agent's list | **Build.** `models.list` and `commands.list` gain `agent?`, `models.list` also `sessionId?`; A's project routes take `agent=` and `sessionId=`, for a machine's project only. The plugin takes the agent from its mirror or the id prefix and asks B with `?provider=`, which B already understands. The `isFirstAgent` guard goes |
| Desktop notification without the computer's name (`app-state.ts:56`) | **Build:** `projectTitle` |
| More than 500 projects of one computer cut without a word (`forward.ts:195-200`) | **Build:** a notice with the number, like `session_ids_skipped` |
| The same account on both computers: the newer usage snapshot in both chats (design 2.4) | **Not built** (U5 review, 2026-12-22): two accounts can have equal reset times, and one account's usage must never be drawn as another's. Each chat shows its own computer's reading with its age |
| The battery in a chat of B's second agent shows the first agent's usage | **Not now:** needs usage per agent in the protocol and a real second agent (FB-94). Stays a known limit |

## 8. R8 without the PC

- **End to end on two real cores:** `e2e/src/machines-files.e2e.test.ts`, written with U2 and U3.
- **A really old hub:** `machines-old.e2e.test.ts` unpacks a released bundle into a temporary folder and runs it with its own home and ports, as `scripts/release/smoke.mjs` does: 0.3.1 and 0.4.0 as B, 0.4.0 as A. The bundles are only read from `~/.agent-hub-release/releases/`; without them the test is skipped, so CI does not need them. It runs before a release, not in `e2e:changed`.
- **Doctor.** `AdminStatus.machines?` (id, link, since, version, missing features) gives one row `machine.<id>` per computer. Online: pass. Offline: skip, "asleep or off is normal". Outdated, revoked or without a needed feature: warn with what to do. Never a fail. The key files in `~/.agent-hub/machines/` must be private, else warn. No address or label is printed. Without computers the report is byte for byte as today.
- **Docs:** `docs/environment.md`, `docs/providers.md`, the package's README, regenerated `docs/interface/reference.md`, `openapi.json` and `schema/v1.json`.

**Check list for the PC** (user-facing text; it also closes the open PC checks of R5 and FB-104):

1. Оновіть хаб на Windows і у WSL, потім на Mac. У «Комп'ютери» обидва «у мережі».
2. З Mac відкрийте чат сесії на Windows, вставте знімок екрана й напишіть «що на картинці?». Мініатюра видна, агент відповідає про картинку.
3. Прикріпіть відео на 100–200 МБ. Смужка рухається, хаб на Mac не гальмує, агент бачить файл.
4. Під час такого завантаження приспіть ПК. Приблизно за хвилину чат каже, що зв'язок обірвався. Розбудіть ПК, додайте файл ще раз: у повідомленні він один.
5. Попросіть агента поділитися картинкою і файлом .md. Вони є в «Надані файли» й відкриваються.
6. Натисніть на файл, який агент щойно змінив, зокрема з українською назвою чи пробілом. Він відкривається.
7. Запустіть нову сесію на Windows із файлом і без тексту.
8. Надішліть повідомлення і одразу приспіть ПК. Після пробудження чат каже, дійшло чи ні, і повідомлення не подвоїлося.
9. Додайте з Mac проєкт на Windows: огляд починається з дисків.
10. Повторіть 2, 5, 6 і 9 для WSL.
11. Пункти 2 і 5 з телефона.
12. На Mac виконайте `agent-hub doctor`: по рядку на кожен комп'ютер, без помилок.

## 9. Stories

Sizes are changed lines with tests, as merged, without generated files. The R5 stories were planned at 1 400, 2 600, 2 700 and 1 800 and merged at about 1 700, 2 400, 3 200 and 2 200, so these are raised the same way.

### U1: contract, and B opens its files to another hub (~900, medium risk, first)

- **First commit, all contract changes** (others branch from it): `contract/src/provider/v2.ts` (`bytes.open`, `artifacts.list`, `upload.remove`, `uploadIds`, `artifactCount`, `agent`, `sessionId`), `v1/meta.ts` (`core-bytes-1`), `v1/errors.ts` (`transfer_interrupted`), `v1/routes.ts`, `v1/admin.ts` (`machines?`), generated files. All optional or new.
- **Core:** `api/access.ts`, `api/upload-routes.ts` (whose upload it is), `main.ts` (feature).
- **Accept:** a `core` device uses the six routes for B's own sessions only; a person's device sees no change.
- **Tests:** `access.test.ts`; each route with a session of a third hub (404), another device's upload (404), a path outside the project, a link out of it, a revoked device.

### U2: the byte path and downloads (~1 900, high risk, after U1)

- **Plugin:** new `bytes.ts` (listener, tickets, slots, timers), `link.ts` (a token for a stream, end on offline), `reads.ts` (artifact list, `preview`), `forward.ts` (`artifactCount`), `mirrored.ts` and `plugin.ts` (capabilities).
- **Core:** new `domain/machine-bytes.ts` (loopback call, checks, type and name), `api/artifact-routes.ts` and the content route of `api/upload-routes.ts` by owner, `serveFile` with a separate name, `providers/gateway.ts`, the count in `main.ts`, `owner-boundary.test.ts`, `e2e/src/select-map.ts`.
- **Accept:** artifact, mentioned file and thumbnail of B open on A; a `C:\…` path works; nothing on A's disk.
- **Unit tests** with a hostile fake hub: lying type, HTML as PNG, `Content-Encoding`, no length, too long, too short, redirect, name with bidi and line breaks, 401 once, silence. Ticket: wrong, used twice, expired. `HEAD` and an aborted read leave no open socket.
- **E2e:** the marker scan of A's home and log covers artifact title, note and bytes; a cut in the middle of a download (`cut-proxy.ts` learns to cut after N bytes).

### U3: uploads (~1 500, high risk, after U2)

- **Plugin:** upload in `bytes.ts`, `uploadIds` and `upload.remove` in `control.ts`.
- **Core:** `api/upload-routes.ts` (`projectId`, by owner), `api/steer-control.ts` (finding 3; `noFilesForMachines` goes).
- **Accept:** message, continue and launch with files reach B's agent with B's paths, exactly once.
- **E2e:** 200 MB through both cores, with A's memory at most 256 MB above its start whatever the size (corrected after measuring, see below) and no file under A's home; cancel and cut in the middle leave no partial file on B; a non-video over 50 MiB is refused early with its code; an answer lost with a file attached gives one message with one file; four uploads at once all arrive; a source that stays silent; an upload slower than 5 min (fake clock).

**Measured (2026-12-22, review of U2 and U3).** The 64 MB of the first plan was wrong: resident size rose by up to 170 MB. It does not grow with the file (200 MB down: +115, 600 MB down: +59) and is freed pieces that wait for the garbage collector of two threads. Back-pressure holds on every hop: with B frozen in the middle of a 200 MB upload, 6 MB were on the way, socket buffers and the test's proxy included. Thumbnails have their own limit on each hub, 1 200 a minute, apart from the 120 uploads and removals.

### U4: web and phone (~1 500, medium risk, after U1's first commit, on fixtures)

- `web/src/api/{uploads,artifacts}.ts`, `components/{AttachmentStrip,attachments-controller,AttachmentChips,no-files}`, `state/drafts.ts`, `pages/{ConversationPage,LaunchPage,ArtifactPage}`, `phone/PhoneConversation.tsx`, `i18n/uk.ts`, the pairing dialog's text.
- **Accept:** section 6. Local sessions look and behave as before.
- **Tests:** render tests for online, offline and old hub; a reload with a pending command keeps its files; "delivered" clears the strip; the launch form deletes nothing while unsettled; every code has a text; 320 and 390 px. After U3: one look in a real browser on two cores.

### U5: the rest of R7 (~900, low risk, after U1's first commit)

- `provider-remote-core/src/{reads,forward}.ts`, `core/src/api/project-commands-route.ts`, `providers/gateway-reads.ts`, `web/src/app-state.ts`, `components/{project-models,usage-model}.ts`, `pages/LaunchPage.tsx`.
- **Accept:** section 7. **Tests:** two agents on the fake hub, each with its own list in the launch form and the chat chip; `agent=` on a local project is refused; 501 projects raise one notice.

### U6: R8 without the PC (~800, low risk)

- `cli/src/doctor/{checks,sources}.ts`, `cli/src/commands/doctor.ts`, `core/src/api/admin.ts`, `machines-old.e2e.test.ts`, docs. Doctor can start after U1's first commit; the old-hub test and the docs come after U4.
- **Accept:** section 8. The check list goes to the user with the release.

**Order**

| Step | Work |
|---|---|
| 1 | U1: contract commit, then the rest |
| 2 | in parallel: U2, U4, U5, the doctor part of U6 |
| 3 | U3 after U2 |
| 4 | U4's look in the browser, the rest of U6 |

Total about 7 500 lines. U2 and U5 both touch `reads.ts` and `forward.ts`: U5 merges first, U2 rebases. U4 and U5 both touch `LaunchPage.tsx`: U4 merges last. One review pass each (Opus), a second only after a high finding. Then the full gate, one release, the Mac, and both PC hubs.

**If time is short:** U1, U2 and the reading half of U4 already give pictures, artifacts and files, and can be released alone. The plugin then declares `artifacts` but not `uploads`, and the R5 line "поки не надсилаються" stays: B is not the one that is old.

## 10. Risks

- **B behind `tailscale serve`** refusing a large upload early: the refusal may reach A as a broken connection. The user then reads "обірвався", not the reason. Loopback tests cannot show it. The FB-83 probe can (own port, the user's mapping untouched); do it in U3.
- **A large upload may starve the link's ping**, so the computer looks offline for a moment and the transfer ends. The proxy in U3 gets a speed limit to check this. If it happens, bytes moving count as a sign of life.
- **The files are on two computers' screens, not two disks.** The browser that opens a file holds it as for any page. "Nothing kept" is about the hub's folder, database and log.
- **Local programs of the same Mac** can see the loopback port while it is open. Without the ticket they get nothing.
- **Parallel work:** `fb-106-client` moves the helpers in `web/src/api` and `providers/capabilities.ts`, and `fb-105-sdk` touches the doctor's Claude checks. Generated API files are regenerated, never merged by hand.
- **Not provable here:** Windows drives, WSL, real speed over the tunnel. The check list covers them.

## Questions for the user

None that block the work. To tell the user with the release: from then on the Mac can also open the files of the projects on Windows and WSL, without a new confirmation there (section 3). Unpairing takes it back.
