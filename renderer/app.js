'use strict';
const S = window.QSScan;
const FULL = [0, 0, 1, 0, 1, 1, 0, 1];

// ---- small helpers -------------------------------------------------------
const GLYPHS = {
  camera: 'M4,8h3l1.5,-2h7l1.5,2h3a1,1 0 0 1 1,1v9a1,1 0 0 1 -1,1h-16a1,1 0 0 1 -1,-1v-9a1,1 0 0 1 1,-1zM8.5,13.5a3.5,3.5 0 1,0 7,0a3.5,3.5 0 1,0 -7,0',
  library: 'M8,3h9a1,1 0 0 1 1,1v11a1,1 0 0 1 -1,1h-9a1,1 0 0 1 -1,-1v-11a1,1 0 0 1 1,-1zM3.5,7v12a1,1 0 0 0 1,1h10M10,8h5M10,11.5h5',
  transfer: 'M4,8h14l-3,-3M20,16h-14l3,3',
  phone: 'M8,3h8a1,1 0 0 1 1,1v16a1,1 0 0 1 -1,1h-8a1,1 0 0 1 -1,-1v-16a1,1 0 0 1 1,-1zM11,18h2',
  image: 'M4,5h16a1,1 0 0 1 1,1v12a1,1 0 0 1 -1,1h-16a1,1 0 0 1 -1,-1v-12a1,1 0 0 1 1,-1zM7,9.5a1.5,1.5 0 1,0 3,0a1.5,1.5 0 1,0 -3,0M3,17l5,-5l4,4l3,-3l6,6',
  folder: 'M3,7a1,1 0 0 1 1,-1h5l2,2h8a1,1 0 0 1 1,1v9a1,1 0 0 1 -1,1h-15a1,1 0 0 1 -1,-1z',
  share: 'M12,15V4M8,8l4,-4l4,4M5,13v6a1,1 0 0 0 1,1h12a1,1 0 0 0 1,-1v-6',
  trash: 'M5,7h14M10,7V4h4v3M7,7l1,13h8l1,-13M10,11v6M14,11v6',
  pencil: 'M4,20l1,-4l11,-11l3,3l-11,11zM14,7l3,3',
  search: 'M4,10.5a6.5,6.5 0 1,0 13,0a6.5,6.5 0 1,0 -13,0M15.5,15.5l5,5',
  plus: 'M12,5v14M5,12h14',
  check: 'M5,12l5,5l9,-10',
  down: 'M12,4v11M7,11l5,5l5,-5M5,20h14',
  gear: 'M9,12a3,3 0 1,0 6,0a3,3 0 1,0 -6,0M12,3v3M12,18v3M3,12h3M18,12h3M5.6,5.6l2.1,2.1M16.3,16.3l2.1,2.1M5.6,18.4l2.1,-2.1M16.3,7.7l2.1,-2.1',
};
function icon(name, size = 20) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('viewBox', '0 0 24 24'); el.setAttribute('width', size); el.setAttribute('height', size); el.setAttribute('class', 'i');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', GLYPHS[name]); el.appendChild(p);
  return el;
}
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
const $main = () => document.getElementById('main');
let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}
const fmtDate = (ms) => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
const fileUrl = (u) => u;

// ---- state ----------------------------------------------------------------
const MODES = [['single', 'Single'], ['batch', 'Batch'], ['id', 'ID Cards'], ['text', 'Extract Text']];
const state = {
  view: 'library', scans: [], query: '', detailId: null, detailTab: 'pages',
  orient: localStorage.getItem('qs.orient') === 'landscape' ? 'landscape' : 'portrait',
  mode: localStorage.getItem('qs.mode') || 'single', pill: localStorage.getItem('qs.pill') === 'batch', auto: false,
  drafts: [], idPending: [], reviewIndex: 0, tx: null, pairing: null, ocrNote: '',
};
const cam = { stream: null, timer: null, video: null, overlay: null, last: null, steady: 0, armed: true, smooth: null, missed: 0, busy: false };
// Pages are taller than wide, so the camera view is a portrait crop of the webcam frame by default.
// ID cards are wide, so that mode always uses the full landscape frame.
const PORTRAIT = 3 / 4;
const usePortrait = () => state.mode !== 'id' && state.orient === 'portrait';
function cropOf(v) {
  const vw = v.videoWidth, vh = v.videoHeight;
  if (!usePortrait()) return { sx: 0, sy: 0, sw: vw, sh: vh };
  const sw = Math.min(vw, Math.round(vh * PORTRAIT)), sh = Math.min(vh, Math.round(sw / PORTRAIT));
  return { sx: Math.round((vw - sw) / 2), sy: Math.round((vh - sh) / 2), sw, sh };
}
const isBatch = () => state.mode === 'batch' || (state.mode === 'text' && state.pill);

async function refreshScans() { state.scans = await window.qs.list(); }

