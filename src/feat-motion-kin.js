// Kinematics shared by the Run panel and the checks: which parts move together (rigid groups), where they hinge,
// which gears mesh, and how every Smart Motor's turning spreads through shafts, gears and chains.
// Nothing here edits the document: poses are computed for the meshes only.
import * as THREE from 'three';
import { doc } from './doc.js';
import { getDefSync, byId } from './library.js';
import { connectionGraph, partConn } from './snap.js';

export const MOTOR_TYPE = '228-2560';
// VEX IQ gears: 12T and 36T mesh 2 pitches (25.4 mm) apart, so pitch radius = N * 25.4 / 48 (module 25.4/24 mm).
// The value is confirmed from the part geometry: outer radius = (N + 2) * module / 2 (36T: 20.11 mm, 60T: 32.78 mm).
export const IQ_MODULE = 25.4 / 24;
const GEAR_RE = /^(\d+) Tooth (?:High Strength )?(?:Hybrid |Idler |Dog )?Gear\b/;
const SPROCKET_RE = /^(\d+) Tooth Sprocket\b/;
const MESH_TOL = 0.6; // mm, centre distance vs sum of pitch radii

export const partName = (p) => byId.get(p.type)?.name || p.type;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const _a = V(), _b = V();

function distToLine(x, l) { _a.subVectors(x, l.p); const t = _a.dot(l.d); return Math.sqrt(Math.max(0, _a.lengthSq() - t * t)); }
export function coaxial(l1, l2, tol = 0.8) { return Math.abs(l1.d.dot(l2.d)) > 0.999 && distToLine(l2.p, l1) < tol; }

// ---------- one animation at a time (run / drop test) ----------
let active = null; // {owner, stop}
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
  const g = gearInfo(p.type); if (!g) return null;
  const c = partConn(p)[g.conn]; if (!c) return null;
  return { uid: p.uid, N: g.N, rp: g.rp, lo: g.lo, hi: g.hi, c: c.p.clone(), d: c.a.clone().normalize(), sprocket: g.sprocket };
}
export const isGear = (p) => { const g = gearInfo(p.type); return !!g && !g.sprocket; };

// ---------- analysis ----------
/**
 * Build the kinematic model of the current document.
 * Returns { parts, edges, clusterOf(uid), clusters: Map(cid -> {id, parts:[uid]}), hinges, meshes, motors, constraints,
 *           pinLike:Set, pose(angles) -> Map(cid -> Matrix4), moving:Set(cid), omega(cid) -> [Vector3 per motor], from: Map }
 */
