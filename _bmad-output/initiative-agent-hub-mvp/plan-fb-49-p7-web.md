---
title: 'FB-49 P7 — Web: capability-driven hiding, plugin texts, notices, agent choice and launch options'
type: feature
ticket: ''
created: '2026-12-15'
status: built
baseline_revision: '510a96d620a7dd049259fbeb998c8da899bb248f'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** FB-49 makes the plugin the source of data and logic (AD-100, AD-111, AD-114): the web must show an element only when the session's provider declares the capability or sends the data, label agent-specific things from the plugin's text catalogue, show plugin notices, and let the user pick the agent at launch. Today the web assumes Claude everywhere (Claude/PhpStorm/Swttch strings in `uk.ts`, `Health.agentsPoll` banner, a hard-coded permissions picker).

**Approach:** A provider layer in `packages/web/src/providers/` (store fed by `Snapshot.providers` + `provider.updated`, `can()`, `providerText()`, legacy fallback), then every element of the design's hiding table checks it, Claude strings move verbatim into a Claude catalogue, notices render as toasts, and the launch form gets the "Агент" choice and descriptor-driven option fields. When the snapshot has no `providers` (every core until P2/P4), the web synthesises one legacy Claude provider with today's capabilities and catalogue, so nothing visible changes.

## Boundaries & Constraints

**Always:**
- Absent `Snapshot.providers` ⇒ legacy mode: exactly today's DOM, texts, requests (bodies and URLs: no `provider`, no `options`, no `?provider=`), toasts and free-text model fallback. Existing tests keep passing unchanged except for imports/keys that move.
- No `"claude"` literal and no `provider ===` / `.provider ===` comparison in `packages/web/src` outside `providers/` (enforced by a new test). Session → provider only through the provider helpers.
- Text lookup order: provider `texts[code].uk` → `.en` → the web's generic `uk.ts` text → (reasons only) today's null/fallback behaviour. Ukrainian strings moved into the catalogue are byte-identical to today's `uk.ts` values.
- Desktop and `/m/` phone get the same gating. UI rules: names in full, actions in menus/gestures, no new visible text buttons.
- English code/comments; Ukrainian UI strings in `uk.ts` only (the Claude catalogue file is data, allowed by `no-literal-ui.test.ts` with a reason).

**Never:**
- Usage indicator (P8) or context ring (P11); no `provider.usage` handling, no Settings → Агенти page, no provider on/off control.
- Touch `packages/core`, `packages/contract`, `packages/cli`, session host, e2e (core routes come in P2/P5/P6; the web only calls them when `providers` is present).
- Retire FB-68's free-text model fallback in legacy mode.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Legacy | snapshot without `providers` | one provider `LEGACY_CLAUDE`, all of today's elements, texts identical | — |
| One real provider, all caps | `providers:[claude-like]` | same UI as legacy; launch sends `provider` + `options`; models/commands ask `?provider=` | — |
| Bare provider | `capabilities:{sessions:true}`, `texts:{}` | no "＋"/"Запустити", no history menu entry, no paperclip/drop/paste, no autocomplete, no outline/search, no subagent line/watchdog, no model chip/picker, generic texts | — |
| Session of unknown provider | `session.provider` not in list | treated as bare provider | — |
| `session.provider` absent, providers present | — | the first provider in the list | — |
| `provider.updated` | new or changed `ProviderInfo` | replaced by id, else appended; UI re-renders | invalid data ignored |
| Notice | `notices:[{code:"no-hooks",tone:"warn"}]` | toast, title `texts["no-hooks"]`, body `texts["no-hooks.body"]` with `` `x` `` rendered as `<code>`, `data-banner="no-hooks"`; legacy derives `agents-poll-failing`/`no-hooks` from `Health` as today | no text → code shown as title |
| Launch, 2+ candidates | `/projects/:id/launch` → two available | segmented "Агент" first; default last used here (localStorage) → first `markersMatch` → list order; switching resets model/effort/options and reloads lists | — |
| Launch, 1 candidate | — | no choice shown | — |
| Launch, 0 candidates | all unavailable | no form, one muted line "no connected agent can start here" | — |
| Launch route fails | network / 5xx | candidates = providers `on` with `launch`, `options: []`, `markersMatch: false` | form still works |
| Models list fails/empty (real provider) | — | no model/effort picker | — |

</intent-contract>

## Code Map

