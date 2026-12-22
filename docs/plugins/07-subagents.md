# 7. Subagents

[Contents](README.md) | Back: [Permission requests and questions](06-requests.md) | Next: [Usage and models](08-usage-and-models.md)

Skip this chapter if your agent has no helpers.

```ts
subagents: { watchdog: { signs: ["event"] } },
```

Report a helper when it starts and when it ends:

```ts
emit("subagent.upsert", {
  sessionId: event.sessionId,
  agentId: event.helperId,
  agentType: "helper",
  shape: "foreground",
  state: event.running ? "running" : "finished",
});
```

`shape` is `foreground` when the main agent waits for the helper, `background` when both work at once. If you do not know, leave it out. It matters: the hub sends the question "are you alive?" only for background helpers, because a waiting parent could not answer it.

## The watchdog

A helper can hang without any error. The hub watches the time since the helper's last sign of life. With the default settings it is called silent after 6 minutes and is flagged as possibly stuck after 9 minutes.

Any change in `subagent.upsert` is a sign of life. Between changes send signs yourself:

```ts
emit("subagent.sign", {
  sessionId,
  agentId,
  kind: "event",
  at: new Date().toISOString(),
});
```

| Kind | It means |
|---|---|
| `event` | the helper did something |
| `output` | it wrote output |
| `cpu` | its tool is using the processor |

List in `signs` only the kinds you really send. Without `cpu` the hub never flags a helper while a tool is open, because it cannot tell a long tool from a stuck one. Report the open tool with `openTool` in `subagent.upsert`, and `openTool: null` when it closes.

One sign a second is enough.

**Send only real signs.** A timer that says "alive" every minute switches the watchdog off without telling anyone. If you cannot see signs of life, declare `subagents: {}`: the hub then shows the helpers and never calls one silent.

If your agent has its own watchdog, see `subagents.reported` in [the reference](../providers.md#subagents).

Next: [Usage and models](08-usage-and-models.md)
