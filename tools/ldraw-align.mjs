// Build src/ldraw-align.js: for every LDraw part file of a VEX IQ library that matches a VIQCAD part,
// the transform that takes the LDraw part's own frame onto VIQCAD's frame for the same part.
//
//   node tools/ldraw-align.mjs "<library folder containing parts/ and p/>" [--only 228-2500-021,...]
//   node tools/ldraw-align.mjs "<library folder>" --extras     adds to the existing table: revised files whose name ends
//                                                              in "a", the MANUAL fits and the shortcuts (below)
//
// The library is only read as text (.dat geometry); nothing in it is run.
//
// Method, per LDraw file:
//   1. Flatten its triangles and quads (following sub-files in parts/, parts/s/, p/, p/48/).
//   2. Convert to VIQCAD axes and mm with the same convention as src/ldraw.js (x, y, z) -> (x, z, -y), 1 unit = 12.7/32 mm.
//   3. Try the 24 axis-aligned rotations R; for each, start t at the difference of bounding-box centres and refine it
//      (a few rounds of mean nearest-point offset), scoring a symmetric surface distance between point samples.
//   4. Keep the best R, t:  x_viqcad = R * x_ldraw + t.  A file is "good" when the mean distance is small.
// src/ldraw.js then imports with  Mv = toViq(W) * F^-1  and exports with  W = toLD(Mv * F),  where F = T(t) * R.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = process.argv[2];
if (!LIB || !fs.existsSync(path.join(LIB, 'parts'))) { console.error('usage: node tools/ldraw-align.mjs "<library folder with parts/ and p/>"'); process.exit(1); }
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg ? new Set(onlyArg.slice(7).split(',')) : null;
// --shard=i/n --out=file.json  runs every n-th file and writes raw results;  --merge a.json b.json ...  writes the module
const shardArg = process.argv.find((a) => a.startsWith('--shard=')); const SHARD = shardArg ? shardArg.slice(8).split('/').map(Number) : null;
const OUTJ = (process.argv.find((a) => a.startsWith('--out=')) || '').slice(6);
const MERGE = process.argv.includes('--merge');
const EXTRAS = process.argv.includes('--extras');
const UNIT = 12.7 / 32;

// Parts the surface match can't settle (round ones, or ones whose details were drawn differently), worked out from
// their holes instead and checked against robots that use them: every pin and shaft lands dead centre in its hole.
const MANUAL = {
  '228-2536': [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],                          // 200mm Travel Omni-Directional Wheel
  '228-2500-168': [1, 0, 0, 0, 1, 0, 0, 0, 1, -4.915, -0.307, 1.42],         // Rubber Shaft Collar v1
  '228-2540': [1, 0, 0, 0, 0, 1, 0, -1, 0, 0, -6.2, 0],                      // Robot Brain
  '228-3011': [-1, 0, 0, 0, 0, 1, 0, 1, 0, -25.25, 0, 12.55],                // Distance Sensor
  '228-3014': [1, 0, 0, 0, 0, -1, 0, 1, 0, -12.55, 6.35, 12.55],             // Gyro Sensor
};

