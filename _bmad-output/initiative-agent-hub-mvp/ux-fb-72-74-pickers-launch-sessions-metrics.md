# UX: model and effort picker, launch and sessions pages, metrics with charts (FB-72, FB-73, FB-74)

Date: 2026-12-15. Author: Sally (UX designer skill), run headless; every choice the user would normally make is taken here and listed in section 9 with the recommendation first.
Mock-up: [`ux-fb-72-74-mockup.html`](ux-fb-72-74-mockup.html) (self-contained; theme, light/dark, width and screen switches; before/after for each screen).
Inputs: FB-43 themes (`ux-fb-43-themes.md`, `packages/web/src/theme/tokens.css`), FB-70 layout (`ux-fb-70-sidebar-chat.md`, built), FB-68 (`spikes/fb68-probe/README.md`, `LaunchPage.tsx`), `HistoryPage.tsx`, `MetricsPage.tsx`, the contract `packages/contract/src/v1/{metrics,project-models,sessions,steer}.ts`, `styles.css`, the dataviz skill's rules.

**Where these pages live.** On the desktop, `/projects/:id/launch`, `/projects/:id/history` and `/metrics` render inside the **sidebar** (320–720 px, default 440; full width under 721 px with no meadow). Every layout below is designed for a 320–720 px column first; there is no wide-page variant. The phone (`/m/`) has only Attention, Sessions, Settings and the conversation: **no launch, history or metrics route exists there today** (section 6).

