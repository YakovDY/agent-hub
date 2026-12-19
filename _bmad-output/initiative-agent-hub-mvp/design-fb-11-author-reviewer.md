---
title: 'FB-11 design: author → reviewer pairing, diff only'
status: closed by the user, not built, 2026-12-19 (docs/decisions.md)
created: '2026-12-16'
backlog: 'docs/backlog.md FB-11 (idea from pixel-office, after the MVP)'
binds: 'AGENTS.md Policy and Conventions; spine AD-12, AD-18, AD-20; E02 launcher; FB-62 uploads; FB-49 AD-100, AD-104, AD-111, AD-112, AD-113'
---

# FB-11 design: an author session reviewed by a second session that sees only the diff

## 1. Goal and the rule that shapes everything

The user wants a second agent to review what an agent changed, and wants to choose what goes back. pixel-office's loop (`_bmad-output/pixel-office.zip`, no licence, ideas only) gives the shape: a reviewer reads only the diff, answers `VERDICT: APPROVED | CHANGES_REQUESTED`, and after three rounds the user decides.

**The rule:** the reviewer gets the code change as git sees it, and nothing that came from the author session: no transcript, no summary, no memory, no prompt. Text goes back to the author only as a message the user sends. The hub never relays it by itself (AGENTS.md: never pass one session's transcript, memory or context into another; spine AD-20).

**Research first.** `_bmad-output/` has no research on review pairing. Everything this needs already exists in the hub: launch and continue (E02), uploads delivered by path (FB-62), conversation reads (AD-109) and turn events. External candidates:
- **pixel-office:** ideas only, no licence.
- **Claude Code's built-in `/review` and `/security-review` commands, and review plugins:** they review a PR or branch by running git themselves. They are Claude-only and choose their own scope, so they are a possible later option (section 9), not the base.

Nothing external replaces the hub-side pieces: the scope, the filters and the pairing.

## 2. Setting up a pair in the hub UI

1. **Entry point.** The session menu gets `Рецензія змін…`. It appears on any session, of any provider, live or asleep, whose recorded working directory is inside a git work tree within the registered project root. The core checks this with `git rev-parse --show-toplevel`. A session holds no content the review needs, because the diff comes from git, so even a watch-only (PhpStorm-held) session can be an author.
2. **The dialog, in order:**
   - **Scope** (section 3).
   - **A preview:** files with `+/−` counts, then the excluded files, each with its reason.
   - **The reviewer agent:** the AD-111 choice among candidates (section 7), shown only if there are two or more.
   - **Model and effort:** the AD-112 pickers, default in section 6.
   - **An optional focus field** (`На що звернути увагу`), whose text is typed by the user.
   - **The usage indicator** (AD-113) of the chosen provider, when it has one.
   - **The button** `Почати рецензію`.
3. **The link.** The new reviewer session appears in the roster under the same project, titled `Рецензія: <author title>`, with a small `рецензент` chip. The author session's chat gets a **review strip** above the composer: round `n/3`, a verdict chip, `Відкрити рецензію`, `Надіслати автору…`, `Ще раунд` and `Закрити`.
4. **Scope of a pair.** One open pair per author session at a time. Closing a pair stops its reviewer session.

The pair is a UI and metadata link only. The core stores `review_pairs(id, project_id, cwd, author_session_id, reviewer_session_id, provider, opened_at, closed_at)` and `review_rounds(pair_id, n, scope, base_sha, files, added, removed, excluded_count, upload_id, verdict, started_at, ended_at)`. Both are metadata only (AD-18): no diff text and no finding text.

## 3. What "the diff" is

**Scopes (radio buttons in the dialog):**

| Scope | Command (in the author's work tree) | Default when |
|---|---|---|
| Uncommitted changes (staged + unstaged + untracked) | `git diff HEAD`, plus untracked files from `git ls-files --others --exclude-standard -z`, each shown as a new-file diff | the tree is dirty |
| The branch since it left its base | `git diff <merge-base HEAD base>…` plus uncommitted changes; base = the repo's default branch, editable | the tree is clean and HEAD is ahead of the base |
| A commit range | `git diff A..B`, with A and B picked from the last 30 commits | — |

**Safety flags on every git call**, because a client repo's config could otherwise run code:
- `git -c core.fsmonitor= -c core.hooksPath=/dev/null -c diff.external= --no-pager diff --no-ext-diff --no-textconv --no-color -M`
- environment `GIT_CONFIG_NOSYSTEM=1` and `GIT_TERMINAL_PROMPT=0`
- a 10 s timeout and a 4 MiB output cap

The hub only reads: it never writes the index or objects, never stashes, and never touches tracked files (G3).

**Never included:**
- Ignored files. `--exclude-standard` is always on and `--ignored` is never used.
- Anything outside the work tree, and submodule contents (only the pointer change is shown).
- Binary files (listed by name and size only).
- Files over 256 KiB.

**Secret filter:**
1. **Path deny-list:** `.env*` (but not `.env.example`/`.sample`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `auth.json`, `credentials*`, `secrets.*`, `*.keystore`.
2. **Line patterns** on added lines: private-key headers, `AKIA…`, `ghp_`/`github_pat_`, `sk-ant-`, `xox[bp]-`, JWT-shaped tokens, and `password|secret|token\s*[:=]\s*\S{8,}`.

A hit excludes the file and the preview says why. The user may include a file anyway with a per-file toggle. The hub logs counts, never names or lines. If `gitleaks` (MIT) is installed it can replace the pattern list later; it is not bundled.

**Noise excluded by default (shown in the preview, can be included):** lockfiles, `*.min.*`, `dist/`, `build/`, `vendor/` and `node_modules/` if they are tracked, and generated snapshots.

**Size limits:** soft 3 000 changed lines or 256 KiB. Above that, the preview asks the user to narrow the scope or untick files. Hard 1 MiB: the review cannot start.

**Delivery:** the core writes the final diff as `review-r<n>.diff` into the reviewer session's uploads folder through the FB-62 upload store (12 h lifetime, 0600, metadata-only row). It reaches the agent as a `<hub-attachments>` path. The diff never enters the database, logs or events.

## 4. Launching the reviewer

- **Where it runs.** It is a normal hub launch (`session.launch`, AD-111): the `claude` CLI through the session host, with its working directory at the project root (AGENTS.md). It loads that project's CLAUDE.md/AGENTS.md like any agent, because the project's rules are project context, not author context. It is never a `--resume` or fork of the author, and it shares no session id.
  - **Worktree case:** if the author works in a git worktree inside the project, the reviewer still starts at the project root. The prompt names the worktree path for read-only reference, and the diff file is the ground truth.
- **Read-only.** The reviewer must not edit the tree the author is still working in.
  - **Claude:** launch in `permissionMode: "plan"` (no edits), with `additionalDirectories` = its uploads folder only (FB-62).
  - **Other providers:** must declare a read-only launch option (section 7).
- **No memory.** The Claude plugin launches the reviewer with auto memory off (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in the host env, or the `autoMemoryEnabled: false` flag setting). The project's auto-memory folder is shared by every session in that project, so it can hold what the author session learned. Spike S0 verifies that MEMORY.md is neither loaded nor written and that CLAUDE.md still is.
- **Prompt template** (a fixed hub text in the AD-20 sense, English, versioned in code):

```
You are reviewing a code change in this repository. You get only the change, not the
conversation that produced it.
Change: <scope description, e.g. "uncommitted changes on top of 3f2c1ab in <worktree>">.
The unified diff is the file listed in the attachments block below. <N files excluded: names only>.
Rules: review only what the diff changes; you may read other repository files for context;
do not modify files or run commands that change state.
Report at most 15 findings, most severe first, each as:
- [high|medium|low] path:line — problem — suggested fix
Write the findings in <hub locale language>. End with exactly one line:
VERDICT: APPROVED  or  VERDICT: CHANGES_REQUESTED
<optional: "The user asks you to focus on: <focus text typed by the user>">
```

- **Later rounds** continue the same reviewer session (`session.continue`) with the new `review-r<n>.diff` and the line "This is round n. Your earlier findings are above; check whether they are fixed and review what changed." The reviewer keeps only its own history.

## 5. How findings come back

- **Verdict detection.** On the reviewer's `turn.ended`, the core reads the last assistant text once through `conversation.page` and matches the last line against `^VERDICT: (APPROVED|CHANGES_REQUESTED)$`. It stores only the verdict and the finding counts by severity, then emits `review.updated`. With no match the verdict is `без вердикту`.
- **Display.** The author's review strip shows the verdict chip and `високих 2 · середніх 3`. `Відкрити рецензію` opens the reviewer's own chat, where the findings render like any conversation.
- **Back to the author: never automatic.** `Надіслати автору…` opens the **author's composer prefilled** with the reviewer's final reply. The web client fetches it from the reviewer's conversation, as it would for display. The user edits, deletes or sends it with the normal `sessions.sendMessage`, so the message is the user's own message, sent by their action. No core command moves text between the two sessions. If the author's `steer.message` is absent (watch-only), only `Копіювати` is offered.

## 6. Loop limits and cost controls

- **Rounds:** at most 3 per pair, each started by the user (`Ще раунд`). After round 3 the strip reads `Ліміт раундів: вирішіть самі`, and only `Закрити` or a new pair remains. Rounds are never automatic. APPROVED does not close the pair, but suggests `Закрити`.
- **Default model and effort:** Opus at medium effort, from the user's own routing rule (code review = Opus, medium). The choice is remembered per project on this device. Sonnet is one click away.
- **Bounded input:** the diff caps in section 3 and the 15-finding cap in the prompt.
- **Turn cap:** where the plugin offers one, about 40 turns (Claude: the SDK's `maxTurns`).
- **One active reviewer per author.**
- **Stopping:** the reviewer session is stopped when the pair closes, and it sleeps when idle as usual (AD-17: never resumed by itself).
- **Visibility:** the usage indicator is shown in the dialog. A round's cost is not estimated; the hub has no reliable token price, so it shows none.

## 7. Provider capabilities (FB-49, "nothing → hidden")

| Element | Shown when |
|---|---|
| `Рецензія змін…` on a session | the session's cwd is inside a git work tree under the project root (core check; independent of the author's provider) **and** the project has ≥ 1 reviewer candidate |
| Reviewer candidate | provider `state: on`, `capabilities.launch`, `capabilities.conversation`, `launch.describe(root).available`, **and** a launch option descriptor with the well-known id `readOnly` (boolean) **and** (`capabilities.uploads.files` or the diff fits inline in 64 KiB) |
| `Ще раунд` (same reviewer) | `capabilities.continue`; without it each round launches a fresh reviewer (it then has no memory of round 1, which is acceptable) |
| Verdict chip | the reviewer emitted `turn.ended` and `conversation.page` returned text |
| `Надіслати автору…` | author session `steer.message`; else `Копіювати` |
| Model/effort pickers | AD-112 as in the launch form |

**Read-only as a requirement.** A provider that cannot launch read-only is not offered as a reviewer at all. A reviewer that writes into a tree the author is still using would race the author.

**New contract pieces (additive, API v1):**
- **Well-known option id:** `readOnly` in `OptionDescriptor`. The Claude plugin maps it to `plan` plus memory off. The reference plugin implements it.
- **Routes and commands:** `POST /api/v1/reviews/preview {projectId, cwd, scope}`, which returns file statistics and exclusions; commands `reviews.start`, `reviews.next` and `reviews.close`.
- **Event and snapshot:** event `review.updated`; `Snapshot.reviews`.

**Cross-provider reviews** (for example a non-Claude agent reviewing a Claude session's diff) come for free, because the diff comes from git and not from the author's provider.

**AD-20 amendment, needed.** `reviews.start` names the author session only to find its work tree (`cwd`, metadata) and to draw the UI link. It reads nothing from the author's conversation. Text from one session enters another only when the user puts it in a composer and sends it; the hub never sends it by itself.

## 8. Recommendation

Build the pairing as described. The core builds a filtered, capped git diff from the author's work tree. It launches a read-only, memory-off reviewer at the project root that gets the diff as a hub upload and a fixed prompt. The verdict is parsed and shown on the author's chat. The findings go back only through the author's composer, which the user sends. Rounds are capped at 3 and always started by the user. The whole feature is generic over providers through `launch` + `conversation` + `readOnly`. It needs one spine amendment (AD-20) and no new trust path.

## 9. Story split

| # | Story | Size | Gate |
|---|---|---|---|
| S0 | Spike (≈45 min, real `claude` in a throwaway repo under the scratchpad, not a client project): (a) does the memory-off setting keep MEMORY.md out while loading CLAUDE.md; (b) can `plan` mode read files, run `git diff` and finish a reply without an ExitPlanMode prompt blocking it; (c) the git safety flags against a repo whose config sets `textconv`, `diff.external` and `fsmonitor` to a marker script; (d) verdict extraction from `conversation.page` | `spikes/fb11-probe/` | README |
| S1 | Core diff builder: scopes, safe git runner, untracked, exclusions, secret filter, caps, `reviews/preview` route; fixture-repo tests | ~600 TS | unit + API tests |
| S2 | Reviews service: migration (`review_pairs`, `review_rounds`), `reviews.start/next/close`, diff into the reviewer's upload folder, launch/continue with `readOnly`, prompt template, verdict on `turn.ended`, `review.updated`; Claude plugin `readOnly` (plan + memory off); AD-20 amendment | ~700 TS | unit + API; e2e with the reference plugin |
| S3 | Web: session menu entry, dialog with preview and exclusions, reviewer chip, review strip, prefilled author composer / copy, round limit; `/m/` shows the strip and send/copy (starting a review stays desktop) | ~600 TSX | SSR tests, headless Chrome preview |
| S4 | Reference plugin `readOnly` + fake reviewer emitting a VERDICT, `providers.e2e` case, `docs/providers.md` row | ~250 | providers e2e |

Possible later item, not planned: an option to run the project's own review command (for example Claude's `/review`) instead of the template, when `commands.list` offers one.

## Questions only the user can answer

1. **U1: Findings back to the author: is a composer prefilled with the reviewer's reply, which you edit and send yourself, acceptable under the rule "never pass one session's context into another"?** Recommendation: yes. The text moves only by your action and is your message; the hub never sends it. The stricter alternative is a copy button only.
2. **U2: Default reviewer model and effort?** Recommendation: Opus, medium, as your routing table says for code review, remembered per project. Choose Sonnet, medium if you want reviews in client projects to cost less by default.
3. **U3: Should the reviewer start with the project's auto memory switched off?** Every session of the project writes to it, so it can carry what the author learned. Recommendation: off; the project's CLAUDE.md/AGENTS.md still load.
