'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, session, Notification, nativeImage, nativeTheme, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const QRCode = require('qrcode');
const { TransferServer } = require('./server');
const { Store } = require('./store');
const { buildPdf, buildExport, clean } = require('./export');
const { recognize } = require('./ocr');
const { autoUpdater } = require('electron-updater');

if (process.platform === 'win32') app.setAppUserModelId('app.quickscan.desktop');
// AppImages cannot use Chromium's helper sandbox on some Linux systems (newer Ubuntu blocks it). QuickScan only ever
// loads its own local pages, so it runs without that helper there. The page itself is still sandboxed.
if (process.platform === 'linux' && process.env.APPIMAGE) app.commandLine.appendSwitch('no-sandbox');
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

// ---- settings (kept in the user data folder) --------------------------------
const SETTINGS_DEFAULTS = { syncMode: 'ask', askAfter: 0, autoUpdate: true, theme: 'night', variant: 'light', themeChosen: false, legacyHttp: true };
const THEME_IDS = { night: [null], classic: ['light', 'dark'] };   // keep in step with renderer/themes.js
const THEME_BG = { night: '#0a0a0f', 'classic-light': '#F7F6FD', 'classic-dark': '#0F0F17' };
let settings = { ...SETTINGS_DEFAULTS };
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function themeKey() { return settings.theme + (THEME_IDS[settings.theme][0] ? '-' + settings.variant : ''); }
function themeIcon() {
  const f = path.join(__dirname, 'build', 'icons', themeKey() + '.png');
  return fs.existsSync(f) ? f : path.join(__dirname, 'build', 'icon.png');
}
function applyWindowTheme() {
  if (!win || win.isDestroyed()) return;
  try { win.setIcon(themeIcon()); win.setBackgroundColor(THEME_BG[themeKey()] || THEME_BG.night); } catch { /* cosmetic only */ }
}
function loadSettings() {
  // Anyone who already has a library is an existing user: they keep the Classic look they had (light or dark as
  // Windows was set at update time) until they choose in the one-time picker. New installs start on Night.
  const existing = fs.existsSync(settingsFile()) || fs.existsSync(path.join(app.getPath('userData'), 'library'));
  let hadTheme = false;
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    if (THEME_IDS[raw.theme]) { settings.theme = raw.theme; hadTheme = true; }
    if (raw.variant === 'light' || raw.variant === 'dark') settings.variant = raw.variant;
    if (typeof raw.themeChosen === 'boolean') settings.themeChosen = raw.themeChosen;
    if (typeof raw.legacyHttp === 'boolean') settings.legacyHttp = raw.legacyHttp;
    if (['on', 'off', 'ask'].includes(raw.syncMode)) settings.syncMode = raw.syncMode;
    if (Number.isFinite(raw.askAfter)) settings.askAfter = raw.askAfter;
    if (typeof raw.autoUpdate === 'boolean') settings.autoUpdate = raw.autoUpdate;
  } catch { /* first run */ }
  if (existing && !hadTheme) {
    settings.theme = 'classic'; settings.variant = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'; settings.themeChosen = false;
    saveSettings();
  } else if (!hadTheme) saveSettings();   // new install: write the Night default now so it is never mistaken for an old one
}
function saveSettings() {
  try { fs.writeFileSync(settingsFile(), JSON.stringify(settings)); } catch { /* not fatal */ }
}
const HOURS = 60 * 60 * 1000;
let asking = false;
let syncBatch = { count: 0, timer: null };

