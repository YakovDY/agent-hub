// FB-7 probe (2026-12-03), Claude Code 2.1.335, SDK 0.3.333, haiku, sandbox /tmp/fb7-sandbox.
// Run through ../e02-probe/clean-env.sh. Metadata and short text only.
//   A. Second writer while a host holds the session (does 2.1.335 still accept it? what does
//      the transcript look like? what do both sides see afterwards?).
//   B. What a Swttch backend would see of a host-held CLI: its argv (Swttch's cliState() needs
//      the session id in it) and the CLI's own ~/.claude/sessions/<pid>.json.
//   C. `claude --bg --resume <id>` while the host holds the session ("starts a copy").
//   D. Handoff (option a): host ends at a turn boundary, a plugin-like
//      `claude -p --input-format stream-json --resume <id>` process runs one turn and exits,
//      then a new host resumes: one linear chain, no fork.
import { query, getSessionMessages } from '/Users/yakivzar/Projects/agent-hub/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out');
const SANDBOX = '/tmp/fb7-sandbox';
const CLAUDE = join(homedir(), '.local', 'bin', 'claude');
mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const logFile = join(OUT, 'probe.jsonl');
writeFileSync(logFile, '');
const log = (o) => appendFileSync(logFile, `${JSON.stringify({ t_ms: Date.now() - t0, ...o })}\n`);
const trunc = (s, n = 120) => (typeof s === 'string' && s.length > n ? `${s.slice(0, n)}…` : s);
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const run = (args, opts = {}) => new Promise((resolve) => {
  const t = Date.now();
  execFile(args[0], args.slice(1), { cwd: SANDBOX, timeout: 120000, ...opts },
    (err, stdout, stderr) => resolve({ code: err?.code ?? 0, ms: Date.now() - t, stdout: String(stdout), stderr: String(stderr) }));
});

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

function host(label, opts) {
  const inbox = new Inbox();
  const results = [];
  const q = query({ prompt: inbox, options: {
    cwd: SANDBOX, pathToClaudeCodeExecutable: CLAUDE, settingSources: ['user', 'project', 'local'],
    systemPrompt: { type: 'preset', preset: 'claude_code' }, permissionMode: 'default', model: 'haiku', ...opts } });
  const done = (async () => {
    for await (const m of q) {
      if (m.type === 'assistant') {
        const t = m.message.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
        if (t) log({ ev: `${label}.assistant`, text: trunc(t) });
      }
      if (m.type === 'result') { results.push(m.subtype); log({ ev: `${label}.result`, subtype: m.subtype, session_id: m.session_id }); }
    }
    log({ ev: `${label}.stream.end` });
  })().catch((e) => log({ ev: `${label}.error`, error: trunc(String(e), 300) }));
  const wait = async (n, max = 90000) => { const s = Date.now(); while (results.length < n && Date.now() - s < max) await sleep(200); };
  return { inbox, wait, done };
}

async function cliPidsFor(sessionId) {
  const r = await run(['/bin/sh', '-c', `ps -axo pid=,args= | grep -F -- ${sessionId} | grep -v grep | grep -v probe.mjs || true`]);
  return r.stdout.trim().split('\n').filter(Boolean).map((l) => {
    const m = l.trim().match(/^(\d+)\s+(.*)$/);
    return { pid: Number(m[1]), args: trunc(m[2].replace(sessionId, '<SID>'), 400) };
  });
}

// Transcript shape: count chain leaves (messages no other message names as parent).
function transcriptShape(sessionId) {
  const dir = join(homedir(), '.claude', 'projects', SANDBOX.replace(/[^A-Za-z0-9]/g, '-'));
  const alt = join(homedir(), '.claude', 'projects', '-private' + SANDBOX.replace(/[^A-Za-z0-9]/g, '-'));
  const file = [join(dir, `${sessionId}.jsonl`), join(alt, `${sessionId}.jsonl`)].find(existsSync);
  if (!file) return { file: null };
  const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const msgs = rows.filter((r) => r.uuid && (r.type === 'user' || r.type === 'assistant'));
  const parents = new Set(msgs.map((r) => r.parentUuid).filter(Boolean));
  const leaves = msgs.filter((r) => !parents.has(r.uuid));
  const userTexts = msgs.filter((r) => r.type === 'user' && typeof r.message?.content === 'string').map((r) => trunc(r.message.content, 60));
  return { file: file.replace(homedir(), '~'), rows: rows.length, messages: msgs.length, leaves: leaves.length, userTexts };
}

async function sdkView(sessionId) {
  const m = await getSessionMessages(sessionId, { dir: SANDBOX });
  return m.filter((x) => x.type === 'user' && typeof x.message?.content === 'string').map((x) => trunc(x.message.content, 60));
}

// ---------------------------------------------------------------------------------------------
const part = process.argv[2] ?? 'all';

