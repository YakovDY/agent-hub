---
title: 'FB-46 S4: npm run memory, a memory check that fails above a limit'
type: feature
ticket: ''
created: '2026-12-16'
status: done
baseline_revision: '1b24d69'
route: full
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context: ['spikes/fb44-probe/README.md']
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** the hub app's memory (FB-44: the meadow adds 200-360 MB) has no repeatable check, so a regression goes unseen.

**Approach:** `npm run memory` runs a throwaway dev core with the reference plugin's fake agent, opens the built client in its own Chrome `--app` window, measures `footprint` of the browser's process tree with the meadow on and off for two scenarios, prints a table and exits 1 above the limits in a checked-in JSON.

## Boundaries & Constraints

**Always:** temp home, claimed port, temp Chrome profile; no real `claude`; skip with exit 77 and a message without Chrome or macOS; pure parts unit-tested.

**Never:** touch `~/.agent-hub`, port 47800 or the user's Chrome; join `npm test` or the e2e gate; change the web client (S1-S3 own that).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected | Error Handling |
|---|---|---|---|
| Within limits | built client, Chrome present | table, exit 0 | none |
| Over a limit | a total above `limits.json` | `FAIL` lines, exit 1 | none |
| No Chrome | none found | message, exit 77 | none |
| New scenario | no limit entry | counted as a violation | exit 1 |

</intent-contract>

## Code Map

- `e2e/src/memory/measure.ts` (+ `.test.ts`) -- pure: ps/footprint parsing, process tree, kinds, sums, limit comparison, table.
- `e2e/src/memory/cdp.ts` -- minimal CDP client on Node's WebSocket.
- `e2e/src/memory/run.ts` -- orchestration (reuses `e2e/src/support` dev-core, hub-client, paths).
- `e2e/src/memory/limits.json` -- limits; `package.json` script `memory`; `e2e/src/select-map.ts` -- the folder maps to no e2e.
- `docs/environment.md`, `docs/decisions.md` -- run command, how to update limits, method.

## Design Notes

Metric choice: `footprint` (phys_footprint) over CDP `Memory`: the meadow's atlases live in the GPU process, which CDP's JS heap numbers do not include, and `footprint` is the spike's figure so limits stay comparable. Pairing: the pairing page with `#code=` and a click on its button; meadow off = the `meadow-settings` record `{meadowOn: 0}` put into IndexedDB, then a reload.

## Verification

- `npx vitest run e2e/src/memory e2e/src/select-map` -- pass.
- `npm run memory` (under the e2e lock) -- exit 0 with the committed limits.

## Implementation Notes

Implemented directly by the Sonnet build agent (no second Sonnet hand-off: same model). Review (one quick Opus pass) fixed: process sweep from a pre-SIGTERM snapshot, Chrome and profile cleaned when startup fails, reload race (waits for a new timeOrigin), settle validated (>= 10 s), fake-agent start timeout, mock keychain and no background networking, headless or other-browser runs flagged not comparable, empty or duplicate scenarios. Measured (settle 25 s, two runs): typical on 564/552, off 292/313; busy on 552/559, off 300/314 MB. Limits on 650, off 360, share 310.

## Auto Run Result

Status: done
## Review Triage Log

Quick pass (Opus): 0 high, 4 medium (sweep, startup leak, reload race, comparability), 6 low. All medium and the cheap lows fixed; left: signal handlers for Ctrl-C and startDevCore leaking on its own startup failure (shared support code, out of scope), plan wording.
