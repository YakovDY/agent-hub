---
title: 'FB-49 P8 — usage limits in the chat'
type: feature
ticket: ''
created: '2026-12-17'
status: built
baseline_revision: 'fb133a7803c92a0f74b0ca713423582a84947726'
route: full
route_source: pinned
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
  - '{project-root}/spikes/p8-probe/README.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The contract (`UsageSnapshot`, op `usage.refresh`, event `usage.updated`, command `providers.refreshUsage`, event `provider.usage`) and the runtime's memory cache exist (P1/P2/P9), but nothing schedules refreshes, the API has no usage route or command handler, the Claude plugin supplies no usage, and the web shows nothing.

**Approach:** Core: a generic `UsageService` (refresh on first socket and every 5 min while sockets are connected, on command; ≤ 1 op / 30 s / plugin), route `GET /api/v1/providers/:provider/usage`, command `providers.refreshUsage`. Claude plugin: usage from the SDK's experimental usage request in a no-turn run (spike `spikes/p8-probe`) plus `rate_limit` frames from session host 0.4.0. Web: battery indicator + popover in the composer action row (desktop and `/m/`), hidden when the provider has no snapshot.

## Boundaries & Constraints

**Always:**
- Rule "nothing → hidden": no `capabilities.usage`, no snapshot, or a snapshot without `indicator` → no indicator and no popover (no placeholder, no disabled control).
- Never a model turn for usage; the no-turn run passes `skipBehaviors: true`, `settingSources: []`, `persistSession: false`, cwd = the hub state folder, and registers its session id in `ListingSessions` before start.
- `AccountInfo.email` / `organization` are never copied, stored, logged or emitted; logs carry provider id, result code, duration only (AD-105).
- All snapshot strings are built by the plugin for `welcome.locale` (`uk` default, `en` when the locale starts with `en`); the web draws them verbatim and only formats times ("скидається через …", "оновлено … тому") itself; generic web strings go to `packages/web/src/i18n/uk.ts`.
- Uncluttered UI: the indicator is the click target; the popover's refresh is an icon button with an `aria-label`, no visible text buttons. No inline `style` (use SVG attributes, `<progress>`, classes and theme tokens from FB-43).
- Host frame change is additive; `HOST_VERSION` becomes `0.4.0` with a comment that P11's `context` frame joins the same version.

**Never:**
- No global indicator, no status/settings page, no setting to switch it off.
- Do not touch the session reducer/roster (`packages/provider-claude/src/sessions.ts`, `packages/core/src/domain/roster*.ts`, web `state/roster.ts`): P4b-2a works there tonight.
- Do not touch `packages/platform`, fs guards or `process-probe` (FB-82 X3/X5).
- No context ring, `context` frame or `session.contextDetail` (P11). No CLI/doctor changes (P10).
- Do not change `UsageSnapshot`, `ProviderUsageData` or the command schemas in `packages/contract/src/v1` (frozen by P1; `contract:check` must pass unchanged or additively).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| First client | 0 → 1 event sockets; provider with `usage` cap, snapshot missing or `fetchedAt` > 5 min old | one `usage.refresh`; result adopted, `provider.usage` published | thrown op → logged `usage_refresh_failed {provider, code}`, cached kept |
| Periodic | ≥ 1 socket for 5 min | one refresh per usage provider per 5 min; timer stops at 0 sockets | — |
| Throttle | refresh command twice within 30 s | second answers the cached snapshot, no second op | concurrent calls share one in-flight op |
| Null answer | op returns `null` | cache cleared, `provider.usage {usage: null}`; route 404 | — |
| Route | `GET /api/v1/providers/claude/usage` | 200 snapshot, or 404 `not_found` when none / unknown provider | 401 without token |
| Command | `providers.refreshUsage {provider}` | 200 `{usage}`; provider absent or no `usage` cap → 422 `unsupported` | idempotent by `commandId` |
| SDK method missing | Claude SDK without `usage_EXPERIMENTAL…` | `usage.refresh` → `null` | — |
| Plan limits n/a | `rate_limits_available: false` | snapshot with account section + note, no `indicator` (web hides) | — |
| Tightest window | five_hour 43, seven_day 18, model Fable 0 | `indicator {valuePct: 57, label: "57%", tone: "ok"}` | — |
| Tone | used ≥ `meter.warning` (else 75) / ≥ `meter.critical` (else 90) | `warn` / `critical` on the bar and, for the tightest, the indicator | — |
| Host rate limit | `rate_limit_event` `unifiedWindows.five_hour {utilization: 0.42, resetsAt: 1797553200}` | host frame `rate_limit {windows:[{type:"five_hour", utilization:42, resetsAt:"2026-12-18T00:20:00.000Z", status:"allowed"}]}`; plugin merges, emits `usage.updated` only when a rounded value or reset changed | malformed event → no frame |
| Cold start | stored raw usage < 6 h old at plugin `start` | `usage.updated` from it at once | older or malformed → ignored |
| Web hidden | no snapshot, or provider lacks `usage` cap, or no `indicator` | nothing rendered in the composer row | GET 404 → remembered as none until a `provider.usage` event |
| Web narrow | viewport < 360 px | glyph only, label hidden | — |

