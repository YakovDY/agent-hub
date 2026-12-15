// (1)(2)(3 part) setModel / effort on a running SDK query. node spikes/fb72-probe/a-sdk-switch.mjs  (from repo root)
import { logger, start, applied, sleep } from './lib.mjs';
const L = logger('a-sdk-switch.jsonl');
const h = start({ log: L, options: { model: 'haiku', effort: 'low' } });
const { q } = h;
await q.initializationResult();
L({ step: 'spawn haiku/low', applied: await applied(q) });
// before first turn
await q.setModel('sonnet'); L({ step: 'setModel sonnet (pre-turn)', applied: await applied(q) });
await h.turn('Reply with the single word OK.'); L({ step: 'turn1 done', models: h.models.slice() });
// after a turn
await q.setModel('haiku'); L({ step: 'setModel haiku (post-turn)', applied: await applied(q) });
await h.turn('Reply with the single word OK.'); L({ step: 'turn2 done', models: h.models.slice() });
// effort
for (const lvl of ['high', 'xhigh', 'max', 'low']) {
  try { await q.applyFlagSettings({ effortLevel: lvl }); L({ step: `applyFlagSettings effortLevel ${lvl}`, applied: await applied(q) }); } catch (e) { L({ step: `applyFlagSettings ${lvl} rejected`, e: String(e).slice(0, 200) }); }
}
try { await q.applyFlagSettings({ effortLevel: null }); L({ step: 'effortLevel null', applied: await applied(q) }); } catch (e) { L({ step: 'null rejected', e: String(e) }); }
try { await q.applyFlagSettings({ model: 'sonnet' }); L({ step: 'applyFlagSettings model sonnet', applied: await applied(q) }); } catch (e) { L({ step: 'flag model rejected', e: String(e).slice(0, 200) }); }
await h.turn('Reply with the single word OK.'); L({ step: 'turn3 done (flag model sonnet)', models: h.models.slice() });
try { await q.setModel(undefined); L({ step: 'setModel(undefined)', applied: await applied(q) }); } catch (e) { L({ step: 'setModel undefined rejected', e: String(e).slice(0, 200) }); }
try { await q.setMaxThinkingTokens(2000); L({ step: 'setMaxThinkingTokens 2000', applied: await applied(q) }); } catch (e) { L({ step: 'smtt rejected', e: String(e).slice(0, 200) }); }
// invalid model
try { await q.setModel('no-such-model'); L({ step: 'setModel bogus accepted', applied: await applied(q) }); } catch (e) { L({ step: 'setModel bogus rejected', e: String(e).slice(0, 200) }); }
await q.setModel('haiku');
// effort unsupported by haiku? set effort high on haiku-4-5 row isn't in list; check applied
L({ step: 'final', sessionId: h.sid(), models: h.models });
h.end(); process.exit(0);
