// Two pins that no hole spacing reaches, one of them on an arm that hangs on a single pivot (building a 4-bar): how far to
// swing that arm so the part in hand goes on both. Nothing is moved here; the caller gets the new places.
import * as THREE from 'three';
import { doc, isPartLocked } from './doc.js';
import { getDefSync } from './library.js';
import { connectionGraph, partConn, worldBoxOf, findOverlaps } from './snap.js';
import { PITCH } from './util.js';

const _d = new THREE.Vector3();
const offLine = (p, l) => { _d.subVectors(p, l.p); const t = _d.dot(l.a); return Math.sqrt(Math.max(0, _d.lengthSq() - t * t)); };
const sameLine = (a, b) => Math.abs(a.a.dot(b.a)) > 0.999 && offLine(b.p, a) < 0.8;
const MESHES = /gear|sprocket|rack|chain|tread|pulley|belt|worm/i;

/** Parts that can't move against each other, and the axles between them: { find, nodes: [{ p, a, on: Set of uids }] }. */
function pieces(edges) {
  const up = new Map(); const find = (u) => { while (up.has(u) && up.get(u) !== u) u = up.get(u); return u; }; const union = (a, b) => { a = find(a); b = find(b); if (a !== b) up.set(a, b); return a !== b; };
  const nodes = [], of = new Map();
  for (const e of edges) {
    if ((e.mt === 'S' && e.ft === 'A') || (e.mt === 'W' && e.ft === 'T')) { union(e.male, e.female); continue; }
    const mine = of.get(e.male) || of.set(e.male, []).get(e.male); let n = mine.find((x) => sameLine(x, e)); if (!n) { n = { p: e.p, a: e.a, on: new Set([e.male]) }; mine.push(n); nodes.push(n); } n.on.add(e.female);
  }
  // two pieces on two different axles are one piece
  for (let again = true, k = 0; again && k < 200; k++) {
    again = false; const shared = new Map();
    for (const n of nodes) { const g = [...new Set([...n.on].map(find))]; for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) { const key = g[i] < g[j] ? g[i] + '|' + g[j] : g[j] + '|' + g[i], was = shared.get(key); if (!was) shared.set(key, n); else if (!sameLine(was, n) && union(g[i], g[j])) again = true; } }
  }
  return { find, nodes };
}
/** Everything that goes along when `from` swings about an axle, or null if `keep` would go with it (so it can't swing). */
function hanging({ find, nodes }, axle, from, keep) {
  const by = new Map(); for (const p of doc.parts.values()) { const g = find(p.uid); (by.get(g) || by.set(g, []).get(g)).push(p.uid); }
  const at = new Map(); for (const n of nodes) if (!sameLine(n, axle)) for (const g of new Set([...n.on].map(find))) (at.get(g) || at.set(g, []).get(g)).push(n);
  const seen = new Set([find(from)]), todo = [...seen]; const stop = find(keep);
  while (todo.length) { const g = todo.pop(); if (g === stop) return null; for (const n of at.get(g) || []) for (const u of n.on) { const h = find(u); if (!seen.has(h)) { seen.add(h); todo.push(h); } } }
  return new Set([...seen].flatMap((g) => by.get(g) || []));
}

/**
 * `here` and `there` are the two pins, { uid, p, a }; `gaps` the distances (mm) the part in hand can span.
 * Two arms of the same length on one tower end up parallel when that is possible, else it is the smallest swing that fits.
 * Returns { moves: Map uid -> matrix, turn (rad), gap, n, parallel } or null when nothing hangs loose enough to swing.
 */
