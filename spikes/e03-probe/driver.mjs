// E03 spike driver: plays the PhpStorm plugin's role as the stdio "host" of a
// `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`
// session in sandbox/e03, with hub-style command hooks supplied ONLY through --settings
// (never ~/.claude/settings.json). A separate receiver process (receiver.mjs) stands in for
// the hook ingress on a spike port. Logs metadata only; content shown is sandbox text we wrote.
//
// Usage: node driver.mjs <scenario>   (see SCENARIOS)
import { spawn, execFile } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';

const pexec = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const SANDBOX = join(ROOT, 'sandbox', 'e03');
const OUT = join(HERE, 'out');
const CLAUDE = join(homedir(), '.local', 'bin', 'claude');
const sleep = (n) => new Promise((r) => setTimeout(r, n));

const TOUCH = (f) => `Run exactly this one Bash command and nothing else: touch ${f}  Then reply with the word DONE.`;
const ASK = 'Use the AskUserQuestion tool exactly once to ask me: "Which colour should the spike use?" with the two options "Red" and "Blue". Then reply with only the colour I picked.';

// host: when/how the driver (as stdio host) answers can_use_tool.
// policy: receiver behaviour for PermissionRequest.
const SCENARIOS = {
  'a1-long-hold': { port: 47911, permTimeout: 86400, shimMax: 86400, prompt: TOUCH('e03-a1.txt'),
    policy: { holdMs: 15 * 60_000, decision: { behavior: 'allow' } }, host: { mode: 'never' }, pollMs: 3000 },
  'a2-expiry': { port: 47912, permTimeout: 30, shimMax: 3600, prompt: TOUCH('e03-a2.txt'),
    policy: { holdMs: -1 }, host: { mode: 'allow', afterMs: 45_000 }, pollMs: 1000 },
  'b1-host-first': { port: 47912, permTimeout: 600, shimMax: 600, prompt: TOUCH('e03-b1.txt'),
    policy: { holdMs: -1 }, host: { mode: 'allow', afterMs: 5000 }, lateHook: { afterHostMs: 10_000, decision: { behavior: 'deny', message: 'late deny from spike hook' } }, pollMs: 300 },
  'b1b-late-hook': { port: 47912, permTimeout: 600, shimMax: 600, prompt: TOUCH('e03-b1b.txt'),
    policy: { holdMs: -1 }, host: { mode: 'allow', afterMs: 5000 }, lateHook: { afterHostMs: 4000, decision: { behavior: 'deny', message: 'late deny from spike hook' } }, tailMs: 15_000, pollMs: 300 },
  'b2-hook-first': { port: 47912, permTimeout: 600, shimMax: 600, prompt: TOUCH('e03-b2.txt'),
    policy: { holdMs: 5000, decision: { behavior: 'allow' } }, host: { mode: 'never' }, pollMs: 300 },
  'b3-host-deny': { port: 47912, permTimeout: 600, shimMax: 600, prompt: TOUCH('e03-b3.txt'),
    policy: { holdMs: -1 }, host: { mode: 'deny', afterMs: 5000 }, pollMs: 300 },
  'b4-hook-deny': { port: 47912, permTimeout: 600, shimMax: 600, prompt: TOUCH('e03-b4.txt'),
    policy: { holdMs: 5000, decision: { behavior: 'deny', message: 'denied by spike hook' } }, host: { mode: 'never' }, pollMs: 300 },
  'b5-subagent': { port: 47912, permTimeout: 600, shimMax: 600,
    prompt: 'Use the Agent tool once to start a general-purpose subagent whose only task is to run this one Bash command: touch e03-b5.txt  Then reply with the word DONE.',
    policy: { holdMs: 4000, decision: { behavior: 'allow' } }, host: { mode: 'never' }, pollMs: 500 },
  'c1-ask-hook': { port: 47912, permTimeout: 600, shimMax: 600, prompt: ASK,
    policy: { holdMs: 5000, decision: { answersFromQuestions: true } }, host: { mode: 'never' }, pollMs: 300 },
  'c2-ask-host': { port: 47912, permTimeout: 600, shimMax: 600, prompt: ASK,
    policy: { holdMs: -1 }, host: { mode: 'answers', afterMs: 5000 }, pollMs: 300 },
  'd1-receiver-dies': { port: 47912, permTimeout: 600, shimMax: 600, prompt: TOUCH('e03-d1.txt'),
    policy: { holdMs: -1 }, host: { mode: 'allow', afterMs: 15_000 }, killReceiverAfterMs: 5000, pollMs: 500 },
};

const name = process.argv[2];
const sc = SCENARIOS[name];
if (!sc) { console.error(`unknown scenario; one of: ${Object.keys(SCENARIOS).join(', ')}`); process.exit(2); }

