// FB-7 option (b) prototype: a session host that announces itself to Swttch as the holder of its
// session, the way one Swttch backend announces itself to another (Swttch 0.39.2 source:
// src/core/cli-registry.ts, src/core/forward-to-holder.ts, src/ws/session-control-route.ts,
// src/core/handlers/takeOverSession.ts).
//
//   node holder-shim.mjs selftest   # host + registry entry + calls its own route as Swttch would, then cleans up
//   node holder-shim.mjs manual     # host + registry entry, stays up for the user's PhpStorm check (Ctrl-C ends)
//
// Run through ../e02-probe/clean-env.sh. Sandbox /tmp/fb7-sandbox, haiku. Logs metadata only.
// Listens on 127.0.0.1 only; the token is random per run and never printed.
import { query } from '/Users/yakivzar/Projects/agent-hub/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';
import { execFileSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { appendFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2] ?? 'selftest';
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out');
mkdirSync(OUT, { recursive: true });
const SANDBOX = '/tmp/fb7-sandbox';
mkdirSync(SANDBOX, { recursive: true }); // /tmp is cleared on reboot
const CLAUDE = join(homedir(), '.local', 'bin', 'claude');
const REGISTRY = join(homedir(), '.claude-code-gui', 'cli-registry');
const logFile = join(OUT, `shim-${mode}.jsonl`);
writeFileSync(logFile, '');
const t0 = Date.now();
const log = (o) => { const row = { t_ms: Date.now() - t0, ...o }; appendFileSync(logFile, `${JSON.stringify(row)}\n`); console.log(JSON.stringify(row)); };
const sleep = (n) => new Promise((r) => setTimeout(r, n));

class Inbox {
  q = []; waiter = null; closed = false;
  push(text) { this.q.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null }); this.waiter?.(); }
  close() { this.closed = true; this.waiter?.(); }
  async *[Symbol.asyncIterator]() {
    while (true) {
      if (this.q.length) yield this.q.shift();
      else if (this.closed) return;
      else await new Promise((r) => { this.waiter = r; });
    }
  }
}

// --- host -----------------------------------------------------------------------------------
const sessionId = randomUUID();
const inbox = new Inbox();
let activity = 'idle';
let turnStartedAt = null;
let turnEnds = 0;
let cliPid = null;
const q = query({ prompt: inbox, options: {
  cwd: SANDBOX, sessionId, pathToClaudeCodeExecutable: CLAUDE, settingSources: ['user', 'project', 'local'],
  systemPrompt: { type: 'preset', preset: 'claude_code' }, permissionMode: 'default', model: 'haiku' } });
const consumed = (async () => {
  for await (const m of q) {
    if (m.type === 'assistant') { activity = 'running'; turnStartedAt ??= Date.now(); }
    if (m.type === 'result') { activity = 'idle'; turnStartedAt = null; turnEnds++; log({ ev: 'host.turn_end', turnEnds, subtype: m.subtype }); }
  }
  log({ ev: 'host.stream_end' });
})();
function push(text) {
  activity = 'running'; turnStartedAt = Date.now();
  inbox.push(text);
}