- `packages/contract/src/v1/providers.ts` -- `ProviderInfo`, `ProviderCapabilities`, `OptionDescriptor`, `ProjectLaunch`, `LaunchCandidate`, `ProviderUpdatedData`, `TextCatalogue` (codes `^[a-z0-9][a-z0-9_.-]{0,63}$`, strings ≤ 160); `EventTypes.providerUpdated`; `Snapshot.providers?`, `SessionsLaunch.provider?/.options?`. Read-only.
- `packages/web/src/state/roster.ts` (+ `roster.test.ts`) -- `RosterState`, snapshot fold (~l.243–275), event folds; add `providers: readonly ProviderInfo[] | null` (null = snapshot had none).
- `packages/web/src/app-state.ts` -- `useRoster()`; add `useProviders()` here or in `providers/`.
- `packages/web/src/i18n/uk.ts` -- moved keys: `meadow.bubble.phpstorm`, `warning.continuedInHub`, `attention.answerAt.phpstorm`, `rename.restore`, `nav.assistant`, `conversation.assistant`, `errors.takeOver.{turn_running,release_not_offered,release,exit}`, `takeOver.{form,explain,progress}`, `chip.modelOnlyFoot`, `chip.effortElsewhere`, `chip.reason.{plugin_no_set_model,terminal_session}`, `setting.from.elsewhere`, `launch.permLabel`, `launch.mode.*`, `launch.perm.*`, `errors.history.history_unavailable`, `errors.steerReason.{terminal_session,background_session,plugin_route_missing,plugin_route_failing,host_unreachable}`, `banner.pollFailing.*`, `banner.noHooks.*`; param-ised: `conversation.replyNotSaved` and `projects.removeConfirm` take the agent name(s). Leave `manifest.description` (static file copy, product text).
- `packages/web/src/i18n/no-literal-ui.test.ts` -- ALLOWED list; HealthBanner's `claude agents --json` entry goes away.
- `packages/web/src/components/HealthBanner.tsx` (`healthToasts`, `hooksSilent`) -- legacy notice derivation moves to `providers/`; remote toast stays.
- `packages/web/src/command-text.ts` (`steerReasonText`), `components/SessionWarning.tsx`, `components/AttentionCard.tsx` (answerAt), `components/RenameForm.tsx`, `components/ConversationNav.tsx`, `components/TakeOverControl.tsx`, `pages/continueFailure.ts`, `components/SessionModelChip.tsx`, `components/composer-chip-model.ts`, `components/ModelEffortPicker.tsx`, `pages/HistoryPage.tsx`, `pages/ProjectsSettings.tsx`, `meadow/Bubbles.tsx` (+ `meadow/model/prompt.ts` refusal kind `phpstorm`, keep the kind, change only the text lookup) -- text call sites; each gets the session's provider (or project's) passed in.
- `packages/web/src/pages/LaunchPage.tsx` (+ test) -- `PERMISSION`-style list l.50–60, `LaunchFormValues`, request build l.85–95, `ModelPickers` free-text fallback, `modelsStateOf`; `components/PermissionPicker.tsx` becomes the descriptor choice field.
- `packages/web/src/api/session-commands.ts` (`getProjectCommands`, `getProjectModels`), `api/sessions.ts` (`launchSession`), `api/projects.ts` -- add optional `provider` query param and `getProjectLaunch()`.
- Gate sites: `pages/HomePage.tsx` (l.100 history item, l.201 launch "＋"), `phone/PhoneSessions.tsx` (l.82 launch, l.87 history), `pages/ConversationPage.tsx` (composer uploads, autocomplete, outline/search nav, subagents/watchdog, chip), `phone/PhoneConversation.tsx`, `components/SessionRow.tsx` (subagent line, uploads drop), `components/DropButton.tsx`, `components/CommandTextarea.tsx`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/web/src/providers/legacy-claude.ts` -- `LEGACY_CLAUDE: ProviderInfo` (id `claude`, name `Claude Code`, state `on`, every capability Claude has today except `usage`/`context`; `texts` = the moved strings with `uk` verbatim and an `en` translation; codes listed in Design Notes); `LEGACY_LAUNCH_OPTIONS: OptionDescriptor[]` (permissions); `legacyNotices(health, sessions, coreStartedAt, now)` (today's `agentsPoll === "failing"` and `hooksSilent` rules → notices `agents-poll-failing` error, `no-hooks` warn); `legacyLaunchBody()` maps `options.permissions` → `permissionMode` and drops `provider`/`options`. -- P4 copies this catalogue into the Claude plugin's manifest.
- [x] `packages/web/src/providers/capabilities.ts` -- `WebProvider = ProviderInfo & {legacy: boolean}`, `CapabilityPath` (string union of every key and nested key), `can(provider | undefined, path)` (true for `true` or a present object), `effectiveProviders(roster)` (memoised: `providers ?? [LEGACY]`), `providerOf(providers, session | {provider?})` (absent → first; unknown → bare provider `{sessions:true}`, no texts), `providerText(provider, code, args?)` (uk→en, `{name}` args substituted, null when missing), `launchProviders(providers)` (state `on` && `can(launch)`), `historyProviders`. -- one place for all provider decisions (AD-100, AD-115).
- [x] `packages/web/src/providers/capabilities.test.ts`, `providers/legacy-claude.test.ts`, `providers/boundary.test.ts` -- matrix rows; `ProviderInfo.parse(LEGACY_CLAUDE)` passes; every moved `uk` string equals the old literal (assert against copies in the test); boundary: no `"claude"`/`'claude'` literal (case-sensitive) and no `provider ===` / `=== …provider` outside `providers/` in non-test sources.
- [x] `packages/web/src/state/roster.ts` (+ test) -- `providers` field: snapshot sets it (`snapshot.providers ?? null`), `provider.updated` replaces by id or appends (parse with `ProviderUpdatedData`; when state is null, start a list). -- the store.
- [x] `packages/web/src/components/HealthBanner.tsx` (+ tests) -- `healthToasts` gains `providers`; legacy (`roster.providers === null`) → `legacyNotices`, else each provider's `notices`; one generic `noticeToast(provider, notice)`: title `texts[code]`, body `texts[code + ".body"]`, backtick segments rendered as `<code>`, key `notice:<provider>:<code>`, `data-banner=<code>`; tone info/warn/error as the toast tones. Legacy codes `agents-poll-failing`/`no-hooks` keep today's `data-banner` values and look.
- [x] `packages/web/src/i18n/uk.ts` -- remove moved keys, add generic fallbacks (Design Notes), param-ise `conversation.replyNotSaved` / `projects.removeConfirm`, add `launch.agentLabel` "Агент", `launch.noAgent`.
- [x] Text call sites listed in the Code Map -- look up through `providerText(providerOf(...), code) ?? t(generic)`; legacy output identical.
- [x] Gates (desktop and phone) -- per the design's hiding table: launch "＋"/menu item and launch route page when `launchProviders` non-empty; history menu item when any `on` provider has `history`; paperclip/drop/paste when `can(p,"uploads")` (images-only narrows `accept` to `image/*`); autocomplete when `can(p,"commands")`; outline/search nav when `can(p,"conversation.outline")`, conversation view when `can(p,"conversation")`; subagent line and watchdog log when `can(p,"subagents")`; model chip also needs `can(p,"models")`; rename restore label from `rename.restore` else generic.
- [x] `packages/web/src/api/{session-commands,projects,sessions}.ts` (+ tests) -- `provider?` param → `?provider=`; `getProjectLaunch(token, projectId)` parsed with `ProjectLaunch`; `launchSession` sends `provider`/`options` only when given.
- [x] `packages/web/src/pages/LaunchPage.tsx`, `components/PermissionPicker.tsx` → `components/OptionField.tsx` (+ tests) -- candidates (legacy: `[legacy, LEGACY_LAUNCH_OPTIONS]`, no fetch; real: fetch route, fallback per matrix); "Агент" segmented choice only for ≥ 2 (FB-73 field style, names in full); default + localStorage `agent-hub.launch.provider.<projectId>` written on successful launch; option fields from descriptors (null default = entry labelled `<labelCode>.default` / help `<labelCode>.default.help`, else generic); models/commands loaded for the chosen provider; real provider + failed/empty list → no picker; legacy keeps today's fallback; request: legacy → `legacyLaunchBody`, real → `{provider, options}`.

**Acceptance Criteria:**
- Given a snapshot without `providers`, when any desktop or `/m/` page renders, then the existing web unit tests (with only import/key updates) pass and launch/models/commands requests are byte-identical to today's.
- Given a snapshot with a bare provider, when the home, phone sessions, conversation and launch pages render, then none of the table's capability-gated elements is in the DOM.
- Given `npm test`, when the boundary test runs, then it fails on a planted `"claude"` literal or `provider ===` outside `providers/` and passes on the branch.

## Implementation Notes

## Plan Change Log

- `no-hooks.body` (uk) reads "не отримало хуків" instead of "не отримало жодного хука": the catalogue cap is 160 characters. Accepted deviation from byte-identity for this one legacy notice body.
- The Claude catalogue code for the `default` permission choice is `option.permissions.ask`, because `option.permissions.default` is the `<labelCode>.default` (own settings) entry. P4 copies this code.

## Review Triage Log

One Opus quick-lens pass (no HIGH finding patched, so no follow-up pass).

- MED patched: unknown/uncatalogued `continued_in_hub` warning is now shown with the generic `warning.unknown` text instead of hidden (test updated).
- MED patched: launch form no longer reloads models/commands on a `provider.updated` that changes only notices (provider identity kept while id and capabilities are equal).
- MED patched: switching agent clears staged attachments; the checked agent follows the effective choice.
- MED patched: desktop conversation panel opens on the watchdog tab when the provider has `subagents` but no `conversation`.
- LOW patched: removed unused `useProviderOf`; fixed the `noticeToast` comment.
- LOW accepted/recorded: `no-hooks.body` wording and `option.permissions.ask` code (Plan Change Log).
- MED deferred: interrupt button and rename hidden with the conversation view for a provider with `steer.interrupt` but no `conversation` (phone and desktop); that combination does not exist in any provider yet.
- LOW deferred: extra render tests for the desktop home "+" with a bare provider, ConversationPanel/PhoneConversation bare, and the zero-candidate launch page.

## Design Notes

- Catalogue codes (lowercase): `assistant.name` (Claude), `rename.restore`, `answer_at.{host,phpstorm,terminal,background}`, `refuse.asleep_elsewhere` (meadow phpstorm bubble), `warning.continued_in_hub`, `take_over.{form,explain,progress}`, `take_over.error.{turn_running,release_not_offered,release,exit}`, `settings_reason.{plugin_no_set_model,terminal_session}`, `chip.model_only_foot`, `chip.effort_elsewhere`, `setting.from_elsewhere`, `option.permissions` (+ `.default`, `.default.help`, `option.permissions.{default,accept_edits,plan,auto}` and `.help`), `error.history_unavailable`, `steer_reason.{terminal_session,background_session,plugin_route_missing,plugin_route_failing,host_unreachable}`, `agents-poll-failing` (+ `.body`), `no-hooks` (+ `.body`). Bodies use backticks for code.
- Generic `uk.ts` fallbacks (bare/unknown provider): assistant "Агент", restore "Повернути початкову назву", answerAt host/terminal/background stay generic, phpstorm → code fallback, meadow "Відкрийте сесію там, де вона працює", take-over "Передати сесію в хаб" / "Сесія перейде в хаб, і далі її тримає хаб. Перший хід піде з вашого повідомлення." / "Передаю сесію в хаб…", setting from elsewhere "поза хабом", chip foot "Модель змінюється одразу; зусилля — лише поза хабом.", history "Зараз не вдалося прочитати список сесій агента. Спробуйте ще раз", option default "Із налаштувань агента".
- `legacy: true` is the only branch on legacy-ness (request shape, free-text model fallback, notice derivation); P6 deletes it.
- Project-level texts (history error, remove confirm) use the sole matching provider, else generic / names joined with ", ".

## Verification

**Commands:**
- `npm run build && npm run typecheck` -- exit 0
- `npx biome check .` -- clean
- `npx vitest run packages/web` then `npm test` -- all pass (`packages/web/src/api/events.test.ts` may flake under load; rerun alone)
- `npm run meadow:golden -- --check` -- unchanged (Bubbles text only)
- `npm run e2e:changed` -- once at the end, lock rule in `.claude/worktrees/e2e-lock.md`

## Auto Run Result

**Status:** built

**Summary:** Provider layer in `packages/web/src/providers/` (legacy Claude catalogue, `can()`, `providerText()`, notices, roster store), capability gating on desktop and phone, plugin texts for every moved string, notice toasts, API `provider` params, and the launch form with agent choice and descriptor-driven option fields. Legacy mode (no `snapshot.providers`) keeps today's DOM, texts and requests.

**Files:** about 51 files under `packages/web/src` (new: `providers/*`, `components/OptionField.tsx`, `testing/provider-fixtures.ts`, tests); `PermissionPicker.tsx` renamed to `OptionField.tsx`.

**Review:** 1 pass (Opus quick lens): 11 findings, 6 patched (4 medium, 2 low), 2 recorded as accepted deviations, 3 deferred (1 medium, 2 low test gaps).

**Verification:** build, typecheck, biome, contract:check clean; `npm test` and `npx vitest run packages/web` all pass (web: 115 files, 1154 tests). `npm run e2e:changed -- --since 510a96d --dry-run`: gate groups none, vitest e2e none. `meadow:golden` not run.
