// FB-116 probe: can a core pass another core's API through unchanged (HTTP, streams, WebSocket)?
// target (its own auth) <- relay (checks a gate token, knows the target by id) <- client.
// Run: node --expose-gc relay.mjs
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { Readable } from 'node:stream';
import { WebSocketServer } from 'ws';

const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const MB = 1024 * 1024;

const target = http.createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer target-token') { res.writeHead(401).end('{"error":"target"}'); return; }
  if (req.url === '/api/v1/seen') { res.end(JSON.stringify(req.headers)); return; }
  if (req.url === '/api/v1/refuse') { res.writeHead(413, { connection: 'close' }).end('{"error":"too_large"}'); return; }
  const hash = createHash('sha256'); let size = 0;
  req.on('data', (c) => { hash.update(c); size += c.length; });
  req.on('end', () => res.end(JSON.stringify({ size, sha: hash.digest('hex') })));
});
const wss = new WebSocketServer({ server: target });
wss.on('connection', (ws, req) => {
  ws.send(JSON.stringify({ path: req.url, gate: req.headers['x-agent-hub-gate'] ?? null }));
  ws.on('message', (m, binary) => ws.send(m, { binary }));
  ws.on('close', (code) => console.log('target saw close', code));
  setTimeout(() => ws.close(4403, 'revoked'), 1500);
});
const targetPort = await listen(target);

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'origin', 'x-agent-hub-gate', 'x-forwarded-host', 'x-forwarded-for', 'x-forwarded-proto']);
const ROUTE = /^\/api\/v1\/via\/(core_[a-z]+)(\/api\/.*)$/;
const pass = (req) => req.headers['x-agent-hub-gate'] === 'gate-token' && ROUTE.exec(req.url);
const headersOf = (req) => ({ ...Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP.has(k))), host: `127.0.0.1:${targetPort}` });
const relay = http.createServer((req, res) => {
  const to = pass(req);
  if (!to) { res.writeHead(401).end('{"error":"gate"}'); return; }
  const up = http.request({ host: '127.0.0.1', port: targetPort, method: req.method, path: to[2], headers: headersOf(req) }, (answer) => {
    const headers = Object.fromEntries(Object.entries(answer.headers).filter(([k]) => !HOP.has(k)));
    res.writeHead(answer.statusCode, headers); answer.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502).end('{"error":"unreachable"}'); else res.destroy(); });
  res.on('close', () => up.destroy());
  req.pipe(up);
});
relay.on('upgrade', (req, socket, head) => {
  const to = pass(req);
  if (!to) { socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
  const up = net.connect(targetPort, '127.0.0.1', () => {
    const lines = Object.entries({ ...headersOf(req), connection: 'Upgrade', upgrade: 'websocket' }).map(([k, v]) => `${k}: ${v}`);
    up.write(`GET ${to[2]} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`); up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy());
});
const relayPort = await listen(relay);
const base = `http://127.0.0.1:${relayPort}/api/v1/via/core_target`;
const auth = { authorization: 'Bearer target-token', 'x-agent-hub-gate': 'gate-token' };

console.log('node', process.version);
console.log('no gate token', (await fetch(`${base}/api/v1/seen`, { headers: { authorization: 'Bearer target-token' } })).status);
console.log('gate only', (await fetch(`${base}/api/v1/seen`, { headers: { 'x-agent-hub-gate': 'gate-token' } })).status, 'answered by the target');
const seen = await (await fetch(`${base}/api/v1/seen`, { headers: { ...auth, origin: 'http://x' } })).json();
console.log('headers at the target', Object.keys(seen).join(','));

const block = randomBytes(MB); const n = 200;
const expected = createHash('sha256'); for (let i = 0; i < n; i += 1) expected.update(block);
globalThis.gc?.(); const before = process.memoryUsage().rss; let peak = 0;
const watch = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
const t = Date.now();
const up = await (await fetch(`${base}/api/v1/uploads`, { method: 'POST', headers: auth, duplex: 'half', body: Readable.from((async function* () { for (let i = 0; i < n; i += 1) yield block; })()) })).json();
clearInterval(watch);
console.log('upload', up.size / MB, 'MB', Date.now() - t, 'ms, same bytes', up.sha === expected.digest('hex'), 'rss growth at most', Math.round((peak - before) / MB), 'MB (client, relay and target in one process)');

await new Promise((done) => {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/api/v1/events`, { headers: { 'x-agent-hub-gate': 'gate-token' } });
  let sent = 0; const times = [];
  ws.onmessage = (e) => {
    if (sent === 0) console.log('socket hello', e.data); else times.push(performance.now() - sent);
    if (times.length < 200) { sent = performance.now(); ws.send('x'.repeat(2000)); }
  };
  ws.onclose = (e) => { times.sort((a, b) => a - b); console.log('socket closed', e.code, e.reason, 'echo median', times[100]?.toFixed(2), 'ms'); done(); };
});
await new Promise((done) => {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/api/v1/events`);
  ws.onerror = () => {}; ws.onclose = (e) => { console.log('socket without the gate token: closed', e.code); done(); };
});
target.closeAllConnections(); target.close();
console.log('target gone', (await fetch(`${base}/api/v1/seen`, { headers: auth })).status);
process.exit(0);
