# 11. Testing

[Contents](README.md) | Back: [Errors and limits](10-errors-and-limits.md) | Next: [Connect it to your hub](12-connect.md)

Test in three steps: without a hub, in a development hub with a fake agent, then with the real agent.

## 1. Without a hub

A plugin has one method, `connect`, which takes two functions: send and receive. A test can play the hub. [`harness.ts`](../../examples/provider-tutorial/harness.ts) does this in about 100 lines. It checks everything the plugin says with the same schemas as the hub.

```ts
import { connect } from "./harness.ts";
import tiny from "./plugin.ts";

const hub = connect(tiny);
hub.welcome("/work/demo", { replyMs: 5 });
await hub.call("start", {});

const { sessionId } = await hub.call("session.launch", {
  projectRoot: "/work/demo",
  prompt: "Say hello",
  attachments: [],
  options: {},
});
await hub.until("a turn", () => hub.events("turn.ended").length === 1);
const page = await hub.call("conversation.page", { sessionId, limit: 50 });
```

Run the tests of this guide from the root of the repository:

```sh
npx vitest run --project @agent-hub/example-provider-tutorial
```

Check the types too:

```sh
npx tsc -p examples/provider-tutorial
```

To start your own plugin inside the repository, copy the folder to `examples/my-agent`, change the `name` in its `package.json`, and use that name in the command.

What is worth testing, in this order:

1. An answer to a request reaches the right request, and only once.
2. A page of the conversation: the newest, an older one, the ones after an item, a lost item.
3. Every error your agent can give becomes the right code.
4. A wrong option is refused at the start.
5. Every text code you use is in the manifest.

## 2. A fake of your agent

Do not use the real agent in automatic tests: it is slow, costs money and answers differently each time. Write a small fake that says the same kinds of messages. `tiny-agent.ts` is one, 200 lines long. Record a real run of your agent once, remove private data, and use the lines as examples for the fake.

The reference plugin goes further. Its fake agent is a separate process with a socket, so a test can make it crash or send nonsense:

```sh
node examples/provider-reference/fake-agent.ts --socket /tmp/agent.sock --auto
```

To see it in the development hub, put this in `~/.agent-hub-dev/config.json` and run `npm run dev`:

```json
{
  "configVersion": 2,
  "providers": ["/Users/me/agent-hub/examples/provider-reference/plugin.ts"],
  "providerOptions": { "reference": { "agentSocket": "/tmp/agent.sock" } }
}
```

The hub's own test with that plugin starts a real core and no real agent:

```sh
AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/providers.e2e.test.ts
```

## 3. By hand, with the tutorial plugin

Point the development hub at `examples/provider-tutorial/plugin.ts`, add a project, start a session with one of these prompts, and look at the screen:

| Prompt | You should see |
|---|---|
| `Hello` | an answer after a moment |
| `I need permission` | a request; allow or deny it |
| `Ask me a question` | a choice between two colours |
| `Use a helper` | a subagent that appears and finishes |

Then do the same with your plugin and your real agent. Also try: stop the agent while it works, restart the hub during a request, answer in the agent's own window while the card is open in the hub.

Next: [Connect it to your hub](12-connect.md)
