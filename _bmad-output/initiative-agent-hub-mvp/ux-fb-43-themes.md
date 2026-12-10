# UX: interface themes with clear element boundaries (FB-43)

Date: 2026-12-10 · Author: Sally (UX) · Status: options for the user's pick, then one build story · Source: `docs/backlog.md` FB-43 (the user's screenshot of the conversation header) · Mock-up: [`ux-fb-43-themes-mockup.html`](ux-fb-43-themes-mockup.html) (open locally; `?theme=clear|contrast|warm&mode=light|dark|system`).

Scope: every web client surface (desktop sidebar, conversation, attention, settings, launch, history, metrics, toasts, the phone app `/m/`) and the meadow's frame and bubbles. Out of scope: the meadow canvas and its sprites, syntax-highlight hues (they get per-theme `light-dark()` values but keep their current hues), the content of any screen (no string, route or behaviour changes except the new "Вигляд" settings).

Shared rules stay as in `ux-fb-20-22-23.md`: native elements plus CSS, no UI library, every string in `i18n/uk.ts`, no inline `style` beyond the existing custom properties (`--project-color`, `--swatch`), hit targets ≥ 32 px desktop, ≥ 44 px under `.phone`.

## 1. Diagnosis: why elements merge today

Read from `packages/web/src/styles.css` and `phone/phone.css` (2026-12-10):

