# Your own interface

agent-hub has two parts. The **core** finds your AI agents, reads what they do, passes your messages and answers to them. The **interface** is what you see. The core comes with a standard interface, but it does not need it: every screen of it uses the same described API that you can use.

So you can build a completely different one: a wall board, a chat, a phone page with two buttons, a line in your terminal. This guide shows how, by hand or with an AI. You need to know basic HTML and JavaScript. You do not need to know how the hub works inside.

**An interface has all your rights.** It can read every conversation and every file your projects share with the hub, start agents, answer their requests for you, and pair another device. Use only an interface you or your AI wrote, or whose code you have read. See [An interface from somebody else](#an-interface-from-somebody-else).

**Contents:** [What does what](#what-does-what) · [A page in ten minutes](#a-page-in-ten-minutes) · [Words](#the-words-of-the-hub) · [Pairing](#pairing) · [Live data](#live-data) · [A conversation](#a-conversation) · [Sending](#sending-a-message) · [Lost answers](#when-the-answer-is-lost) · [Requests](#permission-requests-and-questions) · [Read marks](#tell-the-hub-what-was-read) · [Starting and stopping](#starting-continuing-and-stopping) · [Files](#files) · [What to offer](#what-to-offer) · [Values and words](#values-you-give-words-to) · [What the browser allows](#what-the-browser-allows) · [Frameworks](#a-framework-with-a-build-step) · [Outside the hub's address](#outside-the-hubs-address) · [Phone](#on-the-phone) · [Tablets](#on-a-tablet) · [Trying it](#try-it-without-your-real-agents) · [The way back](#back-to-the-standard-interface) · [Versions](#versions-and-what-stays) · [Other languages](#without-the-library)

## What does what

| The core does | An interface does |
|---|---|
| finds the agents and knows their state | shows them, in any form you like |
| keeps the list of projects, requests and devices | asks for data and follows the changes |
| delivers a message or an answer, once | asks the person and sends what was pressed |
| checks every right | gives words to the codes of the hub |

An interface keeps no truth of its own. If it is closed, nothing is lost.

You talk to the core with a small library, `hub-client.js`. It signs in, keeps the data live, reconnects and repeats what was lost. It has no design and no texts. You draw.

## A page in ten minutes

You need a running hub (`agent-hub status`) with at least one project in it.

**1. Make a folder.** The start kit is inside your hub, nothing is downloaded:

```sh
agent-hub interface create ~/my-interface
```

| In the folder | What it is |
|---|---|
| `site/` | the interface that the hub will show. A working example, the "duty board": who waits for you, who is working |
| `site/hub-client.js` | the library, one file |
| `client/` | the same library as a package with TypeScript types, for projects with a build |
| `reference/` | every route, command and event: [for people](reference.md), [for programs](../../packages/contract/schema/openapi.json) |
| `README.md` | this guide |
| `AGENTS.md` | [a short brief](AI-BRIEF.md) that an AI reads when you open it in this folder |

**2. Show it.**

```sh
agent-hub interface set ~/my-interface/site
agent-hub restart
```

Agents keep working during the restart. Now open the address that `set` printed, usually `http://localhost:47800/`. The hub leads you to `/own/`, where your folder lives.

**3. Pair**, if this browser is new to the hub: run `agent-hub pair` and type the code. A browser that already works with the standard interface is paired already.

**4. Write your own page.** Leave the example where it is and add two files. `site/first.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width" />
    <title>My agents</title>
    <link rel="icon" href="data:," />
    <script type="module" src="./first.js"></script>
  </head>
  <body>
    <p id="status"></p>
    <form id="pair" hidden>
      <input name="code" placeholder="XXXX-XXXX" aria-label="Pairing code" />
      <button>Pair</button>
    </form>
    <ul id="agents"></ul>
  </body>
</html>
```

`site/first.js`:

```js
import { createHub } from "./hub-client.js";

const hub = createHub();
const $ = (id) => document.getElementById(id);

function draw() {
  const { projects, sessions, connection } = hub.roster.state;
  $("status").textContent =
    hub.view === "data" ? `${sessions.length} agents (${connection})` : hub.view;
  $("pair").hidden = hub.view !== "pair";
  $("agents").replaceChildren(
    ...sessions.map((session) => {
      const project = projects.find((p) => p.projectId === session.projectId);
      const line = document.createElement("li");
      line.textContent = `${project?.name}: ${session.title ?? "no title"}, ${session.state}`;
      return line;
    }),
  );
}

$("pair").onsubmit = async (event) => {
  event.preventDefault();
  const code = $("pair").querySelector("input").value;
  try {
    await hub.auth.pair(code, "My agents");
  } catch (error) {
    $("status").textContent = `Not paired: ${error.code ?? "the hub cannot be reached"}`;
  }
};

hub.subscribe(draw); // called after every change
hub.start();
draw();
```

Open `http://localhost:47800/own/first.html`. Start an agent in one of your projects and watch the line appear. Change a file and reload the page: no restart, no build. When your page is ready, make it `index.html`.

That is the whole pattern: **draw everything from the state, on every change**. The rest of this guide adds one ability at a time. The code of the example shows each of them in a full page: [`app.js`](../../examples/interface-minimal/app.js), [`requests.js`](../../examples/interface-minimal/requests.js), [`session.js`](../../examples/interface-minimal/session.js), [`errors.js`](../../examples/interface-minimal/errors.js).

In the pieces below `hub` is the hub of the page above, `show(text)` stands for your own way to say something to the person, and `words(code)` for your own sentence about an error code, as [`errors.js`](../../examples/interface-minimal/errors.js) does it.

## The words of the hub

| Word | Meaning |
|---|---|
| project | a folder on the computer that was added to the hub |
| session | one conversation with one agent. It has a `state`: `working`, `waiting` (for the person), `idle` (finished its turn), `asleep` (no process, can be continued), `ended` |
| subagent | a helper that a session started |
| request (`attention`) | an agent asks for permission or asks a question |
| provider | the kind of agent, such as Claude Code, and what it can do |
| device | a browser or program that was paired |

## Pairing

Each browser gets its own key, once. `agent-hub pair` prints a code that works one time, for five minutes. `hub.auth.pair(code, name)` uses it; `name` is what the person sees in the list of devices. The key stays in the browser and cannot be copied out of it. All pages of the hub's address share it, so `/own/` and the standard interface are paired together. You can also link to the standard pairing page, `/pair`, instead of making a form.

`hub.view` tells in one word what to show:

| `hub.view` | Show |
|---|---|
| `loading` | a short "loading" |
| `pair` | a form for the code. This also comes later, when the device was removed in Settings |
| `offline` | "the hub cannot be reached". The library tries again by itself |
| `failed` | signing in failed, `hub.auth.state` has a `code`. Offer a button that calls `hub.auth.retry()` |
| `data` | your interface |

When the connection drops later, the view stays `data`: the last known data is still useful. Show beside it that it may be old, whenever `hub.roster.state.connection` is not `live`.

If your page takes a code from its address (`#code=…`), remove it from the address at once.

## Live data

`hub.roster.state` holds the lists: `projects`, `sessions`, `attention` (open requests), `subagents`, `providers`. The library keeps them current. Every change gives a new `state` object, and an object that did not change stays the same one, so it fits React, Vue and others.

```js
const { loaded, sessions, attention } = hub.roster.state;
if (!loaded) show("Loading");
else if (sessions.length === 0) show("No agents now");
else show(`${attention.length} requests from ${sessions.length} agents`);
```

`loaded` is the difference between "there is nothing" and "nothing was read yet".

Useful fields of a session: `title` (may be null), `state` and `stateSince`, `activity.kind` and `activity.tool` (what it does right now), `alert` (something is wrong), `unseenTurnEndAt` (it finished and nobody has read it), `subagentCounts`, `steer` (what you can do with it now). All of them are in the [reference](reference.md#session).

`hub.onEvent(listener)` gives every single event, if you want a sound or a log. For drawing you do not need it.

## A conversation

The lists hold no text of any conversation. Ask for one when the person opens it, and stop when the person leaves:

```js
const conversation = hub.conversation(session.sessionId);
conversation.subscribe(() => {
  const { phase, items, olderCursor } = conversation.state;
  if (phase !== "ready") return show(phase); // "loading" or "failed"
  const lines = items.map((item) => item.text ?? `(${item.kind})`);
  show(lines.join("\n"));
  if (olderCursor !== null) show("There is more: conversation.loadEarlier()");
});
conversation.start();
// Later, when the view closes:
conversation.stop();
```

- An item has a `kind`: `user_text`, `assistant_text`, `tool_call`, `tool_result`, `question`, `thinking` and more, see [ConversationItem](reference.md#conversationitem). `itemId` never changes: use it as the key of a row.
- A `user_text` is not always the person: `author` is `person`, `system` (a notification, a reminder, the summary after a compaction, the session guard, a status ask) or `agent`. Count or show as the person's only `person`; `null` (cannot be told) and an absent field (an older hub or plugin) are not proof either way.
- The start: `olderCursor: null` ends the pages. When the hub knows that something before them cannot be read, that page also has `historyStartsAt`. `truncated` is something else: an item was cut to the size limits.
- A session that is not running and has no transcript answers `transcript_missing` (404): do not retry. `transcript_unavailable` (503) may pass.
- `text` is Markdown. **Put it on the page as text** (`textContent`), or give it to a Markdown component that never lets HTML through. An agent reads web pages and files of strangers. If its text became HTML, it would act in the hub with your rights.
- The core streams at most four conversations at a time to one page. For a fifth `state.stream.status` is `refused`: it can be read, with `reload()`, but does not move by itself.
- `hub.conversation(sessionId, { agentId })` reads what a subagent did.

**The last thing an agent said**, for a card or a list, without following the conversation. The newest page may hold only tool calls, or nothing, so go back a few pages:

```js
import { visibleText } from "./hub-client.js";

async function lastWords(sessionId) {
  const query = {};
  for (let page = 0; page < 3; page += 1) {
    const { items, olderCursor } = await hub.request("GET /api/v1/sessions/:sessionId/conversation", {
      params: { sessionId },
      query,
    });
    const said = items.findLast((item) => item.kind === "assistant_text" && item.text);
    if (said) return said.text;
    if (olderCursor === null) break;
    query.before = olderCursor;
  }
  return null; // it has said nothing lately
}

show(visibleText((await lastWords(session.sessionId)) ?? "Nothing said yet"));
```

Ask when a card appears and when its `unseenTurnEndAt` changes, not on every update. It needs `can(provider, "conversation")`.

## Sending a message

A session says itself whether it takes a message now: `session.steer.message`.

```js
import { newCommandId } from "./hub-client.js";

async function send(sessionId, text) {
  const commandId = newCommandId();
  // Keep the text and the id first: the page may close before the answer comes.
  localStorage.setItem(`unsent:${sessionId}`, JSON.stringify({ commandId, text }));
  const sent = await hub.attempt("sessions.sendMessage", { sessionId, text }, { commandId });
  finish(sessionId, sent);
}

function finish(sessionId, sent) {
  if (sent.state === "open") return show("No answer yet. The text is kept.");
  localStorage.removeItem(`unsent:${sessionId}`);
  if (sent.state === "done") show("Sent");
  if (sent.state === "failed") show(`Not sent: ${words(sent.error.code)}`);
  if (sent.state === "unknown") show("Nobody can tell. Read the conversation before you send again.");
}
```

"Sent" means that the agent has the text, not that it answered. The answer comes as new items of the conversation.

`localStorage` keeps the text on this computer, readable by anybody who uses this browser. If that is a problem, keep only the `commandId`.

## When the answer is lost

You press Send, the hub gets the message, and the network breaks before it can say so. If the page simply sends the text again, the agent does the work twice. That is why every command has an id, made **before** it is sent. The hub runs one id once.

`hub.attempt` does the difficult part. It repeats a lost command under the same id, then asks the hub what became of it, and gives one of four ends:

| `state` | What happened | What to do |
|---|---|---|
| `done` | it ran. `result` is the command's result, or null if only the success is known | clear the text |
| `failed` | it did not run, `error` says why | show why. Pressing again is safe, with a new id |
| `unknown` | nobody can tell | say so. The person looks, then decides |
| `open` | no answer yet | keep the text and the id, send nothing, ask later |

`error.code` of a `failed` end is the hub's code. One of them is `command_closed`: the hub never got the command and will not run it any more, so the person may press again.

Ask later with `hub.settle`: when the connection is back, and when the page opens and finds a kept id. It sends nothing again, so it is always safe. An answer can also be lost while the connection stays up, and then nothing will tell you to ask: show a button, "Ask the hub again", or call `settle` again every ten seconds or so until the state is no longer `open`.

```js
async function askAgain(sessionId) {
  const kept = localStorage.getItem(`unsent:${sessionId}`);
  if (!kept || hub.roster.state.connection !== "live") return;
  const { commandId } = JSON.parse(kept);
  const sent = await hub.settle("sessions.sendMessage", commandId);
  if (sent.state !== "open") localStorage.removeItem(`unsent:${sessionId}`);
  show(sent.state);
}
```

**Never** send the same text by yourself under a new id. Only the person's new press may do that.

For commands that may safely be lost, such as renaming, `hub.command(name, input)` is shorter. It returns the hub's whole answer and throws an error: `NetworkError`, or `ApiError` with a `code`. All commands and their errors are in the [reference](reference.md#starting-and-steering-agents).

## Permission requests and questions

An open request is in `hub.roster.state.attention` without its content. Read the content before you show buttons:

```js
import { newCommandId, visibleText } from "./hub-client.js";

const { detail } = await hub.request("GET /api/v1/attention/:attentionId", {
  params: { attentionId: request.id },
});
show(`The agent wants to use ${visibleText(request.toolName)}`);
const about = detail?.title ?? detail?.description; // the agent's own wording, often null
if (about) show(visibleText(about));
if (detail) show(detail.inputText); // the command, the file: what will really happen
if (detail?.cut) show("This is only the beginning.");

/** Called by the Allow and Deny buttons and by nothing else. */
async function answer(behavior) {
  const input = { attentionId: request.id, behavior }; // "allow" or "deny"
  const end = await hub.attempt("attention.answer", input, { commandId: newCommandId() });
  if (end.state === "failed") show(words(end.error.code));
}
```

- **Only a press of the person answers a request.** An interface that allows things by itself takes away the one protection the person has.
- Show Allow only after the person could read what is asked.
- `request.answerable` is false when the hub cannot answer; `request.answerAt` says where the person can.
- The first answer wins, from here, from another device or from the terminal. A late one fails with `already_resolved`. The request leaves the list by itself.
- `detail` is null when the request was closed meanwhile.
- `detail.title` and `detail.description` are the agent's own words about the request, one short and one longer. Both are often null. Show them beside `inputText`, never in its place: `inputText` is what will really happen.
- `visibleText` shows characters that hide or turn text around as codes. The hub does this for `inputText` already. Use it for names and questions.

A **question** (`request.kind === "question"`) has `detail.questions`. Answer with `allow` and a text for every question. The key is the question's own text, unchanged:

```js
const { detail } = await hub.request("GET /api/v1/attention/:attentionId", {
  params: { attentionId: request.id },
});
const answers = {};
for (const { question, options, multiSelect } of detail?.questions ?? []) {
  const labels = options.map((option) => option.label);
  // Let the person choose. Several choices are joined with ", "; a typed text works too.
  answers[question] = multiSelect ? labels.join(", ") : labels[0];
}
await hub.command("attention.answer", { attentionId: request.id, behavior: "allow", answers });
```

### Keys and queues

A request can arrive the moment a finger or a key is coming down. If your page shows one request at a time, or takes keys:

- **Keep the card that is shown.** New requests wait behind it. It changes only when it is answered or gone.
- **Never give Allow the focus by itself**, so that Enter or Space that was meant for something else does not allow.
- **Ignore a held key**: `if (event.repeat) return;`. Otherwise one long press answers the whole queue.
- **Wait about half a second** after a card appears before its buttons and keys work, and after an answer before the next card's do.

```js
import { newCommandId } from "./hub-client.js";

let shownId = null;
let readyAt = 0;

/** The request to show: the one already shown while it is open, then the oldest. */
function current() {
  const open = hub.roster.state.attention;
  const next = open.find((one) => one.id === shownId) ?? open[0];
  if (next?.id !== shownId) {
    shownId = next?.id ?? null;
    readyAt = Date.now() + 500;
  }
  return next;
}

addEventListener("keydown", (event) => {
  const request = current();
  if (event.repeat || Date.now() < readyAt) return;
  // A letter of its own, never Enter or Space. The same for Allow, once `detail` is on the screen.
  if (request && event.key === "d") {
    const commandId = newCommandId();
    void hub.attempt("attention.answer", { attentionId: request.id, behavior: "deny" }, { commandId });
  }
});
```

You do not have to build this. The standard page of one request is `/attention/<id>`: link to it for questions, or for a kind you do not know.

## Tell the hub what was read

When an agent finishes, its session gets `unseenTurnEndAt`, and every device shows it as new. The interface that shows the conversation must say that it was read, or it stays new for ever:

```js
const turnEndAt = session.unseenTurnEndAt;
if (turnEndAt && document.visibilityState === "visible") {
  await hub.command("sessions.markSeen", { sessionId: session.sessionId, turnEndAt });
}
```

Send it once for each `turnEndAt`, and only when the end of the conversation is really on the screen.

A page that lists what is unread has two traps. The mark removes the item from the list at once, so keep the card until the person leaves it, not until the field is null. And a screen that is always on, such as a wall board or a tablet on the desk, is "visible" with nobody in front of it: there mark only when the person presses the card or replies.

## Starting, continuing and stopping

```js
import { newCommandId } from "./hub-client.js";

const { projectId, sessionId } = session;
const { providers } = await hub.request("GET /api/v1/projects/:projectId/launch", {
  params: { projectId },
});
const kind = providers.find((candidate) => candidate.available);
if (kind) {
  const input = { projectId, provider: kind.provider, prompt: "Run the tests" };
  const started = await hub.attempt("sessions.launch", input, { commandId: newCommandId() });
  if (started.state === "done") show(`Started: ${started.result?.sessionId}`);
}

if (session.steer.continue) {
  const input = { sessionId, text: "Go on" };
  await hub.attempt("sessions.continue", input, { commandId: newCommandId() });
}
if (session.steer.interrupt) await hub.command("sessions.interrupt", { sessionId });
if (session.steer.stop) await hub.command("sessions.stop", { sessionId });
```

Keep the id and the text of a launch as you do for a message. `kind.trustRequired` means: ask the person whether they trust this folder, then send `trustFolder: true`. The refusal `folder_trust_required` says the same.

## Files

**Attach a file** to a message, for an agent with the capability `uploads`. `file` comes from `<input type="file">`:

```js
import { newCommandId } from "./hub-client.js";

const { sessionId } = session;
const upload = await hub.request("POST /api/v1/uploads", {
  query: { sessionId },
  headers: { "x-upload-name": encodeURIComponent(file.name) },
  body: file,
});
await hub.attempt(
  "sessions.sendMessage",
  { sessionId, text: "Look at this", attachments: [upload.uploadId] },
  { commandId: newCommandId() },
);
```

**Show a file** that an agent shared. A plain link does not work, because it carries no sign-in. Read the bytes and give them to the page:

```js
const { sessionId } = session;
const { items } = await hub.request("GET /api/v1/sessions/:sessionId/artifacts", {
  params: { sessionId },
});
for (const artifact of items.filter((one) => one.mime.startsWith("image/"))) {
  const answer = await hub.request("GET /api/v1/artifacts/:artifactId/content", {
    params: { artifactId: artifact.artifactId },
    query: { sessionId },
  });
  const image = new Image();
  image.src = URL.createObjectURL(await answer.blob());
  image.onload = () => URL.revokeObjectURL(image.src);
  document.body.append(image);
}
```

Show images, video and plain text this way. **Never open an HTML or SVG file of an agent as a page** from such an address: it would run with your rights. If you must show one, use `<iframe sandbox>` with an empty `sandbox`.

## What to offer

Different agents can do different things. Never decide by the name of an agent. Ask:

- `session.steer`: what works with this session now (`message`, `interrupt`, `continue`, `stop`);
- `can(provider, "uploads.images")`: what this kind of agent can do at all. All names: [ProviderCapabilities](reference.md#providercapabilities).

```js
import { can, providerOf, providerText } from "./hub-client.js";

const provider = providerOf(hub.roster.state.providers, session);
if (can(provider, "conversation")) show("You can read what it said");
if (!session.steer.message) {
  const why = providerText(provider, `steer_reason.${session.steer.reason}`);
  show(why ?? "This agent takes no messages now");
}
```

`providerText` gives the agent's own words for a code, in English, or in another language with `{ locale: "uk" }` when there are some. It is null when the agent has no words for the code. Then use yours.

## Values you give words to

The hub sends codes, never sentences. **Any of these lists can grow with a new version.** The library lets a new value through. So always have a branch for "something else", and show the code itself or a neutral word. `createHub({ onUnknown: (values) => console.warn(values) })` tells you when it happens.

| Field | Values |
|---|---|
| `session.state` | `working`, `waiting`, `idle`, `asleep`, `ended` |
| `session.activity.kind` | `thinking`, `writing` (changes files), `searching` (reads, looks up), `running` (a command), `calling_user` (needs the person), `waiting_background` (idle until a background task ends), `idle`, `sleeping` |
| `session.alert` | `turn_error` (the last turn failed), `signed_out` (the agent has no sign-in), `account_problem`. Show an unknown one as `turn_error` |
| `session.steer.reason`, why no message can be sent | `not_live` (no process; look at `steer.continue`), `terminal_session`, `background_session`, `plugin_route_missing` and `plugin_route_failing` (an editor holds the session and offers no way in, or does not answer), `host_unreachable` (its process does not answer), `watch_only`, `machine_offline` and `machine_outdated` (it runs on another computer). First try `providerText` with `steer_reason.<code>` |
| `request.kind` | `permission`, `question` |
| `request.answerAt`, where to answer when `answerable` is false | `phpstorm`, `terminal`, `background`, `host` (the program that runs the agent), or null. First try `providerText` with `request.answerAtCode`, then with `answer_at.<value>` |
| `subagent.state` | `running`, `silent` (no sign of life for long), `status_asked`, `flagged_stuck`, `finished` |
| `roster.state.connection` | `live`, `idle` and `connecting` (starting), `reconnecting`, `resyncing` (catching up), `stale` (nothing heard for a minute) |
| `error.code` | the [table of errors](reference.md#errors). Decide by the code. `message` is for developers. An unknown code is a general failure |

## What the browser allows

The hub sends your pages with a content security policy, the same as for its own. It means:

- scripts only from your folder: no inline `<script>` code, no `onclick="…"` in HTML, no `eval`, no script from a CDN. Copy a library into `site/`;
- connections only to the hub: no `fetch` to another host, no analytics, no web fonts from elsewhere. Copy fonts too. A font inside CSS as `data:` does not load, a font file does;
- images from your folder, and `data:` and `blob:` images;
- inline styles are allowed.

This protects the conversations if a mistake lets foreign text in. There is no setting to loosen it. The browser's console names what was refused.

The folder is given out **without sign-in** to anybody who can reach the hub's address. Put only the interface in it: no keys, no notes, no source. Files that start with a dot, and links out of the folder, are never given out.

## A framework with a build step

Use anything that builds to files: React, Vue, Svelte. Make a project in a folder of its own and install the library from the kit. It needs nothing from npm:

```sh
npm install ~/my-interface/client
```

```ts
import { createHub, type Session } from "@agent-hub/client";

export const hub = createHub();

export function waiting(sessions: readonly Session[]): Session[] {
  return sessions.filter((session) => session.state === "waiting");
}

// React: useSyncExternalStore(hub.roster.subscribe, () => hub.roster.state)
```

The pages live under `/own/`, so the build must know it. With Vite, `vite.config.js`:

```js
import { defineConfig } from "vite";

const HUB = "http://127.0.0.1:47800";

export default defineConfig({
  base: "/own/",
  build: { assetsInlineLimit: 0 },
  server: {
    host: "127.0.0.1",
    proxy: { "/api": { target: HUB, ws: true, changeOrigin: true, headers: { origin: HUB } } },
  },
});
```

Then `npm run build` and `agent-hub interface set <your project>/dist`. Give the built folder, not the project: `set` refuses a folder with `package.json`, `.git` or `node_modules`. After the next build, just reload. An address without a file extension, such as `/own/agents/5`, gives your `index.html`, so routes inside the page work.

The `server` part is for `npm run dev`. The dev server passes the calls to the hub in the hub's own name. It is another address for the browser, so pair it once by itself. **It works with your real hub: a message sent there is really sent.** Keep it on `127.0.0.1`.

## Outside the hub's address

The core answers a browser only on the hub's own address. A page from another address, also a file opened from the disk or a page inside a native app, gets `421 host_not_allowed`. There is no list of allowed addresses, on purpose: otherwise any web page you visit could try to talk to your hub. Serve the page through the hub (`/own/`), or through a proxy as above.

**Without a browser** there is no such rule. A script, a terminal program or a native app may call `http://127.0.0.1:47800` directly. It pairs like a browser and is one more device in the list. In Node 26 the same library works. Only the key needs a place, because there is no browser to keep it. `device.js`, in the folder of the kit:

```js
import { readFile, rm, writeFile } from "node:fs/promises";
import { createHub, memoryStore } from "./client/hub-client.js";

const { subtle } = crypto;
const KEY = { name: "ECDSA", namedCurve: "P-256" };

/** Pairs this program with a code of `agent-hub pair` and writes its key into `file`. */
export async function pairToFile(baseUrl, file, code, name) {
  const keys = await subtle.generateKey(KEY, true, ["sign", "verify"]);
  const publicKey = await subtle.exportKey("jwk", keys.publicKey);
  const privateKey = await subtle.exportKey("jwk", keys.privateKey);
  const { device } = await createHub({ baseUrl, store: memoryStore() }).request(
    "POST /api/v1/pair",
    { body: { code, name, publicKey: { kty: "EC", crv: "P-256", x: publicKey.x, y: publicKey.y } } },
  );
  const saved = { deviceId: device.deviceId, name, pairedAt: device.createdAt, publicKey, privateKey };
  await writeFile(file, JSON.stringify(saved), { mode: 0o600 });
}

/** The `store` for `createHub`: the device that `pairToFile` wrote. */
export function fileStore(file) {
  return {
    async load() {
      const text = await readFile(file, "utf8").catch(() => null);
      if (text === null) return null;
      const { publicKey, privateKey, ...device } = JSON.parse(text);
      return {
        ...device,
        keyPair: {
          publicKey: await subtle.importKey("jwk", publicKey, KEY, true, ["verify"]),
          privateKey: await subtle.importKey("jwk", privateKey, KEY, false, ["sign"]),
        },
      };
    },
    async save() {}, // `pairToFile` has written it
    async clear() {
      await rm(file, { force: true }); // the device was removed in the hub
    },
  };
}
```

`watch.js`, a line for every change of an agent's state:

```js
import { createHub } from "./client/hub-client.js";
import { fileStore, pairToFile } from "./device.js";

const baseUrl = process.env.HUB_URL ?? "http://127.0.0.1:47800";
const code = process.argv[2];
if (code) await pairToFile(baseUrl, "device.json", code, "Terminal");

const hub = createHub({ baseUrl, store: fileStore("device.json") });
const last = new Map();
hub.subscribe(() => {
  if (hub.view === "pair") {
    console.log("Not paired. Run: node watch.js <code of agent-hub pair>");
    process.exit(1);
  }
  for (const { sessionId, title, state } of hub.roster.state.sessions) {
    if (last.get(sessionId) !== state) console.log(`${title ?? sessionId}: ${state}`);
    last.set(sessionId, state);
  }
});
hub.start();
```

Run `node watch.js <code>` once, later `node watch.js`. **`device.json` is a key to your hub.** Never put it into `site/` or into git.

## On the phone

The phone reaches the hub through your own private network (Tailscale). If you have not set it up: `agent-hub remote setup` on the computer prints the steps. Then:

1. `agent-hub pair --remote --phone`, and scan the code with the phone.
2. Open the address that `agent-hub interface show` prints, `https://…/own/`. The phone is paired already.

The code opens the standard phone app at `/m/`, which stays as it is, notifications included. A tap on a notification opens the standard page of that request. To put your own interface on the home screen, add a web app manifest with `"scope": "/own/"` and `"start_url": "/own/"`, then add `/own/` to the home screen. You may register your own service worker as `/own/sw.js`.

## On a tablet

A tablet on the desk opens the same `/own/` over your private network: `agent-hub pair --remote` prints a link for it, then open `/own/`. Lay out for both directions; the manifest can ask for one of them, but some systems, iPad among them, ignore that. To run full screen from the home screen, add `site/manifest.webmanifest`:

```json
{
  "name": "My agents",
  "start_url": "/own/",
  "scope": "/own/",
  "display": "fullscreen",
  "orientation": "landscape",
  "background_color": "#111111",
  "theme_color": "#111111",
  "icons": [{ "src": "./icon-512.png", "sizes": "512x512", "type": "image/png" }]
}
```

and `<link rel="manifest" href="./manifest.webmanifest">` in the page. Put your own `icon-512.png` beside it.

To keep the screen on, ask for a wake lock. It works only on a secure address (`https://…`, or `localhost` on the computer itself) and ends whenever the page is hidden:

```js
async function keepAwake() {
  if (document.visibilityState !== "visible" || !navigator.wakeLock) return;
  // Refused, for example, when the battery is low: the screen then sleeps as usual.
  await navigator.wakeLock.request("screen").catch(() => {});
}
document.addEventListener("visibilitychange", keepAwake);
void keepAwake();
```

A screen that is always on shows your agents' words to whoever walks by.

## Try it without your real agents

```sh
agent-hub interface try ~/my-interface/site
```

It starts a second, throwaway hub with invented agents and shows your folder there. Your real hub, its setting and your agents are not touched, no network is needed, and Ctrl+C removes everything it made. It prints a link that pairs your browser, and a list of things you can make happen, by typing a name and Enter: a permission request, a question, an agent that finishes, an alert, an agent that falls asleep, lost answers, a restart of the hub, and `log`, which shows what reached the agents. A program, or an AI, does the same with a plain request to the control address it prints, `…/<name>`. A changed file shows with a reload. `--port <n>` keeps the address the same from one run to the next.

## Back to the standard interface

- In one browser, also on a phone: open `/?ui=standard`. `/?ui=own` returns to yours.
- For good: `agent-hub interface reset`, then `agent-hub restart`.
- If your folder is broken or gone, the hub shows the standard interface by itself. `agent-hub interface show` says what is wrong.

You need not build everything. These addresses of the standard interface stay, link to them: `/pair`, `/settings`, `/sessions/<id>`, `/attention/<id>`.

## Versions and what stays

- **Your folder is yours.** An update of the hub does not touch it or the setting.
- **Inside API v1 things are only added:** fields, values, commands, events, error codes. Nothing described is removed. A breaking change would come as `/api/v2`, beside v1 for at least one release.
- **The library:** the names that `hub-client.js` exports stay. To get a newer one, run `agent-hub interface create` into a new folder and copy `hub-client.js` and `client/`. You have to do it only when `hub.compatibility` says `client_too_old`.
- To know whether a hub can do something newer, look into `hub.meta?.features`, not at its version.
- Not promised: the texts of `error.message`, and the addresses and storage of the standard interface other than those named above.

## Without the library

Any language with HTTP, WebSocket and ECDSA P-256 will do. The [reference](reference.md) has every detail, and most tools can read `openapi.json`. The order:

1. `GET /api/meta`. No sign-in. Check `apiVersion`.
2. Once: make a key pair, `POST /api/v1/pair` with the code and the public key. Keep the private key and the `deviceId`.
3. Sign in: `POST /api/v1/auth/challenge`, sign the `nonce`, `POST /api/v1/auth/token`. Send the token as `Authorization: Bearer …`. It lasts 12 hours. After a 401 or a restart of the core sign in again.
4. `GET /api/v1/snapshot`: everything at one moment, with `epoch` and `seq`.
5. Open the socket `/api/v1/events`. First frame: `auth` with the token and `resume: {epoch, seq}`. Apply the events in order. After `resync`, or a gap in `seq`, read the snapshot again. Answer `ping` with `pong`.
6. Commands: `POST /api/v1/commands/<name>` with a `commandId` you made (`cmd_` and a ULID). After a lost answer repeat the same id, or ask `POST /api/v1/command-outcomes`.

Pairing and sign-in have a limit that all devices share. Wait longer after each failure, or your program locks out the others for a minute.

## An interface from somebody else

The browser's rules do not stop a page with your rights from sending what it reads to its author. So run only code you have read. If you ran something you do not trust:

1. `agent-hub interface reset`, then `agent-hub restart`.
2. In the browser, clear the site data of the hub's address.
3. In Settings of the standard interface remove the devices you do not know.
4. Pair again.

The same care is needed for the folder: whoever can write into it, an agent included, acts in the hub with your rights. Do not let an unattended agent work in the folder that is set. Let it work on a copy, look at the change, then copy it over.

## Licence

The example, the library and this guide are under the Apache License 2.0; its text is in the file `LICENSE`. Your interface is yours, open or closed. If you give it to others, pass on that file and the third-party licences in `LICENSES.txt`, and say which of our files you changed.

## Only another theme or another meadow?

The colours and the meadow of the standard interface are part of its code and have no plug-in point. Changing them means keeping your own copy of the repository.
