'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { TransferServer, safeName } = require('../server');

function call(port, method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body && typeof body.pipe === 'function') body.pipe(req); else req.end(body);
  });
}
const json = (r) => JSON.parse(r.body.toString());

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-'));
  const server = new TransferServer({ dataDir: path.join(tmp, 'data'), inboxDir: path.join(tmp, 'inbox'), pcName: 'TEST-PC' });
  const port = await server.start(48000);
  const events = [];
  server.on('received', (i) => events.push(['received', i.name]));
  server.on('delivered', (i) => events.push(['delivered', i.name]));

  // hello is public, everything else needs a token
  assert.equal(json(await call(port, 'GET', '/api/hello')).app, 'quickscan-desktop');
  assert.equal((await call(port, 'GET', '/api/outbox')).status, 401);
  assert.equal((await call(port, 'GET', '/api/outbox', { headers: { Authorization: 'Bearer ' + 'a'.repeat(64) } })).status, 401);

  // no code yet
  assert.equal((await call(port, 'POST', '/api/pair', { body: JSON.stringify({ code: '123456' }) })).status, 403);

  // link contents
  const pairing = server.newPairing();
  const link = new URL(pairing.link);
  assert.equal(link.protocol, 'quickscan:');
  assert.equal(link.searchParams.get('c'), pairing.code);
  assert.equal(link.searchParams.get('p'), String(port));
  assert.equal(link.searchParams.get('n'), 'TEST-PC');

  // wrong code does not pair
  const wrong = pairing.code === '000000' ? '000001' : '000000';
  assert.equal((await call(port, 'POST', '/api/pair', { body: JSON.stringify({ code: wrong }) })).status, 403);

  // right code pairs once
  const ok = await call(port, 'POST', '/api/pair', { body: JSON.stringify({ code: pairing.code, device: 'Pixel Test' }) });
  assert.equal(ok.status, 200);
  const token = json(ok).token;
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal((await call(port, 'POST', '/api/pair', { body: JSON.stringify({ code: pairing.code, device: 'Again' }) })).status, 403);
  assert.equal(server.devices.length, 1);
  const auth = { Authorization: 'Bearer ' + token };

  // lockout after five wrong guesses
  const p2 = server.newPairing();
  for (let i = 0; i < 5; i++) await call(port, 'POST', '/api/pair', { body: JSON.stringify({ code: 'xxxxxx' }) });
  assert.equal((await call(port, 'POST', '/api/pair', { body: JSON.stringify({ code: p2.code, device: 'Late' }) })).status, 403);

  // upload (chunked, like the phone does) keeps bytes exact
  const data = require('crypto').randomBytes(3 * 1024 * 1024);
  const up = await call(port, 'POST', '/api/upload?name=' + encodeURIComponent('scan 1.pdf'), { headers: { ...auth, 'Transfer-Encoding': 'chunked' }, body: data });
  assert.equal(up.status, 200);
  assert.ok(fs.readFileSync(path.join(tmp, 'inbox', 'scan 1.pdf')).equals(data));
  // same name again does not overwrite
  await call(port, 'POST', '/api/upload?name=scan%201.pdf', { headers: auth, body: Buffer.from('second') });
  assert.equal(fs.readFileSync(path.join(tmp, 'inbox', 'scan 1 (1).pdf'), 'utf8'), 'second');
  // path tricks stay inside the inbox
  await call(port, 'POST', '/api/upload?name=' + encodeURIComponent('..\\..\\evil.txt'), { headers: auth, body: Buffer.from('x') });
  await call(port, 'POST', '/api/upload?name=' + encodeURIComponent('../../evil2.txt'), { headers: auth, body: Buffer.from('x') });
  assert.ok(fs.existsSync(path.join(tmp, 'inbox', 'evil.txt')) && fs.existsSync(path.join(tmp, 'inbox', 'evil2.txt')));
  assert.ok(!fs.existsSync(path.join(tmp, 'evil.txt')) && !fs.existsSync(path.join(tmp, '..', 'evil2.txt')));
  assert.equal(fs.readdirSync(path.join(tmp, 'inbox')).filter((f) => f.endsWith('.part')).length, 0);
  assert.equal(safeName('CON.txt'), 'file_CON.txt');
  assert.equal(safeName('a<b>:c?.pdf'), 'a_b__c_.pdf');
  assert.equal(safeName(''), 'file');

  // an aborted upload leaves nothing behind
  await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/upload?name=half.bin', method: 'POST', headers: { ...auth, 'Content-Length': '1000000' } });
    req.on('error', () => {});
    req.write(Buffer.alloc(1000));
    setTimeout(() => { req.destroy(); setTimeout(resolve, 500); }, 100);
  });
  assert.ok(!fs.existsSync(path.join(tmp, 'inbox', 'half.bin')) && !fs.existsSync(path.join(tmp, 'inbox', 'half.bin.part')));

  // outbox: queue, list, download, ack
  const src = path.join(tmp, 'doc.pdf');
  fs.writeFileSync(src, 'PDFDATA');
  const queued = server.queueFile(src);
  const list = json(await call(port, 'GET', '/api/outbox', { headers: auth }));
  assert.equal(list.files.length, 1);
  assert.equal(list.files[0].name, 'doc.pdf');
  assert.equal((await call(port, 'GET', '/api/file/' + queued.id, { headers: auth })).body.toString(), 'PDFDATA');
  assert.equal((await call(port, 'GET', '/api/file/' + queued.id)).status, 401);
  await call(port, 'POST', '/api/ack/' + queued.id, { headers: auth });
  assert.equal(json(await call(port, 'GET', '/api/outbox', { headers: auth })).files.length, 0);
  assert.equal((await call(port, 'GET', '/api/file/' + queued.id, { headers: auth })).status, 404);

  // devices survive a restart and can be removed
  await server.stop();
  const again = new TransferServer({ dataDir: path.join(tmp, 'data'), inboxDir: path.join(tmp, 'inbox'), pcName: 'TEST-PC' });
  assert.equal(again.devices.length, 1);
  const port2 = await again.start(48000);
  assert.equal((await call(port2, 'GET', '/api/ping', { headers: auth })).status, 200);
  again.removeDevice(again.devices[0].id);
  assert.equal((await call(port2, 'GET', '/api/ping', { headers: auth })).status, 401);

  // busy port falls through to the next one
  const third = new TransferServer({ dataDir: path.join(tmp, 'd3'), inboxDir: path.join(tmp, 'i3'), pcName: 'X' });
  assert.equal(await third.start(port2), port2 + 1);
  await third.stop();
  await again.stop();

  assert.deepEqual(events.map((e) => e[0]), ['received', 'received', 'received', 'received', 'delivered']);
  // catch-up sync: status reports the mode and uploads can be flagged
  const sy = new TransferServer({ dataDir: path.join(tmp, 'd4'), inboxDir: path.join(tmp, 'i4'), pcName: 'SYNC' });
  const sp = await sy.start(48100);
  const code = sy.newPairing().code;
  const tok = json(await call(sp, 'POST', '/api/pair', { body: JSON.stringify({ code, device: 'Phone' }) })).token;
  const sauth = { Authorization: 'Bearer ' + tok };
  assert.equal((await call(sp, 'POST', '/api/sync', { body: '{"pending":3}' })).status, 401);
  assert.equal(json(await call(sp, 'POST', '/api/sync', { headers: sauth, body: '{"pending":3}' })).mode, 'ask');
  sy.syncMode = () => 'on';
  const seen = [];
  sy.on('sync-status', (e) => seen.push(e.pending));
  assert.equal(json(await call(sp, 'POST', '/api/sync', { headers: sauth, body: '{"pending":"7"}' })).mode, 'on');
  assert.equal((await call(sp, 'POST', '/api/sync', { headers: sauth, body: 'nope' })).status, 400);
  assert.deepEqual(seen, [7]);
  const flags = [];
  sy.on('received', (i) => flags.push(i.sync));
  await call(sp, 'POST', '/api/upload?name=a.pdf&sync=1', { headers: sauth, body: 'x' });
  await call(sp, 'POST', '/api/upload?name=b.pdf', { headers: sauth, body: 'x' });
  assert.deepEqual(flags, [true, false]);
  await sy.stop();

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('server tests passed');
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