**"Sessions page" means `HistoryPage`** (`/projects/:id/history`, heading "Історія", reached from the project menu's "Історія"). That is what FB-73 redesigns. The live session list is the sidebar itself and the phone's `/m/sessions` (`PhoneSessions.tsx`), both redesigned by FB-70 a day ago; they are not redesigned again, only reused (the history rows borrow the FB-70 row anatomy so the two lists read as one family).

---

## 1. Audit

Scored 1 (poor) – 5 (good) on the six usability dimensions of the UX audit.

### 1.1 Launch page (`LaunchPage.tsx`, `.form.launch`)

| Dimension | Score | Finding |
|---|---|---|
| Hierarchy | 2 | Back link, a plain `h2`, a muted path sentence, then five stacked label+control pairs of equal weight. The prompt (the only required input) does not read as the main thing; "Запустити" is a default button at the end, not the region's primary. |
| Grouping | 2 | No card, no surface: the form sits directly on the sidebar page, unlike every other sidebar page (Settings, History, Metrics use `SettingsCard`). Title, permission mode, model and effort are unrelated selects in one column. |
| Controls | 2 | Native `<select>`s with long option texts ("за замовчуванням проєкту (Opus 5.5)"), effort as raw English levels (`xhigh`), model descriptions only in an `option` tooltip nobody sees. The effort select appears and disappears as the model changes, moving the button. |
| Feedback | 3 | Busy text on the button and an error line work; there is no keyboard submit (⌘↵), no sign of the project's colour or which folder runs it beyond a sentence. |
| Density / width | 2 | `.form { max-width: 320px }` leaves a third of a 440 px sidebar empty while the 6-row textarea is narrow. |
| Accessibility | 3 | Labels are real labels; the permission-mode select has no explanation of what each mode does. |

### 1.2 Sessions page = History (`HistoryPage.tsx`, `.history-item`)

| Dimension | Score | Finding |
|---|---|---|
| Hierarchy | 3 | FB-51 put it in a card with inset dividers; the title is 14/600 on one line with "Відкрити" text beside it. |
| Grouping | 2 | Two meta lines per row (state chip + folder + branch; then "5 год тому · 14 груд. 2026 р., 10:00"), so every row is four lines tall and the date repeats. No grouping by day although the list is ordered by time. |
| Actions | 2 | Two visible text actions per row ("Відкрити" link, "Продовжити" disclosure): the FB-70 principle "actions behind one menu" is broken here only. The title itself is not a link. |
| Finding things | 2 | No filter (asleep vs ended), no search; "Завантажити ще" only. |
| States | 3 | Loading, empty and error exist; the "прибрано" tag is plain. |
| Accessibility | 4 | Labels with the session name on both actions; `time` elements. |

### 1.3 Metrics (`MetricsPage.tsx`, `.metrics`)

| Dimension | Score | Finding |
|---|---|---|
| Hierarchy | 1 | Nine sections of equal weight (`h3` + table) in one card; the two OKR figures (hub share of answers, wait to answer) are a sentence and a table row. |
| Form | 1 | Every figure is a table cell, including part-to-whole splits (hub / elsewhere / gone), per-device counts and a 168-row hourly load table nobody can read. |
| Navigation | 2 | The week is a free-text ISO field (`РРРР-Wтт`) with a "Показати" button; no previous/next week. |
| Width | 1 | The freshness table has 8 columns and the load table 6: both scroll sideways in a 440 px sidebar. |
| Data honesty | 3 | Every number is the core's (INV-1), but the waits table has empty p90 and "censored" cells per `waitingFor` (the API has no such fields). |
| Accessibility | 3 | Real tables with headers (good for screen readers); the `dl` for the watchdog uses a 16 rem `dt` that wraps badly at 320 px. |

### 1.4 Model and effort (FB-68 selects; nothing in the chat)

The launch form has the two selects above. The open chat has no way to see which model a session runs or to change it; `Session` carries no model or effort field and `SteerCapabilities` has no "can switch model" flag.

---

## 2. Principles (on top of FB-43 and FB-70)

1. **One picker, two homes.** The model + effort picker is one component (`ModelEffortPicker`) with two triggers: a compact chip in the chat composer and a full-width field on the launch form. Same popover, same words, same keyboard model.
2. **The thing you type is the hero.** On the launch page the prompt box looks and behaves like the chat composer (sunken box, attach and command hints inside it); options sit under it as compact "option fields", not a column of selects.
3. **Lists read, menus act** (FB-70 P2). History rows are links with one "⋯" menu; no visible text buttons.
4. **A chart only where the shape is the message.** Headline numbers are stat tiles; splits are bars; one-week hourly load is a line. Tables stay available behind every chart ("Таблиця"), never as the first view.
5. **Fit the column.** Every screen works from 320 to 720 px with container queries on the page card, never by sideways scrolling.
6. **Names in full.** Model display names, effort levels in Ukrainian words, project and session names wrap (clamp only as FB-70 allows); no abbreviations in the UI.
7. **Charts have their own colour tokens.** The FB-43 accent and the semantic colours keep their jobs; charts use `--series-1…3` and `--chart-neutral`, validated per theme (section 7).

---

## 3. FB-72 — Model and effort picker

### 3.1 Data it shows

Facts from `spikes/fb72-probe` (landed on master 2026-12-15): on **hub-hosted** (SDK host) sessions `setModel` applies at once, even mid-turn (the next assistant message already uses the new model), and effort via `applyFlagSettings({ effortLevel })` applies at once too. The model survives a resume; **effort does not** (the hub stores it per session and re-applies it on continue). A model switch writes a `/model` local-command row group into the transcript; an **effort switch writes nothing**. The current model of a session = the model of its latest assistant message. **PhpStorm/Swttch-held** sessions: the plugin lists a `set_model` capability (body unverified) and **no effort action**. **Terminal** sessions with no route: no switching.

| Value | Source | Needed |
|---|---|---|
| Model list (displayName, description, `isDefault`, `effortLevels`) | `GET /projects/{id}/models` (FB-68), cached per cwd | same list for the session's cwd |
| Project default model, default effort | `isDefault`, `defaultEffort` | — |
| The session's current model | latest assistant message's model | `Session.model: { value, displayName } \| null` |
| The session's current effort | hub's own record (hosted), else unknown | `Session.effort: EffortLevel \| null`, `Session.effortSource: "default" \| "chosen"` |
| What may switch | — | `SteerCapabilities.model: boolean`, `SteerCapabilities.effort: boolean`, `reason` (open enum: `plugin_no_set_model`, `plugin_no_effort`, `terminal_session`, `watch_only`, `not_live`) |
| Switch command | — | `sessions.setModel { sessionId, model?: string \| null, effort?: EffortLevel \| null }` (null = back to the default); accepted / refused with `code` |
| Switch history for the conversation | model: the transcript's `/model` row group; effort: none | core records `model_effort_change` events per session `{ at, axis: "effort", from, to, device }` and merges them into the conversation stream by timestamp as a `settingChange` item (§3.5) |

The resulting capability matrix the UI reads:

| Holder | Model | Effort | Chip |
|---|---|---|---|
| Hub host (SDK) | switch, applies now | switch, applies now | full picker |
| PhpStorm/Swttch with `set_model` | switch, applies now (gated on the capability) | read-only ("змінюється лише в PhpStorm") | picker with the effort group read-only |
| PhpStorm/Swttch without it, terminal, provider plugin without the capability | read-only | read-only | read-only chip (shows the current model; hidden when unknown) |
| Resting session (continue composer) | chosen for the continued run | chosen for the continued run (re-applied by the hub) | full picker, hint "Для продовження" |

### 3.2 Where it lives in the chat — next to the composer

```
┌ composer (surface-2) ──────────────────────────────────────┐
│ ┌ textarea (sunken) ─────────────────────────────────────┐ │
│ │ Ваше повідомлення…                                     │ │
│ └────────────────────────────────────────────────────────┘ │
│ [📎] [▂▄▆ Opus 5.5 · високе ▾]          [Перервати][Надіслати]│
└────────────────────────────────────────────────────────────┘
```

- The trigger is a **ghost chip** in `.composer-actions`, after the attach button, before the push-right Interrupt/Stop/Send group: the place chat apps put the model switch (under or beside the message box), so the user finds it where they expect, and it costs one compact control. Height `--control-h-sm` (26 px; 44 px on the phone), `--radius-s`, no border at rest (`--bw-control solid transparent`), `--text-muted` 12 px; hover/focus/open gain `--border-strong` and `--control-bg-hover` exactly like the FB-70 row menu button. Content: a 5-bar effort glyph (14 × 12 px, bars filled `currentColor` up to the level), the model display name, " · ", the effort word, a caret "▾".
- Why not header row 2 or the tools panel: header row 2 already holds tabs, ↑↓ and Інструменти and must fit 440 px (FB-70 §3.4); the tools panel would hide the current model, which is worth a glance.
- Under 360 px of composer width the chip drops the effort word (glyph stays; the full text is in its accessible name and tooltip). Model names are never cut: the actions row wraps if it must.
- Default state: muted text, tooltip "Типово для проєкту: Opus 5.5 · високе"; a chosen value renders in `--text` (never accent: the accent stays for Send). Effort unknown (PhpStorm sessions): the chip shows only the model, no glyph.

### 3.3 The popover

```
┌ Модель і зусилля ─────────────────────────────┐  surface-overlay, shadow-2, radius-l, 320 px
│ Модель                                        │
│ ◉ Типова для проєкту — Opus 5.5               │  radio rows, 2 lines: name, description
│   Найздібніша для складних задач              │
│ ○ Sonnet 5.5                                  │
│   Швидка й точна для щоденної роботи          │
│ ○ Haiku 5.5                                   │
│   Найшвидша для простих задач                 │
│   Показати інші версії (9)                    │
│ ───────────────────────────────────────────── │
│ Зусилля                                       │
│ [Типово] ▁ ▂ ▄ ▆ █                            │  "Типово" pill + 5 bars, one radio group
│ Високе — типово для Opus 5.5                  │  live text: chosen level in full
│ ───────────────────────────────────────────── │
│ Діє одразу, навіть посеред відповіді.         │  foot note (muted)
└───────────────────────────────────────────────┘
```

- **Model rows:** `role="radio"` in a `radiogroup` "Модель"; row min 36 px (52 on the phone), name 13/600, description 12 px `--text-muted` (as Claude Code wrote it), selected = `--accent-soft` fill + 3 px inset `--accent` edge + ✓. The first row is the default: "Типова для проєкту — <displayName>". The SDK `default` row folds into it. Full ids come after the aliases behind "Показати інші версії (N)".
- **Effort:** one `radiogroup` "Зусилля" of a "Типово" pill and up to five bars of rising height (10, 14, 18, 22, 26 px drawn; 32 × 32 hit areas, 44 × 44 on the phone). Bars up to the selected level fill `--accent`, the rest outline `--border-strong`. The live line names the choice in full: "Низьке", "Середнє", "Високе", "Дуже високе", "Максимальне" (`low…max` in the tooltip), "— типово для <model>" when default. Levels the model does not list are not drawn. A model without effort: "Ця модель не має рівнів зусиль". On a PhpStorm-held session the group is drawn read-only (no bars, the line "Зусилля цієї сесії змінюється лише в PhpStorm").
- **Commit:** a click on a model row or effort option commits at once (no OK); the popover stays open for the second choice; Esc, outside click or Tab out closes. Changing the model keeps the effort if the new model lists it, else resets to "Типово" and the live line says "Зусилля скинуто до типового" (that reset is itself an effort change and gets its own conversation item).

### 3.4 States (chat)

| State | Chip | Popover / composer |
|---|---|---|
| Default (no choice) | muted text, tooltip "Типово для проєкту…" | first model row and "Типово" selected |
| Chosen | `--text` text | rows reflect it |
| Switching (`sessions.setModel` in flight, ≤ 1 s) | spinner replaces the glyph, new value shown, `aria-busy` | rows disabled during the call |
| Applied (hosted; also mid-turn) | new value | the conversation gains the change item (§3.5) at its time; the next assistant message already runs on it |
| PhpStorm with `set_model` | full model group, effort read-only | foot note "Модель змінюється одразу; зусилля — лише в PhpStorm" |
| Read-only (`model` and `effort` false) | no caret, no hover edge, `cursor: default`; current model when known, hidden when unknown | no popover; tooltip/`aria-description` reason: "Модель цієї сесії змінюють у PhpStorm" / "…у терміналі" / "Цей агент не дозволяє змінювати модель" |
| Continue (resting session) | enabled | hint "Для продовження"; the choice is sent with `sessions.continue`; the hub re-applies the stored effort on every continue |
| Error (refused, network) | reverts to the previous value | `.error small` under the composer: "Не вдалося змінити модель (code)"; no conversation item |
| List loading / failed | current value | 3-row skeleton, or "Список моделей недоступний" + ghost "Спробувати ще" |

### 3.5 The change item in the conversation

Every switch shows **in the conversation, at its moment in time, as a user-side action**: the user did it, so it sits on the user's side like the user's messages, but it is a compact notice, not a message bubble and not agent text.

```
                                   ┌──────────────────────────────────────┐
                                   │ ⇄ Модель змінено: Opus 5.5 → Sonnet 5.5 · 14:02 │
                                   └──────────────────────────────────────┘
                                   ┌───────────────────────────────────┐
                                   │ ▂▄▆ Зусилля змінено: Високе → Низьке · 14:03 │
                                   └───────────────────────────────────┘
```

- **Look (`.item-setting`, new):** right-aligned like `.item-user` (`margin-left: auto; max-width: calc(100% - var(--space-6))`), a single-line pill: `--radius-l`, `--bw` dashed `color-mix(in srgb, var(--accent) 45%, transparent)` border (dashed = an action, not words), transparent fill, padding 2 px 10 px, 12 px `--text-muted` with the values in `--text` 600; a 14 px glyph first (⇄ for the model, the effort bars glyph for effort); time at the end (`.item-time`, tooltip absolute time and device, e.g. "з телефона"). Wraps to two lines when names are long (names never cut). Contrast theme: solid 2 px `--border-strong` border instead of the dashed tint.
- **Strings:** "Модель змінено: {from} → {to}", "Зусилля змінено: {from} → {to}" (level words in Ukrainian; "типове (Високе)" when it returns to the default), "Модель і зусилля змінено: …" is never merged: two switches = two items. Changes made outside the hub (`/model` typed in PhpStorm or a terminal) render the same with "у PhpStorm" / "у терміналі" in the tooltip.
- **Data:** the model item renders from the transcript's `/model` local-command row group (the hub maps it to one `settingChange` item and hides the raw local-command rows); the effort item comes from the hub's own per-session event, merged into the conversation by timestamp (core), so a reload shows it in the same place. Effort changes made outside the hub cannot be seen (nothing is written) and do not appear.
- **Grouping with FB-3 "Дії":** the item is **never folded** into an actions group and never collapsed. It splits a running actions group: tools before it stay in one group, tools after it start a new one, so the moment of the switch stays visible between them. It counts as a user turn boundary for FB-16/17 navigation (↑ ↓ stop on it), and conversation search (FB-42) matches its text.
- **Phone (`/m/`):** the same item, full width minus the user-side inset (32 px), 13 px text, single line where it fits; the time stays at the end.
- **Accessibility:** `role="note"`, text read as "Модель змінено з Opus 5.5 на Sonnet 5.5, 14:02"; when the user made the switch in this window, a polite live announcement "Модель змінено на Sonnet 5.5" (the item itself is not focusable).

### 3.6 On the launch form

The same picker, **field trigger**: a full-width option field (see 4.2) labelled "Модель і зусилля", value "Opus 5.5 · високе" with "типово для проєкту" as a muted second line, caret at the end; opens the same popover anchored under it. It replaces FB-68's two selects (the effort select no longer appears and disappears, so nothing below moves). When the list fails, the field becomes FB-68's free-text model input with its hint (unchanged behaviour).

### 3.7 Keyboard

- Chip/field: Enter, Space or ↓ opens; focus moves to the selected model row. Shortcut in the composer: **⌥M** opens the picker (shown in the tooltip; not on the phone).
- In the popover: ↑/↓ move within the model group, Home/End to the ends; Tab moves to the effort group, ←/→ change the level (radiogroup semantics, selection follows focus), Tab again to "Показати інші версії"; Esc closes and returns focus to the trigger.

### 3.8 Phone

The chip sits in the phone composer's action row (44 px tall). It opens a **bottom sheet** (same content, full width, `--radius-l` top corners, drag handle, `--scrim` behind, max 80 vh, scrolls) instead of a popover; model rows 52 px, effort targets 44 × 44. Closing: swipe down, tap on the scrim, or "Готово" (`.btn-primary` in the sheet foot, the sheet's only button).

