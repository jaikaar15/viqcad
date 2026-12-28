// Kinematics shared by the Run panel, Code mode and the checks: reads the robot into rigid groups, the axles and rails
// between them, meshing gears, chains and Smart Motors, and hands that to the motion solver (motion-solver.js).
// Nothing here edits the document: poses are computed for the meshes only.
import * as THREE from 'three';
import { doc } from './doc.js';
import { getDefSync, byId } from './library.js';
import { connectionGraph, partConn, stuckPins, worldBoxOf } from './snap.js';
import { massOf } from './ops.js';
import { findLoops, loopPath, LOOP_TYPES } from './chain-loops.js';
import { buildMechanism } from './motion-solver.js';

export const MOTOR_TYPE = '228-2560';
// VEX IQ gears: 12T and 36T mesh 2 pitches (25.4 mm) apart, so pitch radius = N * 25.4 / 48 (module 25.4/24 mm).
// The value is confirmed from the part geometry: outer radius = (N + 2) * module / 2 (36T: 20.11 mm, 60T: 32.78 mm).
export const IQ_MODULE = 25.4 / 24;
const GEAR_RE = /^(\d+) Tooth (?:High Strength )?(?:Hybrid |Idler |Dog )?Gear\b/;
const SPROCKET_RE = /^(\d+) Tooth Sprocket\b/;
const MESH_TOL = 0.8; // mm, centre distance vs sum of pitch radii

// Gears that aren't plain spur gears, measured from the parts (local mm). A bevel's axis points at its cone's tip, and
// two bevels mesh when their tips meet; the differential's pinions and side gears all point at one spot inside it.
const BEVEL = { '228-2500-244': 18, '228-2500-463': 12 };                                    // tip at the part's origin, axis +z
const DIFFERENTIAL = { '228-2500-245': 1, '228-2500-347': 1 };                               // 36T round the x axis, tip at x = 15.875
const CROWN = { '228-2500-218': { N: 36, z: 3.175 } };                                       // teeth on its +z face
const WORM = { '228-2500-219': { rp: 6.35, z0: 0, z1: 19.05 } };                             // one start, axis +z
const RING = { '228-2500-247': { N: 60, z: 0 }, '228-2500-229': { N: 48, z: 3.05 }, '228-2500-202': { N: 36, z: 0 } }; // teeth inside, axis +z
const RACK = { '228-2500-1472': 35.75, '228-2500-1473': 38.1, '228-2500-1454': 124.65 };      // rail along x (half length), teeth towards +y
const RACK_PITCH = 3.175;                                                                    // rail middle to the rack's pitch line
const RAIL_RE = /Linear Motion (?:Beam|Rack Gear)/, BRACKET_RE = /Linear Motion Bracket/;    // both slide along their own x axis
const BUSHING_RE = /Turntable .*Bushing/, HOUSING_RE = /Turntable .*(?:Housing|Plate)/;

export const partName = (p) => byId.get(p.type)?.name || p.type;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const arr = (v) => [v.x, v.y, v.z];
const _a = V();

function distToLine(x, l) { _a.subVectors(x, l.p); const t = _a.dot(l.d); return Math.sqrt(Math.max(0, _a.lengthSq() - t * t)); }
export function coaxial(l1, l2, tol = 0.8) { return Math.abs(l1.d.dot(l2.d)) > 0.999 && distToLine(l2.p, l1) < tol; }
// the same axle, for parts drawn slightly out of place: different holes are never closer than 6 mm
const sameLine = (l1, l2) => Math.abs(l1.d.dot(l2.d)) > 0.995 && distToLine(l2.p, l1) < 2;

// ---------- one animation at a time (run / drop test) ----------
let active = null; // {owner, stop}
export const motionOn = () => !!active; /** Something is playing the motors or a program. */
export function claimMotion(owner, stop) { if (active && active.owner !== owner) { const a = active; active = null; a.stop(); } active = { owner, stop }; }
export function releaseMotion(owner) { if (active && active.owner === owner) active = null; }

// ---------- gears ----------
const gearCache = new Map();
export function gearInfo(type) {
  if (gearCache.has(type)) return gearCache.get(type);
  const def = getDefSync(type); if (!def) return null; // not loaded yet: don't cache
  const name = byId.get(type)?.name || def.name || '';
  const m = GEAR_RE.exec(name) || SPROCKET_RE.exec(name);
  let g = null;
  if (m) {
    const N = +m[1];
    let c = def.conn.find((x) => x.t === 'A');
    if (!c) { let bd = Infinity; for (const x of def.conn) if (x.t === 'H') { const d = x.pv.distanceTo(def.center); if (d < bd) { bd = d; c = x; } } }
    if (c) {
      const av = c.av; const k = Math.abs(av.x) > 0.9 ? 0 : Math.abs(av.y) > 0.9 ? 1 : 2;
      let rOut = 0;
      for (const j of [0, 1, 2]) if (j !== k) rOut = Math.max(rOut, Math.abs(def.box.min.getComponent(j) - c.pv.getComponent(j)), Math.abs(def.box.max.getComponent(j) - c.pv.getComponent(j)));
      let mod = (2 * rOut) / (N + 2);
      if (Math.abs(mod / IQ_MODULE - 1) < 0.06) mod = IQ_MODULE;
      const s = Math.sign(av.getComponent(k)) || 1;
      let lo = (def.box.min.getComponent(k) - c.pv.getComponent(k)) * s, hi = (def.box.max.getComponent(k) - c.pv.getComponent(k)) * s;
      if (lo > hi) [lo, hi] = [hi, lo];
      g = { N, rp: (N * mod) / 2, module: mod, conn: c.i, lo, hi, free: c.t === 'H', sprocket: !!SPROCKET_RE.exec(name) };
    }
  }
  gearCache.set(type, g);
  return g;
}
function gearWorld(p) {
  const g = gearInfo(p.type);
  if (!g) {
    if (!DIFFERENTIAL[p.type]) return null; const M = new THREE.Matrix4().fromArray(p.m);
    return { uid: p.uid, N: 36, rp: 18 * IQ_MODULE, module: IQ_MODULE, lo: -3.17, hi: 4.4, c: V().applyMatrix4(M), d: V(1, 0, 0).transformDirection(M), sprocket: false };
  }
  const c = partConn(p)[g.conn]; if (!c) return null;
  return { uid: p.uid, N: g.N, rp: g.rp, module: g.module, lo: g.lo, hi: g.hi, c: c.p.clone(), d: c.a.clone().normalize(), sprocket: g.sprocket };
}
export const isGear = (p) => { const g = gearInfo(p.type); return !!g && !g.sprocket; };

