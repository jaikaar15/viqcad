// Pneumatics: air tubing between the 'Q' air ports of the real VEX IQ pneumatic parts (doc.bands kind 'tube'),
// and the air check (pump → tank → control unit → cylinders, with tee and straight fittings in between).
import * as THREE from 'three';
import { doc, onChange, emit, checkpoint } from './doc.js';
import { vp, fitView } from './viewport.js';
import { getDefSync, byId, loadDef } from './library.js';
import { select } from './interact.js';
import { features, checks } from './features.js';
import { toast, modal } from './ui-core.js';
import { el, uid } from './util.js';
import { startTool, endTool, refreshHint, addContextProvider, injectStyles, dotMarker, segs } from './feat-mech-tool.js';
import { disposeGroup } from './feat-mech-geom.js';

const TUBE_R = 2.0;         // 4 mm IQ tubing
const ON_BARB = 4;          // how far the tube slides over the barb
const LEAD = 6;             // straight run out of the barb before the tube bends
const TUBE_COLORS = [['#7cc8f0', 'Light blue'], ['#e8ecef', 'Clear'], ['#2b2e33', 'Black'], ['#e0533d', 'Red'], ['#f5c518', 'Yellow']];

// ---------------- the real parts and what each air port does ----------------
const PUMP = '228-7725-000', TANK = '228-7721-000', CU = '228-7722-000', CYL2 = '228-7723-000', CYL4 = '228-7724-000',
  STRAIGHT = '228-7726-001', TEE = '228-7726-002';
// Air ports of a part: its 'Q' connectors in a fixed order (sorted by position, so a re-extracted part file that lists
// them differently keeps saved tubes on the same barbs). The extractor now finds all six control-unit barbs; as a
// safety net any barb missing from one side is still mirrored from the other (the part is symmetric about x = 0).
const portCache = new Map(); // def -> ports
const r2 = (v) => Math.round(v * 10) / 10;
export function portsOf(type) {
  const def = getDefSync(type); if (!def) return null;
  let list = portCache.get(def); if (list) return list;
  list = (def.conn || []).filter((c) => c.t === 'Q').map((c) => ({ p: new THREE.Vector3(...c.p), a: new THREE.Vector3(...c.a).normalize() }));
  if (type === CU) {
    for (const q of [...list]) {
      const m = new THREE.Vector3(-q.p.x, q.p.y, q.p.z);
      if (Math.abs(q.p.x) > 1 && !list.some((o) => o.p.distanceTo(m) < 1)) list.push({ p: m, a: new THREE.Vector3(-q.a.x, q.a.y, q.a.z) });
    }
  }
  list.sort((u, v) => r2(u.p.x) - r2(v.p.x) || r2(u.p.y) - r2(v.p.y) || r2(u.p.z) - r2(v.p.z));
  const R = roleOf(type, list); list.forEach((q, i) => Object.assign(q, R.ports[i] || { name: 'Port ' + (i + 1) }));
  list.role = R;
  portCache.set(def, list);
  return list;
}
// kind, the port names, and which ports share air inside the part (zones). Valves join a P zone to its A and B zones.
function roleOf(type, list) {
  const idx = list.map((_, i) => i);
  switch (type) {
    case PUMP: return { kind: 'pump', ports: [{ name: 'Air out' }], zones: [[0]] };
    case TANK: return { kind: 'tank', ports: [{ name: 'Port' }], zones: [[0]] };
    case CYL2: case CYL4: {
      // the port near the fixed end (low z) pushes the rod out; the one near the rod end pulls it back in
      const [cap, rod] = [...idx].sort((i, j) => list[i].p.z - list[j].p.z);
      const ports = []; ports[cap] = { name: 'Cap-end port (extends)', end: 'cap' }; ports[rod] = { name: 'Rod-end port (retracts)', end: 'rod' };
      return { kind: 'cylinder', ports, zones: [[cap], [rod]] };
    }
    case CU: {
      // two independent sides; on each, P (supply) is the outer barb and A / B are the pair beside it
      const ports = []; const zones = []; const valve = [];
      for (const [side, sgn] of [[1, -1], [2, 1]]) {
        const mine = idx.filter((i) => Math.sign(list[i].p.x) === sgn);
        if (!mine.length) continue;
        const P = mine.reduce((b, i) => (Math.abs(list[i].p.x) > Math.abs(list[b].p.x) ? i : b), mine[0]);
        const ab = mine.filter((i) => i !== P).sort((i, j) => list[j].p.z - list[i].p.z);
        ports[P] = { name: `Side ${side} · P (air in)`, side, cu: 'P' };
        ab.forEach((i, k) => (ports[i] = { name: `Side ${side} · ${'AB'[k] || 'out'}`, side, cu: 'AB'[k] || 'out' }));
        zones.push([P], ...ab.map((i) => [i]));
        for (const i of ab) valve.push([P, i]);
      }
      return { kind: 'cu', ports, zones, valve };
    }
    case STRAIGHT: {
      // two separate through-fittings side by side: each joins only its own two ends
      const L = idx.filter((i) => list[i].p.x < 0), Rt = idx.filter((i) => list[i].p.x >= 0);
      const ports = []; L.forEach((i) => (ports[i] = { name: `Fitting 1 · ${list[i].p.z > 0 ? 'top' : 'bottom'} end` }));
      Rt.forEach((i) => (ports[i] = { name: `Fitting 2 · ${list[i].p.z > 0 ? 'top' : 'bottom'} end` }));
      return { kind: 'fitting', ports, zones: [L, Rt].filter((z) => z.length) };
    }
    case TEE: return { kind: 'fitting', ports: list.map((q) => ({ name: Math.abs(q.a.z) > 0.7 ? 'Branch' : q.a.x > 0 ? 'Side (+)' : 'Side (−)' })), zones: [idx] };
    default: return { kind: 'other', ports: [], zones: idx.map((i) => [i]) };
  }
}
const isPneu = (type) => !!portsOf(type)?.length;

