// "Pin it for me": which pins would hold parts that lie flat against each other, and where they go. Nothing is added here.
import * as THREE from 'three';
import { doc, isPartVisible } from './doc.js';
import { getDefSync, byId } from './library.js';
import { connectionGraph, partConn, worldBoxOf, findOverlaps, shaftBore, rotationCandidates, isMotorDef, SLOT } from './snap.js';
import { PITCH } from './util.js';

// by how many layers they hold: VEX's plain connector pins
const NAMES = [[2, '1x1 Connector Pin'], [3, '1x2 Connector Pin'], [4, '2x2 Connector Pin'], [6, '3x3 Connector Pin']]; let types = null;
export const pinTypes = () => (types ||= NAMES.map(([n, name]) => [n, [...byId.values()].find((p) => p.name === name)?.id]).filter(([, id]) => id));
const NOT_PINNED = new Set(['Pins', 'Standoffs', 'Shafts']);
const APART = 9;           // two pins are never closer than this, in mm
const _d = new THREE.Vector3();
const offAxis = (p, o, a) => { _d.subVectors(p, o); const t = _d.dot(a); return Math.sqrt(Math.max(0, _d.lengthSq() - t * t)); };

/** uids: one part (it gets pinned to what it touches) or several (they get pinned to each other).
 *  Returns { pins: [{ type, m, on }], pairs, had, single, aligned }: `pairs` how many pairs of parts now hold, `had` how
 *  many already did, `single` how many hang on one pin and can still turn, `turns` how many were left alone because they
 *  turn on a shaft or a single pin (an arm on a tower): only picking just those two pins them. `aligned` false when no
 *  holes line up at all. */