/**
 * Every pair of gears in mesh: { a, b, kind, ka, kb, da, db } where a and b are {uid, c, d, N, rp} and, seen from
 * whatever carries them both, ka * (turn of a about da) + kb * (turn of b about db) = 0. For a rack, b slides along db.
 */
function findMeshes(parts, same) {
  const spur = [], bevel = [], other = [];
  for (const p of parts) {
    const g = gearWorld(p); if (g && !g.sprocket) spur.push(g);
    const sp = BEVEL[p.type] || CROWN[p.type] || WORM[p.type] || RING[p.type] || RACK[p.type]; if (!sp) continue;
    const M = new THREE.Matrix4().fromArray(p.m); const o = V().applyMatrix4(M), x = V(1, 0, 0).transformDirection(M), y = V(0, 1, 0).transformDirection(M), z = V(0, 0, 1).transformDirection(M);
    if (BEVEL[p.type]) bevel.push({ uid: p.uid, N: sp, rp: sp * IQ_MODULE / 2, c: o, d: z });
    else if (CROWN[p.type]) other.push({ uid: p.uid, kind: 'crown', N: sp.N, rp: sp.N * IQ_MODULE / 2, c: o.addScaledVector(z, sp.z), d: z });
    else if (WORM[p.type]) other.push({ uid: p.uid, kind: 'worm', N: 1, rp: sp.rp, c: o, d: z, z0: sp.z0, z1: sp.z1 });
    else if (RING[p.type]) other.push({ uid: p.uid, kind: 'ring', N: sp.N, rp: sp.N * IQ_MODULE / 2, c: o.addScaledVector(z, sp.z), d: z });
    else other.push({ uid: p.uid, kind: 'rack', N: 0, rp: 0, c: o, d: x, y, half: sp });
  }
  const out = []; const D = V();
  const add = (a, b, kind, ka, kb, da = a.d, db = b.d) => { if (!same(a.uid, b.uid)) out.push({ a, b, kind, ka, kb, da, db }); };
  for (let i = 0; i < spur.length; i++) for (let j = i + 1; j < spur.length; j++) {
    const A = spur[i], B = spur[j]; if (Math.abs(A.module / B.module - 1) > 0.03 || A.c.distanceToSquared(B.c) > 12000 || Math.abs(A.d.dot(B.d)) < 0.995) continue;
    D.subVectors(B.c, A.c); const ax = D.dot(A.d); const radial = Math.sqrt(Math.max(0, D.lengthSq() - ax * ax)); if (Math.abs(radial - (A.rp + B.rp)) > MESH_TOL) continue;
    const s = Math.sign(A.d.dot(B.d)); let bl = ax + s * B.lo, bh = ax + s * B.hi; if (bl > bh) [bl, bh] = [bh, bl];
    if (Math.min(A.hi, bh) - Math.max(A.lo, bl) < 1) continue;
    add(A, B, 'gear', A.N, B.N, A.d, A.d);
  }
  for (let i = 0; i < bevel.length; i++) for (let j = i + 1; j < bevel.length; j++) if (bevel[i].c.distanceTo(bevel[j].c) < 1 && Math.abs(bevel[i].d.dot(bevel[j].d)) < 0.05) add(bevel[i], bevel[j], 'bevel', bevel[i].N, bevel[j].N);
  for (const X of other) for (const G of spur) {
    if (X.uid === G.uid || Math.abs(G.module / IQ_MODULE - 1) > 0.03) continue; D.subVectors(G.c, X.c); const z = D.dot(X.d), par = Math.abs(X.d.dot(G.d)); const mid = z + (par > 0.5 ? Math.sign(X.d.dot(G.d)) * (G.lo + G.hi) / 2 : 0);
    if (X.kind === 'ring') { const r = Math.sqrt(Math.max(0, D.lengthSq() - z * z)); if (par > 0.995 && Math.abs(r - (X.rp - G.rp)) < MESH_TOL && Math.abs(mid) < 5) add(X, G, 'gear', X.N, -G.N, X.d, X.d); continue; }
    if (par > 0.05) continue; // the others all sit square to the gear they turn
    if (X.kind === 'crown') { // the pinion stands on the teeth, its axle pointing at the crown's middle
      if (Math.abs(z - G.rp) > MESH_TOL) continue; const r = D.clone().addScaledVector(X.d, -z); const off = r.clone().cross(G.d).length(); const reach = Math.abs(r.dot(G.d) + (G.lo + G.hi) / 2); if (off > 1 || reach < 12 || reach > 23) continue;
      const out1 = G.d.clone().multiplyScalar(Math.sign(r.dot(G.d) + (G.lo + G.hi) / 2)); add(X, G, 'gear', X.N, -G.N, X.d, out1);
    } else if (X.kind === 'worm') {
      const line = V().crossVectors(X.d, G.d); if (Math.abs(Math.abs(D.dot(line)) - (X.rp + G.rp)) > MESH_TOL || z < X.z0 - 3 || z > X.z1 + 3) continue;
      const at = D.dot(line) * -1; const s = Math.sign(V().crossVectors(G.d, line.multiplyScalar(Math.sign(at))).dot(X.d)) || 1; add(X, G, 'worm', 1, -G.N * s);
    } else if (X.kind === 'rack') {
      if (Math.abs(D.dot(X.y) - (RACK_PITCH + G.rp)) > MESH_TOL || Math.abs(G.d.dot(X.y)) > 0.05 || Math.abs(z) > X.half + 3) continue; const side = V().crossVectors(X.d, X.y); if (Math.abs(D.dot(side) + G.d.dot(side) * (G.lo + G.hi) / 2) > 6) continue;
      const s = Math.sign(V().crossVectors(G.d, X.y.clone().negate()).dot(X.d)); add(G, X, 'rack', -G.rp * s, 1);
    }
  }
  return out;
}

