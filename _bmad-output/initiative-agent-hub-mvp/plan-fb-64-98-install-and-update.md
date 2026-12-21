# FB-98 and FB-64: one plan for installing and updating the hub (2026-12-21, questions answered)

Status: **being built since 2026-12-21** (the user's word). Research with sources: `_bmad-output/research-fb64-fb98-install-update/research-fb64-fb98-install-update.md`.

## Goal

- A computer without Node, a checkout or a build gets a working hub with one command, on macOS, Windows, Linux and WSL (FB-98).
- The hub then updates itself on one click and goes back by itself when the new version does not start (FB-64, second part).
- A new Claude Code version does not break the hub quietly: a skill checks it and prepares the change (FB-64, first part).

For the user's own computers and a private repository now; the user makes the repository public after some more work, and that must need no rework.

## Decisions

1. **Bundle:** one folder per platform with the official Node, the compiled code and the production dependencies, about 60 MB to download. The Agent SDK's own `claude` (about 400 MB) is left out; the hub runs the installed one. First set: macOS arm64, Windows x64, Linux x64 (also WSL); Linux arm64 added 2026-12-21 (the rehearsal container runs it natively on the Mac; `publish` needs all four). `npm run release:rehearsal` (Docker, about 13 minutes, not in `npm test`) builds signed test bundles in a temporary clone and runs install, update, return, rollback, a killed run and uninstall against a real systemd. Not SEA, pkg, Bun, npm global or Velopack (reasons in the research).
2. **Layout:** `versions/<version>/` and a `current` pointer (symlink; a junction on Windows) outside the state folder. The service, hooks and MCP entry name `current`; a running session host keeps its real version folder, so an update does not touch running agents. A folder goes only when no host runs from it; the current and the previous version stay.
3. **Where bundles live:** GitHub Releases. The hub learns that it is out of date from one small signed file there, `manifest.json` of the latest release, read once a day over plain HTTPS: no token, no account, nothing about the user or the hub is sent. That is the only way in the product.
   While the repository is private this address does not answer without a sign-in, so for testing on the user's own computers there are two temporary ways: `--from <file>` with no network, or a read-only token for this one repository, given through an environment variable or a file only the user can read. The installer never asks for a token, the hub never shows, logs or copies one, and the code for it is removed when the repository becomes public.
4. **Integrity:** `manifest.json` with version, platform, size, SHA-256 and the fingerprint of what the hub changes in Claude Code's settings, signed with Ed25519 (`node:crypto`). The private key stays on the Mac, never in GitHub; a second, spare public key ships from the first version. A lower version installs only when named by the user.
5. **Installer:** `install.sh` and `install.ps1` find the platform, download, check, unpack, then call the existing `agent-hub install`, which stays the only code that changes settings. New in it: free ports (WSL also looks at Windows), the `libatomic1` check with the exact command, a clear word when `claude` or its sign-in is missing (the FB-95 check), opening the hub and pairing the browser. An existing checkout install is taken over in place, with its state, devices and database.
6. **Update:** a check once a day and on request; the download and its check run in the background; the install waits for one click and for a quiet moment (no held approval, no launch). A process outside the core tries the migrations on a copy of the database, stops the core, saves the database, switches `current`, starts, and watches for 60 s; otherwise it switches back, restores the database and says so. A changed fingerprint (hooks, MCP entry, service, permissions) shows the plan of changes and asks separately.
7. **Plugins:** ours ship in the bundle. Others stay folders the user names; the hub checks their API range, never updates them by itself.
8. **Claude Code's versions:** `minimum`, `testedUpTo` and `knownBad` replace the exact list; a newer version is a quiet note, not an error. The skill reads the changelog between the tested and the installed version, runs the probes that need no model turn, proposes the change, runs the e2e and raises `testedUpTo`.
9. **No certificates now:** script installs give no Gatekeeper or SmartScreen warning. `.pkg`, MSI, winget and Homebrew come with the public release, on the same bundle.

## Stories, in order

| # | Story | Done when | Size |
|---|---|---|---|
| D0 | Probes: a real session from an assembled folder; switching a junction on Windows with a host running from the old folder; `node.exe` and our `.cmd` under Smart App Control | Three answers written down; the layout confirmed or replaced by a small launcher | small; **15 min of the user at the PC** |
| D1 | Stable paths: install, service, hooks and MCP entry take explicit `current` paths; hosts keep the version folder; fixtures and the version list travel with the code | On the Mac an install from an assembled folder works, no recorded path names a version; checkouts work as before | medium |
| D2 | Bundle build and release: one script for all platforms, manifest, signature, `npm run release`, smoke job per OS in CI | Three bundles from one command; a changed byte is refused | medium |
| D3 | Installers `install.sh`, `install.ps1`, with takeover of a checkout install | A clean Ubuntu container, a clean macOS user folder: one command to a paired browser; the PC (Windows and WSL) taken over with its data | medium to large; **20 min of the user at the PC** |
| D4 | Update and return: `agent-hub update`, `rollback`, the row in the settings (desktop and phone), consent for changed settings | Update with a running agent; a broken version goes back by itself with the database | large |
| D5 | Version range and the skill that follows Claude Code | The current drift handled by the skill once, as the test | medium |

D1 to D3 are FB-98, D4 and D5 are FB-64. Each story leaves the hub usable; stopping after D3 is a fair place. Agent time, judged by comparable stories of FB-82 (X9, X10) and FB-95: about 1 to 2 hours each, D4 up to 3; 8 to 10 hours together, two nights. One Opus review per story; D1, D3 and D4 touch the user's settings and database, so their gates run on throwaway homes first.

FB-83 with FB-99 does not depend on this, but its stories R1 and R7 would reach the PC through the same update instead of a build there.

## Risks

- **The junction on Windows** is unproven: D0 decides it before anything is built on it.
- **Node's security releases** become the hub's own: a release is then needed for them.
- **Before the repository becomes public** (its own check, on the user's word): personal data, client names and secrets in the files and in the whole git history; the licences of what the bundle carries (the Agent SDK says "All rights reserved"); Anthropic's limits on third-party use of plan sign-ins; the project's own licence.
- **A lost signing key** means one manual install per computer; the spare key covers it.
- **A check that fails** (no network, GitHub down, an expired test token) must read as "cannot check", never as "up to date".
- **The first public release tests the way without a token for the first time.** D2 therefore tests it against a local server with the same addresses, and it is checked once more on the day the repository becomes public.

## Answered by the user, 2026-12-21

1. **No token on users' computers.** The repository becomes public before others get the hub, so the check and the download need no sign-in. A read-only token is allowed only while testing, on the user's own computers.
2. **Consent:** the hub downloads an update by itself and installs it after one click; a change of hooks or Claude Code settings is asked separately.
3. **The Mac's working hub** runs from a released bundle too; the checkout stays for development.
4. **A release after each accepted batch**, by one command on the Mac.

## Technical design (2026-12-21)

### Folder of one version

```
<install root>/                      macOS, Linux, WSL: ~/.local/share/agent-hub   Windows: %LOCALAPPDATA%\agent-hub
  current -> versions/<version>      symlink; junction on Windows; `AGENT_HUB_INSTALL_ROOT` moves the root (tests)
  versions/<version>/
    bundle.json                      {schema: 1, version, platform, commit, node}
    node/bin/node   (node\node.exe)  the official binary, unchanged; node/LICENSE
    node_modules/@agent-hub/<name>/  our packages as real folders, same inner layout as packages/<name>
    node_modules/<dependency>/
```

- **No links inside a version** (a zip on Windows cannot carry them, a user there may not make them). Our packages find each other as siblings already (`../../../session-host/...`), so only the code that joins `<root>/packages/<name>` changes: it asks one function for the packages folder.
- **Checkout or bundle:** a `bundle.json` beside `node_modules` means bundle. Then every recorded path (service, hook command, MCP entry, `agent-hub` link) is `<install root>/current/...`; in a checkout nothing changes.
- **Session hosts** get the real path of the version folder, explicitly.
- **Version:** the release's number (root `package.json`) is in `bundle.json`; the core reports it as its version.

### Release

- `scripts/release/` in plain Node, no new dependency. `npm run release:build` makes the three archives, `manifest.json` and `manifest.sig`; Node archives come from nodejs.org with their SHA-256 pinned in the repository. `tar.gz` for macOS and Linux, `zip` for Windows.
- `manifest.json`: `{schema, version, commit, createdAt, notes?, settings, files: [{platform, name, size, sha256}]}`; `settings` is the fingerprint of the hook block, MCP entry, service definition and required permissions. `manifest.sig`: Ed25519 over the exact bytes.
- Keys: `npm run release:keys` makes two pairs in `~/.agent-hub-release/` (0600), the public halves go into the source. Publishing uses `gh`; it needs the user's sign-in once on the Mac.

### No token code at all

The update source is an address or a folder (`updates.source` in the config, default: the latest GitHub release). While the repository is private, tests use a folder or a local server and the installer's `--from <folder>`. So no code for tokens is written, and none has to be removed later.

### D4: update and return

**Where things live.** The core holds the state and the schedule (bundle only; in a checkout updates are off and the page says so). The switch is done by a separate process, `agent-hub update-run`, started detached from the NEW version's folder like a session host, because the core it replaces must stop. State is a file, `<state dir>/update.json` (0600), not the database: the database may be put back.

**States:** `off` (checkout), `current` (with the time of the last good check), `cannot_check` (since when; never shown as up to date), `downloading`, `ready` (version, notes, `settingsChanged`), `waiting` (a held approval or a launch in progress), `installing`, `failed` (code), `rolled_back` (from, to, reason).

**Check:** 1 to 10 minutes after a start and then every 24 hours, and on request. `manifest.json` and `manifest.sig` from `updates.source` (default: the latest GitHub release over HTTPS; a folder or another address for tests). `openManifest` first, then: a version not higher than the running one is `current`; the platform's file is downloaded beside the versions with a size limit, checked, unpacked, renamed. Nothing about the user or the hub is sent. `updates.auto: false` turns the background part off.

**Settings changed:** `bundle.json` carries the fingerprint of its version, the manifest that of the new one. Different: the page shows the plan text (`install --dry-run` of the new version, which for a dry run may be a version that is not current yet) and asks separately; only then the run applies `install --yes`.

**The run** (`update-run`), one at a time (a lock file with pid and start time):
1. Free space, the new folder valid, its Node starts.
2. The new core opens a copy of the database, runs the migrations and closes it (`core --check-store <copy>`, no ports, no plugins).
3. The core stops through the service manager; the database is copied to `backup/hub-update-<old>-to-<new>.db`; `current` moves; `install --yes` when the settings changed and were accepted; the core starts through the service.
4. Healthy: `/api/meta` gives the new version within 30 s and the same `epoch` for 60 s, and the providers that are required are on (admin status).
5. Otherwise: stop, `current` back, the database copy back when the schema version differs, `install --yes` of the old version when its settings had been changed, start, `rolled_back`. A failure of the return itself leaves `failed` with what to run by hand.
6. A run that was killed is finished at the next core start or by `agent-hub update`: the state file says which step it reached.
7. After success: versions other than the current, the previous and those with running session hosts are removed; update backups: the last two stay.

**Commands and page:** `agent-hub update [--check] [--yes] [--from <folder>]`, `agent-hub rollback` (says what is lost when the schema differs and asks). API: `GET /api/v1/updates`, commands `updates.check`, `updates.install {version, acceptSettings}`, `updates.rollback`, event `updates.changed`. Settings card "Оновлення" on the desktop and the phone: version, last check, one button. After an update a tab that was open says that the page has to be reloaded and offers the button.

### D5: following Claude Code

`supported-versions.json` becomes `{"claude": {"minimum", "testedUpTo", "knownBad": []}, ...}`. Doctor: below the minimum or known bad fails, above `testedUpTo` is a note, not a warning. The skill `.claude/skills/hub-agent-drift/` for developers of the hub: reads the installed and the tested version, the changelog entries between them, runs the no-model probes (hook fields against fixtures, SDK start, settings block, account check, listing), reports what changed, proposes the change, records new fixtures, runs the plugin's e2e, raises `testedUpTo`.
