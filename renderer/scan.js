// Image processing for QuickScan Desktop. Works on { width, height, data } pixel buffers
// (browser ImageData or plain objects), so it can be tested without a browser.
(function (root) {
  'use strict';

  const gray = (img) => {
    const g = new Uint8Array(img.width * img.height);
    for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = (img.data[p] * 77 + img.data[p + 1] * 150 + img.data[p + 2] * 29) >> 8;
    return g;
  };

  /** Box-filter shrink so the longest side is at most `max`. */
  function shrink(img, max) {
    const s = Math.min(1, max / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * s));
    const h = Math.max(1, Math.round(img.height * s));
    if (s === 1) return { width: w, height: h, data: img.data, scale: 1 };
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor((y * img.height) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.height) / h));
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor((x * img.width) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.width) / w));
        let r = 0, g = 0, b = 0, n = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
          const p = (yy * img.width + xx) * 4; r += img.data[p]; g += img.data[p + 1]; b += img.data[p + 2]; n++;
        }
        const o = (y * w + x) * 4;
        data[o] = r / n; data[o + 1] = g / n; data[o + 2] = b / n; data[o + 3] = 255;
      }
    }
    return { width: w, height: h, data, scale: s };
  }

  function blur(g, w, h) {
    const out = new Uint8Array(g.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let sum = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) { sum += g[yy * w + xx]; n++; }
      }
      out[y * w + x] = sum / n;
    }
    return out;
  }

  function otsu(g) {
    const hist = new Array(256).fill(0);
    for (const v of g) hist[v]++;
    let total = g.length, sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let wB = 0, sumB = 0, best = 0, threshold = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; threshold = t; }
    }
    return threshold;
  }

  /** Largest connected blob of mask pixels, with its outline points and area. */
  function largestBlob(mask, w, h) {
    const label = new Int32Array(w * h);
    let bestArea = 0, best = null, id = 0;
    const stack = new Int32Array(w * h);
    for (let start = 0; start < mask.length; start++) {
      if (!mask[start] || label[start]) continue;
      id++;
      let sp = 0, area = 0;
      const left = new Int32Array(h).fill(w), right = new Int32Array(h).fill(-1);
      stack[sp++] = start; label[start] = id;
      while (sp) {
        const i = stack[--sp];
        const x = i % w, y = (i / w) | 0;
        area++;
        if (x < left[y]) left[y] = x;
        if (x > right[y]) right[y] = x;
        if (x > 0 && mask[i - 1] && !label[i - 1]) { label[i - 1] = id; stack[sp++] = i - 1; }
        if (x < w - 1 && mask[i + 1] && !label[i + 1]) { label[i + 1] = id; stack[sp++] = i + 1; }
        if (y > 0 && mask[i - w] && !label[i - w]) { label[i - w] = id; stack[sp++] = i - w; }
        if (y < h - 1 && mask[i + w] && !label[i + w]) { label[i + w] = id; stack[sp++] = i + w; }
      }
      if (area > bestArea) {
        bestArea = area;
        const points = [];
        for (let y = 0; y < h; y++) if (right[y] >= 0) { points.push({ x: left[y], y }); points.push({ x: right[y] + 1, y: y + 1 }); }
        best = { points, area };
      }
    }
    return best;
  }

  function convexHull(points) {
    const pts = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const build = (list) => {
      const out = [];
      for (const p of list) {
        while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
        out.push(p);
      }
      out.pop();
      return out;
    };
    return build(pts).concat(build(pts.slice().reverse()));
  }

  /** The four hull points that enclose the most area, in clockwise order from the top left. */
  function bestQuad(hull) {
    const area4 = (q) => quadArea(q);
    const extremes = [(p) => p.x + p.y, (p) => p.x - p.y, (p) => -(p.x + p.y), (p) => p.y - p.x];
    let idx = extremes.map((f) => { let b = 0; hull.forEach((p, i) => { if (f(p) > f(hull[b])) b = i; }); return b; });
    if (new Set(idx).size < 4) return null;
    for (let round = 0; round < 6; round++) {
      let changed = false;
      for (let k = 0; k < 4; k++) {
        let bestI = idx[k], bestA = area4(idx.map((i) => hull[i]));
        for (let i = 0; i < hull.length; i++) {
          if (idx.includes(i)) continue;
          const trial = idx.slice(); trial[k] = i;
          const a = area4(trial.map((j) => hull[j]));
          if (a > bestA) { bestA = a; bestI = i; }
        }
        if (bestI !== idx[k]) { idx[k] = bestI; changed = true; }
      }
      if (!changed) break;
    }
    const q = idx.map((i) => hull[i]);
    const c = { x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, y: (q[0].y + q[1].y + q[2].y + q[3].y) / 4 };
    q.sort((a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x)); // clockwise on screen
    let first = 0;
    q.forEach((p, i) => { if (p.x + p.y < q[first].x + q[first].y) first = i; });
    return q.slice(first).concat(q.slice(0, first));
  }

  const quadArea = (p) => {
    let s = 0;
    for (let i = 0; i < 4; i++) { const a = p[i], b = p[(i + 1) % 4]; s += a.x * b.y - b.x * a.y; }
    return Math.abs(s) / 2;
  };
  const convex = (p) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = p[i], b = p[(i + 1) % 4], c = p[(i + 2) % 4];
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (cross !== 0) { if (sign && Math.sign(cross) !== sign) return false; sign = Math.sign(cross); }
    }
    return true;
  };

  /**
   * Finds a page-like four-sided shape. Returns [x0,y0,...] in 0..1 ordered
   * top-left, top-right, bottom-right, bottom-left, or null.
   */
  function detectCorners(img) {
    const small = shrink(img, 320);
    const w = small.width, h = small.height;
    const g = blur(gray(small), w, h);
    const t = otsu(g);
    const frame = w * h;
    for (const bright of [true, false]) {
      const mask = new Uint8Array(frame);
      for (let i = 0; i < frame; i++) mask[i] = (bright ? g[i] > t : g[i] <= t) ? 1 : 0;
      const blob = largestBlob(mask, w, h);
      if (!blob || blob.area < frame * 0.12 || blob.area > frame * 0.97) continue;
      const pts = bestQuad(convexHull(blob.points));
      if (!pts) continue;
      const q = quadArea(pts);
      if (!convex(pts) || blob.area / q < 0.8 || q > frame * 0.985) continue;
      // pull the corners in a hair so desk pixels at the edge do not leak into the page
      const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4, cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
      return pts.flatMap((p) => { const d = Math.hypot(p.x - cx, p.y - cy) || 1, k = 1.2 / d; return [(p.x + (cx - p.x) * k) / w, (p.y + (cy - p.y) * k) / h]; });
    }
    return null;
  }

  /** Estimates true width / height of a photographed rectangle. */
  function trueRatio(p, cx, cy) {
    const pt = (i) => [p[i * 2] - cx, p[i * 2 + 1] - cy, 1];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const m1 = pt(0), m2 = pt(1), m3 = pt(3), m4 = pt(2);
    const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
    const k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
    const n2 = m2.map((v, i) => k2 * v - m1[i]);
    const n3 = m3.map((v, i) => k3 * v - m1[i]);
    const typical = Math.pow(1.55 * Math.max(cx, cy), 2);
    const solved = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
    const f2 = Number.isFinite(solved) && solved > typical / 4 && solved < typical * 4 ? solved : typical;
    const len = (n) => Math.sqrt((n[0] * n[0] + n[1] * n[1]) / f2 + n[2] * n[2]);
    const r = len(n2) / len(n3);
    return Number.isFinite(r) ? r : null;
  }

  /** Solves the 3x3 homography taking points a[i] to b[i]. */
  function homography(a, b) {
    const m = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = a[i], [u, v] = b[i];
      m.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
      m.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    }
    for (let c = 0; c < 8; c++) {
      let p = c;
      for (let r = c + 1; r < 8; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
      [m[c], m[p]] = [m[p], m[c]];
      for (let r = 0; r < 8; r++) {
        if (r === c) continue;
        const f = m[r][c] / m[c][c];
        for (let k = c; k < 9; k++) m[r][k] -= f * m[c][k];
      }
    }
    const s = m.map((row, i) => row[8] / row[i]);
    return [s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7], 1];
  }

  /** Straightens the area inside the corners (0..1) into a flat rectangle. */
  function warp(img, corners, maxSide) {
    const p = corners.map((v, i) => v * (i % 2 === 0 ? img.width : img.height));
    const side = (a, b) => Math.hypot(p[a * 2] - p[b * 2], p[a * 2 + 1] - p[b * 2 + 1]);
    let width = Math.max(side(0, 1), side(3, 2));
    let height = Math.max(side(0, 3), side(1, 2));
    const ratio = trueRatio(p, img.width / 2, img.height / 2);
    if (ratio && ratio / (width / height) > 0.35 && ratio / (width / height) < 2.8) {
      if (ratio > width / height) width = height * ratio; else height = width / ratio;
    }
    const shrinkBy = Math.min(1, maxSide / Math.max(width, height));
    const w = Math.max(1, Math.round(width * shrinkBy)), h = Math.max(1, Math.round(height * shrinkBy));
    const H = homography([[0, 0], [w, 0], [w, h], [0, h]], [[p[0], p[1]], [p[2], p[3]], [p[4], p[5]], [p[6], p[7]]]);
    const out = new Uint8ClampedArray(w * h * 4);
    const sw = img.width, sh = img.height, src = img.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const d = H[6] * x + H[7] * y + 1;
      const sx = (H[0] * x + H[1] * y + H[2]) / d, sy = (H[3] * x + H[4] * y + H[5]) / d;
      const o = (y * w + x) * 4;
      if (sx < -0.5 || sy < -0.5 || sx > sw - 0.5 || sy > sh - 0.5) { out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 255; continue; }
      const x0 = Math.max(0, Math.min(sw - 2, Math.floor(sx))), y0 = Math.max(0, Math.min(sh - 2, Math.floor(sy)));
      const fx = Math.min(1, Math.max(0, sx - x0)), fy = Math.min(1, Math.max(0, sy - y0));
      const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
      for (let c = 0; c < 3; c++) {
        out[o + c] = (src[i00 + c] * (1 - fx) + src[i10 + c] * fx) * (1 - fy) + (src[i01 + c] * (1 - fx) + src[i11 + c] * fx) * fy;
      }
      out[o + 3] = 255;
    }
    return { width: w, height: h, data: out };
  }

  /** filter: 'original' | 'enhance' | 'grey' | 'bw'. Returns a new image. */
  function applyFilter(img, filter) {
    const w = img.width, h = img.height;
    const out = new Uint8ClampedArray(img.data);
    if (filter === 'enhance') {
      for (let i = 0; i < out.length; i += 4) for (let c = 0; c < 3; c++) out[i + c] = out[i + c] * 1.3 - 20;
    } else if (filter === 'grey') {
      const g = gray(img);
      for (let i = 0, p = 0; i < g.length; i++, p += 4) out[p] = out[p + 1] = out[p + 2] = g[i];
    } else if (filter === 'bw') {
      const g = gray(img);
      const stride = w + 1;
      const integral = new Float64Array(stride * (h + 1));
      for (let y = 0; y < h; y++) {
        let row = 0;
        for (let x = 0; x < w; x++) { row += g[y * w + x]; integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + row; }
      }
      const r = Math.max(8, Math.round(Math.max(w, h) / 40));
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
        const sum = integral[y1 * stride + x1] - integral[y0 * stride + x1] - integral[y1 * stride + x0] + integral[y0 * stride + x0];
        const mean = sum / ((x1 - x0) * (y1 - y0));
        const v = g[y * w + x] > mean - 10 ? 255 : 0;
        const p = (y * w + x) * 4;
        out[p] = out[p + 1] = out[p + 2] = v;
      }
    }
    return { width: w, height: h, data: out };
  }

  /** Quarter turns clockwise. */
  function rotate(img, turns) {
    turns = ((turns % 4) + 4) % 4;
    if (!turns) return img;
    const w = img.width, h = img.height;
    const nw = turns % 2 ? h : w, nh = turns % 2 ? w : h;
    const out = new Uint8ClampedArray(nw * nh * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let nx, ny;
      if (turns === 1) { nx = h - 1 - y; ny = x; } else if (turns === 2) { nx = w - 1 - x; ny = h - 1 - y; } else { nx = y; ny = w - 1 - x; }
      const s = (y * w + x) * 4, d = (ny * nw + nx) * 4;
      out[d] = img.data[s]; out[d + 1] = img.data[s + 1]; out[d + 2] = img.data[s + 2]; out[d + 3] = 255;
    }
    return { width: nw, height: nh, data: out };
  }

  const api = { shrink, detectCorners, warp, applyFilter, rotate, trueRatio, homography };
  root.QSScan = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
