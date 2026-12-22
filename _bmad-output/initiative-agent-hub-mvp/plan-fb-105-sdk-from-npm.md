# FB-105: releases without the Agent SDK (2026-12-22, plan, not built)

Why: `@anthropic-ai/claude-agent-sdk` is "© Anthropic PBC. All rights reserved" and no page of Anthropic's allows putting it into someone's archive (backlog FB-105). A release must be built without it; the user's machine fetches the pinned version from npm and checks its hash. This is a reading of the terms, not legal advice.

## Design in short

1. The archive leaves out one package. `bundle.json`, inside the archive, names its exact version and SHA-512.
2. One function, `completeVersion(<version folder>)`, puts the package at its ordinary place, `versions/<v>/node_modules/@anthropic-ai/claude-agent-sdk`. The code that imports the SDK does not change.
3. The function runs in three places: `agent-hub setup` (first install), the download of an update, and **the first step of `update-run`, before the running core is stopped**.
4. An update is run by the **new** version's own code, also when 0.3.x starts it. So 0.3.x needs no change and, with a network, no hand-made step.

## What was probed (2026-12-22)

A real unsigned bundle of `8ab03772`, version 0.9.0, darwin-arm64, in a temporary home on ports 52121/52122, with a stand-in `claude`, using the bundle's own Node 26.15.1. Nothing was run on Windows or WSL.

| Question | Answer |
|---|---|
| The registry's file | `https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-0.3.333.tgz`, no redirect seen, 1,555,373 bytes, 5.3 MB unpacked; its SHA-512 equals the lockfile's `integrity` |
| Its form | gzip + tar, 30 plain files, all under `package/`, no links or long-name records. Apart from the `.d.ts` files, which the bundle drops, it is byte for byte what the bundle carries today |
| Does the hub run with the package from that file? | `session-host/dist/host.js` loads, `query` is there, `listSessions` answers. No session was started |
| Bundle **without** the SDK | works: `agent-hub --help`, `install --dry-run`, `core --check-store`, and **the core starts and answers `/api/meta`**. Fails: the session host (`ERR_MODULE_NOT_FOUND`); doctor `sdk.version` |
| What `sdk.mjs` needs | only Node's own modules; it statically loads none of its peers and no other file of its package |
| A proxy | `http.setGlobalProxyFromEnv({https_proxy})` of the bundled Node took `fetch` through a local CONNECT proxy |

The fourth row matters most: the updater's 60-second watch would call a version without the SDK healthy, although it can start no session. The check must therefore come before the switch; the automatic return would not catch it.

## What leaves the archive

| Piece | Decision |
|---|---|
| `@anthropic-ai/claude-agent-sdk` (4.3 MB in the bundle) | leaves |
| `@anthropic-ai/claude-agent-sdk-<platform>` (a `claude` of about 400 MB) | was never in it (`--omit=optional`); the build now refuses it by name. It is never fetched either: the hub starts the user's own `claude` |
| Its peers `@anthropic-ai/sdk` (Apache-2.0), `@modelcontextprotocol/sdk` (MIT), `zod` (MIT) | stay, with their licence texts. The hub itself uses the last two. The first (12 MB) seems unneeded at run time; dropping it is a separate small saving, not part of this |
| Our compiled code | stays. It is compiled, not bundled: files of `session-host` and `provider-claude` hold only the import and hand-written types of the few calls we use |
| `packages/core/fixtures` | stays: recorded answers and lists of field names from our own test sessions, no code of the SDK |
| Repository | no copy of the package; the lockfiles hold only addresses and hashes |

## Where the pin lives

`stageVersion` reads name, version and `integrity` from the commit's `package-lock.json` and writes them into `bundle.json`:

```json
"npm": [{ "name": "@anthropic-ai/claude-agent-sdk", "version": "0.3.333", "integrity": "sha512-..." }]
```

