# 4. The conversation

[Contents](README.md) | Back: [Sessions](03-sessions.md) | Next: [Sending messages](05-sending.md)

Declare it:

```ts
capabilities: {
  sessions: true,
  conversation: { live: true },
}
```

The hub does not store the conversation. When a person opens the chat, the hub asks you for one page. The operation is `conversation.page`.

## An item

One line of the chat is an item:

```ts
function itemsOf(session: TinySession): ConversationItem[] {
  return session.lines.map((line) => ({
    itemId: String(line.n),
    kind: line.role === "user" ? "user_text" : "assistant_text",
    at: line.at,
    agentId: null,
    parentToolUseId: null,
    cut: false,
    text: line.text,
    ...(line.role === "user" ? { origin: line.fromHub ? "hub" : "elsewhere" } : {}),
  }));
}
```

**`itemId` must be the same in every read.** The hub uses it to continue from where it stopped. If your agent gives no ids, use the position in the file, as long as old lines never move.

Kinds you will need: `user_text`, `assistant_text`, `tool_call`, `tool_result`, `system_notice`. Tool items have more fields; see `ConversationItem` in [`steer.ts`](../../packages/contract/src/v1/steer.ts), and the reference plugin for an example. Start with the two text kinds.

## A page

The hub asks in three ways. Items in the answer always go from old to new.

| Arguments | It wants |
|---|---|
| `{ sessionId, limit }` | the newest page |
| `{ sessionId, limit, before }` | the page before this item |
| `{ sessionId, limit, after }` | everything after this item |

```ts
function pageOf(session: TinySession, args: OpArgs<"conversation.page">): ConversationPage {
  const all = itemsOf(session);
  const position = (id: string) => all.findIndex((item) => item.itemId === id);
  let from = Math.max(0, all.length - args.limit);
  let to = all.length;
  let reset = false;
  if (args.after !== undefined) {
    const start = position(args.after) + 1;
    reset = start === 0 || all.length - start > args.limit;
    if (!reset) from = start;
  } else if (args.before !== undefined && position(args.before) >= 0) {
    to = position(args.before);
    from = Math.max(0, to - args.limit);
  }
  return {
    sessionId: session.id,
    agentId: null,
    items: all.slice(from, to),
    olderCursor: from > 0 ? (all[from]?.itemId ?? null) : null,
    headItemId: all.at(-1)?.itemId ?? null,
    live: session.status !== "closed",
    truncated: false,
    ...(reset ? { reset: true } : {}),
  };
}
```

- `olderCursor` comes back to you as `before`. `null` means there is nothing older.
- `headItemId` is the newest item of the whole conversation, also when the page is an old one.
- `reset: true` means "I cannot continue from there, load again". Send it when the `after` item no longer exists, or when more items came than one page holds.

## Live updates

You do not send new lines to the hub. You only nudge it:

```ts
case "line":
  if (watched.has(event.sessionId)) {
    emit("conversation.changed", { sessionId: event.sessionId });
  }
  break;
```

The hub then asks for the page after the last item it has. It tells you which chats are open with the note `conversation.watch`:

```ts
"conversation.watch": ({ sessionId, on }) => {
  if (on) watched.add(sessionId);
  else watched.delete(sessionId);
},
```

The hub also asks by itself every 5 seconds, so a lost nudge only delays an update.

Large sessions: do not read a 200 MB file for every page. Keep an index of positions, or read from the end.

Next: [Sending messages](05-sending.md)