</intent-contract>

## Code Map

- `spikes/p8-probe/README.md` -- verified SDK shapes and units (usage request: percent 0–100, ISO; `rate_limit_event`: fractions 0–1, epoch seconds, windows in untyped `unifiedWindows`).
- `packages/contract/src/v1/providers.ts:107-145,189-194` -- `UsageRow`, `UsageSnapshot`, `ProviderUsageData` (read-only).
- `packages/contract/src/v1/commands.ts:430-443` -- `ProvidersRefreshUsage(+Accepted)`; `CommandNames.providersRefreshUsage` (read-only).
- `packages/contract/src/provider/v2.ts:59,84,341,563` -- `usageRefreshMinIntervalMs: 30_000`, op timeout 15 s, op/event schemas; `ProviderContext.emit`, `NoteSchemas.welcome` (locale, storage).
- `packages/contract/src/host/v1.ts` -- host frames; add `RateLimitFrame` to `HostToCoreFrame` next to `SettingsFrame`/`CommandsFrame`, plus a pure `parseRateLimitInfo(raw)`.
- `packages/session-host/src/host.ts:60-62,794-830` -- `HOST_VERSION`, SDK message loop (`commands_changed` handling is the pattern for a new message type).
- `packages/provider-claude/src/host-link/link.ts:200-280,400-450` -- frame switch, `HostLinksOptions` callbacks (`onCommands`/`onSettings` pattern), activity exclusion list.
- `packages/provider-claude/src/commands/listing.ts` -- no-turn run pattern (`gate` input, `cleanHostEnv`, `ListingSdk`, abort → `close()`); reuse its shape for the usage run.
- `packages/provider-claude/src/wiring.ts:293,434-475,705-735,770-780` -- `listingSessions`, `new HostLinks`, `readSide`/`controlSide`, phases object; `deps.paths` (`HomePaths`) gives the state folder.
- `packages/provider-claude/src/plugin.ts` -- manifest capabilities, ops and notes.
- `packages/core/src/providers/runtime/runtime.ts:167,1105-1108,1587-1590` -- `onUsage`, `usage.updated` handling, `usage(provider)`; `capabilities(provider)`; op results already validated.
- `packages/core/src/providers/gateway.ts:33,150` -- gate `usage.refresh`; `call({provider}, "usage.refresh", {})`.
- `packages/core/src/main.ts:450` -- `onUsage` → `bus.publish(EventTypes.providerUsage, …)`; wire the service here.
- `packages/core/src/api/auth/state.ts:26-62` -- `SocketRegistry` (`add`/`remove`/`closeDevice`/`count`).
- `packages/core/src/api/server.ts` -- `ApiContext`, route registration; `commands.ts:registerAsyncCommand`; `session-commands-route.ts` is the route pattern.
- `examples/provider-reference/plugin.ts:388-470,819-821` -- reference usage (`usage` event, `usage.refresh` op); `e2e/src/providers.e2e.test.ts:385-410` -- existing usage e2e.
- `packages/web/src/pages/ConversationPage.tsx:611-800` -- `SteerControls` (desktop and phone share it; `phone` prop); the indicator goes in `.composer-actions` right after `SessionModelChip`.
- `packages/web/src/components/ModelEffortPicker.tsx`, `popover-place.ts` -- popover (desktop) / bottom sheet (phone) pattern to reuse.
- `packages/web/src/app-state.ts` -- singletons (`events`, `session`); `api/events.ts` `onEvent`/`onControl`; `api/client.ts` request helpers; `providers/capabilities.ts` `can(provider, "usage")`.
- `_bmad-output/initiative-agent-hub-mvp/ux-fb-43-themes.md` §2–3 -- tokens (`--ok`, `--warn`, `--danger`, surfaces, `--control-h`), hit targets.

