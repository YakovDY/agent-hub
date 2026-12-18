# Environment

Observed on this Mac on 2026-12-01. Re-check versions before relying on them.

- macOS, Claude Code CLI 2.1.333 at `~/.local/bin/claude`, Claude Max subscription.
- Toolchain available: git, uv, node (via nvm), docker, tmux.
- PhpStorm 2026.3 with the "Claude Code with GUI" plugin (`claude-code-gui` 0.39.2; 0.39.1 also supported). Its Node backend spawns one headless CLI process per chat: `claude -p --output-format stream-json --input-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --session-id <uuid>`. Permission prompts are answered by the plugin over stdio.
- The plugin is third-party (JetBrains Marketplace 30313, renamed **Swttch**, source github.com/Swttch/swttch), not Anthropic's "Claude Code [Beta]". It writes one registry file per live CLI at `~/.claude-code-gui/cli-registry/<pid>.json` (`pid`, `sessionId`, `workingDir`, `startedAt`, `owner.pid`, `control.port`, `control.token`) and serves an undocumented localhost control route `POST /internal/session-control` (header `x-ccg-token`). Never start a second `claude --resume` on a session the plugin holds — only its owning backend may write to the CLI's stdin.
- Never enable the plugin's remote access: it uses a Cloudflare quick tunnel (`*.trycloudflare.com`), which violates G2 in `docs/requirements.md`.
- Those plugin sessions appear in `claude agents --json` as `kind: "interactive"` with `status` busy/idle, and each has a `~/.claude/sessions/<pid>.json` file.
- PhpStorm also runs JetBrains' `air-plugin`, which can start its own `claude --resume <id> --settings <generated hooks file>` processes.
- Sessions the plugin spawns run with `CLAUDE_CODE_ENTRYPOINT=swttch-jetbrains`, `TERM=dumb`, `CI=true`, and an inbox socket at `/tmp/cc-socks/<pid>.sock`.
- `claude agents --json` (2.1.333) rows: `cwd`, `kind`, `name`, `pid`, `sessionId`, `startedAt`, `status`, `waitingFor`; background rows add `id` and `state`. One call costs ~0.13 s CPU.
- `claude --bg` hands the session to a pre-warmed `claude bg-spare` daemon process, which ignores `--settings`.
- Tailscale 1.106.4 (Standalone app) runs on the Mac, the Android phone and a Windows PC (2026-12-06). The hub is shared in the tailnet only, on HTTPS port **47843**: `tailscale serve --bg --https=47843 http://127.0.0.1:47800`, `remoteOrigin` = `https://<name>.<tailnet>.ts.net:47843`. Port 443 stays free for DDEV and other local dev servers (2026-12-08). Funnel is off (tailnet policy has no `funnel` attribute). WireGuard is not installed.
- The Claude Code auto-mode classifier refuses agent edits to `~/.claude/settings.json`; the user runs or approves those steps. It refused a plugin-route `send_message` in the launch probe, but allowed one to agent-hub's own PhpStorm session in the e02-probe after the user's approval (UQ-4).
- Sessions the Agent SDK starts (`query()`) run the installed CLI as `claude --output-format stream-json --input-format stream-json --permission-prompt-tool=stdio …` with `CLAUDE_CODE_ENTRYPOINT=sdk-ts`, appear in `claude agents --json` as `kind: interactive` with a random per-process `name`, and inherit the parent's `CLAUDE_CODE_*` variables unless the host strips them (`spikes/e02-probe/README.md`).
- **Session guard for unattended runs** (`scripts/guard/guard.mjs`, replaces `scripts/overnight/overnight.py`, 2026-12-18; plain Node, `node:*` only, nothing from `packages/*` or `dist`). A detached process, one per state dir `~/.agent-hub-guard/` (dir 0700, files 0600; `AGENT_HUB_GUARD_HOME` overrides), kept awake with `caffeinate -ims -w <pid>`. It starts the sessions again when the five-hour window resets (reset + 60 s, confirmed by a fresh probe, on every reset of the run), wakes a session that has been idle `--stall-minutes` (default 15, backoff, given up after 3 wakes with no activity), and enforces the stop conditions. It acts only through the hub's API on 127.0.0.1 (port from `~/.agent-hub/config.json`, default 47800): `sessions.sendMessage` to a live idle session, `sessions.continue` (never `takeOver`) to an asleep or ended one; working or waiting sessions are left alone. Never `claude --resume`.
  - **Pair once**: create a code in the hub settings (or `agent-hub pair` in a terminal; the guard never mints one), then `node scripts/guard/guard.mjs pair <CODE>`. `start` refuses until paired.
  - **Start** (at least one of `--until`, `--weekly-cap`, `--max-wakes`, `--stop-when` is required; `--session` repeats, default `$CLAUDE_CODE_SESSION_ID`): `node scripts/guard/guard.mjs start --until "2026-12-19 09:00" --weekly-cap 40% --session-floor 30%`, or `start --session <id> --session <id> --max-wakes 10 --stop-when "test -f /tmp/halt"`. `--session-floor` is the old rule (stop when the window resets after `--until` with that much or less left; needs `--until`; no default). `--stop-when` runs a shell command (30 s timeout), exit 0 means stop. `--prompt-file` appends your text to every wake; `--permission-mode` goes to `continue` only when given.
  - **Stops** on any condition, on a weekly limit that is exhausted, or when every session is done: writes `STOP` (JSON with the reason), sends one wrap-up message to each live session, notifies, releases caffeinate, exits. Asleep sessions are not continued to wrap up; sessions are never killed. Unknown usage never counts as permission: the last good sample is kept, probes retry, and nothing is woken once usage has been unknown for 30 minutes.
  - **Commands**: `status`, `check` (CONTINUE / PAUSE / STOP, exit 0 / 4 / 3), `usage [--fresh]` (haiku one-turn probe, at most every 10 minutes), `add-session <id>`, `done [--session id]` (the agent calls it when its work is finished: the guard stops waking that session and exits when none is left), `stop` (wraps up first), `logs [-n N]`. Logs hold ids, codes and times only. Usage comes from the `rate_limit_event` of the probe (reading the OAuth credentials directly is refused by the auto-mode classifier).
  - Tests: `npx vitest run scripts/guard` (fake clock and fake hub); with `AGENT_HUB_E2E=1` it also runs `scripts/guard/test/guard.integration.test.mjs` against a throwaway dev core with the reference provider's fake agent (about 60 s, no real `claude`).