// ---- navigation -----------------------------------------------------------
function renderNav() {
  const items = [['library', 'Library', 'library'], ['scan', 'Scan', 'camera'], ['transfer', 'Transfer', 'transfer'], ['settings', 'Settings', 'gear']];
  const nav = document.getElementById('nav');
  nav.replaceChildren(
    h('div', { class: 'brand' }, h('div', { class: 'logo' }, 'QS'), h('span', {}, 'QuickScan')),
    ...items.map(([id, label, glyph]) => h('button', { class: 'nav-item' + (state.view === id || (id === 'library' && state.view === 'detail') || (id === 'scan' && state.view === 'review') ? ' active' : ''), onclick: () => go(id) }, icon(glyph), h('span', {}, label))),
    ...[updateButton()].filter(Boolean),
    h('div', { class: 'nav-foot' }, 'No ads. No accounts.'),
  );
}
function updateButton() {
  const u = state.update;
  if (!u || (state.autoUpdate && !u.downloaded)) return null;
  const label = u.error ? 'Update failed. Try again' : u.downloading ? 'Downloading' + (u.percent != null ? ' ' + u.percent + '%' : '...') : u.downloaded ? 'Restart to update' : 'Update to ' + u.version;
  return h('button', { class: 'update-btn', title: 'QuickScan ' + u.version + ' is available', disabled: u.downloading && !u.error, onclick: () => window.qs.startUpdate() }, icon('down'), h('span', {}, label));
}
let navToken = 0;
async function go(view, extra = {}) {
  stopCamera();
  Object.assign(state, extra, { view });
  renderNav();
  // Views load data before they draw. Two quick go() calls (a click plus a background event) used to draw
  // into the same page and show everything twice, so each call builds off-screen and only the latest one is shown.
  const token = ++navToken;
  const main = document.createElement('div');
  let shown = false;
  // Returns false if a newer navigation has taken over. Views that need real layout (the webcam) call it early.
  const reveal = () => {
    if (token !== navToken) return false;
    if (!shown) { shown = true; $main().replaceChildren(...main.childNodes); }
    return true;
  };
  if (view === 'library') await viewLibrary(main);
  else if (view === 'detail') viewDetail(main);
  else if (view === 'scan') await viewScan(main, reveal);
  else if (view === 'review') viewReview(main);
  else if (view === 'transfer') await viewTransfer(main);
  else if (view === 'settings') await viewSettings(main);
  reveal();
}

// ---- library --------------------------------------------------------------
async function viewLibrary(main) {
  await refreshScans();
  const grid = h('div', { class: 'grid' });
  const received = h('div', {});
  const fill = () => {
    const q = state.query.toLowerCase();
    const shown = state.scans.filter((s) => !q || s.name.toLowerCase().includes(q) || s.text.toLowerCase().includes(q));
    grid.replaceChildren(...shown.map((s) => h('div', { class: 'doc', tabindex: '0', draggable: 'true', title: 'Click to open. Drag into an email or folder to copy it.', ondragstart: (e) => { e.preventDefault(); window.qs.dragScan(s.id); }, onclick: () => go('detail', { detailId: s.id, detailTab: 'pages' }) },
      h('img', { class: 'thumb', src: fileUrl(s.urls[0]), alt: '' }),
      h('div', { class: 'meta' }, h('div', { class: 'name' }, s.name), h('div', { class: 'muted' }, fmtDate(s.created) + ' · ' + s.pages + (s.pages === 1 ? ' page' : ' pages'))))));
    if (!shown.length) grid.replaceChildren(h('div', { class: 'empty', style: 'grid-column:1/-1' }, state.scans.length ? 'No matches.' : 'Your scans will appear here. Choose Scan to use a webcam, or import images.'));
  };
  const search = h('input', { type: 'search', placeholder: 'Search names and text', value: state.query, oninput: (e) => { state.query = e.target.value; fill(); } });
  main.append(
    h('div', { class: 'header' }, h('div', {}, h('h1', {}, 'Library'), h('div', { class: 'sub' }, state.scans.length + (state.scans.length === 1 ? ' document' : ' documents'))), h('div', { class: 'grow' }), search,
      h('button', { class: 'btn light', onclick: () => go('scan') }, icon('plus'), 'New scan')),
    h('div', { class: 'page' }, grid, received));
  fill();
  const files = await window.qs.listReceived();
  if (files.length) {
    received.append(
      h('h2', { style: 'margin:22px 0 10px' }, 'Received from phone'),
      h('div', { class: 'list' }, files.map((f) => h('div', { class: 'item', draggable: 'true', title: 'Drag into an email or folder to copy it.', ondragstart: (e) => { e.preventDefault(); window.qs.dragReceived(f.name); } },
        f.image ? h('img', { src: f.image, alt: '', style: 'width:40px;height:40px;object-fit:cover;border-radius:8px' }) : icon('library', 28),
        h('div', { class: 'grow' }, h('div', { class: 'name' }, f.name), h('div', { class: 'muted' }, fmtDate(f.at) + ' · ' + fmtSize(f.size))),
        h('button', { class: 'btn small', onclick: () => window.qs.txOpenFile(f.path) }, 'Open'),
        h('button', { class: 'btn small', onclick: () => window.qs.txShow(f.path) }, 'Show in folder')))));
  }
}

