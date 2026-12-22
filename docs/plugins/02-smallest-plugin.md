# 2. The smallest plugin that works

[Contents](README.md) | Back: [Ideas and words](01-ideas-and-words.md) | Next: [Sessions](03-sessions.md)

We write a plugin that shows one session, "Hello from my plugin", and see it in a hub. We use a separate development hub, so your real hub stays as it is.

## Step 1. Get the hub's code

You need Node.js 26 or newer and git.

```sh
git clone https://github.com/YakovDY/agent-hub.git
cd agent-hub
npm ci
npm run build
```

## Step 2. Look at the plugin

The file is already there: [`examples/provider-tutorial/minimal.ts`](../../examples/provider-tutorial/minimal.ts). This is all of it, without the comments:

```ts
import {
  defineProvider,
  type ProjectInfo,
  type ProviderContext,
} from "@agent-hub/contract/provider/v2";

function report(projects: ProjectInfo[], ctx: ProviderContext): void {
  const project = projects.find((candidate) => candidate.active);
  if (!project) return;
  ctx.emit("session.upsert", {
    sessionId: "hello-1",
    cwd: project.root,
    state: "idle",
    title: "Hello from my plugin",
  });
}

export default defineProvider({
  manifest: {
    id: "hello",
    name: "Hello Agent",
    version: "0.1.0",
    api: 2,
    agent: { name: "hello-agent" },
    capabilities: { sessions: true },
    texts: {},
  },
  notes: {
    welcome: ({ projects }, ctx) => report(projects, ctx),
    "projects.set": ({ projects }, ctx) => report(projects, ctx),
  },
  ops: {
    start: () => ({}),
  },
});
```

What each part does:

- **`export default`** is required. The hub imports the file and takes its default export.
- **`manifest`** is the plugin's name card. `id` has small letters, digits and dashes, starts with a letter, and must be unique; `claude` is taken. `name` is what people see. `api: 2` is the protocol version.
- **`capabilities: { sessions: true }`** is the one capability every plugin must have.
- **`welcome`** is the first note you get. It carries the user's projects, your options and your stored values. Send your sessions here.
- **`projects.set`** comes when the user adds, changes or removes a project.
- **`start`** means "are you ready?". `{}` means yes. You have 10 seconds.
- **`ctx.emit`** sends an event.

## Step 3. Connect it to a development hub

The development hub keeps its data in `~/.agent-hub-dev` and uses port 47900, so it does not touch an installed hub.

Create `~/.agent-hub-dev/config.json` with this text. Replace `/Users/me/agent-hub` with the full path of your copy; `~` does not work here.

```json
{
  "configVersion": 2,
  "providers": ["/Users/me/agent-hub/examples/provider-tutorial/minimal.ts"]
}
```

On Windows write the path with double backslashes: `"C:\\Users\\me\\agent-hub\\examples\\provider-tutorial\\minimal.ts"`.

The list holds only our plugin. Claude Code is not in it, so this hub will not look at your Claude sessions.

Start the hub from the `agent-hub` folder:

```sh
npm run dev
```

## Step 4. See it

1. Leave `npm run dev` running. In a second terminal, in the same folder, ask for a pairing link:

   ```sh
   # macOS, Linux, WSL
   AGENT_HUB_HOME="$HOME/.agent-hub-dev" node packages/cli/bin/agent-hub.mjs pair
   ```

   ```powershell
   # Windows
   $env:AGENT_HUB_HOME = "$HOME\.agent-hub-dev"; node packages\cli\bin\agent-hub.mjs pair
   ```

2. Open the printed link in your browser and confirm. The link works once, for 5 minutes.
3. Add a project: any folder on your disk.

The session "Hello from my plugin" appears under the project. You cannot write to it, because the plugin did not say it can take messages.

The hub's screens are in Ukrainian only today. The pictures in the main [README](../../README.md) show where things are.

## Change something

Set `state: "working"` in `minimal.ts`, stop the hub with Ctrl-C and run `npm run dev` again. The session now works.

A plugin is loaded once, at the start of the hub. After every change, restart the hub.

Next: [Sessions](03-sessions.md)
