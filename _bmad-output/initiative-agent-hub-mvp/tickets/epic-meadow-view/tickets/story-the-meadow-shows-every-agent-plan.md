---
title: 'The meadow shows every agent'
type: feature
ticket: '1'
created: '2026-12-07'
status: in-progress
baseline_revision: '1564b3df338a5456c5fb8bb2b1c87a405ab7e9e9'
route: full
route_source: auto
risk: high
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/tickets/story-the-meadow-shows-every-agent.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The hub's main screen is a page of lists; E05 makes it a pixel meadow where every agent is a slime in its project's colour, animated by its status. Nothing of the meadow exists yet: no renderer, no art port, no layout, and the AD-80 CSP scan rejects PixiJS.

**Approach:** Add `packages/web/src/meadow/` (pure model + art in node-testable TypeScript, PixiJS 8.23.0 only in `meadow/render/pixi/` behind `MeadowRenderer`, loaded lazily), restructure the desktop shell into `.hub` (sidebar over the list + meadow), port the art pages' drawing code with golden hashes, amend `csp-scan` with the pinned PixiJS allowlist, and add `npm run meadow:bench` as the runtime CSP and performance gate.

## Boundaries & Constraints

**Always:**
- The meadow reads only `RosterStore` (`getState`/`subscribe`) and the route; it sends nothing in this story (AD-82). Slime targets rebuild only on a store change, never per frame (AD-95).
- `pixi.js` is pinned exact `8.23.0` in `packages/web/package.json`; only `meadow/render/pixi/**` imports it; its entry imports `pixi.js/unsafe-eval` first; textures only via `Texture.from(canvas)`; `preference: 'webgl'`, `scaleMode 'nearest'`, `roundPixels: true` (AD-83).
- Art is a verbatim port of `slime-animations-1.html` (same arithmetic in the same order, so floats match); body pixels at alpha `round(255 × (1 − t/100))`, outline/face/effects 255 (AD-85).
- Every visible string goes through `t()` in `packages/web/src/i18n/uk.ts` (C4, AD-97); `no-literal-ui.test.ts` must stay green.
- `CONTENT_SECURITY_POLICY` text is unchanged; `eval(` stays forbidden everywhere (AD-84).

**Never:**
- Subagent slimes, click selection, glow, `sel` (story 2); gestures, shadow rule, status prompt, any command (story 3); Settings → Meadow tab, settings persistence, `Project.shape`, shapes other than dome on the meadow (story 4); the user's picked variants and random variant choice, the `appear` animation (story 5).
- `@pixi/react`, `ParticleContainer`, PixiJS filters, `Assets`, `localStorage`, any fetch/poll/WebSocket/timer to the core, any change to `RosterStore`, the contract, `/m/` or the sidebar's own status rendering.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| First snapshot | phase `loading`→`live`; sessions incl. one `ended` | slimes for non-ended sessions of active projects; ended one never drawn | — |
| Observed end | phase stays `live`; a shown session → `ended` | plays `end` once (8 frames at its fps), then removed | — |
| Removed | session leaves `sessions` | slime removed at once | — |
| Inactive / active | `project.active` false, later true | its slimes removed at once; return (new homes by seed, same positions) | unknown project id counts as active (`isProjectActive`) |
| Resync | phase `resyncing`→`live`, a session ended meanwhile | removed at once, no `end` | — |
| Burst | 10 raw changes in 1 s, `holdMs` 2000 | ≤1 shown change per hold; latest pending shown at hold end; store has all 10 | — |
| Urgent | `waiting`/`calling_user` or `ended` during a hold | shown at once, pending cleared | — |
| Unknown values | activity kind null/unknown, unknown alert | working→`think`, other main→`idle` | — |
| Atlas not baked | new colour appears | slime not drawn until its atlas is baked (idle callback) | bake error → logged, slime stays undrawn |
| Renderer fails | WebGL/init throws | meadow area shows `t("meadow.unavailable")`; sidebar works | engine destroyed |
| Narrow / hidden | width <720 px; `document.hidden` | meadow not mounted; frame loop stops and resumes on visible | — |