mkdirSync(OUT, { recursive: true });
const runDir = join(OUT, name);
mkdirSync(runDir, { recursive: true });
const t0 = Date.now();
const logPath = join(runDir, 'driver.jsonl');
writeFileSync(logPath, '');
const log = (o) => { const row = { t: Date.now(), t_ms: Date.now() - t0, ...o }; appendFileSync(logPath, `${JSON.stringify(row)}\n`); return row; };
const trunc = (s, n = 160) => (typeof s === 'string' && s.length > n ? `${s.slice(0, n)}…` : s);

// Spike hub home: hook.url + hook.token (header file) as in E01 AD-27.
const home = join(runDir, 'home');
mkdirSync(home, { recursive: true });
writeFileSync(join(home, 'hook.url'), `http://127.0.0.1:${sc.port}/hook/v1\n`);
writeFileSync(join(home, 'hook.token'), 'Authorization: Bearer spike-token\n', { mode: 0o600 });
const shim = join(HERE, 'shim.sh');
const cmd = (ev, mt) => `${shim} ${ev} ${mt} ${home}`;
const asyncEv = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionDenied', 'Notification', 'Stop', 'SessionEnd'];
const hooks = {};
for (const ev of asyncEv) hooks[ev] = [{ hooks: [{ type: 'command', command: cmd(ev, 3), async: true, timeout: 10 }] }];
hooks.PermissionRequest = [{ hooks: [{ type: 'command', command: cmd('PermissionRequest', sc.shimMax), timeout: sc.permTimeout }] }];
const settingsPath = join(runDir, 'settings.json');
writeFileSync(settingsPath, JSON.stringify({ hooks }, null, 1));

// Clean env: nothing from the Claude Code session that runs this spike.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE|^AGENT_HUB_/.test(k)));
env.PWD = SANDBOX;

