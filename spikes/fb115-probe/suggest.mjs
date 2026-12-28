// FB-115 probe: the SDK's promptSuggestions option: when a suggestion comes, how late, what it
// costs, what a new message or a live setting does to it.
// Run from this dir: ../e02-probe/clean-env.sh node suggest.mjs
// About eight short haiku turns in an empty temp folder.
import { mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';

const t0 = Date.now();
const log = (...a) => console.log(`[${String(Date.now() - t0).padStart(6)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function open(label, extra = {}) {
  const queue = [];
  let wake = null;
  let closed = false;
  async function* input() {
    while (!closed) {
      while (queue.length) yield queue.shift();
      await new Promise((r) => (wake = r));
    }
  }
  const q = query({
    prompt: input(),
    options: {
      cwd: mkdtempSync(join(tmpdir(), 'fb115-')), model: 'haiku', persistSession: false,
      settingSources: [], allowedTools: [],
      pathToClaudeCodeExecutable: join(homedir(), '.local', 'bin', 'claude'), stderr: () => {},
      ...extra,
    },
  });
  const suggestions = [];
  let results = 0;
  let resultAt = 0;
  let cost = 0;
  const after = [];
  const drain = (async () => {
    for await (const m of q) {
      if (results > 0) after.push(m.type === 'system' ? `system/${m.subtype}` : m.type);
      if (m.type === 'result') {
        results += 1; resultAt = Date.now();
        log(label, 'result', results, m.subtype, 'total cost', m.total_cost_usd, 'added', (m.total_cost_usd - cost).toFixed(5));
        cost = m.total_cost_usd;
      }
      if (m.type === 'prompt_suggestion') {
        suggestions.push(m);
        log(label, 'SUGGESTION', JSON.stringify(m.suggestion), `${Date.now() - resultAt} ms after the result`, 'keys', Object.keys(m).join(','));
      }
    }
  })().catch((e) => log(label, 'stream error', e.message));
  return {
    q, suggestions, after,
    async say(text, waitMs = 15000) {
      const n = results; const s = suggestions.length;
      queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' });
      wake?.();
      while (results === n) await sleep(20);
      const until = Date.now() + waitMs;
      while (suggestions.length === s && Date.now() < until) await sleep(20);
      if (suggestions.length === s) log(label, `no suggestion within ${waitMs} ms`);
    },
    async close() { closed = true; wake?.(); q.close(); await drain; },
  };
}
const T1 = 'Propose a three-step plan (short lines) for a hello-world CLI in Node. Do not use tools. End by asking whether to write the code.';
const T2 = 'Show the code in chat in at most 8 lines. Then offer to add a unit test.';

const a = open('on', { promptSuggestions: true });
await a.say(T1);
await a.say(T2);
log('on', 'a new message right after the result (no wait)');
await a.say('Show the unit test in at most 8 lines, then offer to run it.', 0);
await a.say('Reply with one line: what is left to do?');
await a.q.applyFlagSettings({ promptSuggestionEnabled: false }).then(() => log('on', 'flag setting off: accepted'), (e) => log('on', 'flag setting off:', e.message));
await a.say('Offer one improvement in one line.', 10000);
await a.q.applyFlagSettings({ promptSuggestionEnabled: true }).then(() => log('on', 'flag setting on: accepted'), (e) => log('on', 'flag setting on:', e.message));
await a.say('Offer another improvement in one line and ask if I want it.', 10000);
log('on', 'types after the first result', JSON.stringify([...new Set(a.after)]));
await a.close();

const b = open('absent');
await b.say(T1, 6000);
await b.say(T2, 6000);
await b.close();
process.exit(0);
