---
title: 'FB-7 part 2: "Continue in hub" takes a PhpStorm-held session over through Swttch release'
type: feature
ticket: ''
created: '2026-12-07'
status: built
baseline_revision: '1564b3df338a5456c5fb8bb2b1c87a405ab7e9e9'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: true
context:
  - '{project-root}/spikes/fb7-probe/README.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-7-session-host-swttch-holder.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** (FB-7) A session held by PhpStorm's Swttch backend (holder `plugin`) cannot be moved into the hub: `sessions.continue` refuses it with `session_live {holder: plugin}`. The user approved using the Swttch control route's `release` for "Continue in hub" (`docs/decisions.md` 2026-12-06, reversing AD-42's MVP exclusion).

**Approach:** An additive option `takeOver: true` on `sessions.continue`: for an idle plugin-held session on a pinned Swttch backend, the core calls the route's `release {interrupt:false}`, confirms the plugin's CLI exited and its registry entry is gone and the roster shows the session not live, then runs the existing continue path unchanged (its host announces itself to Swttch, part 1). An additive `steer.takeOver` flag tells clients when to offer it; the web shows "Продовжити в хабі" with a confirm step (first message field), progress and errors, desktop and `/m/`.

## Boundaries & Constraints

**Always:**
- Pin = part 1's rule for the session's own backend: its `owner.argv1` version is 0.39.x and its last `capabilities` list ⊇ `SWTTCH_PINNED_ACTIONS` (includes `release`). Reuse `pinMatches`/`answerToolVersionOk`, do not re-implement.
- Never two writers: the continue starts only after the plugin CLI's PID is dead, no admitted registry entry lists the session, and the launcher's own holder guard passes. One take-over per session at a time (a second concurrent one is refused).
- `release` is called with `interrupt:false` only, after the roster state is `idle` and the route's `activity` answers `idle`. The hub never kills the plugin's CLI or touches its registry entry; on any failure the session stays with PhpStorm.
- Bounded waits, all constants exported and injectable in tests: `release` call timeout 30 s (Swttch waits for its turn boundary and stops its CLI before answering), exit confirmation 15 s (poll PID + registry rescan + roster).
- If the PID is dead and the registry no longer lists it but the roster still shows it live after the exit wait's first 3 s, the core may end it through the roster's existing gone path (narrow new method that requires the PID to be dead) — never otherwise.
- Logs: ids, codes, outcomes, ms only; never token or text (AD-18). Strings through `packages/web/src/i18n/uk.ts`.
- Tests use fake routes/temp registry dirs; nothing touches the real `~/.claude-code-gui`, `~/.agent-hub`, the running core or other `~/Projects` folders.

