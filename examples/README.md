# Examples

Two example plugins that connect an agent to the hub, and one [example interface](#an-interface-of-your-own). The plugins use invented agents: they call no model and cost nothing.

| Folder                                               | For                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [`provider-tutorial`](provider-tutorial/README.md)   | learning: the code of the [step-by-step guide](../docs/plugins/README.md). Start here            |
| [`provider-reference`](provider-reference/README.md) | looking things up: every ability of the protocol, also the rare ones. The hub's own tests use it |

Your own plugin does not have to live here. The guide shows how to [keep it in its own folder](../docs/plugins/12-connect.md). To try something quickly, copy `provider-tutorial` to `examples/my-agent` and give the copy another name in its `package.json`; the test runner finds every folder in `examples`.

## An interface of your own

[`interface-minimal`](interface-minimal/) is a "duty board": who is waiting for you, who is working. It is one page of plain HTML, CSS and JavaScript over the client library, with no build step and nothing of our web client. [`app.js`](interface-minimal/app.js) says which file does what. The [guide](../docs/interface/README.md) explains each piece, and `agent-hub interface create <folder>` gives you a copy to change.

It imports `./hub-client.js`, the library, which exists only in the built start kit. So try the kit, not this folder:

```sh
npm run build
agent-hub interface set <this checkout>/packages/client/dist/kit/site
```

After a change here run `npm run kit:build` and reload the page. Everything in this folder but `*.md` and dot files is copied into the kit and served without sign-in: keep tests and `package.json` out of it.

Its tests use the reference plugin and no real agent: `AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/interface.e2e.test.ts` for the library against a real core, and `npm run interface:smoke` for the page in headless Chrome.
