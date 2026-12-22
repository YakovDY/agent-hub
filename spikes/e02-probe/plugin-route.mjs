// Spike d: plugin route send_message into one of agent-hub's own PhpStorm sessions (UQ-4).
// Reads the Swttch registry, picks an entry whose workingDir is the agent-hub repo, calls
// `capabilities` and `activity`, and only when the session is idle sends one test message and
// waits for the turn to end. Never prints the control token. Usage: node plugin-route.mjs [--send]
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const REPO = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const REG = join(homedir(), '.claude-code-gui', 'cli-registry');
const OUT = new URL('./out/', import.meta.url).pathname;
const TEXT = 'agent-hub spike: reply with the single word PONG. Do not use tools.';
const send = process.argv.includes('--send');
const log = [];
const note = (o) => { const row = { at: new Date().toISOString(), ...o }; log.push(row); console.log(JSON.stringify(row)); };

const entries = readdirSync(REG).filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(join(REG, f), 'utf8')))
  .filter((e) => e.workingDir === REPO);
note({ step: 'registry', agentHubEntries: entries.map((e) => ({ pid: e.pid, sessionId: e.sessionId, startedAt: e.startedAt })) });

async function call(e, body) {
  const t0 = performance.now();
  const res = await fetch(`http://127.0.0.1:${e.control.port}/internal/session-control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ccg-token': e.control.token },
    body: JSON.stringify({ sessionId: e.sessionId, ...body }),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ms: Math.round(performance.now() - t0), body: json };
}

for (const e of entries) {
  note({ step: 'capabilities', pid: e.pid, ...(await call(e, { action: 'capabilities' })) });
  const act = await call(e, { action: 'activity' });
  note({ step: 'activity', pid: e.pid, ...act });
  const idle = act.status === 200 && act.body.turnStartedAt === null && act.body.activity === 'idle';
  if (!send) continue;
  if (!idle) { note({ step: 'skip', pid: e.pid, reason: 'session not idle; test message not sent' }); continue; }
  const before = await call(e, { action: 'await_turn_end', after: 1e9, waitMs: 1 });
  const turnEnds = before.body.turnEnds ?? 0;
  note({ step: 'turnEnds.before', pid: e.pid, turnEnds });
  const sent = await call(e, { action: 'send_message', text: TEXT });
  note({ step: 'send_message', pid: e.pid, status: sent.status, ms: sent.ms, body: sent.body });
  if (sent.status !== 200) continue;
  const t0 = Date.now();
  const during = await call(e, { action: 'activity' });
  note({ step: 'activity.after-send', pid: e.pid, activity: during.body.activity, turnStarted: during.body.turnStartedAt !== null });
  const end = await call(e, { action: 'await_turn_end', after: turnEnds, waitMs: 55000 });
  note({ step: 'await_turn_end', pid: e.pid, ended: end.body.ended, turnEnds: end.body.turnEnds, waitedMs: Date.now() - t0 });
}
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, send ? 'plugin-route-send.jsonl' : 'plugin-route-probe.jsonl'), log.map((r) => JSON.stringify(r)).join('\n') + '\n');
