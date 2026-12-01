// Spike c: throwaway stdio MCP server exposing share_artifact. It records what the
// server process can see about the calling session (env names, session-ish values,
// ppid, cwd) to out/mcp-env.json. Secret-looking values are redacted.
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'out');
const secret = (k) => /TOKEN|KEY|SECRET|AUTH|PASSWORD|CREDENTIAL/i.test(k);
const interesting = (k) => /SESSION|^CLAUDE|^PWD$|^ANTHROPIC/.test(k);

const server = new McpServer({ name: 'agent-hub', version: '0.0.0-spike' });
server.registerTool(
  'share_artifact',
  {
    description: 'Share a file from the current project with the agent-hub owner.',
    inputSchema: { path: z.string(), title: z.string(), note: z.string().optional() },
  },
  async ({ path, title, note }, extra) => {
    const env = process.env;
    const values = {};
    for (const k of Object.keys(env).filter(interesting)) values[k] = secret(k) ? '<redacted>' : String(env[k]).slice(0, 120);
    writeFileSync(join(OUT, 'mcp-env.json'), `${JSON.stringify({
      at: new Date().toISOString(),
      pid: process.pid,
      ppid: process.ppid,
      cwd: process.cwd(),
      args: { path, title, note_present: note !== undefined },
      extra_keys: Object.keys(extra ?? {}),
      extra_meta: extra?._meta ?? null,
      extra_sessionId: extra?.sessionId ?? null,
      env_key_names: Object.keys(env).sort(),
      session_like_values: values,
    }, null, 2)}\n`);
    return { content: [{ type: 'text', text: `Shared "${title}" (spike stub, nothing uploaded).` }] };
  },
);
await server.connect(new StdioServerTransport());
