// Spike e: second writer. A host holds a sandbox session (idle, process alive); a second
// `claude -p --resume <id>` is then started from a terminal-like process, as PhpStorm would when
// it resumes a session. Records whether the CLI refuses, what each process sees, and whether the
// host session still answers afterwards. Also exercises the SDK `sessionId` option (OQ-E02-1).
// Run through ./clean-env.sh. Metadata and short text only.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { CLAUDE, Inbox, SANDBOX, logger, trunc, sleep } from './lib.mjs';

const log = logger('second-writer.jsonl');
const sessionId = randomUUID();
const inbox = new Inbox();
const q = query({
  prompt: inbox,
  options: {
    cwd: SANDBOX,
    sessionId,
    pathToClaudeCodeExecutable: CLAUDE,
    settingSources: ['user', 'project', 'local'],
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    permissionMode: 'default',
    model: 'haiku',
  },
});

const results = [];
let initId = null;
(async () => {
  for await (const m of q) {
    if (m.type === 'system' && m.subtype === 'init') initId = m.session_id;
    if (m.type === 'assistant') {
      const t = m.message.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
      if (t) log({ ev: 'host.assistant', text: trunc(t) });
    }
    if (m.type === 'result') { results.push(m.subtype); log({ ev: 'host.result', subtype: m.subtype, session_id: m.session_id }); }
  }
  log({ ev: 'host.stream.end' });
})().catch((e) => log({ ev: 'host.error', error: String(e).slice(0, 200) }));

const waitResults = async (n, max = 60000) => { const s = Date.now(); while (results.length < n && Date.now() - s < max) await sleep(200); };

inbox.push('Reply with the single word ONE. Do not use tools.');
await waitResults(1);
log({ ev: 'sessionId.option', requested: sessionId, init: initId, same: initId === sessionId });

// Second writer while the host's CLI is alive and idle.
const second = await new Promise((resolve) => {
  const t = Date.now();
  execFile(CLAUDE, ['-p', '--resume', sessionId, '--model', 'haiku', '--output-format', 'json',
    'Reply with the single word TWO. Do not use tools.'], { cwd: SANDBOX, timeout: 90000 },
    (err, stdout, stderr) => resolve({ code: err?.code ?? 0, ms: Date.now() - t, stdout: trunc(stdout, 300), stderr: trunc(stderr, 300) }));
});
log({ ev: 'second.writer', ...second });

// Does the host session still work, and what does it remember?
inbox.push('List the single-word replies you gave in this conversation, comma-separated. Do not use tools.');
await waitResults(2);
inbox.close();
await sleep(1500);
log({ ev: 'done', results });
