// Feature module: check (see features.js). Registers checks.build / overlap / drop / mass. Results show in one panel
// docked at the left of the viewport: every finding is a row, clicking it selects and frames the parts involved, and
// the parts with problems are tinted red until the panel closes. Nothing here edits the document.
import * as THREE from 'three';
import { checks, features } from './features.js';
import { doc, onChange } from './doc.js';
import { vp, fitView, applyLook } from './viewport.js';
import { getDefSync, byId } from './library.js';
import { select, onApp } from './interact.js';
import { connectionGraph, overlapCount, tireOnHub, TIRE_GRIP, stuckPins, worldBoxOf, partConn } from './snap.js';
import { massOf } from './ops.js';
import { el, PITCH } from './util.js';
import { analyze, claimMotion, releaseMotion, partName, gearInfo, MOTOR_TYPE } from './feat-motion-kin.js';

const IN = 25.4;
const LIMIT = { short: 11 * IN, long: 20 * IN, tall: 15 * IN }; // VEX IQ starting size, inches -> mm
const TITLES = { build: 'Can it be built?', overlap: 'Overlapping parts', drop: 'Drop test', mass: 'Mass and size' };

const S = { kind: null, panel: null, tinted: new Set(), marker: null, timer: 0, drop: null, result: null, activeRow: null };

// Findings of a check as data (for the Codex tools); no panel, no tints.
export function checkData(kind) {
  if (!doc.parts.size) return { summary: { level: 'info', text: 'Nothing to check yet: the model is empty.' }, rows: [] };
  const r = kind === 'build' ? checkBuild() : kind === 'overlap' ? checkOverlap() : kind === 'mass' ? checkMass() : null;
  if (!r) return null;
  return { summary: r.summary, intro: r.intro, rows: (r.rows || []).map((x) => ({ level: x.level, text: x.text, sub: x.sub, parts: x.parts })), extra: r.extra ? r.extra.innerText : undefined };
}
export function init() {
  injectStyles();
  checks.build = () => openCheck('build');
  checks.overlap = () => openCheck('overlap');
  checks.drop = () => openCheck('drop');
  checks.mass = () => openCheck('mass');
  vp.onFrame.add(frame);
  onApp((r) => { if (r === 'escape' && S.panel) closePanel(); });
  window.addEventListener('cad-mode', () => { if (S.panel && features.codeOpen()) closePanel(); });   // it would cover Code mode's Run button
  onChange((why) => {
    if (!S.kind) return;
    if (why === 'load') return closePanel();   // another robot: these results aren't about it
    if (S.drop) abortDrop();
    clearTimeout(S.timer);
    S.timer = setTimeout(() => { if (S.kind && S.kind !== 'drop') run(S.kind); else if (S.kind === 'drop') markStale(); }, 350);
  });
}

// ---------------- panel ----------------
function openCheck(kind) {
  if (!S.panel) { S.panel = el('div', { class: 'chk-panel' }); document.querySelector('#viewport').append(S.panel); }
  if (S.drop) abortDrop();
  S.kind = kind;
  run(kind);
  if (kind === 'drop' && doc.parts.size) startDrop(); // the menu item means "drop it now"
}
function closePanel() {
  if (S.drop) abortDrop();
  clearTimeout(S.timer);
  setTint([]); setMarker(null);
  S.panel?.remove(); S.panel = null; S.kind = null; S.result = null;
}
function run(kind) {
  let res;
  try {
    if (!doc.parts.size) res = { summary: { level: 'info', text: 'Nothing to check yet — add some parts first.' }, rows: [] };
    else res = kind === 'build' ? checkBuild() : kind === 'overlap' ? checkOverlap() : kind === 'mass' ? checkMass() : prepareDrop();
  } catch (e) { console.error(e); res = { summary: { level: 'bad', text: 'This check hit a snag: ' + e.message }, rows: [] }; }
  S.result = res;
  render();
}
const ICON = { bad: '✕', warn: '!', ok: '✓', info: 'i' };
function render() {
  const P = S.panel; if (!P) return; const R = S.result || { rows: [] };
  P.innerHTML = '';
  const again = S.kind === 'drop'
    ? el('button', { class: 'btn small primary', onmousedown: (e) => e.preventDefault(), onclick: startDrop, disabled: !!S.drop }, S.drop ? 'Dropping…' : '▶ Drop it')
    : el('button', { class: 'icon-btn', title: 'Check again', onmousedown: (e) => e.preventDefault(), onclick: () => run(S.kind) }, '↻');
  P.append(el('div', { class: 'chk-head' }, el('span', { class: 'chk-title' }, TITLES[S.kind]), el('span', { class: 'chk-tools' }, again, el('button', { class: 'icon-btn', title: 'Close', onclick: closePanel }, '✕'))));
  const body = el('div', { class: 'chk-body' });
  if (R.summary) body.append(el('div', { class: 'chk-summary ' + R.summary.level }, el('span', { class: 'chk-badge ' + R.summary.level }, ICON[R.summary.level]), el('span', {}, R.summary.text)));
  if (R.intro) body.append(el('div', { class: 'chk-intro' }, R.intro));
  if (R.extra) body.append(R.extra);
  for (const r of R.rows) {
    const parts = (r.parts || []).filter((u) => doc.parts.has(u));
    const row = el('div', { class: 'chk-row ' + r.level + (parts.length ? ' click' : ''), title: parts.length ? 'Click to show these parts' : null },
      el('span', { class: 'chk-badge ' + r.level }, ICON[r.level]),
      el('div', { class: 'chk-text' }, el('div', {}, r.text), r.sub ? el('div', { class: 'chk-sub' }, r.sub) : null));
    if (parts.length) row.addEventListener('click', () => { S.panel.querySelectorAll('.chk-row.on').forEach((x) => x.classList.remove('on')); row.classList.add('on'); select(parts); fitView(new Set(parts)); });
    body.append(row);
  }
  if (R.foot) body.append(el('div', { class: 'chk-foot' }, R.foot));
  P.append(body);
  setTint(R.tint || []);
  setMarker(R.marker || null);
}
function markStale() {
  if (!S.panel || S.kind !== 'drop') return;
  run('drop');
}

