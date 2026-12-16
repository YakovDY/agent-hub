# FB-82 inventory: macOS and Unix dependencies of the hub (2026-12-16)

Read-only inventory of `packages/core`, `provider-claude`, `session-host`, `hook-shim`, `mcp-share`, `cli`, `contract`, `examples/provider-reference`, `e2e/`, `scripts/` and the root `package.json`. Method: repo-wide greps for the terms in the FB-82 task (launchd, ps, signals, sockets, modes, paths, shells, tools) plus reading each hit. Nothing was run or installed. Line numbers are from commit `eda5b02`; a row that lists several files is one dependency seen in several places, so counts are of dependencies, not of lines (raw grep hits: about 800 non-test lines and about 800 test lines across the packages, mostly noise such as `socket.write`).

Path-type legend: **hot** = runs continuously or per event while the core is up; **start** = once at core start or stop; **install** = `agent-hub install/doctor/uninstall/remote`; **test** = tests, e2e, dev scripts only.

## 1. Inventory

| ID | Where (file:line or function) | What it does | OS assumption | Category | Path type | First guess for the portable replacement |
|---|---|---|---|---|---|---|
| R01 | packages/cli/src/install/launchd.ts (launchctl, bootstrap, bootout; serviceTarget/domainTarget) | Starts/stops the core as a LaunchAgent via `launchctl bootout/bootstrap gui/<uid>/local.agent-hub.core` | launchd, uid from process.getuid() | service/autostart | install | needs per-OS adapter (Windows: Task Scheduler `schtasks` or a service wrapper such as `node-windows`/`nssm`; Linux: systemd user unit) |
| R02 | packages/cli/src/install/plist.ts (buildPlist, launchdPath) | Writes the LaunchAgent plist: ProgramArguments, RunAtLoad, KeepAlive, AbandonProcessGroup, ThrottleInterval 10, log paths, PATH=`<claude dir>:/usr/bin:/bin:/usr/sbin:/sbin` | launchd plist XML; Unix PATH | service/autostart | install | per-OS adapter (systemd unit text, Task Scheduler XML); PATH list becomes per-OS |
| R03 | packages/cli/src/install/context.ts:45-49,87-89,133,152 (launchctl `/bin/launchctl`, lsof `/usr/sbin/lsof`, tailscaleAppPath `/Applications/Tailscale.app/...`, `~/Library/LaunchAgents`) | Hard-coded macOS absolute tool paths and LaunchAgents dir in the install context | macOS filesystem layout | service/autostart | install | per-OS adapter (platform table of tool paths) |
| R04 | packages/cli/src/install/context.ts:65,126-127 (uid, `env.HOME`) | `process.getuid()` for the launchd domain; user home from `env.HOME` | POSIX uid; HOME env (Windows has USERPROFILE, `getuid` is undefined) | filesystem paths | install | Node built-in `os.homedir()` (already the fallback) |
| R05 | packages/cli/src/commands/install.ts:160-166,419-454; uninstall.ts:165-166,300-305; remote.ts:75,107 | Install/uninstall/remote print and run `launchctl bootout/bootstrap/kickstart -k gui/<uid>/...`, delete plist, read launchd.err.log | launchd | service/autostart | install | per-OS adapter (one `ServiceManager` interface: install, start, stop, restart, status) |
| R06 | packages/cli/src/install/manifest.ts:54,68; install.ts:322 | Install manifest records `plistPath` | launchd artefact in the manifest schema | service/autostart | install | generic `servicePath` field + `serviceKind` |
| R07 | packages/cli/src/doctor/sources.ts:14,317-329; checks.ts:678,748-751 | Doctor reads the plist's node path and runs `launchctl print` | launchd | service/autostart | install | per-OS adapter (`systemctl --user status`, `schtasks /Query`) |
| R08 | packages/core/src/store/retention.ts:30,199-205 | Retention truncates `launchd.out.log`/`launchd.err.log` | launchd log file names | service/autostart | hot (daily/startup retention) | generic service-log names; Node `fs.truncate` |
| R09 | packages/core/src/lock.ts:35 (systemProbes.commandName) | `execFileSync("/bin/ps", ["-o","comm=","-p",pid])` to confirm the lock owner is `agent-hub-core` (guards PID reuse) | absolute `/bin/ps`; `process.title` visible as `comm` | process probing & CPU | start | npm `ps-list` or `pidusage` (name, cmd); or drop the name check and use lock epoch + process start time |
| R10 | packages/core/src/main.ts:175; lock.ts:5 (`process.title = "agent-hub-core"`) | Core names itself through `process.title` so `ps comm=` identifies it | `process.title` appears in ps (not in Windows tasklist image name) | process probing & CPU | start | Node built-in (title) but verification needs an adapter; use pid+start-time in lock instead |
| R11 | packages/provider-claude/src/process-probe.ts:101-130 (runPs), 20-90 (parsePs, parsePsTime, treeCpu) | Every 10 s `ps -A -o pid=,ppid=,time=,etime=`; parses `[[dd-]hh:]mm:ss` CPU time and etime, sums CPU over the process tree by ppid | BSD/procps `ps` and its `time=`/`etime=` formats | process probing & CPU | hot (10 s) | npm `pidtree` + `pidusage` (CPU, uses `wmic`/PowerShell on Windows, /proc on Linux), or `ps-list`; or per-OS adapter (`Get-CimInstance Win32_Process` returns UserModeTime+KernelModeTime) |
| R12 | packages/provider-claude/src/process-probe.ts:131-142; core/src/lock.ts:23-31; session-host/src/swttch-holder.ts:68-75; cli/src/install/hosts.ts:197; session-host/test/support.ts:255 | `process.kill(pid, 0)` liveness with EPERM = alive | POSIX signal 0 (Node emulates it on Windows; EPERM semantics differ) | process probing & CPU | hot (10 s) + start | Node built-in (works on Windows; verify EPERM/ESRCH mapping) |
| R13 | packages/provider-claude/src/host-link/watch.ts:113-125 (psHostProcesses, parseHostProcesses) | `ps -A -o pid=,command=` and regex `agent-hub-host <8 chars>` to find live hosts by `process.title` | `ps` command column shows `process.title` | process probing & CPU | hot (rescan every 10 s, HOST_RESCAN_MS) | per-OS adapter or `ps-list`; better: stop identifying hosts by title and use pid from the hosts registry row + liveness |
| R14 | packages/provider-claude/src/agents-poller/poller.ts:47,108-114 (TIME_BIN `/usr/bin/time -p claude agents --json`, parseTimeOutput) | Polls `claude agents --json` wrapped in BSD `/usr/bin/time -p` to read child CPU (user+sys) from stderr | BSD time binary at an absolute path; its `-p` output; macOS only (GNU time differs: `-p` ok but path `/usr/bin/time` may be missing) | process probing & CPU | hot (poll interval) | per-OS adapter (Node: `child.resourceUsage` is not available for children; use `pidusage` sampling before exit, or `/proc/<pid>/stat` on Linux, `Get-Process` on Windows); or measure CPU via `process.cpuUsage()` deltas of a wrapper helper |
| R15 | packages/provider-claude/src/agents-poller/poller.ts:65-75,157 (killGroup) | `process.kill(-pid, "SIGKILL")` kills the detached child's process group on timeout/shutdown | POSIX process groups, negative pid | signals | hot | npm `tree-kill` or `taskkill /T /F` on Windows (adapter) |
| R16 | packages/provider-claude/src/agents-poller/poller.ts:108-111 | `spawn(..., {detached: true})` to create a process group | detached = new process group (POSIX) vs new console (Windows) | signals | hot | Node built-in with per-OS meaning; combine with R15 |
| R17 | packages/provider-claude/src/control/launcher.ts:663-668,685 (spawn host), :843-860 (kill group SIGTERM then SIGKILL) | Spawns the session host `detached`, `child.unref()`; stops it with `process.kill(-pid, SIGTERM/SIGKILL)` | process groups, SIGTERM semantics | signals | hot (per launch) | `tree-kill` / `taskkill`; graceful stop through the host socket frame instead of SIGTERM |
| R18 | packages/provider-claude/src/control/launcher.ts:88-98 (cleanHostEnv) | Copies env minus CLAUDE_*/AGENT_HUB_*, sets `PWD` | Env var names are case-sensitive on POSIX, case-insensitive on Windows (`Path`); `PWD` is a shell convention | shell/tools | hot (per launch) | Node built-in; keep, but compare keys case-insensitively on Windows |
| R19 | packages/provider-claude/src/control/launcher.ts:100-120 (executable, claudeBinUsable) | `accessSync(X_OK)` + `includes("/")` + PATH split by `delimiter` | `/` as the only separator, no PATHEXT (`claude.exe`/`claude.cmd`), X_OK is always true on Windows | shell/tools | hot (per launch) | npm `which` (handles PATHEXT) or `cross-spawn`'s resolver |
| R20 | packages/session-host/src/host.ts:695-702,712-721 (spawnCli) | `child.kill("SIGTERM"/"SIGKILL")` on the CLI, `spawn(options.command, args)` from the SDK, no shell | SIGTERM on Windows terminates hard; `.cmd` shims need a shell | signals | hot | Node built-in; `cross-spawn` for claude.cmd; depends on how the SDK locates claude on Windows |
| R21 | packages/session-host/src/main.ts:62-64 | Handles SIGTERM, SIGINT, ignores SIGHUP (host is detached from the terminal) | SIGHUP/SIGTERM delivery (Windows: only SIGINT/SIGBREAK) | signals | hot | Node built-in plus a `stop` socket frame (already exists) as the portable stop path |
| R22 | packages/core/src/main.ts:947-948 | Core shutdown on SIGTERM/SIGINT (launchd sends SIGTERM) | SIGTERM delivered by the service manager | signals | start/stop | Node built-in for SIGINT; Windows needs an admin-socket `shutdown` call or service wrapper hook |
| R23 | packages/session-host/src/swttch-holder.ts:56-66,110-116 (psArgs) | `ps -o args= -p <pid>` to check an owner's `process.title` equals `agent-hub-host <id>` before writing a Swttch registry entry | `ps` args column shows the title | PhpStorm/Swttch | hot (per holder entry) | per-OS adapter or `ps-list`; Swttch is a JetBrains plugin: first check whether it exists/behaves the same on Windows |
| R24 | packages/core/src/main.ts:150-164; cli/src/admin-client.ts:14,56 (admin.sock); core/src/settings.ts:85 | Core admin API on a Unix socket `~/.agent-hub/admin.sock` (`listen({path})`, `lstat().isSocket()` stale check, `chmod 0600`) | Unix domain socket in a file path, mode bits as access control | IPC/sockets | hot | Node built-in: `net.listen` with `\\.\pipe\agent-hub-admin` on Windows (Unix sockets exist on Win10+ but paths/permissions differ); access control by ACL or a token file instead of chmod |
| R25 | packages/session-host/src/server.ts:84-112,151 ; contract/src/host/v1.ts:107 (`<sessionId>.sock`) | Each session host listens on `hosts/<sessionId>.sock` (0600), core connects (host-link); stale-socket removal via `isSocket()` | Unix sockets by file name; the registry is a directory scan for `*.sock` | IPC/sockets | hot | named pipes on Windows via a path abstraction (`hostEndpoint(sessionId)`); directory scan becomes a registry row/file |
| R26 | packages/provider-claude/src/host-link/watch.ts:45,178,253,278,350,486,545 ; cli/src/install/hosts.ts:62-63 ; provider-claude/src/control/launcher.ts:863 | Discover hosts by scanning `*.sock` files in `hosts/` with `fs.watch`; remove socket files; connect by path | file-name = socket assumption; `fs.watch` on a directory | IPC/sockets | hot | same abstraction as R25; use a `hosts/<id>.json` registry file instead of socket presence |
| R27 | packages/provider-claude/src/host-link/watch.ts:178 | `fs.watch(hostsDir)` without recursive flag | Directory watch semantics (rename events) differ per OS; reliable on macOS/Linux inotify, ok on Windows for flat dirs | IPC/sockets | hot | Node built-in; keep the 10 s rescan as the safety net (already there); chokidar if needed |
| R28 | packages/provider-claude/src/conversation-watch.ts:29-43 | `fs.watch(file, {persistent:false})` on transcript files, closes on `rename` | file watch semantics (inotify/FSEvents/ReadDirectoryChangesW); editors that rename-replace | filesystem paths | hot | Node built-in; chokidar optional |
| R29 | packages/provider-claude/src/swttch/registry.ts:85-95,668 | `fs.watch(registryDir)` on the Swttch registry dir | same as R27; dir may not exist | PhpStorm/Swttch | hot | Node built-in |
| R30 | packages/core/src/main.ts:136-141,170,176; session-host/src/main.ts:68-69; session-host/src/server.ts:112; session-host/src/log.ts:33; core/src/log.ts:48 | `mkdir {mode:0o700}`, `chmodSync(0o700/0o600)`, `process.umask(0o077)`, files written `{mode:0o600}` | POSIX mode bits as the secrecy boundary for state dir, sockets, tokens, logs | file permissions | hot + start | Node built-in calls do not fail on Windows but are no-ops (security regression); per-OS adapter: `icacls` grant to current user only, or rely on `%USERPROFILE%` default ACLs and document it |
| R31 | packages/core/src/store/db.ts:46-48; core/src/api/push/vapid.ts:55-61; provider-claude/src/host-link/token.ts:26-32; provider-claude/src/hook-ingress/token.ts:29-35; provider-claude/src/hook-ingress/record.ts:19-24; session-host/src/swttch-holder.ts:153; core/src/lock.ts:104 | chmod 0600 on SQLite DB, VAPID keys, host token, hook token, hook record, Swttch entry, core.lock | same as R30 | file permissions | start/hot | same adapter as R30: one `securePrivateFile()` helper |
| R32 | packages/core/src/domain/uploads.ts:193-196,379,434-449 ; :128 (statfsSync) | Upload store: dirs 0700, files 0600, "if (mode & 0o077) chmod 0700" self-heal check, free-space check | mode bits are meaningful (on Windows stat.mode is 0o666/0o777, so the self-heal branch runs every time); `statfsSync` is fine | file permissions | hot (per upload) | helper from R30; skip mode check on win32 |
| R33 | packages/core/src/domain/uploads.ts:378,549; domain/artifacts.ts:180-185; session-host/src/images.ts:62; session-host/src/images.ts:56-68 | `O_NOFOLLOW` (and `O_NONBLOCK`) opens as the symlink-escape defence; `ELOOP` -> `path_outside_project` | `constants.O_NOFOLLOW`/`O_NONBLOCK` are `undefined` on Windows (the OR silently drops them: the defence disappears) | file permissions | hot (per artifact/upload/image read) | per-OS adapter: `lstat` + `realpath` comparison before and after open; treat junctions/reparse points as links |
| R34 | packages/core/src/domain/artifacts.ts:141-196; domain/membership.ts:65-75; domain/projects.ts:29,54-69; core/src/providers/runtime/resolve.ts:45 | `realpath`/`realpathSync.native` containment checks (`isUnder`), `rootPath === "/"` check, `~` expansion by `startsWith("~/")` | Case-sensitive compare, `/` root, POSIX separators; Windows drive roots `C:\`, case-insensitive FS, UNC and 8.3 names | filesystem paths | hot | Node built-in `path.relative`/`isAbsolute` + case-fold on win32; `slash`-style normaliser |
| R35 | packages/core/src/domain/projects.ts:115-122; core/src/providers/runtime/markers.ts:95,98 | Relative-path validators: reject `/`, `~`, `X:`; `replaceAll("\\","/")` | already tolerant; markers check `startsWith("/")` only | filesystem paths | hot | Node built-in (`path.isAbsolute`) - small edit |
| R36 | packages/contract/src/provider/v1.ts:19; v2.ts:161,174,183,243,300,309,314,318,410 | Zod schemas require absolute paths via `.startsWith("/")` (cwd, projectRoot, root, path) | POSIX absolute paths only; `C:\Users\x` is rejected at the provider API boundary | filesystem paths | hot (every provider message) | needs a shared `absolutePath` zod refinement (`path.isAbsolute` for posix and win32); contract change (versioned) |
| R37 | packages/provider-claude/src/transcript/stitch.ts:36-45 (projectFolderName) | Maps a cwd to Claude's project folder with `replace(/[^a-zA-Z0-9]/g,"-")` | must match Claude Code's own naming on each OS (Windows drive/backslashes give `C--Users-...`) | Claude Code integration paths | hot (per conversation read) | Node built-in; verify rule against Claude on Windows |
| R38 | packages/provider-claude/src/conversation-watch.ts:45-49; transcript/conversation.ts:514 | Transcript root `$CLAUDE_CONFIG_DIR/projects` else `~/.claude/projects` | Claude's config dir location on Windows/Linux (XDG?) unverified | Claude Code integration paths | hot | Node built-in `os.homedir()`; verify per OS |
| R39 | packages/core/src/config.ts:176 ; e2e/src/support/paths.ts:18 ; cli/src/install/context.ts:240-245 | Default `claudeBin`: `~/.local/bin/claude` if exists else `claude` on PATH | Claude Code installer location (macOS/Linux `~/.local/bin/claude`; Windows unverified `claude.exe`/npm `claude.cmd`) | Claude Code integration paths | start/install | npm `which`; per-OS candidate list |
| R40 | packages/cli/src/install/context.ts:149-150; commands/install.ts:275-295; settings-block.ts; atomic.ts:54-100; preflight.ts:185 | Reads/writes `~/.claude/settings.json` hooks block atomically (temp + fsync + rename, mode preserved, follows symlinks, dangling-symlink check, fsync of the directory) | `~/.claude/settings.json` location; POSIX rename-over-existing and dir fsync (`fsyncDir` on a directory fails on Windows); symlink handling | Claude Code integration paths | install | Node built-in; skip dir fsync on win32; npm `write-file-atomic` (handles Windows rename retries) |
| R41 | packages/cli/src/install/settings-block.ts:43-52,73-86 (shellQuote, shellWord, buildBlock) | Hook command line written into Claude settings: `<shim> <Event> <maxTimeSec> <stateDir>`, single-quote quoting for `sh` | hooks executed by `sh`; absolute POSIX shim path; single quotes are not cmd/PowerShell quoting | Claude Code integration paths | install | per-OS adapter: command string generator (`node <shim.mjs> ...` avoids shell dialects) |
| R42 | packages/hook-shim/agent-hub-hook (whole file) | POSIX `sh` script: `read`, `$HOME`, `$PPID`, `cat >/dev/null`, `curl --fail --connect-timeout -H @file --data-binary @-`, `2>/dev/null`; runs per Claude hook event | `/bin/sh`, curl with `-H @file` (curl >= 7.55), `/dev/null`, PPID as the Claude pid, exec bit; on Windows `sh` is only present with Git Bash | shell/tools | hot (every hook event) | rewrite as a Node script (`#!/usr/bin/env node`, `fetch` with stdin pipe, `process.ppid`), invoked as `node shim.mjs`; adds ~40 ms node start per event (to measure) |
| R43 | packages/cli/src/commands/install.ts:226,232 ; cli/src/install/preflight.ts:78-100 ; cli/bin/agent-hub | Shim written with mode 0755; CLI symlinked into `~/.local/bin/agent-hub`; launcher is a `#!/bin/sh` script that resolves symlinks with `readlink`, `dirname`, then `exec node` | exec bit, symlinks (need admin/Developer Mode on Windows), `/bin/sh`, `~/.local/bin` on PATH | shell/tools | install | npm `bin` field + `npm link`/global install (generates `.cmd` shims); per-OS adapter for the link dir |
| R44 | packages/cli/src/install/mcp.ts:6-45,58-60 | Registers the share MCP server with `claude mcp add --scope user agent-hub -- <node> <mcp-share main>`; checks via `claude mcp get` | claude binary resolution; path embedded in a command | Claude Code integration paths | install | Node built-in (`execFile`); verify `claude mcp` on Windows; `cross-spawn` for `.cmd` |
| R45 | packages/cli/src/install/preflight.ts:35-45,62; commands/install.ts:216-232 | Port bind check, `claude --version`, mkdirs with mode | portable except modes | filesystem paths | install | Node built-in |
| R46 | packages/cli/src/doctor/remote.ts:14,26,86-95,255,504-515 ; commands/doctor.ts:202-204 ; install/context.ts:49,89 | Doctor runs `lsof -nP -iTCP -sTCP:LISTEN -a -p <pid>` to prove the core listens only on loopback; parses lsof output | `lsof` (macOS/Linux; absent on Windows) | shell/tools | install | Windows: `netstat -ano`/`Get-NetTCPConnection`; Linux: `ss -ltnp`; npm none good; per-OS adapter, or probe by connecting to the interface addresses instead |
| R47 | packages/cli/src/doctor/remote.ts:20-23,86-95 ; core/src/remote-check.ts:15-31 ; install/context.ts:48,88 | Tailscale CLI lookup: `tailscale` on PATH, else `/Applications/Tailscale.app/Contents/MacOS/Tailscale`; runs `tailscale status --json`, `serve status --json`, `funnel status`, prints `tailscale serve --bg --https=47843 ...` | macOS app path; PATH lookup without PATHEXT; the CLI itself is cross-platform with the same JSON | shell/tools | hot (core check every 60 s) + install | per-OS candidate list (`C:\Program Files\Tailscale\tailscale.exe`, `/usr/bin/tailscale`); npm `which` |
| R48 | packages/cli/src/commands/remote.ts:45,75,102-107 | `agent-hub remote` prints manual steps including `launchctl kickstart -k` | launchd text | docs only | install | text per OS |
| R49 | packages/core/src/wake.ts:1-25 | Wake detection compares wall vs monotonic clock; "monotonic pauses while the Mac sleeps" | macOS clock behaviour; on Linux `CLOCK_MONOTONIC` also pauses, on Windows the behaviour is unverified (detection may never fire) | service/autostart | hot (1 s tick) | per-OS adapter (power events) or drop the monotonic comparison and use a timer-drift check (`setInterval` gap) which works everywhere |
| R50 | packages/core/src/settings.ts:51-85 ; cli/src/admin-client.ts:9-10 ; scripts/dev.ts:19 | `AGENT_HUB_HOME` default `~/.agent-hub`, `~/` expansion with `/` only | `~\` on Windows; dot-dir under profile (acceptable) | filesystem paths | start | Node built-in; optional `%LOCALAPPDATA%\agent-hub` via `env-paths` |
| R51 | packages/core/src/config.ts:16,60 ; provider-claude/src/swttch/registry.ts (dir); swttch/control.ts:79 ; wiring.ts:476-531 | Swttch registry at `~/.claude-code-gui/cli-registry/`, version parsed from `argv1` `.../claude-code-gui/<ver>/backend/` | JetBrains/Swttch plugin paths and its Unix layout (also `/tmp/cc-socks/<pid>.sock` inbox per docs/environment.md); regex uses `/` | PhpStorm/Swttch | hot (watch + read) | needs verification on Windows/Linux; regex should accept `\\`; may be mac-only feature flag (`swttch.enabled=false` already exists) |
| R52 | packages/session-host/package.json:5 | Description says "0600 Unix socket" | doc text | docs only | n/a | reword |
| R53 | e2e/src/memory/run.ts:72-78,170-210 ; e2e/src/memory/measure.ts:53 ; e2e/src/memory/measure.test.ts:44 ; package.json `memory` | Chrome path under `/Applications`, `ps -axo pid=,ppid=,args=`, `footprint -p <pid>` for `phys_footprint`, `--use-mock-keychain`, skip when `process.platform !== "darwin"` | macOS Chrome path, `footprint` (macOS only), mock keychain flag | memory measurement | test | per-OS adapter (Windows: `Get-Process` PrivateMemorySize64; Linux: `/proc/<pid>/smaps_rollup` PSS); npm `pidusage` for RSS only (different metric) |
| R54 | e2e/src/support/processes.ts:5 ; e2e/src/launch.e2e.test.ts:226-230,558 ; continue-in-hub.e2e.test.ts:65 ; conversation.e2e.test.ts:63 ; swttch-holder.e2e.test.ts:233 | Tests call `pgrep -f`, `lsof -a -p -d cwd -Fn`, `ps eww -o command=` (reads a process env), `ps -axo` | BSD ps/lsof/pgrep | tests/e2e only | test | `ps-list` plus a Node helper; reading another process's env/cwd needs per-OS code (`/proc/<pid>/environ`, `cwd`; none on Windows) |
| R55 | e2e/src/*.e2e.test.ts, run-e02.ts:209, run-e03.ts:365, run-e06.ts:224,273, launch.e2e.test.ts:160, swttch-holder.e2e.test.ts:201, continue-in-hub.e2e.test.ts:187, core/test/support/ask-harness.ts:243, session-host/test/support.ts:168 | Teardown with `process.kill(-pid, "SIGTERM"/"SIGKILL")`, `kill -9` of the core in restart tests | POSIX process groups and SIGKILL semantics | tests/e2e only | test | `tree-kill` |
| R56 | core/test/support/api.ts:382,471 ; session-host/test/support.ts:72 ; e2e (run-e02.ts:256, run-e03.ts:405,895, swttch-holder:139, continue-in-hub:123, launch:129) ; scripts | `mkdtempSync("/tmp/ah-...")` (short path because Unix socket paths are limited to ~104 bytes), `claudeBin: "/bin/sh"` | `/tmp`, `/bin/sh` | tests/e2e only | test | `os.tmpdir()` (macOS tmpdir is too long for sockets: the reason for `/tmp`); on Windows pipes have no length issue |
| R57 | core/test/support/fake-host.mjs:1,50,91,324 ; session-host/test/fake-claude.mjs:1 ; e2e/src/providers.e2e.test.ts:56-96 ; e2e/src/load.ts:73 ; e2e/src/conversation.e2e.test.ts:78-79 ; e2e/src/memory/run.ts:244 ; cli/test/install-support.ts:66-67 | Test doubles are `#!/bin/sh` or `#!/usr/bin/env node` scripts with `chmod 0o755`, used as `claudeBin` stubs; `.sock` paths | shebang execution (Windows cannot exec them directly) | tests/e2e only | test | wrap stubs as `node stub.mjs` plus a `.cmd` generator |
| R58 | packages/cli/test/install-support.ts:44-133,164-166,324-339 ; cli/test/support.ts:22 | Install tests stub `launchctl`, `lsof`, `Library/LaunchAgents`, PATH `/usr/bin:/bin`, `/usr/bin/script -q /dev/null` for a pty, `afplay` | macOS tools | tests/e2e only | test | tests follow the adapter interfaces (R01, R49) |
| R59 | e2e/src/support/tls-proxy.ts:3,16,62 | Generates a throwaway self-signed cert with the `openssl` CLI (e2e remote origin) | openssl on PATH (absent on stock Windows) | tests/e2e only | test | npm `selfsigned` or Node `crypto` (X509 generation not built in): `selfsigned` |
| R60 | e2e/src/record-registry-entry.ts:40 ; e2e/src/held-hook.e2e.test.ts:102 ; e2e/src/support/paths.ts:18 | Read the real `~/.claude-code-gui/cli-registry` and `~/.claude` (hash checks that the real settings are untouched) | home dotdirs | tests/e2e only | test | `os.homedir()` |
| R61 | scripts/dev.ts:11-45 | `npm run dev`: spawns node/vite, forwards SIGINT/SIGTERM | signals; paths with `/` (`node_modules/vite/bin/vite.js` via join) | tests/e2e only | dev | Node built-in |
| R62 | scripts/overnight/overnight.py:68,134,158-175 | Overnight runner: `caffeinate -ims`, `osascript` notification, `os.kill(SIGTERM)`, `claude -p` usage probe | macOS-only tools (`caffeinate`, `osascript`); personal tooling, not part of the core | tests/e2e only | dev | out of scope for the core; Windows: `powercfg`/`SetThreadExecutionState`, Linux: `systemd-inhibit` |
| R63 | package.json scripts (`doctor`, `e2e`: `AGENT_HUB_E2E=1 node ...`) | `AGENT_HUB_E2E=1 node ...` inline env assignment in an npm script | POSIX shell syntax; fails in cmd.exe/PowerShell | shell/tools | dev | npm `cross-env` |
| R64 | packages/cli/bin/agent-hub:1-14 ; packages/cli/package.json:14-15 | `bin` points to a `#!/bin/sh` launcher (symlink-resolving loop) | sh, readlink; when installed by npm on Windows the `.cmd` shim would run the sh file and fail | shell/tools | install | point `bin` at a node script (`bin/agent-hub.mjs` with `#!/usr/bin/env node`) |
| R65 | docs/environment.md ; docs/decisions.md ; AGENTS.md ; packages/web (docs, CSP tooling) ; spikes/ | Describe launchd, `/tmp/cc-socks`, macOS tools, PhpStorm; not code | documentation | docs only | n/a | update after the port |

