---
title: 'FB-49 P6 — Claude control on provider API v2'
type: refactor
ticket: ''
created: '2026-12-16'
status: partial
route: full
route_source: pinned
risk: medium
review: quick
review_source: pinned
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-provider-plugins/arch-epic-provider-plugins/arch-epic-provider-plugins.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-49-p5-read-side.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/plan-fb-49-p9-reference-plugin.md'
deferred: []
---

## Intent

After P5 the core read Claude through the gateway but still steered it through the `ClaudeWiring.steer` seam (launcher, sender, host links, Swttch channel). P6 moves the control side to v2 ops of the Claude plugin, reached only through the `ProviderGateway`, and extends the boundary test.

## Design (as built)

- **Core:** `api/steer-control.ts` defines `ControlPort` (`message`, `interrupt`, `stop`, `setModel`, `launch`, `continue`). `gatewayControl` serves it through the gateway: it checks uploads (`AttachmentDelivery.precheck`) into `DeliveredAttachment[]`, mints the `hubMessageId`, calls the op, and turns an `ApiError` into the command refusal shape. `steer-commands.ts` keeps only hub-generic work: `commandId` idempotency, `markSessionSeen`, the FB-72 settings records (`pluginModelSent`, `recordModel`, `chooseEffort`, `hostReported`; the plugin channel is told apart by the op's `delivery`), `project_not_found`, `session.added` via the roster.
- **Plugin (`provider-claude/src/control-ops.ts`):** `session.message|interrupt|stop|setModel|launch|continue` and `launch.describe` run on the same sender, host links, Swttch route and launcher as before (`senderControl` in the core is the single implementation of message/interrupt/stop/setModel; the plugin builds it from its parts). The plugin writes the answer-ledger entries (begin/commit/abort, interrupt metric), resolves `projectRoot` to a project id, refuses a launched session that never reached the roster (`launch_failed` stage `init`), and calls `expectInterrupt` before a host interrupt/stop.
- **Errors:** new result code `refused` carrying `{status, code, message, details}` (validated by `mapProviderError`: 4xx/5xx, closed `ErrorCodes` list). API statuses and codes are unchanged. Contract additions (additive, v2 subpath only): `deviceId?` on `session.message|interrupt|launch|continue`, `delivery?` on the `session.setModel` value, `refused` in `ProviderErrorCodes`.
- **Launch choice:** `providers/launch.ts` (`LaunchService`): `candidates(projectId)` (per launch-capable plugin: `launch.describe` + `markersMatch`), `pick(projectId, provider?)`. Route `GET /api/v1/projects/:id/launch`. Claude's `launch.describe` returns the `permissions` option (codes already in the web catalogue) and `available` from `claudeBin`.
- **Continue:** `gatewayControl.continue` targets the session's roster provider; a session only the history knows goes to `claude` (the one history source, as in P5). The AD-42 holder guard stays inside the Claude launcher, so it still runs in one synchronous step with the in-flight reservation.
- **Install:** `agent-hub install` writes the explicit form (`explicitProviderConfig` in `config-defaults.ts`), backing the old `config.json` up.
- **Boundary test:** `packages/core/src/boundary.test.ts` (moved from `domain/`): domain check kept; checks 1 and 2 are ratchets (a known-offender list that only shrinks), 3 and 5 enforced, 4 `it.todo` "pending P4b".
- **SDK dependency:** the core's `package.json` already had no `@anthropic-ai/*` dependency after P4/P5; check 3 now guards it.

## Milestones

- M1 `04608b6` message, interrupt, stop as plugin ops, gateway control port, `refused` mapping.
- M2+M3 `7ed9083` setModel (host and Swttch paths), launch, continue (+takeOver), `launch.describe`, `LaunchService`, launch route.
- E2E `0ea9943` reference-plugin steps: launch (no `provider`, options/model/effort), message, interrupt, stop, continue, setModel (`steer`, `setting_change`), launch candidates, `markersMatch`, `provider_required`.
- M4 install config, boundary test, decisions entry.

## Not done (remains)

- Done by P6b (`plan-fb-49-p6b-control-rest.md`): `attention.answer` and the watchdog status ask as gateway ops: the attention store still attaches the Claude producer in-process (`AttentionProducer`: sync `vet`/`settle`/`reconciled`), and the watchdog and its `askStatus` run inside the plugin on the sender; making `deliver` a gateway op needs a gateway-backed producer and an async `vet`.
- Core's `senderControl` and `steer-ports.ts` (host frames, Swttch types) still live in the core to serve the API test harness; they move into the plugin when the harness drives the steer commands through a fake gateway. Boundary check 1 lists them.
- Upload e2e (`it.todo`): the reference plugin has no `uploads` capability.
- `ClaudeWiring.steer` is still handed to `steer-commands` for the harness path and the watchdog; `ClaudeWiring.setContinueLocate` stays.
- Done by P6b: partial setModel failure (model switched, effort refused) records the model change only when the whole op succeeds (previously the model record was written before the effort frame).
