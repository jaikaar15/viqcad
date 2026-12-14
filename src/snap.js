// Snapping: connectors in world space, choosing where a moving part plugs in, collision tests, connection graph.
import * as THREE from 'three';
import { doc } from './doc.js';
import { getDefSync } from './library.js';
import { CUBE_ROTS, HALF, quatAngle } from './util.js';

// male -> female, female -> male, female <-> female (stacking, face to face)
// P pin slot, S square shaft slot, H round hole, A square hole, W wheel-hub rim, T tire bore
const FITS = {
  P: { H: 'm' }, S: { H: 'm', A: 'm' }, H: { P: 'f', S: 'f', H: 's', A: 's' }, A: { S: 'f', H: 's', A: 's' },
  W: { T: 'm' }, T: { W: 'f' },
};
export const fitTypes = (t) => Object.keys(FITS[t] || {});
export const fitMode = (a, b) => (FITS[a] && FITS[a][b]) || null;
export { radiusOk, SLOT, rotationCandidates };
export const isMale = (t) => t === 'P' || t === 'S' || t === 'W';
const SLOT = HALF; // default slot thickness: one beam, half a pitch
const radiusOk = (a, b) => !(a.r || b.r) || (a.r && b.r && Math.abs(a.r - b.r) < 0.6);

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3();

export function worldConn(def, M) {
  const n = new THREE.Matrix3().setFromMatrix4(M);
  return def.conn.map((c) => ({ t: c.t, i: c.i, r: c.r, th: c.th, p: c.pv.clone().applyMatrix4(M), a: c.av.clone().applyMatrix3(n).normalize() }));
}

const connCache = new Map(); // uid -> {key, list}
export function partConn(p) {
  const def = getDefSync(p.type); if (!def) return [];
  const key = p.m.join(',');
  const c = connCache.get(p.uid);
  if (c && c.key === key && c.def === def) return c.list;
  const list = worldConn(def, _m.fromArray(p.m)).map((x) => ({ ...x, uid: p.uid }));
  connCache.set(p.uid, { key, list, def });
  return list;
}

// ---------------- collision (voxels) ----------------
const boxCache = new Map();
export function worldBoxOf(p) {
  const def = getDefSync(p.type); if (!def) return null;
  const key = p.m.join(',');
  const c = boxCache.get(p.uid);
  if (c && c.key === key) return c.box;
  const box = def.box.clone().applyMatrix4(_m.fromArray(p.m));
  boxCache.set(p.uid, { key, box });
  return box;
}

const inv = new THREE.Matrix4(), rel = new THREE.Matrix4();
function overlapOneWay(defA, MA, defB, MB, limit) {
  const va = defA.vox, vb = defB.vox; if (!va || !vb) return 0;
  inv.copy(MA).invert(); rel.multiplyMatrices(inv, MB);
  const e = rel.elements; const s = vb.surf; let hits = 0;
  // only test points that land inside A's box
  const lo = defA.box.min, hi = defA.box.max;
  for (let i = 0; i < s.length; i += 3) {
    const x = s[i], y = s[i + 1], z = s[i + 2];
    const px = e[0] * x + e[4] * y + e[8] * z + e[12];
    if (px < lo.x || px > hi.x) continue;
    const py = e[1] * x + e[5] * y + e[9] * z + e[13];
    if (py < lo.y || py > hi.y) continue;
    const pz = e[2] * x + e[6] * y + e[10] * z + e[14];
    if (pz < lo.z || pz > hi.z) continue;
    if (va.getE(px, py, pz)) { hits++; if (hits > limit) return hits; }
  }
  return hits;
}
const _ba = new THREE.Box3(), _bb = new THREE.Box3();
export function overlapCount(defA, MA, defB, MB, limit = 4) {
  // the same part sitting in the same place (a duplicate dropped in place): the surfaces coincide, so the voxel test
  // below never sees one inside the other; catch it by the world boxes matching
  if (defA === defB) {
    _ba.copy(defA.box).applyMatrix4(MA); _bb.copy(defB.box).applyMatrix4(MB);
    if (_ba.min.distanceTo(_bb.min) < 0.5 && _ba.max.distanceTo(_bb.max) < 0.5) return limit + 1;
  }
  const a = overlapOneWay(defA, MA, defB, MB, limit); if (a > limit) return a;
  return a + overlapOneWay(defB, MB, defA, MA, limit);
}

