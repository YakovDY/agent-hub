---
title: 'Agent providers 3/3: Claude conversation, approvals and control move to providers/claude'
type: refactor
ticket: 'FB-15'
created: '2026-12-04'
status: built
baseline_revision: '0ec10361ffbbc5520a8fdcc2f81c757a2a89b835'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-15-2-claude-monitoring.md'
  - '{project-root}/packages/core/src/main.ts'
  - '{project-root}/packages/core/src/domain/conversation.ts'
  - '{project-root}/packages/core/src/domain/conversation-hub.ts'
  - '{project-root}/packages/core/src/domain/history.ts'
  - '{project-root}/packages/core/src/domain/artifacts.ts'
warnings: []
deferred:
  - 'The transcript path rule (conversation-hub.ts) and the injected-text pattern (conversation.ts) are Claude knowledge without an import; they move when a second provider has conversations.'
---

<intent-contract>

## Intent

**Problem:** After plan 2 the domain still imports Claude's hook, host, transcript and process types: in attention, watchdog, history, conversation and artifacts.

**Approach:** Attention and the watchdog are driven by Claude hooks throughout, so both folders move to `providers/claude` whole. The generic readers (history, conversation, artifacts) get the few types they need from the domain itself. A test then forbids the domain to reach the provider.

## Boundaries & Constraints

**Always:**
- Plain `git mv` and import edits. Function bodies change only where a task says so.
- The boot order in `main.ts` stays: the hook port is the second single-instance lock, hooks apply before the reconcile, and the reconcile ends before the API binds. Boot tests pin it. For that reason the construction of the Claude parts stays in `main.ts`, and only starting and stopping go through the provider interface.
- Approvals keep AD-10 and AD-50 to AD-60 exactly; `attention/domain.ts` gets no logic change.

**Never:**
- Splitting the attention or watchdog classes into a generic and a Claude half. There is no second provider to shape the generic half; split when one needs approvals.
- A change of API, events, store schema or web client.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Any API call or event for a Claude session | existing tests and e2e | identical | — |
| A domain file imports, directly or through another file, something in `providers/` | — | the boundary test fails and prints the import chain | — |
| Boot fails after the sources exist, or SIGTERM | — | everything started is stopped, as today; a held hook gets 204 before the ingress closes | — |

</intent-contract>

## Code Map

| From `packages/core/src/` | To `packages/core/src/providers/claude/` |
|---|---|
| `adapters/host-link/`, `adapters/transcript/` | `host-link/`, `transcript/` |
| `actuators/*` | `control/*` |
| `domain/attention/`, `domain/watchdog/` | `attention/`, `watchdog/` |

`adapters/` and `actuators/` are gone afterwards. `api/` may import types from `providers/claude`; only `domain/` may not. The tests beside the files move with them.

- `packages/core/package.json` `exports["./conversation-mapper"]` -- three paths to `transcript/conversation`; the cli's doctor imports `flatItems` and `mapMessages` from it.
- `main.ts` `stopSources` and `shutdown` -- two hand-written stop lists.

## Tasks & Acceptance

**Execution:**

- [x] `packages/core/src/domain/transcript.ts` (new) -- takes over the types `HistoryEntry`, `TranscriptReader`, `MappedMessage`, `ConversationReader` and the function `flatItems` from `adapters/transcript`, unchanged. The adapter files import them from there and re-export them, so `conversation-mapper` and the tests keep their names. `history.ts`, `conversation.ts` and `conversation-hub.ts` import from `./transcript.ts`.
- [x] `domain/artifacts.ts` -- `ShareFields` moves here from `hook-ingress/meta.ts` (re-exported there). `onHook` takes a structural `ShareSignal {event: string; meta: {session_id: string}; share?: ShareFields}`, which the hook signal fits. Body and tests stay unchanged.
- [x] `git mv` the folders of the Code Map and fix the relative paths, fixtures and test support included. Update `package.json` exports. Imports in `api/` (`server.ts`, `steer-commands.ts`, `watchdog-routes.ts`), `reconcile.ts`, `main.ts` and `test/support/*` follow.
- [x] `packages/core/src/providers/claude/index.ts` (new) -- Claude behind the interface of plan 1:

