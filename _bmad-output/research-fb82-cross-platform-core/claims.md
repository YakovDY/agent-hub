---
type: technical
shape: select
topic: FB-82 cross-platform core (macOS, Windows, Linux)
deadline: 2026-12-16 15:15
created: 2026-12-16T13:26
---

- (decision) Headless technical run, shape select, deadline 15:15; two Sonnet web subagents (Claude Code on Win/Linux; Node cross-platform mechanics) write digests; orchestrator verifies code sample
- (source) Installed @anthropic-ai/claude-agent-sdk 0.3.333 package.json (local node_modules, read 2026-12-16): optionalDependencies include win32-x64, win32-arm64, linux-x64/arm64(+musl), darwin binaries; engines node>=18.14
- (source) Installed SDK sdk.mjs contains win32 branches for drive-letter absolute paths and wsl$ UNC normalisation
- (event) Code sample verified (R11,R14,R15,R24,R33,R36,R42): shim sh+curl+PPID; contract startsWith('/') x10; /usr/bin/time -p + kill(-pid); ps -A pid,ppid,time,etime; O_NOFOLLOW x4; admin.sock isSocket; host passes pathToClaudeCodeExecutable+spawnClaudeCodeProcess
- (event) P4b-3 design moves host rows incl. socketPath into provider_state: IPC endpoint story follows P4b-3
- (claim) status=verified Claude Code hooks support exec form (command+args, no shell; Windows needs real .exe) and a shell field bash|powershell [code.claude.com/docs/en/hooks]
- (claim) status=verified Windows binary at %USERPROFILE%\.local\bin\claude.exe; same ~/.claude layout; transcript folder = cwd non-alnum to '-' [setup, sessions docs]
- (claim) status=unverified Windows hook payload path separators; claude agents --json parity on Windows (only changelog summaries)
- (claim) status=verified Node named pipes use default DACL (Everyone read) and Node can only widen; O_NOFOLLOW unavailable on Windows; chmod only write bit [nodejs.org fs/net, libuv pipe.c, MS Learn]
- (claim) status=verified WMIC removed in Windows 11 24H2+; pidusage/pidtree fall back to PowerShell per call [MS Learn deprecated-features, package sources]
- (claim) status=verified QPC counts sleep (Windows), CLOCK_MONOTONIC excludes suspend (Linux) [MS Learn, man7]
- (claim) status=unverified standard-user ONLOGON task without admin and hidden console for node.exe
- (decision) Recommend packages/platform with per-OS adapters, Node hook shim in exec form on Windows, named pipes + token, per-user Task Scheduler, 12 stories ~7,550 lines, 15-19 h agent wall
