# @agent-hub/provider-remote-core

The link to a hub on another computer. It is a plugin whose "agent" is another core: it reads that core's API v1 and shows its projects and sessions here. Each linked computer gets its own copy of the plugin in its own thread.

| Where                                                  | What                                                   |
| ------------------------------------------------------ | ------------------------------------------------------ |
| `src/plugin.ts`                                        | the entry point                                        |
| `src/link.ts`                                          | the connection: sign-in, events, loss and return       |
| `src/mirror.ts`                                        | turns the other hub's state into events for this one   |
| `src/road.ts`                                          | the roads there: its own address or through other hubs |
| `src/attention.ts`, `src/subagents.ts`, `src/reads.ts` | requests, subagents, conversations                     |
| `src/pace.ts`, `src/limiter.ts`                        | slows down a burst from the other side                 |

Works today: seeing projects and sessions, reading conversations live, answering requests. In work: launching and writing on the other computer.

You do not list this plugin in `config.json`. It starts when you link a computer in the settings.

```sh
npx vitest run --project @agent-hub/provider-remote-core
AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/machines.e2e.test.ts
```

## Do not break

- An upload over 50 MB starts slowly (`HEAD_BYTES`, `HEAD_STEPS` in `bytes.ts`) and writes nothing after an answer: without it a refusal behind `tailscale serve` is lost in a broken write (`docs/decisions.md`, 2026-12-22, FB-83 R8).
- It uses only the public API of the other hub, which may be older or newer than this one. Skip what you do not know.
- Paths of the other computer are only text here. Never open or compare them with local paths.
- A lost connection is not an empty list. Do not remove projects because the other side is silent.
- An answer must reach exactly the request the person saw.
- Two hubs that link to each other must not show each other's copies in a circle.
- A gateway's refusal (`details.at` = `gateway`, a `gateway_*` code, a close reason starting with `gateway:`) is about the road. Only the computer's own refusal means `unpaired` (FB-116).
- A change of road keeps the session ids and what is mirrored; the core works out the roads and signs in at the gateways, so no key of a gateway reaches this plugin.
- `pairing.create` passes on the code alone; the address the other computer sends with it is not used (FB-116).
