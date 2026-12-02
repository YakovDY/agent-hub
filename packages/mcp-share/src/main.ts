#!/usr/bin/env node
/**
 * `agent-hub-mcp-share`: the `agent-hub` MCP server over stdio, started by Claude Code for each
 * session (user-scope registration by `agent-hub install`, or the SDK `mcpServers` option of a
 * dev core's session hosts). `CLAUDE_PROJECT_DIR` (set by Claude Code) is the base for
 * relative paths, else the process's cwd. Nothing is written to stdout but MCP frames.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createShareServer } from "./server.ts";

const server = createShareServer({
  projectDir: process.env.CLAUDE_PROJECT_DIR,
  cwd: process.cwd(),
});
await server.connect(new StdioServerTransport());
