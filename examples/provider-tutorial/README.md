# Tutorial plugin

The code of the guide in [`docs/plugins`](../../docs/plugins/README.md).

| File             | What it is                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `minimal.ts`     | the smallest plugin that works: it shows one session                                            |
| `tiny-agent.ts`  | "Tiny Agent", an invented agent in memory. Replace it with a connection to yours                |
| `plugin.ts`      | the plugin for it: sessions, chat, sending, requests, subagents, usage, models, launch, history |
| `harness.ts`     | plays the hub in tests and checks every message with the hub's schemas                          |
| `plugin.test.ts` | the tests                                                                                       |

From the root of the repository, after `npm ci` and `npm run build`:

```sh
npx vitest run --project @agent-hub/example-provider-tutorial
npx tsc -p examples/provider-tutorial
```

To see it in a hub, follow [chapter 2](../../docs/plugins/02-smallest-plugin.md) with the path of `plugin.ts`.

## Do not break

- The guide quotes this code. Change both together, and keep the chapter numbers in the comments right.
- Keep it small. Rare abilities belong in [`provider-reference`](../provider-reference/README.md).
- It imports only `@agent-hub/contract`, as a plugin of an outsider would.
