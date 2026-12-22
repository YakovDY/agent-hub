---
title: 'FB-83 design: one hub interface over several cores'
status: accepted, the user's questions answered 2026-12-19
created: '2026-12-19'
backlog: 'docs/backlog.md FB-83; depends on FB-49 (built) and FB-82 (X11, X12 open)'
binds: 'decision 2026-12-16 "several cores, a cross-platform core"; G2, G4; AD-4, AD-11, AD-13, AD-18, AD-30, AD-31, AD-50, AD-51, AD-71, AD-72, AD-76, AD-77, AD-80, AD-99 to AD-118'
decides: 'AD-119 to AD-125'
---

# FB-83 design: one hub interface over several cores

**Words.** The *main core* is the one the user's browser and phone talk to (today the Mac). A *machine* is another core shown in it (first the Windows PC). The *plugin* is `@agent-hub/provider-remote-core`, running in the main core, one instance per machine. File references without a package are in `packages/core/src/`; line numbers are of fd0d49fc.

**The design in one paragraph.** The main core signs in to the other core as a paired device with a special, weaker role and follows its public API v1 like a web client does. The plugin turns that into provider API v2 facts, so sessions of the PC are ordinary sessions of a provider called `pc`. The PC never calls the Mac. Each machine owns its facts; the main core owns the user's view of them. Content passes through memory only.

**What the code check changed.** The decision assumed that v2 is enough. It is not yet, for four reasons found in the code (section 2.3): the core drops attention, subagent and turn events of every plugin except Claude; a session must lie under a folder that exists on this OS; project-level reads always go to Claude; files never leave the local disk. Closing these gaps is about half of the work, so the backlog's guess (3 to 5 stories, 2 500 to 3 500 lines) is too low. Section 8 has the new numbers.

## 1. What the user sees

| Place | Behaviour |
|---|---|
| Sidebar, `/m/` sessions | A project of the PC is its own group, with its own colour bar. The group header shows a small muted machine label after the name (`Shop · ПК`). Rows carry no label: the group says it. No label exists anywhere while no machine is connected |
| Meadow | The PC's slimes are ordinary slimes in their project's colour and shape. The machine name is only in the existing hover text. No separate field: FB-31 gave all projects one shared field |
| Chat | Same page. The header's project name carries the same label. Composer, model chip, context ring and usage battery follow the capabilities, as for any provider |
| Attention | Cards look the same, with the machine label beside the project name. Push comes from the main core and still carries only an id (AD-74) |
| History | `Історія` of a PC project lists that core's history, read on request |
| Launch form | Opened from a PC project it launches on the PC. A Mac project never offers the PC, and the reverse. There is no machine picker: the project is the choice |
| Metrics | The main core's metrics count what the user did through it, remote projects included. They are not merged with the PC's own numbers |
| Settings | A card `Машини`: name, address, state, version, last seen. Adding and removing is a CLI step in the first version (section 3.2) |

**States of a machine** (a new `ProviderInfo.machine.link`, shown once at the group header, never as a banner over the whole hub):

| State | When | What is shown |
|---|---|---|
| `online` | socket ready, snapshot applied | nothing extra |
| `connecting` | first connect, or less than 30 s after a loss | nothing until 30 s, then as offline |
| `offline` | no answer for 30 s: asleep, switched off, tunnel down. The hub cannot tell these apart and does not pretend to | muted `не в мережі з 14:05`. Its sessions are shown asleep, all controls are off with that reason |
| `outdated` | the PC's core lacks a required feature | `оновіть хаб на ПК`; no sessions |
| `main_outdated` | the PC's `minClientVersion` is above ours | `оновіть хаб тут`; no sessions |
| `unpaired` | the PC revoked the key | `доступ відкликано`; sessions asleep; pair again |

**Why asleep and not frozen at "working".** AD-77 forbids showing old state as live, and `Roster.providerOff` already does exactly this when any plugin is lost (`domain/roster.ts`). The label says why. On return the true state comes back with its own times. One rule must change for this: the project's sleep sweep (`Roster.sweepAsleep`) must skip sessions of a machine that is not online. Otherwise a PC switched off over a weekend returns with its idle sessions removed from the list, and only new work would bring them back.

