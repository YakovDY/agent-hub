# End-to-end tests

They start a real core in a temporary folder on free ports. Your installed hub is not used.

| What                                     | Command                                                                                                                      | Real Claude Code? |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| plugins, with the fake agent             | `AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/providers.e2e.test.ts`                                          | no                |
| an interface of one's own, the library   | `AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/interface.e2e.test.ts`                                          | no                |
| the example page in headless Chrome      | `npm run interface:smoke [-- --shots <dir>]` (exit 77 without Chrome)                                                        | no                |
| every control and menu inside the window | `npm run controls:check [-- --shots <dir>]` (exit 77 without Chrome)                                                         | no                |
| two linked hubs                          | `AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/machines.e2e.test.ts`                                           | no                |
| a hub through another one (FB-116)       | `AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/machines-gateway.e2e.test.ts`                                   | no                |
| the page of another computer (FB-116)    | `AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/machines-open.e2e.test.ts`                                      | no                |
| a released old hub linked (FB-83)        | `AGENT_HUB_E2E=1 npx vitest run --project @agent-hub/e2e src/machines-old.e2e.test.ts` (needs the bundles; before a release) | no                |
| what your change can break               | `npm run e2e:changed`                                                                                                        | usually yes       |
| the whole gate                           | `npm run e2e`                                                                                                                | yes               |
| browser memory with the meadow (macOS)   | `npm run memory`                                                                                                             | no                |

Run `npm run build` first. **"Yes" means it uses your Claude account and costs usage.** Those tests use the cheapest model, but look first with `npm run e2e:changed -- --dry-run`, which only prints the plan.

Without `AGENT_HUB_E2E=1` these tests are skipped, so `npm test` is always free.

| Where                     | What                                      |
| ------------------------- | ----------------------------------------- |
| `src/run.ts`, `src/gate/` | the gate: a fixed list of steps in groups |
| `src/*.e2e.test.ts`       | the other tests, one topic in a file      |
| `src/support/`            | starting a core, pairing, cleaning up     |
| `src/select-map.ts`       | which tests belong to which files         |
| `src/memory/`             | the memory check and its limits           |

## Do not break

- A test uses its own temporary hub folder and its own ports. Never `~/.agent-hub`, never 47800.
- It stops only processes it started.
- It writes only invented texts, and leaves no settings behind.
- Do not run two runs with real Claude Code at the same time, and do not edit files during one.
- A new folder in the repository needs a line in `src/select-map.ts`. Without it a change there selects every test.
