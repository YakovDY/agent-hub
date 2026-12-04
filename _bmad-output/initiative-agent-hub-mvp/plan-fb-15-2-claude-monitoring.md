---
title: 'Agent providers 2/3: Claude monitoring moves to providers/claude'
type: refactor
ticket: 'FB-15'
created: '2026-12-04'
status: built
baseline_revision: '75e13361b5ab5eb0b966d81c101871aa099f6d3b'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-15-1-provider-interface.md'
  - '{project-root}/packages/core/src/domain/roster.ts'
  - '{project-root}/packages/core/src/domain/roster-sink.ts'
  - '{project-root}/packages/core/src/domain/signals.ts'
  - '{project-root}/packages/core/src/main.ts'
  - '{project-root}/packages/core/test/support/api.ts'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** `domain/roster.ts` (about 1950 lines) is two things in one class: the session store every provider needs, and the rules that merge Claude's hooks, polls, registry entries and host frames.

**Approach:** Split the class. The store stays in the domain as `Roster`. The rules become `ClaudeSessions` in `providers/claude`, which sees only its own sessions through a small handle. Claude's monitoring adapters move next to it as plain file moves.

## Boundaries & Constraints

**Always:**
- No behaviour change: same events in the same order, same rows, same logs, same wire objects. Method bodies move unchanged except for the replacements listed below.
- The existing roster tests decide. Their bodies and expectations stay as they are; only imports, file locations and `new Roster(` change.
- Every state change stays synchronous and goes through one commit function (AD-25).

**Never:**
- Rewriting merge rules, renaming signals, or moving the host link, transcript, actuators, attention or watchdog (plan 3). Until plan 3 those files import from `providers/claude`.
- Forcing Claude through `ctx.report`. Its rules need the previous record, grace times and miss counts, so a built-in provider works on its own records through `OwnSessions`; `ctx.report` is the plugin's narrow form of the same store.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Any recorded Claude signal sequence | existing tests | identical changes | — |
| Claude rules ask for a plugin's session | `demo:s1` | not found | — |
| Claude adds an id that exists | — | never happens (ids with `:` are ignored first) | `add` throws |

</intent-contract>

## Code Map

Where each part of `domain/roster.ts` goes:

| Stays in `domain/roster.ts` (`Roster`) | Goes to `providers/claude/sessions.ts` (`ClaudeSessions`) |
|---|---|
| Fields `entries`, `lastSweepWall`, the three counters, `membership` | Fields for polls, hooks, history health, unknown statuses, Swttch registry, `hostViews`, `writerStates` |
| `isInRoster`, `inRoster`, `rosterSessions`, `wire` (shell), `wireSession`, `wireIfInRoster`, `size`, `liveCount`, `set*Counter`, `entry` | `expectInterrupt`, `pluginRoute(Of)`, `registryListed`, `heldHostCount`, `hostView`, `expectHost`, `forgetExpected`, `cliPid`, `anyBusy`, `livePids`, `health`, `lastHookWall`, `unknownStatusCensus` |
| `forgetProject`, `remove`, `removeAsleep`, `restoreRemovedAt` | `load` of Claude rows (holder and open hosts) |
| `applySweep` as `sweep(at)` | `apply` and `applyPoll`, `applyPollFailed`, `applyProbe`, `applyRegistry`, `applyHistoryHealth`, `applyHost`, `applyHook` with every helper below them |
| `applyProvider`, `applyProviderOff` (plan 1) as `report(provider, report, at)` and `providerOff(provider, at)`, `WATCH_ONLY` | Second-writer rules: `writerOverlay`, `writerHook`, `writerRow`, `pollSecondWriters`, `foreignHook`, `warningOf` |
| `moveState`, `touch`, `finish`; types `RemoveResult`, `RemoveAsleepEntry`, `Touched`; state sets, `DEFAULT_HISTORY_MS` | `setState`, `refreshActivity`, `setAlert`, `gone`, `createFrom*`, `discover`, `revive`, `refresh`; `OpenTool`, `RecentIds`, `mapStatus`, `snakeCase`, `endReasonOf`, poll and tombstone constants |
| `RosterEntry { record }` | `ClaudeEntry extends RosterEntry` with the memory fields of today's `RosterEntry` |

