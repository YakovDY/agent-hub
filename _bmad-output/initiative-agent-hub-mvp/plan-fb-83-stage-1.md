# FB-83 with FB-99, first stage: story plans

Design: `design-fb-83-several-cores.md` (AD-119 to AD-125, accepted 2026-12-19). Stage 1 is R1, R2, R3, R4 and the label part of R7; R5, R6, R8 and the rest of R7 wait for the user's word. This file records what the design left open or what has changed since. Where the two differ, this file wins.

## Probes, 2026-12-22

| Question (design section 10) | Result |
|---|---|
| Node WebSocket against `tailscale serve` | Works with Node's global `WebSocket` on the main thread and in a worker, with or without `Origin`; close codes arrive (4401). No `ws` dependency needed. `/api/meta` through the tunnel on the same Mac: 1.8 ms on average, 8 MiB in 92 ms |
| A peer that freezes (sleeping PC) | Nothing closes: `readyState` stays 1, requests hang. Only our own ping and a request timeout notice it. After a thaw the same socket goes on |
| A dead core behind a living tunnel | the socket closes with 1006 at once, HTTP gives 502 |
| Turning `tailscale serve` on and off from a program | `serve --bg --https=<port> http://127.0.0.1:<port>` takes 0.1 s, `--https=<port> off` restores the configuration byte for byte; other ports are not touched |
| Finding hubs in the tailnet | `tailscale status --json` gives `Peer[]` with `UserID`, `OS`, `Online`, `DNSName`; a computer with no hub on the port does not answer, so each question needs a limit (2.5 s) |
| A certificate of our own (WireGuard) | `NODE_EXTRA_CA_CERTS` in the core's environment also counts in a worker; without it `DEPTH_ZERO_SELF_SIGNED_CERT` |
| `tailscale serve` on Windows and from WSL | not provable without the PC: on the check list |

## What is already built since the design

- FB-49 P12: attention, subagents and turns of any plugin reach the hub. R1 shrinks to the on-demand detail and the subagent report.
- FB-49 P14: history, commands and models already go to a named provider. R3 only has to choose the owner.

## Decisions of this plan

1. **The machine record is the switch, not `config.json`.** One file per machine, `~/.agent-hub/machines/<id>.json` (0600, access list on Windows): `{version, id, label, origin, deviceId, privateKeyJwk, coreId, addedAt}`. The core starts one instance of `@agent-hub/provider-remote-core` per file. No `#instance` syntax in `providers`, no rewriting of the user's config, and adding or removing works while the core runs (FB-99: no restart).
2. **Pairing with a matching code (FB-99).** The main core asks, the other hub's page confirms. No code is typed and no link is carried. A link from "Спарити інший пристрій" stays as the second way.
3. **Discovery asks only computers of the same Tailscale user that are online and not phones**, only while the dialog is open, only `GET /api/meta` on ports 47843 to 47846, 2.5 s each. Nothing is stored and nothing leaves the tailnet.
4. **The hub turns on its own address** (`remote.enable`): free HTTPS port from 47843 up, written to `remoteOrigin` and applied without a restart. Never Funnel.

## R1 — requests with detail on demand, subagents by report

Contract v2 (additive):
- `attention.open`: `detail` optional, `onDemand: true`; exactly one of the two. New op `attention.detail {key, rev?}` to `{detail}` or `{gone: true}`, 10 s. Content identity of an on-demand request is `rev` (required with `onDemand`).
- Event `subagent.report {sessionId, summaries[], complete}`: finished verdicts of another watchdog (the fields of the v1 `SubagentSummary` without ids the core adds). Capability `subagents.reported: true`; exclusive with `subagents.watchdog`.
- Ops `subagent.ask {sessionId, agentId}` and `subagent.falseAlarm {sessionId, agentId, episodeId, value}`.