**Open approvals and questions on an offline machine.** The request stays open on the PC: its hook or host holds it, or it ends there by its own rules. In the main core the card stays in the list, greyed, with `ПК не в мережі`, not answerable and outside the badge count. After reconnect it is either answerable again or resolved as `elsewhere` or `gone`. An answer is never queued: approving a command hours later, unseen, is worse than asking again.

## 2. The plugin

### 2.1 Shape

- A first-party package that runs in a **worker**, not inline. Today first-party means inline (`providers/runtime/runtime.ts:358`); a new package flag `agentHub.transport: "worker"` changes that for this package. Reason: it parses megabytes that another machine chose; a crash or a hang there must not stop the main core.
- **One instance per machine**, written as `@agent-hub/provider-remote-core#pc` in `providers`. The part after `#` is the provider id and reaches the plugin as `workerData.instance`. Today `#` is not allowed in a specifier (`config.ts:32`), the same specifier twice is removed as a duplicate (`config.ts:91`) and the same id twice is `id_taken`. One instance each gives every machine its own state, capabilities, restart and id prefix at no extra cost.
- The plugin imports only `@agent-hub/contract` and `@agent-hub/platform`.

### 2.2 What maps

| v2 | API v1 of the other core | Fit |
|---|---|---|
| `session.batch` / `upsert` / `ended` | `GET /snapshot`, then `session.added/updated/removed` with `resume` | one to one, apart from `lastTurnEndAt` (2.3) |
| `session.message`, `interrupt`, `stop`, `launch`, `continue`, `setModel` | the `sessions.*` commands | one to one; `projectRoot` is looked up in the remote project list, where roots are unique (`0001-init.sql`) |
| `attention.answer` | `attention.answer` | one to one; 409 `already_resolved` becomes the value `gone` |
| `conversation.outline`, `conversation.page {before}` | the conversation routes | one to one; the remote `olderCursor` is opaque; wrapped a second time it is about 220 characters for Claude, under the limit of 1024 |
| `conversation.page {after}` | nothing: the route reads only `limit` and `before` (`api/conversation-routes.ts:29`) | additive `?after=`; the core already has `pageAfter` |
| `conversation.watch` / `.changed` | socket `subscribe` / `conversation` frames | nudge only, items in the frame are ignored. At most 4 per socket; a fifth watched session relies on the hub's 5 s safety poll |
| `history.list`, `commands.list`, `models.list`, `launch.describe` | the project routes | one to one, once the core routes them by owner (2.3) |
| `usage.refresh`, `session.contextDetail` | `providers.refreshUsage`, `GET /sessions/{id}/context` | one to one |
| `notice` | `health.updated` of the other core | a warning notice when its poll fails |
| `turn.*`, `subagent.sign`, `load.sample`, `diagnose` | none | not sent. The PC's own core runs its watchdog; a second clock here would ask every silent subagent twice |

Several agents on the PC (Claude and another plugin) share one provider `pc` in the first version: capabilities are the union, `steer` narrows per session, and `launch.describe` adds an `agent` choice when there are two or more.

### 2.3 What is missing today, and the additive change for each