// ---------- LDraw files (case-insensitive lookup) ----------
const index = new Map();
for (const sub of ['parts', 'parts/s', 'p', 'p/48']) {
  const d = path.join(LIB, sub); if (!fs.existsSync(d)) continue;
  for (const f of fs.readdirSync(d)) if (/\.dat$/i.test(f)) {
    const rel = (sub === 'parts' ? '' : sub === 'parts/s' ? 's/' : sub === 'p/48' ? '48/' : '') + f.toLowerCase();
    if (!index.has(rel)) index.set(rel, path.join(d, f));
  }
}
const cache = new Map();
function load(name) {
  const key = name.replace(/\\/g, '/').toLowerCase();
  if (cache.has(key)) return cache.get(key);
  const file = index.get(key) || index.get(key.replace(/^parts\//, ''));
  const out = { tris: [], subs: [], missing: !file };
  cache.set(key, out);
  if (!file) return out;
  for (const raw of fs.readFileSync(file, 'latin1').split(/\r?\n/)) {
    const t = raw.trim().split(/\s+/);
    if (t[0] === '3' && t.length >= 11) out.tris.push(t.slice(2, 11).map(Number));
    else if (t[0] === '4' && t.length >= 14) { const q = t.slice(2, 14).map(Number); out.tris.push([...q.slice(0, 9)], [...q.slice(0, 3), ...q.slice(6, 12)]); }
    else if (t[0] === '1' && t.length >= 15) out.subs.push({ color: t[1], n: t.slice(2, 14).map(Number), ref: t.slice(14).join(' ') });
  }
  return out;
}
// world triangles of a part, in LDraw units and axes
function flatten(name, M = [1, 0, 0, 0, 1, 0, 0, 0, 1], T = [0, 0, 0], depth = 0, acc = [], miss = new Set()) {
  if (depth > 24) return acc;
  const f = load(name); if (f.missing) { miss.add(name); return acc; }
  const ap = (p) => [M[0] * p[0] + M[1] * p[1] + M[2] * p[2] + T[0], M[3] * p[0] + M[4] * p[1] + M[5] * p[2] + T[1], M[6] * p[0] + M[7] * p[1] + M[8] * p[2] + T[2]];
  for (const tr of f.tris) acc.push([...ap(tr.slice(0, 3)), ...ap(tr.slice(3, 6)), ...ap(tr.slice(6, 9))]);
  for (const s of f.subs) {
    const [x, y, z, a, b, c, d, e, g, h, i, j] = s.n; const R = [a, b, c, d, e, g, h, i, j];
    const M2 = [0, 1, 2].flatMap((r) => [0, 1, 2].map((col) => M[r * 3] * R[col] + M[r * 3 + 1] * R[3 + col] + M[r * 3 + 2] * R[6 + col]));
    flatten(s.ref, M2, ap([x, y, z]), depth + 1, acc, miss);
  }
  acc.miss = miss; return acc;
}

// ---------- VIQCAD part meshes ----------
function viqMesh(id) {
  const f = path.join(ROOT, 'parts', id + '.js'); if (!fs.existsSync(f)) return null;
  const m = /^CAD_PART\(("(?:[^"\\]|\\.)*"),\s*"([A-Za-z0-9+/=]+)"\)/.exec(fs.readFileSync(f, 'utf8')); if (!m) return null;
  const raw = zlib.inflateRawSync(Buffer.from(m[2], 'base64'));
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength); const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hl = dv.getUint32(0, true); const h = JSON.parse(Buffer.from(bytes.subarray(4, 4 + hl)).toString('utf8'));
  let off = 4 + hl; off += (4 - (off % 4)) % 4;
  const take = (n) => { const b = bytes.slice(off, off + n); off += n; off += (4 - (off % 4)) % 4; return b.buffer; };
  const posQ = new Uint16Array(take(h.nv * 6)); take(h.nv * 3);
  const idx = h.big ? new Uint32Array(take(h.ni * 4)) : new Uint16Array(take(h.ni * 2));
  const [lo, hi] = h.box; const pos = new Float64Array(h.nv * 3);
  for (let i = 0; i < h.nv; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = lo[k] + (posQ[i * 3 + k] / 65535) * (hi[k] - lo[k]);
  const tris = []; for (let i = 0; i < h.ni; i += 3) { const t = []; for (let k = 0; k < 3; k++) { const v = idx[i + k]; t.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); } tris.push(t); }
  return { h, tris };
}

// ---------- sampling and matching ----------
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function sample(tris, n, seed) {
  const areas = tris.map((t) => { const ux = t[3] - t[0], uy = t[4] - t[1], uz = t[5] - t[2], vx = t[6] - t[0], vy = t[7] - t[1], vz = t[8] - t[2]; return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx); });
  const total = areas.reduce((a, b) => a + b, 0); if (!total) return [];
  const cum = []; let c = 0; for (const a of areas) cum.push((c += a) / total);
  const r = rng(seed); const pts = [];
  for (let i = 0; i < n; i++) {
    const u = r(); let lo = 0, hi = cum.length - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < u) lo = mid + 1; else hi = mid; }
    const t = tris[lo]; let a = r(), b = r(); if (a + b > 1) { a = 1 - a; b = 1 - b; }
    pts.push([t[0] + a * (t[3] - t[0]) + b * (t[6] - t[0]), t[1] + a * (t[4] - t[1]) + b * (t[7] - t[1]), t[2] + a * (t[5] - t[2]) + b * (t[8] - t[2])]);
  }
  return pts;
}
function grid(pts, cell) {
  const g = new Map(); const k = (x, y, z) => x + ',' + y + ',' + z;
  for (const p of pts) { const key = k(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell)); let a = g.get(key); if (!a) g.set(key, (a = [])); a.push(p); }
  return { near(p, maxR = 3) {
    const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell), cz = Math.floor(p[2] / cell); let best = Infinity, bp = null;
    for (let r = 0; r <= maxR; r++) {
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== r) continue;
        const a = g.get(k(cx + dx, cy + dy, cz + dz)); if (!a) continue;
        for (const q of a) { const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2; if (d < best) { best = d; bp = q; } }
      }
      if (bp && Math.sqrt(best) <= r * cell) break;
    }
    return bp ? { d: Math.sqrt(best), q: bp } : { d: maxR * cell * 1.5, q: null };
  } };
}
// A fit is accepted when the surfaces agree closely, or fairly closely (larger parts collect more sampling noise)
// and the result is unambiguous: clearly better than the next orientation, or an offset that is an exact
// multiple of half a library unit, as real part origins are.
function accept(v) {
  const onGrid = v.t.every((x) => { const g = UNIT / 2; return Math.abs(x / g - Math.round(x / g)) * g < 1e-4; });
  return v.score < 0.3 || (v.score < 0.6 && (v.second - v.score > 0.3 || onGrid));
}
const ROTS = [];
for (const p of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) for (let s = 0; s < 8; s++) {
  const M = new Array(9).fill(0); for (let r = 0; r < 3; r++) M[r * 3 + p[r]] = (s >> r) & 1 ? -1 : 1;
  const det = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
  if (det > 0) ROTS.push(M);
}
const rot = (R, p) => [R[0] * p[0] + R[1] * p[1] + R[2] * p[2], R[3] * p[0] + R[4] * p[1] + R[5] * p[2], R[6] * p[0] + R[7] * p[1] + R[8] * p[2]];
const bbox = (pts) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const p of pts) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } return [lo, hi]; };

