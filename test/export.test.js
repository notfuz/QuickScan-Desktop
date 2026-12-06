'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildPdf, buildDocx, buildExport } = require('../export');
const { Store } = require('../store');
const { recognize } = require('../ocr');

(async () => {
  const jpg = fs.readFileSync(path.join(__dirname, 'fixtures', 'page.jpg'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-'));

  const pdf = await buildPdf([jpg, jpg]);
  assert.equal(pdf.slice(0, 5).toString(), '%PDF-');

  const store = new Store(path.join(tmp, 'lib'));
  const scan = store.create({ pages: [jpg, jpg], pdf });
  assert.equal(store.list().length, 1);
  assert.equal(scan.pagePaths.length, 2);
  assert.ok(!fs.readdirSync(path.join(tmp, 'lib')).some((f) => f.endsWith('.tmp')));
  assert.throws(() => store.dir('../../etc'), /bad id/);
  store.update(scan.id, { name: 'Renamed' });
  assert.equal(store.get(scan.id).name, 'Renamed');

  const text = await recognize([jpg]);
  console.log('OCR text:', JSON.stringify(text));
  assert.match(text, /Invoice/);
  assert.match(text, /4,250/);
  const saved = store.update(scan.id, { text });

  for (const fmt of ['pdf', 'jpg', 'txt', 'docx']) {
    const files = await buildExport(saved, fmt, fs);
    assert.ok(files.length >= 1 && files[0].data.length > 0, fmt);
    fs.mkdirSync(path.join(tmp, 'out'), { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(tmp, 'out', f.name), f.data);
  }
  console.log(fs.readdirSync(path.join(tmp, 'out')));

  store.remove(scan.id);
  assert.equal(store.list().length, 0);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('export tests passed');
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
