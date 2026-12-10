// Spike c driver: one SDK session with the agent-hub MCP server passed only through
// options.mcpServers, SDK hook callbacks on PreToolUse/PostToolUse for the share tool.
import { join } from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { HERE, SANDBOX, CLAUDE, logger, summarize, trunc, write } from './lib.mjs';

const TOOL = 'mcp__agent-hub__share_artifact';
const log = logger('run-c.jsonl');
const hookRows = [];
const perm = [];
const stderr = [];

const hook = async (input, toolUseID) => {
  hookRows.push({
    event: input.hook_event_name,
    keys: Object.keys(input),
    session_id: input.session_id,
    cwd: input.cwd,
    tool_name: input.tool_name,
    tool_use_id: input.tool_use_id,
    callback_toolUseID: toolUseID,
    tool_input: input.tool_input && { path: input.tool_input.path, title: input.tool_input.title },
    transcript_path: input.transcript_path,
    agent_id: input.agent_id,
    tool_response_type: input.tool_response === undefined ? undefined : Array.isArray(input.tool_response) ? 'array' : typeof input.tool_response,
  });
  return {};
};

let sessionId;
const q = query({
  prompt: `Use the ${TOOL} tool to share the file CLAUDE.md (path "CLAUDE.md") with title "spike". Then reply with one word: shared.`,
  options: {
    cwd: SANDBOX,
    pathToClaudeCodeExecutable: CLAUDE,
    settingSources: ['user', 'project', 'local'],
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    permissionMode: 'default',
    model: process.env.SPIKE_MODEL ?? 'haiku',
    mcpServers: { 'agent-hub': { type: 'stdio', command: process.execPath, args: [join(HERE, 'mcp-share.mjs')] } },
    hooks: {
      PreToolUse: [{ matcher: TOOL, hooks: [hook] }],
      PostToolUse: [{ matcher: TOOL, hooks: [hook] }],
    },
    canUseTool: async (toolName, input, options) => {
      perm.push({ toolName, input_keys: Object.keys(input), toolUseID: options.toolUseID, mcpServer: options.mcpServer ?? null });
      return toolName === TOOL ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Not allowed in this spike.' };
    },
    stderr: (d) => stderr.push(trunc(String(d).trim(), 200)),
  },
});

for await (const m of q) {
  if (m.type === 'system' && m.subtype === 'init') sessionId = m.session_id;
  log(summarize(m));
}
write('run-c-facts.json', { sessionId, hooks: hookRows, canUseTool: perm, stderr: stderr.slice(0, 20), host_pid: process.pid });
console.log(JSON.stringify({ sessionId, hooks: hookRows.length, perm: perm.length }));
