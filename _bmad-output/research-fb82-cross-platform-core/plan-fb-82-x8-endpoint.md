---
title: 'FB-82 X8: Endpoint, named pipes with a token handshake'
type: feature
ticket: ''
created: '2026-12-18'
status: built
baseline_revision: '30dacd8190d9f31d9d1cebc65d2f63790858f4b8'
route: 'full'
route_source: 'pinned'
risk: 'high'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick', 'quick']
review_loop_iteration: 0
followup_review_recommended: false
context: ['{project-root}/AGENTS.md']
warnings: [oversized]
deferred:
  - summary: >-
      On win32 the host record is the session's lock but reaches disk up to 25 ms late, and a refused or failed write is only logged.
    evidence: |-
      provider runtime queueStorage/flushStorage (STORAGE_FLUSH_MS, provider_storage_refused, provider_storage_failed); the launcher cannot see either. Needs an acknowledged storage.put in the plugin contract.
    location: >-
      packages/core/src/providers/runtime/runtime.ts
    severity: medium
---

<intent-contract>

## Intent

**Problem:** The admin socket and the session-host sockets are raw Unix socket paths whose access control is mode 0600, and hosts are found by listing `*.sock`. Windows has named pipes without mode bits, readable by Everyone and open to remote clients, so nothing there proves who is on either end.

**Approach:** `packages/platform/src/ipc.ts`: one `Ipc` object per OS. POSIX: the same Unix sockets as today. win32: a named pipe with a random name and a mutual HMAC handshake before any application byte. Core, CLI, session host, Claude plugin and test helpers go through it.

## Boundaries & Constraints

**Always:**
- POSIX behaviour is identical: same files, modes, error codes, timing, frames; no token asked on the transport, no new file, no new spec key, no early host record. An older CLI, core or host keeps working in both directions.
- On win32 no application byte is sent or delivered, in either direction, before both sides proved the token. Every admin route, `shutdown` included, sits behind that.
- The token is never sent by the handshake. Proofs bind the role, the pipe name and both nonces. Proofs are compared with `timingSafeEqual`.
- `packages/platform` imports node built-ins only. Nothing logs a token, nonce, proof or pipe name.
- Every win32 branch is injectable and is tested on macOS over Unix sockets through the `dial` seam; on a real win32 the same tests use real pipes.

**Never:** the service manager (X9), doctor per OS and `icacls` (X10), the Windows e2e (X11), `docs/backlog.md`, `docs/pause-status.md`, a new npm package, a change of the host protocol version, `git stash`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Both hold the token | connect to a pipe | `onReady` on the client, `onConnection` on the server, then bytes flow both ways, also bytes the server writes at once | none |
| Wrong or missing client token | client with another token | client stops after the server's proof; the server app sees nothing | client `error` code `EPEERAUTH` |
| Raw client | sends HTTP `POST /admin/v1/shutdown`, or a bad proof, or extra bytes | connection destroyed, no route runs, no answer | `onRefused(reason)` once per reason |
| Silent client | connects and sends nothing, or drips bytes | dropped at the total deadline (5 s) | same |
| Flood | more than 16 unauthenticated connections | the oldest unauthenticated one is dropped; authenticated ones are untouched; a right client still gets in | same |
| Squatter | a server without the token on the name | client sends only its nonce, then `EPEERAUTH` (or `ETIMEDOUT` when it is silent) | no token or app byte leaves |
| Relay | proofs relayed between two pipe names, or a proof reflected to its sender | refused | `EPEERAUTH` / destroyed |
| Name taken | `listen` on a name that exists | `EADDRINUSE` | host exits 75, admin boot fails |
| Core not running, win32 | no `admin.endpoint`, or a left-over one | `ENOENT`: `requestShutdown` says `not_running` | malformed file: `EPEERAUTH`, not "not running" |
| win32 host with a record | relink after a core restart | connected at the record's address | refused and identity `unknown`: kept; `gone`/`other`: ended |
| win32 host without a record | - | not discovered, nothing is touched | - |

</intent-contract>

## Code Map

