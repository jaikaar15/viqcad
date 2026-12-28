// Feature module: run (see features.js). A floating "Run motors" panel: every Smart Motor gets a speed slider, a
// reverse switch and a name; Play/Pause (Space) turns the motors and everything they drive — shafts, gears, chains,
// linkages, arms — in the viewport. Motors that are geared together turn each other, as on the real robot. Only the meshes move; the document is never touched, and every mesh goes back exactly
// on Stop, on any change to the robot and when the panel closes.
import * as THREE from 'three';
import { features } from './features.js';
import { doc, onChange } from './doc.js';
import { vp, fitView } from './viewport.js';
import { byId, getDefSync } from './library.js';
import { select, onApp } from './interact.js';
import { el } from './util.js';
import { analyze, gearInfo, claimMotion, releaseMotion, MOTOR_TYPE, partName } from './feat-motion-kin.js';

const REAL_RPM = 120;           // Smart Motor at 100 %
const SHOWN_RAD_PER_S = Math.PI; // 100 % on screen = one turn every 2 s (a quarter of the real speed)

const S = {
  open: false, playing: false, panel: null, model: null, angles: null, rest: new Map(), touched: new Set(), applied: new Map(),
  settings: new Map(), // motor uid -> {speed, flip, name}
  real: null, dirty: false, stalled: new Set(), // real: the speeds the gearing allows (fractions of full speed)
};

export function init() {
  injectStyles();
  features.run = toggleRun;
  vp.onFrame.add(frame);
  onApp((r) => { if (r === 'escape' && S.open && !document.querySelector('.chk-panel')) closePanel(); }); // Esc closes one panel at a time
  window.addEventListener('cad-mode', () => { if (S.open && features.codeOpen()) closePanel(); });   // Code mode has its own Run
  // any change to the robot: put the meshes back now, re-read the model a moment later (edits can come in bursts)
  let t = 0;
  onChange((why) => { if (!S.open) return; if (why === 'load') return closePanel(); restore(); S.playing = false; S.dirty = true; clearTimeout(t); t = setTimeout(() => { if (S.open && S.dirty) renderPanel(); }, 120); });
}

// Space / toolbar ▶ / menu: open the panel and start; while it is open, play/pause.
function toggleRun() {
  if (!S.open) { openPanel(); if (S.model && S.model.motors.length) play(true); return; }
  play(!S.playing);
}
export function isRunOpen() { return S.open; }
// Plain-text version of the Run panel (what every motor drives, ratios, jams), for the Codex tools. Leaves the panel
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
  const fresh = S.model.motors.filter((mo) => !S.settings.has(mo.uid));
  for (const mo of fresh) S.settings.set(mo.uid, { speed: 50, flip: false, name: 'Motor ' + (mo.i + 1) });
  if (fresh.length) agree(fresh);
  S.dirty = false;
  updateReal();
}
// Motors geared together that nobody has set yet start out helping each other: some of them have to run in reverse, or
// at another speed when the gearing between them isn't 1:1.
function agree(fresh) {
  const M = S.model; const isNew = new Set(fresh.map((m) => m.i));
  for (const t of M.teams) {
    if (t.length < 2 || t.length > 10 || !t.every((m) => isNew.has(m)) || t.some((m) => M.locked.has(m))) continue;
    let best = null;
    for (let bits = 0; bits < 1 << t.length; bits++) {
      const want = new Float64Array(M.nm); let flips = 0; t.forEach((m, i) => { const f = (bits >> i) & 1; want[m] = f ? -1 : 1; flips += f; });
      const got = M.settle(want); const off = t.reduce((a, m) => a + (got[m] - want[m]) ** 2, 0); if (!best || off < best.off - 1e-6 || (off < best.off + 1e-6 && flips < best.flips)) best = { off, flips, got, want };
    }
    const top = Math.max(...t.map((m) => Math.abs(best.got[m]))); if (top < 0.05) continue;
    for (const m of t) { const st = S.settings.get(M.motors[m].uid); const v = (best.got[m] / top) * 50; st.flip = best.want[m] < 0; st.speed = Math.max(5, Math.round(Math.abs(v) / 5) * 5); }
  }
}
const speedsNow = () => Float64Array.from(S.model.motors, (mo) => { const s = S.settings.get(mo.uid); return mo.out ? (s.speed / 100) * (s.flip ? -1 : 1) : 0; });
function updateReal() { S.real = S.model ? S.model.settle(speedsNow()) : null; S.stalled = new Set(); }
/** What a motor really does with these settings: 'off', 'locked', 'fight', 'shared' (held to another speed), 'follows' or 'ok'. */
function stateOf(m) {
  const want = speedsNow()[m], got = S.real[m];
  if (S.model.locked.has(m)) return want ? 'locked' : 'off'; if (!want) return Math.abs(got) > 0.004 ? 'follows' : 'off';
  if (got * want <= 0 || Math.abs(got) < 0.2 * Math.abs(want)) return 'fight'; return Math.abs(got - want) > 0.03 ? 'shared' : 'ok';
}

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
    const step = new Float64Array(S.angles.length); let any = false;
    for (let m = 0; m < step.length; m++) if (S.real[m] && !S.stalled.has(m)) { step[m] = S.real[m] * SHOWN_RAD_PER_S * Math.min(dt, 0.1); any = true; }
    if (any) {
      const res = S.model.advance(S.angles, S.angles.map((a, m) => a + step[m])); S.angles.set(res.angles);
      if (res.blocked.size) { S.stalled = new Set([...S.stalled, ...res.blocked]); refreshWarnings(); } // a linkage at the end of its travel
      applyPose(res); return;
    }
  }
  // paused away from rest: keep the pose if something else (e.g. a scene sync) put the meshes back
  if (S.touched.size) for (const u of S.touched) { const m = vp.meshes.get(u); const a = S.applied.get(u); if (m && a && !sameMatrix(m.matrix.elements, a)) { applyPose(); break; } }
}
const sameMatrix = (e, a) => { for (let i = 0; i < 16; i++) if (Math.abs(e[i] - a[i]) > 1e-6) return false; return true; };
function applyPose(res) {
  const poses = (res || S.model.pose(S.angles)).mats; // the document itself stays as it is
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

  body.append(...warnings());
  M.motors.forEach((mo) => body.append(motorCard(mo)));
}