// Parts (by uid) that a def at matrix M would overlap.
export function findOverlaps(def, M, exclude, limit = 4, firstOnly = true) {
  const box = def.box.clone().applyMatrix4(M).expandByScalar(-0.6);
  const out = [];
  for (const p of doc.parts.values()) {
    if (exclude && exclude.has(p.uid)) continue;
    const b = worldBoxOf(p); if (!b || !b.intersectsBox(box)) continue;
    const d = getDefSync(p.type);
    const n = overlapCount(d, _m.fromArray(p.m).clone(), def, M, limit);
    if (n > limit) { out.push(p.uid); if (firstOnly) return out; }
  }
  return out;
}

// ---------------- parts that ride on a shaft ----------------
// Gears, sprockets, pulleys, collars, spacers, bushings, washers, hubs and wheels go on a shaft through their centre
// hole. That hole is the part's bore: snapping prefers putting it on a shaft, and never offers a gear's outer holes
// for a shaft while the bore can take it.
const RIDES_SHAFT = /gear|sprocket|pulley|collar|spacer|bushing|washer|hub|wheel/i;
const NOT_ON_SHAFT = /rack|landing gear|internal ring|ball pin/i;
const SHAFT_CATS = new Set(['Gears', 'Chain & Belts', 'Shafts', 'Wheels']);
export function shaftBore(def) {
  if (def._bore !== undefined) return def._bore;
  let bore = null;
  if (SHAFT_CATS.has(def.cat) && RIDES_SHAFT.test(def.name || '') && !NOT_ON_SHAFT.test(def.name || '')) {
    // the square hole nearest the middle (gears, hubs, collars), else the round one (spacers, washers, idlers)
    for (const t of ['A', 'H']) {
      let bd = Infinity;
      for (const c of def.conn) if (c.t === t) { const d = c.pv.distanceTo(def.center); if (d < bd) { bd = d; bore = c; } }
      if (bore) break;
    }
  }
  def._bore = bore;
  return bore;
}
const SHAFT_PULL = 30;   // how much closer (in screen px) a shaft counts for a part that rides on one
const OFF_BORE = 80;     // a shaft through any other hole of such a part: only if nothing better exists

// ---------------- rotation candidates ----------------
function rotationCandidates(Rt, aLocal, D) {
  // all grid-aligned rotations R (relative to the target part's frame, plus 45° rolls about D) with R*aLocal = D
  const out = []; const qs = [];
  const RtM = new THREE.Matrix4().makeRotationFromQuaternion(Rt);
  for (const C of CUBE_ROTS) {
    const M = new THREE.Matrix4().multiplyMatrices(RtM, C);
    const a = aLocal.clone().transformDirection(M);
    if (a.dot(D) < 0.999) continue;
    const q0 = new THREE.Quaternion().setFromRotationMatrix(M);
    for (let k = 0; k < 8; k++) {
      const q = new THREE.Quaternion().setFromAxisAngle(D, (k * Math.PI) / 4).multiply(q0).normalize();
      if (qs.some((o) => quatAngle(o, q) < 0.01)) continue;
      qs.push(q); out.push(q);
    }
  }
  if (!out.length) {
    // connector axis not on the target's grid: shortest arc
    const q = new THREE.Quaternion().setFromUnitVectors(aLocal.clone().applyQuaternion(Rt).normalize(), D).multiply(Rt);
    out.push(q);
  }
  return out;
}

/**
 * Find the best snap for a moving rigid group.
 *  anchor: {def, q0 (current orientation quaternion), grabConn: index into def.conn (or -1)}
 *  hit: {uid, point, normal} from picking (the part under the cursor), screen: fn(Vector3)->{x,y}, cursor {x,y}
 *  exclude: Set of uids not to snap to / collide with
 *  others: [{def, rel: Matrix4}] extra parts moving with the anchor (rel = inverse(anchorM) * partM)
 *  noCollide: Set of uids it may still overlap (parts it was already inside when the move began)
 *  keepTurn: the user turned the part themselves. Each hole then only offers the orientation nearest theirs (the
 *  same one wherever the hole's axis allows it), and if that one is blocked the ghost shows red there instead of
 *  quietly turning the part some other way.
 */
