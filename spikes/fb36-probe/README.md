# FB-36 probe: how a failing shell command reaches the hooks (2026-12-10)

Question: the E05 acceptance saw no flinch after `ls /no-such-dir`. The working theory was that a non-zero Bash exit arrives as `PostToolUse` (the tool ran), not `PostToolUseFailure`. This probe measures it.

## Method

Real `claude -p --model haiku` (Claude Code 2.1.341) in `sandbox/fb36/` (untracked), once in plain `-p` mode and twice in `--input-format stream-json` mode (how the hub's session host drives the CLI), with `--settings` holding a recording hook for `PostToolUse` and `PostToolUseFailure` (`record-keys.mjs`). The hook writes only key names, value types, booleans and numbers; no string content (stdout, stderr, commands, errors) was ever stored.

Commands asked of the model, one Bash call each: `ls /no-such-dir`, `pwd`, `sh -c "exit 3"`, `printf x >&2; true`, `grep -q zzz /dev/null`, `sh -c "echo out; echo err >&2; exit 2"`, `ls /no-such-dir 2>&1 | head -1`, `false`, `test -f /no-such-file`, `ls /no-such-dir` with `run_in_background`, `diff /etc/hosts /etc/shells`, `sh -c "exit 130"`; plus a `Read` of a missing file.

## Findings (2.1.341)

| Command | Exit | Event | Distinguishing keys |
|---|---|---|---|
| `ls /no-such-dir`, `sh -c "exit 3"`, `sh -c "exit 2"` with output, `false`, `sh -c "exit 130"` | non-zero | **`PostToolUseFailure`** | `error` (string), `is_interrupt` (boolean, `false`), `duration_ms`; no `tool_response` |
| `pwd`, `printf x >&2; true`, pipe ending in `head` | 0 | `PostToolUse` | `tool_response`: `stdout`, `stderr` (strings), `interrupted`, `isImage`, `noOutputExpected` (booleans, all `false`) |
| `grep -q` no match, `test -f` missing file, `diff` with differences | 1 (benign by Claude Code's own table) | `PostToolUse` | same `tool_response` keys plus `returnCodeInterpretation` (string) |
| a `run_in_background` Bash | (launch) | `PostToolUse` | `tool_response` plus `backgroundTaskId`, `backgroundOutputPath` (strings) |
| `Read` of a missing file | n/a | `PostToolUseFailure` | as the first row |

Top-level keys of both events: `scratchpad_dir`, `prompt_id`, `permission_mode`, `effort` (`{level}`), `hook_event_name`, `tool_name`, `tool_input` (`{command, description}`), `tool_use_id`, `duration_ms`; `PostToolUse` adds `tool_response`, `PostToolUseFailure` adds `error` and `is_interrupt`.

Conclusions:

- The theory is wrong for 2.1.341: a Bash command that fails (a real error exit) already arrives as `PostToolUseFailure`, which the hub maps to `toolErrorAt` (H9, `writerHook`). Identical in plain `-p` and stream-json modes.
- `PostToolUse` carries **no** failure flag: no `exitCode`, `is_error` or similar; `interrupted` is `false` on every call recorded (an interrupt arrives as `PostToolUseFailure` with `is_interrupt: true`). The only `PostToolUse` with a non-zero exit is the benign class (`returnCodeInterpretation` present: grep/diff/test exit 1), which Claude Code itself does not treat as an error. Flinching on it would be a false alarm, so no mapping was added.
- The earlier fixtures recorded the failing tool as `Read`, never Bash; the Bash claim in the E05 decision was inferred, not measured.
- Not found here: the cause of the missing flinch in the user's acceptance run. Open candidates: the run was on a version where Bash behaved differently (2.1.339), the slime was in a non-flinching state (`waiting`, asleep) when the update landed, or the flinch is lost between the roster update and the scene. Needs a live look with `toolErrorAt` visible on `/api` while a failing command runs.
