# Spike: one session in the hub and PhpStorm, second writer (FB-7, 2026-12-03)

Goal: explain what happened in the E02 acceptance (a hub-launched session answered from PhpStorm forked, the hub warned `second_writer`, PhpStorm stopped showing new messages), find out what Claude Code and Swttch allow for sharing one session, and choose a design.

Setup: Claude Code 2.1.335, `@anthropic-ai/claude-agent-sdk@0.3.333` (root `node_modules`), Swttch 0.39.2 (installed jar `~/Library/Application Support/JetBrains/PhpStorm2026.3/plugins/swttch/lib/swttch-0.39.2.jar`; its bundled `backend/backend.mjs` was read, source paths below are the ones the bundle names). Real `claude` ran only in `/tmp/fb7-sandbox` (git repo, own CLAUDE.md), `--model haiku`, through `../e02-probe/clean-env.sh`. Model cost under $0.05. The only call made to the user's PhpStorm backends was the read-only `capabilities` (`capabilities.py`); no message was sent to, and no session started or stopped in, the user's PhpStorm.

Scripts: `probe.mjs` (A second writer on 2.1.335, B what Swttch can see of a host-held CLI, C `--bg --resume` while held, D handoff host → plugin-like CLI → host), `holder-shim.mjs` (option b prototype: an SDK host that registers as a Swttch holder and serves Swttch's control route; `selftest` and `manual` modes), `capabilities.py`. Outputs in `out/`: `probe.jsonl`, `shim-selftest.jsonl`.

## 1. What happened in the acceptance

Reconstructed from Swttch's code and reproduced on the CLI side.

1. **Before the reply PhpStorm followed the hub's session through its transcript.** For a session its backend holds no process for, Swttch polls the transcript size every 800 ms and, on growth, tells the tab to reload (`sessionTranscriptFollower.ts`: `onGrowth` → `SESSION_EXTERNALLY_CHANGED`). That is why the hub-launched session looked live in PhpStorm.
2. **Typing in PhpStorm started a second `claude` process on the same id.** `sendMessageHandler` first tries `forwardMessageToHolder` — it looks the session up in `~/.claude-code-gui/cli-registry/*.json` and forwards to that holder's control route. The hub's session host writes no registry entry, so the answer is `no_holder`. Then `ensureClaudeProcess` checks the registry again for a conflict (it refuses a second writer only when a registered holder's owner is alive), finds none and spawns `claude -p … --input-format stream-json --resume <id>` (a session opened from the list is marked spawned, so it uses `--resume`, not `--session-id`, and not `--fork-session`).
3. **The CLI does not refuse it (re-verified on 2.1.335, probe A).** `claude -p --resume <id>` against a session an SDK host holds live and idle: exit 0, same `session_id`. The host's next turn answered "ONE" only: it never saw the second writer's "TWO". The transcript file holds both turns on separate branches; `getSessionMessages` returned the host's chain only. The conversation forks silently; nothing is lost from the file, but each process continues its own branch.
4. **Why PhpStorm then stops showing new messages: plugin behaviour, caused by the fork.** Once its backend holds a process, Swttch shows that process's stdout stream and ignores transcript growth (`onGrowth` returns early when `connections.getProcess(sessionId)` is set). The hub's later turns are written on the host's branch by the host's CLI, which Swttch neither streams nor follows. So PhpStorm shows only its own branch, and the hub shows the host's branch. The hub's `second_writer` warning (HL6) was correct.

## 2. What Claude Code allows (2.1.335)

| Mechanism | One live session, two inputs? | Evidence |
|---|---|---|
| Agent SDK / `--input-format stream-json` | No. One process, one stdin owner (here the hub's host). Any second client must go through that owner. | e02-probe; `claude --help` |
| `claude -p --resume <id>` while held | Accepted and forks (see 1.3). No lock, no refusal. | probe A |
| `claude --bg --resume <id>` | Help text: "continues that session in the background under the same ID, or starts a copy and says so when the session is already running" — the CLI copies rather than shares. Probe C was refused by the workspace-trust check of the sandbox, so not observed. | `claude --help`; probe C |
| `claude attach <id>` | Only for `--bg` sessions, TTY only; the hub does not launch through `--bg` (launch-probe). Not a route for PhpStorm. | `claude --help`; launch-probe |
| `--fork-session` | Explicit copy under a new id: the opposite of sharing. | `claude --help` |
| Cross-session inbox (`messagingSocketPath`, `peerProtocol: 1`, `peerFeatures` in `~/.claude/sessions/<pid>.json`) | Delivers a peer message into a live session (launch-probe: a `SendMessage` started a turn in an idle bg session). It is a session-to-session channel with an undocumented wire format, not a second user input; not used. | probe B; launch-probe |
| Remote Control (`--remote-control`) | Shares a live session through Anthropic's relay: forbidden by AGENTS.md. | `claude --help` |

No documented multi-client attach or handoff exists for a stream-json/SDK session. Sharing is only possible by having **one holder process and routing every other client's input to it**, or by **handing the session over at a turn boundary** (stop one process, resume in the other). Probe D verified the handoff: host turn ("OK") → host ends at the turn boundary (input closed, CLI gone in <1 s) → a Swttch-style `claude -p --input-format stream-json --resume <id>` process answered "APPLE, PLUGIN" (it saw the host's turn) → a new host with `resume` listed "OK, APPLE, PLUGIN". One linear chain, same session id, `getSessionMessages` shows all three prompts.

## 3. What Swttch offers

Swttch already solves this between its own backends (one backend per IDE project window): the **CLI registry plus control route is a holder protocol**.

- **Registry entry** `~/.claude-code-gui/cli-registry/<cliPid>.json` (dir 0700, file 0600): `{pid, sessionId, workingDir, startedAt, owner: {pid, argv1}, control: {port, token}}`. An entry counts as a live holder when the CLI `pid` is alive and its `ps` args contain the session id (`cliState`), and the owner pid is alive, is not the reading backend, and its args contain `basename(owner.argv1)` (`ownerAlive`). Probe B: the hub host's CLI args contain `--session-id=<id>` (launch) and `--resume=<id>` (continue), so a hub host qualifies.
- **When a registered holder exists, a Swttch tab** (`forward-to-holder.ts`, `takeOverSession.ts`, `sessionTranscriptFollower.ts`): follows the session through its transcript; forwards a typed message as `send_message {text, attachments?, messageUuid?}`, a stop as `interrupt`, a tool answer as `answer_tool`; polls `activity` (`{activity: idle|running|awaiting, turnStartedAt, inputMode}`) to show running/idle; **refuses to start a second writer** ("Refusing to start a second writer on the same session"); and offers **"Take over" / "Take over when it ends"** (dialog "Another backend holds this session…"), which waits for `activity` idle (afterTurn), calls `release {interrupt}` and then resumes the session in its own CLI.
- If the holder's route is unreachable or answers non-2xx on a take-over, Swttch **kills the registered CLI** (`killRegisteredCli`). Orphaned entries (owner dead) are swept and their CLI killed.
- `start_session {sessionId, workingDir, text, title?, model?, effort?, permissionMode?}` starts a new CLI in the backend that receives it (that backend must be running, i.e. the PhpStorm window must exist and hold some live CLI to be found in the registry).
- `capabilities` on all three live backends (0.39.2) still lists `interrupt, send_message, answer_tool, activity, set_model, set_permission_mode, rename, start_session, await_turn_end, release` (`capabilities.py`).

`holder-shim.mjs selftest` (probe for option b): an SDK host in the sandbox wrote a registry entry, passed both Swttch liveness checks (`cliArgsHaveSession`, `ownerArgsHaveArgv1` true), served the exact requests Swttch sends — `activity` 200 idle, `send_message` 200 and the turn ran ("FORWARDED"), `await_turn_end` `ended: true`, `release` ended the host at the turn boundary and removed the entry. What PhpStorm does with it has to be checked by hand (below).

## 4. Options

| | Option | Feasibility | Cost | Risks |
|---|---|---|---|---|
| a | Hub hands a hub-held session to the plugin: stop the host at a turn boundary, the plugin resumes, the hub observes via hooks/transcript and steers through the plugin route | Verified (probe D: linear chain). Needs a trigger: the user must type in PhpStorm only *after* the host stopped, otherwise the fork happens anyway | Small in the hub (host `stop` exists); no PhpStorm-side change | Nothing stops the user typing in PhpStorm while the host still holds the session (the acceptance case). Needs the hub UI step first, every time |
| b | Plugin input routed into the hub's host: the host registers as a Swttch holder and serves Swttch's control route on 127.0.0.1 | Swttch already does this routing for its own backends; shim selftest passed on the hub side; PhpStorm side needs the manual check | One story (~200–300 lines in session-host + core wiring); reuses host commands `message`, `interrupt`, `stop`, `permission.answer` | Undocumented third-party protocol (pin to Swttch 0.39.x, check `capabilities` and fail closed); a hub bug that makes the route non-2xx on take-over gets the host's CLI killed by Swttch; the hub writes into another program's state dir. Localhost only, token-guarded: no relay, so within AGENTS.md |
| c | Hub launches through the plugin (`start_session`) | Possible only while a PhpStorm window for that project has a live backend; the hub loses its SDK host (no `canUseTool`, host-stream state, idle stop), so E02/E03 designs for hub sessions would not apply | Large: a second launch path, approvals via held hooks only | Launch depends on PhpStorm running; does not help remote/phone launches (the main use) |
| d | "Open in PhpStorm" hub action that does (a) explicitly | Same as (a); with (b) in place PhpStorm's own "Take over" does this, and the reverse ("Continue in hub") is the plugin route's `release` then `sessions.continue` | Small | Without (b) the same race as (a) |
| e | Keep as is, clearer warning | Trivial | Tiny | Does not meet the user's goal; fork still happens |

## 5. Recommendation

Adopt **(b)**, which also gives **(a)/(d)** for free: the hub's session host registers itself in Swttch's CLI registry and answers Swttch's control route. PhpStorm then shows a hub-held session live, sends typed messages and stops to the hub's host instead of starting a second writer, and its built-in "Take over" moves the session to PhpStorm cleanly at a turn boundary (the host ends on `release`, PhpStorm resumes, the hub keeps observing through hooks and the transcript and steers through the plugin route as for any plugin session). The reverse direction (a plugin-held session continued in the hub) uses the plugin route's `release` and then `sessions.continue`; this reverses AD-42's "`release` is not used in the MVP" and needs the user's approval. Keep the `second_writer` warning for terminals and the `air-plugin`, which do not read the registry.

Smallest next story (after the manual check passes): **"Session host announces itself to Swttch"** — on `ready` the host writes `~/.claude-code-gui/cli-registry/<claudePid>.json` (owner = host pid and its `argv[1]`, control = 127.0.0.1 port + random token) and serves `capabilities`, `activity`, `send_message` (→ host `message`, 409 while a turn runs), `interrupt`, `await_turn_end` and `release` (→ host `stop` at the turn boundary, `interrupt` honoured); removes the entry on every exit path; off by a config switch; only when Swttch is installed and its `capabilities` reply matches the pinned list. Out of scope for that story: `answer_tool` (approvals stay in the hub), `set_model`/`set_permission_mode`/`rename` (answer 400), hub-side "Continue in hub" via `release`. Tests: route contract (bodies, 401 on a bad token, 404 for another session), entry lifecycle (written after `ready`, removed on stop/crash restart), and the existing e2e holder transitions (host → plugin after take-over).

## Manual checks for the user (PhpStorm, ~5 min)

Run from this repo: `cd spikes/fb7-probe && ../e02-probe/clean-env.sh node holder-shim.mjs manual`. It prints the sandbox session id and holds it; Ctrl-C ends it and removes the registry entry.

1. In PhpStorm open `/tmp/fb7-sandbox` as a project (File → Open), open the Swttch panel and pick the session the shim printed (first message "Reply with the single word READY"). Expect: the conversation is shown, and the tab says another backend holds it (not a normal composer).
2. Type "Reply with the single word PHPSTORM. Do not use tools." Expect: the reply appears in PhpStorm; `out/shim-manual.jsonl` shows `route.call send_message`; no second `claude` process for the session (`ps -axo pid,args | grep <session id>` shows one CLI).
3. Use "Take over" (or "Take over when it ends"). Expect: `route.call release` and `shutdown` in the log, the shim exits, PhpStorm continues the session in its own CLI with the full history.
4. Note anything shown differently from a normal Swttch session (state badge, stop button, errors) and tell the orchestrator.

## Manual check result (2026-12-06, user in PhpStorm)

Shim run `out/shim-manual.jsonl` (session `d66c93e0…`, sandbox `/tmp/fb7-sandbox`):

1. **Passed.** Swttch found the registry entry and showed the session as held by another backend; it polled `activity` about every 0.8 s while the session was open (387 calls in ~5 min).
2. **Not applicable.** For a session held by another backend, Swttch shows no composer, only "Take over"; PhpStorm never called `send_message`. Typed messages therefore never reach a second writer: the user takes over first. `send_message` stays in the route for protocol parity but is unverified from the UI.
3. **Passed.** "Take over" called `release`; the shim shut down and removed its entry; PhpStorm resumed the session in its own CLI (`claude -p … --resume d66c93e0…`), one CLI for the session, no fork.

## Not verified here

- The PhpStorm side of option (b) (the manual checks above).
- `answer_tool` routing into the host's `canUseTool` and whether PhpStorm shows a pending prompt for a session held elsewhere.
- `claude --bg --resume` on a held session (blocked by workspace trust in the sandbox).
- Which branch `getSessionMessages` shows after a fork when the second writer wrote last.
- The `inputMode` value Swttch expects in `activity` (it reuses it for the CLI it starts on take-over; the shim answers `default`, Swttch's own sessions report e.g. `auto`).

## Built (2026-12-06)

The host story is built from this shim: `packages/session-host/src/swttch-holder.ts` (route and entry), gate and pin in the core (`swttchHolder` in the host spec, `SwttchRegistry.holderPinned`). Decisions: `docs/decisions.md` "FB-7 holder built". Harness check: `e2e/src/swttch-holder.e2e.test.ts` acts as Swttch against a real host (`activity`, `send_message`, `await_turn_end`, `release`). Status: built, awaiting acceptance.

Part 2 built (2026-12-07): "Continue in hub" for a PhpStorm-held session. `sessions.continue` takes `takeOver: true`; the core asks the plugin route `activity` (idle) and `release {interrupt:false}` (30 s), waits up to 15 s for the plugin's CLI to exit and its entry to go, then continues as usual. `steer.takeOver` tells clients when to offer it. Reused codes `channel_busy`, `unsupported`, `channel_failed`; dead-PID roster fallback after 3 s; no kill. Harness check: `e2e/src/continue-in-hub.e2e.test.ts` (fake 0.39.4 backend with a real `claude` standing in for PhpStorm's CLI). Not verified against the real PhpStorm. Decisions: `docs/decisions.md` "FB-7 part 2 built". Status: built, awaiting acceptance.
