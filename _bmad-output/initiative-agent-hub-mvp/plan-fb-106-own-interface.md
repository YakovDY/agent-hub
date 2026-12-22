# FB-106 plan: a whole interface of one's own (2026-12-22)

What the user wants: `docs/backlog.md`, FB-106. Binds AD-11, AD-12, AD-13, AD-21. Built on master plus `fb-83-s1`…`s4` (FB-83 R5, FB-104), which are merged first. Paths are under `packages/` unless they start with another root folder. Read from the code. Probes were run only for the OpenAPI tool and for how zod treats unknown values.

## In short

1. **The own interface lives at `/own/`; the standard one keeps all its addresses.** When a folder is set, opening `/` in a browser goes to `/own/`. `/?ui=standard` always brings the standard one back, without a terminal.
2. **One table of routes, commands and events in the contract**, checked against the running core by tests. OpenAPI 3.1 and a Markdown reference are generated from it.
3. **`@agent-hub/client`**: our web client's own sign-in, event and command code, moved out, without React and texts.
4. **`agent-hub interface create <folder>`** writes a ready start: the example, the library as one file, types, the guide and a brief for an AI. Nothing needs npm.

## Findings that shape the plan

- **An unknown enum value breaks a client today, against AD-11.** `SessionState`, `ActivityKind`, `Origin`, `Holder` and others are closed `z.enum`; one new value makes `Snapshot.parse` throw, and the roster then retries forever (`web/src/state/roster.ts`, `load`). `contract:check` counts a new enum value as additive. Our own client never notices because the core serves it in the same version. An own interface carries its copy of the library and will meet a newer core. The library must fix this (section 3).
- **`schema/v1.json` is not enough for a reader:** no routes, and the data of an event is not tied to its type.
- **The service worker would spoil a naive swap of `/`.** It serves every same-origin file cache-first and keeps it, so an own `app.js` would never update; it also stores each page opened outside `/m/` as the shell of `/`.
- **`Access` is decided in the core only** (`core/src/api/access.ts`): after R5, 32 token routes, 8 public ones, 39 commands, 23 events. `access.test.ts` already walks the registered routes; the new check extends that.

## 1. The description of routes

**Where:** `contract/src/v1/routes.ts`, exported from the contract:

- `ROUTES`: key `"GET /api/v1/snapshot"`; value `{summary, auth: "none" | "device", access, params?, query?, body?, raw?, result, status?, errors, feature?}`. `raw` marks the routes that carry bytes (artifacts, files, uploads).
- `COMMANDS: Record<CommandName, {summary, body, accepted, errors, access}>` and `EVENTS: Record<EventType, {summary, data, access}>`. The types make a new command or event fail the build until it is described.
- `COMMON_ERRORS`: codes any route may answer (`host_not_allowed`, `bad_request`, `internal`), and those of every token route (`unauthenticated`, `token_expired`, `device_unknown`, `role_forbidden`).
- `SOCKET`: frames both ways, close codes and limits (first frame within 5 s, silence 60 s, 4 subscriptions, 1 MiB buffered, 64 KiB per incoming frame).

**Form.** Compared on 2026-12-22 (npm registry, project pages, a probe):

| Option | Result |
|---|---|
| OpenAPI from our table with **`zod-openapi` 6.0.3** (MIT, no dependencies, peer zod 4) | **Chosen**, a dev dependency of the contract. Probe: all 235 named schemas and two sample paths give a document that `@seriousme/openapi-schema-validator` 2.12.0 accepts |
| `@asteasolutions/zod-to-openapi` 9.3.0 | Works from its own registry of routes: a second place beside the table; one dependency |
| `fastify-type-provider-zod` 7 with `@fastify/swagger` | Describes routes inside Fastify: rewrites every handler, and the description would live in the core, not in the contract |
| AsyncAPI 3 for the WebSocket | Its WebSocket binding has the connection's method, query and headers only: no close codes, no sign-in by first message, no replay. **Not now**; it can be generated from the same table later |

OpenAPI 3.2 has no WebSocket either (the word does not occur in the specification). So OpenAPI covers HTTP; the socket is described by our table and printed in the reference, and `openapi.json` carries it under `x-agent-hub-socket` and `x-agent-hub-events`.

A detail from the probe: by default answers get `additionalProperties: false`, which tells readers the opposite of our promise. An `override` removes it (278 places); the document stays valid.