// ---------- analysis ----------
/**
 * Build the motion model of the current document.
 *   parts, edges, clusters: Map(cid -> {id, parts:[uid]}), clusterOf(uid)
 *   meshes     gears in mesh (see findMeshes); chains: [{uids, axis, wraps}]
 *   motors     [{i, uid, out: the shaft's uid, line, body: cid, problem: null | 'locked'}]; nm: how many
 *   moving     Set(cid) any motor moves; linked: Set(cid) those that swing as part of a linkage
 *   omegaOf    Map(cid -> [Vector3 per motor]) turning speed where the robot stands, per unit of motor speed
 *   groups     [[{m, k}]] motors that turn each other: speed(m) = k * speed; mixed: rules between three or more
 *   locked     Map(motor -> what stops it), constraints: [{kind, parts, rows, tol}] where rules between motors come from
 *   stuckDiffs [{uid, inner}] differentials that can't do their job: their two inner bevel gears share a shaft
 *   settle(speeds)     the speeds the gearing really allows; teams: [[motor]] motors with any rule between them
 *   flow(m)    what motor m moves, nearest first; speedOf(cid, m), belts and beltSpeed(belt, m): how fast
 *   pose(angles)       {mats: Map(cid -> Matrix4), ok, gap}; ok = false when a linkage can't get there (it then stays put)
 *   advance(from, to)  like pose, but motors that can't go on stay behind: {angles, mats, blocked: Set(motor)}
 */
export function analyze() {
  const parts = [...doc.parts.values()].filter((p) => getDefSync(p.type));
  const edges = connectionGraph(); const byUid = new Map(parts.map((p) => [p.uid, p]));
  const isMotor = (u) => byUid.get(u)?.type === MOTOR_TYPE;

  // union-find over parts
  const upTo = new Map(parts.map((p) => [p.uid, p.uid]));
  const find = (u) => { let r = u; while (upTo.get(r) !== r) r = upTo.get(r); while (upTo.get(u) !== r) { const n = upTo.get(u); upTo.set(u, r); u = n; } return r; };
  const union = (a, b) => { a = find(a); b = find(b); if (a === b) return false; upTo.set(a, b); return true; };

  // chains and treads travel as a loop of their own: the links aren't part of the frame
  const loops = findLoops(parts).map((L) => ({ ...L, path: loopPath(L) })); const inLoop = new Map(); for (const L of loops) for (const u of L.uids) inLoop.set(u, L);
  const { joins, drives } = readJoins(parts, edges, isMotor);
  const onLink = new Map(); // part fixed to a link -> that link
  const hinges = [], slides = readSlides(parts);
  for (const j of joins) {
    const la = inLoop.has(j.male), lb = inLoop.has(j.female);
    if (la || lb) { if (!(la && lb)) onLink.set(la ? j.female : j.male, la ? j.male : j.female); continue; }
    if (j.fixed) union(j.male, j.female); else hinges.push({ a: j.male, b: j.female, line: j.line });
  }
  for (const h of readBearings(parts)) hinges.push(h);
  // a pin that stands in a gear without a hole for it still pushes it round, and the gear pushes the pin
  for (const k of stuckPins(edges)) if (k.round && !inLoop.has(k.male) && !inLoop.has(k.female)) hinges.push({ a: k.male, b: k.female, line: { p: k.p.clone(), d: k.a.clone().normalize() } });
  const loopParts = parts.filter((p) => !inLoop.has(p.uid));

  // pins and standoffs whose parts all belong together just go along with them, but a motor turns its shaft even when nothing is on it
  const turned = new Set(drives.map((d) => d.shaft)), mates = new Map(); for (const h of hinges) if (!turned.has(h.a)) { (mates.get(h.a) || mates.set(h.a, []).get(h.a)).push(h); }
  let axles = [];
  const settleGroups = () => {
    for (let guard = 0; guard < 500; guard++) {
      axles = makeAxles(hinges, slides, find); let changed = false; const pair = new Map();
      // two groups that share two different axles can't move against each other
      axles.forEach((A, ai) => {
        const m = [...A.m]; for (let i = 0; i < m.length; i++) for (let j = i + 1; j < m.length; j++) { const k = m[i] < m[j] ? m[i] + '|' + m[j] : m[j] + '|' + m[i]; const q = pair.get(k); if (q == null) pair.set(k, { a: m[i], b: m[j], ai }); else changed = union(m[i], m[j]) || changed; }
      });
      if (changed) continue;
      // three groups, each on a different axle with the next: a triangle, which is rigid too
      const nb = new Map(); for (const q of pair.values()) if (!axles[q.ai].slide) { (nb.get(q.a) || nb.set(q.a, new Map()).get(q.a)).set(q.b, q.ai); (nb.get(q.b) || nb.set(q.b, new Map()).get(q.b)).set(q.a, q.ai); }
      for (const q of pair.values()) { if (axles[q.ai].slide) continue; const na = nb.get(q.a), nc = nb.get(q.b); const [s, l] = na.size < nc.size ? [na, nc] : [nc, na]; for (const [z, a1] of s) { const a2 = l.get(z); if (a2 == null || a1 === q.ai || a2 === q.ai || a1 === a2) continue; changed = union(q.a, q.b) || changed; changed = union(q.a, z) || changed; } }
      if (changed) continue;
      for (const [u, hs] of mates) { const o = find(hs[0].b); if (find(u) !== o && hs.every((h) => find(h.b) === o) && !axles.some((A) => A.slide && A.m.has(find(u)))) { const more = axles.filter((A) => A.m.has(find(u))); if (more.length === 1 && more[0].m.size === 2 && groupSize(find(u)) === 1) changed = union(u, o) || changed; } }
      if (!changed) return;
    }
  };
  const groupSize = (c) => { let n = 0; for (const p of loopParts) if (find(p.uid) === c && ++n > 1) break; return n; };
  settleGroups();
  attachLoose({ parts: loopParts, find, union, axles: () => axles, inLoop, onLink });
  settleGroups();

  // ---- bodies for the solver ----
  const same = (a, b) => (inLoop.has(a) || inLoop.has(b) ? false : find(a) === find(b));
  const riding = (u) => { const L = onLink.get(u); return L ? L : null; };
  const meshes = findMeshes(loopParts, same); if (wedge(meshes, () => axles, find, union)) settleGroups(); const chains = loops.filter((L) => L.path && L.path.wraps.length);
  const motorParts = parts.filter((p) => p.type === MOTOR_TYPE); const nm = motorParts.length;
  const motors = motorParts.map((p, i) => {
    const d = drives.find((x) => x.motor === p.uid); let line = d?.line;
    if (!line) { const def = getDefSync(p.type); const ci = def.conn.findIndex((c) => c.t === 'A'); const c = ci >= 0 ? partConn(p)[ci] : null; line = c ? { p: c.p.clone(), d: c.a.clone().normalize() } : null; }
    return { i, uid: p.uid, out: d ? d.shaft : null, line, body: null, problem: null };
  });
  const world = { parts: loopParts, find, upTo, riding, meshes, chains, motors, hinges, slides, settleGroups, axles: () => axles };
  // Gears that nothing keeps at the right distance only count when that doesn't lock a motor: a gear on a swinging
  // plate does mesh, a gear on an arm that just happens to be next to another one doesn't.
  const loners = []; let snap = new Map(upTo); let best = solve(world, () => true, loners);
  if (loners.length && best.mech.simple.length) {
    const start = snap; const base = attempt(start, () => false); let ok = new Set(); let cur = base;
    for (const k of loners) { const r = attempt(start, (x) => ok.has(x) || x === k); if (r.mech.simple.length <= cur.mech.simple.length) { ok.add(k); cur = r; } }
    best = attempt(start, (x) => ok.has(x));
  }
  function attempt(from, use) { upTo.clear(); for (const [k, v] of from) upTo.set(k, v); return solve(world, use, []); }
  return finish(best, { parts, edges, byUid, loops, chains, inLoop, onLink, meshes, motors, nm });
}