// ---- detail ---------------------------------------------------------------
function viewDetail(main) {
  const scan = state.scans.find((s) => s.id === state.detailId);
  if (!scan) return go('library');
  const textArea = h('textarea', { rows: 14, placeholder: scan.reading ? 'Reading the text...' : 'No text found.', style: 'height:340px' });
  textArea.value = scan.text;
  const menuHost = h('div', { style: 'position:relative' });
  const exportMenu = () => {
    const close = () => menuHost.replaceChildren();
    if (menuHost.firstChild) return close();
    const entry = (label, format) => h('button', { onclick: async () => {
      close();
      try {
        let files = await window.qs.buildExport(scan.id, format.replace('png', 'jpg'));
        if (format === 'png') files = await Promise.all(files.map(toPng));
        const where = await window.qs.saveFiles(files);
        if (where) toast('Saved');
      } catch (e) { toast('Export failed: ' + e.message); }
    } }, label);
    menuHost.append(h('div', { class: 'menu', style: 'top:6px;left:0' }, entry('PDF document', 'pdf'), entry('JPG images', 'jpg'), entry('PNG images', 'png'), entry('Plain text', 'txt'), entry('Word document', 'docx')));
  };
  const rename = h('input', { type: 'text', value: scan.name, style: 'font-weight:700;font-size:16px', onchange: async (e) => { await window.qs.rename(scan.id, e.target.value); await refreshScans(); toast('Renamed'); } });
  const tabs = h('div', { class: 'pill' },
    ['pages', 'text'].map((t) => h('button', { class: state.detailTab === t ? 'on' : '', onclick: () => { state.detailTab = t; go('detail'); } }, t === 'pages' ? 'Pages' : 'Text (OCR)')));
  const body = state.detailTab === 'pages'
    ? h('div', { class: 'pages' }, scan.urls.map((u) => h('img', { src: fileUrl(u), alt: '' })))
    : h('div', { class: 'card' }, textArea,
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { class: 'btn small', onclick: async () => { await navigator.clipboard.writeText(textArea.value); toast('Text copied'); } }, 'Copy all'),
        h('button', { class: 'btn small', onclick: async () => { await window.qs.setText(scan.id, textArea.value); await refreshScans(); toast('Text saved'); } }, 'Save edits'),
        h('button', { class: 'btn small', disabled: scan.reading, onclick: () => { window.qs.readText(scan.id); toast('Reading the text again'); } }, 'Read again'),
        scan.reading ? h('span', { class: 'muted' }, 'Reading the text...') : null));
  main.append(
    h('div', { class: 'header' }, h('button', { class: 'btn light', onclick: () => go('library') }, 'Back'), h('div', { class: 'grow' }), rename),
    h('div', { class: 'page' }, h('div', { class: 'split' },
      h('div', { class: 'list' }, tabs, body),
      h('div', { class: 'card list' },
        h('div', { class: 'muted' }, fmtDate(scan.created) + ' · ' + scan.pages + (scan.pages === 1 ? ' page' : ' pages')),
        h('div', {}, h('button', { class: 'btn', onclick: exportMenu }, icon('share'), 'Export'), menuHost),
        h('button', { class: 'btn', onclick: async () => { await window.qs.txQueueScan(scan.id); toast('Ready for your phone. Open QuickScan on the phone to receive it.'); } }, icon('phone'), 'Send to phone'),
        h('button', { class: 'btn', onclick: () => window.qs.openPdf(scan.id) }, icon('library'), 'Open PDF'),
        h('div', { class: 'dragchip', draggable: 'true', title: 'Drag into an email, chat or folder', ondragstart: (e) => { e.preventDefault(); window.qs.dragScan(scan.id); } }, icon('share'), 'Drag out to attach'),
        h('button', { class: 'btn danger', onclick: async () => { if (confirm('Delete "' + scan.name + '"?')) { await window.qs.remove(scan.id); go('library'); } } }, icon('trash'), 'Delete')))));
}
async function toPng(file) {
  const bitmap = await createImageBitmap(new Blob([file.data], { type: 'image/jpeg' }));
  const c = document.createElement('canvas'); c.width = bitmap.width; c.height = bitmap.height;
  c.getContext('2d').drawImage(bitmap, 0, 0);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  return { name: file.name.replace(/\.jpg$/i, '.png'), data: new Uint8Array(await blob.arrayBuffer()) };
}

// ---- camera ---------------------------------------------------------------
function stopCamera() {
  clearInterval(cam.timer); cam.timer = null;
  if (cam.stream) cam.stream.getTracks().forEach((t) => t.stop());
  cam.stream = null; cam.video = null; cam.overlay = null; cam.smooth = null; cam.last = null;
}
function setMode(mode) { state.mode = mode; localStorage.setItem('qs.mode', mode); state.idPending = []; if (state.view === 'scan') go('scan'); }

async function viewScan(main, reveal) {
  const status = h('div', { class: 'error' });
  const video = h('video', { playsinline: true, muted: true, autoplay: true });
  const overlay = h('canvas');
  const stage = h('div', { class: 'stage' }, video, overlay);
  const hint = h('div', { class: 'hint', style: 'display:none' });
  const wrap = h('div', { class: 'stage-wrap' }, stage, hint);
  const select = h('select', { title: 'Camera', onchange: (e) => { localStorage.setItem('qs.camera', e.target.value); go('scan'); } });
  const shutter = h('button', { class: 'shutter', title: 'Capture (Space)', disabled: true, onclick: () => capture() });
  const fileInput = h('input', { type: 'file', accept: 'image/*', multiple: true, style: 'display:none', onchange: (e) => importImages([...e.target.files]) });
  const count = state.drafts.length;
  const showHint = () => {
    const t = state.mode === 'id' ? (state.idPending.length ? 'Now the back of the card' : 'Front of the card') : '';
    hint.textContent = t; hint.style.display = t ? '' : 'none';
  };
  main.append(
    h('div', { class: 'header' }, h('div', {}, h('h1', {}, 'Scan'), h('div', { class: 'sub' }, 'Use a webcam, or import photos')), h('div', { class: 'grow' }), select),
    h('div', { class: 'page' },
      h('div', { class: 'row' },
        h('div', { class: 'pill' }, MODES.map(([id, label]) => h('button', { class: state.mode === id ? 'on' : '', onclick: () => setMode(id) }, label))),
        state.mode === 'text' ? h('div', { class: 'pill' }, [['Single', false], ['Batch', true]].map(([l, v]) => h('button', { class: state.pill === v ? 'on' : '', onclick: () => { state.pill = v; localStorage.setItem('qs.pill', v ? 'batch' : 'single'); go('scan'); } }, l))) : null,
        state.mode === 'id' ? null : h('div', { class: 'pill', title: 'Shape of the camera view' }, [['portrait', 'Portrait'], ['landscape', 'Landscape']].map(([id, label]) => h('button', { class: state.orient === id ? 'on' : '', onclick: () => { state.orient = id; localStorage.setItem('qs.orient', id); go('scan'); } }, label))),
        h('label', { class: 'row muted' }, h('input', { type: 'checkbox', checked: state.auto, onchange: (e) => { state.auto = e.target.checked; } }), 'Auto capture')),
      wrap, status,
      h('div', { class: 'row', style: 'justify-content:center;gap:24px' },
        h('button', { class: 'btn', onclick: () => fileInput.click() }, icon('image'), 'Import images'),
        shutter,
        h('button', { class: 'btn', disabled: !count, onclick: () => go('review', { reviewIndex: state.drafts.length - 1 }) }, 'Review (' + count + ')'), fileInput)));
  showHint();
  if (!reveal()) return; // the page must be on screen before the camera is sized
  await startCamera({ video, overlay, stage, wrap, select, status, shutter });
}

