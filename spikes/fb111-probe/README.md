# Probe: a hub `allow` on a held PermissionRequest hook is denied (FB-111, 2026-12-23)

Goal: find why permissions granted in the hub for a PhpStorm session (Swttch 0.39.5, `claude -p --permission-prompt-tool stdio --permission-mode auto`) ended as tool errors: "This Bash command contains multiple operations. The following parts require approval: …", "A variable in this command can't be checked before it runs", "Claude requested permissions to use Bash, but you haven't granted it yet." The core log showed every hook answered `allow` within milliseconds.

Setup: a copy of the E03 probe (`driver.mjs` plays the stdio host, `receiver.mjs` the hook ingress, `shim.sh` the hook), scratch repo `sandbox/fb111/`, model haiku. New knobs: `mode` (permission mode), `ask` (an `ask` rule in the run's `--settings`, which forces a permission prompt), `echoInput` (the hub's answer: `allow` + `updatedInput` = the request's own input), `noInput` (`allow` with no `updatedInput`), `FB111_CLAUDE` (a binary from `~/.local/share/claude/versions/`). Run: `node driver.mjs <scenario>`; outputs in `out/<scenario>/`.

## Results (Claude Code 2.1.357 unless named)

| # | Case | Result |
|---|---|---|
| h1, h3 | plain prompt (no ask rule), hook `allow` + `updatedInput`, host silent | ran |
| h2 | compound `cd … && git status && touch …`, same answer | ran |
| h4 | host answers `allow` | ran |
| h5, h7, h8 | `--permission-mode auto`, compound and risky-looking commands | auto mode allowed them itself; no prompt, no hook |
| h9 | auto + `ask` rule, hook `allow` + `updatedInput` | **denied**: "Claude requested permissions to use Bash, but you haven't granted it yet." |
| h10 | default + `ask` rule, same answer (also on 2.1.355 and 2.1.352) | **denied**, same text: not a regression |
| h11 | auto + `ask` rule, host answers `allow` + `updatedInput` | ran |
| h12 | default + `ask` rule, hook `allow` without `updatedInput` (also on 2.1.352) | ran |
| h13 | `ask` rule, hook `allow` + `updatedInput` + a session `addRules` | denied |
| h14 | auto + `ask` rule, hook `allow` without `updatedInput` | ran |
| h15 | `ask` rule, `allow` without `updatedInput` + session rule, the command twice | both ran, each asked again (an `ask` rule outranks an allow rule) |
| h16 | plain prompt, `allow` without `updatedInput` (also on 2.1.352) | ran |

## Conclusion

A hook decision with `updatedInput` is treated by Claude Code as a changed call and checked again. When the prompt came from an `ask` rule, or from auto mode's own ask (the "parts require approval" and "variable can't be checked" reasons), the second check asks again; the hook has already answered and the host's request is cancelled, so the call is denied. The same `allow` without `updatedInput` lets the call run in every mode tried, on 2.1.352 to 2.1.357. The host channel (`control_response` with `updatedInput`) is not affected. Fix: the hub sends `updatedInput` on the hook only when it really edits the input (a question's answers).