// ldPts/viq.pts: sparse query samples; ldDense/viq.dense: dense samples standing in for each surface
function fit(ldPts, viq, ldDense) {
  const vg = grid(viq.dense, 0.5);
  const [vlo, vhi] = bbox(viq.pts); const vc = vlo.map((v, k) => (v + vhi[k]) / 2); const vs = vlo.map((v, k) => vhi[k] - v);
  let best = null; const all = [];
  for (const R of ROTS) {
    const P = ldPts.map((p) => rot(R, p));
    const [lo, hi] = bbox(P); const ext = lo.map((v, k) => hi[k] - v);
    const extErr = Math.max(...ext.map((e, k) => Math.abs(e - vs[k])));
    if (extErr > Math.max(3, 0.12 * Math.max(...vs))) continue;   // dimensions don't match this way round
    let t = vc.map((v, k) => v - (lo[k] + hi[k]) / 2);
    let mean = Infinity;
    for (let it = 0; it < 8; it++) {
      let sx = 0, sy = 0, sz = 0, n = 0, sum = 0;
      for (const p of P) { const q = [p[0] + t[0], p[1] + t[1], p[2] + t[2]]; const r = vg.near(q, 6); sum += r.d; if (r.q && r.d < 2) { sx += r.q[0] - q[0]; sy += r.q[1] - q[1]; sz += r.q[2] - q[2]; n++; } }
      mean = sum / P.length;
      if (!n) break; const dt = [sx / n, sy / n, sz / n]; t = t.map((v, k) => v + dt[k]);
      if (Math.hypot(...dt) < 1e-3) break;
    }
    // reverse direction: VIQCAD surface to LDraw surface
    const lg = grid(ldDense.map((p0) => { const p = rot(R, p0); return [p[0] + t[0], p[1] + t[1], p[2] + t[2]]; }), 0.5);
    let rsum = 0; for (const q of viq.pts) rsum += lg.near(q, 6).d; const rmean = rsum / viq.pts.length;
    const score = (mean + rmean) / 2;
    all.push(score);
    if (!best || score < best.score) best = { R, t, score, fwd: mean, rev: rmean };
  }
  if (best) { all.sort((a, b) => a - b); best.second = all[1] ?? Infinity; }
  return best;
}

