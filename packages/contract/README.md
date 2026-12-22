# @agent-hub/contract

**The border between the core and everything else.** Every interface (our web client, one of your own, another hub) and every plugin knows the core only through what is described here. Code on either side of the border may change freely; the border may not.

Everything is written as [Zod](https://zod.dev) schemas. They give the TypeScript types and check the data while the program runs.

| Import                               | What it holds                                            | Who uses it                  |
| ------------------------------------ | -------------------------------------------------------- | ---------------------------- |
| `@agent-hub/contract`                | API v1: snapshot, events, commands, conversation, errors | the core and every interface |
| `@agent-hub/contract/provider/v2`    | the plugin protocol, `defineProvider()`, `ProviderError` | plugins                      |
| `@agent-hub/contract/provider`       | plugin protocol v1, watch-only, frozen                   | old plugins                  |
| `@agent-hub/contract/provider/setup` | the setup module of a plugin package                     | the command line             |

`schema/v1.json` is API v1 as JSON Schema, for people who write in another language. It is generated, so do not edit it by hand. It describes the **data**. A description of the **routes** (which address, which method, which errors) is being built; until then the routes are in [`packages/core/src/api`](../core/src/api).

The messages between the Claude plugin and its session processes are not part of this package: they belong to the plugin (`@agent-hub/session-host/protocol`).

Guides: [write a plugin](../../docs/plugins/README.md), [plugin reference](../../docs/providers.md).

## Test

```sh
npx vitest run --project @agent-hub/contract
npm run contract:check
```

`contract:check` writes `schema/v1.json` again and fails when a change would break an existing client.

## Do not break

- **Only add.** A new optional field, a new event, a new value where unknown values are allowed. Never remove, rename or narrow anything within v1 or within plugin protocol v2.
- Commit `schema/v1.json` together with the schema change.
- This package imports nothing from the other packages.
- Do not describe one particular agent or one particular screen here.

The package is not on npm. [How a plugin outside this repository finds it](../../docs/plugins/12-connect.md#let-it-find-the-contract).
