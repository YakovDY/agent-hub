// Q3/Q5: UserPromptSubmit prompt for [text,image] vs text-only, transcript shape, PermissionRequest hook payload.
// Run: ../e02-probe/clean-env.sh node c-hooks-image.mjs
import { writeFileSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { start, folder, png, OUT, PROJ } from './lib.mjs';
const hooksFile = join(OUT, 'c-hook-payloads.jsonl'); writeFileSync(hooksFile, '');
const settings = join(OUT, 'c-settings.json');
const cmd = `cat >> '${hooksFile}'; echo >> '${hooksFile}'`;
writeFileSync(settings, JSON.stringify({ hooks: {
  UserPromptSubmit: [{ hooks: [{ type: 'command', command: cmd }] }],
  PermissionRequest: [{ hooks: [{ type: 'command', command: cmd }] }],
} }));
const d = realpathSync(folder('c'));
writeFileSync(join(d, 'note.txt'), 'The secret codeword is PELICAN-7.\n');
const sha = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const s = start({ name: 'c-hooks', mode: 'default', options: { settings } });
const imgB64 = png(64, 64, 'red').toString('base64');
const T1 = 'What colour is the attached image? One word.\n\n<hub-attachments expires="x">\n- /tmp/x/01J-red.png (image/png, 1 KB)\n</hub-attachments>';
const r1 = await s.turn([{ type: 'text', text: T1 }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: imgB64 } }]);
const T2 = 'Reply with the single word ok.';
await s.turn(T2); // text-only, string content (the plugin-route shape)
await s.turn(`Use the Read tool on ${join(d, 'note.txt')}. Reply with only the codeword.`); // PermissionRequest payload
const sid = r1.session_id;
await new Promise((r) => setTimeout(r, 500));
const rows = readFileSync(hooksFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
for (const r of rows) {
  if (r.hook_event_name === 'UserPromptSubmit') s.log({ ev: 'hook_UserPromptSubmit', keys: Object.keys(r).sort(), promptEqualsT1: r.prompt === T1, promptEqualsT2: r.prompt === T2, sha_matches_T1: sha(r.prompt) === sha(T1), promptLen: r.prompt.length, promptHead: r.prompt.slice(0, 60) });
  else s.log({ ev: `hook_${r.hook_event_name}`, payload: { ...r, session_id: undefined, transcript_path: undefined, cwd: undefined } });
}
const msgs = await getSessionMessages(sid, { dir: PROJ });
for (const m of msgs.filter((x) => x.type === 'user')) {
  const c = m.message?.content;
  s.log({ ev: 'transcript_user', contentType: Array.isArray(c) ? 'array' : typeof c, blocks: Array.isArray(c) ? c.map((b) => ({ type: b.type, src: b.source ? { type: b.source.type, media_type: b.source.media_type, dataLen: b.source.data?.length } : undefined, textHead: b.text?.slice(0, 30) })) : String(c).slice(0, 40) });
}
console.log(s.texts); s.end();
