# E2E test scaling in agent-hub: measured from git history

Date: 2026-12-17. Scope: how much end-to-end (e2e) test code this repository needed relative to its product code, how that grew over 17 days, and what building and running it cost. Written as a case study for adding automatic post-update e2e runs to a fleet of Drupal sites. Everything under "Measured findings" comes from git history and the repository's own docs; the effort section is a labelled estimate; the Drupal section is reasoning, not data.

Files next to this report:

- `data.csv`: one row per mainline commit (370 rows), every metric below.
- `chart.html`: self-contained charts (open in a browser; no network): LOC over time, e2e test units over time, e2e LOC against product LOC.

## Method

**Samples.** The repository's working line is not a single first-parent chain: everything up to the MVP merge (`234f0ab`, 2026-12-10) lives on its second parent. The mainline used here is `first-parent(234f0ab^2)` (204 commits, 2026-12-01 to 2026-12-10), then `234f0ab`, then `first-parent(234f0ab..master)` (165 commits). Each sample is read straight from git objects (`git ls-tree -r` + `git cat-file --batch`, blobs cached by hash); no worktrees or checkouts. Tables below use the last mainline commit of each day; `data.csv` has all 370.

**Line counting.** No `cloc`/`tokei` on this Mac, so a small counter: "code" = non-blank lines that are not `//` comments or inside `/* … */` blocks (JSDoc included). Raw line totals are kept in `data.csv` (`*_lines` columns) next to the code counts (`*_code`).

**Categories** (TypeScript/JavaScript only, `.d.ts`, `dist/`, `node_modules/`, `fixtures/` and generated files excluded):

| Category | Paths |
|---|---|
| Product | `packages/**`, `examples/**` that are not tests. CSS is counted separately (`product_css_*`, 4.7k lines today) and left out of the ratios. |
| Unit tests | `*.test.*` and anything under `test/` or `testing/` in `packages/`/`examples/` (includes test helpers and the in-process "integration" tests such as `packages/core/test/launch-e2e.test.ts`, which start the core but no real `claude`). |
| E2E scenarios | `e2e/src/*.e2e.test.ts` (vitest e2e files) and the gate scripts `e2e/src/run.ts`, `run-e02.ts`, `run-e03.ts`, `run-e04.ts`, `run-e06.ts`. |
| E2E harness | the rest of `e2e/` that is not a test: `harness.ts`, `support/`, `gate/`, change-based selection (`select*.ts`), fixture recorder, load and memory checks. |
| E2E self-tests | `*.test.ts` in `e2e/` that are not `.e2e.`: unit tests of the harness itself. |
| Docs/planning | `docs/**/*.md`, `_bmad-output/**/*.md` (raw lines, context only). |

**Test units.** Vitest e2e cases = lines starting with `it(`/`test(` (incl. `.todo`, `.skip`, `.each`) in `*.e2e.test.ts`. Gate steps = step objects in the `run*.ts` scripts (`name:` at the step indentation). Features: distinct `FB-n` ids in `docs/backlog.md` (user feedback items) and story files under `_bmad-output/initiative-agent-hub-mvp/tickets/*/tickets/`.

**Effort.** `git log --no-merges --numstat master` (576 commits) for commits and changed lines touching `e2e/` versus all code; recorded run measurements from `docs/decisions.md` (2026-12-10, FB-35) and `docs/environment.md`.

## Measured findings

### Sizes today (`239936e`, 2026-12-17)

| Measure | Value |
|---|---|
| Product code | 67,717 lines (+4,657 CSS) |
| Unit tests | 70,622 lines (1.04 × product) |
| E2E total | 14,927 code lines (17,160 raw): scenarios 10,700, harness 3,453, self-tests 774 |
| E2E / product | 22.0% |
| Vitest e2e files / cases | 25 files, 95 cases (6 of them `it.todo`) |
| Gate steps (`npm run e2e`) | 54 in 5 groups (E01 14, E02 11, E03 11, E04 9, E06 9) |
| E2E units per 1,000 product lines | 2.2 |
| Docs/planning (Markdown) | 27,806 lines |

### Growth, last commit of each day

