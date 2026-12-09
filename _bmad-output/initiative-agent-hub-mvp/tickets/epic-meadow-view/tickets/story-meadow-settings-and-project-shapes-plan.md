---
title: 'Meadow settings and project shapes'
type: feature
ticket: '4'
created: '2026-12-09'
status: ready-for-dev
baseline_revision: 'f1dc34f84e32e576b8a0ccebce64a721add2fa69'
route: full
route_source: auto
risk: low
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/tickets/story-meadow-settings-and-project-shapes.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/contract.yaml'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-shapes-2.html'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-animations-1.html'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** The meadow's numbers live in an in-memory store with no UI (`meadow/model/settings.ts`, a module singleton in `Meadow.tsx`), so the user cannot tune them and a reload loses nothing because nothing can be changed. Every slime is a dome (`SHAPE_DOME = 0` in `engine.ts`), and a project has no shape in the core. The art already holds all four shapes (`art/shapes.ts`, `art/sprite.ts`), but only the dome is baked and golden-tested. The 54×56 cell clips the tallest shape: measured on f1dc34f, the drop's "!" bubble touches row 0.

**Approach:** Move the settings schema and a persistent store out of `meadow/`, to `src/meadow-settings/` (IndexedDB record in the existing `device` store, clamp on read and on write, a subscribe hook), so the desktop Settings page, `HubLayout` (sidebar width) and the lazy meadow share one instance. Add a "Галявина" section of number fields to `SettingsPage`. Add `Project.shape` end to end (migration 0018, store, contract, commands) and a shape picker in `ProjectsSettings` with previews from a lazy `meadow/ShapePreview.tsx`. Thread the project's shape through scene → atlas keys → bake. Grow the cell by 6 rows. Extend the golden script to all four shapes.

## Boundaries & Constraints

**Always:**
- AD-94: settings are bounded numbers only; one record under key `meadow-settings` in IndexedDB `agent-hub` / `device`, opened at version 1 (never bump: `auth/device-store.ts` and sign-in depend on it). Clamp on read and on set; unreadable means defaults. Never sent to the core.
- AD-93: shape is core data. The web never invents one. An unknown or absent shape draws as dome.
- AD-85: art changes only through the port, with page-equals-port goldens. Body alpha `round(255 × (1 − t/100))`, outline and face 255.
- AD-96: no module under `src/meadow/` is statically reachable from `Root.tsx` or `phone/PhoneApp.tsx`. `App.tsx` reaches `meadow/` only through `import()`. `ProjectsSettings` reaches `meadow/ShapePreview.tsx` only through `import()`.
- Every new visible string goes through `t()` in `i18n/uk.ts` (no-literal-UI test). Inputs have visible labels.

**Never:**
- A new core command, event, error code or HTTP path; a request from `meadow/`; `localStorage` for meadow settings; a non-numeric meadow setting.
- Changes to the CSP, the PixiJS allowlist count, `/m/`, the roster store and reducers, the status table, smoothing, the gesture or prompt models, any existing animation's drawing.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| First start | no `meadow-settings` record | defaults; nothing written until a change | — |
| Stored record | `{moveSpeed: 25, slimeScale: 9, foo: 1, holdMs: "x"}` | `moveSpeed` 25, `slimeScale` 6 (clamped), `holdMs` default, `foo` dropped | — |
| IndexedDB broken | `indexedDB` undefined, open throws, get rejects | all defaults; meadow mounts; section works in memory | write failure → note "Не вдалося зберегти на цьому пристрої" |
| Typing in a field | value within bounds | applied at once (store `set`), saved after 300 ms quiet | — |
| Leaving a field | empty / NaN / out of bounds | empty or NaN → last applied value; out of bounds → nearest bound; the field shows it | — |
| Reset | "Скинути до типових" | every key back to default, applied and saved | — |
| `sidebarWidth` | 600 | `HubLayout` `--sidebar-width: 600px` without reload | — |
| `translucency` | 30 | atlases re-bake; the old ones stay drawn until each new one is ready | — |
| Shape change | `project.updated` with `shape: drop` | that project's main and sub atlases re-bake as `1|color|…`; the slimes keep drawing the old atlas until the new one is ready, then it is dropped | — |
| Unknown shape | `shape` absent or `"blob"` in a project | drawn as dome | — |
| `projects.update` shape | `{shape: "eared"}` | accepted, stored, `project.updated` with the full project | `{shape: "blob"}` → 400 `bad_request`, nothing stored or announced |
| `projects.update` empty | `{projectId}` only | 400 `bad_request` (name, colour or shape required) | — |
| Register | no `shape` | `dome` | invalid → 400 `bad_request` |
| Migration | existing store at 0017 | 0018 adds `shape TEXT NOT NULL DEFAULT 'dome'` | stored value outside the enum → read as `dome` |
| Picker before the art loads | `ShapePreview` chunk pending or failed | buttons show names only; choosing still works | — |

