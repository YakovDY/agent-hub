---
id: 6
type: story
title: "One command installs and uninstalls the hub"
parent: epic-session-roster
covers: [R4, R8]
after: [5]
refined: true
hitl: false
risk: high
---

# One command installs and uninstalls the hub

## Description

The user runs `agent-hub install` to see and then apply the hook block, the LaunchAgent and the state dir at user level, keeping other hooks and a backup, and `agent-hub uninstall` restores the user config exactly.

It delivers R8's installer and R4's start at login (the LaunchAgent). Every test runs against a temp `HOME`; the first real install and uninstall are the user's step in story 11's manual acceptance.

## Requirements

1. **Plan first** (R8; AD-28)
   **Given** a temp `HOME`
   **When** the user runs `agent-hub install --dry-run`, or `agent-hub install` without `--yes` on a TTY, or without `--yes` and without a TTY
   **Then** it prints every change (settings events, files, plist, `launchctl` calls, the `~/.local/bin/agent-hub` link); the dry run changes nothing, the TTY run asks y/N, and the non-TTY run exits 1 after printing.

2. **Preflight** (R8)
   **Given** Node below 26, a missing `claudeBin`, a missing `packages/core/dist/main.js`, or a port held by another program
   **When** install runs
   **Then** it stops before changing anything and names the failing check.

3. **State dir** (R8; C15)
   **Given** an approved install
   **When** it runs
   **Then** `~/.agent-hub/` exists with mode 0700 and `bin/`, `logs/`, `backup/`; `hook.token` (0600) is created only if missing (`--rotate-token` replaces it); `config.json` only if missing; `bin/agent-hub-hook` is the shim with mode 0755; `~/.local/bin/agent-hub` links to `packages/cli/bin/agent-hub`.

4. **Hook block without touching others** (R8; C4, AD-28)
   **Given** a `settings.json` holding foreign hooks on several events and other keys
   **When** install runs
   **Then** a byte copy is saved to `backup/claude-settings.<UTC>.json` (0600), every matcher group whose commands all start with the absolute shim path is replaced by one group per `events.json` entry, and every other key and hook is unchanged
   **And** the file is written atomically (temp file, fsync, rename) keeping its mode, retried up to 3 times if its mtime changed meanwhile, and `install-manifest.json` (0600) records version, time, pre and post SHA-256, backup path, `settingsWasAbsent`, events, plist path and label.

5. **Start at login** (R4; C1, AD-1)
   **Given** an approved install
   **When** it runs
   **Then** `~/Library/LaunchAgents/local.agent-hub.core.plist` holds the arch-epic's label, program arguments (absolute node path, built core), `RunAtLoad`, `KeepAlive`, `ThrottleInterval` 10, `PATH` and `AGENT_HUB_HOME`, and log paths; `launchctl bootout` then `bootstrap gui/<uid>` are called; install waits up to 10 s for `/api/meta` and prints the next step, `agent-hub pair`, or, when it does not answer, exits non-zero naming the launchd log to read and leaving the installed files in place.

6. **Idempotent re-run** (R8)
   **Given** an installed hub
   **When** install runs again
   **Then** the settings file and plist end byte-identical to after the first install and no second hook block appears.

7. **Exact uninstall** (R8; AD-28)
   **Given** an install with no later edit to `settings.json`
   **When** the user runs `agent-hub uninstall --yes`
   **Then** the LaunchAgent is booted out and its plist deleted, `settings.json` is byte-identical to before install (or absent again when it was absent), the link is removed and `~/.agent-hub/` is removed
   **And** with `--keep-data`, `hub.db` and `backup/` stay.

8. **Uninstall after a foreign edit** (R8)
   **Given** an install followed by another tool editing `settings.json`
   **When** uninstall runs
   **Then** only the `agent-hub` groups are removed, the other edit stays, and it reports "restored semantically".

9. **Nothing in client projects** (R8; INV-5)
   **Given** registered projects that are git repos under agent-hub's `sandbox/`
   **When** install, a harness session run with `--settings` pointing at the temp-installed hook block, and uninstall complete
   **Then** `git status --porcelain` of each is unchanged.

10. **Verification**
    `packages/cli/test` runs every criterion in a temp `HOME` with `launchctl` replaced by a stub that records its calls; no test reads or writes the real `~/.claude/settings.json`, `~/.agent-hub` or `~/Library/LaunchAgents`.

## Constraints

- `~/.claude/settings.json` may change only through `agent-hub install` or `uninstall` run by the user (UQ-3, the user approved this). Automated tests and agents never touch the real file; all paths come from `HOME`/`--home` overrides on a temp dir.
- Never read or change tracked files in other folders under `~/Projects/`; the installer writes nothing into any project (R8).
- No session content in logs or the store (C11, AD-18).
- The installer owns the whole `agent-hub` block as a unit with a backup (C4); no marker keys are added to settings.

## Boundaries

- Must not change: hooks or keys in `settings.json` outside the `agent-hub` block.
- Must not add: the MCP server and allow rule (E02 extends this installer).
- Must not run: the real install or uninstall from an agent session (user step, story 11).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/epic-session-roster.md, section Requirements (R4, R8), Constraints (C1, C4, C15), Boundaries
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Hook shim protocol (settings entry), Installer and uninstaller (AD-28), Config, Verification gates (installer row), Invariants and decisions (AD-28)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections AD-1, AD-5
- decisions — docs/decisions.md, entry "User answers to the architecture questions (UQ-1…UQ-8)" (UQ-3)

## Notes

- High risk: beyond the criteria, a reviewer diffs the temp `settings.json` before install and after uninstall for three fixture files (absent, empty object, foreign hooks) and confirms byte equality.
