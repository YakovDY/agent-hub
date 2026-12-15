// (1 mid-turn) + (3 resume) + (4 /model as a message). node spikes/fb72-probe/b-mid-turn.mjs
import { logger, start, applied, sleep } from './lib.mjs';
const L = logger('b-mid-turn.jsonl');
const h = start({ log: L, options: { model: 'haiku', effort: 'low' } });
const { q } = h;
await q.initializationResult();
const p = h.turn('Run the Bash command `sleep 7`, then reply with the single word DONE.');
await sleep(3500);
L({ step: 'before mid-turn setModel', applied: await applied(q) });
await q.setModel('sonnet'); L({ step: 'mid-turn setModel sonnet returned', applied: await applied(q) });
await q.applyFlagSettings({ effortLevel: 'high' }); L({ step: 'mid-turn effort high', applied: await applied(q) });
await p; L({ step: 'turn1 done', models: h.models.slice() });
await h.turn('Reply with the single word OK.'); L({ step: 'turn2 done', models: h.models.slice(), applied: await applied(q) });
const sid = h.sid();
h.end();
await sleep(500);
// (3) resume: new process, no model/effort option. Does the sonnet/high switch persist?
const r = start({ log: L, options: { resume: sid } });
await r.q.initializationResult();
L({ step: 'RESUME no model option', applied: await applied(r.q) });
await r.turn('Reply with the single word OK.'); L({ step: 'resume turn done', models: r.models.slice(), applied: await applied(r.q) });
// (4) /model as a message through the input stream
const t = await r.turn('/model haiku');
L({ step: '/model haiku as message', resultCost: t.total_cost_usd, num_turns: t.num_turns, applied: await applied(r.q) });
const t2 = await r.turn('/effort low');
L({ step: '/effort low as message', resultCost: t2.total_cost_usd, num_turns: t2.num_turns, applied: await applied(r.q) });
await r.turn('Reply with the single word OK.'); L({ step: 'after slash turn', models: r.models.slice() });
L({ step: 'final', sessionId: sid, resumedSid: r.sid() });
r.end(); process.exit(0);
