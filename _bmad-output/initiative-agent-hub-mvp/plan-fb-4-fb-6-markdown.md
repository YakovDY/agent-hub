---
title: 'FB-4 + FB-6: GitHub-flavoured Markdown with code highlighting; HTML comments dropped'
type: feature
ticket: ''
created: '2026-12-06'
status: built
baseline_revision: 'd590f5d64b08b9b268fc68a98b20c543d1038c0d'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/docs/backlog.md'
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** The one Markdown renderer of the web client (`packages/web/src/components/Markdown.tsx`, used by the conversation and the artifact Markdown view) runs `react-markdown` with no plugins: agents' tables, strikethrough and task lists come out as raw text, code blocks have no highlighting (FB-4), and HTML comments such as `<!-- bmad:context -->` show as literal text (FB-6).

**Approach:** Add `remark-gfm` (tables, strikethrough, task lists, autolinks, footnotes), a small remark step that drops HTML comments from the Markdown tree, and a small rehype step that highlights fenced code with `lowlight` and a fixed set of common `highlight.js` languages, producing only hast elements with `hljs-*` classes. Style tables, code and highlight tokens with CSS variables for light and dark themes. AD-48 rules and AD-80 CSP stay as they are.

## Boundaries & Constraints

**Always:**
- AD-48: raw HTML stays text (`skipHtml={false}`, no `rehype-raw`), `safeUrl` and the `a`/`img` components keep their behaviour for every link, autolinks and footnote links included; images never fetched.
- AD-80: no inline script, no `eval`/`new Function`; `npm run build` (which runs `csp:scan` on `dist/`) passes.
- New dependencies pinned exactly in `packages/web/package.json` and the lockfile: `remark-gfm` 4.0.1 (2025-02-10), `lowlight` 3.3.0 (2024-12-14), `highlight.js` 11.11.2 (2026-08-11, inside lowlight's `~11.11.0` so one copy). Each is older than two weeks.
- Register only these languages: bash/shell, typescript, javascript, json, xml (html), css, yaml, markdown, diff, python, php, sql, go, rust, plaintext; aliases come from the language definitions (`ts`, `js`, `sh`, `html`, `yml`, `md`, `py`). No auto-detection for fences without a language.
- Highlight colours are CSS custom properties defined in `:root` and overridden in the existing `@media (prefers-color-scheme: dark)` block.

**Never:**
- No `rehype-highlight` (it imports lowlight's 37-language `common` set unconditionally), no Shiki/Prism, no `dangerouslySetInnerHTML`, no `rehype-raw`.
- No interactive task-list checkboxes (remark-gfm emits `disabled` inputs; keep them).
- No change outside the Markdown renderer, its CSS and tests, `packages/web/package.json`, `package-lock.json`, `docs/decisions.md`, `docs/backlog.md` (FB-7, FB-18, FB-19 are built in parallel: do not touch the session host, sidebar, store, notifications, Settings or `/pair`).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Table | `\| a \| b \|\n\|---\|---\|\n\| 1 \| 2 \|` | `<table>` with `<th>a</th>` and `<td>1</td>` | — |
| Strikethrough | `~~gone~~` | `<del>gone</del>` | — |
| Task list | `- [x] done\n- [x] todo` | two `<input type="checkbox" disabled>`, the first `checked` | — |
| Autolink | `see https://example.com/x` and `www.example.com` | `<a href=… target="_blank" rel="noopener noreferrer">` via the `a` component | — |
| Highlighted code | fence ```` ```ts ```` with `const x = 1` | `<code class="hljs language-ts">` with `<span class="hljs-keyword">const</span>` | — |
| Unknown / no language | ```` ```foo ```` or bare fence | plain code text, no `hljs-*` spans, no throw | unknown language caught, block left as is |
| Block comment | `<!-- bmad:context -->\n\n# Title` | no `bmad:context` and no `&lt;!--` in output; heading renders | — |
| Inline comment | `a <!-- x --> b` | `a  b` text, no `x` | — |
| Comment mixed with HTML in one block | `<!-- c -->\n<div>x</div>` | comment gone, `&lt;div&gt;x&lt;/div&gt;` still shown as text | — |
| Comment in code | `` `<!-- k -->` `` and a fenced block containing `<!-- k -->` | kept verbatim (escaped) | — |
| Raw HTML | `<script>alert(1)</script>`, `<b>x</b>` | shown as text, never markup | — |
| Unsafe autolink / footnote | `javascript:…` link, `[^1]` footnote refs | `md-link-inert`, no `href` | — |

</intent-contract>

## Code Map

- `packages/web/src/components/Markdown.tsx` -- the only renderer (AD-48). `<ReactMarkdown skipHtml={false} urlTransform={safeUrl} components={components}>`; add `remarkPlugins={[remarkGfm, remarkDropComments]}` and `rehypePlugins={[rehypeHighlightCode]}`. Keep `safeUrl`, `components.a`, `components.img` unchanged.
- `packages/web/src/components/markdown-plugins.ts` -- new: `remarkDropComments` (mdast) and `rehypeHighlightCode` (hast, lowlight with the registered languages). Types from `mdast`/`hast` (already in `node_modules/@types`).
- `packages/web/src/components/Markdown.test.tsx` -- existing AD-48 tests (raw HTML as text, images, inert links, https/mailto) must stay green unchanged; add the matrix cases. Render with `renderToStaticMarkup`.
- `packages/web/src/pages/ArtifactPage.tsx` (line ~196) and `packages/web/src/pages/ConversationPage.tsx` (lines ~103, ~113) -- consumers; no change needed.
- `packages/web/src/styles.css` -- `:root` tokens (line 1), dark override (line 11), `.markdown` rules (line ~723). Add table, `del`, task-list, `pre code.hljs` and `.hljs-*` token rules here.
- `packages/web/scripts/csp-scan.ts` -- the `dist/` scan run by `npm run build`; do not change it.
- Baseline bundle (d590f5d): `ArtifactPage` chunk 124.13 kB (gzip 37.79), `ConversationPage` 29.74 kB (9.48), `main` 449.56 kB (135.77), CSS 14.21 kB (3.54).

## Tasks & Acceptance

**Execution:**
- [x] `packages/web/package.json`, `package-lock.json` -- `npm install -w @agent-hub/web --save-exact remark-gfm@4.0.1 lowlight@3.3.0 highlight.js@11.11.2` -- pinned deps; confirm one `highlight.js` copy in the lockfile.
- [x] `packages/web/src/components/markdown-plugins.ts` -- implement `remarkDropComments` and `rehypeHighlightCode` per Design Notes.
- [x] `packages/web/src/components/Markdown.tsx` -- wire the plugins; update the doc comment (GFM, comments dropped, highlighting).
- [x] `packages/web/src/styles.css` -- table/del/task-list/code styles and `--hl-*` tokens for light and dark.
- [x] `packages/web/src/components/Markdown.test.tsx` -- one test per matrix row (table, strikethrough, task list, autolink, highlighted code, unknown language, block/inline/mixed comment, comment in code, raw HTML still text, unsafe autolink and footnote inert).
- [x] `docs/decisions.md` -- new dated section "FB-4/FB-6: GFM, code highlighting, HTML comments dropped": deps and versions, why not rehype-highlight/Shiki, registered languages, comments dropped in mdast, bundle delta; amend nothing else.
- [x] `docs/backlog.md` -- FB-4 and FB-6 rows' "When" → "Built 2026-12-06; awaiting the user's acceptance".

**Acceptance Criteria:**
- Given an assistant message with a GFM table, strikethrough, task list and `https://` URL, when it renders in the conversation, then a table, struck text, disabled checkboxes and a click-only link appear.
- Given an artifact `AGENTS.md` with `<!-- bmad:context -->` comments, when opened in the artifact view, then no comment text is visible.
- Given a ```` ```ts ```` block, when rendered in light and in dark theme, then keywords, strings and comments are coloured and readable in both.
- Given the production build, when `npm run build` runs, then `csp:scan` reports no inline script or eval.

## Implementation Notes

- Implemented by a Sonnet subagent; files: `markdown-plugins.ts` (new: `remarkDropComments`, `rehypeHighlightCode`), `Markdown.tsx`, `styles.css`, `Markdown.test.tsx`, `packages/web/package.json`, `package-lock.json`, `docs/decisions.md`, `docs/backlog.md`.
- Bundle (final build): `ArtifactPage` chunk 124.13 kB (gzip 37.79) → 248.50 kB (76.83), +124.37 / +39.04 kB gzip. This chunk is the shared lazy chunk that holds `Markdown.tsx`, so the conversation and phone views load it too on first open; `main` 449.56 kB and `ConversationPage` 29.74 kB unchanged. CSS 14.21 kB (3.54) → 15.91 kB (4.08).
- Contrast of the `--hl-*` tokens on `--code-bg` (computed): light 5.4–6.5:1, dark 5.9–8.7:1.
- A task-list input margin rule was left out (biome `noDescendingSpecificity`); checkboxes use the browser default.
- One `npm test` run in the subagent showed 1 unidentified failure that did not reproduce in three later full runs (all green).

## Plan Change Log

## Review Triage Log

### 2026-12-06 — Review pass
- verdicts: 9 findings — high 0, medium 3, low 5, false 0, maybe-false 0; 1 rejected (plan-only)
- findings:
  - `[medium]` `[patch]` Footnotes `<h2 class="sr-only">` visible, no `.sr-only` rule — added `.markdown .sr-only` visually-hidden rule; test asserts the class.
  - `[medium]` `[patch]` `.contains-task-list { list-style: none }` strips bullets from non-task items and nested lists — moved to `.markdown .task-list-item`.
  - `[low]` `[reject]` Chunk sizes not in Implementation Notes, tasks unticked — plan-file only, no code defect; filled at finalize anyway.
  - `[low]` `[patch]` decisions entry said conversation unaffected by the bundle growth — reworded: shared lazy chunk loaded by conversation and artifact views.
  - `[medium]` `[patch]` inert-link test used an inline link, not an autolink, and did not prove footnote refs inert — test now uses `<javascript:alert(1)>`, asserts ≥3 `md-link-inert`, no `href="#`, no `href="javascript:`.
  - `[low]` `[patch]` inline/mixed comment assertions weak — distinctive bodies `hidden-i`/`hidden-c` asserted absent; `<p>a  b</p>` asserted.
  - `[low]` `[patch]` `<!-->` and `<!--->` not dropped — regex `/<!--(?:-?>|[\s\S]*?-->)/g`, new test.
  - `[low]` `[patch]` table cells inherit `.item { overflow-wrap: anywhere }` and break mid-word — `overflow-wrap: normal` on `.markdown th, td`.
  - `[low]` `[patch]` extra blank line before the decisions section — removed.

## Auto Run Result

Status: built

- **Change:** the one Markdown renderer gets GFM (`remark-gfm`: tables, strikethrough, read-only task lists, autolinks, footnotes), fenced-code highlighting with lowlight over 15 registered highlight.js languages (hast elements with `hljs-*` classes only), and HTML comments dropped from the mdast tree (FB-6). AD-48 (raw HTML as text, `safeUrl`, images not fetched) and AD-80 (CSP scan clean) hold.
- **Files:** `packages/web/src/components/markdown-plugins.ts` (new plugins), `Markdown.tsx` (wiring), `styles.css` (tables, code, task list, sr-only, light/dark `--hl-*` tokens), `Markdown.test.tsx` (+11 tests), `packages/web/package.json` + `package-lock.json` (exact pins), `docs/decisions.md` (decision), `docs/backlog.md` (FB-4/FB-6 built, awaiting acceptance).
- **Review:** 8 patches applied (3 medium, 5 low), 0 deferred, 1 rejected (plan-file bookkeeping, no code defect).
- **Follow-up review recommended:** false — no high patched; the medium patches were CSS/test-only and verified by the full suite. Patched counts: high 0, medium 3, low 5.
- **Verification:** `npm run build` ok, csp:scan clean; `npm run typecheck` ok; `npx biome check .` ok; `npm run contract:check` ok; `npm test` 179 files / 1840 tests passed (59 skipped, gated).
- **Residual risks:** colours and layout not seen in a browser (contrast computed only); bundle +39 kB gzip on the lazy conversation/artifact chunk.

## Design Notes

**Comments (mdast, before rehype):** visit every `html` node (block and inline); remove `<!--[\s\S]*?-->` substrings from `value`; if the rest is only whitespace, delete the node from its parent, else keep the node with the rest (shown as text as before). `code`/`inlineCode` nodes are never touched. An unclosed `<!--` stays as text.

**Highlighting (hast, after remark-rehype):** for each `pre > code` element whose `className` holds `language-<x>` with `x` registered in the lowlight instance (`lowlight.registered(x)`), set children to `lowlight.highlight(x, text).children` and add class `hljs`; text = concatenation of the code's text children. Otherwise leave it. Wrap in try/catch so a highlighter error leaves the block plain.

```ts
const lowlight = createLowlight({ bash, typescript, javascript, json, xml, css, yaml, markdown, diff, python, php, sql, go, rust, plaintext });
// languages imported from "highlight.js/lib/languages/<name>"
```

**Colours:** `--hl-keyword`, `--hl-string`, `--hl-comment`, `--hl-number`, `--hl-title`, `--hl-attr`, `--hl-meta`, `--hl-deletion`, `--hl-addition`, `--code-bg`, `--border`, each set for light and dark (contrast ≥ 4.5:1 on `--code-bg`). Map `.hljs-*` classes onto them.

## Verification

**Commands:**
- `npx vitest run packages/web/src/components/Markdown.test.tsx packages/web/src/pages/ArtifactPage.test.tsx` -- all pass
- `npm run build` -- passes, `csp:scan` clean; record the chunk sizes against the baseline in Implementation Notes
- `npm run typecheck` -- passes
- `npx biome check .` -- passes
- `npm run contract:check` -- passes
- `npm test` -- passes

**Manual checks (if no CLI):**
- `git status` shows only the files in the task list.
