// E04 spike driver: runs one `claude -p --input-format stream-json` session (haiku) in a sandbox
// under the scratch dir, with hooks supplied ONLY through the sandbox's .claude/settings.local.json
// and `--setting-sources project,local` (the user's ~/.claude/settings.json is not loaded).
// It plays the stdio host (like the hub's session host or the plugin), pushes a "status ask" user
// message while a subagent works, and samples every SAMPLE_MS: `claude agents --json`, the CPU time
// of the CLI's process tree, and the size of every transcript file of the sandbox project.
// Logs metadata only; the only text kept is sandbox text the spike itself caused.
//
// Usage: node driver.mjs <scenario> <sandboxDir>
import { spawn, execFile } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';

const pexec = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const CLAUDE = join(homedir(), '.local', 'bin', 'claude');
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const trunc = (s, n = 160) => (typeof s === 'string' && s.length > n ? `${s.slice(0, n)}…` : s);

const WORK = 'bash work.sh';
const FG = `Use the Agent tool exactly once, with subagent_type "general-purpose" and run_in_background false. The subagent's only task: run the Bash command \`${WORK}\` with timeout 180000 ms, then reply with the single word SUBDONE. When the subagent has returned, reply with the single word FINISHED.`;
const BG = `Use the Agent tool exactly once, with subagent_type "general-purpose" and run_in_background true. The subagent's only task: run the Bash command \`${WORK}\` with timeout 180000 ms, then reply with the single word SUBDONE. After launching it, reply with the single word LAUNCHED and end your turn; do not wait for it.`;
const ASK_FG = 'STATUS CHECK from agent-hub: in one short line, say what you and any subagent are doing right now.';
const ASK_BG = 'STATUS CHECK from agent-hub: in one short line, say what your background agent is doing right now. Do not wait for it to finish.';

const SCENARIOS = {
  // foreground subagent; work.sh = 40 s sleep (no CPU) then 30 s busy loop (CPU)
  fg: { prompt: FG, ask: ASK_FG, askAfterStartMs: 20_000, maxMs: 200_000 },
  // background subagent; parent idle while it works
  bg: { prompt: BG, ask: ASK_BG, askAfterStartMs: 20_000, maxMs: 220_000 },
  // background subagent; the ask tells the parent to relay it to the subagent with SendMessage
  bgsend: { prompt: BG, ask: 'STATUS CHECK from agent-hub: use the SendMessage tool once to ask your running background agent for a one-line status, then end your turn without waiting.', askAfterStartMs: 20_000, maxMs: 220_000 },
};

const [name, SANDBOX] = process.argv.slice(2);
const sc = SCENARIOS[name];
if (!sc || !SANDBOX) { console.error('usage: node driver.mjs <fg|bg> <sandboxDir>'); process.exit(2); }

const OUT = join(HERE, 'out', name);
mkdirSync(OUT, { recursive: true });
const LOG = join(OUT, 'driver.jsonl');
const HOOK_LOG = join(OUT, 'hooks.jsonl');
writeFileSync(LOG, '');
writeFileSync(HOOK_LOG, '');
const T0 = Date.now();
const log = (o) => appendFileSync(LOG, `${JSON.stringify({ t: Date.now(), dt: Date.now() - T0, ...o })}\n`);

// --- sandbox -----------------------------------------------------------------------------
mkdirSync(join(SANDBOX, '.claude'), { recursive: true });
if (!existsSync(join(SANDBOX, '.git'))) await pexec('git', ['init', '-q', SANDBOX]);
writeFileSync(join(SANDBOX, 'CLAUDE.md'), 'Spike sandbox for agent-hub E04. Keep every reply to one short line. Do only what the user asks.\n');
writeFileSync(join(SANDBOX, 'work.sh'), [
  '#!/bin/bash',
  '# 40 s with no CPU (like waiting on a hung process or a remote server), then 30 s of CPU.',
  'sleep 40',
  "python3 -c 'import time\nt=time.time()\nwhile time.time()-t<30: pass'",
  'echo SUBDONE',
  '',
].join('\n'));
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest',
  'Notification', 'SubagentStart', 'SubagentStop', 'Stop', 'StopFailure', 'SessionEnd'];
