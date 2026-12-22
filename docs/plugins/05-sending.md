# 5. Sending messages

[Contents](README.md) | Back: [The conversation](04-conversation.md) | Next: [Permission requests and questions](06-requests.md)

Add `message: true`, `interrupt: true` and `stop: true` to the capabilities, then three operations. Declare only those your agent really has.

```ts
"session.message": ({ sessionId, text }) => {
  const session = live(sessionId);
  if (session.status !== "idle") {
    throw new ProviderError("busy", "still working", { details: { reason: "turn_running" } });
  }
  return send(session, text);
},
"session.interrupt": ({ sessionId }) => {
  const session = live(sessionId);
  if (session.status === "idle") throw new ProviderError("not_working");
  agent.interrupt(sessionId);
  return { delivery: "tiny-agent" };
},
"session.stop": ({ sessionId }) => {
  live(sessionId);
  agent.close(sessionId);
  return {};
},
```

`live()` is a helper that throws `session_not_found` or `not_live`:

```ts
function known(sessionId: string): TinySession {
  const session = agent.get(sessionId);
  if (!session) throw new ProviderError("session_not_found");
  return session;
}

function live(sessionId: string): TinySession {
  const session = known(sessionId);
  if (session.status === "closed") throw new ProviderError("not_live");
  return session;
}
```

## Return early

`session.message` ends when the agent has **taken** the text, not when it has answered. Return `{ delivery, messageId }`: a short name of the way you used, and your agent's message id or `null`. The hub waits about 5 seconds, then tells the user that sending failed.

An operation may be `async`. If your agent needs time, do the slow part after you return, and report the result with events.

Never answer "taken" when you are not sure. The user would wait for an answer that never comes. Throw an error instead.

## If the agent is busy

Some agents queue a message, some refuse. If yours queues it, return normally. If not, throw `busy`, as above.

## Interrupt and stop

- **Interrupt** ends the current turn. The session stays live.
- **Stop** ends the session's process. Then report `asleep` if it can be continued.

There are two different stops. `session.stop` is about one session. The operation `stop` is about your plugin: the hub is shutting down or restarting.

```ts
stop: () => {
  agent.shutdown();
  return {};
},
```

Close connections and timers here, and end child processes that should not outlive the hub. The worker is ended one second later.

## Files

If your agent can read files, declare `uploads: { images: true, files: true }`. Then `session.message` also carries `attachments`. Each has a full `path` you may read until `expiresAt`:

```ts
for (const file of attachments) {
  // file.name, file.kind, file.mime, file.bytes, file.path, file.expiresAt
}
```

The hub does not change the text. It is your job to tell the agent about the files, for example by adding their paths to the prompt.

If you add anything to the text, still make the `promptHash` of chapter 3 from the original text.

Next: [Permission requests and questions](06-requests.md)
