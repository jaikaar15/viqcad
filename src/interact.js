// Mouse/keyboard interaction: selection, picking parts up and snapping them in, dragging, gizmo, shortcuts.
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { vp, pickPart, pickGround, pickField, fieldRestZ, project, syncScene, materialsFor, defaultColorFor, applyLook, updateOutline, fitView, setOrtho, setIsolate, isolateSet, rayFrom, worldBox, markInteractive } from './viewport.js';
import { doc, bandsOn, addBands, checkpoint, addPart, removeParts, emit, undo, redo, isPartLocked, isPartVisible } from './doc.js';
import { loadDef, getDefSync, byId } from './library.js';
import { solveSnap, fitTypes, findOverlaps, collidesGroup, nearestConn, grabOf, holeUnder, connectedComponent, connectionGraph, partConn, worldBoxOf, joinsAt, otherPin } from './snap.js';
import { swingToFit } from './swing.js';
import { HALF, PITCH, count, modKey, optKey, isMac, quatAngle } from './util.js';
import { toast, setHint, setHintNote, openMenu, closeMenu } from './ui-core.js';

export const app = {
  mode: 'idle', // idle | place | drag | gizmo
  settings: { magnet: true, step: PITCH, angle: 15, gizmo: 'translate', units: 'mm' },
  clipboard: null,
  listeners: new Set(),
  contextMenuItems: null, // set by ui.js: (uid|null) => items
};
export function onApp(fn) { app.listeners.add(fn); }
function appEmit(r) { for (const f of app.listeners) f(r); }

// ---------------- selection ----------------
export function select(uids, additive = false) {
  if (!additive) vp.selected.clear();
  for (const u of uids) vp.selected.add(u);
  afterSelection();
}
export function toggleSelect(u) { if (vp.selected.has(u)) vp.selected.delete(u); else vp.selected.add(u); afterSelection(); }
export function clearSelection() { if (!vp.selected.size) return; vp.selected.clear(); afterSelection(); }
function afterSelection() {
  for (const u of [...vp.selected]) if (!doc.parts.has(u)) vp.selected.delete(u);
  updateOutline(); attachGizmo(); appEmit('selection');
}
export const selectedParts = () => [...vp.selected].map((u) => doc.parts.get(u)).filter(Boolean);

// ---------------- ghost (placement) ----------------
let place = null; // {items:[{type,color,def,rel}], q, grabConn, slide, ghost:Group, M, valid, keep, fromDrag, snapped}
// unit ring, scaled per hole; white so each ring's own colour shows as it is (instance colours multiply the material's)
const ringGeo = new THREE.TorusGeometry(1, 0.2, 8, 32);
const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false });
let rings = null, ringShown = null; // ringShown: {list, hot} so the rings can be resized when the view zooms

// The part a snap will plug into glows amber while placing or dragging.
function setSnapTarget(uid) {
  uid = uid || null;
  if (vp.snapTarget === uid) return;
  const old = vp.snapTarget; vp.snapTarget = uid;
  for (const x of [old, uid]) if (x) { const m = vp.meshes.get(x), p = doc.parts.get(x); if (m && p) applyLook(m, p); }
  vp.needsRender = true;
}

let picking = 0; // goes up whenever something else is picked, or picking is called off
/** Hand the pointer these parts to place. False if they were still loading when something else was picked, or Esc pressed. */
export async function startPlacement(items, opts = {}) {
  cancelPlacement();
  const turn = picking, mode = app.mode;
  const defs = await Promise.all(items.map((it) => loadDef(it.type)));
  if (turn !== picking || app.mode !== mode) return false;
  const ghost = new THREE.Group();
  items.forEach((it, i) => {
    it.def = defs[i];
    it.rel = it.rel || new THREE.Matrix4();
    const mesh = new THREE.Mesh(it.def.geom, materialsFor(it.def, it.color ?? defaultColorFor(it.type), 'g'));
    mesh.matrixAutoUpdate = false; mesh.matrix.copy(it.rel); mesh.castShadow = true; mesh.renderOrder = 2;
    ghost.add(mesh);
  });
  ghost.matrixAutoUpdate = false; ghost.visible = false;
  vp.ghostGroup.add(ghost);
  const a = items[0].def;
  place = {
    items, q: opts.q ? opts.q.clone() : new THREE.Quaternion(), grabConn: opts.grabConn ?? grabOf(a, opts.grabLocal || a.center), chosen: false,
    slide: 0, ghost, M: new THREE.Matrix4(), valid: true, keep: false, bands: opts.bands || [], label: opts.label || 'Add part', fromLibrary: !!opts.fromLibrary,
  };
  app.mode = 'place'; detachGizmo(); // the arrows of a part picked earlier would take the click
  setHint(`<b>${items.length > 1 ? items.length + ' parts' : (byId.get(items[0].type)?.name || items[0].type)}</b> — click to place · <kbd>R</kbd> or <kbd>Shift</kbd>+scroll turn · <kbd>F</kbd> flip · <kbd>Tab</kbd> other hole · hold <kbd>${optKey}</kbd> to place freely, even inside other parts`, [
    { label: '↺', title: 'Turn left (Shift+R)', run: () => turnPlacing(-1) }, { label: '↻', title: 'Turn right (R)', run: () => turnPlacing(1) },
    { label: 'Flip', title: 'Flip over (F)', run: () => flipPlacing() }, { label: 'Cancel', run: cancelPlacement }]);
  const at = opts.event || overEv; // the pointer may have been waiting over the robot while a part loaded
  if (at) updatePlacement(at);
  appEmit('mode');
  return true;
}
export function cancelPlacement() {
  picking++;
  if (!place) return;
  vp.ghostGroup.remove(place.ghost); place = null; clearRings(); setSnapTarget(null); cancelAnimationFrame(moveRaf); moveRaf = 0;
  app.mode = 'idle'; setHint(null); attachGizmo(); vp.needsRender = true; appEmit('mode');
}
function setGhostLook(valid) {
  place.ghost.children.forEach((m, i) => {
    const it = place.items[i]; const k = valid ? 'g' : 'r';
    if (m.userData.k !== k) { m.material = materialsFor(it.def, it.color ?? defaultColorFor(it.type), k); m.userData.k = k; }
  });
}

let lastEv = null, overEv = null; // overEv: the latest move, while the pointer is over the 3D view
// pointer moves arrive faster than frames: do the snap search once per frame, for the latest position
let moveRaf = 0, pendingMove = null;
function queueMove(ev, fn) {
  pendingMove = { ev, fn };
  if (!moveRaf) moveRaf = requestAnimationFrame(() => { moveRaf = 0; const m = pendingMove; pendingMove = null; if (m) m.fn(m.ev); });
}
function updatePlacement(ev) {
  lastEv = ev;
  if (!place) return;
  markInteractive();
  const none = new Set();
  const res = holdAtContact(place, computePose(ev, place.items, place.q, place.grabConn, place.slide, none, ev.altKey, place.turned, ev.altKey, null, place.chosen), place.items, none, ev.altKey);
  place.M.copy(res.M); place.valid = res.valid; place.snap = res.snap;
  setSnapTarget(res.snap && res.snap.tc ? res.snap.tc.uid : null);
  place.ghost.matrix.copy(res.M); place.ghost.matrixWorldNeedsUpdate = true; place.ghost.visible = true;
  setGhostLook(res.valid);
  tellJoined(place, res, place.items, none);
  showRings(res.hit, place.items[0].def.conn[place.grabConn]?.t, res.snap, null, place.joined);
  vp.needsRender = true;
}

