# 3. Sessions

[Contents](README.md) | Back: [The smallest plugin that works](02-smallest-plugin.md) | Next: [The conversation](04-conversation.md)

From here on we read [`plugin.ts`](../../examples/provider-tutorial/plugin.ts), which connects the invented Tiny Agent.

## One function that sends a session

Tiny Agent has its own words for a session's state. The hub has five: `working`, `waiting`, `idle`, `asleep` and `ended`. Write the translation once:

```ts
const STATE = { busy: "working", blocked: "waiting", idle: "idle", closed: "asleep" } as const;

function publish(session: TinySession): void {
  emit("session.upsert", {
    sessionId: session.id,
    cwd: session.cwd,
    title: session.title,
    state: STATE[session.status],
    waitingFor: waitingFor(session),
    live: session.status !== "closed",
    origin: hubSessions.has(session.id) ? "hub" : "cli",
    model: modelOf(session.model),
    startedAt: session.startedAt,
    steer: steerOf(session),
  });
}
```

`emit` is a small helper in the file. It calls `ctx.emit` of the context that came with `welcome`.

`session.upsert` means "create it or change it". The rules:

- The first message about a session needs `cwd` and `state`.
- A field you leave out stays as it was. A field set to `null` is cleared.
- Sending the same thing twice does no harm. So send the whole session after every change and forget about "what changed".

| State | Use it when |
|---|---|
| `working` | a turn is running |
| `waiting` | the agent waits for the user's decision |
| `idle` | live, nothing to do |
| `asleep` | not running now, but it can be continued |
| `ended` | over for good |

## Ids and folders

- `sessionId`: letters, digits, dot, dash and underscore, at most 90 characters. Use your agent's own id. The hub adds `tiny:` in front of it for itself; you never see that prefix.
- `cwd`: a full path, `/home/me/app` or `C:\Users\me\app`. Do not change separators or letter case. If the folder is in no project of the hub, the session is dropped silently.

## What it is doing: activity

```ts
emit("session.upsert", {
  sessionId: event.sessionId,
  activity: event.tool ? { kind: "running", tool: event.tool } : null,
});
```

Common kinds are `thinking`, `writing`, `searching`, `running` and `calling_user`. The meadow draws a different animation for each. While a session is `working` and you send no activity, the hub shows `thinking`. So a full `publish` in the middle of a tool resets the activity: send the activity after it.

`waitingFor` says why it waits. The hub has words for `permission_prompt` (or `permission`), `question`, `input_needed` and `idle_prompt`. For any other value it shows a neutral "another reason", never your code.

## What may be done with it: steer

```ts
function steerOf(session: TinySession) {
  const live = session.status !== "closed";
  return {
    message: live,
    interrupt: session.status === "busy" || session.status === "blocked",
    stop: live,
    continue: !live,
    model: live,
    reason: live ? null : "not_live",
  };
}
```

Capabilities say what your plugin can do in general. `steer` says what is possible with this session at this moment. The hub shows a control only when both agree.

## The full picture

After a restart of the hub all your sessions are asleep until you report them again. So on `welcome` send everything: sessions first, then what belongs to them.

```ts
function resync(): void {
  for (const session of agent.list()) publish(session);
  for (const ask of agent.openAsks()) openRequest(ask);
  emit("usage.updated", usage());
}
```

Call the same function from `reconcile`. The hub sends it when the computer wakes up, because your agent may have changed or lost its connection:

```ts
reconcile: () => {
  resync();
  return { poll: "ok" };
},
```

## Turns

Tell the hub when a turn starts and ends, once each, at that moment. These are facts and not a state, so never repeat them in `resync`.

```ts
emit("turn.started", {
  sessionId,
  at: new Date().toISOString(),
  promptHash: createHash("sha256").update(prompt, "utf8").digest("hex"),
});
// ... later
emit("turn.ended", { sessionId, at: new Date().toISOString() });
```

`turn.ended` marks the session as "has something new". The hash is how the hub tells its own messages from those typed elsewhere. It must be made from the exact text the hub gave you. The text itself is not sent.

Next: [The conversation](04-conversation.md)