| Gap (checked in the code) | Change | Reason |
|---|---|---|
| `main.ts:463` handles only `conversation.changed` and `artifact.shared`; every other event a plugin sends is dropped. The attention store accepts one producer (`domain/attention/requests.ts:243`), and the subagent API is Claude's object (`main.ts:547`). `docs/providers.md` and the reference plugin describe attention and subagents as working | **Core work, no contract change:** a producer per provider, routed by id | needed by every plugin, not only this one; it is a hole in FB-49 |
| `attention.open` requires `detail`, and the store writes it to `detail_json`/`input_json` while open | `detail` optional plus `onDemand: true`; new op `attention.detail {key}` | remote content must not reach the main core's disk |
| `Membership.admit` refuses a path of another OS (`domain/membership.ts:120`) and calls `realpath` on the local disk | package privilege `agentHub.ownsProjects`; event `projects.report {projects[], complete}`; `session.upsert` gains `projectRoot` and `relativeCwd` | a remote path means nothing here |
| `commands.list`/`models.list` per project go to Claude (`providers/gateway-reads.ts:40,53`); history is Claude's; continue of an unknown session goes to Claude (`api/steer-control.ts:173`); `LaunchService` asks every launcher for every project (`providers/launch.ts:35`) | route by project owner, then by id prefix | without this a PC project with the same path would launch **on the Mac** |
| Uploads and artifacts are local files: `sessionId` must be a UUID (`domain/uploads.ts:272`), the query allows 64 characters, a share opens the path on this disk (`domain/artifacts.ts:370`) | op `bytes.open` (section 5), `artifacts.list`, `artifactCount` on upsert, `DeliveredAttachment.path` optional for plugins with `uploads.direct` | the envelope is JSON and cannot carry 200 MB |
| Subagents: v2 sends signs and the core computes | event `subagent.report {summaries[]}`, ops `subagent.ask` and `subagent.falseAlarm` | show the remote verdict, do not recompute it |
| `manifest.texts` is fixed at hello, before the link exists | event `texts.changed` | reason codes of the remote agents need their words |
| `Session` (v1) has only `unseenTurnEndAt`, null once seen | `Session.lastTurnEndAt` | a turn that ended while the link was down must still give the unseen dot |
| Control ops carry no command id | `commandId` in their args | the plugin repeats an op with the same id after a short break, and the other core answers from its 24 h command store instead of sending twice |
| v1 has no way to say "I am a core" or to announce features | `PairRequest.role` and `Device.role` (`core`), `Meta.features[]`, `Snapshot.core.coreId` | role limits, version check, loop check |
| The web cannot know the machine | `ProviderInfo.machine {label, link, since, lastSeenAt, version}`, `Project.provider`; event `link.changed` | labels and states |

All are additive to v1 and v2. Older web clients ignore unknown fields.

### 2.4 Identity