// Receiver.
const recvLog = join(runDir, 'receiver.jsonl');
const receiver = spawn(process.execPath, [join(HERE, 'receiver.mjs'), String(sc.port), recvLog], { stdio: 'ignore' });
await sleep(500);
const ctl = async (path, body) => {
  try {
    const r = await fetch(`http://127.0.0.1:${sc.port}/ctl/${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) });
    return await r.json();
  } catch (e) { return { error: e.cause?.code ?? String(e) }; }
};
await ctl('policy', sc.policy);

const sessionId = randomUUID();
const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--include-hook-events', '--permission-prompt-tool', 'stdio', '--permission-mode', 'default',
  '--model', 'haiku', '--session-id', sessionId, '--settings', settingsPath];
const cli = spawn(CLAUDE, args, { cwd: SANDBOX, env, stdio: ['pipe', 'pipe', 'pipe'] });
log({ kind: 'spawn', sessionId, pid: cli.pid, scenario: name, permTimeout: sc.permTimeout, shimMax: sc.shimMax, policy: sc.policy, host: sc.host });

// agents --json poller: log (status, waitingFor) changes of our row.
let polling = true;
let lastSeen = '';
(async () => {
  while (polling) {
    const start = Date.now();
    try {
      const { stdout } = await pexec(CLAUDE, ['agents', '--json'], { env, timeout: 5000 });
      const row = JSON.parse(stdout).find((r) => r.sessionId === sessionId);
      const key = row ? `${row.status}|${row.waitingFor ?? ''}` : 'absent';
      if (key !== lastSeen) { log({ kind: 'agents', pollStart: start, status: row?.status ?? null, waitingFor: row?.waitingFor ?? null, rowKind: row?.kind ?? null }); lastSeen = key; }
    } catch (e) { log({ kind: 'agents_error', msg: trunc(String(e.message), 80) }); }
    await sleep(sc.pollMs);
  }
})();

const send = (obj) => { cli.stdin.write(`${JSON.stringify(obj)}\n`); };
const psCurl = async (tag) => {
  try {
    const { stdout } = await pexec('/bin/ps', ['-A', '-o', 'pid=,ppid=,etime=,command=']);
    const rows = stdout.split('\n').filter((l) => l.includes(`127.0.0.1:${sc.port}`) || l.includes(`${shim} PermissionRequest`)).map((l) => trunc(l.trim().replace(/\s+/g, ' '), 140));
    log({ kind: 'ps', tag, rows });
  } catch { /* ignore */ }
};

let resultSeen = false;
const pending = new Map();

function answerHost(reqId, req, mode) {
  let response;
  if (mode === 'allow') response = { behavior: 'allow', updatedInput: req.input };
  else if (mode === 'deny') response = { behavior: 'deny', message: 'denied by spike host' };
  else if (mode === 'answers') {
    const answers = {};
    for (const q of req.input?.questions ?? []) answers[q.question] = q.options?.[0]?.label;
    response = { behavior: 'allow', updatedInput: { ...req.input, answers } };
  }
  if (!pending.has(reqId)) { log({ kind: 'host_answer_skipped', requestId: reqId, why: 'not pending (cancelled or answered)' }); return false; }
  send({ type: 'control_response', response: { subtype: 'success', request_id: reqId, response } });
  pending.delete(reqId);
  log({ kind: 'host_answered', requestId: reqId, behavior: response.behavior });
  return true;
}

const rl = createInterface({ input: cli.stdout });
rl.on('line', (line) => {
  let m;
  try { m = JSON.parse(line); } catch { log({ kind: 'stdout_raw', text: trunc(line) }); return; }
  const base = { kind: 'out', type: m.type, subtype: m.subtype ?? m.request?.subtype };
  if (m.type === 'control_request') {
    const r = m.request ?? {};
    log({ ...base, requestId: m.request_id, tool_name: r.tool_name, tool_use_id: r.tool_use_id, agent_id: r.agent_id, keys: Object.keys(r).sort(), questions: r.tool_name === 'AskUserQuestion' ? r.input?.questions?.map((q) => q.question) : undefined });
    if (r.subtype === 'can_use_tool') {
      pending.set(m.request_id, r);
      const h = sc.host;
      if (h.mode !== 'never') {
        setTimeout(async () => {
          const ok = answerHost(m.request_id, r, h.mode);
          if (ok) {
            await psCurl('host+0ms');
            setTimeout(() => psCurl('host+1000ms'), 1000);
            setTimeout(async () => log({ kind: 'held_state', held: await ctl('held') }), 1500);
            if (sc.lateHook) setTimeout(async () => log({ kind: 'late_hook_answer', result: await ctl('answer', { decision: sc.lateHook.decision }) }), sc.lateHook.afterHostMs);
          }
        }, h.afterMs);
      }
    }
    return;
  }
  if (m.type === 'control_cancel_request') { log({ ...base, requestId: m.request_id, wasPending: pending.has(m.request_id) }); pending.delete(m.request_id); return; }
  if (m.type === 'system') {
    log({ ...base, hook_event: m.hook_event ?? m.hook_event_name, hook_name: m.hook_name, outcome: m.outcome, exit_code: m.exit_code, stdoutLen: m.stdout?.length, stderr: trunc(m.stderr, 120), session_id: m.session_id, notif: trunc(m.message ?? m.text, 120) });
    return;
  }
  if (m.type === 'assistant') {
    for (const b of m.message?.content ?? []) log({ ...base, block: b.type, name: b.name, id: b.id, text: b.type === 'text' ? trunc(b.text) : undefined });
    return;
  }
  if (m.type === 'user') {
    const c = m.message?.content;
    if (Array.isArray(c)) for (const b of c) log({ ...base, block: b.type, tool_use_id: b.tool_use_id, is_error: b.is_error, text: trunc(typeof b.content === 'string' ? b.content : JSON.stringify(b.content), 200) });
    else log({ ...base, text: trunc(c) });
    return;
  }
  if (m.type === 'result') { log({ ...base, is_error: m.is_error, result: trunc(m.result), num_turns: m.num_turns, cost: m.total_cost_usd, denials: m.permission_denials?.length }); resultSeen = true; return; }
  if (m.type === 'stream_event') return;
  log({ ...base, keys: Object.keys(m).sort() });
});
createInterface({ input: cli.stderr }).on('line', (l) => log({ kind: 'stderr', text: trunc(l, 200) }));
const exited = new Promise((r) => cli.on('exit', (code, sig) => { log({ kind: 'exit', code, sig }); r(); }));

send({ type: 'user', message: { role: 'user', content: sc.prompt }, parent_tool_use_id: null, session_id: sessionId });
log({ kind: 'sent_prompt' });

if (sc.killReceiverAfterMs) {
  // Wait for the first held PermissionRequest, then SIGKILL the receiver mid-hold.
  (async () => {
    for (;;) {
      await sleep(100);
      const held = readFileSync(recvLog, 'utf8').includes('"kind":"hold"');
      if (held) break;
    }
    await sleep(sc.killReceiverAfterMs);
    receiver.kill('SIGKILL');
    log({ kind: 'receiver_killed' });
    await psCurl('kill+200ms');
  })();
}

const deadline = t0 + (sc.permTimeout > 3600 ? 20 * 60_000 : 4 * 60_000);
while (!resultSeen && Date.now() < deadline) await sleep(200);
log({ kind: resultSeen ? 'turn_done' : 'deadline' });
await sleep(sc.tailMs ?? 3000);
await psCurl('before-stdin-end');
cli.stdin.end();
await Promise.race([exited, sleep(10_000)]);
if (cli.exitCode === null) { cli.kill('SIGTERM'); log({ kind: 'killed_cli' }); await Promise.race([exited, sleep(5000)]); }
polling = false;
await sleep(sc.pollMs + 500);
receiver.kill('SIGTERM');
log({ kind: 'done' });
process.exit(0);
