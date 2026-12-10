---
title: 'technical research: Meadow view rendering approach (E05)'
type: 'technical'
topic: 'Meadow view rendering approach (E05)'
decision: 'Which rendering approach the E05 meadow uses in the React/Vite web client'
source: 'native run (3 web researchers + local headless-Chrome benchmark)'
status: final
preset: 'standard'
validation: 'normal'
created: '2026-12-07'
updated: '2026-12-07'
---

# Technical research: Meadow view rendering approach (E05)

**Decision this research serves:** which rendering approach the E05 meadow uses in the hub's React 19 + Vite 8 web client.

## Executive summary

**Pick: PixiJS 8 (`pixi.js` 8.23.0, MIT), WebGL renderer, plain `Sprite`s, driven imperatively from one React component. Do not use `@pixi/react`.** It is the only candidate that clears every hard gate under the hub's real AD-80 CSP, measured, and still has headroom at 2,000 slimes with the CPU throttled 6x. Three conditions apply, all verified in a local run under the exact AD-80 header [B]:

1. Import `pixi.js/unsafe-eval` before the renderer is created. Without it, init throws under AD-80 [B][P5].
2. Never load sprite images through `Assets` with its default settings. Its default `preferWorkers: true` starts a worker from a `blob:` URL, which AD-80 blocks, and the load never settles [B][P6]. Textures come from `Texture.from(canvas)` instead.
3. Allowlist PixiJS's dead `new Function` paths in `packages/web/scripts/csp-scan.ts`, the AD-80 build gate. It currently fails on 4 PixiJS chunks [B]; the zod probe already has the same kind of exception.

**Art pipeline:** keep the procedural drawing code from the art pages as the single source of truth. At startup it bakes, for each project colour in use, one atlas of the chosen shape's frames into a canvas, and the canvas becomes a PixiJS texture. The approved art shades each colour toward purple in the shadows and cream in the highlights, which a multiply `tint` over one grey sheet cannot reproduce. Baking per colour keeps that art and needs no PNG pipeline, no image requests and no CSP exceptions. The 10% translucency is baked into the body pixels (alpha 230/255) while the outline and face stay at 255. One sprite `alpha` cannot make that split.

**Runner-up:** plain Canvas 2D with the same per-colour baked atlases (no dependency, under 1 KB). It wins if the meadow must stay well under ~1,000 slimes on desktop only, or if the PixiJS CSP workarounds become a burden. At 2,000 slimes with 6x CPU throttling it falls to about 69 fps uncapped, against PixiJS's 280 [B].

**Out:**

- regl needs `unsafe-eval` [C2].
- DOM/CSS sprites drop to 36 fps uncapped at 500 slimes with 6x throttling [B].
- Phaser 4 is a full game engine at 356 KB gzip; nothing in it is needed beyond what PixiJS gives [E1][E3].
- KAPLAY's current line is alpha [E7].
- twgl or raw WebGL2 means hand-writing what PixiJS already does (batching, hit testing, z-order) for no measured gain.

**Biggest unknown:** no source and no run of ours measured a real mid-range Android phone (claim ref=[8], unverified). Measure on the user's phone in the E05 spike before any phone scope is committed.

## Requirements (from FB-14, AD-80, AD-73, `packages/web/package.json`)

Hard gates:

- **G1:** runs under AD-80 `default-src 'self'; img-src 'self' data:` with no `unsafe-eval`, no inline script, no `blob:` workers and no `blob:` images. `worker-src` and `script-src` fall back to `default-src`.
- **G2:** MIT-class licence.
- **G3:** no third-party service or CDN.
- **G4:** pinned versions at least two weeks old.
- **G5:** usable inside a React 19 + Vite 8 app, next to the sidebar.

Weighted preferences, with weights:

| Preference | Weight |
|---|---|
| 500+ animated slimes at 60 fps on an M-series Mac and a mid-range Android phone | 30 |
| Per-project colour and 10% body translucency with an opaque outline and face | 15 |
| Hit-testing, drag and z-order (selected slime on top, golden glow) | 15 |
| Pixel-perfect integer scaling | 10 |
| Maintenance health | 10 |
| Bundle size | 10 |
| React integration effort | 5 |
| Accessibility fallback | 5 |