**Never:**
- New error codes (reuse below), changes to existing fields' meaning, `release {interrupt:true}`, taking over terminal (`holder none`) or `air-plugin` sessions, changes to part 1's host route, `answer_tool` changes, moving a session from the hub to PhpStorm (that is PhpStorm's "Take over").

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| success | `takeOver:true`, plugin-held, idle, pinned backend | `activity` idle → `release` 2xx → PID dead + entry gone + roster not live → continue accepted as today (holder `host`, same id) | — |
| not held by plugin, not live | `takeOver:true` | plain continue (option is a no-op) | as today |
| held by host / none | `takeOver:true` | 409 `session_live` `{holder}` as today | — |
| turn running | roster `working`/`waiting` or route `activity` running/awaiting | 409 `channel_busy` `{reason:"turn_running"}`; no `release` call | — |
| not offered | route missing/failing, `release` not listed, or pin mismatch (e.g. 0.40.x) | 422 `unsupported` `{reason:"release_not_offered"}`; no `release` call | — |
| refused | `release` non-2xx (409 → busy) | 409 `channel_busy` `{reason:"turn_running"}` for 409; else 502 `channel_failed` `{stage:"release", status}` | session left with PhpStorm |
| timeout | `release` no answer in 30 s / refused connection | 502 `channel_failed` `{stage:"release", reason:"timeout"|"refused"}` | left as is |
| not exited | 2xx but PID alive or entry still there after 15 s | 502 `channel_failed` `{stage:"exit"}`; no host started | left as is |
| concurrent | second `takeOver` while one runs | 409 `channel_busy` `{reason:"take_over_in_progress"}` | — |
| continue fails after release | launcher refuses/fails | its own rejection (`launch_failed` etc.) unchanged | session asleep; user can continue normally |

</intent-contract>

## Code Map

- `packages/contract/src/v1/commands.ts` (l. 232–252) -- `SessionsContinue`: add `takeOver: z.boolean().optional()`; doc comment lists the new rejections. `steer.ts` `SteerCapabilities`: add `takeOver: z.boolean().optional()` ("true only for an idle plugin-held session whose pinned Swttch route offers `release`"). Run `npm run contract:check` and update its snapshot the way the repo does for additive changes.
- `packages/contract/src/host/v1.ts` -- `SWTTCH_PINNED_ACTIONS` (part 1); reuse.
- `packages/core/src/providers/claude/swttch/control.ts` -- `ControlRequest` += `{action:"activity"}` (parse `{activity}` from the reply; today the body is discarded — return it for this action only) and `{action:"release", interrupt:false}`; `controlBody` for both.
- `packages/core/src/providers/claude/swttch/registry.ts` -- `send()` (l. 509) already finds the entry/backend and checks `actions`; add a pin check for `release`/`activity` (version 0.39.x + `pinMatches`) and a per-call timeout override (release 30 s). Add `entryListed(sessionId)`/entry PID lookup for the exit check (registry `lastEntries`). Expose per-route `pinned` in `routes()` so the roster can compute `steer.takeOver`.
- `packages/core/src/providers/claude/control/message-router.ts` `steerOf` (l. 79) -- plugin branch sets `takeOver` = idle state && route ok && `release` listed && pinned; every other branch `takeOver:false`. `PluginRoute` gets `pinned`.
- `packages/core/src/providers/claude/control/launcher.ts` `continue` (l. 297) -- when `input.takeOver` and `holderRefusal` says `plugin`, run the take-over phase first (new module below), then fall through to the unchanged guard + `start`. Add `takeOver` to `ContinueInput`.
- `packages/core/src/providers/claude/control/take-over.ts` (new) -- the release-then-confirm orchestration with injected `send` (registry), `isAlive`, `rescan`, roster view, clock/timers; returns ok or a rejection per matrix; `takingOver` set for concurrency.
- `packages/core/src/providers/claude/sessions.ts` -- `gone` path (l. 1636) behind a narrow public method for the dead-PID fallback; `pluginRouteOf` (l. 400) passes `pinned`.
- `packages/core/src/api/steer-commands.ts` (l. 120) -- pass `takeOver` through.
- `packages/core/src/main.ts` -- wire registry send/rescan and `processIsAlive` into the launcher's take-over.
- Web: `packages/web/src/api/sessions.ts` `continueSession` accepts `takeOver`; new `packages/web/src/components/TakeOverControl.tsx` (button → confirm with required first-message textarea → progress → error via `continueFailureText` plus new keys for `channel_busy`/`unsupported`/`channel_failed`); shown in the desktop conversation header (`pages/ConversationPage.tsx` ~l. 715) and `phone/PhoneConversation.tsx` header (l. 85) when `steer.takeOver`; the session row actions (`components/SessionRow.tsx`, desktop, and the phone sessions list `phone/PhoneSessions.tsx`) get a "Продовжити в хабі" item that opens the conversation with the confirm step open. All strings in `i18n/uk.ts`.
- Tests: `swttch/control.test.ts`, `registry.test.ts`, new `control/take-over.test.ts`, `message-router.test.ts`, `test/api/continue.test.ts` (patterns there), web `components/TakeOverControl.test.tsx` + phone test; e2e `e2e/src/swttch-holder.e2e.test.ts` (has the fake 0.39.4 backend entry + `HarnessSession` resume patterns) or new `e2e/src/continue-in-hub.e2e.test.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/{commands.ts,steer.ts}` + contract snapshot -- additive option and flag.
- [x] `packages/core/src/providers/claude/swttch/{control.ts,registry.ts}` -- `activity`, `release`, pin check, timeout override, entry lookup, route `pinned`.
- [x] `packages/core/src/providers/claude/control/{take-over.ts,launcher.ts,message-router.ts}`, `sessions.ts`, `api/steer-commands.ts`, `main.ts` -- orchestration per matrix, steer flag, wiring.
- [x] `packages/core/src/providers/claude/control/take-over.test.ts` -- fake route: success, busy (roster and `activity`), not offered (missing action, 0.40 pin), refused 409/500, timeout, not exited (PID alive / entry stays), concurrent, dead-PID roster fallback; asserts no `release` call where the matrix says so and no continue started on failure. Plus `control.test.ts` bodies, `registry.test.ts` pin/timeout, `message-router.test.ts` `takeOver` flag, `test/api/continue.test.ts` option round-trip.
- [x] `packages/web/src/{api/sessions.ts,components/TakeOverControl.tsx,pages/ConversationPage.tsx,phone/PhoneConversation.tsx,components/SessionRow.tsx,phone/PhoneSessions.tsx,i18n/uk.ts}` + render tests -- shown only with `steer.takeOver`; confirm, progress (button disabled, "Передаю сесію з PhpStorm…"), error text with code; success opens the continued session.
- [x] `e2e/src/continue-in-hub.e2e.test.ts` (gated `AGENT_HUB_E2E=1`) -- dev core with temp registry dir; a test-run fake 0.39.4 Swttch backend (route serving `capabilities` pinned list, `activity` idle, `release` → SIGTERM its real `claude -p --resume` CLI started with project hooks, wait for exit, remove its entry, 200) holding a real haiku session; `sessions.continue {takeOver:true}` accepted → holder `host`, the host's own registry entry present (part 1), exactly one `claude` process with the session id, no `second_writer` event; plus a refusal case (`activity` running → `channel_busy`, CLI untouched).
- [x] `docs/decisions.md`, `docs/backlog.md` (FB-7: part 2 built, awaiting acceptance), `spikes/fb7-probe/README.md` "Built" -- record option name, steer flag, reused codes, timeouts, dead-PID fallback.

**Acceptance Criteria:**
- Given a PhpStorm-held idle session on Swttch 0.39.x, when the user confirms "Продовжити в хабі" with a message, then the hub's host continues it (holder `host`, same session id), the registry shows the hub host's entry, one CLI runs for the session and no `second_writer` appears.
- Given a running turn, an unpinned or release-less Swttch, a failed or timed-out release, when the user tries, then the UI shows the matching Ukrainian error with its code and the session stays with PhpStorm (no hub host started).
- Given any session where `steer.takeOver` is false, then neither the header nor the session menu offers the action.

## Implementation Notes

- `SteerCapabilities.takeOver` is optional on the wire and set to false in every non-plugin branch; `RegistryRoute.pinned` is present only when true. `commitApplied` split out of `applyAndCommit` (`sink.ts`) so the dead-PID fallback (`ClaudeSessions.endDeadPlugin`) commits through the normal sink.
- The web dropped `onDone` navigation after review: `useTakeOverRequest` strips `?takeover=1` on mount instead; the continued session keeps its id, so the open page stays correct.
- `docs/decisions.md` records the AD-42 amendment; the arch-epic file itself was not edited.

## Plan Change Log

## Review Triage Log

### 2026-12-07 — Review pass
- verdicts: 4 findings — high 0, medium 2, low 2, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` `take-over.ts` `failed()`: a failed `activity` call was reported as `channel_failed {stage:release}` and a `failing` route as `channel_failed refused` instead of `unsupported release_not_offered` — fixed: `failing` → 422 `release_not_offered` for both calls; other `activity` failures → 502 `channel_failed {stage:"release", reason:"activity"}`, no release sent; tests added.
  - `[medium]` `[patch]` concurrency: `inProgress` unused; once the roster went not-live mid take-over, a second `takeOver` or plain continue could start a host and the first request failed with `session_live` — fixed: launcher refuses 409 `channel_busy {reason:"take_over_in_progress"}` at the start of `continue` and in the final synchronous guard (the take-over's own call exempt); test added in `test/api/continue.test.ts`.
  - `[low]` `[reject]` `entryPid` sees admitted entries only, so a leftover entry file whose CLI PID is dead does not block the continue — not a second-writer risk (a dead PID writes nothing, and Swttch's own liveness check treats such an entry as no holder, which the launcher's `registryListed` guard mirrors); catching it would mean reading raw entry files outside the admission rule.
  - `[low]` `[patch]` `?takeover=1` stayed in the URL after Cancel or a failure and reopened the confirm step on return/reload — fixed: `useTakeOverRequest` reads it once and strips it with `navigate(path, {replace:true})`; render tests added.

## Design Notes

- Option on `sessions.continue`, not a new command: the outcome (a continued hub session) and the accepted result are the same, so clients reuse one call and the launcher keeps one guard. Text stays required: a continue is accepted only once the first turn starts (AD-42), so the confirm step asks for the first message.
- Reuse existing codes with `details` (`channel_busy`, `unsupported`, `channel_failed {stage}`) instead of new ones: contract stays additive and the web already maps codes.
- Exit check order: `release` 2xx → poll `isAlive(entry.pid)` and registry rescan until both clear → wait for roster `live:false` (hooks/poll usually deliver it; dead-PID fallback after 3 s) → `launcher.continue` path with its unchanged final synchronous guard.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check && npm test` -- expected: all pass.
- `npm run e2e` -- expected: gate passes.
- `AGENT_HUB_E2E=1 npx vitest run --no-file-parallelism e2e/src/continue-in-hub.e2e.test.ts e2e/src/swttch-holder.e2e.test.ts e2e/src/swttch.e2e.test.ts e2e/src/continue.e2e.test.ts` -- expected: pass with real `claude` (haiku); afterwards no stray `claude`/`agent-hub-host` of the test homes and nothing new under `~/.claude-code-gui/cli-registry`.

## Auto Run Result

Status: built

**Summary.** "Continue in hub" for a PhpStorm-held session: `sessions.continue` takes an optional `takeOver: true`. For an idle plugin-held session on a pinned Swttch (0.39.x, full action list) the core asks the route's `activity` and then `release {interrupt:false}`. It confirms the plugin's CLI PID is dead, no admitted registry entry lists the session and the roster shows it not live (dead-PID fallback after 3 s). Then it runs the unchanged continue path, whose host announces itself to Swttch (part 1). The additive `steer.takeOver` drives the web action "Продовжити в хабі" (confirm step with first message, progress, Ukrainian errors with code) in the conversation header and session rows, desktop and `/m/`. Only existing error codes are used: `channel_busy`, `unsupported`, `channel_failed {stage}`.

**Files.** Contract: `commands.ts`, `steer.ts`, `schema/v1.json`. Core: new `control/take-over.ts`; `launcher.ts` (take-over phase, in-progress guard), `message-router.ts` (flag), `swttch/control.ts` (`activity`, `release`), `swttch/registry.ts` (pin check, 30 s release timeout, `entryPid`, route `pinned`), `sessions.ts` (`endDeadPlugin`), `sink.ts` (`commitApplied`), `signals.ts`, `api/steer-commands.ts`, `main.ts`. Web: new `components/TakeOverControl.tsx`; `api/sessions.ts`, `ConversationPage.tsx`, `PhoneConversation.tsx`, `SessionRow.tsx`, `PhoneSessions.tsx`, `continueFailure.ts`, `i18n/uk.ts`, CSS. Tests: `take-over.test.ts`, `TakeOverControl.test.tsx`, plus extensions of the control, registry, router, roster, continue and phone tests. Gated `e2e/src/continue-in-hub.e2e.test.ts`. Docs: `docs/decisions.md`, `docs/backlog.md`, `spikes/fb7-probe/README.md`.

**Review.** One quick pass found 4 findings (medium 2, low 2). Three were patched: medium 2, low 1. One low was rejected: `entryPid` sees only admitted entries, and a leftover entry whose PID is dead is not a writer. Nothing was deferred. Follow-up review recommended: true by the workflow rule (two mediums patched); the unverified risk is the launcher's new in-progress guard interacting with the final synchronous holder step. AGENTS.md allows a second pass only after a high fix, so the orchestrator decides.

**Verification** (after the patches):
- `npm run build`, `npm run typecheck`, `npx biome check .` (561 files) and `npm run contract:check` (schema unchanged) pass.
- `npm test`: 1999 passed, 61 skipped, 0 failed.
- `AGENT_HUB_E2E=1 npx vitest run --no-file-parallelism` over continue-in-hub, swttch-holder, swttch and continue: 4 files, 7 tests pass.
- `npm run e2e`: 54 passed, 0 failed, 610 s.
- No stray hosts were left. `~/.claude-code-gui/cli-registry` is unchanged.

**Residual risks.**
- Not run against real PhpStorm/Swttch, only a fake 0.39.4 route around a real `claude -p` CLI. It is unverified that real Swttch's `release` answers before or after its CLI exits; the exit wait covers both.
- If a later continue pre-check fails after a successful release, the session stays asleep, and a plain continue works.
- A dead-PID leftover registry file does not block the continue.
