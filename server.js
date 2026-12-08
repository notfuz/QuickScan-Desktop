'use strict';
// LAN transfer server. Phones pair with a short code, then send and receive files over the local network
// using a bearer token. The port speaks HTTPS with a certificate made once on this PC; the phone pins the
// certificate's fingerprint, which it gets from the pairing QR code (or by comparing it by hand). Older phone
// apps only speak plain HTTP, so the same port still answers them while "allowLegacy" is on.
const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const PORT = 47653;
const CODE_LIFETIME_MS = 5 * 60 * 1000;
const MAX_WRONG_CODES = 5;
const MAX_UPLOAD = 2 * 1024 * 1024 * 1024;   // 2 GiB per file
const FAIL_LIMIT = 10;                       // bad tokens from one address ...
const FAIL_WINDOW_MS = 60 * 1000;            // ... within this long are blocked for the rest of the window

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** True for addresses on this computer or a private network, so the service is never reachable from the internet. */
function isPrivateAddress(raw) {
  const a = String(raw || '').replace(/^::ffff:/i, '').toLowerCase();
  if (a.includes(':')) return a === '::1' || a.startsWith('fe80:') || /^f[cd][0-9a-f]{2}:/.test(a);
  const p = a.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return p[0] === 10 || p[0] === 127 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)
    || (p[0] === 169 && p[1] === 254) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
}

/** Groups a fingerprint for people to compare: the first 16 hex characters as ABCD-EF01-2345-6789. */
const shortFingerprint = (fp) => fp.slice(0, 16).toUpperCase().replace(/(.{4})(?=.)/g, '$1-');

/** Makes a safe file name: no folders, no characters Windows rejects, never empty. */
function safeName(raw) {
  let name = path.basename(String(raw || '').replace(/\\/g, '/'));
  name = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 150);
  if (!name) return 'file';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) name = 'file_' + name;
  return name;
}

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let candidate = path.join(dir, name);
  for (let n = 1; fs.existsSync(candidate); n++) candidate = path.join(dir, `${base} (${n})${ext}`);
  return candidate;
}

/** IPv4 addresses of this machine on private networks, most likely first. */
function lanAddresses() {
  const found = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const [a, b] = i.address.split('.').map(Number);
      const rank = a === 192 && b === 168 ? 0 : a === 10 ? 1 : a === 172 && b >= 16 && b <= 31 ? 2 : 3;
      found.push({ address: i.address, rank });
    }
  }
  return found.sort((x, y) => x.rank - y.rank).map((f) => f.address);
}

class TransferServer extends EventEmitter {
  constructor({ dataDir, inboxDir, pcName, maxUpload = MAX_UPLOAD }) {
    super();
    this.maxUpload = maxUpload;
    this.allowLegacy = true;      // answer older phone apps that cannot use HTTPS
    this.plainSockets = new Set();
    this.failures = new Map();    // address -> { count, until }
    this.identity = null;         // { cert, key, fingerprint }
    this.dataDir = dataDir;
    this.inboxDir = inboxDir;
    this.pcName = pcName;
    this.devicesFile = path.join(dataDir, 'devices.json');
    this.devices = this._loadDevices();
    this.outbox = new Map(); // id -> { id, name, path, size }
    this.pairing = null;
    this.wrongCodes = 0;
    this.server = null;
    this.syncMode = null; // set by the app: (device, pending) => 'on' | 'off' | 'ask'
    this.port = PORT;
    fs.mkdirSync(inboxDir, { recursive: true });
  }

  _loadDevices() {
    let list = [];
    try { list = JSON.parse(fs.readFileSync(this.devicesFile, 'utf8')); } catch { return []; }
    // Tokens used to be stored as they are. Keep only a hash so a copy of this file cannot be used to pose as a phone.
    let changed = false;
    for (const d of list) {
      if (d.token) { d.tokenHash = sha256(d.token); delete d.token; changed = true; }
    }
    if (changed) { try { fs.mkdirSync(this.dataDir, { recursive: true }); fs.writeFileSync(this.devicesFile, JSON.stringify(list, null, 2)); } catch { /* retried on next save */ } }
    return list;
  }

  /** Turns answering older, unencrypted phone apps on or off. Turning it off also closes connections already open. */
  setAllowLegacy(on) {
    this.allowLegacy = !!on;
    if (!this.allowLegacy) for (const sock of this.plainSockets) sock.destroy();
  }