const _jm = new THREE.Matrix4(), _jc = new THREE.Vector3(), HALF_SLOT = 3.175;
/** From where to where a box (of a part placed at M) reaches along a line. */
function alongLine(box, M, l) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 8; i++) { const t = _jc.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(M).sub(l.p).dot(l.d); lo = Math.min(lo, t); hi = Math.max(hi, t); }
  return [lo, hi];
}
/** Which parts are joined, and how: a shaft in a square hole is fixed to it, a pin or shaft in a round one turns. */
function readJoins(parts, edges, isMotor) {
  const joins = [], drives = [], seen = new Set(), driven = new Set();
  const add = (male, female, square, line) => {
    if (square && isMotor(female)) { const k = female + '|' + male; if (!driven.has(k)) { driven.add(k); const c = partConn(doc.parts.get(female)).find((x) => x.t === 'A'); drives.push({ motor: female, shaft: male, line: { p: c.p.clone(), d: c.a.clone().normalize() } }); joins.push({ male, female, fixed: false, line: { p: c.p.clone(), d: c.a.clone().normalize() } }); } return; }
    joins.push({ male, female, fixed: square, line });
  };
  for (const e of edges) { seen.add(e.male + '|' + e.female); const fixed = (e.mt === 'S' && e.ft === 'A') || (e.mt === 'W' && e.ft === 'T'); add(e.male, e.female, fixed, { p: e.p.clone(), d: e.a.clone().normalize() }); }
  // gears, collars and beams anywhere along a shaft: the connections above only see them at the shaft's slots
  const lines = [];
  for (const p of parts) {
    let own = null; for (const c of partConn(p)) { if (c.t !== 'S') continue; own ||= []; let l = own.find((x) => Math.abs(x.d.dot(c.a)) > 0.995 && distToLine(c.p, x) < 0.6); if (!l) own.push((l = { uid: p.uid, p: c.p.clone(), d: c.a.clone().normalize(), lo: 0, hi: 0 })); const t = c.p.clone().sub(l.p).dot(l.d); l.lo = Math.min(l.lo, t); l.hi = Math.max(l.hi, t); }
    if (own) for (const l of own) {
      // where the shaft really ends: some stop right after their last slot, others go on for almost another one
      const [b0, b1] = alongLine(getDefSync(p.type).box, _jm.fromArray(p.m), l); l.lo = Math.max(b0, l.lo - 5.5); l.hi = Math.min(b1, l.hi + 5.5);
      const a = l.p.clone().addScaledVector(l.d, l.lo), b = l.p.clone().addScaledVector(l.d, l.hi); l.box = new THREE.Box3().setFromPoints([a, b]).expandByScalar(1); lines.push(l); }
  }
  if (lines.length) for (const p of parts) {
    const b = worldBoxOf(p); if (!b) continue; const near = lines.filter((l) => l.uid !== p.uid && !seen.has(l.uid + '|' + p.uid) && l.box.intersectsBox(b)); if (!near.length) continue;
    for (const c of partConn(p)) { if (c.t !== 'A' && c.t !== 'H') continue; for (const l of near) { if (Math.abs(l.d.dot(c.a)) < 0.995 || distToLine(c.p, l) > 0.8) continue; const t = V().subVectors(c.p, l.p).dot(l.d); const th = c.th || 2 * HALF_SLOT, reach = th / 2 - Math.min(2.2, th * 0.35); if (t < l.lo - reach || t > l.hi + reach) continue; const k = l.uid + '|' + p.uid; if (seen.has(k)) continue; seen.add(k); add(l.uid, p.uid, c.t === 'A', { p: c.p.clone(), d: l.d.clone() }); } }
  }
  return { joins, drives };
}

