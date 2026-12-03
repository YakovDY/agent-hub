---
title: 'Use the hub from the phone'
type: feature
ticket: '2'
created: '2026-12-03'
status: built
baseline_revision: 'a0bf5ac8034d7c82385b6ef9b555670f62306835'
route: full
route_source: pinned
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/tickets/story-use-the-hub-from-the-phone.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The hub's web client has only the desktop sidebar layout and one manifest; on a phone there is no installable app, no one-column view of attention and sessions, and a dropped mobile link looks live and can let the user answer from a stale screen.

**Approach:** Add the `/m/` phone entry of the same client (AD-73): its own HTML entry and manifest, a one-column layout with Attention / Sessions / Settings tabs, a conversation view and a one-request view, a phone pairing page that sends `formFactor: phone`, and the AD-77 link health (ping on visible/online, "Hub unreachable" banner, answers disabled while not live, answer resent with the same `commandId` after reconnect). Everything reuses the existing stores, API client and components; the core does not change.

## Boundaries & Constraints

**Always:** layout chosen by path (`/m` or `/m/…`), never by width; same stores (`roster`, `events`, `session`), API client and components (`AttentionRequest`/`AttentionCard` incl. the 3.3 question form, E02 conversation renderer, `SteerControls`, `DevicesList`); same English strings style as desktop; touch targets ≥44 px in the phone layout; CSP-clean build (no inline script, no `eval`; `csp:scan` passes); additive props only on shared components, defaults keep desktop behaviour identical.

**Never:** change the desktop layout or its 720 px collapse; change AD-48 renderer rules; change core routes or the contract (story 1 already accepts `formFactor`); push, VAPID, `push` handler or alerts toggle (story 6.3); translation (FB-1); FB-3/FB-4 conversation changes; launch, history, artifacts or metrics pages inside `/m/` (they are a link to the desktop layout); resending `sessions.interrupt` or `sessions.sendMessage` after a reconnect (only `attention.answer` is resent).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Phone entry | GET `/m/` | `dist/m/index.html` links `/m/manifest.webmanifest`, title "agent-hub mobile" | Deep link `/m/s/x` gets the root shell from the core; `main.tsx` swaps the manifest link and title at start |
| Unpaired phone | device not paired, path `/m/...` | redirect to `/m/pair`; Pair sends `formFactor: "phone"`, then `/m/` | Pair errors shown as on `/pair` |
| Link silent | 60 s without a frame | banner "Hub unreachable — last update <local time>", answer buttons disabled | — |
| Back to foreground | `visibilitychange` → visible, or `online` | `events.checkNow()`: ping now if open (grace timer → redial), or redial now if waiting on backoff | Stopped/idle socket: no-op |
| Approve during drop | `attention.answer` fails with `NetworkError` | wait until the socket is live with a frame after the failure (≤120 s), resend with the same `commandId`; core acts once | Timeout → the card's usual "The core is not reachable." error |
| Request gone | resend answered `already_resolved` | card shows the existing resolved text/error | as today |

</intent-contract>

## Code Map

