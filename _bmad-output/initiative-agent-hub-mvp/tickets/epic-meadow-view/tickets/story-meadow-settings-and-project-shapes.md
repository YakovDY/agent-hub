---
id: 4
type: story
title: "Meadow settings and project shapes"
parent: epic-meadow-view
covers: [R9, R10]
after: [2]
refined: true
hitl: false
risk: low
---

# Meadow settings and project shapes

## Description

The desktop Settings page gains a "Галявина" (Meadow) section: one numeric field per meadow setting (sizes, speeds, subagent radius, animation speed, hold time, lift height, translucency, sidebar width). A change shows on the meadow at once, without a reload, and is kept on this device across reloads. Out-of-range values are clamped, and a broken store falls back to the defaults. Each project gets one of the four accepted slime shapes (dome, drop, jelly cube, eared), dome by default. The user picks the shape in Settings → Projects beside the colour, from previews drawn by the meadow's own art code. The shape is project data in the core, so every device shows the same shape.

It delivers the AD-94 persistent settings store and the settings section, the AD-93 `Project.shape` (migration, contract, `projects.register`/`projects.update`, `project.updated`), the shape picker with previews, and the meadow drawing every shape (atlases per shape, goldens for all four shapes, a cell that fits the tallest shape). Story 5 holds the user's live check of the settings and the shapes.

## Requirements

1. **One field per setting, live** (R10; AD-94)
   **Given** the desktop Settings page with the meadow mounted
   **When** it renders
   **Then** the "Галявина" section shows one labelled `<input type="number">` per `SETTING_FIELDS` key, with that key's `min`, `max` and `step`, the current value, and the unit in its label. Labels and units come from `i18n/uk.ts`.
   **When** the user types a value within bounds
   **Then** the meadow applies it on the next frame (no reload, no core request): sizes and the sidebar width relayout, `translucency` re-bakes the atlases (the old ones stay drawn until the new ones are ready), and speeds, radius, hold and lift height apply to the running scene.
   **When** the field is left (blur or Enter) with an empty value, a non-number or a value outside the bounds
   **Then** the value is clamped to the nearest bound (empty or non-number: back to the last applied value) and the field shows it. "Скинути до типових" puts every field back to its default.

2. **Kept per device across reloads** (R10; AD-94)
   **Given** a changed value
   **When** the page reloads
   **Then** the meadow and the sidebar start with that value. Values live as one record under the key `meadow-settings` in the existing IndexedDB `device` store of the `agent-hub` database (version 1, no bump). They are never sent to the core, and unpairing the device leaves them.
   **Given** a stored record with a missing key, an unknown key, a non-number, a value out of bounds, or an IndexedDB that throws or is missing
   **When** it is read
   **Then** missing and non-number values take the default, out-of-bounds values are clamped, unknown keys are dropped, and an unreadable store gives all defaults. The meadow still mounts. A failed write keeps the value live in memory, and the section shows "Не вдалося зберегти на цьому пристрої".

3. **The project's shape is core data** (R9; AD-93; contract.yaml)
   **Given** a core with the new migration
   **When** it starts on an existing store
   **Then** every existing project has `shape: "dome"`. `Project.shape` is in the snapshot's projects, in the accepted results of the project commands and in every `project.*` event that carries a project.
   **When** `projects.update {projectId, shape}` comes with one of `dome | drop | cube | eared`
   **Then** the stored column changes, the command is accepted with the full project, and `project.updated` carries the new shape. `projects.register` takes an optional `shape` (omitted: `dome`).
   **When** the shape is any other value
   **Then** the command is a 400 (`bad_request`), and nothing is stored or announced. "At least one field" in `projects.update` now means name, colour or shape. A stored value outside the enum is read as `dome`. `contract:check` reports the change as additive only.

4. **The shape picker with previews** (R9; AD-93, AD-97)
   **Given** Settings → Projects
   **When** a project is being edited (and in the register form)
   **Then** beside the colour there is a four-way shape picker: four buttons with `aria-pressed`, each with a pixel preview of that shape in the project's colour at the current translucency, and the shape's name ("Купол", "Крапля", "Желейний кубик", "Вухатий"). Choosing one sends `projects.update {shape}` through the same busy and error path as the colour. The register form sends the chosen shape with `projects.register` (default dome). The previews are drawn by `meadow/art` in a lazily loaded module, so the phone entry and the eager bundle do not load the art code. Until that module loads, the buttons show only the names. The phone ignores the field.