export function swingToFit(here, there, gaps) {
  const steps = [...new Set(gaps.map((g) => Math.round(g / PITCH)).filter((k) => k > 0))].filter((k) => gaps.some((g) => Math.abs(g - k * PITCH) < 0.1)); if (!steps.length) return null;
  const W = pieces(connectionGraph()), flat = (p, c, a) => { const v = p.clone().sub(c); return v.addScaledVector(a, -v.dot(a)); }; let best = null;
  for (const [mover, stay, extra] of [[there, here, 0], [here, there, 0.1]]) for (const axle of W.nodes) {
    const a = here.a; if (Math.abs(axle.a.dot(a)) < 0.999) continue;
    const m = flat(mover.p, axle.p, a), s = flat(stay.p, axle.p, a), r = m.length(), D = s.length(); if (r < 3 || D < 3) continue;
    const now = Math.atan2(_d.crossVectors(s, m).dot(a), s.dot(m)); let turn = null, gap = 0;
    for (const k of steps) { const c = (r * r + D * D - (k * PITCH) ** 2) / (2 * r * D); if (Math.abs(c) > 1) continue; for (const w of [Math.acos(c), -Math.acos(c)]) { const t = Math.atan2(Math.sin(w - now), Math.cos(w - now)); if (turn === null || Math.abs(t) < Math.abs(turn)) { turn = t; gap = k * PITCH; } } }
    // the pin that stays is on an arm too: the swing that makes the two arms parallel is the one a 4-bar needs
    let parallel = false; const frame = new Set([...axle.on].map(W.find)), its = new Set(W.nodes.filter((n) => n.on.has(stay.uid)).flatMap((n) => [...n.on].map(W.find)));
    for (const n of W.nodes) {
      if (parallel || Math.abs(n.a.dot(a)) < 0.999 || sameLine(n, stay)) continue; const g = [...n.on].map(W.find); if (!g.some((x) => its.has(x)) || !g.some((x) => frame.has(x))) continue;
      const v = flat(stay.p, n.p, a), k = flat(n.p, axle.p, a).length() / PITCH; if (Math.abs(v.length() - r) > 0.5 || !steps.some((x) => Math.abs(x - k) < 0.01)) continue;
      const t = Math.atan2(_d.crossVectors(m, v).dot(a), m.dot(v)); if (Math.abs(t) <= Math.PI / 4) { turn = t; gap = Math.round(k) * PITCH; parallel = true; }
    }
    if (turn === null || Math.abs(turn) > Math.PI / 3) continue;
    const group = hanging(W, axle, mover.uid, stay.uid); // the arm swings, not the robot it hangs on: the smallest piece that will do, and never the bigger side
    if (!group || group.size > 150 || group.size * 2 > doc.parts.size || (best && (group.size > best.n || (group.size === best.n && Math.abs(turn) + extra >= best.cost))) || [...group].some((u) => isPartLocked(doc.parts.get(u)))) continue;
    // an arm that teeth or a chain hold where it is doesn't swing by itself
    const toothed = (p) => MESHES.test(getDefSync(p.type)?.name || ''); const rest = [...doc.parts.values()].filter((p) => !group.has(p.uid) && toothed(p)).map(worldBoxOf).filter(Boolean);
    if (rest.length && [...group].some((u) => { const p = doc.parts.get(u), b = toothed(p) && worldBoxOf(p); return b && rest.some((o) => o.intersectsBox(b)); })) continue;
    const T = new THREE.Matrix4().makeTranslation(axle.p).multiply(new THREE.Matrix4().makeRotationAxis(a, turn)).multiply(new THREE.Matrix4().makeTranslation(axle.p.clone().negate()));
    const moves = new Map(); let free = true;
    for (const u of group) { const p = doc.parts.get(u), def = getDefSync(p.type), was = new THREE.Matrix4().fromArray(p.m), M = T.clone().multiply(was); moves.set(u, M.toArray()); if (def && free && findOverlaps(def, M, group).length) { const before = new Set([...group, ...findOverlaps(def, was, group, 4, false)]); free = !findOverlaps(def, M, before).length; } if (!free) break; }
    if (free) best = { moves, turn, gap, parallel, n: group.size, cost: Math.abs(turn) + extra };
  }
  return best;
}
