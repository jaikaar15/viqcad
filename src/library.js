// Part library: catalogue, lazy loading of part files, decoding. Which parts exist on this computer depends on what
// the person converted from their own VEX download (see partstore.js and feat-parts.js).
import * as THREE from 'three';
import { b64ToBytes, inflateRaw } from './util.js';
import { store, loadPartScript } from './partstore.js';

export const catalog = (window.CAD_CATALOG || []).slice();
export const byId = new Map(catalog.map((p) => [p.id, p]));

// Procedural parts (pneumatics etc.) register here: id -> { entry, build: () => def }
const procedural = new Map();
export function registerProcedural(entry, build) {
  if (!byId.has(entry.id)) { catalog.push(entry); byId.set(entry.id, entry); }
  procedural.set(entry.id, build);
}

const defs = new Map();      // id -> def (decoded)
const loading = new Map();   // id -> promise

// Which part files this computer has: all of them when they're bundled beside the app, otherwise the ones in the store.
const bundled = !!window.CAD_PARTS_BUNDLED;
const available = new Set();
export const partsBundled = () => bundled;
export function isAvailable(id) { return bundled || procedural.has(id) || available.has(id); }
/** How many VEX parts can be used here (procedural ones not counted). */
export function partCount() { return bundled ? catalog.filter((p) => !procedural.has(p.id)).length : available.size; }
const changed = () => window.dispatchEvent(new Event('cad-catalog'));

function addEntry(e) {
  if (!e || !e.id) return;
  const i = catalog.findIndex((p) => p.id === e.id);
  if (i < 0) catalog.push(e); else catalog[i] = { ...catalog[i], ...e };
  byId.set(e.id, catalog.find((p) => p.id === e.id));
}
/** At start-up: find out which parts this computer has. */
export async function initParts() {
  if (bundled) return;
  try {
    const { ids, catalog: extra } = await store.list();
    for (const e of extra || []) if (!byId.has(e.id)) addEntry(e);   // parts VEX added after this copy of VIQCAD
    for (const id of ids) available.add(id);
  } catch (e) { console.warn('could not list the stored parts', e); }
  changed();
}
/** After an import: these parts can now be used. */
export function addParts(entries) {
  for (const e of entries) { addEntry(e); available.add(e.id); }
  changed();
}
/** After "remove all parts". */
export function forgetParts() {
  available.clear();
  for (const id of [...defs.keys()]) if (!procedural.has(id)) defs.delete(id);
  changed();
}

function loadPartFile(id) {
  if (bundled) return loadPartScript('parts/' + encodeURIComponent(id) + '.js', id);
  if (!available.has(id)) return Promise.reject(new Error('missing part file ' + id + ' (get the VEX parts first)'));
  return store.get(id);
}

export function getDefSync(id) { return defs.get(id); }

export function loadDef(id) {
  if (defs.has(id)) return Promise.resolve(defs.get(id));
  if (loading.has(id)) return loading.get(id);
  const p = (async () => {
    let def;
    if (procedural.has(id)) def = procedural.get(id)();
    else def = await decode(id, await loadPartFile(id));
    finishDef(def);
    defs.set(id, def);
    loading.delete(id);
    return def;
  })();
  p.catch(() => loading.delete(id));
  loading.set(id, p);
  return p;
}

