# FB-49 P4b — Claude sessions through `session.upsert`, `hosts` and census into plugin storage

Status: design, 2026-12-16. Follows `arch-epic-provider-plugins.md` (AD-99…AD-118) and the P4 plan's residual risks (`plan-fb-49-p4-claude-package.md`). Binds the P4b stories below; amends nothing in AD-99…AD-118 except the additive contract items in §2.

## 0. Why it is not a move

After P4 the Claude plugin still writes the shared roster directly: `ClaudeSessions` takes `roster.provider("claude", view)` (`OwnSessions`), mutates core `SessionRecord`s in place, lets the core's `finish` diff them, and the package's `sink.ts` commits through `commitChanges` with the Claude signal as metrics origin. Four facts make a straight swap to today's `session.upsert` wrong:

1. **The v2 upsert is too thin.** `ProviderUpsert` lacks fields Claude writes and the wire shows: `alert/alertAt`, `kind/backgroundId/backgroundState`, `prompted`, ghost removal (`removedAt`), explicit `stateSince/activitySince/lastActivityAt/lastTurnEndAt` (Claude bumps `lastActivityAt` on every hook without a state change; `refreshActivity` moves `activitySince` without touching `lastActivityAt`; the core's `upsert` does both differently).
2. **Claude overrides stored fields on the wire without storing them:** the second writer's state (FB-8), `waiting_background` activity (FB-54), and the title (`hubTitle ?? customTitle ?? launch title ?? hook title`, FB-5/FB-57; the memory sources must never be stored).
3. **One signal touches many sessions** (a poll, a registry scan) and is one transaction and one metrics origin today; the runtime commits one transaction per upsert with origin `provider`.
4. **The plugin needs its stored sessions to reduce** (revive a resumed 3-month-old session, H15 tombstones, holder `host` restore at load). The v2 protocol gives a plugin no stored sessions; 2 902 Claude rows exist on this Mac.

Also: `session.ended` drops the runtime's memory for the session, but Claude keeps `toolErrorAt` on an asleep session's wire, so Claude's X1/X2 "gone" must travel as an upsert, not as `session.ended`.

## 1. What `ClaudeSessions` does, and where each part goes

Legend: **P** stays in the plugin (emits facts) · **C** generic core, already there · **N** generic core, new in P4b-1 · **S** stays on the temporary seam (P6 or later).

| # | Responsibility today | Goes |
|---|---|---|
| 1 | Poll rows P1–P9: `mapStatus`, admit/revive/refresh, P5′ open question → `question`, FB-27 idle prompt, P6/P7 hook-grace precedence (poll moves state only if it started after `lastStateHookMono + hookGraceMs`) | P |
| 2 | X1 (2 missed polls) / X2 (2 dead probes while polls fail) → gone; `endDeadPlugin` (FB-7) | P (sent as upsert `state: asleep/ended, live: false`, memory kept) |
| 3 | Hooks H1–H15: `openTools`, `closedToolIds`, `lastStoppedPromptId`, tombstone (10 s), `hookIdle`, `waitOwner`, foreign-hook filter | P |
| 4 | Activity table (kind/tool/since from open tools) | P computes, sends `activity` + explicit `activitySince` (N); AD-110 default when absent: C |
| 5 | Swttch registry: holder/origin/routes, `registryListed`, plugin route, `health.swttch` | P; `holder`/`origin`: C |
| 6 | Session hosts HL1–HL6, `hostViews`, `expectHost`/`forgetExpected`, P1′, `heldHostCount`, `cliPid`, `livePids` | P |
| 7 | `warning` (`continued_in_hub`, `second_writer`) | P computes; memory `warning`: C |
| 8 | `steer` (router `steerOf`) | P computes; memory `steer`: C |
| 9 | Second-writer overlay (state, waitingFor, stateSince, activity shown, not stored) | P computes; memory `display` overlay: N |
| 10 | Background tasks FB-54/FB-80 (list, grace sweep) and `waiting_background` activity | P; `backgroundTasks`: C; the idle activity via `display`: N; empty list omitted from the wire: N |
| 11 | Titles FB-5: hook/custom sources in memory, `memoryTitle` for history | P sends `display.title = custom ?? launchTitle ?? hook`; the core composes `hubTitle ?? display.title ?? title`: N |
| 12 | Model/effort reads FB-72 (`modelRead`, `effortRead`) composed by `settingsWire` with switch records and display names | P sends the reads as `model`/`effort`; composition with `SessionSettings` and the P5 models cache moves into the runtime's view for every provider (AD-112): N |
| 13 | `toolErrorAt` (E05 s5) | P; memory field: C |
| 14 | Alerts A1–A3 (`turn_error`, `hubInterrupt` guard) | P; `alert`/`alertAt`: N |
| 15 | FB-34 `prompted`, prompt-less ghost drop (`removedAt` + `removed aged_out`) | P decides; `prompted`, `removed: true\|false`: N; the `removed` change in `finish`: C |
| 16 | R1 un-remove on resting → working | C (`moveState`); poll revive of an idle session sends `removed: false`: N |
| 17 | `kind`, `backgroundId`, `backgroundState`, `pid`, `startedAt` from rows | P; `pid`/`startedAt`: C; the other three: N |
| 18 | Membership drop outside roots in the same tick (AD-4) | P (early, no trace) and C (first upsert re-checked) |
| 19 | Boot `load`: holder `host` kept only with an open `hosts` row, held view restored, warning reset | P, from a seed (N, §2.4); its corrections go out as the first batch before `reconcile` returns |
| 20 | Health (`agentsPoll`, `history`, `lastPollAt`, `lastHookAt`, `remote`) and the `lastHookAt` heartbeat | S (`ClaudeWiring.health()`, bus publish as today; notice `poll_failing` already v2) |
| 21 | Hook field census, unknown-status census | P; persisted in plugin storage (P4b-3) |
| 22 | `pollSoon` | P (internal) |
| 23 | Post-commit observers: prompt ledger (AD-46), FB-74 turn end, watchdog `observe`, attention `afterApply` | P, run after the batch is committed (§2.3); S until P6 moves them to events |
| 24 | Window, sweep, user removal, `hubTitle`, seen marks, settings change, retention | C (unchanged) |
| 25 | Metrics wait episodes and freshness origin (`hook:<event>`, `poll`, `registry`, `reconcile`) | C, origin taken from the batch: N |
| 26 | One transaction and one event burst per signal | N (`session.batch`, §2.3) |
| 27 | `sessions.last_hook_at` column | dropped from the Claude path: written, never read (checked); column left, cleanup later |

## 2. Target shape

**Decision: the plugin keeps its reducer and emits full-picture diffs.** `ClaudeSessions` keeps every rule and test above; its records move from the shared roster into a plugin-private `ClaudeStore` (a `Map<string, ClaudeEntry>` whose `record` is a plugin-side copy of the persisted fields). Its `touch`/`finish` become plugin-side: before a signal it snapshots each touched entry's persisted fields and its memory projection; after, it emits one batch item per entry with exactly the changed fields (every field on a session's first item). The core stores what it is told.