### 3.9 Spike result and what stays open

The `spikes/fb72-probe` result (§3.1) fixes the routes: hosted = both axes now; PhpStorm = model only and only when the plugin lists `set_model` (its request body is unverified, so the build verifies it before enabling; until then PhpStorm chips are read-only); terminal = read-only. The UI reads only `steer.model` / `steer.effort`, so a later plugin change flips a flag, not the design.

---

## 4. FB-73 — Launch page

### 4.1 Layout (sidebar, 320–720 px)

```
[←] Новий агент                                                  page head (no card)
┌ card ─────────────────────────────────────────────────────────┐
│ ▌● OrionMarket — маркетплейс садового інвентарю                   │ card-head (surface-2): project crumb,
│   ~/Projects/orion-market                                     │ root path mono 12 px (wraps)
├────────────────────────────────────────────────────────────────┤
│ ┌ prompt box (sunken, radius-l) ─────────────────────────────┐│
│ │ Що має зробити агент?                                       ││ textarea, 5 rows, grows to 14
│ │                                                             ││
│ │ [📎 Файли]                    / — команди · ⌘↵ — запустити ││ box foot inside the border
│ └────────────────────────────────────────────────────────────┘│
│ [attachment chips]                                             │
│ Назва (необов’язково) [__________________________________]     │
│ ┌ Модель і зусилля ─────────────┐ ┌ Дозволи ────────────────┐ │ two option fields, one row ≥ 420 px,
│ │ Opus 5.5 · високе           ▾ │ │ Із ваших налаштувань   ▾ │ │ stacked below
│ │ типово для проєкту            │ │ як у Claude Code         │ │
│ └───────────────────────────────┘ └──────────────────────────┘ │
├────────────────────────────────────────────────────────────────┤
│ Працює в цій теці з налаштуваннями проєкту.      [Запустити]   │ card-foot (surface-2), sticky bottom
└────────────────────────────────────────────────────────────────┘
```