- `packages/web/index.html`, `packages/web/vite.config.ts` -- one entry today; add `m/index.html` as a second build input (same `/src/main.tsx`).
- `packages/web/public/manifest.webmanifest` -- desktop manifest; gains `"id": "/"` (scope already `/`).
- `packages/web/public/sw.js` -- shell cache `agent-hub-shell-v1`, navigations cached under `/`; must also cache `/m/` shell and fall back per entry. No `push` handler (6.3).
- `packages/core/src/api/server.ts:195-238` -- read-only: fastify-static `index: ["index.html"]` serves `dist/m/index.html` for `/m/`; unknown extension-less paths get root `index.html`; `NO_CACHE_FILES` matches by basename so `m/index.html` and `m/manifest.webmanifest` are `no-cache` already.
- `packages/web/src/main.tsx`, `App.tsx`, `router.ts` -- desktop shell and History router (`usePath`, `navigate`, `linkTo`); App's unpaired redirect goes to `/pair`.
- `packages/web/src/app-state.ts` -- singletons `events` (EventSocket), `roster`, `desktopNotifier`.
- `packages/web/src/api/events.ts` -- `EventSocket`: `STALE_AFTER_MS` 60 s → `stale` + ping, `STALE_GRACE_MS` 10 s → redial with backoff; `getStatus`, `subscribeStatus`.
- `packages/web/src/state/roster.ts` -- `RosterState.phase`, `banner`, `attention` (oldest first), `sessions`, `projects`.
- `packages/web/src/api/client.ts:97-128` -- `newCommandId`, `sendCommand` (2 immediate resends with the same id on `NetworkError`), `NetworkError`.
- `packages/web/src/api/attention.ts` -- `answerAttention(token, request)`; add optional `commandId`.
- `packages/web/src/components/AttentionRequest.tsx` -- live card used by `/attention/:id` and `PinnedRequests`; `AttentionCard` disables every control on `busy`.
- `packages/web/src/pages/AttentionPage.tsx` -- `AttentionList` (summary rows, oldest first, desktop hrefs).
- `packages/web/src/components/SessionRow.tsx` -- reuse `orderSessions`, `sessionLabel`, `relativeSince`, `useNow`; `Session.attentionCount`, `waitingFor`, `state` drive the badge/status. Do not reuse `SessionRow` itself (desktop remove/subagent controls).
- `packages/web/src/pages/ConversationPage.tsx:471-554` -- `ConversationPanel` builds a `ConversationStore`; exported `ConversationStatus`, `ConversationItems`, `PinnedRequests` (`renderRequest` prop), `SteerControls`, `panelControls`, `SessionWarning` use.
- `packages/web/src/pages/PairPage.tsx` -- `/pair`; `session.pair(code, name, formFactor?)` already supports `formFactor`.
- `packages/web/src/pages/SettingsPage.tsx` -- reuse `DevicesList`, `deviceKindLabel`.
- `packages/web/scripts/csp-scan.ts` -- walks all of `dist/` (covers `dist/m/index.html`).
- Tests: vitest, no DOM; components are tested with `renderToStaticMarkup` (see `ConversationPage.test.tsx`, `AttentionCard.test.tsx`), sockets with `src/testing/fake-socket.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/web/m/index.html`, `packages/web/vite.config.ts` -- copy of `index.html` with `<link rel="manifest" href="/m/manifest.webmanifest">` and `<title>agent-hub mobile</title>`; vite multi-page input `{ main: index.html, m: m/index.html }` -- installable separate entry (R1).
- [x] `packages/web/public/m/manifest.webmanifest`, `packages/web/public/manifest.webmanifest` -- phone manifest: `id`/`start_url`/`scope` `/m/`, `display: standalone`, `name: "agent-hub mobile"`, `short_name: "Hub mobile"`, same colours and the 192/512/maskable icons; desktop adds `"id": "/"`.
- [x] `packages/web/public/sw.js` -- cache name `agent-hub-shell-v2`; `SHELL` adds `/m/` and `/m/manifest.webmanifest`; navigations under `/m` are stored as and fall back to `/m/`, others to `/` -- one SW serves both apps offline.
- [x] `packages/web/src/phone/routes.ts` -- `isPhonePath(path)`, `parsePhonePath(path)` → `attention` (`/m`, `/m/`), `sessions` (`/m/sessions`), `settings`, `pair`, `{session, sessionId}` (`/m/s/:id`), `{request, attentionId}` (`/m/a/:id`), else `attention`; builders `phoneSessionPath`, `phoneAttentionPath`; `applyPhoneHead(doc)` sets the manifest link href and title.
- [x] `packages/web/src/Root.tsx`, `packages/web/src/main.tsx` -- `Root` renders `PhoneApp` when `isPhonePath(usePath())`, else `App`; `main.tsx` renders `Root` and calls `applyPhoneHead(document)` at start on a phone path.
- [x] `packages/web/src/api/events.ts` -- additive: `getLastFrameAt(): number | null` (time of the last frame, set in `onMessage`), `checkNow()` (live/stale and open: send `ping`, arm the grace timer to redial if not already armed; `reconnecting` with a pending backoff timer: clear it and connect now; otherwise no-op); injectable `now` option.
- [x] `packages/web/src/phone/link-health.ts` -- `watchLink({socket, target})` adds `visibilitychange` (only when `document.visibilityState === "visible"`) and `online` listeners calling `socket.checkNow()`, returns a remover; `linkView(status, phase, lastFrameAt)` → `{ live, banner }` (`live` iff socket `live` and roster `live`; banner "Hub unreachable — last update <toLocaleTimeString>" once a frame was ever seen, else "Connecting to the hub…"); `waitForLink(socket, since, {timeoutMs=120000, pollMs=500})` → `true` when status `live` and `getLastFrameAt() > since`, `false` on timeout; a `useLink()` hook over `events` + `roster`.
- [x] `packages/web/src/api/resend.ts`, `packages/web/src/api/attention.ts` -- `sendAcrossDrops(run: (commandId) => Promise<T>, waitForLink: (since) => Promise<boolean>, {rounds = 3, now})`: one `newCommandId()`, on `NetworkError` wait for the link then re-run with the same id, rethrow when the wait fails or rounds run out; `answerAttention` takes optional `commandId` passed to `sendCommand`.
- [x] `packages/web/src/components/AttentionRequest.tsx` -- additive props `linkDown?: boolean` (OR-ed into the card's `busy`) and `send?: <T>(run: (commandId: string) => Promise<T>) => Promise<T>` (default: run with a fresh id); the answer call goes through `send`.
- [x] `packages/web/src/pages/AttentionPage.tsx`, `packages/web/src/pages/ConversationPage.tsx` -- extract `useConversation(sessionId, agentId)` (store creation + start/stop + state) used by `ConversationPanel` unchanged in output; `SteerControls` gains `showInterrupt?: boolean` (default true).
- [x] `packages/web/src/pages/PairPage.tsx` -- additive props `formFactor?`, `home?` (default `/`), `defaultName?` (default "Mac sidebar"); export a pure `submitPairing({code, name, formFactor}, pair)` used by the form so the phone call is testable.
- [x] `packages/web/src/phone/PhoneApp.tsx`, `PhoneAttention.tsx`, `PhoneSessions.tsx`, `PhoneConversation.tsx` (lazy chunk), `PhoneSettings.tsx`, `phone.css` -- shell mirrors App's session states (unpaired → `/m/pair` with `PairPage formFactor="phone" home="/m/" defaultName="Phone"`), starts `roster`, mounts `watchLink`, shows the link banner, bottom tab bar Attention (n) / Sessions / Settings. Attention: open requests newest first, each a header (project colour, session label linking `/m/s/:id`, kind) over a live `AttentionRequest` with `linkDown` and `send = sendAcrossDrops`; `/m/a/:id` one such card. Sessions: every session grouped by nothing, ordered by `orderSessions`, with project colour bar, project name, status, waiting badge (`attentionCount`), row links to `/m/s/:id`. Conversation: header with back link, title and an Interrupt button (`steer.interrupt`), `ConversationStatus`, `ConversationItems`, `PinnedRequests` rendering the phone card, `SteerControls showInterrupt={false}`, and "Open in the desktop layout" (plain `<a href>` to `sessionPath`) for artifacts and history. Settings: device name, `DevicesList`, link state, links to `/` and `/settings` (pairing, launch, history, metrics). `phone.css`: one column, `max-width: 100%`, `overflow-wrap: anywhere`, `pre`/`code` scroll inside their box, `min-height: 44px; min-width: 44px` for buttons, inputs, tab links and row links under `.phone`, safe-area padding for the tab bar.
- [x] `packages/web/src/phone/*.test.ts(x)`, `packages/web/src/api/resend.test.ts`, `packages/web/src/api/events.test.ts` -- tests below.

**Acceptance Criteria:**
- Given the built client, when `dist/m/index.html` and both manifests are read, then the phone document links `/m/manifest.webmanifest`, the phone manifest has `id`/`scope`/`start_url` `/m/`, `display: standalone`, name "agent-hub mobile" and the three icons, the desktop manifest has `id: /` and `scope: /`, `sw.js` caches `/m/` and is the only service worker; `csp:scan` passes.
- Given a snapshot with two projects, one session waiting on a permission and one on a question, when the phone Attention and Sessions tabs render, then both requests appear newest first, every session appears with status, project colour and a waiting badge, and the phone markup uses no desktop `.split`/`.shell-wide` classes; a `phone.css` test asserts the ≥44 px rules and no fixed width above 358 px (the 390 px viewport minus gutters).
- Given the phone views, when approve, answer, send and interrupt are used, then they call `attention.answer`, `sessions.sendMessage`, `sessions.interrupt` through the same API functions as desktop (asserted with fakes), and the conversation and settings views link to the desktop layout.
- Given a fake socket, when 60 s pass without frames, then `linkView` shows the "Hub unreachable — last update" banner and the card renders with disabled buttons; when a visible/online event fires, a `ping` is sent at once (or a pending redial happens now); after `ready` the view is live again.
- Given an answer whose first send fails with `NetworkError`, when the link comes back, then it is resent with the same `commandId` exactly once more and the result is shown.
- Given `/m/pair#code=…`, when the phone pairs, then `submitPairing` calls pair with `formFactor: "phone"`, and the existing core test for `formFactor: phone` → `kind: phone` stays green.

## Implementation Notes

- Web client only; no core or contract change. `/m/` is served `dist/m/index.html` by fastify-static's `index`; deep links get the root shell and `applyPhoneHead` swaps the manifest link and title at start.
- `EventSocket` gained `getLastFrameAt()`, `checkNow()` and an injectable `now`; the stale grace timer moved into `armDeadTimer` (shared by the 60 s stale ping and `checkNow`).
- `ConversationPanel`'s store wiring moved into the exported `useConversation`, shared with `PhoneConversation`; desktop output unchanged.
- Shared components got additive props only: `AttentionRequest` (`linkDown`, `send`), `SteerControls` (`showInterrupt`), `PairPage` (`formFactor`, `home`, `defaultName`, exported `submitPairing`).
- Only `attention.answer` goes through `sendAcrossDrops`; message and interrupt are not resent after a reconnect (Design Notes).
- Orchestrator fix before review: `width: 100%` in `phone.css` excludes radio and checkbox inputs (the 3.3 question form).
- Layout overflow at 390 px is covered by CSS rules and a CSS test only (no browser, spike row 10); the user checks it on the phone in 6.4.

## Plan Change Log

## Review Triage Log

### 2026-12-03 — Review pass
- verdicts: 8 findings — high 1, medium 4, low 3, false 0, maybe-false 0
- status: all 8 fixed in "Apply 6.2 review fixes"
- findings:
  - `[high]` `[patch]` The fixed phone tab bar covers the sticky `.composer` on a long conversation, hiding Send/Stop — tab bar gets a fixed height and `.phone .composer` sticks above it. (fixed)
  - `[medium]` `[patch]` Inline nav links (request head, back links, desktop links) are under 44 px; `.phone a.attention-mark` matched nothing — `phone-link` class with a 44 px minimum on those anchors, dead selector dropped, CSS test extended. (fixed)
  - `[medium]` `[patch]` `sw.js` cached every `/m/…` navigation under `/m/`, so a deep link's desktop shell overwrote the phone shell — only `/m` and `/m/` responses are stored under `/m/`. (fixed)
  - `[low]` `[patch]` AC3 tests did not cover the desktop links from phone settings and conversation — static-render tests assert `/`, `/settings` and `sessionPath(id)`. Send/interrupt go through the same imported API functions (`sendMessage`, `interruptSession`); clicking needs a DOM the suite lacks. (fixed)
  - `[low]` `[patch]` AC4 tests lacked a visible-event ping from a `live` socket and a redial → `ready` → live case — both added. (fixed)
  - `[medium]` `[patch]` A roster resync with a live socket showed "Hub unreachable" — answers stay disabled but the banner says "Catching up with the hub…". (fixed)
  - `[medium]` `[patch]` `waitForLink` never pinged, so a resend after an HTTP failure on a live socket waited for the 60 s stale ping — it calls `checkNow()` when the wait starts. (fixed)
  - `[low]` `[patch]` The phone's sign-in failure text dropped the device name — uses the desktop wording. (fixed)

### Follow-up review (pass 2)
- scope: the 8 pass-1 fixes and the rest of `git diff ed1a856 65ef345 -- packages e2e`; web tests (251) and typecheck green, build emits `dist/m/index.html` linking `/m/manifest.webmanifest`.
- pass-1 fixes checked in code, all real: composer `bottom: calc(56px + safe-area)` above the fixed 56 px tab bar; `.phone-link` 44 px on the request head, back and desktop links; `sw.js` stores only `/m` and `/m/` under `/m/` (`/m` is served `dist/m/index.html` by @fastify/static 11 without a redirect, so no desktop shell lands there); "Catching up with the hub…" on a live socket with a resyncing roster; `waitForLink` calls `checkNow()` first; desktop sign-in failure wording; phone tests added.
- verified safe: only `attention.answer` is resent, with one `commandId` (the core's `attention.answer` is idempotent by `commandId`); the service worker caches shell documents and static files only, never `/api`; no third-party origin; no inline script, CSP unchanged (`style-src 'unsafe-inline'` already covers the `--project-color` attribute).
- findings:
  - `[medium]` `[patch]` (fixed) `packages/web/src/phone/PhoneConversation.tsx:79-84`, `packages/web/src/phone/phone.css:83` -- Interrupt sits only in the header, which scrolls away, and the composer hides its own Interrupt (`showInterrupt={false}`). In a long conversation the user must scroll back to the top (past every loaded item) to stop a runaway agent, while Send/Stop stay pinned at the bottom. Fix: make `.phone-conversation-head` sticky (`position: sticky; top: 0; z-index: 1; background: var(--bg)`), and drop the banner's own `sticky` or offset the head below it so the two do not overlap; or keep the header button and pass `showInterrupt` true to the composer.
  - `[low]` `[patch]` (fixed) `packages/web/src/phone/phone.css:43` -- `.phone-banner` is sticky over scrolling content but inherits `.banner`'s 12 % tinted background (`styles.css:146-152`), so "Hub unreachable — last update …" overlaps the text scrolling beneath it. Fix: give `.phone-banner` an opaque background (for example `background: linear-gradient(<tint>, <tint>), var(--bg)` or `var(--bg)` with the border kept).
- status: both pass-2 findings fixed. `.phone-conversation-head` is sticky (`top: 0; z-index: 1; background: var(--bg)`); the banner is a fixed 44 px single line with an opaque `color-mix(in srgb, var(--muted) 12%, var(--bg))` background, and the head sits at `top: 44px` when the banner shows (`.phone-banner ~ .phone-main .phone-conversation-head`). CSS test added in `phone.test.tsx`.

## Design Notes

- Two ways into the phone document: `/m/` gets `dist/m/index.html` from fastify-static (correct manifest before any script); deep links fall back to the root shell, so `applyPhoneHead` fixes the manifest link at start. Chrome reads the manifest at install time, so both paths install the `/m/` app.
- Only `attention.answer` is resent after a reconnect: a late answer to a resolved request is refused `already_resolved`, while a late interrupt could stop a newer turn and a late message could land out of order.
- Consolidate, don't copy: the conversation store wiring moves into `useConversation` shared by both layouts; phone views compose exported desktop pieces instead of forking them.
- Horizontal overflow at 390 px cannot be measured without a browser (spike row 10); it is covered by CSS rules plus a CSS test, and checked by the user on the phone in story 6.4.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check .` -- expected: green; `csp:scan` passes; `packages/web/dist/m/index.html` exists.
- `npm run contract:check` -- expected: exit 0, no contract change.
- `npm test` -- expected: all green, new phone tests included.
- `npm run e2e` and once `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism` -- expected: green (known flakes rerun alone).

## Auto Run Result

- status: built (final commit of this story; pass-2 fixes applied, no third review pass).
- earlier full-suite run on `65ef345`: `npm test` 1581 pass; gated e2e (`AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism`) 83 pass; `npm run e2e` 25/25 on rerun after one known E02 share-step flake.
- run after the pass-2 CSS/test change: `npm run build` (incl. `csp:scan`), `npm run typecheck`, `npx biome check .`, `npm run contract:check` (schema unchanged) all green; `npm test` 1582 pass, 51 skipped. No real-`claude` e2e rerun (CSS/web-only change).
- left for story 6.4: the on-phone checks (install from `/m/`, 390 px overflow, 44 px touch targets, sticky Interrupt and banner, reconnect after sleep) are verified by the user on the phone, not by this run.
