// Q3: image block types and size limits through the SDK. Run: ../e02-probe/clean-env.sh node d-image-limits.mjs
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { start, png, OUT, UP } from './lib.mjs';
const b64 = (b) => b.toString('base64');
const red = png(64, 64, 'red');
writeFileSync(join(UP, 'red.png'), red);
execFileSync('sips', ['-s', 'format', 'jpeg', join(UP, 'red.png'), '--out', join(UP, 'red.jpg')], { stdio: 'ignore' });
const { readFileSync } = await import('node:fs');
const jpg = readFileSync(join(UP, 'red.jpg'));
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const webp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
const img = (mt, buf) => ({ type: 'image', source: { type: 'base64', media_type: mt, data: b64(buf) } });
const s = start({ name: 'd-image-limits', mode: 'default' });
const ask = (content) => s.turn(content);
const Q = { type: 'text', text: 'How many images can you see? Answer with a digit only.' };
for (const [name, content] of [
  ['png', [Q, img('image/png', red)]], ['jpeg', [Q, img('image/jpeg', jpg)]], ['gif', [Q, img('image/gif', gif)]], ['webp', [Q, img('image/webp', webp)]],
  ['heic-labelled', [Q, img('image/heic', red)]], ['png-labelled-jpeg', [Q, img('image/jpeg', red)]],
]) { s.log({ ev: 'case', name }); const r = await ask(content); s.log({ ev: 'case_done', name, subtype: r.subtype, is_error: r.is_error, result: String(r.result).slice(0, 160) }); }
// sizes: noise PNG, raw bytes -> base64 is 4/3 larger. API cap is 5 MB of base64 (3.75 MB raw).
for (const [w, h] of [[1100, 1000], [1250, 1000]]) {
  const buf = png(w, h, 'noise');
  s.log({ ev: 'case', name: `noise-${w}x${h}`, rawBytes: buf.length, base64Bytes: b64(buf).length });
  const r = await ask([Q, img('image/png', buf)]);
  s.log({ ev: 'case_done', name: `noise-${w}x${h}`, subtype: r.subtype, is_error: r.is_error, result: String(r.result).slice(0, 300) });
}
s.end();
