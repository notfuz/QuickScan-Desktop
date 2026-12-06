'use strict';
const assert = require('assert');
const S = require('../renderer/scan.js');

// Simulated pinhole camera looking at an A4 sheet lying on a dark desk.
function photo({ tx, ty, tz, W = 960, H = 720, f = 900, dist = 420, paper = 255, desk = 45 }) {
  const [a, b, c] = [tx, ty, tz].map((d) => (d * Math.PI) / 180);
  const Rx = [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
  const Ry = [[Math.cos(b), 0, Math.sin(b)], [0, 1, 0], [-Math.sin(b), 0, Math.cos(b)]];
  const Rz = [[Math.cos(c), -Math.sin(c), 0], [Math.sin(c), Math.cos(c), 0], [0, 0, 1]];
  const mul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
  const R = mul(Rz, mul(Ry, Rx));
  const T = [0, 0, dist];
  const apply = (M, v) => [0, 1, 2].map((i) => M[i][0] * v[0] + M[i][1] * v[1] + M[i][2] * v[2]);
  const Rt = [0, 1, 2].map((i) => [R[0][i], R[1][i], R[2][i]]);
  const n = apply(R, [0, 0, 1]);
  const data = new Uint8ClampedArray(W * H * 4);
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
    const d = [u - W / 2, v - H / 2, f];
    const t = (n[0] * T[0] + n[1] * T[1] + n[2] * T[2]) / (n[0] * d[0] + n[1] * d[1] + n[2] * d[2]);
    const P = d.map((x, i) => x * t - T[i]);
    const [X, Y] = apply(Rt, P);
    let val = desk + 8 * Math.sin(u / 30); // slightly uneven desk
    if (Math.abs(X) <= 105 && Math.abs(Y) <= 148.5) {
      val = paper;
      const lineRow = Math.floor((Y + 148.5) / 9), inLine = ((Y + 148.5) % 9) < 2.2 && lineRow > 2 && lineRow < 15 && Math.abs(X) < 85;
      if (inLine) val = 25;
    }
    const o = (v * W + u) * 4;
    data[o] = data[o + 1] = data[o + 2] = val; data[o + 3] = 255;
  }
  const project = (x, y) => { const q = apply(R, [x, y, 0]).map((val, i) => val + T[i]); return [(f * q[0]) / q[2] + W / 2, (f * q[1]) / q[2] + H / 2]; };
  const corners = [[-105, -148.5], [105, -148.5], [105, 148.5], [-105, 148.5]].flatMap(([x, y]) => { const p = project(x, y); return [p[0] / W, p[1] / H]; });
  return { img: { width: W, height: H, data }, corners };
}

let worst = 0;
for (const [name, pose] of Object.entries({ flat: { tx: 0, ty: 0, tz: 8 }, tilt30: { tx: 30, ty: 5, tz: 10 }, tilt45: { tx: 45, ty: 10, tz: -6 }, rotated: { tx: 15, ty: -10, tz: 35, dist: 560 } })) {
  const { img, corners } = photo(pose);
  const found = S.detectCorners(img);
  assert.ok(found, name + ': nothing detected');
  const same = (f, g) => Math.max(...f.map((v, i) => Math.abs(v - g[i])));
  // order can legitimately start at a different corner when the page is turned a lot
  const shifts = [0, 1, 2, 3].map((k) => same(found, corners.slice(k * 2).concat(corners.slice(0, k * 2))));
  const err = Math.min(...shifts);
  const turned = shifts.indexOf(err) % 2 === 1;
  worst = Math.max(worst, err);
  assert.ok(err < 0.02, `${name}: corner error ${err.toFixed(4)}`);
  const flat = S.warp(img, found, 1200);
  const ratio = flat.width / flat.height;
  const want = turned ? 297 / 210 : 210 / 297;
  const side = (a, b) => Math.hypot((found[a * 2] - found[b * 2]) * img.width, (found[a * 2 + 1] - found[b * 2 + 1]) * img.height);
  const rawRatio = Math.max(side(0, 1), side(3, 2)) / Math.max(side(0, 3), side(1, 2));
  assert.ok(Math.abs(ratio - want) <= Math.abs(rawRatio - want) + 0.01, `${name}: correction made it worse (${ratio.toFixed(3)} vs raw ${rawRatio.toFixed(3)})`);
  console.log(`  raw ratio would be ${rawRatio.toFixed(3)}`);
  assert.ok(Math.abs(ratio - want) / want < 0.07, `${name}: page ratio ${ratio.toFixed(3)} vs ${want.toFixed(3)}`);
  // straightened page: white margin, dark text rows inside, nothing but paper at the edges
  const g = (x, y) => flat.data[(y * flat.width + x) * 4];
  assert.ok(g(Math.floor(flat.width * 0.04), Math.floor(flat.height * 0.5)) > 200, name + ': edge not paper');
  const rows = []; for (let y = 0; y < flat.height; y += 2) rows.push(g(Math.floor(flat.width * 0.5), y));
  assert.ok(rows.some((v) => v < 100) && rows.filter((v) => v > 200).length > rows.length * 0.5, name + ': text rows missing');
  console.log(`${name}${turned ? ' (starts at another corner)' : ''}: corner error ${(err * 100).toFixed(2)}%, page ratio ${ratio.toFixed(3)}`);
}

// no page at all
const blank = { width: 400, height: 300, data: new Uint8ClampedArray(400 * 300 * 4).fill(120) };
assert.equal(S.detectCorners(blank), null);

// filters and rotation
const text = { width: 200, height: 100, data: new Uint8ClampedArray(200 * 100 * 4) };
for (let y = 0; y < 100; y++) for (let x = 0; x < 200; x++) { const o = (y * 200 + x) * 4; const dark = y > 40 && y < 46 && x > 20 && x < 180; const shade = 200 + x / 8; text.data[o] = text.data[o + 1] = text.data[o + 2] = dark ? 60 : shade; text.data[o + 3] = 255; }
const bw = S.applyFilter(text, 'bw');
assert.equal(bw.data[(10 * 200 + 100) * 4], 255);
assert.equal(bw.data[(43 * 200 + 100) * 4], 0);
const vals = new Set(); for (let i = 0; i < bw.data.length; i += 4) vals.add(bw.data[i]);
assert.deepEqual([...vals].sort((a, b) => a - b), [0, 255]);
assert.ok(S.applyFilter(text, 'enhance').data[0] > 200);
const r1 = S.rotate({ width: 3, height: 2, data: new Uint8ClampedArray([1,0,0,255, 2,0,0,255, 3,0,0,255, 4,0,0,255, 5,0,0,255, 6,0,0,255]) }, 1);
assert.deepEqual([r1.width, r1.height, r1.data[0], r1.data[4], r1.data[8], r1.data[12]], [2, 3, 4, 1, 5, 2]);
const r4 = S.rotate(text, 4); assert.equal(r4, text);
console.log('worst corner error', (worst * 100).toFixed(2) + '%');
console.log('scan tests passed');
