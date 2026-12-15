// FB-72 probe helpers. Real claude only in <repo>/sandbox/fb72-spike/proj, haiku/sonnet cheapest prompts. Metadata only is printed.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const PROJ = join(HERE, '..', '..', 'sandbox', 'fb72-spike', 'proj');
export const OUT = join(HERE, 'out');
mkdirSync(PROJ, { recursive: true }); mkdirSync(OUT, { recursive: true });
export const CLAUDE = join(homedir(), '.local', 'bin', 'claude');
export const sleep = (n) => new Promise((r) => setTimeout(r, n));
const t0 = Date.now();
export function logger(file) {
  const p = join(OUT, file); writeFileSync(p, '');
  return (o) => { const r = { t_ms: Date.now() - t0, ...o }; appendFileSync(p, `${JSON.stringify(r)}\n`); console.log(JSON.stringify(r).slice(0, 600)); };
}
class Inbox {
  q = []; waiter = null; closed = false;
  push(content) { this.q.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }); this.waiter?.(); }
  close() { this.closed = true; this.waiter?.(); }
  async *[Symbol.asyncIterator]() { for (;;) { if (this.q.length) { yield this.q.shift(); continue; } if (this.closed) return; await new Promise((r) => (this.waiter = r)); this.waiter = null; } }
}
export const applied = async (q) => { const s = await q.getSettings(); return { model: s.applied?.model, effort: s.applied?.effort, effEffort: s.effective?.effortLevel, effModel: s.effective?.model }; };
/** Starts a session on a streaming query. Every assistant message's model and every init/result is logged. */
export function start({ log, options = {} }) {
  const inbox = new Inbox(); const results = []; let waiter = null; const models = []; let sessionId = null;
  const q = query({ prompt: inbox, options: { cwd: PROJ, settingSources: [], pathToClaudeCodeExecutable: CLAUDE, permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true,
    env: { ...process.env, CLAUDECODE: undefined, CLAUDE_CODE_ENTRYPOINT: undefined }, ...options } });
  (async () => {
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') { sessionId = m.session_id; log({ ev: 'init', model: m.model, session_id: m.session_id }); }
      else if (m.type === 'system') log({ ev: 'system', subtype: m.subtype, keys: Object.keys(m).join(',').slice(0, 200) });
      else if (m.type === 'assistant') { models.push(m.message.model); log({ ev: 'assistant', model: m.message.model, blocks: m.message.content.map((b) => b.type).join(',') }); }
      else if (m.type === 'result') { results.push(m); log({ ev: 'result', subtype: m.subtype, is_error: m.is_error, result: String(m.result ?? '').slice(0, 200), cost: m.total_cost_usd, modelUsage: Object.keys(m.modelUsage ?? {}).join(',') }); waiter?.(); }
      else if (m.type === 'user' && typeof m.message?.content === 'string') log({ ev: 'user_text', text: m.message.content.slice(0, 200) });
    }
  })().catch((e) => log({ ev: 'loop_error', e: String(e).slice(0, 300) }));
  const turn = async (content) => { const n = results.length; inbox.push(content); while (results.length === n) await new Promise((r) => { waiter = r; setTimeout(r, 500); }); return results.at(-1); };
  return { q, inbox, models, results, turn, sid: () => sessionId, end: () => { inbox.close(); q.close(); } };
}
