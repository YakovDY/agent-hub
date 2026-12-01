// Shared helpers for the E02 probe scripts. Metadata only: text is truncated.
import { appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const pexec = promisify(execFile);
export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..', '..');
export const OUT = join(HERE, 'out');
export const SANDBOX = join(ROOT, 'sandbox', 'e02-spike');
export const HOOK_LOG = join(ROOT, 'sandbox', 'e02-spike-hooks.log');
export const CLAUDE = join(homedir(), '.local', 'bin', 'claude');
mkdirSync(OUT, { recursive: true });

export const t0 = Date.now();
export const ms = () => Date.now() - t0;
export const trunc = (s, n = 80) => (typeof s === 'string' ? (s.length > n ? `${s.slice(0, n)}…` : s) : s);
export const sleep = (n) => new Promise((r) => setTimeout(r, n));

export function logger(file, { reset = true } = {}) {
  const p = join(OUT, file);
  if (reset) writeFileSync(p, '');
  return (obj) => {
    const row = { t_ms: ms(), ...obj };
    appendFileSync(p, `${JSON.stringify(row)}\n`);
    return row;
  };
}

// Pushable async iterable of SDKUserMessage.
export class Inbox {
  q = [];
  waiter = null;
  closed = false;
  push(text) {
    this.q.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
    this.waiter?.();
  }
  close() {
    this.closed = true;
    this.waiter?.();
  }
  async *[Symbol.asyncIterator]() {
    while (true) {
      if (this.q.length) yield this.q.shift();
      else if (this.closed) return;
      else await new Promise((r) => { this.waiter = r; });
      this.waiter = null;
    }
  }
}

function blocks(content) {
  if (typeof content === 'string') return [{ type: 'text', text: trunc(content) }];
  if (!Array.isArray(content)) return [];
  return content.map((b) => {
    const o = { type: b.type };
    if (b.type === 'text') o.text = trunc(b.text);
    if (b.type === 'tool_use') { o.name = b.name; o.id = b.id; o.input_keys = Object.keys(b.input ?? {}); }
    if (b.type === 'tool_result') {
      o.tool_use_id = b.tool_use_id; o.is_error = b.is_error ?? false;
      o.text = trunc(typeof b.content === 'string' ? b.content : (b.content ?? []).map((c) => c.text ?? c.type).join(' '));
    }
    if (b.type === 'thinking') o.len = (b.thinking ?? '').length;
    return o;
  });
}

// Compact summary of an SDKMessage (stream message).
export function summarize(m) {
  const s = { type: m.type, subtype: m.subtype, session_id: m.session_id, parent_tool_use_id: m.parent_tool_use_id ?? undefined };
  if (m.type === 'assistant' || m.type === 'user') s.blocks = blocks(m.message?.content);
  if (m.type === 'user' && m.tool_use_result !== undefined) s.tool_use_result_keys = typeof m.tool_use_result === 'object' && m.tool_use_result ? Object.keys(m.tool_use_result) : typeof m.tool_use_result;
  if (m.type === 'result') Object.assign(s, { is_error: m.is_error, num_turns: m.num_turns, duration_ms: m.duration_ms, cost: m.total_cost_usd, result: trunc(m.result), stop_reason: m.stop_reason, errors: m.errors });
  if (m.type === 'system' && m.subtype === 'init') Object.assign(s, { model: m.model, cwd: m.cwd, permissionMode: m.permissionMode, tools_count: m.tools?.length, has_AskUserQuestion: m.tools?.includes('AskUserQuestion'), has_Agent: m.tools?.includes('Agent'), mcp_servers: m.mcp_servers, version: m.claude_code_version, capabilities: m.capabilities, keys: Object.keys(m) });
  else if (m.type === 'system') s.keys = Object.keys(m);
  if (!['assistant', 'user', 'result', 'system'].includes(m.type)) s.keys = Object.keys(m);
  return s;
}

export async function agentsRow(sessionId) {
  const t = Date.now();
  const { stdout } = await pexec(CLAUDE, ['agents', '--json'], { timeout: 15000 });
  const rows = JSON.parse(stdout);
  const row = rows.find((r) => r.sessionId === sessionId);
  const out = { agents_ms: Date.now() - t, total_rows: rows.length, present: !!row };
  if (row) {
    const { cwd, ...rest } = row;
    Object.assign(out, { row: { ...rest, cwd_is_sandbox: cwd === SANDBOX }, row_keys: Object.keys(row) });
    out.row_pid_info = await psInfo(row.pid);
  }
  return out;
}

export async function psInfo(pid) {
  try {
    const { stdout } = await pexec('ps', ['-o', 'pid=,ppid=,command=', '-p', String(pid)]);
    const [p, pp, ...cmd] = stdout.trim().split(/\s+/);
    const parent = await pexec('ps', ['-o', 'command=', '-p', pp]).then((r) => r.stdout.trim()).catch(() => null);
    return { pid: Number(p), ppid: Number(pp), command: trunc(cmd.join(' '), 400), parent_command: trunc(parent, 160), parent_is_this_process: Number(pp) === process.pid };
  } catch {
    return { gone: true };
  }
}

export async function childrenOf(pid) {
  const { stdout } = await pexec('ps', ['-axo', 'pid=,ppid=,command=']);
  return stdout.trim().split('\n').map((l) => l.trim().split(/\s+/)).filter(([, pp]) => Number(pp) === pid)
    .map(([p, , ...cmd]) => ({ pid: Number(p), command: trunc(cmd.join(' '), 400) }));
}

// CLAUDE*/ANTHROPIC* env names of a process; secret-looking values redacted.
export async function claudeEnv(pid) {
  const { stdout } = await pexec('ps', ['eww', '-o', 'command=', '-p', String(pid)]);
  const env = {};
  for (const tok of stdout.split(/\s+/)) {
    const m = /^((?:CLAUDE|ANTHROPIC)[A-Z0-9_]*)=(.*)$/.exec(tok);
    if (!m) continue;
    env[m[1]] = /TOKEN|KEY|SECRET|AUTH/.test(m[1]) ? '<redacted>' : trunc(m[2], 120);
  }
  return env;
}

export const write = (file, obj) => writeFileSync(join(OUT, file), typeof obj === 'string' ? obj : `${JSON.stringify(obj, null, 2)}\n`);
