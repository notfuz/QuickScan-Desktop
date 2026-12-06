'use strict';
// Scan library on disk: <root>/<id>/{meta.json, pages/N.jpg, scan.pdf}
const fs = require('fs');
const path = require('path');

class Store {
  constructor(root) {
    this.root = root;
    fs.mkdirSync(root, { recursive: true });
  }
  dir(id) {
    if (!/^\d{10,16}(-\d+)?$/.test(String(id))) throw new Error('bad id');
    return path.join(this.root, String(id));
  }
  list() {
    const out = [];
    for (const id of fs.readdirSync(this.root)) {
      try { out.push(this.get(id)); } catch { /* skip broken folders */ }
    }
    return out.sort((a, b) => b.created - a.created);
  }
  get(id) {
    const dir = this.dir(id);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    return { ...meta, dir, pdf: path.join(dir, 'scan.pdf'), pagePaths: this.pagePaths(id) };
  }
  pagePaths(id) {
    const pages = path.join(this.dir(id), 'pages');
    return fs.readdirSync(pages).filter((f) => /\.jpg$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b)).map((f) => path.join(pages, f));
  }
  /** pages: JPEG buffers. pdf: finished PDF buffer. */
  create({ pages, pdf, name }) {
    let id = String(Date.now());
    for (let n = 1; fs.existsSync(path.join(this.root, id)); n++) id = `${Date.now()}-${n}`;
    const dir = path.join(this.root, id + '.tmp');
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    pages.forEach((buf, i) => fs.writeFileSync(path.join(dir, 'pages', `${i + 1}.jpg`), buf));
    fs.writeFileSync(path.join(dir, 'scan.pdf'), pdf);
    const created = Date.now();
    const label = name || 'Scan ' + new Date(created).toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, name: label, created, text: '', pages: pages.length }));
    fs.renameSync(dir, path.join(this.root, id)); // a scan is either complete or absent
    return this.get(id);
  }
  update(id, patch) {
    const file = path.join(this.dir(id), 'meta.json');
    const meta = { ...JSON.parse(fs.readFileSync(file, 'utf8')), ...patch };
    fs.writeFileSync(file, JSON.stringify(meta));
    return this.get(id);
  }
  remove(id) {
    fs.rmSync(this.dir(id), { recursive: true, force: true });
  }
}

module.exports = { Store };