export function analyze() {
  const parts = [...doc.parts.values()].filter((p) => getDefSync(p.type));
  const edges = connectionGraph();
  const isMotor = (u) => doc.parts.get(u)?.type === MOTOR_TYPE;

  // union-find over parts
  const up = new Map(parts.map((p) => [p.uid, p.uid]));
  const find = (u) => { let r = u; while (up.get(r) !== r) r = up.get(r); while (up.get(u) !== r) { const n = up.get(u); up.set(u, r); u = n; } return r; };
  const union = (a, b) => { a = find(a); b = find(b); if (a === b) return false; up.set(a, b); return true; };

  const byPart = new Map();
  for (const e of edges) for (const u of [e.male, e.female]) (byPart.get(u) || byPart.set(u, []).get(u)).push(e);

  // pin-like parts: only plug into round holes, all along one line, nothing plugs into them (pins, standoffs, free axles)
  const pinLike = new Set();
  for (const p of parts) {
    const es = byPart.get(p.uid); if (!es || !es.length) continue;
    if (!es.every((e) => e.male === p.uid && e.ft === 'H' && (e.mt === 'P' || e.mt === 'S'))) continue;
    const l0 = { p: es[0].p, d: es[0].a };
    if (es.every((e) => coaxial(l0, { p: e.p, d: e.a }))) pinLike.add(p.uid);
  }

  const drives = []; const hinges = []; const seenDrive = new Set();
  for (const e of edges) {
    if (e.ft === 'A' && e.mt === 'S' && isMotor(e.female)) {
      const k = e.female + '|' + e.male; if (seenDrive.has(k)) continue; seenDrive.add(k);
      const fc = partConn(doc.parts.get(e.female))[e.fi];
      drives.push({ motor: e.female, shaft: e.male, line: { p: fc.p.clone(), d: fc.a.clone().normalize() } });
      continue;
    }
    if ((e.mt === 'S' && e.ft === 'A') || (e.mt === 'W' && e.ft === 'T')) { union(e.male, e.female); continue; }
    if (pinLike.has(e.male)) continue; // handled below, between the parts the pin joins
    hinges.push({ a: e.male, b: e.female, line: { p: e.p.clone(), d: e.a.clone().normalize() }, pin: e.mt === 'P', via: e.male });
  }
  for (const u of pinLike) {
    const es = byPart.get(u); const line = { p: es[0].p.clone(), d: es[0].a.clone().normalize() };
    const nb = [...new Set(es.map((e) => e.female))];
    const pin = es[0].mt === 'P';
    for (const n of nb) hinges.push({ a: u, b: n, line, pin, via: u, own: true });
    for (let i = 0; i < nb.length; i++) for (let j = i + 1; j < nb.length; j++) hinges.push({ a: nb[i], b: nb[j], line, pin, via: u });
  }

  // rigid groups: two clusters joined on two or more different lines are locked together; so is a triangle of hinges
  for (let guard = 0; guard < 2000; guard++) {
    const pair = new Map();
    for (const h of hinges) {
      const ca = find(h.a), cb = find(h.b); if (ca === cb) continue;
      const k = ca < cb ? ca + '|' + cb : cb + '|' + ca;
      let L = pair.get(k); if (!L) pair.set(k, (L = { a: ca, b: cb, lines: [] }));
      if (!L.lines.some((l) => coaxial(l, h.line))) L.lines.push(h.line);
    }
    let changed = false;
    for (const L of pair.values()) if (L.lines.length >= 2) changed = union(L.a, L.b) || changed;
    if (changed) continue;
    // triangles: X-Y, Y-Z, X-Z each hinged on a different line
    const nb = new Map();
    for (const L of pair.values()) { (nb.get(L.a) || nb.set(L.a, new Map()).get(L.a)).set(L.b, L.lines[0]); (nb.get(L.b) || nb.set(L.b, new Map()).get(L.b)).set(L.a, L.lines[0]); }
    for (const [x, nx] of nb) {
      const ys = [...nx.keys()];
      for (let i = 0; i < ys.length; i++) for (let j = i + 1; j < ys.length; j++) {
        const y = ys[i], z = ys[j]; const lyz = nb.get(y)?.get(z); if (!lyz) continue;
        const lxy = nx.get(y), lxz = nx.get(z);
        if (coaxial(lxy, lxz) || coaxial(lxy, lyz) || coaxial(lxz, lyz)) continue;
        if (union(x, y)) changed = true; if (union(x, z)) changed = true;
      }
    }
    if (!changed) break;
  }
  // a pin whose parts all ended up in one rigid group just goes along with it
  for (const u of pinLike) {
    const nb = [...new Set(byPart.get(u).map((e) => e.female))];
    if (nb.length && nb.every((n) => find(n) === find(nb[0]))) union(u, nb[0]);
  }

  // clusters
  const clusters = new Map();
  for (const p of parts) { const c = find(p.uid); let C = clusters.get(c); if (!C) clusters.set(c, (C = { id: c, parts: [] })); C.parts.push(p.uid); }
  const cl = (u) => (up.has(u) ? find(u) : null);
  const chinges = []; const hingesOf = new Map();
  for (const h of hinges) {
    const ca = cl(h.a), cb = cl(h.b); if (ca == null || cb == null || ca === cb) continue;
    const ch = { ...h, ca, cb }; chinges.push(ch);
    for (const c of [ca, cb]) (hingesOf.get(c) || hingesOf.set(c, []).get(c)).push(ch);
  }

  // gears and meshes (spur gears with parallel axes at the right distance and overlapping in depth)
  const gears = parts.map((p) => (isGear(p) ? gearWorld(p) : null)).filter(Boolean);
  const meshes = [];
  for (let i = 0; i < gears.length; i++) for (let j = i + 1; j < gears.length; j++) {
    const A = gears[i], B = gears[j];
    if (Math.abs(A.d.dot(B.d)) < 0.999) continue;
    if (cl(A.uid) === cl(B.uid)) continue;
    const D = _b.subVectors(B.c, A.c); const ax = D.dot(A.d); const radial = Math.sqrt(Math.max(0, D.lengthSq() - ax * ax));
    if (Math.abs(radial - (A.rp + B.rp)) > MESH_TOL) continue;
    const s = Math.sign(A.d.dot(B.d)); let bl = ax + s * B.lo, bh = ax + s * B.hi; if (bl > bh) [bl, bh] = [bh, bl];
    if (Math.min(A.hi, bh) - Math.max(A.lo, bl) < 1) continue;
    meshes.push({ a: A, b: B, kind: 'gear' });
  }
  // chains / belts made with the chain tool: sprockets turn the same way, at the tooth ratio
  for (const b of doc.bands.values()) {
    if (b.kind !== 'chain' || !Array.isArray(b.parts)) continue;
    const sp = b.parts.map((u) => doc.parts.get(u)).filter(Boolean).map((p) => gearWorld(p)).filter(Boolean);
    for (let i = 0; i + 1 < sp.length; i++) if (Math.abs(sp[i].d.dot(sp[i + 1].d)) > 0.999 && cl(sp[i].uid) !== cl(sp[i + 1].uid)) meshes.push({ a: sp[i], b: sp[i + 1], kind: 'chain' });
  }

  // motors
  const motorParts = parts.filter((p) => p.type === MOTOR_TYPE);
  const nm = motorParts.length;
  const motors = motorParts.map((p, i) => {
    const d = drives.find((x) => x.motor === p.uid);
    let line = d?.line;
    if (!line) { const def = getDefSync(p.type); const ci = def.conn.findIndex((c) => c.t === 'A'); const c = ci >= 0 ? partConn(p)[ci] : null; line = c ? { p: c.p.clone(), d: c.a.clone().normalize() } : null; }
    return { i, uid: p.uid, out: d ? d.shaft : null, line, body: cl(p.uid), problem: null };
  });

  // ---- propagate motion ----
  const zero = () => new Float64Array(nm);
  const st = new Map(); // cid -> {parent, line, rel, from, why}
  const chainOf = (c) => { const out = []; let cur = c; let guard = 0; while (cur != null && guard++ < 10000) { const s = st.get(cur); if (!s) break; if (s.line) out.push(s); cur = s.parent; } return out; };
  const vel = (c, x) => {
    const out = Array.from({ length: nm }, () => V());
    for (const s of chainOf(c)) { const w = V().crossVectors(s.line.d, V().subVectors(x, s.line.p)); for (let m = 0; m < nm; m++) if (s.rel[m]) out[m].addScaledVector(w, s.rel[m]); }
    return out;
  };
  const omega = (c) => { const out = Array.from({ length: nm }, () => V()); for (const s of chainOf(c)) for (let m = 0; m < nm; m++) if (s.rel[m]) out[m].addScaledVector(s.line.d, s.rel[m]); return out; };
  const rate = (c) => { const out = new Float64Array(nm); for (const s of chainOf(c)) for (let m = 0; m < nm; m++) out[m] += Math.abs(s.rel[m]); return out; };
  const setStatic = (c) => st.set(c, { parent: null, line: null, rel: zero(), why: 'still' });

  const outputs = new Set(motors.map((m) => (m.out ? cl(m.out) : null)).filter((x) => x != null));
  const pickRoot = () => {
    let best = null, bs = -1;
    for (const m of motors) { const c = m.body; if (c == null || st.has(c) || outputs.has(c)) continue; const n = clusters.get(c).parts.length; if (n > bs) { bs = n; best = c; } }
    if (best == null) for (const m of motors) { const c = m.body; if (c == null || st.has(c)) continue; const n = clusters.get(c).parts.length; if (n > bs) { bs = n; best = c; } }
    if (best == null) for (const [c, C] of clusters) { if (st.has(c)) continue; if (C.parts.length > bs) { bs = C.parts.length; best = c; } }
    return best;
  };
  const findCarrier = (y, L) => {
    const seen = new Set([y]); const q = [y];
    while (q.length) {
      const c = q.shift();
      for (const h of hingesOf.get(c) || []) {
        const o = h.ca === c ? h.cb : h.ca; if (seen.has(o) || !coaxial(L, h.line, 1.0)) continue;
        if (st.has(o)) return o;
        seen.add(o); q.push(o);
      }
    }
    return null;
  };
  const contact = (X, Y) => {
    // pitch point between gear X and gear Y (in X's plane), and the tangent direction there
    const D = V().subVectors(Y.c, X.c); D.addScaledVector(X.d, -D.dot(X.d));
    const p = X.c.clone().addScaledVector(D, X.rp / (X.rp + Y.rp));
    const t = V().crossVectors(X.d, D).normalize();
    return { p, t };
  };
  const driveStep = () => {
    let prog = false;
    for (const mo of motors) {
      if (mo.out == null) continue;
      const B = mo.body, S = cl(mo.out);
      if (!st.has(B) || st.has(S) || S === B) continue;
      const rel = zero(); rel[mo.i] = 1;
      st.set(S, { parent: B, line: mo.line, rel, why: 'motor', from: B, motor: mo.i }); prog = true;
    }
    for (const g of meshes) {
      for (const [X, Y] of [[g.a, g.b], [g.b, g.a]]) {
        const cx = cl(X.uid), cy = cl(Y.uid); if (!st.has(cx) || st.has(cy)) continue;
        const H = findCarrier(cy, { p: Y.c, d: Y.d }); if (H == null) continue;
        let rel = zero();
        if (g.kind === 'gear') {
          const { p, t } = contact(X, Y);
          const vX = vel(cx, p), vH = vel(H, p); const lever = V().crossVectors(Y.d, V().subVectors(p, Y.c)).dot(t);
          if (Math.abs(lever) < 1e-6) continue;
          for (let m = 0; m < nm; m++) rel[m] = (vX[m].dot(t) - vH[m].dot(t)) / lever;
        } else {
          // chain: same direction, ratio N_X / N_Y relative to the carrier
          const wX = omega(cx), wH = omega(H); const s = Math.sign(X.d.dot(Y.d)) || 1;
          for (let m = 0; m < nm; m++) rel[m] = (wX[m].dot(X.d) - wH[m].dot(X.d)) * (X.N / Y.N) * s;
        }
        st.set(cy, { parent: H, line: { p: Y.c.clone(), d: Y.d.clone() }, rel, why: g.kind, from: cx });
        g.H = H;
        prog = true;
      }
    }
    return prog;
  };
  // A cluster nothing drives follows the least-moving neighbour it can follow without tearing a hinge.
  const hingeOk = (c, followed, h) => {
    const o = h.ca === c ? h.cb : h.ca; if (!st.has(o) || o === followed) return true;
    const ra = rate(followed), rb = rate(o);
    for (const x of [h.line.p, h.line.p.clone().addScaledVector(h.line.d, 12)]) {
      const va = vel(followed, x), vb = vel(o, x);
      for (let m = 0; m < nm; m++) if (va[m].distanceTo(vb[m]) > 0.6 * (ra[m] + rb[m]) + 1e-9) return false;
    }
    return true;
  };
  const passiveStep = () => {
    for (const [c, C] of clusters) {
      if (st.has(c)) continue;
      const hs = hingesOf.get(c) || []; const known = hs.map((h) => (h.ca === c ? h.cb : h.ca)).filter((o) => st.has(o));
      if (!known.length) continue;
      const cands = new Set();
      for (const k of known) { let cur = k; let guard = 0; while (cur != null && guard++ < 10000) { cands.add(cur); cur = st.get(cur)?.parent ?? null; } }
      const centre = V(); let n = 0; for (const u of C.parts) { const p = doc.parts.get(u); centre.add(V().fromArray(p.m, 12)); n++; } centre.divideScalar(Math.max(1, n));
      const motion = (k) => vel(k, centre).reduce((s, v) => s + v.length(), 0);
      const sorted = [...cands].sort((a, b) => motion(a) - motion(b));
      let pick = sorted.find((k) => hs.every((h) => hingeOk(c, k, h)));
      if (pick == null) pick = sorted[sorted.length - 1]; // nothing fits: it's a linkage or a jam (reported by the constraints)
      st.set(c, { parent: pick, line: null, rel: zero(), why: 'carried', from: pick });
      return true;
    }
    return false;
  };
  for (let guard = 0; guard < 100000; guard++) {
    if (driveStep()) continue;
    if (passiveStep()) continue;
    const r = pickRoot(); if (r == null) break;
    setStatic(r);
  }

  // ---- constraints: each must hold for the motor speeds in use, otherwise those motors are jammed ----
  // {kind, label, parts:[uid], rows:[Float64Array(nm)] (residual per motor, several components), tol: Float64Array(nm)}
  const constraints = [];
  const addVec = (kind, parts, label, comps, tol) => {
    // comps: array of arrays (per motor Vector3) -> rows of numbers
    const rows = [];
    for (const comp of comps) for (const ax of ['x', 'y', 'z']) { const r = new Float64Array(nm); for (let m = 0; m < nm; m++) r[m] = comp[m][ax]; rows.push(r); }
    const sig = rows.some((r) => r.some((v, m) => Math.abs(v) > tol[m]));
    if (sig) constraints.push({ kind, label, parts, rows, tol });
  };
  for (const h of chinges) {
    const ra = rate(h.ca), rb = rate(h.cb); const tol = new Float64Array(nm); for (let m = 0; m < nm; m++) tol[m] = 0.6 * (ra[m] + rb[m]) + 1e-9;
    const comps = [];
    for (const x of [h.line.p, h.line.p.clone().addScaledVector(h.line.d, 12)]) { const va = vel(h.ca, x), vb = vel(h.cb, x); comps.push(va.map((v, m) => v.clone().sub(vb[m]))); }
    const before = constraints.length;
    addVec('hinge', [h.a, h.b], null, comps, tol);
    if (constraints.length > before) Object.assign(constraints[constraints.length - 1], { ca: h.ca, cb: h.cb });
  }
  for (const g of meshes) {
    const cx = cl(g.a.uid), cy = cl(g.b.uid);
    const rx = rate(cx), ry = rate(cy); const tol = new Float64Array(nm);
    if (g.kind === 'gear') {
      const { p, t } = contact(g.a, g.b); const va = vel(cx, p), vb = vel(cy, p);
      for (let m = 0; m < nm; m++) tol[m] = 0.02 * (rx[m] * g.a.rp + ry[m] * g.b.rp) + 1e-9;
      const r = new Float64Array(nm); for (let m = 0; m < nm; m++) r[m] = va[m].dot(t) - vb[m].dot(t);
      if (r.some((v, m) => Math.abs(v) > tol[m])) constraints.push({ kind: 'gear', parts: [g.a.uid, g.b.uid], rows: [r], tol });
    } else {
      // chain speed is the same at both sprockets: (w_a - w_H) * N_a = (w_b - w_H) * N_b, both measured about a's axis
      const wa = omega(cx), wb = omega(cy), wh = g.H != null ? omega(g.H) : Array.from({ length: nm }, () => V());
      for (let m = 0; m < nm; m++) tol[m] = 0.02 * (rx[m] + ry[m]) + 1e-9;
      const r = new Float64Array(nm); for (let m = 0; m < nm; m++) r[m] = (wa[m].dot(g.a.d) - wh[m].dot(g.a.d)) * g.a.N - (wb[m].dot(g.a.d) - wh[m].dot(g.a.d)) * g.b.N;
      for (let m = 0; m < nm; m++) tol[m] *= Math.max(g.a.N, g.b.N);
      if (r.some((v, m) => Math.abs(v) > tol[m])) constraints.push({ kind: 'chain', parts: [g.a.uid, g.b.uid], rows: [r], tol });
    }
  }
  for (const mo of motors) {
    if (mo.out == null) continue;
    const B = mo.body, S = cl(mo.out);
    if (S === B) { mo.problem = 'locked'; continue; }
    const s = st.get(S); if (s && s.why === 'motor' && s.parent === B && s.motor === mo.i) continue;
    // the shaft was moved by something else first: it must turn exactly like this motor says
    const perp = Math.abs(mo.line.d.z) < 0.9 ? V(0, 0, 1) : V(1, 0, 0); perp.cross(mo.line.d).normalize();
    const comps = [];
    for (const off of [perp, perp.clone().cross(mo.line.d)]) {
      const x = mo.line.p.clone().addScaledVector(off, 10);
      const vs = vel(S, x), vb = vel(B, x); const w = V().crossVectors(mo.line.d, V().subVectors(x, mo.line.p));
      comps.push(vs.map((v, m) => v.clone().sub(vb[m]).addScaledVector(w, m === mo.i ? -1 : 0)));
    }
    const rs = rate(S), rb = rate(B); const tol = new Float64Array(nm); for (let m = 0; m < nm; m++) tol[m] = 0.6 * (rs[m] + rb[m] + (m === mo.i ? 1 : 0)) + 1e-9;
    addVec('drive', [mo.uid, mo.out], null, comps, tol);
  }

  // which motors move which clusters
  const moving = new Set(); const omegaOf = new Map();
  for (const c of clusters.keys()) { const ch = chainOf(c); if (ch.some((s) => s.rel.some((v) => v !== 0))) moving.add(c); }
  for (const c of moving) omegaOf.set(c, omega(c));

  // ---- linkages (4-bars and the like) ----
  // Parts nothing drives directly but that are pinned between moving and still parts (a coupler and rocker) can't
  // just follow one neighbour. If every hinge involved is parallel (a flat linkage), their poses are solved each frame
  // so all the pins stay together; such hinges no longer count as jams.
  let link = null;
  {
    const carried = (c) => st.get(c)?.why === 'carried';
    const seeds = new Set();
    for (const c of constraints) if (c.kind === 'hinge') for (const x of [c.ca, c.cb]) if (carried(x)) seeds.add(x);
    if (seeds.size) {
      const F = new Set(seeds); const q = [...seeds];
      while (q.length) { const c = q.pop(); for (const h of hingesOf.get(c) || []) { const o = h.ca === c ? h.cb : h.ca; if (!F.has(o) && carried(o)) { F.add(o); q.push(o); } } }
      const hs = chinges.filter((h) => F.has(h.ca) || F.has(h.cb));
      const n = hs[0].line.d.clone();
      if (hs.every((h) => Math.abs(h.line.d.dot(n)) > 0.999)) {
        const Fl = [...F]; const idx = new Map(Fl.map((c, i) => [c, i]));
        const t = Math.abs(n.z) < 0.9 ? V(0, 0, 1) : V(1, 0, 0); const e1 = V().crossVectors(t, n).normalize(); const e2 = V().crossVectors(n, e1).normalize();
        const pivot = Fl.map((c) => { const v = V(); const ps = clusters.get(c).parts; for (const u of ps) v.add(V().fromArray(doc.parts.get(u).m, 12)); return v.divideScalar(ps.length); });
        // one point per hinge, on its axis
        const hp = hs.map((h) => ({ a: h.ca, b: h.cb, p: h.line.p.clone() }));
        link = { F: Fl, idx, n, e1, e2, pivot, hp, x: new Float64Array(3 * Fl.length) };
        for (const c of constraints) if (c.kind === 'hinge' && (F.has(c.ca) || F.has(c.cb))) c.linkage = true;
        for (const c of Fl) moving.add(c);
        for (const c of clusters.keys()) {
          if (moving.has(c)) continue;
          let cur = st.get(c)?.parent; let g = 0;
          while (cur != null && g++ < 10000) { if (idx.has(cur)) { moving.add(c); break; } cur = st.get(cur)?.parent; }
        }
      }
    }
  }

  // ---- poses ----
  const _R = new THREE.Matrix4(), _T = new THREE.Matrix4(), _q = new THREE.Quaternion();
  const linkMat = (i, x, out) => {
    const c = link.pivot[i], th = x[3 * i], tx = x[3 * i + 1], ty = x[3 * i + 2];
    _q.setFromAxisAngle(link.n, th); _R.makeRotationFromQuaternion(_q);
    out.makeTranslation(c.x + tx * link.e1.x + ty * link.e2.x, c.y + tx * link.e1.y + ty * link.e2.y, c.z + tx * link.e1.z + ty * link.e2.z).multiply(_R);
    _T.makeTranslation(-c.x, -c.y, -c.z); out.multiply(_T);
    return out;
  };
  // Levenberg-Marquardt on the planar poses of the linkage parts; returns the worst gap at a pin (mm)
  const solveLink = (known, x) => {
    const F = link.F, nv = x.length, hp = link.hp, mres = hp.length * 2;
    const mats = F.map(() => new THREE.Matrix4()); const pa = V(), pb = V();
    const resid = (xx, out) => {
      for (let i = 0; i < F.length; i++) linkMat(i, xx, mats[i]);
      const M = (c) => (link.idx.has(c) ? mats[link.idx.get(c)] : known(c));
      for (let k = 0; k < hp.length; k++) {
        const h = hp[k]; const A = M(h.a), B = M(h.b);
        pa.copy(h.p); if (A) pa.applyMatrix4(A); pb.copy(h.p); if (B) pb.applyMatrix4(B);
        pa.sub(pb); out[2 * k] = pa.dot(link.e1); out[2 * k + 1] = pa.dot(link.e2);
      }
      return out;
    };
    const sq = (r) => { let s = 0; for (const v of r) s += v * v; return s; };
    let r = resid(x, new Float64Array(mres)); let e = sq(r); let lam = 1e-3;
    const J = new Float64Array(mres * nv); const rj = new Float64Array(mres); const xt = new Float64Array(nv);
    for (let it = 0; it < 40 && e > 1e-10; it++) {
      for (let j = 0; j < nv; j++) {
        const eps = j % 3 === 0 ? 1e-5 : 1e-3; xt.set(x); xt[j] += eps; resid(xt, rj);
        for (let k = 0; k < mres; k++) J[k * nv + j] = (rj[k] - r[k]) / eps;
      }
      const A = new Float64Array(nv * nv), g = new Float64Array(nv);
      for (let k = 0; k < mres; k++) for (let i = 0; i < nv; i++) { const Jki = J[k * nv + i]; if (!Jki) continue; g[i] += Jki * r[k]; for (let j = 0; j < nv; j++) A[i * nv + j] += Jki * J[k * nv + j]; }
      let improved = false;
      for (let tries = 0; tries < 8 && !improved; tries++) {
        const Ad = Float64Array.from(A); for (let i = 0; i < nv; i++) Ad[i * nv + i] += lam * (1 + A[i * nv + i]);
        const dx = solveLinear(Ad, g.map((v) => -v), nv); if (!dx) { lam *= 10; continue; }
        for (let i = 0; i < nv; i++) xt[i] = x[i] + dx[i];
        const rn = resid(xt, new Float64Array(mres)); const en = sq(rn);
        if (en < e) { x.set(xt); r = rn; e = en; lam = Math.max(1e-9, lam * 0.3); improved = true; } else lam *= 10;
      }
      if (!improved) break;
    }
    let worst = 0; for (const v of r) worst = Math.max(worst, Math.abs(v));
    return worst;
  };
  // World matrices of the moving groups for the motor angles (rad). With a linkage, ok=false means it can't get there
  // (it would have to come apart); the previous linkage pose is then kept.
  function pose(angles, commit = true) {
    const W = new Map();
    let lx = null;
    const get = (c) => {
      if (W.has(c)) return W.get(c);
      if (lx && link.idx.has(c)) { const M = linkMat(link.idx.get(c), lx, new THREE.Matrix4()); W.set(c, M); return M; }
      const s = st.get(c); let M;
      if (!s || s.parent == null) M = null; // still
      else {
        const P = get(s.parent);
        M = P ? P.clone() : new THREE.Matrix4();
        if (s.line) {
          let th = 0; for (let m = 0; m < nm; m++) th += s.rel[m] * (angles[m] || 0);
          if (th) {
            _q.setFromAxisAngle(s.line.d, th);
            _R.makeRotationFromQuaternion(_q);
            _T.makeTranslation(s.line.p.x, s.line.p.y, s.line.p.z); M.multiply(_T).multiply(_R);
            _T.makeTranslation(-s.line.p.x, -s.line.p.y, -s.line.p.z); M.multiply(_T);
          }
        }
      }
      W.set(c, M); return M;
    };
    let ok = true, gap = 0;
    if (link) {
      const x = Float64Array.from(link.x);
      // start from where the linkage was heading (keeps a parallelogram a parallelogram through its dead points)
      const d = new Float64Array(nm); let dd = 0, dl = 0;
      for (let m = 0; m < nm; m++) { d[m] = (angles[m] || 0) - link.lastA[m]; dd += d[m] * link.lastD[m]; dl += link.lastD[m] * link.lastD[m]; }
      if (link.prevX && dl > 1e-12) { const k = Math.max(-2, Math.min(2, dd / dl)); for (let i = 0; i < x.length; i++) x[i] += (link.x[i] - link.prevX[i]) * k; }
      // the parts the linkage hangs on come from the tree (they never depend on the linkage itself)
      gap = solveLink((c) => get(c), x);
      ok = gap < 0.05;
      if (ok && commit) { link.prevX = Float64Array.from(link.x); link.x.set(x); link.lastD = d; link.lastA = Float64Array.from({ length: nm }, (_, m) => angles[m] || 0); }
      lx = ok ? x : link.x;
      W.clear(); // recompute everything with the linkage in place (parts carried by it follow it)
    }
    const out = new Map();
    for (const c of moving) { const M = get(c); if (M) out.set(c, M); }
    return { mats: out, ok, gap };
  }
  const resetPose = () => { if (link) { link.x.fill(0); link.prevX = null; link.lastA = new Float64Array(nm); link.lastD = new Float64Array(nm); } };
  resetPose();

  return {
    parts, edges, clusters, clusterOf: cl, hinges, chinges, meshes, motors, constraints, pinLike, moving, omegaOf, state: st, pose, resetPose, nm,
    rate, vel, link,
  };
}

