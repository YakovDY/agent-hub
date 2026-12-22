# UX: names that fit, a calmer sidebar and chat (FB-70, with FB-69)

Date: 2026-12-14 · Author: Sally (UX), run headless for the orchestrator · Status: design for the user's look, then the build stories in section 9 · Source: `docs/backlog.md` FB-70 ("session and project names must show in full on screen; the sidebar and the chat look cluttered") and FB-69 (rename only from the row menu and a double click on the chat title) · Mock-up: [`ux-fb-70-sidebar-chat-mockup.html`](ux-fb-70-sidebar-chat-mockup.html) (open locally in Chrome; theme and mode switch at the top; before and after side by side).

Scope: the desktop sidebar (project card header, session row, the line above the cards), the conversation header (rows 1 and 2) shown in the sidebar on desktop, and their `/m/` counterparts (sessions list row, phone conversation header). Out of scope: the meadow, message bubbles, the composer and the permission card, settings pages.

Binding inputs: the FB-43 tokens and three themes (`packages/web/src/theme/tokens.css`, `ux-fb-43-themes.md`): this design adds **no new colour token**; it reuses surfaces, `--text-muted`, the semantic soft fills, `--radius-*`, `--space-*`, `--text-*`, `--control-h(-sm)`. Shared rules from `ux-fb-20-22-23.md` stay: native elements plus CSS, no UI library, every string in `i18n/uk.ts`, hit targets ≥ 32 px desktop (26 px row actions) and ≥ 44 px under `.phone`. Accepted designs this keeps: FB-20 (project actions in one split button), FB-22 (compact header, tools in a collapsible panel), FB-26 (unseen dot), FB-29 (project active toggle alone in the header), FB-33 (hover link), FB-39 (sidebar width by drag, side in Вигляд), FB-48 (flat phone chat), FB-50 (asleep fold), FB-54/67 (background-wait chip), FB-60 (no app name), FB-61 (project crumb in the chat).

## 1. Audit of what is on screen today

Read from `SessionRow.tsx`, `HomePage.tsx` (`ProjectGroup`), `ConversationPage.tsx` (`ConversationPanel` header), `ConversationTitle.tsx`, `RenameForm.tsx` (`RenameableHeading`), `ConversationNav.tsx`, `phone/PhoneSessions.tsx`, `phone/PhoneConversation.tsx`, `styles.css`, `phone/phone.css` on 2026-12-14. Widths are worked out for the default sidebar width of 440 px (`meadow-settings/schema.ts`: default 440, min 320, max 720).

Key fact: on desktop the conversation does not open beside the sidebar; it **replaces the project list inside the sidebar** (`HubLayout`, `.hub-sidebar-fixed`). Both the session list and the chat header live in the same 440 px column, so every pixel a control takes is taken from a name.

### 1.1 Width budget at 440 px

| Region | Inner width | Taken by fixed parts | Left for the name | Fits (approx.) |
|---|---|---|---|---|
| Session row, PhpStorm-held idle session | 374 px (sidebar 16 px padding, card border, list 4 px, row 12 px) | split button "Продовжити в хабі ▾" ≈ 155 px + gap 8 px; origin glyph shares that column | ≈ 210 px, one line, ellipsis | ≈ 26 characters at 14 px/600 |
| Same row while hovered (FB-57 rename trigger visible) | | + "Перейменувати" ≈ 100 px | ≈ 110 px | ≈ 13 characters (the FB-69 complaint) |
| Session row with "Прибрати" only | | ≈ 75 px | ≈ 290 px | ≈ 36 characters |
| Project header | 406 px | colour bar 4, count pill ≈ 24, toggle 44, split "Запустити ▾" ≈ 122, gaps 32, right padding 12 | ≈ 168 px at 16 px/700 | ≈ 17 characters |
| Chat header row 1 | 382 px | back 32, tabs "Розмова · Сторож" ≈ 160, gaps 16 | ≈ 174 px for crumb and title | ≈ 18 characters |
| Same, main session (rename trigger is **always** visible in the heading) | | + "Перейменувати" ≈ 100 px | ≈ 74 px | ≈ 7 characters |

Phone: `.phone` sets `overflow-wrap: anywhere`, so names wrap in the sessions list (the `<strong>` title has no clamp), but the meta line repeats the project name inside a long run "project · ● state · 5 хв", and the conversation header puts "← Сесії", the title block, "Перервати" (disabled most of the time) and the take-over control into one wrapping flex row.

