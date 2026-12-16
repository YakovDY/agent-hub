# Provider plugins

A provider plugin shows another kind of agent (another vendor's CLI) in the hub. It is watch-only: it reports which sessions exist and what they do. The hub shows them in the sidebar and says it cannot steer them. Claude Code is the first-party package `packages/provider-claude` (`@agent-hub/provider-claude`), connected like any plugin and listed by default.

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

An entry is an absolute path (no `~`) or a package name (`@scope/name` or `name`); anything else (`./x.mjs`, `~/x.mjs`) stops the core at start. Plugins start after the API is up. After a core restart, a plugin's sessions are asleep until it reports them again.

FB-49 additions (the full guide is rewritten in P9):

- Claude Code is listed automatically. A config without `"configVersion": 2` is read as legacy: the built-in Claude (`@agent-hub/provider-claude`) is put first in the effective list, and its top-level keys (`hookPort`, `claudeBin`, `poll*`, `swttch`, …) are read as `providerOptions.claude`. With `"configVersion": 2` the list is read as written and the options are given per provider id: `"providerOptions": {"claude": {"hookPort": 47901}}` (they reach the plugin as given; the hub does not check them). Claude is a first-party inline plugin (FB-49 P4): removing `@agent-hub/provider-claude` from a v2 list disconnects it, and the core then boots without a hook port, a hook.url or any Claude session, launch or steer control (the API answers `unsupported` for those). In a legacy config it is always present.
- `index` in the `provider_off` line and in `GET /admin/v1/providers` is the position in the effective list, so a legacy config's first plugin has index 1.
- A plugin written with `defineProvider()` (protocol v2, `@agent-hub/contract/provider/v2`) is restarted after a crash or a hang (3 missed pings): after 1 s, 5 s and 30 s, its sessions asleep meanwhile; a fourth crash within 10 minutes switches it off with `crash_loop`. A v1 plugin (above) is never restarted. A plugin whose `api` is newer than the hub speaks is switched off with `api_unsupported`.

## Switch-off

A plugin is terminated for good (its sessions go asleep, one `provider_off` line with `index`, `provider`, `reason`) when: `start_timeout` (not started in 10 s), `error` (it threw, including later), `exit`, `bad_hello` (invalid id or name), `id_taken` (id already used by an earlier entry in `providers`, or `claude`; the order in `providers` decides). A plugin that sends more than 1000 reports within 10 s is switched off with `flood`; the rest is dropped unparsed. A malformed report is dropped and logged once per plugin as `provider_report_invalid`. There is no automatic restart for a v1 plugin; restart the core.

## Trust

A plugin runs in a worker thread with your rights and can read everything you can. Only name modules you wrote or read. Send no session content anywhere: the hub's logs carry provider ids and codes only, and your plugin should keep to that.
