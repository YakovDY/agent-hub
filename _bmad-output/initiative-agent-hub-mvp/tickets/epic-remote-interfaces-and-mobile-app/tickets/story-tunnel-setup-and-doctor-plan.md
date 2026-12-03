---
title: 'Tunnel setup and doctor'
type: feature
ticket: '5'
created: '2026-12-03'
status: built
baseline_revision: '3dbf46916c223636986f328107954a4113d6a4c6'
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/tickets/story-tunnel-setup-and-doctor.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** The user has no hub-provided steps for setting up the Tailscale tunnel, and nothing checks that the tunnel stays private (serve maps only the API port, Funnel off, core on loopback). AD-78 and epic R6 require both, without the hub ever changing Tailscale or the network.

**Approach:** Add `agent-hub remote setup`, which only prints the steps and exact commands with the configured ports, and a read-only `remote` section in live doctor. The section runs only `tailscale status --json`, `tailscale serve status --json`, `tailscale funnel status` and `lsof -nP -iTCP -sTCP:LISTEN -a -p <corePid>` through one allowlisted exec seam. Pure parsers check the output and are tested on recorded sample fixtures.

## Boundaries & Constraints

**Always:**
- The hub runs only the four allowlisted read-only commands. The exec seam refuses any other argv before spawning, and a recording stub test proves this at the process boundary.
- Unknown output shapes report drift: the check fails with a `drift:` detail.
- Doctor output never prints project names, peer data, IPs other than listener addresses, or tokens. The `tailscale status --json` output stays in memory, and only `Self.DNSName`, `Self.HostName` and `BackendState` are read.
- With the Tailscale CLI absent, the Tailscale checks are `skip` with "not set up (tailscale CLI not found)". The loopback listen check still runs because it does not depend on Tailscale.
- Existing doctor checks, their ids and order stay unchanged. The remote checks are appended after `install.*`.

**Never:**
- Run `tailscale serve`/`funnel`/`set`/`up` or any other mutating command, or install Tailscale or WireGuard.
- Change the core's bind address or network settings, or touch the real `~/.claude`/`~/.agent-hub`.
- Read anything from client projects.
- Replace the fixtures with real recorded Tailscale output: that is story 6.4 (U6).
- Build the host guard or pairing (6.1, done).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected |
|---|---|---|
| good | status Running `Self.DNSName desk.tail1234.ts.net.`; serve `TCP{443:{HTTPS:true}}`, `Web["desk.tail1234.ts.net:443"].Handlers["/"].Proxy = http://127.0.0.1:<apiPort>`; funnel text "(tailnet only)"; lsof only `127.0.0.1:` / `[::1]:` listeners; `remoteOrigin = https://desk.tail1234.ts.net` | every `remote.*` check passes, exit 0 |
| missing mapping | serve `{}` or a mapping to another port | `remote.serve` fails "no serve mapping of https://<name> to 127.0.0.1:<apiPort>" |
| hook mapping | any `Proxy` or `TCPForward` (also under `Foreground`) whose port is `hookPort` | `remote.serve` fails "a serve mapping targets the hook port" |
| Funnel on | funnel text holds "Funnel on" or serve `AllowFunnel` has a true entry | `remote.funnel` fails |
| unknown shape | serve JSON not an object or `Web` not an object; funnel text with neither known marker nor "No serve config" | that check fails `drift: …` |
| no CLI | tailscale not on PATH and not at the app path | `remote.tailscale` skip "not set up…"; serve/funnel/origin/name skip |
| not running | `tailscale status --json` exits non-zero or `BackendState` ≠ Running | `remote.tailscale` warn "installed but not running" (fail when `remoteOrigin` is set); the rest skip |
| origin differs | `remoteOrigin` ≠ `https://<DNSName without trailing dot>` | `remote.origin` fails; unset → warn "run agent-hub remote set-origin https://<name>" |
| project name | DNS first label or HostName contains a registered project name (lowercased, alphanumerics, ≥3 chars) | `remote.name` warns without printing the project name |
| non-loopback | lsof row `*:47800`, `[::]:…`, `0.0.0.0:…` or a LAN IP | `remote.listen` fails naming the address:port |
| core down | no `/admin/v1/status` | `remote.listen` skip "core not reachable"; project-name check uses no names (pass) |

</intent-contract>

## Code Map

