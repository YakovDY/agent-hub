---
title: 'FB-49 P11 — context-window fill ring'
type: feature
ticket: ''
created: '2026-12-18'
status: built
baseline_revision: 'a85e9ce9a9d373667d8ca683293fd18bcf2804c0'
route: full
route_source: pinned
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/spikes/p11-probe/README.md'
  - '{project-root}/AGENTS.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The contract (`SessionContext`, `SessionContextDetail`, op `session.contextDetail`, `Session.context`), the gateway gate, the core's memory/throttle and the reference plugin's side exist (P1/P2/P9), but no API route serves the detail, the Claude plugin produces no context, and the web shows nothing (AD-118).

**Approach:** Session host 0.5.0 sends an additive `context` frame from `getContextUsage({detail: "summary"})`; the Claude plugin keeps one typed value per session (host value, else a transcript estimate against a learned per-model window) and answers `session.contextDetail`; the core gets `GET /api/v1/sessions/:id/context`; the web gets a ring with tooltip and category popover in the composer row. Sending Claude's value to the core is the one step left to the orchestrator (see "Remaining wiring").

## Boundaries & Constraints

**Always:**
- Nothing known → nothing shown: no `session.context` → no ring, no placeholder.
- Only category ids and numbers leave the host: no category `name`, file path, MCP tool, skill or agent name, ever (not in frames, logs or the API). Labels are the plugin's own words (uk, en) by id.
- `getContextUsage` is always called with `{detail: "summary"}`, never before the first finished or running turn of the process, at most one call in flight, and its failure or absence never affects the session.
- The plugin's outgoing value changes at most once per 10 s per session with a trailing update (the last value is never lost); `null` goes out at once.
- UI strings Ukrainian in `i18n/uk.ts`; theme tokens only; no visible text buttons; the row fits 320 px in all three themes.
- Contract changes additive only.

