# FB-94: Claude as an ordinary plugin (build plan, 2026-12-22)

Status: part A built in 0.6.0 and 0.6.1, B1 in 0.13.0 (2026-12-28); B2, B3, C1 and C2 are left. Written on `fb-94-plan` from ae5ae3dc (0.4.0). Continues `tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md` (AD-99 to AD-118) and `design-fb-49-p4b-sessions-upsert.md` beside it.

**Goal.** The project goes public and others will connect other LLMs. They should find a core without Claude in it and a Claude plugin that shows how a full plugin is made. Nothing visible changes for the user. History, permission requests and the subagent watchdog carry the risk.

**In short.** Sessions already cross the protocol as events, and the read and control ops go through the gateway. What is left is one object, `ClaudeCoreDeps`, through which the plugin holds the core's database, bus, roster and stores, and one object back, `ClaudeWiring`. Eight stories remove both. Four are safe tonight and already give an outsider a readable core. Permissions and the watchdog wait for days of ordinary use. No story needs a database migration.

## 1. What is there now

### Names, counted again

Code lines that name Claude, Swttch, PhpStorm or Anthropic; comments stripped as in `boundary.test.ts`, tests left out, SQL not counted.

| Package | 2026-12-19 | Now | Where |
|---|---|---|---|
| core | 106 in 13 files | **108 in 13** | `main.ts` 44, `config.ts` 26, `config-defaults.ts` 11, `api/census.ts` 6, `claude-seam.ts` 5, `store/sessions.ts`, `gateway-reads.ts`, `domain/conversation.ts`, `api/steer-control.ts` 3 each, `runtime.ts`, `roster-sink.ts`, `artifacts.ts`, `history-route.ts` 1 each |
| web | 53 in 8 | **68 in 8** | `legacy-claude.ts` 52, `uk.ts` 4, fixtures 3, `HealthBanner.tsx` 3, four files with 1 or 2 |
| session-host | 38 in 4 | **39 in 4** | all of it is Claude's |
| contract | 21 in all three | **14 in 8** | `host/v1.ts` 6; `v1/*` 6 in 5 files; `provider/v1.ts` 1; `scripts/field-notes.ts` 1 |
| CLI | | **10 in 6** | `CLAUDE_PACKAGE` in 3 files, one SQL query, help and prompt texts |
| mcp-share | | **1** | `CLAUDE_PROJECT_DIR` |
| provider-remote-core | not there | **7 in 6** | new since FB-83 (two of them in `test-support.ts`) |

`KNOWN_NAMES` still holds 13 files, `KNOWN_IMPORTS` 2, `KNOWN_CLAUDE_IMPORTS` 26 modules (58 imports in 19 plugin files). The count is flat because FB-83 and FB-106 added features, not names. FB-83 did leave a list of every place that takes the default provider: `owner-boundary.test.ts`.

**The names are the small half.** 26 test files of the core (`packages/core/test/`, about 9 000 lines) also build their hub from Claude's classes, so the core cannot be tested without the plugin.

### Privileges the names hide

| Claude only | Where | What another plugin gets |
|---|---|---|
| `db`, `bus`, `roster`, `metrics`, `uploads`, `attentionRequests`, `sessionSettings` as live objects | `claude-seam.ts` | messages |
| Sessions stay live across a core restart; open requests and subagents are kept | `sleepProviderSessions`, `endForeignOpenAttention`, a second `SubagentWatchdog` | asleep, `gone`, `session_gone` until reported again |
| Its history is read first and waited for | `ProjectHistory.reader` | `history.list`, at most 1.5 s of waiting |
| Its own ledger of hub messages, its own composed text for files | `steer-control.ts`, `ledger: null` for Claude | the core's ledger (`PluginTurns`) |
| Model and effort composed with the hub's records | `settings:` in `main.ts` | the plugin's plain value |
| Its options are keys of the core's schema and a wrong one stops the core | `config.ts` | `welcome.options` |

## 2. Target picture

