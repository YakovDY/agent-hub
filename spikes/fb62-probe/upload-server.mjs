// Minimal stand-in for the FB-62 upload route, in the plan's shape: Fastify (global bodyLimit 64 KiB like the core),
// an encapsulated plugin with a catch-all content-type parser that passes the raw stream, per-route bodyLimit,
// Content-Length required, a byte counter piped into <dest>.part (O_EXCL, 0600), cap -> 413 and .part removed.
// Usage: node upload-server.mjs <dir> [requestTimeoutMs]
import Fastify from 'fastify';
import { createWriteStream, openSync, closeSync, renameSync, rmSync, mkdirSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { join } from 'node:path';
import { constants } from 'node:fs';

const dir = process.argv[2]; mkdirSync(dir, { recursive: true });
const CAP = 200 * 1024 * 1024;
const opts = { logger: false, bodyLimit: 64 * 1024, return503OnClosing: false };
if (process.argv[3]) opts.requestTimeout = Number(process.argv[3]);
const app = Fastify(opts);
app.get('/rss', async () => ({ rss: process.memoryUsage().rss, heapUsed: process.memoryUsage().heapUsed, timeouts: { requestTimeout: app.server.requestTimeout, headersTimeout: app.server.headersTimeout, keepAliveTimeout: app.server.keepAliveTimeout, socketTimeout: app.server.timeout } }));
await app.register(async (up) => {
  up.addContentTypeParser('*', (_req, payload, done) => done(null, payload));
  up.post('/up', { bodyLimit: CAP }, async (req, reply) => {
    const len = req.headers['content-length'];
    if (len === undefined) return reply.code(411).send({ error: 'length_required' });
    if (Number(len) > CAP) return reply.header('connection', 'close').code(413).send({ error: 'upload_too_large' }); // Fastify does not check Content-Length for a stream parser
    const dest = join(dir, `${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
    const fd = openSync(`${dest}.part`, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); closeSync(fd);
    let n = 0, head = Buffer.alloc(0);
    const counter = new Transform({ transform(chunk, _e, cb) {
      n += chunk.length; if (head.length < 4096) head = Buffer.concat([head, chunk]).subarray(0, 4096);
      if (n > CAP) return cb(new Error('cap')); cb(null, chunk); } });
    try { await pipeline(req.raw, counter, createWriteStream(`${dest}.part`, { mode: 0o600 })); }
    catch (e) { rmSync(`${dest}.part`, { force: true }); return reply.code(e.message === 'cap' ? 413 : 400).send({ error: String(e.message) }); }
    renameSync(`${dest}.part`, dest);
    return reply.code(201).send({ bytes: n, headBytes: head.length });
  });
}, { prefix: '/api/v1/uploads' });
await app.listen({ host: '127.0.0.1', port: 0 });
console.log(JSON.stringify({ port: app.server.address().port }));