Rejected: (a) translating Claude to today's thin upsert and letting the core derive times and activity — differs in at least five places (§0.1–0.2), so it breaks "behaviour identical" and ~2 000 lines of tests; (b) keeping `OwnSessions` as a permanent first-party privilege — contradicts the user's "same API v2 for Claude" decision and blocks AD-115 check 4 and a later worker move. (b) stays the fallback if the parity step (P4b-2a) shows a gap that additive fields cannot close.

### 2.1 Contract additions (provider API v2, additive; API v1 `Session` unchanged)

- `session.upsert` gains optional: `at` (fact time; default receive time), `stateSince`, `activitySince`, `lastActivityAt`, `lastTurnEndAt`, `alert` (SessionAlert, nullable), `alertAt`, `kind`, `backgroundId`, `backgroundState`, `prompted`, `removed` (`true`: hide a not-live session as a ghost, `false`: un-remove, R1), and memory-only `display {title?, state?, waitingFor?, stateSince?, activity?{kind, tool, since}} | null` ("shown, never stored"). Rule: an explicit time wins over the core's derived one; absent keeps today's P2 derivation, so the reference plugin and v1 adapter are unaffected.
- New event `session.batch {origin?: {source ≤64, at, settle?: boolean}, items: Array<{upsert: SessionUpsert} | {ended: SessionEnded}>}`, ≤ 500 items, within `eventBytes`; counts as one event against `eventsPer10s` (hook bursts no longer approach the flood cap). `settle: true` means "attribute to `reconcile` while the core reconciles" (poll and registry today).
- New note `sessions.seed {sessions: StoredOwnSession[], done: boolean}`, core → plugin, chunked ≤ 500 rows, sent after `welcome` and before `prepare`: the plugin's own stored sessions, persisted metadata only (AD-18; no `hubTitle`, no seen marks). Plugins that ignore it are unaffected.