function warnRow(text, uids) {
  return el('div', { class: 'run-warn', title: 'Click to show these parts', onclick: () => showParts(uids) }, el('span', { class: 'run-warn-i' }, '⚠'), el('span', {}, text));
}
function showParts(uids) { const u = uids.filter((x) => x && doc.parts.has(x)); if (!u.length) return; select(u); fitView(new Set(u)); }
const short = (u) => { const p = doc.parts.get(u); if (!p) return 'a part'; const g = gearInfo(p.type); if (g) return `${g.N}T ${g.sprocket ? 'sprocket' : 'gear'}`; return partName(p); };
const nameOf = (mo) => S.settings.get(mo.uid)?.name || 'Motor';
const names = (ms) => { const n = ms.map((m) => nameOf(S.model.motors[m])); return n.length < 2 ? n.join('') : n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1]; };
const teamOf = (m) => S.model.teams.find((t) => t.includes(m)) || [m];
function warnings() {
  const M = S.model, out = [], done = new Set();
  const byDiff = (c) => M.stuckDiffs.length > 0 && c.kind === 'gear' && c.parts.every((u) => BEVELS.test(partName(doc.parts.get(u)))); // said once, with the differential
  for (const [m, c] of M.locked) if (c.kind === 'socket' || (stateOf(m) === 'locked' && !byDiff(c))) out.push(warnRow(lockText(m, c), [M.motors[m].uid, ...c.parts]));
  for (const mo of M.motors) {
    if (done.has(mo.i) || stateOf(mo.i) !== 'fight') continue; const t = teamOf(mo.i).filter((m) => speedsNow()[m]); t.forEach((m) => done.add(m));
    out.push(warnRow(`${names(t)} are geared together but push against each other, so they stall. Press Reverse on one of them.`, t.map((m) => M.motors[m].uid)));
  }
  if (M.stuckDiffs.length) {
    const n = M.stuckDiffs.length, jammed = [...M.locked].filter(([, c]) => byDiff(c)).map(([m]) => m);
    out.push(warnRow(`${n > 1 ? `${n} differentials are` : 'The differential is'} locked: the two inner bevel gears are on one shaft, but they have to turn opposite ways. So the two sides can only turn together${jammed.length ? `, and that jams ${names(jammed)}` : ''}. Take out one of the two inner gears${n > 1 ? ' in each' : ''}; a differential works with one.`, M.stuckDiffs.flatMap((d) => [d.uid, ...d.inner])));
  }
  const st = [...S.stalled]; while (st.length) { const t = teamOf(st[0]); const mine = st.filter((m) => t.includes(m)); for (const m of mine) st.splice(st.indexOf(m), 1); out.push(warnRow(`${names(mine)} stopped: what ${mine.length > 1 ? 'they drive' : 'it drives'} can't go any further this way. Reverse ${mine.length > 1 ? 'them' : 'it'} (or Stop & reset) to bring it back.`, linkParts(mine))); }
  return out;
}
const linkParts = (ms) => [...new Set(ms.flatMap((m) => S.model.flow(m).filter((x) => S.model.linked.has(x.cid)).flatMap((x) => S.model.clusters.get(x.cid).parts)))];
function lockText(m, c) {
  const who = nameOf(S.model.motors[m]); const [a, b] = c.parts;
  if (c.kind === 'socket') return `${who}'s shaft is locked to the frame (it passes through a square hole in a part that doesn't turn), so the motor can't turn.`;
  if (c.kind === 'gear') return `${who} is jammed: the ${short(a)} and the ${short(b)} would have to turn at two different speeds.`;
  if (c.kind === 'chain') return `${who} is jammed: the chain between the ${short(a)} and the ${short(b)} is pulled two ways.`;
  if (c.kind === 'drive') return `${who} is jammed: something else holds its shaft still.`;
  return `${who} is locked: the ${short(a)} and the ${short(b)} it drives are pinned so that they can't move.`;
}

