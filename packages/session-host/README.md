# @agent-hub/session-host

A part of the Claude plugin: a small process around each Claude Code session that was started or continued from the hub. It runs the Claude Agent SDK and talks to the core over a local socket (a named pipe on Windows). Because it is a process of its own, the session goes on when the core restarts or updates.

| Where                  | What                                                            |
| ---------------------- | --------------------------------------------------------------- |
| `src/main.ts`          | the entry point; its comment lists the exit codes               |
| `src/host.ts`          | the session itself                                              |
| `src/protocol/v1.ts`   | the messages on the socket (`@agent-hub/session-host/protocol`) |
| `src/background.ts`    | the background tasks the SDK stream names (`background_tasks`)  |
| `src/server.ts`        | the socket and its messages                                     |
| `src/swttch-holder.ts` | tells the Swttch editor plugin that the session is held here    |
| `test/fake-claude.mjs` | a stand-in for Claude Code in tests                             |

The messages are described in `src/protocol/v1.ts`, which the plugin and the command line import too. A running host keeps its own copy, so only add to the protocol. The core starts this process; you do not start it by hand.

With `peerMessages` in its spec the host passes `crossSessionInbound: "accept"` as an inline setting (host 0.9.0, option `peerMessageProjects`). A host that already runs keeps what it was started with; a terminal session needs `claude --settings '{"crossSessionInbound":"accept"}'`.

A task that ends without a new turn sends no hook, so the host tells the plugin the live and ended background tasks of its session: ids and SDK task types only (host 0.7.0). An older host sends nothing, and an older core drops the frame.

Its process title is `agent-hub-host <first 8 of the session id>`, and from a release also the version it runs from. Others find hosts by that title, and an update reads the version from it, so only add to its end.

```sh
npx vitest run --project @agent-hub/session-host
```

## Do not break

- **An old process must work with a new core, and the other way round.** Sessions live through an update.
- Only one process holds a session.
- The socket is open only to the user. On Windows a secret is checked as well.
- When the core is away, the session goes on.
- When the process ends, it takes its Claude Code process with it.