Adapters that move: `adapters/{agents-poller,hook-ingress,swttch}/`, `adapters/process-probe(.test).ts`, `adapters/supported-versions.json` (path built in `packages/cli/src/install/context.ts`). Still in `adapters/` afterwards: `host-link`, `transcript`.

## Tasks & Acceptance

**Execution:**

- [x] `git mv` the adapters above to `packages/core/src/providers/claude/`. In the moved subfolders every path that starts with `../../` gains one `../`, fixtures and test support included; `process-probe` goes from `../` to `../../`. Update `context.ts` and its comment.
- [x] Split `domain/signals.ts`: `Stamp`, `Clock`, `systemClock`, `stampOf`, `Timers`, `systemTimers` go to `domain/clock.ts`; the rest is `git mv`'d to `providers/claude/signals.ts`. `SweepSignal` and the two provider signals are deleted.
- [x] `git mv domain/roster.ts providers/claude/sessions.ts` (most lines go there), then write the new `domain/roster.ts` from the left column, with this seam:

```ts
/** What a built-in provider adds to the wire form of its sessions. */
export interface ProviderView {
  /** `steer`, and overrides of stored fields (Claude: the second writer's state, FB-8). */
  wire(record: SessionRecord): Pick<Session, "steer"> & Partial<Session>;
  /** `Session.warning`, recomputed in `finish` for every touched session. */
  warning(record: SessionRecord): string | null;
}
export type TouchedSessions = Map<string, Touched>;
/** One provider's sessions: it cannot see or change another provider's. */
export interface OwnSessions<E extends RosterEntry> {
  get(sessionId: string): E | undefined;
  all(): Iterable<E>;
  add(entry: E): void;
  touch(entry: E, touched: TouchedSessions, now: number): void;
  finish(touched: TouchedSessions, now: number): Change[];
}
class Roster {
  readonly roots; readonly membership;               // also used by ClaudeSessions
  provider<E extends RosterEntry>(id: string, view: ProviderView): OwnSessions<E>;
  load(entries: readonly RosterEntry[], now: number): void; // adds them, sets `lastSweepWall`
  steer(record: SessionRecord): SteerCapabilities;
}
```

  A provider without a view has `WATCH_ONLY` and no warning. `Change` keeps `session`, `health` and `removed`; `ClaudeChange = Change | pollSoon | hookSeen` lives in `sessions.ts`.
- [x] `providers/claude/sessions.ts` -- `class ClaudeSessions`, options `{roster, isAlive, hookGraceMs, endTombstoneMs?, hasOpenQuestion?, log?}`. The constructor calls `roster.provider(CLAUDE_PROVIDER, view)`, whose `wire` gives the `writerOverlay` fields and `steerOf(…)` as today's `wire` does. Replace only:

| Was | Is |
|---|---|
| `this.entries.get(id)` / `.has(id)` / `.set(id, entry)` | `this.own.get(id)` / `get(id) !== undefined` / `this.own.add(entry)` |
| `this.claudeEntries()`, `this.entries.values()` | `this.own.all()` |
| `this.touch(…)`, `this.finish(…)` | `this.own.touch(…)`, `this.own.finish(…)` |
| `this.membership`, `this.options.roots()` | `this.options.roster.membership`, `this.options.roster.roots()` |

  `load(records, now, openHosts)` keeps its signature: it adapts the holder, sets host views and warnings, and hands the entries to `roster.load`. `entry(id)` returns `this.own.get(id)`. The guard against ids with `:` stays.
- [x] `domain/roster-sink.ts` becomes the generic commit; `providers/claude/sink.ts` keeps `applyAndCommit`, with `RosterSink.roster` now a `ClaudeSessions`:

```ts
export function commitChanges(
  sink: { db: Db; bus: EventBus; log: Logger; metrics?: Metrics },
  signal: MeasuredSignal, changes: readonly Change[], after: () => void = () => {},
): void; // write rows → metrics.observe → withOrigin(publish changes, then `after`)
```

  Claude passes as `after`, in this order: the prompt ledger entry, hook census, the `lastHookAt` heartbeat (including "a published health change counts as published"), `onPollSoon`, the watchdog, `afterApply`. Nothing between the metrics write and the publish reads the ledger, so moving its entry into `after` changes nothing visible.