// Say how many pins the parts in hand are on, and when a beam reaches only one of two, why
function tellJoined(st, res, items, exclude) {
  st.swing = null; const on = (st.joined = res.snap && res.valid ? joinsAt(items, res.M, exclude) : []), n = on.length; let text = '', tone = '';
  if (n > 1) {
    const pins = on.filter((j) => j.t === 'P').length, holes = on.filter((j) => j.t === 'H').length;
    text = holes === n ? `${n} pins go in` : `On ${n} ${pins + holes === n ? 'pins' : pins + holes ? 'pins and shafts' : 'shafts'}`; tone = 'good';
  } else if (n === 1 && items.length === 1 && !st.turned && !st.chosen && res.snap.tc) {
    const o = otherPin(items[0].def, res.snap.tc, exclude, occupied(exclude));
    if (o) {
      const away = o.gap / PITCH, whole = Math.abs(away - Math.round(away)) < 0.04; tone = 'warn';
      const s = st === place && (!whole || o.gap > o.reach + 0.5) ? swingFor(res.snap.tc, o) : null; st.swing = s;
      text = s ? `On 1 pin. The other pin is ${+away.toFixed(1)} holes away. Press S to swing ${s.here ? 'this' : 'that'} arm ${Math.max(1, Math.round(Math.abs(s.turn) * 180 / Math.PI))}°${s.parallel ? ': the arms end up parallel and it goes on both.' : ' so it goes on both.'}`
        : !whole ? `On 1 pin. The other pin is ${away.toFixed(1)} holes away, so no straight beam fits both.`
        : o.gap > o.reach + 0.5 ? `On 1 pin. The other pin is ${Math.round(away)} holes away: a 1x${Math.round(away) + 1} or longer reaches both.`
          : 'On 1 pin. It can\'t reach the other one here: something is in the way, or it has no hole there.';
    }
  }
  setHintNote(text, tone);
}

// the arm to swing so the part in hand reaches both pins, worked out once for each pair of pins
let swung = null; // { key, fit }
function swingFor(tc, o) {
  let key = tc.uid + tc.i + o.uid + o.i + o.reach; for (const p of doc.parts.values()) key += '|' + p.m[12].toFixed(2) + p.m[14].toFixed(2) + p.m[0].toFixed(3);
  if (swung?.key !== key) { const c = partConn(doc.parts.get(o.uid)).find((x) => x.i === o.i), fit = swingToFit(tc, c, o.gaps); swung = { key, fit: fit && { ...fit, here: fit.moves.has(tc.uid) } }; }
  return swung.fit;
}
function swingArm() {
  const s = place?.swing; if (!s) return;
  const at = doc.parts.get(place.snap.tc.uid), c = partConn(at).find((x) => x.i === place.snap.tc.i).p.clone();
  checkpoint('Swing the arm'); for (const [u, m] of s.moves) doc.parts.get(u).m = m;
  syncScene(); emit('edit'); occupiedCache = null; swung = null; place.lastOk = null;
  // the pin under the pointer may have moved: stay on it
  const n = partConn(at).find((x) => x.i === place.snap.tc.i).p, a = project(c), b = project(n);
  const e = { clientX: lastEv.clientX + b.x - a.x, clientY: lastEv.clientY + b.y - a.y, altKey: false, shiftKey: false };
  updatePlacement(s.here ? e : lastEv);
}

// Near the horizon the pointer meets the floor kilometres away. Nothing is put farther out than this, in mm, unless it is there already.
const YARD = 4000;
const within = (p, was = 0) => (p.length() > Math.max(YARD, was) ? p.setLength(Math.max(YARD, was)) : p);

// Compute where a rigid group (items[0] is the anchor) goes for the cursor.
// keepTurn: the user has turned the part themselves, so a snap keeps that orientation as far as the hole allows
// overlapOk: Option is held, so the parts may go inside other parts. noCollide: parts it may overlap anyway (it was
// already inside them when the move began).
function computePose(ev, items, q, grabConn, slide, exclude, free, keepTurn = false, overlapOk = false, noCollide = null, chosen = false) {
  const anchor = items[0].def;
  const others = items.slice(1).map((it) => ({ def: it.def, rel: it.rel }));
  let hit = pickPart(ev, exclude);
  if (app.settings.magnet && !free) hit = holeUnder(rayFrom(ev).ray, anchor, exclude, hit ? hit.distance : Infinity) || hit;
  const cursor = { x: ev.clientX, y: ev.clientY };
  const fits = (M) => overlapOk || !groupHits(items, M, hitSet(exclude, noCollide));
  if (hit && app.settings.magnet && !free) {
    const res = solveSnap({ anchor: { def: anchor, q0: q, grabConn }, hit, screen: project, cursor, exclude, others, slide, keepTurn, noCollide, chosen, eye: rayFrom(ev).ray.direction.clone().negate() });
    if (res) return { M: res.M, valid: res.valid, snap: res, hit };
  }
  const R = new THREE.Matrix4().makeRotationFromQuaternion(q);
  const grabLocal = anchor.conn[grabConn] ? anchor.conn[grabConn].pv : anchor.center;
  // world-space box of the group in this orientation (relative to the anchor origin)
  const gbox = new THREE.Box3();
  for (const it of items) gbox.union(it.def.box.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(R, it.rel)));
  if (hit) {
    // rest on the surface under the cursor, grab point on the surface
    const n = hit.normal.clone();
    const g = grabLocal.clone().applyMatrix4(R);
    // push out along the normal until the group's box clears the hit point
    const ext = Math.max(...[0, 1, 2].map((k) => (n.getComponent(k) >= 0 ? -gbox.min.getComponent(k) + g.getComponent(k) : gbox.max.getComponent(k) - g.getComponent(k)) * Math.abs(n.getComponent(k))));
    const pos = hit.point.clone().addScaledVector(n, Math.max(0, ext)).sub(g);
    const M = new THREE.Matrix4().compose(pos, q, new THREE.Vector3(1, 1, 1));
    return { M, valid: fits(M), hit };
  }
  const fh = pickField(ev);
  const gp = fh ? fh.point : pickGround(ev, 0);
  if (!gp) return { M: (place || drag)?.M.clone() ?? new THREE.Matrix4(), valid: true };
  within(gp);
  const g = grabLocal.clone().applyMatrix4(R);
  const st = free ? 0.5 : HALF;
  const x = Math.round((gp.x) / st) * st, y = Math.round((gp.y) / st) * st;
  const pos = new THREE.Vector3(x - g.x, y - g.y, 0);
  // on the field the part rests on the highest surface under its footprint (not where the ray met a riser's side)
  let restZ = 0;
  if (fh) {
    const x0 = pos.x + gbox.min.x + 1, x1 = pos.x + gbox.max.x - 1, y0 = pos.y + gbox.min.y + 1, y1 = pos.y + gbox.max.y - 1;
    restZ = fieldRestZ([[x0, y0], [x1, y0], [x0, y1], [x1, y1], [(x0 + x1) / 2, (y0 + y1) / 2]]);
  }
  pos.z = restZ - gbox.min.z;
  const M = new THREE.Matrix4().compose(pos, q, new THREE.Vector3(1, 1, 1));
  return { M, valid: fits(M), ground: true, step: st };
}