```ts
export interface ClaudeParts {
  registry: SwttchRegistry; poller: AgentsPoller; probe: ProcessProbe;
  watchdog: WatchdogDomain; hostWatcher: HostWatcher; links: HostLinks;
  attention: AttentionDomain; held: HeldHooks;
}
/** Built by `main.ts` in boot order; it reports through `OwnSessions`, so `start` ignores `ctx`. */
export function claudeProvider(parts: ClaudeParts): AgentProvider {
  return {
    id: CLAUDE_PROVIDER,
    name: "Claude Code",
    start() { /* registry, poller, probe, watchdog, hostWatcher: `.start()` in this order */ },
    stop() {
      // poller, probe, registry, watchdog: `.stop()`; hostWatcher.stop() before links.closeAll()
      // (hosts keep running, AD-39); attention.stop() before held.releaseAll() (AD-52).
    },
  };
}
```

- [x] `main.ts` -- create it after `probe`; `start()` replaces the five calls after the API binds; `stop()` replaces Claude's part of `stopSources` and `shutdown`. `wake`, `reconciler`, `conversationHub` and `pushSender` stay generic and stop first, as today. `Running` keeps the provider instead of the parts no longer read one by one.
- [x] `packages/core/src/domain/boundary.test.ts` (new) -- starts from every non-test file under `src/domain`, follows relative `import`, `export … from` and `import(…)` specifiers (type-only ones too), and fails with the chain when it reaches a file under `src/providers`, or a specifier `@anthropic-ai/*` or `@agent-hub/contract/host`.
- [x] Docs: `docs/decisions.md` (the FB-15 entry: what moved, and why attention and the watchdog moved whole). The spine's boundary table, module scaffold and capability map name the new folders, marked "amended, FB-15". `docs/backlog.md` marks FB-15 as built.

**Acceptance Criteria:**
- Given the finished tree, then `src/adapters` and `src/actuators` do not exist and the boundary test passes; when an import of `providers/claude/signals.ts` is added to `domain/roster.ts`, then it fails (try it once, do not commit it).
- Given `git diff -M`, then the moved test files differ only in imports and fixture paths.
- Given a held approval, a launched agent and a running subagent, when the core is restarted, then all three continue as the existing e2e tests describe.
- Given the web client on a real session, then conversation, approvals, launch, subagents and history look and work as before.

## Implementation Notes

## Plan Change Log

## Review Triage Log

### 2026-12-04 — Review pass
- verdicts: 0 findings. The orchestrator (Opus) read the wiring diff and every changed line that is not a move or an import; no separate reviewer ran.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check` -- expected: green, `schema/v1.json` unchanged.
- `grep -rnE "(adapters|actuators|domain/(attention|watchdog))/" packages e2e scripts --include='*.ts' --include='*.json' | grep -vE "/dist/|node_modules"` -- expected: nothing.
- `npm test` -- expected: green, with no fewer tests than before.
- `AGENT_HUB_E2E=1 npx vitest run e2e/src --no-file-parallelism` and `npm run e2e` -- expected: green.
- `node packages/cli/dist/main.js doctor` -- expected: the conversation check still runs.

## Auto Run Result

Status: built

**Change:** everything that knows Claude lives in `providers/claude`; the domain imports nothing from it, and `domain/boundary.test.ts` enforces that.

**Verification (2026-12-04):** build, typecheck, Biome, `contract:check` green (`schema/v1.json` unchanged); `npm test` 1814 pass; gated vitest e2e 83/83; `npm run e2e` 45/45.

**Residual risks:** the web client was not checked by hand on a real session (criterion 4). `doctor` reports `install.mcp` as foreign when run from a worktree, because the installed server belongs to the main checkout.