| Date | Product | Unit | E2E (scen/harness/self) | E2E/prod | Unit/prod | Vitest cases | Gate steps | Units/kLOC | FB items |
|---|---|---|---|---|---|---|---|---|---|
| 12-01 | 12,579 | 15,655 | 2,726 (1,179/1,312/235) | 21.7% | 1.24 | 8 | 0 | 0.6 | 0 |
| 12-02 | 24,022 | 30,521 | 6,908 (4,502/1,900/506) | 28.8% | 1.27 | 24 | 25 | 2.0 | 5 |
| 12-03 | 31,161 | 41,826 | 9,834 (7,025/2,292/517) | 31.6% | 1.34 | 47 | 34 | 2.6 | 12 |
| 12-04 | 31,397 | 42,192 | 10,771 (7,960/2,294/517) | 34.3% | 1.34 | 47 | 45 | 2.9 | 17 |
| 12-05 | 34,308 | 44,777 | 11,249 (8,265/2,426/558) | 32.8% | 1.31 | 52 | 45 | 2.8 | 17 |
| 12-06 | 35,696 | 46,419 | 12,241 (9,257/2,426/558) | 34.3% | 1.30 | 53 | 54 | 3.0 | 18 |
| 12-07 | 37,074 | 47,779 | 12,492 (9,508/2,426/558) | 33.7% | 1.29 | 54 | 54 | 2.9 | 25 |
| 12-09 | 46,707 | 54,054 | 12,587 (9,603/2,426/558) | 27.0% | 1.16 | 55 | 54 | 2.3 | 32 |
| 12-10 | 48,570 | 56,546 | 13,039 (9,594/2,827/618) | 26.9% | 1.16 | 55 | 54 | 2.2 | 49 |
| 12-12 | 49,809 | 57,556 | 13,039 (9,594/2,827/618) | 26.2% | 1.16 | 55 | 54 | 2.2 | 66 |
| 12-14 | 54,279 | 61,821 | 13,363 (9,890/2,837/636) | 24.6% | 1.14 | 60 | 54 | 2.1 | 70 |
| 12-15 | 60,886 | 65,261 | 13,363 (9,890/2,837/636) | 21.9% | 1.07 | 60 | 54 | 1.9 | 80 |
| 12-16 | 67,704 | 70,591 | 14,927 (10,700/3,453/774) | 22.1% | 1.04 | 95 | 54 | 2.2 | 82 |
| 12-17 | 67,717 | 70,622 | 14,927 (10,700/3,453/774) | 22.0% | 1.04 | 95 | 54 | 2.2 | 85 |

(12-08 and 12-11 repeat the previous day; 12-13 has no commits.)

### Growth pattern: steps per integration surface, not linear in code

- **Two regimes.** While the six MVP epics were built (12-01 to 12-07; product 0 → 37.1k), e2e grew 0 → 12.5k: about **0.34 e2e lines per product line**, and e2e/product rose to ~34%. From 12-07 to 12-17 product grew another 30.6k but e2e only 2.4k: **0.08 e2e lines per product line**, and the ratio fell back to 22%. Over the whole series the correlation with product LOC is 0.88 and with FB items 0.76, but that hides the two slopes (see the scatter in `chart.html`).
- **What the second regime built.** Between 12-07 and 12-17 the web client grew from ~10.3k to ~32.0k non-blank lines (themes, chat, meadow animation, launch form), and the backend changed mostly by moving Claude code from `core` into `provider-claude` (FB-49). The e2e does not drive the browser UI (`e2e:changed` maps web changes to no e2e at all; web is covered by unit/component tests and a separate memory check), and a refactor behind stable APIs needs no new e2e. So product LOC is a poor predictor of e2e size.
- **What did add e2e.** Each epic arrived with its own gate script: E01 story 11 "doctor and the end-to-end gate" (+1,538 changed lines in one commit), `run-e02` (E02 story 7, +1,009), `run-e03` (+1,072), `run-e04` (+982), `run-e06` (+745). After the MVP, the steps are new external surfaces: FB-35 (harness: Haiku everywhere, change-based selection, parallel files, +729), FB-46 S4 (Chrome memory check, +781) and FB-49 P9 (the provider-plugins e2e, +554, which alone added 35 vitest cases). About 11 gate steps per epic, and 54 gate steps in total have not changed since 12-06.
- **Harness is a fixed cost that came first.** On day one, before any epic was finished, the harness (1.3k) was larger than the scenarios (1.2k). Today it is 3.5k of 14.9k (23%), plus 0.8k self-tests. New scenarios reuse it: the per-epic scenario files are 750–1,000 lines each.
- **Unit tests track the product almost 1:1** (1.04–1.34 × product the whole time); e2e is a separate, much smaller layer.