`manifest.json` signs the archive's SHA-256, so the updater trusts the pin as much as our code. `install.sh` and `install.ps1` compare the archive with the manifest but do not check the signature, as today. The manifest does not change, so 0.3.x still reads it. `bundle.json` stays `schema: 1`: 0.3.x reads only `schema`, `version` and `settings` from it.

`completeVersion` accepts exactly one package name, a semver version and a `sha512-` value; a `bundle.json` without `npm` (0.3.x and older) needs nothing.

## How the package is fetched and stored

New file `packages/platform/src/npm-package.ts`. For each pin:

1. The package is at its place with the pinned version in its `package.json`: done, no network.
2. Otherwise look for `claude-agent-sdk-<version>.tgz` in the `--from` folder, then in `<install root>/npm/`.
3. Otherwise download `<registry>/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-<version>.tgz`: headers in 60 s, 60 s without a byte, 5 minutes in all, at most 20 MB.
4. Check the SHA-512 before anything is unpacked. A local file with a wrong hash is never used: the next source is tried, and the file is reported by its path when none has the right one (changed in review: a cut copy in `npm/` blocked every update); a download with a wrong hash is deleted.
5. Unpack with `node:zlib` and a small tar reader: plain files under `package/` only, the name rules of `zip-extract.ts`, a limit on the unpacked size. No `npm`, no `tar`, no install scripts.
6. Write into a dot-named folder beside the target, then one rename. Windows gets a few retries (antivirus). If another process won the race, its valid folder is used.
7. Keep the checked file in `<install root>/npm/`.

**Shared between versions: the 1.5 MB file, not the unpacked folder.** Each version has its own 5 MB copy. The next release with the same SDK then needs no npm, two versions may pin different SDKs, and there are no links to break on Windows. A session host keeps its real version folder, as now, so hosts of the previous version keep their SDK; removing a version folder removes its copy.

**Cleaning:** `pruneVersions` also deletes files in `npm/` that no installed version pins. On Windows old versions are not pruned today, so those files stay too. `uninstall` removes `npm/` (on Windows the printed command names it).

**Source settings:**
- Another registry: `updates.npmRegistry` in `config.json`, or `AGENT_HUB_NPM_REGISTRY` for a first install, when no config exists yet. The hash makes the choice of registry harmless. `.npmrc` is not read; a registry that needs a password is not supported: use the hand-placed file.
- Proxy: `setup`, `update` and `update-run` follow `HTTPS_PROXY` and `NO_PROXY` of the terminal, always leaving out `localhost`, `127.0.0.1` and `::1`. The background core has no such variables and, as today, cannot check for updates behind a proxy; there one runs `agent-hub update` in a terminal.

## Who fetches it, and when

| Way | What happens |
|---|---|
| First install, `install.sh` / `install.ps1` | The scripts unpack as now and run `setup`. `setup` calls `completeVersion` **first**: its sign-in check already uses the SDK. It prints what it fetches, from where, and the link to Anthropic's terms. With `--from`, a script also copies `claude-agent-sdk-*.tgz` from the folder into `<install root>/npm/`; `setup` checks the hash |
| Background download, one click | `fetchVersion` unpacks the archive, then completes it. `ready` is shown only when both are done, so the click needs no network. After a failed npm step the unpacked archive stays, and the next check fetches only 1.5 MB |
| `agent-hub update`, also `--from <folder>` | the same function; the folder is searched first |
| `update-run` | `prepare` completes the target **and** the version to return to. This is what serves 0.3.x |
| Rollback | the previous folder already has its copy: no network. 0.3.x carries its own |
| `agent-hub setup` run again | repairs a version whose package is missing, also when that version is already running |

## Failures

All of these end before the core is stopped and before `current` moves.

| Failure | Code | Result |
|---|---|---|
| No network, registry down, 5xx, stall | `npm_network` | old version runs; try again later |
| 404 | `npm_not_found` | the same; the text names the version |
| Wrong hash | `npm_hash` | nothing unpacked; the text says the file is not the one this release expects |
| Disk full | `space` | temporary files removed |
| Unreadable file | `unpack` | the same |

