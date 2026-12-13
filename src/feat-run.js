// Feature module: run (see features.js). A floating "Run motors" panel: every Smart Motor gets a speed slider, a
// reverse switch and a name; Play/Pause (Space) turns the motors and everything they drive — shafts, gears, chains,
// arms — in the viewport. Only the meshes move; the document is never touched, and every mesh goes back exactly
// on Stop, on any change to the robot and when the panel closes.
import * as THREE from 'three';
import { features } from './features.js';
import { doc, onChange } from './doc.js';
import { vp, fitView } from './viewport.js';
import { byId, getDefSync } from './library.js';
import { select } from './interact.js';
import { el } from './util.js';
import { analyze, jammed, gearInfo, claimMotion, releaseMotion, MOTOR_TYPE, partName } from './feat-motion-kin.js';

const REAL_RPM = 120;           // Smart Motor at 100 %
const SHOWN_RAD_PER_S = Math.PI; // 100 % on screen = one turn every 2 s (a quarter of the real speed)

const S = {
  open: false, playing: false, panel: null, model: null, angles: null, rest: new Map(), touched: new Set(), applied: new Map(),
  settings: new Map(), // motor uid -> {speed, flip, name}
  jam: null, dirty: false, stalled: new Set(),
};

export function init() {
  injectStyles();
  features.run = toggleRun;
  vp.onFrame.add(frame);
  // any change to the robot: put the meshes back now, re-read the model a moment later (edits can come in bursts)
  let t = 0;
  onChange(() => { if (!S.open) return; restore(); S.playing = false; S.dirty = true; clearTimeout(t); t = setTimeout(() => { if (S.open && S.dirty) renderPanel(); }, 120); });
}

