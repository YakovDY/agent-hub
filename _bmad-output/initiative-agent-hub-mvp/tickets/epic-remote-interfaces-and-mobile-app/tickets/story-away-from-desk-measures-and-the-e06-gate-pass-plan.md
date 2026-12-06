---
title: 'Away-from-desk measures and the E06 gate pass'
type: feature
ticket: '4'
created: '2026-12-06'
status: built
baseline_revision: '74262cdf49cd562d5965e050c90ff66ccf0526d8'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/contract.yaml'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The weekly read cannot tell answers and waits given at the desk from those given on a remote device or the phone (OKR-1/OKR-2 away from the desk, AD-79), and no gate run proves E06's remote path end to end (AD-81).

**Approach:** Add `metric_events.device_kind`, record the answering device's kind on every hub `answer.*` row and on a new `attention.wait` row written at each attention resolve, expose `byDeviceKind` in the weekly read and `/metrics`, and add `e2e/src/run-e06.ts` as the fifth gate module of `npm run e2e`, running steps 1–8 through a TLS proxy in Host variants A and B with the fake push service. Story requirement 4 (manual acceptance with Tailscale and the phone) is out of this build: the user does it with the parent session.

## Boundaries & Constraints

**Always:** additive only (E01–E04 metric names, rows and weekly blocks unchanged; contract grows only); `device_kind` is `desk|remote|phone` from `deviceKindOf(origin, formFactor)`, looked up when the row is written, null when there is no device (admin socket, CLI, watchdog, answers outside the hub); gate sessions run only under `sandbox/e2e/`, on a temp home and offset ports; `git status` of the repo unchanged after `npm run e2e`.

**Never:** run any `tailscale` command or touch network settings; touch `~/.agent-hub`, the running core's LaunchAgent, `~/.claude/settings.json` or any other `~/Projects/` folder; route anything through a third party (fake push only on 127.0.0.1); write the ticket file; do requirement 4 (manual acceptance, U1–U6, `trustForwardedHost` change); delete or weaken `remote.e2e.test.ts` / `push.e2e.test.ts`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Phone approves | `attention.answer` from a device `origin remote, formFactor phone` | `answer.approval` row origin hub, device_kind `phone`; `attention.wait` row (started_at opened, ended_at resolved) origin hub, device_kind `phone` | — |
| Desk message | `sessions.sendMessage` from a local desktop device | `answer.message` device_kind `desk` | — |
| Remote desktop interrupt/launch/continue | command from `origin remote, formFactor desktop` | `answer.interrupt/launch/continue` device_kind `remote` | — |
| Answered outside the hub | hook/terminal resolves, or prompt typed elsewhere | rows with origin `elsewhere`, device_kind null; `attention.wait` origin elsewhere, null kind | — |
| No device | admin-socket/CLI command, watchdog send | device_kind null; not counted in `byDeviceKind.answers` | — |
| Expired/gone attention | resolve state not answered | no `attention.wait` row | — |
| Weekly split | mixed rows in week | `answers` = count of hub `answer.*` rows per kind (null excluded, 0 when none); `waitMedianMs.desk` = nearest-rank median of `attention.wait` with kind `desk` or origin `elsewhere` (answered at the Mac); `away` = kind `remote` or `phone`; null when empty | — |
| Pre-migration rows | old `metric_events` | device_kind NULL, weekly counts them nowhere in `byDeviceKind` | — |

</intent-contract>

## Code Map

