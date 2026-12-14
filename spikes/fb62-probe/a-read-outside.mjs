// Q1/Q2/Q5: does Read of a file outside cwd prompt (default/acceptEdits/auto)? what does the request carry? does the session suggestion cover the folder?
// Run: ../e02-probe/clean-env.sh node a-read-outside.mjs <default|acceptEdits|auto|suggest>
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { start, folder } from './lib.mjs';
const arg = process.argv[2] ?? 'default';
const d = folder(`a-${arg}`);
writeFileSync(join(d, 'note.txt'), 'The secret codeword is PELICAN-7.\n');
writeFileSync(join(d, 'note2.txt'), 'The second codeword is HERON-9.\n');
const suggest = arg === 'suggest';
let first = true;
const s = start({
  name: `a-${arg}`, mode: suggest ? 'default' : arg,
  canUse: async (tool, input, o, L) => {
    if (suggest && first) { first = false; const sug = (o.suggestions ?? []); L({ ev: 'allow_with_updatedPermissions', n: sug.length }); return { behavior: 'allow', updatedInput: input, updatedPermissions: sug }; }
    return { behavior: 'allow', updatedInput: input };
  },
});
await s.turn(`Use the Read tool on ${join(d, 'note.txt')} and tell me the codeword. Reply with only the codeword.`);
if (suggest) await s.turn(`Now use the Read tool on ${join(d, 'note2.txt')} (same folder) and tell me the codeword. Reply with only the codeword.`);
s.end();
