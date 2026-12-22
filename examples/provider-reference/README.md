# Reference plugin

A plugin that uses every ability of plugin protocol v2, with a fake agent behind it. It is an example to look things up in, and also the plugin of the hub's end-to-end tests. If you are new, read the [guide](../../docs/plugins/README.md) first.

| File             | What it is                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `plugin.ts`      | the plugin. Blocks marked "delete this block if your agent has no X" can go one by one                    |
| `fake-agent.ts`  | the fake agent: a separate process with a socket. A test can make it say anything, crash or send nonsense |
| `plugin.test.ts` | tests without a hub                                                                                       |

## Run it

Start the fake agent, then connect the plugin to a development hub:

```sh
node examples/provider-reference/fake-agent.ts --socket /tmp/agent.sock --auto
```

```json
{
  "configVersion": 2,
  "providers": ["/full/path/to/agent-hub/examples/provider-reference/plugin.ts"],
  "providerOptions": { "reference": { "agentSocket": "/tmp/agent.sock" } }
}
```

The file is `~/.agent-hub-dev/config.json`; then run `npm run dev`.

## Test it

```sh
npx vitest run --project @agent-hub/example-provider-reference
AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/providers.e2e.test.ts
```

The second line needs `npm run build` first. It starts a real core and no real agent.

## Do not break

- `plugin.ts` and `fake-agent.ts` are also the invented agents of `agent-hub interface try`: a release copies these two files, so they import nothing else of this folder or of the repository.
- The end-to-end tests, the memory check and the session guard's test depend on this plugin and on the commands of the fake agent.
- Everything new in the protocol gets an example here.
- It imports only `@agent-hub/contract`.