**Core:** no agent's name in code, one watchdog, one request store fed by one producer class, one ledger, one history path. It learns which plugin is special only from data: `packages/core/package.json` `agentHub.defaultProviders` (what a hub without a config connects) and the `agentHub` block of a first-party package.

**What crosses the protocol:** everything between the two, as JSON messages. `connect(channel)` has no second argument.

**What the plugin keeps for itself:** its session reducer, hooks and their ingress (port, token, held connections, `hook.url`), `claude agents --json`, the process probe, Swttch, the launcher, the session host and its protocol, transcripts, texts, its options with their schema and defaults, and its setup module. Its only storage is `provider_state('claude', ...)`. It has **no tables of its own**: `sessions`, `attention_requests`, `subagents` and `hub_messages` are the core's and serve every plugin.

**Where it runs: inline, as now.** Measured on this Mac, Node 26.13, in throwaway scripts (no product code):

| | Inline | Worker |
|---|---|---|
| Extra hop, there and back | a microtask | 0.05 ms p50, 0.4 ms p99 at 2 KB; 0.3 / 1.0 ms at 512 KB; 2.7 / 6.7 ms at 4 MB |
| Memory for the SDK, fastify, zod and ulid | about 6 MB (SDK alone; the core has the rest) | about 30 MB (a bare worker 7 MB) |
| Load time | part of boot | about 0.2 s |

Latency therefore decides nothing: an approval or a 4 MB transcript page would not feel it. The reason to stay inline is the boot order. The hook port is the second single-instance lock and must be held before the reconcile, the reconcile must end before the API binds, and workers start after the API. A worker would contain a crash or an endless loop in the plugin, for some 25 MB. After story C1 the switch is a package flag plus a "required worker" boot phase; it is **not planned here** (section 6).

To keep inline honest, the plugin's protocol tests also run it in a worker (C1). An object that leaks fails there, not only in the JSON round trip.

## 3. What protocol v2 lacks

All additive, all open to any plugin, each added in the story that first uses it, shown in `examples/provider-reference` and described in `docs/providers.md` in the same story.

| # | Addition | Why; what a plugin gets | Story |
|---|---|---|---|
| 1 | `agentHub.id` in the package metadata, readable before the module loads | the core must know the id before `hello` (reserved ids, item 2) | A1 |
| 2 | `resume: true` in the package metadata: "my sessions outlive the hub". The core keeps its live sessions, open requests and subagents over a restart, hands them back, and settles after the plugin's first reconcile what was not confirmed; if none comes in time they sleep as today | the largest privilege, made a capability | A1 sessions, B2 requests, B3 subagents |
| 3 | `prepare` may fail with `bad_options {key}` | the core still exits 1 with `config_invalid` and the key | A2 |
| 4 | Optional `hub` argument of `conversation.page` and `.outline`: `{messages: {hashes, ids}, answers: {toolUseId: "hub" \| "elsewhere"}, uploads: {id: {kind, bytes, expiresAt, gone}}}` | marks "sent from the hub", answered questions and expired files without the core's database. Hashes and ids only, no text | A4 |
| 5 | Events `health.changed {health}` (a part of v1 `Health`, merged without naming a field), `commands.changed`, `log {level, event, fields}` | today only Claude can log or show health. `log` values are numbers, booleans and codes of a fixed pattern, never paths or text, with a rate limit for plugins that are not first-party | A5 |
| 6 | `welcome.dataDir`, `welcome.uploadsDir`, `welcome.dev`; `load.sample.events` | a plugin gets its own private folder instead of guessing the hub's. Default `<home>/plugins/<id>`; the first-party flag `dataDir: "home"` keeps Claude's files where the installed hook shim and an older release look for them | A5 |
| 7 | Op `census {}` returns one JSON object for the plugin's own `diagnose` | doctor's drift checks without Swttch in the admin route | A5 |
| 8 | Capability `proposedIds`, with `sessionId` in `session.launch` | the hub proposes the id, so files are bound and the ledger is keyed **before** the launch. Without it the staged folder of all sessions would have to be readable (AD-20) | B1 |
| 9 | `session.upsert.applied {model, effort} \| null` | what the running process really uses wins over what the transcript says; the switch in `main.ts` goes | B1 |
| 10 | Optional `cause {source, at}` on an event message | freshness metrics of requests and subagents count from the hook, as today | B2 |
| 11 | `attention.open.keep` (opaque JSON, kept only while the request is open, the same AD-18 exception as the detail) and the note `attention.seed` | a request survives a restart and can be answered exactly as asked | B2 |
| 12 | `attention.resolved.reason` (`session_end`, `interrupt`, `reconcile`); `via` on open and update | today every end is `interrupt` and every channel `host` | B2 |
| 13 | `subagent.upsert`: `waitingForUser`, `final`, `quiet` (no sign of life), `ref` (opaque, handed back); `subagent.sign.note`; the note `subagents.seed` | see B3: without them the silence clock would differ | B3 |
| 14 | `session.upsert.parent {turnOpen, inSubagentCall}` (memory only) | the rule that decides whether the watchdog may ask | B3 |