/** Bearings the connectors don't show: a differential's bevel gears in their housing, and turntables. */
function readBearings(parts) {
  const out = []; const M = new THREE.Matrix4(); const pick = (f) => parts.filter(f).map((p) => { M.fromArray(p.m); return { uid: p.uid, o: V().applyMatrix4(M), x: V(1, 0, 0).transformDirection(M), y: V(0, 1, 0).transformDirection(M), z: V(0, 0, 1).transformDirection(M), p }; });
  const diff = pick((p) => DIFFERENTIAL[p.type]); if (diff.length) for (const b of pick((p) => BEVEL[p.type])) for (const d of diff) { const tip = d.o.clone().addScaledVector(d.x, 15.875); if (tip.distanceTo(b.o) < 1.5 && (Math.abs(b.z.dot(d.x)) > 0.995 || Math.abs(b.z.dot(d.z)) > 0.995)) out.push({ a: b.uid, b: d.uid, line: { p: tip, d: b.z.clone() } }); }
  const housings = pick((p) => HOUSING_RE.test(partName(p))); if (housings.length) for (const b of pick((p) => BUSHING_RE.test(partName(p)))) for (const h of housings) {
    // both are flat rings round the axis their holes run along
    const axisOf = (q) => { const c = getDefSync(q.p.type).conn.find((k) => k.t === 'H'); return c ? c.av.clone().transformDirection(new THREE.Matrix4().fromArray(q.p.m)) : q.z; }; const a = axisOf(b), g = axisOf(h); const d = V().subVectors(h.o, b.o); const t = d.dot(a);
    if (Math.abs(a.dot(g)) > 0.995 && Math.abs(t) < 8 && Math.sqrt(Math.max(0, d.lengthSq() - t * t)) < 1.5) out.push({ a: b.uid, b: h.uid, line: { p: b.o.clone(), d: a } });
  }
  return out;
}
/** Linear motion: brackets that ride on a rail. */
function readSlides(parts) {
  const M = new THREE.Matrix4(); const pick = (re) => parts.filter((p) => re.test(partName(p))).map((p) => { M.fromArray(p.m); const b = getDefSync(p.type).box; return { uid: p.uid, o: V().applyMatrix4(M), x: V(1, 0, 0).transformDirection(M), half: (b.max.x - b.min.x) / 2 }; });
  const rails = pick(RAIL_RE); if (!rails.length) return []; const out = [];
  for (const b of pick(BRACKET_RE)) for (const r of rails) { const d = V().subVectors(b.o, r.o); const t = d.dot(r.x); if (Math.abs(b.x.dot(r.x)) > 0.995 && Math.abs(t) < r.half + b.half && Math.sqrt(Math.max(0, d.lengthSq() - t * t)) < 1.2) out.push({ a: b.uid, b: r.uid, line: { p: b.o.clone(), d: r.x.clone() } }); }
  return out;
}

/** Joins between groups, gathered into axles: every group on one line (or sliding one way) turns about the same axle. */
function makeAxles(hinges, slides, find) {
  const out = [];
  for (const [list, slide] of [[hinges, false], [slides, true]]) {
    const items = []; const g = []; const root = (i) => { while (g[i] !== i) { g[i] = g[g[i]]; i = g[i]; } return i; }; const at = new Map();
    const same = slide ? (a, b) => Math.abs(a.d.dot(b.d)) > 0.995 : sameLine;
    for (const h of list) {
      const a = find(h.a), b = find(h.b); if (a === b) continue; const i = items.length; items.push({ h, a, b }); g.push(i);
      for (const c of [a, b]) { const l = at.get(c) || at.set(c, []).get(c); let hit = false; for (const k of l) if (same(items[k].h.line, h.line)) { const x = root(k), y = root(i); if (x !== y) g[y] = x; hit = true; } if (!hit) l.push(i); }
    }
    const by = new Map(); items.forEach((it, i) => { const r = root(i); let A = by.get(r); if (!A) by.set(r, (A = { slide, line: it.h.line, m: new Set(), hs: [] })); A.m.add(it.a); A.m.add(it.b); A.hs.push(it.h); });
    for (const A of by.values()) { // the middle of the pins on it, so gaps are measured where the pins are
      const p = V(); for (const h of A.hs) p.add(h.line.p); p.divideScalar(A.hs.length); const t = p.sub(A.line.p).dot(A.line.d); A.p = A.line.p.clone().addScaledVector(A.line.d, t); A.d = A.line.d; out.push(A);
    }
  }
  return out;
}

/** Pieces nothing joins to the robot (a flap on a tread, a part whose pins aren't in the model) go with what they touch. */
function attachLoose({ parts, find, union, axles, inLoop, onLink }) {
  const comp = new Map(); const root = (c) => { while (comp.get(c) !== c) c = comp.get(c); return c; }; for (const p of parts) comp.set(find(p.uid), find(p.uid));
  for (const A of axles()) { const m = [...A.m]; for (let i = 1; i < m.length; i++) { const a = root(m[0]), b = root(m[i]); if (a !== b) comp.set(b, a); } }
  const pieces = new Map(); for (const p of parts) { const r = root(find(p.uid)); (pieces.get(r) || pieces.set(r, []).get(r)).push(p); } if (pieces.size < 2 && !inLoop.size) return;
  const all = [...pieces.values()].sort((a, b) => b.length - a.length); const main = all[0] || []; const boxes = new Map(); const box = (p) => { let b = boxes.get(p.uid); if (b === undefined) { b = worldBoxOf(p); b = b ? b.clone().expandByScalar(0.6) : null; boxes.set(p.uid, b); } return b; };
  const size = new Map(); for (const p of parts) size.set(find(p.uid), (size.get(find(p.uid)) || 0) + 1);
  const linkParts = [...inLoop.keys()].map((u) => doc.parts.get(u)); const mid = (p) => getDefSync(p.type).center.clone().applyMatrix4(new THREE.Matrix4().fromArray(p.m));
  for (let i = all.length - 1; i > 0; i--) {
    const mine = all[i]; if (mine.some((p) => p.type === MOTOR_TYPE)) continue;
    // on a chain link: pinned to it, or a small piece lying on one
    const pinned = mine.find((p) => onLink.has(p.uid)); let link = pinned ? onLink.get(pinned.uid) : null;
    if (!link && mine.length <= 4 && linkParts.length) { let bd = Infinity; for (const p of mine) { const b = box(p); if (!b) continue; const c = mid(p); for (const l of linkParts) { const lb = box(l); if (lb && lb.intersectsBox(b)) { const d = mid(l).distanceTo(c); if (d < bd) { bd = d; link = l.uid; } } } } }
    if (link) { for (const p of mine) onLink.set(p.uid, link); continue; }
    const touch = new Map(); for (const p of mine) { const b = box(p); if (!b) continue; for (const o of parts) { if (root(find(o.uid)) === root(find(p.uid))) continue; const ob = box(o); if (ob && ob.intersectsBox(b)) { const c = find(o.uid); touch.set(c, (touch.get(c) || 0) + 1); } } }
    if (!touch.size) continue; const to = [...touch].sort((a, b) => b[1] - a[1] || size.get(b[0]) - size.get(a[0]))[0][0];
    let big = null; for (const p of mine) if (!big || size.get(find(p.uid)) > size.get(big)) big = find(p.uid); const a = root(big), b = root(to); if (a !== b) comp.set(a, b); const n = size.get(big) + size.get(to); union(big, to); size.set(find(to), n); comp.set(find(to), root(b));
  }
  // parts pinned to a link that also belong to the robot stay with the robot
  const inMain = new Set(main.map((p) => p.uid)); for (const u of [...onLink.keys()]) if (inMain.has(u)) onLink.delete(u);
}