## Running the real-`claude` e2e suites (FB-35, 2026-12-10)

Needs `npm run build` first (the dev core serves the built web client and the session host from `dist/`), and `AGENT_HUB_E2E=1` (the npm scripts set it). Never two real-`claude` runs at once (check `pgrep -fl "e2e/src/run|vitest run e2e"`), and never edit tracked files while one runs (the gate checks `git status` is unchanged).

- **Model.** Every `claude` the e2e starts runs on haiku: `cleanClaudeEnv()` (`e2e/src/support/paths.ts`) sets `ANTHROPIC_MODEL` for the harness, the gate runner and every dev core (which passes it on to the agents it launches and continues). `AGENT_HUB_E2E_MODEL=<model>` changes it for a whole run; a test that needs another model passes `--model` itself (none does today). The harness also passes `--max-turns 30` as a runaway guard (`HarnessOptions.maxTurns`; `0` for no cap).
- **Whole gate** (`npm run e2e`): E01 14 steps, E02 11, E03 11, E04 9, E06 9, each group on its own core. `npm run e2e -- --only E01,E04` (or `AGENT_HUB_E2E_ONLY`) runs only those groups, in gate order.
- **Vitest e2e** (`AGENT_HUB_E2E=1 npx vitest run e2e/src`): every file has its own `sandbox/e2e/<name>` folder, core home (`mkdtemp`), claimed ports and harness settings name, so files run in parallel; see `docs/decisions.md` (2026-12-10, FB-35) for what stays serial.
- **By change** (`npm run e2e:changed`): maps the changed paths (merge-base with `main` to the working tree; `HEAD~1` on `main`; `--since <rev>`; `--dry-run` prints the plan only; `--paths a,b` plans for given paths) to the gate groups and vitest files that can notice them, runs the gate groups first, then the files. The map lives in `e2e/src/select-map.ts` (first matching rule wins; an unmapped path or a shared building block selects everything):

| Changed path | Gate groups | Vitest e2e files |
|---|---|---|
| `packages/web/`, `packages/cli/`, `docs/`, `spikes/`, `_bmad*`, `*.md`, unit-test files, fixtures | none | none |
| hook shim, `packages/provider-claude/src/hook-ingress/`, `e2e/src/support/hook-settings.ts` | E01, E03 | hooks, held-hook, attention, question, restart-attention, recovery, metrics, subagents, tty-hold |
| `packages/provider-claude/src/attention/`, `control/approval-responder`, `api/attention-*` | E03 | attention, held-hook, question, restart-attention, tty-hold |
| `packages/provider-claude/src/watchdog/`, `api/watchdog-*` | E04 | watchdog, subagents |
| `packages/session-host/`, `host-link/`, `control/`, `swttch/`, session and steer commands | E02 | launch, continue, continue-in-hub, outlive, conversation, swttch, swttch-holder, attention, uploads |
| `packages/provider-claude/src/transcript/`, conversation and history domain and routes | E02 | conversation, history, subagents |
| upload store, routes and delivery (`domain/uploads`, `upload-files`, `attachments`, `api/upload-routes`, `store/uploads`, `transcript/attachments`) | E02 | uploads, conversation, launch |
| roster reducer, `sessions`, `sink`, `signals`, `process-probe`, `agents-poller/`, membership, projects | E01, E04 | roster, history, recovery, metrics, swttch |
| `packages/provider-claude/src/commands/` | none | commands-listing |
| `packages/mcp-share/`, artifact routes, domain and store | none | share |
| auth, devices, host guard, push routes and service, `store/devices`, TLS proxy and fake push | E06 | remote, push |
| metrics domain and route | none | metrics |
| provider runtime, gateway and worker entry (`providers/runtime/`, `gateway`, `plugin-worker`), `packages/contract/src/provider/`, `examples/provider-reference/` | none | providers (no real `claude`: a fake agent) |
| generic attention domain (`domain/attention`) | E03 | providers, attention, held-hook, question, restart-attention, tty-hold |
| a changed `e2e/src/<name>.e2e.test.ts`, `run-eNN.ts`, `run.ts` or `gate/` | the group it belongs to | that file |
| anything else (contract, core wiring, store, `package.json`, harness) | all | all |