export function planPins(uids) {
  const chosen = new Set(uids), one = chosen.size === 1, two = chosen.size === 2, edges = connectionGraph(), taken = new Set(), onShaft = new Set();
  for (const e of edges) { taken.add(e.female + '|' + e.fi); if (e.mt === 'S') onShaft.add(e.female); }
  // ---- the holes that count ----
  const boxes = [...chosen].map((u) => doc.parts.get(u) && worldBoxOf(doc.parts.get(u))).filter(Boolean).map((b) => b.clone().expandByScalar(8));
  const holes = [], cells = new Map(), CS = 5, cell = (p) => [Math.round(p.x / CS), Math.round(p.y / CS), Math.round(p.z / CS)];
  for (const p of doc.parts.values()) {
    const def = getDefSync(p.type); if (!def || NOT_PINNED.has(def.cat) || !(chosen.has(p.uid) || (one && isPartVisible(p)))) continue;
    const b = worldBoxOf(p); if (!b || !boxes.some((x) => x.intersectsBox(b))) continue;
    for (const c of partConn(p)) { const own = def.conn[c.i]; if (c.t !== 'H' || own.r) continue; const h = { ...c, th: own.th || SLOT, free: !taken.has(p.uid + '|' + c.i) }; holes.push(h); const k = cell(c.p).join(); (cells.get(k) || cells.set(k, []).get(k)).push(h); }
  }
  const beside = (h, dir) => { // the hole that lies face to face with this one
    const at = h.p.clone().addScaledVector(h.a, dir * SLOT), [x, y, z] = cell(at); let best = null, bd = 1.2;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) for (const o of cells.get([x + i, y + j, z + k].join()) || []) {
      if (o.uid === h.uid || Math.abs(o.a.dot(h.a)) < 0.999 || offAxis(o.p, h.p, h.a) > 0.4) continue;
      const d = Math.abs(_d.subVectors(o.p, h.p).dot(h.a) * dir - (h.th + o.th) / 2); if (d < bd) { bd = d; best = o; }
    }
    return best;
  };
  // ---- stacks: holes in a row, one behind the other ----
  const stacks = [], seen = new Set();
  for (const h of holes) {
    if (!chosen.has(h.uid) || seen.has(h)) continue;
    const row = [h]; const grow = (dir) => { for (let g = h; ;) { const n = beside(g, g.a.dot(h.a) * dir > 0 ? 1 : -1); if (!n || row.includes(n)) return; if (dir > 0) row.push(n); else row.unshift(n); if (one || row.length > 8) return; g = n; } };
    grow(1); grow(-1); for (const x of row) if (!one || x === h) seen.add(x); if (row.length > 1) stacks.push({ row, a: h.a, p: h.p, h });
  }
  const out = { pins: [], pairs: 0, had: 0, single: 0, turns: 0, left: [], aligned: stacks.length > 0 }; if (!stacks.length) return out;
  // ---- how each pair of parts is held already ----
  const key = (a, b) => (a < b ? a + '|' + b : b + '|' + a), held = new Map(), links = new Map(), males = new Map();
  const add = (map, a, b, p, ax) => { const l = map.get(key(a, b)) || map.set(key(a, b), []).get(key(a, b)); if (!l.some((q) => offAxis(q, p, ax) < 1)) l.push(p.clone()); }, hold = (a, b, p, ax) => add(held, a, b, p, ax);
  for (const e of edges) (males.get(e.male) || males.set(e.male, []).get(e.male)).push(e);
  for (const l of males.values()) for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) if (l[i].female !== l[j].female && Math.abs(l[i].a.dot(l[j].a)) > 0.99 && offAxis(l[j].p, l[i].p, l[i].a) < 1) {
    add(links, l[i].female, l[j].female, l[i].p, l[i].a); if (l[i].mt === 'P' && l[j].mt === 'P') hold(l[i].female, l[j].female, l[i].p, l[i].a); // a shaft lines parts up but holds nothing
  }
  // ---- what has to keep turning: two parts with a single axle or pin between them, unless other parts already make them one piece ----
  const up = new Map(), root = (u) => { while (up.has(u)) u = up.get(u); return u; }; for (const [k, l] of links) if (l.length > 1) { const [a, b] = k.split('|').map(root); if (a !== b) up.set(a, b); }
  const def = (u) => getDefSync(doc.parts.get(u).type), spins = (u) => onShaft.has(u) && !!shaftBore(def(u));
  let second = false; /** second: nothing else to pin, so a part on one pin gets its second one */
  const left = new Set(), turning = (a, b) => {
    if (two || isMotorDef(def(a)) || isMotorDef(def(b)) || root(a) === root(b)) return false;
    if (spins(a) || spins(b)) return true; const n = links.get(key(a, b))?.length || 0; return n > 0 && !(second && (held.get(key(a, b))?.length || 0) > 0);
  };
  const pairs = new Map();
  for (const s of stacks) for (let i = 0; i + 1 < s.row.length; i++) { const [a, b] = [s.row[i], s.row[i + 1]], k = key(a.uid, b.uid); (pairs.get(k) || pairs.set(k, { k, a: a.uid, b: b.uid, at: [] }).get(k)).at.push({ s, i, p: a.p, free: a.free && b.free }); }
  const placed = []; const near = (p, a) => placed.some((q) => offAxis(q, p, a) < APART);
  const frozen = new Map(), stays = (a, b) => { const k = key(a, b); if (!frozen.has(k)) frozen.set(k, turning(a, b)); return frozen.get(k); }; // decided before any pin goes in
  const ok = (row, i, lo, hi) => { if (!row[i].free) return false; for (let j = lo; j <= hi; j++) if (row[j].uid !== row[i].uid && stays(row[i].uid, row[j].uid)) return false; return true; };
  const put = (at) => {
    // the free layers either side of this joint
    const { row } = at.s; let lo = at.i, hi = at.i + 1; while (lo > 0 && ok(row, lo - 1, lo, hi) && hi - lo < 5) lo--; while (hi + 1 < row.length && ok(row, hi + 1, lo, hi) && hi - lo < 5) hi++;
    for (const [f, t] of [[lo, hi], [at.i, at.i + 1]]) {
      const layers = row.slice(f, t + 1), n = layers.length;
      for (const [slots, type] of pinTypes()) {
        if (slots < n) continue; const pin = getDefSync(type); if (!pin) continue;
        const own = pin.conn.filter((c) => c.t === 'P').sort((x, y) => x.pv.dot(pin.conn[0].av) - y.pv.dot(pin.conn[0].av)), Rt = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(new THREE.Matrix4().fromArray(doc.parts.get(layers[0].uid).m)));
        for (const flip of [1, -1]) for (let skip = 0; skip + n <= own.length; skip++) {
          const D = at.s.a.clone().multiplyScalar(flip), R = rotationCandidates(Rt, own[0].av, D)[0], use = (flip > 0 ? own : [...own].reverse()).slice(skip, skip + n);
          // a full-thickness layer says how deep the pin goes
          const ref = Math.max(0, layers.findIndex((l) => Math.abs(l.th - SLOT) < 0.3)), pos = layers[ref].p.clone().sub(use[ref].pv.clone().applyQuaternion(R)), M = new THREE.Matrix4().compose(pos, R, new THREE.Vector3(1, 1, 1));
          if (!layers.every((l, i) => { const q = use[i].pv.clone().applyMatrix4(M); return offAxis(l.p, q, l.a) < 0.4 && Math.abs(_d.subVectors(l.p, q).dot(l.a)) < SLOT / 2 + 0.3; })) continue;
          if (findOverlaps(pin, M, null).length) continue;
          placed.push(at.p); out.pins.push({ type, m: M.toArray(), on: layers.map((l) => l.uid) });
          for (let i = 0; i + 1 < n; i++) hold(layers[i].uid, layers[i + 1].uid, at.p, at.s.a);
          for (const l of layers) l.free = false; return true;
        }
      }
    }
    return false;
  };
  // the pairs with the fewest holes to choose from go first; a pin through three beams holds two pairs at once
  const start = new Map([...held].map(([k, l]) => [k, l.length])), todo = [...pairs.values()].sort((x, y) => x.at.length - y.at.length);
  for (const s of stacks) for (const x of s.row) for (const y of s.row) if (x.uid < y.uid) stays(x.uid, y.uid);
  const join = (P) => {
    if (stays(P.a, P.b)) { left.add(P.k); return; }
    const already = start.get(P.k) || 0, pts = P.at.map((x) => x.p), mid = pts.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(pts.length), ax = P.at[0].s.a;
    // the long way of the overlap, and the way across
    let far = pts[0]; for (const p of pts) if (p.distanceTo(mid) > far.distanceTo(mid)) far = p;
    const rowDir = new THREE.Vector3(1, 0, 0).transformDirection(new THREE.Matrix4().fromArray(doc.parts.get(P.a).m)), alt = rowDir.clone().cross(ax).normalize(), reach = (v) => { const t = pts.map((p) => p.dot(v)); return Math.max(...t) - Math.min(...t); };
    let u = Math.abs(rowDir.dot(ax)) < 0.1 && (reach(rowDir) > 1 || reach(alt) > 1) ? (reach(rowDir) >= reach(alt) ? rowDir : alt) : far.clone().sub(mid).normalize(); if (!(u.lengthSq() > 0.5)) u = alt; const v = u.clone().cross(ax).normalize(), L = reach(u), W = reach(v);
    const spots = W < PITCH * 0.9 ? [[1, 0], [-1, 0]] : L > PITCH * 2.5 ? [[1, 1], [-1, -1], [1, -1], [-1, 1]] : [[1, 1], [-1, -1]]; if (L > PITCH * 8) spots.push([0, 0]);
    const goal = Math.min(spots.length, pts.length), score = (p, [a, b]) => { _d.subVectors(p, mid); const x = _d.dot(u), y = _d.dot(v); return a || b ? -(x * a + y * b * 1.01) : Math.hypot(x, y); };
    for (const s of spots) {
      const now = held.get(P.k) || []; if (now.length >= goal) break;
      const best = [...P.at].sort((x, y) => score(x.p, s) - score(y.p, s)); if (now.some((q) => offAxis(q, best[0].p, ax) < PITCH * 1.05)) continue; // that corner is held already
      let n = 0; for (const c of best) { if (!c.s.row[c.i].free || !c.s.row[c.i + 1].free || near(c.p, ax)) continue; if (put(c) || ++n > 10) break; }
    }
    // still on one pin (its corner was blocked, or a longer pin took it): the free hole furthest from that pin
    if (pts.length > 1 && (held.get(P.k)?.length || 0) < 2) {
      const q = held.get(P.k)?.[0], rest = P.at.filter((c) => c.s.row[c.i].free && c.s.row[c.i + 1].free).map((c) => ({ c, d: q ? offAxis(c.p, q, ax) : c.p.distanceTo(mid) })).sort((x, y) => y.d - x.d);
      for (const { c } of rest) { if ((held.get(P.k)?.length || 0) >= 2) break; if (!near(c.p, ax) && !(q && offAxis(c.p, q, ax) < APART)) put(c); }
    }
    const now = held.get(P.k)?.length || 0; if (now > already) out.pairs++; else if (already) out.had++; if (now === 1) out.single++;
  };
  todo.forEach(join);
  // a part that hangs on one pin and nothing else is half fixed, not a joint of a linkage: it gets its second pin
  if (one && !out.pins.length && left.size && [...links.keys()].filter((k) => k.split('|').includes([...chosen][0])).length === 1) { second = true; frozen.clear(); left.clear(); for (const s of stacks) for (const x of s.row) for (const y of s.row) if (x.uid < y.uid) stays(x.uid, y.uid); out.had = out.single = 0; todo.forEach(join); }
  out.turns = left.size; out.left = [...left].map((k) => k.split('|')); return out;
}
