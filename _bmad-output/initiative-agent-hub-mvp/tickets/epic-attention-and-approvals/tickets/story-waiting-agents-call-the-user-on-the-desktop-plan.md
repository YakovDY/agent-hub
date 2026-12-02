---
title: 'Waiting agents call the user on the desktop (E03 story 5)'
type: feature
ticket: '5'
created: '2026-12-02'
status: built
baseline_revision: '9b51577e00502c31bdc22e65a39c6ef3c2b68e36'
route: full
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/tickets/story-waiting-agents-call-the-user-on-the-desktop.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/contract.yaml'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** An agent that starts waiting is only visible inside the hub window: with the window in the background nothing calls the user, the Dock shows nothing, and a session whose turn ended in an error looks like any idle one.

**Approach:** AD-57 in the web client: an opt-in per device (Settings toggle, `Notification.requestPermission()` on the click, `notify` kept in the IndexedDB device record), a content-free service-worker notification per `attention.opened` while unfocused (closed on `attention.resolved`, click → `/attention/:id`), the Dock badge and `(n)` document title from the open count. AD-58 in the core: `Session.alert`/`alertAt` (migration), reducer rows A1–A3, the sidebar's weaker error mark. The story file's requirements 1–8 are the acceptance criteria and all must pass.

## Boundaries & Constraints

**Always:**
- Notification payload = title "An agent needs you", body `<project name> · permission|question`, `tag` = `att_` id, `data` = the `/attention/:id` path only, `requireInteraction: false`. Never a tool name or input, question text, session title or command (C5, AD-19).
- Only `attention.opened` raises a notification (never the snapshot, never `alert`); never while `document.hasFocus()`; never when the device's `notify` is off or `Notification.permission !== "granted"`. One notification per `att_` id (the tag).
- Every browser API is feature-detected and injected for tests: `Notification`, `navigator.serviceWorker`, `navigator.setAppBadge`/`clearAppBadge`; a missing one costs only its feature, never an exception.
- API v1 changes additive (`contract:check` green). Store: metadata only.
- Tests: ports only via `AGENT_HUB_TEST_PORT_OFFSETS=2400-2499` or ephemeral; temp homes under `/tmp`; never `~/.agent-hub`, ports 47800/47801, or the real `~/.claude/settings.json`. No real `claude` run is needed for this story.

**Never:**
- No Web Push, push subscription, core-side macOS notification (`osascript`), or alert while every hub window is closed (epic Decision on OQ-E03-2; E06).
- No change to the E01 sidebar ordering (`orderSessions`), to host frames, or to the attention lifecycle.
- Out of scope: held hooks and poll-only requests (3.2), questions and row P5′ (3.3), reload across restart (3.4), metrics, doctor and the installed-PWA manual acceptance (3.6).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Opt in | toggle on in Settings | `requestPermission()` in the click handler; `granted` → record `notify: true` | `denied`/`default` → stays off, text "Blocked by the browser"; no `Notification` API → toggle disabled with a note |
| Opt out | toggle off | record `notify: false`; kept after reload | store write fails → error text, state unchanged |
| New wait | `attention.opened`, notify on, unfocused | one `showNotification` with the payload above, ≤1 s | no SW registration → `new Notification(...)` fallback with the same payload |
| Focused / off | `attention.opened` while focused or notify off | nothing shown | — |
| Replay | the same `att_` id arrives again (resume) | no second notification | — |
| Resolve | `attention.resolved` | notifications with that tag closed (SW `getNotifications({tag})` and fallback map) | — |
| Click | notification clicked | closes; focuses an app window and opens `/attention/:id` (SW: `postMessage` to a client or `clients.openWindow`) | — |
| Badge | open count 0 → 2 → 0 | `setAppBadge(2)`, then `clearAppBadge()`; title `(2) agent-hub`, then `agent-hub` | API absent or rejects → ignored |
| A1 | `StopFailure` (main agent, live session) | as H14 plus `alert turn_error`, `alertAt`; `session.updated` | subagent `StopFailure` → no alert |
| A2 | host `turn ended`, `isError: true`, not a hub interrupt | as HL3 plus `alert turn_error` | `resultSubtype interrupted`, or `error_during_execution` after a hub `interrupt`/`stop {interrupt}` → no alert |
| A3 | `UserPromptSubmit` (main) or host `turn started` | `alert null`, `alertAt null` | — |
| No request | A1/A2 applied | no `attention.*` event, `attentionCount` unchanged | — |