**Not added, with the reason:**

- **Folders for `history.list`.** The plugin gets its own stored sessions as the seed and knows their folders.
- **Access to the core's tables, or tables of a plugin's own.** `provider_state` is enough: 1 MiB, and Claude holds hosts, a census and usage in it.
- **A way to run code before the hub's start for any plugin** (`prepare`, `required`). It can stop the core from starting, so it stays first-party.
- **Unprefixed session ids for others.** Two such plugins could clash. It stays with one first-party plugin, and removing it from Claude would rewrite every stored id.

## 4. Moving an installed hub over, and back

- **No migration.** 0031 is the last one; this work adds none, so `agent-hub rollback` never has to restore an older database because of FB-94. If another story of the same release brings a migration, that story's rule applies. A story here that turns out to need one stops and comes back to this plan.
- **Settings.** `config.json` is never rewritten. For each connected package the core lifts the top-level keys the package names in `legacyConfigKeys` into its options; a key also written in `providerOptions.<id>` wins, as today. This holds for `configVersion: 2` too, where a top-level `hookPort` still works. The previous release reads the same file.
- **History.** Claude's transcripts are never written. The hub's own names, removals and seen marks stay in `sessions`, whose `provider` and ids do not change.
- **Running sessions.** Hosts are found by their socket (their record on Windows). Record keys, folder, token, process title and host protocol do not change, and a host started by an old version keeps running from that version's folder.
- **Open requests.** An update already tells the user that requests open at that moment are cancelled, and the hub does not start one while an approval is open. A host replays its request after the restart. For a plain restart, `keep` goes into the existing `input_json` as a superset of today's `{input, suggestions}`, with the plugin's key in the same JSON and `host_request_id` left as today. A row of the previous release has no key: the core seeds it with the row's id. Both directions are tested with the reader of the other release.
- **Swttch's pin and capabilities** live in `meta`. A5 reads storage first, then `meta`, and writes both for as long as a rollback may need it.
- **Subagents.** `transcript_path` stays as the column of `ref`, so the previous release finds its trace files.

Every story proves it the same way: update a throwaway home from 0.4.0 with a live fake session, an open request and a changed setting, check them, roll back, check them again (`npm run release:rehearsal`, one more case in A2; needs Docker).

## 5. Stories

Sizes are changed lines with tests; moved lines are named apart. After each story: `npm test`, typecheck, lint, `contract:check`; the listed gate; `KNOWN_*` lists shortened; the hub releasable. One Opus review each, two for B2 only if the first finds something high.

### Part A: a readable core