// Every finished scan also gets a plain PDF in Documents\QuickScan\Scans, next to the Received folder.
const scansDir = () => path.join(app.getPath('documents'), 'QuickScan', 'Scans');
function uniqueIn(dir, base, ext) {
  let file = path.join(dir, base + ext);
  for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${base} (${n})${ext}`);
  return file;
}
function exportCopy(scan) {
  try {
    fs.mkdirSync(scansDir(), { recursive: true });
    const file = uniqueIn(scansDir(), clean(scan.name) || 'Scan', '.pdf');
    fs.copyFileSync(scan.pdf, file);
    store.update(scan.id, { exported: file });
  } catch { /* the library copy is what matters */ }
}
function renameCopy(scan, name) {
  try {
    if (!scan.exported || !fs.existsSync(scan.exported)) return;
    const file = uniqueIn(scansDir(), clean(name) || 'Scan', '.pdf');
    if (file !== scan.exported) { fs.renameSync(scan.exported, file); store.update(scan.id, { exported: file }); }
  } catch { /* leave the old name */ }
}

let win = null;
let store, server;
const inbox = [];            // files received from phones this session
const ocrRunning = new Set();

const send = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };

function summary(scan) {
  return {
    id: scan.id, name: scan.name, created: scan.created, pages: scan.pages, text: scan.text,
    urls: scan.pagePaths.map((p) => pathToFileURL(p).href),
    reading: ocrRunning.has(scan.id),
  };
}

async function readText(id) {
  if (ocrRunning.has(id)) return;
  ocrRunning.add(id);
  send('lib:changed');
  try {
    const scan = store.get(id);
    const text = await recognize(scan.pagePaths.map((p) => fs.readFileSync(p)));
    if (fs.existsSync(store.dir(id))) store.update(id, { text });
  } catch (e) {
    send('toast', 'Could not read the text: ' + e.message);
  } finally {
    ocrRunning.delete(id);
    send('lib:changed');
  }
}

function setupIpc() {
  ipcMain.handle('lib:list', () => store.list().map(summary));
  ipcMain.handle('lib:save', async (_e, { pages, name }) => {
    const buffers = pages.map((p) => Buffer.from(p));
    const scan = store.create({ pages: buffers, pdf: await buildPdf(buffers), name });
    exportCopy(scan);
    readText(scan.id);
    return summary(scan);
  });
  ipcMain.handle('lib:rename', (_e, id, name) => {
    const label = String(name).trim().slice(0, 120) || 'Scan';
    renameCopy(store.get(id), label);
    return summary(store.update(id, { name: label }));
  });
  ipcMain.handle('lib:setText', (_e, id, text) => summary(store.update(id, { text: String(text) })));
  ipcMain.handle('lib:readText', (_e, id) => readText(id));
  ipcMain.handle('lib:remove', (_e, id) => {
    try { const s = store.get(id); if (s.exported && fs.existsSync(s.exported)) fs.rmSync(s.exported); } catch { /* already gone */ }
    store.remove(id);
  });
  ipcMain.handle('lib:openScans', () => { fs.mkdirSync(scansDir(), { recursive: true }); return shell.openPath(scansDir()); });
  ipcMain.handle('lib:open', (_e, id) => shell.openPath(store.get(id).pdf));

  ipcMain.handle('export:build', async (_e, id, format) => (await buildExport(store.get(id), format, fs)).map((f) => ({ name: f.name, data: f.data })));
  ipcMain.handle('export:save', async (_e, files) => {
    if (!files.length) return null;
    if (files.length === 1) {
      const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), files[0].name) });
      if (r.canceled || !r.filePath) return null;
      fs.writeFileSync(r.filePath, Buffer.from(files[0].data));
      shell.showItemInFolder(r.filePath);
      return r.filePath;
    }
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: app.getPath('documents') });
    if (r.canceled || !r.filePaths[0]) return null;
    for (const f of files) fs.writeFileSync(path.join(r.filePaths[0], clean(f.name).replace(/\.\.+/g, '.') || 'file'), Buffer.from(f.data));
    shell.openPath(r.filePaths[0]);
    return r.filePaths[0];
  });

  ipcMain.handle('update:get', () => pendingUpdate);
  ipcMain.handle('update:start', () => startUpdate());
  ipcMain.handle('settings:get', () => publicSettings());
  ipcMain.handle('camera:ask', () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('camera') : true));
  ipcMain.handle('settings:set', (_e, patch) => {
    if (patch && ['on', 'off', 'ask'].includes(patch.syncMode)) { settings.syncMode = patch.syncMode; settings.askAfter = 0; }
    if (patch && typeof patch.autoUpdate === 'boolean') { settings.autoUpdate = patch.autoUpdate; autoUpdater.autoDownload = settings.autoUpdate; if (settings.autoUpdate && pendingUpdate) startUpdate(); }
    if (patch && THEME_IDS[patch.theme]) {
      settings.theme = patch.theme;
      const allowed = THEME_IDS[patch.theme];
      settings.variant = allowed.includes(patch.variant) ? patch.variant : (allowed[0] || 'light');
      applyWindowTheme();
    }
    if (patch && patch.themeChosen === true) settings.themeChosen = true;
    if (patch && typeof patch.legacyHttp === 'boolean') { settings.legacyHttp = patch.legacyHttp; server.setAllowLegacy(settings.legacyHttp); }
    saveSettings();
    return publicSettings();
  });

  ipcMain.handle('received:list', () => {
    const dir = server.inboxDir;
    try {
      return fs.readdirSync(dir).filter((n) => !n.endsWith('.part')).map((name) => {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        return st.isFile() ? { name, path: full, size: st.size, at: st.mtimeMs, image: /\.(jpe?g|png|webp|gif)$/i.test(name) ? pathToFileURL(full).href : null } : null;
      }).filter(Boolean).sort((x, y) => y.at - x.at);
    } catch { return []; }
  });
  const dragIcon = () => nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 48, height: 48 });
  // Dragging out of the window: a copy named after the scan, so mail apps attach "Receipt.pdf" and not "scan.pdf".
  ipcMain.on('drag:scan', (e, id) => {
    try {
      const s = store.get(id);
      const dir = path.join(app.getPath('temp'), 'QuickScan-drag');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, (clean(s.name) || 'Scan') + '.pdf');
      fs.copyFileSync(s.pdf, file);
      e.sender.startDrag({ file, icon: dragIcon() });
    } catch { /* nothing to drag */ }
  });
  ipcMain.on('drag:received', (e, name) => {
    const file = path.join(server.inboxDir, path.basename(String(name)));
    if (fs.existsSync(file)) e.sender.startDrag({ file, icon: dragIcon() });
  });

  ipcMain.handle('tx:info', () => ({
    name: os.hostname(), port: server.port, hosts: require('./server').lanAddresses(),
    devices: server.devices.map((d) => ({ id: d.id, name: d.name, pairedAt: d.pairedAt, lastSeen: d.lastSeen, secure: d.secure === true })),
    legacyHttp: settings.legacyHttp,
    outbox: server.listOutbox(), inbox, inboxDir: server.inboxDir,
  }));
  ipcMain.handle('tx:pairing', async () => {
    const p = server.newPairing();
    return { ...p, qr: await QRCode.toDataURL(p.link, { margin: 1, width: 280, color: { dark: '#1B1157', light: '#ffffff' } }) };
  });
  ipcMain.handle('tx:removeDevice', (_e, id) => server.removeDevice(id));
  ipcMain.handle('tx:queueScan', (_e, id) => { const s = store.get(id); return server.queueFile(s.pdf, clean(s.name) + '.pdf'); });
  ipcMain.handle('tx:pickFiles', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
    if (r.canceled) return [];
    return r.filePaths.map((p) => server.queueFile(p));
  });
  ipcMain.handle('tx:queuePaths', (_e, paths) => paths.filter((p) => fs.existsSync(p) && fs.statSync(p).isFile()).map((p) => server.queueFile(p)));
  ipcMain.handle('tx:removeQueued', (_e, id) => server.removeQueued(id));
  ipcMain.handle('tx:openInbox', () => shell.openPath(server.inboxDir));
  ipcMain.handle('tx:show', (_e, file) => { if (file.startsWith(server.inboxDir)) shell.showItemInFolder(file); });
  ipcMain.handle('tx:openFile', (_e, file) => { if (file.startsWith(server.inboxDir)) return shell.openPath(file); });
}

async function askAboutSync(device, pending) {
  if (settings.syncMode !== 'ask' || pending < 1 || asking || Date.now() < settings.askAfter) return;
  asking = true;
  try {
    const options = {
      type: 'question', title: 'QuickScan', buttons: ['Yes, transfer automatically', 'Later', 'No thanks'], defaultId: 0, cancelId: 1,
      message: `${device} has ${pending} new ${pending === 1 ? 'scan' : 'scans'} that ${pending === 1 ? 'is' : 'are'} not on this computer yet.`,
      detail: 'Transfer new scans from your phone to this computer automatically whenever they are on the same Wi-Fi? You can change this any time in Settings.',
      checkboxLabel: "Don't ask me again", checkboxChecked: false, noLink: true,
    };
    const r = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    if (r.response === 0) settings.syncMode = 'on';
    else if (r.checkboxChecked) settings.syncMode = 'off';
    else settings.askAfter = Date.now() + (r.response === 1 ? 3 : 24) * HOURS;
    saveSettings();
    send('tx:event', { type: 'settings' });
  } finally {
    asking = false;
  }
}

async function startServer() {
  server = new TransferServer({
    dataDir: path.join(app.getPath('userData'), 'transfer'),
    inboxDir: path.join(app.getPath('documents'), 'QuickScan', 'Received'),
    pcName: os.hostname(),
  });
  server.syncMode = () => settings.syncMode;
  server.on('sync-status', ({ device, pending }) => askAboutSync(device, pending));
  server.on('received', (item) => {
    inbox.unshift(item);
    send('tx:event', { type: 'received', item });
    send('lib:changed');
    if (item.sync) {
      // One notification for a whole batch of caught-up scans, not one per file.
      syncBatch.count++;
      clearTimeout(syncBatch.timer);
      syncBatch.timer = setTimeout(() => {
        const n = syncBatch.count; syncBatch.count = 0;
        if (Notification.isSupported()) new Notification({ title: 'QuickScan', body: `${n} new ${n === 1 ? 'scan' : 'scans'} received from ${item.from}` }).show();
      }, 2500);
      return;
    }
    if (Notification.isSupported()) new Notification({ title: 'File received', body: `${item.name} from ${item.from}` }).show();
  });
  server.on('delivered', (i) => send('tx:event', { type: 'delivered', ...i }));
  server.on('paired', (d) => send('tx:event', { type: 'paired', name: d.name }));
  server.on('devices', () => send('tx:event', { type: 'devices' }));
  server.on('outbox', () => send('tx:event', { type: 'outbox' }));
  server.allowLegacy = settings.legacyHttp;
  try { await server.start(); } catch (e) { dialog.showErrorBox('QuickScan', 'Could not start the transfer service: ' + e.message); }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 760, minWidth: 900, minHeight: 600, title: 'QuickScan', autoHideMenuBar: true, backgroundColor: THEME_BG[themeKey()] || THEME_BG.night,
    icon: themeIcon(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

// Windows and AppImage builds can replace themselves. Everything else (macOS builds are unsigned, .deb has no updater)
// just learns that a newer release exists and opens its download page.
const canSelfUpdate = process.platform === 'win32' || (process.platform === 'linux' && !!process.env.APPIMAGE);
const RELEASES_PAGE = 'https://github.com/notfuz/QuickScan-Desktop/releases/latest';
const publicSettings = () => ({ ...settings, selfUpdate: canSelfUpdate });
function isNewer(latest, current) {
  const a = String(latest).split('.').map(Number), b = String(current).split('.').map(Number);
  if (a.some(Number.isNaN) || b.some(Number.isNaN)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const x = a[i] || 0, y = b[i] || 0; if (x !== y) return x > y; }
  return false;
}
async function checkReleasePage() {
  try {
    const r = await fetch('https://api.github.com/repos/notfuz/QuickScan-Desktop/releases/latest', { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'QuickScan' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return;
    const j = await r.json();
    const v = String(j.tag_name || '').replace(/^v/, '');
    if (!j.draft && !j.prerelease && isNewer(v, app.getVersion())) { pendingUpdate = { version: v, downloaded: false }; send('update:state', { ...pendingUpdate }); }
  } catch { /* offline or rate limited: try again later */ }
}

let pendingUpdate = null;   // { version, downloaded }
let updating = false;
function installNow() {
  // Silent: no installer window, no questions. The app closes, updates in place and starts again.
  autoUpdater.quitAndInstall(true, true);
}
function startUpdate() {
  if (!canSelfUpdate) { shell.openExternal(RELEASES_PAGE); return; }
  if (!pendingUpdate || updating) return;
  if (pendingUpdate.downloaded) return installNow();
  updating = true;
  send('update:state', { ...pendingUpdate, downloading: true });
  autoUpdater.downloadUpdate().catch(() => { updating = false; send('update:state', { ...pendingUpdate, error: true }); });
}
function setupUpdates() {
  if (!app.isPackaged) return;
  if (!canSelfUpdate) { checkReleasePage(); setInterval(checkReleasePage, 6 * 60 * 60 * 1000); return; }
  autoUpdater.autoDownload = settings.autoUpdate;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.autoRunAppAfterInstall = true;
  autoUpdater.on('error', () => {});
  autoUpdater.on('update-available', (info) => {
    pendingUpdate = { version: info.version, downloaded: false };
    send('update:state', { ...pendingUpdate, downloading: settings.autoUpdate });
  });
  autoUpdater.on('download-progress', (p) => send('update:state', { ...pendingUpdate, downloading: true, percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => {
    updating = false;
    pendingUpdate = { version: info.version, downloaded: true };
    send('update:state', { ...pendingUpdate });
    if (!settings.autoUpdate) return installNow(); // they pressed the update button
    // Automatic updates: nothing to click. It installs quietly the next time QuickScan is closed.
    send('toast', `QuickScan ${info.version} was downloaded. It installs when you close the app.`);
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, 6 * 60 * 60 * 1000);
}

app.whenReady().then(async () => {
  if (!gotLock) return;
  loadSettings();
  store = new Store(path.join(app.getPath('userData'), 'library'));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');
  setupIpc();
  for (const s of store.list()) if (!s.exported) exportCopy(s); // older scans get their copy once
  await startServer();
  createWindow();
  setupUpdates();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
// On macOS closing the window leaves the app running (phones can still send); everywhere else it quits.
app.on('window-all-closed', () => { if (process.platform !== 'darwin') { if (server) server.stop(); app.quit(); } });
