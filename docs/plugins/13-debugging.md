# 13. Debugging

[Contents](README.md) | Back: [Connect it to your hub](12-connect.md) | Next: [Security, versions and the final check list](14-security-versions-checklist.md)

## First: is it on?

```sh
agent-hub status
```

For the development hub:

```sh
AGENT_HUB_HOME="$HOME/.agent-hub-dev" node packages/cli/bin/agent-hub.mjs status
```

When a plugin is off, the reason stands behind it.

| Reason | What to do |
|---|---|
| `resolve_failed` | a package name in `providers` was not found |
| `error`, `exit` | the plugin threw or ended before it said hello; often the path in `providers` is wrong |
| `prepare_failed` | only for plugins that are part of the hub: it could not take its resources, such as a port |
| `bad_hello` | the manifest breaks a rule: check the id, the text lengths, the capability names |
| `id_taken` | another plugin has this `id`, or you used `claude` |
| `api_unsupported` | the hub is older or newer than the `api` you ask for |
| `start_failed` | your `start` threw; often a wrong option |
| `start_timeout` | the plugin did not say hello, or `start` took more than 10 seconds |
| `flood` | more than 1000 events in 10 seconds |
| `crash_loop` | it crashed four times in 10 minutes |

After a fix, restart the hub.

## Second: the hub's log

The log is in `~/.agent-hub/logs/core-<date>.jsonl` (`~/.agent-hub-dev/logs/` for the development hub). The date is in UTC. Each line is one JSON object. To see only what is about plugins:

```sh
grep '"provider_' ~/.agent-hub/logs/core-*.jsonl | tail -20
```

| Line | Meaning |
|---|---|
| `provider_off` | switched off, with the reason |
| `provider_restarting` | crashed; will be started again |
| `provider_event_invalid` | the event has a wrong shape |
| `provider_event_dropped` | the shape is right, but it cannot be used: see `code` |
| `provider_event_too_large` | over 256 KiB |
| `provider_op_failed` | an operation failed |
| `provider_result_invalid` | an operation returned a wrong shape |
| `provider_storage_refused` | a stored value is over a limit |

Lines about a wrong or dropped event come **once** for each plugin and kind of event. So read the log from the last start.

The log never holds values, because they may be private. To see which field is wrong, run the unit tests: the harness of chapter 11 prints the full reason.

## Third: your own messages

`console.log` in a plugin goes nowhere: the hub throws away what a plugin prints. While you work, write to a file:

```ts
import { appendFileSync } from "node:fs";

const debug = (text: string) =>
  appendFileSync("/tmp/my-agent-plugin.log", `${new Date().toISOString()} ${text}\n`);
```

Take it out before you share the plugin. Such a file quickly collects private text.

## Common problems

| You see | Usual cause |
|---|---|
| The plugin is on, but no sessions | the `cwd` is in no project of the hub, or the project is switched off |
| Still nothing | the first `session.upsert` had no `cwd` or no `state` |
| Sessions vanish after a restart | you do not send everything again on `welcome` |
| No message field | `message` is missing in `capabilities` or in `steer` |
| The chat is empty | `conversation` is not declared, or `conversation.page` fails: look for `provider_op_failed` |
| The chat reloads all the time | item ids change between reads, or `headItemId` is not the newest item |
| A request card does not appear | the kind is not declared, or the session was not reported before the request |
| A card stays after you answered elsewhere | `attention.resolved` was not sent |
| A session shows "thinking" while a tool runs | you sent the state after the activity; see chapter 3 |
| "Cannot find package @agent-hub/contract" | the link of chapter 12 is missing |

Next: [Security, versions and the final check list](14-security-versions-checklist.md)