// ---------------- ports in the world ----------------
function partMatrixLive(u) {
  const mesh = vp.meshes.get(u); if (mesh) return mesh.matrix;
  const p = doc.parts.get(u); return p ? new THREE.Matrix4().fromArray(p.m) : null;
}
export function portWorld(u, i) {
  const p = doc.parts.get(u); if (!p) return null;
  const q = portsOf(p.type)?.[i]; if (!q) return null;
  const M = partMatrixLive(u); const n = new THREE.Matrix3().setFromMatrix4(M);
  return { p: q.p.clone().applyMatrix4(M), a: q.a.clone().applyMatrix3(n).normalize(), name: q.name };
}
const partName = (u) => byId.get(doc.parts.get(u)?.type)?.name || 'part';
const tubes = () => [...doc.bands.values()].filter((b) => b.kind === 'tube');

// ---------------- tubing rendering ----------------
const tubeGroup = new THREE.Group(); tubeGroup.name = 'mech-tubes';
const markerGroup = new THREE.Group(); markerGroup.name = 'mech-tube-markers';
const tubeMats = new Map();
const PICK_MAT = new THREE.MeshBasicMaterial({ visible: false });
function tubeMat(color) {
  let m = tubeMats.get(color);
  if (!m) {
    const clear = color === '#e8ecef';
    m = new THREE.MeshPhysicalMaterial({ color, roughness: clear ? 0.12 : 0.38, metalness: 0, clearcoat: 0.5, clearcoatRoughness: 0.3, transparent: clear, opacity: clear ? 0.6 : 1 });
    m.clippingPlanes = vp.clipPlanes; tubeMats.set(color, m);
  }
  return m;
}
// The tube slides ON_BARB mm over each barb, runs straight out along the barb for LEAD mm, then bends smoothly
// (with a little sag) to the other barb.
export function tubeCurve(a, b) {
  const sA = a.p.clone().addScaledVector(a.a, -ON_BARB), sB = b.p.clone().addScaledVector(b.a, -ON_BARB);
  const lA = a.p.clone().addScaledVector(a.a, LEAD), lB = b.p.clone().addScaledVector(b.a, LEAD);
  const d = lA.distanceTo(lB);
  const k = Math.min(16, 3 + d * 0.18);
  const kA = lA.clone().addScaledVector(a.a, k), kB = lB.clone().addScaledVector(b.a, k);
  const mid = kA.clone().add(kB).multiplyScalar(0.5); mid.z -= Math.min(30, 1 + d * 0.08); // a little sag
  const path = new THREE.CurvePath();
  path.add(new THREE.LineCurve3(sA, lA));
  path.add(new THREE.CatmullRomCurve3([lA, kA, mid, kB, lB], false, 'centripetal'));
  path.add(new THREE.LineCurve3(lB, sB));
  return path;
}
let tubeKey = '';
function liveKey() {
  let k = '';
  for (const t of tubes()) { k += t.uid + t.color; for (const u of t.parts) { const m = vp.meshes.get(u); k += m ? m.matrix.elements.join(',') : 'x'; } }
  return k;
}
function rebuildTubes() {
  disposeGroup(tubeGroup);
  for (const t of tubes()) {
    const a = portWorld(t.parts[0], t.ports[0]), b = portWorld(t.parts[1], t.ports[1]);
    if (!a || !b) continue;
    const curve = tubeCurve(a, b); const len = curve.getLength();
    const m = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(24, Math.round(len / 2)), TUBE_R, 12, false), tubeMat(t.color || TUBE_COLORS[0][0]));
    m.castShadow = true; m.receiveShadow = true; m.userData.band = t.uid;
    const pick = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(12, Math.round(len / 4)), TUBE_R + 3, 6, false), PICK_MAT); pick.userData.band = t.uid; pick.userData.pick = true;
    tubeGroup.add(m, pick);
  }
  tubeKey = liveKey();
  vp.needsRender = true;
}

