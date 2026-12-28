// Other lengths of the same part: which ones VEX makes, and where the part goes when one end stays put. Nothing is changed here.
import * as THREE from 'three';
import { doc } from './doc.js';
import { catalog, byId, loadDef, getDefSync, isAvailable } from './library.js';
import { findOverlaps, joinsAt } from './snap.js';

const KINDS = new Set(['Beams', 'Plates', 'Shafts', 'Standoffs']), AX = ['x', 'y', 'z'];
/** "2x12 Beam" → the 2x beams, by length; "4x Pitch Shaft" → the shafts. */
const split = (name) => { let m = /^(\d+)x(\d+) (.+)$/.exec(name); if (m) return [`${m[1]}x ${m[3]}`, +m[2]]; m = /^([\d.]+)x (Pitch .+)$/.exec(name); return m ? [m[2], +m[1]] : null; };
const families = new Map();
/** Every length of this kind of part, shortest first: [{ n, id, name }]; null when there is only the one. */
export function lengthsOf(type) {
  if (families.has(type)) return families.get(type);
  const p = byId.get(type), s = p && KINDS.has(p.cat) && !/Corner|Angle|Snap/.test(p.name) && split(p.name); let out = null;
  if (s) {
    const by = new Map(); for (const q of catalog) { if (q.cat !== p.cat || q.hidden || (!isAvailable(q.id) && q.id !== type)) continue; const t = split(q.name); if (t && t[0] === s[0] && (q.id === type || !by.has(t[1]) || t[1] !== s[1])) { if (q.id === type || by.get(t[1])?.id !== type) by.set(t[1], { n: t[1], id: q.id, name: q.name }); } }
    if (by.size > 1) out = [...by.values()].sort((a, b) => a.n - b.n);
  }
  families.set(type, out); return out;
}
const size = (d, k) => d.box.max[AX[k]] - d.box.min[AX[k]];
/** The way it gets longer (0 x, 1 y, 2 z), from two lengths of it; -1 when they differ in some other way too. */
export function longWay(a, b) { const w = [0, 1, 2].filter((k) => Math.abs(size(a, k) - size(b, k)) > 0.8); return w.length === 1 ? w[0] : -1; }
/** Loads the lengths next to this one and says which way it stretches: { list, i, axis } or null. */
export async function readyToStretch(type) {
  const list = lengthsOf(type); if (!list) return null; const i = list.findIndex((x) => x.id === type), own = await loadDef(type).catch(() => null); if (!own) return null;
  for (const j of [i + 1, i - 1]) { const d = list[j] && (await loadDef(list[j].id).catch(() => null)); if (!d) continue; const axis = longWay(own, d); if (axis >= 0) return { list, i, axis }; }
  return null;
}
/** Where `to` goes so that the end of `from` that isn't being pulled stays put. end: 1 pulls the far (+) end, -1 the near one. */
export function shiftFor(from, to, axis, end) {
  const k = AX[axis], s = end > 0 ? from.box.min[k] - to.box.min[k] : from.box.max[k] - to.box.max[k], q = Math.round(s / 3.175) * 3.175; // holes stay on the hole grid
  return new THREE.Vector3().setComponent(axis, Math.abs(q - s) < 0.35 ? q : s);
}
/** One length tried on a part: { id, m, shift, hits, lost, joins }. hits: the parts it would newly go into; lost: how many pins and holes it leaves. */
export function tryLength(part, type0, m0, id, axis, end, free = false) {
  const from = getDefSync(type0), to = getDefSync(id); if (!from || !to || (id !== type0 && longWay(from, to) !== axis)) return null;
  const M0 = new THREE.Matrix4().fromArray(m0), shift = shiftFor(from, to, axis, end), M = M0.clone().multiply(new THREE.Matrix4().makeTranslation(shift)), me = new Set([part.uid]);
  // a rubber band or a note keeps its place on the part
  const gone = [...doc.bands.values()].some((b) => (b.posts || []).some((q) => q.part === part.uid && q.p[axis] - shift.getComponent(axis) > to.box.max[AX[axis]] + 0.5 || q.part === part.uid && q.p[axis] - shift.getComponent(axis) < to.box.min[AX[axis]] - 0.5));
  let hits = []; if (!free && size(to, axis) > size(from, axis)) { const was = new Set([part.uid, ...findOverlaps(from, M0, me, 4, false)]); hits = findOverlaps(to, M, was, 4, false); }
  const on = (d, m) => new Set(joinsAt([{ def: d }], m, me).map((j) => j.uid + '|' + j.p.toArray().map((x) => Math.round(x)).join())), a = on(from, M0), b = on(to, M);
  return { id, m: M.toArray(), shift, hits, band: gone, lost: Math.max(0, a.size - b.size), more: Math.max(0, b.size - a.size), joins: b.size };
}
/** Puts it there. Notes and rubber bands on the part stay where they were. */
export function setLength(part, r) {
  part.type = r.id; part.m = r.m; const s = r.shift.toArray();
  for (const b of doc.bands.values()) for (const q of b.posts || []) if (q.part === part.uid) q.p = q.p.map((x, k) => x - s[k]);
  for (const c of doc.comments.values()) if (c.part === part.uid && c.local) c.local = c.local.map((x, k) => x - s[k]);
}
