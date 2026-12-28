# FB-115 probe: Claude Code's prompt suggestions through the Agent SDK (2026-12-28)

Setup: Claude Code 2.1.358, `@anthropic-ai/claude-agent-sdk@0.3.333`, a claude.ai login, haiku, an empty temp folder, `settingSources: []`, `persistSession: false`. Run from this directory: `../e02-probe/clean-env.sh node suggest.mjs` (about 45 s, eight short turns, under 0.01 USD). Output: `out.txt`.

## Findings

- **It works with `promptSuggestions: true`.** After a turn's `result` the stream carries `{type: "prompt_suggestion", suggestion, uuid, session_id, written_at}`. Examples: "yes, add the unit test", "run the test".
- **Without the option nothing comes** (two turns, 6 s each).
- **Never after the first turn** (15 s waited; the SDK's typings say the same).
- **It comes 0.65 to 1.33 s after the `result`** (four samples), so the session is already idle.
- **A message sent right after the `result`** got no suggestion for the turn before it.
- **It cannot be switched off live:** `applyFlagSettings({promptSuggestionEnabled: false})` is accepted, and a suggestion still came after the next turn.
- **Cost:** not told apart from the turn's own; the whole run's turns cost 0.0003 to 0.001 USD each. On a long conversation it is one more read of the cached context per turn.

## From the SDK's typings, not tried here

Suppressed after API errors, in plan mode, near or at the plan's usage limit, by `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false` and by `promptSuggestionEnabled: false` in the user's settings.

## Swttch 0.39.5 (read in its code, not tried)

It starts the CLI with `--prompt-suggestions true` and shows the result in its own panel. No code was found that hands it to another program, so the hub cannot offer it for a PhpStorm session.
