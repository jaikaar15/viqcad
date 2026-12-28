// Chains and tank treads that are on the robot: which links make a loop, which sprockets it goes round, and where every
// link is once the loop has moved. Used by the build instructions (a loop is one step) and by the motion solver.
import * as THREE from 'three';
import { doc } from './doc.js';
import { byId, getDefSync } from './library.js';
import { basisFor } from './feat-mech-geom.js';

export const CHAIN_LINK = '228-2500-230', TREAD_LINK = '228-2500-231', TREAD_PAD = '228-2500-239';
export const LOOP_TYPES = new Set([CHAIN_LINK, TREAD_LINK, TREAD_PAD]);

// Angle phase of the tooth tips of a sprocket model, in its local plane (basis from its local axis). Cached per type.
const phaseCache = new Map();
function toothPhase(def, axisL, centerL, teeth, tip) {
  const k = def.id + '|' + teeth; if (phaseCache.has(k)) return phaseCache.get(k);
  const { e1, e2 } = basisFor(axisL); const pos = def.geom.attributes.position.array; const v = new THREE.Vector3();
  let sx = 0, sy = 0;
  for (let i = 0; i < pos.length; i += 3) {
    v.set(pos[i] - centerL.x, pos[i + 1] - centerL.y, pos[i + 2] - centerL.z);
    const x = v.dot(e1), y = v.dot(e2); if (Math.hypot(x, y) < tip - 0.4) continue;
    const t = Math.atan2(y, x) * teeth; sx += Math.cos(t); sy += Math.sin(t);
  }
  const ph = sx || sy ? Math.atan2(sy, sx) / teeth : null; phaseCache.set(k, { ph, e1, e2 }); return phaseCache.get(k);
}

export function sprocketInfo(uidOrPart) {
  const p = typeof uidOrPart === 'string' ? doc.parts.get(uidOrPart) : uidOrPart; if (!p) return null;
  const m = /(\d+)\s*Tooth Sprocket/i.exec(byId.get(p.type)?.name || ''); if (!m) return null;
  const def = getDefSync(p.type); if (!def) return null;
  const teeth = +m[1];
  const M = new THREE.Matrix4().fromArray(p.m); const n3 = new THREE.Matrix3().setFromMatrix4(M);
  const c = def.conn.find((x) => x.t === 'A') || def.conn.find((x) => x.t === 'H');
  const axisL = c ? c.av.clone() : new THREE.Vector3(0, 0, 1);
  const centerL = c && c.t === 'A' ? c.pv.clone() : def.center.clone();
  // tooth tip radius from the real geometry, across the axis
  const s = def.box.getSize(new THREE.Vector3()); const k = Math.abs(axisL.x) > 0.9 ? 0 : Math.abs(axisL.y) > 0.9 ? 1 : 2;
  const tip = Math.max(...[0, 1, 2].filter((i) => i !== k).map((i) => s.getComponent(i) / 2));
  const tp = toothPhase(def, axisL, centerL, teeth, tip);
  // world directions of the gaps between teeth (where the chain's bars sit)
  const gaps = tp.ph == null ? null : [...Array(teeth)].map((_, i) => { const t = tp.ph + (Math.PI * (2 * i + 1)) / teeth; return tp.e1.clone().multiplyScalar(Math.cos(t)).addScaledVector(tp.e2, Math.sin(t)).applyMatrix3(n3).normalize(); });
  return { uid: p.uid, teeth, center: centerL.applyMatrix4(M), axis: axisL.applyMatrix3(n3).normalize(), tip, gaps };
}