/** A piece on one pin with gears pressing on it from both sides can't swing either way: it stands still. */
function wedge(meshes, axles, find, union) {
  const push = new Map(); const on = (g) => axles().filter((A) => !A.slide && A.m.has(find(g.uid)) && sameLine(A, { p: g.c, d: g.d })).flatMap((A) => [...A.m]).filter((c) => c !== find(g.uid));
  for (const g of meshes) {
    if (g.kind !== 'gear' || Math.abs(g.a.d.dot(g.b.d)) < 0.99 || g.kb < 0) continue; const ca = on(g.a), cb = on(g.b); if (ca.some((c) => cb.includes(c) || c === find(g.b.uid)) || cb.includes(find(g.a.uid))) continue;
    for (const u of ca) for (const w of cb) for (const H of axles()) {
      if (H.slide || !H.m.has(u) || !H.m.has(w) || Math.abs(H.d.dot(g.a.d)) < 0.99) continue; const D = V().subVectors(g.b.c, g.a.c); D.addScaledVector(g.a.d, -D.dot(g.a.d)).normalize();
      const way = V().crossVectors(H.d, V().subVectors(g.b.c, H.p)).dot(D) * (u < w ? 1 : -1); if (Math.abs(way) < 3) continue; const k = u < w ? u + '|' + w : w + '|' + u; const q = push.get(k) || push.set(k, { u, w, more: false, less: false }).get(k); if (way > 0) q.more = true; else q.less = true;
    }
  }
  let any = false; for (const q of push.values()) if (q.more && q.less) any = union(q.u, q.w) || any; return any;
}

/** Hand everything to the solver. use(k) says whether to keep gears together that nothing holds at the right distance. */
function solve(W, use, loners) {
  const { parts, find, upTo, riding, meshes, chains, motors, hinges, slides, settleGroups } = W; const nH = hinges.length;
  settleGroups(); const want = [];
  const lineOf = (g) => ({ p: g.c, d: g.d });
  const axleAt = (u, line, slide) => W.axles().find((A) => !!A.slide === !!slide && A.m.has(find(u)) && (slide ? Math.abs(A.d.dot(line.d)) > 0.995 : sameLine(A, line)));
  const pairs = []; meshes.forEach((g, i) => { if (!riding(g.a.uid) && !riding(g.b.uid) && find(g.a.uid) !== find(g.b.uid)) pairs.push({ key: 'm' + i, g, x: { u: g.a.uid, l: lineOf(g.a) }, y: { u: g.b.uid, l: lineOf(g.b), slide: g.kind === 'rack' } }); });
  chains.forEach((L, i) => { const w = L.path.wraps; if (w.length === 1) pairs.push({ key: 'c' + i + '.0', L, x: { u: w[0].uid, l: { p: w[0].center, d: w[0].axis } }, wx: w[0], wy: null }); for (let k = 1; k < w.length; k++) pairs.push({ key: 'c' + i + '.' + k, L, x: { u: w[0].uid, l: { p: w[0].center, d: w[0].axis } }, y: { u: w[k].uid, l: { p: w[k].center, d: w[k].axis } }, wx: w[0], wy: w[k] }); });
  const carrier = (q) => { // the group that keeps the two at the same distance
    const A = axleAt(q.x.u, q.x.l, false), B = q.y ? axleAt(q.y.u, q.y.l, q.y.slide) : null; const x = find(q.x.u), y = q.y ? find(q.y.u) : null;
    if (!q.y) { if (!A) return x; let b = null; for (const c of A.m) if (c !== x && (b == null || W.weight(c) > W.weight(b))) b = c; return b ?? x; }
    if (B && B.m.has(x)) return x; if (A && A.m.has(y)) return y; if (A && B) for (const c of A.m) if (B.m.has(c)) return c; return null;
  };
  const mass = new Map(); W.weight = (c) => { if (!mass.size) for (const p of parts) mass.set(find(p.uid), (mass.get(find(p.uid)) || 0) + massOf(p.type)); return mass.get(c) || 0; };
  for (const q of pairs) if (q.y && carrier(q) == null && !q.y.slide) want.push(q);
  loners.push(...want.map((q) => q.key)); let added = false;
  for (const q of want) if (use(q.key)) { const k = 'carrier:' + q.key; if (!upTo.has(k)) upTo.set(k, k); hinges.push({ a: k, b: q.x.u, line: q.x.l }, { a: k, b: q.y.u, line: q.y.l }); added = true; }
  if (added) { settleGroups(); mass.clear(); } // a gear pair held at its distance can make a swinging plate rigid

  const ids = new Map(); const cids = []; const id = (c) => { let i = ids.get(c); if (i == null) { ids.set(c, (i = cids.length)); cids.push(c); } return i; };
  const members = new Map(); for (const p of parts) { if (riding(p.uid)) continue; const c = find(p.uid); (members.get(c) || members.set(c, []).get(c)).push(p); id(c); }
  for (const u of upTo.keys()) if (u.startsWith('carrier:')) id(find(u));
  const axles = W.axles().map((A) => ({ p: arr(A.p), d: arr(A.d), m: [...A.m].filter((c) => ids.has(c)).map(id), slide: A.slide, src: A })).filter((A) => A.m.length > 1);
  const nb = cids.length; const m = new Array(nb).fill(0), com = Array.from({ length: nb }, () => [0, 0, 0]); let total = 0; let floor = Infinity;
  for (const [c, ps] of members) { const i = id(c); const s = V(); for (const p of ps) { const w = massOf(p.type) || 1; m[i] += w; s.addScaledVector(getDefSync(p.type).center.clone().applyMatrix4(new THREE.Matrix4().fromArray(p.m)), w); floor = Math.min(floor, worldBoxOf(p)?.min.z ?? Infinity); } s.divideScalar(m[i] || 1); com[i] = arr(s); total += m[i]; }
  // the frame is what stands still: heavy, and it carries the wheels on the floor
  const score = m.slice(); const wheels = new Set(); for (const [c, ps] of members) if (ps.some((p) => byId.get(p.type)?.cat === 'Wheels' && (worldBoxOf(p)?.min.z ?? Infinity) < floor + 6)) wheels.add(id(c));
  for (const A of axles) if (!A.slide && Math.abs(A.d[2]) < 0.2 && A.m.some((b) => wheels.has(b))) for (const b of A.m) if (!wheels.has(b)) score[b] += m[b] > 0.1 * total ? total / 2 : 0;

  for (const mo of motors) { mo.body = find(mo.uid); mo.problem = mo.out && find(mo.out) === mo.body ? 'locked' : null; }
  const rels = [], used = [];
  for (const q of pairs) {
    const c = carrier(q); if (c == null || !ids.has(c)) continue; const C = id(c), x = id(find(q.x.u));
    if (q.L) { if (!q.y) continue; const d = arr(q.L.path.axis); rels.push({ x, cx: C, dx: d, kx: q.wx.teeth * q.wx.side, y: id(find(q.y.u)), cy: C, dy: d, ky: -q.wy.teeth * q.wy.side, tag: { kind: 'chain', parts: [q.x.u, q.y.u] } }); used.push({ kind: 'chain', a: q.x.u, b: q.y.u }); continue; }
    const g = q.g; rels.push({ x, cx: C, dx: arr(g.da), kx: g.ka, y: id(find(g.b.uid)), cy: C, dy: arr(g.db), ky: g.kb, slideY: g.kind === 'rack', tag: { kind: 'gear', parts: [g.a.uid, g.b.uid] } }); used.push({ kind: g.kind, a: g.a.uid, b: g.b.uid });
  }
  const mech = buildMechanism({ nb, axles, score, mass: m, com, rels, motors: motors.map((mo) => ({ out: mo.out ? id(find(mo.out)) : null, base: id(mo.body), d: mo.line ? arr(mo.line.d) : [0, 0, 1] })) });
  const carry = new Map(chains.map((L) => { const q = pairs.find((k) => k.L === L); const c = q ? carrier(q) : null; return [L, c == null || !ids.has(c) ? null : { c: id(c), x: id(find(q.x.u)), w: q.wx }]; }));
  const groupOf = new Map(); for (const p of parts) groupOf.set(p.uid, find(p.uid)); const bodies = motors.map((mo) => mo.body), problems = motors.map((mo) => mo.problem);
  hinges.length = nH; return { mech, ids, cids, members, axles, used, carry, groupOf, bodies, problems };
}