### Effort to build the e2e (git)

| Measure | All | Touching `e2e/` | Share |
|---|---|---|---|
| Non-merge commits | 576 (292 touch code) | 70 | 12% of all, 24% of code commits |
| Changed code lines (added + deleted) | 219,390 | 18,220 | 8.3% |
| Added code lines | 201,765 | 17,687 | 8.8% |

By theme (changed `e2e/` lines): E01 4.7k, E03 3.3k, E02 3.0k, E06 2.0k, E04 1.6k, other FB items 2.0k, untagged fixes 1.3k, FB-49 1.0k, FB-35 0.7k. E2E work was almost always done inside the story that built the feature, not as separate test stories. One commit is a pure flake-fix pass ("Fix test flakes: event waits for share refusal, …", 475 lines); `docs/decisions.md` records one known flaky test (`tty-hold`, 150 s pseudo-terminal wait).

No authoring durations or token costs are recorded anywhere in the repository (plans have no time/tokens in their "Result" sections; `docs/pause-status.md` lists results, not costs). Hence the estimate below.

### Cost of one e2e run (recorded)

Measured on 2026-12-10 (FB-35 in `docs/decisions.md`, Claude Code 2.1.341), every `claude` the e2e starts on Haiku:

| Run | Wall time | Model calls | Tokens |
|---|---|---|---|
| Gate `npm run e2e` (54 steps, serial) | 617 s | 73 | (in the total below) |
| Vitest e2e, 31 files, parallel | 271 s (721 s serial) | 114 (124 serial) | (in the total below) |
| Both suites | 888 s (14.8 min) | ~197 | 5.1M cache-read, 1.5M cache-write, 28.3k output |
| One gate group (`--only E06`) | 34 s | 4 turns | n/a |

Before FB-35 the same runs took 1,480 s and used 31 Opus calls; switching to Haiku and parallel files cut time by 40% and removed Opus. Cache reads/writes dominate the token count: the agents under test re-read Claude Code's system prompt, not large outputs. Per merge only `npm run e2e:changed` runs (selected gate groups and files); the full suites run once per epic gate and before `main`.

API-equivalent price of one full run (my conversion, using current list prices; the user pays by subscription, not per token): with Haiku 5.5 ($0.10/M in, $0.50/M out, cache read ~$0.01/M, 5-minute cache write ~$0.125/M) about **$0.25**; if the `haiku` alias resolved to Haiku 4.5 ($1/$5, read $0.10, write $1.25) about **$2.50**. 1.5M cache-write tokens are 70–75% of that price.

## Estimate: AI tokens to author the e2e (not measured)

Model, per gross added e2e line (17,687 lines from git; it already contains rewrites that were committed, not the ones discarded inside a session):

| Factor | Low | High | Basis |
|---|---|---|---|
| Output tokens per TypeScript line | 12 | 12 | typical tokenisation of TS |
| In-session rewrite factor (code written and discarded before commit) | 1.5 | 3 | assumption |
| Reasoning and prose factor (thinking, messages, tool calls per code token) | 2 | 4 | assumption |
| Context tokens read per output token (cache reads of files, logs, history) | 50 | 150 | assumption; the e2e runs themselves read ~180 per output token |
| Cache writes | 5% of reads | 5% of reads | assumption |
| Planning, review and orchestration overhead (Opus) | +30% | +60% | the repo's multi-agent build (plan → implement → review) |

Result for the e2e (harness + scenarios + self-tests):

| | Low | High |
|---|---|---|
| Output tokens | ~0.8M | ~4.1M |
| Cache-read tokens | ~42M | ~610M |
| Cache-write tokens | ~2M | ~31M |
| API-equivalent at Sonnet 5.5 prices ($10/M out, $0.10/M read, $2.50/M write) | ~$20 | ~$180 |
| API-equivalent if all on Opus 5.5 (double) | ~$40 | ~$360 |

