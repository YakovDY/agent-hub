---
title: 'Agent providers 1/3: the interface, the provider field and configured plugins'
type: feature
ticket: 'FB-15'
created: '2026-12-04'
status: built
baseline_revision: '2e637afa3e22c6801660144591fe40243ae4648a'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/brief-agent-providers.md'
  - '{project-root}/packages/core/src/domain/roster.ts'
  - '{project-root}/packages/core/src/main.ts'
  - '{project-root}/packages/core/test/poll-e2e.test.ts'
warnings: []
deferred:
  - 'Conversation, history, send, interrupt, launch, approvals and subagents for configured plugins: added with the first plugin that needs them.'
---

<intent-contract>

## Intent

**Problem:** The hub shows only Claude Code sessions. Another vendor's agent would need changes all over the core.

**Approach:** A plugin is a module the user names in `config.json`. It runs in a worker thread and reports sessions. The roster stores and publishes them like any other session. Claude runs exactly as today.

## Boundaries & Constraints

**Always:**
- Plugin paths are absolute and come only from `config.json` (`providers`). Nothing is discovered, downloaded or taken from the environment.
- Each plugin runs in its own worker thread: an in-process plugin that loops or throws in a timer would freeze or kill the core. This was tried on this Mac with Node 26.13: `terminate()` ends a synchronous endless loop, and a late throw ends only the worker.
- Plugins start after the API is up, so they never delay the core. One that has not started within 10 s, throws or exits is terminated, its sessions go asleep, and one log line says why. No automatic restart.
- A plugin can only report. It gets no roster, store, event bus or other sessions, and the core puts its id in front of every session id it reports (`demo:s1`).
- The core applies the membership rule of `Membership.admit`: a new session is admitted only when the realpath of its `cwd` equals or lies under exactly one registered root. Anything else leaves no row, event or log entry (AD-4). Project and `cwd` are fixed at first sight.
- Contract changes are additive. Logs carry provider ids, codes and counts, never paths, titles or error messages (AD-18).

**Never:**
- A change in Claude's behaviour, a web client change, a new dependency.
- Access control inside the worker: a plugin has the user's rights, and the guide says so.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| New session under a root | `session` report | row with `provider`, `session.added`, shown in the sidebar, `steer` all false, reason `watch_only` | — |
| Same report again | nothing changed | no write, no event | — |
| `cwd` outside every root | `session` report | dropped without a trace | — |
| Session ends | `ended` report | not live, `asleep` or `ended` | unknown or not live: ignored |
| Claude poll, probe or registry signal | provider sessions exist | they are not touched | — |
| Hook, host frame or poll row with `:` in its session id | — | ignored | — |
| Plugin throws, exits, loops or never finishes `start` | — | terminated, its sessions asleep | `provider_off {index, provider, reason}` |
| Second plugin with a taken id, or id `claude` | — | terminated | reason `id_taken` |
| Malformed report | — | dropped | `provider_report_invalid {provider}` once per plugin |
| Relative path in `providers` | — | `ConfigError`, like every invalid config value | core exits 1 before binding a port |
| Core restart | stored live provider sessions | asleep until the plugin reports them again | — |
| Open its conversation | — | 503 `transcript_unavailable` | — |

</intent-contract>

## Code Map

- `packages/contract/src/host/v1.ts` and `package.json` `exports` -- the pattern for a subpath outside API v1.
- `packages/core/src/domain/roster.ts` -- one `entries` map; loops over all sessions are in `anyBusy`, `livePids`, `applyPoll` (X1), `applyPollFailed`, `applyProbe`, `applyRegistry` (two loops). `setState` holds rule R1. `touch`/`finish` make the changes.
- `packages/core/src/domain/signals.ts`, `roster-sink.ts` -- `Signal`, `applyAndCommit`. `Metrics.originOf` returns null for unknown kinds, which is right here.
- `packages/core/src/store/sessions.ts` -- columns, `upsertSession`, `toWireSession`.
- `packages/core/src/domain/conversation.ts` `locate`.
- `steerReasonText` in the web client already has a text for unknown reasons.

## Tasks & Acceptance

**Execution:**

