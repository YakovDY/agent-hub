---
title: 'FB-19: one "Pair another device" button; /pair sends a phone to /m/pair'
type: feature
ticket: ''
created: '2026-12-06'
status: built
baseline_revision: 'd590f5d64b08b9b268fc68a98b20c543d1038c0d'
route: oneshot
route_source: pinned
risk: low
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/docs/backlog.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** (FB-19, E06 acceptance) Settings offers "Pair a phone or another computer" followed by a Phone/Computer choice; to the user the two look identical, and picking the wrong one lands a phone in the desktop layout or a computer in the phone app.

**Approach:** Settings shows one "Pair another device" button (when the core has a `remoteOrigin`) that creates a `remote` code without `formFactor`, so its link is `<remoteOrigin>/pair#code=…` (core unchanged: `state.ts` already picks `/pair` when `formFactor` is absent). The web entry (`main.tsx`), before mounting, moves a phone that opened `/pair` to `/m/pair` keeping the `#code=…` fragment (history replace, then the existing phone head), so the phone pairs as `formFactor: phone` and lands in the phone app; a desktop stays on `/pair` and pairs as `desktop`. Phone detection is a small pure function in `packages/web/src/phone/device.ts`: `navigator.userAgentData.mobile` when present (true → phone, false → not), else coarse pointer together with the shorter screen side ≤ 820 px; unit-tested. The local "Pair a device" flow, the contract (`formFactor` optional, additive only) and `agent-hub pair --remote [--phone]` stay as they are. Strings stay English (FB-1). Record the decision in `docs/decisions.md`; mark FB-19 in `docs/backlog.md` built, awaiting acceptance.

</intent-contract>

## Implementation Notes

Oneshot: about 80 changed lines in the web client (Settings buttons, entry redirect, one pure helper with tests) plus docs; no core, contract, hook or session-host change.

Implemented 2026-12-06. Files: `packages/web/src/pages/SettingsPage.tsx` (one remote button, `PairingRequest` with optional `formFactor`, the Phone/Computer fieldset removed), `packages/web/src/phone/device.ts` + `device.test.ts` (pure `isPhoneDevice`, `phonePairRedirect`, browser reader `deviceSignals`), `packages/web/src/main.tsx` (history replace before the phone head and the mount; no reload, the same bundle serves `/m/`), `SettingsPage.test.tsx`, `docs/decisions.md`, `docs/backlog.md`. "Narrow screen" is read as the screen's shorter side, so a phone held sideways still counts. Checks: build, typecheck, biome (535 files), contract:check pass; `npm test` 180 files / 1833 tests passed, 59 skipped.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check && npm test` -- expected: all pass

## Review Triage Log

### 2026-12-06 — Review pass
- verdicts: 5 findings — high 0, medium 1, low 3, false 0, maybe-false 0 (1 rejected low as by design)
- findings:
  - `[medium]` `[patch]` Only a page load at `/pair` was redirected; an unpaired phone opening `/` was sent in-app to the desktop `/pair` and would pair as `desktop` — patched `App.tsx`: the unpaired redirect asks `phonePairRedirect` and does a full `location.replace("/m/pair")` on a phone (so the entry applies the phone head).
  - `[low]` `[reject]` Redirect drops `location.search` and matches `/pair` exactly — the core's link has no query and `App.tsx` also matches `/pair` exactly; no reachable case.
  - `[low]` `[reject]` iPads (short side ≤ 820 px, no `userAgentData`) count as phones — this is the threshold the user specified; now stated in `docs/decisions.md`.
  - `[low]` `[reject]` No test asserts the remote button sends no `formFactor` — the web tests have no DOM environment to click (render-to-string only); the omission path of `createPairingCode` is already covered in `api/devices.ts`, and the button passes a literal `{ target: "remote" }`.
  - `[low]` `[patch]` FB-19 backlog section still read "Proposed build" — added the built date to its heading and a "Built … awaiting acceptance" line with links.

## Auto Run Result

Status: built

- Summary: Settings has one "Pair another device" button (remote code, no `formFactor`, link `<remoteOrigin>/pair#code=…`); a phone that opens `/pair` (or any desktop path while unpaired) is moved to `/m/pair` with its code and pairs as `phone`; a desktop pairs as `desktop`.
- Files: `packages/web/src/pages/SettingsPage.tsx` (buttons, optional `formFactor`), `packages/web/src/phone/device.ts` + `device.test.ts` (pure detection and redirect), `packages/web/src/main.tsx` (entry redirect), `packages/web/src/App.tsx` (unpaired redirect on a phone), `packages/web/src/pages/SettingsPage.test.tsx`, `docs/decisions.md`, `docs/backlog.md`.
- Review: 2 patches (1 medium, 1 low), 0 deferred, 3 rejected lows (reasons in the triage log).
- Follow-up review recommended: false (one medium patched on a first pass; no high).
- Verification: build, typecheck, `npx biome check .` (535 files), `npm run contract:check` pass; `npm test` 180 files / 1833 tests passed, 59 skipped (gated); web suite rerun after the import-order fix 40 files / 336 tests passed.
- Residual risks: phone detection is a heuristic (iPads count as phones); the redirect is checked by unit tests only, the real check is the user's phone acceptance.
