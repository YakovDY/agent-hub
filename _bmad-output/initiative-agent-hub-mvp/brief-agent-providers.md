# Brief: agent providers (FB-15)

Asked by the user on 2026-12-04. Not started. Build it with `bmad-build-auto`, which writes the detailed plan from this brief.

## Goal

Connecting another kind of agent (another vendor's CLI) takes one plugin that reads that agent's sessions. From there the data follows the same path as today: store, event stream, web client. Claude Code is moved behind the same interface and is the only provider we test; other providers are the responsibility of whoever writes them.

## Where the core stands (tip `2db5b8a`)

- All Claude inputs reach `Roster.apply(signal)` (`packages/core/src/domain/roster.ts`, 1947 lines). Its signals (`domain/signals.ts`) are Claude-specific: hooks, `claude agents --json` polls, the Swttch registry, session-host frames.
- Nine domain files import types from `adapters/` (roster, roster-sink, signals, history, conversation, conversation-hub, attention, and the watchdog's model, domain and cpu).
- `main.ts` builds every Claude adapter by hand.
- Already generic: the stored session, events, API, metrics and web client. `Session.steer` already tells clients which controls to show, so a provider that can only watch needs no client change.

## Design

1. **Provider interface** in a small types package. A provider has an `id`, a display name, `start(ctx)` and `stop()`, and reports through `ctx.report(...)`:
   - session seen: id, working directory, process id, title;
   - session state and activity, in the hub's existing values (`SessionState`, `ActivityKind`);
   - session ended.

   Optional parts, each used only when present: subagents, conversation pages, history, send and interrupt, launch, approvals.
2. **Claude as the first provider.** The Claude adapters and the rules that merge their signals move to `providers/claude` and report through the same interface. The shared session store, change events and persistence stay in the domain. No behaviour change.
3. **Session identity.** Sessions gain a `provider` field (default `claude`, additive in the contract, one migration). Other providers' session ids are prefixed with the provider id, so they cannot clash with Claude's.
4. **Loading.** Built-in providers are listed in code. Others are modules the user names by absolute path in `config.json`, loaded at core start; nothing is discovered or downloaded. A provider that fails is logged and switched off without stopping the core.
5. **Boundaries.** `ctx` gives a provider no access to other sessions' data (AGENTS.md: sessions are never merged). A plugin runs inside the core with the user's rights, and the guide says so.

## Done when

- `npm test`, `npm run e2e` and the gated vitest e2e pass with Claude running through the provider interface, with no change in what the web client shows.
- The domain imports nothing from the Claude provider.
- A short guide and a skeleton provider exist. The skeleton is type-checked, not tested.

## Order

Suggested steps, each merged on its own: the interface, the `provider` field and the loader; then Claude's monitoring; then its conversation, approvals and control parts. Start after 6.3 is merged, since both change the contract and add a migration.

Rough estimate: 4-6 hours of work, mostly the move of Claude's rules.
