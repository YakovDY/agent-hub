---
title: 'FB-46 S1: meadow on/off per device, free the meadow while hidden'
type: feature
ticket: ''
created: '2026-12-16'
status: in-review
baseline_revision: '1f877281a025a927df346f9c2140da89d31477d3'
route: oneshot
route_source: pinned
risk: medium
review: quick
review_source: auto
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/ux-fb-43-themes.md'
  - '{project-root}/spikes/fb44-probe/README.md'
warnings: []
deferred: []
---

## Intent

**Problem:** the meadow costs 200-360 MB per host (GPU textures plus decoded sprite copies) and runs on every desktop even when unwanted or the window is hidden.

**Approach:** a per-device `meadowOn` setting (Settings -> Вигляд, row "Галявина") that unmounts the meadow entirely, and a hidden-page gate that destroys the engine (renderer, atlases, listeners, frame loop) after a 60 s grace and rebuilds it from the roster when the page is visible again.

## Design

- Storage: `meadowOn` is one more numeric field (1 default, 0 off) in the existing per-device IndexedDB meadow-settings record (AD-94); old records read as on. Only the desktop Settings passes the store, so the row is absent on the phone, which never mounts the meadow (`phone/no-meadow.test.ts`).
- Off: `HubLayout` takes `meadowOn`; off mounts no `.hub-meadow`/handle and adds `hub-solo` (single column, the sidebar takes the width, as in the narrow no-meadow layout). The lazy Meadow chunk and PixiJS are never loaded.
- Hidden: `meadow/hidden-free.ts` (`HIDDEN_FREE_GRACE_MS = 60_000`, `watchHiddenFree`, `useHiddenFreed`). `Meadow.tsx` re-runs its engine effect on `freed`; freed unmounts the canvas and the effect cleanup destroys the engine; visible mounts a fresh canvas and engine (the first-load path, "loading" note), which rebuilds slimes from the roster and re-selects from the route. Slime walk positions are re-seeded by the engine, not stored.
- `MeadowEngine.destroy` now also empties its bake bookkeeping (ready/queued/wanted/shown/headroom/atlas bytes, job, draws, loop).

## Tasks & Acceptance

- [x] schema/sidebar/store row, i18n, AppearanceSettings row, MeadowSettings page skips the key
- [x] HubLayout + App wiring, `.hub-solo` CSS
- [x] hidden-free gate + Meadow.tsx effect on `freed`
- [x] tests: engine destroy releases (renderer destroyed, `atlasMB` 0, no doc listener, no pending frame, queued bake slot inert), gate timing, HubLayout off, Settings row, schema
- AC: Given the meadow is off, when the hub loads on desktop, then no canvas, no Pixi chunk and the sidebar fills the width. Given the page is hidden over 60 s, then the engine is destroyed; given it becomes visible, then the meadow rebuilds with its slimes.

## Follow-ups (not in this story)

- FB-46 S2: drop the second (decoded canvas) copy of sprite images once on the GPU.
- FB-46 S3: bake extra variants only when needed; bake only the colours in use (colours on demand).
- FB-46 S4: `npm run memory` check failing above a set limit.
- Real Pixi GPU texture release is verified only through the `MeadowRenderer.destroy` contract (the Pixi renderer's `destroy` drops every atlas and texture); a browser-level `footprint` measurement is for the user's check.

## Verification

build, typecheck, `npx biome check .`, `npm run contract:check`, `npm test`, `npm run meadow:golden -- --check`, `npm run e2e:changed -- --since master --dry-run`.