// Space / toolbar ▶ / menu: open the panel and start; while it is open, play/pause.
function toggleRun() {
  if (!S.open) { openPanel(); if (S.model && S.model.motors.length) play(true); return; }
  play(!S.playing);
}
export function isRunOpen() { return S.open; }
// Plain-text version of the Run panel (what every motor drives, ratios, jams), for the Claude tools. Leaves the panel
// as it was: opens it briefly when closed (without playing) and closes it again.
export function motionReport() {
  const wasOpen = S.open;
  if (!wasOpen) openPanel(); else renderPanel();
  const P = S.panel; let text = 'No motors.';
  if (P) {
    // read it as shown, without the buttons, sliders and the playback note
    const hide = [...P.querySelectorAll('button, input, select, .run-note')].map((e) => [e, e.style.display]);
    for (const [e] of hide) e.style.display = 'none';
    text = P.innerText;
    for (const [e, d] of hide) e.style.display = d;
  }
  if (!wasOpen) closePanel();
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

// ---------------- model ----------------
function rebuild() {
  S.model = analyze();
  S.angles = new Float64Array(S.model.nm);
  S.rest.clear();
  for (const c of S.model.moving) for (const u of S.model.clusters.get(c).parts) { const p = doc.parts.get(u); if (p) S.rest.set(u, new THREE.Matrix4().fromArray(p.m)); }
  S.model.motors.forEach((mo, i) => { if (!S.settings.has(mo.uid)) S.settings.set(mo.uid, { speed: 50, flip: false, name: 'Motor ' + (i + 1) }); });
  S.dirty = false;
  updateJam();
}
const speedsNow = () => S.model.motors.map((mo) => { const s = S.settings.get(mo.uid); return (s.speed / 100) * (s.flip ? -1 : 1); });
function updateJam() { S.jam = S.model ? jammed(S.model, speedsNow()) : null; S.stalled = new Set(); }

// ---------------- animation ----------------
function play(on) {
  if (!S.open) return;
  if (S.dirty) rebuild();
  if (on && !S.model.motors.length) { S.playing = false; renderPanel(); return; }
  S.playing = on;
  if (on) claimMotion('run', () => { stopAndReset(); });
  renderPanel();
}
function stopAndReset() {
  S.playing = false; restore();
  if (S.angles) S.angles.fill(0);
  if (S.open) renderPanel();
}
function frame(dt) {
  if (!S.open || !S.model) return;
  if (S.playing) {
    const eff = S.jam ? S.jam.effective : speedsNow();
    const step = new Float64Array(S.angles.length); let any = false;
    for (let m = 0; m < step.length; m++) if (eff[m] && !S.stalled.has(m)) { step[m] = eff[m] * SHOWN_RAD_PER_S * dt; any = true; }
    if (any) {
      const next = S.angles.map((a, m) => a + step[m]);
      let res = S.model.pose(next);
      if (!res.ok) {
        // a linkage can't go further: move only the motors that still can, stall the others
        const stalled = new Set(S.stalled);
        for (let m = 0; m < step.length; m++) {
          if (!step[m]) continue;
          const one = Float64Array.from(S.angles); one[m] += step[m];
          if (S.model.pose(one).ok) S.angles.set(one); else stalled.add(m);
        }
        if (stalled.size !== S.stalled.size) { S.stalled = stalled; refreshWarnings(); }
        res = S.model.pose(S.angles);
      } else S.angles.set(next);
      applyPose(res); return;
    }
  }
  // paused away from rest: keep the pose if something else (e.g. a scene sync) put the meshes back
  if (S.touched.size) for (const u of S.touched) { const m = vp.meshes.get(u); const a = S.applied.get(u); if (m && a && !sameMatrix(m.matrix.elements, a)) { applyPose(); break; } }
}
const sameMatrix = (e, a) => { for (let i = 0; i < 16; i++) if (Math.abs(e[i] - a[i]) > 1e-6) return false; return true; };
function applyPose(res) {
  const poses = (res || S.model.pose(S.angles)).mats;
  for (const [c, M] of poses) {
    for (const u of S.model.clusters.get(c).parts) {
      const mesh = vp.meshes.get(u); const R = S.rest.get(u); if (!mesh || !R) continue;
      mesh.matrix.multiplyMatrices(M, R); mesh.matrixWorldNeedsUpdate = true;
      S.touched.add(u); S.applied.set(u, Float64Array.from(mesh.matrix.elements));
    }
  }
  vp.needsRender = true;
}
function restore() {
  for (const u of S.touched) { const m = vp.meshes.get(u); const p = doc.parts.get(u); if (m && p) { m.matrix.fromArray(p.m); m.matrixWorldNeedsUpdate = true; } }
  S.touched.clear(); S.applied.clear();
  if (S.angles) S.angles.fill(0);
  S.model?.resetPose(); S.stalled = new Set();
  vp.needsRender = true;
  releaseMotion('run');
}

// ---------------- panel ----------------
function openPanel() {
  if (S.open) return;
  S.open = true;
  rebuild();
  S.panel = el('div', { class: 'run-panel' });
  document.querySelector('#viewport').append(S.panel);
  renderPanel();
}
function closePanel() {
  if (!S.open) return;
  S.playing = false; restore();
  S.open = false; S.panel?.remove(); S.panel = null; S.model = null;
}
const noFocus = { onmousedown: (e) => e.preventDefault() };
const btn = (cls, label, run, title) => el('button', { class: cls, title, ...noFocus, onclick: (e) => { e.currentTarget.blur(); run(e); } }, label);

function renderPanel() {
  const P = S.panel; if (!P) return;
  if (S.dirty) rebuild();
  const M = S.model; P.innerHTML = '';
  P.append(el('div', { class: 'run-head' },
    el('span', { class: 'run-title' }, el('span', { class: 'run-dot' + (S.playing ? ' on' : '') }), 'Run motors'),
    btn('icon-btn', '✕', closePanel, 'Close (puts every part back)')));
  const body = el('div', { class: 'run-body' });
  P.append(body);
  if (!M.motors.length) {
    body.append(el('div', { class: 'run-empty' }, el('b', {}, 'No Smart Motors yet.'), el('div', { class: 'muted' }, 'Add a VEX IQ Smart Motor (Electronics), push a shaft into its square socket, and put gears or wheels on the shaft. Then press Play.')));
    return;
  }
  body.append(el('div', { class: 'run-ctrl' },
    btn('btn primary run-play', S.playing ? '❚❚ Pause' : '▶ Play', () => play(!S.playing), 'Play / pause all motors (Space)'),
    btn('btn run-stop', '■ Stop & reset', stopAndReset, 'Stop and put every part back where it was')));
  body.append(el('div', { class: 'run-note' }, `Shown 4× slower than real life so you can follow it: 100% = ${REAL_RPM} rpm on the real robot. Space plays or pauses.`));

  // jams
  const hit = S.jam ? S.jam.hit : [];
  for (const mo of M.motors) if (mo.problem === 'locked') body.append(warnRow(`${nameOf(mo)}'s shaft is locked to the frame (it passes through a square hole in a part that doesn't turn), so the motor can't turn.`, [mo.uid, mo.out]));
  for (const c of hit) body.append(warnRow(jamText(c), c.parts));
  for (const m of S.stalled) body.append(warnRow(stallText(m), M.link ? M.link.F.flatMap((c) => M.clusters.get(c).parts) : []));

  M.motors.forEach((mo) => body.append(motorCard(mo)));
}

function warnRow(text, uids) {
  return el('div', { class: 'run-warn', title: 'Click to show these parts', onclick: () => showParts(uids) }, el('span', { class: 'run-warn-i' }, '⚠'), el('span', {}, text));
}
function showParts(uids) { const u = uids.filter((x) => x && doc.parts.has(x)); if (!u.length) return; select(u); fitView(new Set(u)); }
const short = (u) => { const p = doc.parts.get(u); if (!p) return 'a part'; const g = gearInfo(p.type); if (g) return `${g.N}T ${g.sprocket ? 'sprocket' : 'gear'}`; return partName(p); };
const nameOf = (mo) => S.settings.get(mo.uid)?.name || 'Motor';
function jamText(c) {
  const stopped = S.jam ? [...S.jam.jam].map((i) => nameOf(S.model.motors[i])) : [];
  const tail = stopped.length ? ` ${stopped.join(' and ')} ${stopped.length > 1 ? 'are' : 'is'} stopped.` : '';
  const [a, b] = c.parts;
  if (c.kind === 'gear') return `Jammed: the ${short(a)} and the ${short(b)} are being turned at two different speeds.` + tail;
  if (c.kind === 'chain') return `Jammed: the chain between the ${short(a)} and the ${short(b)} is pulled two ways.` + tail;
  if (c.kind === 'drive') { const mo = S.model.motors.find((m) => m.uid === a); return `Jammed: ${mo ? nameOf(mo) : 'a motor'}'s shaft is also turned by something else at a different speed.` + tail; }
  return `Locked: the ${short(a)} and the ${short(b)} are pinned together but would have to move differently (a jam, or a linkage the simulator can't solve yet).` + tail;
}

const stallText = (m) => `${nameOf(S.model.motors[m])} stalled: the linkage it drives can't go any further this way. Reverse it (or Stop & reset) to bring it back.`;

function motorCard(mo) {
  const s = S.settings.get(mo.uid);
  const pct = el('span', { class: 'run-pct' }, fmtPct(s.speed));
  const slider = el('input', { type: 'range', min: -100, max: 100, step: 5, value: s.speed, class: 'run-slider', title: 'Speed (−100% … 100%)' });
  const rpmLine = el('div', { class: 'run-sub' });
  const drives = el('div', { class: 'run-drives' });
  const refresh = () => {
    pct.textContent = fmtPct(s.speed);
    const eff = s.speed * (s.flip ? -1 : 1);
    const stopped = S.jam && S.jam.jam.has(mo.i) && eff;
    rpmLine.textContent = !mo.out ? 'Nothing in the square socket yet — push a shaft into it.' : eff === 0 ? 'Stopped (0%)' : stopped ? 'Jammed — not turning' :
      `${Math.round(Math.abs(eff) / 100 * REAL_RPM)} rpm, ${eff > 0 ? 'counter-clockwise' : 'clockwise'} looking at the shaft side`;
    rpmLine.classList.toggle('bad', !!stopped);
    drives.innerHTML = ''; drives.append(...driveRows(mo, stopped ? 0 : eff));
  };
  slider.addEventListener('input', () => { s.speed = +slider.value; updateJam(); refreshWarnings(); });
  slider.addEventListener('change', () => slider.blur());
  slider.addEventListener('dblclick', () => { s.speed = 0; slider.value = 0; updateJam(); refreshWarnings(); });
  const name = el('input', { class: 'inp run-name', value: s.name, title: 'Motor name', onchange: (e) => { s.name = e.target.value.trim() || s.name; e.target.value = s.name; }, onkeydown: (e) => { if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); } });
  const flip = btn('btn small run-flip' + (s.flip ? ' on' : ''), '⇄ Reverse', () => { s.flip = !s.flip; flip.classList.toggle('on', s.flip); updateJam(); refreshWarnings(); }, 'Turn this motor the other way');
  const card = el('div', { class: 'run-motor' },
    el('div', { class: 'run-mrow' }, name, flip, btn('icon-btn run-find', '◎', () => showParts([mo.uid, mo.out]), 'Show this motor')),
    el('div', { class: 'run-mrow' }, slider, pct),
    rpmLine, drives);
  card.addEventListener('jam', refresh);
  refresh();
  return card;
}
// Warnings depend on the sliders; redraw only that part so a slider being dragged keeps its focus.
function refreshWarnings() {
  const P = S.panel; if (!P) return;
  const body = P.querySelector('.run-body'); if (!body) return;
  body.querySelectorAll('.run-warn').forEach((w) => w.remove());
  const anchor = body.querySelector('.run-motor');
  const rows = [];
  for (const mo of S.model.motors) if (mo.problem === 'locked') rows.push(warnRow(`${nameOf(mo)}'s shaft is locked to the frame (it passes through a square hole in a part that doesn't turn), so the motor can't turn.`, [mo.uid, mo.out]));
  for (const c of S.jam ? S.jam.hit : []) rows.push(warnRow(jamText(c), c.parts));
  for (const m of S.stalled) rows.push(warnRow(stallText(m), S.model.link ? S.model.link.F.flatMap((c) => S.model.clusters.get(c).parts) : []));
  for (const r of rows) body.insertBefore(r, anchor);
  for (const card of body.querySelectorAll('.run-motor')) card.dispatchEvent(new Event('jam'));
}
const fmtPct = (v) => (v > 0 ? '+' : '') + v + '%';
const fmtNum = (x) => (Math.abs(x - Math.round(x)) < 0.02 ? String(Math.round(x)) : x.toFixed(x < 10 ? 2 : 1).replace(/0+$/, '').replace(/\.$/, ''));