// Chain / tread loops: links in one plane, each next to the next; traction pads join the tread link they clip onto.
export function findLoops(parts) {
  const links = parts.filter((p) => LOOP_TYPES.has(p.type));
  if (!links.length) return [];
  const at = new Map(), axis = new Map();
  for (const p of links) { const M = new THREE.Matrix4().fromArray(p.m); at.set(p.uid, new THREE.Vector3().setFromMatrixPosition(M)); axis.set(p.uid, new THREE.Vector3().setFromMatrixColumn(M, 0).normalize()); }
  const up = new Map(links.map((p) => [p.uid, p.uid]));
  const find = (u) => { while (up.get(u) !== u) { up.set(u, up.get(up.get(u))); u = up.get(u); } return u; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) up.set(a, b); };
  const d = new THREE.Vector3();
  for (const type of [CHAIN_LINK, TREAD_LINK]) {
    const ls = links.filter((p) => p.type === type); if (ls.length < 2) continue;
    // the pitch, from the links themselves: the usual distance to the nearest link in the same plane
    const nn = ls.map((p) => { let best = Infinity; for (const q of ls) { if (q === p) continue; d.subVectors(at.get(q.uid), at.get(p.uid)); if (Math.abs(d.dot(axis.get(p.uid))) < 2) best = Math.min(best, d.length()); } return best; }).filter(Number.isFinite).sort((a, b) => a - b);
    const pitch = nn.length ? nn[nn.length >> 1] : 6.35;
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) {
      d.subVectors(at.get(ls[j].uid), at.get(ls[i].uid));
      if (Math.abs(d.dot(axis.get(ls[i].uid))) < 2 && d.length() <= pitch * 1.7) join(ls[i].uid, ls[j].uid);
    }
  }
  const treads = links.filter((p) => p.type === TREAD_LINK);
  for (const p of links.filter((q) => q.type === TREAD_PAD)) {
    let best = null, bd = 30; for (const t of treads) { const dd = at.get(t.uid).distanceTo(at.get(p.uid)); if (dd < bd) { bd = dd; best = t; } }
    if (best) join(p.uid, best.uid);
  }
  const groups = new Map(); for (const p of links) { const r = find(p.uid); (groups.get(r) || groups.set(r, []).get(r)).push(p.uid); }
  // which sprockets each loop goes round: link bars sit just inside the tooth tips, in the sprocket's plane
  const sprockets = parts.map((p) => (/Sprocket/i.test(byId.get(p.type)?.name || '') ? sprocketInfo(p) : null)).filter(Boolean);
  const v = new THREE.Vector3();
  return [...groups.values()].map((uids, i) => {
    const wraps = new Set();
    for (const s of sprockets) {
      let hits = 0;
      for (const u of uids) {
        if (doc.parts.get(u).type === TREAD_PAD) continue;
        v.subVectors(at.get(u), s.center); const along = v.dot(s.axis); const radial = Math.sqrt(Math.max(0, v.lengthSq() - along * along));
        if (Math.abs(along) < 4 && radial > s.tip - 9 && radial < s.tip + 4 && ++hits >= 2) { wraps.add(s.uid); break; }
      }
    }
    const kind = uids.some((u) => doc.parts.get(u).type === TREAD_LINK) ? 'tread' : 'chain';
    return { id: 'L:' + i, uids, wraps, kind };
  });
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
/**
 * How a loop from findLoops travels. Every link follows the path the links lie on: straight between sprockets, round
 * the sprocket's middle on it. Returns null when the links don't close into a ring (nothing would hold it together).
 *   axis      the way the loop is counted: links follow each other counter-clockwise about it
 *   links     [uid] in that order; riders: [{uid, on: index}] pads that go with a link
 *   wraps     [{uid, teeth, center, axis, side}]  side 1: inside the loop, turns with it; -1: outside, turns against it
 *   move(n)   [Matrix4] in the order of links: how each has moved after n links went by (n may be a fraction)
 */
