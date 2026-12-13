// Export VEX parts (and optionally a robot document) for the launch film's Blender scripts.
//
//   node tools/export-film-parts.mjs 228-2536 228-3500-1 ...        export these parts
//   node tools/export-film-parts.mjs --doc film/assets/hero-robot.iqcad   export a robot + its parts
//
// Each part becomes film/assets/parts/<id>.bin + <id>.json:
//   .bin  = float32 positions (nv*3, mm) | float32 normals (nv*3) | uint32 indices (ni)
//   .json = { id, name, cat, nv, ni, groups:[{s,c,col}], box, conn, color }
// Decoding mirrors decode() in src/library.js (base64 -> deflate-raw -> quantised arrays).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'film', 'assets');
const PARTS_OUT = path.join(OUT, 'parts');
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'meta', 'catalog.json'), 'utf8'));
const byId = new Map(catalog.map((p) => [p.id, p]));
const COLORS = {
  white: '#eef0f2', lightgrey: '#b9bec5', darkgrey: '#4a4f57', black: '#1c1e22',
  red: '#d6262b', orange: '#f26a1b', yellow: '#f5c518', lime: '#9ccc2e', green: '#27a844',
  teal: '#14b4b8', blue: '#1d6fd8', purple: '#7547c4', pink: '#ef6fa6',
  steel: '#c9ccd1', rubber: '#26282b', clear: '#d8e6f0',
}; // same as src/util.js COLORS
const hex = (c) => (!c ? COLORS.lightgrey : c[0] === '#' ? c : COLORS[c] || COLORS.lightgrey);

function readPayload(id) {
  const f = path.join(ROOT, 'parts', id + '.js');
  if (!fs.existsSync(f)) return null;
  const s = fs.readFileSync(f, 'utf8');
  const m = /^CAD_PART\(("(?:[^"\\]|\\.)*"),\s*"([A-Za-z0-9+/=]+)"\)/.exec(s);
  if (!m || JSON.parse(m[1]) !== id) throw new Error('unexpected part file format: ' + f);
  return m[2];
}

function decode(id, b64) {
  const raw = zlib.inflateRawSync(Buffer.from(b64, 'base64'));
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hl = dv.getUint32(0, true);
  const h = JSON.parse(Buffer.from(bytes.subarray(4, 4 + hl)).toString('utf8'));
  let off = 4 + hl; off += (4 - (off % 4)) % 4;
  const take = (n) => { const b = bytes.slice(off, off + n); off += n; off += (4 - (off % 4)) % 4; return b.buffer; };
  const posQ = new Uint16Array(take(h.nv * 6));
  const nrm = new Int8Array(take(h.nv * 3));
  const idx = h.big ? new Uint32Array(take(h.ni * 4)) : new Uint16Array(take(h.ni * 2));
  const lo = h.box[0], hi = h.box[1];
  const pos = new Float32Array(h.nv * 3);
  for (let i = 0; i < h.nv; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = lo[k] + (posQ[i * 3 + k] / 65535) * (hi[k] - lo[k]);
  const nf = new Float32Array(h.nv * 3);
  for (let i = 0; i < h.nv; i++) {
    const x = Math.max(-1, nrm[i * 3] / 127), y = Math.max(-1, nrm[i * 3 + 1] / 127), z = Math.max(-1, nrm[i * 3 + 2] / 127);
    const l = Math.hypot(x, y, z) || 1; nf[i * 3] = x / l; nf[i * 3 + 1] = y / l; nf[i * 3 + 2] = z / l;
  }
  return { h, pos, nrm: nf, idx: Uint32Array.from(idx) };
}

function exportPart(id) {
  const jf = path.join(PARTS_OUT, id + '.json');
  if (fs.existsSync(jf) && fs.statSync(jf).mtimeMs > fs.statSync(path.join(ROOT, 'parts', id + '.js')).mtimeMs) return 'cached';
  const b64 = readPayload(id);
  if (!b64) return 'missing';
  const { h, pos, nrm, idx } = decode(id, b64);
  const cat = byId.get(id) || {};
  fs.writeFileSync(path.join(PARTS_OUT, id + '.bin'), Buffer.concat([Buffer.from(pos.buffer), Buffer.from(nrm.buffer), Buffer.from(idx.buffer)]));
  fs.writeFileSync(jf, JSON.stringify({
    id, name: h.name || cat.name, cat: h.cat || cat.cat, nv: h.nv, ni: h.ni,
    groups: h.groups.map((g) => ({ s: g.s, c: g.c, col: g.col || null })),
    box: h.box, conn: h.conn, color: hex(cat.color),
  }));
  return 'ok';
}

const args = process.argv.slice(2);
fs.mkdirSync(PARTS_OUT, { recursive: true });
const ids = new Set(args.filter((a) => !a.startsWith('--') && !a.endsWith('.iqcad')));
const di = args.indexOf('--doc');
if (di >= 0) {
  const docPath = path.resolve(args[di + 1]);
  const data = JSON.parse(fs.readFileSync(docPath, 'utf8'));
  if (data.format !== 'viqcad' && data.format !== 'claudecad') throw new Error('not a VIQCAD document: ' + docPath);   // claudecad: the old name
  const parts = data.parts.filter((p) => !p.hidden).map((p, order) => {
    ids.add(p.type);
    return { uid: p.uid, type: p.type, order, m: p.m, color: hex(p.color ?? byId.get(p.type)?.color), colorName: p.color ?? byId.get(p.type)?.color ?? 'lightgrey', name: byId.get(p.type)?.name || p.type };
  });
  fs.writeFileSync(path.join(OUT, 'robot.json'), JSON.stringify({ name: data.name, units: 'mm', matrix: 'column-major (three.js Matrix4.toArray)', parts }, null, 1));
  console.log(`robot.json: ${parts.length} parts`);
}
const res = {};
for (const id of ids) { const r = exportPart(id); (res[r] ||= []).push(id); }
for (const [k, v] of Object.entries(res)) console.log(`${k}: ${v.length}${k !== 'ok' && k !== 'cached' ? ' — ' + v.join(', ') : ''}`);
