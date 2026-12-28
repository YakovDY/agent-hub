# agent-hub

One place to see, answer and steer the AI coding agents that run on your computer, from your desk or from your phone.

You start agents in several projects: some in a terminal, some in your editor, some in the background. One of them waits for a permission and you do not notice. Another has a helper that hung an hour ago. agent-hub finds these sessions by itself, shows what each one does, tells you when one needs you, and lets you answer.

Everything runs on your own computer. There is no agent-hub server and no account.

![The hub: projects and sessions on the left, the meadow with one creature per agent on the right](docs/images/meadow.png)

*Invented projects and a fake agent. The interface is in Ukrainian only today.*

**Contents:** [Is it for you?](#is-it-for-you) · [What it does](#what-it-does-today) · [How it looks](#how-it-looks) · [Install](#install) · [Security](#security) · [Your account and Anthropic's terms](#claude-code-your-account-and-anthropics-terms) · [Similar projects](#similar-projects) · [How it is built](#how-it-is-built) · [Extend it](#extend-it) · [Develop](#develop-and-test) · [Status](#project-status)

## Is it for you?

**Yes**, if you use Claude Code in more than one project, start it in different places, and do not want your sessions to pass through somebody's relay.

**Not yet**, if you need one of these:

- An interface in English. There is only Ukrainian now.
- Codex, Gemini, Copilot or another agent out of the box. Only Claude Code is connected. The [plugin interface](#extend-it) for others is ready, but no second real agent uses it yet.
- A native phone app, code diffs, git worktrees or an editor in the same window. The hub has none of them.

The [comparison](#similar-projects) names projects that do these things.

## What it does today

**Finds sessions**
- Shows every Claude Code session in the folders you added, started in a terminal, by the Swttch plugin for JetBrains editors, or in the background. You start agents as before; there is no wrapper command.
- Shows what each does now: thinks, writes, searches, runs a command, waits, sleeps.

**Tells you when you are needed**
- Collects permission requests and questions from all sessions in one list. You can answer in the hub or where the session runs; the first answer wins.
- Sends notifications to a paired browser or phone. A notification has no session text in it.
- Watches subagents. One that gives no sign of life for a long time is marked as silent, then as possibly stuck.

**Lets you work**
- Read the conversation, with search and subagent traces.
- Launch a session in a project, continue an old one, send messages and files, interrupt, stop, switch model and effort.
- See usage limits and how full the context is.

**Works around you**
- Can show an interface of your own in place of ours, with a [guide](docs/interface/README.md), a library and an example.
- Sessions started from the hub keep running when the hub restarts or updates itself.
- Runs on macOS, Windows, Linux and WSL.
- Can show the projects of your [other computers](#from-your-phone-and-other-computers) that run a hub too: read their sessions, answer their requests, launch agents there, write to them, open their files. Both hubs need a recent version. A computer behind another one can be reached through it, and the page can move to the hub of another computer.
- Can be installed [as a desktop app](#as-a-desktop-app-with-chrome) and on the phone's home screen.

**Not built**
- An English interface.
- Agents other than Claude Code, except through a [plugin](#extend-it) you write.

## How it looks

Each project has a colour and a shape. Each session is a creature in that colour, each subagent a small one next to it. The creature shows what the agent does: a pencil, a terminal, a magnifying glass, or a big exclamation mark when it waits for you. You can switch the meadow off and keep only the lists.

| A conversation next to the meadow | A permission request on the phone |
|---|---|
| ![A conversation next to the meadow](docs/images/chat.png) | <img src="docs/images/phone.png" alt="A permission request on the phone" width="260"> |

## Install

### What you need

| | |
|---|---|
| System | macOS on Apple silicon; Windows x64; Linux x64 or arm64 with glibc and systemd; WSL x64 |
| Agent | [Claude Code](https://code.claude.com/docs/en/overview) 2.1.333 or newer, signed in. Tested up to 2.1.358 |
| Browser | Chrome 123, Safari 17.5, Firefox 120, or newer |

You do not need Node.js: the hub brings its own. Not supported: Macs with an Intel processor, Windows on ARM, Alpine and other systems with musl.

### macOS, Linux, WSL

```sh
curl -fsSL https://github.com/YakovDY/agent-hub/releases/latest/download/install.sh | sh
```

In WSL, run it inside the Linux terminal. On a very small Linux the installer may ask you to install `libatomic1` first, and prints the command.

### Windows

In PowerShell, without administrator rights:

```powershell
irm https://github.com/YakovDY/agent-hub/releases/latest/download/install.ps1 | iex
```

### What the installer does

It downloads one archive, compares it with the checksum in the release, unpacks it and runs `agent-hub setup`. The archive does not hold Anthropic's [Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) ("All rights reserved"): setup first fetches the one version the release names, about 1.5 MB, from the npm registry to your computer, checks its SHA-512 and says so, with a link to Anthropic's terms. An update does the same when the version changes, before the running hub is stopped. Without access to npm, the message names the address to download and the folder to put the file in. Setup then checks Claude Code, picks free ports, **shows its plan and asks before it changes anything**, then opens the hub in your browser.

It changes these things on your computer:

| Where | What |
|---|---|
| `~/.local/share/agent-hub` (Windows: `%LOCALAPPDATA%\agent-hub`) | the program |
| `~/.agent-hub` | your data: settings, database, logs |
| `~/.claude/settings.json` | hooks, so that Claude Code tells the hub what it does; a copy is saved first |
| Claude Code's list of MCP servers | one local server, so an agent can share a file with you |
| your user's startup services | one entry that starts the hub when you sign in |
| `~/.local/bin` (on Windows the same folder in your user profile) | the `agent-hub` command. If that folder is not on your `PATH`, setup says so and prints the full path to use |

Then add a project: a folder where you run agents. Its sessions appear.

### Commands you will use

```sh
agent-hub status      # is it running, on which port
agent-hub doctor      # check everything and say what is wrong
agent-hub pair        # a link to connect another browser
agent-hub update      # a newer version
agent-hub rollback    # back to the previous version
agent-hub uninstall   # remove it and its data, and put Claude Code's settings back
```

### As a desktop app, with Chrome

The hub is a web page, but it does not have to live in a tab. Google Chrome can install it as an app: its own window without an address bar, its own icon in the Dock, the Start menu or the taskbar.

1. Open the hub in Chrome: `http://localhost:47800` (`agent-hub status` shows the port if yours is different). On another computer open the hub's Tailscale address instead, see [below](#from-your-phone-and-other-computers).
2. Pair the browser first, if the page asks for it.
3. Press the install icon at the right end of the address bar, or open the menu **⋮ → Cast, save, and share → Install page as app…**, and confirm.
4. For messages from the system when an agent waits for you, open the hub's settings and turn on **Сповіщення на робочому столі** (desktop notifications).

To start it when you sign in, open `chrome://apps`, right-click the hub and choose **Launch at startup**.

Good to know:

- The app is only a window. The hub itself runs in the background, so closing the window stops neither the hub nor your agents.
- The app shares its data with the Chrome profile you installed it from, so it is already paired. If you uninstall it with "Also delete data from Chrome", you have to pair again.
- Each hub is an app of its own. With one hub on Windows and one in WSL you can install both: their ports differ.

Chrome's own page about this: [Use web apps](https://support.google.com/chrome/answer/9658361).

### From your phone and other computers

The hub listens only on its own computer. To reach it from a phone or another computer, you connect your devices into one private network with [Tailscale](https://tailscale.com). Devices in that network find each other by name and talk over an encrypted connection, at home and away, with no open port on your router. Such a private network is called a *tailnet*. Tailscale has a free plan for personal use.

There are two steps: first the devices join the network, then each one is paired with the hub. Being in the network is not enough to open the hub.

**1. Put your devices into one private network**

1. Create an account at [tailscale.com](https://tailscale.com) and [install Tailscale](https://tailscale.com/download) on the computer where the hub runs. With WSL install it on Windows, not inside WSL: the hub in WSL uses the Windows one.
2. Install it on the phone and the other computers and sign in **with the same account**. All of them now stand in the list of [machines](https://login.tailscale.com/admin/machines).
3. In that list, give the hub's computer a neutral name, such as `desk`. The HTTPS certificate puts this name into a public register, so it should not name a person, a client or a project.
4. On the [DNS page](https://login.tailscale.com/admin/dns) check that **MagicDNS** is on, and under **HTTPS Certificates** press **Enable HTTPS**. Phones need HTTPS for notifications and for the app on the home screen.

**2. Give the hub an address in that network**

On the hub's computer open the hub's settings and turn on **Доступ з інших комп’ютерів** (access from other computers). The hub sets up Tailscale's `serve` itself and shows its address, for example `https://desk.tail1234.ts.net:47843`. Only devices of your tailnet can open it. If something is missing, the page says what and how to fix it.

You prefer the terminal? `agent-hub remote setup` prints the same steps as commands and runs nothing.

**3. Pair each device**

1. In the hub's settings, under **Пристрої** (devices), press **Спарити інший пристрій** (pair another device). A QR code and a link appear. They work once and for 5 minutes.
2. On the phone, with Tailscale on, scan the QR code. On another computer open the link in the browser.
3. On the phone, add the page to the home screen and allow notifications. On a computer you can install it [as an app](#as-a-desktop-app-with-chrome).

The same code in a terminal: `agent-hub pair --remote`, for a phone `agent-hub pair --remote --phone`. A lost device is removed in the same list with **Відкликати** (revoke); remove it from Tailscale too.

This was tested on Android. Notifications on iPhone were not tested.

**Several computers with a hub each.** Turn on the access on each of them. Then in the settings of one hub, under **Комп’ютери** (computers), press **Додати комп’ютер** (add a computer): it finds the other hubs in your network, both screens show the same six digits, and you confirm on the other one. From then on one page shows the projects and agents of all of them.

Links go one way: add the other computers on the one you usually open. A computer that only another one can reach is added through it, once that one has allowed the road; from version 0.12.0 on every computer of the chain. From the menu **Комп’ютери** you can open the hub of a linked computer, and when your own hub does not answer, the page offers the others.

**If it does not work**

| What you see | What to do |
|---|---|
| The address does not open on the phone | Turn Tailscale on there. Check that both devices are in the same account and that the hub's computer is awake. |
| «У вашій мережі Tailscale ще не ввімкнено HTTPS» (HTTPS is not on in your tailnet) | Press **Enable HTTPS** on the [DNS page](https://login.tailscale.com/admin/dns), then turn the access on again. |
| On Linux, Tailscale refuses without administrator rights | Run once: `sudo tailscale set --operator=$USER` |
| It worked for months and stopped | Tailscale asks each device to sign in again, by default after 180 days. Sign in on it. For the hub's computer you can [turn this off](https://tailscale.com/docs/features/access-control/key-expiry). |
| Anything else | `agent-hub doctor` checks Tailscale and the hub's address, and prints the fix. |

Never turn on Tailscale **Funnel** for the hub: it opens the address to the whole internet.

### From the code

You need [Node.js](https://nodejs.org) 26 or newer.

```sh
git clone https://github.com/YakovDY/agent-hub.git
cd agent-hub
npm ci
npm run build
node packages/cli/bin/agent-hub.mjs install
node packages/cli/bin/agent-hub.mjs pair
```

An install from the code runs from this folder, so keep the folder. It does not update itself.

## Security

- **Local.** The hub listens only on this computer (`127.0.0.1` and `[::1]`). Nobody else in your network can open it.
- **No relay.** Session content never goes through a third-party service. The agent itself still talks to its vendor, as it does without the hub.
- **A private way in.** Remote access goes through Tailscale's private network. Never publish the hub with Tailscale Funnel, on a public port or through a public tunnel.
- **Each device has its own key.** You pair it with a code that works once and for 5 minutes. You can revoke a device in the settings.
- **A paired device can do everything.** It can read all sessions, launch agents and approve commands. Pair only devices you trust, and lock your phone. A linked *hub* of another computer gets less: it cannot browse folders, add projects or manage devices unless you allow it. It can still read sessions and the files they name, start and write to agents and approve their commands, so link only computers of your own. If you also allow it the road through your computer (the right `gateway`), it gets full access, like a device of yours ([details](SECURITY.md#rights-of-another-hub)).
- **Notifications** go through your browser maker's push service (Google, Apple, Mozilla or Microsoft). It learns that a notification was sent. The text you see is made on your device.
- **Updates** are signed. The hub asks GitHub once a day whether there is a newer version and sends nothing about you. You can switch this off. A new version is installed after your click, or, if you turn that on, by itself while nobody uses the hub.
- **Plugins run with your rights.** Connect only those you have read.

Details and how to report a problem: [SECURITY.md](SECURITY.md).

## Claude Code, your account and Anthropic's terms

- **Your own Claude Code.** The hub starts the Claude Code that you installed and signed in to yourself. It does this through Anthropic's [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview).
- **Your sign-in stays with Claude Code.** The hub never asks for it, stores it or passes it on to anyone. Of your account it uses only this: whether you are signed in, which plan you have and how much of its limits is used. If the hub's own environment holds an API key (`ANTHROPIC_API_KEY`), the Claude Code it starts gets it, as from a terminal.
- **The terms.** Your use of Claude Code stays under Anthropic's terms: [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview). For products built on the Agent SDK they name an API key as the way to sign in; they do not describe a tool that you run only for yourself.
- **Independent.** agent-hub is not a product of Anthropic and is not endorsed by it.

## Similar projects

Checked on 22 December 2026 on each project's own page. These projects change quickly, so look at the sources. If something here is wrong or old, please open an issue.

| Project | What it is | Agents | Remote access | Licence |
|---|---|---|---|---|
| **agent-hub** | background service and web app | Claude Code; others by plugin | your own private network | Apache-2.0 |
| [Claude Code Remote Control](https://code.claude.com/docs/en/remote-control) | built into Claude Code | Claude Code | through Anthropic; native apps | part of Claude Code |
| [Claude Code agent view](https://code.claude.com/docs/en/agent-view) | a terminal screen for background sessions | Claude Code | none of its own | part of Claude Code |
| [Paseo](https://github.com/getpaseo/paseo) | desktop, native mobile, web and CLI | Claude Code, Codex, Copilot, OpenCode, Pi and more | encrypted relay (optional) or direct | Apache-2.0 |
| [Happy](https://github.com/slopus/happy) | mobile, web and desktop apps with a wrapper command | Claude Code, Codex, Gemini and more | end-to-end encrypted, through a sync server | MIT |
| [CloudCLI](https://github.com/siteboon/claudecodeui) | web and desktop interface with files, git and a shell | Claude Code, Cursor CLI, Codex | your network, or a paid cloud | AGPL-3.0 |
| [cmux](https://github.com/manaflow-ai/cmux) | native terminal for macOS | any terminal agent | iOS app in beta | GPL-3.0-or-later; server parts BSL 1.1 |
| [Agent Deck](https://github.com/asheshgoplani/agent-deck) | terminal and web interface over tmux | 16 tools | SSH to other machines; chat bots | MIT |
| [Codeman](https://github.com/Ark0N/Codeman) | web interface over tmux | eleven command-line agents | your network, Tailscale | MIT |
| [claudectl](https://github.com/mercurialsolo/claudectl) | terminal dashboard | Claude Code | none described | MIT |

### Where others are better

- **More agents.** Paseo, Happy, Agent Deck, cmux and Codeman work with many agents today. We work with one.
- **Real phone apps.** Remote Control, Paseo and Happy have native apps. Ours is a web page on the home screen.
- **Working with code.** Paseo has diffs, worktrees and pull requests. CloudCLI has a file explorer, git and a shell. We show conversations, not your code.
- **Easy start.** Remote Control needs no installation and no private network.
- **Autopilot.** Codeman and Agent Deck can resume or direct agents without you. Our hub only shows, asks and passes on.
- **People.** Paseo, Happy, cmux and CloudCLI each have more than 15 000 stars on GitHub, so also more users, more tests in real life and more help. This project has had one user so far.
- **Language.** They have an English interface. Ours is in Ukrainian only.

### Where agent-hub is different

- **You change nothing in how you start agents.** Happy starts sessions through its own command, cmux through its own terminal, Agent Deck and Codeman through tmux. agent-hub picks up sessions from the terminal, the editor and the background. (CloudCLI also finds existing sessions.)
- **The same request in two places.** A permission request can be answered in the hub or in the session's own window, whichever comes first.
- **Silent subagents.** The hub measures the silence of each subagent and flags one that seems stuck.
- **No relay, not even an optional one.** With Remote Control, the transcript of a connected session is stored on Anthropic's servers ([their page](https://code.claude.com/docs/en/remote-control)). Happy syncs through a server and Paseo offers a relay, both with end-to-end encryption, and both can be run by yourself.
- **Windows without WSL.** The hub's core runs on Windows itself. Agent Deck and Codeman, built on tmux, name macOS, Linux and WSL.
- **The meadow.** You see at a glance what each agent is doing, without reading.

## How it is built

```text
  Claude Code sessions            agent-hub core                      your screens
  terminal, editor,  --hooks-->   one background process   <--API-->  web client
  background                      on 127.0.0.1                        browser, phone
                                  |  SQLite: state, no chats
  sessions started   <--------->  |
  by the hub                      +-- plugin: Claude Code
  (one process each)              +-- plugin: your agent
                                  +-- link: a hub on another computer
```

- The **core** collects the state, keeps it in a local database and serves the API.
- A **plugin** translates one kind of agent. Conversations are read from the agent on request and are not copied into the database.
- The **web client** uses the same public API that any other interface can use.
- Each session you start from the hub is a **separate process**, so it survives a restart of the core.

| Folder | What is inside |
|---|---|
| [`packages/contract`](packages/contract/README.md) | the API and the plugin protocol as schemas |
| [`packages/client`](packages/client/README.md) | the client library for an interface of one's own |
| [`packages/core`](packages/core/README.md) | the background process |
| [`packages/web`](packages/web/README.md) | the web client, the phone pages, the meadow |
| [`packages/cli`](packages/cli/README.md) | the `agent-hub` command |
| [`packages/provider-claude`](packages/provider-claude/README.md) | the Claude Code plugin |
| [`packages/provider-remote-core`](packages/provider-remote-core/README.md) | the link to a hub on another computer |
| [`packages/session-host`](packages/session-host/README.md) | the process around each session started by the hub |
| [`packages/hook-shim`](packages/hook-shim/README.md) | the small script Claude Code's hooks run |
| [`packages/mcp-share`](packages/mcp-share/README.md) | lets an agent share a file with you |
| [`packages/platform`](packages/platform/README.md) | the differences between operating systems |
| [`examples`](examples/README.md) | example plugins |
| [`e2e`](e2e/README.md), [`scripts`](scripts/README.md) | end-to-end tests; installers, releases, tools |

## Extend it

There are two ways.

### 1. A plugin for another agent: works now

One TypeScript file connects another agent, from "just show its sessions" to a full chat with approvals and launch. You begin with 30 lines and add abilities one by one.

- [Step-by-step guide](docs/plugins/README.md), for writing it by hand
- [Reference](docs/providers.md) of every field, operation and event
- [Example plugins](examples/README.md) with an invented agent, so trying costs nothing

### 2. An interface of your own: works now

You do not have to like the meadow or the sidebar. The core and the web client are separate: the core imports nothing from the client, and our client has no secret door. It uses only API v1 (HTTP and one WebSocket), pairs with its own key like any other interface, and gets no special rights. So you can build a completely different interface from zero, by hand or with AI.

```sh
agent-hub interface create ~/my-interface      # a working example, the library, the guide
agent-hub interface set ~/my-interface/site    # the hub shows this folder
agent-hub restart
```

The hub then opens your page at its own address. No npm, no build and no network are needed. `/?ui=standard` always brings the standard interface back.

- [Guide](docs/interface/README.md): from an empty folder to a page in ten minutes, then live data, conversations, messages, approvals, files, the phone, and programs without a browser
- [Brief for an AI](docs/interface/AI-BRIEF.md): lies in the new folder as `AGENTS.md`, so an AI opened there knows the rules
- [Reference](docs/interface/reference.md) of every route, command and event, also as [OpenAPI](packages/contract/schema/openapi.json). The core is tested against it. Within v1 it changes only by additions
- [Example](examples/interface-minimal/app.js): a "duty board", who waits for you and who is working

An interface has all your rights in the hub. Use only one that you or your AI wrote, or whose code you have read.

Changing only a theme or the meadow means editing our web client: see [its README](packages/web/README.md).

## Develop and test

```sh
npm ci
npm run build
npm run dev          # a separate hub: its own data in ~/.agent-hub-dev, port 47900
npm run typecheck
npx biome check .
npm test
```

The tests do not start a real agent. `npm run e2e` does: it uses your Claude account and costs usage. More in [CONTRIBUTING.md](CONTRIBUTING.md).

## Project status

Version 0.6. It is young software in daily use by one person, on macOS, Windows and WSL. Expect changes. It follows Claude Code closely, and Claude Code changes often; `agent-hub doctor` says when your version is newer than the last one tested.

**Licence: [Apache License 2.0](LICENSE).** You may use, change and share the code, also in your own product, if you keep the licence and say what you changed. The copied BMad development tools in `.claude/skills` and `_bmad` are other people's work under the MIT licence: see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Credits

Written by **Claude** (Anthropic's AI model), which is the author of the code and the documentation. The idea, the direction and the decisions belong to **Yakiv Zarechanskyi**, the owner of the project.

Built with [Fastify](https://fastify.dev), [React](https://react.dev), [PixiJS](https://pixijs.com), [Zod](https://zod.dev), [Vite](https://vite.dev) and the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview). This is an independent project, not a product of Anthropic.

The system marks are glyphs from [Bootstrap Icons](https://icons.getbootstrap.com) (MIT, see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)). The Apple, Windows and Linux logos belong to their owners.
