// FB-49 P11.0 probe: getContextUsage() cost, latency and shape, idle and mid-turn.
// Run from this dir: ../e02-probe/clean-env.sh node context.mjs
// Two haiku turns at most. Prints counts, row ids and timings only: no paths, tool or file names.
import { mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';

const cwd = mkdtempSync(join(tmpdir(), 'p11-context-'));
const t0 = Date.now();
const log = (...a) => console.log(`[${String(Date.now() - t0).padStart(6)}]`, ...a);
const queue = [];
let wake = null;
let closed = false;
async function* input() {
  while (!closed) {
    while (queue.length) yield queue.shift();
    await new Promise((r) => (wake = r));
  }
}
const say = (content) => {
  queue.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' });
  wake?.();
};
const q = query({
  prompt: input(),
  options: {
    cwd, model: 'haiku', persistSession: false, settingSources: [], allowedTools: ['Bash'],
    pathToClaudeCodeExecutable: join(homedir(), '.local', 'bin', 'claude'), stderr: () => {},
  },
});
const seen = [];
const results = [];
let lastUsage = null;
const waiters = [];
const until = (test) => new Promise((resolve) => waiters.push({ test, resolve }));
const drain = (async () => {
  for await (const m of q) {
    const kind = m.type === 'system' ? `system/${m.subtype}` : m.type;
    seen.push(kind);
    if (m.type === 'assistant') lastUsage = m.message.usage;
    if (m.type === 'result') {
      results.push(m);
      log('result', m.subtype, 'turns', m.num_turns, 'cost', m.total_cost_usd, 'modelUsage', JSON.stringify(m.modelUsage));
    }
    for (const w of [...waiters]) if (w.test(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  }
})().catch((e) => log('stream error', e.message));

async function ask(label, opts) {
  const before = seen.length;
  const t = Date.now();
  try {
    const a = await q.getContextUsage(opts);
    log(label, JSON.stringify(opts ?? {}), `${Date.now() - t} ms`, 'stream messages during the call', seen.length - before,
      JSON.stringify({ totalTokens: a.totalTokens, maxTokens: a.maxTokens, rawMaxTokens: a.rawMaxTokens, percentage: a.percentage, model: a.model, autoCompactThreshold: a.autoCompactThreshold, apiUsage: a.apiUsage }));
    return a;
  } catch (e) {
    log(label, 'failed', `${Date.now() - t} ms`, e.message);
    return null;
  }
}
const rows = (a) => a && log('  rows', JSON.stringify(a.categories.map(({ id, name, tokens, kind }) => ({ id, name, tokens, kind }))), 'keys', Object.keys(a).join(','), 'bytes', JSON.stringify(a).length);
const usageSum = (u) => u && u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + u.output_tokens;

await q.initializationResult();
log('initialized');
rows(await ask('idle, no turn yet', { detail: 'summary' }));
await ask('idle, no turn yet', { detail: 'summary' });
rows(await ask('idle, no turn yet', { detail: 'full' }));
log('stream so far', JSON.stringify(seen));

const toolUse = until((m) => m.type === 'assistant' && m.message.content.some((c) => c.type === 'tool_use'));
const done1 = until((m) => m.type === 'result');
say('Run the shell command `sleep 8` with the Bash tool in the foreground, then reply with the single word ok.');
await Promise.race([toolUse, done1]);
await ask('working (tool running)', { detail: 'summary' });
await ask('working (tool running)', { detail: 'summary' });
await ask('working (tool running)', { detail: 'full' });
await done1;
rows(await ask('idle after the turn', { detail: 'summary' }));
await ask('idle after the turn', { detail: 'summary' });
rows(await ask('idle after the turn', { detail: 'full' }));
log('last assistant usage sum', usageSum(lastUsage), JSON.stringify(lastUsage && { i: lastUsage.input_tokens, cc: lastUsage.cache_creation_input_tokens, cr: lastUsage.cache_read_input_tokens, o: lastUsage.output_tokens }));

await q.setModel('sonnet');
await ask('after setModel(sonnet)', { detail: 'summary' });
await q.setModel('haiku');
await ask('after setModel(haiku)', { detail: 'summary' });

// The second turn's cumulative cost shows whether the calls above were billed.
const done2 = until((m) => m.type === 'result');
say('Reply with the single word ok.');
await done2;
await ask('idle after turn 2', { detail: 'summary' });
log('last assistant usage sum', usageSum(lastUsage), 'results', results.length, 'stream types', JSON.stringify([...new Set(seen)]));
closed = true; wake?.();
q.close();
await drain;
process.exit(0);
