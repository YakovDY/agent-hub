# Digest canvas-webgl-r1-1 (Canvas 2D vs twgl/regl/hand-rolled WebGL2)

Format: claim | source | publisher | pub_date | accessed 2026-12-06 | confidence | class

## Findings
1. regl builds shaders/draw commands via `Function.apply(null, linkedNames.concat(src))` in lib/util/codegen.js (equivalent to new Function) -> needs `unsafe-eval`; our CSP would block it. Also found in the shipped dist/regl.min.js (1 occurrence of "Function.apply", verified from the npm tarball). | https://raw.githubusercontent.com/regl-project/regl/master/lib/util/codegen.js ; npm tarball regl@2.1.1 | regl-project (GitHub/npm) | n/a (master, fetched) | accessed 2026-12-06 | high | csp
2. regl latest 2.1.1 published 2024-11-12 (previous 2.1.0 on 2021-02-24); MIT; unpackedSize 1.21 MB; dist/regl.min.js 28.5 KB gzipped (measured locally). GitHub repo not archived, last push 2026-12-01. Open draft PR #637 (opened 2022-01, "device-independent codegen + cache") is codegen-related, not a CSP fix; no CSP-safe build found. | https://registry.npmjs.org/regl ; https://api.github.com/repos/regl-project/regl ; https://github.com/regl-project/regl/pull/637 | npm / GitHub | 2024-11-12 | 2026-12-06 | high (versions/size), med (maintenance: slow releases, repo still pushed to) | version
3. twgl.js latest 7.0.5 published 2026-12-01 (7.0.3 on 2026-11-29, 7.0.4 on 2026-11-30, 7.0.0 on 2025-07-16); MIT; unpackedSize 1.53 MB (includes all builds); repo not archived, pushed 2026-12-01. Actively maintained (greggman). | https://registry.npmjs.org/twgl.js ; https://api.github.com/repos/greggman/twgl.js | npm / GitHub | 2026-12-01 | 2026-12-06 | high | version
4. twgl.js: no `eval`, `new Function` or `Function.apply` found by grep in the published 7.0.5 dist (npm tarball) nor in src/twgl.js on master -> CSP-safe by that check. (Grep only; not a full audit of every src module.) | npm tarball twgl.js@7.0.5 ; https://raw.githubusercontent.com/greggman/twgl.js/master/src/twgl.js | npm / GitHub | 2026-12-01 | 2026-12-06 | med | csp
5. MDN canvas optimisation: pre-render repeated content to an offscreen canvas; cache images at needed size instead of scaling in drawImage; use integer coordinates (sub-pixel forces anti-aliasing work); minimise state changes and batch calls; `getContext("2d",{alpha:false})` for opaque canvas; avoid shadowBlur; use requestAnimationFrame; match backing store to devicePixelRatio. | https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas | MDN | undated (current) | 2026-12-06 | high | perf
6. WHATWG wiki: per-call overhead (API bindings + internal bookkeeping) of drawImage becomes a bottleneck at "hundreds or thousands" of calls per frame; only datapoint is a 2014-era anecdote: 60 fps for 1000 sprites on a Nexus 7 (native canvas), ~9 fps in Chromium 36 on the same demo. No measured per-call cost given. Dated, anecdotal. | https://wiki.whatwg.org/wiki/Canvas_Batch_drawImage | WHATWG wiki | ~2014 | 2026-12-06 | low | perf
7. A 2026 DEV Community post claims batched Canvas 2D 10k 64px sprites at 60 fps and WebGL2 instanced 48k at 60 fps on M3 Max, Chrome 132. Not independently verified; only seen via search snippet (page not fetched). Useful only as order of magnitude: 500-1000 sprites is far below either limit on desktop. | https://dev.to/johalputt/comparison-webgl-vs-webgpu-vs-canvas-2d-for-2026-frontend-graphics-5gib | DEV Community | 2026 | 2026-12-06 | low | perf
8. MDN: `ctx.filter` is "Limited availability", not Baseline (works in some widely used browsers only); page gives no performance data. Feature-detect required. Per-draw filter cost not documented in any source found -> unverified; do not rely on it per sprite. | https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/filter | MDN | undated | 2026-12-06 | med | feature
9. Chrome guidance for scene perf: raise object count until fps drops to find capacity, on target devices; run own test with batched drawImage vs instanced WebGL. In WebGL2 each object as its own draw call is revalidated each frame (instancing avoids this). | https://developer.chrome.com/docs/modern-web-guidance/guides/performance/large-scene-rendering (seen via search snippet only) | Chrome for Developers | n/a | 2026-12-06 | low-med | perf

## Implications (inference, mine)
- regl is out under the stated CSP. twgl.js is eval-free and active; but twgl is only a helper (buffers/programs/uniforms), and for one instanced sprite pass a ~150-line hand-written WebGL2 renderer is comparable.
- Canvas 2D: for per-group tint, pre-tinted sheet copies (one per group colour, made once on an offscreen canvas) avoid per-draw filter/composite. 10% body translucency with opaque outline cannot be done by a single globalAlpha; bake it into the sheet pixels (alpha in body, 255 in outline). Golden glow: pre-baked glow variant of the sheet or draw only for the selected sprite (one sprite, so filter/shadow is affordable). These design points are unverified by sources.

## Leads
- Run an own bench (count-until-fps-drops) on the real mid-range Android: batched drawImage (500, 1000, 2000 sprites) vs instanced WebGL2.
- Check Canvas 2D worker route: OffscreenCanvas worker from `'self'` script URL is allowed by `default-src 'self'` (worker-src falls back to child-src/script-src/default-src); not verified this run.
- Read the Chrome large-scene-rendering and web.dev canvas-performance pages in full; read the full DEV comparison for methodology.
- WebGL2 instanced approach references (webgl2fundamentals instanced drawing, texture atlas, premultiplied alpha) not fetched this run.

## Looked for, not found
- Any measured per-draw cost of ctx.filter or globalCompositeOperation switching in Chrome.
- Hard numbers for drawImage calls/frame on mid-range Android Chrome with GPU canvas (only the 2014 Nexus 7 anecdote).
- A CSP-safe regl build or an issue confirming a fix (only draft PR #637, unrelated to CSP in title).
- Guidance specific to spatial-grid hit-testing for WebGL sprites (not searched in budget; general knowledge only, unverified).
- Typical size of a hand-rolled WebGL2 instanced renderer (no source retrieved; the ~150 lines above is my unverified estimate).
