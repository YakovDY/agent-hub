# Brief: build an interface for agent-hub

You are in the start kit of a web interface for agent-hub, a program that watches and steers the AI coding agents on this person's computer. Your work is to build **the interface this person wants**, not a variation of the example.

**The goal** (the person fills this in; if it is empty, ask what they want to see first, on which screen, and what they want to do there):

> …

## What is here

| Path | Use |
|---|---|
| `README.md` | the guide. Read it first, whole: every task has a piece of working code |
| `reference/reference.md` | every field, command, event and error. Large: search it, do not read it whole |
| `reference/openapi.json` | the same for programs |
| `site/` | what the hub shows. The example in it ("duty board") is yours to replace |
| `site/hub-client.js` | the library. Minified: read its types, `client/types/client/index.d.ts` and `client/types/client/hub.d.ts` |
| `client/` | the same library as an npm package, for a project with a build |

## Order of work

1. Read `README.md`, then the example's `app.js`, `session.js` and `requests.js` for the patterns.
2. Say in a few lines what you will build: the screens, what each shows, what a person can press. Pick your own layout. Nothing requires a sidebar, a list or a board.
3. Make the page that handles every `hub.view`: `loading`, `pair`, `offline`, `failed`, `data`. Then the live data. Then one ability at a time: conversation, sending, requests.
4. Plain HTML, CSS and JavaScript in `site/` need no build and no npm. Use a framework only if the person asks; then build in another folder and follow "A framework with a build step".
5. Delete the example's files that your interface does not use. Keep `hub-client.js`.

## Rules

- **Use the library.** Do not write pairing, sign-in, the token or the WebSocket again.
- **Agent text is text.** Use `textContent` or an escaping template. Never `innerHTML`, never `dangerouslySetInnerHTML`, never a Markdown renderer that lets HTML through. This includes titles, tool names, file names and errors.
- **Only a press of the person** sends a message, starts or stops an agent, or answers a request. No "allow all", no automatic answer, no timer that answers.
- Before Allow can be pressed, the page must show what is asked (`detail.inputText`), and say so when it is `cut`.
- **Send with `hub.attempt`** and an id made before sending, kept with the text. While the state is `open`, send nothing and ask with `hub.settle`. Never send the same text again under a new id by yourself.
- **Unknown values will come.** Every `switch` and every table of words needs a branch for "something else" that shows the value or a neutral word.
- Offer an action by `session.steer` and `can(provider, …)`, never by the name of an agent.
- Tell "nothing there" (`loaded` and an empty list) from "not read yet", and old data (`connection` is not `live`) from live data.
- Call `sessions.markSeen` with the session's `unseenTurnEndAt` when its conversation is on the screen.
- Keep a text being typed, the focus and the scroll position over live updates. Data changes several times a second: do not rebuild a button under the finger.
- The hub's content security policy refuses inline scripts, `onclick` in HTML, `eval`, and anything from another host. Copy what you need into `site/`.
- `site/` is given out without sign-in. No keys, no source notes, no tests in it.

## What to leave to the standard interface

Link to it instead of building it, unless the person asks: `/pair`, `/settings` (devices, projects, updates), `/attention/<id>` (one request, also a question), `/sessions/<id>`, and `/?ui=standard` (the way back; always keep a link to it).

## Check yourself

1. `node --check` for every script. No `innerHTML`, no `http://` or `https://` address in `site/` except in text.
2. If the person lets you use a hub: `agent-hub interface set <this folder>/site`, then `agent-hub restart`, both run or allowed by the person. Open `/own/`. The browser's console must be empty. A line about "Content Security Policy" is a mistake to fix.
3. Try: not paired; no agents; an agent working; a request; a message; the hub restarting (`agent-hub restart`) while the page is open; a phone's width; light and dark.
4. No hub at hand: give the page a small fake `hub` object with the same fields, and say clearly that it was not tried with a real one.

## Never

- Never read, copy or change `~/.agent-hub`: it holds keys. Never print a pairing code or a token.
- Never try things out by sending messages to the person's real agents or by answering their requests.
- Never make the hub reachable from the internet, and never send its data to another service.
- Never change `hub-client.js`. If something is missing in it, say so.
