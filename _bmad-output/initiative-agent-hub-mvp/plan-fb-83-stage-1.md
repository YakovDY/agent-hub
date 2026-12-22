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
- Pair requests: `POST /api/v1/pair/requests {name, publicKey, role: "core", commit}` to `{requestId, nonce, expiresAt}`; `POST /pair/requests/{id}/reveal {clientNonce}` to `{status}`; `POST /pair/requests/{id}/status {clientNonce}` to `{status: pending | accepted | declined | expired, device?}`. `commit` is SHA-256 of `clientNonce`. Both sides compute the same six digits from the key thumbprint, `clientNonce` and `nonce` (`pairRequestCode()` in the contract). The code is never sent. The order commit, nonce, reveal stops a computer in the middle from choosing values that give an equal code.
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

## R7a — web

The label and states of section 1, the "Машини" card with pairing, the confirmation dialog on the other hub, "Доступ з інших комп'ютерів" (`remote.enable`). Phone and desktop.
