# 6. Permission requests and questions

[Contents](README.md) | Back: [Sending messages](05-sending.md) | Next: [Subagents](07-subagents.md)

This is the most useful part of the hub: an agent asks, and you answer from the sofa. It is also the part where a mistake costs the most. An "allow" that reaches the wrong request runs the wrong command.

```ts
attention: { permission: true, question: true },
```

## Open a request

First report the session as `waiting`, then send the request:

```ts
emit("attention.open", {
  key: ask.key,
  sessionId: ask.sessionId,
  kind: "permission",
  toolName: "shell",
  answerable: true,
  detail: { inputText: "ls -la", suggestions: [], questions: [] },
});
```

- **`key`** names this one request. **Never use a key again for another request.** An answer that is already on its way carries only the key.
- **`inputText`** is what the person decides about: the whole command, the whole path. Do not shorten it yourself; a cut command can hide its dangerous end. The hub shows up to 64 KiB and marks a longer text as cut.
- **`answerable: false`** shows the request without buttons. Use it when only the agent's own window can answer.

Sending the same request again is safe, so `resync` may repeat it.

## A question

```ts
detail: {
  inputText: "",
  suggestions: [],
  questions: [
    {
      question: "Which colour do you want?",
      header: "Colour",
      multiSelect: false,
      options: [
        { label: "Green", description: null },
        { label: "Blue", description: null },
      ],
    },
  ],
},
```

## Take the answer

```ts
"attention.answer": ({ key, behavior, answers }) => {
  const reply =
    behavior === "deny" ? null : Object.values(answers ?? {}).join(", ") || "allowed";
  if (!agent.answer(key, reply)) {
    return { gone: { code: "not_holding", resolvedBy: "elsewhere" } };
  }
  return {};
},
```

- `behavior` is `allow` or `deny`.
- `answers` holds one entry per question; the question's text is the name of the entry.
- `message` may come with a deny. It is the reason the person wrote.

Three ways to return:

| Return | Meaning |
|---|---|
| `{}` | the agent took it |
| `{ gone: { code, resolvedBy } }` | the request is no longer open |
| `{ failed: { why } }` | could not deliver it; the request stays open |

When two devices answer at the same time, the hub passes only the first answer to you.

## Close it when it was answered elsewhere

The person may answer in the agent's own window. Then tell the hub:

```ts
emit("attention.resolved", { key, by: "elsewhere" }); // someone answered it
emit("attention.resolved", { key, by: "gone" });      // the agent dropped it
```

The hub never guesses this. Without the event a dead card stays on the screen.

## Rules for safe requests

1. If the answer cannot be matched to an open request, do nothing and return `gone`.
2. If the connection to the agent is lost, never turn that into "allow".
3. Do not answer by yourself. The hub's user decides, or the agent's own rules do.

If the content must not be stored by the hub, even while the request is open, use `onDemand`. See "Attention" in [the reference](../providers.md#attention).

Next: [Subagents](07-subagents.md)