- [x] `packages/contract/src/provider/v1.ts` (new), export `./provider` in `package.json` (a subpath instead of the brief's new package: the same result without another workspace):

```ts
/** The built-in provider. Its session ids carry no prefix. */
export const CLAUDE_PROVIDER = "claude";
export const ProviderId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const OwnSessionId = z.string().regex(/^[A-Za-z0-9._-]{1,90}$/);

/** A full picture of one live session; send it whenever something may have changed. */
export const SessionReport = z.object({
  type: z.literal("session"),
  sessionId: OwnSessionId,
  cwd: z.string().max(4096).startsWith("/"),
  state: z.enum(["working", "waiting", "idle"]),
  title: z.string().transform((text) => text.trim().slice(0, 200) || null).nullable().default(null),
  pid: z.number().int().positive().nullable().default(null),
  /** Only while `waiting`, e.g. `permission_prompt` or `question`. */
  waitingFor: z.string().max(64).nullable().default(null),
  /** Only while `working`; default: derived from `tool`. */
  activity: ActivityKind.optional(),
  tool: z.string().max(256).nullable().default(null),
});
export const EndedReport = z.object({
  type: z.literal("ended"),
  sessionId: OwnSessionId,
  /** `ended` when the user closed it, `asleep` when only its process is gone. */
  state: z.enum(["asleep", "ended"]).default("asleep"),
});
export const ProviderReport = z.discriminatedUnion("type", [SessionReport, EndedReport]);
export type ProviderReport = z.input<typeof ProviderReport>;
export type ParsedReport = z.output<typeof ProviderReport>;

export interface ProviderContext { report(report: ProviderReport): void }
export interface AgentProvider {
  readonly id: string;
  readonly name: string;
  start(ctx: ProviderContext): void | Promise<void>;
  stop?(): void | Promise<void>;
}
```

- [x] `packages/contract/src/v1/sessions.ts` -- `Session.provider: z.string().optional()` ("absent means `claude`"; optional, so existing fixtures stay valid; the core always sends it). Regenerate `schema/v1.json`.
- [x] `packages/core/migrations/0013-fb15-provider.sql` -- `ALTER TABLE sessions ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude';` with the header comment of `0012`. Update the pinned version in `store/migrate.test.ts`, `store/retention.test.ts` and `test/boot.test.ts`.
- [x] `packages/core/src/store/sessions.ts` -- `SessionRecord.provider: string` (inserted, never updated on conflict, in `toWireSession`); `sleepProviderSessions(db, now)`: rows with `provider <> 'claude' AND live = 1` become `live 0`, `state asleep`, `activity_kind sleeping`, `current_tool` and `waiting_for` NULL, with `state_since`, `activity_since` and `updated_at` set to now. Add `provider: "claude"` to the `SessionRecord` literals in tests (`grep -rl "backgroundState: null" packages/core/src --include='*.test.ts'`).
- [x] `packages/core/src/domain/signals.ts` -- `ProviderSignal {kind: "provider", provider, report: ParsedReport, at}` and `ProviderOffSignal {kind: "providerOff", provider, at}` in `Signal`.
- [x] `packages/core/src/domain/roster.ts`:
  - `provider: CLAUDE_PROVIDER` in the three record literals.
  - `private *claudeEntries()` (entries whose record has that provider), used in the seven loops of the Code Map.
  - Ignore ids with `:`: first line of `applyHook` and `applyHost` returns `[]`, and `admitRows` skips the row. Claude ids never hold one, so no Claude signal can reach another provider's session.
  - Extract from `setState` an exported `moveState(record, state, waitingFor, now)`: R1, `state`/`stateSince`/`lastActivityAt`, `waitingFor`. Keep the order of effects.
  - `applyProvider`: id = `${provider}:${report.sessionId}`. A new session needs `membership.admit` and gets `origin: "unknown"`, `holder: "none"`, `kind: null`. Every `session` report sets `live`, `pid`, `title`, clears `endReason`, calls `moveState`, then sets the activity: while `working`, `report.activity` or else `activityKindOf(state, tool).kind`; otherwise the derived one. `activitySince` and `lastActivityAt` move only when kind or tool changed. Coming back to life does not clear `removedAt`; R1 does it when the session works or waits.
  - `applyProviderOff`: every live session of the provider goes asleep like an `ended` report.
  - `wire`: for other providers `steer` is the exported `WATCH_ONLY` (`message`, `interrupt`, `continue`, `stop` false, `reason: "watch_only"`), not `steerOf`. Add the reason to the doc comment in `contract/src/v1/steer.ts`.
- [x] `packages/core/src/domain/conversation.ts` -- `locate`: a known session of another provider throws `TranscriptUnavailable`, before the id check.
- [x] `packages/core/src/config.ts` -- `providers: z.array(z.string().refine(isAbsolute, "must be an absolute path")).default([])`; no `~` expansion.
- [x] `packages/core/src/providers/plugin-worker.ts` (new; only `import type` from workspace packages, so it needs no export conditions):

```ts
const port = parentPort;
if (!port) throw new Error("not a worker");
const module = await import(pathToFileURL((workerData as { path: string }).path).href);
const provider = module.default as AgentProvider;
port.postMessage({ t: "hello", id: provider.id, name: provider.name });
port.on("message", async () => {
  // The only message is "stop".
  try { await provider.stop?.(); } finally { process.exit(0); } // ends this worker only
});
await provider.start({ report: (report) => port.postMessage({ t: "report", report }) });
port.postMessage({ t: "started" });
```

- [x] `packages/core/src/providers/plugins.ts` (new) -- `class ProviderPlugins` with `{paths, onReport(provider, parsed), onOff(provider), log, startMs = 10_000}`, `start()` (returns at once) and `stop()` (posts `"stop"`, terminates what is left after 1 s; no report or `onOff` afterwards). The worker file is `new URL(import.meta.url.endsWith(".ts") ? "./plugin-worker.ts" : "./plugin-worker.js", import.meta.url)`. Workers get `stdout: true, stderr: true`, and both streams are `resume()`d, so plugin output never reaches the core's logs. The start timer runs from creation to `started`. Validate `hello` (`ProviderId`, name of 1 to 64 characters) and parse every report with `ProviderReport.safeParse`. Reports before a valid `hello` are dropped. `index` in the log is the position in `providers`.
- [x] `packages/core/src/main.ts` -- `sleepProviderSessions` before `loadSessions`; `ProviderPlugins` started right after `core_ready`, feeding `applyAndCommit(sink, …)`; in `shutdown`, `await plugins.stop()` before the store closes.
- [x] `packages/core/src/providers/skeleton.ts` (new) -- a commented provider that reports from a `readSessions()` stub on a 5 s timer and reports sessions that vanished as `ended`. Type-checked by the core's `tsc`, not tested.
- [x] `docs/providers.md` (new, at most 60 lines, listed in `docs/index.md`) -- how to copy the skeleton, the two reports, the `providers` config, the switch-off reasons. Also: a plugin runs with the user's rights and can read everything the user can, so keep it outside client projects (an agent working there could change it), and send session content nowhere.
- [x] `docs/decisions.md` -- a dated FB-15 entry: worker threads, watch-only plugins, prefixed ids. Amend AD-3 in the architecture spine: ids of other providers carry the provider id as a prefix.
- [x] Tests: `src/domain/roster-provider.test.ts` (matrix rows 1 to 6 and restart), `src/providers/plugins.test.ts` (real workers on `.mjs` files in a temp dir: good, throws, endless loop, never resolves, late throw, taken id, bad report; short `startMs`), `src/config.test.ts`, the conversation 503 in `test/api/conversation.test.ts`, and `test/providers-e2e.test.ts` (below).

**Acceptance Criteria:**
- Given a core spawned with `providers` naming one good plugin, one whose `start` loops forever and one that throws, when it boots with a registered project, then `/api/meta` answers as fast as without plugins, the snapshot lists the good plugin's session under the project with `provider: "demo"`, and the log names the two others as off.
- Given that plugin also reports a session in a directory outside every root, then its id and path appear in no snapshot, store file or log.
- Given a live provider session, when Claude polls miss it twice, or the Swttch registry lists its pid, then it stays as reported.
- Given the same setup opened in headless Chrome (no harness file kept), then the sidebar shows the session and its changes live, and its page says the hub cannot steer it.
- Given no `providers` key, then no worker starts and every existing test passes with only the edits named above.

## Implementation Notes

- Acceptance criterion 4 run on 2026-12-04 with a scratch harness outside the repo (spawned core with a plugin reporting `demo:s1` that alternates idle and working under a registered project; headless Chrome driven over CDP, nothing kept). Result: after pairing, the sidebar showed "Demo work" and its state changed live (idle and working with `Edit` seen within 8 s); the session page said "The hub cannot steer this session (watch_only)." and the conversation showed the 503 `transcript_unavailable` text. Chrome and the core were stopped (core exit 0).
- Duplicate plugin ids are decided in `providers` order (a valid hello waits for earlier entries; the wait does not count against the start time). A plugin sending more than 1000 reports in 10 s is switched off as `flood`.

## Plan Change Log

## Review Triage Log

### 2026-12-04 — Review pass
- verdicts: 9 findings — high 0, medium 4, low 5, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` a duplicate plugin id is won by the fastest worker — config order wins
  - `[low]` `[patch]` the guide's `.mjs` copy of the skeleton fails — corrected
  - `[low]` `[patch]` `sleepProviderSessions` has no test — added
  - `[low]` `[patch]` a refused command gives another reason than `steer` — same reason
  - `[medium]` `[patch]` plugin sessions add folders to Claude's history scan — filtered by provider
  - `[medium]` `[patch]` a plugin can flood the core with reports — switched off above a limit
  - `[medium]` `[patch]` stopping plugins delays held hooks and listeners at shutdown — moved after the listeners close
  - `[low]` `[patch]` overlapping ticks in the skeleton report live sessions as ended — next tick after the previous one
  - `[low]` `[patch]` the headless Chrome criterion was not run — run

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check` -- expected: green.
- `npm test` -- expected: green.
- `AGENT_HUB_E2E=1 npx vitest run e2e/src/roster.e2e.test.ts e2e/src/hooks.e2e.test.ts --no-file-parallelism` -- expected: green.

## Auto Run Result

Status: built

**Change:** a plugin named in `config.json` reports sessions from a worker thread, and the hub shows them like any other, watch-only. Claude runs as before.

**Review:** one pass on Opus, 9 findings, all patched (medium 4, low 5). Follow-up recommended: no.

**Verification (2026-12-04):** build, typecheck, Biome, `contract:check` green; `npm test` 1811 pass; gated `roster` and `hooks` e2e green; the built core was run with two plugins on an isolated home. A racy assertion of the new e2e test was fixed (an error can overtake the plugin's hello, so a switched-off plugin may be logged without its id).
