# engines-dom-r1-1 digest (Phaser, KAPLAY, DOM/CSS sprites)

Format: claim | source URL | publisher | pub_date | accessed 2026-12-06 | confidence | class

## Findings
1. Phaser v4.2.1 is latest stable, released 2026-07-09 (non-prerelease); v4.0.0 stable 2026-04-10; 4.1.0 2026-04-30; 4.2.0 2026-06-19 | https://api.github.com/repos/phaserjs/phaser/releases | GitHub (phaserjs) | 2026-07-09 | 2026-12-06 | high | version
2. Phaser licence MIT; ~41k stars; last push 2026-12-05; org-owned (Phaser Studio), 2 open issues | https://api.github.com/repos/phaserjs/phaser | GitHub | 2026-12-05 | 2026-12-06 | high | ecosystem
3. Phaser 4.2.1 npm package: 1,375,080 B raw, 356,203 B gzip (full build, no tree-shaking). Custom builds not checked (unverified) | https://bundlephobia.com/api/size?package=phaser@4.2.1 | Bundlephobia | n/a | 2026-12-06 | med | version
4. Phaser v4.0.0 = ground-up WebGL renderer rebuild; tint overhauled to six modes (MULTIPLY, FILL, ADD, SCREEN, OVERLAY, HARD_LIGHT), colour and mode separate; new SpriteGPULayer (claimed up to 1M sprites in one draw call, "up to 100x faster", GPU-driven animation of position/rotation/scale/alpha/tint/frame) - vendor claim, no benchmark details. Release notes silent on Canvas renderer and on setTint/setTintFill API, so Canvas tint support in v4 is UNVERIFIED | https://github.com/phaserjs/phaser/releases/tag/v4.0.0 | Phaser (GitHub) | 2026-04-10 | 2026-12-06 | med | feature
5. Phaser 4.2.0 added "a second tint mode", alpha strategies; 4.2.1 fixed ESM namespace issues | https://api.github.com/repos/phaserjs/phaser/releases | GitHub | 2026-06-19 | 2026-12-06 | med | feature
6. CSP: historic Phaser eval issues were fixed: #1494 "CSP script-src violations" (new Function getters in Phaser.Events, fixed 2015, closed), #3441 "Arcade Physics violates CSP" closed, PR #3448 "Remove string-generated Functions for CSP policies" merged 2018, PR #3542 RTree constructed functions merged 2018. No open CSP issue found via GitHub issue search for 3.x/4.x. Not verified that v4.2.1 source has zero eval/new Function, nor how it handles blob:/data: images (issue #6835 concerns data: image feature detection; closed) | https://github.com/phaserjs/phaser/issues/1494 ; search: https://api.github.com/search/issues?q=repo:phaserjs/phaser+CSP+OR+unsafe-eval | GitHub | 2015-2018 | 2026-12-06 | med | csp
7. Official React template exists: phaserjs/template-react-ts (React 19.0.0, Vite 6.3.1, TS 5.7.2, Phaser 4; EventBus + PhaserGame component bridging React and Phaser) - Vite 6 not 8, so verify with Vite 8 | https://github.com/phaserjs/template-react-ts | GitHub (Phaser Studio) | 2026 (undated) | 2026-12-06 | med | ecosystem
8. KAPLAY: npm `latest` dist-tag is still 3001.0.19 (stable line); v4000 is only an alpha: latest 4000.0.0-alpha.27.1 released 2026-05-12 (previous alphas 2025-12 .. 2026-03; breaking changes between alphas e.g. sprite data format, pixel frame coords). Licence MIT | https://registry.npmjs.org/kaplay ; https://api.github.com/repos/kaplayjs/kaplay/releases | npm / GitHub | 2026-05-12 | 2026-12-06 | high | version
9. KAPLAY size: 4000 alpha.27.1 = 281,796 B raw / 100,890 B gzip, zero deps. 3001.0.19 size not measured | https://bundlephobia.com/api/size?package=kaplay@4000.0.0-alpha.27.1 | Bundlephobia | n/a | 2026-12-06 | med | version
10. KAPLAY maintenance active (issues/PRs through 2026-12-06, e.g. #1158 fixed 2026-08), but no CSP-related issue found by GitHub search (results were irrelevant). CSP compatibility and hundreds-of-sprites performance: UNVERIFIED (no benchmark found) | https://api.github.com/search/issues?q=repo:kaplayjs/kaplay+CSP+OR+unsafe-eval+OR+blob | GitHub | 2026-12-06 | 2026-12-06 | low | csp
11. DOM layers: web.dev gives no layer count limit or memory figures; says each layer costs memory/management and GPU texture upload, may outweigh benefit on low-memory devices; warns against promoting every element (`*{will-change:transform}`); compositing target ~4-5 ms. So 500 promoted layers on mid-range Android is a risk with no quantified evidence found | https://web.dev/articles/stick-to-compositor-only-properties-and-manage-layer-count | web.dev (Google) | undated | 2026-12-06 | med | perf
12. `image-rendering: pixelated` is Baseline widely available (since Jan 2020), applies to images in element's properties incl. descendants; MDN page text did not explicitly confirm background-image in Chrome | https://developer.mozilla.org/en-US/docs/Web/CSS/image-rendering | MDN | undated | 2026-12-06 | med | feature
13. Tint without per-colour images is feasible only as a flat silhouette: `mask-image: url(sprite.png)` + `background-color` fills the sprite's alpha shape with one colour (Baseline widely available since Dec 2023; needs HTTP(S) URL, fine for 'self'). It loses the sprite's internal shading/outline colour, so opaque outline + 10% translucent body would need two stacked elements/masks (outline sprite layer, body-alpha layer) i.e. separate mask images or sprite channel layers; multiply-style tint via blend modes/CSS filter not verified | https://developer.mozilla.org/en-US/docs/Web/CSS/mask-image | MDN | undated | 2026-12-06 | med | feature
14. Accessibility upside of real DOM elements (roles, focus, screen readers) - general, no source retrieved this run: UNVERIFIED.

## Leads
- Read Phaser 4 source/dist for `new Function`/`eval`/`Blob`/`createObjectURL` (grep the npm tarball) to settle CSP; Phaser's loader may use blob URLs for images (Loader `image.load` via XHR+blob) - check `LoaderPlugin.imageLoadType` option (unverified).
- Phaser 4 docs for Canvas renderer status and tint on Canvas; `phaser.dev` news posts for v4 migration notes.
- Chrome DevTools layer-memory benchmark of 500 `will-change: transform` elements on a mid-range Android (none found); CSS filter per-element cost (drop-shadow/ hue-rotate) benchmarks - not found.
- KAPLAY 3001.0.19 size, and a sprite-count benchmark (KAPLAY docs/Discord).
- Alternatives outside this brief: PixiJS, raw Canvas2D/WebGL with prebaked tinted atlas.

## Looked for, not found
- Any open Phaser or KAPLAY GitHub issue about CSP with v4 / current versions (searches returned only 2014-2018 closed Phaser items; KAPLAY none).
- Official Phaser claim on custom-build sizes in v4.
- Benchmarks for 500 animated DOM/CSS steps() sprites on Chrome/Android, style recalc cost, and CSS filter per-element cost.
- Phaser setTint/setTintFill documentation for WebGL vs Canvas in v4.
- KAPLAY performance figures for hundreds of sprites.