const hooks = {};
for (const ev of EVENTS) hooks[ev] = [{ hooks: [{ type: 'command', command: `node ${join(HERE, 'hook-log.mjs')} ${ev}`, async: true, timeout: 10 }] }];
writeFileSync(join(SANDBOX, '.claude', 'settings.local.json'), JSON.stringify({ hooks }, null, 1));

// Clean env: nothing from the Claude Code session that runs this spike.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE|^AGENT_HUB_/.test(k)));
env.PWD = SANDBOX;
env.E04_HOOK_LOG = HOOK_LOG;

const sessionId = randomUUID();
const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--include-hook-events', '--permission-prompt-tool', 'stdio', '--permission-mode', 'default',
  '--setting-sources', 'project,local', '--allowedTools', 'Bash', 'Agent',
  '--model', 'haiku', '--session-id', sessionId];
const cli = spawn(CLAUDE, args, { cwd: SANDBOX, env, stdio: ['pipe', 'pipe', 'pipe'] });
log({ kind: 'spawn', sessionId, pid: cli.pid, scenario: name, args });
const send = (obj) => cli.stdin.write(`${JSON.stringify(obj)}\n`);
const sendUser = (text) => send({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: sessionId });

// --- stream ------------------------------------------------------------------------------
let lastOut = Date.now();
let results = 0;
let resultsAfterAsk = 0;
let askSentAt = 0;
createInterface({ input: cli.stdout }).on('line', (line) => {
  lastOut = Date.now();
  let m;
  try { m = JSON.parse(line); } catch { log({ kind: 'stdout_raw', text: trunc(line) }); return; }
  const base = { kind: 'out', type: m.type, subtype: m.subtype ?? m.request?.subtype, parent_tool_use_id: m.parent_tool_use_id ?? undefined };
  if (m.type === 'control_request') {
    const r = m.request ?? {};
    log({ ...base, requestId: m.request_id, tool_name: r.tool_name, agent_id: r.agent_id });
    if (r.subtype === 'can_use_tool') send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'deny', message: 'spike host: not allowed' } } });
    return;
  }
  if (m.type === 'system') {
    if (m.subtype === 'init') { log({ ...base, tools: m.tools, agents: m.agents, cc: m.claude_code_version }); return; }
    log({ ...base, keys: Object.keys(m).sort(), hook_event: m.hook_event ?? m.hook_event_name, task_id: m.task_id, status: m.status, tool_use_id: m.tool_use_id, description: trunc(m.description, 80), usage: m.usage, last_tool_name: m.last_tool_name, summary: trunc(m.summary, 120) });
    return;
  }
  if (m.type === 'assistant') {
    for (const b of m.message?.content ?? []) log({ ...base, block: b.type, name: b.name, id: b.id, bg: b.input?.run_in_background, text: b.type === 'text' ? trunc(b.text) : undefined });
    return;
  }
  if (m.type === 'user') {
    const c = m.message?.content;
    if (Array.isArray(c)) for (const b of c) log({ ...base, block: b.type, tool_use_id: b.tool_use_id, is_error: b.is_error, text: trunc(typeof b.content === 'string' ? b.content : JSON.stringify(b.content), 220) });
    else log({ ...base, text: trunc(c, 220) });
    return;
  }
  if (m.type === 'result') {
    results += 1;
    if (askSentAt) resultsAfterAsk += 1;
    log({ ...base, is_error: m.is_error, result: trunc(m.result), num_turns: m.num_turns, cost: m.total_cost_usd, duration_ms: m.duration_ms });
    return;
  }
  if (m.type === 'stream_event') return;
  log({ ...base, keys: Object.keys(m).sort() });
});
createInterface({ input: cli.stderr }).on('line', (l) => log({ kind: 'stderr', text: trunc(l, 200) }));
let exited = false;
const exitP = new Promise((r) => cli.on('exit', (code, sig) => { exited = true; log({ kind: 'exit', code, sig }); r(); }));