### 2.2 Feeding `ProviderView`

The runtime's memory per session (today `steer`, `model`, `effort`, `effortSource`, `backgroundTasks`, `toolErrorAt`, `context`, `warning`) gains `display`. `viewOf(entry).wire(record)` then returns, in Claude's current key order: `title` (only when `display.title` is defined: `record.hubTitle ?? display.title ?? record.title`), `toolErrorAt`, the `SessionSettings.wire(id, model, effort, displayName)` fields, `backgroundTasks` (omitted when empty or not live), the `display` state/waitingFor/stateSince/activity, `steer`. The Claude plugin sends every memory field on a session's first item (`toolErrorAt: null` included), so the key set matches. `context` stays absent for Claude until P11, which then uses the same path. `main.ts`'s `registerView` exception for Claude is deleted; `setSettingsWire` leaves `wiring.ts`.

### 2.3 Ordering and one commit per signal

- `Roster.applyBatch(provider, items, at)` runs every item through the existing `upsert`/`ended` logic with one shared `TouchedSessions` and one `finish`, so a poll that touches 12 sessions is one transaction and one event burst, as today. `main.ts` commits it with `commitChanges(sink, {kind: origin.source…, at}, changes)` so freshness metrics keep `hook:<event>`/`poll`/`registry`/`reconcile`.
- The plugin's sink emits one `session.batch` per signal (none when nothing changed), then runs its post-commit observers (row 23) in a microtask queued after the emit. The inline channel delivers FIFO by `queueMicrotask` and the core's handling of a batch is synchronous to the commit, so observers run after `session.updated` is published, preserving E03's "a request never shows open on a session the reducer has made asleep". A `runtime-inline.test.ts` case pins this; a worker Claude would instead send attention/watchdog as events (P6+).
- Health changes keep going out through the seam right after the batch (row 20).

### 2.4 Proof of identity

`wireSession` output must be byte-identical. Two layers: (1) **P4b-2a shadow mode**: before switching, `ClaudeSessions` also builds the batch from each signal; a test harness applies it to a second, plain core `Roster` and asserts `JSON.stringify(wire)` and stored records (minus `updatedAt`, `lastHookAt`) equal the real one, across every existing `roster-*.test.ts`, `background.test.ts` and `reconcile.test.ts` scenario (one shared helper, no assertion rewritten). (2) **P4b-2b switch**: the same suites run through the harness `apply(signal) → batch → applyBatch → Change[]`, keeping their assertions on core changes and wire.

## 3. `hosts` and the hook census

**Census: move to plugin storage.** The blob lives in `meta.hook_field_census`, read only by the plugin's admin census. Key `hookFieldCensus` in `provider_state` (well under 16 KiB: ≤ 32 fields × events).

**`hosts`: move to `provider_state`, after P6; do not add a provider column.** Weighing:

- Everything in a row is plugin knowledge (host PID, CLI PID, socket path, launch origin) written by the plugin's launcher and read for relinking by its host watcher; a core table the plugin writes violates AD-104/105 and AD-115 check 4, and a worker plugin could not write it at all. A `provider` column would generalise a table no other provider has.
- The core readers are incidental and replaceable: **retention** (ended rows; nothing reads ended rows — `getHost` has no caller, this Mac holds 28 rows, 0 open) → the plugin keeps only open hosts and deletes the key on end; **prompt-less ghost removal** (`NOT EXISTS hosts`, only the legacy `prompted IS NULL` branch needs it) → the migration backfills `prompted = 1` for sessions with a `hosts` row and the clause goes; **upload liveness** (`openHosts` ∨ live) → `record.live || record.holder === "host"` (the only uncovered case is a launch in flight, seconds long against a 12 h TTL sweep).
- The FK cascade is replaced by the seed: at seed time the plugin deletes `host/<id>` keys whose session is not in its seed.
- Write-behind (25 ms): the launcher puts the key before spawning the host, which takes far longer than 25 ms; the residual window is a core crash between put and flush, after which the host idles out by itself. Accepted.