async function startCamera(ui) {
  const saved = localStorage.getItem('qs.camera');
  const ask = (video) => navigator.mediaDevices.getUserMedia({ video, audio: false });
  try { await window.qs.askCamera(); } catch { /* only macOS needs the system prompt first */ }
  try {
    try {
      cam.stream = await ask({ width: { ideal: 1920 }, height: { ideal: 1080 }, ...(saved ? { deviceId: { exact: saved } } : {}) });
    } catch (e) {
      if (!saved || e.name !== 'OverconstrainedError') throw e;
      localStorage.removeItem('qs.camera');
      cam.stream = await ask({ width: { ideal: 1920 }, height: { ideal: 1080 } });
    }
  } catch (e) {
    ui.status.replaceChildren(
      e.name === 'NotAllowedError' ? 'Windows is blocking the camera. Open Settings, Privacy and security, Camera, and allow desktop apps to use it.'
        : e.name === 'NotFoundError' ? 'No camera found. Plug in a webcam, then ' : 'Could not open the camera: ' + e.message,
      e.name === 'NotFoundError' ? h('button', { class: 'btn small', onclick: () => go('scan') }, 'Retry') : null);
    ui.wrap.replaceChildren(h('div', { class: 'empty', style: 'color:#aaa' }, 'No camera'));
    return;
  }
  if (state.view !== 'scan') { stopCamera(); return; }
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const current = cam.stream.getVideoTracks()[0].getSettings().deviceId;
  ui.select.replaceChildren(...devices.map((d, i) => h('option', { value: d.deviceId, selected: d.deviceId === current }, d.label || 'Camera ' + (i + 1))));
  cam.video = ui.video; cam.overlay = ui.overlay;
  ui.video.srcObject = cam.stream;
  await ui.video.play().catch(() => {});
  const fit = () => {
    const c = ui.video.videoWidth ? cropOf(ui.video) : { sw: 16, sh: 9 };
    const vw = c.sw, vh = c.sh;
    const k = Math.min(ui.wrap.clientWidth / vw, ui.wrap.clientHeight / vh);
    ui.stage.style.width = vw * k + 'px'; ui.stage.style.height = vh * k + 'px';
    ui.overlay.width = Math.round(vw * k); ui.overlay.height = Math.round(vh * k);
  };
  ui.video.addEventListener('loadedmetadata', fit); fit();
  window.addEventListener('resize', fit, { once: true });
  ui.shutter.disabled = false;
  const small = document.createElement('canvas'); const sctx = small.getContext('2d', { willReadFrequently: true });
  cam.steady = 0; cam.armed = true; cam.missed = 0;
  cam.timer = setInterval(() => {
    const v = cam.video;
    if (!v || v.readyState < 2 || !v.videoWidth) return;
    const c = cropOf(v);
    const k = 320 / Math.max(c.sw, c.sh);
    small.width = Math.round(c.sw * k); small.height = Math.round(c.sh * k);
    sctx.drawImage(v, c.sx, c.sy, c.sw, c.sh, 0, 0, small.width, small.height);
    const found = S.detectCorners(sctx.getImageData(0, 0, small.width, small.height));
    const prev = cam.last;
    const still = found && prev && found.every((x, i) => Math.abs(x - prev[i]) < 0.025);
    cam.steady = still ? cam.steady + 1 : 0;
    if (!still) cam.armed = true;
    cam.last = found;
    if (found) {
      cam.missed = 0;
      const old = cam.smooth;
      cam.smooth = !old || found.some((x, i) => Math.abs(x - old[i]) > 0.12) ? found : found.map((x, i) => old[i] + (x - old[i]) * 0.35);
    } else if (++cam.missed > 6) cam.smooth = null;
    drawOutline(cam.overlay, cam.smooth);
    if (state.auto && cam.armed && cam.steady >= 5 && !cam.busy) { cam.armed = false; capture(); }
  }, 180);
}
function drawOutline(canvas, c, keep = false) {
  const g = canvas.getContext('2d');
  if (!keep) g.clearRect(0, 0, canvas.width, canvas.height);
  if (!c) return;
  g.strokeStyle = '#2BD4A8'; g.lineWidth = 4; g.lineJoin = 'round'; g.beginPath();
  for (let i = 0; i < 4; i++) g[i ? 'lineTo' : 'moveTo'](c[i * 2] * canvas.width, c[i * 2 + 1] * canvas.height);
  g.closePath(); g.stroke();
}
function makeDraft(src) {
  return { src, corners: S.detectCorners(src) || FULL.slice(), filter: 'enhance', turns: 0 };
}
function capture() {
  const v = cam.video;
  if (!v || !v.videoWidth || cam.busy) return;
  cam.busy = true;
  const crop = cropOf(v);
  const c = document.createElement('canvas'); c.width = crop.sw; c.height = crop.sh;
  const g = c.getContext('2d'); g.drawImage(v, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.sw, crop.sh);
  const draft = makeDraft(g.getImageData(0, 0, c.width, c.height));
  cam.busy = false;
  gotDrafts([draft]);
}
async function importImages(files) {
  const drafts = [];
  for (const f of files) {
    try {
      const bmp = await createImageBitmap(f);
      const k = Math.min(1, 3000 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      const g = c.getContext('2d'); g.drawImage(bmp, 0, 0, c.width, c.height);
      drafts.push(makeDraft(g.getImageData(0, 0, c.width, c.height)));
    } catch { toast('Could not read ' + f.name); }
  }
  if (drafts.length) gotDrafts(drafts, true);
}
function gotDrafts(added, imported = false) {
  if (state.mode === 'id') {
    const all = state.idPending.concat(added);
    if (all.length >= 2) {
      state.idPending = [];
      state.drafts.push(composeId(all[0], all[1]));
      go('review', { reviewIndex: state.drafts.length - 1 });
    } else { state.idPending = all; go('scan'); }
    return;
  }
  state.drafts.push(...added);
  if (!isBatch() || imported) go('review', { reviewIndex: state.drafts.length - 1 });
  else go('scan');
}

// ---- review ---------------------------------------------------------------
function finalize(d, maxSide) {
  return S.rotate(S.applyFilter(S.warp(d.src, d.corners, maxSide), d.filter), d.turns);
}
function toCanvas(img) {
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}
function composeId(front, back) {
  const w = 1240, h2 = 1754;
  const sheet = document.createElement('canvas'); sheet.width = w; sheet.height = h2;
  const g = sheet.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h2);
  [front, back].forEach((d, i) => {
    const card = toCanvas(finalize(d, 1400));
    const k = Math.min(900 / card.width, 600 / card.height);
    const cw = card.width * k, ch = card.height * k, cy = i ? 1230 : 520;
    g.drawImage(card, w / 2 - cw / 2, cy - ch / 2, cw, ch);
  });
  return { src: g.getImageData(0, 0, w, h2), corners: FULL.slice(), filter: 'original', turns: 0 };
}
function viewReview(main) {
  if (!state.drafts.length) return go('scan');
  state.reviewIndex = Math.max(0, Math.min(state.reviewIndex, state.drafts.length - 1));
  const i = state.reviewIndex, d = state.drafts[i];
  const source = h('canvas'); const preview = h('canvas');
  const scale = Math.min(1, 560 / Math.max(d.src.width, d.src.height));
  source.width = Math.round(d.src.width * scale); source.height = Math.round(d.src.height * scale);
  const srcCanvas = toCanvas(d.src);
  const drawSource = () => {
    const g = source.getContext('2d');
    g.clearRect(0, 0, source.width, source.height); g.drawImage(srcCanvas, 0, 0, source.width, source.height);
    drawOutline(source, d.corners, true);
    g.fillStyle = '#2BD4A8';
    for (let n = 0; n < 4; n++) { g.beginPath(); g.arc(d.corners[n * 2] * source.width, d.corners[n * 2 + 1] * source.height, 9, 0, 7); g.fill(); }
  };
  let queued = 0;
  const drawPreview = () => {
    clearTimeout(queued);
    queued = setTimeout(() => {
      const img = finalize(d, 900);
      preview.width = img.width; preview.height = img.height;
      preview.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    }, 30);
  };
  let active = -1;
  source.addEventListener('pointerdown', (e) => {
    const r = source.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    let best = 0, bestD = 9;
    for (let n = 0; n < 4; n++) { const dd = Math.hypot(d.corners[n * 2] - x, d.corners[n * 2 + 1] - y); if (dd < bestD) { bestD = dd; best = n; } }
    active = best; source.setPointerCapture(e.pointerId);
  });
  source.addEventListener('pointermove', (e) => {
    if (active < 0) return;
    const r = source.getBoundingClientRect();
    d.corners[active * 2] = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    d.corners[active * 2 + 1] = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    drawSource();
  });
  const release = () => { if (active >= 0) { active = -1; drawPreview(); } };
  source.addEventListener('pointerup', release); source.addEventListener('pointercancel', release);

  const filters = [['original', 'Original'], ['enhance', 'Enhance'], ['grey', 'Grey'], ['bw', 'Black and white']];
  const saveBtn = h('button', { class: 'btn primary', onclick: save }, icon('check'), 'Save');
  async function save() {
    saveBtn.disabled = true; saveBtn.lastChild.textContent = 'Saving...';
    try {
      const pages = [];
      for (const dr of state.drafts) {
        const c = toCanvas(finalize(dr, 2200));
        const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
        pages.push(new Uint8Array(await blob.arrayBuffer()));
      }
      const scan = await window.qs.save({ pages });
      const wantText = state.mode === 'text';
      state.drafts = []; state.idPending = [];
      toast('Saved. Reading the text...');
      await refreshScans();
      go('detail', { detailId: scan.id, detailTab: wantText ? 'text' : 'pages' });
    } catch (e) { toast('Could not save: ' + e.message); saveBtn.disabled = false; saveBtn.lastChild.textContent = 'Save'; }
  }
  main.append(
    h('div', { class: 'header' }, h('div', {}, h('h1', {}, 'Review'), h('div', { class: 'sub' }, 'Page ' + (i + 1) + ' of ' + state.drafts.length)), h('div', { class: 'grow' }),
      h('button', { class: 'btn light', disabled: i === 0, onclick: () => go('review', { reviewIndex: i - 1 }) }, 'Previous'),
      h('button', { class: 'btn light', disabled: i === state.drafts.length - 1, onclick: () => go('review', { reviewIndex: i + 1 }) }, 'Next')),
    h('div', { class: 'page' },
      h('div', { class: 'muted' }, 'Drag the green corners on the left to crop. The result is on the right.'),
      h('div', { class: 'review' }, h('div', { class: 'pane' }, source), h('div', { class: 'pane' }, preview)),
      h('div', { class: 'row' }, filters.map(([id, label]) => h('button', { class: 'chip' + (d.filter === id ? ' on' : ''), onclick: () => go('review', { reviewIndex: i }, (d.filter = id)) }, label)),
        h('button', { class: 'btn small', onclick: () => { d.turns = (d.turns + 1) % 4; go('review', { reviewIndex: i }); } }, 'Rotate'),
        h('button', { class: 'btn small', onclick: () => { d.corners = FULL.slice(); go('review', { reviewIndex: i }); } }, 'No crop'),
        h('button', { class: 'btn small danger', onclick: () => { state.drafts.splice(i, 1); go(state.drafts.length ? 'review' : 'scan', { reviewIndex: Math.max(0, i - 1) }); } }, 'Remove'),
        h('button', { class: 'btn small', onclick: () => go('scan') }, icon('plus', 16), 'Add page'),
        h('div', { class: 'grow', style: 'flex:1' }), saveBtn)));
  drawSource(); drawPreview();
}