</intent-contract>

## Code Map

Read on `epic-session-roster` at f1dc34f (S1a, S1b, stories 2 and 3, FB-30 part 1).

- `packages/web/src/meadow/model/settings.ts` -- `SETTING_FIELDS` (10 keys with default/min/max/step), zod `MeadowSettings`, `DEFAULT_SETTINGS`, in-memory `createSettingsStore` (`set` throws on out-of-bounds via zod). Imports `sidebar-width.ts` for the default.
- `packages/web/src/meadow/Meadow.tsx` -- module singleton `const settings = createSettingsStore()` passed to `MeadowEngine`.
- `packages/web/src/meadow/engine.ts` -- `SHAPE_DOME = 0`, `atlasKey(color, size, sel)` = `0|color|size[|sel]`, `#syncAtlases` (bakes keys in use, drops unused at once), `#scheduleBake` (parses the key with `split("|")`, bakes with `SHAPE_DOME`), translucency re-bake keeping old atlases drawn (`#bakedTranslucency`), `HEADROOM = 20` for bubble anchors (line ~255), settings subscription → `#refresh(true)`.
- `packages/web/src/meadow/model/scene.ts` -- `Scene.apply` maps `projectId → color` and sets `slime.color` (also for subagents from the parent); add `shape` the same way.
- `packages/web/src/meadow/model/layout.ts` -- `INSET = {x: 12, top: 36, bottom: 4}` (top room for the "!" bubble).
- `packages/web/src/meadow/art/{kit,shapes,sprite,bake,dot}.ts` -- `CELL {w:54,h:56,cx:24,gy:47}`; `SHAPES` (dome, drop, cube, eared, with `tall`, `face`); `sprite(v, R, pose, color, t)` already handles every shape (eared ears in `inside`); `bakeAtlas({shape, …})` and `BakedAtlas.body` per shape; `drawDot` places the dot from `tall` (misses the eared ears).
- `packages/web/src/meadow/art/atlas.test.ts` -- cell-edge test (dome only, 12 colours, 30 s timeout).
- `packages/web/scripts/meadow-golden.ts` -- `deriveGoldens()`: per row sets `A.v = 0, A.tall = 1.5` (also for the sparks pass) and bakes the port with `shape: 0`; keys `<kind>|<anim>|<colour>|<frame>` (4,008). `art/golden.test.ts` asserts the key count.
- `packages/web/scripts/meadow-bench/{synthetic-roster,bench-main,run}.ts` -- 12 projects, no shape.
- `packages/web/src/meadow/imports.test.ts`, `packages/web/src/phone/no-meadow.test.ts` -- the static-import guards.
- `packages/web/src/sidebar-width.ts`, `App.tsx` (line ~207 `sidebarWidth={DEFAULT_SIDEBAR_WIDTH}`), `HubLayout.tsx` -- sidebar width today.
- `packages/web/src/auth/device-store.ts` -- private `open()` (version 1, creates store `device`) and `run()`; key `self` is the device record.
- `packages/web/src/pages/SettingsPage.tsx` -- sections with `<h2>`, `ProjectsSettings` first; `phone/PhoneSettings.tsx` imports `DevicesList` from it (so it is statically reachable from the phone entry).
- `packages/web/src/pages/ProjectsSettings.tsx` -- `PalettePicker` (buttons with `aria-pressed`, `.swatch`), `RegisterForm`, `ProjectItem.update({name?, color?})` with `projectFailureText`; `CODE_TEXT`.
- `packages/web/src/api/projects.ts` -- `registerProject`, `updateProject(token, {projectId, name?, color?})`.
- `packages/web/src/components/Toggle.tsx` -- FB-29 switch (not used: no boolean settings).
- `packages/contract/src/v1/projects.ts` (`Project`), `commands.ts` (`ProjectsRegister`, `ProjectsUpdate` with `.refine(name || color)`); `packages/contract/scripts/contract-check.ts`.
- `packages/core/src/store/projects.ts` (`ProjectRow`, `fromRaw`, `toWireProject`, insert/update SQL), `packages/core/src/api/project-commands.ts` (register/update handlers, `project.updated` after commit), `packages/core/migrations/0017-fb26-unseen.sql` (highest).

