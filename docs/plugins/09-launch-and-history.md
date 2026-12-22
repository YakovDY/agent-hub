# 9. Launch, options, continue, history

[Contents](README.md) | Back: [Usage and models](08-usage-and-models.md) | Next: [Errors and limits](10-errors-and-limits.md)

## Can it be launched here?

With `launch: true` the hub asks you for each project, before it shows the form:

```ts
"launch.describe": () => ({
  available: true,
  options: [
    {
      id: "greeting",
      kind: "choice",
      labelCode: "opt.greeting",
      choices: [
        { value: "none", labelCode: "opt.greeting.none" },
        { value: "polite", labelCode: "opt.greeting.polite" },
      ],
      default: "none",
    },
  ],
}),
```

You have 3 seconds, so answer from memory. If the agent is not installed, answer `available: false` with a `reasonCode`.

`options` are your own choices in the launch form, for example a permission mode. The most careful value should be the default.

## Texts

Options have no words in them, only codes. The words are in the manifest:

```ts
texts: {
  "opt.greeting": { en: "Greeting" },
  "opt.greeting.none": { en: "None" },
  "opt.greeting.polite": { en: "Polite" },
},
```

`en` is required. `uk` is optional and is shown first, because the hub's screens are in Ukrainian today. A text has at most 160 characters. A code without a text is shown as the bare code.

## Launch

```ts
"session.launch": ({ projectRoot, prompt, title, model, options }) => {
  const greeting = options.greeting === "polite" ? "Dear " : "";
  const name = title ?? prompt.slice(0, 60);
  const session = agent.open(projectRoot, `${greeting}${name}`, model ?? "small");
  hubSessions.add(session.id);
  publish(session);
  send(session, prompt);
  return { sessionId: session.id };
},
```

- Start the agent **in `projectRoot`**, so it reads that project's own instructions.
- Report the session before you return its id, so it is in the hub when the screen opens it.
- The default time limit is 20 seconds, and the hub adds some reserve. If the agent does not start, throw `launch_failed`.
- Pass arguments to a command as a list, `spawn("my-agent", ["--title", name])`. Never build one command string from the user's text.

## Continue

A session that is `asleep` can go on. Declare `continue: true`:

```ts
"session.continue": ({ sessionId, text, model }) => {
  const session = known(sessionId);
  if (session.status !== "closed") throw new ProviderError("live");
  hubSessions.add(sessionId);
  if (model) agent.setModel(sessionId, model);
  send(session, text);
  return { sessionId };
},
```

If your agent makes a new id when it resumes, return the new one. Start it in the session's own recorded folder.

Two programs that write to one session can damage it. If you cannot tell whether another program holds the session, do not offer `continue`.

## History

`history: true` adds older sessions of a project to its menu:

```ts
"history.list": ({ projectRoot, limit }) => ({
  items: agent
    .list()
    .filter((session) => session.status === "closed" && session.cwd === projectRoot)
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
    .slice(0, limit)
    .map((session) => ({
      sessionId: session.id,
      cwd: session.cwd,
      title: session.title,
      state: "asleep",
      lastActivityAt: session.lastAt,
      createdAt: session.startedAt,
      gitBranch: null,
    })),
  nextCursor: null,
}),
```

Give the newest first. If there are more, put any text of your own into `nextCursor`; it comes back as `cursor`. A real plugin should also list sessions of folders inside the project, not only of its root.

## Settings of the plugin itself

Different from the launch options: things the owner of the computer sets once, in `config.json`:

```json
"providerOptions": { "tiny": { "replyMs": 400 } }
```

They come in `welcome` as `options`. **The hub does not check them.** Check them yourself, and refuse to start when they are wrong:

```ts
start: () => {
  if (optionProblem) throw new ProviderError("bad_request", `bad option ${optionProblem}`);
  return {};
},
```

## Remembering small things

```ts
emit("storage.put", { key: "turns", value: agent.turns });
```

After a restart your values are in `welcome.storage`. Keep numbers, ids and times there. Prompts, answers and file contents do not belong there. One value has at most 16 KiB.

## Slash commands

Declare `commands: true` to give the message field a list of commands:

```ts
"commands.list": () => ({
  source: "listing",
  fetchedAt: new Date().toISOString(),
  commands: [{ name: "help", description: "Show what I can do", kind: "builtin" }],
}),
```

`name` is without the slash. `kind` is `builtin`, `user`, `project`, `plugin`, `mcp` or `other`.

Next: [Errors and limits](10-errors-and-limits.md)