// --- Swttch-compatible control route ----------------------------------------------------------
const token = randomBytes(24).toString('hex');
let entryFile = null;
const reply = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const server = createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/internal/session-control') return reply(res, 404, { error: 'not found' });
  if (req.headers['x-ccg-token'] !== token) return reply(res, 401, { error: 'bad token' });
  let raw = '';
  req.on('data', (d) => { raw += d; if (raw.length > 1e6) req.destroy(); });
  req.on('end', async () => {
    let r; try { r = JSON.parse(raw); } catch { return reply(res, 400, { error: 'Body is not valid JSON' }); }
    log({ ev: 'route.call', action: r.action, sameSession: r.sessionId === sessionId, textLen: typeof r.text === 'string' ? r.text.length : null });
    if (r.action === 'capabilities') return reply(res, 200, { ok: true, actions: ['interrupt', 'send_message', 'activity', 'await_turn_end', 'release'] });
    if (r.sessionId !== sessionId) return reply(res, 404, { error: 'This backend holds no process for that session' });
    switch (r.action) {
      case 'activity': return reply(res, 200, { ok: true, activity, turnStartedAt, inputMode: 'default' });
      case 'send_message':
        if (typeof r.text !== 'string' || r.text === '') return reply(res, 400, { error: 'text is required' });
        if (activity !== 'idle') return reply(res, 409, { error: 'The CLI is not accepting input right now' });
        push(r.text); return reply(res, 200, { ok: true });
      case 'interrupt': await q.interrupt().catch(() => {}); return reply(res, 200, { ok: true });
      case 'await_turn_end': {
        const after = Number.isFinite(r.after) ? r.after : 0;
        const until = Date.now() + Math.min(Number.isFinite(r.waitMs) ? r.waitMs : 55000, 55000);
        while (turnEnds <= after && Date.now() < until) await sleep(200);
        return reply(res, 200, { ok: true, ended: turnEnds > after, turnEnds });
      }
      case 'release': {
        if (r.interrupt === true && activity !== 'idle') await q.interrupt().catch(() => {});
        while (activity !== 'idle') await sleep(200);
        await shutdown('release');
        return reply(res, 200, { ok: true });
      }
      default: return reply(res, 400, { error: `Unknown action: ${r.action}` });
    }
  });
});

let down = false;
async function shutdown(why) {
  if (down) return; down = true;
  if (entryFile) rmSync(entryFile, { force: true });
  log({ ev: 'shutdown', why, entryRemoved: true });
  inbox.close();
  await consumed.catch(() => {});
  setTimeout(() => server.close(), 500);
}
process.on('SIGINT', () => { shutdown('sigint').then(() => process.exit(0)); });

// --- start ----------------------------------------------------------------------------------
push('Reply with the single word READY. Do not use tools.');
while (turnEnds < 1) await sleep(200);
cliPid = Number(execFileSync('/bin/sh', ['-c', `pgrep -f -- "session-id=${sessionId}" | head -1`]).toString().trim());
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const entry = { pid: cliPid, sessionId, workingDir: SANDBOX, startedAt: new Date().toISOString(),
  owner: { pid: process.pid, argv1: process.argv[1] }, control: { port, token } };
mkdirSync(REGISTRY, { recursive: true, mode: 0o700 });
entryFile = join(REGISTRY, `${cliPid}.json`);
writeFileSync(entryFile, `${JSON.stringify(entry, null, 2)}\n`, { mode: 0o600 });
// The two checks Swttch makes before it treats an entry as a live holder (cliState, ownerAlive).
const psArgs = (pid) => execFileSync('ps', ['-o', 'args=', '-p', String(pid)]).toString().trim();
log({ ev: 'registered', cliPid, port, cliArgsHaveSession: psArgs(cliPid).includes(sessionId),
  ownerArgsHaveArgv1: psArgs(process.pid).includes(basename(process.argv[1])), sessionIdForManualCheck: mode === 'manual' ? sessionId : undefined });

if (mode === 'selftest') {
  // Exactly the requests Swttch sends (forward-to-holder.ts, takeOverSession.ts).
  const call = async (body) => {
    const r = await fetch(`http://127.0.0.1:${port}/internal/session-control`, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ccg-token': token }, body: JSON.stringify({ sessionId, ...body }) });
    return { status: r.status, body: await r.json() };
  };
  log({ ev: 'self.activity', ...(await call({ action: 'activity' })) });
  const before = turnEnds;
  log({ ev: 'self.send_message', ...(await call({ action: 'send_message', text: 'Reply with the single word FORWARDED. Do not use tools.' })) });
  log({ ev: 'self.await_turn_end', ...(await call({ action: 'await_turn_end', after: before, waitMs: 30000 })) });
  log({ ev: 'self.release', ...(await call({ action: 'release', interrupt: false })) });
  process.exit(0);
} else {
  console.log(`Holding session ${sessionId} in ${SANDBOX}. Follow the manual check in README.md; Ctrl-C ends.`);
}