// What a motor drives: walk the power flow (motor -> shaft -> gears/chains -> ...) and describe each moving group.
function driveRows(mo, eff) {
  const M = S.model; if (!mo.out) return [];
  const start = M.clusterOf(mo.out);
  const st0 = M.state.get(start);
  if (st0 && !(st0.why === 'motor' && st0.motor === mo.i) && mo.problem !== 'locked') {
    // this motor's shaft is already turned by another motor (directly or through gears): they have to agree
    const others = M.motors.filter((o) => o !== mo && M.omegaOf.get(start)?.[o.i]?.length() > 1e-9).map(nameOf);
    return [el('div', { class: 'run-sub' }, others.length ? `Shares its shaft with ${others.join(' and ')} — they must turn it at the same speed and the same way, or they jam.` : 'Its shaft is held still by the rest of the robot.')];
  }
  const kids = new Map(); for (const [c, s] of M.state) if (s.from != null) (kids.get(s.from) || kids.set(s.from, []).get(s.from)).push(c);
  const order = []; const seen = new Set([start]); const q = [start];
  while (q.length) { const c = q.shift(); order.push(c); for (const k of kids.get(c) || []) if (!seen.has(k)) { seen.add(k); q.push(k); } }
  // a linkage it moves is listed as a whole (its rocker hangs off the frame, not off this motor's parts)
  const L = M.link; if (L && L.F.some((c) => seen.has(c))) for (const c of L.F) if (!seen.has(c)) { seen.add(c); order.push(c); }
  const rows = []; let hidden = 0;
  const md = mo.line.d;
  // a "final" part: nothing it drives further down the line is worth naming
  const isLeaf = (c, depth = 0) => !(kids.get(c) || []).some((k) => { const w = M.omegaOf.get(k); if (!w || w[mo.i].length() < 1e-9 || depth > 50) return false; return clusterLabel(k, false) || !isLeaf(k, depth + 1); });
  for (const c of order) {
    const inLink = L && L.idx.has(c);
    const w = M.omegaOf.get(c)?.[mo.i]; if (!inLink && (!w || w.length() < 1e-9)) continue;
    const label = clusterLabel(c, c === start);
    if (!label) continue;
    if (rows.length >= 8) { hidden++; continue; }
    if (inLink) {
      rows.push(el('div', { class: 'run-drive final', title: 'Click to show these parts', onclick: () => showParts(M.clusters.get(c).parts) },
        el('span', { class: 'run-arrow' }, '◆'), el('span', { class: 'run-dname' }, label), el('span', { class: 'run-dinfo' }, 'swings as part of a linkage')));
      continue;
    }
    const k = w.dot(md); const par = Math.abs(k) > 0.999 * w.length();
    const a = w.length();
    const ratio = Math.abs(a - 1) < 0.005 ? 'same speed' : a < 1 ? `${fmtNum(1 / a)}:1 slower` : `${fmtNum(a)}:1 faster`;
    const dir = !par ? 'turns on another axis' : k > 0 ? 'turns the same way' : 'turns the other way';
    const rpm = eff ? ` · ${fmtNum(Math.abs(eff) / 100 * REAL_RPM * a)} rpm` : '';
    const leaf = isLeaf(c);
    rows.push(el('div', { class: 'run-drive' + (leaf ? ' final' : ''), title: 'Click to show these parts', onclick: () => showParts(M.clusters.get(c).parts) },
      el('span', { class: 'run-arrow' }, leaf ? '◆' : '•'), el('span', { class: 'run-dname' }, label), el('span', { class: 'run-dinfo' }, `${ratio}, ${dir}${rpm}`)));
  }
  if (!rows.length) rows.push(el('div', { class: 'run-sub' }, 'The shaft turns, but nothing is on it yet.'));
  if (hidden) rows.push(el('div', { class: 'run-sub' }, `…and ${hidden} more moving group${hidden > 1 ? 's' : ''}`));
  return [el('div', { class: 'run-dhead' }, 'Drives'), ...rows];
}
const SKIP_CATS = new Set(['Pins', 'Shafts']);
function clusterLabel(c, isOutput) {
  const parts = S.model.clusters.get(c).parts.map((u) => doc.parts.get(u)).filter(Boolean);
  const bits = []; const counts = new Map();
  const add = (s) => counts.set(s, (counts.get(s) || 0) + 1);
  for (const p of parts) { const g = gearInfo(p.type); if (g) add(`${g.N}T ${g.sprocket ? 'sprocket' : 'gear'}`); }
  for (const p of parts) { const n = partName(p); if (!gearInfo(p.type) && /Wheel|Tire|Tread|Hub/.test(n)) add(/Hub/.test(n) && parts.some((q) => /Tire/.test(partName(q))) ? null : n.replace(/ \(.*\)$/, '')); }
  counts.delete(null);
  for (const [s, n] of counts) bits.push(n > 1 ? `${n}× ${s}` : s);
  // the biggest other structural part (an arm, a claw...)
  let big = null, bv = 0;
  for (const p of parts) {
    if (p.type === MOTOR_TYPE || gearInfo(p.type)) continue;
    const info = byId.get(p.type); if (!info || SKIP_CATS.has(info.cat) || /Wheel|Tire|Tread|Hub/.test(info.name)) continue;
    const v = getDefSync(p.type)?.vol || 0; if (v > bv) { bv = v; big = p; }
  }
  if (big) { const others = parts.filter((p) => p !== big && !gearInfo(p.type) && !SKIP_CATS.has(byId.get(p.type)?.cat) && !/Wheel|Tire|Tread|Hub/.test(partName(p))).length; bits.push(partName(big) + (others ? ` + ${others} more` : '')); }
  if (!bits.length) return isOutput ? 'Motor shaft' : null;
  return bits.slice(0, 3).join(' + ');
}