// ---- transfer -------------------------------------------------------------
async function viewSettings(main) {
  const s = await window.qs.getSettings();
  const select = h('select', { onchange: async (e) => { await window.qs.setSettings({ syncMode: e.target.value }); toast('Saved'); } },
    h('option', { value: 'ask', selected: s.syncMode === 'ask' }, 'Ask me when new scans are waiting'),
    h('option', { value: 'on', selected: s.syncMode === 'on' }, 'Transfer them automatically'),
    h('option', { value: 'off', selected: s.syncMode === 'off' }, 'Never transfer automatically'));
  main.append(
    h('div', { class: 'header' }, h('div', {}, h('h1', {}, 'Settings'), h('div', { class: 'sub' }, 'Preferences for this computer'))),
    h('div', { class: 'card list' },
      h('h2', {}, 'New scans from your phone'),
      h('div', { class: 'muted' }, 'When your phone is paired and on the same Wi-Fi, scans made since pairing can be copied to this computer automatically. The phone only sends while QuickScan is open on it.'),
      select,
      h('div', { class: 'muted' }, 'Received files go to Documents, QuickScan, Received. Your scans are also saved as PDFs in Documents, QuickScan, Scans.'),
      h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => window.qs.txOpenInbox() }, 'Open received folder'), h('button', { class: 'btn small', onclick: () => window.qs.openScans() }, 'Open scans folder'))),
    h('div', { class: 'card list', style: 'margin-top:14px' },
      h('h2', {}, 'Appearance'),
      h('div', { class: 'muted' }, 'Current theme: ', h('b', {}, (qsLooks().find((l) => l.theme === state.look.theme && l.variant === state.look.variant) || {}).name || 'Night'), '. Classic keeps the original look and has a Light and a Dark version that you choose yourself.'),
      h('div', {}, h('button', { class: 'btn small', onclick: () => showPicker({ cancellable: true }) }, 'Change theme'))),
    h('div', { class: 'card list', style: 'margin-top:14px' },
      h('h2', {}, 'Phone connections'),
      h('div', { class: 'muted' }, 'Transfers to and from your phone are encrypted, and the phone only trusts this computer. Older versions of the phone app cannot encrypt. Allowing them keeps them working, but whatever they send can be read by others on your Wi-Fi.'),
      h('label', { style: 'display:flex;gap:10px;align-items:center;cursor:pointer' },
        h('input', { type: 'checkbox', checked: s.legacyHttp !== false, onchange: async (e) => { const next = await window.qs.setSettings({ legacyHttp: e.target.checked }); toast(next.legacyHttp ? 'Older phone apps are allowed' : 'Only encrypted connections are accepted'); } }),
        'Allow older phone apps that cannot encrypt (turn this off once your phone is updated)')),
    s.selfUpdate === false
      ? h('div', { class: 'card list', style: 'margin-top:14px' },
        h('h2', {}, 'Updates'),
        h('div', { class: 'muted' }, 'On this system QuickScan tells you when a new version is out, then opens its download page. It does not install updates by itself.'))
      : h('div', { class: 'card list', style: 'margin-top:14px' },
      h('h2', {}, 'Updates'),
      h('label', { style: 'display:flex;gap:10px;align-items:center;cursor:pointer' },
        h('input', { type: 'checkbox', checked: s.autoUpdate, onchange: async (e) => { const next = await window.qs.setSettings({ autoUpdate: e.target.checked }); state.autoUpdate = next.autoUpdate && next.selfUpdate !== false; renderNav(); toast(next.autoUpdate ? 'Updates will download automatically' : 'You will see an update button when a new version is out'); } }),
        'Download and install updates automatically'),
      h('div', { class: 'muted' }, 'Updates download in the background and install quietly when you close QuickScan, with no setup window. When this is off, an Update button appears at the bottom of the sidebar instead.')));
}