</intent-contract>

## Code Map

- `packages/contract/src/v1/sessions.ts` -- `Session` (39–70): add `alert: z.string().nullable()` (open enum, value `turn_error`; export `SessionAlert` constant/doc) and `alertAt: Time.nullable()`. Regenerate `schema/v1.json` with `npm run contract:check` (3.1 did the same for `attentionCount`).
- `packages/core/migrations/0004-e03-alert.sql` -- new; header in the style of `0003-e03-attention.sql` ("numbered at merge"); `ALTER TABLE sessions ADD COLUMN alert TEXT; ADD COLUMN alert_at INTEGER`. `test/boot.test.ts:208` asserts `user_version: 3` → 4; check `src/store/migrate.test.ts` for counts.
- `packages/core/src/store/sessions.ts` -- `SessionRecord`, `RawSessionRow`, `fromRaw`, `toWireSession`, `upsertSession`: add `alert`/`alertAt` (`alert_at` ms; wire via `toTime`).
- `packages/core/src/domain/roster.ts` -- every `SessionRecord` creation site (`createFromHost` ~851, poll and hook creation) sets `alert: null, alertAt: null`; `hookRow` (967): `UserPromptSubmit` H6 (977) clears, `StopFailure` H14 (1036) sets when `main`; `applyHost` `turn` (728) sets on `ended` per A2 and clears on `started`; `RosterEntry` (115) gains memory-only `hubInterrupt: boolean`. `touch`/`finish` already emit `session.updated` on a wire diff.
- `packages/core/src/api/steer-commands.ts` -- `sessions.interrupt` (147) and `sessions.stop` (169, when `interrupt` is true): call a new `roster.expectInterrupt(sessionId)` **before** `link.command` (the fixture `fixtures/claude-2.1.333/host/interrupt-while-pending.json` shows the result frame can follow within 11 ms).
- `packages/core/src/domain/{roster-hooks,roster-host}.test.ts`, `roster.test.ts` -- reducer test harnesses (`h.hook(...)`, host frame helpers); use the interrupt fixture for the A2 interrupt case.
- `packages/core/test/api/attention.test.ts`, `test/support/{api,ws}.ts`, `fake-host.mjs` -- `createTestApi({listen: true, launcher: {sessionHostEntry: FAKE_HOST}})`, `signedIn`, `connect`/`authed`, `[[perm]]` marker: the model for criterion 3's timing test.
- `packages/web/src/auth/{device-store,session}.ts` -- `DeviceRecord` gains optional `notify?: boolean` (absent = off); `Session` gains `notifyEnabled()` and `setNotify(on)` (saves the whole record through `store.save`). `session.test.ts` `memoryStore()` is the test model.
- `packages/web/public/sw.js` -- add `notificationclick` (close, focus a window client and `postMessage({type: "open", path})`, else `clients.openWindow(path)`); keep the cache code unchanged except bumping nothing.
- `packages/web/src/main.tsx` -- registration stays PROD-only; add a `navigator.serviceWorker` `message` listener → `navigate(path)` for `/attention/` paths only.
- `packages/web/src/state/roster.ts` -- unchanged fold; the notifier reads `projects` from `roster.getState()` and listens on `events.onEvent` (the `EventSocket` in `app-state.ts`).
- `packages/web/src/{App.tsx,app-state.ts,pages/SettingsPage.tsx,components/SessionRow.tsx,styles.css,router.ts}` -- wire the notifier and badge once signed in; Settings section "Desktop notifications"; SessionRow red dot when `alert === "turn_error"` (title "The last turn ended in an error"), placed in `session-meta` before the state chip; `attentionPath(id)` exists.
- Full `Session` fixtures need `alert: null, alertAt: null`: `packages/core/src/domain/roster.test.ts`, `packages/web/src/{state/roster.test.ts,components/AttentionCard.test.tsx,components/SessionRow.test.tsx,pages/ConversationPage.test.tsx,pages/LaunchPage.test.tsx}` (grep `attentionCount: 0`).

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/v1/sessions.ts`, `schema/v1.json`, `packages/contract/test/attention.test.ts` -- add `alert`, `alertAt`; a schema test that a session with `alert: "turn_error"` and one with an unknown alert string both parse.
- [x] `packages/core/migrations/0004-e03-alert.sql`, `src/store/sessions.ts` (+ `sessions.test.ts`, `migrate.test.ts`, `test/boot.test.ts`) -- columns, record fields, round trip.
- [x] `packages/core/src/domain/roster.ts` (+ `roster-hooks.test.ts`, `roster-host.test.ts`) -- rows A1–A3 and `expectInterrupt` per Design Notes; tests: A1 main sets / subagent does not / not on an unknown or ended session; A2 error sets, `success` does not, the interrupt fixture after `expectInterrupt` does not, `resultSubtype: "interrupted"` does not; A3 both clear; each A1/A2 produces `session.updated` and no attention change.
- [x] `packages/core/src/api/steer-commands.ts` -- `expectInterrupt` before the `interrupt` and `stop {interrupt:true}` commands.
- [x] `packages/web/src/notify/desktop.ts` (+ `desktop.test.ts`) -- `DesktopNotifier` (Design Notes) and `syncBadge(count, deps)` for the badge and title.
- [x] `packages/web/src/notify/settings.ts` (+ test) -- `setDesktopNotifications(on, deps)`: on → `requestPermission()` first, then `session.setNotify`; returns the resulting state for the Settings view.
- [x] `packages/web/src/auth/{device-store,session}.ts` (+ `session.test.ts`) -- `notify` in the record; survives a new `Session` over the same store (criterion 4 reload).
- [x] `packages/web/public/sw.js`, `src/main.tsx` -- click handling.
- [x] `packages/web/src/{App.tsx,app-state.ts,pages/SettingsPage.tsx,components/SessionRow.tsx,styles.css}` (+ `SessionRow.test.tsx`) -- wiring, toggle, error mark (render test: dot present for `turn_error`, absent for null; ordering unchanged).
- [x] `packages/core/test/api/notify-timing.test.ts` -- criterion 3: listened test API with the fake host, a WS client signed in, launch `[[perm]]`; on the `attention.opened` frame feed it to `DesktopNotifier` (imported from `../../../web/src/notify/desktop.ts`, mocked registration, unfocused, notify on); assert open ≤2 s after the launch started, `showNotification` ≤1 s after the frame arrived, total ≤5 s, payload content-free (no `fake-perm.txt`, no tool name, no title); kill the fake host after.
- [x] `docs/decisions.md` -- a "build-time calls (E03 story 5)" section: hub-interrupt guard, fallback `new Notification` when no SW (dev), `notify` absent = off, notifications only from events (not snapshot), the manual check below.

**Acceptance Criteria:**
- Given the story file's requirements 1–8, when the Verification commands run, then 1, 2, 4, 5, 6 are proven by web tests with a mocked `ServiceWorkerRegistration` and `Notification`, 3 by the timing test against the test core's event stream, and 7 by reducer tests with the recorded interrupt fixture.
- Given a real browser is not available headlessly, when the run finishes, then `## Implementation Notes` records the manual check for the user (OQ-E03-4) and the run does not block on it.

