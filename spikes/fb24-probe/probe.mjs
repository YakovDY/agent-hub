// FB-24 probe: what the SDK reports as commands/skills for a hosted session.
// Real claude only in sandbox/fb24-spike, ANTHROPIC_MODEL=haiku. Prints key names and redacted samples only.
// Run (from this dir): ../e02-probe/clean-env.sh node probe.mjs
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const SB = join(HERE, '..', '..', 'sandbox', 'fb24-spike');
mkdirSync(join(SB, '.claude', 'skills', 'probe-skill'), { recursive: true });
mkdirSync(join(SB, '.claude', 'commands'), { recursive: true });
writeFileSync(join(SB, '.claude', 'skills', 'probe-skill', 'SKILL.md'),
  '---\nname: probe-skill\ndescription: Probe skill one (sandbox)\nargument-hint: "<thing>"\n---\nSay ok.\n');
writeFileSync(join(SB, '.claude', 'commands', 'probe-cmd.md'),
  '---\ndescription: Probe command (sandbox)\nargument-hint: "[x]"\n---\nSay ok.\n');
rmSync(join(SB, '.claude', 'skills', 'late-skill'), { recursive: true, force: true });

const log = [];
const t0 = Date.now();
const note = (k, v) => { const r = { t_ms: Date.now() - t0, k, ...v }; log.push(r); console.log(JSON.stringify(r)); };
const shape = (c) => ({ keys: Object.keys(c).sort(), name: c.name, description: String(c.description ?? '').slice(0, 60), argumentHint: c.argumentHint, builtin: c.builtin, aliases: c.aliases });

let done; const gate = new Promise((r) => (done = r));
async function* input() {
  yield { type: 'user', message: { role: 'user', content: 'Reply with the single word ok.' }, parent_tool_use_id: null };
  await gate;
}
const q = query({
  prompt: input(),
  options: {
    cwd: SB, model: 'haiku', settingSources: ['user', 'project', 'local'],
    pathToClaudeCodeExecutable: join(homedir(), '.local', 'bin', 'claude'),
    env: { ...process.env, ANTHROPIC_MODEL: 'haiku' },
    permissionMode: 'default', maxTurns: 1,
  },
});

const init0 = await q.initializationResult();
note('initializationResult', { keys: Object.keys(init0).sort(), n: init0.commands?.length, sample: init0.commands?.slice(0, 2).map(shape), custom: init0.commands?.filter((c) => /^probe/.test(c.name)).map(shape) });
const sc0 = await q.supportedCommands();
note('supportedCommands', { n: sc0.length, builtinTrue: sc0.filter((c) => c.builtin).length, builtinAbsent: sc0.filter((c) => !c.builtin).length, custom: sc0.filter((c) => /^probe/.test(c.name)).map(shape), endings: Object.fromEntries([...new Set(sc0.map((c) => c.descriptionEnding))].map((e) => [String(e), sc0.filter((c) => c.descriptionEnding === e).length])), builtinSample: sc0.filter((c) => c.builtin).slice(0, 2).map((c) => ({ ...shape(c), descriptionEnding: c.descriptionEnding })), probeEndings: sc0.filter((c) => /^probe/.test(c.name)).map((c) => c.descriptionEnding), mcpOrPluginNames: sc0.filter((c) => /MCP\)|:/.test(c.name + c.description)).slice(0, 3).map((c) => c.name.replace(/.*:/, '<redacted>:') + ' | ' + String(c.descriptionEnding)), otherNonBuiltinCount: sc0.filter((c) => !c.builtin && !/^probe/.test(c.name)).length });

let known = new Set(sc0.map((c) => c.name));
let resolveResult; const resultSeen = new Promise((r) => (resolveResult = r));
(async () => {
  for await (const m of q) {
    if (m.type === 'system' && m.subtype === 'init') {
      note('init', { keys: Object.keys(m).sort(), slash_commands_n: m.slash_commands.length, skills_n: m.skills.length, skills_probe: m.skills.filter((s) => /^probe/.test(s)), slash_probe: m.slash_commands.filter((s) => /^probe/.test(s)), slash_sample: m.slash_commands.slice(0, 3), terminal_n: m.terminal_slash_commands?.length, itemType: typeof m.slash_commands[0] });
    } else if (m.type === 'system' && m.subtype === 'commands_changed') {
      const names = new Set(m.commands.map((c) => c.name));
      note('commands_changed', { keys: Object.keys(m).sort(), n: m.commands.length, item_keys: Object.keys(m.commands[0] ?? {}).sort(), added: [...names].filter((n) => !known.has(n)), removed: [...known].filter((n) => !names.has(n)), late: m.commands.filter((c) => /^late/.test(c.name)).map(shape) });
      known = names;
    } else if (m.type === 'result') {
      note('result', { subtype: m.subtype });
      resolveResult();
    } else if (m.type === 'system') note('system_other', { subtype: m.subtype });
  }
})();
await resultSeen;

// add a skill mid-session, then ask for reload
mkdirSync(join(SB, '.claude', 'skills', 'late-skill'), { recursive: true });
writeFileSync(join(SB, '.claude', 'skills', 'late-skill', 'SKILL.md'), '---\nname: late-skill\ndescription: Late skill (sandbox)\n---\nok\n');
await new Promise((r) => setTimeout(r, 3000));
const sc1 = await q.supportedCommands();
note('after_add_no_reload', { n: sc1.length, late: sc1.filter((c) => /^late/.test(c.name)).map(shape) });
const rs = await q.reloadSkills();
note('reloadSkills', { keys: Object.keys(rs), n: rs.skills.length, late: rs.skills.filter((c) => /^late/.test(c.name)).map(shape) });
const sc2 = await q.supportedCommands();
note('after_reload', { n: sc2.length, late: sc2.filter((c) => /^late/.test(c.name)).map(shape) });
await new Promise((r) => setTimeout(r, 4000));
done();
writeFileSync(join(HERE, 'probe-out.json'), JSON.stringify(log, null, 1));
process.exit(0);
