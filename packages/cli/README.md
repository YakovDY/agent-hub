# @agent-hub/cli

The `agent-hub` command: install, setup, update, rollback, uninstall, pair, remote, restart, status, interface, doctor.

| Where               | What                                                |
| ------------------- | --------------------------------------------------- |
| `bin/agent-hub.mjs` | the start file; it runs the built `dist/main.js`    |
| `src/main.ts`       | the list of commands and the help text              |
| `src/commands/`     | one file for each command                           |
| `src/install/`      | the steps of an installation: ports, files, service |
| `src/doctor/`       | the checks of `agent-hub doctor`                    |

`agent-hub interface try <folder>` (`src/commands/interface-try.ts`) starts a second core for one terminal: own temporary home, free ports, only the invented agents of `examples/provider-reference` (in a release: `interface-try-invented-agents/`). The core gets `AGENT_HUB_THROWAWAY=1`, which turns off updates and Tailscale and opens the admin route that loses answers.

After `npm run build`:

```sh
node packages/cli/bin/agent-hub.mjs --help
npx vitest run --project @agent-hub/cli
```

To try a command without touching your installed hub, set `AGENT_HUB_HOME` to another folder. **`install`, `setup` and `uninstall` also change `~/.claude/settings.json` and your startup services**, so look first with `install --dry-run`.

## Do not break

- Show the plan and ask before changing anything. `--yes` is the only way around the question.
- Edit files of the user only with the helpers for safe writing. They keep a copy.
- `uninstall` puts back what `install` changed.
- What belongs to one agent is in the setup module of its plugin, not here.
- Every command works on macOS, Windows and Linux.
- `interface try` never reads or writes `~/.agent-hub` or `~/.claude`, starts no `claude`, listens on 127.0.0.1 only, and its control address refuses what a web page sends.