// red tint on offending parts; re-applied if something (hover, a scene sync) resets the look
function setTint(uids) {
  const keep = new Set(uids.filter((u) => doc.parts.has(u)));
  for (const u of S.tinted) if (!keep.has(u)) { const m = vp.meshes.get(u), p = doc.parts.get(u); if (m && p) applyLook(m, p); }
  S.tinted = keep; vp.needsRender = true;
}
function frame(dt) {
  for (const u of S.tinted) {
    const m = vp.meshes.get(u), p = doc.parts.get(u);
    if (m && p && !(m.userData.lookKey || '').endsWith('r')) { applyLook(m, p, 'r'); vp.needsRender = true; }
  }
  if (S.drop) stepDrop(dt);
}

// ---------------- helpers ----------------
const nameOf = (u) => { const p = doc.parts.get(u); if (!p) return 'part'; const g = gearInfo(p.type); return g && !g.sprocket ? `${g.N} Tooth Gear` : partName(p); };
function groupLabel(uids) {
  if (uids.length === 1) return nameOf(uids[0]);
  // name it after its biggest part
  let big = uids[0], bv = -1;
  for (const u of uids) { const p = doc.parts.get(u); const info = byId.get(p?.type); if (!p || info?.cat === 'Pins') continue; const v = getDefSync(p.type)?.vol || 0; if (v > bv) { bv = v; big = u; } }
  return `${nameOf(big)} and ${uids.length - 1} more part${uids.length > 2 ? 's' : ''}`;
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function adjacency(edges) {
  const adj = new Map(); for (const u of doc.parts.keys()) adj.set(u, new Set());
  for (const e of edges) { if (!adj.has(e.male) || !adj.has(e.female)) continue; adj.get(e.male).add(e.female); adj.get(e.female).add(e.male); }
  return adj;
}
function components(adj, skip) {
  const seen = new Set(skip || []); const out = [];
  for (const u of adj.keys()) {
    if (seen.has(u)) continue;
    const comp = []; const st = [u]; seen.add(u);
    while (st.length) { const x = st.pop(); comp.push(x); for (const y of adj.get(x)) if (!seen.has(y)) { seen.add(y); st.push(y); } }
    out.push(comp);
  }
  return out;
}
const massSum = (uids) => uids.reduce((s, u) => s + massOf(doc.parts.get(u).type), 0);
function biggest(comps) { let best = null; for (const c of comps) if (!best || c.length > best.length || (c.length === best.length && massSum(c) > massSum(best))) best = c; return best; }
const isPinPart = (u, edgesOf) => { const es = edgesOf.get(u) || []; return es.length > 0 && es.every((e) => e.male === u && e.mt === 'P' && e.ft === 'H'); };
function edgesByPart(edges) { const m = new Map(); for (const e of edges) for (const u of [e.male, e.female]) (m.get(u) || m.set(u, []).get(u)).push(e); return m; }

// Pieces of the main robot that hang on a single pin: remove that pin and they come away.
function singlePinPieces(main, adj, edgesOf) {
  const mainSet = new Set(main); const pieces = [];
  for (const u of main) {
    if (!isPinPart(u, edgesOf)) continue;
    const nb = [...adj.get(u)].filter((x) => mainSet.has(x)); if (nb.length < 2) continue;
    // components of the main robot without this pin
    const seen = new Set([u]); const comps = [];
    for (const s of nb) {
      if (seen.has(s)) continue;
      const comp = []; const st = [s]; seen.add(s);
      while (st.length) { const x = st.pop(); comp.push(x); for (const y of adj.get(x)) if (mainSet.has(y) && !seen.has(y)) { seen.add(y); st.push(y); } }
      comps.push(comp);
    }
    if (comps.length < 2) continue;
    // the rest of the robot is everything not in the smaller pieces (parts not reached from the pin's neighbours stay too)
    const bigC = biggest(comps);
    for (const c of comps) if (c !== bigC) pieces.push({ pin: u, parts: c });
  }
  return pieces;
}

// ---------------- Can it be built? ----------------
function checkBuild() {
  const edges = connectionGraph(); const adj = adjacency(edges); const edgesOf = edgesByPart(edges);
  const comps = components(adj); const main = biggest(comps); const mainSet = new Set(main);
  const rows = []; const tint = new Set();
  // 1. loose parts
  const loose = comps.filter((c) => c !== main).sort((a, b) => b.length - a.length);
  for (const c of loose) {
    const touching = c.some((u) => { const b = worldBoxOf(doc.parts.get(u)); if (!b) return false; const bb = b.clone().expandByScalar(0.5); return main.some((v) => { const o = worldBoxOf(doc.parts.get(v)); return o && o.intersectsBox(bb); }); });
    rows.push({
      level: 'bad', parts: c,
      text: touching ? `${groupLabel(c)} ${c.length > 1 ? 'are' : 'is'} only resting against the robot` : c.length === 1 ? `${nameOf(c[0])} isn't attached to the robot` : `${groupLabel(c)} aren't attached to the robot`,
      sub: touching ? 'It touches the robot, but no pin or shaft holds it there, so it will fall off. Pin it into a hole.' : 'Nothing connects it to the rest of the robot. Pin it on, or delete it if it was left over.',
    });
    c.forEach((u) => tint.add(u));
  }
  // 2. pieces held by a single pin
  for (const pc of singlePinPieces(main, adj, edgesOf)) {
    const label = groupLabel(pc.parts);
    rows.push({ level: 'warn', parts: [...pc.parts, pc.pin], text: `${label} is held on by just one pin`, sub: 'It will spin around that pin (fine if it should swing) and can pop off. Add a second pin in another hole to lock it.' });
    pc.parts.forEach((u) => tint.add(u)); tint.add(pc.pin);
  }
  // 3. shafts that can slide out
  for (const p of doc.parts.values()) {
    if (!mainSet.has(p.uid)) continue;
    const r = shaftCanSlide(p, edgesOf.get(p.uid) || []);
    if (r) { rows.push({ level: 'warn', parts: [p.uid], text: `${partName(p)} can slide out`, sub: r }); tint.add(p.uid); }
  }
  const bad = rows.filter((r) => r.level === 'bad').length, warn = rows.length - bad;
  let summary;
  if (!rows.length) summary = { level: 'ok', text: `Looks buildable! All ${plural(doc.parts.size, 'part')} are held together.` };
  else if (!bad) summary = { level: 'warn', text: `Looks buildable! ${plural(warn, 'thing')} to look at.` };
  else summary = { level: 'bad', text: `${plural(bad, 'problem')} to fix` + (warn ? ` and ${plural(warn, 'thing')} to look at.` : '.') };
  return { summary, rows, tint: [...tint], foot: `Checked ${plural(doc.parts.size, 'part')}: loose parts, parts on a single pin, and shafts with nothing to stop them sliding out.` };
}

// A shaft is kept in place along its length by things that grip it (rubber shaft collars, its own cap) pressing
// against parts it passes through, or by the bottom of a motor socket. Returns a reason if one side is free.
function shaftCanSlide(p, es) {
  const own = es.filter((e) => e.male === p.uid && e.mt === 'S'); if (!own.length) return null;
  const info = byId.get(p.type); if (!info || info.cat !== 'Shafts') return null;
  if (/Motor Snap Shaft/.test(info.name) && own.some((e) => doc.parts.get(e.female)?.type === MOTOR_TYPE && e.ft === 'A')) return null;   // its barbs lock it into the motor
  const axis = own[0].a.clone().normalize(); const o = new THREE.Vector3().fromArray(p.m, 12);
  const t = (v) => v.clone().sub(o).dot(axis);
  const blockers = [], grips = []; let plusStop = false, minusStop = false;
  for (const e of own) {
    const f = doc.parts.get(e.female); if (!f) continue;
    if (f.type === MOTOR_TYPE && e.ft === 'A') {
      const mc = partConn(f)[e.fi]; const into = -Math.sign(mc.a.dot(axis)); // the socket's bottom is inside the motor
      if (into > 0) plusStop = true; else minusStop = true;
      blockers.push(t(e.p)); continue;
    }
    if (e.ft === 'H') blockers.push(t(e.p));
    else if (e.ft === 'A' && /Collar/i.test(partName(f))) grips.push(t(e.p));
  }
  if (!blockers.length) return null; // only things that turn with it: not held by the frame at all (a loose part check covers it)
  if (/Capped/.test(info.name)) { const def = getDefSync(p.type); const cap = new THREE.Vector3(0, 0, def.box.max.z).applyMatrix4(new THREE.Matrix4().fromArray(p.m)); grips.push(t(cap)); }
  const plus = plusStop || grips.some((g) => blockers.some((b) => g < b - 0.1));
  const minus = minusStop || grips.some((g) => blockers.some((b) => g > b + 0.1));
  if (plus && minus) return null;
  if (!plus && !minus) return 'Nothing stops it sliding either way. Put a rubber shaft collar on each end (or use a capped shaft).';
  return 'Nothing stops it sliding out on one side. Put a rubber shaft collar on the open end.';
}

// ---------------- Overlapping parts ----------------
function checkOverlap() {
  const edges = connectionGraph();
  const linked = new Set(); for (const e of edges) { linked.add(e.male + '|' + e.female); linked.add(e.female + '|' + e.male); }
  let model = null; try { model = analyze(); } catch (e) { /* gears only */ }
  if (model) for (const g of model.meshes) { linked.add(g.a.uid + '|' + g.b.uid); linked.add(g.b.uid + '|' + g.a.uid); }
  const list = [];
  for (const p of doc.parts.values()) { const def = getDefSync(p.type); const b = worldBoxOf(p); if (!def || !b) continue; list.push({ p, def, b: b.clone().expandByScalar(-0.6), M: new THREE.Matrix4().fromArray(p.m) }); }
  list.sort((a, b) => a.b.min.x - b.b.min.x);
  const pairs = [];
  for (let i = 0; i < list.length; i++) {
    const A = list[i];
    for (let j = i + 1; j < list.length; j++) {
      const B = list[j]; if (B.b.min.x > A.b.max.x) break;
      if (!A.b.intersectsBox(B.b) || linked.has(A.p.uid + '|' + B.p.uid)) continue;
      const lim = tireOnHub(A.def, A.M, B.def, B.M) ? TIRE_GRIP : 4, n = overlapCount(A.def, A.M, B.def, B.M, lim);
      if (n > lim) pairs.push({ a: A.p.uid, b: B.p.uid, deep: overlapCount(A.def, A.M, B.def, B.M, 120) > 120 });
    }
  }
  // pins through the thin web of a gear or plate, which the test above can't see
  const got = new Set(pairs.map((x) => x.a + '|' + x.b));
  for (const k of stuckPins(edges)) { if (!k.through || got.has(k.male + '|' + k.female) || got.has(k.female + '|' + k.male)) continue; got.add(k.male + '|' + k.female); pairs.push({ a: k.male, b: k.female, deep: true, noHole: true }); }
  pairs.sort((x, y) => y.deep - x.deep);
  const rows = pairs.map((x) => ({ level: 'bad', parts: [x.a, x.b], text: `${nameOf(x.a)} and ${nameOf(x.b)} overlap`, sub: x.noHole ? 'There is no hole there: turn the part until one of its holes is on the pin.' : x.deep ? 'They go right through each other.' : 'They dig into each other a little.' }));
  const summary = pairs.length ? { level: 'bad', text: `${plural(pairs.length, 'pair')} of parts overlap — real parts can't do that.` } : { level: 'ok', text: `No overlapping parts. Checked ${plural(list.length, 'part')}.` };
  return { summary, rows, tint: pairs.flatMap((x) => [x.a, x.b]), foot: 'Pins and shafts sitting in their holes, and gears meshing, are not counted.' };
}

// ---------------- Mass and size ----------------
const ptCache = new Map(); // def id -> Float32Array of hull-ish points (all vertices, decimated)
function defPoints(def) {
  let pts = ptCache.get(def.id); if (pts) return pts;
  const pos = def.geom.attributes.position.array; const n = pos.length / 3; const step = Math.max(1, Math.floor(n / 3000));
  pts = new Float32Array(Math.ceil(n / step) * 3 + 24); let k = 0;
  for (let i = 0; i < n; i += step) { pts[k++] = pos[i * 3]; pts[k++] = pos[i * 3 + 1]; pts[k++] = pos[i * 3 + 2]; }
  const b = def.box; for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) { /* box corners only if the mesh is empty */ if (n === 0) { pts[k++] = x; pts[k++] = y; pts[k++] = z; } }
  pts = pts.slice(0, k); ptCache.set(def.id, pts); return pts;
}
function preciseBox(parts) {
  const box = new THREE.Box3(); const v = new THREE.Vector3(); const M = new THREE.Matrix4();
  for (const p of parts) {
    const def = getDefSync(p.type); if (!def) continue; M.fromArray(p.m); const pts = defPoints(def);
    for (let i = 0; i < pts.length; i += 3) { v.set(pts[i], pts[i + 1], pts[i + 2]).applyMatrix4(M); box.expandByPoint(v); }
  }
  return box;
}
const fmtIn = (mm) => (mm / IN).toFixed(1) + ' in';
function checkMass() {
  const parts = [...doc.parts.values()].filter((p) => getDefSync(p.type));
  if (!parts.length) return { summary: { level: 'info', text: 'Nothing to weigh: this computer doesn’t have the parts of this robot.' }, rows: [], tint: [] };
  let total = 0; const com = new THREE.Vector3(); const byType = new Map();
  for (const p of parts) {
    const m = massOf(p.type); total += m;
    const c = getDefSync(p.type).center.clone().applyMatrix4(new THREE.Matrix4().fromArray(p.m)); com.addScaledVector(c, m);
    const r = byType.get(p.type) || { type: p.type, n: 0, m: 0, uids: [] }; r.n++; r.m += m; r.uids.push(p.uid); byType.set(p.type, r);
  }
  if (total > 0) com.divideScalar(total);
  const box = preciseBox(parts); const size = box.getSize(new THREE.Vector3());
  const [x, y, z] = [size.x, size.y, size.z];
  // starting size: 11 x 20 in footprint, 15 in tall; try both ways round on the floor
  const fitA = x <= LIMIT.short + 0.01 && y <= LIMIT.long + 0.01, fitB = x <= LIMIT.long + 0.01 && y <= LIMIT.short + 0.01, fitZ = z <= LIMIT.tall + 0.01;
  let fitText, fitLevel;
  if ((fitA || fitB) && fitZ) {
    fitLevel = 'ok';
    fitText = fitA && fitB ? 'Fits the 11 × 20 × 15 in starting size, either way round.' : fitA ? `Fits the 11 × 20 × 15 in starting size with its left–right side (${fmtIn(x)}) along the 11 in side.` : `Fits the 11 × 20 × 15 in starting size with its front–back side (${fmtIn(y)}) along the 11 in side.`;
  } else {
    fitLevel = 'bad';
    const over = (a, b) => Math.max(0, a - b);
    const oa = over(x, LIMIT.short) + over(y, LIMIT.long), ob = over(x, LIMIT.long) + over(y, LIMIT.short);
    const bits = [];
    if (!(fitA || fitB)) {
      const [w, l] = oa <= ob ? [[x, LIMIT.short, 'left–right'], [y, LIMIT.long, 'front–back']] : [[x, LIMIT.long, 'left–right'], [y, LIMIT.short, 'front–back']];
      for (const [d, lim, nm] of [w, l]) if (d > lim + 0.01) bits.push(`${fmtIn(d - lim)} too long ${nm}`);
    }
    if (!fitZ) bits.push(`${fmtIn(z - LIMIT.tall)} too tall`);
    fitText = `Too big for the 11 × 20 × 15 in starting size: ${bits.join(', ')}.`;
  }
  const centre = box.getCenter(new THREE.Vector3());
  const dx = com.x - centre.x, dy = com.y - centre.y, h = com.z - box.min.z;
  const side = (d, pos, neg) => (Math.abs(d) < 3 ? null : `${Math.abs(d).toFixed(0)} mm ${d > 0 ? pos : neg}`);
  const off = [side(dx, 'right of', 'left of'), side(dy, 'behind', 'in front of')].filter(Boolean);
  const comText = `${h.toFixed(0)} mm above the bottom` + (off.length ? `, ${off.map((s) => s + ' the middle').join(' and ')}` : ', right in the middle');
  const low = h < z * 0.4;
  const table = el('div', { class: 'chk-table' },
    el('div', {}, ''), el('div', { class: 'h' }, 'mm'), el('div', { class: 'h' }, 'inches'), el('div', { class: 'h' }, 'pitches'),
    ...[['Left–right (X)', x], ['Front–back (Y)', y], ['Height (Z)', z]].flatMap(([n, v]) => [el('div', { class: 'n' }, n), el('div', {}, v.toFixed(0)), el('div', {}, (v / IN).toFixed(2)), el('div', {}, (v / PITCH).toFixed(1))]));
  const heavy = [...byType.values()].sort((a, b) => b.m - a.m).slice(0, 4);
  const rows = [
    { level: fitLevel, text: fitText, parts: [] },
    { level: 'info', text: `Centre of mass: ${comText}.`, sub: (low ? 'Nice and low — it will be hard to tip over.' : 'Fairly high up — it could tip when it stops or turns quickly.') + ' The yellow dot in the view marks it.', parts: [] },
    ...heavy.map((r) => ({ level: 'info', text: `${r.n}× ${byId.get(r.type)?.name || r.type}`, sub: `${r.m.toFixed(0)} g${total ? ` · ${(100 * r.m / total).toFixed(0)}% of the robot` : ''}`, parts: r.uids })),
  ];
  return {
    summary: { level: fitLevel === 'ok' ? 'ok' : 'warn', text: `${(total / 1000).toFixed(2)} kg (${(total / 453.6).toFixed(2)} lb) · ${plural(parts.length, 'part')}` },
    extra: table, rows, marker: { com, floor: box.min.z, r: Math.max(2.5, size.length() * 0.012) },
    foot: 'Masses are estimates from each part\'s volume (motors, the brain and batteries use their real weights).',
  };
}
function setMarker(m) {
  if (S.marker) { vp.extraGroup.remove(S.marker); S.marker.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); S.marker = null; }
  if (!m) { vp.needsRender = true; return; }
  const g = new THREE.Group(); g.renderOrder = 30;
  const mat = (c, o = 1) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, depthTest: false });
  const ball = new THREE.Mesh(new THREE.SphereGeometry(m.r, 20, 14), mat(0xffc21a)); ball.position.copy(m.com); ball.renderOrder = 31;
  const halo = new THREE.Mesh(new THREE.SphereGeometry(m.r * 1.9, 20, 14), mat(0xffc21a, 0.22)); halo.position.copy(m.com); halo.renderOrder = 30;
  const lineGeo = new THREE.BufferGeometry().setFromPoints([m.com.clone(), new THREE.Vector3(m.com.x, m.com.y, Math.min(m.floor, 0))]);
  const line = new THREE.Line(lineGeo, new THREE.LineDashedMaterial({ color: 0xffc21a, dashSize: m.r * 1.2, gapSize: m.r * 0.8, depthTest: false, transparent: true }));
  line.computeLineDistances(); line.renderOrder = 30;
  const ring = new THREE.Mesh(new THREE.RingGeometry(m.r * 1.6, m.r * 2.3, 32), mat(0xffc21a, 0.7)); ring.position.set(m.com.x, m.com.y, Math.min(m.floor, 0) + 0.2); ring.renderOrder = 30;
  g.add(halo, ball, line, ring);
  vp.extraGroup.add(g); S.marker = g; vp.needsRender = true;
}

