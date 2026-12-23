# @agent-hub/core

The background process: it collects the state of all agents, keeps it, and serves it to interfaces.

It does not know how an interface looks. It imports nothing from the web client and answers every paired device by the same rules. **[`packages/contract`](../contract/README.md) is the border:** whatever an interface needs goes through API v1.

| Folder or file              | What it does                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `src/main.ts`               | the entry point                                                                                                           |
| `src/config.ts`             | the hub's settings of `config.json` (a plugin keeps its own)                                                              |
| `src/api/`                  | HTTP routes, the event WebSocket, pairing and tokens; `access.ts` says what each kind of device may do                    |
| `src/domain/`               | the logic: projects, sessions, requests, watchdog, history, updates                                                       |
| `src/providers/`            | starts plugins, checks what they say, routes operations to them; `first-party.ts` is all that is still special for Claude |
| `src/store/`, `migrations/` | the SQLite database                                                                                                       |
| `fixtures/`                 | recorded message shapes of Claude Code versions, without content                                                          |

## Run

```sh
npm run dev
```

This is a separate hub with its own data in `~/.agent-hub-dev` and port 47900.

## Test

```sh
npx vitest run --project @agent-hub/core
```

## Do not break

- **It listens on loopback only** (`127.0.0.1`, and the API also on `[::1]`).
- **No content in the database or the log.** Prompts, answers and file names stay out. The one exception is the text of a request while it is open.
- **Rights are denied by default.** A new route or command needs a line in `src/api/access.ts`; a test fails without it.
- **A message is delivered once, or its outcome is said to be unknown.** The record of the hub's messages and the delivery of uploads are the core's, for every plugin (`src/api/steer-control.ts`); `test/command-parity-e2e.test.ts` holds what was recorded.
- **No agent is named here.** `src/boundary.test.ts` holds the list of old exceptions. It may only get shorter.
- **A project may be on another computer.** `src/owner-boundary.test.ts` watches every place that touches a project's folder.
- **A migration that was released is never changed.** Add a new one with the next number.