// ---------------- tubing tool ----------------
let first = null; // {uid, i}
function portsUsed() { const m = new Map(); for (const t of tubes()) t.parts.forEach((u, k) => { const key = u + ':' + t.ports[k]; m.set(key, (m.get(key) || 0) + 1); }); return m; }
function rebuildMarkers() {
  disposeGroup(markerGroup);
  if (!tubingOn) return;
  const used = portsUsed();
  for (const p of doc.parts.values()) {
    const ports = portsOf(p.type); if (!ports) continue;
    ports.forEach((_, i) => {
      const w = portWorld(p.uid, i); if (!w) return;
      const sel = first && first.uid === p.uid && first.i === i;
      markerGroup.add(dotMarker(w.p, sel ? 0xffc21a : used.get(p.uid + ':' + i) ? 0xff9f43 : 0x3ccf6e, sel ? 2.8 : 2.2));
    });
  }
  vp.needsRender = true;
}
function nearestPort(hit) {
  const p = doc.parts.get(hit.uid); const ports = p && portsOf(p.type); if (!ports || !ports.length) return null;
  let best = -1, bd = Infinity;
  ports.forEach((_, i) => { const w = portWorld(p.uid, i); const d = w.p.distanceTo(hit.point); if (d < bd) { bd = d; best = i; } });
  return best;
}
let tubingOn = false;
function tubingTool() {
  if (![...doc.parts.values()].some((p) => isPneu(p.type))) { toast('Add pneumatic parts first — Parts › Electronics › Pneumatics', 'warn', 3500); return; }
  first = null; tubingOn = true;
  startTool({
    name: 'tubing',
    test: (hit) => (!hit ? null : isPneu(doc.parts.get(hit.uid)?.type) ? 'ok' : 'That part has no air port — click a pneumatic part near one of its barbs'),
    pick(hit) {
      const i = nearestPort(hit); if (i == null || i < 0) return;
      if (!first) { first = { uid: hit.uid, i }; rebuildMarkers(); refreshHint(); return; }
      if (first.uid === hit.uid && first.i === i) { first = null; rebuildMarkers(); refreshHint(); return; }
      const used = portsUsed();
      const busy = [first, { uid: hit.uid, i }].filter((q) => used.get(q.uid + ':' + q.i));
      checkpoint('Connect air tubing');
      const t = { uid: uid('t'), kind: 'tube', parts: [first.uid, hit.uid], ports: [first.i, i], color: lastColor };
      doc.bands.set(t.uid, t);
      first = null; emit('edit');
      const a = portWorld(t.parts[0], t.ports[0]), b = portWorld(t.parts[1], t.ports[1]);
      const len = tubeCurve(a, b).getLength();
      toast(`Tube connected (${Math.round(len)} mm)` + (busy.length ? ' — note: that port already had a tube' : ''), busy.length ? 'warn' : 'info');
      refreshHint();
    },
    undoPick() { if (first) { first = null; rebuildMarkers(); refreshHint(); } },
    hint() {
      const html = first ? `<b>Air tubing</b> — now click the port to connect <b>${partName(first.uid)} · ${portWorld(first.uid, first.i)?.name || ''}</b> to`
        : '<b>Air tubing</b> — click a port (<span style="color:#3ccf6e">●</span> free, <span style="color:#ff9f43">●</span> in use), then another port';
      return { html, extra: segs(TUBE_COLORS.map(([c, n]) => [c, n]), lastColor, (c) => { lastColor = c; refreshHint(); }),
        actions: [{ label: 'Done', primary: true, run: () => endTool() }] };
    },
    done: () => endTool(),
    cleanup() { tubingOn = false; first = null; rebuildMarkers(); },
  });
  rebuildMarkers();
}
let lastColor = TUBE_COLORS[0][0];

