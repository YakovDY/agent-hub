---
title: 'FB-46 S2: drop the decoded sprite copy once atlases are on the GPU'
type: feature
ticket: ''
created: '2026-12-16'
status: built
baseline_revision: '1b24d691fd43c0a854e47d7350ebc9e9fe1074f7'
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
  - '{project-root}/spikes/fb44-probe/README.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-46-s1-meadow-off-and-hidden.md'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** each baked atlas leaves a decoded RGBA copy (the source canvas of the Pixi texture, 2-3 MB per atlas) beside its GPU texture for the life of the atlas.

**Approach:** the Pixi renderer uploads the texture in `setAtlas` and at once releases the canvas (0x0), sets `autoGarbageCollect = false` on atlas sources (idle unload would re-upload from the released canvas), and tells the engine through `onAtlasesLost` when a WebGL context restore loses the textures; the engine re-bakes those from the spec (re-decode on demand, nothing is kept). Optional `cpuBytes()` / `engine.cpuMB` expose the held decoded copy beside `atlasMB`.

</intent-contract>

## Tasks & Acceptance

- [x] `render/renderer.ts`: optional `cpuBytes`, `onAtlasesLost`; `render/release-canvas.ts` helper
- [x] `render/pixi/index.ts`: upload + release in `setAtlas`, `gcActive: false`, context-restored handler
- [x] `engine.ts`: `cpuMB`, `#atlasesLost` (forget + re-sync/re-bake)
- [x] tests: engine (cpuMB 0 with release, held copy reported and forgotten, lost atlas re-baked and `atlasMB` restored), `releaseCanvas`
- AC: Given an atlas was baked and handed to the renderer, then no decoded copy remains (`cpuMB` 0) while `atlasMB` still counts the GPU copy; given the GPU lost it, then it is re-baked on demand.

## Implementation Notes

- The old comment already dropped the RGBA array; the remaining copy was the Texture's canvas. WebGPU fallback is not released (only `renderer.name === "webgl"`), the app asks for `preference: "webgl"`.
- Real GPU/browser effect is for the user's `footprint` check.

## Verification

build, typecheck, `npx biome check .`, `npm run contract:check`, `npx vitest run packages/web`, `npm run meadow:golden -- --check`, full `npm test` at the end, `npm run e2e:changed -- --since master --dry-run`.

## Review Triage Log

### 2026-12-16 - Review pass
- verdicts: 4 findings - high 0, medium 0, low 4, false 0, maybe-false 0
- findings:
  - `[low]` `[patch]` global `gcActive: false` stops GC hash compaction - replaced by per-source `autoGarbageCollect = false`; decisions line updated
  - `[low]` `[patch]` `cpuMB` omits the grass canvas - documented as atlases only in decisions
  - `[low]` `[reject]` only proven against a fake renderer - real GPU path is the user's `footprint` check; fix needs a browser harness, not worth it here
  - `[low]` `[reject]` double bake when a job is running at context restore - correct result, wasted idle slot only, same as existing sync behaviour

## Auto Run Result

Status: built

- Summary: Pixi renderer uploads each atlas and releases its source canvas; context-restore loss re-baked by the engine; `engine.cpuMB` added.
- Files: `packages/web/src/meadow/render/pixi/index.ts`, `render/renderer.ts`, `render/release-canvas.ts(+test)`, `engine.ts`, `engine.test.ts`, `docs/decisions.md`.
- Review: 4 low; 2 patched, 2 rejected. Follow-up review recommended: false.
- Verification: build, typecheck, biome, contract:check, vitest packages/web, golden no drift (all pass).
- Residual risk: real GPU behaviour (blank texture if upload were async) unverified in a browser.