// ---------------- Drop test ----------------
// The main robot falls as one rigid piece; loose parts and pieces hanging on one pin come away and tumble.
const DROP_H = 300, G = 9810, SLOW = 0.35;
function dropPieces() {
  const edges = connectionGraph(); const adj = adjacency(edges); const edgesOf = edgesByPart(edges);
  const comps = components(adj); const main = biggest(comps);
  const falling = [];
  for (const c of comps) if (c !== main) falling.push({ parts: c, why: 'loose' });
  const weak = singlePinPieces(main || [], adj, edgesOf).sort((a, b) => b.parts.length - a.parts.length);
  const taken = new Set();
  for (const w of weak) { if (w.parts.some((u) => taken.has(u))) continue; w.parts.forEach((u) => taken.add(u)); falling.push({ parts: w.parts, why: 'pin', pin: w.pin }); }
  const mainParts = (main || []).filter((u) => !taken.has(u));
  return { main: mainParts, falling };
}
function prepareDrop() {
  const { falling } = dropPieces();
  const rows = falling.map((f) => ({ level: f.why === 'loose' ? 'bad' : 'warn', parts: f.parts, text: `${groupLabel(f.parts)} will ${f.why === 'loose' ? 'fall off' : 'probably pop off'}`, sub: f.why === 'loose' ? 'It isn\'t attached to the robot.' : 'Only one pin holds it on.' }));
  return {
    summary: { level: 'info', text: 'Drop the robot from 30 cm onto the floor (in slow motion) and see what comes off.' },
    rows, intro: rows.length ? 'Likely to come off:' : null, tint: [],
    foot: 'The robot is put back exactly where it was afterwards.',
  };
}
function startDrop() {
  if (S.drop) return;
  const all = [...doc.parts.values()].filter((p) => getDefSync(p.type) && vp.meshes.get(p.uid));
  if (!all.length) return;
  claimMotion('drop', abortDrop);
  const { main, falling } = dropPieces();
  let minZ = Infinity; for (const p of all) minZ = Math.min(minZ, worldBoxOf(p).min.z);
  const lift = DROP_H - minZ;
  const mkPiece = (uids, kind) => {
    const ps = uids.map((u) => doc.parts.get(u)).filter((p) => p && getDefSync(p.type) && vp.meshes.get(p.uid)); if (!ps.length) return null;
    const rest = ps.map((p) => ({ uid: p.uid, M: new THREE.Matrix4().fromArray(p.m) }));
    const c0 = new THREE.Vector3(); let mt = 0;
    for (const p of ps) { const m = massOf(p.type); mt += m; c0.addScaledVector(getDefSync(p.type).center.clone().applyMatrix4(new THREE.Matrix4().fromArray(p.m)), m); }
    c0.divideScalar(mt || 1);
    const corners = [];
    for (const p of ps) { const b = worldBoxOf(p); for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) corners.push(new THREE.Vector3(x, y, z).sub(c0)); }
    while (corners.length > 600) corners.splice(Math.floor(Math.random() * corners.length), 1);
    return { kind, rest, c0, corners, off: new THREE.Vector3(0, 0, lift), v: new THREE.Vector3(), q: new THREE.Quaternion(), w: new THREE.Vector3(), landed: false, rest_: false };
  };
  const pieces = [];
  const mp = mkPiece(main, 'main'); if (mp) pieces.push(mp);
  for (const f of falling) { const pc = mkPiece(f.parts, f.why); if (pc) pieces.push(pc); }
  S.drop = { pieces, t: 0, phase: 'hold', impact: false, after: 0, falling, robotCentre: mp ? mp.c0.clone() : new THREE.Vector3() };
  S.result = { summary: { level: 'info', text: 'Dropping from 30 cm… (slow motion)' }, rows: [], tint: [] };
  // frame the camera on the robot and its starting height
  const box = new THREE.Box3(); for (const p of all) { const b = worldBoxOf(p); box.union(b); box.union(b.clone().translate(new THREE.Vector3(0, 0, lift))); }
  box.expandByVector(new THREE.Vector3(40, 40, 0));
  const c = box.getCenter(new THREE.Vector3()); const r = Math.max(60, box.getSize(new THREE.Vector3()).length() / 2);
  const dir = vp.camera.position.clone().sub(vp.controls.target).normalize(); if (dir.z < 0.15) { dir.z = 0.25; dir.normalize(); }
  vp.controls.target.copy(c); vp.camera.position.copy(c).addScaledVector(dir, (r / Math.sin(THREE.MathUtils.degToRad(vp.persp.fov / 2))) * 1.05); vp.controls.update();
  applyDrop(); render();
}
function applyDrop() {
  const T = new THREE.Matrix4(), R = new THREE.Matrix4(), B = new THREE.Matrix4(), M = new THREE.Matrix4();
  for (const pc of S.drop.pieces) {
    B.makeTranslation(-pc.c0.x, -pc.c0.y, -pc.c0.z); R.makeRotationFromQuaternion(pc.q); T.makeTranslation(pc.c0.x + pc.off.x, pc.c0.y + pc.off.y, pc.c0.z + pc.off.z);
    M.multiplyMatrices(T, R).multiply(B);
    for (const r of pc.rest) { const mesh = vp.meshes.get(r.uid); if (!mesh) continue; mesh.matrix.multiplyMatrices(M, r.M); mesh.matrixWorldNeedsUpdate = true; }
  }
  vp.needsRender = true;
}
const _v = new THREE.Vector3(), _q = new THREE.Quaternion();
function lowest(pc) { let m = Infinity; for (const c of pc.corners) { _v.copy(c).applyQuaternion(pc.q); m = Math.min(m, _v.z); } return pc.c0.z + pc.off.z + m; }
function stepDrop(dtReal) {
  const D = S.drop; D.t += dtReal;
  if (D.phase === 'hold') { if (D.t > 0.45) D.phase = 'fall'; return; }
  if (D.phase === 'done') { if (D.t > D.doneAt + 1.4) finishDrop(); return; }
  const sub = 4; const dt = (dtReal * SLOW) / sub;
  for (let k = 0; k < sub; k++) {
    for (const pc of D.pieces) {
      if (pc.rest_) continue;
      pc.v.z -= G * dt;
      pc.off.addScaledVector(pc.v, dt);
      if (pc.w.lengthSq() > 1e-6) { _q.setFromAxisAngle(_v.copy(pc.w).normalize(), pc.w.length() * dt); pc.q.premultiply(_q).normalize(); }
      const lo = lowest(pc);
      if (lo < 0) {
        pc.off.z -= lo;
        if (pc.v.z < 0) {
          const e = pc.kind === 'main' ? 0.18 : 0.42;
          if (pc.kind === 'main' && !D.impact) { D.impact = true; scatter(D); }
          pc.v.z = -pc.v.z * e; pc.v.x *= 0.7; pc.v.y *= 0.7; pc.w.multiplyScalar(0.72);
          if (pc.kind !== 'main' && pc.landed) pc.w.add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(2));
          pc.landed = true;
          if (Math.abs(pc.v.z) < 90 && pc.v.length() < 140) { pc.v.set(0, 0, 0); pc.w.set(0, 0, 0); pc.rest_ = true; }
        }
      }
    }
  }
  D.after = D.impact ? D.after + dtReal : 0;
  applyDrop();
  if ((D.impact && D.after > 3.2) || D.pieces.every((p) => p.rest_)) { D.phase = 'done'; D.doneAt = D.t; showDropResult(); }
}
function scatter(D) {
  for (const pc of D.pieces) {
    if (pc.kind === 'main') continue;
    const away = pc.c0.clone().sub(D.robotCentre); away.z = 0; if (away.lengthSq() < 1) away.set(Math.random() - 0.5, Math.random() - 0.5, 0); away.normalize();
    const kick = pc.kind === 'loose' ? 1 : 0.8;
    pc.v.set(away.x * (420 + Math.random() * 380) * kick, away.y * (420 + Math.random() * 380) * kick, (550 + Math.random() * 450) * kick);
    pc.w.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(5 + Math.random() * 7);
    pc.rest_ = false;
  }
}
function showDropResult() {
  const f = S.drop.falling;
  const rows = f.map((x) => ({ level: x.why === 'loose' ? 'bad' : 'warn', parts: x.why === 'pin' ? [...x.parts, x.pin] : x.parts, text: `${groupLabel(x.parts)} fell off`, sub: x.why === 'loose' ? 'It wasn\'t attached to the robot.' : 'Only one pin held it on — add a second pin in another hole.' }));
  S.result = {
    summary: f.length ? { level: 'bad', text: `${plural(f.length, 'thing')} fell off in the drop.` } : { level: 'ok', text: 'Nothing fell off — it survived the drop!' },
    rows, tint: f.flatMap((x) => x.parts), foot: 'Dropped from 30 cm, shown in slow motion. The robot is put back where it was.',
  };
  render();
}
function finishDrop() { restoreDrop(); render(); }
function restoreDrop() {
  const D = S.drop; if (!D) return; S.drop = null;
  for (const pc of D.pieces) for (const r of pc.rest) { const mesh = vp.meshes.get(r.uid); const p = doc.parts.get(r.uid); if (mesh && p) { mesh.matrix.fromArray(p.m); mesh.matrixWorldNeedsUpdate = true; } }
  vp.needsRender = true; releaseMotion('drop');
}
function abortDrop() { if (!S.drop) return; restoreDrop(); if (S.kind === 'drop') run('drop'); }