Migration `00NN-fb49-p4b-plugin-storage.sql` (forward-only): copy open `hosts` rows to `provider_state('claude', 'host/<session_id>', {hostPid, claudePid, socketPath, origin, startedAt})`; backfill `prompted`; copy `meta.hook_field_census` to `provider_state('claude', 'hookFieldCensus')`. It drops neither `hosts` nor the meta key. **Rollback** (older build): it reads a frozen `hosts` table and the old census; rows that ended in between are ended by its reconcile `hosts` step (socket gone), and the census only lacks recent fields, which regrow. A cleanup migration after the epic gate drops `hosts` and the meta key.

Why after P6: the launcher (the writer) becomes the `session.launch`/`session.continue` op in P6; moving its storage first makes P6 rebase across the same lines.

## 4. Story split

| Story | Scope | ≈ lines | Route | Risk | Depends on | e2e that must pass |
|---|---|---|---|---|---|---|
| P4b-1 | Contract §2.1 (fields, `session.batch`, `sessions.seed`); `Roster.applyBatch`; runtime batch handling, origin to metrics, seed sender, `display` and settings composition in `viewOf`, empty-list rule; reference plugin + fake agent emit one batch; contract and runtime unit tests | ~600 | build-auto | Medium (additive; reference plugin and v1 adapter must not change) | P5 merged; merge after P6 | `contract:check` additive; vitest e2e `providers`, `roster`; `e2e:changed` |
| P4b-2a | Shadow mode: `ClaudeSessions` builds batch items from its touched set; parity harness over every Claude roster suite (§2.4); no production behaviour change | ~450 | build-auto | Low–medium (tests only; finds contract gaps before the switch) | P4b-1 | unit only; `e2e:changed` |
| P4b-2b | Switch: private `ClaudeStore`, seed instead of `loadSessions`, sink emits `session.batch` and runs observers after delivery, `registerView` exception and `setSettingsWire` removed, X1/X2 as upsert, suites moved onto the harness | ~750 | build-auto + one Opus review | **High** (hook→state latency, ordering with attention, boot load) | P4b-2a, P6 merged | full `npm run e2e` (E01–E06) + full vitest e2e, esp. `roster`, `recovery`, `hooks`, `history`, `metrics`, `swttch`, `swttch-holder`, `continue-in-hub`, `outlive`, `attention`, `restart-attention`, `subagents` |
| P4b-3 | `hosts` and census to `provider_state` (§3): migration, launcher/host-watcher/load through storage, core readers replaced (retention clause, ghost clause, upload liveness) | ~450 | build-auto | Medium (boot relink of open hosts; FK gone) | P4b-2b (seed), P6 | E02 group (`launch`, `continue`, `continue-in-hub`, `outlive`, `tty-hold`, `uploads`), `recovery`, `hooks`; doctor unit tests (census) |

Sequence: P5 (building) → P6 → P4b-1 (may be built while P6 runs, merged after it) → P4b-2a → P4b-2b → P4b-3, with P8 alongside P4b-2a/2b (separate files: host frames, usage) and **P11 after P4b-2b**, so Claude's `context` goes straight through the batch instead of a new seam hook. P6's boundary test (AD-115) should mark check 4 as pending P4b for the `roster`/`roster-sink`/`store/hosts` imports; P4b-2b and P4b-3 remove them. Epic gate after P4b-3. Total ≈ 2 250 changed lines.

Noted for P6, not P4b: `removePromptlessGhosts` in the core filters `provider = 'claude'` (an AD-115 check 2 hit); with `prompted` now sent by every plugin through §2.1, the rule can become provider-neutral.

## 5. Open questions for the user

None. Everything above is technical, and the user's behaviour and data do not change: the one data-shape change (`hosts` into plugin storage) keeps the old table until after the epic gate so a rollback still works.