/** The solver's answer in terms of the robot's parts. */
function finish(R, { parts, edges, byUid, loops, chains, inLoop, onLink, meshes, motors, nm }) {
  const { mech, ids, cids, members, used, carry, groupOf } = R; motors.forEach((mo, i) => { mo.body = R.bodies[i]; mo.problem = R.problems[i]; });
  const clusters = new Map(); for (const [c, ps] of members) clusters.set(c, { id: c, parts: ps.map((p) => p.uid) });
  // every link is a group of its own, with whatever is fixed to it
  const groupAt = new Map(); for (const u of groupOf.keys()) if (!onLink.has(u)) groupAt.set(u, groupOf.get(u));
  for (const u of inLoop.keys()) { clusters.set(u, { id: u, parts: [u] }); groupAt.set(u, u); }
  for (const [u, l] of onLink) { clusters.get(l).parts.push(u); groupAt.set(u, l); }
  const clusterOf = (u) => groupAt.get(u) ?? null;

  const moving = new Set(), linked = new Set(), omegaOf = new Map();
  cids.forEach((c, i) => { if (!clusters.has(c)) return; if (mech.bodyMoves[i]) { moving.add(c); omegaOf.set(c, mech.omega(i).map((w) => V(...w))); } if (mech.bodyLoops[i]) linked.add(c); });
  // chains: how far the links go round, in links per motor turn (rad)
  const belts = [];
  for (const L of chains) {
    const k = carry.get(L); if (!k) continue; const turnOf = mech.relTurn(k.x, k.c, arr(L.path.axis)); if (!turnOf) continue; const per = (k.w.teeth * k.w.side) / (2 * Math.PI);
    const spins = turnOf.some(([j]) => mech.rate[j].some((x) => Math.abs(x) > 1e-9)); const rides = mech.bodyMoves[k.c]; if (!spins && !rides) continue; for (const u of L.uids) moving.add(u);
    belts.push({ L, uids: L.uids, kind: L.kind, count: L.path.count, wraps: L.path.wraps.length, body: k.c, by: (q) => turnOf.reduce((s, [j, f]) => s + f * q[j], 0) * per });
  }

  // ---- motors that go together ----
  const locked = new Map(); const constraints = mech.rules.map((r) => { const at = r.loop ? { kind: 'hinge', parts: pinAt(r.loop) } : r.motor >= 0 ? { kind: 'drive', parts: [motors[r.motor].uid, motors[r.motor].out] } : r.tag; const top = Math.max(...r.t.map(Math.abs)); return { ...at, rows: [r.t.map((x) => x / top)], tol: r.t.map((x) => (x ? (0.02 * Math.abs(x)) / top : 1e-9)) }; });
  function pinAt(c) { const A = R.axles[c.ax].src; const [x, y] = [cids[c.a], cids[c.b]]; const find = (u) => groupOf.get(u); const h = A.hs.find((k) => find(k.a) === y || find(k.b) === y) || A.hs[0]; const o = A.hs.find((k) => k !== h && (find(k.a) === x || find(k.b) === x)); const real = (l) => l.filter((u) => u && byUid.has(u)); return real([find(h.a) === y ? h.a : h.b, find(h.a) === y ? h.b : h.a, o && o.a]).slice(0, 2); }
  for (const mo of motors) if (mo.problem) locked.set(mo.i, { kind: 'socket', parts: [mo.uid, mo.out] });
  const link = Array.from({ length: nm }, () => []); const mixed = [];
  for (const r of mech.simple) {
    const nz = []; r.forEach((x, m) => { if (Math.abs(x) > 1e-6) nz.push(m); });
    if (nz.length === 1) { if (!locked.has(nz[0])) locked.set(nz[0], constraints.find((c) => c.rows[0][nz[0]] && c.rows[0].filter((x) => x).length === 1) || constraints.find((c) => c.rows[0][nz[0]])); } else if (nz.length === 2) { const [a, b] = nz, k = -r[a] / r[b]; link[a].push({ to: b, k }); link[b].push({ to: a, k: 1 / k }); } else mixed.push({ row: r, motors: nz });
  }
  const groups = [], seen = new Set();
  for (let m = 0; m < nm; m++) { if (seen.has(m)) continue; const g = [{ m, k: 1 }]; seen.add(m); for (let i = 0; i < g.length; i++) for (const l of link[g[i].m]) if (!seen.has(l.to)) { seen.add(l.to); g.push({ m: l.to, k: g[i].k * l.k }); } groups.push(g); }
  // motors with any rule between them have to be moved together
  const team = Array.from({ length: nm }, (_, m) => m); const lead = (m) => { while (team[m] !== m) m = team[m]; return m; }; for (const g of groups) for (const q of g) team[lead(q.m)] = lead(g[0].m); for (const x of mixed) for (const m of x.motors) team[lead(m)] = lead(x.motors[0]);
  const teams = [...new Set(team.map((_, m) => lead(m)))].map((l) => team.map((_, m) => m).filter((m) => lead(m) === l));

  // a differential needs its small inner bevel gears to turn opposite ways: two on one shaft lock it solid
  const stuckDiffs = []; { const M = new THREE.Matrix4(); const at = (u) => { M.fromArray(byUid.get(u).m); return { o: V().applyMatrix4(M), x: V(1, 0, 0).transformDirection(M), z: V(0, 0, 1).transformDirection(M) }; };
    for (const p of parts) { if (!DIFFERENTIAL[p.type]) continue; const h = at(p.uid); const tip = h.o.clone().addScaledVector(h.x, 15.875); const inner = parts.filter((b) => { if (!BEVEL[b.type]) return false; const q = at(b.uid); return q.o.distanceTo(tip) < 1.5 && Math.abs(q.z.dot(h.x)) < 0.05; }); if (inner.length > 1 && inner.some((b) => b !== inner[0] && clusterOf(b.uid) === clusterOf(inner[0].uid))) stuckDiffs.push({ uid: p.uid, inner: inner.map((b) => b.uid) }); } }

  // ---- poses ----
  const M4 = (t) => new THREE.Matrix4().set(t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7], t[8], t[9], t[10], t[11], 0, 0, 0, 1);
  const mats = () => {
    const out = new Map(); const T = mech.place(); cids.forEach((c, i) => { if (T[i] && clusters.has(c)) out.set(c, M4(T[i])); });
    if (belts.length) { const q = mech.angles(); for (const b of belts) { const base = T[b.body] ? M4(T[b.body]) : null; const mv = b.L.path.move(b.by(q)); const put = (u, k) => out.set(u, base ? base.clone().multiply(mv[k]) : mv[k]); b.L.path.links.forEach(put); for (const r of b.L.path.riders) put(r.uid, r.on); } }
    return out;
  };
  const pose = (angles) => { const ok = mech.moveTo(angles); return { mats: mats(), ok, gap: mech.gap() }; };
  const advance = (from, to) => {
    const blocked = new Set(); if (mech.moveTo(to)) return { angles: Float64Array.from(to), mats: mats(), blocked };
    mech.moveTo(from); const at = Float64Array.from(from);
    for (const t of teams) { if (!t.some((m) => to[m] !== at[m])) continue; const one = Float64Array.from(at); for (const m of t) one[m] = to[m]; if (mech.moveTo(one)) at.set(one); else for (const m of t) if (to[m] !== from[m]) blocked.add(m); }
    return { angles: at, mats: mats(), blocked };
  };
  const settle = (speeds, weight) => { const s = Float64Array.from(speeds); return mech.settle(s, weight || Array.from(s, (x) => (x ? 1 : 1e-4))); };

  // ---- who drives whom ----
  const near = new Map(); const tieUp = (a, b, via) => { for (const [x, y] of [[a, b], [b, a]]) (near.get(x) || near.set(x, []).get(x)).push({ to: y, via }); };
  for (const u of used) tieUp(groupOf.get(u.a), groupOf.get(u.b), u.kind); for (const J of mech.joints) tieUp(cids[J.hub], cids[J.child], 'axle');
  /** Turning speed of a group (vector, rad per rad) when motor m runs and the motors tied to it follow. */
  const speedOf = (c, m) => { const w = V(); const om = omegaOf.get(c); if (!om) return w; const g = groups.find((x) => x.some((q) => q.m === m)); const k = g.find((q) => q.m === m).k; for (const q of g) w.addScaledVector(om[q.m], q.k / k); return w; };
  /** How fast a chain runs (mm per rad of motor m, with the motors tied to it following). */
  const beltSpeed = (b, m) => { const g = groups.find((x) => x.some((q) => q.m === m)); const k = g.find((q) => q.m === m).k; return b.L.path.pitch * g.reduce((s, q) => s + (q.k / k) * b.by(mech.rate.map((r) => r[q.m])), 0); };
  /** What motor m moves, nearest first: [{cid, from, via}]. */
  const flow = (m) => {
    const mo = motors[m]; if (!mo.out || mo.problem) return []; const start = groupOf.get(mo.out); const out = []; const done = new Set([start]); const q = [{ cid: start, from: null, via: 'motor' }];
    while (q.length) { const x = q.shift(); out.push(x); for (const n of (near.get(x.cid) || []).slice().sort((a, b) => (a.via === 'axle') - (b.via === 'axle'))) { if (done.has(n.to) || !moving.has(n.to) || (speedOf(n.to, m).length() < 1e-9 && !linked.has(n.to))) continue; done.add(n.to); q.push({ cid: n.to, from: x.cid, via: n.via }); } }
    return out.filter((x) => clusters.has(x.cid));
  };

  return {
    parts, edges, clusters, clusterOf, meshes, chains: chains.map((L) => ({ uids: L.uids, axis: L.path.axis, wraps: L.path.wraps, kind: L.kind })), loose: loops.filter((L) => !L.path).map((L) => L.uids),
    motors, nm, constraints, groups, mixed, locked, moving, linked, omegaOf, pose, advance, settle, speedOf, flow, belts, beltSpeed, teams, stuckDiffs, resetPose: () => mech.reset(), mech,
  };
}