- [x] `domain/metrics/index.ts` -- `Signal` is replaced by a local structural `MeasuredSignal {kind: string; event?: string; at?, startedAt?, eventAt?: Stamp; previousStartedAt?: Stamp | null}`, which Claude's signals fit. `originOf` and `observe` keep their rules, and their tests stay as they are.
- [x] Callers:
  - `launcher.ts` and `message-sender.ts` keep the option name `roster`, typed `ClaudeSessions`.
  - `AttentionDomain`'s `roster` option takes `entry` from Claude's sessions (it reads `lastStateHookMono`) and `wireIfInRoster` from the store.
  - `WatchdogDomain` calls `roster.steer(record)` instead of `steerOf(…)`.
  - `SteerContext` gains `expectInterrupt(sessionId)`, used by `steer-commands.ts`.
  - `main.ts` creates `Roster`, then `ClaudeSessions`; loads Claude rows through `claude.load` and the others through `roster.load`; the sweep timer and plugin reports call `commitChanges`.
  - Let `npm run typecheck` find the rest. Test files are not type-checked, so also run the grep under Verification.
- [x] `packages/core/test/support/claude-roster.ts` (new) keeps the test bodies unchanged. Every `new Roster(` in existing tests and in `test/support/api.ts` becomes `claudeRoster(`; tests of plugin reports use `roster.report(…)`:

```ts
/** The store and Claude's rules as one object, the shape the roster tests were written for. */
export function claudeRoster(options) {
  const roster = new Roster(options);
  const claude = new ClaudeSessions({ ...options, roster });
  const apply = (signal) => (signal.kind === "sweep" ? roster.sweep(signal.at) : claude.apply(signal));
  return new Proxy(roster, {
    get(_target, key) {
      if (key === "apply") return apply;
      const owner = key in claude ? claude : roster;
      const value = owner[key];
      return typeof value === "function" ? value.bind(owner) : value;
    },
  });
}
```

- [x] `git mv` the tests of Claude's rules (`roster.test.ts`, `roster-end`, `-hooks`, `-host`, `-registry`, `-remove`, `-sink`, `-warning`) to `providers/claude/`. `roster-provider.test.ts` stays in the domain.
- [x] `docs/decisions.md` -- extend the FB-15 entry with the split.

**Acceptance Criteria:**
- Given the moved roster tests, when `git diff -M` is read, then only imports, the factory call and fixture paths differ, and all pass.
- Given `domain/roster.ts` after the split, then it names no hook, poll, registry, host view or Claude status.
- Given a plugin session and Claude's rules, when Claude's `OwnSessions` is asked for it by id or by iteration, then it is absent (new test in `roster-provider.test.ts`).
- Given the full gated e2e suite with the real `claude`, then it passes unchanged.

## Implementation Notes

## Plan Change Log

## Review Triage Log

### 2026-12-04 — Review pass
- verdicts: 3 findings — high 0, medium 1, low 2, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` a command to a plugin's session answers 404 instead of `watch_only` — `MessageSender` looks the session up in the shared store; API test added
  - `[low]` `[reject]` after a restart, sessions of several providers sweep in another order — no plugin exists yet, snapshots are sorted, and only the order within one mixed batch changes
  - `[low]` `[patch]` two comments in `domain/roster.ts` describe Claude's rules — reworded

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check` -- expected: green, `schema/v1.json` unchanged.
- `grep -rnE "adapters/(agents-poller|hook-ingress|swttch|process-probe|supported)|domain/signals|\./signals\.ts" packages e2e scripts --include='*.ts' --include='*.json' | grep -vE "/dist/|node_modules|providers/claude/"` -- expected: nothing.
- `npm test` -- expected: green, with no fewer tests than before.
- `AGENT_HUB_E2E=1 npx vitest run e2e/src --no-file-parallelism` and `npm run e2e` -- expected: green.
- `node packages/cli/dist/main.js doctor` -- expected: reads `supported-versions.json` from its new place.

## Auto Run Result

Status: built

**Change:** `domain/roster.ts` is the session store every provider uses; Claude's merge rules, sink, signals and monitoring adapters live in `providers/claude`. The moved tests keep their bodies.

**Review:** one pass on Opus, 3 findings: 2 patched (medium 1, low 1), 1 low rejected. Follow-up recommended: no.

**Verification (2026-12-04):** build, typecheck, Biome, `contract:check` green (`schema/v1.json` unchanged); `npm test` green; the full gated vitest e2e (83 tests) and `npm run e2e` (45/45) passed before the review fixes and run again at the end of step 3.
