# Installing and updating the hub: research for FB-64 and FB-98

Date: 2026-12-21. Scope: input for one joint plan; nothing is built.
Marks: **[M]** measured or read in our code on 2026-12-21; **[U]** not verified, needs a probe; no mark: the linked source says it.

## Answer

Ship **one folder per platform: the official Node binary, our compiled code and production dependencies**. Install each version in its own directory, start it through a stable `current` pointer, and let an updater from our own code switch versions, check health and switch back. A signed manifest and GitHub Releases carry it. Buy no signing certificate now.

## 1. Form of the bundle

### Measured sizes [M]

| Part | Size |
|---|---|
| Production dependencies of the five Node packages plus built code and web client | 99 MB on disk; about 60 MB without `.map` and `.d.ts`; **10.6 MB** as gzip |
| The Agent SDK's per-platform package (its own `claude`) | 380 MB here; 397 to 416 MB unpacked for the other three checked on the npm registry |
| Native `.node` files in the production set | none |
| Node binary, unpacked | about 147 MB macOS arm64 (26.13.0), 154 MB Linux, 101 MB Windows x64 |
| **Expected bundle** (estimate, from the parts) | about 55 to 65 MB as gzip, about 40 MB as xz; about 210 MB on disk on macOS and Linux |

The eight SDK platform packages are the only optional production packages in our lockfile, so `npm ci --omit=dev --omit=optional` leaves out exactly those. The hub passes `pathToClaudeCodeExecutable` in all three places that start an SDK query. A folder assembled without them printed the CLI help and loaded the API server, session host, MCP server and Claude plugin modules on this Mac. **No core or session was started from it**, so a real turn from such a folder is still a probe.