Accessibility is low-weight because the sidebar keeps the exact status for every agent. The meadow is a presentation layer: it smooths statuses for display and is never their source of truth.

## Candidate screen

| Candidate | Version checked | Verdict |
|---|---|---|
| PixiJS 8 | 8.23.0, 2026-11-11, MIT [P1] | **Finalist.** Passes G1 with the three conditions in the summary [B]. |
| Canvas 2D, own batching | browser API | **Finalist.** No dependency, so CSP is trivially met [B]. |
| twgl.js / raw WebGL2 | twgl 7.0.5, 2026-12-01, MIT, no eval in its dist [C3][C4] | **Finalist on paper.** twgl 7.0.5 is younger than two weeks (G4); pin 7.0.2 or older. |
| regl | 2.1.1, 2024-11-12, MIT [C2] | **Cut, G1.** Generates code with `Function.apply` in `lib/util/codegen.js` and in the shipped dist [C1]. |
| Phaser 4 | 4.2.1, 2026-07-09, MIT [E1][E2] | **Cut on fit.** Full build is 356 KB gzip [E3]. It is a game framework (scenes, loader, physics), its official React template is still on Vite 6 [E6], and it adds nothing the meadow needs over PixiJS. Old CSP issues were fixed in 2015–2018 [E5]; the 4.x bundle was not grepped. |
| KAPLAY | stable 3001.0.19; 4000 alpha only [E7] | **Cut.** The new line is alpha with breaking changes between releases, and no performance evidence was found [E9]. |
| DOM/CSS sprites | browser | **Cut on performance.** 500 slimes at 6x throttle: 36 fps uncapped, p95 frame 49 ms; 2,000 slimes fell below 8 fps [B]. It also cannot keep the shaded art per colour without per-colour images [E12]. |

## Evidence per criterion

### Performance (local benchmark)

**Setup** [B]:

- Chrome 158 headless on an Apple M2 Pro (ANGLE Metal), vsync and frame-rate limit off, so fps is uncapped throughput, not a display rate.
- The page is served with the exact AD-80 header.
- Scene: N slimes on a 1600×1000 field, each an 8-frame procedural 24×20 sheet at ×3 nearest-neighbour scale. Each slime has one of 12 colours, moves, advances a frame every 125 ms, and is z-sorted by y every frame.
- "6x" means CPU throttling only. It is a rough stand-in for a mid-range phone's CPU, not its GPU.

| Approach | 500 slimes, 1x | 2,000, 1x | 10,000, 1x | 500, 6x | 2,000, 6x |
|---|---|---|---|---|---|
| PixiJS 8 WebGL | 896 fps, 0.1 ms JS | 820 fps | 368 fps | 846 fps | **280 fps**, p95 6.7 ms |
| Canvas 2D, pre-tinted sheets | 1,476 fps, 0.2 ms JS | 473 fps | 85 fps | 251 fps | **69 fps**, p95 17.3 ms |
| DOM + CSS `steps()` | 508 fps | 72 fps | < 8 fps | **36 fps** | < 8 fps |

- At the required 500 slimes, both PixiJS and Canvas 2D clear 60 fps by a wide margin on the Mac.
- With 6x throttling, PixiJS keeps about 4× the headroom of Canvas 2D. Canvas 2D does all its drawing work on the CPU per `drawImage`; PixiJS batches into a few GPU draw calls. The hub once showed 500 agents, and subagents add more slimes on top, so this headroom is what the choice buys.
- The WebGPU renderer was faster still: 5,039 fps uncapped at 500 slimes [B]. Keep PixiJS's default `preference: 'webgl'` [P3]; WebGPU on Android Chrome is less proven.
- No published mid-range Android numbers exist for any candidate. The only phone data point found is a 2014 Nexus 7 anecdote [C6].
- Hit testing in PixiJS (`EventBoundary.hitTest`, all sprites interactive) costs 0.03 ms at 500 slimes and 0.31 ms at 10,000 [B].

### CSP (G1)