### 1.2 Session row (desktop), element by element

| # | Element | Purpose | Where | Problem |
|---|---|---|---|---|
| 1 | Title link `.session-title` | Name, opens the chat | line 1 | `nowrap` + ellipsis; the `title` tooltip shows the **folder**, not the name, so the full name is nowhere on hover |
| 2 | "Перейменувати" `.rename-trigger` | FB-57 rename | line 1, after title, on hover/focus; always on touch | covers 100 px of the title on hover (FB-69) |
| 3 | Attention mark "! 1" | link to the attention page | line 2 first | repeats what the chip already says ("чекає · дозвіл") |
| 4 | "N файли" `.artifact-count` | shared files count | line 2 | rarely needed in the list; the chat tools panel has "Надані файли (N)" |
| 5 | Red dot `.alert-dot` | last turn ended in error | line 2 | fine, tiny |
| 6 | ⚑ / amber dot | subagent flagged / quiet | line 2 | fine, but duplicated by the subagent line (it opens itself when one is flagged, FB-9) |
| 7 | Unseen dot (FB-26) | finished, not seen | line 2, before the chip | moves horizontally with the marks before it, so it is hard to scan down the list |
| 8 | State chip | working / waiting / idle / asleep / background wait | line 2 | good; carries a `· waitingFor` suffix |
| 9 | Activity "пише · Edit · 12 с" | what it does, since when | line 2 | fine; wraps to a third line on a narrow sidebar |
| 10 | Origin glyph ▣ ›_ ◐ ⌂ | plugin / terminal / background / hub | right column, row 1, sunken box | a boxed glyph reads as a control and widens the right column |
| 11 | Row action: split "Продовжити в хабі ▾" (take over, rename, remove) or "Прибрати" or a take-over link | actions | right column, row 2 | the widest element of the row; it sets the right column's width and so the title's |
| 12 | Background tasks `<details>` | FB-54 list | full width under the row | fine |
| 13 | Subagent tree `<details>` "4 субагенти" | E04 | full width under the row | fine; open when flagged |

### 1.3 Project header (desktop)

Colour bar · name (16 px/700, ellipsis, tooltip = root path) · count pill · active toggle (FB-29) · accent split button "Запустити ▾" (FB-20: Історія, Прибрати всі сплячі, …). The accent label and the toggle are the right choices but together take 210 px of a 406 px header, so names longer than ~17 characters are cut.

### 1.4 Above the cards

`title-row` (layout switch), the attention link, then a muted line "Ви увійшли як **<device>** · Налаштування · Метрика". Three different text styles before the first project; the device name is information the user does not need every day.

### 1.5 Chat header (desktop, inside the sidebar)

Row 1: back "←" · crumb (project dot + name, 13 px, ellipsis) above the title (16 px/700, ellipsis) · "Перейменувати" (always visible in the heading) · tabs "Розмова | Сторож". Row 2 (`ConversationNav`): status chip "активна · стежимо" · ↑ ↓ · "Інструменти ▾". Then the take-over control for PhpStorm-held sessions.

Row 1 carries five things and row 2 three; the long-lived parts (tabs) sit on the row that should belong to the name.

### 1.6 Why it looks cluttered (the cause, not the symptom)

1. **Actions are shown in full in every row.** One split button per row repeats the same three verbs down the list; it is the widest element and the loudest (a bordered control) in a list that is mostly read.
2. **Names are forced to one line.** Every name is the flexible leftover of a single-line flex row, so whatever else is on the line wins.
3. **Marks have no fixed place.** The unseen dot, attention mark, error and flag marks flow in one inline run, so each row's line 2 starts differently.
4. **Duplicates.** Attention mark and "чекає · дозвіл"; files count and the chat's files panel; flag marks and the open subagent line; project name repeated in each phone row's meta.
5. **The header row of the chat shares the name's line with tabs and a rename label.**

## 2. Principles