export function solveSnap({ anchor, hit, screen, cursor, exclude, others = [], slide = 0, preferRot = null, keepTurn = false, noCollide = null }) {
  const def = anchor.def;
  if (!hit || !def.conn.length) return null;
  let mc = def.conn[anchor.grabConn] || null;
  if (!mc) return null;
  // sliding along the axis: pick a coaxial sibling slot
  if (slide) {
    const sib = def.conn.filter((c) => c.t === mc.t && Math.abs(c.av.dot(mc.av)) > 0.999 && c.pv.clone().sub(mc.pv).cross(mc.av).length() < 0.3)
      .map((c) => ({ c, t: c.pv.clone().sub(mc.pv).dot(mc.av) })).sort((x, y) => x.t - y.t);
    const i0 = sib.findIndex((s) => s.c === mc);
    const j = Math.max(0, Math.min(sib.length - 1, i0 + slide));
    mc = sib[j].c;
  }
  // the grabbed connector first; then, for every other kind of connector on the part, the one nearest the grab point,
  // so a part always finds some way to attach (a beam onto a pin, a gear onto a shaft, a tire onto a hub...)
  const anchors = [{ mc, pen: 0 }];
  for (const t of new Set(def.conn.map((c) => c.t))) {
    if (t === mc.t) continue;
    let best = null, bd = Infinity;
    for (const c of def.conn) if (c.t === t) { const d = c.pv.distanceTo(mc.pv); if (d < bd) { bd = d; best = c; } }
    if (best) anchors.push({ mc: best, pen: 10 });
  }
  const bore = shaftBore(def);
  if (bore) { const a = anchors.find((x) => x.mc === bore); if (a) a.pen = 0; else anchors.push({ mc: bore, pen: 0 }); }
  const near = hit.point;
  const nearParts = [];
  for (const p of doc.parts.values()) {
    if (exclude.has(p.uid)) continue;
    const b = worldBoxOf(p); if (!b || b.distanceToPoint(near) > 40) continue;
    nearParts.push(p);
  }
  const q0 = preferRot || anchor.q0;
  const cands = [];
  for (const { mc: m, pen } of anchors) {
    const fits = FITS[m.t]; if (!fits) continue;
    const targets = [];
    for (const p of nearParts) for (const c of partConn(p)) {
      if (!fits[c.t]) continue;
      const tdef = getDefSync(p.type); const tc0 = tdef.conn[c.i];
      if (!radiusOk(m, tc0)) continue;
      const d = c.p.distanceTo(near);
      if (d > (m.r ? m.r + 30 : 30)) continue;
      targets.push({ ...c, d, onHit: p.uid === hit.uid, th: tc0.th });
    }
    targets.sort((a, b) => a.d - b.d);
    for (const tc of targets.slice(0, 14)) {
      const tp = doc.parts.get(tc.uid);
      const Rt = new THREE.Quaternion(); _m.fromArray(tp.m).decompose(_v, Rt, new THREE.Vector3());
      const mode = fits[tc.t];
      const s0 = screen(tc.p); const sd = Math.hypot(s0.x - cursor.x, s0.y - cursor.y);
      const offAbs = mode === 's' ? ((tc.th || SLOT) + (m.th || SLOT)) / 2 : 0;
      for (const flip of [1, -1]) {
        const D = tc.a.clone().multiplyScalar(flip);
        for (const R of rotationCandidates(Rt, m.av, D)) {
          for (const off of offAbs ? [offAbs, -offAbs] : [0]) {
            const pos = tc.p.clone().addScaledVector(tc.a, off).sub(m.pv.clone().applyQuaternion(R));
            const M = new THREE.Matrix4().compose(pos, R, new THREE.Vector3(1, 1, 1));
            const centre = def.center.clone().applyMatrix4(M);
            const side = centre.clone().sub(hit.point).dot(hit.normal);
            const turn = quatAngle(R, q0);
            let score = sd + turn * 22 + (tc.onHit ? 0 : 6) + tc.d * 0.4 + pen;
            if (bore && tc.t === 'S') score += m === bore ? -SHAFT_PULL : OFF_BORE;
            if (side < -0.5) score += 45; // body pushed into the surface the user is pointing at
            cands.push({ M, score, tc, mc: m, R, turn });
          }
        }
      }
    }
  }
  if (!cands.length) return null;
  if (keepTurn) {
    // per target hole (and grabbed connector), only the orientations as close to the user's as that hole allows
    const best = new Map();
    const key = (c) => c.tc.uid + '|' + c.tc.i + '|' + def.conn.indexOf(c.mc);
    for (const c of cands) { const k = key(c); best.set(k, Math.min(best.get(k) ?? Infinity, c.turn)); }
    const kept = cands.filter((c) => c.turn <= best.get(key(c)) + 0.02);
    cands.length = 0; cands.push(...kept);
  }
  cands.sort((a, b) => a.score - b.score);
  // first collision-free candidate among the best few
  let best = null; let tested = 0;
  const hitSet = noCollide && noCollide.size ? new Set([...exclude, ...noCollide]) : exclude;
  for (const c of cands) {
    if (tested > 32) break;
    tested++;
    if (!collidesGroup(def, c.M, others, hitSet)) { best = c; break; }
  }
  if (!best) return { ...cands[0], valid: false };
  return { ...best, valid: true };
}

