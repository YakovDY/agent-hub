# Local benchmark digest (lead, 2026-12-07)

Harness: /private/tmp/claude-501/-Users-yakivzar-Projects-agent-hub/1550cb4e-6ce3-40d6-b967-e6c958fd1161/scratchpad/bench (throwaway; src/*.js, run.mjs). Node static server sends the exact AD-80 CSP header on every response. Chrome 158.0.8127.108 headless via puppeteer-core 26.0.0, `--use-angle=metal --disable-gpu-vsync --disable-frame-rate-limit` (uncapped fps = throughput proxy, not a display rate). GPU: "ANGLE Metal Renderer: Apple M2 Pro". pixi.js 8.23.0, esbuild 0.28.2 bundle (ESM, splitting, minify).
Scene: 1600x1000 field; N slimes from a procedurally generated 8-frame 24x20 sheet (body alpha 230/255, outline+eyes 255), scale x3 nearest, per-sprite colour from 12, moving, frame every 125 ms, z-order by y every frame. "6x" = CDP CPU throttling 6x (a rough CPU proxy for a mid Android phone; GPU is NOT throttled). 4 s per run, first 30 frames dropped.

| Approach | N | CPU | fps (uncapped) | p95 frame ms | median JS ms/frame |
|---|---|---|---|---|---|
| PixiJS 8 WebGL Sprites + tint | 500 | 1x | 896 | 2.4 | 0.1 |
| PixiJS 8 WebGL | 2000 | 1x | 820 | 2.2 | 0.5 |
| PixiJS 8 WebGL | 10000 | 1x | 368 | 4.9 | 2.2 |
| PixiJS 8 WebGPU | 500 | 1x | 5039 | 0.4 | 0.1 |
| Canvas 2D drawImage, pre-tinted sheets | 500 | 1x | 1476 | 0.8 | 0.2 |
| Canvas 2D | 2000 | 1x | 473 | 2.4 | 0.8 |
| Canvas 2D | 10000 | 1x | 84.5 | 12.8 | 4.7 |
| DOM divs + CSS steps() + transform | 500 | 1x | 508 | 2.9 | 0.2 |
| DOM | 2000 | 1x | 71.6 | 19.9 | 0.8 |
| DOM | 10000 | 1x | <8 (under 30 frames in 4 s) | — | — |
| PixiJS 8 WebGL | 500 | 6x | 846 | 2.6 | 0.7 |
| PixiJS 8 WebGL | 2000 | 6x | 280 | 6.7 | 2.8 |
| Canvas 2D | 500 | 6x | 251 | 5.7 | 1.5 |
| Canvas 2D | 2000 | 6x | 68.6 | 17.3 | 6.3 |
| DOM | 500 | 6x | 35.8 | 48.8 | 1.4 |
| DOM | 2000 | 6x | <8 | — | — |

PixiJS hit test (EventBoundary.hitTest, all sprites eventMode static): 0.03 ms at 500, 0.31 ms at 10000 (1x); 0.23 ms at 500 (6x).

CSP findings (exact AD-80 header):
- `import 'pixi.js/unsafe-eval'` present: init, render, events: zero securitypolicyviolation events. | measured | high | csp
- Without that import: init throws "Current environment does not allow unsafe-eval, please use pixi.js/unsafe-eval module to enable support." and a `script-src eval` violation fires. | measured | high | csp
- `Assets.load` of a PNG with default preferences: Chrome reports "Creating a worker from 'blob:…' violates … default-src 'self'"; the page never produced a result within 60 s (no fallback observed). With `Assets.setPreferences({ preferWorkers: false })`: load ok, no violation. `Texture.from(canvas)` never touches the worker path. | measured | high | csp
- The repo's own `packages/web/scripts/csp-scan.ts` (AD-80 build gate), run over the PixiJS bundle, reports `new-function` hits in 4 chunks (dead code once pixi.js/unsafe-eval is installed, but the scan fails as written). | measured | high | csp
Bundle: PixiJS WebGL load path with default extension imports (pixi.js entry + chunks it statically imports + browserAll/webworkerAll + WebGLRenderer; WebGPU/Canvas renderer chunks excluded) = 632 KB min / 195 KB gzip. Own Canvas2D renderer page: 0.6 KB min. | measured | high | version