Core:
- The store writes neither `detail_json` nor `input_json` for an on-demand row, and no title or tool input anywhere else. `GET /attention/{id}` and the answer path (suggestion and question checks) ask the plugin; the answer is held in memory for that request only, never cached between requests. A detail that does not come in time gives 503 on read and refuses the answer; the request stays open. The existing rules on claims, `rev` and reopening stay.
- Reported subagents are kept in memory, shown through the same `WatchdogApi` (counts, summaries, `subagent.updated`), never clocked, never asked automatically, never written to `watchdog_events` or the metrics.
- The reference plugin does both, so `providers.e2e` proves them.

Proof: existing E03 and E04 unit tests unchanged; a test that greps the whole database file for the text of an on-demand request finds nothing; a race test (answer while the detail is being read and the request is replaced under the same key delivers nothing).

## R2a — being a machine

Contract v1 (additive, first commit of the branch, so R2b and the web can start):
- `Device.role: "person" | "core"` (absent means person), `PairRequest.role`.
- `Meta.features: string[]` with `core-link-1`, `Meta.os` (`macos | windows | linux | wsl`), `Snapshot.core.coreId` (`core_` + ULID, minted once, kept in the `meta` table).
- `Session.lastTurnEndAt`; `GET /sessions/{id}/conversation?after=` (exclusive with `before`; same rules as the v2 op, `reset` included); note command `sessions.markSeen` stays as it is.
- Pair requests: `POST /api/v1/pair/requests {name, publicKey, role: "core", commit}` to `{requestId, nonceCommit, expiresAt}`; `POST /pair/requests/{id}/reveal {clientNonce}` to `{status, nonce}`; `POST /pair/requests/{id}/status {clientNonce}` to `{status: pending | accepted | declined | expired, device?}`. `commit` is SHA-256 of `clientNonce`. Both sides compute the same six digits from the key thumbprint, `clientNonce` and `nonce` (`pairRequestCode()` in the contract). The code is never sent. Both sides commit first (`nonceCommit` is SHA-256 of `nonce`), so a computer in the middle can neither choose values that give an equal code nor drop, unseen, the tries whose code does not fit (changed after the R2a review).
- For a person's device: `GET /api/v1/pair/requests`, event `pairRequests.changed`, command `devices.answerPairRequest {requestId, accept}`.
- `GET /api/v1/remote` and commands `remote.enable`, `remote.disable` (person, and only from a loopback origin).

Core:
- Migration 0028: `devices.role TEXT NOT NULL DEFAULT 'person'`.
- **The allowlist is one table and denies by default** (AD-121): every token route goes through `requireToken`, which knows the route pattern and the role. A `core` device gets the reads the plugin needs (snapshot, events, conversation, outline, traces, history, commands, models, launch description, usage, context, attention detail), the commands of the design's list, and `devices.revoke` for itself only. A test walks every registered route and fails for a new one nobody decided on.
- **Depth one** (AD-125): snapshot, events, history and every read by id leave out sessions, projects, attention, subagents and providers that belong to a provider with `machine`. In stage 1 nothing carries `machine` before R2b, so the filter takes a predicate `isForeign(provider | sessionId | projectId)` that R3 fills for projects.
- Pair requests live in memory: 5 minutes, at most 3 open, own rate bucket, refused when no person's device was ever paired. Nothing shows until the reveal arrives.
- `remoteOrigin` becomes a value that can change while the core runs (host guard, `/api/meta`, pairing codes, monitor). `remote.enable` reads `serve status --json`, takes the first free port of 47843 to 47852, refuses when Funnel is on for it, runs the one allowed command, checks the result, and then writes `config.json` (atomic, other keys untouched). `remote.disable` turns off only the port this hub took. Reasons are codes with a fix in words: no Tailscale, not signed in, HTTPS not enabled in the tailnet (with the link Tailscale prints), operator rights on Linux.

## R2b — the link