- `packages/core/migrations/0001-init.sql:67` -- `metric_events` schema; new `0014-e06-device-kind.sql` (`ALTER TABLE metric_events ADD COLUMN device_kind TEXT`). `store/migrate.ts:41` rejects gaps; `store/migrate.test.ts:167,174` hard-code 13.
- `packages/core/src/domain/metrics/answers.ts` -- `AnswerLedger`: private `metric(...)` does the INSERT; `commit`, `interrupt`, `prompt` (elsewhere), `attention`. Holds `db`.
- `packages/core/src/store/devices.ts:85` -- `getDevice(db, id)` → `DeviceRow` with `origin`, `formFactor`; `deviceKindOf` in `packages/contract/src/v1/remote.ts:53`.
- `packages/core/src/providers/claude/attention/domain.ts:~1300` -- `resolve(live, resolution)`; `resolution.deviceId` set only for `answered_in_hub`; calls `answers.attention(...)`. Has `row.openedAt`, `resolution.resolvedAt`.
- `packages/core/src/api/steer-commands.ts:106,149,182` + `providers/claude/control/message-sender.ts:179` + launcher -- launch/continue/sendMessage/interrupt; `run(body)` ignores `call.deviceId` (available via `registerAsyncCommand` in `api/commands.ts:33`). Thread `call.deviceId` down to the ledger.
- `packages/core/src/domain/metrics/weekly.ts` -- `readWeekly`; `readAttention` (line 327) shows week bucketing by open time and `nearestRank`.
- `packages/contract/src/v1/metrics.ts` -- `WeeklyMetrics`; `npm run contract:check` regenerates `packages/contract/schema/v1.json` (commit it).
- `packages/web/src/pages/MetricsPage.tsx` (+ `.test.tsx` fixtures ~57,70,133,240), `packages/web/src/api/metrics.test.ts:~34` -- view and fixtures.
- `e2e/src/run.ts` -- runs E01 then gate modules `run-e02/03/04.ts` (`E0N_STEP_COUNT`, `E0N_MAX_TURNS`, `class E0NRun` with `cleanup()`, `e0NSteps(g): StepDef[]`); expected count in `gateExitCode`; footer turns line; header comment.
- `e2e/src/run-e04.ts` -- template (setup in step 1 with porcelain baseline, `startDevCore`, `HubClient.pair`, final `always: true` clean step with `porcelainDiff` and turn budget).
- `e2e/src/run-e03.ts` -- `launchHub`, `opened`, `answer`, `startSweep` patterns to copy for hub-launched haiku sessions with `permissionMode: "default"`.
- `e2e/src/remote.e2e.test.ts`, `e2e/src/push.e2e.test.ts` -- existing vitest coverage of steps 1–4,6,7 (both variants) and 5,7-push (localhost); reuse their call sequences.
- `e2e/src/support/tls-proxy.ts` (`makeCertificate`, `trustProxyCa`, `startTlsProxy({corePort, remoteHost, mode})`, `proxyRequest`, `proxyUpgrade`), `support/fake-push.ts` (`startFakePush`, `makeSubscription`, `subscriptionBody`, `decryptPush`), `support/hub-client.ts` (`pairWithCode`, `tryPair`, `events`, `command`, `http`), `support/dev-core.ts` (`startDevCore(config, {home, offset, env})`).

## Tasks & Acceptance

**Execution:**
- [x] `packages/core/migrations/0014-e06-device-kind.sql` + `store/migrate.test.ts` -- add column; bump expected versions to 14.
- [x] `packages/core/src/domain/metrics/answers.ts` (+ test) -- `metric(...)` takes an optional `deviceId`; resolves kind via `getDevice` + `deviceKindOf` at insert (null when absent/unknown); `prompt` always null; new `attentionWait({sessionId, projectId, openedAt, resolvedAt, origin, deviceId})` writes `attention.wait`.
- [x] `providers/claude/attention/domain.ts` (+ tests) -- pass `resolution.deviceId` to `answers.attention` and call `attentionWait` for answered_in_hub/answered_elsewhere.
- [x] `api/steer-commands.ts`, `control/message-sender.ts`, launcher, interrupt path (+ tests) -- thread `call.deviceId` into `commit`/`interrupt`.
- [x] `domain/metrics/weekly.ts` (+ `weekly.test.ts`) -- `readByDeviceKind(db, week)` per the matrix, bucket by `started_at` in the week; add to `readWeekly`.
- [x] `packages/contract/src/v1/metrics.ts` + `schema/v1.json` -- `byDeviceKind: {answers: {desk, remote, phone: int}, waitMedianMs: {desk, away: int|null}}` required on `WeeklyMetrics`; update every fixture that builds a `WeeklyMetrics`.
- [x] `packages/web/src/pages/MetricsPage.tsx` (+ test) -- a "By device" table (`data-testid` `device-kind-table`): answers desk/remote/phone and median wait desk/away via `minutesSeconds`, "—" for null.
- [x] `e2e/src/run-e06.ts` -- gate module `E06_STEP_COUNT = 9`, `E06_MAX_TURNS = 6`, `E06Run`, `e06Steps`. Step 1 sets up (porcelain baseline, temp home, per-run cert via `makeCertificate("desk.e2e-tailnet.ts.net")` written to a temp dir, `trustProxyCa`, fake push, core with `remoteOrigin`, `pushEndpointHosts: ["127.0.0.1"]`, `pushDelayMs`, `NODE_EXTRA_CA_CERTS`, a desk client via admin socket, project `e2eDir("proj-e06")`, proxies in modes A, B and raw) then checks AD-81 step 1. Steps 2–8 follow AD-81, each run for variant A then B (one phone device paired through each proxy, each subscribed to push through its proxy): 5 push captured within 5 s, exactly one per subscribed device, decrypts to `{v:1,t:"attention",id}` only, no project name/path/tool/session id bytes; 6 the phone approves through its proxy, the agent proceeds, a replayed approve acts once; 7 revoke closes the phone's socket within 5 s, the next attention (approved by the desk client) sends no push to it; 8 weekly read: `byDeviceKind.answers.phone >= 2`, `answers.desk >= 2`, `waitMedianMs.desk` and `.away` non-null, and `attention.wait` rows' kinds match (direct `Database` read). Step 9 `always`: sessions stopped, core disposed, temp dirs and sandbox files removed, `porcelainDiff` empty, turns ≤ budget.
- [x] `e2e/src/run.ts` -- wire E06 after E04 like the other modules; add to expected count, footer turns and header comment.
- [x] `docs/decisions.md` -- record: `attention.wait` row, desk median includes answers given outside the hub, run-e06 is a gate module beside the vitest suites.