// ---------------- collisions ----------------
// Moving parts stop against other parts instead of going into them. Holding Option lets them pass through.
const hitSet = (exclude, noCollide) => (noCollide && noCollide.size ? new Set([...exclude, ...noCollide]) : exclude);
function groupHits(items, M, exclude) {
  return collidesGroup(items[0].def, M, items.slice(1).map((it) => ({ def: it.def, rel: it.rel })), exclude);
}
const _hp = new THREE.Vector3(), _hq = new THREE.Quaternion(), _hs = new THREE.Vector3();
// the first part (outside `exclude`) that the group would go into at pose M, or null
function blockerOf(items, M, exclude) {
  for (const it of items) {
    const W = it.rel ? new THREE.Matrix4().multiplyMatrices(M, it.rel) : M;
    const h = findOverlaps(it.def, W, exclude, 1);
    if (h.length) return h[0];
  }
  return null;
}
const partName = (uid) => { const p = doc.parts.get(uid); return (p && byId.get(p.type)?.name) || 'another part'; };
// Once per move: say what stopped it, and how to go through
function tellBlocked(st, uid) {
  if (st.toldBlock || !uid) return;
  st.toldBlock = true;
  toast(`Stopped against the ${partName(uid)}. Hold ${optKey} to move through other parts.`, 'info', 3200);
}
// A pose that would go into another part is not taken: the parts stay at the last pose that fitted. Sliding freely
// (not plugged into a hole) the path there is checked too, so a quick move can't jump through a part: they go as far
// toward the pointer as they can, then slide along what's in the way, one axis at a time, so they can be steered
// around it. With nowhere that fitted yet, the pose shows red where it is. overlapOk: Option is held.
function holdAtContact(st, res, items, exclude, overlapOk = false) {
  const last = st.lastOk;
  const keep = () => { st.lastOk = { M: res.M.clone(), free: !res.snap }; return res; };
  if (overlapOk || !last) return res.valid ? keep() : res;
  const q1 = new THREE.Quaternion(), p1 = new THREE.Vector3(); res.M.decompose(p1, q1, _hs);
  last.M.decompose(_hp, _hq, _hs);
  const sliding = !res.snap && last.free && quatAngle(_hq, q1) < 0.01;
  if (res.valid && !sliding) return keep();
  const ex = hitSet(exclude, st.noCollide);
  if (groupHits(items, last.M, ex)) { if (res.valid) return keep(); st.lastOk = null; return res; }
  let M = last.M.clone();
  if (sliding) {
    const p0 = _hp.clone(); const step = res.step || 0.5;
    const free = (p) => { const Mk = new THREE.Matrix4().compose(p, q1, new THREE.Vector3(1, 1, 1)); return groupHits(items, Mk, ex) ? null : Mk; };
    // from `from` toward `to` in small steps (on the move grid), stopping at the first contact
    const advance = (from, to) => {
      const n = Math.min(24, Math.ceil(from.distanceTo(to) / step)); let at = from;
      for (let k = 1; k <= n; k++) {
        const p = from.clone().lerp(to, k / n);
        if (res.step) for (const c of ['x', 'y', 'z']) p[c] = p0[c] + Math.round((p[c] - p0[c]) / res.step) * res.step;
        const Mk = free(p); if (!Mk) break;
        at = p; M = Mk;
      }
      return at;
    };
    let cur = advance(p0, p1);
    if (res.valid && cur.distanceTo(p1) < 1e-6) return keep();   // the way there is clear
    // then slide: what's left of the move, one axis at a time, the longest first; a second pass goes on once it's past
    for (let pass = 0; pass < 2; pass++) {
      const before = cur.clone();
      const left = ['x', 'y', 'z'].map((c) => [c, p1[c] - cur[c]]).filter(([, d]) => Math.abs(d) >= step / 2).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
      for (const [c] of left) { const to = cur.clone(); to[c] = p1[c]; cur = advance(cur, to); }
      if (cur.distanceTo(before) < 1e-6) break;
    }
  }
  st.lastOk = { M: M.clone(), free: last.free };
  // name what's in the way: at the pointer's pose, or (when that pose is clear, past it) a little beyond where it stopped
  let blocker = res.valid ? null : blockerOf(items, res.M, ex);
  if (!blocker) {
    const pa = new THREE.Vector3().setFromMatrixPosition(M), dir = p1.clone().sub(pa);
    if (dir.lengthSq() > 1e-9) blocker = blockerOf(items, new THREE.Matrix4().compose(pa.addScaledVector(dir.normalize(), (res.step || 0.5) * 1.5), q1, new THREE.Vector3(1, 1, 1)), ex);
  }
  tellBlocked(st, blocker);
  return { ...res, M, valid: true, snap: null, blocked: true };
}
// Option held or let go without moving the pointer: show the change at once
function optionChanged(down) {
  if (!lastEv || !(place || drag)) return;
  const e = { clientX: lastEv.clientX, clientY: lastEv.clientY, altKey: down, shiftKey: lastEv.shiftKey, metaKey: lastEv.metaKey, ctrlKey: lastEv.ctrlKey, button: lastEv.button, buttons: lastEv.buttons };
  if (place) updatePlacement(e); else updateDrag(e);
}
let optionDown = false;

// Hole markers while placing: only the few free connectors the grabbed one can plug into, near the cursor and on
// the side facing you. Holes that already have a pin in them (and pin ends already in a hole) are left out.
const RING_RADIUS = 32, RING_MAX = 12, RING_CAP = 64;
let occupiedCache = null; // {key, set}
function occupied(exclude) {
  // cache by the model's shape (parts and where they are) and by what is moving
  let key = doc.parts.size + ':' + [...(exclude || [])].join(',');
  for (const p of doc.parts.values()) key += '|' + p.m[12].toFixed(2) + ',' + p.m[13].toFixed(2) + ',' + p.m[14].toFixed(2);
  if (occupiedCache && occupiedCache.key === key) return occupiedCache.set;
  const set = new Set();
  for (const e of connectionGraph()) {
    if (exclude && (exclude.has(e.male) || exclude.has(e.female))) continue;
    set.add(e.male + '|' + e.mi); set.add(e.female + '|' + e.fi);
  }
  occupiedCache = { key, set };
  return set;
}
const _rm = new THREE.Matrix4(), _rq = new THREE.Quaternion(), _rz = new THREE.Vector3(0, 0, 1), _rs = new THREE.Vector3(), _rc = new THREE.Color();
function clearRings() { ringShown = null; if (rings) { rings.count = 0; rings.visible = false; vp.needsRender = true; } }
// Rings are the size of the hole they mark, kept between a small and a modest size on screen: readable from far
// away, never big blobs close up.
const RING_PX_MIN = 4.5, RING_PX_MAX = 13, HOLE_R = 2.4;
const _up = new THREE.Vector3();
function pxPerMm(p) {
  _up.setFromMatrixColumn(vp.camera.matrixWorld, 1).normalize();
  const a = project(p), b = project(_up.add(p));
  return Math.hypot(a.x - b.x, a.y - b.y) || 1;
}
function layoutRings() {
  if (!rings || !ringShown) return;
  const { list, hot } = ringShown;
  rings.count = Math.min(RING_CAP, list.length); rings.visible = rings.count > 0;
  for (let i = 0; i < rings.count; i++) {
    const c = list[i];
    const isHot = hot.some((h) => c.p.distanceTo(h.p) < 0.7);
    const k = pxPerMm(c.p);
    let px = (c.r || HOLE_R) * k;
    px = Math.max(RING_PX_MIN, c.r ? px : Math.min(RING_PX_MAX, px)) * (isHot ? 1.3 : 1);
    const r = px / k;
    _rq.setFromUnitVectors(_rz, c.a);
    rings.setMatrixAt(i, _rm.compose(c.p, _rq, _rs.set(r, r, r)));
    rings.setColorAt(i, _rc.set(isHot ? 0xffb020 : 0x45c8ff));
  }
  rings.instanceMatrix.needsUpdate = true; if (rings.instanceColor) rings.instanceColor.needsUpdate = true;
  vp.needsRender = true;
}
function showRings(hit, mt, snap, exclude, joined = []) {
  if (!hit || !mt || !app.settings.magnet) { clearRings(); return; }
  const fits = fitTypes(mt);
  const used = occupied(exclude);
  const camPos = vp.camera.position;
  const hitDist = camPos.distanceTo(hit.point);
  const list = [];
  for (const p of doc.parts.values()) {
    if (exclude && exclude.has(p.uid)) continue;
    const b = worldBoxOf(p); if (!b || b.distanceToPoint(hit.point) > RING_RADIUS || !isPartVisible(p)) continue;
    for (const c of partConn(p)) {
      if (!fits.includes(c.t) || used.has(p.uid + '|' + c.i)) continue;
      const d = c.p.distanceTo(hit.point);
      if (d > RING_RADIUS) continue;
      if (camPos.distanceTo(c.p) > hitDist + 14) continue; // round the back of the part
      list.push({ c, d });
    }
  }
  list.sort((a, b) => a.d - b.d);
  const shown = list.slice(0, RING_MAX).map((x) => x.c);
  const hotC = snap && snap.tc;
  const hots = [...(hotC ? [hotC] : []), ...joined.filter((j) => !hotC || j.p.distanceTo(hotC.p) > 0.7).slice(0, 40)];
  for (const h of hots) if (!shown.some((c) => c.p.distanceTo(h.p) < 0.7)) shown.push(h);
  if (!shown.length) { clearRings(); return; }
  if (!rings) { rings = new THREE.InstancedMesh(ringGeo, ringMat, RING_CAP); rings.renderOrder = 10; rings.frustumCulled = false; vp.overlay.add(rings); }
  ringShown = { list: shown, hot: hots };
  layoutRings();
}