async function decode(id, b64) {
  const bytes = await inflateRaw(b64ToBytes(b64));
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hl = dv.getUint32(0, true);
  const h = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + hl)));
  let off = 4 + hl; off += (4 - (off % 4)) % 4;
  const take = (n) => { const b = bytes.slice(off, off + n); off += n; off += (4 - (off % 4)) % 4; return b.buffer; };
  const posQ = new Uint16Array(take(h.nv * 6));
  const nrm = new Int8Array(take(h.nv * 3));
  const idx = h.big ? new Uint32Array(take(h.ni * 4)) : new Uint16Array(take(h.ni * 2));
  const [nx, ny, nz] = h.vox.d;
  const vox = new Uint8Array(take(Math.ceil((nx * ny * nz) / 8)));
  const lo = h.box[0], hi = h.box[1];
  const pos = new Float32Array(h.nv * 3);
  for (let i = 0; i < h.nv; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = lo[k] + (posQ[i * 3 + k] / 65535) * (hi[k] - lo[k]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3, true));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  h.groups.forEach((gr, i) => g.addGroup(gr.s, gr.c, i));
  g.computeBoundingBox(); g.computeBoundingSphere();
  return {
    id, name: h.name, partNo: h.partNo, cat: h.cat, geom: g, groupColors: h.groups.map((gr) => gr.col),
    box: new THREE.Box3(new THREE.Vector3(...lo), new THREE.Vector3(...hi)),
    conn: h.conn, vox: { o: h.vox.o, d: h.vox.d, r: h.vox.r, bits: vox }, sym: h.sym, vol: h.vol,
  };
}

// Precompute collision helpers and connector vectors.
function finishDef(def) {
  def.conn = def.conn.map((c, i) => ({ ...c, i, pv: new THREE.Vector3(...c.p), av: new THREE.Vector3(...c.a).normalize() }));
  if (!def.box) { def.geom.computeBoundingBox(); def.box = def.geom.boundingBox.clone(); }
  def.center = def.box.getCenter(new THREE.Vector3());
  const v = def.vox;
  if (v) {
    const [nx, ny, nz] = v.d;
    const get = (x, y, z) => { if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return 0; const i = (x * ny + y) * nz + z; return (v.bits[i >> 3] >> (i & 7)) & 1; };
    // eroded grid (solid with all 6 neighbours solid) for tolerant overlap tests
    const er = new Uint8Array(v.bits.length);
    const surf = [];
    let count = 0;
    for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) {
      if (!get(x, y, z)) continue;
      count++;
      const inner = get(x + 1, y, z) && get(x - 1, y, z) && get(x, y + 1, z) && get(x, y - 1, z) && get(x, y, z + 1) && get(x, y, z - 1);
      if (inner) { const i = (x * ny + y) * nz + z; er[i >> 3] |= 1 << (i & 7); }
      else surf.push(v.o[0] + (x + 0.5) * v.r, v.o[1] + (y + 0.5) * v.r, v.o[2] + (z + 0.5) * v.r);
    }
    v.eroded = er; v.surf = new Float32Array(surf); v.count = count;
    v.getE = (px, py, pz) => {
      const x = Math.floor((px - v.o[0]) / v.r), y = Math.floor((py - v.o[1]) / v.r), z = Math.floor((pz - v.o[2]) / v.r);
      if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return 0;
      const i = (x * ny + y) * nz + z; return (er[i >> 3] >> (i & 7)) & 1;
    };
  }
  // best mirror axis: the local axis whose mirror image best matches the part
  if (def.sym) {
    const s = def.sym; let k = 0; if (s[1] > s[k]) k = 1; if (s[2] > s[k]) k = 2;
    def.mirrorAxis = k; def.mirrorScore = s[k]; def.mirrorCenter = s[3 + k];
  } else { def.mirrorAxis = 2; def.mirrorScore = 1; def.mirrorCenter = def.center.getComponent(2); }
}

// ----- categories for the library UI -----
export const GROUPS = [
  { name: 'Structure', cats: ['Beams', 'Plates', 'Connectors', 'Standoffs', 'Pins'] },
  { name: 'Motion', cats: ['Shafts', 'Gears', 'Chain & Belts', 'Wheels'] },
  { name: 'Electronics', cats: ['Electronics', 'Pneumatics'] },
  { name: 'Other', cats: ['Special', 'Game'] },
];

export function searchParts(q, cat) {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  return catalog.filter((p) => {
    if (p.hidden || !isAvailable(p.id)) return false;
    if (cat && cat !== 'All' && p.cat !== cat) return false;
    const hay = (p.name + ' ' + p.partNo + ' ' + p.cat).toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}