- `packages/platform/src/{fs,lifecycle}.ts` -- pattern to follow: `createX(deps)` with `platform` injected plus a real instance. `fileGuard.writeAtomic` writes the endpoint file. `package.json` `exports` needs `./ipc`; `index.ts` re-exports.
- `packages/session-host/src/server.ts` -- `probeSocket`, `HostServer.listen/removeSocket/accept`; `main.ts` builds `socketPath`.
- `packages/contract/src/host/v1.ts` -- `HostSpec` (additive optional key; `z.object` strips unknown ones), header comment, `hostSocketName`.
- `packages/core/src/main.ts` 147-167, 840-870, 985, 1024 -- admin listen and removal; `settings.ts` `adminSock`; `api/admin.ts` `buildAdmin` (do not change routes).
- `packages/provider-claude/src/host-link/link.ts` 485-615 (`connect`), `probe.ts`, `watch.ts` (`socketPath`, `socketIds`, `refused`, `closeVanished`, `start`), `host-store.ts` (`keepOnly`), `control/launcher.ts` 473, 665-960, `wiring.ts` 245, 480, 567, 595.
- `packages/cli/src/admin-client.ts`, `install/hosts.ts`, `commands/uninstall.ts` (`isHostFile`, `planText`, `listHosts`, `stopHost`), `install/context.ts`.
- Test clients of `admin.sock`: `e2e/src/support/hub-client.ts` (`socketRequest`, `adminRequest`), `packages/core/test/support/core-process.ts` `adminRequest`. Their callers keep passing the `admin.sock` path, which is the logical name on every OS.
- Existing win32 tests to adapt to the injected `Ipc`: `watch.test.ts` 720-800, `launcher.test.ts` 127-215. Change the harness, not the expectations.

## Tasks & Acceptance

**Execution:**
- [x] `packages/platform/src/ipc.ts`, `ipc.test.ts`, `index.ts`, `package.json` -- the module of Design Notes and a test for every matrix row it owns.
- [x] `test-support/pipe-ipc.ts` -- `pipeIpc(dir)`: a win32 `Ipc` whose `dial` maps a pipe name to a short socket path in `dir`; no `dial` on a real win32.
- [x] `packages/contract/src/host/v1.ts` -- optional `endpoint` in `HostSpec`; comments.
- [x] `packages/session-host/src/{server,main}.ts` -- `HostServer` takes `ipc`; on pipes the address is `spec.endpoint` (missing: exit 1), no probe and no file removal. Unauthenticated pipe connections never take the core slot.
- [x] `packages/core/src/api/admin-listen.ts` (new) + test, `main.ts` -- `listenAdmin(admin, adminSock, ipc)` returning `{removeFile(), close()}`; the test proves on pipes that every registered admin route, `shutdown` included, does nothing for an unauthenticated client and works for an authenticated one, and on POSIX that the file is 0600 and no `admin.endpoint` appears.
- [x] `packages/cli/src/admin-client.ts` -- requests through `ipc.httpOptions`; `EPEERAUTH` is unreachable but never `not_running`.
- [x] `packages/cli/src/install/hosts.ts`, `commands/uninstall.ts` -- host addresses from an `ipc`-aware lister: POSIX the `*.sock` listing, win32 the `host/*` rows of `provider_state` in `hub.db` (read-only; missing file: none; unreadable file: an error, never "no hosts"). On win32 running hosts also keep `hub.db*`.
- [x] `packages/provider-claude/src/host-link/*`, `host-store.ts`, `control/launcher.ts`, `wiring.ts` -- see Design Notes.
- [x] `e2e/src/support/hub-client.ts`, `packages/core/test/support/core-process.ts` (and `package.json` dependencies plus lock file where `@agent-hub/platform` is missing) -- use `httpOptions`.
- [x] an in-process test in `provider-claude` -- the real `HostServer` is not importable there, so test `HostLinks` + `HostWatcher` + `Launcher` against a small pipe server from `ipc.createServer`; in `session-host/test` test `HostServer` over `pipeIpc`.

