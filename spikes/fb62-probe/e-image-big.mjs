// Q3: where does an image block stop being accepted? Run: ../e02-probe/clean-env.sh node e-image-big.mjs
import { start, png } from './lib.mjs';
const img = (mt, buf) => ({ type: 'image', source: { type: 'base64', media_type: mt, data: buf.toString('base64') } });
const Q = { type: 'text', text: 'What is the dominant colour of the image, if you can see it? One or two words.' };
for (const [name, mk] of [
  ['noise-2000x1500 (9 MB raw)', () => img('image/png', png(2000, 1500, 'noise'))],
  ['noise-4000x2500 (30 MB raw)', () => img('image/png', png(4000, 2500, 'noise'))],
  ['red-9000x9000 (dimension over 8000, small file)', () => img('image/png', png(9000, 9000, 'red'))],
  ['garbage bytes labelled png', () => img('image/png', Buffer.from('this is not an image at all'))],
]) {
  const s = start({ name: 'e-image-big', mode: 'default', log: () => {} });
  const t = Date.now();
  let content; try { content = mk(); } catch (e) { console.log(name, 'build failed', String(e).slice(0, 100)); continue; }
  const r = await s.turn([Q, content]);
  console.log(JSON.stringify({ name, ms: Date.now() - t, subtype: r.subtype, is_error: r.is_error, result: String(r.result).slice(0, 250), b64MB: +(content.source.data.length / 1e6).toFixed(1) }));
  s.end();
}