- **Sessions.** The core prefixes ids: `pc:<uuid>` (AD-104). A session of another plugin on the PC has the id `codex:abc`, and v2 ids may not contain a colon (`packages/contract/src/provider/v2.ts:43`), so the plugin writes it as `p.codex.abc`. An id longer than 90 characters after this is skipped and counted in a notice.
- **Projects.** The main core mints its own `prj_` id and stores the owner and the remote id. `projects.root_path` is `UNIQUE` and sessions cascade from `projects`, so rebuilding that table inside the migration transaction could delete the sessions. Instead a foreign root is stored as `@pc:C:\work\shop` and the prefix is removed on the wire. This also fails safe: code that forgets the owner holds a string that is not an absolute path on any OS.
- **AD-119, the rule behind it:** *a foreign path is an opaque string.* The main core never resolves, opens, stats or compares it with a local path. The case to fear is two Macs with the same `/Users/me/app`: a missed check would show the wrong file or start an agent in the wrong place.
- **The same project on two machines** stays two projects. They are two working copies with two states, and G4 forbids mixing their sessions. At first sight the remote one takes the colour and shape of a local project of the same name (Q2).
- **One Claude account on both.** The battery sits in the chat of one session (AD-113), so it is never shown twice on one page. Both cores read the same account, but at different times. ~~When two snapshots have equal reset times in every bar row, the web shows the newer one in both chats.~~ (Dropped 2026-12-22: equal times do not prove one account; each chat shows its own computer's reading.) No account identifier is exchanged; the SDK offers only the e-mail and the organisation, and those must not leave the plugin (AD-105).

### 2.5 Owner routing: the places to change

Every place below treats a project as local or an unknown session as Claude's. R3 changes all of them through one function, `ownerOf(projectId | sessionId)`, and a unit test fails when a new use of `rootPath` or `CLAUDE_PROVIDER` appears outside an allowed list.

| Place | Today | With a foreign owner |
|---|---|---|
| `main.ts:351` `projectInfos` | every plugin gets every project | each plugin gets the local projects, a machine's plugin only its own |
| `domain/membership.ts:117` `admit` | any root may match | foreign roots are left out; a machine's session is placed by `projectRoot` |
| `store/sessions.ts:113` | `relativeCwd` from the local path rules | cut after the stored root, either separator |
| `domain/projects.ts` `rootConflict` | against all roots | against roots of the same owner |
| `providers/launch.ts:35`, `providers/runtime/markers.ts` | all launchers, `lstat` in the root | only the owner; no file check |
| `providers/gateway-reads.ts:40,53` | Claude | the owner |
| `api/history-route.ts`, `domain/history.ts` | Claude's transcript reader | the owner's `history.list`, joined with the main core's removals and titles |
| `domain/conversation.ts:206`, `main.ts:437,713`, `api/steer-control.ts:173` | unknown session means Claude | the id prefix names the provider |
| `domain/artifacts.ts:370,480` | opens the path on this disk | `artifacts.list` and `bytes.open` |
| `domain/uploads.ts:272` | UUID folder on this disk | streamed on, nothing local |

## 3. The connection

### 3.1 Who calls whom

**AD-120: only the main core dials.** HTTPS and one WebSocket to the PC's `remoteOrigin`, through `tailscale serve` exactly as the phone does (AD-71). The PC holds no key, address or port of the Mac. A plain-HTTP origin is accepted for a loopback address only (WSL on the same machine, tests). Redirects are refused. With WireGuard the origin needs a certificate the Mac trusts (`NODE_EXTRA_CA_CERTS`); this is not tested.

### 3.2 Pairing and keys

**To be amended before R2 (user, 2026-12-19, FB-99):** pairing must be easy and quick, from the hub's pages on both sides, not a link carried to a CLI command. The keys, roles and limits below stay.

1. On the PC: `Спарити інший пристрій` (a remote code: one use, 5 minutes, AD-72).
2. On the Mac: `agent-hub machines add <link> --name "ПК"`. The CLI makes a P-256 key, pairs with `role: "core"`, writes `~/.agent-hub/machines/pc.json` (0600, or the access list on Windows), adds the config entry and runs `agent-hub restart`. Session hosts survive a restart.
3. `agent-hub machines list` and `machines remove pc`. Remove revokes its own device on the PC when reachable, deletes the key and the config entry, and deletes the machine's projects, with their sessions, from the main core's database. When the PC cannot be reached, it says so and names the device to revoke there.

`scripts/guard/lib/hub.mjs` already does this pairing and sign-in as a non-browser client, so the flow is proven on loopback.

- **One key per machine, never shared.** The signed text is `agent-hub/v1/auth\n<deviceId>\n<nonce>` and does not name the server. With one key for two machines, a hostile one could pass on a challenge of the other. Separate keys remove that.
- **AD-121: a `core` device has less than a person's rights.** Today all devices are equal (AD-72), so any of them may create pairing codes and revoke others. The role gets an allowlist: reads, `sessions.launch/sendMessage/interrupt/stop/continue/setModel/markSeen`, `attention.answer`, `subagents.*`, `providers.refreshUsage`, uploads. Everything else is refused: devices, push, project changes, removals, metrics. The client declares the role itself, which is safe because it only takes rights away.
- **Revocation** works from either side. On the PC, `devices.revoke` closes the socket with 4403 at once (AD-76). On the Mac, `machines remove`.

### 3.3 Reconnect and catch-up

- Connect: `GET /api/meta` (versions, features), sign in, snapshot, socket with `resume {epoch, seq}`. Afterwards as the web client does (AD-31): replay inside the ring (2 000 events or 15 minutes), a new snapshot on `resync`.
- The plugin pings every 15 s and gives up after 10 s, because a sleeping PC closes nothing. Loss is noticed within 25 s; the 30 s grace starts then, so a machine shows offline after about 55 s at most. Backoff 1, 2, 5, 10, then 30 s; at once when the Mac wakes or the user opens the machine's group.
- A catch-up snapshot becomes one batch with `sampled: false`, so late facts do not spoil the freshness metric. Sessions missing from it end as asleep; attention missing from it is looked up once on the PC and resolved as it says there.
- **Clocks.** The plugin measures the offset from `Snapshot.generatedAt` minus half the round trip and shifts all times when it exceeds 2 s. Otherwise "3 хв" and the 24 h window are wrong on a PC with a bad clock.
- Tokens live 12 h and die with the remote core; on 4401 the plugin signs in again without showing a loss.

### 3.4 Versions

`Meta.apiVersion` is 1 everywhere and v1 only grows, so the gate is `Meta.features`. The plugin requires `core-link-1` (role, `after`, `lastTurnEndAt`, filter). This check is necessary: an older core would silently ignore `?after=` and return the newest page as if it were the continuation. In the other direction the plugin maps unknown enum values to a neutral one (`thinking`, `unknown`, `other`) before emitting; the v2 schemas are closed enums and would otherwise drop the whole event. Rule for the user: update in any order; the older side names itself.

### 3.5 Flow limits

- A worker that sends more than 1 000 events in 10 s is switched off **until the core restarts** (`providers/runtime/runtime.ts:804`). A busy PC must never reach that, so the plugin merges: the latest state per session, one batch per 250 ms, at most 40 per 10 s.
- An event may hold 256 KiB (`providers/runtime/runtime.ts:1063`). A batch is cut by bytes as well as by 500 items.
- At most 6 requests at once per machine, interactive ones first. All uploads through the main core count as one device on the PC, which allows 3 in flight; the plugin queues the rest.
- Op limits gain the second hop: this provider's `hostCommandTimeoutMs` defaults to 10 s.

### 3.6 What a compromised machine can do

**The PC against the Mac.** It has no key, no route and no command towards the Mac. It can:

| It can | What limits it |
|---|---|
| lie: false sessions, texts, questions, usage | it sees and changes only `pc:` sessions and its own projects (AD-104). The label shows the source. An approval given to a false card acts only on the PC |
| show hostile text or files | text is never raw HTML (AD-48). For files the main core sets its own headers (sandbox CSP, `nosniff`, type from its own table, AD-45) and takes nothing from the remote headers but the size |
| flood or send huge answers | worker, 8 MiB result limit, event limit; the result is its own switch-off |
| read what the user sends it | that is the function: text and files sent to a PC session are on the PC |
| attack the parser or TLS client in the worker | **the real remaining risk:** a worker thread isolates crashes, not rights. A remote code execution bug in Node there would run as the user on the Mac |

**The Mac against the PC.** Its key can launch agents on the PC, which means running code there. `bypassPermissions` still depends on the PC's own `allowBypassLaunch`. This is no wider than any paired browser today, and narrower in administration (AD-121).

## 4. State: who owns what

**AD-122: the machine owns facts, the main core owns the user's view.**

| State | Owner | Detail |
|---|---|---|
| Session state, activity, model, context, conversation, history, artifacts, subagents and watchdog, hosts | the machine | the main core mirrors or asks |
| Attention: whether it is open, and the first answer wins | the machine (its compare-and-set, AD-50) | the main core's own claim only orders its own devices |
| Title typed in the hub, removal from the list, seen mark | the main core, in its own `sessions` row | works offline and needs no new op. A title typed on the PC arrives as the normal title; the main core's own wins here. A session the user removed on the PC (`session.removed`, reason `user`) is removed here too. The seen mark is also passed on (`sessions.markSeen`, best effort, additive note `session.seen`) |
| Project list, root, ignored folders | the machine | read-only here; register and remove a project on that machine |
| Project name, colour, shape, active, sleep sweep, grouping | the main core, copied once at first sight | `projects.remove` is refused for a remote project: it would return with the next report. `active: false` hides it |
| Push, devices | the main core | the PC sends push only to devices paired with the PC itself |
| Metrics | each core its own | the main core records answers by device and waits it observed; an offline gap ends the wait as censored. Adding both would count every remote answer twice |
| Settings of the agent (hooks, permissions, limits) | the machine | never edited from here |

**What the main core stores about remote sessions:** the same metadata columns as for any provider (ids, path, title, state, times), attention rows without `detail_json` and `input_json`, hub titles, seen marks, metric rows, and command answers for 24 h (they carry the session's metadata). Never prompts, replies, tool input, file bytes, artifact titles or notes. **How long:** the existing retention (sessions `historyDays`, 90 days by default; attention 90 days; metrics 400 days), and at once on `machines remove`. Metric rows then keep no project (`ON DELETE SET NULL`).

Session titles are the one stored field written from conversation content by the agent. They are stored for local sessions as well, and the daily database backups (7 kept) contain them. Without them an offline machine would be a list of ids.

## 5. Trust, privacy and bytes

- **AD-123: content of a machine lives on the main core only in memory, and only while a client asks for it.** Conversation pages and attention detail are read on request and not cached. The plugin's storage holds `coreId`, the cursor `{epoch, seq}` and the clock offset. Logs carry the provider id, op, code and duration (AD-105).
- The path is client, tunnel, main core, tunnel, machine. No third party sees plain text: Tailscale carries WireGuard packets, and `tailscale serve` ends TLS on the machine itself.
- **AD-124: bytes go through `bytes.open`, not through the envelope.** The op takes `{kind: upload | uploadContent | artifact | file, ...}` and returns a one-time address on `127.0.0.1`, served by the plugin's worker, with a 256-bit token valid for 60 s and one request. The core pipes the stream through it with back-pressure and never writes it to disk. It works for any transport a plugin may have later.
- **Uploads.** `POST /uploads?sessionId=pc:…` (the query limit rises from 64 to 160), or `?projectId=` from the launch form, is streamed on as it arrives. The PC's core checks type, size and quota, keeps the file 12 h and names its own path in the message. The main core keeps no file and no row. The plugin sends with `node:https` and an explicit length, since the other core demands `Content-Length`.
- **Artifacts, mentioned files, thumbnails.** The same way, in the other direction. The content URLs carry only an artifact or upload id today, so the web adds `?sessionId=`; that names the machine without any table.

## 6. Loops, chains and more machines

- **AD-125: depth one.** A core sends to a device with the role `core` only sessions, projects, attention and subagents of its **own** agents, never those of another machine. The filter is in the snapshot and in the socket's subscriber (`api/events-socket.ts:153`). Then the Mac may show the PC and the PC the Mac, and nothing circulates. A chain A, B, C does not show C in A; A pairs with C itself.
- Filtering leaves holes in `seq`. The web client reloads on a hole, so the plugin must not: on one ordered socket a hole can only be the filter. `resume` still works, because the server replays by its own `seq`.
- **Second safeguard:** the plugin refuses a machine whose `coreId` is its own or is already connected under another id, and drops any session whose remote provider has `machine`.
- **More than two machines:** a star. Every machine is one instance with its own worker, link and key; one that is down does not affect the others. Native Windows and WSL on one PC are two cores and therefore two machines. Nothing limits the number; the design is meant for up to about five.
- **Changing the main core** means pairing from the new one. Titles, removals and metrics do not move. Accepted.

### Decisions in one place

- **AD-119** A foreign path is an opaque string (2.4).
- **AD-120** Only the main core dials (3.1).
- **AD-121** A `core` device has fewer rights than a person's device (3.2).
- **AD-122** The machine owns facts, the main core owns the user's view (4).
- **AD-123** Content of a machine is in the main core's memory only, on request (5).
- **AD-124** Bytes go through `bytes.open`, never through the envelope or the disk (5).
- **AD-125** Depth one: a core never passes on another machine's sessions (6).

## 7. Rejected alternatives

- **A web client that talks to many cores.** Rejected by the user's decision: every API call, the CSP, the keys per origin and push would change, and the phone would need a tunnel route and a pairing for each machine.
- **The PC dials the Mac.** Works behind any firewall, but a compromised PC would then hold a credential for the core that controls everything. The tailnet already solves reachability.
- **Copying the remote store into the main core (replication).** Full offline history, but it puts client content on a second disk and needs conflict rules. Against G2's spirit and AD-18.
- **A new core-to-core protocol.** Cleaner mapping, but a second public surface to secure and version. The few missing v1 fields cost less.
- **Running remote sessions over SSH** (`claude` on the PC, host on the Mac). No hooks or PhpStorm sessions of that machine, and one more credential with shell rights.
- **Inline transport for the plugin.** Simpler, but another machine's data would be parsed on the main core's only thread.
- **Uploads staged on the Mac and then forwarded.** Needs no new op, because the plugin could read the staged file. But the file would lie on the Mac for a while, which the policy of this design excludes.

## 8. Stories

Sizes are changed lines with tests, **as merged**, not as planned. Four of FB-49's plans were low by a factor of 3.5 to 4.3: P2 was planned at about 1 200 and merged with about 4 500, P5 900 and 3 100, P8 700 and 2 500, P11 550 and 2 400 (`git diff --shortstat`, code folders only).

| # | Story | Lines | After | Risk | Proof (two cores on one Mac, separate `AGENT_HUB_HOME` and ports, fake agent) |
|---|---|---|---|---|---|
| R1 | Any plugin's attention and subagents reach the hub: producer per provider, `attention.detail` on demand, `subagent.report`, forwarding in `main.ts` | ~2 000 | — | **High**: E03 races (claim, held resolution) | existing E03/E04 unit tests unchanged; the reference plugin opens, answers and loses a request; the database holds no detail of an on-demand request |
| R2 | The link: `role`, allowlist, depth-one filter, `features`, `coreId`, `?after=`, `lastTurnEndAt`; the package with sign-in, socket, resume, backoff, clock offset; `#instance`, worker flag; `agent-hub machines` | ~2 600 | — | Medium | unit tests with a fake server (4401, 4403, 4429, gap, skew); real second core: pair, revoke, restart; every route not on the allowlist is refused; A and B paired both ways show no echo |
| R3 | Foreign projects and sessions: migration, owner routing everywhere, snapshot to batches, offline and return | ~2 400 | R2 | **High**: one missed path check acts on the wrong machine | both cores register the **same** path: no local `realpath`, `lstat` or launch happens for the foreign one (a spy on the file calls); `C:\` roots on macOS; kill and restart core B; 500 sessions at once; downgrade check of the migration |
| R4 | Read side and approvals: conversation, live, outline, traces, history, commands, models, context, usage; the plugin's attention (detail, answer) and subagents | ~1 700 | R1, R3 | Medium | page, older page and live stream through two cores; fifth watched session still updates; reset after a rewrite; an approval opened in B is answered through A, and one answered in B closes in A; a content scan of A's home and logs finds nothing |
| R5 | Control: launch, message, interrupt, stop, continue, model; `commandId`; unknown outcome | ~1 500 | R3 | **High**: double delivery | cut the link between send and answer: exactly one message arrives; a launch from a PC project starts in B only |
| R6 | Bytes: `bytes.open`, uploads, thumbnails, artifacts, `/file` | ~1 700 | R4 | Medium | 200 MB through both cores with flat memory in A and no file under A's home; a hostile content type stays sandboxed |
| R7 | Web and phone: label, states, greyed attention, `Машини`, launch by owner, newest usage snapshot, `?sessionId=` on content URLs | ~1 500 | R3 (fixtures), checked after R5 | Low | render tests at 320 and 390 px; the provider boundary test stays green |
| R8 | Two-core e2e file, doctor check per machine, docs, acceptance list for the PC | ~1 100 | all | Medium: needs the real PC | `machines.e2e.test.ts`, no real `claude`; one real run with haiku on B; then Mac and PC over the tailnet |

**Total about 14 500 lines.** Order: R1 and R2 in parallel, R3, then R4 and R5 in parallel with R7, R6, R8.

**Time at this repo's measured pace.** Stories of 2 400 to 3 100 lines took 45 to 67 minutes from first to last commit (X8 45, P5 61, P11 67), plus about 30 to 45 minutes of e2e and merge each. Eight stories are therefore about **11 to 14 h of agent time, 8 to 10 h with the parallel lanes: two or three night runs**. Add one fix round after the first run against the real PC, and about an hour of the user's time there.

**A useful first stage is R1, R2, R3, R4 and the label part of R7** (about 9 500 lines): see, read and get called for everything on the PC. Answering approvals is included (R4). Launching, messages and files follow (Q5).

**Needed before R8, not before R1:** the Windows check list of FB-82 (X9, X10) and X11. Everything up to R7 can be built and tested on the Mac.

## 9. Questions for the user

**Answered by the user, 2026-12-19:** 1: all projects of the PC, new ones automatically. 2: same colour and shape for the same project, two groups, the label tells them apart. 3: **both** native Windows and WSL. 4: no hub page and no push on the PC itself. 5: pause after the first stage.

**What answer 3 changes (orchestrator, technical):**
- The PC is two machines in the list (section 6), two installations and two pairings. Labels: `ПК` and `ПК · WSL`.
- The two cores must not share ports. WSL 2 can forward a port of the distro to the Windows loopback address, so both on 47800/47801 may collide; the WSL core gets its own pair of ports, and each gets its own HTTPS port in `tailscale serve`. Both points are to be checked on the PC before R8, not assumed.
- A project is one machine's: the same folder registered in Windows (`C:\...`) and in WSL (`/mnt/c/...`) is two projects. Advice for the user: register it where its agents run.
- The PC check list of FB-82 now includes the WSL steps (step 10 of `plan-fb-82-x9-service.md` and the WSL part of `plan-fb-82-x10-doctor.md`), optional until today. R8 is checked on both.

The questions as they were asked:

1. **Which projects of the PC appear?** Recommendation: all projects registered on the PC, new ones automatically; hide one with the existing project switch. The alternative, ticking them one by one on the Mac, adds a list to the settings and about 200 lines.
2. **The same project on both machines: same colour?** Recommendation: two groups, the PC's copy takes the colour and shape of the Mac project of the same name, and the label tells them apart. Otherwise every copy gets its own colour. Only the first-sight rule changes.
3. **Do the agents on the PC run in native Windows, in WSL, or in both?** Recommendation: start with the one you use most. Both means two machines in the list and two installations. It decides what R8 is checked on.
4. **Will anybody use the PC's own hub page, or push from it?** Recommendation: no, pair phones and browsers only with the Mac. Then titles and removals cannot differ between two pages, and no alert comes twice. If yes, titles and removals should travel between the cores, which is one more story (about 800 lines).
5. **Stop after the first stage to try it?** Recommendation: yes. Seeing, reading and approving first, then a few days of use, then control and files. The order of work stays the same; only the pause changes.

## 10. Weak points and unproven parts

- **Owner routing (R3) is the dangerous part.** There are at least eight places that assume "a project is local" or "unknown means Claude". The path prefix and the same-path test are the defence; a place nobody lists is the risk.
- **The main core becomes a single point.** When the Mac sleeps, the PC's agents are not reachable through it, and no push comes. The PC's own hub still works.
- **An offline PC hides what its agents do.** They may go on working while shown asleep. The label is honest, the slime is not.
- **Delivery after a cut is sometimes unknown.** When the link does not return within the op's limit, the user reads "невідомо, чи дійшло" and must look in the chat.
- **Two hops for a phone:** phone to Mac to PC. The delay was not measured. The 5 s safety poll per open chat also crosses the tunnel.
- **Not run by anyone yet:** a core on real Windows or in WSL, its `tailscale serve`, a Node WebSocket client against `tailscale serve` and a custom certificate for WireGuard.
- **The estimate rests on the stories of one week** by the same orchestrator, and R1 touches the code with the most races in the repo.