1. **Names get the full width and up to two lines (three in the chat header).** No control sits beside a name except one small menu button; the line clamp is the last resort, and the full name is one hover, one focus or one selection away.
2. **Actions live behind one menu button per row.** The list is for reading and choosing; acting happens in the menu or in the open chat. A row shows at most one icon button.
3. **Fixed positions for marks.** The unseen dot has its own gutter left of the title; the attention and state information always opens line 2; the origin glyph always ends it.
4. **Say each thing once.** Merge the attention mark into the state chip; leave counts that the chat shows to the chat.
5. **Stay inside FB-43.** Same tokens, three themes, no new colours; the menu button is a ghost control that gains its `--border-strong` edge on hover, focus and while open (FB-43 principle 2 for icon buttons).

## 3. Proposed layout

### 3.1 Session row (desktop)

```
┌──────────────────────────────────────────────────────┐
│ ● plan-r2.md для runtime-upgrade: перенесення     [⋯] │  line 1–2: title, wraps, clamp 2
│   модулів звітів на нову версію                      │
│   [! чекає · дозвіл 1]  пише · Edit · 12 с      ▣   │  meta: state, activity, time, origin
│   ▸ 4 субагенти                                     │  subagent / background lines (as today)
└──────────────────────────────────────────────────────┘
```

Grid: `grid-template-columns: 10px minmax(0, 1fr) auto` with gap `0 var(--space-2)`.