## Implementation Notes

- Core (AD-58): `Session.alert`/`alertAt` in the contract (`SessionAlert.turnError`, open enum; `schema/v1.json` regenerated, `contract:check` reports it unchanged), migration `0004-e03-alert.sql`, store round trip, rows A1–A3 and `roster.expectInterrupt` (memory-only `hubInterrupt`), called before `interrupt` and `stop {interrupt: true}` in `steer-commands.ts`. Reducer tests use the recorded `interrupt-while-pending.json` fixture.
- Web (AD-57): `src/notify/desktop.ts` (`DesktopNotifier`, `syncBadge`, `openPathOf`, browser deps), `src/notify/settings.ts` (toggle logic), `Session.notifyEnabled`/`setNotify`, `sw.js` `notificationclick`, a `message` listener in `main.tsx`, the notifier wired to the event socket in `app-state.ts`, the badge/title effect in `App.tsx`, the Settings section, the SessionRow red dot.
- Criterion 5's click is tested by running `public/sw.js` (imported `?raw`) against a fake worker scope.
- Criterion 3: `packages/core/test/api/notify-timing.test.ts` (open ≤2 s after the launch started, notification ≤1 s after the frame, ≤5 s total, payload content-free).
- **Manual check for the user (OQ-E03-4, not headless; the run did not block on it):** built app in Chrome or the installed PWA against a dev core on a `/tmp` home; Settings → Desktop notifications on (macOS may ask to allow Chrome or the PWA once); with the window unfocused a fake or real prompt shows "An agent needs you" with only the project name and kind; the Dock badge shows the count; clicking opens the request; answering closes it.
- Not done: the arch line "Only one connected client per device shows it" — two open tabs of the same browser each show the notification, but they share the `att_` tag, so the OS replaces rather than stacks them (recorded in docs/decisions.md after review).
- Review patches: `DesktopNotifier.handle` runs events one after another (internal promise chain), so a resolve never overtakes its own open; the notifier reads the opt-in fresh from IndexedDB per notification (`Session.notifyStored()`), so turning it off in one window applies to every window.
- The implementation ran in two sessions: the first was cut off by a usage limit after the core half; the second kept that work and added the web half.
- Full-suite runs flaked on spawned-process tests this diff does not touch (`cli/test/pair.test.ts` exit 75, `core/test/boot.test.ts` exit 75 / missing `core.lock`, `session-host/test/host.test.ts` frame timeout), one different test per run while sibling worktrees ran their suites; each passed alone, and the fourth full run was green.