/** Put the part in hand down where the mouse was let go (dragged in from the parts panel). */
export function dropPlacement(ev) {
  if (!place) return;
  pendingMove = null; updatePlacement(ev); commitPlacement(ev.shiftKey);
}
function commitPlacement(shift) {
  if (!place) return;
  if (pendingMove) { const m = pendingMove; pendingMove = null; cancelAnimationFrame(moveRaf); moveRaf = 0; m.fn(m.ev); } // place where the click was
  if (!place.valid) { toast('That spot is taken — parts can\'t pass through each other', 'warn'); return; }
  checkpoint(place.label);
  const added = [], now = new Map(), laid = place.items.length === 1 && place.snap?.tc && !place.joined?.length && place.snap.tc.t === 'H' && place.items[0].def.conn.includes(place.snap.mc) && place.snap.mc.t === 'H';
  for (const it of place.items) {
    const M = new THREE.Matrix4().multiplyMatrices(place.M, it.rel);
    const p = addPart(it.type, M, { color: it.color ?? null, folder: it.folder ?? null });
    added.push(p.uid); if (it.was) now.set(it.was, p.uid);
  }
  addBands(place.bands, now);
  syncScene(); emit('edit');
  select(added);
  occupiedCache = null;
  if (!shift) { cancelPlacement(); if (laid) appEmit('laid'); } // laid flat against another part, with no pin in it yet
  else { place.valid = false; place.lastOk = null; if (lastEv) updatePlacement(lastEv); }
}

// Turning while placing or dragging. Snapped to a pin or hole, turns go round that connector's axis (the part rolls
// on its pin) in 45° steps for the scroll wheel and 90° for R; off the model they go round the vertical axis in the
// toolbar's angle step. If the turn can't happen there (the part would hit something), say so instead of silently
// putting it back.
function poseQuat(M) { const q = new THREE.Quaternion(); M.decompose(new THREE.Vector3(), q, new THREE.Vector3()); return q; }
function turnAxisOf(st) { return st.snap && st.snap.tc ? st.snap.tc.a.clone() : new THREE.Vector3(0, 0, 1); }
function applyTurn(st, q, redo, what) {
  const before = poseQuat(st.M);
  st.q = q; st.turned = true;
  redo();
  const after = poseQuat(st.M);
  if (quatAngle(after, q) > 0.05 && quatAngle(after, before) < 0.05) toast(`Can't ${what} there — it would hit another part. Try another hole, or hold Option to place it freely.`, 'warn', 2600);
}
function stepFor(st, fine) {
  if (st.snap && st.snap.tc) return fine ? 45 : 90;
  return fine ? Math.max(5, app.settings.angle) : 90;
}
function turnState() { return place ? { st: place, redo: () => updatePlacement(lastEv) } : drag ? { st: drag, redo: () => updateDrag(lastEv) } : null; }
function turnPlacing(dir, fine = false) {
  const t = turnState(); if (!t) return;
  const ax = turnAxisOf(t.st);
  const q = new THREE.Quaternion().setFromAxisAngle(ax, THREE.MathUtils.degToRad(stepFor(t.st, fine) * dir)).multiply(lastEv ? poseQuat(t.st.M) : t.st.q).normalize();
  if (!lastEv) { t.st.q = q; t.st.turned = true; return; }
  applyTurn(t.st, q, t.redo, 'turn it');
}
// Tab: hold the part by its next hole or pin. On two pins or more it moves along to the next place where it stays on that many.
function nextHole(dir) {
  const { conn } = place.items[0].def, order = conn.map((c, i) => i).sort((a, b) => conn[a].pv.x - conn[b].pv.x || conn[a].pv.y - conn[b].pv.y || conn[a].pv.z - conn[b].pv.z), n = order.length; if (!n) return;
  const on = place.joined?.length || 0, was = place.M.clone(), held = conn.indexOf(place.snap?.mc), at = order.indexOf(held >= 0 ? held : place.grabConn);
  const hold = (k) => { place.grabConn = order[(((at + dir * k) % n) + n) % n]; place.chosen = true; place.slide = 0; if (lastEv) updatePlacement(lastEv); };
  if (on > 1 && lastEv) for (let k = 1; k < Math.min(n, 40); k++) { hold(k); if (place.joined.length >= Math.min(on, 2) && place.snap.mc === conn[place.grabConn] && !place.M.elements.every((v, i) => Math.abs(v - was.elements[i]) < 0.01)) return; }
  hold(1);
}
function flipPlacing() {
  const t = turnState(); if (!t) return;
  if (!lastEv) { t.st.q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI).multiply(t.st.q).normalize(); t.st.turned = true; return; }
  // half a turn about an axis square to the pin: the part goes on facing the other way
  const a = turnAxisOf(t.st);
  const side = Math.abs(a.z) < 0.9 ? new THREE.Vector3(0, 0, 1).cross(a).normalize() : new THREE.Vector3(1, 0, 0);
  const q = new THREE.Quaternion().setFromAxisAngle(side, Math.PI).multiply(poseQuat(t.st.M)).normalize();
  applyTurn(t.st, q, t.redo, 'flip it');
}
function rotatePlacing(axis, dir) {
  if (!place) return;
  if (!axis) return turnPlacing(dir);
  // tip over about a world axis
  const q = new THREE.Quaternion().setFromAxisAngle(axis, (dir * Math.PI) / 2).multiply(poseQuat(place.M)).normalize();
  if (!lastEv) { place.q = q; place.turned = true; return; }
  const before = poseQuat(place.M);
  place.q = q; place.turned = true; updatePlacement(lastEv);
  if (place.snap && quatAngle(poseQuat(place.M), before) < 0.05) toast('Snapped parts tip over only where the pin allows. Use R or Shift+scroll to turn it, F to flip it, or hold Option to place it freely.', 'info', 3200);
}
// Shift + scroll wheel (or a two-finger swipe with Shift) turns the part in 45° steps while placing or dragging
// One mouse-wheel notch is one step; a trackpad swipe needs a little travel per step, and a short pause between
// steps keeps a flick's momentum from spinning the part round.
let wheelAcc = 0, wheelLast = 0, wheelSeen = 0;
function onWheelTurn(ev) {
  if (!ev.shiftKey || !(app.mode === 'place' || app.mode === 'drag')) return;
  ev.preventDefault(); ev.stopImmediatePropagation();
  const d = Math.abs(ev.deltaY) >= Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX;
  const now = performance.now();
  if (now - wheelSeen > 300) wheelAcc = 0;          // a new gesture
  wheelSeen = now;
  wheelAcc += ev.deltaMode === 1 ? d * 40 : ev.deltaMode === 2 ? d * 400 : d;
  if (Math.abs(wheelAcc) >= 40 && now - wheelLast > 130) {
    const dir = Math.sign(wheelAcc); wheelAcc = 0; wheelLast = now;
    turnPlacing(dir, true);
  }
}

