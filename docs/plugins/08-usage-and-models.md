# 8. Usage and models

[Contents](README.md) | Back: [Subagents](07-subagents.md) | Next: [Launch, options, continue, history](09-launch-and-history.md)

## Usage

Declare `usage: true` if your agent can tell how much of a limit is used.

```ts
function usage(): EventData<"usage.updated"> {
  const usedPct = Math.min(100, Math.round((agent.turns / TURNS_PER_DAY) * 100));
  const tone = usedPct >= 90 ? "critical" : usedPct >= 75 ? "warn" : "ok";
  return {
    indicator: { valuePct: 100 - usedPct, label: "day", tone },
    panel: {
      title: "Tiny Agent usage",
      sections: [{ rows: [{ kind: "bar", label: "Turns today", usedPct, tone }] }],
    },
    fetchedAt: new Date().toISOString(),
    refreshable: true,
  };
}
```

Look at the two numbers. `valuePct` in the small indicator is what is **left**, like a battery. `usedPct` in the panel is what is **used**. `label` has at most 12 characters.

Send it with `emit("usage.updated", usage())` when it changes, and return it from the operation `usage.refresh`, which runs when a person presses refresh.

Show the plan and the limits. Never show an e-mail address or a company name. If you do not know a number, do not invent it: leave the row out.

## Models

```ts
models: { switchRunning: true },
```

Leave `switchRunning` out if the model can be chosen only at launch.

```ts
"models.list": () => ({
  source: "listing",
  fetchedAt: new Date().toISOString(),
  models: TINY_MODELS.map((model) => ({
    value: model.id,
    displayName: model.name,
    isDefault: model.id === "small",
    effortLevels: [],
  })),
  defaultEffort: null,
}),
```

`value` is what comes back to you. `displayName` is what people see. If your agent has no levels of thinking effort, keep `effortLevels` empty and the hub shows no effort picker.

```ts
"session.setModel": ({ sessionId, model }) => {
  const session = live(sessionId);
  if (model !== undefined) agent.setModel(sessionId, model ?? "small");
  return { model: modelOf(session.model) };
},
```

Here `null` and "not there" are different: `null` means "back to the default", a missing field means "do not touch". Return what is really set now.

## How full the context is

If your agent knows it, declare `context: {}` and add this to `session.upsert`:

```ts
context: {
  usedTokens: 42_000,
  limitTokens: 200_000,
  pct: 21,
  approximate: false,
  at: new Date().toISOString(),
},
```

Set `approximate: true` when you estimate the number. The chat then shows it with "≈".

## The next message your agent expects

If your agent can guess what the user will write next, declare `suggestions: true` and add this to `session.upsert` once the turn has ended:

```ts
suggestion: { text: "yes, add the unit test", at: new Date().toISOString() },
```

The chat shows it in the empty field, and Tab puts it there. The hub never sends it by itself. Send `suggestion: null` when the next turn starts.

Next: [Launch, options, continue, history](09-launch-and-history.md)