**Generated, committed, never edited:** `contract/schema/openapi.json` and `docs/interface/reference.md` (a small generator of ours: one section per route, command and event, with fields and errors). `npm run contract:check` writes both and also refuses a removed route, command, event or access, or a body field that became required. `v1.json` stays as the base of the data check.

**Proof that the core matches:**

1. *Routes and methods:* the walk of `access.test.ts` compares registered routes with `ROUTES`, `COMMANDS` and `EVENTS` both ways.
2. *Rights:* `access.ts` stays the enforcement, deny by default. The test compares each entry with the table. The duplication is deliberate: a slip in the description must not open a route.
3. *Command bodies:* `registerCommand` and `registerAsyncCommand` report their schema through a test hook like `onRoute`; it must be the same object as in the table. Other bodies are proved by 4.
4. *Answers and errors:* the test API (`core/test/support/api.ts`) gets an `onSend` observer. Every answer in every existing API test is checked: status declared, body fits the schema, **no undeclared field** (compared with the parsed value), error code declared for that route. Violations fail the test that caused them.
5. *Coverage:* `npm run contract:routes` runs the core's API tests with a ledger and fails when a route or command was never seen with a success. It lists declared error codes that were never seen, without failing.

Limit: an error code that no test provokes and nobody declared cannot be found this way. The reference says that an unknown code is a general failure.

## 2. The folder of one's own interface

### Addresses

| Address | Folder set and usable | Not set, missing or broken |
|---|---|---|
| `/`, opened as a page (`Accept: text/html`) | 302 to `/own/`, `no-store`; with the cookie below, the standard one | the standard one, as today |
| `/own/`, `/own/<file>` | the folder's files | 503: a short text with the reason, `agent-hub interface show`, and a link to `/?ui=standard` |
| `/own/<path without extension>` | the folder's `index.html` (client-side routes) | the same 503 |
| `/pair`, `/settings`, `/sessions/…`, `/m/…` and the rest | the standard interface | the same |
| `/?ui=standard`, `/?ui=own` | set or clear the cookie `agent_hub_ui=standard` (`HttpOnly`, `SameSite=Lax`, one year), then go to `/` | the same |

**Why not replace `/` itself:** the standard interface would need another base path, two service workers would fight over one scope, and a bug in the own interface would lock out a phone that has no terminal. With `/own/`:

- the user can always return, also from a phone;
- pairing links, settings, updates, confirmations of another hub and push keep working, so an own interface need not build them and can link to them (`/attention/<id>`, `/settings`);
- both are one origin, so the browser's device key is shared: a browser paired once works in both.

The cookie is a choice of view, never a right; sign-in stays by token only.

**The phone.** `/m/` is not redirected: an installed phone app keeps working and its push taps open requests. A phone that opens `/` gets the own interface. To install it as an app, the author adds a manifest with scope `/own/` and the user adds `/own/` to the Home Screen.

### Setting it

`config.json` key **`interfaceDir`** (string or null). `~` is expanded. A wrong type or a relative path is logged and means "none"; it is never a `ConfigError`, because that would stop the core.

```
agent-hub interface                 same as show
agent-hub interface show            the folder, its state, the addresses, the way back
agent-hub interface set <folder>    checks, writes the key, prints the restart command
agent-hub interface reset           removes the key, prints the restart command
agent-hub interface create <folder> writes the start kit (section 3)
```

- Written with `editAtomically`, like `remote set-origin`. The core reads the config at start; a restart keeps all sessions running.
- The files are read on every request, so a rebuild needs only a page reload.
- `set` refuses: not a folder; no readable `index.html`; the disk root, the home folder, the hub's state folder, its install, or a folder that contains one of these; a folder with `package.json`, `.git` or `node_modules` ("this is the source; give the built folder, for example `dist`"). The reason: `/own/` is served without sign-in, as the standard shell is, so a source folder must not land there.
- `set` always prints: "Whoever can write to this folder, agents included, acts in the hub with your rights."
- The core repeats the checks at start and looks for `index.html` on each page request. Files starting with a dot are never served, nor is a file whose real path is outside the folder.
- `doctor`: a check `interface.folder` (`warn` when unusable) only when the key is set, so the other reports do not change.