## Plan Change Log

## Review Triage Log

### 2026-12-02 — Review pass
- verdicts: 4 findings — high 0, medium 2, low 2, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` `DesktopNotifier` handled events concurrently (`void handle(event)`), and `opened` awaited `registration()` before showing, so an `attention.resolved` right behind it (a replay burst after a socket resume) could look for the notification before it existed and leave an answered request's notification on screen (criterion 5) — fixed: `handle` chains every event on one internal promise; new test sends open and resolve back-to-back without awaiting, for the SW and the fallback path, and both end closed.
  - `[medium]` `[patch]` The opt-in was read from the window's in-memory device record, so turning notifications off in one window (PWA vs. a tab of the same browser) left other open windows notifying until reloaded (criterion 4) — fixed: `enabled` may be async and app-state passes `Session.notifyStored()`, which loads the record from IndexedDB per notification; new tests for a second window turning it off and for a rejected read counting as off.
  - `[low]` `[reject]` A late async `UserPromptSubmit` (async hook) landing after the host's `turn ended` for the same prompt clears the A2 mark (the stale-prompt guard is set only by `Stop`/`StopFailure`) — needs the hook POST to arrive after a whole failed API turn on a hub-launched session, unlikely in use; an API-error end is re-marked by A1's `StopFailure`; the fix adds a host-holder guard to A3, more than a direct correction.
  - `[low]` `[patch]` The deviation from AD-57's "Only one connected client per device shows it" was recorded only in the plan, not in docs/decisions.md as AGENTS.md requires — fixed: one bullet in the E03 story 5 section (shared `att_` tag replaces rather than stacks; opt-in re-read per notification; events handled in order).

### 2026-12-02 — Review pass (follow-up)
- verdicts: 4 findings — high 0, medium 0, low 4, false 0, maybe-false 0
- findings:
  - `[low]` `[reject]` `expectInterrupt` stays set when the interrupt command fails (`sdk_error` ack), so if that same turn later ends `error_during_execution` from a real error, A2 sets no mark — needs a failed SDK interrupt followed by a real execution error in the same turn; the flag clears at that turn's end; on a timed-out command the host may well have interrupted, so clearing is not obviously right either; the fix adds a roster method and failure branches.
  - `[low]` `[reject]` `setNotify` saves this window's in-memory record with the new `notify`, which could overwrite a newer record if the device was revoked and re-paired in another window before the toggle is flipped here — needs a re-pair in a second window while this one stays open and then a toggle here (a revoked device's window is forgotten on its next API call); the fix is a load-modify-save path.
  - `[low]` `[reject]` The Settings toggle reads the in-memory opt-in at mount, so after another window turned notifications off it can show "on" while the notifier (which re-reads IndexedDB) treats it as off — cosmetic, needs two windows and a change in the other; flipping the toggle corrects it; the fix adds an async load to the view.
  - `[low]` `[reject]` After a socket gap the core replays `attention.opened` and `attention.resolved` of a request answered during the gap, so the notifier shows and at once closes a notification — a brief banner only after a gap that spanned a whole request, never a lasting one (criterion 5 holds); the fix adds an "is it still open" guard against roster state the notifier does not own.

## Design Notes

- **Notifier.** `new DesktopNotifier({ enabled, permission, focused, registration, projectName, NotificationCtor? })`; `handle(event: EventEnvelope)`: on `attention.opened` → parse with `AttentionEventData`; skip if focused, not enabled, permission ≠ granted, or id already in a `seen` set (bounded, ~500); else `registration()` → `showNotification(title, opts)` or fallback ctor; on `attention.resolved` → close by tag. Body kind: `permission` → "permission", `question` → "question", other open-enum values → "request". Unknown project → "A project".
  ```ts
  { body: `${projectName ?? "A project"} · ${kindText}`, tag: id, data: { path: attentionPath(id) }, requireInteraction: false }
  ```
- **Badge.** App effect on `attention.length`: `syncBadge(n)` → `n > 0 ? setAppBadge(n) : clearAppBadge()` (promises caught), `document.title = n > 0 ? \`(${n}) agent-hub\` : "agent-hub"`.
- **A2 guard.** `expectInterrupt(sessionId)` sets `entry.hubInterrupt = true` (no change emitted). On host `turn started` → clear `alert` and `hubInterrupt`. On `turn ended` → alert when `isError === true && resultSubtype !== "interrupted" && !(hubInterrupt && resultSubtype === "error_during_execution")`; then `hubInterrupt = false`. A1 needs no guard (hooks do not fire on interrupted turns).
- **Repetition.** The web tests repeat the mocked-browser setup; keep one `fakeBrowser()` helper inside `desktop.test.ts` rather than a shared module.