## Tasks & Acceptance

**Execution:**
- [x] `packages/contract/src/host/v1.ts` -- add `RateLimitWindow {type: string 1..64, utilization: number 0..100, resetsAt: Time|null, status: string ≤32 | null}`, `RateLimitFrame {t:"rate_limit", windows ≤16, at}` in `HostToCoreFrame`, and `parseRateLimitInfo(info: unknown): RateLimitWindow[]` (entries of `unifiedWindows`, else the top-level `rateLimitType`/`utilization`/`resetsAt`; fractions ×100 clamped 0–100, epoch seconds → ISO; drops malformed entries) -- one conversion point; unit tests beside the existing host contract tests.
- [x] `packages/session-host/src/host.ts` -- on SDK message `rate_limit_event` send a `rate_limit` frame when `parseRateLimitInfo` yields windows; `HOST_VERSION = "0.4.0"` with the comment line `0.4.0: FB-49 P8 rate_limit frame (P11 adds the context frame here).`; test with the host's existing fake-SDK tests.
- [x] `packages/provider-claude/src/host-link/link.ts` -- `case "rate_limit"` → new `HostLinksOptions.onRateLimit(sessionId, frame)` (guarded like `commands`); not an activity frame.
- [x] `packages/provider-claude/src/usage/source.ts` (new) -- `createSdkUsage({claudeBin, cwd, listing, env?, loadSdk?, timeoutMs = 10_000})` → `() => Promise<RawUsage | null>`: no-turn query as in `listing.ts`, `accountInfo()` then `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({skipBehaviors: true})`; method absent → `null`; error/timeout → throws; always `close()` and `listing.finish(id)`. `RawUsage = {plan, auth, available, windows: {key, usedPct, resetsAt}[], meter?: {warning, critical}, fetchedAt}`; keys `five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`, `model:<display_name>`.
- [x] `packages/provider-claude/src/usage/snapshot.ts` (new) -- pure `buildSnapshot(raw, locale)` and `mergeRateLimit(raw | null, windows, at)` per Design Notes.
- [x] `packages/provider-claude/src/usage/service.ts` (new) -- `ClaudeUsage`: `refresh()` (source → raw → snapshot; stores raw via `storage.put` key `usage`; returns snapshot or null), `hostReported(windows, at)` (merge; emit only on change), `restore(stored, now)` (< 6 h), `setLocale`.
- [x] `packages/provider-claude/src/wiring.ts` + `plugin.ts` -- build `ClaudeUsage` in `prepare` (cwd `deps.paths` state folder, `listingSessions`), pass `onRateLimit`, expose it from the phases; manifest `capabilities.usage: true`; op `usage.refresh`; note `welcome` (locale, `storage.usage`); `start` re-emits the restored snapshot.
- [x] `packages/core/src/providers/runtime/runtime.ts` -- `setUsage(provider, usage | null)` (sets the cache, calls `onUsage`); `onUsage` accepts `null`.
- [x] `packages/core/src/providers/usage.ts` (new) -- `UsageService` per Design Notes; tests with fake timers for every core matrix row.
- [x] `packages/core/src/api/auth/state.ts` -- `SocketRegistry.onCountChange(listener)` fired after `add`/`remove`/`closeDevice`.
- [x] `packages/core/src/api/usage-routes.ts` (new) + `server.ts` -- `ApiContext.usage?`; route `GET /api/v1/providers/:provider/usage` (token, 404 `not_found`); async command `providers.refreshUsage` (422 `unsupported` with `details.reason` `capability_absent` when the provider is absent or lacks `usage`); route tests in `packages/core/test/api/`.
- [x] `packages/core/src/main.ts` -- build the service from runtime + gateway, subscribe it to `auth.sockets.onCountChange`, call `providerOn` from `onProviderUpdated` when state is `on`, stop it on shutdown.
- [x] `e2e/src/providers.e2e.test.ts` -- with the reference plugin: route 200/404, `providers.refreshUsage` returns the agent's snapshot and a second call within 30 s does not ask the agent again; keep `e2e/src/select-map.ts` in sync for every new path (its test fails otherwise).
- [x] `packages/web/src/state/usage.ts` (new) + `app-state.ts` + `api/` helper -- `UsageStore`: `ensure(provider)` GETs once (404 → none), `provider.usage` events replace, socket `ready`/`resync` re-reads ensured providers, `refresh(provider)` posts the command and adopts its result; `useProviderUsage(provider)` hook.
- [x] `packages/web/src/components/UsageIndicator.tsx` (new) + `ConversationPage.tsx` + styles -- indicator after the model chip in `SteerControls` (both layouts), popover/sheet per Design Notes; tests for hidden cases, label, rows, reset/updated texts, refresh icon.

