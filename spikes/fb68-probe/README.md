# FB-68 probe: model and effort lists for the launch form (2026-12-14)

Setup: Claude Code 2.1.346, `@anthropic-ai/claude-agent-sdk@0.3.333`, run at this repo's root only. Every query is no-turn (input never yields, `persistSession: false`, no prompt), so no model call. Script: `models.mjs` (`node spikes/fb68-probe/models.mjs [model] [effort]`, from the repo root).

## (a) `supportedModels()` / init `models`

- `query.supportedModels()` and `initializationResult().models` are the same array (14 rows here, 186 ms after spawn, no model call). It works from the FB-24 no-turn listing process unchanged: one `query()` yields commands and models.
- Row shape (`ModelInfo` in `sdk.d.ts`): `value` (alias or id, what `--model`/`options.model` takes), `resolvedModel` (canonical id the alias resolves to), `displayName`, `description`, `supportsEffort?`, `supportedEffortLevels?` (`low|medium|high|xhigh|max`), `supportsAdaptiveThinking?`, `supportsFastMode?`, plus undocumented `supportsAutoMode`, `supportsThinkingOff`.
- Rows seen: `default` ("Default (recommended)", resolves to Opus 5.5), aliases `opus`, `fable`, `sonnet`, `haiku`, then full ids (`claude-opus-4-8`, ..., `claude-haiku-4-5-20251001`). All current rows list all five effort levels; `claude-haiku-4-5-20251001` has no `supportsEffort`, so effort is per row, not global.
- The `default` row is "no model argument"; its `resolvedModel` equals the effective default only when no settings override it.

## (b) The effective (project/user default) model

- The `init` **message** (`system/init`) carries `model` but only after a turn starts; `initializationResult()` has **no** model key (keys: commands, agents, output_style, models, account, ..., session_state, capabilities).
- No-turn source: `query.getSettings()` returns `{ effective, sources, served_settings_state, applied }`. `applied.model` is the resolved canonical id (`claude-opus-5-5` here where user settings say `model: "opus"`; `effective.model` is the raw setting `"opus"`), `applied.effort` is the effort Claude Code would send (`"high"` by default). Match `applied.model` against `resolvedModel` of the rows to mark the project default. The hub reads no settings file: Claude Code resolves user, project and local settings itself.
- `getSettings().effective` holds the whole merged settings (hooks, permissions): treat as private, never log or return it; only `applied.model` and `applied.effort` are used.
- With `options.model: "haiku", effort: "low"`: `applied` = `claude-haiku-5-5` / `low`; with `sonnet` + `xhigh`: `claude-sonnet-5-5` / `xhigh`. So the options reach the CLI and `applied` reflects them without a turn.

## (c) Passing an effort level

- CLI: `claude --effort <level>` ("Effort level for the current session (low, medium, high, xhigh, max)"); `--model <model>` for the model.
- SDK: `Options.effort?: 'low'|'medium'|'high'|'xhigh'|'max'` (the SDK passes it as `--effort`; confirmed by `applied.effort` above). `maxThinkingTokens` is deprecated (on Opus 4.6+ on/off only); `thinking` is separate. Settings key `effortLevel` exists (`low|medium|high|xhigh`, `max` is session-only) but is a persisted default, not used for a launch.
- Per model: `supportedEffortLevels` of the row. A level a model does not support is silently downgraded by Claude Code; the hub only offers listed levels.

## Consequence for the hub

One no-turn listing run per cwd yields commands, models and `getSettings().applied`; cache the models next to the commands; the launch passes `model` (SDK `options.model`) and `effort` (SDK `options.effort`) to the session host.