Row IDs are stable within this document only. "Primary package" in section 2 is the package of the first path in the row.

## 2. Counts

### By category (65 rows)

| Category | Rows |
|---|---|
| tests/e2e only | 9 |
| shell/tools | 8 |
| service/autostart | 8 |
| filesystem paths | 7 |
| signals | 6 |
| process probing & CPU | 6 |
| Claude Code integration paths | 6 |
| file permissions | 4 |
| IPC/sockets | 4 |
| docs only | 3 |
| PhpStorm/Swttch | 3 |
| memory measurement | 1 |

### By primary package

| Package | Rows |
|---|---|
| cli | 17 |
| provider-claude | 15 |
| core | 15 |
| session-host | 5 |
| e2e | 5 |
| scripts | 2 |
| other | 2 |
| web | 1 |
| root | 1 |
| hook-shim | 1 |
| contract | 1 |

Package x category (main cells):

- cli / Claude Code integration paths: 3
- cli / docs only: 1
- cli / filesystem paths: 2
- cli / service/autostart: 6
- cli / shell/tools: 4
- cli / tests/e2e only: 1
- contract / filesystem paths: 1
- core / Claude Code integration paths: 1
- core / IPC/sockets: 1
- core / PhpStorm/Swttch: 1
- core / file permissions: 4
- core / filesystem paths: 3
- core / process probing & CPU: 2
- core / service/autostart: 2
- core / signals: 1
- e2e / memory measurement: 1
- e2e / tests/e2e only: 4
- hook-shim / shell/tools: 1
- other / tests/e2e only: 2
- provider-claude / Claude Code integration paths: 2
- provider-claude / IPC/sockets: 2
- provider-claude / PhpStorm/Swttch: 1
- provider-claude / filesystem paths: 1
- provider-claude / process probing & CPU: 4
- provider-claude / shell/tools: 2
- provider-claude / signals: 3
- root / shell/tools: 1
- scripts / tests/e2e only: 2
- session-host / IPC/sockets: 1
- session-host / PhpStorm/Swttch: 1
- session-host / docs only: 1
- session-host / signals: 2
- web / docs only: 1