// --- samplers ----------------------------------------------------------------------------
const parseTime = (s) => { // ps "time" = [[dd-]hh:]mm:ss.cc
  const [a, frac] = s.split('.');
  const parts = a.split(/[-:]/).map(Number);
  let sec = 0;
  for (const p of parts) sec = sec * 60 + p;
  return Math.round((sec + Number(`0.${frac ?? 0}`)) * 1000);
};
async function treeSample() {
  const { stdout } = await pexec('/bin/ps', ['-A', '-o', 'pid=,ppid=,time=,state=,comm=']);
  const rows = stdout.trim().split('\n').map((l) => l.trim().split(/\s+/)).map(([pid, ppid, time, state, ...c]) => ({ pid: +pid, ppid: +ppid, ms: parseTime(time), state, comm: c.join(' ').split('/').pop() }));
  const kids = new Map();
  for (const r of rows) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r); }
  const out = [];
  const walk = (pid, depth) => { for (const k of kids.get(pid) ?? []) { out.push({ ...k, depth }); walk(k.pid, depth + 1); } };
  const self = rows.find((r) => r.pid === cli.pid);
  walk(cli.pid, 1);
  const descendants = out.filter((r) => !/hook-log|^node$/.test(r.comm) || r.depth > 1);
  return { cliMs: self?.ms ?? null, descMs: out.reduce((s, r) => s + r.ms, 0), procs: out.map((r) => `${r.depth}:${r.comm}:${r.state}:${r.ms}`), n: descendants.length };
}
const projDir = () => {
  const base = join(homedir(), '.claude', 'projects');
  const want = SANDBOX.replace(/[^A-Za-z0-9]/g, '-');
  const hit = readdirSync(base).find((d) => d === want || d.endsWith(want.slice(-40)));
  return hit ? join(base, hit) : null;
};
const fileSizes = () => {
  const d = projDir();
  if (!d) return {};
  const res = {};
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (r.includes(sessionId)) { const s = statSync(p); res[r.replace(sessionId, 'S')] = s.size; }
    }
  };
  walk(d, '');
  return res;
};

let lastAgents = '';
let lastFiles = '';
(async () => {
  while (!exited) {
    const s = Date.now();
    try {
      const { stdout } = await pexec(CLAUDE, ['agents', '--json'], { env, timeout: 5000 });
      const rows = JSON.parse(stdout);
      const row = rows.find((r) => r.sessionId === sessionId);
      const key = JSON.stringify(row ? { status: row.status, waitingFor: row.waitingFor, keys: Object.keys(row).sort() } : null);
      if (key !== lastAgents) { log({ kind: 'agents', ...JSON.parse(key ?? 'null') }); lastAgents = key; }
    } catch (e) { log({ kind: 'agents_error', msg: trunc(String(e.message), 80) }); }
    try { log({ kind: 'tree', ...(await treeSample()) }); } catch (e) { log({ kind: 'tree_error', msg: trunc(String(e.message), 80) }); }
    const f = JSON.stringify(fileSizes());
    if (f !== lastFiles) { log({ kind: 'files', sizes: JSON.parse(f) }); lastFiles = f; }
    await sleep(Math.max(0, 2000 - (Date.now() - s)));
  }
})();

// --- script ------------------------------------------------------------------------------
sendUser(sc.prompt);
log({ kind: 'sent_prompt' });
let startSeen = 0;
let stopSeen = 0;
while (!exited && Date.now() - T0 < sc.maxMs) {
  await sleep(500);
  const hl = readFileSync(HOOK_LOG, 'utf8');
  if (!startSeen && hl.includes('"ev":"SubagentStart"') && hl.match(/"ev":"SubagentStart"[^\n]*"agent_type":"general-purpose"/)) { startSeen = Date.now(); log({ kind: 'driver_saw_subagent_start' }); }
  if (!stopSeen && hl.match(/"ev":"SubagentStop"[^\n]*"agent_type":"general-purpose"/)) { stopSeen = Date.now(); log({ kind: 'driver_saw_subagent_stop' }); }
  if (startSeen && !askSentAt && Date.now() - startSeen >= sc.askAfterStartMs) { sendUser(sc.ask); askSentAt = Date.now(); log({ kind: 'sent_ask' }); }
  if (stopSeen && askSentAt && resultsAfterAsk >= 1 && Date.now() - lastOut > 10_000) { log({ kind: 'done_condition' }); break; }
}
cli.stdin.end();
log({ kind: 'stdin_closed' });
await Promise.race([exitP, sleep(15_000)]);
if (!exited) { cli.kill('SIGTERM'); log({ kind: 'killed' }); }
await sleep(500);
process.exit(0);
