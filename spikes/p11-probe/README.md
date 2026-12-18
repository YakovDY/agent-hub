# FB-49 P11.0 probe: context-window fill from `getContextUsage()` (2026-12-18)

Setup: Claude Code 2.1.352, `@anthropic-ai/claude-agent-sdk@0.3.333`, a Claude Max login, haiku, run once under the machine-wide e2e lock from this directory: `../e02-probe/clean-env.sh node context.mjs`. Fresh temp folder, `settingSources: []`, `persistSession: false`. Two short turns, 0.0044 USD in total. Output: `out.txt` (counts, row ids and timings; no paths or tool names).

## Q1. Does it cost a model turn?

No. No stream message arrived during any of the 12 calls, idle or mid-turn. Before the first turn the stream was still empty after three calls. After three calls during the first turn and five between the turns, the second turn's result added only its own tokens (2 input, 4 output, 338 cache write, 18 870 cache read).

## Q2. How long does it take?

| Moment | `detail: "summary"` | `detail: "full"` |
|---|---|---|
| idle, before the first turn | 5–11 ms | 764 ms |
| working (a Bash tool running) | 4–10 ms | 218 ms |
| idle, after a turn | 3–6 ms | 206 ms |
| after `setModel` | 3–4 ms | not measured |

One run, one or two samples per cell. `full` (the default) asks the token-count API per category; after a turn it gave the same `totalTokens` as `summary`, and category rows a few percent apart. **Always pass `detail: "summary"`.**

## Q3. Shape

`categories[]` `{id, name, tokens, color, kind}`, `totalTokens`, `maxTokens`, `rawMaxTokens`, `percentage` (integer), `model`, `autoCompactThreshold`, `apiUsage`, plus memory-file paths, MCP tool and skill names, which must never leave the host. The whole answer was 16–26 KB; the numbers the hub needs are under 1 KB. Kinds seen: `used`, `free`, `buffer`, `deferred` (`deferred` rows are outside the window and not in the total).

## Q4. Which window? Two surprises

- **`maxTokens` settles only with the first turn.** Before it: 1 000 000. From the first turn on: 400 000, the auto-compact window (`autocompactSource`, `autoWindow`). A value read before the first turn would show a fill 2.5 times too low.
- **`result.modelUsage[model].contextWindow` is another number:** 1 000 000 in the same session, the model's raw window. A fill computed against it would disagree with Claude Code's own by the same 2.5 times. The per-model window for transcript estimates must therefore be learned from `getContextUsage().maxTokens`.

## Q5. Does transcript `usage` give the same total?

Yes, **without the output tokens**: `input + cache_creation + cache_read` of the last assistant message equalled `totalTokens` after both turns (18 872 and 19 210); with `output_tokens` it was 4 higher, the length of that answer.

After `setModel` the total moved by about 170 tokens per switch with no turn in between.

## Answer for the story

- Hosted sessions: the host calls `getContextUsage({detail: "summary"})` after each result, after a model switch once a turn has run, and during a long turn at most every 10 s. Never before the first turn.
- The host sends ids and numbers only.
- Other sessions: input + cache tokens of the last main-agent assistant message against the window learned from a hosted session on the same model; unknown model → nothing.

Not checked: a session that has been compacted, a 200K-window model, API-key logins.