Official archives of [Node 26.15.1](https://nodejs.org/dist/v26.15.1/) (26 is LTS), including npm and headers we do not need [M]:

| Platform | xz | gzip or zip |
|---|---|---|
| macOS arm64 / x64 | 30.8 / 32.9 MB | 58.5 MB / not measured |
| Linux x64 / arm64 | 35.0 / 33.5 MB | 64.2 MB / not measured |
| Windows x64 / arm64 | 26.2 MB (7z) / not measured | 41.4 / 37.0 MB |

**Linux needs libatomic.** Node states that [since Node 25 official Linux binaries are linked with it](https://github.com/nodejs/node/blob/v26.x/BUILDING.md), and both 26.15.1 binaries list `libatomic.so.1` as required [M]. The request to [make this seamless](https://github.com/nodejs/node/issues/60790) is open. The installer must check for it and print the `apt` command, which needs sudo. Shipping the library beside Node and setting `LD_LIBRARY_PATH` would avoid sudo, but the variable would leak into every agent we start; a wrapper that clears it is possible [U].

### Options compared

| Option | Several entry points and shim | Offline, rollback | Verdict |
|---|---|---|---|
| **Folder with Node** | Yes, code runs as it does today | Yes, keep old folders | **Recommended** |
| [Node SEA](https://nodejs.org/api/single-executable-applications.html) | One embedded main script; we would dispatch by argument. macOS arm64 only | Yes | Stability 1.1, changing the binary voids Node's signature, no size gain |
| [`@yao-pkg/pkg`](https://yao-pkg.github.io/pkg/guide/sea-vs-standard) (maintained `pkg` fork) | Same limits; its enhanced mode uses SEA | Yes | One more layer over SEA |
| npm global package | Yes | Old version is replaced in place | Needs the right Node and npm on the machine, the problem FB-98 removes |
| Bun compile | One executable; Bun reports [`node:sqlite` as implemented with differences](https://github.com/oven-sh/bun/blob/main/docs/runtime/nodejs-compat.mdx) | Yes | Another runtime to re-test everywhere |
| [Deno compile](https://docs.deno.com/runtime/reference/cli/compile/) | Bundling drops imports it cannot trace; our plugins load dynamically | Yes | Same reason |
| [Velopack](https://docs.velopack.io/) | Aimed at desktop apps | Yes, downgrade option | Its Windows update [replaces the whole `current` folder and cannot move it while files are in use](https://docs.velopack.io/packaging/operating-systems/windows); our session hosts keep files in use. Linux is [an AppImage](https://docs.velopack.io/packaging/operating-systems/linux) |
| Homebrew tap, winget, Scoop, `.deb`, `.pkg` | Yes, as wrappers | Depends on the tool | Later, on top of the same bundle |

Claude Code's own installer is the closest model: [a script](https://claude.ai/install.sh) finds the platform, downloads a manifest and binary, compares SHA-256 and hands over to the binary's own `install` command.

## 2. Version layout and switching

| Tool | Layout |
|---|---|
| [Claude Code](https://code.claude.com/docs/en/setup#custom-launchers) | `~/.local/share/claude/versions/` and a symlink in `~/.local/bin`; keeps running versions and the two newest |
| [Scoop](https://github.com/ScoopInstaller/Scoop/wiki/The-'Current'-Version-Alias) | Version folders and a `current` junction, chosen because symlinks needed admin rights |
| [uv](https://github.com/astral-sh/uv/blob/main/docs/concepts/python-versions.md) | Minor-version link: symlink on Unix, junction on Windows |
| [Velopack](https://docs.velopack.io/packaging/operating-systems/windows) | Fixed `current` folder and a small launcher beside it |

Node can create junctions ([`fs.symlink`, type `junction`](https://nodejs.org/api/fs.html); the target must be absolute). On Windows the [symlink right belongs to administrators by default](https://learn.microsoft.com/en-us/windows/security/threat-protection/security-policy-settings/create-symbolic-links).

Proposed layout, separate from the state directory, which `uninstall` removes:

- macOS, Linux, WSL: `~/.local/share/agent-hub/versions/<version>/` and a `current` symlink.
- Windows: `%LOCALAPPDATA%\agent-hub\versions\<version>\` and a `current` junction.

A new symlink can be renamed over the old one in one step. Windows' replace flag [does not work on directories](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw), so a junction needs two renames, and a hook fired between them can miss its Node. That junctions can be switched while processes run from the old folder is expected but **[U]: the first probe on the Windows PC**.

### What our code needs first [M]

1. **`install` records resolved paths.** It takes `process.execPath` and `REPO_ROOT` from its own file. A test through a symlink on this Mac showed Node resolving both to the version folder. Without a change, the service, the Windows hook command and the MCP registration would name `versions/1.0.0`. They must receive explicit `current` paths.
2. **Session hosts must keep the opposite:** their real version folder, so late imports come from the code they started with. The launcher already uses `process.execPath`; on Windows its resolution through a junction is [U], so resolve it explicitly.
3. **Some inputs are source files:** `packages/provider-claude/src/supported-versions.json` and the doctor fixtures in `packages/core/fixtures`. The bundle must carry them.
4. **`agent-hub.cmd` is refused for non-ASCII paths.** A `%LOCALAPPDATA%` path written as a variable would keep the file ASCII.
5. Old folders may be deleted only when no live session host runs from them.
6. Hosts of version N must work with core N+1. Today's `HOST_PROTOCOL_VERSION` is 1 with additive changes; a future break needs a "restart these agents first" step.

## 3. Where bundles live while the repository is private

| Place | What a machine needs | Limits | Verdict |
|---|---|---|---|
| **GitHub Releases** | A fine-grained token with read access to repository contents ([asset endpoint](https://docs.github.com/en/rest/releases/assets), [permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens)) or a signed-in browser or `gh`. The token can also read the source | [2 GiB per file, 1,000 files, no total or bandwidth limit](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) | **Recommended**; the same URL scheme works after going public |
| Deploy key | An [SSH key for one repository](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys) | Git access; not listed as a way to fetch release files | No |
| Actions artefacts | A token | [90 days by default](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/remove-workflow-artifacts); storage shared with Packages, [500 MB on Free, 1 GB on Pro](https://docs.github.com/en/billing/concepts/product-billing/github-actions) | Only between build jobs |
| The Mac's hub over the tailnet | Tailnet on the PC, a one-time code, the Mac awake | A new download route in the core that must stay tailnet-only | Good later, with FB-83; no GitHub token on the PC |
| Synced folder | The sync client | Partial files, a third party | Only as a manual path: `install --from <file>` |

**Runner prices** for private repositories: [Linux $0.006, Windows $0.010, macOS $0.062 per minute](https://docs.github.com/en/billing/reference/actions-runner-pricing), taken from [$12 of included use on Free, $18 on Pro](https://docs.github.com/en/billing/concepts/product-billing/github-actions). A release with 5 Linux, 5 Windows and 4 macOS minutes would cost about $0.33 (assumed durations).

**One Linux runner, or the Mac, can assemble every platform.** The app part is JavaScript with no native modules; the platform part is an official archive to download, check against `SHASUMS256.txt` and trim. macOS and Windows runners are then needed only to smoke-test. Executable bits and the macOS signature must survive packing: use `tar.gz` for Unix and `zip` for Windows.

## 4. Integrity

| Mechanism | Finding |
|---|---|
| SHA-256 in a manifest | Required; catches damage, not a hostile publisher |
| **Ed25519 over the manifest** | [`node:crypto` supports it](https://nodejs.org/api/crypto.html), so no new dependency. The public key ships inside the installed version |
| minisign | Good tool, but [new keys now default to SLH-DSA](https://jedisct1.github.io/minisign/), older versions cannot verify those, and we would need its binary or our own parser |
| GitHub attestations | For private repositories the [action's README requires Enterprise Cloud](https://github.com/actions/attest); GitHub's [concept page](https://docs.github.com/en/actions/concepts/security/artifact-attestations) says private repositories use its own Sigstore instance but names no plan. Treat as unavailable until public |
| [Immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases) | Locks tag and files. Availability for a private repository on our plan [U]; enable if offered |

From the [TUF attack list](https://theupdateframework.github.io/specification/latest/), three protections fit one user:

- **Rollback:** refuse a version lower than the installed one unless the user asks for it by number.
- **Wrong file or mix-and-match:** the signed manifest names version, platform, size and hash of each file.
- **Freeze:** show the time of the last successful check and the release date. Expiring metadata would force regular re-signing and is not worth it now.

The signature helps against a stolen GitHub account only if the private key is **not** in GitHub. The first install cannot use it fully: it trusts the download channel and the hash, as Claude Code's script does. Updates verify the signature with the key already installed.

## 5. Warnings without our own signature

**macOS.** Apple's support engineer says [Gatekeeper usually acts only on quarantined files, and `curl` does not quarantine](https://developer.apple.com/forums/thread/666452). A browser download does get the mark. Node's binary is signed by the Node.js Foundation with the hardened runtime [M]; copied unchanged, it keeps that signature. Our JavaScript is data to it. So: script install, no expected warning; `.pkg` from a browser, warning until signed and notarised.

**Windows.**

- Browsers mark downloads; [`curl.exe`, `Invoke-RestMethod` and `Invoke-WebRequest` may not](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies).
- `irm … | iex` runs text, not a script file, so the execution policy does not stop it. The policy is documented as not a security boundary. This also avoids the blocked `npm.ps1`.
- An unsigned marked download shows ["Windows protected your PC"](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation). Signing alone does not remove it: reputation must build, and EV certificates no longer skip it.
- **Smart App Control** checks all executables, not only downloads, and has [no per-app exception](https://support.microsoft.com/en-us/topic/what-is-smart-app-control-285ea03d-fa88-4d56-882e-6698afdb7003). Our bundle's only executable should be `node.exe`. Its Authenticode signature, and how the control treats our `.cmd`, are [U].

**Prices today**

| Item | Price | Requirement |
|---|---|---|
| Apple Developer Program | [99 USD a year](https://developer.apple.com/support/enrollment/) | Paid membership; then sign and notarise |
| Azure Artifact Signing | [from $9.99 a month](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) | Paid Azure subscription and identity check. [Individuals only in the USA or Canada](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart); organisations in more countries, including the EU |
| Ordinary certificate | No reliable price for an individual found; one vendor [starts at about $536 a year](https://sectigo.com/signing-certificates/code-signing) on a five-year plan | Key on a token or cloud HSM; validity [cut to about 459 days](https://knowledge.digicert.com/alerts/code-signing-certificates-459-day-validity) in 2026 |

## 6. Update behaviour

**Checking.** Practice ranges from [hourly in Zed](https://github.com/zed-industries/zed/blob/main/crates/auto_update/src/auto_update.rs) to [daily in GitHub CLI](https://github.com/cli/cli/blob/trunk/internal/update/update.go) and [Homebrew](https://docs.brew.sh/Manpage). Tailscale makes auto-update [optional per device](https://tailscale.com/kb/1067/update). For us: once a day and on request; download and verify in the background; install on one click.

**Applying**, by a detached process that outlives the core:

1. Verify signature, hash, free space and platform; unpack beside the other versions.
2. Run the new version against a **copy** of the database, including migrations.
3. Wait for a quiet moment: no held approval, no launch in progress. Sessions may keep running.
4. Stop the core, back up the database, switch `current`, start.
5. Healthy means `/api/meta` reports the expected version and the same process stays up for 60 seconds with the store and required plugins ready.
6. Otherwise stop, switch back, restore the backup if the schema changed, start the old version and tell the user.

The database restore is necessary: our store refuses a database newer than its migrations (`StoreTooNewError`) [M]. The existing per-migration copies stay, but one backup per update is simpler to pair with a version. After the health window, going back would discard newer data, so it is manual and says so. Health-gated return is an established pattern; [balenaOS](https://docs.balena.io/reference/os/updates/rollbacks) watches for 15 minutes.

**Consent.** Each bundle declares a fingerprint of its hook block, MCP registration, service definition and requested permissions. Same fingerprint: a normal update. Different: show the existing `install --dry-run` plan and ask. Never silent: changes in `~/.claude`, remote access, permission defaults or a new plugin. A stable `current` path keeps ordinary Node updates from changing hooks.

**Plugins**

| Product | Treatment of third-party code |
|---|---|
| VS Code | [Asks to trust a new publisher, checks Marketplace signatures; extensions have the editor's own permissions](https://code.visualstudio.com/docs/configure/extensions/extension-runtime-security). [`engines.vscode`](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) gives compatibility; updates install [after 12 hours by default](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace) |
| Homebrew | [Third-party taps are untrusted until the user trusts them](https://docs.brew.sh/Tap-Trust) |
| Obsidian | [Off by default, no permission limits](https://github.com/obsidianmd/obsidian-help/blob/master/en/Extending%20Obsidian/Plugin%20security.md); [`versions.json`](https://docs.obsidian.md/Reference/Versions) picks the newest compatible release |

For us: first-party plugins ship inside the bundle with the core's version. Third-party plugins stay **folders** the user names, with the provider API range the contract already negotiates; the hub reports an incompatible one and leaves it off. npm packages can come with the public release: they need npm or our own fetcher, and may run install scripts. Never auto-update third-party plugins.

## 7. The agent's drift (FB-64, part 1)

- **Pace:** the [changelog](https://code.claude.com/docs/en/changelog) lists nine versions from 10 to 18 December (2.1.345 to 2.1.353). Our list names 12 exact versions from 2.1.333 [M], so a day without work makes it stale.
- **Sources:** [`CHANGELOG.md`](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md) in Markdown (the docs page adds dates); the [SDK's own changelog](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/CHANGELOG.md); npm `dist-tags`; the plain-text [`latest`](https://downloads.claude.ai/claude-code-releases/latest) and [`stable`](https://downloads.claude.ai/claude-code-releases/stable) pointers, used by the installer but not documented as an API. The SDK package names its matching CLI version in `claudeCodeVersion` [M].
- **Others:** a Rust wrapper for the same CLI uses [three states](https://docs.rs/crate/claude-wrapper/0.11.0/source/src/version.rs): tested, newer than tested, below the known minimum. JFrog publishes [minimum and latest tested versions](https://docs.jfrog.com/artifactory/docs/package-manager-compatibility-matrix). No good source found on nightly testing against new CLI releases.
- **A slower channel exists:** `autoUpdatesChannel: "stable"` is [about a week behind and skips releases with major regressions](https://code.claude.com/docs/en/setup#configure-release-channel). It is the user's setting; the hub may only suggest it.

Recommendation: replace the exact list with `minimum`, `testedUpTo` and `knownBad`. A newer version works with a quiet note, not a failure. The skill then: read versions, run probes that need no model turn (hook fields against fixtures, SDK start, settings block), read only the changelog entries between tested and installed, propose changes, run the plugin's e2e, raise `testedUpTo`. Its result ships as a normal hub release.

## Recommended design

1. **Bundle.** `agent-hub-<version>-<platform>`: Node, app, licences. First set: macOS arm64, Windows x64, Linux x64 (also WSL). Others are only one more download in the build.
2. **Build.** One script, same on the Mac and on Linux CI, from a clean tag. It omits optional packages, checks Node's hashes, removes `.map` and `.d.ts`, and writes `manifest.json` with an Ed25519 signature. The private key stays on the Mac.
3. **Publish.** GitHub Releases, created only by an explicit release command. A smoke job on each OS installs into a temporary home first.
4. **Install.** `install.sh` and `install.ps1`: detect platform, download or take `--from <file>`, check the hash, unpack, then run the existing `install`, which stays the only code that changes settings. New in it: free ports (also probing Windows from WSL), libatomic, a clear message when `claude` or its sign-in is missing, opening the pairing page. Existing checkouts are taken over in place: same state directory, token and database.
5. **Update.** `agent-hub update [--check] [--to <version>]`, `agent-hub rollback`, and a line in settings. Sequence and consent as in section 6. Keep the current and previous versions, plus any that a host still runs.
6. **Drift.** The range format and the update skill, delivered through the same channel.
7. **Later, for the public release:** packages, certificates, attestations, plugin registry. Nothing above needs redoing.

**Order:** (a) probes: junction switch with running hosts on Windows, a full session from an assembled folder, `node.exe` under Smart App Control; (b) stable paths and bundle build; (c) installers; (d) update and rollback; (e) drift format and skill. FB-98 is a to c, FB-64 is d and e.

### Rejected

- **SEA, `pkg`, Bun, Deno:** one executable does not help a service with several processes, and costs signature or compatibility.
- **npm global:** depends on the machine's Node and npm.
- **Velopack:** conflicts with hosts that outlive an update.
- **Homebrew, winget, Scoop first:** three channels for one user; still need the bundle.
- **`git pull` and build on each machine:** today's trouble.
- **Fully silent updates:** the hub controls agents that work on client code.
- **Buying certificates now:** script installs avoid the warnings.

### Open risks

- **Public release and Anthropic's terms.** The SDK's licence file says "All rights reserved" [M], so putting it in a public bundle needs a check; fetching it from npm during install may be the way out. [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) also restrict third-party products that use plan sign-ins. This must be settled before publishing, not before the private build.
- **We become the distributor of Node.** Its security releases then need a hub release.
- **Windows switching** is unproven; if junctions fail, use a small stable launcher that reads the active version from a file.
- **Losing the signing key** means installing by hand once on each machine. Ship a second, offline public key from the start.
- **A token on the PC** can read the source and expires; an expired one must show as "cannot check", not "up to date".
- **WSL and Windows update separately,** as two installations.

## Questions for the user

1. **Download access:** may each computer keep a read-only GitHub token for this one repository? Recommended: yes. The alternative is downloading from the Mac's hub over Tailscale, which needs Tailscale on the PC and the Mac awake.
2. **Consent:** should the hub download updates itself and install after one click? Recommended: yes, with a separate question when hooks or Claude Code settings change.
3. **The Mac:** should its working hub also run from a released bundle, with the checkout kept for development? Recommended: yes, so updates are tested where they are used; merges then no longer change the working hub until a release.
4. **Releases:** made only on your word, or after every accepted batch in `master`? Recommended: after each accepted batch, by one command on the Mac, where the signing key stays.
