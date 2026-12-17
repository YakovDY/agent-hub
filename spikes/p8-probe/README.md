# FB-49 P8.0 probe: usage limits from the SDK without a model turn (2026-12-17)

Setup: Claude Code 2.1.351, `@anthropic-ai/claude-agent-sdk@0.3.333` (root `node_modules`), a Claude Max login (OAuth, first party), run through `../e02-probe/clean-env.sh` under the overnight e2e lock. The script runs in a fresh empty temp folder with `settingSources: []` and `persistSession: false`, so no project or user settings (and no hooks) load and nothing is written to `~/.claude/projects`. Output files: `out-no-turn.txt`, `out-turn.txt` (redacted: the script prints no e-mail, organisation or token source).

Script: `usage.mjs [no-turn|turn]` (run from this directory: `../e02-probe/clean-env.sh node usage.mjs no-turn`).

## Q1. Does `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()` start a model turn?

No. In the `no-turn` run (a `query()` whose input never yields, as the FB-24 listing run) the stream delivered **no message at all** (no `system/init`, no `assistant`, no `result`), and the usage answer's own `session` block reads `total_cost_usd: 0`, `total_api_duration_ms: 0`, `model_usage: {}`. The call is a control request; the CLI fetches the plan's usage from the claude.ai usage endpoint with its own login. Nothing spends the user's limit.

## Q2. How long does it take?

| Step | ms |
|---|---|
| spawn → `initializationResult()` | 95–103 |
| first `usage(...)` with `skipBehaviors: true` | 227–354 (network fetch) |
| a second call in the same process | 2–14 (the CLI caches the answer in-process) |
| `skipBehaviors: false` (scans the local transcripts of the last 7 days) | 2100–2690 |
| whole no-turn run incl. `close()` | ~0.5 s with `skipBehaviors: true` (3.9 s here only because of the extra `false` call) |

So a refresh = one short `claude` process, about half a second. Always pass `skipBehaviors: true`: the transcript scan is slow and its output (per-skill, per-MCP attribution) is not wanted.

## Q3. Shape of the answer (verified keys)

```text
subscription_type: "max"            (null for API key / 3P)
rate_limits_available: true          (false → rate_limits null)
rate_limits:
  five_hour   {utilization: 43, resets_at: "2026-12-18T00:20:00+00:00", utilization_precise: 42.1, …}
  seven_day   {utilization: 18, resets_at: "2026-12-23T05:00:00+00:00", …}
  seven_day_opus / seven_day_sonnet / seven_day_oauth_apps: null on this account
  model_scoped [{display_name: "Fable", utilization: 0, resets_at: …}]
  extra_usage {is_enabled: false, …}
  meter {show_from: 70, warning: 75, critical: 90}     ← server thresholds for the meter colour
  limits [{kind: "session"|"weekly_all"|"weekly_scoped", percent, resets_at, severity, is_active, scope?}]
  + ~25 undocumented, code-named keys (all null here)
session {total_cost_usd, total_api_duration_ms, total_duration_ms, total_lines_added, total_lines_removed, model_usage}
behaviors: null with skipBehaviors
```

- `utilization` is a percentage 0–100 (integer; `utilization_precise` has one decimal). `resets_at` is ISO 8601 with an offset.
- The typed fields (`five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`, `model_scoped`) match `sdk.d.ts`; read only those. `meter` and `limits[]` are extra, untyped: `meter` is used only as optional tone thresholds (fallback 75/90).
- `accountInfo()` in the same run: keys `email`, `organization`, `subscriptionType` ("Claude Max"), `apiProvider` ("firstParty"); `tokenSource`/`apiKeySource` absent on an OAuth login. The plugin must drop `email` and `organization` at once.

## Q4. `rate_limit_event` in a hosted session's stream (the `turn` run: one one-word haiku turn, ~0.003 USD)

One event per turn, before the assistant message:

```json
{"status":"allowed","resetsAt":1797553200,"rateLimitType":"five_hour","overageStatus":"rejected",
 "overageDisabledReason":"org_level_disabled","isUsingOverage":false,
 "unifiedWindows":{"five_hour":{"utilization":0.42,"resetsAt":1797553200,"status":"allowed"},
                   "seven_day":{"utilization":0.18,"resetsAt":1798002000,"status":"allowed"}},
 "usageScopes":{"others":{"<hash>":{"utilization":0,"resets_at":1798002000,"at_limit":false}}}}
```

- **Different units from the usage request:** `utilization` is a **fraction 0–1** (0.42 = 42 %), `resetsAt` is **epoch seconds**. The typed top-level `utilization` was absent in this event; `unifiedWindows` (untyped) carried every window.
- The host converts to the usage request's units before it sends a frame (percent 0–100, ISO time), so the plugin merges both sources in one shape.

## Answer for the story

- The API exists and is usable on 2.1.351 / SDK 0.3.333: the Claude source is built, not hidden. It is experimental, so the plugin treats a missing method or a thrown error as "no data" (the indicator stays as it was or hidden), never as a crash.
- Refresh = a no-turn run in a neutral folder with `settingSources: []` (no hooks fire; the run id is still registered as a listing id), `accountInfo()` + `usage_EXPERIMENTAL…({skipBehaviors: true})`, then `close()`; ~0.5 s, no tokens.
- Between refreshes, hosted sessions' `rate_limit_event`s update the windows for free (host frame `rate_limit`, host 0.4.0).
- Never a `claude -p` model call for usage (AD-113).