// ---------------- dragging existing parts ----------------
let down = null; // {ev, hit, button, moved, mode}
let drag = null; // {items, uids:Set, startM: Map, anchorUid, grabConn, q, M0inv, free, valid, M}

function beginDrag(ev) {
  const hit = down.hit;
  const anchorP = doc.parts.get(hit.uid);
  const uids = new Set([...vp.selected].filter((u) => !isPartLocked(doc.parts.get(u))));
  if (!uids.has(anchorP.uid)) return false;
  const A = new THREE.Matrix4().fromArray(anchorP.m); const Ainv = A.clone().invert();
  const def = getDefSync(anchorP.type);
  const local = hit.point.clone().applyMatrix4(Ainv);
  const items = [{ def, rel: new THREE.Matrix4(), uid: anchorP.uid }];
  for (const u of uids) if (u !== anchorP.uid) { const p = doc.parts.get(u); items.push({ def: getDefSync(p.type), rel: Ainv.clone().multiply(new THREE.Matrix4().fromArray(p.m)), uid: u }); }
  const q = new THREE.Quaternion(); A.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  drag = { items, uids, start: new Map([...uids].map((u) => [u, doc.parts.get(u).m.slice()])), anchor: anchorP, grabConn: grabOf(def, local, true), q, slide: 0, M: A.clone(), valid: true,
    planeOffset: hit.point.clone().sub(new THREE.Vector3().setFromMatrixPosition(A)), plane: new THREE.Plane().setFromNormalAndCoplanarPoint(vp.camera.getWorldDirection(new THREE.Vector3()).negate(), hit.point) };
  // parts these are already inside (put there with Option) don't block the move, so they can be pulled back out
  drag.noCollide = new Set();
  for (const it of items) for (const u of findOverlaps(it.def, new THREE.Matrix4().fromArray(doc.parts.get(it.uid).m), uids, 4, false)) drag.noCollide.add(u);
  drag.lastOk = { M: A.clone(), free: true };
  app.mode = 'drag'; detachGizmo();
  setHint(`Drag to a hole to plug in · <kbd>Shift</kbd>+scroll or <kbd>R</kbd> turn · <kbd>F</kbd> flip · <kbd>,</kbd> <kbd>.</kbd> slide · hold <kbd>${optKey}</kbd> to move freely, even through other parts`);
  return true;
}
function updateDrag(ev) {
  lastEv = ev;
  if (!drag) return;
  markInteractive();
  let res;
  const overlapOk = ev.altKey;
  if (ev.altKey || !app.settings.magnet) {
    const p = new THREE.Vector3();
    if (!rayFrom(ev).ray.intersectPlane(drag.plane, p)) return;
    const st = app.settings.step / 2;
    const p0 = new THREE.Vector3().fromArray(drag.start.get(drag.anchor.uid), 12), pos = within(p.sub(drag.planeOffset), p0.length());
    pos.sub(p0); pos.set(Math.round(pos.x / st) * st, Math.round(pos.y / st) * st, Math.round(pos.z / st) * st).add(p0);
    const M = new THREE.Matrix4().compose(pos, drag.q, new THREE.Vector3(1, 1, 1));
    res = { M, valid: overlapOk || !groupHits(drag.items, M, hitSet(drag.uids, drag.noCollide)), free: true, step: st };
  } else {
    res = computePose(ev, drag.items, drag.q, drag.grabConn, drag.slide, drag.uids, false, drag.turned, false, drag.noCollide);
  }
  res = holdAtContact(drag, res, drag.items, drag.uids, overlapOk);
  drag.M.copy(res.M); drag.valid = res.valid; drag.snap = res.snap; drag.free = !!res.free;
  setSnapTarget(res.snap && res.snap.tc ? res.snap.tc.uid : null);
  for (const it of drag.items) {
    const mesh = vp.meshes.get(it.uid); if (!mesh) continue;
    mesh.matrix.multiplyMatrices(drag.M, it.rel); mesh.matrixWorldNeedsUpdate = true;
    applyLook(mesh, doc.parts.get(it.uid), res.valid ? null : 'r');
  }
  tellJoined(drag, res, drag.items, drag.uids);
  showRings(res.hit, drag.items[0].def.conn[drag.grabConn]?.t, res.snap, drag.uids, drag.joined);
  vp.needsRender = true;
}
function endDrag() {
  if (pendingMove && drag) { const m = pendingMove; pendingMove = null; cancelAnimationFrame(moveRaf); moveRaf = 0; m.fn(m.ev); } // land where the pointer let go
  const d = drag; drag = null; app.mode = 'idle'; setHint(null); clearRings(); setSnapTarget(null); occupiedCache = null;
  if (!d) return;
  if (!d.valid) {
    toast('Parts can\'t go inside each other — moved back', 'warn');
    syncScene(); attachGizmo(); return;
  }
  checkpoint('Move');
  for (const it of d.items) doc.parts.get(it.uid).m = new THREE.Matrix4().multiplyMatrices(d.M, it.rel).toArray();
  syncScene(); emit('edit'); attachGizmo();
}

// parts (outside the moving set) that the moving parts are already inside
function alreadyInside(parts) {
  const out = new Set(); const own = new Set(parts.keys());
  for (const [u, m] of parts) { const p = doc.parts.get(u); const def = p && getDefSync(p.type); if (def) for (const o of findOverlaps(def, new THREE.Matrix4().fromArray(m), own, 4, false)) out.add(o); }
  return out;
}
// would moving these parts (uid -> starting matrix) by delta put any of them inside another part? The first such part, or null
function movedHits(parts, delta, noCollide) {
  const ex = new Set([...parts.keys(), ...noCollide]);
  for (const [u, m] of parts) {
    const p = doc.parts.get(u); const def = p && getDefSync(p.type); if (!def) continue;
    const h = findOverlaps(def, new THREE.Matrix4().multiplyMatrices(delta, new THREE.Matrix4().fromArray(m)), ex, 1);
    if (h.length) return h[0];
  }
  return null;
}
function trackOption(ev) {
  if (ev.key === 'Alt' && !isMac && (place || drag)) ev.preventDefault();   // on Windows a lone Alt would jump to the browser's menu
  const down = !!ev.altKey;
  if (down === optionDown) return;
  optionDown = down; optionChanged(down);
}

