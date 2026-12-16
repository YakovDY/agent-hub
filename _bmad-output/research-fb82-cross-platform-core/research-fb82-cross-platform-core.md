---
title: "FB-82: a cross-platform hub core (macOS, Windows, Linux)"
type: technical
shape: select
date: 2026-12-16
status: final (decision-grade, with marked unverified items to test on the Windows PC)
inputs:
  - inventory-macos-dependencies.md (65 rows; 7 rows re-verified in code this run)
  - digests/claude-code-windows-linux.md
  - digests/node-cross-platform-mechanics.md
  - claims.md (run ledger)
---

# FB-82: a cross-platform hub core (macOS, Windows, Linux)

## Executive summary

**The port is feasible without a rewrite. Most of it is a thin platform layer plus Windows-specific code in six places.** These six are:
- the hook shim;
- process probing;
- process groups and signals;
- the IPC endpoints;
- file confinement;
- service install.

Claude Code itself is ready on Windows, per the official docs read this run:
- It ships a native `claude.exe` (`%USERPROFILE%\.local\bin\claude.exe`).
- It keeps the same `~/.claude` layout (settings, `projects/<encoded-cwd>/<id>.jsonl`, `~/.claude.json`), the same `claude agents --json` and `--bg`, and the same hooks.
- Hooks have an **exec form** (`command` + `args`, no shell). That lets the hub write one hook command that is identical on every OS: `node <shim.mjs> <Event> …`.
- The Agent SDK already in the repo (0.3.333) bundles `win32-x64`/`win32-arm64` and Linux binaries.

