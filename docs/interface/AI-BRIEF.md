# Brief: an interface for agent-hub

The goal (the person fills this in):

- Read `reference/reference.md` first: every route, command and event.
- The interface is the files in `site/`. Use `site/hub-client.js` (types in `client/types/`); do not write sign-in or the WebSocket again.
- No inline script, no `eval`, nothing from another host: the hub's content security policy refuses them.
- Put agent text on the page with `textContent`, never as HTML.
- A newer hub adds values: always have a branch for an unknown state or kind.
- Never send a text again under a new command id by itself, and never answer a request without the person's press.