function injectStyles() {
  if (document.getElementById('chk-style')) return;
  const css = `
.chk-panel { position: absolute; left: 12px; top: 12px; width: 330px; max-height: calc(100% - 24px); display: flex; flex-direction: column; background: #141519f0; border: 1px solid var(--line2); border-radius: 12px; box-shadow: 0 14px 40px #000a; z-index: 6; backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); }
.chk-head { display: flex; align-items: center; justify-content: space-between; padding: 8px 8px 8px 14px; border-bottom: 1px solid var(--line); gap: 8px; }
.chk-title { font-weight: 600; }
.chk-tools { display: flex; align-items: center; gap: 4px; }
.chk-body { padding: 10px 10px 12px; overflow: auto; display: flex; flex-direction: column; gap: 6px; }
.chk-summary { display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-radius: 9px; font-weight: 600; font-size: 13.5px; line-height: 1.35; background: var(--panel2); border: 1px solid var(--line); }
.chk-summary.ok { background: #12301e; border-color: #2d7a45; }
.chk-summary.warn { background: #2f2610; border-color: #8a6a1d; }
.chk-summary.bad { background: #351414; border-color: #8a2d2d; }
.chk-badge { flex: 0 0 auto; width: 20px; height: 20px; border-radius: 50%; display: inline-grid; place-items: center; font-size: 12px; font-weight: 700; color: #111; background: var(--muted); }
.chk-badge.ok { background: var(--green); } .chk-badge.warn { background: var(--accent); } .chk-badge.bad { background: var(--red); } .chk-badge.info { background: var(--blue); }
.chk-intro { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin-top: 4px; }
.chk-row { display: flex; gap: 9px; align-items: flex-start; padding: 7px 8px; border-radius: 8px; border: 1px solid transparent; font-size: 12.5px; line-height: 1.4; }
.chk-row .chk-badge { width: 18px; height: 18px; font-size: 11px; margin-top: 1px; }
.chk-row.click { cursor: pointer; }
.chk-row.click:hover { background: #ffffff0b; }
.chk-row.on { background: #ffc21a14; border-color: #ffc21a55; }
.chk-sub { color: var(--muted); font-size: 11.5px; margin-top: 2px; }
.chk-foot { color: var(--dim); font-size: 11px; margin-top: 6px; line-height: 1.4; }
.chk-table { display: grid; grid-template-columns: 1.4fr 1fr 1fr 1fr; gap: 3px 8px; font-size: 12px; padding: 6px 8px; background: var(--panel2); border: 1px solid var(--line); border-radius: 8px; font-variant-numeric: tabular-nums; }
.chk-table .h { color: var(--muted); font-size: 11px; }
.chk-table .n { color: var(--muted); }
`;
  document.head.append(el('style', { id: 'chk-style' }, css));
}