function motorCard(mo) {
  const s = S.settings.get(mo.uid);
  const pct = el('span', { class: 'run-pct' }, fmtPct(s.speed));
  const slider = el('input', { type: 'range', min: -100, max: 100, step: 5, value: s.speed, class: 'run-slider', title: 'Speed (−100% … 100%)' });
  const rpmLine = el('div', { class: 'run-sub' });
  const drives = el('div', { class: 'run-drives' });
  const refresh = () => {
    pct.textContent = fmtPct(s.speed);
    const st = stateOf(mo.i), eff = S.real[mo.i] * 100; const others = names(teamOf(mo.i).filter((m) => m !== mo.i)); const stopped = st === 'locked' || st === 'fight';
    const turning = `${Math.round((Math.abs(eff) / 100) * REAL_RPM)} rpm, ${eff > 0 ? 'counter-clockwise' : 'clockwise'} looking at the shaft side`;
    rpmLine.textContent = !mo.out ? 'Nothing in the square socket yet — push a shaft into it.' : st === 'off' ? 'Stopped (0%)' : st === 'locked' ? 'Jammed — not turning' : st === 'fight' ? `Stalled against ${others}` :
      st === 'follows' ? `Turned by ${others}: ${turning}` : st === 'shared' ? `${turning} (held to that by ${others})` : turning;
    rpmLine.classList.toggle('bad', stopped);
    drives.innerHTML = ''; drives.append(...driveRows(mo, stopped ? 0 : eff));
  };
  slider.addEventListener('input', () => { s.speed = +slider.value; updateReal(); refreshWarnings(); });
  slider.addEventListener('change', () => slider.blur());
  slider.addEventListener('dblclick', () => { s.speed = 0; slider.value = 0; updateReal(); refreshWarnings(); });
  const name = el('input', { class: 'inp run-name', value: s.name, title: 'Motor name', onchange: (e) => { s.name = e.target.value.trim() || s.name; e.target.value = s.name; }, onkeydown: (e) => { if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); } });
  const flip = btn('btn small run-flip' + (s.flip ? ' on' : ''), '⇄ Reverse', () => { s.flip = !s.flip; flip.classList.toggle('on', s.flip); updateReal(); refreshWarnings(); }, 'Turn this motor the other way');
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
  for (const r of warnings()) body.insertBefore(r, anchor);
  for (const card of body.querySelectorAll('.run-motor')) card.dispatchEvent(new Event('jam'));
}
const fmtPct = (v) => (v > 0 ? '+' : '') + v + '%';
const fmtNum = (x) => (Math.abs(x - Math.round(x)) < 0.02 ? String(Math.round(x)) : x.toFixed(x < 10 ? 2 : 1).replace(/0+$/, '').replace(/\.$/, ''));