// ---------------- gizmo ----------------
let tc = null, pivot = null, gizmoStart = null;
function initGizmo() {
  tc = new TransformControls(vp.camera, vp.renderer.domElement);
  tc.setSpace('world'); tc.setSize(0.85);
  pivot = new THREE.Object3D(); vp.scene.add(pivot);
  const helper = tc.getHelper(); vp.scene.add(helper);
  tc.addEventListener('dragging-changed', (e) => { vp.controls.enabled = !e.value; });
  tc.addEventListener('change', () => (vp.needsRender = true));
  tc.addEventListener('mouseDown', () => {
    gizmoStart = { pivot: pivot.matrix.clone(), parts: new Map(selectedParts().map((p) => [p.uid, p.m.slice()])) };
    gizmoStart.lastOk = pivot.matrix.clone(); gizmoStart.noCollide = alreadyInside(gizmoStart.parts);
    app.mode = 'gizmo';
  });
  tc.addEventListener('objectChange', () => {
    if (!gizmoStart) return;
    if (tc.mode === 'translate') within(pivot.position, new THREE.Vector3().setFromMatrixPosition(gizmoStart.pivot).length());
    pivot.updateMatrix();
    let delta = pivot.matrix.clone().multiply(gizmoStart.pivot.clone().invert());
    if (!optionDown) {
      // it may not go into another part, nor pass through one on the way: go as far as fits, from where it last fitted
      const to = pivot.matrix.clone(), from = gizmoStart.lastOk.clone(); const startInv = gizmoStart.pivot.clone().invert();
      const pf = new THREE.Vector3(), pt = new THREE.Vector3(), qf = new THREE.Quaternion(), qt = new THREE.Quaternion(), sc = new THREE.Vector3();
      from.decompose(pf, qf, sc); to.decompose(pt, qt, sc);
      const n = Math.max(1, Math.min(32, Math.ceil(Math.max(pf.distanceTo(pt) / 2, quatAngle(qf, qt) / 0.05))));
      let ok = from, blocker = null;
      for (let k = 1; k <= n; k++) {
        const Mk = new THREE.Matrix4().compose(pf.clone().lerp(pt, k / n), qf.clone().slerp(qt, k / n), new THREE.Vector3(1, 1, 1));
        blocker = movedHits(gizmoStart.parts, Mk.clone().multiply(startInv), gizmoStart.noCollide);
        if (blocker) break;
        ok = Mk;
      }
      if (blocker) { tellBlocked(gizmoStart, blocker); ok.decompose(pivot.position, pivot.quaternion, pivot.scale); pivot.updateMatrix(); }
      gizmoStart.lastOk.copy(pivot.matrix);
      delta = pivot.matrix.clone().multiply(startInv);
    } else gizmoStart.lastOk.copy(pivot.matrix);
    for (const [u, m0] of gizmoStart.parts) { const mesh = vp.meshes.get(u); if (!mesh) continue; mesh.matrix.multiplyMatrices(delta, new THREE.Matrix4().fromArray(m0)); mesh.matrixWorldNeedsUpdate = true; }
    if (tc.mode === 'rotate') { const e = new THREE.Euler().setFromQuaternion(pivot.quaternion); setHint(`Turn ${(THREE.MathUtils.radToDeg(e.x + e.y + e.z)).toFixed(0)}°`); }
    else { const d = new THREE.Vector3().setFromMatrixPosition(delta); setHint(`Move ${d.x.toFixed(1)}, ${d.y.toFixed(1)}, ${d.z.toFixed(1)} mm`); }
  });
  tc.addEventListener('mouseUp', () => {
    if (!gizmoStart) return;
    pivot.updateMatrix();
    const delta = pivot.matrix.clone().multiply(gizmoStart.pivot.clone().invert());
    const moved = !delta.equals(new THREE.Matrix4());
    if (moved) {
      // restore, checkpoint, apply (so undo captures the pre-move state)
      for (const [u, m0] of gizmoStart.parts) doc.parts.get(u).m = m0;
      checkpoint(tc.mode === 'rotate' ? 'Turn' : 'Move');
      for (const [u, m0] of gizmoStart.parts) doc.parts.get(u).m = new THREE.Matrix4().multiplyMatrices(delta, new THREE.Matrix4().fromArray(m0)).toArray();
      syncScene(); emit('edit');
    }
    gizmoStart = null; app.mode = 'idle'; setHint(null); attachGizmo();
  });
}
export function attachGizmo() {
  if (!tc) return;
  const parts = selectedParts().filter((p) => !isPartLocked(p) && isPartVisible(p));
  if (!parts.length || app.mode === 'place' || app.settings.gizmo === 'none') { tc.detach(); vp.needsRender = true; return; }
  tc.camera = vp.camera;
  // pivot: the first part's connector nearest its centre (keeps turns on the hole grid), else box centre
  const p0 = parts[0]; const def = getDefSync(p0.type);
  let c;
  if (parts.length === 1 && def && def.conn.length) {
    const i = nearestConn(def, def.center); c = def.conn[i].pv.clone().applyMatrix4(new THREE.Matrix4().fromArray(p0.m));
  } else c = worldBox(new Set(parts.map((p) => p.uid))).getCenter(new THREE.Vector3());
  pivot.position.copy(c); pivot.quaternion.identity(); pivot.scale.set(1, 1, 1); pivot.updateMatrix();
  tc.attach(pivot); tc.setMode(app.settings.gizmo);
  tc.translationSnap = app.settings.step / 2; tc.rotationSnap = THREE.MathUtils.degToRad(app.settings.angle);
  vp.needsRender = true;
}
function detachGizmo() { if (tc) tc.detach(); }
/** Where the tips of the move arrows are, in the world: anything else drawn there would be in their way. */
export function arrowTips() {
  if (!tc?.object || tc.mode !== 'translate') return []; const c = tc.camera, p = pivot.position;
  const f = c.isOrthographicCamera ? (c.top - c.bottom) / c.zoom : p.distanceTo(c.position) * Math.min((1.9 * Math.tan((Math.PI * c.fov) / 360)) / c.zoom, 7), r = (f * tc.size * 0.55) / 4;
  return [0, 1, 2].flatMap((k) => [r, -r].map((x) => p.clone().setComponent(k, p.getComponent(k) + x)));
}
export function setGizmoMode(m) { app.settings.gizmo = m; attachGizmo(); appEmit('settings'); }

// ---------------- transforms on the selection ----------------
// collide: false for exact numbers typed in the Details tab (there's no Option to hold while typing)
export function transformSelection(fn, label, { collide = true } = {}) {
  const parts = selectedParts().filter((p) => !isPartLocked(p));
  if (!parts.length) return;
  const next = parts.map((p) => fn(new THREE.Matrix4().fromArray(p.m), p));
  if (collide && !optionDown) {
    const before = new Map(parts.map((p) => [p.uid, p.m.slice()]));
    const ex = new Set([...before.keys(), ...alreadyInside(before)]);
    let hit = null;
    for (let i = 0; i < parts.length && !hit; i++) hit = findOverlaps(getDefSync(parts[i].type), next[i], ex, 1)[0] || null;
    if (hit) {
      toast(`Can't ${label === 'Turn' ? 'turn' : 'move'} it there: it would go into the ${partName(hit)}. Hold ${optKey} to allow it.`, 'warn', 2600);
      return;
    }
  }
  checkpoint(label);
  parts.forEach((p, i) => { p.m = next[i].toArray(); });
  syncScene(); emit('edit'); attachGizmo();
}
function selectionPivot() {
  const parts = selectedParts();
  if (!parts.length) return new THREE.Vector3();
  if (parts.length === 1) {
    const def = getDefSync(parts[0].type);
    if (def && def.conn.length) return def.conn[nearestConn(def, def.center)].pv.clone().applyMatrix4(new THREE.Matrix4().fromArray(parts[0].m));
  }
  const c = worldBox(new Set(parts.map((p) => p.uid))).getCenter(new THREE.Vector3());
  return c.set(Math.round(c.x / HALF) * HALF, Math.round(c.y / HALF) * HALF, Math.round(c.z / HALF) * HALF);
}
export function rotateSelection(axis, deg) {
  const c = selectionPivot();
  const R = new THREE.Matrix4().makeRotationAxis(axis.clone().normalize(), THREE.MathUtils.degToRad(deg));
  const T = new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(R).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  transformSelection((m) => T.clone().multiply(m), 'Turn');
}
export function moveSelection(v) {
  const T = new THREE.Matrix4().makeTranslation(v.x, v.y, v.z);
  transformSelection((m) => T.clone().multiply(m), 'Move');
}
// slide the selection along the axis of the pin/shaft it is on
export function slideSelection(dir) {
  const parts = selectedParts(); if (!parts.length) return;
  const uids = new Set(parts.map((p) => p.uid));
  const edges = connectionGraph().filter((e) => uids.has(e.male) !== uids.has(e.female));
  if (!edges.length) { moveSelection(vp.camera.up.clone().multiplyScalar(dir * HALF)); return; }
  const a = edges[0].a.clone();
  const isShaft = edges.some((e) => e.mt === 'S');
  moveSelection(a.multiplyScalar(dir * (isShaft ? HALF / 2 : HALF) * 2 / (isShaft ? 2 : 2)));
}

