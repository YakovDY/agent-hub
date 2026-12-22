# @agent-hub/hook-shim

The small script that Claude Code runs at certain moments (its "hooks"), for example when a session starts or asks for a permission. It passes the message to the hub on `127.0.0.1` and, for a permission, waits for the answer.

| File                 | What it is                                       |
| -------------------- | ------------------------------------------------ |
| `agent-hub-hook`     | the script for macOS and Linux, plain POSIX `sh` |
| `agent-hub-hook.mjs` | the same for Windows, in Node.js                 |
| `events.json`        | which events are passed on, and the time limits  |

There is nothing to build. `agent-hub install` registers the script in `~/.claude/settings.json`.

```sh
npx vitest run --project @agent-hub/hook-shim
```

## Do not break

- **It must never stop Claude Code.** Hub off, slow or broken: the script ends quietly with 0, and Claude Code asks in its own window.
- **It never allows anything by itself.**
- Both files behave the same; `test/parity.test.ts` compares them.
- It runs many times a minute, so it must be fast. No new programs, no dependencies.
- It prints nothing except an answer, and writes no content to disk.