</intent-contract>

## Code Map

- `packages/web/src/App.tsx` -- desktop shell; today `.split` puts `ConversationPanel` beside `HomePage`; becomes `.hub`. Keep auth/pair/badge effects as they are.
- `packages/web/src/router.ts` -- `parseConversationPath`, `parseLaunchPath`, `parseAttentionPath`, `parseViewerPath`, `usePath`, `useSearch`; reuse, no change. `pages/HistoryPage.tsx` exports `parseHistoryPath`.
- `packages/web/src/styles.css` -- `.shell`, `.shell-wide` (FB-17 full-height), `.split`, `.split-sidebar`, `@media (max-width: 720px)` at ~L519–556; replace `.split*` by `.hub*`, keep FB-17's own-scroll behaviour for the conversation.
- `packages/web/src/app-state.ts` -- `roster: RosterStore`, `useRoster`; the meadow takes `roster` as its `RosterSource`.
- `packages/web/src/state/roster.ts` -- `RosterState` (`projects`, `sessions`, `phase: idle|loading|live|resyncing`); read-only for the meadow. `state/inactive.ts` `isProjectActive`. `testing/fake-socket.ts` for store tests.
- `packages/contract/src/v1/sessions.ts` -- `SessionState`, `ActivityKind`, `Session.alert`; `projects.ts` `PALETTE`, `Project.color`, `Project.active`.
- `packages/web/src/i18n/uk.ts` -- `messages`, `t(key, params)`, `plural()`; add `meadow.*` keys. `i18n/no-literal-ui.test.ts` scans every non-test `src/**` file.
- `packages/web/scripts/csp-scan.ts` (+ `.test.ts`) -- `scanScript` stops at the first `Function(` hit (`break`); zod probe exception is the model for the PixiJS one.
- `packages/core/src/api/server.ts:107` -- `CONTENT_SECURITY_POLICY`; move to `packages/core/src/api/csp.ts` and re-export from `server.ts` so nothing else changes.
- `packages/web/vite.config.ts` -- two entries (`main`, `m`); Vite 8.4 on Rolldown 1.3.4: chunk groups via `output.codeSplitting.groups` (`manualChunks`/`advancedChunks` are deprecated).
- `packages/web/src/zod-jitless.ts` -- imported first in `main.tsx`; the bench entry imports it first too.
- Art source: `slime-animations-1.html` script — `sprite(v,R,o,color)`, `SPR`/`fxSprite`, kit `A` (`slime`, `fx`, `rect`, `seg`, `ring`, `top`), `shadow`, `grass`, `GROUPS`; meadow geometry is the page's crowd: `A.R=9`, `A.sr=5`, small plot = 44×44 art px with `cx=22`, `gy=35`. Everything after `// ---- Page wiring` is page UI, not ported.
- PixiJS 8.23.0 `new Function` sites (lib): `utils/browser/unsafeEvalSupported.mjs` (`"param1","param2","param3"`), `gl/shader/GenerateShaderSyncCode.mjs` (`"r","s","sD"`), `gl/shader/utils/generateUniformsSync.mjs` (`"ud","uv","renderer","syncData"`), `shared/shader/utils/compileBufferSync.mjs`, `particle-container/.../generateParticleUpdateFunction.mjs` (`"ps","f32v","u32v"`); which survive in the build is read from the build.
- Old research harness (reference only, puppeteer-based, not reused): the research's Setup section and `digests/bench-r1-lead.md`.

## Tasks & Acceptance

Order is a tracer first: tasks 1–6 bring one idle dome per session on screen under the real CSP with the scan and the bench green; 7–12 widen to every animation, calm and motion.

