// The robot in the homepage's film, made of real VEX parts: the same model as the library's s-beach-robot, with every
// part simplified for the web and packed into one small file, plus how each part moves and flies in.
//   node tools/film-robot.mjs <file to write>        (tools/build-site.mjs --vex-parts does this itself)
// The result holds VEX's models, so like parts/ it is never committed. A site built without them uses site/kit.js.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { MeshoptSimplifier as MS } from 'three/examples/jsm/libs/meshopt_simplifier.module.js';
import { beach, BEACH } from './make-starters.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), P = 12.7, WR = 39.8 / P;

function readPart(id) {
  const b64 = /^\s*CAD_PART\("[^"]*","([^"]*)"/.exec(fs.readFileSync(path.join(root, 'parts', id + '.js'), 'utf8'))[1], raw = zlib.inflateRawSync(Buffer.from(b64, 'base64')), hl = raw.readUInt32LE(0), h = JSON.parse(raw.toString('utf8', 4, 4 + hl));
  let off = 4 + hl; const pad = () => { off += (4 - (off % 4)) % 4; }; pad(); const take = (n) => { const b = raw.buffer.slice(raw.byteOffset + off, raw.byteOffset + off + n); off += n; pad(); return b; };
  const q = new Uint16Array(take(h.nv * 6)); take(h.nv * 3); const idx = h.big ? new Uint32Array(take(h.ni * 4)) : new Uint16Array(take(h.ni * 2)), [lo, hi] = h.box;
  const pos = new Float32Array(h.nv * 3); for (let i = 0; i < h.nv; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = lo[k] + (q[i * 3 + k] / 65535) * (hi[k] - lo[k]);
  return { name: h.name, pos, groups: h.groups.map((g) => ({ color: g.col, idx: idx.slice(g.s, g.s + g.c) })) };
}

/** Fewer triangles, never more than `err` mm away from the real shape; then sharp edges stay sharp and curves smooth. */
function simplify(part, err) {
  const V = [], seen = new Map(), at = new Uint32Array(part.pos.length / 3);
  for (let i = 0; i < at.length; i++) { const p = [0, 1, 2].map((k) => part.pos[i * 3 + k]), key = p.map((x) => Math.round(x * 200)).join(); let j = seen.get(key); if (j === undefined) { j = V.length / 3; seen.set(key, j); V.push(...p); } at[i] = j; }
  const pos = new Float32Array(V), out = [];
  for (const g of part.groups) {
    let idx = Uint32Array.from(g.idx, (i) => at[i]); const good = []; for (let i = 0; i < idx.length; i += 3) if (idx[i] !== idx[i + 1] && idx[i + 1] !== idx[i + 2] && idx[i] !== idx[i + 2]) good.push(idx[i], idx[i + 1], idx[i + 2]);
    [idx] = MS.simplify(new Uint32Array(good), pos, 3, 0, err, ['ErrorAbsolute', ...(part.groups.length > 1 ? ['LockBorder'] : [])]);
    for (let i = 0; i < idx.length; i += 3) out.push({ v: [idx[i], idx[i + 1], idx[i + 2]], color: g.color });
  }
  const p = (i) => new THREE.Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]), round = new Map();
  for (const f of out) { const [a, b, c] = f.v.map(p); f.n = b.clone().sub(a).cross(c.clone().sub(a)); f.area = f.n.length(); f.n.normalize(); f.w = [[a, b, c], [b, c, a], [c, a, b]].map(([o, x, y]) => x.clone().sub(o).angleTo(y.clone().sub(o)) || 0); f.v.forEach((v, k) => (round.get(v) || round.set(v, []).get(v)).push([f, k])); }
  const vp = [], vn = [], vc = [], ix = [], verts = new Map();
  for (const f of out) for (const v of f.v) {
    const n = new THREE.Vector3(); for (const [g, k] of round.get(v)) if (g.n.dot(f.n) > 0.79) n.addScaledVector(g.n, g.w[k] * Math.sqrt(g.area)); if (n.lengthSq() < 1e-12) n.copy(f.n); n.normalize();
    const q = [n.x, n.y, n.z].map((x) => Math.round(x * 127)), key = v + '|' + q + '|' + f.color; let j = verts.get(key); if (j === undefined) { j = verts.size; verts.set(key, j); vp.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); vn.push(...q); vc.push(...(f.color || [1, 1, 1]).map((x) => Math.round(Math.sqrt(x) * 255))); } ix.push(j);
  }
  // the outline: edges where the surface turns sharply
  const edges = new Map(); for (const f of out) for (let k = 0; k < 3; k++) { const a = f.v[k], b = f.v[(k + 1) % 3], key = a < b ? a + ',' + b : b + ',' + a; (edges.get(key) || edges.set(key, []).get(key)).push(f.n); }
  const lines = []; for (const [key, ns] of edges) if (ns.length !== 2 || ns[0].dot(ns[1]) < 0.72) lines.push(key.split(',').map((i) => p(+i)));
  return { pos: vp, nrm: vn, col: part.groups.some((g) => g.color) ? vc : null, idx: ix, lines };
}