**Never:**
- Do not edit: `packages/provider-claude/src/sessions.ts`, `packages/provider-claude/src/shadow.ts` (nor any batch emitter), `packages/core/src/providers/runtime/*`, `packages/core/src/domain/roster.ts`, nor their tests (P4b-2b works there now). Keep edits to `wiring.ts`, `plugin.ts` and `main.ts` small and local.
- Do not emit Claude's context to the core (`session.upsert` / `session.batch`): that is the remaining step.
- No extra model turn, no `/context` command, no global indicator, no setting.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Turn ends | hosted session, `result` | one `context` frame with model, usedTokens, limitTokens, categories `{id, tokens, kind}` | — |
| Before any turn | host initialised, `set_model` before a turn | no `context` call, no frame | — |
| Long turn | main-agent `assistant` messages mid-turn | a frame at most every 10 s | — |
| Model switch | `set_model` acked after a finished turn | a new frame | refused switch → none |
| SDK lacks the method / throws / hangs | — | no frame; next trigger tries again | logged by error name; 5 s cut |
| Core reconnects | host has a last context | the same frame right after `ready` (after `commands`) | — |
| Malformed answer | non-finite or negative numbers, `maxTokens` ≤ 0 | no frame | — |
| Unknown or missing category id | later CLI | counted under id `other`; `deferred` and 0-token rows dropped | unknown `kind` → row dropped |
| Host value | frame 19 210 / 400 000 | `{usedTokens: 19210, limitTokens: 400000, pct: 4.8, approximate: false, at}` | — |
| Learned window | frame for `claude-haiku-5-5` | window 400 000 stored under `contextWindows`; a later frame with another limit replaces it | malformed stored value ignored |
| Transcript estimate | last main-agent assistant row usage 2+2011+16859 (output 4), model known | usedTokens 18 872 (no output tokens), `approximate: true`, `at` = row time | — |
| Unknown model | no learned window | `null` (hidden); appears when the window is learned later | — |
| Usage above the window | used > learned limit | `null` (the window is not this session's) | — |
| Sidechain, synthetic, usage-less rows | in the tail | skipped | — |
| Compacted since | `system`/`compact_boundary` after the last assistant row | `null` until the next answer | — |
| Host ended | no newer assistant row in the transcript | the host value stays | — |
| Continued elsewhere | assistant row newer than the host value, host gone | transcript estimate, detail `null` | — |
| Detail route | host value known | 200 `{categories}` with labels | 401 no token; 404 `session_not_found`; 422 `unsupported` without the capability; 404 `not_found` when the op answers `null` |
| Web exact | `context {pct: 24.6, approximate: false}`, categories capability | ring + "25%", tooltip "49 200 з 200 000 токенів", click opens the category popover | failed read → "Розбивка зараз недоступна" in the popover |
| Web approximate | `approximate: true` | "≈25%", tooltip adds "оцінка з журналу", not clickable | — |
| Web tone | pct < 70 / 70–89 / ≥ 90 | normal / warn / critical | — |
| Web narrow | < 360 px | ring only, percent hidden | — |

</intent-contract>

## Code Map

- `spikes/p11-probe/README.md` -- verified SDK behaviour, shape and the window facts.
- `packages/contract/src/host/v1.ts:371-440` -- `RateLimitFrame` + `parseRateLimitInfo`: the pattern (and place) for `ContextFrame` + parser; add to the `HostToCoreFrame` union.
- `packages/contract/src/v1/providers.ts:147-168`, `packages/contract/src/provider/v2.ts:59,343` -- `SessionContext`, `ContextCategory`, `SessionContextDetail`, op (read-only, complete).
- `packages/session-host/src/host.ts:57-64` version comment; `:303` `commandsFrame()` replay; `:552` `setModel`; `:795` `onMessage` (`result` branch at `:836`, `turnEndCount`); `this.now()`, `this.finished`, `this.stopping`.
- `packages/session-host/src/server.ts:34,262`, `src/main.ts:82` -- `afterReady` sends one frame today; make it a list.
- `packages/session-host/test/fake-claude.mjs` (control requests at `:391-425`), `test/rate-limit.test.ts`, `test/settings.test.ts` -- test patterns. The fake answers unknown controls with `{}`.
- `packages/provider-claude/src/host-link/link.ts:65,246,270-281,435` -- `rate_limit` handling is the pattern (`onRateLimit`, not an activity frame). An older core logs and ignores an unknown frame.
- `packages/provider-claude/src/transcript/model.ts` -- tail read (`readTail`), `latestModelOf`; `wiring.ts:583-594` `readModel` runs it for every title refresh (debounced after activity, sweep every 5 min, all sessions at boot).
- `packages/provider-claude/src/plugin.ts`, `usage/service.ts` -- P8's late-bound service, `storage.put`, `welcome` restore: copy the shape.
- `packages/provider-claude/src/texts.ts` -- manifest texts (not needed for category labels: the op returns them ready).
- `packages/core/src/providers/gateway.ts:34,164` -- gate exists; `call({sessionId}, op, {sessionId})` maps errors (404/422).
- `packages/core/src/api/usage-routes.ts`, `server.ts:119,238`, `main.ts:780` -- route and `ApiContext` pattern; `test/api/usage-route.test.ts`, `test/support/api.ts`.
- `packages/web/src/components/UsageIndicator.tsx` -- chip + popover/sheet shell; `styles.css:4716-4760` row rules (`.picker-chip + .usage-chip`, `:has(.usage-chip)`); `pages/ConversationPage.tsx:640-790` `SteerControls`, `chipSession`; `sidebar-overflow.test.ts` css rule tests; `providers/capabilities.ts` `can`.
- `examples/provider-reference/plugin.ts:390,823`, `fake-agent.ts:236` -- context already sent and answered; `e2e/src/providers.e2e.test.ts:425` the `it.todo`; `e2e/src/select-map.ts:132`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/host/v1.ts` + test -- `ContextFrame {t: "context", model: string|null, usedTokens, limitTokens, categories ≤ 32 of {id ≤ 64, tokens, kind: used|free|buffer}, at}` and pure `parseContextUsage(raw): Omit<ContextFrame, "t"|"at"> | null` per the matrix (known ids = the SDK's list in `sdk.d.ts` `SDKControlGetContextUsageResponse`; several `other` rows are summed per kind).
- [x] `packages/session-host/src/host.ts`, `server.ts`, `main.ts` + `test/context.test.ts`, `fake-claude.mjs` -- `reportContext()` (optional method, summary detail, one in flight with one trailing repeat, 5 s cut), its three triggers, `HOST_VERSION = "0.5.0"` with a comment line (0.4.0 shipped without the frame), `contextFrame()` replay via `afterReady` returning a list. The fake answers `get_context_usage` with a synthetic answer that includes names and paths, so the test proves they do not leave.
- [x] `packages/provider-claude/src/host-link/link.ts` + test -- `case "context"` → `onContext(sessionId, frame)`; not an activity frame.
- [x] `packages/provider-claude/src/context/transcript.ts` + test -- pure `contextReadingOf(tail: string): {model, usedTokens, at} | null`.
- [x] `packages/provider-claude/src/context/windows.ts` + test -- `ContextWindows`: `learn(model, tokens): boolean`, `get(model)`, `restore(stored)`, `toJSON()`; key = model id without a `[…]` suffix; at most 32 models, oldest dropped.
- [x] `packages/provider-claude/src/context/service.ts` + test -- `ClaudeContexts` per Design Notes, fake timers for the throttle.
- [x] `packages/provider-claude/src/transcript/model.ts`, `wiring.ts`, `plugin.ts` -- export the tail reader; `readModel` in the wiring reads the tail once and feeds both `latestModelOf` and `events.contextRead(sessionId, contextReadingOf(tail))`; `onContext` → `events.contextReported`; `onEnded` → `events.contextHostEnded`; the module builds `ClaudeContexts`, restores on `welcome`, persists with `storage.put` key `contextWindows`, answers `session.contextDetail`, stops its timers on `stop`; manifest `context: {categories: true}`; `onChange` is an explicit no-op with a comment naming the remaining step.
- [x] `packages/core/src/api/session-context-route.ts`, `server.ts`, `main.ts`, `test/support/api.ts` + `test/api/session-context.test.ts` -- `GET /api/v1/sessions/:sessionId/context` through the gateway.
- [x] `packages/web/src/components/ChipPopover.tsx` (extracted from `UsageIndicator.tsx`, which then uses it, behaviour unchanged), `ContextRing.tsx`, `context-model.ts`, `api/context.ts`, `ConversationPage.tsx`, `styles.css`, `i18n/uk.ts` + tests -- per Design Notes.
- [x] `e2e/src/providers.e2e.test.ts`, `e2e/src/select-map.ts` -- replace the `it.todo` with real steps (200 with categories and a `free` row, 404 unknown session, 422 after the capability is withdrawn); map every new path.
- [x] `docs/providers.md`, `docs/decisions.md` -- the route and the `approximate` rule; a decisions entry at the top dated 2026-12-18.

**Acceptance Criteria:**
- Given the reference plugin reports a fill, when its chat is open on desktop or `/m/`, then the ring and percent stand right after the model chip and before the battery, and a click lists the categories.
- Given a provider that sends no context, when its chat is open, then the composer row is the same as before this story.
- Given a hosted Claude session ends a turn, when its host frame arrives, then `ClaudeContexts.get(id)` holds the exact value and op `session.contextDetail` answers localised rows.
- Given a 320 px phone in each theme, when model chip, ring, battery, Stop and Send are all shown, then nothing wraps or overflows.

## Implementation Notes

- Implemented by the Sonnet implementer; one Opus review pass. `master` with P4b-2b was merged into the branch on 2026-12-18 (two trivial conflicts in `plugin.ts` and `wiring.ts`, both sides kept).
- The remaining line was tried on the merged tree, uncommitted: the session then carried `{usedTokens: 19210, limitTokens: 400000, pct: 4.8, approximate: false}`, the event differed from the one before it only by `context`, `lastActivityAt` did not move, and the core logged no warning. The fake `claude` ran behind the real host; no real session was tried.
- At 320 px the row fits only because the model chip shrinks to its first letter ("S…"); the full name is in its picker.

## Plan Change Log

## Review Triage Log

### 2026-12-18 — Review pass
- verdicts: 10 findings — high 0, medium 4, low 6, false 0, maybe-false 0
- findings:
  - `[medium]` `patch` Desktop popover placed for its loading height, then grows over the composer — a `ResizeObserver` re-places it; checked in Chrome in all three themes.
  - `[medium]` `patch` Dead host's stale value shown as exact when the newer reading cannot be estimated — `current()` returns null; two tests.
  - `[low]` `patch` Popover could reopen by itself after the ring had stopped being clickable — it closes and the generation moves on.
  - `[medium]` `patch` No usable row in the 512 KB tail treated as a compaction — `undefined` (keep) against `null` (compacted).
  - `[medium]` `patch` No test through the plugin — a `providers` e2e step launches through the real host with the fake `claude` and reads the route and the stored window.
  - `[low]` `reject` Click, late-answer and failure flow of the ring has no unit test — the web package has no DOM test library and one story does not justify adding it; opening and the loaded rows were exercised in Chrome, the failed read and late answers were not.
  - `[low]` `patch` Estimate drawn larger than the exact value — same font size.
  - `[low]` `patch` `readLatestModel` dead — deleted.
  - `[low]` `patch` `rowTokensText` unused — deleted.
  - `[low]` `patch` Host test left logs in `/tmp` — removed in `afterEach`.

## Design Notes

**`ClaudeContexts`:**
```ts
new ClaudeContexts({ onChange: (sessionId, context: SessionContext | null) => void,
  persistWindows: (value) => void, log, locale?, now?, timers? })
hostReported(id, frame) · hostEnded(id) · transcriptRead(id, reading | null)
get(id): SessionContext | null · detail(id): {categories} | null
restore(stored) · setLocale(locale) · forget(id) · stop()
```
Current value: the host value while its host lives; afterwards the host value unless the transcript reading is newer than it; with no host value the reading. A null reading newer than a dead host's value (compaction) cannot be dated, so it clears only sessions without a host value. `detail` answers only while the current value is the host's. Learning a window recomputes the sessions on that model. `onChange` fires only when usedTokens, limitTokens or approximate changed; 10 s is counted from the last non-null `onChange` (the core drops faster ones), plus 250 ms margin. Sessions kept: at most 500, oldest dropped.

**Why the window is learned from the frame, not from `result.modelUsage.contextWindow` (the design's source):** the spike measured 1 000 000 there against the 400 000 Claude Code fills; the two rings would disagree 2.5 times. **Why no output tokens:** the SDK's total leaves them out.

**Labels (uk / en):** system_prompt "Системний промпт"/"System prompt"; system_tools "Інструменти"/"Tools"; mcp_tools "Інструменти MCP"/"MCP tools"; mcp_instructions "Інструкції MCP"/"MCP instructions"; custom_agents "Агенти"/"Agents"; memory_files "Файли пам'яті"/"Memory files"; skills "Навички"/"Skills"; messages "Повідомлення"/"Messages"; autocompact_buffer, compact_buffer "Резерв стиснення"/"Compaction reserve"; free_space "Вільно"/"Free"; other "Інше"/"Other".

**Web:** `ContextRing({provider, session})` reads `session.context`; ring = 14 px SVG, two circles, `strokeDasharray` by pct, `currentColor` by tone class (normal `--text-muted`, warn `--warn`, critical `--danger`). Exact and `context.categories` → a button in the chip style; otherwise a `span` with `title`. `aria-label` "Контекст: 25%, 49 200 з 200 000 токенів". Popover: title "Контекст", the token line, then rows label + tokens + `<progress>` against `limitTokens`; `free` and `buffer` rows muted. Read on each open; an answer for a session or opening no longer current is ignored. Numbers with `Intl.NumberFormat("uk")`.

## Remaining wiring (orchestrator, after P4b-2b has merged)

In `packages/provider-claude/src/plugin.ts`, replace the no-op `onChange` of `new ClaudeContexts({...})` with:

```ts
onChange: (sessionId, value) => context?.emit("session.upsert", { sessionId, context: value }),
```

`context` there is the module's `ProviderContext`. The core's runtime already takes an upsert that carries only `context` for a session it knows: memory only, evented, nothing persisted, no derived time moves. It needs no change in the batch emitter, because the emitter diffs its own keys and never sends `context`. It must wait for P4b-2b, because until then Claude's records are not driven through the runtime.

**Test it:** (1) `e2e/src/providers.e2e.test.ts`, "Claude's context fill through its session host (P11)": after the detail, also expect `(await r.session(sessionId))?.context` to match `{usedTokens: 19210, limitTokens: 400000, pct: 4.8, approximate: false}` (no tokens spent: the fake `claude` runs behind the real host); (2) a live check on a throwaway haiku session: after its first answer the ring shows the percent, `GET /api/v1/sessions/<id>/context` answers 200, and after a core restart the ring is back (the host replays its frame); (3) a PhpStorm-held session on the same model shows "≈N%" after its next answer; (4) `lastActivityAt` of the session does not move when only the context changes.

## Verification

**Commands:**
- `npm run build`, `npm run typecheck`, `npx biome check .`, `npm run contract:check` -- expected: clean, additive
- `npm test` -- expected: all pass (under the machine-wide lock)
- `AGENT_HUB_E2E=1 npx vitest run e2e/src/providers.e2e.test.ts` -- expected: all pass, the P11 todo gone (under the lock)

The lock: run the last two through `/tmp/claude-501/locked.sh <command…>` (waits for `~/Library/Logs/agent-hub-overnight/e2e.lock`, always releases it), in the background when the wait may be long. Targeted `npx vitest run <files>` needs no lock. No real `claude`, no `npm run e2e`. Run `umask 022` first; never `git stash`, never touch the running hub.

Commit after each finished milestone (host and contract; plugin; route; web; e2e and docs) on the current branch, messages ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; no push, no merge.

**Manual checks (orchestrator):**
- Screenshots of the ring and popover, desktop and phone width, light, dark and contrast.

## Auto Run Result

Status: built

- Everything except the one line under "Remaining wiring" is in. Until it is added no Claude session shows a ring; the reference plugin's does, and `GET /api/v1/sessions/:id/context` already answers for hosted Claude sessions.
- Review: 10 findings, 9 patched (4 medium, 5 low), 1 low rejected (no DOM test library in the web package). No follow-up pass: no high finding, and the user's rule allows a second pass only after one.
- Verification: see the final commit of this branch and the orchestrator's report. The gate and the full vitest e2e were not run.
- Residual risks: one learned window per model id, so a `[1m]` variant or a project with its own auto-compact window makes the estimate of other sessions on that model wrong (it is marked "≈"); compacted sessions, 200K models and API-key logins were not probed; hosts started before this build (0.4.0) send no frame, so their sessions show the estimate until they restart.
- Screenshots: `/Users/someone/Library/Logs/agent-hub-overnight/p11-shots/`.

## Wiring done (2026-12-18, orchestrator)

`plugin.ts` sends each value with its own `session.upsert {sessionId, context}`; `ClaudeContexts` already spaces non-null values by 10 s plus a margin, so the core drops none. The `providers` e2e step asserts the exact value on the session.