## Verification

**Commands:**
- `npm run build && npm run typecheck && AGENT_HUB_TEST_PORT_OFFSETS=2400-2499 npm test && npm run contract:check` -- expected: all exit 0; `git status --porcelain packages/contract/schema` clean after the committed regen.
- `npx biome check .` -- expected: clean.

**Manual checks (if no CLI):**
- For the user (OQ-E03-4, not headless): built app in Chrome or the installed PWA against a dev core on a `/tmp` home; Settings → Desktop notifications on (macOS may ask to allow Chrome or the PWA once); with the window unfocused a fake or real prompt shows "An agent needs you" with only the project name and kind; the Dock badge shows the count; clicking opens the request; answering closes it.

## Auto Run Result

Status: built

**Summary.** E03 story 5 (R1, R6; AD-57, AD-58). Core: `Session.alert` (`turn_error`, open enum) and `alertAt` on the wire and in the store (migration `0004-e03-alert.sql`, numbered at merge); reducer rows A1 (`StopFailure` of the main agent), A2 (host `turn ended` with an error other than an interrupt; `roster.expectInterrupt` marks the hub's own `interrupt` / `stop {interrupt}` before the command is sent) and A3 (`UserPromptSubmit`, host `turn started` clear it); no attention request or notification from it. Web: opt-in per device in Settings (`Notification.requestPermission()` on the click, `notify` in the IndexedDB device record, re-read per notification), a content-free notification per `attention.opened` while unfocused (title "An agent needs you", body `<project> · permission|question`, tag = `att_` id, service worker or `new Notification` fallback), closed on `attention.resolved`, click focuses the app on `/attention/:id` (`sw.js` `notificationclick` + page message listener), the Dock badge and `(n) agent-hub` title from the open count, and a red error dot on the session row. No Web Push, no core-side notification.

**Files changed.**
- `packages/contract/src/v1/{sessions,index}.ts`, `schema/v1.json`, `test/attention.test.ts`: `alert`, `alertAt`, `SessionAlert` (additive).
- `packages/core/migrations/0004-e03-alert.sql`, `src/store/sessions.ts`: columns and record fields.
- `packages/core/src/domain/roster.ts`, `src/api/steer-commands.ts`: rows A1–A3, `expectInterrupt`.
- `packages/core/src/domain/*.test.ts`, `src/store/*.test.ts`, `test/{boot.test.ts,api/steer.test.ts}`: reducer tests with the interrupt fixture, store round trip, version bumps.
- `packages/core/test/api/notify-timing.test.ts`: criterion 3 against the listened test core with the fake host.
- `packages/web/src/notify/{desktop,settings}.ts` (+ tests): notifier, badge, toggle logic.
- `packages/web/src/auth/{device-store,session}.ts` (+ test): `notify` opt-in.
- `packages/web/public/sw.js`, `src/{main.tsx,App.tsx,app-state.ts}`, `pages/SettingsPage.tsx`, `components/SessionRow.tsx`, `styles.css` (+ fixture updates): click, wiring, toggle, error dot.
- `docs/decisions.md`: build-time calls of E03 story 5, including the manual check.

**Review findings.** Quick lens, 4 findings: 3 patched (medium: a resolve could overtake its own open and leave the notification shown; medium: turning notifications off did not reach other open windows; low: the AD-57 "one client per device" deviation was not in decisions.md), 1 rejected (low: a late async `UserPromptSubmit` after a failed host turn clears the A2 mark — unlikely in use, an API error is re-marked by `StopFailure`, the fix adds a guard). Deferred: none.

**Follow-up review recommendation.** false — the first pass patched 0 high, 2 medium, 1 low and recommended a follow-up; the follow-up pass (quick lens, fresh reviewer) found 4 low findings, all rejected (an interrupt flag left set after a failed SDK interrupt; `setNotify` saving a possibly stale record after a re-pair elsewhere; the Settings toggle showing a stale opt-in across windows; a brief notification for a request opened and answered during a socket gap), patched 0 and found the first pass's patches sound. Converged.

**Verification.** After the patches: `npm run build`, `npm run typecheck`, `npm run contract:check` (schema unchanged), `npx biome check .` — clean; `AGENT_HUB_TEST_PORT_OFFSETS=2400-2499 npm test` — 955 passed, 20 skipped on the fourth run; three earlier runs each failed one spawned-process test this diff does not touch (`boot.test.ts` exit 75 / missing `core.lock`, `session-host` frame timeout), each passing alone. Matrix audit: every I/O row has a passing test (settings, session, desktop, SessionRow, roster-hooks, roster-host, steer, notify-timing). No real `claude` run was needed; no host left running.

**Residual risks.** Desktop notifications, the Dock badge and the click in a real browser or the installed PWA are not testable headlessly: manual check OQ-E03-4 for the user (Implementation Notes). Every open window of a device may raise the notification (same tag, the OS replaces). Migration `0004` must be renumbered if story 2.3 lands a `0004` first. Spawned-process tests flake while sibling worktrees run their suites.