**Recommendation:**
- Add a new workspace package, `packages/platform`. It holds per-OS adapters behind small interfaces: paths, process table, process lifecycle, IPC endpoint, file guard, service manager. Claude-specific knowledge stays in `provider-claude` and is built on those primitives.
- Prefer Node built-ins and a few tiny in-house helpers over npm packages. The candidate packages are either frozen (`tree-kill` 2019), stale (`node-windows` beta 2022, `os-service`, `node-linux`), or depend on `wmic`, which Windows 11 24H2 removed (`pidusage`, `pidtree` fall back to spawning PowerShell).
- Build Windows and Linux in the same stories. Windows is the acceptance target (the user's PC). Linux is checked by CI on `ubuntu-latest`. Most of Linux comes free with the POSIX code.

**What stays macOS-only for now:**
- PhpStorm/Swttch integration (it sits behind `swttch.enabled`, and its Windows layout is unknown);
- `npm run memory` (`footprint`);
- poll-child CPU from `/usr/bin/time` (reported as unavailable elsewhere);
- the overnight runner.

**Estimate.** 12 stories, about 7,500 changed lines. At this repo's measured pace that is about 12–14 h of agent build and review, plus one fix round after the first real Windows run (2–4 h) and a 3-OS epic gate (about 1 h). In total about **15–19 h of agent wall time, i.e. 2–3 overnight runs**, plus about 1.5 h of the user's time on the Windows PC.
- Five stories (about 3,000 lines) do not touch FB-49 files and can start now.
- Three must wait for FB-49 P4b-2b or P4b-3.
- Two must wait for P10.

**Shortcut to know about:** if the user's Windows agents run inside WSL rather than natively, a Linux core inside WSL needs only the platform package, the systemd installer and the contract path work. Question U1 below covers this.

## 1. Claude Code on Windows and Linux (question 1)

Sources: code.claude.com docs, fetched 2026-12-16; the pages carry no dates and quote CLI 2.1.2xx–2.1.3xx. Full citations are in `digests/claude-code-windows-linux.md`.

| Topic | Finding | Confidence |
|---|---|---|
| Install | Native installers: `install.sh` (macOS/Linux/WSL), `install.ps1`, `install.cmd`. Also WinGet `Anthropic.ClaudeCode`, Homebrew, apt/dnf/apk, and npm (npm installs the same native binary; it does not run on Node). Binary: `~/.local/bin/claude` on macOS/Linux, `%USERPROFILE%\.local\bin\claude.exe` on Windows. | high |
| Shell tools on Windows | Git for Windows is optional. Without it, the PowerShell tool is the shell tool. With it, the Bash tool uses Git Bash (`CLAUDE_CODE_GIT_BASH_PATH` overrides). Hook matchers must match `Bash|PowerShell`, because PowerShell is a separate tool name. | high |
| Settings | `~/.claude/settings.json` (`%USERPROFILE%\.claude\`), `~/.claude.json` (user-scope MCP servers, trust). `CLAUDE_CONFIG_DIR` works the same on all OSes. Managed settings: `C:\Program Files\ClaudeCode\managed-settings.json` (the legacy ProgramData path is not read), `/etc/claude-code/` on Linux. No XDG location was found. | high (XDG absence: medium) |
| Transcripts | `~/.claude/projects/<cwd with every non-alphanumeric → "->/<session>.jsonl`. Names over 200 chars are truncated with a hash. A Windows example from a community forum, consistent with the official rule: `C:\Code\MyProject` → `C--Code-MyProject`. Our `projectFolderName` (`replace(/[^a-zA-Z0-9]/g,"-")`) already matches, and `locateTranscript` already falls back to a folder scan for hashed names. | high (rule), medium (Windows example) |
| Hooks: shell | Command hooks have `shell: "bash"` (Git Bash on Windows, `sh` elsewhere) or `"powershell"`. The default is bash, or powershell on Windows without Git Bash. With `args` set, no shell is used, and on Windows `command` must be a real `.exe` (`.cmd`/`.bat` shims fail). Stdin JSON and the 600 s default timeout are the same. Without Git Bash only exit codes 0 and 2 are verdicts. | high |
| Hooks: payload paths | Whether `cwd`/`transcript_path` come with backslashes on Windows is **not documented**. | unverified: record a fixture on the PC |
| `claude agents --json`, `--bg`, `claude mcp add --scope user` | All three are documented with no OS restriction. Agent view is a research preview. Changelog summaries mention Windows daemon fixes (2.1.141, 2.1.176, 2.1.203; seen only in search summaries). | high (exist), medium (Windows parity) |
| Agent SDK | It ships per-platform native binaries as optional dependencies, including `win32-x64`/`win32-arm64`. This was verified in the installed `@anthropic-ai/claude-agent-sdk` 0.3.333 `package.json`, whose minified code also has win32 path handling (drive-letter absolute paths, `\\wsl$` normalisation). Our host already passes `pathToClaudeCodeExecutable` and `spawnClaudeCodeProcess`. Newer SDKs refuse `.cmd` shims, according to a search summary of the troubleshooting page. | high (binaries), medium (`.cmd`) |
| WSL vs native | The docs present them as parallel options: WSL2 adds sandboxing, and native is faster on Windows drives. WSL has its own `~/.claude`, so a native core cannot see WSL sessions and the reverse; this comes from community sources. | medium/low |
| CI | `claude -p --bare` needs `ANTHROPIC_API_KEY`. `claude-code-action` uses an API key, an OAuth token or cloud OIDC. All examples use `ubuntu-latest`. No offline or mock mode exists. | high / medium (no mock: absence of evidence) |

**What this means for the hook shim (R41–R42).** Replace the `sh` + `curl` script on Windows with a Node script run in exec form:

```json
{ "type": "command", "command": "<process.execPath>", "args": ["<…>/agent-hub-hook.mjs", "PermissionRequest", "3", "<stateDir>"] }
```

- `node.exe` is a real executable, so exec form works. There is no quoting dialect (cmd, PowerShell or Git Bash) to get wrong. Paths with spaces are safe.
- In exec form there is no intermediate shell, so `process.ppid` in the shim is the `claude` PID. That replaces `$PPID` for the `x-agent-hub-pid` liveness header (`hook-ingress/ingress.ts`). This needs a check on the PC: confirm exec form spawns the hook directly from `claude.exe`.
- The shim uses global `fetch` with `AbortSignal.timeout`, reads `hook.url`/`hook.token`, and exits 0 on any failure. This is the same contract as today.
- Cost: Node's start-up per hook event is likely tens of milliseconds (unverified on Windows). On macOS and Linux, keep the `sh` script, which is cheaper and proven. The `settings-block` generator then writes exec form on Windows and the current string elsewhere.
- Uninstall recognition (`startsWithShim`) must match both forms.
- Options rejected:
  - a compiled binary: a new toolchain, for little gain over `node.exe`;
  - `node -e`: needs a shell and quoting;
  - `shell: "powershell"`: slow to start, with fiddly quoting.

## 2. Per-category replacements (question 2)

Legend: **B** = Node built-in, **own** = small in-house helper (under about 60 lines), **pkg** = npm package. Risk is the residual risk after the change.

| Category (inventory rows) | Today (macOS) | Windows | Linux | Package / API | Risk |
|---|---|---|---|---|---|
| Service / autostart (R01–R08) | LaunchAgent plist, `launchctl bootstrap/kickstart`, `KeepAlive`, `~/Library/LaunchAgents` | Per-user **Task Scheduler** task `ONLOGON`, created from XML with `RestartOnFailure` (interval at least PT1M) and `ExecutionTimeLimit` disabled. Runs at LIMITED rights as the user, so the core sees the user's profile, PATH and `~/.claude`. A Windows service is rejected: it needs admin, runs in session 0 under a service account's profile, and node-windows is a 2022 beta. | `systemd --user` unit in `~/.config/systemd/user`, `Restart=on-failure`, `WantedBy=default.target`. `loginctl enable-linger` is optional; without it the core stops at logout, the same as on Mac and Windows. | own (`schtasks /Create /XML`, `systemctl --user`), behind a `ServiceManager` interface (install/start/stop/restart/status/logs). Manifest `plistPath` becomes `service: {kind, path}`. | **High on Windows.** Unverified: whether a standard user can register an ONLOGON task without admin, how to keep `node.exe` from opening a console window (`conhost --headless` or a hidden wrapper), and what `PT0S` means. Needs a 30-minute spike on the PC. |
| Process table and CPU (R09–R11, R13) | `ps -A -o pid=,ppid=,time=,etime=` every 10 s; `/bin/ps comm=` for the lock owner | One **long-lived PowerShell child** that answers a request every 10 s with `Get-CimInstance Win32_Process` (ProcessId, ParentProcessId, User/KernelModeTime, CreationDate) as JSON. That is one start-up, not one per tick. Fallback if its CPU cost is too high: `@vscode/windows-process-tree` (Microsoft, native addon, 0.8.0 of 2026-07; whether it ships prebuilds for Node 26 is unverified). `wmic` is gone from Windows 11 24H2 and later. | Read `/proc/<pid>/stat` directly (fields 4 ppid, 14/15 utime/stime, 22 starttime, in clock ticks; `getconf CLK_TCK` once at start). No fork per tick. | own `ProcessTable.snapshot()` returning `{pid, ppid, cpuMs, startedAt}` per OS. `pidusage`/`pidtree`/`ps-list` are rejected: they spawn wmic or PowerShell per call, and on Windows `ps-list` has no CPU or start time and no ARM64 support. | Medium (Windows: CPU cost of the CIM query; measure it on CI). |
| Process identity (R09–R10, R13, R23) | Matching `process.title` in `ps` output | Node's `process.title` is not visible in Windows task lists. Identify by **pid + start time** recorded at spawn: in `core.lock`, and in the plugin's `host/<id>` row in `provider_state`, which P4b-3 introduces. | same | own, on top of `ProcessTable` | Low |
| Poll-child CPU (R14, AD-33) | `/usr/bin/time -p claude agents --json` | Report as **unavailable** (null, shown as "n/a" in metrics). | GNU `time` is often missing: unavailable, or sample `/proc` while the child runs (later) | none | Low (metric loss only) |
| Process groups and signals (R15–R17, R20–R22) | `spawn({detached})` plus `process.kill(-pid, SIGTERM/SIGKILL)`; SIGTERM/SIGHUP handlers | `process.kill` throws for groups, and SIGTERM/SIGKILL both terminate hard. Tree kill: `taskkill /PID <pid> /T /F` (what `tree-kill` runs). **Graceful stop goes over IPC**: the host already has a `stop` frame, and the core gets an admin `shutdown` request that `agent-hub stop`/restart and the Task Scheduler stop use. Spawn hosts with `detached: true, windowsHide: true`; `detached` gives a new console on Windows. A console close sends SIGHUP and the process is killed about 10 s later, so hosts must never own a console. | Unchanged (POSIX groups) | own `ProcessLifecycle.killTree/stop`; `tree-kill` is rejected (frozen 2019, and it shells to `pgrep`/`ps` on POSIX, which we do not need) | Medium |
| Executable resolution (R18–R19, R39, R44) | `includes("/")`, `X_OK`, PATH split | `X_OK` equals `F_OK` on Windows. Resolve with PATHEXT. Default `claudeBin` `%USERPROFILE%\.local\bin\claude.exe`, which is a real exe, so no shell is needed. Compare env keys case-insensitively (`Path`). | `~/.local/bin/claude` as today | own `resolveExecutable(name)` (or pkg `which`; its maintenance was not checked this run) | Low |
| IPC (R24–R27, AD-2, AD-29) | Unix sockets `~/.agent-hub/admin.sock` and `hosts/<id>.sock`, mode 0600 as the access check, host discovery by listing `*.sock` | `node:net` named pipes `\\.\pipe\agent-hub-<userhash>-admin` and `…-host-<id>`. Pipes vanish with their owner, so there are no stale files. **Mode bits do not exist.** libuv creates pipes with the default DACL (owner full; Everyone and anonymous **read**; remote clients accepted), and Node can only widen it (`readableAll`/`writableAll`). So the pipe is not the security boundary. Every connection must present a token from a user-only file, as the host link already does (`host-link/token.ts`); the admin socket gets an `admin.token`. Host discovery reads the endpoint from the plugin's `host/<id>` record (P4b-3) instead of listing socket files. | Unix sockets unchanged (107-byte path limit; the `/tmp` short paths in tests remain) | B `net`, plus an own `Endpoint` (`listen`/`connect`/`cleanup`) and a token handshake | **High** (security model change on Windows; touches AD-29 and AD-2) |
| File permissions (R30–R32) | `mkdir 0700`, `chmod 0600`, `umask 077`; uploads self-heal `mode & 0o077` | `chmod` changes only the write bit, so these calls are silent no-ops. Confidentiality relies on the profile's ACL. Default `%USERPROFILE%` ACL (user, SYSTEM, Administrators) is **unverified**. At install, run `icacls <stateDir> /inheritance:r /grant:r <user>:(OI)(CI)F` (plus SYSTEM), and have `doctor` re-check it. Skip the mode self-heal on win32: it would run on every upload. | unchanged | own `FileGuard.secureDir/secureFile`; `icacls` is built into Windows | Medium |
| Symlink confinement (R33–R34) | `O_NOFOLLOW` plus `realpath` containment; ELOOP → `path_outside_project` | `O_NOFOLLOW` is **undefined** on Windows: OR-ing it in silently drops the defence. Replace with `lstat` (refuse symlinks and junctions) → open → `fstat` identity (dev+ino) equal to `stat(realpath)`. That closes the swap race after open. Writes keep `O_CREAT\|O_EXCL`, which refuses an existing link name. Containment compares paths case-insensitively and normalises separators on win32. | unchanged (keep `O_NOFOLLOW`) | own `FileGuard.openConfined` | **High if skipped** (a silent security regression), medium once done |
| Atomic writes (R40) | temp + fsync + rename + directory fsync | `rename` is `MoveFileExW(REPLACE_EXISTING)`. Retry briefly on EPERM/EBUSY (antivirus or indexer locks; unverified, common practice). Skip directory fsync on win32 (unverified support). | unchanged | own | Low/medium |
| Paths (R04, R34–R38, R50, R56) | `env.HOME`, `~/` expansion with `/`, contract `startsWith("/")` | `os.homedir()` everywhere. The state dir stays `~/.agent-hub` on all OSes (mirrors `~/.claude`; `AGENT_HUB_HOME` overrides; `env-paths` is rejected because it splits Roaming and Local). Expand `~\` too. | XDG not adopted (same reason; Claude Code does not use XDG either) | B `os`, `path` | Low |
| Provider contract paths (R36, FB-49 AD-99…) | `z.string().startsWith("/")` at 10 sites in `contract/provider/v1.ts`, `v2.ts` | A shared `absolutePath` refinement that accepts POSIX `/…` or Windows drive-absolute `X:\…`/`X:/…` and **rejects** UNC/device paths (`\\server`, `\\?\`) and drive-relative `C:foo`. This must not depend on the host OS: in FB-83 the Mac core will receive Windows paths from the PC's core. Widening only: every value valid today stays valid, so v1/v2 do not need a new major version. Update `docs/providers.md` and the reference plugin. | same | zod refinement in `contract` | Medium (contract plus every consumer that compares paths; also two `split("/")` sites in `packages/web`, for FB-83) |
| Wake detection (R49) | Wall clock vs monotonic (monotonic pauses in sleep) | QPC (libuv's clock) **keeps counting** through sleep, so today's check would never fire. Use timer drift instead: a 1 s `setInterval` that sees `Date.now()` jump by much more than 1 s. That works on all three OSes (Linux `CLOCK_MONOTONIC` stops in suspend; the macOS libuv clock is `mach_continuous_time`). | same | B | Low |
| Doctor / remote (R46–R47) | `lsof -iTCP -sTCP:LISTEN`, `/Applications/Tailscale.app/...` | Prove loopback-only binding without `lsof`: ask the OS (`Get-NetTCPConnection -OwningProcess`) or, portably, try to connect to the port on every non-loopback interface address and expect refusal. Tailscale CLI: `tailscale.exe` on PATH (default install path unverified). `serve --bg --https=47843` forwards a local port with **no admin** (admin or root is needed only for serving files). | `ss -ltnp` or the same connect probe. Tailscale needs `tailscale set --operator=$USER` once, so `serve` works without sudo. | own connect probe (portable, preferred) | Low/medium |
| PhpStorm / Swttch (R23, R29, R51) | `~/.claude-code-gui/cli-registry/`, `/tmp/cc-socks` | Unknown layout; **stays macOS-only** behind `swttch.enabled` (false by default off macOS). The official JetBrains plugin found this run is a different product: it runs `claude` in the IDE terminal, and on Windows it listens on all interfaces by default. | same | none | Low (feature off) |
| Memory measurement (R53) | `footprint` `phys_footprint` | Stays macOS-only (`npm run memory` already skips off darwin). Equivalents if ever needed: Windows `PrivateUsage` (commit, not private working set), Linux `smaps_rollup` Private_Clean+Private_Dirty. | — | none | none |
| Dev tooling and bin (R43, R61–R64) | `#!/bin/sh` bin launcher, `~/.local/bin` symlink, `VAR=1 node` in npm scripts | `bin` → `bin/agent-hub.mjs` (`#!/usr/bin/env node`; npm creates `.cmd` shims). No symlink: symlinks need admin by default. Install prints the PATH step or uses `npm link`. Inline env in npm scripts → `cross-env` (pkg) or a tiny `scripts/env.mjs`. | Symlink kept | own or `cross-env` | Low |

## 3. Testing strategy without the user's machines (question 3)

- **CI matrix (GitHub Actions):** `macos-latest`, `windows-latest` and `ubuntu-latest`, Node 26 via `actions/setup-node` (26.15.0 is in the manifest), running build, typecheck, biome, `npm test`, then a **reduced e2e** group.
  - Public repos are free on standard runners. On private repos a Windows minute costs about 1.7× a Linux minute ($0.010 vs $0.006). A ~12-minute matrix on every push to `master` stays within the Free/Pro allowance for this pace of work.
  - `windows-latest` is Server 2025 and has Git Bash. That is useful for testing both hook shells, but it is not the user's Windows 11.
- **No real `claude` in CI.** It needs an API key secret and costs tokens per run, and there is no official mock mode. The hub already has seams to use instead:
  - a fake CLI through `spawnClaudeCodeProcess` (`session-host/test/fake-claude.mjs`, `core/test/support/fake-host.mjs`);
  - a fake `claude agents --json` binary;
  - recorded hook payloads posted to the ingress.

  The fakes become `.mjs` files launched as `node <file>`: shebangs do not execute on Windows (R57). Real `claude` stays in the local gate on the Mac (haiku, as today) and in the manual check on the PC.
- **Platform contract tests.** Each adapter gets one shared test suite that runs on all three runners:
  - spawn a tree, then snapshot and kill it;
  - pipe or socket round trip and token refusal;
  - `openConfined` against a symlink and a junction;
  - an atomic write replacing a file that is open;
  - a service install dry run (generated XML or unit, no registration).
- **Test portability work (R54–R59):** replace `pgrep`/`lsof`/`ps eww` in e2e with `ProcessTable` helpers; use `os.tmpdir()` on Windows (keep short `/tmp` paths on POSIX); use `taskkill`-based teardown; generate the e2e TLS cert with `selfsigned` instead of `openssl`.
- **Manual check list on the Windows PC (about 1.5 h, once, after the build):**
  1. Install Node 26 and clone; `npm ci && npm run build`; `node packages/cli/dist/main.js install` → the task exists, the core runs after log off and log on, and no console window appears.
  2. `doctor` → 0 failures; the state dir ACL is user-only (`icacls %USERPROFILE%\.agent-hub`).
  3. Start a terminal `claude` session in a project → it appears and its status changes. A permission prompt reaches the hub and is answered there (held `PermissionRequest`). Save one hook payload of each event as a fixture (path separators).
  4. Launch from the hub → a host starts with no console window. Message, interrupt and stop work. Reboot → the host relinks or shows as asleep.
  5. Upload a file and open an artifact. A symlink or junction planted in the project is refused.
  6. `tailscale serve --bg --https=47843 http://127.0.0.1:47800` → the phone pairs over the tailnet (this is the FB-83 precondition).
  7. Sleep and wake the PC → a wake is logged and statuses recover.

## 4. Recommendation (question 4)

**Where the platform layer lives.** A new workspace package `packages/platform` with no hub dependencies, used by `core`, `provider-claude`, `session-host`, `cli` and `e2e`. It cannot live in `core`, because `provider-claude` and `session-host` must not import the core (FB-49 AD-104/105 and the boundary test). Contents:

- `paths`: home, state dir, `~` expansion, `isAbsoluteAnyOs`, `samePath`/`isUnder` (case-insensitive on win32), `resolveExecutable`;
- `process`: `ProcessTable.snapshot`, `startTimeOf(pid)`, `isAlive`, `killTree`, `spawnDetached` (`windowsHide`);
- `ipc`: `Endpoint` (Unix socket or named pipe naming, listen, connect, cleanup) plus the token handshake helper;
- `fs`: `secureDir`, `secureFile`, `openConfined`, `writeAtomic`;
- `service`: `ServiceManager` with `launchd`, `taskScheduler` and `systemdUser` implementations;
- `power`: the timer-drift wake detector;
- `net`: the loopback-only listener probe.

Each module selects its implementation once from `process.platform`. Tests can inject a fake.

**What stays in `provider-claude`:** Claude paths (`~/.claude`, the transcript folder rule), the hook shim and the settings block generator, `claude agents` polling, and Swttch, all built on `platform` primitives.

**Packages:** mostly none. Optional: `cross-env` (dev), `selfsigned` (e2e), and `@vscode/windows-process-tree` only if the PowerShell process table measures too expensive. Every npm option that was checked is frozen, stale or depends on `wmic`.

**Order:** **Windows and Linux together**, story by story. The adapter seams are the same, Linux mostly reuses the POSIX code (only systemd, `/proc` and the Tailscale operator differ), and CI covers it. The Windows PC is the acceptance target. A Linux machine for acceptance is optional (U4).

**Architecture amendments to record in `docs/decisions.md` when building:**
- **AD-1:** per-user service on each OS instead of "LaunchAgent on the Mac".
- **AD-23:** the POSIX shim plus a Node shim on Windows.
- **AD-29 and AD-2:** named pipes with a token on Windows; host endpoint from plugin storage.
- **FB-49 contract:** `absolutePath` accepts Windows drive paths.

## 5. Story split and estimate (question 5)

All stories take route `build-auto` (Sonnet implements, one Opus review). Sizes are changed lines including tests.

| # | Story | Size | Risk | Depends on / waits for |
|---|---|---|---|---|
| X1 | `packages/platform` skeleton: `paths`, `resolveExecutable`, `power` (wake via timer drift, R49). `bin/agent-hub.mjs` launcher; `cross-env` in npm scripts; `os.homedir` everywhere (R04, R43, R50, R61–R64) | ~650 | Low | none, **can start now** |
| X2 | Hook shim in Node (`agent-hub-hook.mjs`, fetch, ppid) plus a per-OS settings block (exec form on Windows) and uninstall recognising both forms (R41–R42) | ~450 | Medium | X1, **can start now** (`hook-shim`, `cli/install/settings-block`; no FB-49 overlap) |
| X3 | `FileGuard`: `openConfined` (lstat → open → fstat identity) replacing the 4 `O_NOFOLLOW` sites; `secureDir`/`secureFile`; `writeAtomic` retry, no directory fsync on win32; uploads mode self-heal per OS (R30–R33, R40) | ~550 | Medium (security) | X1, **can start now** |
| X4 | CI matrix (3 OSes: build, typecheck, lint, unit). Unit-test portability: fakes as `.mjs` run through node, tmpdir per OS, `selfsigned` instead of `openssl` (R56–R59). Windows jobs non-blocking until X11 | ~700 | Low | X1, **can start now** |
| X5 | `ProcessTable` (macOS `ps`, Linux `/proc`, Windows persistent PowerShell CIM) driving `process-probe` CPU and tree; poll CPU becomes null off macOS (R11, R14); CI measures Windows probe cost | ~750 | Medium | X1. Touches `provider-claude/process-probe.ts` and `agents-poller/poller.ts`, which FB-49 P4b does not (verify at start) |
| X6 | Contract `absolutePath` (any-OS refinement, 10 sites), `isUnder`/`samePath` win32 compare, `~\` expansion, markers `isAbsolute` (R34–R36); `docs/providers.md`, reference plugin | ~550 | Medium | X1; **after FB-49 P4b-2b** (same contract v2 file and core domain readers) |
| X7 | `ProcessLifecycle`: `killTree` (taskkill / negative pid), admin `shutdown` request, `windowsHide` hosts, claude.exe resolution, case-insensitive env, pid+start-time identity for the core lock and hosts (R09–R10, R12–R13, R15–R22); Swttch gated to macOS (R23, R29, R51) | ~750 | Medium | X5; **after FB-49 P4b-3** (launcher and host watcher move to `provider_state` there) |
| X8 | `Endpoint`: named pipes plus a token handshake for admin and hosts, admin token file, host endpoint read from the plugin's `host/<id>` record instead of `*.sock` listing (R24–R27) | ~700 | High | X7; **after FB-49 P4b-3** |
| X9 | `ServiceManager`: launchd (existing code moved), Task Scheduler XML (per user, hidden, restart), systemd user unit; manifest `service{kind,path}`; install/uninstall/restart text (R01–R08, R48). Preceded by a 30-minute manual spike on the PC (ONLOGON as a standard user, hidden console) | ~800 | High | X1, X7 (shutdown request); **after FB-49 P10** (CLI setup through the plugin touches `cli/install`) |
| X10 | Doctor and remote per OS: loopback listener probe instead of `lsof`, Tailscale CLI lookup (PATH, PATHEXT, Windows default, Linux operator hint), `icacls` check, `claude mcp` via the resolved exe (R44, R46–R47) | ~550 | Medium | X9 |
| X11 | Reduced e2e on Windows and Linux CI with the fake claude: e2e helpers instead of `pgrep`/`lsof`/`ps eww`, `taskkill` teardown, pipe names in tests; Windows jobs become blocking (R54–R57) | ~800 | Medium | X5, X7, X8 |
| X12 | Windows bring-up: run the check list with the user, record Windows hook fixtures and add a per-OS entry to `supported-versions` if payloads differ, fix round, `docs/environment.md`, decisions (AD-1/2/23/29 amendments) | ~300 + fixes | Medium | X1–X11 |

**Total:** 12 stories, **~7,550 lines**.

**Time, grounded in this repo's measured pace.** FB-49 stories of 900–1,500 lines took about 40–60 min of agent build plus about 15 min of `e2e:changed` each on 2026-12-16.
- Per story: about 35–50 min of build and review, plus 10–15 min of gate. That makes **about 1 h per story, so about 12–14 h for X1–X12**.
- Add one fix round after the first real Windows run (2–4 h) and the 3-OS epic gate (full `npm run e2e` and vitest e2e on the Mac plus the CI matrix, about 1 h).
- In total about **15–19 h of agent wall time: 2–3 overnight runs**.
- User time: a 30-minute spike before X9 and about 1.5 h for the check list in X12.

**Batches:**
- **A (now, parallel with FB-49):** X1 → X2, X3, X4, X5. About 3,100 lines, about 5 h.
- **B (after P4b-2b):** X6.
- **C (after P4b-3):** X7 → X8 → X11.
- **D (after P10):** X9 → X10.
- Then X12.

FB-83 (the remote-core plugin) can start after X12.

## 6. Questions only the user can answer

1. **U1: Where do the Claude Code agents on the Windows PC run: native Windows (PowerShell or Git Bash) or inside WSL?** The core must run in the same environment as the agents, because hooks, transcripts and `~/.claude` are per environment.
   - Recommendation: native Windows. It is the target this plan estimates.
   - If the agents live in WSL, a Linux core inside WSL is cheaper: X1, X4, X6, X9 (systemd part) and X10, about 3,300 lines. The Windows stories can then wait.
2. **U2: Is a per-user autostart acceptable, starting at the user's logon and stopping at log-off, the same as the Mac LaunchAgent?** The alternative is a Windows service, which needs admin rights and either a stored password or a service account that cannot see the user's `~/.claude`.
   - Recommendation: per-user Task Scheduler task. No admin, and it behaves like the Mac.
3. **U3: May the repo run a GitHub Actions matrix (macOS, Windows, Linux) on every push to `master`?** It uses fake `claude` only: no session content and no API key. On a private repo it uses Actions minutes, with Windows at about 1.7× the Linux rate.
   - Recommendation: yes, on push to `master` only, with Windows and Linux jobs non-blocking until X11.
4. **U4: Linux acceptance — CI only, or is there a Linux machine you will use?**
   - Recommendation: CI only for now. Add a real Linux check when one exists.
5. **U5: Do you need PhpStorm session sharing (Swttch, "continue in hub") on the Windows PC?**
   - Recommendation: not in FB-82. Keep it macOS-only and research the Windows layout later if needed.

## 7. Unverified items to close on the Windows PC (cheap tests, do during the X9 spike or X12)

- Standard-user `schtasks /Create /SC ONLOGON` (XML) without admin; a hidden console for `node.exe`; `ExecutionTimeLimit` disabled.
- Hook exec form runs `node.exe` directly as a child of `claude.exe` (so the shim's `process.ppid` is claude); backslashes in hook payload `cwd`/`transcript_path`.
- Default ACL of `%USERPROFILE%`; whether another local account can open a Node named pipe read-only (expected yes per the default DACL, which is why the token handshake is required).
- Cost of the persistent PowerShell `Get-CimInstance Win32_Process` query every 10 s.
- Default Tailscale CLI path; `rename` EPERM under Defender; directory fsync.
- `claude agents --json` output on Windows (fields, path format).

## Sources

All accessed 2026-12-16. Pages are undated unless noted. Per-claim citations with confidence are in `digests/`.

**Claude Code (Anthropic):**
- code.claude.com/docs/en/setup
- code.claude.com/docs/en/settings
- code.claude.com/docs/en/managed-settings
- code.claude.com/docs/en/hooks
- code.claude.com/docs/en/sessions
- code.claude.com/docs/en/agent-view
- code.claude.com/docs/en/mcp
- code.claude.com/docs/en/tools-reference
- code.claude.com/docs/en/headless
- code.claude.com/docs/en/github-actions
- code.claude.com/docs/en/jetbrains
- code.claude.com/docs/en/agent-sdk/typescript
- code.claude.com/docs/en/agent-sdk/troubleshooting
- github.com/anthropics/claude-code/releases (search summaries only)
- Installed `@anthropic-ai/claude-agent-sdk` 0.3.333 `package.json` and `sdk.mjs` (local, primary)

**Community:**
- forum.cursor.com thread on the Windows transcript folder encoding (`C--…`)

**Node.js:**
- nodejs.org/api/process.html
- nodejs.org/api/child_process.html
- nodejs.org/api/net.html
- nodejs.org/api/fs.html
- nodejs.org/api/path.html
- nodejs.org/dist/index.json

**libuv sources (GitHub raw):**
- src/win/pipe.c
- src/win/fs.c
- src/win/util.c
- src/unix/darwin.c
- include/uv/win.h

**Microsoft Learn:**
- schtasks-create
- taskschd/schtasks
- task-scheduler-schema
- security-contexts-for-running-tasks
- service-changes-for-windows-vista (updated 2025-03-11)
- service-user-accounts
- run-and-runonce-registry-keys
- CreateNamedPipeA (updated 2025-07-01)
- named-pipe-security-and-access-rights
- deprecated-features (WMIC removal, 24H2)
- create-symbolic-links policy
- acquiring-high-resolution-time-stamps (QPC counts sleep)
- PROCESS_MEMORY_COUNTERS_EX
- devblogs.microsoft.com "AF_UNIX comes to Windows" (2017-12-19)

**Linux and freedesktop:**
- systemd.unit
- systemd.service
- loginctl
- XDG Base Directory spec 0.8
- man7 `proc_pid_stat(5)`
- man7 `proc_pid_smaps_rollup(5)`
- man7 `clock_gettime(3)`

**Tailscale:**
- tailscale.com/kb/1242/tailscale-serve
- tailscale.com/kb/1080/cli (incl. the Windows tab)

**Package READMEs and source:**
- npm registry and api.npmjs.org JSON for node-windows, ps-list, pidusage, pidtree, tree-kill, systeminformation, @vscode/windows-process-tree, os-service, node-linux, node-mac, auto-launch, env-paths, nssm
- GitHub READMEs and source: coreybutler/node-windows, winsw/winsw, sindresorhus/ps-list, soyuka/pidusage, simonepri/pidtree, pkrumins/node-tree-kill, sindresorhus/env-paths

**GitHub Actions:**
- docs.github.com Actions billing
- actions/runner-images README and Windows2025-Readme
- actions/node-versions manifest
- actions/setup-node README

**This repo (scope, not evidence):**
- `inventory-macos-dependencies.md`
- arch spine AD-1/2/23/29
- FB-49 P4b design §3, §5
- `docs/pause-status.md` (FB-49 order: P6 rest → P4b-2a → P4b-2b → P4b-3 → P8 → P10 → P11)
