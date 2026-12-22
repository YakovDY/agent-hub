# 10. Errors and limits

[Contents](README.md) | Back: [Launch, options, continue, history](09-launch-and-history.md) | Next: [Testing](11-testing.md)

## Say no with a code

Throw a `ProviderError` from an operation:

```ts
throw new ProviderError("busy", "still working", { details: { reason: "turn_running" } });
```

The hub turns the code into its own error, and the screen shows a sentence for it.

| Code | Use it when |
|---|---|
| `bad_request` | the arguments make no sense for your agent |
| `session_not_found` | you do not know this session |
| `not_live` | the session is not running |
| `live` | it is running, so it cannot be continued |
| `busy` | it cannot take this now |
| `not_working` | there is nothing to interrupt |
| `limit` | your agent allows no more sessions |
| `launch_failed` | the agent did not start |
| `transcript_unavailable` | the conversation cannot be read now |
| `unsupported` | it cannot do this at all |

Any other code, any other kind of error and any timeout reach the user as "sending failed" (`channel_failed`). The message text is for you. Do not put prompts or file contents in it.

## Time limits

| Operation | Time |
|---|---|
| `launch.describe` | 3 s |
| `session.message`, `session.interrupt`, `session.stop`, `session.setModel` | 5 s by default (`hostCommandTimeoutMs`) |
| `session.launch`, `session.continue` | 20 s by default (`launchTimeoutMs`) |
| `conversation.page`, `history.list`, `attention.answer`, `start` | 10 s |
| `usage.refresh` | 15 s |
| `models.list`, `commands.list` | 25 s |

The hub waits a little longer than the first two lines say (2 s and 20 s), so that your own error arrives instead of its timeout. Do not count on the reserve.

The owner can give an agent that starts slowly more time: `"providerOptions": { "tiny": { "launchTimeoutMs": 40000 } }`.

## Size limits

| What | Limit |
|---|---|
| one event | 256 KiB |
| one result | 8 MiB |
| events | 1000 in 10 seconds; more switches the plugin off |
| open requests | 100 |
| running subagents | 200 in a session, 1000 in all |
| stored values | 16 KiB each, 1 MiB and 10 000 keys in all |
| texts of the manifest | 500, each up to 160 characters |

The event limit is easy to hit when an agent streams its answer word by word. Do not send an event for every word. Collect them and send one `conversation.changed` every 300 ms at most.

## What happens when something is wrong

- **A wrong event** is dropped. The hub writes one line to its log and goes on.
- **A wrong result** counts as a failed operation.
- **A crash**: the hub restarts your plugin after 1, 5 and 30 seconds. The fourth crash within 10 minutes switches it off.
- **No answer to pings** three times in a row counts as a crash. So never block: no endless loops, no `execSync` that runs for a minute.

An error inside an operation is not a crash. An error in a timer or an event handler that nobody catches is one. Catch errors where you read from your agent: one broken line must not stop everything.

A plugin that is off stays off until the hub restarts. The hub itself and the other agents go on working.

Next: [Testing](11-testing.md)