5. **Every shape on the meadow** (R9; AD-85)
   **Given** projects with each of the four shapes
   **When** the meadow draws them
   **Then** each main slime and each of its subagents is drawn in its project's shape from atlases keyed `shape|colour|size[|sel]`. A shape change in `project.updated` re-bakes that project's atlases and swaps them in without the slimes disappearing. Hit boxes, bubble anchors and the unseen dot follow each shape's own body (a drop is taller, the eared shape's ears stick out above the body). An unknown or missing shape draws as a dome.

6. **Goldens for all four shapes; nothing clipped** (R9; AD-85)
   **Given** the ported art and the art pages' own drawing code, with the page's shape set to each of the four
   **When** `npm run meadow:golden -- --check` runs
   **Then** page and port hashes are equal for every shape × atlas kind (`main`, `main-sel`, `sub`, `sub-sel`) × animation × colour × frame, and they equal the committed `golden.json`. The resting sprite of each shape also equals the accepted shapes page (`slime-shapes-2.html`) in all 12 colours at 10% translucency. No frame of any atlas, for any of the four shapes, has a pixel on the cell's outer edge.

7. **Still smooth, still no load** (R11; AD-84, AD-95)
   **Given** `npm run meadow:bench` at 500 + 500 with the projects spread over all four shapes and the story 3 scenario
   **When** it runs
   **Then** no `securitypolicyviolation` fires, the AD-95 numbers hold (≥120 fps uncapped, frame p95 ≤8 ms, JS p95 ≤4 ms, every bake slot ≤30 ms), and `csp-scan` passes with the unchanged PixiJS allowlist. The meadow import test still shows only the three commands. The settings section and the shape picker call no API beyond `projects.update` and `projects.register`.

## Boundaries

- Must not change: the CSP and the PixiJS allowlist count, `/m/`, the IndexedDB version or the device record, the roster store and reducers, the status table, the gesture and prompt rules, any existing animation art.
- Must not include: non-numeric meadow settings or a meadow on/off switch (AD-94; FB-14 "only plain numeric values"), settings synced through the core, shape on the phone, new art for shapes beyond the accepted four, the random choice among picked variants (story 5).
- Must not add: a new core command, event or error code (the shape rides `projects.update`/`projects.register`/`project.updated`), a request from the meadow, `localStorage` for meadow settings.

## References

- parent: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/epic-meadow-view.md`, sections Requirements (R9, R10), Constraints (C1, C4, C5)
- architecture: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/arch-epic-meadow-view.md`, sections Meadow settings (AD-94 table), Project shape, Data schema and migrations, Art baking; AD-85, AD-93, AD-94, AD-96, AD-97
- contract: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/arch-epic-meadow-view/contract.yaml` (`SlimeShape`, `Project.shape`, register/update bodies)
- design: `_bmad-output/initiative-agent-hub-mvp/tickets/epic-meadow-view/ux-slimes/slime-shapes-2.html` (the four accepted shapes, names, 10% translucency), `slime-animations-1.html` (shape switch on the page, used by the goldens)
- decisions: `docs/decisions.md` 2026-12-05 "Slime shapes and translucency", 2026-12-09 "E05 S1b" (cell-edge check for story 4), "E05 story 2", "E05 story 3", "FB-29 toggle switch"
- backlog: `docs/backlog.md` FB-14 (settings tab, shapes), FB-29 (`Toggle`)

## Notes

- Decision: 2026-12-09. Refined headless from the entry, the epic, AD-85/AD-93/AD-94, the contract and the as-built meadow on `epic-session-roster` f1dc34f (S1a, S1b, stories 2 and 3, FB-30 part 1). Storage is settled by AD-94 (per device, IndexedDB `device` store), so it is not a question for the user.
- Decision: 2026-12-09. The epic and the entry say "tab"; the Settings page has sections with headings and no tab bar, so the meadow settings are a "Галявина" section there (plan decision 1). The section lives outside `meadow/` (`pages/MeadowSettings.tsx`), because `PhoneSettings` imports `SettingsPage` statically and `meadow/` must stay unreachable from the phone entry (AD-96 test).
- Decision: 2026-12-09. Measured on f1dc34f: the drop's resting body is 6 px taller than the dome's and the eared shape's 3 px taller, and the "!" bubble of a drop is cut at the top of today's 54×56 cell. The cell grows by 6 rows (plan).
- No `Toggle` in this story: every meadow setting is a number (AD-94). A future on/off setting would use FB-29's `Toggle`.
- No plan checkpoint: risk low, the contract change is the one AD-93 already fixed, and the plan's decisions for the user have recommendations the build takes unless the user says otherwise before pickup.