## Tasks & Acceptance

Order is a tracer: tasks 1–5 give the settings section with persistence (a usable checkpoint commit). Tasks 6–11 add shapes.

**Execution:**
- [ ] `src/meadow-settings/schema.ts` (new), `meadow/model/settings.ts` -- move `SETTING_FIELDS`, `SettingKey`, `MeadowSettings`, `DEFAULT_SETTINGS` (with `DEFAULT_SIDEBAR_WIDTH` folded in; `sidebar-width.ts` re-exports or is removed) to the new pure module; add `clampSettings(raw: unknown): MeadowSettings` (object check; per key: finite number → clamp to `[min, max]`; else default; unknown keys dropped) and `clampValue(key, n)`. `meadow/model/settings.ts` re-exports these and keeps `SettingsStore`/`createSettingsStore`, now clamping on `set` instead of throwing -- AD-94.
- [ ] `src/meadow-settings/store.ts` (new), `auth/device-store.ts` -- export a small `deviceKv = {get(key), put(key, value)}` from `device-store.ts` over the same `open()`/`run()` (version 1; the store already exists). `createPersistentSettingsStore({kv, debounceMs: 300, schedule?})` wraps `createSettingsStore`: `load()` reads `meadow-settings` once (errors → defaults, never throws), then `set` + notify; every `set`/`reset` saves after 300 ms of quiet; a failed save sets `saveError` (subscribable) and keeps the value. Export the page singleton `meadowSettings` and `useMeadowSettings()` (`useSyncExternalStore`). `load()` is idempotent and starts on the first `useMeadowSettings()` subscription or engine start, so the phone layout never reads the record -- AD-94.
- [ ] `meadow/Meadow.tsx`, `App.tsx`, `HubLayout.tsx` -- the meadow uses `meadowSettings` instead of its own singleton; `App.tsx` passes `useMeadowSettings().sidebarWidth` to `HubLayout` -- R10.
- [ ] `pages/MeadowSettings.tsx` (new), `pages/SettingsPage.tsx`, `styles.css`, `i18n/uk.ts` -- section "Галявина" after Projects: a two-column grid of `<label>` + `<input type="number" min max step inputMode="decimal">` per key in `SETTING_FIELDS` order. Local text state per field: a valid in-bounds number applies at once (`meadowSettings.set`); blur/Enter clamps (empty/NaN → the last applied value); the field follows outside changes when not focused. "Скинути до типових" button. Save-error note (`role="status"`). Keys `meadowSettings.heading`, `meadowSettings.<key>` (label with unit: "Розмір слайма, ×", "Розмір субагента, ×", "Швидкість руху, пікс/с", "Швидкість субагента, ×", "Радіус субагентів, пікс", "Швидкість анімації, ×", "Затримка зміни анімації, мс", "Висота підйому, пікс", "Прозорість тіла, %", "Ширина бічної панелі, пікс"), `meadowSettings.reset`, `meadowSettings.saveFailed` -- R10, AD-97.
- [ ] Tests for tasks 1–4: `meadow-settings/schema.test.ts` (clamp matrix), `store.test.ts` (fake kv: load valid / partial / garbage / throwing; debounced save with a fake scheduler; save error; reset), `pages/MeadowSettings.test.tsx` (`renderToStaticMarkup`: one number input per key with min/max/step/value and a label; the field-logic helper tested as a pure function: in-bounds applies, blur clamps, empty restores), `engine.test.ts` (a `set` reaches the scene: `moveSpeed`, `slimeScale` relayout, `translucency` re-bake keeps old atlases drawn) -- R10.
- [ ] `packages/core/migrations/0018-e05-project-shape.sql`, `core/src/store/projects.ts` -- `ALTER TABLE projects ADD COLUMN shape TEXT NOT NULL DEFAULT 'dome'` (forward-only header like 0015); `ProjectRow.shape` (`SlimeShape`), `fromRaw` maps unknown → `dome`, insert and update SQL write it, `toWireProject` emits it -- AD-93.
- [ ] `packages/contract/src/v1/projects.ts`, `commands.ts` -- `SlimeShape = z.enum(["dome","drop","cube","eared"])`, `SLIME_SHAPES`; `Project.shape: SlimeShape`; `ProjectsRegister.shape?`, `ProjectsUpdate.shape?`, refine "name, color or shape is required". `npm run contract:check` additive only -- contract.yaml.
- [ ] `core/src/api/project-commands.ts` -- register stores `body.shape ?? "dome"`; update applies `shape` like `color` (zod already rejects a bad value with 400 `bad_request` before `run`). Tests in the existing project-command and migration test files: update with each shape, bad shape 400 with no event and no store change, register default and explicit, migration on a 0017 store gives `dome`, an unknown stored value reads as `dome`, `project.updated` carries `shape` -- AD-93.
- [ ] `api/projects.ts`, `pages/ProjectsSettings.tsx`, `meadow/ShapePreview.tsx` (new), `i18n/uk.ts`, `styles.css` -- `updateProject`/`registerProject` take `shape?`; `ShapePicker` (fieldset, legend "Форма", four buttons `aria-pressed`, visible names `projects.shape.dome|drop|cube|eared` = "Купол", "Крапля", "Желейний кубик", "Вухатий") beside `PalettePicker` in the edit panel and in the register form (register default `dome`); previews through `lazy(() => import("../meadow/ShapePreview.tsx"))` inside `Suspense` with a names-only fallback; `ShapePreview` draws `sprite(shapeIndex, MAIN_R, {}, color, translucency)` into a `<canvas>` via `putImageData`, CSS-scaled ×2 with `image-rendering: pixelated`, `aria-hidden`; it imports only `art/` (no `render/`, no PixiJS) -- R9, AD-93, AD-97.
- [ ] `meadow/art/kit.ts`, `art/dot.ts`, `model/layout.ts`, `art/atlas.test.ts` -- `CELL` to `{w: 54, h: 62, cx: 24, gy: 53}` (+6 rows: the drop's body is 6 px taller than the dome's; measured 2026-12-09). If the edge test still finds a pixel on the edge for some shape, grow `h` and `gy` together by the smallest amount that clears it, and record it. `INSET.top` 36 → 42. `drawDot` places the dot 3 px above the top of the resting sprite's opaque pixels for that shape (so the eared ears are cleared). The cell-edge test runs every shape × atlas kind × animation × frame in one colour (geometry does not depend on colour; a separate assertion checks that alpha masks are equal across the 12 colours for one shape and one row). A dot test per shape: a ≥1 px gap above the body -- AD-85, S1b review low.
- [ ] `meadow/model/scene.ts`, `meadow/engine.ts`, `render/renderer.ts` (type only) -- `shapeIndex(shape: string | undefined): number` (`SLIME_SHAPES.indexOf`, unknown → 0); `Slime.shape` from the project (subagents from the parent), updated on `project.updated` like the colour; `atlasKey(shape, color, size, sel)`; `#scheduleBake` bakes with the key's shape; a slime whose new key is not ready yet draws its last ready key (kept until the new one is ready, then dropped), as the translucency re-bake does. Bubble anchor: `HEADROOM` replaced by the atlas's `body` top (ground y − (gy − body.y)) per shape and size -- R9, AD-85.
- [ ] `scripts/meadow-golden.ts`, `art/golden.json`, `art/golden.test.ts` -- loop shapes 0–3: set `A.v = shape, A.tall = SHAPES[shape].tall` for the row and the sparks pass; bake the port with `shape`; keys `<shape>|<kind>|<anim>|<colour>|<frame>` (4 × 4,008 = 16,032; about 800 kB of JSON, generated). Load `slime-shapes-2.html` as a fourth page and hash its own `sprite(v, 9, 0, color, false)` rest sprite for 4 shapes × 12 colours against the port's resting `sprite(v, 9, {}, color, 10)` under keys `rest|<shape>|<colour>`. If the shapes page's rest sprite differs from the animation pages' by design (different pose arguments), stop and report the difference; do not change the port (the animation pages are the art source, AD-85). Update the count assertion -- R9.
- [ ] `scripts/meadow-bench/{synthetic-roster,bench-main}.ts` -- projects get `shape = SLIME_SHAPES[i % 4]`; one `project.updated` changes a project's shape mid-run (a re-bake under load); the gate is unchanged (0 violations, drawn = scene, ≥120 fps, frame p95 ≤8 ms, JS p95 ≤4 ms, bake ≤30 ms) -- R11, AD-95.
- [ ] Guards -- `phone/no-meadow.test.ts`: add `ProjectsSettings` and `SettingsPage` reach `meadow/` only through `import()`; `src/meadow-settings/` imports nothing from `meadow/`. `meadow/imports.test.ts`: `ShapePreview.tsx`'s static graph never reaches `render/`. The no-literal-UI test passes -- AD-96.
- [ ] `arch-epic-meadow-view.md`, `docs/decisions.md`, `docs/backlog.md` FB-14 -- amend AD-94 (store location `src/meadow-settings/`, clamp on set, key `meadow-settings`, section not tab), AD-85 (cell 54×62, goldens per shape), the module layout table (`MeadowSettingsTab.tsx` → `pages/MeadowSettings.tsx`, `meadow/ShapePreview.tsx`), the migration row (0018, not 0017); decisions entry "E05 story 4" with deviations, bench figures and the bundle delta.