export function collidesGroup(def, M, others, exclude) {
  if (findOverlaps(def, M, exclude).length) return true;
  for (const o of others) {
    const Mo = new THREE.Matrix4().multiplyMatrices(M, o.rel);
    if (findOverlaps(o.def, Mo, exclude).length) return true;
  }
  return false;
}

// ---------------- connection graph ----------------
// Edges between parts whose male slot sits in a female slot (pin or shaft in a hole).
export function connectionGraph() {
  // a male slot (pin / shaft / hub rim) connects every female it passes through: coaxial, centre within the slot's half-length
  const CS = 4; const cells = new Map(); const key = (x, y, z) => `${x},${y},${z}`;
  const all = [];
  for (const p of doc.parts.values()) {
    const def = getDefSync(p.type);
    for (const c of partConn(p)) {
      const th = def?.conn[c.i]?.th; const cc = { ...c, th };
      all.push(cc); const k = key(Math.round(c.p.x / CS), Math.round(c.p.y / CS), Math.round(c.p.z / CS)); (cells.get(k) || cells.set(k, []).get(k)).push(cc);
    }
  }
  const edges = []; const seen = new Set(); const d = new THREE.Vector3();
  for (const c of all) {
    if (!isMale(c.t)) continue;
    const reach = c.t === 'W' ? 0.9 : SLOT / 2 + 0.3;
    const bx = Math.round(c.p.x / CS), by = Math.round(c.p.y / CS), bz = Math.round(c.p.z / CS);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const list = cells.get(key(bx + dx, by + dy, bz + dz)); if (!list) continue;
      for (const f of list) {
        if (f.uid === c.uid || isMale(f.t)) continue;
        if (!FITS[c.t][f.t]) continue;
        if (Math.abs(f.a.dot(c.a)) < 0.995) continue;
        d.subVectors(f.p, c.p); const along = Math.abs(d.dot(c.a)); const radial = Math.sqrt(Math.max(0, d.lengthSq() - along * along));
        if (radial > 0.6 || along > reach) continue;
        const k = c.uid + '|' + f.uid + '|' + f.i;
        if (seen.has(k)) continue; seen.add(k);
        edges.push({ male: c.uid, female: f.uid, mt: c.t, ft: f.t, p: c.p, a: c.a, mi: c.i, fi: f.i });
      }
    }
  }
  return edges;
}

// Parts reachable from a start set through connections.
export function connectedComponent(start, edges = connectionGraph()) {
  const adj = new Map();
  for (const e of edges) { (adj.get(e.male) || adj.set(e.male, []).get(e.male)).push(e.female); (adj.get(e.female) || adj.set(e.female, []).get(e.female)).push(e.male); }
  const out = new Set(start); const stack = [...start];
  while (stack.length) { const u = stack.pop(); for (const v of adj.get(u) || []) if (!out.has(v)) { out.add(v); stack.push(v); } }
  return out;
}

// The connector of a part nearest to a local point.
export function nearestConn(def, localPoint, types) {
  let best = -1, bd = Infinity;
  def.conn.forEach((c, i) => { if (types && !types.includes(c.t)) return; const d = c.pv.distanceTo(localPoint); if (d < bd) { bd = d; best = i; } });
  return best;
}
