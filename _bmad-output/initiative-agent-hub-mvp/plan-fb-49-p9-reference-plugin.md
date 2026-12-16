---
title: 'FB-49 P9 — Reference plugin, fake agent, docs, providers e2e'
type: feature
created: '2026-12-16'
status: in-review
baseline_revision: '6c35a68'
route: full
risk: medium
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-49-p1-contract.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-49-p2-runtime.md'
  - '{project-root}/packages/contract/src/provider/v2.ts'
---

<intent-contract>

## Intent

**Problem:** API v2 and the provider runtime exist (P1, P2) but nothing speaks them end to end: no example for plugin authors, docs still describe v1 only, and the runtime has no test through a real core.

**Approach:** One reference plugin (`examples/provider-reference/`, `defineProvider()`) with a fake agent process covering every capability; `docs/providers.md` rewritten for v2 (v1 still supported, watch-only); `e2e/src/providers.e2e.test.ts` driving a dev core with the plugin only (no real `claude`); select-map rule; the FB-15 skeleton removed.

## Boundaries & Constraints

**Always:** the plugin imports only `@agent-hub/contract/provider/v2` (+ one type from `@agent-hub/contract`); every message JSON-only; metadata-only storage; e2e under 90 s, no real `claude`; steps that need P4/P5/P6/P8/P11 wiring are `it.todo` naming the story.

**Never:** touch `packages/core/src/providers/claude/**`, attention/watchdog domains, web, or `docs/pause-status.md` / `docs/backlog.md`; edit `main.ts` beyond one clearly commented option (`restartDelaysMs`, dev only).

## I/O & Edge-Case Matrix

| Scenario | Expected |
|---|---|
| reference plugin only (`configVersion: 2`) | `Snapshot.providers` = `[reference]`, state `on`, manifest capabilities and texts visible; admin lists api 2 and agent `fake-agent` |
| `session.upsert` in a registered project | session `reference:<id>` with steer, model, effort, activity, context, toolErrorAt |
| upsert outside every project | dropped |
| notice / capabilities.changed / usage.updated | `provider.updated` / `provider.updated` / `provider.usage` |
| crash x4 | restart (sessions asleep, welcome again, storage `boots` grows) then `off crash_loop` |
| > 1000 events / 10 s | off `flood`, no restart |
| v1 plugin beside it (legacy config) | listed `claude, reference, watcher`; v1 session watch-only |

</intent-contract>

## Code Map

- `examples/provider-reference/plugin.ts`, `fake-agent.ts`, `plugin.test.ts`, `package.json`, `tsconfig.json` -- new workspace package.
- `e2e/src/providers.e2e.test.ts` -- new; `e2e/src/select-map.ts` (+ test) -- `providers` file and rules.
- `docs/providers.md` (rewrite), `docs/environment.md` (select table), `docs/decisions.md`, `docs/index.md`.
- `packages/core/src/main.ts` -- `restartDelaysMs` from `AGENT_HUB_PROVIDER_RESTART_MS` (dev only); `packages/core/src/providers/skeleton.ts` removed.
- root `package.json` (workspace, typecheck), `vitest.config.ts` (`examples/*`), `biome.json` (`examples/**`), `package-lock.json`.

## Tasks & Acceptance

- [x] reference plugin + fake agent covering sessions, activity, tool errors, background tasks, attention, subagents, conversation, history, launch/continue/message/interrupt/stop/takeOver, commands, models/effort, uploads (attachments folded into the prompt), artifacts, usage, context (+ categories), diagnose, notices, capabilities.changed, storage, project markers.
- [x] plugin unit test (every op and event validated with the contract schemas).
- [x] `docs/providers.md` rewrite (nine sections, AI prompt, legacy v1).
- [x] providers e2e (4 cores, ~4 s) with `it.todo` for P4/P5/P6/P8/P11 steps.
- [x] select-map rule, `E2E_FILES` gains `providers`, skeleton removed.

**Acceptance Criteria:**
- Given the repo, `npm run build`, `npm run typecheck`, `npx biome check .`, `npm run contract:check`, `npm test` pass; the providers e2e passes in < 90 s without a real `claude`.

## Design Notes

- The fake agent announces a session before the launch reply names it; the plugin re-sends the upsert once it claims the session for the hub (`claimForHub`).
- A gone session sends a partial `session.upsert {steer}` before `session.ended`; the core currently recomputes steer for asleep sessions, so `continue` from a plugin is a P6 todo.
- Attachments: the hub delivers files by path; this agent only reads text, so the plugin appends `[attached name: path]` to the prompt.

## Auto Run Result

Status: done. One Opus review pass: 0 high, 5 medium, 9 low. Patched: `start` waits for the agent connection (medium), take-over made real in the fake agent, conversation paging by position, crash e2e backoff 600 ms and exact boots wait, select-map no longer maps `runtime.ts`/`resolve.ts`/`channel.ts` to `providers` only, plus lows (unique socket path, malformed agent line, 20 s launch timeout, `--socket` check, socket cleanup, e2e agent exits with parent, docs). Not patched (low): `rig()` leak when core start fails; `main.ts` helper placed after `await main()`; `forget` comment. No follow-up pass (no high).
Verification: build, typecheck, biome, contract:check, `npm test` (3171 passed) all green; providers e2e 16 passed + 17 todo in ~6 s, stable over 4 runs.
