# @agent-hub/cli

The `agent-hub` command: install, setup, update, rollback, uninstall, pair, remote, restart, status, interface, doctor.

| Where               | What                                                |
| ------------------- | --------------------------------------------------- |
| `bin/agent-hub.mjs` | the start file; it runs the built `dist/main.js`    |
| `src/main.ts`       | the list of commands and the help text              |
| `src/commands/`     | one file for each command                           |
| `src/install/`      | the steps of an installation: ports, files, service |
| `src/doctor/`       | the checks of `agent-hub doctor`                    |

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