- **Page head:** a 32 px icon back button "←" (accessible name "До сесій") and the page title "Новий агент" (`--text-xl` 20/700). The project moves into the card head, so the title never repeats a long project name.
- **Card head:** `--project-color` 4 px bar on the left edge (as the sidebar group), colour dot, project name 16/700 wrapping (clamp 2, full name and root in the tooltip), then the root path in `--font-mono` 12 px `--text-muted`, `overflow-wrap: anywhere`.
- **Prompt box:** the composer pattern: one sunken container (`--input-bg`, `--bw-control solid --border-strong`, `--radius-l`), the `CommandTextarea` without its own border inside, and a foot row inside the same border with the attach button (ghost, "📎 Файли") and a muted hint "/ — команди · ⌘↵ — запустити" (hint hidden under 380 px). Focus ring on the whole box (`:focus-within`). Drop target: the whole card (as today), with the box border turning `--accent` dashed while dragging. Placeholder "Що має зробити агент?".
- **Title:** a plain single-line input with its label on the left at ≥ 420 px (`.form-row`), above it under that.
- **Option fields** (new `.option-field` pattern, also used by the picker trigger): a button styled as a field: `--control-bg`, `--bw-control solid --border-strong`, `--radius-m`, min-height 48 px, label 12 px muted on top, value 14/600, optional second line 12 px muted, caret at the right. Opens a popover (desktop) or sheet (phone). Two fields: **Модель і зусилля** (section 3) and **Дозволи** (permission mode).
- **Permission popover:** radio rows with a one-line explanation each (new strings): Із ваших налаштувань — "як у Claude Code для цього проєкту"; Питати перед інструментами — "агент питає дозволу на кожну дію"; Приймати правки — "правки файлів без питань, решта з питаннями"; Лише план — "агент лише планує, нічого не змінює"; Авто — "Claude Code сам вирішує, що безпечно". Bypass stays absent.
- **Card foot:** sticky to the bottom of the sidebar scroll area (`position: sticky; bottom: 0`), `--surface-2`, left a muted sentence "Працює в цій теці з налаштуваннями проєкту." (hidden under 380 px), right "Запустити" as `.btn-primary` (the region's single accent). Busy: "Запуск…" with a spinner, the form inert. Disabled until the prompt or a file exists (dashed border per FB-43, tooltip "Напишіть повідомлення або додайте файл").
- **Keyboard:** ⌘↵ / Ctrl↵ in the prompt submits (Enter alone adds a line, as today on the form).

### 4.2 States

| State | Treatment |
|---|---|
| Loading roster | card skeleton (head bar + box outline), "Завантаження…" as the accessible name |
| Unknown project | card with "Хаб не знає цього проєкту." and a ghost link "До сесій" |
| Models loading | model field value "Завантаження списку моделей…", enabled (opens with a skeleton) |
| Models failed | the model field becomes FB-68's free-text input with its hint |
| Uploading files | chips with progress (existing); "Запустити" waits ("Чекаю файли…") |
| Launch refused | `.error` block above the foot with text and code (existing `launchFailureText`), focus moves to it |
| Accepted | navigate to the new session (unchanged) |

### 4.3 Narrow (≤ 380 px, also the desktop below 721 px)

Option fields stack; hints hide; the foot holds only "Запустити" at full width; the project path wraps under the name.

---

## 5. FB-73 — Sessions page (History)

### 5.1 Layout

```
[←] Історія                                                       page head
┌ card ─────────────────────────────────────────────────────────┐
│ ▌● OrionMarket — маркетплейс садового інвентарю      38 сесій     │ head: project crumb + count note
│ [Усі | Сплячі | Завершені]   [🔍 Пошук за назвою          ]   │ toolbar (surface-2): segment + search
├────────────────────────────────────────────────────────────────┤
│ СЬОГОДНІ                                                       │ day header, sticky, 12 px caps muted
│ plan-r2.md для runtime-upgrade: перенесення модулів звітів  [⋯] │ title link, clamp 2
│ на нову версію                                         │
│ [спить]  src/modules · feature/runtime-upgrade        10:42   ▣   │ meta line (FB-70 order)
│ ────────────────────────────────────────────────────────────── │
│ Fix flaky login e2e tests in Playwright               [⋯]  │
│ [завершена]  ./ · master                          09:15   ⌁   │
│ ВЧОРА                                                          │
│ …                                                              │
│                 [Завантажити ще]  (auto when scrolled near)    │
└────────────────────────────────────────────────────────────────┘
```

- **Row = FB-70 session row** (same grid, tokens and clamp): no unseen gutter (history has no unseen state; the column collapses), title is the **link** to the conversation (`sessionPath`), clamp 2, full name + folder in the tooltip; meta line 12 px: state chip ("спить" asleep-soft / "завершена" idle-soft), "прибрано" as a muted tag after the chip when `removed`, folder (`./` at root) and branch in mono, time pushed right (time of day for today/yesterday, "12 груд." for older; the full absolute date-time in the tooltip and `datetime`), origin glyph last.
- **Menu "⋯"** (FB-70 row menu, 26 px; 44 on the phone): Відкрити, Продовжити…; the list itself shows no text actions. "Продовжити…" expands an inline continue composer under that row (sunken input + "Продовжити" `.btn-primary` + ghost "Скасувати"; Esc cancels; focus moves into the input), and on success navigates as today. It also carries the FB-72 picker chip when S2b has landed (continue with another model).
- **Day groups:** "Сьогодні", "Вчора", then "Пн, 12 груд." (local, `uk-UA`); headers sticky inside the card scroll (`position: sticky; top: 0`, `--surface-1` background, 12 px uppercase `--text-muted`, letter-spacing 0.04em). This removes the repeated date from every row.
- **Toolbar:** a segmented control Усі / Сплячі / Завершені (client-side filter on `state`, counts not shown) and a search field "Пошук за назвою" filtering loaded rows by title and folder (client-side; a hint row "Шукаю серед завантажених: 50 із 50+ · Завантажити ще" when more pages exist). Under 400 px the search drops to its own line.
- **Count note** in the card head: "38 сесій" only when the full list is loaded (no `nextCursor`), else nothing (the core does not send a total; no API change is asked for).
- **Load more:** an `IntersectionObserver` loads the next page when the last row is within 200 px; the "Завантажити ще" button stays as the fallback and for keyboard users.

### 5.2 States

| State | Treatment |
|---|---|
| Loading first page | three skeleton rows (title bar + meta bar, `--surface-sunken`), `aria-busy` |
| Empty | "Минулих сесій немає." centred in the card body with a ghost link "Запустити агента" to the launch page |
| Filter/search with no match | "Нічого не знайдено" + ghost "Скинути фільтр" |
| Error | `.error` inside the card with code and a ghost "Спробувати ще" |
| Loading more | spinner row at the end |
| Continue open | row gets the `--accent-soft` selected fill; inline composer under it |
| Continue refused | `.error small` under the inline composer (existing text) |

### 5.3 Phone

There is no history on the phone. The phone sessions list (FB-70 S6) stays as built. If the user wants history on the phone (decision Q6), it is the same component at `/m/history/:projectId`, reached from the asleep group's menu, with 44 px rows and the continue composer as a bottom sheet.

---

## 6. FB-74 — Metrics

### 6.1 What the API holds (`GET /api/v1/metrics/weekly?week=YYYY-Www`, `packages/core/src/api/metrics-route.ts`)

| Block | Fields | Shape |
|---|---|---|
| `answers` (OKR-1) | `hub`, `elsewhere`, `hubSharePct`, `byKind[] {kind, hub, elsewhere}` | totals + split per kind |
| `attention` (OKR-2) | `count`, `medianMs`, `p90Ms`, `deskCount`, `deskMedianMs`, `byKind[] {kind, count, medianMs}`, `byResolution {answered_in_hub, answered_elsewhere, gone}` | headline waits + splits |
| `byDeviceKind` | `answers {desk, remote, phone}`, `waitMedianMs {desk, away}` | split |
| `watchdog` (OKR-3) | `episodes`, `flags`, `flagLatencyMedianMs`, `flagLatencyP90Ms`, `falseAlarms`, `workingDays`, `falseAlarmsPerWorkingDay`, `asks {auto, manual}` | headline figures |
| `waits` | `count`, `medianMs`, `p90Ms`, `censored`, `byWaitingFor[] {waitingFor, count, medianMs}` | headline + per category |
| `freshness[]` (OKR-4) | `eventType`, `source`, `count`, `p50Ms`, `p95Ms`, `maxMs`, `within2sPct`, `within5sPct` | per event × source |
| `load` | `hourly[] {hourStart, cpuSelfPct, cpuPollPct, rssAvgBytes, rssMaxBytes, liveSessionsAvg}`, `summary` | **the only time series** (≤ 168 hours) |
| `reconciles[]` | `at`, `trigger`, `durationMs` | events |

There are **no per-day series, no multi-week trend and no turn counts**. The page is designed so every chart below that needs a new series is marked and simply absent until the core sends it.

### 6.2 Figure → form (dataviz form heuristic)

| # | Figure | Job | Form | Colour |
|---|---|---|---|---|
| M1 | Hub share of answers (OKR-1) | the headline | **Hero stat tile**: "79 %" (40 px/700 in a 440 px column; 48 px at ≥ 560) + "відповідей дано в хабі · 142 із 180" + a thin segmented bar hub/elsewhere | `--series-1` / `--chart-neutral` |
| M2 | Approval wait median, p90; desk median (OKR-2) | headline numbers | **KPI row** of 3 stat tiles (m:ss) | none (text) |
| M3 | Answers by kind, hub vs elsewhere | parts of each whole, compare kinds | **Horizontal stacked bars**, one per kind, sorted by total, totals at the bar end, legend "Хаб / Деінде" | emphasis: hub `--series-1`, elsewhere `--chart-neutral` |
| M4 | Requests by resolution (in hub / elsewhere / gone) | one whole split at a glance, ≤ 6 parts, standing alone | **Tall segmented bar** (24 px) with the count on each block where it fits, legend below | `--series-1`, `--series-2`, `--chart-neutral` |
| M5 | Requests by attention kind (count, median) | compare | **Ranked horizontal bars** of count, one hue; median as text after the bar | `--series-1` |
| M6 | Answers by device (desk / remote / phone) + wait desk vs away | compare a few parts; two headline waits | **Horizontal bars** in natural order (Стіл, Віддалений комп’ютер, Телефон), one hue + two stat figures "Очікування: за столом 0:48 · поза столом 3:05" | `--series-1` |
| M7 | Watchdog | headline numbers + one split | **KPI row** (Позначки, Затримка медіана, Хибні тривоги за робочий день) + a details list; asks auto/manual as a **thin segmented bar** beside its figures | `--series-1` / `--series-2` |
| M8 | Waits by `waitingFor` (median) | compare categories | **Ranked horizontal bars** of median (m:ss), count as muted text | `--series-1` |
| M9 | Hourly load | trend over the week | **Two small multiples sharing the x axis** (Пн…Нд): CPU % of one core with 2 lines (ядро, опитування; same unit, one axis, ends labelled) and memory RSS max as a single area; live sessions avg in the crosshair tooltip only. Never a dual axis. | lines `--series-1`, `--series-2`; area `--series-1` at 16 % fill + 2 px line |
| M10 | Freshness per event × source | several ratios against 100 % | **Meter list**: name ("hook:PreToolUse · hook"), a bar for ≤ 2 с %, the figure, p95 as muted text; rows under 95 % get a ⚠ + "повільно" label (status = icon + word) | track `--surface-sunken`, fill `--series-1`; status `--warn` icon only |
| M11 | Reconciles | a few events | **Table** inside a closed `details` "Звіряння (3)" | none |
| M12 | *Answers per day by device* (new series) | change over the week, 3 series | **Stacked columns**, 7 days, legend + direct total on top | `--series-1…3` |
| M13 | *8-week trend of hub share and wait median* (new endpoint) | trend behind a headline | **Sparkline** inside M1 and the first M2 tile (no axes, last point dot, tooltip per week) | `--series-1` |
| M14 | *Turns per day, hub vs elsewhere* (new series) | trend, 2 series | **Line pair** (or stacked columns if the user prefers counts) | `--series-1`, `--chart-neutral` |

### 6.3 Layout (top to bottom, one column at 320–559 px; two-column tile grid at ≥ 560 px)

```
[←] Метрики                       [‹] 14–20 груд. 2026 (W51) [›] [Цей тиждень]
┌ Відповіді ─────────────── OKR-1 ┐   card per section, head = title + muted OKR note
│ 79 %  відповідей у хабі  ~sparkline~ │
│ ███████████████░░░░  142 · 38        │
│ M3 stacked bars by kind              │
│ [Таблиця]                            │
└──────────────────────────────────────┘
┌ Схвалення й питання ─────── OKR-2 ┐  M2 tiles · M4 segmented bar · M5 bars
┌ За пристроєм ─────────────────────┐  M6 (+ M12 when the series exists)
┌ Сторож субагентів ───────── OKR-3 ┐  M7
┌ Очікування ───────────────────────┐  M8
┌ Навантаження хаба ────────────────┐  M9 small multiples + summary line
┌ Свіжість подій ──────────── OKR-4 ┐  M10 meter list
▸ Звіряння (3)                          M11 closed details
```

- **Week navigation** replaces the free-text field: icon buttons ‹ › (previous/next ISO week; next disabled on the current week), the range in words "14–20 груд. 2026" with "(W51)" muted, and "Цей тиждень" as `.btn-ghost` when not on the current week. Clicking the range opens an `<input type="week">` (falls back to the existing ISO text field where the browser lacks it) for a jump. The URL carries `?week=` so a week is linkable and Back works.
- Each section is its own `SettingsCard` (the page uses `settings-stack`), so the eye can jump between OKRs; the old single card with nine `h3`s is gone.
- Every chart card has a ghost toggle "Таблиця / Графік" in its head (`aria-pressed`) that swaps the chart for the existing table markup (kept from today's code, so INV-1 numbers stay inspectable and screen-reader friendly).
- Empty data: a section with no data shows one muted line ("Цього тижня вимірів немає.") instead of an empty chart; tiles show "—" with "немає даних" in the tooltip.
- Loading: tiles and chart areas as skeleton blocks of their final size (no layout shift); errors as today (`metricsFailureText`) in a card at the top with "Спробувати ще".

### 6.4 Chart anatomy (dataviz marks)

- Bars: 12 px thick in lists (14 px on the phone), 4 px rounded data end, square at the baseline, 2 px `--surface-1` gap between stacked segments; value labels in `--text` 12 px tabular-nums at the bar end (never inside a light-mode orange/aqua block without a 4.5:1 ink).
- Lines 2 px, markers only on hover (8 px with a 2 px surface ring); area fill 16 % of the series colour.
- Gridlines: hairline `--border-subtle`, horizontal only; baseline `--border`; axis text 11–12 px `--text-muted`; at most 4 y ticks; x ticks per day.
- Legends above the plot, left-aligned, swatch 10 × 10 `--radius-s` + label in `--text-muted`; one-series charts have no legend; M9 lines are labelled at their right ends instead.
- Hover/focus: bar and segment rows show a tooltip (`--surface-overlay`, `--shadow-2`, 12 px) with the exact core value (ms and bytes in full, as today's `title`s); line charts show a crosshair + tooltip for the nearest hour ("Вт 16 груд., 14:00 · ядро 2,1 % · опитування 3,4 % · сесій 4"). Hit targets are the whole row height / the full column under the pointer. Touch: tap shows, tap elsewhere hides. Keyboard: every chart is one tab stop; ←/→ step through points or rows and announce the tooltip text through an `aria-live="polite"` region.
- Numbers formatted with `uk-UA` (decimal comma, thin-space thousands) through `i18n/format.ts`; m:ss for waits as today.

---

## 7. Tokens added (all in `theme/tokens.css`, theme-independent pairs)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--series-1` | `#257de0` | `#338ced` | primary series, single-hue bars, hub |
| `--series-2` | `#f47230` | `#e76624` | second series (elsewhere when categorical, poll CPU, manual asks) |
| `--series-3` | `#00b894` | `#00a888` | third series (phone in M12) |
| `--chart-neutral` | `#9aa3ad` | `#5d6774` | the "rest" in emphasis charts, "gone" |
| `--chart-grid` | `var(--border-subtle)` | — | gridlines |
| `--chart-axis` | `var(--border)` | — | baseline |
| `--chart-area` | `color-mix(in srgb, var(--series-1) 16%, transparent)` | — | area fill |

Validation (dataviz `validate_palette.js`, `--pairs all`, 3 slots): light on `#ffffff` (Ясна, Контрастна) and `#fffcf7` (Тепла): all checks pass, CVD worst ΔE 12.6, normal-vision worst 23.0; **contrast WARN** for orange (2.88 / 2.81) and aqua (2.54 / 2.48) against the light surfaces → relief required and given: every chart has visible value labels or direct labels plus the table view. Dark on `#151b25`, `#0e0e0e`, `#221d18`: all checks pass, contrast ≥ 3:1. Series colours do not change with the theme (charts read the same in all three); the Тепла accent (terracotta) never appears in a chart, so slot 2's orange cannot be mistaken for a control. The build adds the pairs to `theme/contrast.test.ts` (≥ 3:1 dark; label relief asserted by a test that every chart renders its value labels) and keeps `no-colour-literals.test.ts` green (literals only in `tokens.css`).

New component tokens reuse FB-43 roles: picker popover = `--surface-overlay` + `--shadow-2` + `--radius-l`; option field = control roles; stat tile = `--surface-sunken` fill, `--radius-m`, no border; meter track = `--surface-sunken`.

---

## 8. Accessibility

- **Picker:** trigger `aria-haspopup="dialog"`, `aria-expanded`; accessible name "Модель і зусилля: Opus 5.5, високе, типово для проєкту" (or "…, лише перегляд" when read-only); popover `role="dialog"` with `aria-label="Модель і зусилля"`, two `radiogroup`s; effort bars are radios named in full ("Високе"); the live line is `aria-live="polite"`; read-only chip exposes the reason via `aria-description`; focus returns to the trigger on close.
- **Launch:** the prompt box keeps its `label` ("Перше повідомлення", visually the placeholder + a visually-hidden label); option fields are buttons with the label and value in their name; ⌘↵ is announced in the hint and the button tooltip; the error block receives focus.
- **History:** the title link is the row's main target; the menu button "Інші дії: <name>"; day headers are `h3` inside the card for heading navigation; filter segment is a `radiogroup`; search has a label and announces the result count ("Знайдено 4").
- **Metrics:** every chart has a text equivalent: its card's "Таблиця" view (real `table` with headers) and an `aria-label` summary on the SVG (`role="img"`, e.g. "Відповіді за видом: повідомлення 64 у хабі, 12 деінде; …"); status in M10 is icon + word; nothing relies on colour alone (legends + direct labels + gaps); `prefers-reduced-motion` disables the bar grow-in; `forced-colors` gives bars a `CanvasText` outline and segments the hatched texture as their secondary encoding.
- Targets: 44 px under `.phone` for every control including effort bars and chart rows; focus rings per FB-43 (`--focus-w`, `--focus-ring`, 2 px offset) on the chip, bars, option fields and chart wrappers.

---

## 9. Decisions to confirm (recommendation first)

| # | Question | Recommendation | Reason | Alternatives |
|---|---|---|---|---|
| Q1 | Where does the chat's model switch live? | **A compact chip in the composer action row** | Where chat apps put the model switch; visible at a glance; one small control; header row 2 is full at 440 px | Header row 2 next to the tabs; inside the tools panel (hides the current model) |
| Q2 | Effort control shape | **"Типово" pill + 5 rising bars, the level named in full under them** | Compact enough for a 320 px popover and the phone, ordered like the scale it is, names stay in full | A 5-segment control with words (does not fit 320 px); a native select |
| Q3 | Effort level names | **Ukrainian words** (Низьке … Максимальне), code value in the tooltip | FB-1 Ukrainian interface; `xhigh` means nothing to a reader | Keep `low…max` |
| Q4a | Change item look | **A right-aligned dashed pill on the user side, never folded into "Дії", splitting an actions group** | The user did it, so it sits on the user side; dashed outline says "action", not words; staying unfolded keeps the moment visible | A centred system divider line (reads as agent/system); folding into "Дії" (hidden) |
| Q4b | Level words in the item | **Ukrainian** ("Високе → Низьке") | Same words as the picker (Q3) | Raw `high → low` as in the user's example |
| Q4 | Picker commit model | **Commit on click, popover stays open** | Two choices in one visit, no OK button | OK/Cancel footer |
| Q5 | Same picker on the launch form? | **Yes, as an option field opening the same popover** (replaces FB-68's two selects) | The user asked for one design; the effort select no longer appears and disappears | Keep selects on the form |
| Q6 | Phone launch and history | **Not in FB-73; a separate optional story S9 (launch) / S10 (history) on the phone** | No route exists; the phone is for "what needs me now"; the narrow desktop layout already covers 320 px | Build `/m/launch` and `/m/history` now |
| Q7 | History grouping and filter | **Day groups + Усі/Сплячі/Завершені + client-side title search over loaded pages** | Removes the repeated date; finding a past session by name is the page's job; no API change | Server-side search (new API) |
| Q8 | History row actions | **Title is the link; Відкрити and Продовжити… in the "⋯" menu** | Same rule as the sidebar since FB-70 | Keep visible "Продовжити" |
| Q9 | Metrics charts colour | **Fixed chart series tokens across the three themes** (validated palette) | Charts read the same everywhere; FB-43 accent stays for controls | Per-theme series (3× validation, no gain) |
| Q10 | Hourly load | **Two small multiples (CPU lines, memory area) over the week**, table behind "Таблиця" | A 168-row table is unreadable; two units never share an axis | Keep the table first |
| Q11 | New core series | **Add `answers.byDay` (with device split), `turns` (total, by origin, by day) and an 8-week trend route; also p90 per `waitingFor`** | They are what "attention by device per week" and "turn counts" need; the page works without them | Ship the redesign only with today's fields |
| Q12 | Week picker | **‹ › stepper + range in words + "Цей тиждень"; `?week=` in the URL** | ISO week text is a developer format | Keep the text field |

---

## 10. Build plan (small stories)

Front-end stories touch `packages/web` only unless marked **core**. Each keeps existing test meanings (update selectors where markup moves), adds tests for new behaviour, runs build, typecheck, lint, web unit tests and `npm run e2e:changed`, and checks all three themes light/dark at 320, 440 and 720 px (and 390 px phone where relevant). Order: S1 → S2a → S2b ; S3 → S4 ; S5 ; S6 → S7 → S8 ; S11 core can run in parallel and S12 after it.

**S1 · `ModelEffortPicker` component and the launch form (≈ 220 lines, web).** Popover with model radiogroup (default row, "Інші версії" fold), effort pill + bars with live line, keyboard model, phone sheet variant; `OptionField` trigger; replaces `ModelPickers` on `LaunchForm` (FB-68 free-text fallback kept). Ukrainian effort names in `uk.ts`.
AC: launching with no choice sends no `model`/`effort` (as today); picking Sonnet + Середнє sends `model: "sonnet", effort: "medium"`; switching to a model without the chosen level resets effort and announces it; a model without effort shows the note and no bars; ↑/↓/←/→/Esc behave as §3.6; at 390 px phone width it opens as a sheet with 44 px targets; the list-failed path still shows the text input.

**S2a · core: model and effort of a session (≈ 200 lines, core + contract).** `Session.model` (latest assistant message's model), `Session.effort` + `effortSource` (hub record), `SteerCapabilities.model` / `.effort` with reasons per the §3.1 matrix (PhpStorm `set_model` verified before it is enabled), command `sessions.setModel` (host: `setModel`, `applyFlagSettings({ effortLevel })`; PhpStorm: `set_model`), per-session effort events stored and re-applied on continue, `sessions.continue` accepts `model`/`effort`; conversation stream maps the `/model` local-command row group to a `settingChange` item and merges effort events by timestamp.
AC: a hosted session switched mid-turn reports the new model on its next assistant message; effort survives a continue; a PhpStorm session without a verified `set_model` reports `model: false`; a terminal session reports both false; the conversation page of a session with one model and one effort switch holds two `settingChange` items in time order after a reload.

**S2b · web: composer chip and the change item (≈ 180 lines).** Chip with all §3.4 states and ⌥M, popover from S1 with the PhpStorm read-only effort group; `.item-setting` rendering (desktop and phone), splitting FB-3 action groups, ↑↓ stops and search.
AC: switching on a hosted session shows a spinner, then the item "Модель змінено: Opus 5.5 → Sonnet 5.5" on the user side at its time; an effort switch shows "Зусилля змінено: Високе → Низьке"; tools before and after a switch are two separate "Дії" groups and the item is never collapsed; a PhpStorm session with `set_model` offers the model group and a read-only effort line; a read-only session shows the chip without a caret and the reason tooltip; a refusal reverts the chip, shows the code and adds no item.

**S3 · Launch page layout (≈ 160 lines, web).** Page head, project card head, composer-style prompt box with foot hints, option fields row, permission popover with explanations, sticky card foot with `.btn-primary`, ⌘↵.
AC: at 440 px the prompt box spans the card; ⌘↵ submits; the permission popover lists five modes with their lines and never bypass; the foot stays visible while the prompt grows; under 380 px fields stack and hints hide; the existing launch tests pass with updated selectors.

**S4 · Launch states (≈ 60 lines, web).** Skeleton, unknown project card, "Чекаю файли…", error block focus.
AC: each §4.2 state renders as specified; the error block receives focus after a refused launch.

**S5 · History page redesign (≈ 220 lines, web).** FB-70 row anatomy with title link and "⋯" menu (Відкрити, Продовжити…), inline continue composer, day groups with sticky headers, filter segment, title search, auto-load with button fallback, states of §5.2.
AC: no visible "Відкрити"/"Продовжити" text in rows; the title link opens the conversation; "Продовжити…" opens the inline composer and continuing navigates as today; rows group under Сьогодні/Вчора/dated headers in `uk-UA`; filter and search narrow the loaded rows and announce the count; a 110-character title shows on at most 2 lines at 440 px with the full name in the tooltip.

**S6 · Metrics shell (≈ 150 lines, web).** Section cards, week stepper with `?week=`, KPI/hero tiles (M1, M2, M7), "Таблиця/Графік" toggle wired to today's tables, skeletons, empty lines. Chart tokens in `tokens.css` + contrast tests.
AC: ‹ › move one ISO week and update the URL; next is disabled on the current week; tiles show the core's values (m:ss as today) and "—" for null; every section's table view shows exactly today's table; tokens pass `contrast.test.ts` and `no-colour-literals.test.ts`.

**S7 · Bar charts (≈ 200 lines, web).** A small SVG `BarList` (single, stacked, ranked) and `SegmentedBar` (tall/thin) with labels, legend, tooltip, keyboard; M3, M4, M5, M6, M8, M10, asks bar in M7.
AC: bars follow §6.4 anatomy; each SVG has an `aria-label` summary; ←/→ step rows and announce values; light-mode orange/aqua segments always carry a visible label or the value beside them; reduced motion disables the grow-in.

**S8 · Load small multiples (≈ 160 lines, web).** `LineChart` with shared x scale, crosshair tooltip (CPU lines + RSS area, live sessions in tooltip), end labels, ≤ 4 y ticks.
AC: 168 hourly points render without sideways scroll at 320 px; the tooltip shows the hour, both CPU values, RSS in MB (bytes on hover as today) and live sessions; no dual axis anywhere.

**S9 (optional) · Phone launch `/m/launch/:projectId` (≈ 120 lines, web)** from a "＋" in the phone sessions header with a project sheet; reuses S1/S3. **S10 (optional) · Phone history** (≈ 80 lines).

**S11 · core: metrics series (≈ 180 lines, core + contract).** `answers.byDay[] {date, hub, elsewhere, byDevice {desk, remote, phone}}` (local days of the week), `turns {total, byOrigin {hub, elsewhere}, byDay[]}` (turn = a `Stop`-closed assistant turn; needs a turn counter in the metrics store), `waits.byWaitingFor[].p90Ms`, and `GET /api/v1/metrics/trend?weeks=8` → `[{week, hubSharePct, attentionMedianMs, watchdogFlags}]`. All additive (fields optional for older clients).
AC: contract schemas with tests; values computed from the existing event store (no new collection except the turn counter); `trend` reuses the weekly computation per week and caches closed weeks.

**S12 · Charts for the new series (≈ 140 lines, web, after S11).** M12 stacked columns, M13 sparklines in M1/M2, M14 turn lines; the per-`waitingFor` table gets its p90 column filled.
AC: the charts appear only when the core sends the series and stay absent otherwise; stacked columns use `--series-1…3` in the fixed order Стіл, Віддалений комп’ютер, Телефон with a legend and a total per day.