**A1. The default provider is data (about 700, low to medium risk).**
- Files: `config-defaults.ts`, `config.ts` (list only), `runtime/runtime.ts`, `runtime/resolve.ts`, `domain/{owners,conversation,artifacts}.ts`, `api/{steer-control,history-route}.ts`, `providers/gateway-reads.ts`, `store/{sessions,attention}.ts`, `main.ts`, `claude-seam.ts`, `owner-boundary.test.ts`, `provider/v2.ts` (metadata), CLI `uninstall.ts`, `install/{manifest,providers}.ts`; the core's `package.json` dependency on the plugin moves to the CLI's package, which ships both (the release staging and the resolution of the bare name must be checked on a built bundle).
- An id without a prefix belongs to `runtime.unprefixedProvider()`, or to nobody when none is connected. The three SQL statements take the provider from their caller. What `main.ts` does for Claude moves into the seam file as `firstPartyBridge(...)`, so one file holds all that is left.
- Accept: `KNOWN_NAMES` falls from 13 to `claude-seam.ts`, `config.ts`, `api/census.ts`, `roster-sink.ts` (the last two go in A5). A hub whose `defaultProviders` is empty starts, serves and launches nothing. The wire of a Claude-only hub is byte for byte the same (snapshot, history, launch) against a recorded fixture.
- One intended change: with Claude taken out of `providers`, its sessions sleep instead of staying "live" forever.
- Gate: everything (`main.ts` selects the whole set).

**A2. The plugin owns its options (about 850, medium risk: a lost setting).**
- Files: `config.ts`, `config-defaults.ts`, `config.test.ts`, `claude-seam.ts`, new `provider-claude/src/options.ts` (schema, defaults, port offset, `defaultClaudeBin`), `wiring.ts`, `plugin.ts`, `launcher.ts`, `setup/`.
- 21 keys leave the core's schema. The core keeps watchdog, uploads, history, push and its own port. Unknown-key warnings skip the keys the connected packages name.
- Accept: a table test runs every key through all four forms (legacy top level, version 2 top level, `providerOptions`, both) on the old and the new parser and compares the effective values; a bad value exits 1 and logs the key where the user wrote it; the rehearsal case of section 4.
- Gate: everything, plus the rehearsal.

**A3. The session host and its protocol belong to the plugin (about 350, plus 400 moved, low risk).**
- `contract/src/host/v1.ts` and the `./host` export move to `packages/session-host/src/protocol`; the plugin imports it from there. The CLI's `install/hosts.ts` (finding and stopping hosts, the SQL on `provider = 'claude'`) becomes an optional part of the setup module, `runningAgents(ctx)` and `stopAgents(ctx)`. `hostTakesSettings` leaves `steer-control.ts` with the sender port in B1; until then that file imports the new path and stays in `KNOWN_IMPORTS`.
- The package keeps its name and folder: renaming it touches release, update and rehearsal scripts for nothing a reader needs. Its description says whose it is.
- Accept: `uninstall --stop-hosts` gives the same output in its existing tests; a host started by 0.4.0 is relinked.
- Gate: E02 and its files, `built-product.test.ts`, the CLI tests.

**A4. History and conversation through the protocol (about 1 000, medium risk, read only).**
- Files: `domain/{history,conversation,transcript}.ts`, `api/history-route.ts`, `main.ts`, `claude-seam.ts`, `provider/v2.ts` (item 4), `provider-claude/src/{conversation,read-ops,transcript/history}.ts`, reference plugin.
- `ProjectHistory` loses its `reader`: every provider goes through `history.list`. Two rules keep today's behaviour and name nobody: the **first** history provider in `providers` order is waited for in full and its failure is `history_unavailable`; the page and entry caps (10 pages, 2 000 entries) rise to 50 and 10 000, since they were never applied to Claude. The plugin finds a session known only from its history in its own list.
- Accept: a parity test runs the old and the new path over the same transcript fixtures (worktrees, ignored folders, sessions in subfolders, titles, a removed live session, 2 500 entries) and compares items and cursors. The time of the first page is measured before and after and reported.
- Leaves the seam: `transcriptReader`, `memoryTitle`, `historyHealth`, `setContinueLocate`, `history`.
- Gate: E01, E02, E04; `history`, `conversation`, `continue`, `subagents`, `uploads`, `question`, `providers`, `providers-mixed`; full vitest e2e as the end of part A.