/** The part's own shading (as src/ao.js does on the graphics chip): for 64 directions, which corners can see out past the
 *  rest of the part. Done here once, so the page has nothing to work out. 0 = open, 255 = shut in. */
function shade(s) {
  const n = s.pos.length / 3, N = 256, D = 64, P3 = s.pos, lo = [0, 1, 2].map((k) => { let m = Infinity; for (let i = k; i < P3.length; i += 3) m = Math.min(m, P3[i]); return m; }), hi = [0, 1, 2].map((k) => { let m = -Infinity; for (let i = k; i < P3.length; i += 3) m = Math.max(m, P3[i]); return m; });
  const c = lo.map((x, k) => (x + hi[k]) / 2), R = Math.hypot(...hi.map((x, k) => x - c[k])) * 1.02 + 0.5, lift = Math.max(0.15, 1.6 * R / 192), slack = 0.35 + 1.2 * R / 192, lit = new Float64Array(n), all = new Float64Array(n), px = new Float64Array(n), py = new Float64Array(n), pz = new Float64Array(n), z = new Float32Array(N * N);
  for (let d = 0; d < D; d++) {
    const w = 1 - (2 * d + 1) / D, r = Math.sqrt(1 - w * w), a = d * 2.399963, dir = new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), w), u = new THREE.Vector3(Math.abs(w) > 0.9 ? 1 : 0, 0, Math.abs(w) > 0.9 ? 0 : 1).cross(dir).normalize(), v = dir.clone().cross(u);
    const to = (x, y, q, e) => ((x - c[0]) * e.x + (y - c[1]) * e.y + (q - c[2]) * e.z), sx = (t) => (t / R * 0.5 + 0.5) * N;
    for (let i = 0; i < n; i++) { const [x, y, q] = [P3[i * 3], P3[i * 3 + 1], P3[i * 3 + 2]]; px[i] = sx(to(x, y, q, u)); py[i] = sx(to(x, y, q, v)); pz[i] = to(x, y, q, dir); }
    z.fill(-1e9);
    for (let f = 0; f < s.idx.length; f += 3) {
      const [i, j, k] = [s.idx[f], s.idx[f + 1], s.idx[f + 2]], area = (px[j] - px[i]) * (py[k] - py[i]) - (px[k] - px[i]) * (py[j] - py[i]); if (Math.abs(area) < 1e-9) continue;
      const x0 = Math.max(0, Math.ceil(Math.min(px[i], px[j], px[k]) - 0.5)), x1 = Math.min(N - 1, Math.floor(Math.max(px[i], px[j], px[k]) - 0.5)), y0 = Math.max(0, Math.ceil(Math.min(py[i], py[j], py[k]) - 0.5)), y1 = Math.min(N - 1, Math.floor(Math.max(py[i], py[j], py[k]) - 0.5));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const X = x + 0.5, Y = y + 0.5, b = ((X - px[i]) * (py[k] - py[i]) - (px[k] - px[i]) * (Y - py[i])) / area, g = ((px[j] - px[i]) * (Y - py[i]) - (X - px[i]) * (py[j] - py[i])) / area; if (b < 0 || g < 0 || b + g > 1) continue; const h = pz[i] + b * (pz[j] - pz[i]) + g * (pz[k] - pz[i]); if (h > z[y * N + x]) z[y * N + x] = h; }
    }
    for (let i = 0; i < n; i++) {
      const nx = s.nrm[i * 3] / 127, ny = s.nrm[i * 3 + 1] / 127, nz = s.nrm[i * 3 + 2] / 127, k = nx * dir.x + ny * dir.y + nz * dir.z; if (k <= 0) continue; all[i] += k;
      const [x, y, q] = [P3[i * 3] + nx * lift, P3[i * 3 + 1] + ny * lift, P3[i * 3 + 2] + nz * lift], X = Math.min(N - 1, Math.max(0, Math.floor(sx(to(x, y, q, u))))), Y = Math.min(N - 1, Math.max(0, Math.floor(sx(to(x, y, q, v))))); if (z[Y * N + X] <= to(x, y, q, dir) + slack) lit[i] += k;
    }
  }
  return Uint8Array.from(lit, (l, i) => all[i] ? Math.round(255 * (1 - l / all[i])) : 0);
}

