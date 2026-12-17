---
title: 'FB-49 Claude text catalogue in the plugin manifest'
type: bugfix
ticket: ''
created: '2026-12-17'
status: built
baseline_revision: 'dc07603c54a21c3240c0ed60490353b61c92dfa0'
route: oneshot
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context: []
warnings: []
deferred:
  - summary: >-
      With providers in the snapshot the "no hooks for 10 minutes" toast is never shown: only legacyNotices derives no-hooks, and the plugin never emits it.
    evidence: |-
      HealthBanner.healthToasts calls legacyNotices only when providers is null; plugin.ts emits only poll_failing. Pre-existing since P4; the manifest now carries the no-hooks texts, so the plugin (or the web on the providers path) only has to raise the notice.
    location: >-
      packages/web/src/components/HealthBanner.tsx:133
    severity: medium
---

<intent-contract>

## Intent

**Problem:** With `providers` in the snapshot the web reads Claude's texts from the plugin manifest, which holds only `poll_failing`, so the launch form's permissions picker shows raw codes (`option.permissions*`) and every other Claude-worded text (assistant name, answer-at, take-over, steer/settings reasons, chips, history error, notices) falls back to generic words.

**Approach:** Move the whole Claude catalogue verbatim into a pure data module of the Claude plugin (`packages/provider-claude/src/texts.ts`) that the manifest uses; map the legacy notice `agents-poll-failing` onto the plugin's `poll_failing` (+ `.body`). The web keeps its `legacy-claude.ts` copy for the no-`providers` path (no runtime import of a provider package, AD-114/AD-115); tests pin the two copies together and render the launch form and the other `providerText` users with the real plugin catalogue.

</intent-contract>

## Implementation Notes

Oneshot: excluding the verbatim catalogue move (~150 lines of data), the change is a module split, a parity/coverage test and a render test, well under 100 lines of logic.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check && npm test` -- expected: all green
- `npm run e2e:changed` (under the shared e2e lock) -- expected: green

Files: `packages/provider-claude/src/texts.ts` (new, the catalogue), `plugin.ts` (`texts: CLAUDE_TEXTS`), `plugin.test.ts` (permission option and poll notice codes present), `packages/web/src/providers/claude-catalogue.test.tsx` (new: parity, looked-up codes, launch form and other users rendered with the plugin's catalogue), `legacy-claude.ts` (header comment), `docs/decisions.md`. Legacy notice code `agents-poll-failing` kept in the web (web unit tests assert it as `data-banner`; renaming it is not needed for the fix); plugin uses `poll_failing` with the legacy words. `control-ops.ts` left untouched (P6 agent works nearby); its stale "texts live in the web catalogue" comment stays. Surprise: the worktree had no `node_modules` and resolved the main checkout's; ran `npm ci`. Four mode tests fail only under this shell's umask 077 and pass with umask 022.

## Review Triage Log

### 2026-12-17 — Review pass
- verdicts: 5 findings — high 0, medium 1, low 3, false 0, maybe-false 0 (1 plan-only)
- findings:
  - `[medium]` `[defer]` no-hooks notice never shown on the providers path — pre-existing (P4); recorded in `deferred`.
  - `[low]` `[patch]` stale comment on `PERMISSIONS_OPTION` in control-ops.ts — comment now names `texts.ts`.
  - `[low]` `[reject]` only some providerText users rendered with the plugin catalogue — every literal code is covered by the source scan and every entry by the exact parity test; rendering more components adds no detection.
  - `[low]` `[patch]` code scan regex matched only a bare identifier as the first argument — widened to `[\w.?]+`.
  - `[low]` `[reject]` plan note's reason for keeping `agents-poll-failing` was inaccurate — plan-only; note corrected.

## Auto Run Result

Status: built

- Summary: the Claude text catalogue (41 entries) moved verbatim into `packages/provider-claude/src/texts.ts`, used as `manifest.texts`; legacy `agents-poll-failing` maps to the plugin's `poll_failing`. The web keeps its legacy copy (no runtime import of a provider package), pinned by `claude-catalogue.test.tsx`.
- Files: texts.ts (new catalogue), plugin.ts (uses it), plugin.test.ts (option/notice codes present), control-ops.ts (comment), web claude-catalogue.test.tsx (new), legacy-claude.ts (header), docs/decisions.md (entry).
- Review: 2 patches (low), 1 deferred (medium, pre-existing), 2 rejected (reasons above). Follow-up review recommended: false (no high or medium patched).
- Verification: build, typecheck, biome, contract:check green; npm test 3353 passed (1 flaky uploads sweep timer test, passes on rerun; 4 file-mode tests fail only under this shell's umask 077, pass with 022); e2e:changed (full set, provider paths unmapped): gate E01–E04, E06 54 steps PASS, 0 FAIL; vitest e2e 25 files, 95 passed, 6 todo.
- Residual risk: none beyond the deferred no-hooks notice.