**A5. Health, logs, census, storage, hook port (about 800, low to medium risk).**
- Files: `main.ts`, `claude-seam.ts`, `api/census.ts`, `domain/roster-sink.ts`, `runtime.ts`, `provider/v2.ts` (items 5 to 7), `provider-claude/src/{wiring,plugin,sink}.ts`, `setup/diagnose.ts`.
- The plugin writes `hook.url` itself once its port is bound. Log event names stay the same: doctor, the boot-order test and e2e read them.
- Accept: `status` and `doctor` print the same before and after; `KNOWN_NAMES` is `claude-seam.ts` alone.
- Gate: E01; `hooks`, `recovery`, `roster`, `metrics`, `swttch`, `swttch-holder`, `commands-listing`; the CLI tests.

### Part B: what carries the risk

**B1. Sending, launching, continuing, model and effort (about 1 500, high risk).**
- Files: `api/{steer-control,steer-commands,steer-ports,server}.ts`, `domain/{plugin-turns,session-settings,attachments}.ts`, `main.ts`, `provider/v2.ts` (items 8, 9), `provider-claude/src/{control-ops,sink,sessions}.ts`, `control/{launcher,message-sender}.ts`, reference plugin.
- The core's ledger serves Claude too; the plugin emits `turn.started` and `turn.ended`. The `<hub-attachments>` block is composed in the plugin, which maps the hash of its own text back to the hash of what the op carried. Rows written before hold the hash of the composed text, so the reader checks both. `senderControl` and the sender ports leave the core.
- Watch: a message counted twice or as "elsewhere"; the task notification (FB-54), which is no user prompt; files at launch (`Read` must not ask); effort after a continue; PhpStorm's own switch.
- Gate: E02, E03; everything in vitest e2e (the turn ledger rule selects it).

