// Snapping: connectors in world space, choosing where a moving part plugs in, collision tests, connection graph.
import * as THREE from 'three';
import { doc, isPartVisible } from './doc.js';
import { getDefSync } from './library.js';
import { CUBE_ROTS, HALF, PITCH, quatAngle } from './util.js';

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

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _w = new THREE.Vector3();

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
  if (c && c.key === key && c.def === def) return c.box;
  const box = def.box.clone().applyMatrix4(_m.fromArray(p.m));
  boxCache.set(p.uid, { key, def, box });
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

// A tire is pressed onto its hub, and the lugs inside it sit tight in the hub's slots: they touch a little even when
// everything is right. More than this and the lugs aren't in the slots.
export const TIRE_GRIP = 14;
const _tp = new THREE.Vector3(), _tq = new THREE.Vector3(), _ta = new THREE.Vector3(), _tb = new THREE.Vector3();
export function tireOnHub(defA, MA, defB, MB) {
  for (const a of defA.conn) if (a.t === 'W' || a.t === 'T') for (const b of defB.conn) {
    if (b.t !== (a.t === 'W' ? 'T' : 'W') || !radiusOk(a, b)) continue;
    if (_tp.copy(a.pv).applyMatrix4(MA).distanceTo(_tq.copy(b.pv).applyMatrix4(MB)) < 0.6 && Math.abs(_ta.copy(a.av).transformDirection(MA).dot(_tb.copy(b.av).transformDirection(MB))) > 0.99) return true;
  }
  return false;
}