**The API cannot set it, and does not show it.** A paired phone, or a script in any interface, could otherwise name a folder that an agent writes to; its code would then run with the user's rights, and any folder could be published without sign-in. The setting needs the computer itself. A test keeps `interfaceDir` out of all API bodies.

### Service worker, headers, updates

- `web/public/sw.js`: requests under `/own` go straight to the network; `CACHE` becomes `agent-hub-shell-v3`, which deletes what an older worker may have kept. The worker's own `addAll("/")` does not ask for HTML, so it still gets the standard shell; a test holds this.
- With the core down, `/` shows the cached standard shell and `/own/` the browser's error. An own interface may register its own worker: `/own/sw.js` gets the scope `/own/` and no more (the core never sends `Service-Worker-Allowed`).
- All `/own/` files: `cache-control: no-cache` with ETag. Unhashed file names are therefore safe.
- **The same CSP as ours:** no inline scripts, no `eval`, nothing from another host. A setting to loosen it: later, if somebody needs it.
- **Switching:** set, restart, open `/`. Back for good: `reset`, restart. Back in one browser: `/?ui=standard`. Nothing has to be cleared for the author's own code; for a stranger's, see below.
- **Updates:** the key lives in `~/.agent-hub/config.json` and the folder is the user's, so an update touches neither. A rollback to a hub without this feature reports an unknown key and shows the standard interface.

### What a stranger's interface could do (the guide says it in these words)

> An interface has all your rights. It can read every conversation and every file your projects share with the hub, start agents, answer their requests for you, and pair another device that stays after you remove the interface. The browser's rules do not stop it from sending what it reads to somebody else. Use only an interface you or your AI wrote, or whose code you have read.
>
> If you ran one you do not trust: `agent-hub interface reset`, restart, clear the site data of the hub's address in the browser, revoke the devices you do not know in Settings, then pair again.

Clearing matters because one origin shares storage and caches, so foreign code could alter the cached standard interface. A separate port, and so a separate origin, would prevent that, but needs a second tunnel address and pairing: later, only if interfaces are ever shared between people.

### Development

- Without a build step: set the folder and reload the page.
- With a dev server on another port: it must proxy `/api` with WebSocket and rewrite `Host` and `Origin` to the hub's address, as `web/vite.config.ts` does. The guide carries this block and says: listen on `127.0.0.1` only.
- **The allowed origins stay as they are:** the hub's own address and the tunnel's, no CORS headers. `allowedHosts` is not for this; it names https hosts of a tunnel.
- A dev server is another origin, so it pairs once itself, with the code from `agent-hub pair`. It works with the real hub: a message sent there is really sent.

## 3. The client library

Package `packages/client`, `@agent-hub/client`. Depends on the contract and `ulid`. No React, no DOM, no texts; works in a browser and in Node 26.

```ts
const hub = createHub({ baseUrl?, store?, fetch?, WebSocket? });   // default: this page's address, IndexedDB
hub.start(); hub.stop();
hub.auth.state / subscribe / pair(code, name)      // unpaired, signing-in, ready, offline, failed
hub.roster.state / subscribe                       // projects, sessions, attention, subagents, providers, connection
hub.request("GET /api/v1/attention/:attentionId", { params, query })      // every route, typed from ROUTES
hub.command("sessions.sendMessage", { sessionId, text }, { commandId? })  // every command, typed from COMMANDS
hub.outcome(commandId)                             // after a lost answer
hub.conversation(sessionId, { agentId? })          // start, stop, loadEarlier, state, subscribe
hub.onEvent(listener)
can(provider, "launch"); providerOf(…); providerText(provider, code, { locale });
```

- **Token:** in memory, renewed after 11 h and after a 401, one sign-in at a time. The key cannot be exported from the browser.
- **Events:** snapshot, then the socket with `resume`; replay, and a new snapshot on `resync` or a gap; reconnect with growing waits.
- **Conversation:** page, then subscription; again after a reconnect; repeated items dropped by `itemId`.
- **Safe repeats:** a lost connection repeats twice under the same `commandId`. After that the error carries the `commandId` and `isUnsettled(error)` says whether it may have run; the caller asks `hub.outcome`. The library never sends a text again under a new id by itself.
- **Newer core:** unknown fields are ignored. When an answer fails its schema *only* because of unknown values (zod codes `invalid_value`, `invalid_union`), the raw answer is passed on and `onUnknown` is told; any other mismatch is an error. The same holds for event data. The probe shows both codes, also for nested values. The author's rule: always have a branch for "something else".
- **What is promised:** the names of `src/index.ts` only (a test holds the list). The pieces our web client wires itself come from `@agent-hub/client/internal`, outside the promise and outside the kit.
- **Older library:** `hub.compatibility` is `client_too_old` when the library's version is below `Meta.minClientVersion`.

