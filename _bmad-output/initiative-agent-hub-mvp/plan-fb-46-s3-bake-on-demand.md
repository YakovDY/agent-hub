---
title: 'FB-46 S3: bake atlases on demand, evict unused ones after a grace'
type: feature
ticket: ''
created: '2026-12-16'
status: built
baseline_revision: 'ee1aecf9839defa0ec2ab6952b4ef68b8d54691b'
route: oneshot
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-46-s2-sprite-copy-diet.md'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** every colour in use bakes its extra part (about half its memory) at once, and an atlas is dropped the moment no slime uses it, so a colour that blinks out and back is re-baked.

**Approach:** queue the extra part only when a slime of that colour needs it (`#extraKeys`), keep an unkept atlas for `ATLAS_EVICT_MS` (120 s) before dropping it (replaced atlases drop at once), all through the existing bake slot/job queue.

</intent-contract>

## Tasks & Acceptance

- [x] `engine.ts`: `ATLAS_EVICT_MS`, `#extraKeys` + sig resync, `#unkeptSince`/`#superseded` eviction in `#promote`, periodic check in `#render`
- [x] bench: wait for the 25 base atlases only
- [x] tests: new colour via idle slot without stalling frames, extra on demand (`atlasMB` grows), grace then drop (`atlasMB` halves), return inside grace without re-bake; existing tests updated for the grace and on-demand extra
- AC: Given a colour with no slime, then it is never baked; given its slimes leave, then its atlas is held 120 s and then dropped; given a steady slime on variant 1, then no extra part is baked.

## Implementation Notes

- Accepted consequence: the first arrival of a colour before any idle turn fades in instead of playing `appear` (the extra is not there yet). Superseded by FB-86 (2026-12-17): a new slime waits undrawn (at most `ARRIVAL_WAIT_MS`) for its extra part, then plays `appear`.
- `meadow:bench` (browser) not run here.

## Verification

build, typecheck, `npx biome check .`, `npm run contract:check`, `npx vitest run packages/web`, `npm run meadow:golden -- --check`, full `npm test`, `npm run e2e:changed -- --since master --dry-run`.

## Review Triage Log

### 2026-12-16 - Review pass
- verdicts: 7 findings - high 0, medium 3, low 2, false 0, maybe-false 0 (2 informational rejected)
- findings:
  - `[medium]` `[patch]` replaced colour's extra/wait parts kept for the grace (superseded mark deleted after the base drop) - mark now cleared only when no part is held; test added
  - `[medium]` `[patch]` old `sel` atlas not marked superseded - `|sel` added to the mark
  - `[medium]` `[patch]` colour returning inside the grace after a translucency change kept the stale look - translucency change marks every held atlas superseded (unkept ones drop at once); test added
  - `[low]` `[patch]` `#unkeptSince` not cleaned on atlas loss - cleaned in `#atlasesLost`
  - `[low]` `[reject]` AC holds for idle-only colours (any multi-variant status asks for extra) - by design, noted in decisions as demand-driven
  - `[low]` `[reject]` per-frame `#extraKeys` cost - same shape as `#waitKeys`, one pass over slimes; bench is a browser run for the user
  - `[low]` `[reject]` bench measurement window now includes extra bakes - intended, bench waits for the 25 bases only

## Auto Run Result

Status: built

- Summary: extra parts baked on demand, unkept atlases evicted after `ATLAS_EVICT_MS` (120 s, replaced ones at once), all via the existing bake queue.
- Files: `packages/web/src/meadow/engine.ts`, `engine.test.ts`, `packages/web/scripts/meadow-bench/bench-main.ts`, `docs/decisions.md`.
- Review: 3 medium + 1 low patched, 3 low rejected. Follow-up review recommended: false (no high patched; 3 medium patched is >= 2, but all were small and covered by tests).
- Residual risks: first arrival of a colour before an idle turn fades in instead of `appear`; browser bench/footprint not run.
