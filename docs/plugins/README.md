# Write a plugin for your agent

This guide shows, step by step, how to connect another AI agent to agent-hub: a command-line tool, a server with an API, or something you wrote yourself. It is written for a person who types the code by hand. You need to know basic TypeScript. You do not need to know how the hub works inside.

By the end of chapter 2 you will have a plugin that shows a session in the hub. Every later chapter adds one ability. You can stop after any chapter: the hub shows only what your plugin says it can do.

## The chapters

| | Chapter | After it |
|---|---|---|
| 1 | [Ideas and words](01-ideas-and-words.md) | you know what a plugin is and what the hub expects |
| 2 | [The smallest plugin that works](02-smallest-plugin.md) | a session of yours is in the hub |
| 3 | [Sessions](03-sessions.md) | the hub shows what your agent does right now |
| 4 | [The conversation](04-conversation.md) | you can read the chat |
| 5 | [Sending messages](05-sending.md) | you can write, interrupt and stop |
| 6 | [Permission requests and questions](06-requests.md) | you can answer the agent from the hub or the phone |
| 7 | [Subagents](07-subagents.md) | helpers are shown, and silent ones are noticed |
| 8 | [Usage and models](08-usage-and-models.md) | limits are visible, the model can be switched |
| 9 | [Launch, options, continue, history](09-launch-and-history.md) | you can start and resume work from the hub |
| 10 | [Errors and limits](10-errors-and-limits.md) | failures are shown as clear messages |
| 11 | [Testing](11-testing.md) | the plugin is checked without a hub |
| 12 | [Connect it to your hub](12-connect.md) | the plugin runs in the real hub |
| 13 | [Debugging](13-debugging.md) | you know where to look |
| 14 | [Security, versions and the final check list](14-security-versions-checklist.md) | the plugin is ready for others |

## The code of this guide

All code is in [`examples/provider-tutorial/`](../../examples/provider-tutorial/). It is type-checked and tested, so when a snippet here and the file differ, trust the file.

- `minimal.ts`: the plugin of chapter 2.
- `tiny-agent.ts`: "Tiny Agent", an invented agent. It stands where your agent goes. It never calls a model and costs nothing.
- `plugin.ts`: the plugin of chapters 3 to 9. Comments in it name the chapter.
- `harness.ts` and `plugin.test.ts`: the tests of chapter 11.

[`examples/provider-reference/`](../../examples/provider-reference/) is a second, larger example. It shows every ability of the protocol, also the rare ones.

## Guide or reference?

- This guide explains one thing at a time, in the order you build it.
- [`docs/providers.md`](../providers.md) is the reference: every field, operation, event, timeout and limit in tables.
- [`packages/contract/src/provider/v2.ts`](../../packages/contract/src/provider/v2.ts) is the protocol itself, as schemas. If the texts and the schemas disagree, the schemas win.

## An honest note

Claude Code is the only real agent connected today, and its plugin is part of the hub. The protocol for other plugins is tested end to end with the reference plugin and its fake agent, but nobody has connected a second real agent with it yet. If you are the first and something does not fit, please open an issue.
