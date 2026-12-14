// Q2/Q4: additionalDirectories at spawn (and PNG/PDF Read), and applyFlagSettings on a running session.
// Run: ../e02-probe/clean-env.sh node b-add-dir.mjs <spawn|live>
import { writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { start, folder, png, pdf } from './lib.mjs';
const arg = process.argv[2] ?? 'spawn';
const d = realpathSync(folder(`b-${arg}`));
writeFileSync(join(d, 'note.txt'), 'The secret codeword is PELICAN-7.\n');
writeFileSync(join(d, 'red.png'), png(64, 64, 'red'));
writeFileSync(join(d, 'doc.pdf'), pdf('Token HERON-9 on the PDF page'));
if (arg === 'spawn') {
  const s = start({ name: 'b-spawn', mode: 'default', options: { additionalDirectories: [d] } });
  await s.turn(`Use the Read tool on ${join(d, 'note.txt')}. Reply with only the codeword.`);
  await s.turn(`Use the Read tool on ${join(d, 'red.png')}. Reply with only the dominant colour name.`);
  await s.turn(`Use the Read tool on ${join(d, 'doc.pdf')}. Reply with only the token on the page.`);
  console.log(s.texts);
  s.end();
} else { // live | live2
  const s = start({ name: `b-${arg}`, mode: 'default' });
  await s.q.initializationResult();
  if (arg === 'live2') await s.turn('Reply with the single word ok.'); // a turn has already run: the session is "running"
  try { await s.q.applyFlagSettings({ permissions: { additionalDirectories: [d] } }); s.log({ ev: 'applyFlagSettings_ok' }); } catch (e) { s.log({ ev: 'applyFlagSettings_error', e: String(e).slice(0, 300) }); }
  await s.turn(`Use the Read tool on ${join(d, 'note.txt')}. Reply with only the codeword.`);
  console.log(s.texts);
  s.end();
}