### By path type

| Path type | Rows |
|---|---|
| hot | 31 |
| install | 15 |
| test | 8 |
| start | 6 |
| dev | 3 |
| n/a | 2 |

Reading the path types: the **hot** rows are what decides whether the core can run at all on Windows or Linux: the 10 s process probe (R11), the host scan (R13, R25-R26), the `agents --json` poll (R14), the hook shim (R42), the host and admin sockets (R24-R25), file-mode hardening (R30-R33) and the provider contract's `startsWith("/")` path checks (R36). **install** rows (launchd, plist, doctor's lsof, `~/.local/bin` link, settings hook command) are one self-contained adapter layer. **test** rows (about a sixth) only matter for running the existing e2e gate on the new systems.

## 3. Ten riskiest items

1. **R42 hook shim is a POSIX `sh` + `curl` script** invoked by Claude Code for every hook event. If Claude on Windows runs hooks through `cmd`/PowerShell or Git Bash, the whole hook path (attention, approvals, held `PermissionRequest`) fails. Highest risk and on the hottest path.
2. **R36 provider contract requires `startsWith("/")`** for `cwd`, `projectRoot`, `root` (v1 and v2). A Windows path is rejected at the boundary; fixing it is a contract change that also touches FB-49's plugin API.
3. **R24-R26 Unix sockets** for `admin.sock` and one `hosts/<id>.sock` per session host, with `chmod 0600` as the access control, and host discovery by listing `*.sock`. Needs named pipes (or loopback TCP + token) and a registry that does not depend on socket files.
4. **R14 `/usr/bin/time -p claude agents --json`** measures the poll child's CPU (AD-33) with a BSD binary. No equivalent on Windows; whether `claude agents --json` exists there is also open.
5. **R11 CPU and process tree through `ps -A -o pid=,ppid=,time=,etime=`** every 10 s, with BSD `time`/`etime` parsing. Feeds the status and watchdog signals.
6. **R30-R33 security model relies on POSIX modes and `O_NOFOLLOW`**: on Windows `chmod`/`mode` are silent no-ops and `O_NOFOLLOW` is undefined, so the symlink-escape defence in uploads, artifacts and host images (R33) disappears without an error. A security regression, not a crash.
7. **R01-R08 service start** (launchd, KeepAlive, throttle, `AbandonProcessGroup`) has no 1:1 on other systems; restart semantics and "survive logout" differ (Task Scheduler/NSSM vs systemd user unit with linger).
8. **R15-R17, R21-R22 process groups and signals**: negative-pid `kill`, SIGTERM/SIGHUP handling, `detached` + `unref` to outlive the core. On Windows `detached` opens a new console unless `windowsHide`, SIGTERM is not deliverable and groups do not exist.
9. **R09-R10, R13, R23 identify processes by `process.title` through `ps`** (core lock, host discovery, Swttch holder ownership). Windows task lists do not show a Node process title; needs pid + start-time identity.
10. **R40-R41 settings write**: `~/.claude/settings.json` location, atomic rename with directory fsync (fails on Windows), and a hook command string quoted for `sh` that the installer also re-recognises on uninstall (`startsWithShim`).

