'use strict';
// Checks the encrypted side of the transfer service with real TLS connections.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { TransferServer, isPrivateAddress, shortFingerprint } = require('../server');

/**
 * A client that trusts exactly one certificate (the PC's own) and nothing else, like the phone does with its
 * pinned fingerprint. The name check is skipped because phones connect to an address; the pin is the proof.
 */
function pinned(port, cert, method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1', port, path: p, method, headers, ca: [cert], rejectUnauthorized: true, checkServerIdentity: () => undefined,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
function plain(port, method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const json = (r) => JSON.parse(r.body.toString());
const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qs-tls-'));
const make = (dir, extra = {}) => new TransferServer({ dataDir: path.join(dir, 'data'), inboxDir: path.join(dir, 'inbox'), pcName: 'TLS-PC', ...extra });

(async () => {
  // ---- address guard
  for (const ok of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.16.0.1', '172.31.255.1', '169.254.1.1', '100.64.0.9', '::1', 'fe80::1', 'fd12::1', '::ffff:192.168.1.9']) assert.ok(isPrivateAddress(ok), ok + ' should be allowed');
  for (const bad of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '100.128.0.1', '2001:db8::1', '', 'abc', '::ffff:8.8.8.8']) assert.ok(!isPrivateAddress(bad), bad + ' should be refused');
  assert.equal(shortFingerprint('0123456789abcdef0123'), '0123-4567-89AB-CDEF');

  // ---- certificate, pairing link, pinned HTTPS
  const dir = tmpdir();
  const server = make(dir);
  const port = await server.start(48100);
  const fp = server.identity.fingerprint;
  const cert = server.identity.cert;
  assert.match(fp, /^[a-f0-9]{64}$/);
  assert.equal(fp, new crypto.X509Certificate(server.identity.cert).fingerprint256.replace(/:/g, '').toLowerCase());
  const pairing = server.newPairing();
  assert.equal(new URL(pairing.link).searchParams.get('f'), fp, 'the pairing link carries the certificate fingerprint');
  assert.equal(pairing.fingerprintShort, shortFingerprint(fp));

  assert.equal(json(await pinned(port, cert, 'GET', '/api/hello')).app, 'quickscan-desktop');
  const paired = await pinned(port, cert, 'POST', '/api/pair', { body: JSON.stringify({ code: pairing.code, device: 'Phone' }) });
  assert.equal(paired.status, 200);
  const token = json(paired).token;
  const auth = { Authorization: 'Bearer ' + token };
  assert.equal(json(await pinned(port, cert, 'GET', '/api/ping', { headers: auth })).ok, true);
  assert.equal(server.devices[0].secure, true, 'a phone that connects over TLS is marked secure');
  const up = await pinned(port, cert, 'POST', '/api/upload?name=secret.txt', { headers: auth, body: 'top secret scan' });
  assert.equal(up.status, 200);
  assert.equal(fs.readFileSync(path.join(dir, 'inbox', 'secret.txt'), 'utf8'), 'top secret scan');

  // ---- a server presenting a different certificate (what a man in the middle has) is rejected
  const other = make(tmpdir());
  const otherPort = await other.start(48200);
  assert.notEqual(other.identity.fingerprint, fp);
  await assert.rejects(pinned(otherPort, cert, 'GET', '/api/hello'), /self.signed|unable to verify|certificate/i);
  await assert.rejects(pinned(otherPort, cert, 'POST', '/api/pair', { body: JSON.stringify({ code: '000000' }) }), /self.signed|unable to verify|certificate/i);
  await other.stop();

  // ---- the certificate is kept across restarts, so pinned phones stay paired
  await server.stop();
  const again = make(dir);
  const port2 = await again.start(48300);
  assert.equal(again.identity.fingerprint, fp);
  assert.equal(json(await pinned(port2, cert, 'GET', '/api/ping', { headers: auth })).ok, true, 'old token still works after a restart');

  // ---- tokens are not stored as they are
  const stored = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'devices.json'), 'utf8'));
  assert.equal(stored[0].token, undefined);
  assert.equal(stored[0].tokenHash, crypto.createHash('sha256').update(token).digest('hex'));
  assert.ok(!fs.readFileSync(path.join(dir, 'data', 'devices.json'), 'utf8').includes(token), 'the token is nowhere in devices.json');

  // ---- older phones: plain HTTP works while allowed, and is refused when switched off. HTTPS keeps working.
  assert.equal((await plain(port2, 'GET', '/api/ping', { headers: auth })).status, 200);
  assert.equal(again.devices[0].secure, false, 'a plain connection marks the phone as not encrypted');
  again.setAllowLegacy(false);
  await assert.rejects(plain(port2, 'GET', '/api/ping', { headers: auth }));
  assert.equal((await pinned(port2, cert, 'GET', '/api/ping', { headers: auth })).status, 200);
  await again.stop();

  // ---- devices.json written by an older version is converted and still works
  const legacyDir = tmpdir();
  fs.mkdirSync(path.join(legacyDir, 'data'), { recursive: true });
  const oldToken = 'b'.repeat(64);
  fs.writeFileSync(path.join(legacyDir, 'data', 'devices.json'), JSON.stringify([{ id: 'abc', name: 'Old phone', token: oldToken, pairedAt: 1, lastSeen: 1 }]));
  const legacy = make(legacyDir);
  const lp = await legacy.start(48400);
  assert.equal((await plain(lp, 'GET', '/api/ping', { headers: { Authorization: 'Bearer ' + oldToken } })).status, 200);
  assert.ok(!fs.readFileSync(path.join(legacyDir, 'data', 'devices.json'), 'utf8').includes(oldToken), 'the old token was removed from the file');

  // ---- repeated bad tokens are slowed down
  let last;
  for (let i = 0; i < 12; i++) last = await plain(lp, 'GET', '/api/outbox', { headers: { Authorization: 'Bearer ' + 'c'.repeat(64) } });
  assert.equal(last.status, 429);
  await legacy.stop();

  // ---- uploads over the size limit are cut off and leave nothing behind
  const small = make(tmpdir(), { maxUpload: 1000 });
  const sp = await small.start(48500);
  const sp1 = small.newPairing();
  const tok = json(await pinned(sp, small.identity.cert, 'POST', '/api/pair', { body: JSON.stringify({ code: sp1.code }) })).token;
  assert.equal((await pinned(sp, small.identity.cert, 'POST', '/api/upload?name=ok.bin', { headers: { Authorization: 'Bearer ' + tok }, body: Buffer.alloc(900) })).status, 200);
  await assert.rejects(pinned(sp, small.identity.cert, 'POST', '/api/upload?name=big.bin', { headers: { Authorization: 'Bearer ' + tok }, body: Buffer.alloc(5000) }));
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(fs.readdirSync(small.inboxDir).sort(), ['ok.bin'], 'no big file and no .part file left');
  await small.stop();

  console.log('tls tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
