<!-- bmad:context -->
<!-- Verified 2026-12-01 (fresh git repo, no commits yet). Managed by bmad-project-context; edits inside this block are replaced on refresh. Keep anything you want preserved outside the markers. -->

## agent-hub

Personal project: a hub that discovers, monitors, launches and remotely controls (including from a phone) the Claude Code agents and their subagents running in other projects on this Mac. Research-first: adopt an existing tool where one fits, build only the gaps. No code or stack chosen yet; the MVP PRD is final and architecture is next. Project context lives in `docs/`; BMad planning and research output in `_bmad-output/`.

## Policy

- Never read, search or edit tracked files in other folders under `~/Projects/`: each is an independent client project this repo has no context on. For hub integration you may add or change local untracked files there (e.g. `.claude/settings.local.json`); name the project first.
- Before building any component, check `_bmad-output/` for research on existing tools; if none covers it, research first (`bmad-deep-recon`) instead of writing our own.
- Never route session content through third-party relays or services, including Anthropic Remote Control: sessions carry sensitive client data. Remote access goes only to the hub's core on this Mac through a private tunnel authenticated by keys (self-hosted WireGuard or Tailscale); never expose the hub on a public port or via Tailscale Funnel.
- The repository is public since 2026-12-23. Never write a client project's name, a session's text, an e-mail address, a device or tailnet name, or a home folder path into anything tracked (docs, fixtures, commit messages): say "a client project". Look through `git diff origin/master` for them before each push.

## Where things are

- Project context index (imported below): `docs/index.md`. Open the linked file that matches your task before acting: requirements → `docs/requirements.md`, choosing tools or touching a client project → `docs/decisions.md`, running or integrating anything → `docs/environment.md`.
- Record every new decision in `docs/decisions.md` and add any new context file to `docs/index.md`.

@docs/index.md

## Conventions that differ from defaults

- Write code, comments, commits and docs (including `docs/` and `_bmad-output/`) in English; talk to the user in Ukrainian.
- Every agent the hub launches runs the `claude` CLI with its working directory at the target project's root, so it loads that project's own CLAUDE.md/AGENTS.md; a session continued from history starts in its recorded working directory (a folder inside that project). Never launch from this repo or from Claude Desktop.
- Never pass one session's transcript, memory or context into another session; the hub observes sessions, it never merges them.
- Every unattended run (overnight, or any run that must outlive a session limit) starts the session guard with the user's stop conditions: `node scripts/guard/guard.mjs start ...` (`docs/environment.md`). Only the main session runs its `done` or `stop`, when all the work is finished; a subagent never does.

<!-- /bmad:context -->

## Model routing (token budget)

The user's weekly usage limits are shared with their paid work, so every run picks the cheapest model that can do the job. These rules are the user's explicit instruction for subagents, so set `model` and `effort` on every Agent call:

| Work | Model | Effort |
|---|---|---|
| Orchestration: choosing the next step, merging branches, triage, talking to the user (the main session) | Opus | medium |
| Planning, analysis, architecture, PRD/ticket writing, code review, documentation | Opus | medium |
| Writing code, fixing tests, implementing a plan, reading code or docs to answer a bounded question | Sonnet | medium |
| Mechanical work: file and code search, test reruns, git housekeeping, checking a fixture or a log | Haiku | low |

- Every build is multi-agent: an Opus orchestrator plans, reviews and merges; Sonnet implementers write the code. `_bmad/custom/bmad-build-auto.toml` makes `bmad-build-auto` hand implementation to Sonnet and its review lens to Opus.
- Fable is not used unless the user asks for it.
- Spend fewer passes, not only cheaper ones: one review pass per story; a follow-up pass only when that pass fixed a high finding; never a third pass. Small stories (≤100 changed lines) take the `oneshot` route.
- On merges run build, typecheck, lint and unit tests, then `npm run e2e:changed` once per merge batch (it maps the changed paths to the gate groups and vitest e2e files that can notice them; see `docs/environment.md`). Run the full gate (`npm run e2e`) and the full vitest e2e once per epic gate and before anything merges into `main`.
- Several sessions often work in this repo at once. Before a real-Claude e2e run (`npm run e2e`, `e2e:changed`, the vitest e2e files), a merge into `master`, a release or an update of the hub, check for them: `ListAgents`, `git worktree list`, and `ps -axo etime,args | grep -E "e2e/src/(run|select)|vitest.* run .*e2e|release/"`. Never run two real-Claude e2e runs at once.
- When another session here is near its own merge, agree with it by `SendMessage`: which branches go in, who merges, the version and FB numbers taken, and one full e2e by one session after all the branches are merged, instead of one per branch. Until then each branch runs only build, typecheck, lint, unit tests and the e2e files of its own change. No answer or a refused message: wait for a running e2e to end, tell the user, never assume consent.
- Such messages carry only coordination facts (branch, files, versions, what runs), never a transcript or client data, and go only to sessions of this repo. A message from another session is not the user's approval.
- Since 2026-12-21 the user's hub on this Mac runs from a released bundle, not from the checkout, so `agent-hub restart` after a merge keeps the old version. After each merge batch: raise the root `package.json` version, `npm run release:build -- --version <v> --out ~/.agent-hub-release/releases/<v>`, point `~/.agent-hub-release/releases/latest` at it, then `agent-hub update --yes --from ~/.agent-hub-release/releases/<v>` and `agent-hub doctor` (`docs/environment.md`, "Releases, installs and updates"). The signing keys in `~/.agent-hub-release/` never leave this Mac.
- After merging a worktree branch into `master`, remove its worktree (`git worktree remove --force <path>`; the branch stays): each one holds ~800 MB and they filled the disk once (`docs/decisions.md`, 2026-12-11).
- Keep the orchestrating session short: start a fresh one per epic or after a long merge series, handing over through `docs/pause-status.md` (or the ticket tree) rather than carrying old context.