// Motors that must stop for the given speeds (rad/s per motor) because a constraint can't hold; iterates until stable.
export function jammed(model, speeds) {
  const s = Float64Array.from(speeds); const jam = new Set(); const hit = [];
  for (const mo of model.motors) if (mo.problem === 'locked' && s[mo.i]) { jam.add(mo.i); s[mo.i] = 0; }
  for (let guard = 0; guard < 50; guard++) {
    let changed = false;
    for (const c of model.constraints) {
      if (c.linkage) continue; // solved as a linkage instead
      let tol = 0; for (let m = 0; m < s.length; m++) tol += c.tol[m] * Math.abs(s[m]);
      let worst = 0; for (const r of c.rows) { let v = 0; for (let m = 0; m < s.length; m++) v += r[m] * s[m]; worst = Math.max(worst, Math.abs(v)); }
      if (worst <= tol + 1e-9) continue;
      if (!hit.includes(c)) hit.push(c);
      for (let m = 0; m < s.length; m++) if (s[m] && c.rows.some((r) => Math.abs(r[m]) > c.tol[m])) { jam.add(m); s[m] = 0; changed = true; }
    }
    if (!changed) break;
  }
  return { jam, effective: s, hit };
}

// Gaussian elimination with partial pivoting; A is n*n row-major (modified), b length n. Returns x or null.
function solveLinear(A, b, n) {
  const x = Float64Array.from(b);
  for (let c = 0; c < n; c++) {
    let piv = c, best = Math.abs(A[c * n + c]);
    for (let r = c + 1; r < n; r++) { const v = Math.abs(A[r * n + c]); if (v > best) { best = v; piv = r; } }
    if (best < 1e-14) return null;
    if (piv !== c) { for (let k = 0; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[piv * n + k]; A[piv * n + k] = t; } const t = x[c]; x[c] = x[piv]; x[piv] = t; }
    const d = A[c * n + c];
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] / d; if (!f) continue;
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
      x[r] -= f * x[c];
    }
  }
  for (let c = n - 1; c >= 0; c--) { let s = x[c]; for (let k = c + 1; k < n; k++) s -= A[c * n + k] * x[k]; x[c] = s / A[c * n + c]; }
  return x;
}