export function deleteSelection() {
  const parts = selectedParts().filter((p) => !isPartLocked(p)); if (!parts.length) return;
  checkpoint('Delete'); removeParts(parts.map((p) => p.uid)); vp.selected.clear(); syncScene(); emit('edit'); afterSelection();
  toast(`Deleted ${count(parts.length)}`);
}

export function copySelection() {
  const parts = selectedParts(); if (!parts.length) return null;
  const A = new THREE.Matrix4().fromArray(parts[0].m); const Ainv = A.clone().invert();
  const q = new THREE.Quaternion(); A.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  app.clipboard = { q, items: parts.map((p) => ({ type: p.type, color: p.color, folder: p.folder, rel: Ainv.clone().multiply(new THREE.Matrix4().fromArray(p.m)), was: p.uid })), bands: bandsOn(parts.map((p) => p.uid)) };
  return app.clipboard;
}
export function pasteClipboard(ev) {
  const c = app.clipboard; if (!c) return;
  startPlacement(c.items.map((it) => ({ ...it, folder: doc.folders.has(it.folder) ? it.folder : null, rel: it.rel.clone() })), { bands: c.bands, q: c.q, event: ev || lastEv, label: 'Paste' });
}
export function duplicateSelection() { if (copySelection()) pasteClipboard(lastEv); }

export function selectConnected() {
  const s = connectedComponent([...vp.selected]); select([...s]);
}

// ---------------- events ----------------
export function initInteraction() {
  initGizmo();
  const dom = vp.renderer.domElement;
  dom.addEventListener('contextmenu', (e) => e.preventDefault());
  dom.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  dom.addEventListener('dblclick', onDbl);
  window.addEventListener('keydown', onKey);
  window.addEventListener('keydown', trackOption, true); window.addEventListener('keyup', trackOption, true);
  window.addEventListener('blur', () => { if (optionDown) { optionDown = false; optionChanged(false); } });
  window.addEventListener('wheel', onWheelTurn, { capture: true, passive: false });
  dom.addEventListener('pointerleave', () => { overEv = null; if (place) { place.ghost.visible = false; clearRings(); setSnapTarget(null); vp.needsRender = true; } });
  vp.controls.addEventListener('change', layoutRings); // zooming keeps the rings their on-screen size
}

let box = null; // box-select element
function onDown(ev) {
  if (app.mode === 'code') return; // Code mode (feat-code.js) has its own mouse and keys
  closeMenu();
  if (tc && tc.dragging) return;
  if (tc && tc.axis !== null && tc.object) return; // gizmo hovered
  const hit = pickSolid(ev);
  down = { ev, hit, button: ev.button, x: ev.clientX, y: ev.clientY, moved: false, t: performance.now() };
  if (app.mode === 'place') {
    vp.controls.enabled = ev.button !== 0; // left = place; right/middle still orbit/pan
    return;
  }
  if (ev.button === 0 && hit && !ev.shiftKey && !isPartLocked(doc.parts.get(hit.uid))) {
    vp.controls.enabled = false; // dragging a part, not orbiting
    if (!vp.selected.has(hit.uid)) { select([hit.uid], modKey(ev)); down.added = modKey(ev); } // letting go must not take it out again
  } else if (ev.button === 0 && ev.shiftKey && !hit) {
    vp.controls.enabled = false; // box select
  } else vp.controls.enabled = true;
}

/** What the pointer is on. A beam is a third holes: with nothing else behind it, a hole counts as the part it is in. */
function pickSolid(ev) {
  const hit = pickPart(ev); if (hit || vp.clipPlanes.length) return hit;
  const { ray } = rayFrom(ev), v = new THREE.Vector3(); let best = null;
  for (const p of doc.parts.values()) {
    const m = vp.meshes.get(p.uid), b = m?.visible && m.userData.lookKey?.slice(-1) !== 'x' && worldBoxOf(p); if (!b || !ray.intersectsBox(b)) continue;
    for (const c of partConn(p)) {
      if ((c.t !== 'H' && c.t !== 'A') || Math.abs(c.a.dot(ray.direction)) < 0.4 || ray.distanceSqToPoint(c.p) > 6.5) continue;
      const d = v.subVectors(c.p, ray.origin).dot(ray.direction); if (d > 0 && (!best || d < best.distance)) best = { uid: p.uid, point: c.p.clone(), normal: c.a.clone().multiplyScalar(c.a.dot(ray.direction) > 0 ? -1 : 1), object: m, distance: d };
    }
  }
  return best;
}
let hoverRaf = 0;
function onMove(ev) {
  if (app.mode === 'code') return;
  optionDown = ev.altKey; overEv = ev.target === vp.renderer.domElement ? ev : null;
  if (ev.target !== vp.renderer.domElement && !down && !drag) return;
  if (app.mode === 'place') { if (ev.target === vp.renderer.domElement) queueMove(ev, updatePlacement); return; }
  if (down && !down.moved && Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 5) {
    down.moved = true;
    if (down.button === 0 && down.hit && !ev.shiftKey && vp.selected.has(down.hit.uid) && !vp.controls.enabled) beginDrag(down.ev);
    else if (down.button === 0 && down.ev.shiftKey && !down.hit) { box = document.createElement('div'); box.className = 'selbox'; document.body.append(box); }
  }
  if (drag) { queueMove(ev, updateDrag); return; }
  if (box) {
    const x0 = Math.min(down.x, ev.clientX), y0 = Math.min(down.y, ev.clientY);
    Object.assign(box.style, { left: x0 + 'px', top: y0 + 'px', width: Math.abs(ev.clientX - down.x) + 'px', height: Math.abs(ev.clientY - down.y) + 'px' });
    return;
  }
  if (!down && ev.target === vp.renderer.domElement) {
    cancelAnimationFrame(hoverRaf);
    hoverRaf = requestAnimationFrame(() => {
      const h = pickSolid(ev); const u = h ? h.uid : null;
      if (u !== vp.hover) {
        const old = vp.hover; vp.hover = u;
        for (const x of [old, u]) if (x) { const m = vp.meshes.get(x), p = doc.parts.get(x); if (m && p) applyLook(m, p); }
        vp.needsRender = true;
        appEmit('hover');
      }
    });
  }
}
function onUp(ev) {
  if (app.mode === 'code') return;
  const d = down; down = null;
  vp.controls.enabled = true;
  if (!d) return;
  if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 5) d.moved = true; // moves aren't counted while placing: a right-drag pans
  if (app.mode === 'place') {
    if (d.button === 0 && ev.target === vp.renderer.domElement) {
      if (!place.ghost.visible || lastEv?.clientX !== ev.clientX || lastEv?.clientY !== ev.clientY) { pendingMove = null; updatePlacement(ev); } // a tap comes without moves
      commitPlacement(ev.shiftKey);
    }
    else if (d.button === 2 && !d.moved) cancelPlacement();
    return;
  }
  if (drag) { endDrag(); return; }
  if (box) {
    const r = box.getBoundingClientRect(); box.remove(); box = null;
    const hits = [];
    for (const [u, m] of vp.meshes) {
      if (!m.visible) continue;
      const c = new THREE.Box3().setFromObject(m).getCenter(new THREE.Vector3()); const s = project(c);
      if (s.x >= r.left && s.x <= r.right && s.y >= r.top && s.y <= r.bottom && s.z < 1) hits.push(u);
    }
    select(hits, true); return;
  }
  if (d.moved) return;
  if (d.button === 0) {
    if (d.hit) { if (d.added) return; if (ev.shiftKey || modKey(ev)) toggleSelect(d.hit.uid); else select([d.hit.uid]); }
    else if (!ev.shiftKey) clearSelection();
  } else if (d.button === 2) {
    if (d.hit && !vp.selected.has(d.hit.uid)) select([d.hit.uid]);
    if (app.contextMenuItems) openMenu(app.contextMenuItems(d.hit ? d.hit.uid : null), ev.clientX, ev.clientY);
  }
}
function onDbl(ev) {
  if (app.mode !== 'idle') return;
  const h = pickSolid(ev); if (!h) return;
  select([...connectedComponent([h.uid])]);
  toast(`Selected ${vp.selected.size} connected parts`);
}