- Package `packages/provider-remote-core` (`agentHub: {firstParty, transport: "worker", machine: true, ownsProjects: true}`; the last two count only for a first-party package). Imports only the contract and the platform package.
- `link.ts`: meta and feature check, sign-in (same steps as `scripts/guard/lib/hub.mjs`), snapshot, socket with `resume`, app-level ping every 15 s with a 10 s limit, 30 s grace, backoff 1, 2, 5, 10, 30 s, at once on `reconcile {wake}`; 4401 signs in again silently, 4403 and `device_unknown` mean `unpaired`; clock offset. Redirects refused, `https:` only except loopback. It holds the remote state as a plain mirror; R3 turns it into events. Tested against a fake server.
- Event `link.changed {link, since, lastSeenAt, version, os}` and `ProviderInfo.machine {label, link, since, lastSeenAt, version, os}`.
- Runtime: `addInstance({specifier, instance, options})` and `removeInstance(id)` while the core runs. A worker of a machine is never switched off for good by a crash loop without a way back: "Підключити знову" starts it again.
- `domain/machines.ts` and `api/machines-routes.ts` (person only): `GET /machines`, `GET /machines/discover`, commands `machines.pair {origin | link, label?}`, `machines.cancelPairing`, `machines.rename`, `machines.reconnect`, `machines.remove`; event `machines.changed`. A machine whose `coreId` is ours or already known is refused. Remove revokes our device there when it can be reached, and says so when not.

## R3 — foreign projects and sessions

**The type carries the rule (AD-119).** `ProjectRow.rootPath: string` becomes `root: {kind: "local", path} | {kind: "foreign", owner, remoteId, path}`, so every reader has to decide and the compiler lists the places. Only `localRoot(row)` gives a path to code that touches the disk, compares roots or starts an agent. A unit test fails for a new use of `kind: "foreign"` paths in `domain/{membership,folders,folders-run,projects,artifacts,uploads}` and of `CLAUDE_PROVIDER` outside an allowed list.

- **Store.** Migration 0029: `projects.owner TEXT NULL`, `projects.remote_id TEXT NULL`, unique index on `(owner, remote_id)` where owner is set. `root_path` of a foreign project is `@<owner>:<path>` (no table rebuild, unique as today); the wire has the plain path and `Project.provider`. A downgraded core sees a path that is absolute on no OS: covered by a test on the previous release's rules (`admit`, `rootConflict`, launch).
- **Contract v2.** Event `projects.report {projects: [{remoteId, root, name, color, shape, ignoredFolders, active}], complete}`, only from a package with `ownsProjects`. `session.upsert` gains `projectRemoteId` and `relativeCwd`, both only from such a package. It carries the remote id, not the root: two projects of one machine can never be mixed up by path rules.
- **First sight.** Name from the machine. Colour and shape from the local project of the same folder name or project name, else the machine's own (answer 2). Later changes there do not overwrite what the user set here. A project missing from a `complete` report is deleted here with its sessions; not while the machine is offline.
- **Placing a session.** `Roster.upsert` asks `Membership` only for local providers. A machine's session goes to `(owner, projectRemoteId)`, no `realpath`, no `admit`, `relativeCwd` as reported. A session whose project is unknown waits for the next report and is dropped with one log line.
- **Owner routing.** `ownerOf(projectId)` is null for local and the machine's id otherwise. `projectInfos` for each plugin holds local projects for local plugins and nothing for a machine. Launch candidates, commands, models, history, `folderTrust` and markers go to the owner only; a named provider that is not the owner is refused (`provider_unavailable`). A local project never offers a machine. An unknown session id goes by its prefix, never to Claude when the prefix names a machine.
- **Refused for a foreign project:** `projects.remove`, changing the ignored folders, uploads (R6), sharing a file by path. Name, colour, shape, active, sweep and grouping work.
- **The plugin** turns the mirror into `projects.report` and `session.batch`: latest state per session, one batch per 250 ms, at most 40 per 10 s, cut at 500 items and 200 KiB; first and catch-up batches `sampled: false`; ids `<uuid>` or `p.<provider>.<id>`, at most 90 characters; times shifted by the clock offset; sessions with a foreign provider there are skipped. Capabilities: only what stage 1 offers. `steer` all false with the reason `machine_read_only` (R5 lifts it).
- **Offline.** After the 30 s grace all sessions of the machine go `asleep` in one batch and `Roster.sweepAsleep` skips projects whose machine is not online. On return the true states and times come back. A session that disappeared meanwhile ends.
- **Seen and removed.** A `seen` mark and a removal are the main core's own; the seen mark is passed on (`sessions.markSeen`, best effort). A removal by the user there removes here.
- **Depth one.** The predicate of R2a now covers projects and sessions of a machine.

