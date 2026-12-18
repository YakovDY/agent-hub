// FB-49 P8.0 probe: the SDK's experimental usage request in a no-turn run.
// Questions: does it start a model turn (tokens)? how long does it take? what shape comes back?
// Also: accountInfo() keys in the same run, and (mode "turn") the rate_limit_event of one tiny turn.
// Run from this dir: ../e02-probe/clean-env.sh node usage.mjs [no-turn|turn]
// Prints redacted output only: no e-mail, organisation or token source values.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';

const mode = process.argv[2] ?? 'no-turn';
const cwd = mkdtempSync(join(tmpdir(), 'p8-usage-'));
const bin = join(homedir(), '.local', 'bin', 'claude');
const seen = [];
let release;
const gate = new Promise((r) => (release = r));
async function* noTurn() { await gate; }
async function* oneTurn() {
  yield { type: 'user', message: { role: 'user', content: 'Reply with the single word ok.' }, parent_tool_use_id: null, session_id: '' };
  await gate;
}
const t0 = Date.now();
const q = query({
  prompt: mode === 'turn' ? oneTurn() : noTurn(),
  options: { cwd, model: 'haiku', persistSession: false, settingSources: [], pathToClaudeCodeExecutable: bin, stderr: () => {} },
});
// Drain the stream: every message type is recorded (a no-turn run must show no assistant/result).
const drain = (async () => {
  for await (const m of q) {
    seen.push(m.type === 'system' ? `system/${m.subtype}` : m.type);
    if (m.type === 'rate_limit_event') console.log('rate_limit_event', JSON.stringify(m.rate_limit_info));
    if (m.type === 'result') console.log('result usage', JSON.stringify(m.usage), 'cost', m.total_cost_usd);
  }
})().catch((e) => console.log('stream error', e.message));

const shape = (v) => v === null ? null : Array.isArray(v) ? v.map(shape) : typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : typeof v;
await q.initializationResult();
const tInit = Date.now() - t0;
const account = await q.accountInfo();
console.log('accountInfo keys', Object.keys(account), 'subscriptionType', account.subscriptionType, 'apiProvider', account.apiProvider);
const times = [];
let last;
for (const skip of [true, true, false]) {
  const t = Date.now();
  last = await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: skip });
  times.push({ skipBehaviors: skip, ms: Date.now() - t, behaviors: last.behaviors === null ? 'null' : 'present' });
}
console.log('init ms', tInit, 'usage calls', JSON.stringify(times));
console.log('subscription_type', last.subscription_type, 'rate_limits_available', last.rate_limits_available);
console.log('rate_limits', JSON.stringify(last.rate_limits));
console.log('session', JSON.stringify(last.session));
console.log('top-level shape', JSON.stringify(shape({ ...last, behaviors: last.behaviors ? '<object>' : null })));
if (mode === 'turn') await new Promise((r) => setTimeout(r, 15000));
release(); q.close();
await drain;
console.log('stream types', JSON.stringify([...new Set(seen)]), 'total ms', Date.now() - t0);
process.exit(0);
