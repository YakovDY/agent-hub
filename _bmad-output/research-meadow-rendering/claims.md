---
topic: Meadow view rendering approach (E05)
type: technical
decision: Which rendering approach the E05 meadow uses in the React/Vite web client
preset: standard
created: 2026-12-06T23:58
---

- (decision) Headless plan (orchestrator-spawned): select shape over technical pack; breadth-first, 3 Sonnet-medium researchers (PixiJS 8; Canvas2D + twgl/regl; engines Phaser/Kaplay + DOM/CSS) plus a local headless-Chrome benchmark by the lead; standard preset, validation normal; output folder _bmad-output/research-meadow-rendering/ as the caller named (overrides initiative path).
- (decision) Hard gates: works under AD-80 CSP (default-src 'self', no unsafe-eval, no blob: workers, img-src 'self' data:); MIT-class licence; no third-party services; pinned versions >=2 weeks old. Weighted: 500+ sprites 60fps Mac/mid Android, per-project tint + 10% translucency with opaque outline, pixel-perfect scale, hit-test/drag/z-order, React integration, bundle size, maintenance, a11y fallback.
- (assumption) Requirements taken from FB-14, AD-80, AD-73 and packages/web/package.json; no interactive confirmation (headless).
- (assumption) AD-80 CSP has no worker-src/script-src, so workers and scripts fall back to default-src 'self': blob: workers are blocked; img-src lacks blob: so blob-URL images are blocked.
- (source) Round 1 digests: pixi-r1-1 (PixiJS docs/source/npm), canvas-webgl-r1-1 (MDN, WHATWG wiki, regl/twgl source+npm), engines-dom-r1-1 (Phaser/KAPLAY GitHub+npm, web.dev, MDN), bench-r1-lead (local headless Chrome under AD-80 CSP).
- (claim) ref=[1] status=verified class=version pub=2026-11 — pixi.js 8.23.0 (2026-11-11) is latest, MIT; @pixi/react 9.0.0 published 2026-11-25 (under two weeks old on 2026-12-07).
- (claim) ref=[2] status=verified class=csp pub=2026-12 — PixiJS 8.23.0 runs under AD-80 CSP only with import 'pixi.js/unsafe-eval'; without it init throws (measured + package docs).
- (claim) ref=[3] status=verified class=csp pub=2026-12 — PixiJS Assets.load default preferWorkers creates a blob: worker blocked by AD-80; preferWorkers:false or Texture.from(canvas) avoids it (measured + source).
- (claim) ref=[4] status=verified class=csp pub=2026-12 — repo csp-scan.ts flags new Function in 4 PixiJS chunks; needs an allowlist like the zod probe.
- (claim) ref=[5] status=verified class=csp pub=2024-11 — regl 2.1.1 generates code with Function.apply, needs unsafe-eval; excluded.
- (claim) ref=[6] status=verified class=version pub=2026-12 — twgl.js 7.0.5 (2026-12-01), MIT, no eval in dist (grep).
- (claim) ref=[7] status=verified class=perf pub=2026-12 — Local bench M2 Pro: Pixi WebGL 500 sprites 0.1 ms JS/frame, 2000 at 6x CPU throttle 280 fps uncapped; Canvas2D 2000 at 6x 68.6 fps; DOM 500 at 6x 35.8 fps.
- (claim) ref=[8] status=unverified class=perf pub=2026-12 — No mid-range Android numbers found for any approach; 6x CPU throttle is only a CPU proxy.
- (claim) ref=[9] status=verified class=version pub=2026-07 — Phaser 4.2.1 (2026-07-09) MIT, full build 356 KB gzip; KAPLAY stable 3001.0.19, v4000 alpha only.
- (claim) ref=[10] status=verified class=feature pub=2026-12 — Pixi ParticleContainer Particles have tint/alpha but no events/zIndex; use plain Sprites at this scale.
- (assumption) The procedural art's ramp() (purple-shifted shadows, cream highlights) cannot be reproduced by a multiply tint on a grey sheet; the report recommends per-colour runtime baking (lead's reading of the art page).
- (decision) Verdict: PixiJS 8.23.0 WebGL, imperative (no @pixi/react), pixi.js/unsafe-eval, Texture.from(canvas) of runtime-baked per-colour atlases, csp-scan allowlist; runner-up Canvas 2D with the same atlases.
