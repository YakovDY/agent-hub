// FB-68 probe: model list, effort support and effective model from a no-turn query() at this repo's root.
// Run from the repo root: node spikes/fb68-probe/models.mjs [model] [effort]
import { query } from '@anthropic-ai/claude-agent-sdk';
import { join } from 'node:path';
import { homedir } from 'node:os';

const [model, effort] = process.argv.slice(2);
let release; const never = new Promise((r) => (release = r));
async function* input() { await never; }
const t0 = Date.now();
const options = { cwd: process.cwd(), settingSources: ['user', 'project', 'local'], pathToClaudeCodeExecutable: join(homedir(), '.local', 'bin', 'claude'), persistSession: false };
if (model) options.model = model;
if (effort) options.effort = effort;
const q = query({ prompt: input(), options });
const init = await q.initializationResult();
const models = await q.supportedModels();
console.log(JSON.stringify({ ms: Date.now() - t0, initKeys: Object.keys(init), initModels: init.models?.length, same: JSON.stringify(init.models) === JSON.stringify(models), models }, null, 1));
let settings = null;
try { settings = await q.getSettings?.(); } catch (e) { settings = String(e); }
console.log('getSettings', JSON.stringify(settings)?.slice(0, 1500));
release(); q.close(); process.exit(0);
