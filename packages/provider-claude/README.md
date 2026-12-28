# @agent-hub/provider-claude

The Claude Code plugin. It finds Claude Code sessions, reads conversations, and passes on messages, requests and limits.

| Where                                    | What                                                                                                                                |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `src/plugin.ts`                          | the plugin: manifest, operations, events                                                                                            |
| `src/data-dir.ts`, `src/log.ts`          | the plugin's files in `welcome.dataDir` (the hub's home), `hook.url` among them; its log lines, sent as `log` events                |
| `src/census.ts`                          | what `agent-hub doctor` reads of the plugin's signals (op `census`)                                                                 |
| `src/hook-ingress/`                      | receives what Claude Code's hooks report                                                                                            |
| `src/agents-poller/`                     | asks Claude Code for its running sessions                                                                                           |
| `src/conversation.ts`, `src/transcript/` | reads conversations and the history list; marks them by what the hub sends with the read (`hub`)                                    |
| `src/control/`                           | launches, continues and messages sessions; adds the block that names a message's files                                              |
| `src/host-link/`                         | talks to the [session processes](../session-host/README.md)                                                                         |
| `src/options.ts`                         | the plugin's settings of `config.json` with their defaults                                                                          |
| `src/control/peer-messages.ts`           | which hosted sessions accept messages of other local sessions (`peerMessageProjects`; [environment](../../docs/environment.md))     |
| `src/swttch/`                            | the Swttch plugin for JetBrains editors                                                                                             |
| `src/setup/`                             | installs and checks the hooks, for `agent-hub install` and `doctor`; finds and stops the running session processes, for `uninstall` |
| `src/supported-versions.json`            | the oldest supported and the newest tested versions                                                                                 |

**This is not the best example for your own plugin.** It is part of the hub, runs inside the core and still uses a few inner parts that others cannot use. Moving them out is planned. Take the [tutorial plugin](../../examples/provider-tutorial/README.md) instead.

The background work of a session (monitors, background commands, scheduled wakes) comes from the hooks. For a session the hub hosts, the host's `background_tasks` frame also drops an ended task at once, and a late hook does not bring it back.

```sh
npx vitest run --project @agent-hub/provider-claude
npm run agent:drift        # what changed in Claude Code since the last tested version
```

`agent:drift` starts no model turn.

## Do not break

- Read Claude Code's files, never write to them. The one exception is the hook block in `settings.json`, through `src/setup/`.
- A second program must never write to a session that another one holds.
- When a hook or a read fails, Claude Code goes on as if there were no hub.
- Unknown fields and new message kinds are skipped, not errors. Claude Code changes often.
- No prompts, answers or paths in logs.
- After a test with a newer Claude Code, raise the version in `supported-versions.json`.