Proof: `e2e/src/machines.e2e.test.ts` starts two real cores on this Mac (own homes and ports, the reference plugin's fake agent on B, no real `claude`): pair through the API with the matching code, see projects and sessions, the same path registered on both (a spy on file calls in a unit test, in e2e a folder that exists only as text), `C:\\` roots, kill and restart B, revoke on B, both paired both ways without an echo, 500 sessions, remove.

## R4 — reading and answering

- The plugin answers `conversation.page` (also `after`, traces), `conversation.outline`, `conversation.watch` (at most 4 subscriptions on the socket, the rest by the hub's 5 s poll), `history.list`, `commands.list`, `models.list`, `launch.describe` (available: false, `machine_read_only`), `usage.refresh`, `session.contextDetail`, `reconcile`. Results pass through; ids inside items (sub-session ids, upload ids) are mapped the same way as in R3. Error codes of the other core map to the plugin codes; a lost link is `busy` with `machine_offline`.
- **Attention.** Open requests come `onDemand` with `rev` = remote id plus its `openedAt`; `key` = the remote attention id. `attention.detail` reads `GET /attention/{id}`. `attention.answer` passes the answer on with a `commandId` made from the request id and the answer, so a repeat is the same command; 409 `already_resolved` is `gone`; no answer within the limit is `failed: unknown_outcome` and the request stays open until the other core says what happened. Never queued.
- **Offline requests stay** (design section 1): not answerable, code `machine_offline`, outside the badge and push. The rule "session not live ends its requests" (P12) does not apply while the machine is offline. After the return each is answerable again or resolved as the snapshot and `GET /attention/{id}` say.
- **Subagents** by `subagent.report`; `ask` and `falseAlarm` pass on.
- Artifacts and uploads: counts and names of files are not sent in stage 1 (R6). Attachments in conversation items stay as chips without content.
- Content check: after a run with a marker text in prompts, answers, tool input and a request, the marker is nowhere in A's home, database, WAL or logs.

## R7a — web

- **Label:** `Shop · ПК` in the group header (sidebar and `/m/`), chat header, attention card, project list in the settings, meadow hover. Nowhere while there is no machine. Muted, never cut before the project name's own rule (names in full).
- **States** of section 1 once at the group header: nothing for `online` and the first 30 s; `не в мережі з 14:05`; `оновіть хаб на ПК`; `оновіть хаб тут`; `доступ відкликано`.
- **Machine projects** offer no launch in stage 1 and say so in one line; the composer is replaced by the same line. Settings that belong to the machine are read-only.
- **`Налаштування → Комп'ютери`** (the user's words of FB-99: "Машини → Додати комп'ютер"): list with state, version and last seen, a row menu with rename, connect again, disconnect. "Додати комп'ютер" opens a dialog: hubs found in the tailnet, computers without a hub in a muted list with what to do there, a field for a link. One press starts pairing and shows six digits and "Підтвердьте цей самий код у хабі на <name>".
- **On the other hub** the request opens a dialog on every page: name, the digits, "Дозволити" and "Відхилити", focus on neither.
- **"Доступ з інших комп'ютерів"** in the same card: off, turning on, on with the address, or the reason and its fix.
- Row actions in menus (user's rule on uncluttered screens); 320 and 390 px; render tests; one look in a real browser on two cores.
