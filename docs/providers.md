# Provider plugins

A provider plugin connects one kind of agent (Claude Code, another vendor's CLI, your own tool) to the hub. The plugin is the source of data and logic; the hub carries it and draws it. A plugin says what its agent can do; **anything it does not say is hidden**: no launch button, no model picker, no usage bar. There is no switch, no settings page and no per-agent toggle in the hub: an agent is on exactly when its plugin is connected (listed in `config.json` `providers`).

Two protocol versions are accepted:

- **API v2** (`defineProvider()` from `@agent-hub/contract/provider/v2`): the full interface, described below. Write new plugins in v2.
- **API v1** (FB-15, a module with `id`, `name`, `start(ctx)`): still supported, unchanged, **watch-only**. See [Legacy v1 plugins](#legacy-v1-plugins).

The reference plugin `examples/provider-reference/plugin.ts` implements every v2 capability against a fake agent (`fake-agent.ts`) and is the plugin of the hub's end-to-end tests. Every section below is written from it.

This file is the reference. If you write your first plugin, start with the step-by-step guide in [`docs/plugins/`](plugins/README.md); its code is in `examples/provider-tutorial/`.

## 1. Write a plugin in five steps

1. Copy `examples/provider-reference/` to a folder **outside any client project** (an agent working in a client project could otherwise change the plugin). Keep `plugin.ts` as `.ts`/`.mts` (Node strips types only from those) or compile it to `.mjs`.
2. Rename the id (`manifest.id`: `^[a-z][a-z0-9-]{0,31}$`; `claude` is reserved) and the `name` (1 to 64 characters, the agent kind: "Claude Code").
3. Replace the fake agent link (`AgentLink`, `connectAgent()`) with a way to reach your agent: its CLI, its session files, its API.
4. Delete every block marked "delete this block if your agent has no X", together with that capability key in `manifest.capabilities` and its ops. What stays is what the hub offers for your agent.
5. Run `npx vitest run` on a copy of `plugin.test.ts` (it validates every op value and every event with the same schemas the core uses), then connect it (section 6).

The plugin imports types from `@agent-hub/contract/provider/v2` (and shared wire types from `@agent-hub/contract`) plus the helper `defineProvider()` and `ProviderError` from the same subpath. It must not import anything from the hub's other packages. The contract package is not on npm yet: a plugin outside the checkout needs a link to it in its own `node_modules` ([how](plugins/12-connect.md#let-it-find-the-contract)).

## 2. The manifest

`defineProvider({ manifest, ops, notes })`. The manifest is sent in `hello`:

| Field | Rule |
|---|---|
| `id` | `^[a-z][a-z0-9-]{0,31}$`, unique among the connected plugins (the order in `providers` decides) |
| `name` | 1 to 64 characters |
| `version` | the plugin's own version (shown by `agent-hub status`) |
| `api` | `2`, or `{min, max}`; the hub speaks 1 to 2; above that the plugin is switched off with `api_unsupported` |
| `agent` | `{name, supported?}`: the agent CLI it drives and the version range it supports (for drift checks) |
| `capabilities` | section 3 |
| `texts` | catalogue `{code: {en, uk?}}`, at most 500 entries, each text at most 160 characters: reason codes, notices, option labels, answer places, check names. `en` is required; the web shows `uk`, then `en`, then the bare code |
| `options` | a JSON-Schema subset describing `providerOptions.<id>` (the plugin validates its own options). The hub only checks the shape of this description; showing the options in `agent-hub doctor` is not built |
| `limits` | `{eventsPer10s}`: may only lower the hub's default of 1000 |
| `projectMarkers` | up to 16 root-relative names or one-level globs (`.reference`, `REFERENCE.md`, `*.refagent`) that show a project is set up for this agent. The hub checks that a name exists in a registered project's root (nothing is opened or read, nothing recursive) and only ranks the agent first in the launch choice; it never hides one |

## 3. Capabilities and what they show

Three levels; a lower level can only narrow a higher one: plugin (`manifest.capabilities`, changed at run time by the event `capabilities.changed`), project (`launch.describe` for one project root) and session (`steer` inside `session.upsert`). `sessions: true` is required; every other key is optional and absent means false.

| Capability | The hub then shows |
|---|---|
| `sessions` | the sessions in the sidebar and meadow, their state and activity |
| `launch` | the launch control for a project where `launch.describe` says `available`; an agent choice when two plugins can launch; the plugin's launch options |
| `continue` | "continue" of a session that is not live (from history or the roster) |
| `message` | the composer and send; the status ask of the subagent watchdog and the meadow |
| `interrupt`, `stop` | the interrupt and stop actions (per session through `steer`) |
| `takeOver` | "continue in the hub" for an idle session another program holds |
| `conversation` (`outline`, `subagentTraces`, `live`) | the conversation tab, search/outline, subagent traces, live updates |
| `history` | the project's non-live sessions in the history menu |
| `attention` (`permission`, `question`) | approval and question cards, the badge, push notifications; a request of a kind you do not declare is dropped |
| `subagents` | the subagent line and tree; without `watchdog` a subagent is never called silent or stuck |
| `subagents.watchdog.signs` | the silence watchdog; `signs` lists which signs of life the plugin reports (`event`, `output`, `cpu`), others are dropped. Without `cpu` a subagent is never flagged while a tool is open (the hub cannot tell a long tool from a stuck one) |
| `subagents.reported` | the same tree with your own watchdog's verdicts (`subagent.report`); never together with `subagents.watchdog` |
| `commands` | composer autocomplete |
| `models` (`effort`, `switchRunning`) | the model and effort pickers (launch form, chat chip); `switchRunning` allows changing them in a running session. An empty or absent list hides the pickers |
| `permissionMode` (`switchRunning`) | the permission mode chip beside the model chip; `switchRunning` allows `session.setPermissionMode` on a running session. Without the key there is no chip. The chip's choices are the `permissions` option of your `launch.describe`, and its short words the texts `permission_mode.<mode in snake_case>` (else the mode's name). `bypassPermissions` is never offered; refuse it yourself where the session was not started with it |
| `uploads` (`images`, `files`) | the attach, drop and paste controls and the accept list |
| `artifacts` | files the agent shares |
| `usage` | the usage indicator (a battery and a short label at the right of the chat header's first line, left of the status) and its panel. The indicator should be the session-limit share; when it is another window, say so in the label (at most 12 characters, e.g. `63% week`) |
| `context` (`categories`) | the context-window ring in the chat (from `session.context`, right after the model chip); `categories` makes an exact value clickable: the popover reads `GET /api/v1/sessions/{id}/context` (op `session.contextDetail`, ids, labels and token counts only, no paths or tool names) on each opening. A value with `approximate: true` (estimated by the plugin from a transcript) shows "≈N%" with a tooltip and is never clickable. A session without `context` shows no ring |
| `suggestions` | the message your agent expects next from the user (`session.suggestion`), offered in the empty composer of an idle running session: Tab or → takes it, Esc turns it down, a small button does the same on a phone. The hub never sends it by itself. Without the key nothing is offered, whatever the session carries |
| `activity` (`toolErrors`, `background`) | the tool-error flinch, background-task markers |
| `diagnose` | nothing yet: the op is in the protocol, but no part of the hub calls it. `agent-hub doctor` shows the checks of a plugin's [setup module](#7a-set-up-and-check-the-agent-from-the-cli-optional-setup-module) only |

Per session, `steer` (`message`, `interrupt`, `continue`, `stop`, `takeOver`, `model`, `effort`, `reason`, `settingsReason`, `permissionMode`, `permissionModeReason`) enables the controls of that session; `reason`, `settingsReason` and `permissionModeReason` are codes the web looks up in your `texts` (under `steer_reason.`, `settings_reason.` and `mode_reason.`). Nothing in the web checks which agent it is.

## 4. Operations and events

Every message is JSON only (no functions, `Date`, `Buffer`). Session ids inside the envelope are your own, unprefixed; the hub shows them as `<id>:<sessionId>`.

### Core to plugin

| Op | Args to value | Needs | Timeout |
|---|---|---|---|
| `welcome` (note) | `{api, coreVersion, locale, projects[], options, storage, dataDir?, uploadsDir?, uploadsTtlHours?, dev?}`; see [Folders](#folders) | always | one-way |
| `sessions.resend` (note) | `{sessionIds[]}` (1 to 500 own ids): the core could not apply those sessions' last `session.batch` items; send each again, whole (every field, as a first item). Asked once per session until an apply of it succeeds, never while the core stops | always (a plugin may ignore it) | one-way |
| `projects.set` (note) | `{projects[]}` (root, ignored folders, active) on every change | always | one-way |
| `start` / `stop` | `{}` / `{graceMs}` | always | 10 s / grace |
| `reconcile` | `{trigger: start\|wake, budgetMs}` to `{poll: ok\|failed\|skipped}` | inline plugins on `start` and `wake`; a worker on `wake`, and on `start` only with `resume` (see section 7) | the budget |
| `session.message` | `{sessionId, text, attachments[], origin, hubMessageId, sessionUploads?, commandId?}` to `{delivery, messageId, agentMessageId?}` | `message` | `hostCommandTimeoutMs` (default 5 s) plus 2 s |
| `session.interrupt` | `{sessionId, commandId?}` to `{delivery}` | `interrupt` | same |
| `session.stop` | `{sessionId, interrupt, commandId?}` to `{}` | `stop` | same |
| `session.launch` | `{projectRoot, prompt, attachments[], sessionId?, sessionUploads?, hubMessageId?, title?, model?, effort?, options, commandId?, trustFolder?}` to `{sessionId, agentMessageId?}` | `launch` | `launchTimeoutMs` (default 20 s) plus 20 s |
| `session.continue` | `{sessionId, text, attachments[], sessionUploads?, hubMessageId?, model?, effort?, options, takeOver?, commandId?, at?}` to `{sessionId, agentMessageId?}` | `continue` | same |
| `session.setModel` | `{sessionId, model?, effort?, commandId?}` to the applied `{model?, effort?}` | `models.switchRunning` | as `session.message` |
| `session.setPermissionMode` | `{sessionId, mode, commandId?}` to `{mode, delivery?}`, the mode now in effect; a mode your agent refuses is a `refused` result (400) | `permissionMode.switchRunning` | as `session.message` |
| `session.forget` (note) | `{sessionId}`: the user removed it in the hub | always | one-way |
| `attention.answer` | `{key, behavior, message?, answers?, suggestionId?, rev?}` to `{}`, `{gone: {code, resolvedBy}}` or `{failed: {why}}` | `attention` | 10 s |
| `attention.detail` | `{key, rev?}` to `{detail}` or `{gone: true}` | `attention` (only for `onDemand` requests) | 10 s |
| `subagent.ask` | `{sessionId, agentId}` to `{delivery, messageId}` | `subagents.reported` | as `session.message` |
| `subagent.falseAlarm` | `{sessionId, agentId, episodeId, value}` to `{}` | `subagents.reported` | 10 s |
| `conversation.page` | `{sessionId, agentId?, before?, after?, limit, at?, hub?}` to a `ConversationPage` (with `heldTitle?`) | `conversation` | 10 s |
| `conversation.outline` | `{sessionId, q?, at?, hub?}` to a `ConversationOutline` | `conversation.outline` | 10 s |
| `conversation.watch` (note) | `{sessionId, on}` | `conversation.live` | one-way |
| `history.list` | `{projectRoot, cursor?, limit, folders?}` to `{items[], nextCursor}` | `history` | 60 s |
| `commands.list` | `{sessionId}` or `{projectRoot}` to `SessionCommands` | `commands` | 25 s |
| `models.list` | `{projectRoot}` to `ProjectModels` | `models` | 25 s |
| `launch.describe` | `{projectRoot}` to `{available, reasonCode?, options[], warningCode?, folderTrust?}` | `launch` | 3 s |
| `usage.refresh` | `{}` to a `UsageSnapshot` or null | `usage` | 15 s |
| `session.contextDetail` | `{sessionId}` to `{categories[]}` or null | `context.categories` | 5 s |
| `diagnose` | `{}` to `{checks[]}` | `diagnose` (no caller yet) | 30 s |
| `census` | `{}` to one JSON object of what you have seen of your agent (names, keys, counts, times; never paths, titles or content), for your own `diagnose` in `agent-hub doctor` | the unprefixed provider only (today Claude); the hub adds `projectNames` | 8 s |
| `command.outcome` | `{commandId}` to `{state: done, httpStatus, response}` or `{state: running\|unknown\|never}` | a package of another computer (see [Command ids](#command-ids)) | 10 s |
| `folders.list` | `{path?, hidden?}` to the API's `FolderListing` of the other computer | `ownsProjects` | 15 s |
| `project.register` | `{commandId, path, name?, color?, shape?}` to `{remoteId}`; report the project before answering | `ownsProjects` | 15 s |
| `rights.request` | `{rights: ["projects"]}` to `{}`: asks the other computer's user | `ownsProjects` | 10 s |

The two times with "plus" are reserves of the hub: its limit is longer than the one you were given, so that your own error arrives instead of the hub's timeout.

### Command ids

`commandId` is the id of the user's API command (`cmd_` and a ULID) behind a control op; it is absent from the hub's own messages (a watchdog ask) and may be ignored by a plugin that drives a local agent: the core already runs a command once. A plugin that passes commands on to another computer sends the same id there, may repeat the same body after a lost answer (that core runs it at most once) and answers `command.outcome` from that core's `POST /api/v1/command-outcomes`, with the ids in `response` rewritten as its own events write them. `trustFolder` in `session.launch` is set only for a project of another computer: the user's answer to the folder-trust question, which that computer records and enforces. The control ops of a `machine` package have 15 s (60 s for `session.launch` and `session.continue`); a timeout, a crash or an unusable result of one is answered `unknown_outcome`, so a plugin that knows nothing left says so itself (`refused`, 502 `machine_unreachable`). It hands the session over (`session.upsert` or `session.batch`) before `session.launch` or `session.continue` answers.

An op your plugin does not define answers `unknown_op`, which the hub treats as "capability absent". `defineProvider()` does this for you.

When the Mac wakes, the hub sends `reconcile {trigger: "wake", budgetMs}` to every worker plugin that is connected and not switched off, and does not wait for it: a plugin that lacks the op, fails it or runs past the budget is neither restarted nor counted as a crash, and never delays the hub's own reconcile. Use it to read the agent's state again and send what changed (sessions, open requests). A v1 plugin is never sent it.

### Plugin to core (events)

| Event | Data | Notes |
|---|---|---|
| `session.upsert` | `{sessionId, cwd?, state?, waitingFor?, activity?, title?, pid?, live?, origin?, holder?, steer?, model?, effort?, effortSource?, permissionMode?, backgroundTasks?, toolErrorAt?, context?, suggestion?, endReason?, warning?, startedAt?, createdAt?, applied?}` | an absent field is unchanged, `null` clears it; the first upsert of a session needs `cwd` and `state`; an upsert with a `state` other than `asleep`/`ended` and no `live` means live. While working, an absent `activity` means `thinking`. The web has words for these `waitingFor` values: `permission_prompt` or `permission`, `question`, `input_needed`, `idle_prompt`; any other reads as another reason. `createdAt` is when the conversation was first started (never the current run's start); leave it out when you do not know it, the first value stays. `suggestion` is `{text, at}` (at most 1000 characters): send it once the turn has ended and clear it with `null` when the next one starts; the hub keeps it in memory only and shows it only while the session is idle |
| `session.ended` | `{sessionId, state: asleep\|ended, endReason?}` | |
| `turn.started` / `turn.ended` | `{sessionId, at, promptHash?}`, `turn.ended` also `mark?` | see [Turns](#turns) |
| `message.composed` | `{sessionId, hubMessageId, promptHash}` | see [Turns](#turns) |
| `subagent.upsert` | `{sessionId, agentId, agentType?, shape?, parentToolUseId?, state: running\|finished, endReason?, openTool?}` | see [Subagents](#subagents) |
| `subagent.sign` | `{sessionId, agentId, kind: event\|output\|cpu, at, toolBusy?}` | same |
| `subagent.report` | `{sessionId, summaries[], complete}` | only with `subagents.reported`; see [Subagents](#subagents) |
| `attention.open` | `{key, sessionId, agentId?, kind: permission\|question, toolName, toolUseId?, answerable, answerAtCode?, rev?, detail{inputText, suggestions[], questions[]} \| onDemand: true}` | see [Attention](#attention); exactly one of `detail` and `onDemand`. An open request with `detail` is the one place content is kept while open |
| `attention.update` | `{key, answerable?, answerAtCode?}` | same |
| `attention.resolved` | `{key, by: elsewhere\|gone}` | same |
| `conversation.changed` | `{sessionId, agentId?, reset?}` | a nudge only; the hub then calls `conversation.page{after}` |
| `artifact.shared` | `{sessionId, path, title, note?, key?}` | the hub checks the path; a repeated `key` (e.g. a tool-use id) adds no second artifact |
| `usage.updated` | a `UsageSnapshot` | indicator (share left, tone) and panel rows, already localised by the plugin |
| `notice` | `{code, tone, active, args?}` | a health message; words come from your `texts` |
| `capabilities.changed` | `{capabilities}` | the web hides or shows features at run time |
| `texts.changed` | `{texts}` | a `machine` package only: replaces the `hello` catalogue (labels learnt once linked) |
| `storage.put` / `storage.delete` | `{key, value?}` | section 5 |
| `load.sample` | `{cpuMs?, events?}` | `cpuMs`: one run of a child of yours and its CPU (`null`: not measured); `events`: signals of your agent you took in. The hub's weekly load figures count first-party plugins only |
| `commands.changed` | `{sessionId, fetchedAt}` | the session's command list changed; clients read it again with `commands.list` |
| `log` | `{level: debug\|info\|warn\|error, event, fields?}` | one line of the hub's log. `event` is `^[a-z][a-z0-9_]{0,63}$`; a field is a number, boolean, null or a code (`^[A-Za-z0-9_.:,+-]{0,128}$`, so no text and no paths; another string is left out), at most 24 fields. The line is written as `plugin_log` with your id in `provider` and the event in `pluginEvent`, at most 100 lines per 10 s (`plugin_log_limited` once, the rest dropped) |
| `health.changed` | `{health, quiet?, cause?}` | first-party packages only: `Health` has the fields of the first agent (`agentsPoll`, `swttch`, ...). Say what is wrong with your agent with a `notice` |

The hub validates every event and result with the contract's zod schemas (`EventSchemas`, `OpSchemas`). An invalid event is dropped and logged once per plugin and event name (`provider_event_invalid`); an invalid op result is a failed call.

An event the hub understands but may not apply (an undeclared capability, an unknown or sleeping session, a limit) is dropped with one `provider_event_dropped {provider, ev, code}` line per plugin, event and code.

### Attention

1. Send the session first (`session.upsert`, with `state: "waiting"` while it is blocked: the hub does not derive it), then `attention.open`. A request needs a live session of yours in a registered project.
2. `key` names one request. Never reuse it for another one: an answer carries only the key, so one already on its way would reach the new request. The same key with the same content while open changes nothing but `answerable` and `answerAtCode`, so you may send your open requests again at any time. The same key with other content ends the old request `gone` and opens a new one.
3. The hub calls `attention.answer {key, ...}` once per accepted answer; a second answer from another device gets 409 without reaching you. `message` may be absent on a deny: choose your own default. `answers` has one entry per question text. `suggestionId` is always one you offered. Return `{}` when the agent took it, `{gone: {code, resolvedBy}}` when you no longer hold the request, `{failed: {why}}` (a short code) when it could not be delivered: the request stays open. You need not report your own answer back.
4. Send `attention.resolved` when it was answered elsewhere (`by: "elsewhere"`) or the agent dropped it (`by: "gone"`). The hub never infers this from a request missing in a later resync.
5. `answerable: false` shows the card without buttons, with the text of `answerAtCode` from your `texts` ("Answer in the IDE").
6. `rev` (optional, at most 64 characters, opaque) names the revision of the content under a key. The hub keeps it as long as the request is open and echoes it as `rev` in the `attention.answer` of that request (nothing is added when you sent none). It is part of what makes a request "the same content": another `rev` under the same key ends the old request and opens a new one. Refuse an answer whose `rev` is not the one you hold now with `ProviderError("bad_request", ...)`: the answer is not delivered and the request stays open.
7. When the session ends or goes asleep, your plugin crashes or is switched off, or you withdraw the capability, the hub ends the open requests `gone`. After a plugin or core restart send the ones the agent still holds: the same key and content open again under the same id.

**Content on demand.** `onDemand: true` instead of `detail` keeps the content on your side: the hub writes none of it to its database or log. `rev` is then required and is, under its `key`, the request's whole identity: change it whenever the content changes. When a client reads the request or answers it, the hub calls `attention.detail {key, rev}` (10 s). Answer `{detail}` (the shape of `attention.open`, and optionally `title`, `description` and `cut: true` for a text you already shortened), or `{gone: true}` when you no longer hold that key with that `rev` (the request ends `gone`). Nothing is cached between calls. When the detail does not come (an error or a timeout) a read answers 503 and an answer is refused with 503; the request stays open. The answer is only sent if the same request is still open once the detail has come, and it carries the `rev`: refuse a stale one as in rule 6.

Limits: 100 open requests per plugin; `key`, ids 200 characters; `toolName` 256; 20 suggestions, each `label` and `subject` up to 4000 characters (name everything the grant gives: leave a longer one out, never cut it); 10 questions with 20 options. `inputText` is shown up to 64 KiB and marked as cut beyond it.

### Files of a launch

`session.launch` carries `attachments[]` as `session.message` does: each has an absolute `path` you may read right away and at any time until `expiresAt` (the path is the staged file's, and it stays valid). The prompt itself is not changed. After the launch succeeds the hub binds the files to the new session by a hard link in the session's uploads folder (no copy, one quota charge), marks them sent with a message id and removes both names when they expire. A launch that fails leaves the files staged, so the user can retry. Show them under the first user message through `ConversationItem.attachments` (`uploadId` as delivered). The hub keeps the record of its messages for every plugin, Claude's too.

### How the hub drives an agent (`manifest.hub`)

Optional; without it everything is as described above.

- `proposedIds: true`: your agent takes the session id it is given. `session.launch` then carries `sessionId` (a UUID; answer with the same id) and `hubMessageId`, so the files of the first message are filed under the session before it exists, and `session.message`, `session.launch` and `session.continue` carry `sessionUploads`, the one upload folder your agent may read without asking: never another session's, never the whole store. `attachments[].path` lies in it. A refusal with `bad_request`, `session_not_found`, `session_not_live`, `session_live`, `channel_busy`, `unsupported`, `host_limit_reached` or `transcript_unavailable` leaves the files staged, and so does any refusal of a launch; a message or continue that failed otherwise counts them as handed over. An answer that comes after the hub's timeout still counts (for 5 minutes): the message is recorded and its files are marked sent or given back then; a launch whose plugin ended, or whose answer could not be read, keeps its files. A launch that failed after the first message had reached the agent says `details: {delivered: true}`.
- `reapplyEffort: true`: your agent forgets the effort on resume, so `session.continue` carries the one last chosen in the hub.

`agentMessageId` in a value is your agent's own id of the message, when it has one: the hub keeps it with its record and finds the message in the conversation by it. `applied: {model, effort}` in `session.upsert` says what the running process really uses (`null`: no process reports any more); the hub composes the session's model and effort from it and from its own record of the user's choices, and records a switch made elsewhere. `welcome.uploadsTtlHours` is how long the hub keeps an uploaded file.

### Subagents

`subagent.upsert` reports a subagent that runs inside one of your live sessions. `shape` matters: a status ask goes only for `background` ones (a foreground one blocks its parent); the default is `unknown`. `openTool` is the tool it is in (`null` when it left it; absent = unchanged). `finished` ends it (`endReason` defaults to `stopped`), `running` again reopens it.

With `subagents.watchdog` the hub runs the silence clock: no sign of life for `watchdogSilentMs` makes it silent, `watchdogFlagMs` flags it stuck. A **change** in `subagent.upsert` is a sign of life; an identical repeat is not, so a resync never hides silence. Otherwise send `subagent.sign` when it did something (`event`), wrote output (`output`) or its tool used CPU (`cpu`, `toolBusy: false` says the tool is idle). One sign a second is enough; more are ignored. Waiting for the user is not silence: give the request the subagent's `agentId`.

The status ask arrives as `session.message` with `origin: "watchdog"` and a fixed text, only when you declare `message` and the session's `steer.message` is true.

Limits: 200 running subagents per session, 1000 per plugin.

**Your own watchdog (`subagents.reported`).** An agent that clocks its subagents itself (a hub on another computer, say) declares `subagents: {reported: true}`, never together with `watchdog`, and sends finished verdicts as `subagent.report {sessionId, summaries[], complete}`. A summary has the fields of the API's `SubagentSummary` without `sessionId` and `projectId`, which the hub adds. `complete: true` replaces what the hub holds for that session, `false` adds to it by `agentId`; at most 500 per event, 500 held per session and the running limits above. An `episodeId` has the hub's own form (`epi_` and a ULID), else the event is refused. The hub shows them and nothing else: no clock, no automatic ask, no watchdog log, no metrics, memory only, so send the list again after a restart. `subagent.upsert` and `subagent.sign` are dropped. A summary that a `complete` report leaves out, or whose session ends or goes asleep, is shown finished once and dropped; when the plugin goes off or withdraws the capability, all of them go. The user's status ask reaches you as `subagent.ask {sessionId, agentId}` (return `{delivery, messageId}`; refuse with a `refused` result, e.g. `ask_not_possible`) and a false-alarm mark as `subagent.falseAlarm {sessionId, agentId, episodeId, value}`; report the new verdict afterwards.

### Turns

Send `turn.started` and `turn.ended` once, when they happen; they are facts, not state to resend. `turn.ended` sets the "unseen" mark and counts a turn. `promptHash` is the lower-case hex SHA-256 of the prompt **exactly** as `session.message`, `session.continue` or `session.launch` carried it in `text`/`prompt` (UTF-8, without attachments). A plugin that adds to the text (a block naming the files, say) sends `message.composed {sessionId, hubMessageId, promptHash}` with the hash of the whole text **before** it hands the text to the agent, and uses that hash from then on; without it the message would show as typed elsewhere. The hub matches it within 60 s against its own messages and counts the turn as the hub's; any other hash counts as an answer given elsewhere. Without it, a turn that starts within 60 s of a hub message is taken as the hub's and any other as started elsewhere, and prompts typed elsewhere are not counted. A future `at` is read as now, one older than 24 h is dropped. `turn.ended` with `mark: false` counts the turn and leaves the "unseen" mark to the session's own `lastTurnEndAt`.

### Sign-in and folder trust (FB-95)

- `launch.describe` may add `warningCode` (for example `signed_out`): a launch is possible but known to fail or likely to. It only warns; the form shows the text `launch.warning.<code>` and still launches. Answer within the 3 s limit (the Claude plugin waits at most 1.5 s for its own check and answers from memory when it is slow).
- `folderTrust: "ask"` says the agent runs code from the project's own files (hooks, MCP servers) and has no record that the user trusts the folder. The core then asks once per project, shows the text `launch.trust.explain`, and keeps the answer; the next launch carries `trustFolder: true` and `session.launch` still arrives as before. Absent or `trusted`: no question. Stored sessions of the project do not count as trust (they may be another agent's or a subfolder's): answer `trusted` yourself when your agent knows the folder. Continue is never asked.
- `commands.list` and `models.list` by `projectRoot` may carry `trusted: true` (the core's own record that the user trusts the folder). Without it, list with the user's settings only if you cannot tell yourself: a listing that loads the project's settings runs its hooks and starts its MCP servers, which must not happen before the user has been asked.
- A session alert of `signed_out` or `account_problem` (open enum like `turn_error`; texts `alert.<code>` and `alert.<code>.hint`) means only the user can fix it outside the hub. The core sends one content-free `account` push per provider for them (not again until a turn of that provider ends without one). Set it from the agent's own error code, and clear it with the next turn as for `turn_error`.

### The read side (conversation, commands, models)

The core reads a conversation only through your ops, never from your files. `conversation.page` answers the newest page, a page `before` an item id, a subagent trace (`agentId`), or the items strictly `after` an item id oldest first. Item ids must be stable across reads; `olderCursor` is any opaque string of yours; `headItemId` is the newest item's id (null only when the page has none). When `after` is not in the conversation any more (a rewrite, a compaction), answer `reset: true` (items may be empty; `headItemId` still names the newest item); the hub then tells its clients to reload. Do the same when more items arrived after `after` than `limit` carries: a page whose last item is not `headItemId` is read by the hub as a gap and treated as a reset. `conversation.outline` lists the user's messages (or the matches of `q`).

**What the hub adds to these reads.** All of it is optional to use; a plugin that ignores it works as before. `hub` is what only the hub knows about the session, hashes and ids, never message text: `messages: {hashes, ids}` (hex SHA-256 of the whole text of every message the hub sent, and ids it gave messages; mark such a user item `origin: "hub"` when your agent cannot tell by itself), `answers: {toolUseId: "hub" | "elsewhere"}` (where a question was answered) and `uploads: {uploadId: {kind, bytes, expiresAt, gone}}` (the files of the session, for their chips). The records are taken before you read; when the hub sent a message or answered a question meanwhile, it asks for the same page once more with the new ones. `at: {projectRoot, cwd}` is where the hub found the session, for one you do not hold; `session.continue` carries it too. Answer `heldTitle` when you hold a title for the session that you never reported with it: the hub shows it for a session without one.

Live updates are a nudge: declare `conversation.live`, and while the hub watches a session (`conversation.watch {sessionId, on: true}`, `on: false` when the last client leaves) emit `conversation.changed {sessionId}` whenever it may have changed. The hub debounces (300 ms), then calls `conversation.page {after: <last item it sent>}` and sends the new items to the clients; it also polls every 5 s by itself, so a lost nudge only delays. Subagent traces are not streamed. The hub merges its own records (an effort switch) into pages; you never see them.

`commands.list` with `{sessionId}` serves a session's composer, with `{projectRoot}` a project's: `GET /api/v1/projects/:id/commands` and `/models` take `?provider=<id>` and ask that plugin (without it, Claude's, as before). A provider that is not connected, or unknown, gets the empty `source: "none"` answer; one without the capability gets 422 `unsupported`; a malformed id is 400.

`history.list {projectRoot, cursor?, limit, folders?}` lists the project's sessions that are not live (the hub drops the live ones itself, except those the user removed). `folders` are folders under the root, ignored ones left out, where sessions of yours that the hub knows ran; an agent that lists by folder reads them besides the root. Answer **newest first** by `lastActivityAt`; the hub then stops paging once a page reaches back past `historyDays` (a plugin that does not keep this order is still read, to the bounds below, so none of its recent sessions are lost). The hub follows `nextCursor` for at most 50 pages and 10 000 entries per read and stops at a cursor it has already seen, so an empty page or a repeating cursor ends the read. An entry's `title` is shown when the hub has no title of its own for the session; `customTitle` (optional) is a name somebody gave it and wins over the hub's stored title (only a name the user gave in the hub wins over it). Every entry needs the plugin's own `sessionId` (the core shows `<id>:<sessionId>`), a `cwd` under the project root and not in an ignored folder; any other entry is dropped, so a plugin can never list or shadow another provider's session. Reads are cached 30 s per project and plugin and shared between requests. A request waits in full for the first plugin of this computer that declares `history`, in `providers` order: that one is read without the stop at `historyDays` and with 60 s for all its pages instead of the 20 s below, and its failure is `history_unavailable` when nothing else has entries. A request waits at most 1.5 s for the others beyond it; a plugin that errors or does not answer within 20 s is left out, logged (its id and a code, nothing else), remembered as failed for 30 s and named in the answer's `incomplete` list so the web says the history is incomplete. Their failure never turns the list into `history_unavailable`. An entry whose `cwd` has `..` or `.` parts is dropped. A session that is in the history opens (`conversation.page` on its id, even when the roster does not know it) and continues (`session.continue`) through your plugin (the hub first checks that your history lists the id; an id it does not list never reaches you); without `continue` the hub offers no continue.

`examples/provider-reference/plugin.ts` implements all of the above on a fake agent; `e2e/src/providers.e2e.test.ts` ("the read side through the gateway") shows each call from the API's side.

### Errors

Throw `new ProviderError(code, message?, {details})` from an op. The hub maps the code to the API's own error codes, so the web needs no new handling:

| Plugin code | API answer |
|---|---|
| `bad_request` | 400 `bad_request` |
| `not_found`, `session_not_found` | 404 `session_not_found` |
| `subagent_not_found` | 404 `subagent_not_found` |
| `transcript_unavailable` | 503 `transcript_unavailable` |
| `transcript_missing` | 404 `transcript_missing`: certainly no transcript of a session that is not live |
| `not_live` | 409 `session_not_live` |
| `busy` | 409 `channel_busy` (`details.reason` passed on) |
| `not_working` | 409 `session_not_working` |
| `live` | 409 `session_live` |
| `limit` | 409 `host_limit_reached` |
| `unsupported`, `unknown_op` | 422 `unsupported` |
| `launch_failed` | 502 `launch_failed` |
| a timeout, a gone worker, any other code | 502 `channel_failed` |

Limits: one event at most 256 KiB, one result at most 8 MiB, strings in usage and texts at most 160 characters.

## 5. Ids, projects, privacy and storage

- **Ids.** Your session ids match `^[A-Za-z0-9._-]{1,90}$`. The hub prefixes them with `<id>:`, and a plugin receives only its own sessions. An event that names a session another plugin owns is dropped.
- **Projects.** `cwd` must be absolute: a POSIX path (`/Users/me/app`) or a Windows drive path (`C:\Users\me\app`, `C:/Users/me/app`), whichever OS the agent runs on; the same rule applies to every `cwd`, `root`, `projectRoot` and attachment `path` in the contract (`absolutePath` in `@agent-hub/contract`, pattern `^(?:/|[A-Za-z]:[\\/])`). UNC (`\\server\share`), device (`\\?\C:\x`) and drive-relative (`C:x`) paths are refused. Report the path as the agent knows it; do not convert separators or case, the core compares them per OS (case-insensitive with either separator on Windows only). The reference plugin only passes paths through. A session is admitted only when its `cwd` lies under exactly one registered project; anything else is dropped without a trace. You receive roots, ignored folders and active flags in `welcome` and `projects.set`.
- **Folders** <a id="folders"></a>. `welcome.dataDir` is your private folder (`<state dir>/plugins/<id>`, made by the hub): keep your files there and never guess where the hub lives. `welcome.uploadsDir` is the hub's upload store, where the `path` of a delivered attachment lies. `welcome.dev` says a development core. All three are absent from an older hub, and `dataDir` from an instance.
- **Privacy.** The hub's own log lines carry the provider id, the op or event name, a code and a duration, never arguments or values; yours (`log`) carry codes and numbers only. Your plugin's stdout and stderr are discarded. Do not send prompts, replies or file contents anywhere; the only content the hub keeps from a plugin is an open attention request sent with its `detail` (never an `onDemand` one) and what the user asked to see (conversation pages, which stay in memory).
- **Storage.** `storage.put {key, value}` and `storage.delete {key}` keep a small key-value store in the hub's database (write-behind, so your code stays synchronous), returned to you in `welcome.storage` after a restart. A value is JSON of at most 16 KiB; at most 1 MiB and 10 000 keys per plugin. **Metadata only** (counters, ids, timestamps): content found there is a defect. The reference plugin keeps a boot counter.
- **Account data.** A usage panel shows the plan and the limits; never an e-mail address or an organisation.

## 6. Configure

In `config.json` (`~/.agent-hub/config.json`):

```json
{
  "configVersion": 2,
  "providers": ["@agent-hub/provider-claude", "/Users/me/hub-plugins/demo/plugin.ts"],
  "providerOptions": { "demo": { "agentSocket": "/tmp/agent.sock" } }
}
```

- `providers` entries are an absolute path (no `~`) or a package name (`@scope/name`, `name`); anything else (`./x.mjs`, `~/x.mjs`) stops the core at start. Connecting a plugin is the only switch: remove the entry to disconnect it.
- `providerOptions.<id>` is passed to that plugin as `welcome.options`; the hub does not check it. The plugin validates its own options. A first-party plugin may refuse one in `prepare` with `bad_options` and `details: {key}` (the dotted path inside its options): the core then exits and logs `config_invalid` with the path the user wrote. A worker plugin has no `prepare`; it says what is wrong with a `notice`.
- A package may name top-level `config.json` keys in `agentHub.legacyConfigKeys`: in every config form the hub puts them into that plugin's options, and a key also written under `providerOptions.<id>` wins. A key of the hub's own settings is never taken. A top-level key that neither the hub nor a connected package knows is logged as `config_unknown_key`.
- The hub's default providers are data: `agentHub.defaultProviders` of `packages/core/package.json` (today `@agent-hub/provider-claude`). No `config.json` means `providers` is that list. A config without `"configVersion": 2` is read as legacy: the default providers are put first in the effective list. With `configVersion: 2` the list is read as written. Claude's own settings (`hookPort`, `claudeBin`, `poll*`, `swttch`, ...; `packages/provider-claude/src/options.ts`) may stand at the top level or under `providerOptions.claude`. Claude is a first-party inline plugin (`packages/provider-claude`, FB-49 P4): removing it from a v2 list disconnects it, and the core then boots with no hook port, no `hook.url` and no Claude session, launch or steer (the API answers `unsupported`).
- `index` in the `provider_off` log line and in `GET /admin/v1/providers` is the position in the effective list, so a legacy config's first plugin has index 1.

**Trust.** Naming a module in `config.json` is the consent: a plugin runs in a worker thread with your rights and can read everything you can. Only name modules you wrote or read.

## 7. Lifecycle, restart and switch-off

- **Load.** A first-party package of the hub (inside the hub's `packages/` with `agentHub.firstParty` in its `package.json`) runs inline in the core; every other plugin runs in a worker thread. Plugins start after the API is up and never delay the core.
- **First-party package flags** (FB-83; ignored for every other package): `transport: "worker"` runs it in a worker all the same; `machine: true` lets it send `link.changed`, which fills `ProviderInfo.machine` (the label is the hub's own; the optional `features` are the other core's `Meta.features`, so the web can say a hub is too old before asking it), and keeps this computer's projects from it; `ownsProjects: true` says its projects are paths of another computer and allows what [Projects of another computer](#projects-of-another-computer) lists.
- **Instances** (FB-83). The core can run one package several times and add or remove a run while it works (`addInstance`, `removeInstance`): the worker reads its provider id from `workerData.instance`, must say hello with that id, and gets its own options in `welcome.options` instead of `providerOptions`. An instance switched off (a crash loop) is started again by "reconnect". The one instanced package is `@agent-hub/provider-remote-core`, one per file in `<state dir>/machines/`; it is never listed in `providers`.
- **Package metadata** (the `agentHub` block of the `package.json` nearest to your module; any package): `id` is the id your manifest says, readable before the module loads (another id in `hello` is `bad_hello`); `resume: true` says your sessions outlive the hub (next item). A first-party package may also say `dataDir: "home"`: its `welcome.dataDir` is the hub's state dir itself, where installed pieces already look (Claude: `hook.url`, `hook.token`, `host.token`).
- **Hook port.** An inline plugin that receives its agent's hooks binds the port in `prepare`, writes where it listens itself (only once the port is bound) and answers `{hookPort}`.
- **Sessions over a core restart** (`resume`, FB-94). Without it every live session sleeps when the core starts. With it they stay live: you get them in `sessions.seed`, the core calls `reconcile {trigger: "start"}` after `start` (5 s), and whatever you did not report again (`session.upsert`, `session.batch`) before your answer goes asleep. It also goes asleep if you never come up. A v1 plugin has no `reconcile`: what it reported before its `start` ended counts. The event limit is doubled until then, so a picture sent after `welcome` and again for `reconcile` is no flood. Open requests and subagents are not kept yet.
- **Start.** The worker sends `hello`; the hub validates the manifest and the version, answers with the `welcome` note, then `start` (10 s). After a core restart a plugin's sessions are asleep (unless `resume`) until it reports them again, so send the full picture after `welcome`: every open session, then its open requests, then its running subagents.
- **Health.** The hub pings a worker every 30 s (5 s to answer); three misses count as a crash.
- **Crash.** A v2 worker is restarted after 1 s, 5 s and 30 s, its sessions asleep meanwhile (state `restarting`). A fourth crash within 10 minutes switches it off with `crash_loop`.
- **Switch-off for good** (one `provider_off {index, provider, reason}` log line, its sessions go asleep, restart the core to try again): `bad_hello` (invalid manifest), `id_taken` (id already used by an earlier entry, or reserved by a default provider), `api_unsupported`, `flood` (more than 1000 events within 10 s; the rest is dropped unparsed), `crash_loop`, `start_timeout`, `start_failed` (the plugin answered `start` with an error), `resolve_failed` (a package name in `providers` is not found), `prepare_failed` (a first-party plugin could not take its resources; a plugin of your own never gets it), `error` and `exit` (the worker threw or ended before its `hello`, for example because an absolute path does not exist).
- **Stop.** The hub sends `stop {graceMs}`, then ends the worker after 1 s.

### Projects of another computer

A first-party package with `ownsProjects: true` (only the link to another hub today) reports projects that the hub does not have on its disk. Their paths are strings: the hub never resolves, opens or compares them with a local path, and what you say about them is all it knows. Everything below is refused or ignored for every other package.

- `projects.report {projects[], complete}`: at most 500, each `{remoteId, root, name, color, shape, ignoredFolders, active}`. `root` is an absolute path of either system (`/...` or `C:\...`; a UNC path is refused). `remoteId` is your id of the project. `complete: true` removes the projects (and their sessions) of yours that the list leaves out. Send it before the sessions of a new project, and only from a picture you trust: never an empty list because a connection is down.
- A first report gives the project your name and, if there is a local project with the same folder or name, that one's colour and shape (else yours); afterwards those are the user's on this hub and your values are ignored (`root` and `ignoredFolders` follow yours).
- `session.upsert` also takes `projectRemoteId` and `relativeCwd` (the hub places the session by them, never by `cwd`) and `removedByUser: true` when the user removed the session over there (send `removed: false` if it comes back) and `seenTurnEndAt`, the turn end already seen there (read at first sight only). A session whose project is not reported yet waits until it is.
- The note `session.seen {sessionId, turnEndAt}` tells you the user saw a turn end here.
- While your `link.changed` status is not `online` (and for a minute after), the hub does not sweep your sleeping sessions. Send them `asleep`, `live: false` when the link is lost, and their true states when it returns.
- Sessions of another computer are never started, continued, listed from history or read by Claude on this one. An operation reaches you only for a capability you declare; without it the hub refuses.
- While the computer is away (`link.changed` not `online`), sessions that fall asleep keep their open requests; their subagents and turns end. Send the loss before the sleeping sessions, and `attention.update {answerable: false, answerAtCode: "machine_offline"}` for each request. On return, send `attention.open` again or `attention.resolved`. A request that is merely missing from what you read there is not resolved: ask for it first.
- The link to another hub paces what follows the other computer's traffic (per 10 s: 200 attention, 300 subagent and 200 conversation events), so a burst there arrives late and never switches the plugin off as a flood.

## 7a. Set up and check the agent from the CLI (optional setup module)

`agent-hub install`, `uninstall` and `doctor` set up what the hub itself owns (the state dir, `config.json`, the link, the service that starts the core (a LaunchAgent, a Windows logon task or a systemd user unit), remote checks). Anything a plugin owns (hooks in the agent's settings, a token, an MCP server, drift checks) goes into an optional **setup module**: the package exports `<package>/setup` (a default export of `defineSetup({...})` from `@agent-hub/contract/provider/setup`). The CLI reads the effective `providers` list of `config.json`, imports `<package>/setup` of every package entry (an absolute-path entry has none) and calls it. A package without a `./setup` export is skipped; one whose module cannot be loaded stops install (preflight check `providers`), uninstall prints it, and doctor exits 2.

- `preflight(ctx)` returns read-only checks (`{name, ok, detail}`) and a state that comes back into `plan` and `install`.
- `plan(ctx, state, flags)` returns the plan lines: `settings` (above `Files:`), `filesEarly` (after the state dir line) and `filesLate` (before the manifest line). `flags` is `{ rotateToken }`.
- `install(ctx, state, flags, io)` applies it. `io.out` prints; `io.record(fields)` writes the plugin's keys into the flat `install-manifest.json` (none of `version`, `installedAt`, `setups`, `plistPath`, `label`; `service` is reserved too: it records the service kind and its definition file). A failure throws; `SetupStepError(step, message)` names the step in `failed at <step>`.
- `uninstallPlan(ctx, manifest)` and `uninstall(ctx, manifest, io)` undo it from the manifest record (null when the manifest is missing).
- `runningAgents(ctx, {hubRuns})` and `stopAgents(ctx)`, both optional, are for a plugin whose agents outlive the hub: `uninstall` lists them (one line each), stops them with `--stop-hosts`, and keeps in the state dir what `keep` names while any of them runs.
- `servicePathBin(ctx, state)` gives the first directory of the service PATH (Claude: the directory of `claude`).
- `diagnose(ctx, {mode, fixtureDir, census, status})` returns doctor checks (`{id, title, status, details}`; names only, never prompts or paths). Throw `SetupCannotRunError` when doctor cannot run (exit 2). `reportLayout` lists the historical check order of the report; the first setup's layout orders the report and other ids follow it.
- `ctx` carries `env`, `platform`, `nodePath`, `userHome`, `stateDir`, `binDir`, `backupDir`, `options` (the effective `providerOptions.<id>`), `config` (the parsed `config.json`), `manifest` and `files`: `readState`, `editAtomically` and `writeAtomic`, the CLI's atomic file helpers. Use them for every edit of a user file; never re-implement them.
- A setup module runs only in the CLI. It imports nothing from `packages/cli` or `packages/core/src`. `packages/provider-claude/src/setup/` is the reference.

## 8. Test your plugin

- **Unit.** `examples/provider-reference/plugin.test.ts` calls the plugin through the envelope with no hub: every op argument and value and every emitted event is parsed with `OpSchemas` and `EventSchemas`. Copy it and the fake-agent pattern for your own agent.
- **In a real core.** `e2e/src/providers.e2e.test.ts` starts a dev core with the reference plugin and drives the fake agent through its scripted control socket (`emit` pushes any agent event, `inbox` returns what the plugin sent): sessions in the roster, activity, notices, capabilities, usage, storage, approvals and questions, subagents and the watchdog, turns, an upload, a crash loop, a flood, a v1 plugin beside it. It starts no real `claude`. Run it with `AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/providers.e2e.test.ts`.
- **By hand.** Run `node examples/provider-reference/fake-agent.ts --socket /tmp/agent.sock --auto`, connect the plugin with `providerOptions.reference.agentSocket` set to that path, and watch the hub.
- A dev core (`AGENT_HUB_DEV=1`) reads `AGENT_HUB_PROVIDER_RESTART_MS=100,100,100` to shorten the restart backoff in tests.

## 9. Write a plugin for agent X with AI

Paste this into an AI coding session started in an empty folder outside any client project:

```text
Write an agent-hub provider plugin (protocol API v2) for the agent "X".
Read, in this order: docs/providers.md, examples/provider-reference/plugin.ts,
examples/provider-reference/fake-agent.ts (to see what a fake agent offers),
examples/provider-reference/plugin.test.ts, and packages/contract/src/provider/v2.ts
(the schemas: manifest, OpSchemas, EventSchemas).
Copy the reference plugin, change the id and name, replace the agent link with a link to X
(its CLI, files or API), keep only the capabilities X really has, and keep the unit test
passing against a fake of X. Never send prompts, replies or file contents to logs or storage.
```

## Legacy v1 plugins

A v1 plugin (FB-15) is **watch-only**: it reports which sessions exist and what they do, and the hub says it cannot steer them. It still works exactly as before; the hub wraps it in an adapter that turns its reports into `session.upsert` / `session.ended` with `steer.reason = "watch_only"` and capabilities `{sessions: true}`.

The module's default export has `id`, `name`, `start(ctx)` and optional `stop()`. It reports through `ctx.report(...)`:

- `{type: "session", sessionId, cwd, state: "working" | "waiting" | "idle", title?, pid?, waitingFor?, tool?, activity?}` is the full picture of one live session; the same report again changes nothing.
- `{type: "ended", sessionId, state?: "asleep" | "ended"}` says the session is over (`asleep` by default).

`id` is `^[a-z][a-z0-9-]{0,31}$` (not `claude`), `name` 1 to 64 characters; `sessionId` and `cwd` follow section 5. A v1 plugin starts after the API is up (10 s); it is switched off for good, with no restart, on `start_timeout`, `error` (it threw, including later), `exit`, `bad_hello`, `id_taken` and `flood` (more than 1000 reports within 10 s). A malformed report is dropped and logged once per plugin as `provider_report_invalid`. Restart the core to start it again. The same trust rules apply.

To move a v1 plugin to v2, wrap its reads in `defineProvider()` and send `session.upsert` instead of `report`, then add the capabilities the agent has.
