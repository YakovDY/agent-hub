# @agent-hub/hook-shim

The small script that Claude Code runs at certain moments (its "hooks"), for example when a session starts or asks for a permission. It passes the message to the hub and, for a permission, waits for the answer.

| File                 | What it is                                       |
| -------------------- | ------------------------------------------------ |
| `agent-hub-hook`     | the script for macOS and Linux, plain POSIX `sh` |
| `agent-hub-hook.mjs` | the same for Windows, in Node.js                 |
| `events.json`        | which events are passed on, and the time limits  |

There is nothing to build. `agent-hub install` copies the script into `<state dir>/bin/` and registers that copy in `~/.claude/settings.json`. An update does not run `install` unless the settings change, so the core replaces the copy itself at each start.

## How a script finds the hub

The core writes `hook.url` in the state dir at each start:

| Line                                    | Written by                            | The script                                                                            |
| --------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------- |
| `unix:hook.sock`                        | the core on macOS, Linux, WSL         | talks to the socket `hook.sock` (0600) in the state dir (0700)                        |
| `proof http://127.0.0.1:<port>/hook/v1` | the core on Windows                   | asks the hub to prove that it knows the hook token, then sends on the same connection |
| `http://127.0.0.1:<port>/hook/v1`       | an older core (after a rollback)      | posts to the port, as before                                                          |
| `unix:off`                              | a core that could not make its socket | sends nothing; `agent-hub doctor` says so                                             |

A script of an older version can use only the bare address, so with a newer core it stays silent. Any other line: the script sends nothing. The TCP hook port is still bound on macOS and Linux (it keeps a second core out), and answers 404 to everything. A core that finds a bare address in `hook.url` makes a new `hook.token`.

```sh
npx vitest run --project @agent-hub/hook-shim
```

## Do not break

- **It must never stop Claude Code.** Hub off, slow or broken: the script ends quietly with 0, and Claude Code asks in its own window.
- **It never allows anything by itself.**
- **It sends nothing to a peer that is not the hub,** and never through a proxy: `curl -q` first and `--noproxy '*'`; the Node file has its own agent.
- Both files behave the same; `test/parity.test.ts` compares them.
- **The PID it sends is the session's `claude` process**, never the shell that Claude Code starts the hook with: the hub would take that shell for a second process of the session (FB-131). On Linux it reads `/proc` for this.
- It runs many times a minute, so it must be fast. No new programs, no dependencies.
- It prints nothing except an answer, and writes no content to disk.
