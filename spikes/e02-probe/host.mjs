// Spike a: session host prototype on the Claude Agent SDK.
// Usage: node host.mjs main            -> scripted turns, then holds until out/release exists
//        node host.mjs resume <id>     -> new process resumes the session, one turn, exits
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { query, getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { Inbox, logger, summarize, agentsRow, psInfo, childrenOf, claudeEnv, trunc, sleep, ms, write, OUT, SANDBOX, CLAUDE } from './lib.mjs';

const mode = process.argv[2] ?? 'main';
const resumeId = process.argv[3];
const MODEL = process.env.SPIKE_MODEL ?? 'haiku';
const log = logger(`host-${mode}.jsonl`);
const perm = logger(`host-${mode}-canusetool.jsonl`);
const stderrLines = [];
const facts = { mode, model: MODEL, host_pid: process.pid };

let sessionId = null;
let claudePid = null;
const inbox = new Inbox();
let resultWaiter = null;
const results = [];
let onSleepAllowed = null;

async function canUseTool(toolName, input, options) {
  const row = {
    toolName,
    input_keys: Object.keys(input),
    option_keys: Object.keys(options),
    toolUseID: options.toolUseID,
    agentID: options.agentID ?? null,
    has_signal: options.signal instanceof AbortSignal,
    suggestions: options.suggestions?.map((s) => s.type),
    decisionReason: trunc(options.decisionReason ?? null),
    title: trunc(options.title ?? null),
    requestId_present: !!options.requestId,
    command: trunc(input.command ?? null),
  };
  const cmd = String(input.command ?? '');
  let decision;
  if (toolName === 'Bash' && cmd.includes('allowed.txt')) {
    // Item 7: hold the prompt ~5 s and poll `claude agents --json` meanwhile.
    const polls = [];
    for (let i = 0; i < 4; i++) {
      polls.push({ i, ...(await agentsRow(sessionId)) });
      await sleep(1000);
    }
    write('agents-during-canusetool.json', polls);
    decision = { behavior: 'allow', updatedInput: input };
  } else if (toolName === 'Bash' && cmd.includes('denied.txt')) {
    decision = { behavior: 'deny', message: 'Denied by the agent-hub spike host.' };
  } else if (toolName === 'Bash' && cmd.includes('sleep')) {
    decision = { behavior: 'allow', updatedInput: input };
    onSleepAllowed?.();
  } else if (toolName === 'AskUserQuestion') {
    const answers = {};
    for (const q of input.questions ?? []) answers[q.question] = q.options?.[1]?.label ?? q.options?.[0]?.label;
    row.questions = (input.questions ?? []).map((q) => ({ question: trunc(q.question), header: q.header, options: q.options?.map((o) => o.label), multiSelect: q.multiSelect }));
    row.answers_sent = answers;
    decision = { behavior: 'allow', updatedInput: { ...input, answers } };
  } else if (['Agent', 'Task', 'Read', 'Glob', 'Grep'].includes(toolName)) {
    decision = { behavior: 'allow', updatedInput: input };
  } else {
    decision = { behavior: 'deny', message: 'Not allowed in this spike.' };
  }
  perm({ ...row, decision: decision.behavior });
  return decision;
}

const q = query({
  prompt: inbox,
  options: {
    cwd: SANDBOX,
    pathToClaudeCodeExecutable: CLAUDE,
    settingSources: ['user', 'project', 'local'],
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    permissionMode: 'default',
    model: MODEL,
    canUseTool,
    stderr: (d) => stderrLines.push(trunc(String(d).trim(), 200)),
    ...(mode === 'resume' ? { resume: resumeId } : {}),
  },
});

const nextResult = () => new Promise((r) => { resultWaiter = r; });

// Consumer loop.
const consumer = (async () => {
  for await (const m of q) {
    const s = summarize(m);
    if (m.type === 'system' && m.subtype === 'init') {
      facts.init_ms ??= ms();
      facts.init_count = (facts.init_count ?? 0) + 1;
      facts.init_session_id = m.session_id;
      sessionId ??= m.session_id;
    }
    log(s);
    // Interrupt trigger: `sleep` is auto-allowed (never reaches canUseTool), so watch the stream.
    if (m.type === 'assistant' && Array.isArray(m.message?.content) && m.message.content.some((b) => b.type === 'tool_use' && b.name === 'Bash' && String(b.input?.command).includes('sleep'))) onSleepAllowed?.();
    if (m.type === 'result') {
      results.push(s);
      const w = resultWaiter; resultWaiter = null; w?.(s);
    }
  }
  log({ event: 'stream_ended' });
})();

async function turn(label, text) {
  const p = nextResult();
  log({ event: 'push', label, text: trunc(text) });
  inbox.push(text);
  const r = await p;
  log({ event: 'turn_done', label, result: r.result, subtype: r.subtype });
  return r;
}

async function snapshotProcess(label) {
  const kids = await childrenOf(process.pid);
  const claudeKid = kids.find((k) => /claude/.test(k.command));
  claudePid ??= claudeKid?.pid;
  return { label, children: kids, agents: await agentsRow(sessionId) };
}

if (mode === 'main') {
  for (const f of ['allowed.txt', 'denied.txt']) rmSync(join(SANDBOX, f), { force: true });
  rmSync(join(OUT, 'release'), { force: true });

  // 1. CLAUDE.md loaded?
  const r1 = await turn('codeword', 'What is the sandbox codeword? Reply with only the codeword.');
  facts.codeword_ok = /BLUEBIRD-42/.test(r1.result ?? '');
  facts.session_id = sessionId;
  const idle = await snapshotProcess('idle-between-turns');
  facts.claude_pid = claudePid;
  facts.claude_env = claudePid ? await claudeEnv(claudePid) : null;
  write('agents-idle.json', idle);

  // 2 + 4. Second message in the same session; canUseTool allow (with 5 s hold) and deny.
  const r2 = await turn('allow', 'Use the Bash tool to run exactly: touch allowed.txt — then reply with one word: done.');
  facts.allowed_file_exists = existsSync(join(SANDBOX, 'allowed.txt'));
  facts.turn2_same_session = r2.session_id === sessionId;
  await turn('deny', 'Use the Bash tool to run exactly: touch denied.txt — then reply in one short sentence with what happened.');
  facts.denied_file_exists = existsSync(join(SANDBOX, 'denied.txt'));

  // 5. AskUserQuestion answered through canUseTool updatedInput.answers.
  const r4 = await turn('ask', 'Use the AskUserQuestion tool to ask me to pick a colour, with exactly two options: Red and Blue. After I answer, reply with one short sentence naming the colour I picked.');
  facts.ask_reply = r4.result;

  // 3. interrupt() during a long Bash call.
  const sleepAllowed = new Promise((r) => { onSleepAllowed = () => { onSleepAllowed = null; r(); }; });
  const pInt = nextResult();
  log({ event: 'push', label: 'sleep' });
  inbox.push('Use the Bash tool to run exactly: sleep 20 && echo slept — then reply with one word: finished.');
  await sleepAllowed;
  const tAllowed = Date.now();
  await sleep(1500);
  const during = await snapshotProcess('during-turn');
  // Freshness: read the transcript in-process while the turn runs.
  const tr = Date.now();
  const live = await getSessionMessages(sessionId, { dir: SANDBOX });
  during.fresh_read = { ms: Date.now() - tr, count: live.length, last: live.slice(-2).map((m) => ({ type: m.type, blocks: (Array.isArray(m.message?.content) ? m.message.content : []).map((b) => b.type + (b.name ? `:${b.name}` : '')) })) };
  write('agents-during-turn.json', during);
  await sleep(Math.max(0, 3000 - (Date.now() - tAllowed)));
  const ti = Date.now();
  const receipt = await q.interrupt();
  facts.interrupt = { call_ms: Date.now() - ti, receipt };
  const rInt = await Promise.race([pInt, sleep(30000).then(() => ({ subtype: 'NO_RESULT_WITHIN_30S' }))]);
  facts.interrupt.result_after_ms = Date.now() - ti;
  facts.interrupt.result = { subtype: rInt.subtype, is_error: rInt.is_error, result: rInt.result, stop_reason: rInt.stop_reason, errors: rInt.errors };
  const rAfter = await turn('after-interrupt', 'Reply with only the word AFTER.');
  facts.after_interrupt_reply = rAfter.result;

  // Subagent turn (for spike b).
  const rSub = await turn('subagent', "Use the Agent tool with subagent_type general-purpose and the prompt 'Reply with only the word OK.' Then reply with only the subagent's answer.");
  facts.subagent_reply = rSub.result;

  // Hold for spike b (read.mjs on a live session).
  write('state.json', { sessionId, hostPid: process.pid, claudePid, phase: 'hold' });
  log({ event: 'hold' });
  while (!existsSync(join(OUT, 'release'))) await sleep(500);
  rmSync(join(OUT, 'release'), { force: true });
} else {
  const r = await turn('resume', 'What file did you create earlier with touch, and what is the sandbox codeword? Answer in one short line.');
  facts.resume_reply = r.result;
  facts.resumed_requested_id = resumeId;
  facts.same_session_id = facts.init_session_id === resumeId;
  const snap = await snapshotProcess('resume-idle');
  facts.claude_pid = claudePid;
  facts.resume_agents = snap.agents;
  facts.resume_children = snap.children;
}

// 6. End the input stream; the SDK closes the CLI.
const tc = Date.now();
inbox.close();
await consumer;
facts.close_ms = Date.now() - tc;
await sleep(500);
facts.claude_after_close = claudePid ? await psInfo(claudePid) : null;
facts.results = results.map((r) => ({ subtype: r.subtype, cost: r.cost, duration_ms: r.duration_ms, num_turns: r.num_turns }));
facts.total_cost = results.reduce((a, r) => a + (r.cost ?? 0), 0);
facts.stderr = stderrLines.slice(0, 40);
write(`host-${mode}-facts.json`, facts);
console.log(JSON.stringify({ sessionId, codeword_ok: facts.codeword_ok, total_cost: facts.total_cost }));
// No process.exit(): the process must exit on its own once the stream is closed.
process.on('exit', () => console.log(`host exiting naturally at ${ms()} ms`));