### What moves

| From `web/src` | To the library | Stays in the web |
|---|---|---|
| `api/client.ts`, `resend.ts`, `tolerant-items.ts`, `events.ts` | whole | re-export at the old path |
| `auth/device-store.ts` | record and store | `notify`, `alerts` and the key-value part (meadow settings) |
| `auth/session.ts` | key, pairing, token, renewal, device state | notification and alert choices, as a subclass |
| `state/roster.ts` | whole; the database name and key stay, so nobody pairs again | nothing |
| `state/conversation.ts` | whole; a failure is an error value, not a Ukrainian text | the text (the page already passes `describeError`) |
| `api/outcomes.ts`, `isUnsettled` of `state/outcomes.ts` | both | `OutcomeStore`, tied to drafts |
| `providers/capabilities.ts`: `can`, `providerOf`, `providerText` | these three; the locale is a parameter | the legacy provider and view rules |

The typed wrappers of our screens (`api/projects.ts`, `api/machines.ts` and others), drafts, usage, updates and grouping stay. The re-exports keep about 76 importing files and the parallel branches untouched. `provider-remote-core/src/link.ts` stays separate: it runs in the core with its own limits, waiting lanes and clock correction.

### How an outside author gets it while nothing is on npm

**With the hub itself.** `agent-hub interface create <folder>` copies a kit that is built with every release:

```
<folder>/README.md            the guide
        /AGENTS.md, CLAUDE.md the brief: an AI opened in this folder reads it by itself
        /reference/           reference.md, openapi.json
        /site/                the example; site/hub-client.js is the library in one file
        /client/              the same library as a package with types: npm install ./client
        /LICENSES.txt
```

`agent-hub interface set <folder>/site` works at once, without npm or a build. The library is bundled by Vite, already in the repo. The declaration files keep `zod` as their only outside dependency; the contract's declarations are copied in and their imports made relative. `create` refuses a folder that is not empty. After a hub update the author may run `create` into a new folder to get a newer library; there is no duty to.

## 4. The example

`examples/interface-minimal/`: `index.html`, `app.js`, `style.css`, about 350 lines, plain JavaScript modules, no framework, no build. An idea of its own, not our sidebar: **a duty board** with two columns, "Waiting for you" and "Working"; one line per agent.

It shows: not paired (a code field and a link to `/pair`); the live list with the connection state; opening a conversation with live items and "earlier"; sending a message, with the end of a lost command shown honestly; a permission request with what the agent asks to do, Allow and Deny. A question or anything it does not know links to `/attention/<id>` of the standard interface. All agent text goes in with `textContent`; the brief makes this a rule, because an interface with injected code has the user's rights.

**Tests against a real core** (`startDevCore`, temporary home, own port) with the reference plugin and its fake agent, no real `claude`:

- `e2e/src/interface.e2e.test.ts`: the library in Node: pair, snapshot, a live session, conversation, send, answer, core restart (resync), a revoked device. It joins the Linux CI step beside `providers.e2e.test.ts`.
- `npm run interface:smoke`: headless Chrome through the existing helper `e2e/src/memory/cdp.ts`: the example under `/own/` with the real CSP, the four actions by clicks, no CSP error in the console; then `/` to `/own/`, `/?ui=standard`, a standard page first with its service worker and then a changed `app.js` that must show, a removed `index.html`, `reset`. By hand and in the epic gate; exit 77 without Chrome.

## 5. The guide

`docs/interface/README.md`, for a person:

1. What you get, and a first interface in five minutes (`create`, `set`, restart, open).
2. How the hub works for an interface: projects, sessions, states, requests, subagents, providers and their capabilities.
3. Pairing and the key. Live data. Conversations. Commands and what to do when an answer is lost.
4. What to hide: `can(provider, …)` and `session.steer`, never the provider's name.
5. Without the library or in another language: the raw protocol, step by step, with `reference.md`.
6. Development, build settings (Vite `base: "/own/"`), CSP, the phone, one's own service worker.
7. Rights and strangers' interfaces (section 2). The way back.
8. Compatibility. Replacing only the meadow in our client: a change of its code (`web/src/meadow`, mounted by `HubLayout.tsx`), kept by the author as a fork; not a supported extension point.