**Execution:**
- [ ] `packages/web/package.json`, root `package.json`, lockfile -- add `"pixi.js": "8.23.0"` (exact); root scripts `"meadow:bench": "node packages/web/scripts/meadow-bench/run.ts"`, `"meadow:golden": "node packages/web/scripts/meadow-golden.ts"` -- AD-83, AD-98.
- [ ] `packages/web/meadow-chunks.ts` (new), `packages/web/vite.config.ts` -- export `MEADOW_PIXI_GROUP = { name: "meadow-pixi", test: /[\\/]node_modules[\\/](pixi\.js|@pixi|earcut|eventemitter3|colord|tiny-lru|ismobilejs|gifuct-js|@xmldom|parse-svg-path)[\\/]/ }` and use it in `build.rollupOptions.output.codeSplitting.groups`; after `npm run build`, list `dist/assets` and confirm every PixiJS module sits in `meadow-pixi*` files and the `m` entry's chunks reference none -- AD-83 chunk grouping (if Vite ignores `codeSplitting` under `rollupOptions`, use `build.rolldownOptions`).
- [ ] `packages/core/src/api/csp.ts` (new), `packages/core/src/api/server.ts` -- move the constant, `export { CONTENT_SECURITY_POLICY } from "./csp.ts"` -- the bench imports it without loading the server.
- [ ] `packages/web/src/meadow/art/pixels.ts` -- `PixelBuffer {width,height,data: Uint8ClampedArray; fillStyle; globalAlpha; fillRect; clearRect; drawImage(src,dx,dy[,dw,dh]) and the 9-arg form}`, nearest scaling, unpremultiplied source-over (`a = sa + da(1−sa)`, `c = (sc·sa + dc·da(1−sa))/a`, `Math.round`), `fillStyle` parses `#rgb`, `#rrggbb` (any case) and `rgba(r,g,b,a)`; `art/canvas-shim.ts` -- a canvas-like `{width,height,getContext("2d")}` over `PixelBuffer` for running page code in node -- one compositing implementation shared by port and goldens.
- [ ] `meadow/art/palette.ts`, `shapes.ts`, `sprite.ts`, `grass.ts` -- verbatim ports: `rgb`, `mix`, `ramp`, `SHAPES`, `width[]` (all four shapes, branches kept), `BAYER`, `q`, eye patterns, `sprite(v, R, pose, color, translucency)` returning a cached `PixelBuffer` (cache key as the page's, plus translucency), `grass(w, h, seed)` -- AD-85.
- [ ] `meadow/render/renderer.ts`, `meadow/render/pixi/index.ts` -- the AD-83 interface (`mount`, `setAtlas`, `dropAtlas`, `draw`, `hit`, `resize`, `destroy`) with `SlimeDraw` (`glow` always false, `shadow` null, `lift` 0 in this story) and `FieldDraw {scale, grass: {version, width, height, rgba}}`; Pixi impl: `Application.init({canvas, width, height, resolution: dpr, autoDensity: true, preference: "webgl", antialias: false, roundPixels: true, autoStart: false})`, ticker stopped, one grass sprite then one `world` container (`sortableChildren`, `scale = field.scale`), sprites pooled by id with mark-and-sweep per `draw`, atlas → `<canvas>` + `putImageData` → `Texture.from` with `source.scaleMode = "nearest"`, frame textures cached per `key|anim|frame`, sprite at `(x − ax, y − ay)`, `zIndex = z`, `alpha`; `app.renderer.render(app.stage)` once per `draw`; `hit` delegates to `model/hit.ts` over the last draw list.
- [ ] `meadow/engine.ts` (new), `meadow/Meadow.tsx` (new) -- `MeadowEngine({roster, settings, createRenderer, now, raf, doc})`: subscribes to the roster, runs `scene`, `layout`, `motion`, `smoothing`, the bake queue (one atlas per `requestIdleCallback`, `setTimeout(0)` fallback, records bake ms), the `FrameLoop`, and the summary; `Meadow.tsx` owns the `<canvas role="img" aria-label>`, a `ResizeObserver`, lazy `import("./render/pixi/index.ts")`, shows `t("meadow.unavailable")` on init failure, destroys on unmount.
- [ ] `packages/web/src/desktop-route.ts` (new), `src/HubLayout.tsx` (new), `src/wide.ts` (new), `App.tsx`, `styles.css` -- `desktopRoute(path, search)` → `{layout: "full"}` for the viewer and `/pair`, else `{layout: "hub", sidebar: "home"|"conversation"|"settings"|"metrics"|"attention"|"launch"|"history"}`; `useWideWindow()` = `matchMedia("(min-width: 721px)")` via `useSyncExternalStore` (server snapshot false); `HubLayout({sidebarWidth, sidebar, meadow})` renders `.hub` with `--sidebar-width` inline style, `<aside class="hub-sidebar">` (h1, Banner, content) and `.hub-meadow` holding `lazy(() => import("./meadow/Meadow.tsx"))` only when wide and signed in; `ConversationPanel` renders inside the sidebar (no `.split`); non-ready states and full routes keep `<main class="shell">` -- R1, AD-96.
- [ ] `packages/web/scripts/csp-scan.ts` (+ test) -- collect every `Function(` hit per file (drop the `break`); a hit is a PixiJS site only when the file's basename starts with `meadow-pixi` and the text at the hit matches one entry of `PIXI_FUNCTION_SITES` (argument-list regexes read from the built chunks); `scanDist` adds a `pixi-allowlist` finding unless the total site count equals pinned `PIXI_FUNCTION_SITE_COUNT`; the same pattern outside `meadow-pixi*` is an ordinary finding -- AD-84.
- [ ] `packages/web/scripts/meadow-bench/{run.ts,bench.html,bench-main.ts,synthetic-roster.ts,vite.bench.config.ts}` (new) -- see Design Notes; gate at 500 main slimes; info runs at 500×6 CPU throttle and 1000×1 -- AD-95, AD-98.
- [ ] `meadow/art/fx.ts`, `kit.ts`, `frames.ts`, `bake.ts` -- port `PAL`, the `SPR` entries the stand-ins use, `fxSprite`, the kit (`slime`, `fx`, `rect`, `seg`, `ring`, `top`, `shadow`, helpers `w`, `co`, `cl`, `orbit`), and `STAND_IN: Record<MainAnim, {count, fps, draw(kit, i)}>` = variant 1 of `think write search run call idle sleep stuck end`; `bakeAtlas({shape: 0, color, translucency})` → `BakedAtlas {width: 352, height: 396, rgba, cell: {w: 44, h: 44, ax: 22, ay: 35}, anims: {[id]: {count, fps, cells: [x, y][]}}}` one row per animation, shadow drawn into frames as the page does.
- [ ] `packages/web/scripts/meadow-golden.ts` (new), `meadow/art/golden.json` (generated) -- extract the page's `<script>`, cut at `// ---- Page wiring`, append `globalThis.__art = {GROUPS, A, setClear: (v) => { clear = v; cache.clear() }}; }`, run with `node:vm` and `document.createElement` → `canvas-shim`; per `PALETTE` colour × stand-in × frame draw into a 44×44 shim with `A.R=9, A.sr=5, A.v=0, A.tall=1.5, A.cx=22, A.gy=35`, `clear=.1`, hash `sha256(rgba).slice(0,16)`; export `deriveGoldens()`; `--check` exits 1 on drift -- AD-85.
- [ ] `meadow/model/{prng,settings,status-map,smoothing,scene,layout,motion,frame-loop,summary,hit}.ts` -- per Design Notes; `settings.ts` = zod `MeadowSettings` with the AD-94 keys (`animSpeed` in place of `animFps`, checkpoint 3), defaults and an in-memory store (`get`, `subscribe`), no persistence.
- [ ] `packages/web/src/i18n/uk.ts` -- `meadow.summary` (counts total/working/waiting/idle/asleep/stuck with `plural`), `meadow.unavailable`, `meadow.loading`.
- [ ] Tests -- `meadow/model/*.test.ts`, `meadow/art/{pixels,golden,translucency}.test.ts`, `meadow/imports.test.ts`, `src/desktop-route.test.ts`, `src/HubLayout.test.tsx`, `src/phone/no-meadow.test.ts`, `scripts/csp-scan.test.ts` -- each AC below.

**Acceptance Criteria:**
- Given each desktop route, when `desktopRoute` and `HubLayout` render, then every route except the artifact viewer and `/pair` gives `hub` with the meadow slot beside a sidebar of `sidebarWidth`, and the conversation, Settings and Metrics render inside the sidebar.
- Given the static import graph from `src/phone/PhoneApp.tsx` and `src/Root.tsx`, when walked, then no module under `src/meadow/` is reached statically, and `App.tsx` reaches `meadow/Meadow.tsx` only through a dynamic `import()`.
- Given scripted rosters (snapshot, start, state changes, end, remove, inactive/active, resync), when replayed through `scene` event by event, then after each event the slime id set equals the non-ended sessions of active projects, colours equal `Project.color`, and ends play only when observed.
- Given every `SessionState` × (`ActivityKind` ∪ null) × (`turn_error` ∪ null), when mapped, then exactly one animation each, all from the nine stand-ins, each with ≥5 frames.
- Given a fake clock and 10 raw changes in 1 s, when smoothed with `holdMs` 2000, then ≤1 shown change per 2 s window, the latest pending shows at the hold end, `call`/`end` show at once, and a `RosterStore` fed the same 10 events through `FakeSocket` holds each raw state in turn.
- Given the port and the page, when goldens are derived, then both equal `golden.json` for 12 colours × 64 frames; `sprite()` body pixels are alpha 230 at 10% (255 at 0%, 102 at 60%) while pixels of `ramp.line` and eye colour `#1b1030` stay 255.
- Given a fake `raf` and a document whose `hidden` flips, when the frame loop runs, then no frame is scheduled while hidden, it resumes on `visibilitychange`, and model steps are fixed 1/60 s, at most 4 per frame.
- Given the meadow sources, when `imports.test.ts` scans them, then only `render/pixi/**` imports `pixi.js` (its first import `pixi.js/unsafe-eval`), `model/**` and `art/**` import no DOM-only API, React or PixiJS, nothing imports `api/client.ts` or uses `fetch(`, `WebSocket`, `EventSource`, `XMLHttpRequest`, `setInterval` or `Assets`, and the only API imports allowed are `sendMessage` and `continueSession` from `api/sessions.ts` and `askSubagentStatus` from `api/subagents.ts` (none used yet).
- Given a dist with the pinned PixiJS sites in `meadow-pixi-x.js`, when scanned, then it passes; one extra site, a site in a non-`meadow-pixi` file, a changed count or an `eval(` anywhere fails.
- Given `npm run meadow:bench` on the Mac, when it runs, then it prints and passes: 0 policy violations, no init error, ≥120 fps uncapped, p95 frame ≤8 ms, JS p95 ≤4 ms, max bake ≤30 ms at 500 main slimes.
- Given the real app on the Mac at `/`, when the user looks, then dome slimes in project colours stand in project regions and animate by status; opening a conversation, Settings and Metrics swaps the sidebar only; the conversation still scrolls on its own with the composer in view (FB-17).

## Implementation Notes

**S1a "The meadow on the main screen" built 2026-12-09** (branch `epic-meadow-view-s1`, merged with `epic-session-roster` 201939c first; no conflicts). S1b "Status animations without flicker" is next. Details and deviations: `docs/decisions.md` 2026-12-09 "E05 S1a: the meadow on the main screen".

- Built in S1a: the `.hub` layout on every desktop route (`desktop-route.ts`, `HubLayout.tsx`, `wide.ts`), PixiJS 8.23.0 behind `MeadowRenderer` in `meadow-pixi*` chunks, the AD-84 allowlist in `csp-scan` plus `npm run meadow:bench`, the art port (`pixels`, `palette`, `shapes`, `sprite`, `grass`, `kit`, idle stand-in, `bake`) with goldens, scene diff, project regions and seeded homes, the engine with idle-time atlas baking and the frame loop, the in-memory settings module.
**S1b "Status animations without flicker" built 2026-12-09** (same branch, merged with `epic-session-roster` b9df6d6 first). Built: the other eight stand-in animations with the effects/kit port, the status map, smoothing, the `end` animation for an observed end, wandering (`motion.ts`), the AD-97 aria-label summary, full goldens for all nine animations (768 hashes), the bench rerun with motion (all gates hold), and the two S1a review mediums (build-level eager-chunk guard in `csp-scan`, settings change relayout) plus two lows. Details, deviations (54x56 atlas cell, `INSET.top` 36) and numbers: `docs/decisions.md` 2026-12-09 "E05 S1b: status animations without flicker". Story 1 is built and awaits one review pass and the user's acceptance of the visuals.

## Plan Change Log

- 2026-12-07, orchestrator (technical decisions, delegated to it by the user; the user still approves the plan at the checkpoint):
  - **Running-a-command stand-in = variant 3** (terminal), the user's pick; every other stand-in (variant 1) is already among the user's picks.
  - **`animSpeed` multiplier** (default 1, range 0.25–3) replaces `animFps`; each animation keeps the art's own fps. Update the AD-94 table in the arch-epic during the build.
  - **Split accepted:** build as two stories in this order, one review pass each, both on this branch line: **S1a "The meadow on the main screen"** (layout, `MeadowRenderer` + PixiJS renderer, CSP allowlist AD-84 and runtime check, `npm run meadow:bench`, sprite port with the idle dome, scene diff, project regions) and **S1b "Status animations without flicker"** (effects port, the stand-in status animations with full goldens, status map, smoothing, wandering, canvas summary). S1a must leave the meadow usable (idle slimes for every session) behind the same acceptance gates for CSP and performance.
  - Still the user's: OQ-E05-3 (main-agent "stuck" = idle after `turn_error`, recommended) and OQ-E05-1 (desktop only, recommended).
- 2026-12-07, the user approved the plan and the S1a/S1b split (`docs/decisions.md` 2026-12-07 "E05 answers"):
  - **Checkpoint 1 answered "no":** a main slime never shows `stuck`; drop the `idle` + `alert === "turn_error"` → `stuck` rule from the status map (that session maps to `idle`). The short tool-error animation, idle variants alternating every 2–4 min, and "selected = awake, asleep 10–30 s after the conversation closes" belong to later stories (S2 selection, S5 variants), not to S1.
  - Checkpoints 2–5 accepted as recommended (variant 3 for running, `animSpeed`, split S1a/S1b, desktop only).

## Review Triage Log

## Design Notes

**Size and status.** About 2,900 production lines plus ~1,100 test lines and the generated `golden.json` (~45 KB); `oversized`. Story 1 is listed blocked by `tickets.py next` only because E01–E03 stories await the user's acceptance in the tree; E01–E04 are built and merged, so it proceeds.

**Plan checkpoint — the user decides before implementation** (the plan is written with each recommendation):
1. Main-slime `stuck` = idle with `alert: turn_error` (OQ-E05-3). Recommended: yes.
2. Stand-in for "running a command": variant 1 (gears) is not among the user's picks; variant 3 (terminal) is. Recommended: use variant 3 now (one table entry, same work); every other variant 1 is already a pick. Plan default stays variant 1 until the user says so.
3. Animation speed: the art gives each animation its own fps (4–10). Recommended: keep those and replace AD-94's `animFps` (8) with `animSpeed` (multiplier, default 1, range 0.25–3); the build amends the AD-94 table row. `settings.ts` holds the AD-94 keys with `animSpeed` in place of `animFps`.
4. Size: ~4,000 changed lines. Recommended: keep one story (one review pass, one lane), built tracer-first. Alternative split: S1a "the meadow on the main screen" (layout, renderer, CSP allowlist, bench, sprite port with an idle dome, scene, regions) and S1b "status animations without flicker" (fx and kit port, nine stand-ins with full goldens, status map, smoothing, wander, summary).
5. Phone (OQ-E05-1): recommended desktop only; this plan builds desktop only (AD-96).

**Status map** (`status-map.ts`, first match): `ended`→`end`; `waiting` or kind `calling_user`→`call`; `asleep` or kind `sleeping`→`sleep`; `idle`→`idle` (also with `alert: turn_error`, user 2026-12-07); `working` + `thinking|writing|searching|running`→same name; `working` otherwise→`think`; anything else→`idle`.

**Smoothing** (per slime `{shown, since, pending}`): `apply(raw, now)`: raw = shown → clear pending; raw ∈ {call, end} → show now, clear pending; `now − since ≥ holdMs` → show now; else pending = raw. `tick(now)` each frame shows pending when `since + holdMs` is reached. Animation frame = `floor((now − since)/1000 × fps × animSpeed) mod count`; `end` stops at its last frame and removes the slime.

**Scene** (`scene.ts`): `apply(state, prevPhase, now)` diffs targets by id `s:<sessionId>`: present = `state !== "ended"` and `isProjectActive`. A session newly `ended` while it has a live slime and `prevPhase === "live" && state.phase === "live"` → `leaving` with `end`; every other disappearance → removed at once. New slimes fade in (`alpha` 0→1 over 300 ms) at their home.

**Layout** (`layout.ts`): field in art px = `floor(cssW / s) × floor(cssH / s)`; `s` = largest integer ≤ `slimeScale` with `n × 24 × 20 ≤ 0.35 × fieldArea(s)`, min 1. Regions: active projects with slimes sorted by `name` then `projectId`, `rows = ceil(sqrt(P))`, filled row by row; row height ∝ Σ(count+1), cell width ∝ count+1 within the row; inset 12 px on x, 24 px on top, 4 px on the bottom so a 44-cell is not clipped. Home = region point from `mulberry32(fnv1a(sessionId))`. Recompute only when the project set, counts or field size change.

**Motion** (`motion.ts`, main only): rest 1–4 s then walk at `moveSpeed` toward a seeded random point in the region; no movement while `sleep`, `call`, `end` or `moveSpeed` 0; a region change re-picks the target inside the new region and the slime walks there.

**Bench** (`run.ts`): Vite `build()` with `vite.bench.config.ts` (root `scripts/meadow-bench`, same `MEADOW_PIXI_GROUP`) into `os.tmpdir()`; `node:http` server sending `CONTENT_SECURITY_POLICY` from `packages/core/src/api/csp.ts` on every response; Chrome from `CHROME_PATH` or `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` with `--headless=new --remote-debugging-port=0 --user-data-dir=<tmp> --use-angle=metal --enable-gpu --ignore-gpu-blocklist --disable-gpu-vsync --disable-frame-rate-limit --window-size=1700,1100`; read `DevTools listening on ws://…` from stderr; built-in `WebSocket` CDP: `Target.createTarget`, `Target.attachToTarget {flatten: true}`, `Runtime.enable`, `Log.enable` (count `Log.entryAdded` errors matching `Content Security Policy|Refused` and `Runtime.exceptionThrown` as violations), `Emulation.setCPUThrottlingRate` for the info run, poll `window.__meadowBench`. `bench-main.ts` imports a `violations.ts` module first (`securitypolicyviolation` listener), then `zod-jitless`, mounts `MeadowEngine` with `synthetic-roster.ts` (12 projects, n sessions, 20% change status every 250 ms) and the real Pixi renderer, drops 30 frames, measures 4 s through `FrameLoop`'s timing hook. Missing Chrome → print a skip notice, exit 0.

## Verification

**Commands:**
- `npm run build` -- expected: builds and `csp:scan` passes with the PixiJS allowlist.
- `npm run typecheck && npm run lint` -- expected: clean.
- `npx vitest run packages/web` -- expected: all web tests pass, including the new meadow, layout, import, golden and csp-scan tests.
- `npm run meadow:golden -- --check` -- expected: no drift between the page and `golden.json`.
- `npm run meadow:bench` -- expected: PASS line with 0 violations and the AD-95 numbers at 500 slimes.
- `npm test` -- expected: full suite green (no real-`claude` e2e needed: no hook, session host or roster reducer change).

**Manual checks (if no CLI):**
- `npm run dev`, open the desktop window ≥720 px: meadow beside the sidebar, slimes in project colours; switch a project inactive in Settings → its slimes leave, and return when re-activated; narrow the window below 720 px → the meadow unmounts.

## Auto Run Result

Status: built, awaiting review (S1a and S1b built 2026-12-09)
The story is not done until the review pass and the user's acceptance of the visuals.