export function loopPath(L) {
  const own = L.uids.filter((u) => doc.parts.get(u) && doc.parts.get(u).type !== TREAD_PAD); if (own.length < 4) return null;
  const at = own.map((u) => V().fromArray(doc.parts.get(u).m, 12)); const col = (u, k) => V().setFromMatrixColumn(new THREE.Matrix4().fromArray(doc.parts.get(u).m), k).normalize();
  const axis = col(own[0], 0); const { e1, e2 } = basisFor(axis); const n = own.length;
  const xy = at.map((p) => [p.dot(e1), p.dot(e2)]); const gap = (i, j) => Math.hypot(xy[i][0] - xy[j][0], xy[i][1] - xy[j][1]);
  const near = xy.map((_, i) => { let b = Infinity; for (let j = 0; j < n; j++) if (j !== i) b = Math.min(b, gap(i, j)); return b; }).sort((a, b) => a - b); const pitch = near[n >> 1];
  // walk along the links: each points at the next one (or, drawn the other way round, at the one before)
  const z = own.map((u) => { const d = col(u, 2); return [d.dot(e1), d.dot(e2)]; });
  const walk = (s) => {
    const left = new Set(own.keys()); let i = 0; left.delete(0); const order = [0]; let dir = [s * z[0][0], s * z[0][1]];
    while (left.size) {
      let best = -1, bs = Infinity; for (const j of left) { const d = gap(i, j); if (d > pitch * 1.8) continue; const c = ((xy[j][0] - xy[i][0]) * dir[0] + (xy[j][1] - xy[i][1]) * dir[1]) / (d || 1); if (c < 0.2) continue; const k = d + (1 - c) * pitch; if (k < bs) { bs = k; best = j; } }
      if (best < 0) break; const d = gap(i, best) || 1; dir = [(xy[best][0] - xy[i][0]) / d, (xy[best][1] - xy[i][1]) / d]; left.delete(best); order.push(best); i = best;
    }
    return order;
  };
  const a = walk(-1), b = walk(1); let ring = a.length >= b.length ? a : b; if (ring.length < n * 0.97 || gap(ring[0], ring[ring.length - 1]) > pitch * 2.6) return null;
  let area = 0; ring.forEach((i, k) => { const j = ring[(k + 1) % ring.length]; area += xy[i][0] * xy[j][1] - xy[j][0] * xy[i][1]; }); if (area < 0) ring = ring.reverse();
  const N = ring.length; const pts = ring.map((i) => xy[i]);
  // which way each link faces along the loop, as an angle that keeps counting up round the ring
  const face = ring.map((i, k) => { const p = pts[(k + N - 1) % N], q = pts[(k + 1) % N]; const t = [q[0] - p[0], q[1] - p[1]]; const s = Math.sign(z[i][0] * t[0] + z[i][1] * t[1]) || 1; return Math.atan2(s * z[i][1], s * z[i][0]); });
  const bend = face.map((f, k) => { let d = face[(k + 1) % N] - f; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; });
  const inside = (x, y) => { let c = false; for (let i = 0, j = N - 1; i < N; j = i++) if ((pts[i][1] > y) !== (pts[j][1] > y) && x < ((pts[j][0] - pts[i][0]) * (y - pts[i][1])) / (pts[j][1] - pts[i][1]) + pts[i][0]) c = !c; return c; };
  const wraps = [...L.wraps].map((u) => { const s = sprocketInfo(u); return { uid: u, teeth: s.teeth, center: s.center, axis: s.axis, side: inside(s.center.dot(e1), s.center.dot(e2)) ? 1 : -1 }; });
  const links = ring.map((i) => own[i]);
  const riders = L.uids.filter((u) => !links.includes(u) && doc.parts.has(u)).map((u) => { const p = V().fromArray(doc.parts.get(u).m, 12); let bk = 0, bd = Infinity; ring.forEach((i, k) => { const d = at[i].distanceTo(p); if (d < bd) { bd = d; bk = k; } }); return { uid: u, on: bk }; });
  // slot k plus a fraction f of the way to the next: turned and moved along an arc between the two
  const slot = (k, f) => { const d = bend[k], p = pts[k], q = pts[(k + 1) % N]; const cx = q[0] - p[0], cy = q[1] - p[1]; const r = Math.abs(d) < 1e-6 ? f : Math.sin((f * d) / 2) / Math.sin(d / 2), g = (-(1 - f) * d) / 2; const c = Math.cos(g) * r, s = Math.sin(g) * r; return [p[0] + c * cx - s * cy, p[1] + s * cx + c * cy, face[k] + f * d]; };
  const move = (by) => {
    const whole = Math.floor(by), f = by - whole; const out = [];
    for (let k = 0; k < N; k++) {
      const [x, y, t] = slot((((k + whole) % N) + N) % N, f); let w = t - face[k]; const c = Math.cos(w), s = Math.sin(w); const [px, py] = pts[k];
      const tx = x - (c * px - s * py), ty = y - (s * px + c * py); const M = new THREE.Matrix4().makeRotationAxis(axis, w); M.elements[12] = tx * e1.x + ty * e2.x; M.elements[13] = tx * e1.y + ty * e2.y; M.elements[14] = tx * e1.z + ty * e2.z; out.push(M);
    }
    return out;
  };
  return { axis, links, riders, wraps, count: N, pitch, move };
}
