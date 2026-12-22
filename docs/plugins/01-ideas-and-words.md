# 1. Ideas and words

[Contents](README.md) | Next: [The smallest plugin that works](02-smallest-plugin.md)

## The picture

```text
 your agent                 your plugin                    the hub (core)            screens
 CLI, server,   <------>    one TypeScript file   <----->  checks, stores,   <---->  browser,
 session files              in a worker thread             routes                    phone
                 its own                          JSON
                 language                         messages
```

The plugin is a translator. On the left it speaks your agent's language. On the right it speaks the hub's. The hub never talks to your agent, and never reads your agent's files.

## Three kinds of messages

| Name | Direction | Example | Answer |
|---|---|---|---|
| **note** | hub to plugin | "here are the user's projects" | none |
| **operation** | hub to plugin | "send this text to that session" | a value or an error |
| **event** | plugin to hub | "this session is now waiting" | none |

Everything is plain JSON. A `Date`, a function or a class does not pass. Send times as ISO strings: `new Date().toISOString()`.

You do not write the message code yourself. `defineProvider()` does it: you give it functions, it calls them.

## Words

- **Provider**: the hub's word for one kind of agent. Your plugin is a provider.
- **Project**: a folder the user added to the hub. The hub shows only sessions whose folder is inside a project. All others are dropped without a trace.
- **Session**: one conversation of your agent, with an id that does not change.
- **Live**: the agent process or connection behind the session exists now, so it can take a message.
- **Turn**: the work between one message of the user and the end of the agent's answer.
- **Request**: the agent waits for a decision (a permission or a question). In the code: `attention`.
- **Subagent**: a helper that the agent starts inside a session.
- **Capability**: one thing your plugin can do, named in its manifest.
- **Core**: the hub's background process.

## The one rule that shapes everything

**What you do not declare is hidden.** No `launch` capability, no launch button. No `usage`, no usage indicator. Nothing appears greyed out and nothing breaks. So start small.

There is no switch for an agent in the settings either. An agent is on when its plugin is listed in the hub's `config.json`.

## Before you write code: questions about your agent

Find these answers in your agent's documentation first. They decide what your plugin can do.

1. How do I list its sessions? A command, an API, files on disk?
2. How do I learn that something changed? A stream of events, a hook, or only by asking again?
3. Does a session have a stable id and a working folder?
4. Can another program send a message to a running session?
5. When it asks for permission, who gets the question, and can my program answer?
6. Where is the conversation stored, and does each message have an id?

If only 1 and 3 have an answer, you can still write a useful plugin that watches.

## Three common ways to reach an agent

**A process that speaks JSON lines.** You start it and read its output line by line:

```ts
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const child = spawn("my-agent", ["--json"], {
  cwd: projectRoot,
  stdio: ["pipe", "pipe", "ignore"],
});
createInterface({ input: child.stdout }).on("line", (line) => {
  onAgentEvent(JSON.parse(line));
});
```

`my-agent --json` is invented: use your agent's own command. A child process is not ended for you when the hub stops the plugin, so end it in the `stop` operation (chapter 5).

**A local server or an SDK.** Open the connection when the plugin gets `welcome`, listen for events, call its methods from your operations.

**Files.** Read the session files and look again every few seconds, or watch the folder. You can show sessions and conversations this way, but usually not send messages.

Next: [The smallest plugin that works](02-smallest-plugin.md)