`docs/interface/AI-BRIEF.md` (copied as `AGENTS.md`), about one page: the goal in a gap to fill in by the person; read `reference/reference.md` first; use `hub-client.js`, do not write sign-in or the socket again; the rules (no inline script, `textContent`, a branch for unknown values, never repeat a text under a new id, never answer a request without the user's press, hide by capability); what may be linked to in the standard interface; how to check the result.

**Promises.** Inside v1 only additions: fields, routes, commands, events, values, error codes. Nothing described is removed or narrowed; `contract:check` enforces it. A breaking change comes as `/api/v2` beside v1 for at least one release. `GET /api/meta` needs no sign-in and gives `apiVersion`, `minClientVersion`, `coreVersion` and `features`; test for a feature, not for a version. Not promised: message texts (`error.message` is for developers), addresses and storage of the standard interface other than `/`, `/pair`, `/settings`, `/sessions/<id>` and `/attention/<id>`.

## 6. What in the core still assumes our client

| Found | Do | Why |
|---|---|---|
| Closed enums against AD-11 | **Fix**, in the library (S4c) | else a newer hub breaks older interfaces |
| Event data not tied to event types | **Fix** (S1) | an author cannot guess it |
| `DEFAULT_WEB_DIST` only, no setting | **Fix** (S2) | the point of FB-106 |
| `PairingCode.url` is `/pair` or `/m/pair`; the CLI prints it | Leave | these addresses stay; the key is shared on one origin |
| Push titles, the worker and tap addresses belong to the standard interface; one subscription per device | Document | a tap opens the standard request page. An own interface may subscribe from its own worker, and then replaces the standard one on that device. Payload: `{v, t, id}` |
| `Project.color`, `shape` and the palette in the contract | Document as optional | harmless; many interfaces want a colour |
| `sessions.markSeen` must be called by the interface that showed the turn | Document | else "new" never clears and the sleep sweep waits |
| An absent `provider` means Claude; reason codes need the provider's `texts` (en, uk) | Document; helpers in the library | old additive fields |
| Core error messages are English | Document: show by `code` | texts belong to the interface |
| `metrics/*`, `folders`, `projects/:id/launch`, `machines/*`, `updates` were made for one screen each | Document as they are | ordinary data, usable elsewhere |
| Kept only in the browser: drafts, the id of an unsettled command, theme, meadow settings, last used agent, open groups, notification choice | Leave; document the unsettled id | presentation of one device. The id matters: keep it with the text until `hub.outcome` answers |
| Pairing and sign-in limits are shared by all clients | Document | a loop in one interface can block others for a minute |

## Stories

One review pass each, two for S2 only if it finds something high. Sizes are changed lines without generated files. Every story: build, typecheck, lint, unit tests, `contract:check`.

| # | Story, main files | Done when | Tests | Size |
|---|---|---|---|---|
| **S1** | **Description of routes.** `contract/src/v1/routes.ts`, `contract/scripts/{contract-check,openapi,reference}.ts`, `core/test/support/api.ts`, `core/test/api/access.test.ts`, test hook in `core/src/api/commands.ts`, `contract:routes` | Every route, command, event and frame is described. A planted extra route, undeclared field, status or code fails a test. `openapi.json` validates. Removing a route fails `contract:check` | contract and core API tests; `contract:routes` | ~1100 |
| **S2** | **Serving `/own/`.** `core/src/api/own-interface.ts` (new), `api/server.ts`, `config.ts`, `main.ts`, `web/public/sw.js` | The address table holds. A bad value never stops the core. Dot files and links out of the folder are not served. No API body knows `interfaceDir` | core API tests per table row, `Host` and `Origin` as today, headers; worker tests with a fake `self` | ~500 |
| **S3** | **CLI.** `cli/src/commands/interface.ts` (new), `main.ts`, `doctor/checks.ts`, `commands/doctor.ts`; folder rules in `platform` so that core and CLI share them | `show`, `set`, `reset` as in section 2, other keys untouched; refusals say what to do; doctor changes only when the key is set | CLI tests, also Windows paths | ~450 |
| **S4a** | **Library: requests and events.** `client/` (new), `client.ts`, `resend.ts`, `tolerant-items.ts`, `events.ts`, device store; re-exports; root `package.json` and build order | Our client is unchanged for the user; a paired browser stays paired | moved tests; a boundary test (no React, DOM or web import) | ~250, plus moves |
| **S4b** | **Library: session, roster, conversation, outcomes, provider helpers** | As above. Notification choices still work | moved tests; web tests unchanged | ~350, plus moves |
| **S4c** | **Library: `createHub`, typed `request` and `command`, tolerance to unknown values, compatibility** | One session with an unknown state no longer empties the list; a malformed answer is still an error; types follow `ROUTES` | unit tests with a "newer core"; type tests | ~500 |
| **S5** | **The kit.** `client/scripts/build-kit.ts`, `scripts/release/lib/stage.mjs` (let the kit's `.d.ts` in), licences, `cli/src/commands/interface.ts` (`create`) | From a release bundle, `create` then `set` works without network. A TypeScript consumer in an empty folder compiles against `./client` | stage and smoke tests; the consumer test; CSP scan of the kit | ~400 |
| **S6** | **The example and its tests.** `examples/interface-minimal/`, `e2e/src/interface.e2e.test.ts`, `e2e/src/interface-smoke.ts`, `select-map.ts`, CI step | Section 4 | these | ~900 |
| **S7** | **Guide, brief, decisions.** `docs/interface/{README,AI-BRIEF}.md`, `docs/index.md`, `environment.md`, `decisions.md` | **An agent in an empty folder, given only the kit, builds a working different interface**; what it stumbled over is corrected in the guide | that trial, against a dev core with the fake agent; links and code blocks checked | ~500 |

**Order.** Lane 1: S1 → S4c. Lane 2: S4a → S4b → S4c. Lane 3: S2 and S3, in parallel once the folder rules are written (S3 first adds them to `platform`). Then S5 → S6 → S7; the example's page can be written while S5 is built. S1, S2, S3 and S4a can start together: they meet only in the root `package.json` and `core/test/support/api.ts`.

Start S4a only after `fb-83-s4` and `fb-102-103` are merged: S4 touches the same files of `web/src/api` and `state`. S1 needs `fb-83-s1` and `s3` merged.

**Total** about 5000 changed lines. The R5 stories of 2026-12-22 took 9 to 28 minutes from the contract commit to their first commit, and fixes after review up to 18 more. By that measure the longest chain (S4a, S4b, S4c, S5, S6, S7) is about three hours with agents, plus the full gate.

**If the night is too short:** S1, S2, S3 and S4 stand on their own. After them an own interface has its place and its description, and the library exists inside the repo.

**Later:** AsyncAPI; publishing on npm; a library served by the hub; a looser CSP; a separate origin; push help in the library; several own interfaces at once; hot switching without a restart.

## Risks

- **S4 moves the sign-in of our own client.** A mistake locks the user's browsers out. Hence three steps, the same database name and record, moved tests, and a check of an already paired browser in the smoke run.
- **S1's observer may find real mismatches** in the core. They are fixed in the description when harmless; a core fix is a separate commit.
- **Generated files** (`openapi.json`, about 10,000 lines) conflict in parallel branches: regenerate, never merge by hand.
- **The kit's types** depend on rewriting declaration imports; if TypeScript 7 makes that hard, the kit ships the contract as a second local package.

## For `docs/decisions.md` when this is built

- AD-21 amended: the core serves one more, optional interface from a local folder at `/own/`; the standard one keeps its addresses and is always reachable at `/?ui=standard`.
- AD-12 amended: interfaces of one origin share the browser's device key.
- AD-11 amended: routes, commands, events and the socket are described in the contract and checked against the core; the tolerance to unknown values is the library's work.

## Question for the user

**Publish `@agent-hub/client` on npm?** Recommended: not now. The kit covers it, npm would add a public name and a duty to keep versions, and it can be decided with FB-105. Nothing here waits for the answer.

## Sources

[zod-openapi](https://github.com/samchungy/zod-openapi), [zod-to-openapi](https://github.com/asteasolutions/zod-to-openapi), [OpenAPI 3.2](https://spec.openapis.org/oas/v3.2.0.html), [AsyncAPI WebSocket binding](https://www.asyncapi.com/docs/reference/bindings/websockets); versions from the npm registry, 2026-12-22.