function camAxes() {
  const f = vp.camera.getWorldDirection(new THREE.Vector3()); f.z = 0;
  if (f.lengthSq() < 1e-6) f.set(0, 1, 0); f.normalize();
  // snap to the nearest world axis
  if (Math.abs(f.x) > Math.abs(f.y)) f.set(Math.sign(f.x), 0, 0); else f.set(0, Math.sign(f.y), 0);
  const r = new THREE.Vector3().crossVectors(f, new THREE.Vector3(0, 0, 1));
  return { f, r };
}

export const shortcuts = []; // filled by ui.js for help display
function onKey(ev) {
  if (app.mode === 'code' || document.querySelector('.modal-back')) return; // keys belong to the open box, not the robot behind it
  const t = ev.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  const sh = ev.shiftKey; const mod = modKey(ev);
  const k = ev.key.length === 1 && !sh ? ev.key.toLowerCase() : ev.key; // Caps Lock is not Shift
  const dir = sh ? -1 : 1;
  const handled = () => { ev.preventDefault(); ev.stopPropagation(); };
  // placement mode keys
  if (app.mode === 'place' && place) {
    if (k === 'Escape') { cancelPlacement(); return handled(); }
    if (k === 'r' || k === 'R') { turnPlacing(dir); return handled(); }
    if (k === 'f' || k === 'F') { flipPlacing(); return handled(); }
    if ((k === 's' || k === 'S') && !mod) { swingArm(); return handled(); }
    if (k === 'x' || k === 'X') { rotatePlacing(new THREE.Vector3(1, 0, 0), dir); return handled(); }
    if (k === 'y' || k === 'Y') { rotatePlacing(new THREE.Vector3(0, 1, 0), dir); return handled(); }
    if (k === 'z' || k === 'Z') { if (!mod) { rotatePlacing(new THREE.Vector3(0, 0, 1), dir); return handled(); } }
    if (k === ',' || k === '<') { place.slide--; if (lastEv) updatePlacement(lastEv); return handled(); }
    if (k === '.' || k === '>') { place.slide++; if (lastEv) updatePlacement(lastEv); return handled(); }
    if (k === 'Tab') {
      nextHole(dir);
      return handled();
    }
  }
  if (drag) {
    if (k === 'r' || k === 'R') { turnPlacing(dir); return handled(); }
    if (k === 'f' || k === 'F') { flipPlacing(); return handled(); }
    if (k === ',' || k === '.') { drag.slide += k === ',' ? -1 : 1; updateDrag(lastEv); return handled(); }
    if (k === 'Escape') { cancelAnimationFrame(moveRaf); moveRaf = 0; pendingMove = null; drag = null; app.mode = 'idle'; setHint(null); clearRings(); syncScene(); return handled(); }
  }
  if (mod && (k === 'z' || k === 'Z')) { const l = sh ? redo() : undo(); if (l) { syncScene(); afterSelection(); toast((sh ? 'Redo: ' : 'Undo: ') + l); } return handled(); }
  if (mod && (k === 'y')) { const l = redo(); if (l) { syncScene(); afterSelection(); toast('Redo: ' + l); } return handled(); }
  if (mod && k === 'd') { duplicateSelection(); return handled(); }
  if (mod && k === 'c') { if (copySelection()) toast(`Copied ${count(app.clipboard.items.length)}`); return handled(); }
  if (mod && k === 'v') { pasteClipboard(); return handled(); }
  if (mod && k === 'a') { select([...doc.parts.values()].filter(isPartVisible).map((p) => p.uid)); return handled(); }
  if (mod) return; // leave other shortcuts (save/open, etc.) to ui.js
  if (k === 'Escape') { cancelPlacement(); if (vp.selected.size) clearSelection(); else appEmit('escape'); return handled(); } // a part may still be loading
  if (k === 'Delete' || k === 'Backspace') { deleteSelection(); return handled(); }
  if (vp.selected.size) {
    if (k === 'r' || k === 'R') { rotateSelection(new THREE.Vector3(0, 0, 1), 90 * dir); return handled(); }
    if (k === 'x' || k === 'X') { rotateSelection(new THREE.Vector3(1, 0, 0), 90 * dir); return handled(); }
    if (k === 'y' || k === 'Y') { rotateSelection(new THREE.Vector3(0, 1, 0), 90 * dir); return handled(); }
    if (k === 'z' || k === 'Z') { rotateSelection(new THREE.Vector3(0, 0, 1), 90 * dir); return handled(); }
    const st = HALF;
    const { f, r } = camAxes();
    if (k === 'ArrowUp') { moveSelection(sh ? new THREE.Vector3(0, 0, st) : f.multiplyScalar(st)); return handled(); }
    if (k === 'ArrowDown') { moveSelection(sh ? new THREE.Vector3(0, 0, -st) : f.multiplyScalar(-st)); return handled(); }
    if (k === 'ArrowRight') { moveSelection(r.multiplyScalar(st)); return handled(); }
    if (k === 'ArrowLeft') { moveSelection(r.multiplyScalar(-st)); return handled(); }
    if (k === 'PageUp') { moveSelection(new THREE.Vector3(0, 0, st)); return handled(); }
    if (k === 'PageDown') { moveSelection(new THREE.Vector3(0, 0, -st)); return handled(); }
    if (k === ',' || k === '<') { slideSelection(-1); return handled(); }
    if (k === '.' || k === '>') { slideSelection(1); return handled(); }
  }
  if (k === 'w' || k === 'W') { setGizmoMode('translate'); return handled(); }
  if (k === 'e' || k === 'E') { setGizmoMode('rotate'); return handled(); }
  if (k === 'm' || k === 'M') { app.settings.magnet = !app.settings.magnet; toast('Snapping ' + (app.settings.magnet ? 'on' : 'off')); appEmit('settings'); return handled(); }
  if (k === 'f' || k === 'F') { fitView(vp.selected.size ? vp.selected : null); return handled(); }
  if (k === '5') { setOrtho(!vp.camera.isOrthographicCamera); toast(vp.camera.isOrthographicCamera ? 'Flat view' : 'Perspective view'); return handled(); }
  if (k === 'h' && !sh) { hideSelection(); return handled(); }
  if (k === 'H' || (k === 'h' && sh)) { showAll(); return handled(); }
  if (k === 'i' || k === 'I') { isolateSelection(); return handled(); }
  if (k === 'l' || k === 'L') { lockSelection(); return handled(); }
}

export function hideSelection() {
  const parts = selectedParts(); if (!parts.length) return;
  checkpoint('Hide'); for (const p of parts) p.hidden = true; vp.selected.clear(); syncScene(); emit('edit'); afterSelection();
  toast(`Hid ${count(parts.length)} — Shift+H shows all`);
}
export function showAll() {
  checkpoint('Show all'); for (const p of doc.parts.values()) p.hidden = false; for (const f of doc.folders.values()) f.hidden = false;
  setIsolate(null); syncScene(); emit('edit');
}
export function isolateSelection() {
  if (isolateSet || !vp.selected.size) { setIsolate(null); toast('Showing everything'); return; }
  setIsolate(new Set(vp.selected)); toast('Isolated selection — press I again to exit');
}
export function lockSelection() {
  const parts = selectedParts(); if (!parts.length) return;
  const to = !parts.every((p) => p.locked);
  checkpoint(to ? 'Lock' : 'Unlock'); for (const p of parts) p.locked = to; emit('edit'); attachGizmo();
  toast(to ? 'Locked — locked parts can\'t be moved' : 'Unlocked');
}
export function isPlacing() { return !!place; }
export function placementState() { return place ? { M: place.M ? place.M.toArray() : null, valid: place.valid, snapped: place.snapped, n: place.items.length } : null; }
