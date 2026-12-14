// Q6 (local part): 100 MB raw-body POST into upload-server.mjs; time, server RSS (sampled), refusals.
// Run: node f-upload-measure.mjs
import { spawn, execFileSync } from 'node:child_process';
import { createReadStream, writeFileSync, mkdirSync, statSync, readdirSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { SB, HERE } from './lib.mjs';
const work = join(SB, 'upload-test'); rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true });
const big = join(work, 'big.bin');
{ const out = []; for (let i = 0; i < 100; i++) out.push(randomBytes(1024 * 1024)); writeFileSync(big, Buffer.concat(out)); }
const srv = spawn('node', [join(HERE, 'upload-server.mjs'), join(work, 'store')], { stdio: ['ignore', 'pipe', 'inherit'] });
const port = await new Promise((r) => srv.stdout.once('data', (d) => r(JSON.parse(d).port)));
const rssKB = () => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(srv.pid)]).toString());
const get = (p) => fetch(`http://127.0.0.1:${port}${p}`).then((r) => r.json());
console.log('server', JSON.stringify(await get('/rss')));
const base = rssKB();
let peak = base; const iv = setInterval(() => { peak = Math.max(peak, rssKB()); }, 50);
const post = (file, { headers = {}, bytes } = {}) => new Promise((resolve) => {
  const t = Date.now(); const size = bytes ?? statSync(file).size;
  const req = request({ host: '127.0.0.1', port, path: '/api/v1/uploads/up', method: 'POST', agent: false, headers: { 'content-type': 'video/mp4', 'content-length': size, ...headers } }, (res) => {
    let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, ms: Date.now() - t, body: b.slice(0, 120) }));
  });
  req.on('error', (e) => resolve({ error: e.code ?? String(e).slice(0, 80), ms: Date.now() - t }));
  createReadStream(file).pipe(req);
});
console.log('100 MB', JSON.stringify(await post(big)));
clearInterval(iv);
console.log('rss MB before/peak/after', (base / 1024).toFixed(0), (peak / 1024).toFixed(0), (rssKB() / 1024).toFixed(0), JSON.stringify((await get('/rss')).heapUsed));
console.log('stored', readdirSync(join(work, 'store')).map((f) => `${f.slice(-8)} ${statSync(join(work, 'store', f)).size}`));
// Refusals
const small = join(work, 'small.bin'); writeFileSync(small, Buffer.alloc(1000));
console.log('declared 250 MB, sends 1000 B then waits', JSON.stringify(await Promise.race([post(small, { bytes: 250 * 1024 * 1024 }), new Promise((r) => setTimeout(() => r('no answer in 3 s (server waiting for the body)'), 3000))])));
// chunked (no Content-Length)
const chunked = await new Promise((resolve) => { const req = request({ host: '127.0.0.1', port, path: '/api/v1/uploads/up', method: 'POST', agent: false, headers: { 'content-type': 'video/mp4', 'transfer-encoding': 'chunked' } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b })); }); req.end(Buffer.alloc(10)); });
console.log('chunked', JSON.stringify(chunked));
console.log('left in store (.part?)', readdirSync(join(work, 'store')).filter((f) => f.endsWith('.part')));
// client disconnect mid-body
await new Promise((resolve) => { const req = request({ host: '127.0.0.1', port, path: '/api/v1/uploads/up', method: 'POST', agent: false, headers: { 'content-type': 'video/mp4', 'content-length': 50 * 1024 * 1024 } }); req.on('error', () => {}); req.write(Buffer.alloc(1024 * 1024)); setTimeout(() => { req.destroy(); resolve(); }, 300); });
await new Promise((r) => setTimeout(r, 500));
console.log('after disconnect, .part files', readdirSync(join(work, 'store')).filter((f) => f.endsWith('.part')));
// no body cap check on the chunked/over-cap-by-streaming path is covered by the 411 rule
srv.kill();