**Acceptance Criteria:**
- Given a phone device approves a permission and a desk device sends a message, when `GET /api/v1/metrics/weekly` is read, then `byDeviceKind.answers.phone` and `.desk` count them and `waitMedianMs.away` is non-null.
- Given `npm run e2e` on this Mac, when it finishes, then E06 steps 1–9 pass in both variants and `git status --porcelain` is unchanged.
- Given the `/metrics` page with a weekly read holding `byDeviceKind`, when it renders, then the device table shows the three answer counts and both medians.

## Implementation Notes

- Implemented by the Sonnet implementer as planned. `attention.wait` written for answered_in_hub and answered_elsewhere only; `call.deviceId` threaded through launch, continue, sendMessage and interrupt.
- Deviation: in run-e06 step 1 the `POST /pair` Origin matrix and in step 3 the cross-origin pairing checks run on variant A only, because `POST /pair` shares one 10-per-minute rate-limit bucket (first full run failed step 3 with 429). Variant B still runs the Host/X-Forwarded-Host matrix, the WebSocket Origin checks and the remote pairing; `remote.e2e.test.ts` keeps the per-variant Origin and cross-origin checks.
- Requirement 4 (manual acceptance with Tailscale, phone and the other device) not built here: done by the user with the parent session and passed on 2026-12-06 (epic Notes; U1–U6 in `spikes/e06-probe/README.md`).

## Plan Change Log

## Review Triage Log

### 2026-12-06 — Review pass
- verdicts: 3 findings — high 0, medium 1, low 2, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` run-e06 step 1 starts the E06 core without `envOffset()`, so a pinned `AGENT_HUB_PORT_OFFSET` is ignored — confirmed (no `offset` passed); fixed: `envOffset()` passed like run-e04.
  - `[low]` `[patch]` `sandbox/e2e/proj-e06/CLAUDE.md` written in step 1 never removed — confirmed (cleanup removed only the turn files); fixed: cleanup removes it.
  - `[low]` `[patch]` needle `e06-` can match the random `/push/<uuid>` path (rare flake) — confirmed (path included in searched bytes); fixed: needles are the full `e06-A.txt`/`e06-B.txt` names.

## Design Notes

- Separate `attention.wait` row rather than widening `answer.*` rows: `answer.*` keeps `started_at = ended_at` (E02 semantics untouched), and the wait needs open and resolve times; the device kind of a revoked device survives because it is stored at write time.
- Device lookup lives in `AnswerLedger` (one place) instead of every caller computing the kind; callers pass only `deviceId`.
- run-e06 duplicates the small `sleep/check/until/porcelain` helpers like every gate module (consistency over consolidation; consolidating is out of scope). The vitest suites stay as the fine-grained checks; the gate covers the AD-81 sequence end to end on one core.
- Turn budget: per variant two haiku launches (step 5/6 request, step 7 request) = 4, budget 6.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check .` -- expected: clean
- `npm run contract:check` -- expected: pass, `schema/v1.json` updated additively
- `npm test` -- expected: all pass
- `AGENT_HUB_E2E=1 npx vitest run --no-file-parallelism e2e/src/remote.e2e.test.ts e2e/src/push.e2e.test.ts e2e/src/metrics.e2e.test.ts` -- expected: pass
- `npm run e2e` -- expected: exit 0, E06 9/9 PASS, turns ≤ 6 in E06
- `git status --porcelain` -- expected: only intended changes

## Auto Run Result

Status: built

- Summary: `metric_events.device_kind` (migration 0014) recorded on hub `answer.*` rows and new `attention.wait` rows; `byDeviceKind` in the weekly read, contract and `/metrics`; `e2e/src/run-e06.ts` gate module (AD-81 steps 1-8 + clean, Host variants A and B, fake push) wired into `npm run e2e`. Manual acceptance (requirement 4) pending with the user.
- Files: migration 0014; `answers.ts` (device kind, `attentionWait`); `attention/domain.ts` (device id, wait row); `steer-commands.ts`, `message-sender.ts` (device threading); `weekly.ts` (`readByDeviceKind`); contract `metrics.ts` + `schema/v1.json`; `MetricsPage.tsx` (By device table); `run-e06.ts`, `run.ts`; tests (answers, weekly, domain-hook, migrate, retention, boot, web metrics); `docs/decisions.md`.
- Review: 3 patches applied (1 medium, 2 low), 0 deferred, 0 rejected. Follow-up review: false (one medium patched, no high).
- Verification: build, typecheck, biome (533 files), contract:check clean; `npm test` 1829 passed / 59 skipped; gated vitest remote/push/metrics e2e 18/18 (implementer); `npm run e2e` twice, both exit 0, 54/54 PASS, E06 9/9, turns E06 4 (≤ 6); weekly answers {desk 6, remote 0, phone 2}, wait medians desk ≈5.5 s, away ≈6.0 s; `git status` shows only intended changes.
- Residual risks: no unit tests for device threading in steer-commands/message-sender (covered by ledger tests and e2e step 8); step 1/3 cross-origin checks on variant A only (rate-limit bucket).