- `packages/cli/src/commands/doctor.ts` -- `liveReport` appends `...await remoteChecks(...)` after `installChecks`. `fixtureReport` appends the `remote.*` ids as `skipped(id, "fixture mode")`.
- `packages/cli/src/doctor/checks.ts` -- `TITLES`, `skipped`, `checkFrom` (from `report.ts`) to reuse; drift precedent: unparseable → `fails`.
- `packages/cli/src/doctor/sources.ts` -- `readCensus` pattern for admin reads; private `run()` drops stdout on non-zero exit, so it is not reused for lsof (exit 1 = no rows).
- `packages/cli/src/commands/remote.ts` -- existing `set-origin`. Add the `setup` subcommand here and keep `set-origin` unchanged.
- `packages/cli/src/install/context.ts` -- `InstallContext` gains `tailscaleAppPath` (default `/Applications/Tailscale.app/Contents/MacOS/Tailscale`) and `lsof` (default `/usr/sbin/lsof`). `readInstallConfig` gives ports; `remoteOrigin` is read from `config.json` by a small helper (absent → null).
- `packages/contract/src/v1/admin.ts` -- `AdminCensus` gains optional `projectNames: string[]` (E06, AD-78; compared and never printed). `AdminStatus` already has `pid` and `ports`.
- `packages/core/src/api/census.ts` + `packages/core/src/main.ts` (`buildCensus` call ~l.662) -- new optional dep `projectNames: () => listProjects(db).map(r => r.name)`, capped by the existing `names()` helper.
- `packages/cli/test/install-support.ts` -- `testContext` sets `tailscaleAppPath` to a nonexistent temp path and `lsof` to a recording stub, so no test runs the real tools.
- `packages/cli/test/doctor.test.ts` -- live test pins the exact check-id list (l.~575). Extend it with the `remote.*` ids. `fakeAdmin` answers only census, so add an optional status body.
- `packages/cli/src/main.ts` -- USAGE line for `remote setup`.

## Tasks & Acceptance

**Execution:**
- [x] `packages/cli/src/doctor/remote.ts` (new) -- pure parsers `parseTailscaleStatus`, `parseServeStatus(json, {apiPort, hookPort, dnsName})`, `parseFunnelStatus(text)`, `parseLsofListen(text)`. Also `remoteChecks(input)` → `Check[]` for ids `remote.tailscale`, `remote.serve`, `remote.funnel`, `remote.origin`, `remote.name`, `remote.listen`, plus `REMOTE_ALLOWED` argv allowlist and `remoteExec(bin, args)`: it throws before spawning when `[basename-role, ...args]` is not allowlisted, and returns `{code, stdout}` with a 5 s timeout. Includes `findTailscale(ctx)`: PATH, then `ctx.tailscaleAppPath`. -- one module for the AD-78 section.
- [x] `packages/cli/src/doctor/checks.ts` -- add the six `remote.*` titles to `TITLES`.
- [x] `packages/cli/src/commands/doctor.ts` -- wire live (census `projectNames`, status `pid`/`ports.api`/`ports.hook`, falling back to config ports) and fixture (skip) modes.
- [x] `packages/cli/src/doctor/sources.ts` -- `readStatus(socketPath)` → `AdminStatus | null`.
- [x] `packages/cli/src/commands/remote.ts` + `src/main.ts` -- `remote setup`: print numbered steps:
  1. Install the Tailscale Standalone app on the Mac and the client devices, in one tailnet.
  2. Use a neutral machine name such as `desk`: no person, client or project names, because the name appears in public certificate logs.
  3. Turn on MagicDNS and HTTPS certificates in the admin console.
  4. `tailscale serve --bg --https=443 http://127.0.0.1:<apiPort>`.
  5. Never `tailscale funnel`, and never map `<hookPort>`.
  6. `agent-hub remote set-origin https://<name>.<tailnet>.ts.net`, then restart the core (the kickstart line).
  7. `agent-hub doctor`.
  8. `agent-hub pair --remote [--phone]`.

  It runs nothing. Extra args → exit 2.
- [x] `packages/contract/src/v1/admin.ts`, `packages/core/src/api/census.ts`, `packages/core/src/main.ts`, `packages/core/src/api/census.test.ts` -- optional `projectNames`.
- [x] `packages/cli/src/install/context.ts`, `packages/cli/test/install-support.ts` -- the two ctx fields.
- [x] `packages/cli/test/fixtures/remote/` -- sample outputs (marked "sample, not recorded; story 6.4 replaces"):
  - `status-running.json`, `status-stopped.json`;
  - `serve-good.json`, `serve-empty.json`, `serve-other-port.json`, `serve-hook.json`, `serve-foreground-hook.json`, `serve-funnel.json`, `serve-unknown.json`;
  - `funnel-off.txt`, `funnel-on.txt`, `funnel-none.txt`, `funnel-unknown.txt`;
  - `lsof-loopback.txt`, `lsof-wildcard.txt`, `lsof-lan.txt`.
- [x] `packages/cli/test/doctor-remote.test.ts` (new) -- every matrix row via `remoteChecks` on fixtures. The live doctor runs with stub `tailscale` and `lsof` executables on a temp PATH that append argv to a log and cat fixtures. The test asserts that the log holds only the four allowed argvs, `remoteExec` refuses `serve --bg …`/`funnel 443 on` without spawning, no project name appears in the output, and `remote setup` prints the commands with ports and calls neither stub nor `launchctl`.
- [x] `packages/cli/test/doctor.test.ts`, `packages/cli/test/remote.test.ts` -- update the pinned id list; add setup usage/exit tests if not covered above.
- [x] `docs/decisions.md` -- 2026-12-03 entry: doctor's remote section and the `projectNames` census field (names compared locally, never printed).

