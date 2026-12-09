// FB-24 probe 2: can a command list be had from a fresh claude process with NO model turn (no tokens)?
// Run (from this dir, after probe.mjs created the sandbox): ../e02-probe/clean-env.sh node no-turn.mjs
import { query } from '@anthropic-ai/claude-agent-sdk';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const SB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'sandbox', 'fb24-spike');
let release; const never = new Promise((r) => (release = r));
async function* input() { await never; }
const t0 = Date.now();
const q = query({
  prompt: input(),
  options: { cwd: SB, model: 'haiku', settingSources: ['user', 'project', 'local'], pathToClaudeCodeExecutable: join(homedir(), '.local', 'bin', 'claude'), env: { ...process.env, ANTHROPIC_MODEL: 'haiku' } },
});
const init = await q.initializationResult();
const cmds = await q.supportedCommands();
console.log(JSON.stringify({ ms: Date.now() - t0, n: init.commands.length, same: cmds.length === init.commands.length, probe: init.commands.filter((c) => /^(probe|late)/.test(c.name)).map((c) => c.name) }));
release(); q.close();
process.exit(0);