1. **One surface for everything.** `--bg` paints the page, every `button`, `input`, `textarea`, `select`, the DropButton, menus, toasts, the composer and the meadow bubble. Nothing is raised above the page or sunk into it, so a control is told apart from text only by its outline.
2. **One boundary for everything.** Buttons, inputs, `.chip`, `.state-chip`, `.dropbutton`, `.dialog`, `.attention-card` and `.subagent-shape` all draw `1px solid var(--muted)` (#64748b / #94a3b8). A status chip ("простоює"), a count, a button ("Прибрати") and a card all look like the same grey box; the eye cannot tell which ones are clickable.
3. **No grouping by space.** The same 8 px gap separates controls inside a group and groups from each other. In the conversation header the segmented tabs, ↑, ↓ and "Інструменти" sit at equal 8 px steps with equal outlines, so five controls read as one strip; the title and the status line next to them have no container at all. The open tools panel (`.conversation-nav-open`) is a plain grid with no frame, so "Шукати в розмові", "Мої повідомлення" and "Надані файли" flow into the header above and the messages below.
4. **Weak selected and pressed states.** The selected tab is `color-mix(muted 20%, bg)` (about 1.2:1 against its neighbour), the selected session row only turns its title bold, the open "Інструменти" toggle only swaps `+` for `−`.
5. **No elevation or section structure.** Shadows exist only ad hoc (menus, toasts, bubble). Settings is a flat column of `h2` + content, so Проєкти, Галявина, Пристрої run into each other; the sidebar's project groups are separated only by a 6 px padding.
6. **Console-like type.** One body size (16 px) with `0.8rem` metas, headings at body size, monospace for paths, origin glyphs and command names, little weight contrast: a terminal look.
7. **Colours outside the tokens.** `.state-chip.state-waiting` #f76b15 and `.state-working` #30a46c (about 3:1 on white, below 4.5:1 for text), `--warn` used with a #b7791f fallback but never defined, the QR white, the bubble shadow.

## 2. Design principles

1. **Three surface levels, one job each.** Page (`surface-0`) < card/panel (`surface-1`) < toolbar/header strip (`surface-2`); inputs and previews are sunken (`surface-sunken`); menus and toasts float (`surface-overlay` + `shadow-2`). A region's surface tells you what kind of region it is.
2. **Controls look like controls, information does not.** Every interactive control has a container whose edge reaches ≥ 3:1 against its surface (`border-strong` or a filled accent). Non-interactive marks (status chips, counts, origin) are soft-filled with no border and no hover. A border never decorates plain text.
3. **Group by proximity and by container.** Inside a group: 0–4 px (joined buttons, segments). Between groups: 8–16 px or a divider. A group that belongs together sits on one shared container (segmented track, button group, toolbar strip, card).
4. **State is never colour alone.** Selected = raised thumb or accent fill + weight 600; pressed toggle = accent-soft fill + accent border; focus = 2–3 px ring with 2 px offset; disabled = muted text + dashed border.
5. **One accent.** Accent is reserved for the primary action of a region, the selected item and focus. Semantic colours (ok, warn, danger, asleep, idle) mean only status.
6. **Themes change tokens, never markup.** All three themes share one set of class names; a theme is a token block. Density and radius are tokens too.

## 3. Token system

Names below are the build's names. Theme-independent tokens live on `:root`; theme tokens live on the theme class (`.theme-clear`, `.theme-contrast`, `.theme-warm`); every colour is one `light-dark(<light>, <dark>)` value so a theme is one block and the mode is chosen by `color-scheme` (section 6).

### 3.1 Theme-independent

| Group | Tokens |
|---|---|
| Spacing | `--space-1` 4 · `--space-2` 8 · `--space-3` 12 · `--space-4` 16 · `--space-5` 24 · `--space-6` 32 (px) |
| Type | `--text-xs` 12 · `--text-sm` 13 · `--text-md` 14 (body) · `--text-lg` 16 (card and conversation titles) · `--text-xl` 20 (page `h1`) · `--leading` 1.45 · `--font-mono` `ui-monospace, "SF Mono", Menlo, monospace` (code, paths, command names only) |
| Controls | `--control-h` 32 px (44 px under `.phone`) · `--control-h-sm` 26 px (row actions; 44 px under `.phone`) |

Phone inputs keep `font-size: 16px` (iOS zoom rule in `phone.css`).

### 3.2 Per theme (roles)

| Role | Tokens | Used by |
|---|---|---|
| Surfaces | `--surface-0` page and sidebar background · `--surface-1` cards, conversation list, selected segment · `--surface-2` card headers, conversation header, panel foot · `--surface-sunken` segment tracks, tools panel, input preview, code, tool rows · `--surface-overlay` menus, toasts, bubbles · `--input-bg` text fields | everything |
| Text | `--text` · `--text-muted` (≥ 4.5:1 on every surface) | |
| Borders | `--border-subtle` row dividers inside a card (decorative) · `--border` card and panel edges · `--border-strong` control edges (≥ 3:1) | |
| Control fills | `--control-bg` · `--control-bg-hover` · `--control-bg-active` | `.btn`, segments, menu items, session row hover |
| Accent | `--accent` · `--accent-hover` · `--accent-soft` (selected/pressed fill, user message) · `--accent-text` (links, pressed label) · `--on-accent` | primary buttons, selection, links |
| Focus | `--focus-ring` · `--focus-w` (2 or 3 px), offset 2 px | `:focus-visible` on every control |
| Semantic | `--ok`/`--ok-soft` (working, active, toggle on) · `--warn`/`--warn-soft` (waiting, permission card, attention badge) · `--danger`/`--danger-soft` (deny, errors, turn error) · `--idle`/`--idle-soft` · `--asleep`/`--asleep-soft` · `--toggle-off` | chips, cards, toasts |
| Elevation | `--shadow-color` · `--shadow-1` (cards) · `--shadow-2` (menus, toasts, bubbles) · `--shadow-thumb` (selected segment) | |
| Shape | `--radius-s` (chips, small buttons, code) · `--radius-m` (controls) · `--radius-l` (cards, bubbles) · `--bw` (structural borders) · `--bw-control` (control borders) | |

### 3.3 Control states (all themes)

| State | Button `.btn` | Segment `.seg button` | Session row | Input |
|---|---|---|---|---|
| Rest | `control-bg`, `bw-control` `border-strong` | transparent on the sunken track, `text-muted` | transparent | `input-bg`, `border-strong` |
| Hover | `control-bg-hover` | `control-bg-hover`, `text` | `control-bg-hover` | unchanged |
| Active (pressed down) | `control-bg-active` | — | — | — |
| Focus-visible | `focus-w` ring `focus-ring`, offset 2 px | same | ring on the title link | same |
| Selected / pressed (`aria-selected`, `aria-checked`, `aria-pressed`, `aria-expanded="true"`) | `accent-soft` fill, `accent` border, `accent-text`, 600 | `surface-1` thumb + `shadow-thumb`, `text`, 600 | `accent-soft` fill + 3 px inset `accent` edge | — |
| Disabled | `text-muted`, dashed border, transparent fill, `cursor: not-allowed` (no opacity on text, so it still reads) | `text-muted` | — | dashed border |

Button variants: `.btn-primary` (accent fill, `on-accent`, 600: one per region: "Запустити", "Дозволити", "Надіслати"); `.btn-danger` (danger text and border, `danger-soft` hover: "Відхилити", destructive menu items); `.btn-ghost` (underlined `accent-text`, no border: tertiary inline actions such as "Пояснити…", "Перезавантажити"); `.btn-icon` (square `--control-h`: ←, ↑, ↓, ×); `.btn-sm` (row actions).

## 4. Three themes

Each theme is defined in full in the mock-up's CSS (the source of truth for the build) and in the tables below. Contrast was measured with a WCAG 2.x script over the tokens (section 8); every listed pair passes.

1. **Ясна (clear)** — calm modern light/dark pair: cool grey page, white cards, soft shadows, 8 px controls, blue accent. Closest to today's palette, so it changes least for the eye while fixing every boundary. Recommended default.
2. **Контрастна (contrast)** — high contrast: black-on-white (white-on-black in dark), 2 px near-black control borders, square-ish 4 px radius, no shadows (overlays get a 2 px outline instead), orange 3 px focus ring. For bright sunlight on the phone, tired eyes, or when every edge must be unmistakable.
3. **Тепла (warm)** — warm and soft: paper and sand surfaces, brown-grey text, terracotta accent, larger radii (10/16 px), warmer shadows; rounded system font where the browser supports `ui-rounded` (Safari; Chrome falls back to the system font). For long reading sessions; the least "console" of the three.

### 4.1 Colour tokens (light | dark)

| Token | Ясна light | Ясна dark | Контрастна light | Контрастна dark | Тепла light | Тепла dark |
|---|---|---|---|---|---|---|
| `--surface-0` | `#eceff3` | `#0b0f16` | `#e4e6e9` | `#000000` | `#efe9df` | `#171310` |
| `--surface-1` | `#ffffff` | `#151b25` | `#ffffff` | `#0e0e0e` | `#fffcf7` | `#221d18` |
| `--surface-2` | `#f6f8fa` | `#1c2431` | `#f0f1f3` | `#1b1b1b` | `#f7f1e7` | `#2b251f` |
| `--surface-sunken` | `#f0f3f6` | `#0f141c` | `#f0f1f3` | `#000000` | `#f2ebdf` | `#1b1713` |
| `--surface-overlay` | `#ffffff` | `#222b39` | `#ffffff` | `#141414` | `#fffcf7` | `#312a23` |
| `--input-bg` | `#ffffff` | `#0f141c` | `#ffffff` | `#000000` | `#fffcf7` | `#1b1713` |
| `--text` | `#111827` | `#e7ebf0` | `#000000` | `#ffffff` | `#2a231d` | `#f3ebe0` |
| `--text-muted` | `#4b5563` | `#a3adbb` | `#363b42` | `#d0d4da` | `#665a4d` | `#bdae9c` |
| `--border-subtle` | `#e4e8ee` | `#252e3b` | `#8e959f` | `#6b7079` | `#ebe2d4` | `#352e26` |
| `--border` | `#cfd6df` | `#344051` | `#5a616b` | `#9aa0a8` | `#dccfbc` | `#463d33` |
| `--border-strong` | `#7d8796` | `#75818f` | `#14171a` | `#f0f0f0` | `#8c7a65` | `#8f806e` |
| `--control-bg` | `#ffffff` | `#1f2835` | `#ffffff` | `#0e0e0e` | `#fffcf7` | `#2d271f` |
| `--control-bg-hover` | `#f1f4f8` | `#283344` | `#e6ecf7` | `#22262d` | `#f6ede0` | `#3a3229` |
| `--control-bg-active` | `#e5eaf0` | `#313d50` | `#cfdaf0` | `#303742` | `#eee1cf` | `#463c31` |
| `--accent` | `#2563eb` | `#6ea8ff` | `#0038b0` | `#8cc0ff` | `#ad4b22` | `#f29a68` |
| `--accent-hover` | `#1d4ed8` | `#8cbaff` | `#002a85` | `#b3d6ff` | `#8f3b17` | `#f7b48c` |
| `--accent-soft` | `#e7efff` | `#1a2b47` | `#d9e4fb` | `#0f2c55` | `#f9e5d9` | `#46291b` |
| `--accent-text` | `#1d4ed8` | `#8cbaff` | `#0038b0` | `#a8d0ff` | `#9c4119` | `#f5ab80` |
| `--on-accent` | `#ffffff` | `#0b0f16` | `#ffffff` | `#000000` | `#ffffff` | `#1b1410` |
| `--focus-ring` | `#2563eb` | `#8cbaff` | `#c2410c` | `#ffb347` | `#ad4b22` | `#f5ab80` |
| `--ok` | `#13773a` | `#4ade80` | `#05612a` | `#6ff09a` | `#3b7a35` | `#93d68c` |
| `--ok-soft` | `#e6f5eb` | `#12291b` | `#d8f1e1` | `#08311a` | `#e8f2e2` | `#1f3320` |
| `--warn` | `#b45309` | `#f5b14c` | `#7a4100` | `#ffc85c` | `#965400` | `#f3b85a` |
| `--warn-soft` | `#fff3e0` | `#2f2310` | `#ffe9c7` | `#3a2700` | `#fcefd8` | `#3a2a12` |
| `--danger` | `#c62828` | `#ff8282` | `#a3001b` | `#ff9a9a` | `#b1261c` | `#ff9585` |
| `--danger-soft` | `#fdecec` | `#3a1a1c` | `#fbdde1` | `#420c12` | `#fbe3df` | `#45201b` |
| `--idle` | `#4b5563` | `#a3adbb` | `#363b42` | `#d0d4da` | `#665a4d` | `#bdae9c` |
| `--idle-soft` | `#eef0f3` | `#232b37` | `#e4e6e9` | `#24272c` | `#f0e8dc` | `#2f2922` |
| `--asleep` | `#5b4fc4` | `#b3a9ff` | `#3a2fa0` | `#cfc8ff` | `#6c4fa3` | `#cdb6f2` |
| `--asleep-soft` | `#efedfc` | `#262342` | `#e3e0fa` | `#241f4f` | `#efe8f8` | `#30263f` |
| `--toggle-off` | `#7b8794` | `#66717f` | `#4b525c` | `#a3a9b1` | `#8a7a68` | `#7d6f60` |

### 4.2 Shape and elevation tokens

| Token | Ясна | Контрастна | Тепла |
|---|---|---|---|
| `--font-ui` | `system-ui, -apple-system, "Segoe UI", sans-serif` | `system-ui, -apple-system, "Segoe UI", sans-serif` | `ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", sans-serif` |
| `--shadow-color` | `light-dark(rgb(16 24 40 / 0.10), rgb(0 0 0 / 0.55))` | `transparent` | `light-dark(rgb(90 60 30 / 0.10), rgb(0 0 0 / 0.5))` |
| `--shadow-1` | `0 1px 2px var(--shadow-color), 0 1px 3px var(--shadow-color)` | `none` | `0 1px 2px var(--shadow-color), 0 2px 8px var(--shadow-color)` |
| `--shadow-2` | `0 10px 28px var(--shadow-color), 0 2px 6px var(--shadow-color)` | `0 0 0 2px var(--border-strong)` | `0 12px 32px var(--shadow-color), 0 2px 6px var(--shadow-color)` |
| `--shadow-thumb` | `0 1px 2px var(--shadow-color), 0 0 0 1px var(--border)` | `0 0 0 2px var(--border-strong)` | `0 1px 3px var(--shadow-color), 0 0 0 1px var(--border)` |
| `--radius-s` | `6px` | `4px` | `8px` |
| `--radius-m` | `8px` | `4px` | `10px` |
| `--radius-l` | `12px` | `6px` | `16px` |
| `--bw` | `1px` | `1px` | `1px` |
| `--bw-control` | `1px` | `2px` | `1px` |
| `--focus-w` | `2px` | `3px` | `2px` |

Syntax highlight (`--hl-*`) and hover-link (`--hover-link-bg`, `--hover-link-edge`) keep today's values as `light-dark()` pairs in all three themes; in Контрастна `--hover-link-edge` = `--accent`. Project colours (`--project-color`) are user data and never change with the theme.

## 5. Grouping rules (fixing the header and the lists)

### 5.1 The patterns

- **Toolbar**: a `surface-2` strip with a `border` bottom edge that holds the controls of one region. Inside it, groups are separated by 8 px (related) or 16 px / a flexible spacer (unrelated). A toolbar never holds plain floating text except the region's title and one status chip.
- **Segmented control** (`.seg`, for mutually exclusive views or values: "Розмова | Сторож", "Як у системі | Світла | Темна"): one sunken track with a `border-strong` edge, 2 px inner padding, segments without borders, the selected one a raised `surface-1` thumb with `shadow-thumb` and weight 600. ARIA stays `tablist`/`tab` for views, `radiogroup`/`radio` for values.
- **Button group** (`.btn-group`, for actions that work as a pair: ↑ ↓): joined buttons sharing one border, inner borders collapse, outer corners rounded; `role="group"` with an `aria-label` ("Ваші повідомлення").
- **Toggle button** (a button that opens a panel: "Інструменти"): a normal `.btn` with a CSS chevron (rotates when open); when `aria-expanded="true"` it takes the pressed state, and the panel it opens hangs from the same toolbar (section 5.2).
- **DropButton**: unchanged anatomy (FB-20); the primary half uses `.btn-primary` when it is the region's main action ("Запустити"), `.btn` otherwise ("Продовжити в хабі", "Дозволити (All)"); the caret is a CSS chevron, the divider between halves is `on-accent` at 45% over the accent (primary) or `border-strong`.
- **Card** (`.card`): `surface-1`, `border`, `radius-l`, `shadow-1`; optional `.card-head` (`surface-2`, `border-subtle` bottom, min 44 px) holding the title on the left and the card's controls on the right; optional `.card-foot` for a reset or secondary action. Rows inside a card are divided by `border-subtle` lines inset by 12 px, never by gaps alone.
- **Section header**: inside a page, a section is a card with its `h2` in the card head; a small overline (`--text-xs`, uppercase, `text-muted`, letter-spacing 0.06em) only labels groups inside a card.
- **Chip** (status, not a control): soft fill (`*-soft`), text in the matching semantic colour, 7 px dot, pill radius, no border, no hover. In Контрастна it gets a 1 px inset outline in `currentColor` so it never depends on fill alone. Counts use `.count-badge` (sunken pill); the attention mark is a filled `warn` badge with `on-accent` text ("! 1").

### 5.2 Conversation header (the user's example)

```
┌ toolbar, surface-2 ────────────────────────────────────────────────┐
│ [←]  Виконання docs/pause-status.md…        ⟦ Розмова ▏ Сторож ⟧    │ row 1: icon button · title · segmented
│ (● активна · стежимо)               [↑│↓]   [ Інструменти ⌄ ]       │ row 2: chip · button group · toggle button
│ ┌ tools panel, surface-sunken, hangs from the toolbar ───────────┐ │
│ │ [⌕ Шукати в розмові               ] [Мої повідомлення]         │ │ input + button (aria-pressed)
│ │ [▸ Надані файли                                       (3)]     │ │ disclosure row with count badge
│ │ Деякі елементи обрізано. Перезавантажити                       │ │ note + ghost button
│ └────────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────┘
  messages on surface-1 …
```

- Row 1: "←" becomes a `.btn-icon` (square, bordered), the title `h2` at `--text-lg` 600 takes the free width, the tabs become a `.seg`.
- Row 2: the short status becomes a chip (`ok` while live, `idle` when not live), then a flexible spacer, then ↑ ↓ as one `.btn-group`, then 8 px, then "Інструменти" as a toggle button.
- The open panel: `surface-sunken`, `border` on three sides, bottom corners `radius-m`, 12 px inset from the toolbar's sides, inside the toolbar's `surface-2` so it visibly belongs to the toggle. "Мої повідомлення" is `aria-pressed` while its list is shown. "Надані файли" is a full-width disclosure row (bordered, `▸` rotating, count badge right). Search results keep the current list, inside the panel, `max-height` as today.
- The whole header (rows 1–2 and the panel) ends with one `border` line; the messages area below is `surface-1`.
- Phone `/m/`: same parts; the header stays sticky (`surface-2` instead of `--bg`), controls 44 px, "Перервати" is `.btn-danger`.

### 5.3 Sidebar project list

- Each project is a card. Card head: colour bar flush left (4 px), name (`--text-lg` 700, ellipsis), session count badge, the active `Toggle`, the DropButton with primary "Запустити". FB-20's one-row header is kept.
- Session rows are list items inside the card, 8×12 px padding, `radius-m`, divided by inset `border-subtle` lines. Line 1: unseen dot (project colour, ringed by the surface) + title (600, ellipsis). Line 2: attention badge, state chip (`працює` ok, `чекає` warn, `простоює` idle, `спить` asleep, `завершена` idle), activity text muted. Right column: origin glyph as a sunken mini-tag on top, the row action (`.btn-sm` or small DropButton) under it.
- Hover: `control-bg-hover`. Selected (open conversation): `accent-soft` + 3 px inset accent edge (replaces bold-only). FB-33's meadow hover link keeps `--hover-link-bg`/`--hover-link-edge`.
- Subagents: indented under the row with a 2 px `border-subtle` left rule.
- "Неактивні проєкти (N)" stays a `<details>` below the cards, muted.

### 5.4 Settings

- Page header: "← Назад" (`.btn-sm`) and the page `h1`.
- Each section is a card: **Вигляд** (new, first), **Проєкти**, **Галявина**, **Пристрої**, **Сповіщення**, **Ядро**.
- Проєкти: rows with colour bar, name, monospace path (muted, ellipsis), "Активний" toggle and "Змінити"/"Готово" (`aria-expanded`). The edit area opens as a sunken inset panel under the row: Назва + "Перейменувати", Колір (swatches get a surface-coloured ring plus a `border-strong` outer ring so light colours stay visible; the chosen one a `text` ring), Форма (option tiles, chosen = pressed state).
- Галявина: label left, numeric input right (6.5 rem, right-aligned, tabular figures), rows divided by `border-subtle`; "Скинути до типових" in the card foot.
- Pairing dialog, devices list and the attention page follow the same card rules.

### 5.5 Other surfaces (no mock-up needed, same rules)

- Permission card (FB-23 pinned variant): `surface-1`, 1 px `warn` border with a 4 px `warn` left edge, `shadow-1`; head: "Дозвіл" chip (warn, no dot), tool in mono, muted meta; input preview sunken mono; actions: "Дозволити" primary, "Дозволити (All)" `.btn` DropButton, "Відхилити" danger, "Пояснити…" ghost. Question cards use the same shell with an `accent` edge.
- Messages: user message = `accent-soft` bubble with a 35 % accent edge, offset 32 px from the left; assistant text plain on `surface-1`; tool and result rows sunken one-liners; inline code sunken with `border-subtle`.
- Panel foot (pinned requests + composer): `surface-2` with a `border` top edge; composer textarea `input-bg`; "Надіслати" primary, "Перервати" `.btn`.
- Menus (DropButton, command autocomplete): `surface-overlay`, `border`, `radius-m`, `shadow-2`, 4 px inner padding, items `radius-s` with `control-bg-hover` for hover and the active option.
- Toasts: `surface-overlay`, `shadow-2`, 4 px left edge in the tone's semantic colour (info `accent`, warn `warn`, error `danger`).
- Meadow frame: the `.hub-meadow` area gets a `border` left edge (the sidebar's `border-right` today) and nothing else; bubbles become `surface-overlay` + `shadow-2` + `radius-l`; the canvas is untouched.

## 6. Choosing and applying a theme

- **Where:** Settings → **Вигляд**, the first card on `/settings` and on the phone's `/m/settings`. A radiogroup of three theme cards ("Ясна", "Контрастна", "Тепла"), each with a two-half preview (light and dark) drawn by putting the theme class on the preview element itself, so tokens re-scope with no extra CSS. Below it "Режим": a segmented radiogroup "Як у системі | Світла | Темна". Note in the head: "на цьому пристрої". Arrow keys move within each radiogroup (WAI-ARIA radio pattern); the change applies at once, no save button.
- **Scope:** per device, like the FB-28 layout switch: `localStorage` keys `agent-hub.theme` (`clear|contrast|warm`) and `agent-hub.mode` (`system|light|dark`), read and written through try/catch helpers shaped like `phone/layout.ts`. Not synced through the core: a phone in the sun and a desk monitor may want different themes.
- **Default:** the theme the user picks from this proposal (recommended: Ясна) and mode `system`. Storage that cannot be read gives the default.
- **Applying under the CSP** (`script-src` has no inline scripts; tokens stay in CSS files):
  - `index.html` ships `<html lang="uk" class="theme-clear">` (the default) so the first paint is already themed.
  - `src/theme/tokens.css` (imported first in `main.tsx` and the phone entry) holds `:root` scale tokens, `.mode-light { color-scheme: light }`, `.mode-dark { color-scheme: dark }`, `:root { color-scheme: light dark }` and one block per theme with `light-dark()` colours. Selector of the default block: `:root, .theme-clear` so an element without any theme class still gets tokens.
  - `src/theme/theme.ts` exports `readThemeChoice()`, `writeThemeChoice()`, `applyTheme(choice, doc = document)`; `applyTheme` sets `doc.documentElement.className` to `theme-<id>` plus `mode-<mode>` unless the mode is `system`, and updates `<meta name="theme-color">` to the computed `--surface-0`. `main.tsx` calls `applyTheme(readThemeChoice())` before `createRoot().render()`.
  - No inline `style`; the only DOM writes are the `<html>` class and the meta's `content`. `light-dark()` needs Chrome 123+, Safari 17.5+, Firefox 120+; all devices the hub targets meet that (no fallback planned).
- **Legacy aliases** during the move, in `tokens.css`: `--bg: var(--surface-1)`, `--fg: var(--text)`, `--muted: var(--text-muted)`, `--code-bg: var(--surface-sunken)`, `--attention: var(--warn)`, `--error: var(--danger)`, `--toggle-on: var(--ok)`, `--toggle-knob: #ffffff`. The build removes them once no rule uses them (a grep check in the plan).

## 7. Accessibility

- Text ≥ 4.5:1: `text` and `text-muted` on every surface and on `control-bg-hover`; `accent-text` on surface-1, surface-2, sunken and `accent-soft`; `on-accent` on `accent` and `accent-hover`; each semantic colour on its soft fill; `danger` on surface-1; `on-accent` on `warn` (attention badge).
- UI boundaries ≥ 3:1: `border-strong` on surface-0/1/2, sunken and `input-bg`; `accent` on surface-1/2; `focus-ring` on surface-1/2/sunken; `toggle-off` on surface-1/2; `ok` on surface-2; `warn` and `danger` on surface-1.
- Measured minimums (light / dark): Ясна text 4.58 / 5.62, UI 3.15 / 3.15 · Контрастна text 6.40 / 8.00, UI 4.58 / 7.27 · Тепла text 4.53 / 5.81, UI 3.42 / 3.11. The tightest pairs (Ясна `warn` on `warn-soft`, Тепла `ok` on `ok-soft`, dark `toggle-off` on `surface-2`) are the first to recheck if a value changes.
- Card edges (`border` vs `surface-1`, about 1.5:1 outside Контрастна) are decorative: a card is not a control, and its region is also carried by the surface step and the shadow. Controls inside cards never rely on the card edge.
- Focus ring visible on every control (`:focus-visible`), offset 2 px so it never merges with the control's own border; 3 px in Контрастна.
- State never by colour alone (weight, thumb, edge, chevron direction, dot); `prefers-reduced-motion` keeps the existing rules (no new animation is added; chevron rotation is instant under it).
- Forced colours (`forced-colors: active`): borders on `.seg`, `.btn`, chips use `currentColor`-friendly system colours automatically because they are real borders, not backgrounds; the selected thumb adds `outline: 2px solid` under `@media (forced-colors: active)`.

## 8. Verification for the build

- `packages/web/src/theme/contrast.test.ts`: parses `tokens.css`, computes WCAG ratios for the pairs in section 7 in all six theme × mode combinations, fails under 4.5 / 3. It ports the check used for this design: WCAG 2.x relative luminance over the `light-dark()` pairs of each theme block.
- A grep test (or lint step): no hex colour or `rgb(` in `styles.css`/`phone.css` outside `tokens.css`, except `#ffffff` for the QR and toggle knob.
- Headless Chrome check (as for FB-29): a throwaway preview at 1280×800 and 390×844 for each theme × mode: sidebar, conversation with tools open and a pinned permission, Settings. Compare against the mock-up screenshots.

## 9. Build plan (one Sonnet story)

Steps, in order:

1. `src/theme/tokens.css` (new, ≈ 230 lines): scale tokens, mode classes, three theme blocks from the mock-up, legacy aliases, `--hl-*` pairs.
2. `src/theme/theme.ts` + `theme.test.ts` (new, ≈ 90 + 80 lines): storage helpers (fake storage that throws), `applyTheme`, meta update. Call it from `main.tsx` (and the phone entry if separate); `index.html` gets `class="theme-clear"`.
3. `src/components/AppearanceSettings.tsx` + test (new, ≈ 120 + 80 lines): the "Вигляд" card with the two radiogroups; mount first in `pages/SettingsPage.tsx` and `phone/PhoneSettings.tsx`.
4. `styles.css` rewrite onto tokens (≈ 450 changed lines): base controls (`button`, `input`, `textarea`, `select` → `.btn` rules applied to bare elements too, so untouched pages improve), `.btn-*` variants, `.btn-group`, `.seg`, `.card*`, chips, session rows, project groups, conversation head and tools panel, panel foot, messages, attention card, DropButton, menus, toasts, meadow frame and bubble, settings rows; drop the hard-coded colours.
5. Markup classes (≈ 120 changed lines over `HomePage.tsx`, `SessionRow.tsx`, `ConversationPage.tsx`, `ConversationNav.tsx`, `AttentionCard.tsx`, `ProjectsSettings.tsx`, `MeadowSettings.tsx`, `SettingsPage.tsx`, `ToastStack.tsx`, `DropButton.tsx`, `phone/PhoneConversation.tsx`): add `card`/`card-head`, `seg`, `btn-group`, `btn-primary`/`btn-danger`/`btn-ghost`, chip classes; no behaviour, ARIA or string change except the new settings strings.
6. `phone/phone.css` (≈ 30 lines): `--control-h: 44px` and `--control-h-sm: 44px` under `.phone`, sticky header on `surface-2`.
7. `i18n/uk.ts`: `settings.appearance` "Вигляд", `settings.appearanceNote` "на цьому пристрої", `theme.label` "Тема", `theme.clear` "Ясна", `theme.contrast` "Контрастна", `theme.warm` "Тепла", `theme.mode` "Режим", `theme.mode.system` "Як у системі", `theme.mode.light` "Світла", `theme.mode.dark` "Темна".
8. `contrast.test.ts`, the no-hard-coded-colour check, existing tests updated for class names, the headless visual check; record the decision in `docs/decisions.md` and mark FB-43 built in `docs/backlog.md`.

Size: about 1,100–1,300 changed lines, most of them CSS; no core, contract or API change; no e2e gate trigger (no hooks, session host or roster reducer). It is over the 100-line `oneshot` limit, so it takes the normal route with one Opus review pass. If the user picks only one theme (question 1), steps 1, 3 and 8 shrink, but the CSS rewrite (step 4), which is most of the work, stays the same.

Acceptance:
- Given any theme and mode, When the conversation header renders, Then ← is a bordered square button, "Розмова | Сторож" is one segmented track with a raised selected segment, ↑ ↓ are one joined group, "Інструменти" is a separate button, and the status is a chip with no border.
- Given "Інструменти" is pressed, Then the button shows the pressed state and the panel appears as a sunken block attached to the header, holding search, "Мої повідомлення", "Надані файли" and the reload note.
- Given the sidebar, Then each project is a card whose head holds the name, count, toggle and "Запустити" split button, sessions are divided rows, the open session has an accent fill and edge, and status chips do not look like buttons.
- Given Settings, Then Вигляд, Проєкти, Галявина, Пристрої, Сповіщення and Ядро are separate cards; choosing "Контрастна" and "Темна" restyles the whole client at once, survives a reload on this device, and leaves other devices unchanged.
- Given storage cannot be read, Then the client opens in the default theme and system mode with no error.
- Given the contrast test, Then every pair of section 7 passes in all six combinations.

## 10. Questions for the user (with recommendations)

1. **Which theme(s) ship?** Recommended: build all three (the switch costs little once the tokens exist) with **Ясна** as the default. Alternative: one theme only, or a mix (for example Ясна's layout with Тепла's colours); a mix is just another token block.
2. **Default mode:** "Як у системі" (recommended) or always light / always dark.
3. **Body text size 14 px** in the sidebar (today 16 px, from the browser default): recommended, it is what makes the hierarchy (16 px titles, 13 px metas) visible in a 440 px sidebar; the phone keeps 16 px inputs. Alternative: keep 16 px and scale every step up by 2 px.
4. **Theme per device** (recommended) or one choice synced through the core for all devices.