The terminal text ends with the way out: the address to download, the folder to put the file in, and the command to repeat. The web client gets Ukrainian texts for the new codes. **`update-run` reports the old codes** (`network`, `not_found`, `hash`), because the page of 0.3.x that shows them knows only those.

## From 0.3.x to the first version without the SDK

| Step | Done by | SDK there? |
|---|---|---|
| Read the manifest, download and unpack the archive | 0.3.x | no, and 0.3.x does not look |
| Show the plan, if settings change (`install --dry-run`) | new version | not needed (probed) |
| Start `update-run` with the new version's Node | 0.3.x | no |
| `prepare`: fetch and check the SDK, then try the database copy | new version | **yes, from here** |
| Stop, switch, start, watch | new version | yes |

- **macOS, Windows, WSL with a network: no hand-made step**, for the one click, `agent-hub update` and `update --from <folder>`. This follows from the code on all three; it is proven only by the checks of story 3.
- **Without access to npm:** put the file from the registry address into the `npm` folder of the install root, then update as usual:
  - macOS, Linux, WSL: `~/.local/share/agent-hub/npm/claude-agent-sdk-0.3.333.tgz`
  - Windows: `%LOCALAPPDATA%\agent-hub\npm\claude-agent-sdk-0.3.333.tgz`

  0.3.x itself does not look beside the release. From the first new version on, the file may simply lie in the `--from` folder.
- If the fetch fails under 0.3.x, its page says that there is no connection to the update server and that the current version works. Check and install again; the archive is not downloaded twice.

## Doctor and licences

- `sdk.version` stays a failure when the package is missing and gains the remedy "run `agent-hub setup`". A new check compares the installed version with the pin in `bundle.json`. In a checkout nothing changes: `npm ci` installs the SDK.
- `THIRD-PARTY-LICENSES.txt` drops the SDK's entry and gets a short section "Not in this archive": the name, version, npm address, "All rights reserved" and the links to Anthropic's terms. The package brings its own `LICENSE.md`.
- README ("What the installer does"), `scripts/README.md`, `THIRD-PARTY-NOTICES.md` and `docs/environment.md` say that one file comes from npm; the `--from` help no longer says "no network".

## Stories

Each waits for the one before it. None of them releases anything until story 3 is green.

### 1. Fetch and place the package (medium)

- **Files:** new `packages/platform/src/npm-package.ts` with its test, `update-fetch.ts` (codes, `fetchVersion`), `packages/platform/package.json` (export).
- **Accepted when:** a version folder without the package becomes complete from a local HTTP registry, from a file in `npm/` and from a `--from` folder; a second call makes no request; every failure in the table leaves no new file outside `npm/`; a folder without a pin is left alone.
- **Tests:** a small tarball made in the test; wrong hash, 404, 500, a stalled and an oversized answer, a cut gzip, entries with `..`, an absolute name or a link, no space, two calls at once.

### 2. Every way in uses it (medium)

- **Files:** `packages/cli/src/commands/setup.ts`, `update.ts`, `uninstall.ts`, `main.ts` (proxy); `packages/cli/src/install/update-deps.ts` (`prepare`, prune); `packages/core/src/config.ts`, `domain/updates/wiring.ts`; `packages/provider-claude/src/setup/checks.ts`, `diagnose.ts`; `packages/web/src/i18n/uk.ts`; `scripts/install/install.sh`, `install.ps1`.
- **Accepted when:** `setup` on a folder without the SDK fetches it before the sign-in check; a failed fetch in `prepare` never calls `stopCore` and records an old code; `ready` appears only for a complete version; rollback makes no request; prune keeps the files still pinned; doctor names the remedy.
- **Tests:** `update-bundle.test.ts`, `install-bundle.test.ts`, `update-run.test.ts`, `service.test.ts`, `doctor.test.ts`, the tests of both installers.

