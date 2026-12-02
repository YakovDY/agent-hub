const webpush = require('web-push'); const ece = require('http_ece'); const crypto = require('crypto'); const http = require('http');
const vapid = webpush.generateVAPIDKeys();
const recv = crypto.createECDH('prime256v1'); recv.generateKeys(); const auth = crypto.randomBytes(16);
const payload = JSON.stringify({ id: 'att_01J9ZQ', title: 'An agent needs attention' });
const server = http.createServer((req, res) => { const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
  const body = Buffer.concat(chunks);
  console.log('PUSH SERVICE SAW:', req.method, req.url);
  console.log(' headers:', JSON.stringify(Object.fromEntries(Object.entries(req.headers).filter(([k]) => !['host','connection'].includes(k)))));
  console.log(' body bytes:', body.length, ' plaintext id visible?', body.includes('att_01J9ZQ'), ' title visible?', body.includes('agent'));
  const plain = ece.decrypt(body, { version: 'aes128gcm', privateKey: recv, authSecret: auth.toString('base64url') });
  console.log('DEVICE DECRYPTS:', plain.toString());
  res.writeHead(201); res.end(); server.close(); }); });
server.listen(0, '127.0.0.1', async () => {
  const sub = { endpoint: `http://127.0.0.1:${server.address().port}/fcm/send/FAKE`, keys: { p256dh: recv.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
  const d = webpush.generateRequestDetails(sub, payload, { vapidDetails: { subject: 'mailto:hub@invalid.example', publicKey: vapid.publicKey, privateKey: vapid.privateKey }, TTL: 3600, urgency: 'high', topic: 'att' }); const rq = http.request(d.endpoint, { method: d.method, headers: d.headers }, r => console.log("send status", r.statusCode)); rq.end(d.body);

});