// ---- how finely each kind of part is kept, and its colour in the film
const ERR = { '228-2500-211': 0.1, '228-2500-212': 0.16, '228-2540': 0.22, '228-2560': 0.2, '228-2500-060': 0.12, '228-2500-143': 0.12 }, COL = { lightgrey: '#efe6d3', blue: '#175a8f', yellow: '#f4a60a', red: '#e0452a', black: '#2b2d33', darkgrey: '#55585f', steel: '#c6c8cc', rubber: '#26272b' };
const ORDER = { f1: 0.04, f2: 0.4, f3: 0.36, f4: 0.52, f5: 0.76 };   // when each module arrives

export async function filmRobot(file) {
  await MS.ready; const m = beach(), cat = fs.readFileSync(path.join(root, 'parts/catalog.js'), 'utf8'), byId = new Map(JSON.parse(cat.slice(cat.indexOf('['), cat.lastIndexOf(']') + 1)).map((c) => [c.id, c]));
  const shapes = [], blobs = [], at = new Map(); let size = 0; const put = (arr) => { const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength), o = size; blobs.push(b); size += b.length; const pad = (4 - (size % 4)) % 4; if (pad) { blobs.push(Buffer.alloc(pad)); size += pad; } return o; };
  let wheel = [];
  const shapeOf = (type) => {
    if (at.has(type)) return at.get(type); const s = simplify(readPart(type), ERR[type] || 0.16), nv = s.pos.length / 3, lo = [0, 1, 2].map((k) => Math.min(...Array.from({ length: nv }, (_, i) => s.pos[i * 3 + k]))), hi = [0, 1, 2].map((k) => Math.max(...Array.from({ length: nv }, (_, i) => s.pos[i * 3 + k]))); if (nv > 65535) throw new Error(type + ' has too many corners');
    const e = { type, nv, ni: s.idx.length, lo: lo.map((x) => +(x / P).toFixed(5)), hi: hi.map((x) => +(x / P).toFixed(5)), p: put(Uint16Array.from(s.pos, (x, i) => Math.round((x - lo[i % 3]) / (hi[i % 3] - lo[i % 3]) * 65535))), n: put(Int8Array.from(s.nrm)), i: put(Uint16Array.from(s.idx)), o: put(shade(s)) };
    if (s.col) e.c = put(Uint8Array.from(s.col)); if (type === '228-2500-211' || type === '228-2500-212') wheel.push([type, s.lines]); at.set(type, shapes.push(e) - 1); return at.get(type);
  };
  const q = new THREE.Quaternion(), pos = new THREE.Vector3(), sc = new THREE.Vector3(), M = new THREE.Matrix4(); let hash = 1; const rnd = () => (hash = (hash * 16807) % 2147483647) / 2147483647;
  const parts = m.parts.map((p) => {
    M.fromArray(p.m).decompose(pos, q, sc); const [x, y, z] = [pos.x / P, pos.y / P, pos.z / P + WR], tag = m.tags.get(p.uid) || null, name = byId.get(p.type).name, s = Math.sign(Math.round(x * 10)) || 0, w = p.type === '228-2500-211' || p.type === '228-2500-212';
    let late = ORDER[p.folder] + { f1: 0.1, f2: 0.06, f3: 0.05, f4: 0.14, f5: 0.06 }[p.folder] * rnd(); if (/Pin/.test(name)) late += 0.05; if (/Motor$/.test(name)) late += 0.1; if (/Gear|Shaft/.test(name)) late += 0.12; if (/Collar/.test(name)) late += 0.2; if (w) late = 0.32 + (y > 0 ? 0 : 0.06) + (p.type.endsWith('212') ? 0.03 : 0);
    const from = p.folder === 'f5' ? [s * 2, 13, 5] : p.folder === 'f4' ? [s * 8, -4 + rnd() * 10, 6] : p.folder === 'f3' ? [s * 4, -8, 9] : p.folder === 'f2' ? [s * 3, 5, 11] : /8x/.test(name) ? [0, y * 1.2, 7] : [s * (7 + 5 * rnd()), y * 0.35, 1 + 5 * rnd()];
    const color = p.color || byId.get(p.type).color; return { s: shapeOf(p.type), c: color ? COL[color] : '#ffffff', r: /Tire|Rubber/.test(name) ? 0.9 : color ? 0.4 : 0.55, p: [x, y, z].map((v) => +v.toFixed(4)), q: q.toArray().map((v) => +v.toFixed(5)), late: +Math.min(0.88, late).toFixed(3), from: from.map((v) => +v.toFixed(2)), ...(tag ? { tag } : {}), ...(w && tag === 'front' && s > 0 ? { hero: 1 } : {}) };
  });
  // the wheel as lines of light, in the wheel's own frame: its axle along z, the middle of the tire at 0
  const lines = wheel.flatMap(([type, ls]) => ls.map(([a, b]) => [a.x, a.y, a.z - (type.endsWith('211') ? 6.3 : 0), b.x, b.y, b.z - (type.endsWith('211') ? 6.3 : 0)].map((v) => v / P))).filter((l) => Math.hypot(l[0] - l[3], l[1] - l[4], l[2] - l[5]) > 0.05);
  const head = { WR, beach: BEACH, shapes, parts, lines: { n: lines.length, at: put(Int16Array.from(lines.flat(), (v) => Math.round(v * 8000))) } };
  const j = Buffer.from(JSON.stringify(head)), front = Buffer.alloc(8 + j.length + ((4 - (j.length % 4)) % 4)); front.writeUInt32LE(front.length, 0); front.writeUInt32LE(j.length, 4); j.copy(front, 8);
  const all = zlib.deflateRawSync(Buffer.concat([front, ...blobs]), { level: 9 }); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, all);
  return { file, kb: Math.round(all.length / 1024), parts: parts.length, lines: lines.length, tris: parts.reduce((n, p) => n + shapes[p.s].ni / 3, 0), shapes: shapes.map((s) => `${byId.get(s.type).name}: ${byId.get(s.type).tris} → ${s.ni / 3}`) };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) { const r = await filmRobot(path.resolve(process.argv[2])); console.log(`${r.file}: ${r.kb} KB, ${r.parts} parts, ${r.tris} triangles, ${r.lines} lines\n  ${r.shapes.join('\n  ')}`); }