  /** The certificate this PC presents. Made once and kept, so phones that pinned it stay paired. */
  async _loadIdentity() {
    const file = path.join(this.dataDir, 'tls.json');
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.cert && saved.key) return { cert: saved.cert, key: saved.key, fingerprint: fingerprintOf(saved.cert) };
    } catch { /* first run */ }
    const selfsigned = require('selfsigned');
    const now = new Date();
    const end = new Date(now); end.setFullYear(end.getFullYear() + 10);
    const pems = await selfsigned.generate([{ name: 'commonName', value: 'QuickScan' }], {
      keyType: 'ec', curve: 'P-256', algorithm: 'sha256', notBeforeDate: now, notAfterDate: end,
    });
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ cert: pems.cert, key: pems.private }), { mode: 0o600 });
    return { cert: pems.cert, key: pems.private, fingerprint: fingerprintOf(pems.cert) };
  }
  _saveDevices() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.devicesFile, JSON.stringify(this.devices, null, 2));
  }

  /** Starts listening. Tries the next ports if the default is busy. */
  async start(port = PORT) {
    this.identity = await this._loadIdentity();
    const handler = (req, res) => this._handle(req, res).catch((e) => this._fail(res, e));
    const plain = http.createServer(handler);
    const secure = https.createServer({ key: this.identity.key, cert: this.identity.cert, minVersion: 'TLSv1.2' }, handler);
    secure.on('tlsClientError', () => {});
    // One port for both: a TLS connection starts with the byte 0x16, anything else is treated as plain HTTP.
    const front = () => net.createServer((sock) => {
      sock.on('error', () => {});
      if (!isPrivateAddress(sock.remoteAddress)) return sock.destroy();
      sock.setTimeout(10000, () => sock.destroy());
      sock.once('data', (first) => {
        sock.setTimeout(0);
        const isTls = first[0] === 0x16;
        if (!isTls && !this.allowLegacy) return sock.destroy();
        if (!isTls) { this.plainSockets.add(sock); sock.once('close', () => this.plainSockets.delete(sock)); }
        sock.pause();
        sock.unshift(first);
        (isTls ? secure : plain).emit('connection', sock);
        process.nextTick(() => sock.resume());
      });
    });
    return new Promise((resolve, reject) => {
      const attempt = (p, left) => {
        const server = front();
        server.once('error', (e) => {
          if (e.code === 'EADDRINUSE' && left > 0) attempt(p + 1, left - 1);
          else reject(e);
        });
        server.listen(p, '0.0.0.0', () => { this.server = server; this.port = p; resolve(p); });
      };
      attempt(port, 10);
    });
  }

  stop() {
    return new Promise((resolve) => { if (this.server) this.server.close(() => resolve()); else resolve(); });
  }

  /** New single-use code. The link is what the QR code on the PC contains. */
  newPairing() {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    this.pairing = { code, expires: Date.now() + CODE_LIFETIME_MS };
    this.wrongCodes = 0;
    const host = lanAddresses()[0] || '127.0.0.1';
    // f is the certificate fingerprint: the phone only ever trusts a server that presents exactly this certificate.
    const fp = this.identity ? this.identity.fingerprint : '';
    const link = `quickscan://pair?h=${host}&p=${this.port}&c=${code}&n=${encodeURIComponent(this.pcName)}` + (fp ? `&f=${fp}` : '');
    return { code, link, hosts: lanAddresses(), port: this.port, expires: this.pairing.expires, fingerprint: fp, fingerprintShort: fp ? shortFingerprint(fp) : '' };
  }

  removeDevice(id) {
    this.devices = this.devices.filter((d) => d.id !== id);
    this._saveDevices();
    this.emit('devices', this.devices);
  }

  /** Queues a file for the phone to pick up. */
  queueFile(filePath, name) {
    const stat = fs.statSync(filePath);
    const id = crypto.randomBytes(8).toString('hex');
    const item = { id, name: safeName(name || path.basename(filePath)), path: filePath, size: stat.size };
    this.outbox.set(id, item);
    this.emit('outbox', this.listOutbox());
    return item;
  }
  removeQueued(id) {
    this.outbox.delete(id);
    this.emit('outbox', this.listOutbox());
  }
  listOutbox() {
    return [...this.outbox.values()].map(({ id, name, size }) => ({ id, name, size }));
  }

  _json(res, status, body) {
    const data = Buffer.from(JSON.stringify(body));
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': data.length });
    res.end(data);
  }
  _fail(res, e) {
    if (res.headersSent) return res.destroy();
    this._json(res, 500, { error: 'server error' });
    this.emit('error-log', e);
  }
  _readBody(req, limit = 4096) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }
  _auth(req) {
    const m = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
    if (!m) return null;
    const given = Buffer.from(sha256(m[1]));
    const device = this.devices.find((d) => {
      const known = Buffer.from(d.tokenHash || '');
      return known.length === given.length && crypto.timingSafeEqual(known, given);
    });
    if (device) {
      device.lastSeen = Date.now();
      const secure = !!req.socket.encrypted;
      if (device.secure !== secure) { device.secure = secure; this._saveDevices(); this.emit('devices', this.devices); }
    }
    return device || null;
  }

  _blocked(ip) {
    const f = this.failures.get(ip);
    return !!f && f.count >= FAIL_LIMIT && Date.now() < f.until;
  }
  _noteFailure(ip) {
    const now = Date.now();
    let f = this.failures.get(ip);
    if (!f || now > f.until) { f = { count: 0, until: now + FAIL_WINDOW_MS }; this.failures.set(ip, f); }
    f.count++;
    if (this.failures.size > 500) for (const [k, v] of this.failures) if (now > v.until) this.failures.delete(k);
  }

  async _handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const route = `${req.method} ${url.pathname}`;
    const ip = req.socket.remoteAddress;
    if (this._blocked(ip)) return this._json(res, 429, { error: 'too many attempts, wait a minute' });

    if (route === 'GET /api/hello') return this._json(res, 200, { app: 'quickscan-desktop', name: this.pcName });

    if (route === 'POST /api/pair') {
      let body;
      try { body = JSON.parse(await this._readBody(req)); } catch { return this._json(res, 400, { error: 'bad request' }); }
      const p = this.pairing;
      if (!p || Date.now() > p.expires) return this._json(res, 403, { error: 'no active pairing code' });
      const given = Buffer.from(String(body.code || ''));
      const real = Buffer.from(p.code);
      if (given.length !== real.length || !crypto.timingSafeEqual(given, real)) {
        this._noteFailure(ip);
        if (++this.wrongCodes >= MAX_WRONG_CODES) this.pairing = null;
        return this._json(res, 403, { error: 'wrong code' });
      }
      this.pairing = null;
      const device = {
        id: crypto.randomBytes(6).toString('hex'),
        name: String(body.device || 'Phone').slice(0, 60),
        pairedAt: Date.now(),
        lastSeen: Date.now(),
        secure: !!req.socket.encrypted,
      };
      const token = crypto.randomBytes(32).toString('hex');
      device.tokenHash = sha256(token);
      this.devices.push(device);
      this._saveDevices();
      this.emit('devices', this.devices);
      this.emit('paired', device);
      return this._json(res, 200, { token, name: this.pcName });
    }

    const device = this._auth(req);
    if (!device) { this._noteFailure(ip); return this._json(res, 401, { error: 'not paired' }); }

    if (route === 'GET /api/ping') return this._json(res, 200, { ok: true, name: this.pcName });

    if (route === 'POST /api/sync') {
      let body;
      try { body = JSON.parse(await this._readBody(req)); } catch { return this._json(res, 400, { error: 'bad request' }); }
      const pending = Math.max(0, Math.min(100000, parseInt(body.pending, 10) || 0));
      const mode = this.syncMode ? this.syncMode(device, pending) : 'ask';
      this.emit('sync-status', { device: device.name, pending, mode });
      return this._json(res, 200, { mode });
    }

    if (route === 'POST /api/upload') {
      const name = safeName(url.searchParams.get('name'));
      const target = uniquePath(this.inboxDir, name);
      const partial = target + '.part';
      let size = 0;
      const out = fs.createWriteStream(partial);
      try {
        await new Promise((resolve, reject) => {
          req.on('data', (c) => { size += c.length; if (size > this.maxUpload) { reject(new Error('file too large')); req.destroy(); } });
          req.on('close', () => { if (!req.complete) reject(new Error('upload aborted')); });
          req.on('error', reject);
          out.on('error', reject);
          out.on('finish', resolve);
          req.pipe(out);
        });
      } catch (e) {
        out.destroy();
        fs.rm(partial, { force: true }, () => {});
        throw e;
      }
      fs.renameSync(partial, target);
      const item = { name: path.basename(target), path: target, size, from: device.name, at: Date.now(), sync: url.searchParams.get('sync') === '1' };
      this.emit('received', item);
      return this._json(res, 200, { ok: true, saved: item.name });
    }

    if (route === 'GET /api/outbox') return this._json(res, 200, { files: this.listOutbox() });

    let m = /^\/api\/file\/([a-f0-9]{16})$/.exec(url.pathname);
    if (m && req.method === 'GET') {
      const item = this.outbox.get(m[1]);
      if (!item || !fs.existsSync(item.path)) return this._json(res, 404, { error: 'gone' });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': fs.statSync(item.path).size });
      return fs.createReadStream(item.path).pipe(res);
    }
    m = /^\/api\/ack\/([a-f0-9]{16})$/.exec(url.pathname);
    if (m && req.method === 'POST') {
      const item = this.outbox.get(m[1]);
      if (item) {
        this.outbox.delete(m[1]);
        this.emit('delivered', { id: item.id, name: item.name, to: device.name });
        this.emit('outbox', this.listOutbox());
      }
      return this._json(res, 200, { ok: true });
    }
    return this._json(res, 404, { error: 'not found' });
  }
}

function fingerprintOf(certPem) {
  return new crypto.X509Certificate(certPem).fingerprint256.replace(/:/g, '').toLowerCase();
}

module.exports = { TransferServer, lanAddresses, safeName, isPrivateAddress, shortFingerprint, PORT };