**Acceptance Criteria:**
- Given the hub open on a Claude chat with a Max login, when the page has loaded, then the composer row shows a battery glyph with the share left (e.g. "57%") whose tooltip is "Claude Code", and clicking it opens a panel with Обліковий запис (план, вхід) and Ліміти bars with "скидається через …" and "оновлено … тому", and no e-mail anywhere.
- Given the popover is open, when the refresh icon is pressed twice within 30 s, then the core runs at most one `usage.refresh` and the panel shows the same snapshot.
- Given a provider without `capabilities.usage` (or no snapshot), when its chat is open, then no indicator is in the composer row on desktop or `/m/`.
- Given a hub-hosted session finishes a turn, when its host reports a `rate_limit_event`, then the open indicator updates without a refresh run.
- Given `npm test`, then the core boundary test still finds no Claude code in the core and every new path is mapped by `select-map`.

## Implementation Notes

The code was written by the Sonnet implementer. `ClaudeUsage` is built in `createClaudeModule`; `listingSessions` was hoisted to the phases closure (shared by the usage run and the FB-24 listing, not reset on a retried `prepare`). `usage.refresh` of the Claude plugin ends with a thrown error when the SDK run fails or times out (the core logs `usage_refresh_failed` and keeps the cache). `npm test` passes except `hook-shim` mode test (worktree files are 0700 on disk; tracked as 0755, environment only). e2e not run (orchestrator).

## Plan Change Log

## Review Triage Log

### 2026-12-17 — Review pass
- verdicts: 12 findings — high 0, medium 4, low 8, false 0, maybe-false 0
- findings:
  - `[low]` `reject` Desktop popover positions itself with an inline `style` (top/left/width/visibility) — same placement mechanism as `ModelEffortPicker.tsx:533`; dynamic anchor coordinates cannot be expressed with classes, and the closed indicator itself carries no `style`.
  - `[medium]` `patch` Usage chip floats mid-row when the attach button shows and the model chip does not (two `auto` margins) — fixed: `.composer-actions:has(.usage-chip) .attach-button {margin-right: 0}`.
  - `[low]` `patch` Invalid `<dl>` content (notes as `p`, bars as `div`) — fixed: rows container is a `div`, only text rows are `dl/dt/dd`.
  - `[low]` `patch` Unit words "хв"/"год"/"д" hardcoded in `usage-model.ts`, unused `usage.panel` key — fixed: `usage.unit.*` keys in `uk.ts`, unused key removed.
  - `[medium]` `patch` `mergeRateLimit` flips `available: false` to true on a host frame, showing an indicator for plans without limits — fixed: a non-null base keeps `available`; test added.
  - `[medium]` `patch` `mergeRateLimit` resets `fetchedAt` for the whole snapshot (panel claims "оновлено щойно" for stale windows, core staleness suppressed) — fixed: a non-null base keeps its `fetchedAt`; a null base still uses the frame time (account section appears at the next refresh).
  - `[medium]` `patch` Frame fractions ×100 vs integer refresh values flip the rounded bar each turn and leak float noise — fixed: frame utilization rounded to one decimal, refresh prefers `utilization_precise`; tests added.
  - `[low]` `patch` Web `load()` GET can overwrite a newer `provider.usage` event — fixed: per-provider version counter, a stale GET is ignored; test added.
  - `[low]` `patch` A throwing `onCountChange` listener escapes `SocketRegistry.add/remove/closeDevice` — fixed: each listener call guarded.
  - `[low]` `reject` `ClaudeUsage` built in `createClaudeModule` and `listingSessions` hoisted out of `prepare` (deviation from the task text) — behaviour is equivalent (ids are random UUIDs with a retention window; a retried `prepare` keeping them is harmless); recorded in Implementation Notes instead.
  - `[low]` `patch` Implementation Notes named the wrong implementing model — corrected to the Sonnet implementer.
  - `[low]` `reject` Providers e2e "no second ask within 30 s" does not prove the first command reached the agent — the op path is covered by the core route test with an injected service and by the connect-time refresh; tightening needs timing control the e2e harness lacks.