// right-click on a tube
const rc = new THREE.Raycaster();
function tubeContext(ray) {
  rc.ray.copy(ray);
  const h = rc.intersectObjects(tubeGroup.children.filter((o) => o.userData.pick), false)[0]; if (!h) return null;
  const t = doc.bands.get(h.object.userData.band); if (!t) return null;
  return {
    distance: h.distance,
    items: () => [
      { header: `Air tube: ${partName(t.parts[0])} → ${partName(t.parts[1])}` },
      { label: 'Colour', sub: TUBE_COLORS.map(([c, n]) => ({ label: n, swatch: c, run: () => { checkpoint('Tube colour'); t.color = c; emit('edit'); } })) },
      { label: 'Select the two parts', run: () => select(t.parts) },
      '-',
      { label: 'Delete tube', run: () => { checkpoint('Delete tube'); doc.bands.delete(t.uid); emit('edit'); toast('Tube deleted'); } },
    ],
  };
}

// ---------------- air check ----------------
// Air zones: ports joined inside a part share a zone (a tee's three ends, each straight fitting's two ends). Tubes join
// zones into networks. The control unit's valves can connect each side's P to its A or B, so for "does air reach X"
// those edges count too, but a network that contains both A and B of one side (or a P and its own output) is a short.
export function airCheck() {
  const parts = [...doc.parts.values()].filter((p) => isPneu(p.type));
  const issues = []; // {sev:'err'|'warn'|'info', text, parts:[uids]}
  const add = (sev, text, uids) => { if (!issues.some((i) => i.sev === sev && i.text === text)) issues.push({ sev, text, parts: [...new Set(uids)] }); };
  const nm = (u) => partName(u);
  const P = (u) => portsOf(doc.parts.get(u).type);
  const R = (u) => P(u).role;
  const pname = (u, i) => `${nm(u)} · ${P(u)[i].name}`;
  const zoneOf = (u, i) => u + '#' + R(u).zones.findIndex((zz) => zz.includes(i));
  // every zone and what it is
  const zones = new Map(); // zone -> {kind, uid, ports:[i], side, cu}
  for (const p of parts) {
    const r = R(p.uid);
    r.zones.forEach((zz, z) => { const q = P(p.uid)[zz[0]]; zones.set(p.uid + '#' + z, { kind: r.kind, uid: p.uid, ports: zz, side: q.side, cu: q.cu, end: q.end }); });
  }
  // tubes that still make sense
  const valid = tubes().filter((t) => t.parts.every((u, k) => doc.parts.get(u) && P(u)?.[t.ports[k]]));
  const use = new Map(); // 'uid:i' -> [tube uids]
  for (const t of valid) t.parts.forEach((u, k) => { const key = u + ':' + t.ports[k]; (use.get(key) || use.set(key, []).get(key)).push(t.uid); });
  const used = (u, i) => use.has(u + ':' + i);
  for (const [key, list] of use) if (list.length > 1) { const [u, i] = key.split(':'); add('err', `${pname(u, +i)}: ${list.length} tubes on one barb — a barb takes one tube (use a tee fitting to split)`, [u]); }
  for (const t of valid) if (t.parts[0] === t.parts[1] && zoneOf(t.parts[0], t.ports[0]) === zoneOf(t.parts[1], t.ports[1])) add('err', `A tube joins ${nm(t.parts[0])} to itself — air goes round in a circle`, [t.parts[0]]);

  // networks joined by tubes only (union-find); a tube joining a network to itself is a loop
  const parent = new Map([...zones.keys()].map((z) => [z, z]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (const t of valid) {
    const ra = find(zoneOf(t.parts[0], t.ports[0])), rb = find(zoneOf(t.parts[1], t.ports[1]));
    if (ra === rb) { if (t.parts[0] !== t.parts[1]) add('err', `Tubing loop: the tube from ${nm(t.parts[0])} to ${nm(t.parts[1])} closes a circle`, t.parts); }
    else parent.set(ra, rb);
  }
  const nets = new Map(); for (const [z, k] of zones) { const r = find(z); (nets.get(r) || nets.set(r, []).get(r)).push({ z, ...k }); }
  const netOf = (u, i) => nets.get(find(zoneOf(u, i))) || [];
  const netOfZone = (z) => nets.get(find(z)) || [];
  const kinds = (list, kind) => list.filter((x) => x.kind === kind);
  const cuIn = (list) => list.filter((x) => x.kind === 'cu' && x.cu === 'P');
  const cuOut = (list) => list.filter((x) => x.kind === 'cu' && x.cu !== 'P');
  const sideKey = (x) => x.uid + '/' + x.side;

  // control unit sides: shorts, supply
  const supplyOk = new Map(); // sideKey -> true when its P is fed by a pump
  for (const p of parts.filter((x) => R(x.uid).kind === 'cu')) {
    const ports = P(p.uid);
    for (const side of [1, 2]) {
      const idx = ports.map((q, i) => (q.side === side ? i : -1)).filter((i) => i >= 0); if (!idx.length) continue;
      const pi = idx.find((i) => ports[i].cu === 'P'); const outs = idx.filter((i) => i !== pi);
      const label = `${nm(p.uid)} · side ${side}`;
      const anyOut = outs.some((i) => used(p.uid, i));
      if (!used(p.uid, pi)) { if (anyOut) add('err', `${label}: P (air in) has no tube, so this side has no air to send out`, [p.uid]); continue; }
      const sup = netOf(p.uid, pi);
      if (outs.some((i) => used(p.uid, i) && find(zoneOf(p.uid, i)) === find(zoneOf(p.uid, pi)))) { add('err', `${label}: an output is tubed back to its own air supply — the valve can't do anything`, [p.uid]); continue; }
      if (outs.length === 2 && used(p.uid, outs[0]) && find(zoneOf(p.uid, outs[0])) === find(zoneOf(p.uid, outs[1]))) add('err', `${label}: A and B are joined together through the tubing — the cylinder can't move`, [p.uid]);
      if (!kinds(sup, 'pump').length) add('err', `${label}: its air supply doesn't reach the pump`, [p.uid, ...sup.map((x) => x.uid)]);
      else supplyOk.set(p.uid + '/' + side, true);
      if (kinds(sup, 'cylinder').length) add('err', `${label}: a cylinder is on the supply line (P) — connect cylinders to A and B instead`, [p.uid, ...kinds(sup, 'cylinder').map((x) => x.uid)]);
      for (const i of outs) if (!used(p.uid, i)) add('warn', `${pname(p.uid, i)} is open — air escapes here whenever the valve switches to it`, [p.uid]);
    }
  }
  // pumps and tanks
  const pumps = parts.filter((x) => R(x.uid).kind === 'pump'), tanks = parts.filter((x) => R(x.uid).kind === 'tank');
  for (const p of pumps) {
    if (!used(p.uid, 0)) { add('err', `${nm(p.uid)} has no tube on its air outlet`, [p.uid]); continue; }
    const list = netOf(p.uid, 0);
    if (!cuIn(list).length) add('err', `${nm(p.uid)}: its tubing doesn't reach the P (air in) port of a control unit`, [p.uid, ...list.map((x) => x.uid)]);
    if (cuOut(list).length) add('err', `${nm(p.uid)} is tubed straight to a control-unit output (A / B) — use P, the air-in port`, [p.uid, ...cuOut(list).map((x) => x.uid)]);
    if (!kinds(list, 'tank').length) add('warn', `${nm(p.uid)} has no air tank on its line — it works, but the cylinders will be slow (add a tank with a tee fitting)`, [p.uid]);
    if (kinds(list, 'pump').length > 1 && kinds(list, 'pump')[0].uid === p.uid) add('info', `${kinds(list, 'pump').length} pumps share one air line`, kinds(list, 'pump').map((x) => x.uid));
  }
  for (const p of tanks) {
    if (!used(p.uid, 0)) { add('warn', `${nm(p.uid)} is not connected — tee it into the line between the pump and the control unit`, [p.uid]); continue; }
    const list = netOf(p.uid, 0);
    if (!kinds(list, 'pump').length) add('err', `${nm(p.uid)} is not connected to a pump, so it never fills`, [p.uid, ...list.map((x) => x.uid)]);
    if (cuOut(list).length && !cuIn(list).length) add('err', `${nm(p.uid)} is tubed to a control-unit output (A / B) — it belongs on the supply side`, [p.uid, ...cuOut(list).map((x) => x.uid)]);
  }
  // fittings: open ends leak once any end is in use
  for (const p of parts.filter((x) => R(x.uid).kind === 'fitting')) {
    for (const zz of R(p.uid).zones) {
      if (!zz.some((i) => used(p.uid, i))) continue;
      for (const i of zz) if (!used(p.uid, i)) add('err', `${pname(p.uid, i)} is open — air leaks out here`, [p.uid]);
    }
  }
  // cylinders: both ends should go to A and B of the same control-unit side
  let good = 0;
  const cyls = parts.filter((x) => R(x.uid).kind === 'cylinder');
  for (const c of cyls) {
    const ports = P(c.uid); const fed = []; let bad = false;
    ports.forEach((q, i) => {
      if (!used(c.uid, i)) return;
      const list = netOf(c.uid, i);
      if (kinds(list, 'pump').length || kinds(list, 'tank').length || cuIn(list).length) { bad = true; add('err', `${pname(c.uid, i)} is on the air supply line — it has to go through the control unit (A or B) to be switched`, [c.uid, ...list.map((x) => x.uid)]); return; }
      const outs = cuOut(list);
      if (!outs.length) { bad = true; add('err', `${pname(c.uid, i)}: the tubing doesn't reach the control unit, so no air gets here`, [c.uid, ...list.map((x) => x.uid)]); return; }
      if (outs.length > 1) add('warn', `${pname(c.uid, i)} is fed by ${outs.length} control-unit outputs at once`, [c.uid, ...outs.map((x) => x.uid)]);
      for (const o of outs) fed.push({ i, o });
    });
    const tubed = ports.map((_, i) => used(c.uid, i));
    if (!tubed.some(Boolean)) { add('err', `${nm(c.uid)} has no tubing — it gets no air`, [c.uid]); continue; }
    if (bad) continue;
    if (!tubed.every(Boolean)) {
      const open = ports.findIndex((_, i) => !tubed[i]);
      add('warn', `${pname(c.uid, open)} has no tube — single-acting: air only drives one way and this barb vents (connect both ends to A and B for push and pull)`, [c.uid]);
    } else {
      const sides = new Set(fed.map((f) => sideKey(f.o)));
      if (find(zoneOf(c.uid, 0)) === find(zoneOf(c.uid, 1)))
        add('err', `${nm(c.uid)}: both ends are tubed to the same line — one end must go to A and the other to B`, [c.uid, ...fed.map((f) => f.o.uid)]);
      else if (sides.size > 1) add('warn', `${nm(c.uid)}: its two ends go to different control-unit sides — it only moves if both sides switch together (use A and B of one side)`, [c.uid, ...fed.map((f) => f.o.uid)]);
    }
    const supplied = fed.length && fed.every((f) => supplyOk.get(sideKey(f.o)));
    if (fed.length && !supplied) {
      const f = fed.find((x) => !supplyOk.get(sideKey(x.o)));
      add('err', `${nm(c.uid)} gets no air: ${nm(f.o.uid)} side ${f.o.side} is not fed by the pump`, [c.uid, f.o.uid]);
    }
    if (supplied && !issues.some((x) => x.sev === 'err' && x.parts.includes(c.uid))) good++;
  }
  if (parts.length) {
    if (!pumps.length) add('err', 'There is no pump — nothing supplies air (add a Pneumatic Pump)', []);
    if (!parts.some((x) => R(x.uid).kind === 'cu')) add('err', 'There is no control unit — the cylinders can\'t be switched (add a Pneumatic Control Unit)', []);
    if (!cyls.length) add('info', 'There are no cylinders yet — nothing will move', []);
  }
  const errors = issues.filter((i) => i.sev === 'err').length;
  return { ok: parts.length > 0 && errors === 0, errors, warnings: issues.filter((i) => i.sev === 'warn').length, issues, cylinders: cyls.length, good, parts: parts.length, tubes: valid.length };
}

function showAirCheck() {
  injectStyles();
  const r = airCheck();
  const body = el('div', {});
  if (!r.parts) {
    body.append(el('div', { class: 'mech-summary bad' }, 'No pneumatic parts in this robot.'), el('div', { class: 'muted' }, 'Add a pump, air tank, control unit and cylinder from Parts › Electronics › Pneumatics, then connect them with Build › Connect air tubing.'));
  } else {
    body.append(el('div', { class: 'mech-summary ' + (r.ok ? 'ok' : 'bad') },
      r.ok ? (r.cylinders === 0 ? 'No leaks found — but there is no cylinder yet' : (r.cylinders === 1 ? 'Air check passed — the cylinder gets air from the pump through the control unit' : `Air check passed — all ${r.cylinders} cylinders get air from the pump through the control unit`) + (r.warnings ? ` (${r.warnings} thing${r.warnings === 1 ? '' : 's'} to check)` : '')) : `${r.errors} problem${r.errors === 1 ? '' : 's'} found`));
    const order = { err: 0, warn: 1, info: 2 }; const label = { err: 'Problem', warn: 'Check', info: 'Note' };
    const list = el('div', { class: 'mech-list' });
    for (const it of [...r.issues].sort((a, b) => order[a.sev] - order[b.sev])) {
      const row = el('div', { class: 'mech-row' + (it.parts.length ? ' clickable' : '') }, el('span', { class: 'mech-badge ' + it.sev }, label[it.sev]), el('div', { class: 'mech-name' }, it.text));
      if (it.parts.length) row.addEventListener('click', () => { select(it.parts); fitView(new Set(it.parts)); m.close(); });
      list.append(row);
    }
    if (!r.issues.length) list.append(el('div', { class: 'muted' }, 'Every port is connected and nothing leaks.'));
    body.append(list, el('div', { class: 'muted small', style: { marginTop: '10px' } }, `${r.parts} pneumatic parts · ${r.tubes} tubes. Click a row to select its parts.`));
  }
  const m = modal('Air check', body, { width: 600, actions: [{ label: 'Connect tubing…', run: () => tubingTool() }, { label: 'Close', primary: true }] });
}

// ---------------- init ----------------
export function init() {
  injectStyles();
  vp.extraGroup.add(tubeGroup, markerGroup);
  features.tubing = tubingTool;
  checks.air = showAirCheck;
  addContextProvider(tubeContext);
  onChange(() => {
    // tubes need their parts' defs for the port positions
    const need = new Set(); for (const t of tubes()) for (const u of t.parts) { const p = doc.parts.get(u); if (p && !getDefSync(p.type)) need.add(p.type); }
    if (need.size) Promise.all([...need].map((t) => loadDef(t).catch(() => null))).then(() => { rebuildTubes(); rebuildMarkers(); });
    rebuildTubes(); rebuildMarkers();
  });
  vp.onFrame.add(() => { if (!tubes().length && !tubeGroup.children.length) return; const k = liveKey(); if (k !== tubeKey) { rebuildTubes(); if (tubingOn) rebuildMarkers(); } });
  window.cadMech = Object.assign(window.cadMech || {}, { airCheck, portWorld, portsOf, tubeCurve });
}