**Acceptance Criteria:**
- Given any doctor run, when the remote section runs, then the recorded stub log contains only `status --json`, `serve status --json`, `funnel status` and `lsof -nP -iTCP -sTCP:LISTEN -a -p <pid>`.
- Given `agent-hub remote setup`, when it runs on a temp home with `apiPort` 47900 and `hookPort` 47901, then stdout contains `tailscale serve --bg --https=443 http://127.0.0.1:47900` and the warning naming 47901, exit is 0, and no stub was called.
- Given the dev-home live doctor test, when the CLI is absent, then the remote checks skip or pass and exit stays 0.

## Implementation Notes

- `remoteExec(role, bin, args)` takes an explicit role (`tailscale` or `lsof`) instead of a basename; the allowlist (`isAllowedRemoteArgv`) is exact, and lsof's `-p` value must be a numeric pid. `remoteChecks` takes an injected `exec` so matrix rows run on fixtures without spawning.
- `serve status` exiting non-zero, or `funnel status` exiting non-zero, reports `drift:` (fail). A Tailscale status that is not JSON or has no `BackendState` is drift on `remote.tailscale`; a missing `Self.DNSName` is drift too and skips the origin check.
- `remote.name` passes when no names are available (core down); `lsof` that cannot run (spawn error or timeout) skips `remote.listen`.
- Fixtures dir has a README instead of per-file markers (JSON cannot carry comments). `status-running.json` contains a fake peer to prove peer data is never printed.
- `findOnPath` in `install/context.ts` is now exported; `readRemoteOrigin` added there. `testContext` stubs `lsof` and points `tailscaleAppPath` at a missing path.
- The census test lives in both `packages/core/src/api/census.test.ts` (extended) and `packages/core/test/api/census.test.ts` (unchanged).
- Review fix: a missing API serve mapping fails only when `remoteOrigin` is a `.ts.net` host, warns when `remoteOrigin` is unset, and skips (with `remote.origin`) when it is another tunnel's host; the hook-port mapping and Funnel on always fail. Origin comparison is case-insensitive.
- `npm run e2e` and the gated real-claude e2e were not run (orchestrator).

## Plan Change Log

## Review Triage Log

- Medium (fixed): `remote.origin` compared case-sensitively; now lower-cases both sides.
- Medium (fixed): `remote.serve`/`remote.origin` failed whenever Tailscale ran without a mapping (AD-78); now they fail only for a `*.ts.net` remoteOrigin, warn when unset, skip for another tunnel; hook-port mapping and Funnel on always fail. Matrix tests added.
- Low (fixed): census header and `AdminCensus` doc comment name `projectNames` as the one exception to "never name values".
- Low (rejected): a timeout shares exit code -1 with not-runnable; both read as "not usable" and the doctor output is the same.

## Design Notes

- Serve JSON walk (Tailscale's `ServeConfig`): for the config and each `Foreground[*]` value:
  - collect `TCP[port].TCPForward`;
  - collect `Web[hostport].Handlers[path].Proxy`;
  - read `AllowFunnel[hostport] === true`.

  A target's port is parsed from `http(s)://host:port[/…]` or `host:port`. An API match needs a loopback host (`127.0.0.1`, `localhost`, `[::1]`), `hostport === <dnsName>:443` and path `/`. A hook match takes any host.
- Funnel text: "Funnel on" anywhere → on. "(tailnet only)" or "No serve config" → off. Otherwise drift.
- lsof: skip the header. The NAME column before ` (LISTEN)` is `addr:port`. Loopback means `127.*`, `localhost` or `[::1]`. Exit 1 with empty stdout counts as no listeners, which warns.
- Name check: normalize both sides to `[a-z0-9]`. Only names of length ≥ 3 count.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npx biome check . && npm run contract:check` -- expected: clean.
- `npx vitest run packages/cli packages/core/src/api/census.test.ts` -- expected: all pass.
- `npm test` and `npm run e2e`; once `AGENT_HUB_E2E=1 npx vitest run e2e --no-file-parallelism` -- expected: all pass.

## Auto Run Result

Status: built. Review fixes applied; merged epic-session-roster (one conflict in `docs/decisions.md`, kept both entries). build, typecheck, biome, contract:check clean. `npm test`: 1389 passed, 39 skipped, 1 flake (poller timeout process-group test failed under load, passes alone). `npm run e2e`: 25 passed. Gated `AGENT_HUB_E2E=1 vitest run e2e --no-file-parallelism`: 71 passed.