**Acceptance Criteria:**
- Given stored records (valid, partial, out of bounds, wrong types, unknown keys) and a throwing or missing IndexedDB, when the store loads, then each key is the stored value, the clamped value or the default as in the matrix, and the load never throws.
- Given the store with a fake scheduler, when three `set`s come within 300 ms, then one write goes out with the last values. When the write rejects, `saveError` is set and `get()` still returns the new values.
- Given the Settings page rendered on the desktop, when the markup is read, then the "Галявина" section has exactly one number input per `SETTING_FIELDS` key, each with its `min`, `max`, `step`, current value and a label from `uk.ts`, plus the reset button. `PhoneSettings` renders no such section.
- Given the field logic, when a field gets `"25"`, `""` on blur, `"abc"` on blur and `"999"` on blur for `moveSpeed`, then the store sees 25, then 25 again, 25 again and 60, and the field shows the same.
- Given a mounted engine with a fake renderer, when `moveSpeed`, `slimeScale`, `sidebarWidth` (through `HubLayout`'s prop) and `translucency` change, then walking speed changes on the next steps, the layout scale changes, the sidebar width prop changes, and every atlas is re-baked while the old ones are drawn until each swap.
- Given a 0017 store with projects, when the core migrates, then every project reads `shape: "dome"`. Given `projects.update` with each of the four shapes, then the stored column and the accepted project carry it and one `project.updated` is published. With `"blob"`, a 400 `bad_request`, no store change and no event. `npm run contract:check` passes as additive.
- Given Settings → Projects, when a project is edited, then four shape buttons show with the current one pressed, and a press calls `updateProject` with `{shape}`. The register form sends the chosen shape.
- Given scripted rosters with projects of each shape and a `project.updated` that changes a shape, when replayed through the engine, then every slime's draw uses `<shape>|<colour>|<size>`, subagents use their parent's shape, an absent or unknown shape uses 0, and across the change every slime is drawn in every frame (old atlas until the new one is ready).
- Given the ports and the pages, when `npm run meadow:golden -- --check` runs, then page equals port for all four shapes, and the shapes page's rest sprite equals the port's for 4 shapes × 12 colours. No frame of any atlas of any shape touches the 54×62 cell's edge. The dot has a ≥1 px gap above every shape's body.
- Given `npm run meadow:bench` with all four shapes and a mid-run shape change, then the AD-95 gate passes with 0 violations, and `csp:scan` passes with the unchanged allowlist.
- Given the guards, when the import tests run, then no `meadow/` module is statically reachable from `Root.tsx` or `PhoneApp.tsx`, `ShapePreview` reaches no `render/` module, and the meadow still imports only the three commands.

## Implementation Notes

Built 2026-12-09 on branch `epic-meadow-view-s4` from `epic-session-roster` 7fafe8b (not the plan's baseline f1dc34f): FB-30 parts 1 and 2 were already in, so every shape also has the walk rows, the goldens cover them (4 x 5,160 hashes plus 24 resting sprites), and the cell grew to 54x62 as planned. All tasks done. Details, bench figures and deviations: `docs/decisions.md` "E05 story 4: meadow settings and project shapes".

- Deviation: the shapes page's resting sprite equals the port's for the dome and the cube only (the page draws the drop's lean and the eared shape's ear wobble from its frame phase); `REST_SHAPES = [0, 2]`. Port unchanged, as the plan said.
- Deviation: the shape previews load through a dynamic `import()` in an effect (not `React.lazy`/`Suspense`), so a failed chunk leaves the names instead of throwing into the page.
- Addition: a shape or colour change keeps each slime on its old atlas until the new one is baked (`#shown`/`#promote`); colour changes used to drop the old atlas at once.
- Addition: `golden.json` (about 1 MB) is in the biome ignore list.
- The base/extra atlas split was not needed: bake max 24.8 ms (budget 30) with atlases baked lazily per shape in use.

## Plan Change Log

## Review Triage Log

## Design Notes

**Size.** About 750 production lines: settings schema and store ~170, section ~150, core (migration, store, commands) ~50, contract ~20, shape picker and preview ~130, engine/scene shape threading and the bubble anchor ~80, cell/dot/layout ~20, golden script ~60, bench ~20, strings and CSS ~50. Plus ~600 test lines and about 16,000 regenerated `golden.json` lines. Smaller than S2 or S3: one build, one review pass. Stop rule: if the build passes 1,500 hand-written production lines before task 6, commit the settings tracer (tasks 1–5) and finish the shapes as S4b on the same branch.

**Decisions for the user** (the plan follows each recommendation; there is no plan checkpoint, so the build takes the recommendation unless the user says otherwise before pickup):
1. **Section or tab.** The epic says "a Meadow tab"; the Settings page today is one column of sections (Projects, Devices, Notifications, Core) with no tab bar. Recommended: a "Галявина" section with its own heading after Projects, like the others. Alternative: a tab bar on the Settings page (new UI for one entry).
2. **When a value applies.** Recommended: live while typing, for every value inside the bounds, so the user sees the meadow change as they type (R10 "live"); out-of-bounds input is clamped when the field is left. Alternative: apply on Enter or blur only.
3. **Where the shape is chosen.** Recommended: in the project's edit panel ("Змінити") beside the colour, and in the register form (default dome), with pixel previews in the project's colour. Alternative: in the edit panel only (new projects start as domes).
4. **On/off switches.** None in this story: every meadow setting is a number (AD-94, the user's "only plain numeric values" in FB-14), so FB-29's `Toggle` has nothing to switch here. Recommended: keep it that way (`moveSpeed` 0 already stops wandering). If the user wants a switch (for example "pause the meadow"), it becomes a later story with `Toggle`.

**Settled, not asked:** storage is per device in IndexedDB (AD-94, arch review 2026-12-07; the meadow is desktop-only, AD-96). Syncing settings through the core would need a new API, which C1 rules out for a view preference.

**Technical decisions taken here** (orchestrator; recorded in the build's decisions entry):
- The store and schema leave `meadow/` for `src/meadow-settings/`: `HubLayout` (eager) needs the live sidebar width, and `SettingsPage` is statically reachable from `PhoneSettings`, while `meadow/` must stay unreachable from the phone entry. `meadow/model/settings.ts` re-exports them so model code keeps its imports. The eager bundle grows by about 2 kB; zod is already eager.
- `set` clamps instead of throwing, so a stray value can never break the frame loop. The zod schema still describes the shape for read validation.
- Writes are debounced 300 ms (typing "1500" writes once). Reads happen once at start; another tab's changes are not followed (one window in practice).
- `meadow-settings` shares the `device` store with key `self`. `clear()` (unpair) deletes only `self`, so settings survive re-pairing, which is right for a per-device view preference.
- One cell for every shape (54×62, ground at y 53) rather than a cell per shape: one anchor for the renderer, the layout and the golden script. Atlases grow about 11% (main 432×992). The measured bake max of 17 ms (S3) has room under 30 ms.
- The cell-edge test drops from 12 colours to 1 colour per shape, plus an assertion that alpha masks are equal across colours. That covers 4 shapes in about a third of today's runtime instead of 4× it.
- Goldens keep all 12 colours for every shape (16,032 hashes, about 800 kB). `--check` measures about 1.5 s today, so about 6 s after. Colour × shape interactions (the cube's own shading branch) stay covered.
- Shape previews come from a lazy `meadow/ShapePreview.tsx` that imports only `art/`. Vite gives it a small shared chunk with the art modules. PixiJS never loads for Settings, and the phone never loads it.
- A shape change keeps the old atlas drawn until the new one is ready (as the S1b translucency fix did), so no slime blinks out. The subagents follow their parent's shape.
- The bubble anchor uses the baked atlas's body box instead of the fixed `HEADROOM` 20, so bubbles sit above a drop's head and the eared shape's ears.

**Not in this story:** the user's live check of the settings and the shapes (story 5 manual acceptance); per-shape tuning of art (the four shapes are accepted as drawn); the phone.

## Verification

**Commands:**
- `npm run build` -- expected: builds; `csp:scan` passes with the unchanged PixiJS allowlist and no `meadow-eager` finding.
- `npm run typecheck && npm run lint` -- expected: clean.
- `npm run contract:check` -- expected: additive only (`Project.shape`, optional `shape` on register and update).
- `npx vitest run packages/web packages/core packages/contract` -- expected: all pass, including the new settings, section, shape, migration, cell-edge, dot and golden tests.
- `npm run meadow:golden -- --check` -- expected: no drift; page equals port for four shapes; the shapes page's rest sprites equal the port's.
- `npm run meadow:bench` -- expected: PASS, 0 violations, the AD-95 numbers, with all four shapes and a mid-run shape change.
- `npm test` -- expected: full suite green. The real-`claude` e2e suite is not needed: no hook, session host or roster reducer change. The project store and commands change, but they have unit tests.

**Manual checks (if no CLI):**
- `npm run dev`, desktop window ≥720 px: Settings → "Галявина": change movement speed, slime size, translucency and sidebar width and watch the meadow and sidebar change at once; reload and see the values kept; type 999 and leave the field to see it clamped. Settings → Projects → "Змінити": pick each shape and watch that project's slimes and subagents change shape on the meadow without disappearing; a bubble and the unseen dot sit above a drop and an eared slime.

## Auto Run Result