| Candidate | Measured or read |
|---|---|
| PixiJS, with `pixi.js/unsafe-eval` | Zero violations during init, render and events [B]. The entry replaces PixiJS's generated functions with static ones [P5]. |
| PixiJS, without it | Init throws "Current environment does not allow unsafe-eval…" [B][P5]. |
| PixiJS `Assets.load`, default settings | Blob worker blocked by `default-src 'self'`, load hangs [B]. The source creates the worker with `URL.createObjectURL(new Blob(...))` [P6]. Fix: `Assets.setPreferences({ preferWorkers: false })`, or avoid `Assets` altogether [P7][B]. |
| Repo `csp-scan.ts` over a PixiJS bundle | `new-function` hits in 4 chunks [B]. Needs an allowlist like the existing zod-probe one, ideally matched on PixiJS's guarded call sites, plus a runtime check in the e2e that no `securitypolicyviolation` fires on the meadow. |
| Canvas 2D, DOM | No script exceptions. `toDataURL` images fit `img-src data:`. |
| regl | Needs `unsafe-eval` [C1]. |
| twgl | No eval in its dist [C4]. |

### Colour and translucency

- A PixiJS `tint` multiplies colour, and `alpha` applies to the whole sprite [P15]. Neither keeps the approved art: its shading ramp mixes each colour toward purple shadows and cream highlights, and the outline must stay opaque while the body is 10% clear.
- Baking per colour at runtime solves both, and costs the same in every candidate.
- In PixiJS, each colour's atlas is its own texture source. Its batcher still draws up to the GPU's texture-unit limit per draw call, typically 16 on WebGL; that figure is from general knowledge and was not verified this run. One large atlas holding all colours avoids the question; pack colours into one atlas once more than about 12 projects are active.
- The same baking can produce variants with the tint at a different strength if the user later wants that.

### Pixel-perfect scaling

PixiJS gives `scaleMode: 'nearest'` on the texture source and `roundPixels` [P15]. Canvas 2D uses `imageSmoothingEnabled = false` with integer coordinates [C5]. DOM uses `image-rendering: pixelated`, which is widely supported [E11]. All three pass.

### Hit testing, drag and z-order

- **PixiJS:** pointer events per sprite (`eventMode`), `zIndex` with `sortableChildren` [P15], and a measured hit cost of 0.03–0.3 ms [B]. Drag and the shadow rule come from ordinary pointer handlers. The golden glow is one extra sprite behind the selected slime: filters break batching [P15], so no filter.
- **PixiJS `ParticleContainer`:** its items have no events and no `zIndex` [P14]. Not needed at this scale.
- **Canvas 2D and raw WebGL:** hit testing is ours to write, as a reverse-z scan or a spatial grid.

### Bundle, React, maintenance and licence

| | PixiJS 8 | Canvas 2D | Phaser 4 |
|---|---|---|---|
| Size | WebGL path 195 KB gzip with default extension imports [B]; less with `skipExtensionImports` and only the events extension [P13]. Lazy-load it as the meadow route's chunk. | < 1 KB of our code | 356 KB gzip, full build [E3] |
| React | One `<Meadow>` component owns the `Application` in a ref. `@pixi/react` 9.0.0 is 12 days old (fails G4), lists a peer dependency on `@pixi/3d`, and a React reconciler per slime adds work at 500+ slimes [P16][P17]. | Same pattern | Official template on Vite 6 [E6] |
| Maintenance | One minor release every 4–6 weeks; 8.20 → 8.23 from Aug to Nov 2026 [P1][P2] | n/a | Active; 4.0 → 4.2.1 in 2026 [E1] |
| Licence | MIT [P1] | n/a | MIT [E2] |

### Accessibility

- A canvas meadow is opaque to screen readers. The sidebar already lists every agent with its exact status, and selection is shared between the two, so the canvas gets `role="img"` and an `aria-label` summarising the counts.
- Keyboard selection goes through the sidebar.
- DOM sprites would be real elements, but nobody uses them for reading [E13]; the sidebar already serves that purpose.

## Decision matrix

Scores are 1–5; each total is the sum of score × weight, out of 500.