- **Gutter (col 1):** the unseen dot (FB-26), vertically centred on the first title line. Empty otherwise; the column is always there so titles align.
- **Title (col 2, row 1):** wraps; `display: -webkit-box; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere`. At 440 px ≈ 328 px wide → about 2 × 40 characters, which covers every Claude title seen so far and the 120-character rename limit in most cases. **Selected row: no clamp** (the full name of the open session is always visible). The link's `title` attribute becomes the full name, with the folder on a second line when the session is not at the project root (`"<name>\n<folder>"`).
- **Menu button (col 3, row 1):** a 26 × 26 ghost icon button "⋯" (`DropButton` in a new menu-only mode: no primary half). Items, in order: **Продовжити в хабі** (when `canTakeOver`), **Перейменувати** (FB-69: the only rename entry in the row), separator, **Прибрати** (when `canRemove`). Accessible name "Інші дії: <name>" (existing `session.moreActions` string). Hidden only when the row has no action (live working sessions that are not take-over candidates still show it for Перейменувати).
- **Meta line (col 2–3, row 2):** in this order: state chip, activity text, time, then the origin glyph pushed to the end (`margin-left: auto`), then error / flag marks after the chip. Font `--text-xs` (12 px) instead of 13 px, colour `--text-muted`.
  - **State chip absorbs the attention mark:** when `attentionCount > 0` the chip renders as a link to the attention page, warn-filled (`--warn` on `--on-accent`, as the attention mark today), text "! чекає · дозвіл · 1" (or "? чекає · питання · 1"). Otherwise the chip is as today (including FB-67's "чекає фонову задачу" chip).
  - **Origin glyph:** plain muted glyph, no sunken box, tooltip and `aria-label` as today.
  - **Files count:** removed from the row (it stays in the chat's tools panel "Надані файли (N)").
  - **Error dot, ⚑, quiet dot:** kept, after the chip, unchanged.
- **Subagent and background-task lines:** unchanged (full width under the meta line, aligned with the title column, not the gutter).

### 3.2 Project header (desktop)

```
┌ ▌ OrionMarket — маркетплейс садового інвентарю  (3)   ◯━  [＋|▾] ┐
│   та декору                                                     │
```

- Name wraps to at most 2 lines (clamp 2, `overflow-wrap: anywhere`), full name and root path in the tooltip (`"<name>\n<root path>"`).
- Count pill follows the name inline (inside the same text flow, so it sits after the last word instead of claiming a column).
- Toggle (FB-29) stays as is.
- Split button keeps the accent and the FB-20 menu, but the primary half becomes an **icon "＋"** (32 × 32) with the accessible name "Запустити агента: <project>" (existing `launch.formLabel`) and the tooltip "Запустити". This frees ~60 px.
- Result at 440 px: the name gets ≈ 265 px per line → about 2 × 27 characters at 16 px/700.

### 3.3 Above the cards

One line: the attention link (as today, only when requests wait) on the left; "Метрика" and "Налаштування" as small text links on the right. The "Ви увійшли як <device>" text moves to Settings → Пристрої (it is already there as "this device"); the title-row layout switch stays where it is.

### 3.4 Chat header (desktop)

```
┌──────────────────────────────────────────────────────┐
│ [←]  ● OrionMarket — маркетплейс        [● активна] │ crumb wraps; live chip at its end
│        садового інвентарю та декору                  │
│      Fix flaky login e2e tests in Playwright      │ title 16 px/700, wraps, clamp 3
│      after the auth library upgrade                  │
├──────────────────────────────────────────────────────┤
│ [Розмова|Сторож]              [↑][↓] [Інструменти ▾] │ row 2 toolbar, wraps when narrow
└──────────────────────────────────────────────────────┘
```

- **Row 1** holds only back and the title block. The crumb (FB-61) wraps instead of ellipsing. The title wraps, clamp 3 (≈ 3 × 36 characters at 440 px); `title` attribute = full name; the rest of the subagent trace heading as today ("project › session › subagent" via the crumb).
- **Rename (FB-69):** no visible label. Double click on the title opens the rename field in place (the existing `RenameForm` in heading mode). Keyboard: the heading is focusable (`tabindex="0"`), **F2** or **Enter** opens rename; `aria-description`/tooltip "Двічі клацніть або F2, щоб перейменувати". The tools panel also gets an item "Перейменувати" so touch and discoverability have a visible path (see decision D4).
- **Stream status chip** ("активна · стежимо" today) moves to the end of the crumb line in a short form: "активна" / "неактивна" (the full text, with "· стежимо", in its tooltip and accessible name). The mock-up showed that tabs, the full chip, ↑ ↓ and "Інструменти" do not fit one row at 440 px.
- **Row 2** (the existing `conversation-nav-bar`): the tabs move here from row 1 (left), then ↑ ↓ and the tools toggle on the right. The tools toggle keeps its text "Інструменти" when the row fits and drops to the icon "☰" with the same accessible name under 400 px of panel width (container query on `.conversation-panel`). The row may wrap to two lines at the 320 px minimum.
- Take-over control: unchanged, under the header.

### 3.5 Sidebar width behaviour

- Width stays a user setting (FB-39, 320–720, drag and keys). Because names now wrap, no width is required to read a name; a wider sidebar only means fewer wrapped lines.
- Under 380 px of sidebar the meta line may wrap to a second line; the clamp stays 2 lines for titles, 3 for the chat title.
- No automatic widening: a sidebar that changes width by itself would move the meadow under the pointer (FB-45 resize freeze shows how costly relayouts are).

### 3.6 Density

| Thing | Today | Proposed |
|---|---|---|
| Row padding | 8 / 12 px | 8 px top/bottom, 8 px left (gutter takes the rest), 8 px right |
| Title | 14 px / 600, one line | 14 px / 600, line-height 1.3, up to 2 lines |
| Meta | 13 px, wraps freely | 12 px (`--text-xs`), one line at ≥ 380 px |
| Gap title → meta | 2 px | 2 px |
| Right column | ≈ 155 px | 26 px |
| Row dividers | inset subtle line | unchanged |

Net height per row stays about the same for short names (one title line) and grows by one line only for names that were cut before.

## 4. Per-element spec (tokens)

| Element | Class (new or changed) | Spec |
|---|---|---|
| Row grid | `.session` | `grid-template-columns: 10px minmax(0,1fr) auto; column-gap: var(--space-2); padding: var(--space-2) var(--space-2) var(--space-2) var(--space-1)` |
| Unseen gutter | `.session-gutter` (new) holding `.unseen-dot` | `grid-column 1; grid-row 1; align-self: start; margin-top: calc((1.3em - 0.6em) / 2)`; dot as today (`--project-color`, ring `--surface-1`) |
| Title | `.session-title` | `font-size: var(--text-md); font-weight: 600; line-height: 1.3; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; white-space: normal` |
| Title, selected | `.session.selected .session-title` | `-webkit-line-clamp: unset; display: block` |
| Menu button | `.row-menu` (new; `DropButton` with `primary` omitted) | `26×26` (`--control-h-sm`), `border: var(--bw-control) solid transparent; background: transparent; color: var(--text-muted); border-radius: var(--radius-s)`; hover/focus/open: `border-color: var(--border-strong); background: var(--control-bg-hover); color: var(--text)`; open also `--accent-soft` fill like `.dropbutton-caret[aria-expanded=true]` |
| Meta line | `.session-meta` | `grid-column: 2 / 4; display: flex; flex-wrap: wrap; align-items: center; gap: 2px var(--space-2); font-size: var(--text-xs); color: var(--text-muted)` |
| State chip with attention | `a.state-chip.has-attention` (new modifier) | `color: var(--on-accent); background: var(--warn)`; dot `currentColor`; hover `filter: none; text-decoration: underline`; contrast theme: inset ring as other chips |
| Origin | `.origin` | `margin-left: auto; background: none; min-width: 0; height: auto; padding: 0; font-family: var(--font-mono); font-size: var(--text-xs); color: var(--text-muted)` |
| Project name | `.group-name` | `white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; line-height: 1.25` |
| Count pill | `.group-count` | moved inside `.group-name`'s flow as `display: inline-block; margin-left: var(--space-1); vertical-align: 2px` |
| Launch primary | `.dropbutton-accent .dropbutton-primary.icon` (new modifier) | `width: var(--control-h); padding: 0; font-size: var(--text-lg)`; glyph "＋" |
| Chat crumb | `.conversation-crumb-name` | `white-space: normal; overflow-wrap: anywhere` (no ellipsis) |
| Chat title | `.conversation-head h2` | `white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; line-height: 1.3; cursor: text` (double click) |
| Chat title focus | `.conversation-head h2:focus-visible` | standard ring (`--focus-w`, `--focus-ring`, offset 2 px) |
| Tabs in row 2 | `.conversation-nav-bar .conversation-tabs` | `order: -1`; same segmented style as today |
| Tools toggle, narrow | `@container conv (max-width: 400px) .nav-tools-label` | `visually-hidden`; glyph "☰" shown |

Phone (`.phone` overrides): every control 44 px (existing rule), the row menu button 44 × 44, title 15 px (`--text-md` + 1 px is not a token: use `--text-lg` 16 px on phone titles, matching the iOS 16 px rule), clamp 3.

## 5. States

| State | Sidebar row | Phone row |
|---|---|---|
| Selected (chat open) | `--accent-soft` fill + 3 px inset accent edge (as today) + **title unclamped** | n/a (the phone shows the chat full screen) |
| Waiting with requests | warn-filled chip-link "! чекає · дозвіл · 1" first on the meta line | same chip, plus nothing else (no separate badge) |
| Waiting, no request yet | warn-soft chip "чекає · очікує введення" | same |
| Working | ok-soft chip "працює", activity "пише · Edit · 12 с" | same, activity hidden under 360 px |
| Background wait (FB-54/67) | accent-soft chip "чекає фонову задачу (2)", no activity text; the FB-54 tasks line under the row | same chip |
| Idle | idle-soft chip "простоює" | same |
| Idle, unseen (FB-26) | dot in the gutter, title weight stays 600 | dot before the title line |
| Asleep | asleep-soft chip "спить"; folded into "Сплячі (N)" per FB-50 | same fold |
| Turn error | red dot after the chip | same |
| Subagents | "▸ 4 субагенти · мовчать: 1" line under the meta line, open when flagged | not shown in the list (as today) |
| Hover-linked (FB-33) | as today | n/a |
| Renaming | the title cell becomes the `RenameForm` across cols 2–3; the menu button hides while the form is open | n/a (rename happens in the chat) |
| Menu open | button pressed style; menu fixed-positioned (FB-53) | same, 44 px items |

## 6. Phone (`/m/`)

### 6.1 Sessions list row

```
▌ ● OrionMarket — маркетплейс садового інвентарю        [⋯]
▌ plan-r2.md для runtime-upgrade: перенесення
▌ модулів звітів на нову версію
▌ [! чекає · дозвіл · 1]  5 хв
```

- Line 1: the project crumb (colour dot + project name, 12 px muted, wraps) replaces the project name in the meta line. The unseen dot sits at the start of this line.
- Line 2: title, 16 px / 600, clamp 3, whole block is the link (as today).
- Line 3: state chip (with the merged attention), activity (≥ 360 px only), time.
- Right: the ⋯ menu button (44 × 44), items Продовжити в хабі / Перейменувати / Прибрати. The separate "Продовжити в хабі" link under the row goes into the menu (the chat keeps its take-over control).
- Keep the flat list ordered by state across projects (the phone is for "what needs me now"); grouping by project stays desktop-only (decision D6).

### 6.2 Phone conversation header

```
[←]  ● OrionMarket — маркетплейс садового інвентарю
     Fix flaky login e2e tests in Playwright
     after the auth library upgrade
[● активна]  [↑][↓]  [Перервати]  [☰]      (chip short: "активна", full text in its tooltip)
```

- Row 1: back becomes a 44 × 44 icon button "←" (accessible name "До сесій"), then the title block with full width; title clamp 3, double tap does nothing special (iOS zoom conflicts), rename through the tools panel.
- Row 2 (the existing toolbar): status chip, ↑ ↓, **"Перервати" only while it can act** (`steer.interrupt`), tools toggle as an icon.
- The sticky header **compacts on scroll**: once the messages scroll by more than 48 px the title clamps to 1 line and the crumb hides; a tap on the title expands it again (optional story S7).

## 7. Accessibility

- Full name always available: in the DOM text (the clamp is visual only, screen readers read it whole), in the `title` tooltip, unclamped on the selected row, and in the chat header up to 3 lines.
- The row menu button has an accessible name with the session name ("Інші дії: <name>"), `aria-haspopup="menu"`, `aria-expanded`; the menu keeps `DropButton`'s keyboard model (Enter/Space/↓ open, ↑/↓ move, Esc closes and returns focus).
- Rename in the chat: double click plus F2/Enter on the focused heading plus a visible item in the tools panel; never double click alone.
- The merged attention chip is a link with `aria-label` "Чекають на вашу відповідь: N · чекає · дозвіл".
- Focus order in a row: title link → (chip link when requests wait) → menu button → subagent summary.
- Contrast: no new colour pairs; the warn chip reuses the attention mark's pair (already in `theme/contrast.test.ts`). The ghost menu button glyph uses `--text-muted` (≥ 4.5:1 on every surface by the FB-43 rule).
- Reduced motion: nothing animates here except the existing unseen dot on the meadow.
- Line clamp needs a real line height so it never cuts a glyph: line-height 1.3 on titles, padding-bottom 1px.

## 8. Decisions taken / to confirm

Taken headless; each is the recommendation unless the user says otherwise.

| # | Decision | Reason | Alternative |
|---|---|---|---|
| D1 | Row actions (take over, rename, remove) go behind one "⋯" button; no split button in the row | The split button was the widest element (≈ 155 px) and repeated in every row | Keep "Продовжити в хабі" visible only on the selected row |
| D2 | Titles wrap with a 2-line clamp in the sidebar, 3 lines in the chat header and the phone list; the selected row is unclamped | "Names in full" for nearly every real title without growing short rows | No clamp at all (rows of very long names grow tall) |
| D3 | The project launch button becomes an icon "＋" with a caret; the toggle stays | Frees ~60 px for the project name; "＋" is a common "new" affordance and the tooltip says "Запустити" | Keep the text "Запустити" and let the name wrap anyway |
| D4 | Chat rename: double click and F2 on the title, plus "Перейменувати" inside the tools panel (hidden until the panel opens) | FB-69 says no visible label in the header; a keyboard and touch path is still needed (double tap zooms on iOS) | Double click only (fails keyboard and phone users) |
| D5 | The attention mark merges into the state chip; the files count leaves the row | Says each thing once; files are one tap away in the chat | Keep both as today |
| D6 | Phone list stays flat (state order across projects) with a project crumb line per row | The phone answers "what needs me now"; per-project grouping is the desktop's job | Group by project like the desktop |
| D7 | Phone "Перервати" shows only while it can act | It is disabled most of the time and takes a third of row 2 | Keep it always (disabled) |
| D8 | "Ви увійшли як <device>" leaves the sidebar | Daily-irrelevant text above the first project | Keep it, in smaller type |
| D9 | The tabs Розмова/Сторож move from row 1 to row 2 of the chat header; the stream status chip shortens to "активна"/"неактивна" at the end of the crumb line | Row 1 belongs to the name; row 2 must fit in one line at 440 px | Move Сторож into the tools panel and keep the chip in row 2 |
| D10 | No change to the sidebar width defaults (440, 320–720) | Wrapping removes the need; automatic widening would relayout the meadow | Raise the default to 480 |

## 9. Build plan (small stories)

Each story is front-end only (`packages/web`), keeps every existing test meaning (update selectors and strings where the markup moves), adds tests for the new behaviour, and runs the web unit tests plus `npm run e2e:changed`. Order: S1 → S2 → S3 can go in parallel with S4 → S5; S6 and S7 after S2.

**S1 · Row menu button and FB-69 row rename (≈ 120 lines).** `DropButton` gains a menu-only mode (no `primary`: renders one icon button "⋯" that opens the same menu). `SessionRow` replaces the split button, the plain "Прибрати" button and the take-over link with that menu (items: Продовжити в хабі, Перейменувати, Прибрати, each only when allowed) and drops the inline `.rename-trigger`.
AC: no "Перейменувати" text is visible in any row; the menu lists exactly the allowed actions per state (idle PhpStorm-held: three; working hub-held: Перейменувати only; ended plain: Перейменувати, Прибрати); keyboard model as `DropButton`; accessible name "Інші дії: <name>"; the menu is not clipped by the card (FB-53 test still passes).

**S2 · Titles that wrap; fixed mark positions (≈ 130 lines).** Row grid with the unseen gutter; title clamp 2 (unclamped when selected); tooltip = full name (+ folder line); meta line order (chip, activity, time, marks, origin at the end) at 12 px; origin unboxed; files count removed; attention merged into the chip as a link.
AC: a 110-character title renders on at most 2 lines at 440 px and in full on the selected row; the `title` attribute starts with the full name; the unseen dot is in the gutter for idle-unseen rows; a waiting row with one request shows one warn chip-link to the attention page and no separate "! 1" mark; no `.artifact-count` in the row; jsdom tests for the markup, a Playwright check of the line count at 440 and 320 px.

**S3 · Project header that fits names (≈ 70 lines).** Name clamp 2 with the count pill inline; tooltip name + root path; launch primary as icon "＋" with the existing accessible name and a "Запустити" tooltip.
AC: a 60-character project name shows in full on two lines at 440 px; the launch button's accessible name is unchanged (`launch.formLabel`), so existing tests and the FB-20 menu keep working; the toggle is unchanged.

**S4 · Chat header: row 1 for the name, rename by double click (FB-69) (≈ 140 lines).** `RenameableHeading` drops the visible trigger; the heading is focusable and opens rename on double click, F2 and Enter; the tools panel gains "Перейменувати"; crumb wraps; title clamp 3; the tabs move into the row-2 bar (`ConversationNav` gets a `start` slot) and the short status chip moves to the crumb line; container query hides the tools label under 400 px.
AC: no "Перейменувати" text in the header; double click, F2 and Enter on the heading open the rename field and Esc returns focus to the heading; the tools panel item does the same; a 110-character title shows in full at 440 px; tabs keep `role="tablist"` and their keyboard behaviour; the subagent trace header is unchanged apart from wrapping.

**S5 · Calmer top of the sidebar (≈ 40 lines).** Remove "Ви увійшли як <device>" from `HomePage`; keep Метрика and Налаштування as right-aligned links on the attention link's line.
AC: no device name above the cards; Settings → Пристрої still names this device; links work.

**S6 · Phone sessions row (≈ 120 lines).** Crumb line, title 16 px clamp 3, chip line, ⋯ menu (Продовжити в хабі, Перейменувати, Прибрати) replacing the take-over link; reuses S1's menu and S2's chip.
AC: at 390 px a 110-character title shows in full; no project name in the meta line; menu items have 44 px targets; take-over from the menu opens the same confirm step as today.

**S7 · Phone conversation header (≈ 110 lines).** Icon back button, full-width title block clamp 3, toolbar row with "Перервати" only while `steer.interrupt`, tools icon; optional compact-on-scroll (title 1 line after 48 px of scroll, tap expands).
AC: row 1 holds only back and the title block; "Перервати" is absent when the session cannot be interrupted and present while it works; the FB-48 flat layout and the tools panel position (under its toggle) are unchanged; compact mode honours reduced motion (no transition).

Verification for all: render the mock-up's sample names (Ukrainian and English, 40–120 characters) in each of the three themes, light and dark, at sidebar widths 320, 440 and 720 px and at a 390 px phone width; the user looks at the result before the next story starts only if the orchestrator chooses so (acceptance list in `docs/pause-status.md`).
