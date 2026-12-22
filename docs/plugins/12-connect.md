# 12. Connect it to your hub

[Contents](README.md) | Back: [Testing](11-testing.md) | Next: [Debugging](13-debugging.md)

## Where to keep the plugin

Keep it in its own folder, outside every project you added to the hub. An agent that works in a project can change files there, and a changed plugin runs with your rights.

Do not put the file inside a `node_modules` folder: Node.js runs `.ts` files directly only outside of it.

## Let it find the contract

Your plugin imports `@agent-hub/contract`. That package is not on npm yet, so your folder needs a link to it. The commands below assume your copy of the hub's code is in `~/agent-hub`, built with `npm run build`, and the plugin is in `~/hub-plugins/my-agent`.

macOS, Linux, WSL:

```sh
mkdir -p ~/hub-plugins/my-agent/node_modules/@agent-hub
cd ~/hub-plugins/my-agent
ln -s ~/agent-hub/packages/contract node_modules/@agent-hub/contract
printf '{ "name": "my-agent-plugin", "version": "0.1.0", "private": true, "type": "module" }\n' > package.json
cp ~/agent-hub/examples/provider-tutorial/{plugin,tiny-agent}.ts .
```

Windows PowerShell:

```powershell
New-Item -ItemType Directory -Force "$HOME\hub-plugins\my-agent\node_modules\@agent-hub" | Out-Null
cd "$HOME\hub-plugins\my-agent"
New-Item -ItemType Junction -Path node_modules\@agent-hub\contract -Target "$HOME\agent-hub\packages\contract" | Out-Null
'{ "name": "my-agent-plugin", "version": "0.1.0", "private": true, "type": "module" }' | Set-Content package.json
Copy-Item "$HOME\agent-hub\examples\provider-tutorial\plugin.ts", "$HOME\agent-hub\examples\provider-tutorial\tiny-agent.ts" .
```

Check that the file loads before you give it to the hub:

```sh
node -e 'import("./plugin.ts").then((m) => console.log(m.default ? "ok" : "no default export"))'
```

If it prints `ok`, the import works. If it says it cannot find `@agent-hub/contract`, the link is wrong or the contract is not built.

Running `npm install` in this folder later may remove the link. Make it again if that happens.

## Tell the hub

Open the hub's `config.json`: `~/.agent-hub/config.json`, on Windows `%USERPROFILE%\.agent-hub\config.json`. Add the full path of your plugin to `providers`. **Keep the lines that are already there.**

```json
{
  "configVersion": 2,
  "providers": [
    "@agent-hub/provider-claude",
    "/Users/me/hub-plugins/my-agent/plugin.ts"
  ],
  "providerOptions": { "tiny": { "replyMs": 400 } }
}
```

- The path must be full: no `~`, no `./`.
- `@agent-hub/provider-claude` is the Claude Code plugin. Without it the hub no longer shows Claude.
- The name inside `providerOptions` is the `id` of your manifest.
- If your file has no `"configVersion": 2`, it has the old form, where Claude's settings stand at the top level. In that form a list without Claude still gets Claude. Leave the form as it is and only add your plugin to `providers`.

Restart and look:

```sh
agent-hub restart
agent-hub status
```

`status` should have a line like this:

```text
providers claude 0.1.0 (api 2, on), tiny 0.1.0 (api 2, on)
```

A restart does not stop sessions the hub runs for Claude. Sessions of your plugin are up to you: if the agent is a child of the plugin, it ends with it.

## Disconnect

Remove the line from `providers` and restart. The hub then hides the agent's sessions. Your agent's own files are not touched.

Next: [Debugging](13-debugging.md)