async function viewTransfer(main) {
  state.tx = await window.qs.txInfo();
  const tx = state.tx;
  const pairBox = h('div', { class: 'card', style: 'display:flex;gap:20px;align-items:center;flex-wrap:wrap' });
  const showPairing = async () => {
    const p = await window.qs.txPairing();
    state.pairing = p;
    const host = p.hosts[0] || 'unknown';
    pairBox.replaceChildren(
      h('img', { class: 'qr', src: p.qr, alt: 'Pairing QR code' }),
      h('div', { class: 'list' },
        h('h2', {}, 'Pair your phone'),
        h('div', { class: 'muted' }, 'Open QuickScan on your phone, go to More, then Computer, and scan this code.'),
        h('div', { class: 'muted' }, 'Or type this address and code in the app:'),
        h('div', {}, h('b', {}, host + ':' + p.port)),
        h('div', { class: 'code' }, p.code),
        p.fingerprintShort ? h('div', { class: 'muted' }, 'When typing by hand, your phone shows a fingerprint. It must match this one: ', h('b', {}, p.fingerprintShort)) : null,
        h('div', { class: 'muted' }, 'Both devices must be on the same Wi-Fi. The code works once and expires in 5 minutes.'),
        h('div', {}, h('button', { class: 'btn small', onclick: showPairing }, 'New code'))));
  };
  pairBox.replaceChildren(h('div', { class: 'list' }, h('h2', {}, 'Pair a phone'), h('div', { class: 'muted' }, 'Connect over your Wi-Fi to send files both ways.'), h('div', {}, h('button', { class: 'btn primary', onclick: showPairing }, icon('phone'), 'Show pairing code'))));

  const devices = h('div', { class: 'list' }, tx.devices.length ? tx.devices.map((d) => h('div', { class: 'item' }, icon('phone'),
    h('div', { class: 'grow' }, h('div', { class: 'name' }, d.name), h('div', { class: 'muted' }, 'Paired ' + fmtDate(d.pairedAt) + (d.secure ? ' · Encrypted' : ' · Not encrypted (older app, update the phone and pair again)'))),
    h('button', { class: 'btn small danger', onclick: async () => { await window.qs.txRemoveDevice(d.id); go('transfer'); } }, 'Remove'))) : h('div', { class: 'muted' }, 'No paired phones yet.'));

  const queue = h('div', { class: 'list' }, tx.outbox.length ? tx.outbox.map((f) => h('div', { class: 'item' }, icon('share'),
    h('div', { class: 'grow' }, h('div', { class: 'name' }, f.name), h('div', { class: 'muted' }, fmtSize(f.size) + ' · waiting for the phone')),
    h('button', { class: 'btn small', onclick: async () => { await window.qs.txRemoveQueued(f.id); go('transfer'); } }, 'Cancel'))) : h('div', { class: 'muted' }, 'Nothing waiting.'));

  const inbox = h('div', { class: 'list' }, tx.inbox.length ? tx.inbox.map((f) => h('div', { class: 'item' }, icon('folder'),
    h('div', { class: 'grow' }, h('div', { class: 'name' }, f.name), h('div', { class: 'muted' }, fmtSize(f.size) + ' · from ' + f.from + ' · ' + fmtDate(f.at))),
    h('button', { class: 'btn small', onclick: () => window.qs.txOpenFile(f.path) }, 'Open'),
    h('button', { class: 'btn small', onclick: () => window.qs.txShow(f.path) }, 'Show'))) : h('div', { class: 'muted' }, 'Files your phone sends will appear here.'));

  const drop = h('div', { class: 'drop' }, 'Drop files here to send them to your phone, or ',
    h('button', { class: 'btn small', onclick: async () => { const r = await window.qs.txPickFiles(); if (r.length) { toast(r.length + ' file(s) ready for the phone'); go('transfer'); } } }, 'Choose files'));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async (e) => {
    e.preventDefault(); drop.classList.remove('over');
    const paths = [...e.dataTransfer.files].map((f) => window.qs.pathFor(f)).filter(Boolean);
    const r = await window.qs.txQueuePaths(paths);
    if (r.length) { toast(r.length + ' file(s) ready for the phone'); go('transfer'); }
  });

  main.append(
    h('div', { class: 'header' }, h('div', {}, h('h1', {}, 'Transfer'), h('div', { class: 'sub' }, tx.name + (tx.hosts[0] ? ' · ' + tx.hosts[0] + ':' + tx.port : ' · no network found'))), h('div', { class: 'grow' }),
      h('button', { class: 'btn light', onclick: () => window.qs.txOpenInbox() }, icon('folder'), 'Open received folder')),
    h('div', { class: 'page' }, pairBox,
      h('div', { class: 'split' },
        h('div', { class: 'list' }, h('h2', {}, 'Send to phone'), drop, queue, h('h2', { style: 'margin-top:10px' }, 'Received from phone'), inbox),
        h('div', { class: 'list' }, h('h2', {}, 'Paired phones'), devices,
          h('div', { class: 'muted' }, 'Transfers use your local network only and are encrypted when the phone app is up to date. Windows may ask to allow QuickScan through the firewall the first time: allow it on private networks.')))));
}

