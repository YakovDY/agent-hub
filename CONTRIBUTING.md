# Contributing

Thank you for looking. Questions, bugs and ideas go to the GitHub issues of this repository. Security problems go [elsewhere](SECURITY.md).

The project is under the [Apache License 2.0](LICENSE). What you send is licensed the same way (section 5 of the licence); there is nothing to sign.

## Good first things

- Connect an agent you use: [the plugin guide](docs/plugins/README.md). A plugin lives in your own repository and needs no permission.
- Report what does not work on your system, with the output of `agent-hub doctor`. Read it first and take out what you do not want to show.
- Tell us which step of the guides was unclear.

For a bigger change, open an issue first.

## Set up

You need Node.js 26 or newer and git.

```sh
git clone https://github.com/YakovDY/agent-hub.git
cd agent-hub
npm ci
npm run build
npm run dev
```

`npm run dev` starts a separate hub with its own data (`~/.agent-hub-dev`) and port (47900). An installed hub is not touched.

## Before you send a change

```sh
npm run build
npm run typecheck
npx biome check .
npm run contract:check
npm test
```

None of these starts a real agent. To run the tests of one part only:

```sh
npx vitest run --project @agent-hub/web
```

`npm run e2e` starts real Claude Code sessions and uses your account. Nobody expects it from you; say in the pull request that you did not run it. This part needs no account:

```sh
AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/providers.e2e.test.ts
```

## Rules that matter

- **No private data.** No real session texts, project names, paths, host names or keys in code, tests, pictures or issues. Invent them.
- **No content in logs.** Ids, sizes and codes are fine; prompts, answers and file names are not.
- **No new way out.** Nothing sends session content to a server.
- **The contract grows only by additions.** `npm run contract:check` refuses anything else.
- **The core does not know its agents or its interfaces.** What is special about one agent belongs into its plugin.
- **It must work on macOS, Windows and Linux.** System differences live in `packages/platform`.
- **Texts of the interface** live in `packages/web/src/i18n/uk.ts`.
- Code, comments and documents are in plain English.
- A change comes with a test that fails without it.

Each folder has a README that says what must not be broken there.

## Where things are written down

- [README](README.md): what the project is.
- [`docs/index.md`](docs/index.md): the index of all project documents.
- [`docs/decisions.md`](docs/decisions.md): why things are as they are. Long, in order of time.
- `AGENTS.md`: rules for the AI agents that write most of this code.