| Criterion (weight) | PixiJS 8 | Canvas 2D | twgl/raw WebGL2 | DOM/CSS |
|---|---|---|---|---|
| Performance (30) | 5 | 3 | 5 | 1 |
| Colour and translucency (15) | 5 | 5 | 5 | 2 |
| Hit test, drag, z-order (15) | 5 | 3 | 2 | 5 |
| Pixel scaling (10) | 5 | 5 | 5 | 4 |
| Maintenance (10) | 4 | 5 | 3 | 5 |
| Bundle (10) | 2 | 5 | 4 | 5 |
| React integration (5) | 4 | 4 | 3 | 5 |
| Accessibility fallback (5) | 3 | 3 | 3 | 4 |
| **Total** | **450** | **400** | **405** | **305** |

How the close scores break down:

- **twgl/raw WebGL2** ties PixiJS on performance by assumption; it was not benchmarked. It loses on hit testing and on the code we would have to own.
- **Canvas 2D** loses only on performance and hit testing.
- **Re-weighting:** if the phone is dropped from scope and the weight moves from performance to bundle size, Canvas 2D overtakes PixiJS. That is the runner-up condition.

## Verdict

**Pick: PixiJS 8.23.0, pinned.**

- Renderer: WebGL, with `import 'pixi.js/unsafe-eval'` first.
- Textures: `Texture.from(canvas)` from runtime-baked per-colour atlases. No `Assets` loading; if `Assets` is ever needed, call `preferWorkers: false` first.
- Scaling: `scaleMode: 'nearest'` and `roundPixels`.
- Scene: plain `Sprite`s, z-order by `zIndex`, the glow as one extra sprite.
- React: an imperative `<Meadow>` component, loaded as a lazy chunk.
- Build gate: amend AD-80's `csp-scan.ts` with a narrow PixiJS allowlist, and add a runtime "no CSP violation" check to the e2e.

**Runner-up: Canvas 2D with the same baked atlases.** It wins if the phone is out of meadow scope and the meadow is capped near 1,000 slimes, or if a PixiJS upgrade breaks the CSP workarounds.

**Strongest argument against:** 195 KB gzip and an allowlist in a security gate, for a view that Canvas 2D already draws at 1,476 fps on the Mac at 500 slimes. The gain shows only under CPU pressure (6x throttle, 2,000 slimes) and on phones, which nobody has measured.

**Cheapest hedge:**

- Keep the meadow's state, smoothing, layout and hit logic in plain TypeScript, separate from a thin renderer interface (`draw(slimes)`, `hit(x, y)`). Canvas 2D can then replace PixiJS in about a day.
- The baked-atlas step is shared by both renderers.
- In the first E05 story, run this benchmark on the user's actual Android phone. The harness is at `/private/tmp/claude-501/-Users-yakivzar-Projects-agent-hub/1550cb4e-6ce3-40d6-b967-e6c958fd1161/scratchpad/bench`; copy it into `spikes/` if it is wanted later.

**Staleness:** this is a selection report. Refresh it before acting if it is older than two quarters, or after a PixiJS major or minor release that touches `unsafe-eval` or the loader.

## Open questions

- **For the user: is the meadow in the phone app (`/m/`, AD-73)?** FB-14 places it inside the hub window, and AD-73 gives the phone a list-first layout. **Recommended answer:** E05 ships the meadow on the desktop only. The phone keeps its list, and a phone meadow becomes a later item, decided after one run of this benchmark on the user's phone.
- **Technical, for E05 architecture:**
  - Exact allowlist pattern for PixiJS in `csp-scan.ts`, an amendment to AD-80.
  - Whether `skipExtensionImports` cuts the chunk meaningfully.
  - Real-phone fps.

## Sources