if (part === 'all' || part === 'A') {
  const sid = randomUUID();
  const h = host('A.host', { sessionId: sid });
  h.inbox.push('Reply with the single word ONE. Do not use tools.');
  await h.wait(1);
  // B: what a Swttch backend sees of the host's CLI
  const pids = await cliPidsFor(sid);
  log({ ev: 'B.host.cli.argv', pids });
  for (const { pid } of pids) {
    const f = join(homedir(), '.claude', 'sessions', `${pid}.json`);
    if (existsSync(f)) {
      const j = JSON.parse(readFileSync(f, 'utf8'));
      log({ ev: 'B.host.cli.sessionfile', pid, keys: Object.keys(j), sameSession: j.sessionId === sid, kind: j.kind ?? null, entrypoint: j.entrypoint ?? null });
    }
  }
  const agents = await run([CLAUDE, 'agents', '--json']);
  try {
    const rows = JSON.parse(agents.stdout);
    const row = (Array.isArray(rows) ? rows : rows.agents ?? []).find((r) => r.sessionId === sid);
    log({ ev: 'B.agents.row', row: row ? { kind: row.kind, status: row.status, keys: Object.keys(row) } : null });
  } catch { log({ ev: 'B.agents.unparsed', head: trunc(agents.stdout, 200) }); }

  // A: second writer (terminal / PhpStorm-like) on 2.1.335
  const second = await run([CLAUDE, '-p', '--resume', sid, '--model', 'haiku', '--output-format', 'json', 'Reply with the single word TWO. Do not use tools.']);
  let secondSid = null; try { secondSid = JSON.parse(second.stdout).session_id; } catch {}
  log({ ev: 'A.second.writer', code: second.code, ms: second.ms, sameSession: secondSid === sid, stderr: trunc(second.stderr, 300), result: trunc(second.stdout, 200) });
  log({ ev: 'A.transcript.after.second', ...transcriptShape(sid) });

  // C: --bg --resume while held
  const bg = await run([CLAUDE, '--bg', '--resume', sid, '--model', 'haiku', 'Reply with the single word BG. Do not use tools.']);
  log({ ev: 'C.bg.resume', code: bg.code, ms: bg.ms, stdout: trunc(bg.stdout.replaceAll(sid, '<SID>'), 400), stderr: trunc(bg.stderr.replaceAll(sid, '<SID>'), 300) });
  await sleep(8000);
  log({ ev: 'C.transcript.after.bg', ...transcriptShape(sid) });

  h.inbox.push('List every single-word reply you gave in this conversation, comma-separated. Do not use tools.');
  await h.wait(2);
  log({ ev: 'A.transcript.after.host', ...transcriptShape(sid) });
  log({ ev: 'A.sdk.view', userTexts: await sdkView(sid) });
  h.inbox.close();
  await h.done;
  writeFileSync(join(OUT, 'A.sid'), sid);
}

if (part === 'all' || part === 'D') {
  const sid = randomUUID();
  // D1: hub host launches, one turn, then ends at the turn boundary (input closed).
  const h1 = host('D.host1', { sessionId: sid });
  h1.inbox.push('Remember the word APPLE. Reply with the single word OK. Do not use tools.');
  await h1.wait(1);
  h1.inbox.close();
  await h1.done;
  await sleep(500);
  log({ ev: 'D.host1.gone', livePids: (await cliPidsFor(sid)).length });

  // D2: plugin-like takeover: the argv Swttch uses (minus its MCP/grant args), stream-json in.
  const t = Date.now();
  const p = spawn(CLAUDE, ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose',
    '--permission-prompt-tool', 'stdio', '--model', 'haiku', '--resume', sid], { cwd: SANDBOX, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = ''; let pluginSid = null; let pluginText = '';
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      try {
        const m = JSON.parse(line);
        if (m.type === 'system' && m.subtype === 'init') pluginSid = m.session_id;
        if (m.type === 'assistant') pluginText += m.message.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
        if (m.type === 'result') p.stdin.end();
      } catch {}
    }
  });
  p.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Which word did I ask you to remember? Answer with it and the word PLUGIN. Do not use tools.' }, parent_tool_use_id: null })}\n`);
  const code = await new Promise((r) => p.on('close', r));
  log({ ev: 'D.plugin.turn', code, ms: Date.now() - t, sameSession: pluginSid === sid, text: trunc(pluginText) });

  // D3: the hub takes it back (continue from history).
  const h2 = host('D.host2', { resume: sid });
  h2.inbox.push('List every word in capitals you replied with in this conversation, comma-separated. Do not use tools.');
  await h2.wait(1);
  h2.inbox.close();
  await h2.done;
  log({ ev: 'D.transcript', ...transcriptShape(sid) });
  log({ ev: 'D.sdk.view', userTexts: await sdkView(sid) });
  writeFileSync(join(OUT, 'D.sid'), sid);
}
log({ ev: 'done' });
