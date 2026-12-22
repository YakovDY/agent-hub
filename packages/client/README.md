# @agent-hub/client

**The client library of an agent-hub core**, for an interface of your own: sign-in, every route and command, live projects, sessions and conversations. No React, no DOM, no texts; it works in a browser and in Node 26. Our web client is built on it.

The data and its rules are those of [`@agent-hub/contract`](../contract/README.md); the types are re-exported here.

## A complete example

An interface that lists the agents and sends one a message. The page has a `<ul>` and an `<output>`.

```ts
import { commandIdOf, createHub, isUnsettled } from "@agent-hub/client";

const hub = createHub(); // the page's own address, the key in IndexedDB

const list = document.querySelector("ul") as HTMLElement;
const status = document.querySelector("output") as HTMLElement;

function render() {
  status.textContent = `${hub.auth.state.status}, ${hub.roster.state.connection}`;
  list.replaceChildren(
    ...hub.roster.state.sessions.map((session) => {
      const item = document.createElement("li");
      // A newer hub may send a state this code does not know: show it as it is.
      item.textContent = `${session.title ?? session.sessionId}: ${session.state}`;
      if (session.steer.message) item.onclick = () => void say(session.sessionId);
      return item;
    }),
  );
}

async function say(sessionId: string) {
  const text = prompt("Message");
  if (!text) return;
  try {
    await hub.command("sessions.sendMessage", { sessionId, text });
  } catch (error) {
    const commandId = commandIdOf(error);
    if (!commandId || !isUnsettled(error)) {
      status.textContent = `not sent: ${String(error)}`;
      return;
    }
    // The answer was lost. Never send the text again before the hub says what became of it.
    // It cannot say while the connection is down: keep the text and the id, and ask again later.
    const outcome = await hub.outcome(commandId).catch(() => null);
    status.textContent = `the message: ${outcome?.state ?? "not known yet"}`;
  }
}

hub.auth.subscribe(render);
hub.roster.subscribe(render);
hub.start();

// Once per browser: open this page with `#code=` and the code that `agent-hub pair` prints.
const code = new URLSearchParams(location.hash.slice(1)).get("code");
if (code) {
  history.replaceState(null, "", location.pathname); // a code works once
  hub.auth.pair(code, "My interface").catch((error: unknown) => {
    status.textContent = `not paired: ${String(error)}`;
  });
}
```

In Node, or to keep the key elsewhere: `createHub({ baseUrl: "http://127.0.0.1:47800", store: memoryStore() })`. A memory store forgets the pairing when the process ends.

## What there is

| Call                                                                                                    | What it does                                                                          |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `createHub({ baseUrl?, store?, fetch?, WebSocket?, onUnknown? })`                                       | one client of one core; nothing happens until `start()`                               |
| `hub.start()`, `hub.stop()`                                                                             | signs in and follows the live data; closes the socket and the timers                  |
| `hub.auth.state`, `subscribe`, `pair(code, name)`, `retry()`                                            | `loading`, `unpaired`, `signing-in`, `ready`, `offline`, `failed`                     |
| `hub.roster.state`, `subscribe`                                                                         | `projects`, `sessions`, `attention`, `subagents`, `providers`, `health`, `connection` |
| `hub.request("GET /api/v1/…", { params, query, body })`                                                 | every route, typed                                                                    |
| `hub.command("sessions.sendMessage", { sessionId, text }, { commandId? })`                              | every command, typed; answers the whole envelope                                      |
| `hub.outcome(commandId)`                                                                                | what became of a command whose answer was lost                                        |
| `hub.conversation(sessionId, { agentId? })`                                                             | `state`, `subscribe`, `start`, `stop`, `loadEarlier`, `reload`                        |
| `hub.onEvent(listener)`                                                                                 | every event as it arrives                                                             |
| `hub.meta`, `hub.compatibility`, `hub.subscribe`                                                        | `client_too_old` when the core asks for a newer library                               |
| `can(provider, "launch")`, `providerOf(providers, session)`, `providerText(provider, code, { locale })` | decide what to show by capability, never by an agent's name                           |

## Rules

- **A text is never sent twice by the library.** A lost connection repeats a command under the same `commandId`, so the core acts once. After that the error carries the id (`commandIdOf`); while `isUnsettled(error)`, ask `hub.outcome` and keep the text until it answers `done`, `never` or `unknown` (`running`: ask again). A new press of the user is a new command.
- **A newer core adds values.** An unknown state, kind or reason is passed on as sent (and `onUnknown` is told), although the type does not name it. Always have a branch for "something else". An unknown error `code` is a general failure.
- **Agent text is data.** Put it into the page with `textContent`, never as HTML: an interface has all your rights in the hub.
- The key cannot be exported from the browser, and every interface of one origin shares it: a browser paired once works in all of them.

- **Your listeners are your own.** An error in one is reported to the console and stops nothing of the library.

`@agent-hub/client/internal` holds the pieces that our own web client wires itself. It is no part of the promise: names in it change without notice.

## The start kit

`scripts/build-kit.ts` (`npm run kit:build`, part of `npm run build`; a release passes its version) writes what `agent-hub interface create` copies: `examples/interface-minimal/` as `site/`, the main entry as one file (`hub-client.js`) and as a package with types (`client/`, with the contract's and zod's declarations inside, so it needs nothing), the reference, `docs/interface/` and the licences. `internal` is not in it. Do not break: `kit-jitless.ts` stays the first import (the core's CSP has no `'unsafe-eval'`), and a new import of a public type from a fourth package fails the build.

## Test

```sh
npx vitest run --project @agent-hub/client
npm run typecheck
```