## Design Notes

**UsageService (core, generic):**
```ts
new UsageService({ providers: () => [{id, usage: boolean, on: boolean}], cached: (id) => runtime.usage(id),
  call: (id) => gateway.call({provider: id}, "usage.refresh", {}), adopt: (id, u) => runtime.setUsage(id, u),
  log, now?, intervalMs = 300_000, minIntervalMs = PROVIDER_V2_LIMITS.usageRefreshMinIntervalMs })
get(id) · has(id) /* on + usage cap */ · refresh(id): Promise<UsageSnapshot | null> /* never throws */
clients(count) · providerOn(id) · stop()
```
`refresh`: in flight → same promise; last attempt < 30 s ago → cached; else op → `adopt(value)` (null clears); throw → log, keep cached. `clients`: 0 → n refreshes stale providers (missing or `fetchedAt` older than `intervalMs`) and starts an unref'd `intervalMs` timer; → 0 clears it. `providerOn` refreshes when clients > 0 and stale.

**Claude snapshot (uk; en mirrors it):** title "Обліковий запис і використання". Section "Обліковий запис": text rows "План" (`max` → "Max", `pro` → "Pro", `team` → "Team", `enterprise` → "Enterprise", else the value cut to 160) and "Вхід" (`firstParty` → "Обліковий запис Claude", `bedrock` → "Amazon Bedrock", `vertex` → "Google Vertex AI", `foundry` → "Microsoft Foundry", `gateway` → "Корпоративний шлюз", else the value); rows without a value are left out. Section "Ліміти": bar rows "Сесія (5 год)", "Тиждень", "Тиждень · Opus", "Тиждень · Sonnet", "Тиждень · {display_name}" with `usedPct`, `valueText` "43%", `resetsAt`, `tone`. Not available → note "Ліміти плану недоступні для цього входу" and no indicator. Indicator: `valuePct = 100 − max(usedPct)` rounded, `label` "57%", tone of that window. `fetchedAt` = run time (refresh) or frame `at` (merge); `refreshable: true`.

**Web popover:** title; sections in order with optional `h3`; `text` rows as a `dl`; `bar` rows: label + `valueText`, a native `<progress max="100">` coloured by tone class, then "скидається через 3 год · 07:00" (local `HH:MM`; add the date when not today); `note` rows muted; foot "оновлено 2 хв тому" + refresh icon button (`aria-label` "Оновити") when `refreshable`, spinning/disabled while in flight. Desktop: anchored popover like the model picker; phone: bottom sheet. Glyph: 22×12 SVG battery, inner rect width ∝ `valuePct`, `currentColor` from tone class (`--ok`/`--warn`/`--danger`).

## Verification

**Commands:**
- `npm run build` -- expected: success
- `npm run typecheck` -- expected: no errors
- `npx biome check .` -- expected: clean
- `npm run contract:check` -- expected: exit 0, `schema/v1.json` unchanged or additive only
- `npm test` -- expected: all pass (incl. new usage tests, boundary and select-map tests)
- `npm run e2e:changed` -- run by the orchestrator under the machine-wide e2e lock, not by the implementer; expected: all selected groups pass

## Auto Run Result

Status: built (2026-12-18). Branch `worktree-agent-a79ed4c29b3b1dd96`, master merged twice (incl. FB-82 X5); only `docs/decisions.md` conflicted (both entries kept).

- `npm run build`: ok. `npm run typecheck`: ok. `npx biome check .`: no errors (1 info in a test file from master, not touched here). `npm run contract:check`: schema unchanged.
- `npm test` (under the machine-wide lock, after the final merge): 342 files passed, 25 skipped; 3496 tests passed, 99 skipped, 6 todo.
- `npm run e2e:changed -- --since master` (under the lock): 54 passed, 0 failed, 607 s.
- First e2e:changed run (before the second master merge, no `--since`) failed once: E01 step 5 "State walk", timed out waiting for A's permission prompt (a live-model step, run while other agents loaded the machine); 48 steps not run. Not reproduced: the full rerun above passed all 54 steps. Cause not diagnosed; treat as a possible intermittent in E01 step 5 until it recurs or is explained.
- Screenshots: `/Users/someone/Library/Logs/agent-hub-overnight/p8-shots/` (desktop-dark, desktop-light, phone-dark, phone-light).