// ---- start ----------------------------------------------------------------
state.autoUpdate = true;
state.look = qsNormalize(document.documentElement.dataset.theme, document.documentElement.dataset.variant);
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && state.view === 'scan' && !['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(document.activeElement.tagName)) { e.preventDefault(); capture(); }
});
window.qs.on('toast', toast);
window.qs.on('update:state', (u) => { state.update = u; renderNav(); });
window.qs.on('lib:changed', async () => {
  await refreshScans();
  if (state.view === 'library' || state.view === 'detail') go(state.view);
});
window.qs.on('tx:event', (ev) => {
  if (ev.type === 'settings') { if (state.view === 'settings') go('settings'); return; }
  if (ev.type === 'received' && ev.item.sync) { if (state.view === 'transfer') go('transfer'); return; }
  if (ev.type === 'received') toast('Received ' + ev.item.name + ' from ' + ev.item.from);
  else if (ev.type === 'paired') toast(ev.name + ' is now paired');
  else if (ev.type === 'delivered') toast(ev.name + ' reached ' + ev.to);
  if (state.view === 'transfer') go('transfer');
});

// Theme picker: each choice is a live preview built from the real nav, header, button, chip and library-card styles.
function lookPreview(look) {
  const box = h('div', { class: 'pv' },
    h('div', { class: 'pv-nav' },
      h('div', { class: 'brand' }, h('div', { class: 'logo' }, 'QS')),
      h('div', { class: 'nav-item active' }, icon('library'), h('span', {}, 'Library')),
      h('div', { class: 'nav-item' }, icon('camera'), h('span', {}, 'Scan')),
      h('div', { class: 'nav-item' }, icon('gear'), h('span', {}, 'Settings'))),
    h('div', { class: 'pv-main' },
      h('div', { class: 'header' }, h('h1', {}, 'Library')),
      h('div', { class: 'pv-body' },
        h('div', { class: 'pv-row' }, h('span', { class: 'btn primary' }, icon('camera', 14), 'Scan'), h('span', { class: 'btn' }, 'Share')),
        h('div', { class: 'pv-row' },
          h('div', { class: 'doc' }, h('div', { class: 'thumb' }), h('div', { class: 'meta' }, 'Receipt')),
          h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
            h('span', { class: 'chip on' }, 'All'),
            h('span', { class: 'chip' }, 'PDF'))),
      )));
  qsSet(box, look.theme, look.variant);
  return box;
}
function showPicker({ cancellable = false } = {}) {
  if (document.getElementById('picker')) return;
  const before = state.look;
  let chosen = qsLooks().find((l) => l.theme === before.theme && l.variant === before.variant) || qsLooks()[0];
  // Themes style everything below the element that carries them, so a Night page behind would restyle the Classic
  // previews. While the picker is open the page is set to a neutral look, and only the heading and buttons wear
  // the chosen theme. The real look is applied when the choice is confirmed.
  qsSet(document.documentElement, 'classic', 'light');
  const root = h('div', { class: 'picker', id: 'picker', role: 'dialog', 'aria-label': 'Choose a theme' });
  const probe = h('div');
  const close = (look) => { root.remove(); state.look = qsApply(look.theme, look.variant); };
  const render = () => {
    qsSet(probe, chosen.theme, chosen.variant); root.append(probe);
    const cs = getComputedStyle(probe);
    for (const v of ['--bg', '--surface', '--surface2', '--text', '--muted', '--primary', '--primary-soft', '--border']) root.style.setProperty(v, cs.getPropertyValue(v));
    probe.remove();
    const head = h('div', { class: 'pk-head' }, h('h1', { style: 'text-align:center' }, cancellable ? 'Change theme' : 'Pick your look'),
      h('div', { class: 'sub' }, 'You can change this any time in Settings.'));
    const foot = h('div', { class: 'foot' },
      cancellable ? h('button', { class: 'btn', onclick: () => close(before) }, 'Cancel') : null,
      h('button', { class: 'btn primary', onclick: async () => {
        await window.qs.setSettings({ theme: chosen.theme, variant: chosen.variant, themeChosen: true });
        close(chosen); if (state.view === 'settings') go('settings');
      } }, 'Use ' + chosen.name));
    qsSet(head, chosen.theme, chosen.variant); qsSet(foot, chosen.theme, chosen.variant);
    root.replaceChildren(head,
      h('div', { class: 'themes', role: 'radiogroup' }, qsLooks().map((l) => {
        const on = l.theme === chosen.theme && l.variant === chosen.variant;
        return h('button', { class: 'theme-opt', role: 'radio', 'aria-checked': on ? 'true' : 'false', onclick: () => { chosen = l; render(); root.querySelector('[aria-checked="true"]').focus(); } },
          lookPreview(l),
          h('div', { class: 'name' }, h('img', { src: '../build/icons/' + qsIconKey(l.theme, l.variant) + '.png', alt: '' }), l.name, h('span', { class: 'tick' }, icon('check', 18))),
          h('div', { class: 'muted' }, l.blurb));
      })), foot);
  };
  document.body.append(root);   // in the page before the first render, so the probe's colours can be read
  render();
  root.querySelector('[aria-checked="true"]').focus();
}

async function boot() {
  let s = {};
  try { s = await window.qs.getSettings(); } catch { /* run with defaults */ }
  state.autoUpdate = s.autoUpdate !== false && s.selfUpdate !== false;
  // Before the picker has been used, people who had picked Night in the old dropdown stay on Night.
  let theme = s.theme, variant = s.variant;
  if (!s.themeChosen) {
    let oldNight = false; try { oldNight = localStorage.getItem('qs.theme') === 'night' && localStorage.getItem('qs.variant') === null; } catch { /* storage blocked */ }
    if (oldNight) { theme = 'night'; variant = null; }
  }
  state.look = qsApply(theme, variant);
  go('library');
  if (!s.themeChosen) showPicker();
  try { const u = await window.qs.getUpdate(); if (u) { state.update = u; renderNav(); } } catch { /* no update info */ }
}
boot();