Token and turn numbers: `AGENT_HUB_E2E_USAGE_FILE=<file>` makes the harness append one JSON line per `result` message (tokens, cost, turns); `node e2e/src/support/usage.ts <file>` sums them, and the gate prints the sum when the variable is set. Sessions a hub core launches report only to the core; for those, sum the `usage` of the sandbox transcripts under `~/.claude/projects/`.

## Memory check (FB-46 S4, 2026-12-16)

`npm run memory` (needs `npm run build` first, macOS, Google Chrome or Chromium; a manual and epic-gate check, not part of `npm test` or the e2e gate). It starts a throwaway dev core (temp home, claimed port, `AGENT_HUB_DEV=1`) with the reference provider's fake agent (no real `claude`), seeds fake sessions, opens the built client in its own Chrome `--app` window (fresh temp profile, 1600x1000; your Chrome and profile are not touched), pairs it, waits 25 s for the meadow to settle and sums `phys_footprint` (`footprint`, Activity Monitor's Memory) over every process of that Chrome. Two scenarios, each with the meadow on and off (the `meadowOn` device setting): `typical` (4 sessions, 4 projects) and `busy` (30 sessions, 12 projects). About 3 minutes; a Chrome window opens and closes four times. Take the shared lock when e2e may run (`mkdir ~/Library/Logs/agent-hub-overnight/e2e.lock`).

- **Options** (after `--`): `--settle <s>`, `--scenario typical,busy`, `--headless`, `--chrome <path>` (or `AGENT_HUB_CHROME`), `--json`. Exit 0 within limits, 1 a limit exceeded, 2 error, 77 skipped (no Chrome or not macOS).
- **Limits** live in `e2e/src/memory/limits.json`: per scenario the largest total with the meadow on, with it off, and the largest on-minus-off difference (the meadow's own share), in MB. To update after a deliberate change (a meadow diet lowers them; a feature raises the floor): run `npm run memory` twice on an idle Mac, take the worst total per cell, add about 15% and round up to 10, edit the file, and add a dated line to `docs/decisions.md`. Never raise a limit just to pass without saying why.
- **Reading the numbers:** the table splits browser, GPU and renderer processes; the GPU process carries the meadow's atlases (about 280 MB on, 50 off).

## Uploads (FB-62, 2026-12-14)

Files the user attaches in the hub (composer, launch form, phone) are kept on this Mac only, never sent to a third party.

- **Folder:** `~/.agent-hub/uploads/` (mode 0700; `AGENT_HUB_HOME` moves it). One folder per session id (`<sessionId>/`, the session's added directory, so the agent reads its files with no permission card in a hub-hosted session) and `staged/` for launch-form uploads not yet bound. Files are `<ulid>-<safe name>` (0600).
- **Limits:** 200 MB per video, 50 MB per other file, at most 10 files and 300 MB per message, 2 GB for the folder, a 5 GB free-disk floor, 3 uploads in flight per device. Lifetime 12 h from upload; a sweep runs at core start and every 10 minutes and deletes expired files (the chat then shows the chip as expired).
- **Config (`~/.agent-hub/config.json`, lower only, never above these limits):** `uploads.ttlHours` (default and maximum 12; fractions allowed) and `uploads.maxTotalBytes` (default and maximum 2 GiB).
- **API:** `POST /api/v1/uploads[?sessionId=]` (raw body, `X-Upload-Name` percent-encoded), `DELETE /api/v1/uploads/:id` (not after the file was sent), `GET /api/v1/uploads/:id/content` (images only); the commands `sessions.launch`, `sessions.sendMessage` and `sessions.continue` take `attachments`.
- **Logs:** no file name or content is logged (ids, kinds, sizes and outcomes only); `e2e/src/uploads.e2e.test.ts` checks this against the real core log.
- **E2e:** `AGENT_HUB_E2E=1 npx vitest run e2e/src/uploads.e2e.test.ts` (real `claude`, haiku, 2 turns, about 12 s): launch with a text file and a PNG, a second file sent with a message, no approval card, chips on hub-origin messages, delete rules, sweep with a lowered `ttlHours`.