function injectStyles() {
  if (document.getElementById('run-style')) return;
  const css = `
.run-panel { position: absolute; top: 12px; right: 128px; width: 310px; max-height: calc(100% - 24px); display: flex; flex-direction: column; background: #141519f0; border: 1px solid var(--line2); border-radius: 12px; box-shadow: 0 14px 40px #000a; z-index: 6; backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); }
@container (max-width: 1100px) { .run-panel { right: 12px; top: 126px; max-height: calc(100% - 138px); } }
.run-head { display: flex; align-items: center; justify-content: space-between; padding: 8px 8px 8px 14px; border-bottom: 1px solid var(--line); }
.run-title { font-weight: 600; display: flex; align-items: center; gap: 8px; }
.run-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dim); }
.run-dot.on { background: var(--green); box-shadow: 0 0 8px var(--green); }
.run-body { padding: 10px 12px 12px; overflow: auto; display: flex; flex-direction: column; gap: 8px; }
.run-ctrl { display: flex; gap: 8px; }
.run-ctrl .btn { flex: 1; justify-content: center; }
.run-note { font-size: 11.5px; color: var(--muted); line-height: 1.4; }
.run-empty { display: flex; flex-direction: column; gap: 6px; line-height: 1.45; }
.run-warn { display: flex; gap: 8px; align-items: flex-start; background: #3a1d12; border: 1px solid #8a4a1d; color: #ffd2b0; border-radius: 8px; padding: 7px 9px; font-size: 12px; cursor: pointer; line-height: 1.4; }
.run-warn-i { color: var(--accent); }
.run-motor { background: var(--panel2); border: 1px solid var(--line); border-radius: 10px; padding: 8px 9px; display: flex; flex-direction: column; gap: 6px; }
.run-mrow { display: flex; align-items: center; gap: 6px; }
.run-name { flex: 1; min-width: 0; padding: 4px 7px; font-weight: 600; }
.run-flip.on { color: var(--accent); border-color: #ffc21a66; background: #ffc21a14; }
.run-find { width: 26px; height: 26px; }
.run-slider { flex: 1; accent-color: var(--accent); }
.run-pct { width: 46px; text-align: right; font-variant-numeric: tabular-nums; color: var(--accent); font-weight: 600; }
.run-sub { font-size: 11.5px; color: var(--muted); }
.run-sub.bad { color: #ff9a7a; }
.run-dhead { font-size: 10.5px; text-transform: uppercase; letter-spacing: .06em; color: var(--dim); margin-top: 2px; }
.run-drive { display: grid; grid-template-columns: 12px 1fr; column-gap: 6px; font-size: 12px; padding: 3px 4px; border-radius: 6px; cursor: pointer; }
.run-drive:hover { background: #ffffff0d; }
.run-drive .run-arrow { color: var(--dim); grid-row: span 2; }
.run-drive.final .run-arrow { color: var(--accent); }
.run-dname { color: var(--text); }
.run-dinfo { color: var(--muted); font-size: 11.5px; }
`;
  document.head.append(el('style', { id: 'run-style' }, css));
}
