# UX: a quieter chat (FB-128 to FB-131)

Date: 2026-12-29 · Author: Sally (UX) · Status: approved by the user and built in 0.17.0 (with slightly see-through tooltips, the user's wish) · Source: `docs/backlog.md` FB-128 to FB-131 · Mock-up: [`ux-fb-128-131-chat-status-mockup.html`](ux-fb-128-131-chat-status-mockup.html) (open locally; interactive, both modes, desktop and phone width)

Principle: a state is an icon where the eye already is, its words come on hover, keyboard focus or a tap; a line of text is only for something the user has to know or do now.

## 1. Read marks (FB-128)

- In the head of the user's message ("Ви · 10:42"), at the right end. The line under the message goes away.
- **Clock**, muted: waits for the agent to read it. **Tick**, `--ok`, thick, a short pop when it turns: read. Only the newest read message has the bright tick; on older ones it is dimmed, or a long chat is full of green.
- The rare third state stays: the turn ended and the message never showed. An amber "!" (`--warn`).
- A message in the transcript is read by definition, so the tick needs no new data. Messages written in a terminal or PhpStorm get none.
- The words are the tooltip and the accessible name. On the phone a tap shows them, as with the time of a message (`ItemTime`).

## 2. The session's state (FB-129)

- The line under the composer goes away. When there is nothing to interrupt or stop, those two dead buttons give their place to one state icon: moon (asleep), crossed circle (ended), crossed cloud (computer offline); the sentence is its tooltip.
- The word at the top right of the header stays: it is short and always in the same place.
- A session the hub cannot write to at all has no composer. There the sentence stays as text: it is the only thing that explains the empty place.

## 3. Spelling (FB-130)

- The field says it wants checking (`spellcheck`), in the composer, the new agent's form, the answers to an agent; not in paths, codes and names.
- The marks are the browser's. Which languages it checks is set in the browser and cannot be set by a page, so the settings get a short hint. Chrome: Settings, Languages, Spell check, **basic**, turn Ukrainian on. Never "enhanced": it sends the typed text to Google.
- No checker of our own for now: it would mean a dictionary of several MB and an overlay under the text. Only if the browser's proves too weak.

## 4. Notices above the composer (FB-131)

One rail, one line high; a click unfolds the text. Several at once: the most serious one, with "+N".

| | Condition (second writer, computer away, account) | Result of the user's own action (error) |
|---|---|---|
| Appears | after it has held for 5 s | at once |
| Comes back within 10 min | the same line, counter "×N", not announced again | the same line, "×N" |
| Its cause is gone | dims, a bar runs for 4 s, folds away; the pointer or focus on it stops the bar | stays until closed or the action succeeds |
| Closed with "×" | silent until the condition ends and 30 min pass | gone |

- Not on the rail and never timed: cards of requests, a lost answer to a message ("may have arrived"), the sign-in alert: they wait for a decision.
- Folding takes 180 ms and keeps the chat's bottom in place. No motion with reduced motion; the bar is then a plain wait.
- Targets: 28 px on the desktop, 44 px on the phone.

## 5. The cause behind the flicker

The second-writer notice in WSL is false, and is fixed at its root whatever happens to the look. Claude Code runs a hook as `/bin/sh -c "<command>"`. On macOS that shell is replaced by the hook, so the hook's parent is Claude. Debian's and Ubuntu's `sh` (dash) stays as a process in between: the shim reports that short-lived shell as the session's process, the hub takes it for a second writer, and seconds later sees it gone. Proven on 2026-12-29 with Claude Code 2.1.358 in a `node:24-bookworm` container, every event. Fix: in the shim, when the parent is a shell, report the shell's own parent (`/proc/<pid>/stat`). It takes no change of settings and works for running sessions.
