// Spike b: read a sandbox session with the SDK's session-reading functions.
// Usage: node read.mjs <label> [sessionId]   (sessionId defaults to out/state.json)
// Records latency, child-process spawns (child_process is wrapped before the SDK loads)
// and a redacted shape summary (keys and types only).
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const spawns = [];
for (const fn of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const orig = cp[fn];
  cp[fn] = function (...args) {
    spawns.push({ fn, cmd: String(args[0]).slice(0, 120) });
    return orig.apply(this, args);
  };
  if (orig[promisify.custom]) {
    cp[fn][promisify.custom] = (...args) => {
      spawns.push({ fn: `${fn}(promisified)`, cmd: String(args[0]).slice(0, 120) });
      return orig[promisify.custom](...args);
    };
  }
}
syncBuiltinESMExports();

const { getSessionMessages, listSubagents, getSubagentMessages } = await import('@anthropic-ai/claude-agent-sdk');
const { OUT, SANDBOX, write, childrenOf, trunc } = await import('./lib.mjs');

const label = process.argv[2] ?? 'live';
const sessionId = process.argv[3] ?? JSON.parse(readFileSync(join(OUT, 'state.json'), 'utf8')).sessionId;

async function timed(name, fn, n = 1) {
  const times = [];
  let r;
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    r = await fn();
    times.push(Math.round((performance.now() - t) * 10) / 10);
  }
  return { name, n, ms_first: times[0], ms_median: times.toSorted((a, b) => a - b)[Math.floor(n / 2)], ms_max: Math.max(...times), r };
}

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
function shapeOf(msgs) {
  const s = { count: msgs.length, top_keys: {}, types: {}, message_keys: {}, block_types: {}, block_keys: {}, parent_tool_use_id_non_null: 0, parent_agent_id_non_null: 0, content_string: 0 };
  for (const m of msgs) {
    for (const [k, v] of Object.entries(m)) s.top_keys[k] = typeOf(v);
    s.types[m.type] = (s.types[m.type] ?? 0) + 1;
    if (m.parent_tool_use_id) s.parent_tool_use_id_non_null++;
    if (m.parent_agent_id) s.parent_agent_id_non_null++;
    if (m.message && typeof m.message === 'object') {
      for (const k of Object.keys(m.message)) (s.message_keys[m.type] ??= {})[k] = typeOf(m.message[k]);
      const c = m.message.content;
      if (typeof c === 'string') s.content_string++;
      if (Array.isArray(c)) for (const b of c) {
        const key = `${m.type}/${b.type}`;
        s.block_types[key] = (s.block_types[key] ?? 0) + 1;
        s.block_keys[key] = Object.keys(b);
      }
    }
  }
  return s;
}

const report = { label, sessionId, node_pid: process.pid };
const calls = [];
const full = await timed('getSessionMessages(dir)', () => getSessionMessages(sessionId, { dir: SANDBOX }), 10);
calls.push(full);
calls.push(await timed('getSessionMessages(no dir)', () => getSessionMessages(sessionId), 3));
calls.push(await timed('getSessionMessages(limit 3, offset 2)', () => getSessionMessages(sessionId, { dir: SANDBOX, limit: 3, offset: 2 }), 3));
const withSys = await timed('getSessionMessages(includeSystemMessages)', () => getSessionMessages(sessionId, { dir: SANDBOX, includeSystemMessages: true }), 3);
calls.push(withSys);
const subs = await timed('listSubagents(dir)', () => listSubagents(sessionId, { dir: SANDBOX }), 5);
calls.push(subs);
const subMsgs = {};
for (const id of subs.r) {
  const c = await timed(`getSubagentMessages(${id})`, () => getSubagentMessages(sessionId, id, { dir: SANDBOX }), 3);
  calls.push(c);
  subMsgs[id] = c.r;
}

const msgs = full.r;
report.calls = calls.map(({ r, ...c }) => ({ ...c, returned: Array.isArray(r) ? r.length : typeOf(r) }));
report.limit_offset_types = calls[2].r.map((m) => m.type);
report.shape = shapeOf(msgs);
report.shape_with_system = { count: withSys.r.length, types: shapeOf(withSys.r).types, system_message_keys: shapeOf(withSys.r.filter((m) => m.type === 'system')).message_keys };
report.listSubagents_return = { type: typeOf(subs.r), sample: subs.r.slice(0, 3) };

// Subagent link in the parent transcript.
const agentUses = [];
for (const m of msgs) {
  if (m.type !== 'assistant' || !Array.isArray(m.message?.content)) continue;
  for (const b of m.message.content) if (b.type === 'tool_use' && ['Agent', 'Task'].includes(b.name)) agentUses.push({ name: b.name, id: b.id, input_keys: Object.keys(b.input ?? {}), subagent_type: b.input?.subagent_type });
}
for (const u of agentUses) {
  const res = msgs.find((m) => m.type === 'user' && Array.isArray(m.message?.content) && m.message.content.some((b) => b.type === 'tool_result' && b.tool_use_id === u.id));
  const block = res?.message.content.find((b) => b.tool_use_id === u.id);
  const text = typeof block?.content === 'string' ? block.content : (block?.content ?? []).map((c) => c.text ?? '').join(' ');
  u.tool_result_found = !!res;
  u.tool_result_text = trunc(text, 160);
  u.agentId_in_result_text = /agentId[:\s]+([a-z0-9]+)/i.exec(text)?.[1] ?? null;
}
report.subagent_links = agentUses;
report.subagents = Object.fromEntries(Object.entries(subMsgs).map(([id, ms]) => [id, { shape: shapeOf(ms), first: ms[0] && { type: ms[0].type, parent_tool_use_id: ms[0].parent_tool_use_id, parent_agent_id: ms[0].parent_agent_id, session_id_matches_parent: ms[0].session_id === sessionId }, last_text: trunc(ms.filter((m) => m.type === 'assistant').flatMap((m) => (Array.isArray(m.message?.content) ? m.message.content : [])).filter((b) => b.type === 'text').map((b) => b.text).at(-1) ?? null) }]));
report.last_message = msgs.at(-1) && { type: msgs.at(-1).type, uuid_present: !!msgs.at(-1).uuid };
report.spawns_recorded = spawns; // `ps` entries are this script's own process checks (lib.mjs)
report.spawns_other_than_own_ps = spawns.filter((x) => x.cmd !== 'ps');
report.children_after = (await childrenOf(process.pid)).filter((c) => !c.command.startsWith('ps '));
write(`read-${label}.json`, report);
console.log(JSON.stringify({ label, count: msgs.length, subagents: subs.r.length, spawns: spawns.length, calls: report.calls.map((c) => `${c.name}:${c.ms_median}ms`) }));