// Parts (by uid) that a def at matrix M would overlap.
export function findOverlaps(def, M, exclude, limit = 4, firstOnly = true) {
  const box = def.box.clone().applyMatrix4(M).expandByScalar(-0.6);
  const out = [];
  for (const p of doc.parts.values()) {
    if (exclude && exclude.has(p.uid)) continue;
    const b = worldBoxOf(p); if (!b || !b.intersectsBox(box)) continue;
    const d = getDefSync(p.type);
    const Mp = _m.fromArray(p.m).clone(), lim = Math.max(limit, tireOnHub(d, Mp, def, M) ? TIRE_GRIP : 0);
    if (overlapCount(d, Mp, def, M, lim) > lim) { out.push(p.uid); if (firstOnly) return out; }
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
// The hole of a part that is made to take a shaft: the bore above, and also a motor's socket, or the square hole of a
// ratchet, a cam, a spool, a knob or a lock beam.
const NO_SOCKET = new Set(['Plates', 'Connectors']);
export function shaftSocket(def) {
  if (def._socket !== undefined) return def._socket;
  let s = shaftBore(def);
  if (!s && !NO_SOCKET.has(def.cat)) { let bd = Infinity; for (const c of def.conn) if (c.t === 'A') { const d = c.pv.distanceTo(def.center); if (d < bd) { bd = d; s = c; } } }
  return (def._socket = s || null);
}
export const isMotorDef = (def) => def.cat === 'Electronics' && /motor/i.test(def.name || '');
const SHAFT_PULL = 30;   // how much closer (in screen px) a shaft counts for a part that rides on one
const OFF_BORE = 80;     // a shaft through any other hole of such a part: only if nothing better exists
const LINED_UP = 9;      // each of a motor's screw holes that ends up flat against a hole of the robot, ready for a pin

// ---------------- rotation candidates ----------------
function rotationCandidates(Rt, aLocal, D, square = false) {
  // all grid-aligned rotations R (relative to the target part's frame, plus 45° rolls about D) with R*aLocal = D
  // square: a square shaft in a square hole, which only goes in at quarter turns
  const out = []; const qs = [];
  const RtM = new THREE.Matrix4().makeRotationFromQuaternion(Rt);
  for (const C of CUBE_ROTS) {
    const M = new THREE.Matrix4().multiplyMatrices(RtM, C);
    const a = aLocal.clone().transformDirection(M);
    if (a.dot(D) < 0.999) continue;
    const q0 = new THREE.Quaternion().setFromRotationMatrix(M);
    for (let k = 0; k < 8; k += square ? 2 : 1) {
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

// ---------------- more than one pin at once ----------------
// Two pins (or shafts) some holes apart decide how a beam has to lie to go on both, at whatever angle they stand. These
// find those poses, so nobody has to turn and shift the beam until it fits.
const FIT_OFF = 0.35;      // how far a hole may be off its pin, in mm
const FIT_WIN = 110;       // how much closer (in screen px) a pose on two pins counts than one on a single pin
const FIT_TURN = 0.42;     // a part the user turned still goes onto two pins if that takes less than this much more turn
const FIT_MAX = 160;       // more holes than this on what is being moved: only those nearest the one it is held by
const depthOk = (a, b) => (a === 'S' || b === 'S' ? SLOT / 2 + 0.3 : 0.5);

/** The free holes and pins of what is being moved, in the frame of its first part. */
function movingConns(def, others, mc) {
  const all = []; const add = (d, rel) => { const sock = shaftSocket(d); for (const c of d.conn) if (c.t === 'H' || (rel || others.length) && c.t === 'P') all.push({ c, t: c.t, r: c.r, pv: rel ? c.pv.clone().applyMatrix4(rel) : c.pv, av: rel ? c.av.clone().transformDirection(rel) : c.av, noShaft: !!sock && c !== sock, own: !rel }); };
  add(def, null); for (const o of others) add(o.def, o.rel);
  // a hole with one of its own pins in it is taken, and so is that end of the pin
  const taken = new Set(); if (others.length) for (const a of all) if (a.t === 'P') for (const b of all) if (b.t === 'H' && a.pv.distanceToSquared(b.pv) < 0.4 && Math.abs(a.av.dot(b.av)) > 0.99) { taken.add(a); taken.add(b); }
  const free = all.filter((x) => !taken.has(x));
  return free.length > FIT_MAX ? free.sort((a, b) => a.pv.distanceToSquared(mc.pv) - b.pv.distanceToSquared(mc.pv)).slice(0, FIT_MAX) : free;
}
const perp = (a) => (Math.abs(a.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0)).cross(a).normalize();
/** Pairs of them that are parallel, by how far apart they are: `gap` mm across, `rise` mm along the axis, `at` the angle the other one is at. */
function pairsOf(list) {
  const by = new Map(); const d = new THREE.Vector3();
  for (const a of list) {
    const e = perp(a.av), f = a.av.clone().cross(e); a.e = e; a.f = f;
    for (const b of list) {
      if (a === b || a.t !== b.t || Math.abs(a.av.dot(b.av)) < 0.999) continue;
      d.subVectors(b.pv, a.pv); const rise = d.dot(a.av), u = d.dot(e), v = d.dot(f), gap = Math.hypot(u, v); if (gap < 3) continue;
      const k = Math.round(gap); (by.get(k) || by.set(k, []).get(k)).push({ a, b, gap, rise, at: Math.atan2(v, u) });
    }
  }
  return by;
}
/** What could go into (or onto) the moving part beside `tc`: parallel to it and level with it, up to `reach` mm away, one for each line. */
function besides(tc, reach, exclude) {
  const lines = new Map(); const v = new THREE.Vector3(), e = perp(tc.a), f = tc.a.clone().cross(e);
  for (const p of doc.parts.values()) {
    if (exclude.has(p.uid)) continue; const b = worldBoxOf(p); if (!b || b.distanceToPoint(tc.p) > reach) continue;
    for (const c of partConn(p)) {
      if (tc.t === 'H' ? c.t !== 'H' : c.t !== 'P' && c.t !== 'S') continue;
      if (Math.abs(c.a.dot(tc.a)) < 0.999) continue;
      v.subVectors(c.p, tc.p); const along = v.dot(tc.a); if (Math.abs(along) > depthOk(c.t, tc.t)) continue;
      const x = v.dot(e), y = v.dot(f), gap = Math.hypot(x, y); if (gap < 3 || gap > reach + FIT_OFF) continue;
      const k = Math.round(x) + ',' + Math.round(y), was = lines.get(k); if (was && Math.abs(was.along) <= Math.abs(along)) continue;
      // a hole can sit anywhere along a shaft, so there the pin says how deep the part goes
      lines.set(k, { t: c.t, uid: p.uid, i: c.i, r: getDefSync(p.type).conn[c.i].r, along, gap, at: Math.atan2(y, x), shift: tc.t === 'S' && c.t === 'P' ? along : 0 });
    }
  }
  return { e, list: [...lines.values()] };
}
/** Poses of the moving part that put two or more pins in at once, `tc` being one of them: [{ M, R, on, g }], `on` how many. */
function fitPoses(tc, pairs, exclude) {
  const reach = Math.max(0, ...pairs.keys()) + 0.5; if (reach < 3) return [];
  const { e, list } = besides(tc, reach, exclude); if (!list.length) return [];
  const want = tc.t === 'H' ? 'P' : 'H', td = getDefSync(doc.parts.get(tc.uid).type), tr = td.conn[tc.i].r, goes = (g, t, r) => !(t === 'S' && g.noShaft) && radiusOk(g, { r });
  // with one hole on this pin, all that is left is which way round: every other pin votes for the turns that bring a hole to it
  const votes = new Map(), TAU = Math.PI * 2, STEP = 0.012;
  for (const o of list) for (const near of [-1, 0, 1]) for (const q of pairs.get(Math.round(o.gap) + near) || []) {
    if (q.a.t !== want || Math.abs(q.gap - o.gap) > FIT_OFF || !goes(q.a, tc.t, tr) || !goes(q.b, o.t, o.r)) continue;
    for (const flip of [1, -1]) {
      if (Math.abs(q.rise * flip - (o.along - o.shift)) > depthOk(tc.t, o.t)) continue;
      const roll = ((o.at * flip - q.at) % TAU + TAU) % TAU, k = Math.round(roll / STEP), n = Math.round(TAU / STEP);
      let mine = votes.get(q.a); if (!mine) votes.set(q.a, (mine = new Map()));
      const id = (i) => flip * (1 + ((i % n) + n) % n), v = mine.get(id(k)) || mine.get(id(k - 1)) || mine.get(id(k + 1));
      if (!v) mine.set(id(k), { flip, roll, gap: o.gap, shift: o.shift, by: new Set([o]) });
      else { v.by.add(o); if (o.gap > v.gap) { v.gap = o.gap; v.roll = roll; } if (o.shift) v.shift = o.shift; } // the farthest pin gives the best angle
    }
  }
  const Rt = new THREE.Quaternion(); _m.fromArray(doc.parts.get(tc.uid).m).decompose(_v, Rt, new THREE.Vector3());
  const out = [], B1 = new THREE.Matrix4(), B2 = new THREE.Matrix4(), D = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), grids = new Map();
  for (const [g, mine] of votes) for (const v of mine.values()) {
    D.copy(tc.a).multiplyScalar(v.flip);
    B1.makeBasis(g.e, g.av, _v.crossVectors(g.e, g.av)); B2.makeBasis(e, D, _w.crossVectors(e, D));
    let R = new THREE.Quaternion().setFromAxisAngle(D, v.roll).multiply(_q.setFromRotationMatrix(B2.multiply(B1.transpose())));
    // as good as square to the part it goes on: then exactly square
    const k = v.flip + '|' + g.av.x.toFixed(2) + g.av.y.toFixed(2) + g.av.z.toFixed(2), grid = grids.get(k) || grids.set(k, rotationCandidates(Rt, g.av, D)).get(k);
    R = (grid.find((q) => quatAngle(q, R) * v.gap < FIT_OFF) || R).clone();
    const pos = tc.p.clone().addScaledVector(tc.a, v.shift).sub(_v.copy(g.pv).applyQuaternion(R));
    out.push({ M: new THREE.Matrix4().compose(pos, R, one), R, on: v.by.size + 1, g });
  }
  return out;
}
/** The same for two poses of a part that fill the same space (a beam turned end for end), so one test does for both. */
function filled(def, M) {
  const b = _ba.copy(def.box).applyMatrix4(M); let k = [...b.min.toArray(), ...b.max.toArray()].map((n) => Math.round(n * 2)).join(), s = 0;
  for (const c of def.conn) { _v.copy(c.pv).applyMatrix4(M).sub(b.min); s += _v.x * _v.y + _v.y * _v.z + _v.z * _v.x + _v.x * _v.x * 0.37 + _v.y * _v.y * 0.61; }
  return k + '|' + Math.round(s / 4);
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
export function solveSnap({ anchor, hit, screen, cursor, exclude, others = [], slide = 0, preferRot = null, keepTurn = false, noCollide = null, chosen = false, eye = null }) {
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
  // chosen: the user picked this hole or pin with Tab, so the others only step in when it can't go anywhere
  const anchors = [{ mc, pen: 0 }]; const other = chosen ? 90 : 10;
  for (const t of new Set(def.conn.map((c) => c.t))) {
    if (t === mc.t) continue;
    let best = null, bd = Infinity;
    for (const c of def.conn) if (c.t === t) { const d = c.pv.distanceTo(mc.pv); if (d < bd) { bd = d; best = c; } }
    if (best) anchors.push({ mc: best, pen: other });
  }
  const bore = chosen ? null : shaftSocket(def), motor = isMotorDef(def);
  // a corner connector plugs in by its pins, turned to face what is being pointed at
  const plug = !chosen && mc.t === 'P' && plugPin(def), qPlug = plug && !keepTurn ? new THREE.Quaternion().setFromUnitVectors(plugDir(def, mc).applyQuaternion(anchor.q0), hit.normal.clone().negate()).multiply(anchor.q0) : null;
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
  // a tilted part that lies parallel to another one here (a copy of a 4-bar's arm) can stay parallel to it
  const tilt = !onGrid(q0) && parallelNear(q0, near, exclude);
  const far = (tc) => { const s = screen(tc.p); return Math.hypot(s.x - cursor.x, s.y - cursor.y); };
  // would the body be on the wrong side of the surface pointed at?
  const intoOf = (tc) => {
    // a part that goes round the shaft or pin being pointed at has its body on every side of it
    const across = tc.onHit && Math.abs(tc.a.dot(hit.normal)) < 0.5, around = across && (tc.t === 'S' || tc.t === 'P' || tc.t === 'W');
    // pointing at the wall of a hole or at a rib beside it: which way that wall faces says nothing about the hole, so
    // the part goes in from the side it is seen from
    const face = across && eye && Math.abs(tc.a.dot(eye)) > 0.2 ? tc.a.clone().multiplyScalar(Math.sign(tc.a.dot(eye))) : hit.normal, from = face === hit.normal ? hit.point : tc.p;
    return (M) => !around && def.center.clone().applyMatrix4(M).sub(from).dot(face) < -0.5;
  };
  // a motor goes flat against the beam or plate with its screw holes on theirs: the holes around it, to compare with
  const flats = motor ? nearHoles(near, exclude) : null;
  // a motor's socket is only half a pitch deep, so what goes in is an end of the shaft, not the middle of it
  const ends = shaftEnds(def), rows = !chosen && mc.t === 'H' && (def.cat === 'Beams' || def.cat === 'Plates') && !betweenRows(def).has(mc);
  // a shaft pointed at a motor is meant for its drive socket, wherever on the motor the pointer is, and so is a motor pointed at a shaft
  const hitDef = (ends || (motor && bore)) && doc.parts.has(hit.uid) ? getDefSync(doc.parts.get(hit.uid).type) : null;
  const drive = !chosen && ends && hitDef && isMotorDef(hitDef) ? shaftSocket(hitDef) : null, onto = motor && bore && hitDef && shaftEnds(hitDef);
  for (const { mc: m, pen } of anchors) {
    const fits = FITS[m.t]; if (!fits) continue;
    const targets = [];
    for (const p of nearParts) for (const c of partConn(p)) {
      if (!fits[c.t]) continue;
      const tdef = getDefSync(p.type); const tc0 = tdef.conn[c.i];
      if (!radiusOk(m, tc0)) continue;
      const d = c.p.distanceTo(near);
      const driven = p.uid === hit.uid && (drive ? tc0 === drive : !!onto && m === bore);
      if (d > (m.r ? m.r + 30 : 30) && !driven) continue;
      targets.push({ ...c, d, onHit: p.uid === hit.uid, th: tc0.th, driven });
    }
    targets.sort((a, b) => b.driven - a.driven || a.d - b.d);
    for (const tc of targets.slice(0, 14)) {
      const tp = doc.parts.get(tc.uid);
      const Rt = new THREE.Quaternion(); _m.fromArray(tp.m).decompose(_v, Rt, new THREE.Vector3());
      const mode = fits[tc.t];
      const tdef = getDefSync(tp.type), toMotor = ends && isMotorDef(tdef), socket = m.t === 'S' || toMotor ? shaftSocket(tdef) : null;
      const blind = toMotor && m.t === 'S' && tdef.conn[tc.i] === socket;
      const sd = far(tc);
      const offAbs = mode === 's' ? ((tc.th || SLOT) + (m.th || SLOT)) / 2 : 0;
      const into = intoOf(tc);
      const square = (m.t === 'A' && tc.t === 'S') || (m.t === 'S' && tc.t === 'A');
      for (const [mk, endPen] of blind ? ends : [[m, 0]]) for (const flip of [1, -1]) {
        const D = tc.a.clone().multiplyScalar(flip);
        const ways = rotationCandidates(Rt, mk.av, D, square);
        if (tilt && !square && mk.av.clone().applyQuaternion(q0).dot(D) > 0.9995 && !ways.some((R) => quatAngle(R, q0) < 0.01)) ways.push(q0.clone());
        for (const R of ways) {
          for (const off of offAbs ? [offAbs, -offAbs] : [0]) {
            const pos = tc.p.clone().addScaledVector(tc.a, off).sub(mk.pv.clone().applyQuaternion(R));
            const M = new THREE.Matrix4().compose(pos, R, new THREE.Vector3(1, 1, 1));
            const turn = quatAngle(R, m === mc && qPlug ? qPlug : q0);
            let score = sd + turn * 22 + (tc.onHit ? 0 : 6) + tc.d * 0.4 + pen + endPen;
            if (bore && tc.t === 'S') score += m === bore ? -SHAFT_PULL : OFF_BORE;
            if (socket) score += tdef.conn[tc.i] === socket ? -SHAFT_PULL : chosen && toMotor ? 0 : OFF_BORE;
            if (flats && m === bore) score -= LINED_UP * linedUp(def, M, flats.holes);
            if (flats && mode === 's' && shaftIn(tc, flats.shafts)) score += m === bore ? -SHAFT_PULL : OFF_BORE; // a shaft comes out there
            // lying face to face with a hole only lines the parts up; going onto the pin or shaft pointed at joins them
            if (mode === 's' && rows && betweenRows(tdef).has(tdef.conn[tc.i])) score += 25; // rows on rows: then the rest of the holes line up too
            if (mode === 's') score += plug ? 40 : 12; else if (tc.onHit && (tc.t === 'P' || tc.t === 'S' || tc.t === 'W')) score -= 20;
            if (into(M)) score += 45; // body pushed into the surface the user is pointing at
            cands.push({ M, score, tc, mc: mk, R, turn });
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
  cands.sort((a, b) => b.tc.driven - a.tc.driven || a.score - b.score);
  // where it would go onto one pin: does it reach a second one from there, some other way round or by another hole?
  const onPin = (tc) => tc.onHit && (tc.t === 'P' || tc.t === 'S');
  const first = cands[0].tc.driven ? cands[0].tc : (cands.find((c) => onPin(c.tc)) || cands[0]).tc, list = [...cands]; // pointing right at a pin: that pin
  if (!first.driven && first.t !== 'W' && first.t !== 'T' && others.length < 25) {
    const moving = movingConns(def, others, mc), pairs = pairsOf(moving), fits = [];
    if (pairs.size) for (const tc of new Map(cands.map((c) => [c.tc.i + '|' + c.tc.uid, c.tc])).values()) {
      if (tc.uid !== first.uid || tc.t !== first.t || tc.p.distanceTo(first.p) > SLOT * 2.2) continue;
      const near = far(tc) + (tc.onHit ? 0 : 6) + tc.d * 0.4 - (onPin(tc) ? 20 : 0), into = onPin(tc) ? () => false : intoOf(tc);
      for (const f of fitPoses(tc, pairs, exclude)) {
        const turn = quatAngle(f.R, q0); if ((keepTurn && turn > FIT_TURN) || (chosen && f.g.c !== mc)) continue;
        // the hole it is held by if that one can do it, else the nearest one that can
        fits.push({ M: f.M, R: f.R, tc, mc: f.g.c, turn, on: f.on, score: near + turn * 22 + f.g.pv.distanceTo(mc.pv) * 0.25 + (into(f.M) ? 45 : 0) - FIT_WIN - 20 * (f.on - 2) });
      }
    }
    if (fits.length) { list.push(...fits); list.sort((a, b) => a.score - b.score); }
  }
  // first collision-free candidate among the best few
  let best = null, tested = 0, tries = 0, both = 0; const full = new Set(), most = Math.max(30, 160 / (1 + others.length));
  const hitSet = noCollide && noCollide.size ? new Set([...exclude, ...noCollide]) : exclude;
  for (const c of list) {
    const space = c.on && !others.length ? filled(def, c.M) : null; if (space && full.has(space)) continue;
    if (c.on ? ++both > most : c.tc.driven && ++tries > 40) continue;   // no room there (on the motor's socket, on both pins): the rest get their turn too
    if (!c.on && !c.tc.driven && ++tested > (rows ? 160 : 65)) break;
    if (!collidesGroup(def, c.M, others, hitSet)) { best = c; break; }
    if (space) full.add(space);
  }
  if (!best) return { ...cands[0], valid: false };
  return { ...best, valid: true };
}

const cubes = CUBE_ROTS.map((M) => new THREE.Quaternion().setFromRotationMatrix(M));
const onGrid = (q) => cubes.some((c) => quatAngle(c, q) < 0.01);
/** Is there a part near a point that is square to this orientation? */
function parallelNear(q, near, exclude) {
  const r = new THREE.Quaternion(), s = new THREE.Vector3();
  for (const p of doc.parts.values()) {
    if (exclude.has(p.uid)) continue; const b = worldBoxOf(p); if (!b || b.distanceToPoint(near) > 160) continue;
    _m.fromArray(p.m).decompose(s, r, _w); if (onGrid(r.invert().multiply(q))) return true;
  }
  return false;
}

/** What the parts in hand would be joined to at pose M: the pins and shafts in their holes and the holes their own pins are in, [{ p, a, t, uid }], one for each line. */
export function joinsAt(items, M, exclude) {
  const mine = [], box = new THREE.Box3(), out = [], d = new THREE.Vector3(); if (items.length > 24) return out;
  for (const it of items) { const W = it.rel ? new THREE.Matrix4().multiplyMatrices(M, it.rel) : M; box.union(_ba.copy(it.def.box).applyMatrix4(W)); mine.push(...worldConn(it.def, W)); }
  box.expandByScalar(4);
  for (const p of doc.parts.values()) {
    if (exclude && exclude.has(p.uid)) continue; const b = worldBoxOf(p); if (!b || !b.intersectsBox(box)) continue;
    for (const c of partConn(p)) if (box.containsPoint(c.p)) for (const m of mine) {
      if (isMale(m.t) === isMale(c.t) || !FITS[m.t]?.[c.t] || Math.abs(m.a.dot(c.a)) < 0.995) continue;
      d.subVectors(c.p, m.p); const t = d.dot(m.a); if (Math.abs(t) > SLOT / 2 + 0.3 || d.lengthSq() - t * t > 0.36) continue;
      if (out.some((o) => { d.subVectors(o.p, m.p); const k = d.dot(m.a); return Math.abs(o.a.dot(m.a)) > 0.99 && d.lengthSq() - k * k < 0.36; })) continue;
      out.push({ p: m.p, a: m.a, t: isMale(m.t) ? 'H' : c.t, uid: c.uid, i: c.i });
    }
  }
  return out;
}
/** A part that is on one pin only: the one other free pin level with it, if there is just one, { uid, i, gap, reach, gaps } in mm. `used`: uid|index of the taken ones. */
export function otherPin(def, tc, exclude, used) {
  if (tc.t !== 'P' && tc.t !== 'S') return null;
  const free = besides(tc, 260, exclude).list.filter((o) => o.t === 'P' && !used.has(o.uid + '|' + o.i)); if (free.length !== 1) return null;
  const gaps = [...new Set([...pairsOf(movingConns(def, [], def.conn[0])).values()].flat().map((q) => +q.gap.toFixed(2)))]; return gaps.length ? { uid: free[0].uid, i: free[0].i, gap: free[0].gap, reach: Math.max(...gaps), gaps } : null;
}

/** The slots at the two ends of a shaft, [slot, how much worse], a motor shaft's own end first. Null if it isn't one. */
function shaftEnds(def) {
  if (def._ends !== undefined) return def._ends;
  const S = def.cat === 'Shafts' ? def.conn.filter((c) => c.t === 'S') : []; if (!S.length) return (def._ends = null);
  const at = (c) => c.pv.dot(S[0].av); S.sort((a, b) => at(b) - at(a)); const top = S[0], low = S[S.length - 1];
  return (def._ends = top === low ? [[top, 0]] : [[top, 0], [low, /motor/i.test(def.name) ? 25 : 0]]);
}
/** The round holes and the shafts near a point, for lining up a motor. */
function nearHoles(near, exclude) {
  const holes = [], shafts = [];
  for (const p of doc.parts.values()) {
    if (exclude.has(p.uid)) continue;
    const b = worldBoxOf(p); if (!b || b.distanceToPoint(near) > 45) continue;
    for (const c of partConn(p)) if (c.p.distanceTo(near) < 70) { if (c.t === 'H') holes.push(c); else if (c.t === 'S') shafts.push(c); }
  }
  return { holes, shafts };
}
/** Is there a shaft in this hole? */
function shaftIn(hole, shafts) {
  return shafts.some((s) => { if (Math.abs(s.a.dot(hole.a)) < 0.99) return false; _ld.subVectors(s.p, hole.p); const t = _ld.dot(hole.a); return Math.abs(t) < SLOT + 0.1 && _ld.lengthSq() - t * t < 0.36; });
}
const _lp = new THREE.Vector3(), _la = new THREE.Vector3(), _ld = new THREE.Vector3();
/** How many of a motor's holes would lie face to face with one of those (0 to 4). */
function linedUp(def, M, holes) {
  let n = 0;
  for (const c of def.conn) {
    if (c.t !== 'H') continue;
    _lp.copy(c.pv).applyMatrix4(M); _la.copy(c.av).transformDirection(M);
    for (const h of holes) {
      _ld.subVectors(h.p, _lp); const t = _ld.dot(_la);
      if (Math.abs(Math.abs(t) - SLOT) > 0.4 || _ld.lengthSq() - t * t > 0.16 || Math.abs(h.a.dot(_la)) < 0.99) continue;
      if (++n >= 4) return n; break;
    }
  }
  return n;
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

// Pins standing in a part where it has no hole for them: { male, female, p, a, through, round }.
//   through: the pin runs through solid plastic, which can't be built. The overlap test can't see it: it shaves 1 mm off
//            every surface, and the web of a gear is thinner than that.
//   round:   the part rides on a shaft (a gear, a wheel) and can't turn past the pin, so each pushes the other round.
// A pin drawn a little off its hole isn't `through`, but still counts as `round`.
export function stuckPins(edges = connectionGraph()) {
  const used = new Set(edges.map((e) => e.male + '|' + e.mi)), joined = new Set(edges.map((e) => e.male + '|' + e.female)); const free = [];
  for (const p of doc.parts.values()) for (const c of partConn(p)) if (c.t === 'P' && !used.has(p.uid + '|' + c.i)) free.push(c);
  if (!free.length) return [];
  const out = [], hosts = []; const q = new THREE.Vector3(), a = new THREE.Vector3(), u = new THREE.Vector3(), w = new THREE.Vector3(), o = new THREE.Vector3(), M = new THREE.Matrix4();
  for (const p of doc.parts.values()) { const def = getDefSync(p.type), b = def?.vox?.solidAt && worldBoxOf(p); if (b) hosts.push({ p, def, b }); }
  const off = (c) => { o.subVectors(c.pv, q); const t = o.dot(a); return Math.sqrt(Math.max(0, o.lengthSq() - t * t)); };
  for (const c of free) for (const h of hosts) {
    if (h.p.uid === c.uid || !h.b.containsPoint(c.p) || joined.has(c.uid + '|' + h.p.uid)) continue;
    M.fromArray(h.p.m).invert(); q.copy(c.p).applyMatrix4(M); a.copy(c.a).transformDirection(M); const solid = h.def.vox.solidAt;
    let core = 0; for (let t = -2; t <= 2; t++) { o.copy(q).addScaledVector(a, t); core += solid(o.x, o.y, o.z); }
    const through = core > 0 && !h.def.conn.some((f) => !isMale(f.t) && Math.abs(f.av.dot(a)) > 0.99 && off(f) < 3);
    let round = false; const bore = shaftBore(h.def);
    if (bore && Math.abs(a.dot(bore.av)) > 0.99) { // is there any plastic at the pin's distance from the shaft, all the way round?
      o.subVectors(q, bore.pv); const z = o.dot(bore.av); o.addScaledVector(bore.av, -z); const r = o.length();
      if (r > 4) { u.copy(o).divideScalar(r); w.crossVectors(bore.av, u); for (let k = 0; k < 72 && !round; k++) { const f = (k * Math.PI) / 36; o.copy(bore.pv).addScaledVector(bore.av, z).addScaledVector(u, r * Math.cos(f)).addScaledVector(w, r * Math.sin(f)); round = !!solid(o.x, o.y, o.z); } }
    }
    if (through || round) out.push({ male: c.uid, female: h.p.uid, p: c.p, a: c.a, through, round });
  }
  return out;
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
/** The pin a corner connector plugs in by (it also has holes, for the pins of other parts): the one nearest a point. */
export function plugPin(def, near = def.center) {
  if (!(def.cat === 'Connectors' || /corner connector/i.test(def.name || '')) || !def.conn.some((c) => c.t === 'H')) return null;
  const i = nearestConn(def, near, ['P']); return i < 0 ? null : def.conn[i];
}
const plugDir = (def, c) => c.av.clone().multiplyScalar(c.pv.clone().sub(def.center).dot(c.av) < 0 ? -1 : 1);
/** Which connector a part is held by, at a point on it. */
/** The centre holes of a beam or plate: half a hole off from its rows, so a part held by one lines up with nothing else. */
function betweenRows(def) {
  if (def._between) return def._between; const out = new Set(); def._between = out; if (def.cat !== 'Beams' && def.cat !== 'Plates') return out;
  const hs = def.conn.filter((c) => c.t === 'H'), whole = (x) => Math.abs(x / PITCH - Math.round(x / PITCH)) < 0.03, d = new THREE.Vector3();
  const mates = new Map(hs.map((c) => [c, hs.filter((o) => { if (o === c || Math.abs(o.av.dot(c.av)) < 0.999) return false; d.subVectors(o.pv, c.pv); return whole(d.x) && whole(d.y) && whole(d.z); }).length]));
  for (const c of hs) if (hs.some((o) => mates.get(o) > mates.get(c) && Math.abs(o.av.dot(c.av)) > 0.999 && o.pv.distanceTo(c.pv) < PITCH * 0.8)) out.add(c);
  return out;
}
/** The hole or pin a part is held by. A centre hole only when it is picked right there (`exact`: the point is where the pointer grabbed it). */
export function grabOf(def, near, exact = false) {
  const p = plugPin(def, near); if (p) return def.conn.indexOf(p); const i = nearestConn(def, near), c = def.conn[i], mid = betweenRows(def); if (!mid.has(c)) return i;
  if (exact) { const v = new THREE.Vector3().subVectors(near, c.pv); if (v.addScaledVector(c.av, -v.dot(c.av)).length() < 2.4) return i; }
  let best = i, bd = Infinity; def.conn.forEach((o, k) => { const d = o.pv.distanceTo(near); if (o.t === 'H' && !mid.has(o) && Math.abs(o.av.dot(c.av)) > 0.999 && d < bd) { bd = d; best = k; } }); return best;
}
/** The hole, hub or (hollow) pin the pointer goes through: a ray down its middle meets nothing, or whatever is behind it. */
export function holeUnder(ray, def, exclude, before = Infinity) {
  const want = new Set(); for (const c of def.conn) for (const t of fitTypes(c.t)) want.add(t);
  let best = null; const pl = new THREE.Plane(), q = new THREE.Vector3();
  for (const p of doc.parts.values()) {
    if (exclude && exclude.has(p.uid) || !isPartVisible(p)) continue; const b = worldBoxOf(p); if (!b || !ray.intersectsBox(b)) continue;
    for (const c of partConn(p)) {
      if (!want.has(c.t)) continue; const own = getDefSync(p.type).conn[c.i]; if (own.r && !def.conn.some((m) => FITS[m.t]?.[c.t] && radiusOk(m, own))) continue;
      pl.setFromNormalAndCoplanarPoint(c.a, c.p); if (Math.abs(ray.direction.dot(c.a)) < 0.3 || !ray.intersectPlane(pl, q)) continue;
      const d = q.distanceTo(ray.origin); if (d > before || q.distanceTo(c.p) > (own.r || 2.6) || (best && best.distance < d)) continue;
      best = { uid: p.uid, point: q.clone(), normal: c.a.clone().multiplyScalar(ray.direction.dot(c.a) > 0 ? -1 : 1), distance: d };
    }
  }
  return best;
}

export function nearestConn(def, localPoint, types) {
  let best = -1, bd = Infinity;
  def.conn.forEach((c, i) => { if (types && !types.includes(c.t)) return; const d = c.pv.distanceTo(localPoint); if (d < bd) { bd = d; best = i; } });
  return best;
}