// What a motor drives: follow the power flow (motor -> shaft -> gears/chains -> ...) and describe each moving group.
function driveRows(mo, eff) {
  const M = S.model; if (!mo.out || mo.problem) return [];
  const flow = M.flow(mo.i); const kids = new Map(); for (const x of flow) if (x.from != null) (kids.get(x.from) || kids.set(x.from, []).get(x.from)).push(x.cid);
  const rows = []; let hidden = 0; const md = mo.line.d; const others = teamOf(mo.i).filter((m) => m !== mo.i);
  const label = new Map(flow.map((x, i) => [x.cid, clusterLabel(x.cid, i === 0)]));
  // a "final" part: nothing it drives further down the line is worth naming
  const isLeaf = (c, depth = 0) => !(kids.get(c) || []).some((k) => depth < 50 && (label.get(k) || !isLeaf(k, depth + 1)));
  const show = (uids, leaf, name, info) => { if (rows.length >= 8) { hidden++; return; } rows.push(el('div', { class: 'run-drive' + (leaf ? ' final' : ''), title: 'Click to show these parts', onclick: () => showParts(uids) }, el('span', { class: 'run-arrow' }, leaf ? '◆' : '•'), el('span', { class: 'run-dname' }, name), el('span', { class: 'run-dinfo' }, info))); };
  for (const { cid } of flow) {
    const name = label.get(cid); if (!name) continue; const parts = M.clusters.get(cid).parts;
    if (M.linked.has(cid)) { show(parts, true, name, 'swings as part of a linkage'); continue; }
    const w = M.speedOf(cid, mo.i); const k = w.dot(md), a = w.length(); const par = Math.abs(k) > 0.999 * a; if (a < 1e-6) { show(parts, isLeaf(cid), name, 'stays still'); continue; }
    const ratio = Math.abs(a - 1) < 0.005 ? 'same speed' : a < 1 ? `${fmtNum(1 / a)}:1 slower` : `${fmtNum(a)}:1 faster`;
    const dir = !par ? 'turns on another axis' : k > 0 ? 'turns the same way' : 'turns the other way';
    show(parts, isLeaf(cid), name, `${ratio}, ${dir}${eff ? ` · ${fmtNum((Math.abs(eff) / 100) * REAL_RPM * a)} rpm` : ''}`);
  }
  for (const b of M.belts) { const v = Math.abs(M.beltSpeed(b, mo.i)); if (v > 1e-6) show(b.uids, true, `${b.kind === 'tread' ? 'Tank tread' : 'Chain'}, ${b.count} links`, `runs round ${b.wraps} sprocket${b.wraps > 1 ? 's' : ''}${eff ? ` · ${Math.round(v * (Math.abs(eff) / 100) * (REAL_RPM / 60) * 2 * Math.PI)} mm a second` : ''}`); }
  if (!rows.length) rows.push(el('div', { class: 'run-sub' }, 'The shaft turns, but nothing is on it yet.'));
  if (hidden) rows.push(el('div', { class: 'run-sub' }, `…and ${hidden} more moving group${hidden > 1 ? 's' : ''}`));
  const tied = others.length ? [el('div', { class: 'run-sub' }, `Geared together with ${names(others)}: they turn each other.`)] : [];
  return [...tied, el('div', { class: 'run-dhead' }, 'Drives'), ...rows];
}
const BEVELS = /^\d+ Tooth .*Bevel Gear|^Differential Gear/;
const SKIP_CATS = new Set(['Pins', 'Shafts']);
function clusterLabel(c, isOutput) {
  const parts = S.model.clusters.get(c).parts.map((u) => doc.parts.get(u)).filter(Boolean);
  const bits = []; const counts = new Map();
  const add = (s) => counts.set(s, (counts.get(s) || 0) + 1);
  for (const p of parts) { const g = gearInfo(p.type); if (g) add(`${g.N}T ${g.sprocket ? 'sprocket' : 'gear'}`); else if (BEVELS.test(partName(p))) add(/^Diff/.test(partName(p)) ? 'Differential' : `${parseInt(partName(p), 10)}T bevel gear`); }
  for (const p of parts) { const n = partName(p); if (!gearInfo(p.type) && /Wheel|Tire|Tread|Hub/.test(n)) add(/Hub/.test(n) && parts.some((q) => /Tire/.test(partName(q))) ? null : n.replace(/ \(.*\)$/, '')); }
  counts.delete(null);
  for (const [s, n] of counts) bits.push(n > 1 ? `${n}× ${s}` : s);
  // the biggest other structural part (an arm, a claw...)
  let big = null, bv = 0;
  for (const p of parts) {
    if (p.type === MOTOR_TYPE || gearInfo(p.type) || BEVELS.test(partName(p))) continue;
    const info = byId.get(p.type); if (!info || SKIP_CATS.has(info.cat) || /Wheel|Tire|Tread|Hub|Standoff|Spacer|Washer|Collar|Anchor/.test(info.name)) continue;
    const v = getDefSync(p.type)?.vol || 0; if (v > bv) { bv = v; big = p; }
  }
  if (big) { const others = parts.filter((p) => p !== big && !gearInfo(p.type) && !BEVELS.test(partName(p)) && !SKIP_CATS.has(byId.get(p.type)?.cat) && !/Wheel|Tire|Tread|Hub/.test(partName(p))).length; bits.push(partName(big) + (others ? ` + ${others} more` : '')); }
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
