# Provider plugins

A provider plugin shows another kind of agent (another vendor's CLI) in the hub. It is watch-only: it reports which sessions exist and what they do. The hub shows them in the sidebar and says it cannot steer them. Claude Code is built in and needs no plugin.

## Write one

1. Copy `packages/core/src/providers/skeleton.ts` to a folder outside any client project, as `.ts`/`.mts` (Node strips types only from those), or as plain JavaScript (`.mjs`) with the types removed. Reason: an agent working in a client project could otherwise change the plugin.
2. Give it a unique `id` (`^[a-z][a-z0-9-]{0,31}$`, not `claude`) and a `name` (1 to 64 characters).
3. Replace `readSessions()` with a read of your agent's own session list.

The module's default export has `id`, `name`, `start(ctx)` and optional `stop()`. It reports through `ctx.report(...)`:

- `{type: "session", sessionId, cwd, state: "working" | "waiting" | "idle", title?, pid?, waitingFor?, tool?, activity?}` is the full picture of one live session. Send it whenever something may have changed; the same report again changes nothing.
- `{type: "ended", sessionId, state?: "asleep" | "ended"}` says the session is over (`asleep` by default: only its process is gone).

`sessionId` is yours (`^[A-Za-z0-9._-]{1,90}$`); the hub shows it as `<id>:<sessionId>`. `cwd` must be an absolute path. A session is admitted only when its `cwd` lies under exactly one registered project; anything else is dropped without a trace.

## Configure

In `config.json`:

```json
{ "providers": ["/Users/me/hub-plugins/demo.mjs"] }
```

Paths are absolute (no `~`); a relative one stops the core at start. Plugins start after the API is up. After a core restart, a plugin's sessions are asleep until it reports them again.

## Switch-off

A plugin is terminated for good (its sessions go asleep, one `provider_off` line with `index`, `provider`, `reason`) when: `start_timeout` (not started in 10 s), `error` (it threw, including later), `exit`, `bad_hello` (invalid id or name), `id_taken` (id already used by an earlier entry in `providers`, or `claude`; the order in `providers` decides). A plugin that sends more than 1000 reports within 10 s is switched off with `flood`; the rest is dropped unparsed. A malformed report is dropped and logged once per plugin as `provider_report_invalid`. There is no automatic restart; restart the core.

## Trust

A plugin runs in a worker thread with your rights and can read everything you can. Only name modules you wrote or read. Send no session content anywhere: the hub's logs carry provider ids and codes only, and your plugin should keep to that.