| Ref | Source | Publisher | Published | Accessed |
|---|---|---|---|---|
| B | Local benchmark under AD-80 CSP, digest `digests/bench-r1-lead.md` | this run | 2026-12-07 | 2026-12-07 |
| P1 | https://registry.npmjs.org/pixi.js | npm | 2026-11 | 2026-12-07 |
| P2 | https://api.github.com/repos/pixijs/pixijs/releases ; https://gamedev.net/news/5345-pixijs-v8201-released/ | GitHub / gamedev.net | 2026 | 2026-12-06 |
| P3 | pixi.js 8.23.0 tarball docs (renderer preference) ; https://pixijs.com/blog/pixi-v8-launches | PixiJS | 2026-11 | 2026-12-06 |
| P5 | pixi.js 8.23.0 tarball, environments docs and `unsafe-eval` entry | PixiJS | 2026-11 | 2026-12-06 |
| P6 | pixi.js 8.23.0 `lib/_virtual/checkImageBitmap.worker.mjs`, `loadImageBitmap.worker.mjs`, `WorkerManager` | PixiJS | 2026-11 | 2026-12-06 |
| P7 | pixi.js 8.23.0 `loadTextures` config (`preferWorkers`) | PixiJS | 2026-11 | 2026-12-06 |
| P11 | https://pixijs.com/blog/8.16.0 (experimental Canvas renderer) | PixiJS | 2026 | 2026-12-06 |
| P13 | https://bundlephobia.com/api/size?package=pixi.js@8.23.0 ; tarball docs (`skipExtensionImports`) | Bundlephobia / PixiJS | 2026-11 | 2026-12-06 |
| P14 | pixi.js 8.23.0 tarball docs, ParticleContainer | PixiJS | 2026-11 | 2026-12-06 |
| P15 | pixi.js 8.23.0 tarball docs, scene-sprite and performance | PixiJS | 2026-11 | 2026-12-06 |
| P16 | https://registry.npmjs.org/@pixi/react (9.0.0 on 2026-11-25; peer deps) | npm | 2026-11 | 2026-12-07 |
| P17 | Researcher judgement on reconciler cost per sprite (unverified, design inference) | — | — | 2026-12-06 |
| C1 | https://raw.githubusercontent.com/regl-project/regl/master/lib/util/codegen.js | GitHub | 2024 | 2026-12-06 |
| C2 | https://registry.npmjs.org/regl ; https://api.github.com/repos/regl-project/regl | npm / GitHub | 2024-11 | 2026-12-06 |
| C3 | https://registry.npmjs.org/twgl.js | npm | 2026-12 | 2026-12-06 |
| C4 | twgl.js 7.0.5 tarball ; https://raw.githubusercontent.com/greggman/twgl.js/master/src/twgl.js | npm / GitHub | 2026-12 | 2026-12-06 |
| C5 | https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas | MDN | current | 2026-12-06 |
| C6 | https://wiki.whatwg.org/wiki/Canvas_Batch_drawImage | WHATWG | ~2014 | 2026-12-06 |
| E1 | https://api.github.com/repos/phaserjs/phaser/releases ; https://github.com/phaserjs/phaser/releases/tag/v4.0.0 | GitHub | 2026-07 | 2026-12-06 |
| E2 | https://api.github.com/repos/phaserjs/phaser | GitHub | 2026-12 | 2026-12-06 |
| E3 | https://bundlephobia.com/api/size?package=phaser@4.2.1 | Bundlephobia | 2026-07 | 2026-12-06 |
| E5 | https://github.com/phaserjs/phaser/issues/1494 (and PRs #3448, #3542) | GitHub | 2015–2018 | 2026-12-06 |
| E6 | https://github.com/phaserjs/template-react-ts | GitHub | 2026 | 2026-12-06 |
| E7 | https://registry.npmjs.org/kaplay ; https://api.github.com/repos/kaplayjs/kaplay/releases | npm / GitHub | 2026-05 | 2026-12-06 |
| E9 | KAPLAY GitHub issue search (no CSP or performance evidence) | GitHub | 2026-12 | 2026-12-06 |
| E10 | https://web.dev/articles/stick-to-compositor-only-properties-and-manage-layer-count | web.dev | current | 2026-12-06 |
| E11 | https://developer.mozilla.org/en-US/docs/Web/CSS/image-rendering | MDN | current | 2026-12-06 |
| E12 | https://developer.mozilla.org/en-US/docs/Web/CSS/mask-image | MDN | current | 2026-12-06 |
| E13 | No source found for an accessibility advantage of DOM sprites (absence noted) | — | — | 2026-12-06 |

Full digests: `digests/pixi-r1-1.md`, `digests/canvas-webgl-r1-1.md`, `digests/engines-dom-r1-1.md`, `digests/bench-r1-lead.md`. Ledger: `claims.md`.
