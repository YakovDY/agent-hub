---
title: 'FB-82 X9: ServiceManager'
type: feature
ticket: ''
created: '2026-12-18'
status: built
baseline_revision: 'e575d57eab3b1c5b7c0e4546e4126e3bc7c43d2f'
route: full
route_source: pinned
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/packages/platform/src/lifecycle.ts'
  - '{project-root}/packages/cli/src/commands/install.ts'
  - '{project-root}/packages/cli/src/commands/uninstall.ts'
  - '{project-root}/packages/cli/test/install-support.ts'
warnings: [oversized]
deferred:
  - summary: >-
      A service runner inside WSL may outlive schtasks /End while it waits to start the core again
    evidence: |-
      Cannot be settled without Windows: check step 10 of the manual list (pgrep -fc service-runner prints 1).
    location: >-
      packages/platform/src/service-task.ts
    severity: medium (unverified)
---

<intent-contract>

## Intent

**Problem:** Only macOS can start the core by itself: install, uninstall, doctor and the hint texts call `launchctl` directly and the manifest knows only a plist.

**Approach:** Put a `ServiceManager` into `packages/platform` with launchd (today's code moved), Task Scheduler, systemd user and WSL implementations; the CLI uses only the interface; the manifest records `service {kind, path}`; `agent-hub restart` works on every OS.

## Boundaries & Constraints

**Always:**
- macOS stays identical: plist bytes, label, order and arguments of `launchctl` calls, plan and error texts, file modes, what stays after a failed install. The only additions: the manifest's `service` key, the `agent-hub restart` command and its mention in hints (the `launchctl kickstart` line stays there too).
- A manifest written by any earlier build (no `service`) still uninstalls exactly.
- Per user, no admin rights, no stored password (user decision U2).
- Session hosts outlive a stop of the core on every OS.
- `packages/platform` imports only `node:*`; every OS branch is tested on macOS by injection.
- Existing installer tests keep their assertions.

**Never:** run `install`, `uninstall`, `restart`, `launchctl`, `schtasks` or `systemctl` for real on this Mac (stubs and temp homes only); `packages/platform` `ipc`, the admin socket, the host link (X8, another agent); doctor per OS, `lsof`, Tailscale lookups, `icacls` (X10); Windows e2e (X11); edits to `docs/backlog.md`, `docs/pause-status.md`; `git stash`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| macOS install, reinstall, uninstall, failed bootstrap, no `/api/meta` | stubs | same output, calls, files as the baseline | same |
| Old manifest | `plistPath`, no `service` | reads as `{kind: "launchd", path: plistPath}` | - |
| Manifest without `plistPath` | `service` of another kind | valid | `service` malformed and no `plistPath`: null |
| Special characters in paths | space, Cyrillic, `&`, `<`, quotes, single `%`, `$` | plist, XML and unit hold them escaped | control characters, and for a task `%name%` or `$(`: refused in preflight |
| Linux, `systemctl --user` unreachable | no WSL | preflight check `service` fails with the reason and the command to start the core by hand | nothing changed |
| Linux, linger off | `Linger=no` | installed; a note names `loginctl enable-linger` | note only |
| WSL, Windows programs callable | systemd on or off | kind `wsl-task`: a Windows logon task runs the core inside the distro | `/Create` refused: the text names the exact command to retry |
| WSL, interop off | systemd reachable / not | unit plus a note that Windows does not start the distro / refused, names `/etc/wsl.conf` `[boot] systemd=true` and `wsl --shutdown` | - |
| Task stop | core answers shutdown / not running / fails | shutdown, then `/End`, wait until the task is idle / `/End` / `/End`, ask again: gone is ok, else stop failed | uninstall then fails at step `service`, nothing else undone |
| `restart` without a valid manifest | any OS | exit 1, "not installed in this home", no system call | - |
| Core exits under the task runner | 0 / non-zero or signal | runner exits 0 / starts it again after 10 s while the task file exists | - |

</intent-contract>

## Code Map

- `packages/cli/src/install/launchd.ts`, `plist.ts` -- move to platform. `plist.ts` stays as a re-export (a test imports `buildPlist` from it); `waitForMeta` moves to `cli/src/install/service.ts`; `launchd.ts` goes.
- `packages/cli/src/install/context.ts` -- `InstallContext` (`launchctl`, `uid` stay; tests and `e2e/scripts/install-driver.ts` set them), `installPaths` (`plist`, `launchdErrLog`, `launchdOutLog`), `LAUNCHD_LABEL` (keep exported).
- `ctx.platform` is only the hook form: `install.test.ts:454` sets it to `win32` while expecting launchctl calls. Service selection must NOT read it; use a new `ctx.service`.
- `packages/cli/src/commands/install.ts` steps 6-7, `planText`; `uninstall.ts` `planText` and step 1; `remote.ts` two hint texts; `status.ts` unreachable branch; `main.ts`; `doctor/sources.ts` `readServiceFacts` (`launchctl print`).
- `packages/cli/src/install/manifest.ts` -- `GENERIC_MANIFEST_KEYS`, `readManifest`. `packages/cli/src/admin-client.ts` -- `requestShutdown` (X7), `adminSocketPath`: use, do not edit.
- `packages/core/src/store/retention.ts` ~192 -- truncates the launchd logs.
- `packages/platform/src/lifecycle.ts` `startTimeOf` shows the hidden PowerShell call; `fs.ts` `fileGuard.writeAtomic`; `boundary.test.ts` reads `src` flat, so keep files flat.
- Link step (`prepareStateDir`, `preflight.ts` `linkProblem`/`linkPointsTo`/`linkPointsToCli`) makes a symlink, which Windows refuses to a standard user.

## Tasks & Acceptance

**Execution:**
- [x] `packages/platform/src/service.ts` -- types, `runTool` (execFile, 30 s, never throws, `{ok, code, stdout, stderr}`, code and stderr exactly as `launchctl()` makes them today), `escapeXml`, `serviceManager(kind, deps)`, `detectServiceKind(deps)`; export `./service` in `package.json` and `index.ts`.
- [x] `service-launchd.ts`, `service-task.ts` (native and WSL), `service-systemd.ts`, `service-runner.ts` in the same folder + tests per file -- see Design Notes.
- [x] `packages/cli/src/install/service.ts` + test -- builds the manager from ctx, paths and the manifest; `waitForMeta`.
- [x] `packages/cli/src/install/manifest.ts` + test -- `service`; `plistPath` still written on launchd (an older build can then uninstall) and left out elsewhere.
- [x] `commands/install.ts`, `uninstall.ts`, `remote.ts`, `status.ts`, new `restart.ts`, `main.ts`, `doctor/sources.ts` + tests -- use the manager only.
- [x] `packages/cli/src/install/link.ts` + test -- POSIX functions moved unchanged (re-exported where tests import them); win32 writes `agent-hub.cmd`.
- [x] `packages/core/src/store/retention.ts` + test -- also truncates `service.out.log`, `service.err.log`.
- [x] `packages/contract/src/provider/setup.ts` comment, `docs/providers.md` 7a -- `service` is a reserved manifest key; "LaunchAgent" becomes "service" where it means any OS. `docs/environment.md` -- a short line on `agent-hub restart`.
- [x] A golden test with the full literal plist for one input, and one that compares the recorded `launchctl` calls of install, reinstall, restart and uninstall in order.

**Acceptance Criteria:**
- Given macOS and stubs, when the recorded scenarios of the baseline run again, then output, calls, files and modes differ only in the manifest's `service` key and the added restart hint (the orchestrator runs this comparison).
- Given an injected win32, Linux or WSL host and a recording tool runner, when `install --yes`, `restart` and `uninstall --yes` run through `run()` on a temp home, then the definition file exists after install, the tool calls come in the documented order, and the file is gone after uninstall.
- Given a manifest of kind `systemd-user` in a WSL where interop works now, when uninstall runs, then the recorded kind is undone, not the detected one.
- Given `service-runner` started for real on a temp dir with a small script, when the script exits 1, then 0, then it ran twice, its output is in the log files and the runner exited 0.

## Design Notes

**Interface**

```ts
type ServiceKind = "launchd" | "task-scheduler" | "systemd-user" | "wsl-task";
interface ServiceSpec { nodePath; coreMain; stateDir; pathBin: string | null; portOffset; outLog; errLog }
interface ServiceManager {
  kind; label; path;                    // path: plist, unit or task XML
  problem(spec?): Promise<string | null>; // why it cannot be used here; launchd: null, no call
  planInstall(spec): string[];          // plan lines
  planUninstall(): string[];
  install(spec, onStep): Promise<ServiceResult>;   // onStep names the step for "failed at <step>"
  uninstall(onStep): Promise<void>;     // errors of "not loaded" ignored
  start(); stop(); restart(): Promise<ServiceResult>;
  status(): Promise<{ loaded: boolean; running: boolean | null }>;
  notes(): Promise<string[]>;           // printed after a successful install
  restartHint: string | null;           // native command, macOS only
}
type ServiceResult = { ok: true } | { ok: false; action: string; code: string; stderr: string };
```

`ctx.service?: { platform?, run?, ... }` injects the host; `testContext` sets `platform: "darwin"`, so text tests give the same result on every CI system. Kind: the manifest's recorded kind when it has one, else detected. The recorded `path` is used for systemd and tasks; launchd always computes its path from `HOME` (as today).

**launchd:** steps `LaunchAgent` (mkdir, plist 0644) then `launchctl` (`bootout`, `bootstrap` up to 3 times 1 s apart); uninstall in the reverse order, as today. `start` = bootstrap, `stop` = bootout, `restart` = `kickstart -k <target>`, `status` = `print`.

**Task Scheduler (win32):** file `<stateDir>\agent-hub-core.task.xml`, UTF-16LE with BOM. Label `agent-hub-core-<SID>`; the SID comes from `whoami /user /fo csv /nh` (ASCII, so no code-page trouble) and is also the trigger's and principal's `UserId`. A trigger with no `UserId` means any user, which needs admin. Settings: `LogonTrigger`, `InteractiveToken`, `LeastPrivilege`, `ExecutionTimeLimit PT0S` (Microsoft: runs indefinitely), both battery switches false, `MultipleInstancesPolicy IgnoreNew`, `AllowStartOnDemand`, `StartWhenAvailable`, `Priority 5` (default 7 is below normal), `RestartOnFailure PT1M` x 10, not `Hidden` (that hides only the list entry). Action: `%SystemRoot%\System32\conhost.exe` (resolved at install) with `--headless "<node>" "<runner>" <args>`, quoted by the MSVC rules.
Install: write XML, stop a running instance, `schtasks /Create /TN <label> /XML <file> /F`, `/Run`. Stop: matrix row; idle is read as `[int](Get-ScheduledTask ...).State` (4 = running; the words of `schtasks` are localised), up to 5 s, because `IgnoreNew` drops a `/Run` that comes too early. Uninstall: stop, `/Delete /F`, remove the file. `requestShutdown` is injected by the CLI.

**Runner** (`dist/service-runner.js`): a task has no environment block, no log files, and Microsoft does not say whether a non-zero exit counts as a failure. `node service-runner.js --home <dir> --offset <n> --path-bin <bin>? --out <log> --err <log> --while <task file> -- <node> <core>`. It sets `AGENT_HUB_HOME`, the offset and a PATH led by the binary's folder (key matched case-insensitively), appends output to the logs, and restarts as in the matrix. SIGTERM, SIGINT or SIGHUP go on to the core as SIGTERM and end the runner without a restart. The core is a plain child with `windowsHide`.

**systemd:** `$XDG_CONFIG_HOME` or `~/.config`, `systemd/user/agent-hub-core.service`, mode 0644. `Restart=on-failure`, `RestartSec=10`, `StartLimitIntervalSec=0` (in `[Unit]`), `KillMode=process` (session hosts survive), `StandardOutput=append:` logs, `WantedBy=default.target`. Escapes: `%` is `%%` everywhere; `\` and `"` inside quoted words; `$` is `$$` in arguments but not in the program path or `Environment=`; `append:` paths are not quoted. Install: `daemon-reload`, `enable`, `restart`. Uninstall: `disable --now`, remove, `daemon-reload`. `problem`: `systemctl --user show-environment` must succeed.

**WSL:** systemd alone is not enough: Microsoft states that systemd services do not keep a WSL instance alive, and nothing starts the distro at Windows logon. So the Windows task is the first choice whether systemd is on or off: `conhost.exe --headless wsl.exe -d <distro> -u <user> --exec <node> <runner> ...` (`--exec` runs without a shell). WSL: kernel release names `microsoft`. Distro: `WSL_DISTRO_NAME`, else from `wslpath -w /`. Windows tools are found through `wslpath -u 'C:\Windows\System32'`; the XML is passed as `wslpath -w`. Label `agent-hub-core-wsl-<distro>-<SID>`.

**`agent-hub restart`:** reads the manifest, calls `restart()`, then waits for `/api/meta` like install. Hints print `agent-hub restart`, then on macOS the kickstart line. `agent-hub status`, when the core is unreachable and a manifest exists, adds one stderr line with the service state.

**win32 link:** `~/.local/bin/agent-hub.cmd` with the node and launcher paths (`%` doubled); a foreign file there is a preflight problem. A checkout path outside ASCII gets no file (cmd reads it in the OEM code page); install prints the full command instead.

## Manual check on the Windows PC

About 30 minutes, as a standard user (not "Run as administrator"), in PowerShell. Commands start with the checkout: `cd $HOME\Projects\agent-hub` (change the folder if it differs).

1. **No admin.** `whoami /groups | Select-String "S-1-16-12288"` prints nothing (an elevated window prints a line).
2. **Build and plan.** `npm ci; npm run build; node packages\cli\bin\agent-hub.mjs install --dry-run` shows a Task Scheduler plan and changes nothing.
3. **Register without admin.** `node packages\cli\bin\agent-hub.mjs install --yes`. Expected: "agent-hub core ... is running", no UAC question, no console window left open. If it says access is denied, send the whole text.
4. **Task as registered.** `Get-ScheduledTask agent-hub-core* | Select-Object TaskName, State; Get-ScheduledTask agent-hub-core* | Select-Object -ExpandProperty Settings | Select-Object ExecutionTimeLimit, RestartCount, DisallowStartIfOnBatteries`. Expected: `Running`, `PT0S`, `10`, `False`.
5. **Restart after a crash.** `Stop-Process -Id (Get-Content $HOME\.agent-hub\core.lock | ConvertFrom-Json).pid -Force; Start-Sleep 20; node packages\cli\bin\agent-hub.mjs status`. Expected: the core runs again with a new pid.
6. **Restart by command, agents survive.** Start one agent from the hub, then `node packages\cli\bin\agent-hub.mjs restart`. Expected: the core is back within 10 s and the agent is still in the list and answers.
7. **Logon.** Sign out, sign in, wait 30 s, open http://localhost:47800. Expected: the hub answers and no console window appeared. Repeat once on battery if it is a laptop.
8. **Logs.** `Get-Content $HOME\.agent-hub\logs\service.err.log -Tail 20` shows no repeating error.
9. **Remove.** `node packages\cli\bin\agent-hub.mjs uninstall --yes; Get-ScheduledTask agent-hub-core* -ErrorAction SilentlyContinue`. Expected: "agent-hub is uninstalled." and no task.
10. **WSL (only if agents run there).** In the distro, in its own checkout: `npm ci && npm run build && node packages/cli/bin/agent-hub.mjs install --yes`. Then in PowerShell `wsl --shutdown`, sign out, sign in, wait 60 s, and `wsl -- curl -s http://127.0.0.1:47800/api/meta`. Expected: JSON with `coreVersion`. Then in the distro: `kill -9 $(node -p 'JSON.parse(require("fs").readFileSync(process.env.HOME+"/.agent-hub/core.lock")).pid'); node packages/cli/bin/agent-hub.mjs restart; sleep 15; pgrep -fc service-runner`. Expected: `1` (two mean that `/End` does not reach the runner). A native and a WSL core at once need different ports (`AGENT_HUB_PORT_OFFSET`).

The install needs the Windows named pipes of X8 and may meet gaps that X10 closes; run this list after both are merged.

**Unproven until then:** registering a logon task as a standard user; `conhost --headless` hiding the console and passing a quoted `C:\Program Files\nodejs\node.exe`; `/End` ending the runner; hosts outliving the task; calling `schtasks.exe` from WSL with a `\\wsl.localhost` path; the systemd unit on a real Linux.

## Verification

**Commands:**
- `npm run build`, `npm run typecheck`, `npx biome check .`, `npm run contract:check` -- expected: exit 0
- `npx vitest run packages/platform packages/cli packages/core/src/store/retention.test.ts` -- expected: pass. The orchestrator runs the full `npm test`, the baseline comparison and e2e.

## Implementation Notes

- `serviceManager(kind, deps)` is async: a task needs the user's SID and the WSL tools first. A failed result may carry a `hint`; `uninstall` returns notes to print.
- The preflight check `service` runs in `install.ts` after `preflight()` and is added only when it fails.
- The manifest's `service` has an additive `portOffset`, so `restart` waits on the port the service was installed with.
- The runner checks the task file before every start, the first one too, so a task that outlives its definition does nothing. It logs each restart to `service.err.log`.
- macOS proof: one script ran six scenarios (full cycle, full cycle in a home named `h & "Їжак' 100% <x>`, bootstrap failing twice, bootstrap failing for good, silent core, `~/Library` blocked) on fixed temp homes with stubs, on the baseline and on this code. It recorded output, exit codes, `launchctl` arguments, and the bytes and modes of all files. The differences are the manifest's `service` key and the `agent-hub restart` line in the two `remote` texts.

## Plan Change Log

## Review Triage Log

### 2026-12-18 — Review pass
- verdicts: 10 findings — high 0, medium 6, low 3, false 0, maybe-false 1
- findings:
  - `[medium]` `[patch]` a task that could not be deleted counts as uninstalled — the task state now tells "no such task" from "cannot tell"; a failed `/Delete` throws; WSL without interop removes the definition and names the Windows command.
  - `[medium]` `[patch]` the runner checks the task file only after the first exit — checked before every start.
  - `[medium]` `[patch]` stop reports success although the task never went idle — stop fails then; the limit is real time.
  - `[medium]` `[patch]` systemd uninstall ignores every `disable` failure — the core is asked to stop over its own socket; if it does not, uninstall throws.
  - `[medium]` `[patch]` restart waits on the port of the current shell's offset — the manifest records `service.portOffset`.
  - `[low]` `[patch]` no test runs `wsl-task` through `run()` — added.
  - `[medium]` `[patch]` reinstall of a `wsl-task` home with interop off is refused without saying what to do — the text names both ways out. The recorded kind still wins: a silent switch would leave the Windows task behind.
  - `[low]` `[patch]` "failed at LaunchAgent" became "failed at service" when a plugin's `servicePathBin` throws — old step name restored.
  - `[low]` `[patch]` the command to start the core by hand lacks the offset and quotes — both added.
  - `[maybe-false]` `[defer]` a runner inside WSL may outlive `/End` while it waits for its next start, so a second one runs beside it — settled only on the PC: step 10 of the check list.

## Auto Run Result

- Status: built
- Summary: `ServiceManager` in `packages/platform` (launchd, Task Scheduler, systemd user, WSL task), used by install, uninstall, restart, status, doctor and the hints; manifest `service`; new `agent-hub restart`; `agent-hub.cmd` on Windows.
- Files: `platform/src/service{,-launchd,-task,-systemd,-runner}.ts`; `cli/src/install/{service,link,manifest,context,preflight,plist}.ts`, `cli/src/commands/{install,uninstall,restart,remote,status}.ts`, `cli/src/doctor/sources.ts`, `cli/src/main.ts`; `core/src/store/retention.ts`; `contract/src/provider/setup.ts` (comment); `docs/{decisions,environment,providers}.md`; tests beside them.
- Review: one Opus pass, 10 findings: 9 patched (6 medium, 3 low), 1 deferred (unverified, needs the PC), none rejected. The workflow's count rule (two or more patched mediums) would recommend a follow-up; the brief allows one only after a high finding, so none was run.
- Verification: build, typecheck, biome, `contract:check` exit 0; `npm test` 4089 passed, 104 skipped, 4 todo; e2e: `e2e:changed --since master` selected the full set: gate 54 passed, 0 failed; vitest e2e 25 files, 101 passed, 4 todo. A first gate run stopped at E01 step 14 (git status unchanged) because this plan was edited while it ran; the rerun on a clean tree passed.
- Residual risks: nothing ran on Windows, WSL or Linux; see "Unproven until then" above.
