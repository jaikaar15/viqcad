// Part library: catalogue, lazy loading of part files, decoding. Which parts exist on this computer depends on what
// the person converted from their own VEX download (see partstore.js and feat-parts.js).
import * as THREE from 'three';
import { b64ToBytes, inflateRaw } from './util.js';
import { store, loadPartScript } from './partstore.js';
import { fixConnectors } from './conn-fix.js';
import { category } from './partconv.js';

// the category is worked out again from the name, so parts converted by an older version land in the right one too
const sorted = (e) => (e.name && !e.procedural ? { ...e, cat: category(e.name) } : e);
export const catalog = (window.CAD_CATALOG || []).map(sorted);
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
  if (!e || !e.id) return; e = sorted(e);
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
    id, name: h.name, partNo: h.partNo, cat: category(h.name), geom: g, groupColors: h.groups.map((gr) => gr.col),
    box: new THREE.Box3(new THREE.Vector3(...lo), new THREE.Vector3(...hi)),
    conn: fixConnectors(h), vox: { o: h.vox.o, d: h.vox.d, r: h.vox.r, bits: vox }, sym: h.sym, vol: h.vol,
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
    v.solidAt = (px, py, pz) => get(Math.floor((px - v.o[0]) / v.r), Math.floor((py - v.o[1]) / v.r), Math.floor((pz - v.o[2]) / v.r));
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

// ----- search: everyday words, "1 x 4", "12t" and small typos all find the part -----
const SAME = { axle: 'shaft', axles: 'shaft', rod: 'shaft', tyre: 'tire', tyres: 'tire', colour: 'color', cog: 'gear', cogs: 'gear', peg: 'pin', pegs: 'pin', elastic: 'band', engine: 'motor', ultrasonic: 'distance', sonar: 'distance', button: 'bumper', remote: 'controller', joystick: 'controller', piston: 'cylinder', led: 'touch', computer: 'brain', girder: 'beam' };
const words = (s) => s.toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean);
let vocab = null; // every word used in a part name, for typos
function typo(t) {
  vocab ||= new Set(catalog.flatMap((p) => words(p.name + ' ' + p.cat)).filter((w) => w.length > 3 && !/\d/.test(w)));
  let best = null, bd = t.length > 5 ? 3 : 2;
  for (const w of vocab) { if (Math.abs(w.length - t.length) >= bd) continue; const d = editDistance(t, w); if (d < bd) { bd = d; best = w; } }
  return best;
}
function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; }
  return row[b.length];
}
/** How well one search word matches a part: 0 is not at all. */
function wordScore(t, name, ws, rest) {
  const size = /^(\d+)x(\d+)$/.exec(t);
  if (size) return ws.includes(t) ? 6 : ws.includes(size[2] + 'x' + size[1]) ? 4 : 0;
  if (/^[\d.]+$/.test(t)) return ws.some((w) => w === t || w === t + 'x' || w === '#' + t) ? 5 : ws.some((w) => w.startsWith(t)) ? 2 : rest.includes(t) ? 1 : 0;
  let best = 0;
  for (const v of t.endsWith('s') && t.length > 3 ? [t, t.slice(0, -1)] : [t]) best = Math.max(best, ws.includes(v) ? 5 : ws.some((w) => w.startsWith(v)) ? 4 : rest.includes(v) ? 2 : name.includes(v) ? 1 : 0);
  return best;
}
export function searchParts(q, cat) {
  const list = catalog.filter((p) => !p.hidden && isAvailable(p.id) && (!cat || cat === 'All' || p.cat === cat));
  const text = q.toLowerCase().replace(/(\d)\s*[x×*]\s*(?=\d)/g, '$1x').replace(/(\d+)\s*t\b/g, '$1 tooth').replace(/\b(\d+)-tooth/g, '$1 tooth');
  const terms = text.split(/[\s,]+/).filter(Boolean); if (!terms.length) return list;
  const run = (ts) => {
    const hits = [];
    for (const p of list) {
      const name = p.name.toLowerCase(), ws = words(p.name), rest = (p.partNo + ' ' + p.cat).toLowerCase(); let sum = 0;
      for (const t of ts) { let s = wordScore(t, name, ws, rest); if (!s && SAME[t]) s = wordScore(SAME[t], name, ws, rest) * 0.9; if (!s) { sum = 0; break; } sum += s; }
      if (sum) hits.push([p, sum + (name === text ? 10 : name.startsWith(text) ? 3 : 0) - ws.length * 0.05 - (/\(weak\)/.test(name) ? 0.2 : 0)]);
    }
    return hits.sort((a, b) => b[1] - a[1] || list.indexOf(a[0]) - list.indexOf(b[0])).map((h) => h[0]);
  };
  const found = run(terms); if (found.length) return found;
  const fixed = terms.map((t) => (t.length > 3 && !/\d/.test(t) && !SAME[t] && !list.some((p) => (p.name + ' ' + p.cat).toLowerCase().includes(t)) ? typo(t) || t : t));
  return fixed.join() === terms.join() ? found : run(fixed);
}
