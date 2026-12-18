# Research: auto-continue Claude Code sessions after a usage-limit reset (2026-12-18)

Question: can an existing tool or built-in feature (Claude Code 2.1.352) wake named sessions at the 5-hour window reset, repeat through a run, and stop on a deadline / weekly cap / floor / manual stop, with no third-party relay and no second writer?

## Summary and recommendation

**Build our own small guard; adopt nothing wholesale. Borrow ideas from two projects.**

- Built-in: the only official auto-continue is a checkbox on the session-limit card in **Claude Code Desktop** (week 33 notes, v2.1.225-2.1.233). It needs the Desktop app open, is not offered on the weekly-limit card, and has no deadline or cap. Our rule forbids launching from Desktop anyway. No CLI flag or setting for wait-for-reset was found in the changelog or docs (unverified for the parts of the docs and changelog I could not read in full; see Gaps).
- Changelog 2.1.341-2.1.352 only has related fixes: a VS Code chat that stopped at the limit no longer starts a turn by itself after reload (2.1.352), the limit message no longer repeats when background wake-ups fire (2.1.348), workflow agents continue after a reset (2.1.352). Scheduled tasks are cloud/web-side or in-session, so they do not survive `claude -p` exiting and do not fit.
- Community tools are all pane-bound: they type "continue" into a live terminal or tmux pane (autoclaude, claude-auto-continue, claude-auto-retry, unsnooze). Our sessions are held by the JetBrains plugin or the hub's SDK host, with no pane to type into. The one `--resume`-based tool (claude-auto-resume) spawns a new writer with `--dangerously-skip-permissions`, which is the second-writer problem we must avoid.
- None supports a user deadline, a weekly cap, a 5-hour floor, or a manual stop file. None checks whether the hub or the IDE holds the session.

Deciding facts: (1) no tool targets sessions held by another process; (2) none has stop conditions; (3) the useful ideas are small. Borrow from claude-auto-resume: detect the window by probing `claude -p ... --output-format stream-json` for a rejected five-hour window's `resetsAt` (Unix seconds), and ignore warnings, overage and weekly-only rejections. Borrow from claude-auto-retry: re-check before sending that the banner or limit state is still there, add a margin after the reset (60 s default), cap retries, and defer to another actor already handling the wake.

Suggested shape (design is for the caller): a daemon on this Mac reads the hub's own usage sample (or the probe) for `resetsAt`, sleeps to reset plus margin (clock-based, so sleep or wake is safe), then for each named session asks the current holder to send the prompt (hub host `send_message` or the JetBrains holder protocol, per `spikes/fb7-probe`). Only if no holder exists does it run `claude --resume <id> -p`. Stop conditions are checked before each wake: deadline, weekly cap, 5-hour floor, a stop file.

## Comparison

| Tool | URL | Last activity | Licence | Detects reset | Resumes by | Deadline / cap | Second writer |
|---|---|---|---|---|---|---|---|
| Desktop auto-continue (built-in) | code.claude.com/docs/en/whats-new/2026-w33 | Aug 2026 (v2.1.225-233) | n/a | App knows the limit; card shows "Auto-resuming at" | App retries the turn | None; session limit only | Desktop owns the session; not usable for our hosts |
| unsnooze | github.com/saaranshM/unsnooze | unverified (303 commits, no releases) | MIT | Agent hooks, session files, banners; daemon polls the clock every 30 s | Types into own pane, else `claude --resume <id>` | Retry cap of 5 only | Partial: types only into a pane it can prove is its own; no check for another holder when reopening |
| claude-auto-retry | github.com/cheapestinference/claude-auto-retry | unverified (157 commits; README note Oct 2026) | MIT | tmux pane scan every 5 s, parses banner with timezone; fallback 5 h | `tmux send-keys` after reset plus margin | Per-event retry caps; overload wait cap 120 min; no deadline | Defers to Claude's native auto-continue; checks foreground process; one monitor per pane |
| autoclaude | github.com/henryaj/autoclaude | unverified (55 commits) | MIT | Polls tmux panes every 3 s, parses "resets 2pm" | Esc, "continue", Enter via tmux | None documented | None documented |
| claude-auto-continue | github.com/oguztecimer/claude-auto-continue | unverified (76 commits) | MIT per GitHub sidebar, ISC per README (conflict) | Wraps `claude` in a PTY, regex on output | Sends "continue" to the PTY | None documented | None documented |
| claude-auto-resume | github.com/terryso/claude-auto-resume | unverified (39 commits) | MIT | Probe `claude -p` stream-json, uses `resetsAt` of a rejected 5-hour window; text fallback | New `claude -p` (or `-c`) with `--dangerously-skip-permissions` | None documented | Not covered; starts a new writer |

All six keep data local as far as the READMEs say (unsnooze: optional ntfy push and a daily npm version check). I did not read source code, so privacy claims are from READMEs only.

## Gaps and unverified

- Commit and release dates were not rendered on any GitHub page I fetched; "last activity" is unverified.
- Only the first 100k characters of the changelog and the errors page were read. A CLI setting for waiting on reset in later parts, or in the interactive-mode section "Keep working briefly past a usage limit", was not checked. Worth one grep of `claude --help` and the docs search endpoint by the caller (I was told not to run `claude`).
- Open feature requests for CLI auto-continue exist in the Claude Code repo (#35744, #26775, #38263, #62788); I did not confirm their current state.

## Sources

- https://code.claude.com/docs/en/whats-new/2026-w33
- https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md (first 100k characters)
- https://code.claude.com/docs/en/errors.md (first 100k characters)
- https://github.com/saaranshM/unsnooze
- https://github.com/cheapestinference/claude-auto-retry
- https://github.com/henryaj/autoclaude
- https://github.com/oguztecimer/claude-auto-continue
- https://github.com/terryso/claude-auto-resume
- https://github.com/anthropics/claude-code/issues/35744