**Acceptance Criteria:**
- Given POSIX, when the existing tests run, then they pass with unchanged expectations.
- Given no raw `connect({ path` / `listen({ path` / `isSocket` outside `packages/platform`, when `git grep` runs over `packages/*/src`, then only `core/src/api/admin-listen.ts` (Fastify's own POSIX listen) and files unrelated to these endpoints (Swttch, examples) remain.
- Given a win32 launch, when the host is spawned, then its record (address, pid) is put before the spec is written to its stdin, and a failed launch deletes the record when it names our child.
- Given a win32 core restart with a record whose session the core does not hold, when its pid is alive, then the record is kept (POSIX finds such a host by its socket file); when it is dead, the record is dropped.

## Implementation Notes

- Orchestrator, before the review: the continue guard took a probe timeout as `stale`, so a live host with a busy event loop could have got a second host for its session (a flaw of this plan's first text; Design Notes amended). Closing a pipe server no longer waits for unauthenticated connections. The server keeps an `error` listener through the hand-over.
- Upgrade check with two real builds (30dacd8, the base, and this branch at the first review's fixes; fake `claude`, temp home), all passed: the new core exits 75 beside the old one; after the old core stops, the new one relinks its host A (same pid) and launches B; the old core exits 75 beside the new one; started last, it relinks A and B. `status` of either CLI works on either core. Either CLI lists both hosts; the new one stopped A, the old one stopped B. `admin.sock` and both host sockets 0600, `hosts/` 0700, no `admin.endpoint`, and B's record has the same keys and kind of path as A's. The changes after it touch pipe branches only.

## Plan Change Log

## Review Triage Log

### 2026-12-18 — Review pass
- verdicts: 9 findings — high 1, medium 4, low 4, false 0, maybe-false 0
- findings:
  - `[high]` `[patch]` on pipes a live recorded host whose pipe does not exist yet counted as `absent`, so a continue after a core restart could start a second host for the session — the pid's identity decides now for every answer but `live`; the early record gets its start time at once; tested for all four identities.
  - `[medium]` `[patch]` `listHosts` on pipes with a missing or short `host.token` counted dead records as running hosts, so uninstall never cleared the state dir — records with a dead pid are left out; tested.
  - `[low]` `[patch]` a failing chmod left the new socket file behind on POSIX — `listen` removes it and rethrows; tested.
  - `[medium]` `[patch]` raw net errors carried the pipe name into CLI output — pipe errors keep only their code; tested.
  - `[medium]` `[patch]` `status` and `pair` called a failed proof "not running" — own text through one helper; tested.
  - `[medium]` `[patch]` uninstall's pipe branches had no test — added, with and without `--stop-hosts`.
  - `[low]` `[patch]` uninstall's texts on pipes left out or doubled `hub.db*` — fixed; POSIX text unchanged.
  - `[low]` `[patch]` no decisions entry — added (it was planned for after the review).
  - `[low]` `[patch]` `host-store.ts` header wrong for win32 — corrected.

### 2026-12-18 — Follow-up review pass (after the first pass's high)
- verdicts: 3 findings — high 0, medium 2, low 1, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` on pipes a failed launch deleted the record of a host that survived the kill, so a later continue could start a second one — the record goes only when the child is gone; tested both ways.
  - `[medium]` `[patch]` the decisions entry understated the record's late or refused write — the entry names the refused write and the second host; a confirmed write needs a contract change and is deferred.
  - `[low]` `[patch]` the two-build evidence was not in the plan — added (the check ran while this pass was reading).

## Design Notes

**Interface** (names may be refined, semantics not):

```ts
interface Ipc {
  readonly pipes: boolean;                       // win32
  newPipeName(label: "admin" | "host"): string;  // \\.\pipe\agent-hub-<label>-<32 random bytes, hex>
  createServer(o: {address; token; onConnection(socket); onRefused?(reason)}): net.Server;
  listen(server, address): Promise<void>;        // POSIX: listen, then chmod 0600
  connect(address, token, onReady: () => void, timeoutMs?): net.Socket;
  probe(address, token, timeoutMs?): Promise<"live" | "absent" | "stale">;
  fileExists(address): boolean;                  // pipes: always false, never opened to look
  removeStale(address): void;                    // rmSync force; pipes: nothing
  cleanup(address): void;                        // only a socket file, never throws; pipes: nothing
  publish(sock, {address, token}) / readPublished(sock) / unpublish(sock, address); // pipes only
  httpOptions(sock, timeoutMs?): http.RequestOptions; // {socketPath}, or {createConnection}
}
```

`connect` returns the socket at once; failures are its own `error`/`close` events with the codes callers know. Callers attach `data` inside `onReady` (on POSIX that is the `connect` event, before which no data exists). `createServer` destroys nothing after authentication; the caller owns the socket. `probe` on POSIX keeps `lstat` + connect; without a `timeoutMs` it waits as `probeSocket` does. On pipes only a peer that proved the token is `live`; `ENOENT` is `absent`; anything else, a timeout included, is `stale`.

**Handshake** (ASCII lines, each at most 256 bytes, strict regex, one total deadline):

```
C: AHP1 <cn>            cn, sn: 32 random bytes, base64url
S: AHP1 <sn> <HMAC-SHA256(token, "agent-hub-pipe/1\0server\0" name "\0" cn "\0" sn)>
C: <HMAC-SHA256(token, "agent-hub-pipe/1\0client\0" name "\0" cn "\0" sn)>
S: OK
```

The client sends application data only after `OK`, so client bytes beyond a line are a violation. Bytes after `OK` go back with `unshift`. Detach the handshake listener and `pause()` before `unshift` and the callback, then `resume()`, so an `http.Server` given the socket through `emit("connection")` works. `name` is the pipe name each side itself used, never one read from the wire. An empty or short (under 32 characters) token: `createServer` throws, `connect` fails with `EPEERAUTH`.

**Names.** Random per core start and per launch, so nobody can pre-create one. A name is visible while it lives, hence the handshake against a squatter on a dead name. libuv opens the first instance with `FILE_FLAG_FIRST_PIPE_INSTANCE` (`EADDRINUSE` when taken) and the default DACL gives others read only, so nobody adds an instance. Node cannot set `PIPE_REJECT_REMOTE_CLIENTS`; a remote client still needs the token.

**Admin, win32.** Token and name are fresh per start, in one file `admin.endpoint` (`{v:1, address, token}`, `writeAtomic`, 0600) beside `admin.sock`'s path; written after `listen`, removed on stop only while it names our address. One file, so a reader never pairs an old token with a new name. The guarded `net.Server` hands sockets to `admin.server` after `admin.ready()`; `close()` ends both and destroys what is left.

**Hosts, win32.** The launcher makes the name and passes `spec.endpoint`; the handshake key is `host.token` and the `hello` frame stays as it is. The record is put right after `spawn`, before the spec goes to stdin (a core that dies in between leaves a host that reads an empty spec and exits). That replaces the socket file as the session's lock: the continue guard probes the record's address, and takes a record whose pid is dead as `stale` without connecting. A pipe that exists but does not prove the token in time counts as held unless the pid's identity is `gone` or `other`: a busy host must never get a second one beside it. The watcher's ids are the records'; `fs.watch` is not used on pipes; an unlinked record is always a vanish candidate and X7's identity decides. `EPEERAUTH` maps to `LinkError("unauthenticated")`. X7's `stop` over the link before closing it stays. `SOCKET_PATH_MAX_BYTES` is checked for socket files only.

## Verification

**Commands:**
- `npm run build` -- expected: exit 0
- `npm run typecheck`, `npx biome check .`, `npm run contract:check` (in parallel) -- expected: exit 0
- `npx vitest run packages/platform packages/session-host packages/provider-claude packages/cli packages/core/src/api packages/core/test/boot.test.ts packages/core/test/launch-e2e.test.ts packages/core/test/outlive-e2e.test.ts` -- expected: all pass. The full `npm test` and `e2e:changed` run on the orchestrator's side under the machine-wide lock.

## Auto Run Result

- Status: built
- Summary: `@agent-hub/platform/ipc` (Unix sockets as before on POSIX; random named pipes behind a mutual HMAC handshake on win32), used by the admin API, CLI, session host, Claude plugin and test clients; host discovery and the session lock on win32 from the plugin's `host/<id>` record.
- Files: `platform/src/ipc.ts`; `core/src/api/admin-listen.ts`, `core/src/main.ts`; `session-host/src/{server,main}.ts`; `contract/src/host/v1.ts`; `provider-claude/src/{host-store,wiring}.ts`, `host-link/{link,probe,watch}.ts`, `control/launcher.ts`; `cli/src/{admin-client,commands/{status,pair,uninstall},install/{hosts,context}}.ts`; `e2e/src/support/hub-client.ts`, `core/test/support/core-process.ts`, `test-support/pipe-ipc.ts`; tests beside them; `docs/decisions.md`.
- Review: two Opus passes (the second because the first patched a high). 12 findings, all patched (1 high, 6 medium, 5 low), none rejected; the remaining half of one (an unconfirmed storage write) is deferred.
- Follow-up review: false (the follow-up pass patched no high).
- Verification on edae761f: build, typecheck, biome, `contract:check` exit 0; `npm test` 4091 passed, 104 skipped, 4 todo; `e2e:changed --since integrate-night`: gate 54 passed, 0 failed (E01, E02, E03, E04, E06), vitest e2e 25 files, 101 passed, 4 todo. Two-build upgrade check: all passed.
- Residual risks: no pipe ran on a real Windows. The win32 host record may be missing after a core crash within 25 ms of a launch or a refused storage write.
