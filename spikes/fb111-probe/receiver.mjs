// E03 spike hook receiver. Stands in for the hub's hook ingress on a spike-only port.
// Logs metadata only (event, ids, tool name, timing); never tool input or prompts.
// A held PermissionRequest is answered when the driver asks (POST /ctl/answer) or after
// holdMs; it is never answered when holdMs < 0 and no answer is posted.
//
// Usage: node receiver.mjs <port> <logFile>
import { createServer } from 'node:http';
import { appendFileSync, writeFileSync } from 'node:fs';

const port = Number(process.argv[2]);
const logFile = process.argv[3];
writeFileSync(logFile, '');
const t0 = Date.now();
const log = (o) => appendFileSync(logFile, `${JSON.stringify({ t: Date.now(), t_ms: Date.now() - t0, ...o })}\n`);

// Behaviour for the next PermissionRequest(s), set by the driver.
let policy = { holdMs: -1, decision: null }; // decision: hookSpecificOutput.decision object
const held = new Map(); // holdId -> {res, closed, req}
let nextHold = 1;
let h0input = null;

function hookOut(decision) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
}

function answer(id, decision) {
  const h = held.get(id);
  if (!h) return { ok: false, why: 'unknown' };
  if (h.closed) {
    log({ kind: 'answer_after_close', holdId: id });
    return { ok: false, why: 'closed' };
  }
  const d = decision && policy.echoInput ? { ...decision, updatedInput: h.input } : decision;
  if (d && policy.noInput) delete d.updatedInput;
  const body = d ? hookOut(d) : '';
  h.res.writeHead(decision ? 200 : 204, { 'content-type': 'application/json' });
  h.res.end(body);
  h.answered = true;
  log({ kind: 'answered', holdId: id, behavior: decision?.behavior ?? 'none', hasUpdatedInput: !!decision?.updatedInput });
  return { ok: true };
}

const server = createServer((req, res) => {
  let buf = '';
  req.on('data', (c) => { buf += c; });
  req.on('end', () => {
    if (req.url.startsWith('/ctl/')) {
      const body = buf ? JSON.parse(buf) : {};
      if (req.url === '/ctl/policy') { policy = body; log({ kind: 'policy', holdMs: body.holdMs, behavior: body.decision?.behavior ?? null }); res.end('{}'); return; }
      if (req.url === '/ctl/answer') {
        const ids = body.holdId ? [body.holdId] : [...held.keys()].filter((k) => !held.get(k).answered);
        const r = ids.map((id) => ({ id, ...answer(id, body.decision) }));
        res.end(JSON.stringify(r));
        return;
      }
      if (req.url === '/ctl/held') {
        res.end(JSON.stringify([...held.entries()].map(([id, h]) => ({ id, closed: h.closed, answered: !!h.answered }))));
        return;
      }
      res.statusCode = 404; res.end(); return;
    }
    const ev = req.url.split('/').pop();
    let p = {};
    try { p = JSON.parse(buf); } catch { /* ignore */ }
    const meta = {
      kind: 'hook', ev, session_id: p.session_id, tool_name: p.tool_name, tool_use_id: p.tool_use_id,
      agent_id: p.agent_id, prompt_id: p.prompt_id, notification_type: p.notification_type,
      reason: p.reason, permission_mode: p.permission_mode, hook_pid: req.headers['x-hook-pid'],
      claude_pid: req.headers['x-agent-hub-pid'], keys: Object.keys(p).sort(),
    };
    if (ev === 'PermissionRequest' && p.tool_input && p.tool_name === 'AskUserQuestion') {
      // Question texts are sandbox content we wrote ourselves; keep them to build answers.
      meta.questions = (p.tool_input.questions ?? []).map((q) => ({ question: q.question, options: (q.options ?? []).map((o) => o.label) }));
    }
    log(meta);
    if (ev !== 'PermissionRequest') { res.writeHead(204); res.end(); return; }
    if (policy.echoInput) h0input = p.tool_input;
    const id = nextHold++;
    const h = { res, closed: false, req, input: p.tool_input };
    held.set(id, h);
    log({ kind: 'hold', holdId: id, holdMs: policy.holdMs });
    res.on('close', () => {
      if (!h.answered) { h.closed = true; log({ kind: 'client_closed', holdId: id }); }
    });
    const pol = policy;
    if (pol.holdMs >= 0) {
      setTimeout(() => {
        let decision = pol.decision;
        if (decision?.answersFromQuestions && h.input) {
          const answers = {};
          for (const q of h.input.questions ?? []) answers[q.question] = q.options?.at(-1)?.label;
          decision = { behavior: 'allow', updatedInput: { ...h.input, answers } };
        } else if (decision?.behavior === 'allow' && !decision.updatedInput && h.input) {
          decision = { behavior: 'allow', updatedInput: h.input };
        }
        answer(id, decision);
      }, pol.holdMs);
    }
  });
});
server.listen(port, '127.0.0.1', () => log({ kind: 'listening', port, pid: process.pid }));
process.on('SIGTERM', () => { log({ kind: 'sigterm' }); process.exit(0); });
