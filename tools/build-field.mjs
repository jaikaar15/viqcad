// Builds assets/field-data.js: the VEX IQ field CAD pieces (tile / wall / corner GLBs) as base64 so the app works from
// file:// with no fetch(). Usage: node tools/build-field.mjs [dir-with-glbs]
//
// The source GLBs (from the sim project's public/models/field, ~100k / 23k / 31k triangles) are far too heavy to
// instance 48 tiles + 24 walls + 4 corners (the whole field would be ~4M triangles). So each piece is welded and
// decimated here (meshoptimizer, absolute error budget in metres, vertex normals dropped - the runtime recomputes
// creased normals) and re-written as a minimal GLB. If meshoptimizer cannot be found the originals are embedded as-is.
// Pieces are in metres, tile top at z = 0 (see the sim's scripts/field-model/build.mjs for the local frames).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The field models come from the robot sim project: pass its field folder, or set VIQCAD_SIM to the sim's folder.
const SIM = process.env.VIQCAD_SIM || '';
if (!process.argv[2] && !SIM) { console.error('usage: node tools/build-field.mjs <sim>/public/models/field   (or set VIQCAD_SIM)'); process.exit(1); }
const SRC = path.resolve(process.argv[2] ?? path.join(SIM, 'public', 'models', 'field'));
const OUT = path.join(HERE, '..', 'assets', 'field-data.js');
// absolute decimation error per piece, metres
const ERR = { tile: 0.004, wall: 0.0006, corner: 0.0006 };

let simplifier = null;
for (const base of [path.join(HERE, '..', 'package.json'), ...(SIM ? [path.join(SIM, 'package.json')] : [])]) {
  try {
    const { MeshoptSimplifier } = createRequire(base)('meshoptimizer');
    await MeshoptSimplifier.ready; simplifier = MeshoptSimplifier; break;
  } catch { /* try next */ }
}

function readGlb(buf) {
  const jl = buf.readUInt32LE(12), json = JSON.parse(buf.subarray(20, 20 + jl).toString());
  const bin = buf.subarray(28 + jl);
  const acc = (i) => {
    const a = json.accessors[i], v = json.bufferViews[a.bufferView], off = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const Ctor = a.componentType === 5126 ? Float32Array : a.componentType === 5125 ? Uint32Array : Uint16Array;
    const n = a.count * (a.type === 'VEC3' ? 3 : 1);
    return new Ctor(bin.buffer.slice(bin.byteOffset + off, bin.byteOffset + off + n * Ctor.BYTES_PER_ELEMENT));
  };
  const p = json.meshes[0].primitives[0];
  return { pos: acc(p.attributes.POSITION), idx: Uint32Array.from(acc(p.indices)), color: json.materials?.[0]?.pbrMetallicRoughness?.baseColorFactor ?? [0.95, 0.95, 0.95, 1] };
}

function weld(pos, idx, q = 1e-6) {
  const map = new Map(), remap = new Uint32Array(pos.length / 3), out = [];
  for (let i = 0; i < pos.length / 3; i++) {
    const k = `${Math.round(pos[3 * i] / q)},${Math.round(pos[3 * i + 1] / q)},${Math.round(pos[3 * i + 2] / q)}`;
    let j = map.get(k);
    if (j === undefined) { j = out.length / 3; map.set(k, j); out.push(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]); }
    remap[i] = j;
  }
  const ni = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = remap[idx[t]], b = remap[idx[t + 1]], c = remap[idx[t + 2]];
    if (a !== b && b !== c && a !== c) ni.push(a, b, c);
  }
  return { pos: Float32Array.from(out), idx: Uint32Array.from(ni) };
}

function compact(pos, idx) {
  const remap = new Int32Array(pos.length / 3).fill(-1), out = [], ni = new Uint32Array(idx.length);
  idx.forEach((v, i) => {
    if (remap[v] < 0) { remap[v] = out.length / 3; out.push(pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]); }
    ni[i] = remap[v];
  });
  return { pos: Float32Array.from(out), idx: ni };
}

function writeGlb(pos, idx, color) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], pos[i + a]); hi[a] = Math.max(hi[a], pos[i + a]); }
  const pb = Buffer.from(pos.buffer, pos.byteOffset, pos.byteLength), ib = Buffer.from(idx.buffer, idx.byteOffset, idx.byteLength);
  const bin = Buffer.concat([pb, ib]);
  const json = {
    asset: { version: '2.0', generator: 'viqcad build-field (decimated VEX IQ field CAD, personal/educational use)' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: color, metallicFactor: 0, roughnessFactor: 0.7 } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: 'VEC3', min: lo, max: hi },
      { bufferView: 1, componentType: 5125, count: idx.length, type: 'SCALAR' }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pb.length, target: 34962 }, { buffer: 0, byteOffset: pb.length, byteLength: ib.length, target: 34963 }],
    buffers: [{ byteLength: bin.length }],
  };
  let jb = Buffer.from(JSON.stringify(json)); jb = Buffer.concat([jb, Buffer.alloc((4 - (jb.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + jb.length + 8 + bin.length, 8); head.writeUInt32LE(jb.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jb, bh, bin]);
}

const data = {};
for (const name of ['tile', 'wall', 'corner']) {
  const raw = fs.readFileSync(path.join(SRC, `${name}.glb`));
  let out = raw, note = 'as-is';
  if (simplifier) {
    const g = readGlb(raw), w = weld(g.pos, g.idx);
    const [kept] = simplifier.simplify(w.idx, w.pos, 3, 0, ERR[name], ['ErrorAbsolute']);
    const c = compact(w.pos, kept);
    out = writeGlb(c.pos, c.idx, g.color);
    note = `${g.idx.length / 3} -> ${c.idx.length / 3} tris`;
  }
  data[name] = out.toString('base64');
  console.log(name, note, `${(out.length / 1024).toFixed(0)} KB`);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `// generated by tools/build-field.mjs - VEX IQ field CAD (tile/wall/corner), decimated, base64 GLB\nwindow.CAD_FIELD_GLB = ${JSON.stringify(data)};\n`);
console.log('wrote', OUT);