// ---------- run ----------
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'meta', 'catalog.json'), 'utf8'));
const viqIds = new Map(catalog.map((p) => [p.id.toLowerCase(), p.id]));
// a library file's part: 228-2500-134-v2 is 228-2500-134, and 228-2500-064a is the redrawn 228-2500-064
const isRevA = (key) => /^228-2500-\d+a$/.test(key) && !/^~/.test(titleOf(key)) && viqIds.has(key.slice(0, -1));
const titleOf = (key) => fs.readFileSync(index.get(key + '.dat'), 'latin1').split(/\r?\n/, 1)[0].replace(/^0\s+/, '');
const partOf = (key) => viqIds.get(key.replace(/-v\d+$/, '')) || (EXTRAS && isRevA(key) ? viqIds.get(key.slice(0, -1)) : undefined);
const files = [...index.keys()].filter((k) => !k.includes('/')).map((k) => k.replace(/\.dat$/, ''));
const results = {}, report = [];
const t0 = Date.now();
let seq = -1;
for (const key of MERGE ? [] : files.sort()) {
  const id = partOf(key); if (!id || (EXTRAS && !isRevA(key))) continue;
  seq++; if (SHARD && seq % SHARD[1] !== SHARD[0]) continue;
  if (ONLY && !ONLY.has(key) && !ONLY.has(id)) continue;
  const mesh = viqMesh(id); if (!mesh) { report.push([key, id, 'no VIQCAD mesh']); continue; }
  const tris = flatten(key + '.dat');
  if (!tris.length) { report.push([key, id, 'no LDraw geometry' + (tris.miss ? ' (missing ' + [...tris.miss].slice(0, 3).join(', ') + ')' : '')]); continue; }
  // LDraw units/axes -> VIQCAD axes, mm: (x, y, z) -> (x, z, -y) * UNIT
  const ld = tris.map((t) => [0, 3, 6].flatMap((o) => [t[o] * UNIT, t[o + 2] * UNIT, -t[o + 1] * UNIT]));
  const ldPts = sample(ld, 3000, 1), vPts = sample(mesh.tris, 3000, 2);
  const best = fit(ldPts, { pts: vPts, dense: sample(mesh.tris, 60000, 3) }, sample(ld, 60000, 4));
  // offsets in these parts are whole fractions of the pitch: snap a component that sits within 0.04 mm of a half unit
  if (best) best.t = best.t.map((v) => { const g = UNIT / 2, s = Math.round(v / g) * g; return Math.abs(s - v) < 0.04 ? s : v; });
  if (!best) { report.push([key, id, 'no orientation with matching dimensions']); continue; }
  const size = Math.max(...bbox(vPts)[1].map((v, k) => v - bbox(vPts)[0][k]));
  const ok = accept({ score: best.score, second: best.second, t: best.t });
  results[key] = { R: best.R, t: best.t.map((v) => Math.round(v * 1e4) / 1e4), score: +best.score.toFixed(3), second: +best.second.toFixed(3), ok, miss: tris.miss && tris.miss.size ? [...tris.miss] : undefined };
  report.push([key, id, (ok ? 'ok   ' : 'POOR ') + best.score.toFixed(3) + ' mm  (fwd ' + best.fwd.toFixed(3) + ', rev ' + best.rev.toFixed(3) + ', size ' + size.toFixed(1) + ', next ' + best.second.toFixed(3) + ')  t ' + best.t.map((v) => v.toFixed(2)).join(',') + '  R ' + best.R.join('') + (results[key].miss ? '  missing ' + results[key].miss.slice(0, 2).join(',') : '')]);
}
if (MERGE) for (const f of process.argv.slice(3).filter((a) => a.endsWith('.json'))) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const r of j.report) {   // older shard files kept the runner-up score only in the report line
    const v = j.results[r[0]]; if (!v) { report.push(r); continue; }
    if (v.second == null) { const m = / next ([\d.]+|Infinity)\)/.exec(r[2]); v.second = m ? Number(m[1]) : Infinity; }
    v.ok = accept(v); r[2] = (v.ok ? 'ok   ' : 'POOR ') + r[2].slice(5); report.push(r);
  }
  Object.assign(results, j.results);
}
if (OUTJ) { fs.writeFileSync(OUTJ, JSON.stringify({ results, report })); console.log('shard done', Object.keys(results).length); process.exit(0); }
report.sort((a, b) => (a[0] < b[0] ? -1 : 1));
for (const r of report) console.log(r.join('  '));
const good = Object.entries(results).filter(([, v]) => v.ok);
console.log(`\n${good.length} good, ${Object.keys(results).length - good.length} poor, ${report.length - Object.keys(results).length} skipped, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (EXTRAS) {
  // Shortcuts: library files that only place other parts (a wheel with its tire, a chain round a sprocket's corner).
  const shortcuts = {}; const fmt = (v) => +v.toFixed(5);
  const mul = (A, B) => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]));
  for (const key of files.filter((k) => /^228-.*c\d+$/.test(k)).sort()) {
    const out = [];
    const walk = (k, M, T, col) => { for (const s of load(k + '.dat').subs) {
      const c = s.color === '16' ? col : s.color;
      const [x, y, z, ...R] = s.n; const M2 = mul(M, R), T2 = rot(M, [x, y, z]).map((v, i) => v + T[i]); const sub = s.ref.toLowerCase().replace(/\.dat$/, '');
      if (partOf(sub)) out.push([sub, +c, ...T2.map(fmt), ...M2.map(fmt)]); else if (/c\d+$/.test(sub)) walk(sub, M2, T2, c);   // batteries, radios and the like aren't VIQCAD parts
    } };
    walk(key, [1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0], '16'); if (out.length) shortcuts[key] = out;
  }
  const file = path.join(ROOT, 'src', 'ldraw-align.js'); const cur = await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(file)).toString('base64'));
  const fits = { ...cur.LDRAW_FIT, ...Object.fromEntries(good.map(([k, v]) => [k, [...v.R, ...v.t]])), ...MANUAL };
  fs.writeFileSync(file, `// Generated by tools/ldraw-align.mjs from Philo's VEX IQ SnapCAD parts (CCAL 2.0). Do not edit by hand.\n` +
    `// LDraw file name (lower case, no .dat) -> [R row-major (9), t (3, mm)] with  x_viqcad = R * x_ldraw(VIQCAD axes, mm) + t.\n` +
    `export const LDRAW_FIT = {\n${Object.entries(fits).map(([k, v]) => `  '${k}': [${v.join(', ')}],`).join('\n')}\n};\n` +
    `// Library files that only place other parts: name -> [file, colour, x, y, z, a..i] per part, as on an LDraw\n` +
    `// type-1 line (colour 16: whatever the shortcut itself is given).\n` +
    `export const LDRAW_SHORTCUTS = {\n${Object.entries(shortcuts).map(([k, v]) => `  '${k}': ${JSON.stringify(v)},`).join('\n')}\n};\n`);
  console.log('added', good.length + Object.keys(MANUAL).length, 'fits and', Object.keys(shortcuts).length, 'shortcuts');
} else if (!ONLY && (!SHARD || MERGE)) {
  const body = good.map(([k, v]) => `  '${k}': [${[...v.R, ...v.t].join(', ')}],`).join('\n');
  fs.writeFileSync(path.join(ROOT, 'src', 'ldraw-align.js'),
    `// Generated by tools/ldraw-align.mjs from Philo's VEX IQ SnapCAD parts (CCAL 2.0). Do not edit by hand.\n` +
    `// LDraw file name (lower case, no .dat) -> [R row-major (9), t (3, mm)] with  x_viqcad = R * x_ldraw(VIQCAD axes, mm) + t.\n` +
    `export const LDRAW_FIT = {\n${body}\n};\n`);
  console.log('wrote src/ldraw-align.js');
}
