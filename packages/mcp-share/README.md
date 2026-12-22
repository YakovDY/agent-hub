# @agent-hub/mcp-share

A local MCP server with one tool, `share_artifact`. With it an agent can show you a file it made, for example a report or a picture, and the hub puts it into the session's list of files.

`src/main.ts` is the entry point, `src/server.ts` the tool. Claude Code starts the server through its MCP settings; `agent-hub install` makes the entry.

The server only checks the request and answers. The core learns about the file through a hook, checks the path again and serves the file.

```sh
npx vitest run --project @agent-hub/mcp-share
```

## Do not break

- It opens no network connection. A test starts it with the network blocked.
- It does not copy or change the file.
- Only files the session may show are accepted; keep the path checks.