**B2. Permission requests and questions (about 1 600, the highest risk).**
- Files: `domain/attention/{requests,plugin-producer,gateway-delivery}.ts`, `store/attention.ts`, `providers/plugin-events.ts`, `main.ts`, `claude-seam.ts`, `provider/v2.ts` (items 2, 10 to 12), `provider-claude/src/attention/*`, `sink.ts`, reference plugin.
- `AttentionDomain` keeps every rule of E03 (matching, holds, answered elsewhere, the route) and emits `attention.*` instead of calling the store. `attach()` and the store's second path go. Order comes free: the session batch and the request travel in one queue, so `settled()` and `afterObservers()` are no longer needed for it.
- Found while reading, each with its own test:
  1. A plugin may hold 100 open requests, Claude's ingress 200 hooks. A dropped `open` would leave an agent waiting without a card. The cap becomes 200, and a refused open is answered to the plugin as a resolution, which releases the hook.
  2. One event may be 256 KiB, and the raw input of a large `Write` is more. The live request is unaffected (the input stays in the plugin's memory). `attention.open` gets its own limit of 4 MiB, so `keep` holds it too; above that the request says where to answer, after a restart only.
  3. The web shows `answerAt`: a plugin's `answerAtCode` that is one of the v1 values must keep filling it, or old clients show "host".
  4. An answer in flight while the agent answers by itself (the claim) and content replaced under the same key (`rev`).
- Accept: the E03 suites keep their assertions, only the harness changes; a table test of every way a request ends compares state, `resolvedBy`, channel and metrics with today's.
- Gate: E03, E01; `attention`, `held-hook`, `question`, `restart-attention`, `tty-hold`, `swttch`, `push`, `metrics`, `providers`, `providers-mixed`; then the full gate.

**B3. The subagent watchdog (about 1 300, high risk).**
- Files: `domain/watchdog/{watchdog,plugin-subagents}.ts`, `main.ts`, `claude-seam.ts`, `provider/v2.ts` (items 2, 13, 14), `provider-claude/src/watchdog/*`, reference plugin.
- One `SubagentWatchdog` for all; `routedWatchdog` loses its primary. Claude's half keeps its own small table of subagents (tools, trace size, link state) in place of the core's rows, and sends facts.
- Differences that would show if taken over blindly, hence item 13: a link confirmed from `meta.json` is no sign of life, while a changed upsert is one; a subagent waiting for the user in a terminal has no request in the hub, yet its clock must pause; `SubagentStop` is final, other ends may reopen.
- Accept: a recorded run of hook, trace and CPU signals goes through the old and the new pair with a fake clock and gives the same states, asks, flags and log rows; restart and wake too.
- Gate: E04; `watchdog`, `subagents`, `metrics`, `restart-attention`, `providers`, `providers-mixed`; then the full gate.

### Part C: the end

**C1. The seam goes, the core tests itself (about 1 200, plus up to 9 000 moved, medium risk, tests only for the most part).**
- `claude-seam.ts` and `inlineServices` are deleted; the last pure helpers the plugin takes from the core move to `@agent-hub/platform` or the contract (path rules, clocked metrics origin) or into the plugin. The 26 core test files that build a Claude hub move to `packages/provider-claude/test/hub/` with their assertions untouched; the core's own API tests run on the reference plugin's fake agent.
- `boundary.test.ts` turns from ratchets into plain rules: no names, no imports either way. The plugin's protocol tests also run in a worker.
- Docs: `docs/providers.md` gets "Read a full plugin", a tour of `packages/provider-claude` by capability, and drops what it says about Claude's special path.
- Gate: the full gate and the full vitest e2e; accept only with the same number of tests or a list of the merged ones.

**C2. Web and CLI texts (about 700, low risk, any time after `fb-106-client` is merged).**
- `legacy-claude.ts` and `LEGACY_PROVIDER` (used in some 15 web modules) go: the core has sent `Snapshot.providers` since FB-49, and the web is served by its own core. A snapshot without `providers` shows no agent instead of a made-up Claude. The four texts in `uk.ts` and two in the CLI name the connected agents instead of "Claude Code". The CLI's hook port checks move to the setup module. `provider-remote-core` takes the first provider of the list where it now looks for `"claude"`.
- Gate: web tests, `providers`, `machines`; a look at the update dialog, the health toasts and the launch page.

### Order, size, risk

| Order | Story | Lines | Risk | Depends on | When |
|---|---|---|---|---|---|
| 1 | A1 default provider as data | 700 | low to medium | `fb-83-u1` merged | tonight |
| 2 | A2 options | 850 | medium | A1 | tonight |
| 3 | A3 session host | 350 + 400 moved | low | A1 | tonight |
| 4 | A4 history and conversation | 1 000 | medium | A1 | tonight, last |
| 5 | A5 health, logs, census | 800 | low to medium | A2, A4 | after a day on A1 to A4 |
| 6 | B1 sending and launching | 1 500 | high | A4, A5, `fb-83` U3 | then 2 days of use |
| 7 | B2 requests and questions | 1 600 | highest | B1 | then 3 days of use |
| 8 | B3 watchdog | 1 300 | high | B2 | then 2 days of use |
| 9 | C1 seam and tests | 1 200 + 9 000 moved | medium | B1 to B3 | |
| any | C2 web and CLI texts | 700 | low | `fb-106-client`, A3 | |

About 10 000 changed lines and 9 500 moved; the sizes are estimates from reading, not measurements. The plugin's list of 26 imported core modules shrinks with every story from A4 on and is empty after C1; each story states the number the ratchet test gives.

**Tonight: A1, A2, A3, A4, one after another**, each merged with its own gate, then one release. They change no write path: no request, no message and no watchdog decision goes another way, and a rollback keeps the database. At this repository's measured pace (stories of 2 400 to 3 100 lines in 45 to 67 minutes, plus 30 to 45 minutes of e2e and merge each) that is about 4 to 5 hours of agent time, most of it gates. If the night gets short, stop after A2 or A3: every stop is releasable.

**Not tonight:** B1, B2 and B3 each in a release of its own. Tests cover the known races; what they do not cover is the user's day: PhpStorm with Swttch, a terminal prompt answered there, sleep and wake with requests open, a phone answering late. With a release each, a fault points at one story, and `agent-hub rollback` takes back that one alone. What to look at in those days: after B1 "Ви" and "з хаба" in the chat, files, model and effort; after B2 cards that stay, vanish or come twice; after B3 subagents called silent too early or not at all.

## 6. What an outsider needs, and what is not worth doing now

**The smallest set that gives a clean picture is A1 to A4 (tonight), and A5 for the last names.** Then: no agent's name in the core except one file that says what is still special and why; Claude's settings, session host and history in its plugin; a hub that starts without Claude. The tutorial (`docs/plugins/`) and the reference plugin teach the protocol already. Until C1 the documentation must say it plainly: Claude's requests and watchdog still use an in-process bridge, so copy the reference plugin and not that part.

Not now:

- **A repository of its own.** It needs `@agent-hub/contract` and `platform` published and versioned for others, a second release chain with the pinned SDK, and every protocol change in two pull requests while the protocol still moves. After C1 it is a move of files. Reason to do it then: someone else maintains the plugin.
- **A worker for Claude.** Section 2: about 25 MB and a new boot phase for containment that no crash has asked for yet.
- **Cleaning the v1 API.** `Health.swttch`, `AnswerAt` `phpstorm`, `permissionMode`, "absent provider means `claude`" are the frozen wire of paired phones and other hubs. They get a "kept for v1 clients" note in the reference, and go with an API v2.
- **The column default `'claude'`, old migrations and unprefixed ids.** Data, invisible in the code's logic, and any change rewrites the user's history.
- **`mcp-share` and `hook-shim` inside the plugin's folder.** The paths are written into the user's Claude settings; a move asks for a settings consent and gives a reader nothing.
- **Renaming `packages/session-host`** (A3), and a general "health" screen for plugins: notices do that already.

## 7. Work in progress that would collide

| Branch | Files in common | How |
|---|---|---|
| `fb-83-u1` and U2, U3, U5 | `main.ts`, `provider/v2.ts`, `api/steer-control.ts`, `api/upload-routes.ts`, `domain/artifacts.ts`, `providers/gateway.ts`, `owner-boundary.test.ts`, `e2e/src/select-map.ts`, reference plugin | A1 starts after U1 is merged. U2 may run beside A2 to A4 (small overlaps in `main.ts`). **U3 and B1 rewrite the same functions of `steer-control.ts`: U3 first, never both at once.** |
| `fb-105-sdk` | `config.ts` (2 lines), `main.ts` (1), `provider-claude/src/setup/{checks,diagnose}.ts`, CLI `commands/{setup,uninstall,update}.ts`, `uk.ts`, `scripts/release/lib/stage.mjs`, `rehearsal.mjs` | merge it before A2 and A3 (rehearsal, `uninstall.ts`) |
| `fb-106-client` | `web/src/providers/capabilities.ts`, `HealthBanner.tsx`, `SessionRow.tsx`, `state/*`, `select-map.ts`, `package-lock.json` | C2 only; the package's own legacy provider goes with it |
| Security audit fixes (no commits yet) | not known; likely `hook-ingress/`, `api/`, `control/launcher.ts` | fixes go first and small; none of tonight's stories edits `hook-ingress/` |

One FB-94 story at a time: all of them edit `main.ts` and `claude-seam.ts`.

## 8. Risks

| Risk | Guard |
|---|---|
| A setting is silently ignored after A2 | the four-form table test, the rehearsal, `doctor` prints the effective port and binary |
| Requests: a card without an agent, or an agent without a card | the table of all endings, the 200 cap with an answer to the plugin, days of use after B2 |
| History slower or shorter | parity test, measured first page, caps raised |
| The wire changes for old clients | recorded snapshots compared in A1, A4, B2 |
| Moving 26 test files hides a lost test | the count and the list in C1 |
| The protocol grows for Claude alone | every addition is used by the reference plugin in the same story; one that it cannot use sensibly is not added |

## 9. Question for the user

**May the repository open after part A, with parts B and C still ahead?** Recommended: yes. After part A a reader finds a core that names no agent outside one documented file, and the rest is inner work that brings the risk to daily use, so it should not be hurried for the opening. The other way, waiting for C1, means at least seven days of ordinary use between the releases.

Everything else here is technical and decided.