Cross-check: e2e is 8–9% of all code churn; the same model applied to the whole repository's 202k added code lines gives roughly 12 × these numbers, which is in a plausible range for a 17-day, almost fully AI-built project. The range is wide on purpose: the context-per-output factor alone spans 3×, and it depends on how long sessions are kept and how much is re-read.

Running the real-`claude` e2e during development adds to this. The repository records no run count; at an assumed 40–120 full-run equivalents over the 17 days (merge batches use only the selected subset), that is 0.3–0.8B Haiku tokens, $10–$300 API-equivalent depending on the Haiku generation. Treat that as an order of magnitude only.

## Limitations

- **Line counts are approximate**: a simple comment stripper, not `cloc`; template strings that look like comments, or code after `*/` on the same line, are miscounted. The `*_lines` columns give raw totals for a cross-check (e2e raw 17,160 vs code 14,927).
- **Category boundaries are judgment calls.** The core's in-process `*-e2e.test.ts` files count as unit tests; the gate scripts count as scenarios although they also hold their own helpers; the memory check and load test are counted as e2e harness although they are not part of `npm run e2e`.
- **Test units are regex counts**: `it(` at line start in e2e files, step `name:` at one indentation in gate scripts. Today's numbers match the docs (54 gate steps; 95 cases vs 97 tests reported by vitest on 12-10, which also counts the self-test files), earlier formats may be off by a few.
- **Daily samples are the last mainline commit of the day.** Before 12-10 the mainline is a reconstruction (second parent of the MVP merge); a few days mix parallel worktree branches merged in bulk, which makes steps look sharper than the work was.
- **One project, one stack, 17 days.** It is a Node/TypeScript tool whose "e2e" drives a real AI agent CLI, not a website; the 22% ratio is not a general constant.
- **The effort numbers are an estimate**, built from stated factors, not from session usage logs (the project forbids reading session transcripts; no usage was recorded per story).

## Transferring this to Drupal sites (reasoning, not data)

What follows is my interpretation of the experience above for an automated post-update e2e run across many Drupal sites. None of it was measured on Drupal.

1. **Expect e2e to scale with surfaces, not with code size.** Here e2e grew with each new integration surface (an epic with its own gate, a new external tool) and stayed flat while the UI and refactors doubled the code. For Drupal, the drivers are likely the number of critical user journeys and integrations per site (login and roles, content editing and publishing, forms/webforms, search, commerce checkout, multilingual, external APIs/SSO, cron/queues), not the size of the module or theme code. A brochure site may need a handful of journeys; a commerce or intranet site tens.
2. **Build one shared harness first, then thin per-site scenarios.** The harness here came first and stays ~25% of e2e code; each new suite reused it. For a Drupal fleet the shared part would be: spin up the updated site (e.g. DDEV/containers with a sanitised database), log in per role, wait for cron/queues, collect watchdog/PHP errors, take screenshots, and report. Per site, keep a small declarative list of journeys and URLs; per site type (brochure, news, commerce, intranet), a reusable scenario pack.
3. **Gate by groups and select by change.** `e2e:changed` maps changed paths to the gate groups that can notice them. The Drupal equivalent: map what the update touched (core minor, a contributed module, the theme, config) to the scenario packs that exercise it, and run the full pack on a schedule or before release. A core security update can still run everything.
4. **Use the cheapest runner that works; AI only where it adds value.** Here the cost dropped 40% in time and all Opus usage by forcing Haiku, capping turns and running files in parallel. For Drupal, most post-update checks are deterministic (HTTP status, Playwright journeys, visual diffs, watchdog errors) and need no model call per run. An AI agent is most useful for writing and repairing scenarios (authoring cost, paid once per site type) and for triaging failures, run on a cheap model.
5. **Budget authoring by journey, not by line.** On this project the e2e was ~9% of all code churn and ~22% of product size; a reasonable planning input is the e2e share of build effort (here 8–9%), times a factor for site complexity. The per-run cost, once deterministic, is compute time (here ~15 minutes for the full suite; a group ~0.5 minute), so parallelism and change-based selection matter more than tokens.
6. **Plan for flakiness from day one.** One flake-fix pass and one known flaky test appeared in 17 days. Explicit waits on events rather than sleeps, isolated sandboxes per suite, and a "rerun once, then report" policy are cheap to build into the shared harness.