Near misses: R49 wake detection (monotonic clock pauses in sleep only on macOS/Linux semantics), R46 doctor's `lsof` listener proof, R51 Swttch registry paths.

## 4. Already portable (do not chase)

- `node:sqlite` `DatabaseSync`, `backup`, WAL and `synchronous=NORMAL`, with `PRAGMA user_version` migrations (`core/src/store/db.ts`, `migrate.ts`, `retention.ts`); `node >=26` engine is the same everywhere. (Do not put the DB on a network share.)
- Loopback HTTP on `127.0.0.1` for the API and hook ingress (`core/src/main.ts:792`, `provider-claude/src/hook-ingress/ingress.ts:312`); host-guard checks loopback peers by address.
- Provider plugin loading by `pathToFileURL` + dynamic `import` and `Worker` (`core/src/providers/runtime/runtime.ts:465,631`).
- Web Push (VAPID keys, HTTPS out), the PWA/web client (`packages/web`), zod schemas, event bus, reconciler, roster reducer, attention, conversation parsing (everything not listed in section 1).
- Spawning `process.execPath` for the host and for dev scripts (no shell); `execFile` with argv arrays everywhere (no `shell: true`, no `sh -c` found in `src`).
- `windowsHide: true` is already passed in `remote-check.ts`, `cli/src/doctor/sources.ts` and the poller: earlier code already anticipated Windows in places.
- `os.homedir()` is used as the fallback wherever `HOME` is read; `membership.ts:27` already converts `sep` to `/` for ignore globs; `projects.ts:115-122` already rejects drive prefixes and backslashes in relative names; `contract/src/v1/ignored-folders.ts:56` normalises `\`; `e2e/src/select-map.ts:246` normalises `\`.
- `process.kill(pid, 0)` as a liveness probe (Node emulates signal 0 on Windows; only the EPERM mapping needs a test).
- `git` calls in `e2e/src/select.ts` and the runners (portable when git is installed). No `umask`-dependent logic beyond R30. No `/dev/null` in `src` (only the shim and test PTY helper). No keychain or TLS tooling in the core: TLS is terminated by `tailscale serve`; only e2e uses `openssl` (R59 in the table, row about tls-proxy).
- No case-sensitive-path assumptions found beyond `realpath`/`isUnder` comparisons (R34), CRLF handling was not audited (to test with Windows-written files), no use of `SIGUSR*`, `setsid`, `sudo`, `sw_vers`, `security`, `open`, `osascript` or `sqlite3` binary in `src` (osascript only in `scripts/overnight/overnight.py`).

## 5. Open questions for the external research

Claude Code on Windows and Linux:
1. Where are transcripts kept (`~/.claude/projects/<encoded cwd>/<id>.jsonl`)? What is the folder-name encoding of `C:\Users\x\proj` (R37) and does `CLAUDE_CONFIG_DIR` behave the same (R38)? Does Linux honour `XDG_CONFIG_HOME`?
2. Where does `settings.json` live on Windows (`%USERPROFILE%\.claude\settings.json`?) and is it merged with managed/enterprise settings in other places?
3. How are hooks executed on Windows: `cmd.exe`, PowerShell or Git Bash (`sh`)? How must a `command` string be quoted (R41)? Is a `.cmd`/`node script.mjs` command supported, what are the stdin/exit-code semantics, and is `$PPID`/the Claude pid available to the hook (R42)? Is a hook timeout enforced the same way?
4. Does `claude agents --json` exist on Windows and Linux (version/channel matrix), and what does it report (R14)? Does `supported-versions.json` need per-OS entries?
5. Where is the `claude` binary installed on each OS (native installer, npm global `claude.cmd`, WSL) and how does the Agent SDK locate and spawn it on Windows (shell required for `.cmd`? env var like `CLAUDE_CODE_GIT_BASH_PATH`)? Does the SDK work with a native Windows `claude.exe` without WSL?
6. How are `claude mcp add --scope user ... -- node <path>` and `~/.claude.json` handled on Windows (R44)?
7. Are the hooks' event names and payloads (`PostToolUseFailure`, `PermissionRequest`, etc.) identical across OSes; do payload `cwd`/`transcript_path` fields use backslashes?
8. Is the `PermissionRequest` held-hook behaviour (spikes/e03-probe) the same on Windows (stdin pipe closing, long-running hook children)?
9. Do session-end and process semantics hold: pid reuse, how a Windows `claude` shows in the process list, and whether `claude` spawns child trees that need job-object kills (R15, R17)?

Platform mechanics:
10. Service start: Task Scheduler (at logon, restart on failure) vs a service wrapper (`nssm`, `node-windows`) vs a Startup-folder shortcut; systemd `--user` with linger vs XDG autostart. Which keeps the user session's env/PATH that `claude` needs, and which lets the core spawn GUI-less children? (R01-R08)
11. Named pipes vs loopback TCP with a token for `admin` and per-host endpoints; Node `net` on `\\.\pipe\...` semantics (stale pipe cleanup, ACLs, multiple instances); Unix socket support on Windows 10+ and its path/permission limits (R24-R26).
12. Per-user secrecy on Windows: is default `%USERPROFILE%` ACL enough, or must the adapter call `icacls`? How to emulate `O_NOFOLLOW` safely (R30-R33); junctions and symlink privileges.
13. Process CPU/tree on Windows and Linux: `pidusage`/`pidtree`/`ps-list` accuracy and cost at 10 s intervals (they shell out to `wmic`/PowerShell on Windows: wmic is removed in recent Windows 11); `/proc` on Linux; is a native addon or `Get-CimInstance` batch acceptable? How to get child CPU for the poll (R11, R14)?
14. Graceful stop: how to stop the core and hosts on Windows without SIGTERM (admin `shutdown` call, `taskkill`, job objects), and keep "host outlives core" (R17, R21-R22).
15. Tailscale: CLI path per OS, same `status --json`/`serve status --json` output, `serve --bg --https=47843` on Windows and Linux, MagicDNS cert behaviour, and the rule from AGENTS.md (no Funnel) (R47). Does the Windows Tailscale client need admin rights for `serve`?
16. Wake detection: sleep/resume signals and whether the monotonic-clock trick works on Windows/Linux (R49).
17. Swttch/PhpStorm on Windows and Linux: registry directory, `process.title` visibility, whether `/tmp/cc-socks` has an equivalent; decide whether the feature stays macOS-only behind `swttch.enabled` (R23, R29, R51).
18. Filesystem: path length limits (260), reserved names, case-insensitive compares in `isUnder` and project membership, CRLF in transcripts and `settings.json`, antivirus locking of rename-over (atomic writes, R40), `fs.watch` reliability on NTFS (R27-R29).
19. Distribution: `npm link`/global `bin` shims on Windows vs the `~/.local/bin` symlink (R43, R64), `cross-env` for npm scripts (R63), Node 26 availability and `node --conditions=development` TypeScript stripping on Windows CI.
20. CI and test strategy: Windows/Linux runners, which e2e groups can run without a real `claude` (fake claude stubs are `sh`/shebang scripts, R57), and what replaces `lsof`/`pgrep`/`ps eww` in tests (R54).