Bundles still carry the SDK after this story, so it can be merged alone.

### 3. Build without it, and prove the step (medium)

- **Files:** `scripts/release/lib/stage.mjs`, `lib/licenses.mjs`, `build.mjs`, `publish.mjs`, `smoke.mjs`, `rehearsal.mjs`; `.github/workflows/release-smoke.yml`, `windows-update.yml`; the documents named above.
- **Build:** leaves the package out, writes the pin, and fails if any `claude-agent-sdk*` folder is in the stage, or if the lockfile and the two `package.json` files name different versions.
- **Publish:** lists each archive and refuses one with `claude-agent-sdk` in a path. This also stops an old folder from being published by mistake.
- **Smoke (macOS, Windows, Linux in CI):** unpack, complete the version with the bundle's own Node from the real registry, load the session host, start the core. This is the only CI step that needs npm.
- **Rehearsal (Docker, no network):** its local server also plays the registry. New steps: from a bundle built from the `v0.3.1` code, with throwaway keys, to a bundle without the SDK; the same with the registry off (0.3.1 keeps running, then succeeds); a hand-placed file; rollback without a network; an older session host alive through it all.
- **Before the first real release:** publish it as a prerelease (`-rc.1`, which `releases/latest` does not offer), run `windows-update.yml` from 0.3.1 to it, and update the user's WSL. Then the Mac and the PC, then the final version.
- **Accepted when:** all of this is green and no archive holds the package.

Fixed costs known from before: a build of four platforms about 45 s, the rehearsal about 13 minutes before the new steps.

## Already published releases that carry the SDK

Nobody deletes anything now. For the user's word, after every computer runs a version without the SDK and **before the repository is opened**:

- GitHub releases `v0.2.1`, `v0.2.2`, `v0.2.5`, `v0.2.6`, `v0.2.7`, `v0.2.8`, `v0.3.0`, `v0.3.1`: four archives each, 32 files. Remove the archives or the whole releases. Making them again gives little: a rollback uses the folder on disk, not GitHub.
- `windows-update.yml` installs an old release first, so its run from 0.3.1 comes before the removal; its default `from` changes afterwards.
- The artifacts of `release-smoke.yml` hold full archives for 3 days (one of 224 MB from 2026-12-22 14:49 UTC was there while this was written): check that none is left on the day of opening.
- `~/.agent-hub-release/releases/` (0.2.0 to 0.3.1) and the installed version folders are the user's own copies, not published. They may stay, but must not be handed out.

## Risks

- **npm becomes necessary for a first install** and for each release that raises the SDK's version. If Anthropic removes the pinned version from npm, new installs of that release fail until we publish another; installed hubs keep running.
- **The step on Windows and WSL is not yet run.** Story 3 is the gate for it.
- **A company network that replaces certificates** makes Node refuse the registry. GitHub downloads by the core have the same limit today; the hand-placed file is the way out.
- **The archive is one thing, the terms of use another.** This plan removes our copy of the SDK. It does not answer whether a plan sign-in may be used through a hub built on the SDK.

## Rejected

- **`npm install` on the user's machine:** needs npm, runs a resolver, and could fetch the 400 MB `claude`.
- **The installers download the package themselves:** the same work three times, in shell, PowerShell and Node, and the updater would still need its own.
- **One shared unpacked folder:** saves 5 MB per version and brings links or loader tricks, and a question of who may delete it.
- **Fetch on the first launch of a session:** the hub would look installed and fail when it is needed.
- **A first release that only teaches the updater:** unnecessary, because the new version's code runs the update.

## Questions for the user

1. **Ask Anthropic before opening?** Closed 2026-12-22: not a condition for opening. The user's view: the hub is our own software that uses the Claude Code each user installed. The README names the terms.
2. **The old releases:** remove them entirely, as listed above? Recommendation: yes, once the computers are updated.
