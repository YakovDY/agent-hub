# Your own interface

This folder is a start of your own interface for agent-hub.

```sh
agent-hub interface set <this folder>/site
```

Then restart the core with the command it prints, and open the hub's address. No npm and no build step are needed. The standard interface stays at `/?ui=standard`; `agent-hub interface reset` returns it for good.

| Here         | What                                                                            |
| ------------ | ------------------------------------------------------------------------------- |
| `site/`      | the interface the hub shows: change these files and reload the page             |
| `client/`    | the same library as a package with TypeScript types: `npm install ./client`     |
| `reference/` | every route, command and event of the API                                       |
| `AGENTS.md`  | the brief an AI reads when you open it in this folder                           |

**An interface has all your rights.** It can read every conversation and file your projects share with the hub, start agents and answer their requests. Use only an interface you or your AI wrote, or whose code you have read.
