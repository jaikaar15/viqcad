// Feature module: notes — comments pinned to a spot on the model (doc.comments). Numbered yellow pins are an HTML
// overlay positioned with project() every frame; a pin attached to a part follows that part. All edits are undoable.
import * as THREE from 'three';
import { features } from './features.js';
import { doc, checkpoint, emit, onChange, isPartVisible } from './doc.js';
import { vp, project, pickPart, pickGround } from './viewport.js';
import { selectedParts } from './interact.js';
import { el, uid } from './util.js';
import { toast, setHint } from './ui-core.js';
import { injectStyle, keyGuard, fmtDate, partName } from './feat-docs-render.js';

injectStyle('notes-css', `
.notes-layer { position: absolute; inset: 0; pointer-events: none; z-index: 4; overflow: hidden; }
.notes-pin { position: absolute; left: 0; top: 0; width: 0; height: 0; }
.notes-pin-b { position: absolute; left: -12px; top: -29px; width: 24px; height: 24px; pointer-events: auto; cursor: pointer; display: grid; place-items: center;
  font: 700 12px/1 var(--font); color: #1a1400; background: var(--accent); border-radius: 50% 50% 50% 0; transform: rotate(-45deg); box-shadow: 0 3px 10px #000a; }
.notes-pin-b > span { transform: rotate(45deg); }
.notes-pin.resolved .notes-pin-b { background: #8b929d; color: #16181d; }
.notes-pin.open .notes-pin-b { box-shadow: 0 0 0 3px #fff, 0 3px 12px #000c; }
.notes-pin-b:hover { filter: brightness(1.08); }
.notes-pop { position: absolute; width: 260px; pointer-events: auto; background: #1b1d22f5; border: 1px solid var(--line2); border-radius: 11px; box-shadow: 0 14px 40px #000b; padding: 10px; z-index: 5; backdrop-filter: blur(8px); }
.notes-pop-head { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; font-size: 11.5px; color: var(--muted); }
.notes-pop-head b { color: var(--accent); font-size: 12.5px; }
.notes-pop-head .grow { flex: 1; }
.notes-pop textarea { width: 100%; min-height: 70px; resize: vertical; font: 12.5px/1.4 var(--font); }
.notes-pop-btns { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
.notes-pop-btns .grow { flex: 1; }
.notes-tab { padding: 0 10px; }
.notes-tools { display: flex; align-items: center; gap: 6px; padding: 2px 0 10px; }
.notes-tools .grow { flex: 1; }
.notes-item { display: grid; grid-template-columns: 24px 1fr auto; gap: 8px; padding: 8px; border-radius: 8px; cursor: pointer; border: 1px solid transparent; }
.notes-item:hover { background: #1d2026; border-color: var(--line); }
.notes-item.resolved .notes-txt { color: var(--muted); text-decoration: line-through; }
.notes-badge { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; background: var(--accent); color: #1a1400; font-weight: 700; font-size: 11px; }
.notes-item.resolved .notes-badge { background: #5d636d; color: #eee; }
.notes-txt { font-size: 12.5px; white-space: pre-wrap; word-break: break-word; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; }
.notes-meta { color: var(--dim); font-size: 11px; margin-top: 2px; }
.notes-item input { margin: 3px 0 0; accent-color: var(--accent); cursor: pointer; }
.notes-empty { padding: 20px 8px; text-align: center; color: var(--muted); }
`);

const AUTHOR_KEY = 'viqcad.author';
const author = () => { try { return localStorage.getItem(AUTHOR_KEY) || 'Me'; } catch (e) { return 'Me'; } };
let showResolved = true;
let layer = null; const pins = new Map(); // uid -> element
let pop = null; // {uid, el, isNew, data}
let notesHost = null;

// ---------------- geometry ----------------
const _m = new THREE.Matrix4();
function worldPos(c) {
  const p = c.part && doc.parts.get(c.part);
  if (p && c.local) return new THREE.Vector3(...c.local).applyMatrix4(_m.fromArray(p.m));
  return new THREE.Vector3(...(c.pos || [0, 0, 0]));
}
function localOf(partUid, world) { const p = doc.parts.get(partUid); return p ? world.clone().applyMatrix4(_m.fromArray(p.m).invert()).toArray().map((v) => +v.toFixed(4)) : null; }
const ordered = () => [...doc.comments.values()].sort((a, b) => (a.time || 0) - (b.time || 0));
const numberOf = (u) => ordered().findIndex((c) => c.uid === u) + 1;

// ---------------- overlay ----------------
function ensureLayer() {
  if (layer) return layer;
  layer = el('div', { class: 'notes-layer' });
  vp.container.append(layer);
  vp.onFrame.add(updatePins);
  return layer;
}
function syncPins() {
  ensureLayer();
  const list = ordered();
  for (const [u, e] of pins) if (!doc.comments.has(u)) { e.remove(); pins.delete(u); }
  list.forEach((c, i) => {
    let e = pins.get(c.uid);
    if (!e) {
      const b = el('div', { class: 'notes-pin-b' }, el('span'));
      e = el('div', { class: 'notes-pin', 'data-uid': c.uid }, b);
      b.addEventListener('pointerdown', (ev) => { ev.stopPropagation(); ev.preventDefault(); openPop(c.uid); });
      layer.append(e); pins.set(c.uid, e);
    }
    e.firstChild.firstChild.textContent = c.resolved ? '✓' : String(i + 1);
    e.firstChild.title = `Note ${i + 1}${c.resolved ? ' (resolved)' : ''}: ${c.text}`;
    e.classList.toggle('resolved', !!c.resolved);
    e.classList.toggle('open', !!(pop && pop.uid === c.uid));
  });
  if (pop && !pop.isNew) {
    const cur = doc.comments.get(pop.uid);
    if (!cur) closePop();
    else if (cur !== pop.data && pop.ta.value === (pop.data.text || '')) openPop(pop.uid); // refreshed after undo / redo / resolve
  }
  updatePins();
}
let rect = null;
function updatePins() {
  if (!layer) return;
  rect = vp.renderer.domElement.getBoundingClientRect();
  const lr = layer.getBoundingClientRect();
  for (const [u, e] of pins) {
    const c = doc.comments.get(u); if (!c) continue;
    const w = worldPos(c);
    // keep the stored position in step with the part it is pinned to
    if (c.part && doc.parts.has(c.part)) { const a = w.toArray(); if (!c.pos || a.some((v, i) => Math.abs(v - c.pos[i]) > 1e-3)) c.pos = a.map((v) => +v.toFixed(4)); }
    const partOk = !c.part || !doc.parts.has(c.part) || isPartVisible(doc.parts.get(c.part));
    place(e, w, lr, partOk && (showResolved || !c.resolved));
  }
  if (pop) {
    const w = pop.isNew ? new THREE.Vector3(...pop.data.pos) : (doc.comments.has(pop.uid) ? worldPos(doc.comments.get(pop.uid)) : null);
    if (w) {
      const s = project(w); let x = s.x - lr.left + 18, y = s.y - lr.top - 20;
      const pw = pop.el.offsetWidth || 260, ph = pop.el.offsetHeight || 150;
      if (x + pw > lr.width - 8) x = s.x - lr.left - pw - 18;
      x = Math.max(8, Math.min(lr.width - pw - 8, x)); y = Math.max(8, Math.min(lr.height - ph - 8, y));
      pop.el.style.transform = `translate(${x}px, ${y}px)`;
    }
  }
}
function place(e, w, lr, show) {
  const s = project(w);
  const behind = s.z > 1 || s.z < -1;
  const x = s.x - lr.left, y = s.y - lr.top;
  const off = x < -20 || y < -20 || x > lr.width + 20 || y > lr.height + 40;
  const vis = show && !behind && !off;
  if (e.style.display !== (vis ? '' : 'none')) e.style.display = vis ? '' : 'none';
  if (vis) { const t = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`; if (e.style.transform !== t) e.style.transform = t; }
}

// ---------------- popup ----------------
let unguardPop = null;
function openPop(u, newData) {
  closePop();
  ensureLayer();
  const c = newData || doc.comments.get(u); if (!c) return;
  const isNew = !!newData;
  const ta = el('textarea', { class: 'inp', placeholder: 'Write a note…' }); ta.value = c.text || '';
  const n = isNew ? ordered().length + 1 : numberOf(u);
  const where = c.part && doc.parts.get(c.part) ? 'on ' + partName(doc.parts.get(c.part).type) : 'in space';
  const head = el('div', { class: 'notes-pop-head' }, el('b', {}, 'Note ' + n), el('span', { class: 'grow' }, isNew ? where : `${c.author || 'Me'} · ${fmtDate(c.time)}`), el('button', { class: 'mini', title: 'Close', onclick: closePop }, '✕'));
  const btns = el('div', { class: 'notes-pop-btns' });
  if (isNew) {
    btns.append(el('div', { class: 'grow' }), el('button', { class: 'btn small', onclick: closePop }, 'Cancel'), el('button', { class: 'btn small primary', onclick: () => addNote(c, ta.value) }, 'Add note'));
  } else {
    btns.append(
      el('button', { class: 'btn small', onclick: () => { setResolved(u, !c.resolved); } }, c.resolved ? 'Reopen' : 'Resolve'),
      el('button', { class: 'btn small danger', onclick: () => deleteNote(u) }, 'Delete'),
      el('div', { class: 'grow' }),
      el('button', { class: 'btn small primary', onclick: () => { saveText(u, ta.value); closePop(); } }, 'Save'));
  }
  const box = el('div', { class: 'notes-pop' }, head, ta, btns);
  box.addEventListener('pointerdown', (e) => e.stopPropagation());
  layer.append(box);
  pop = { uid: isNew ? null : u, el: box, isNew, data: c, ta };
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (isNew) addNote(c, ta.value); else { saveText(u, ta.value); closePop(); } }
  });
  unguardPop = keyGuard((e) => { if (e.key === 'Escape') { if (!isNew && pop && ta.value !== (c.text || '')) saveText(u, ta.value); closePop(); return true; } return 'pass'; });
  for (const [k, e] of pins) e.classList.toggle('open', k === u);
  updatePins();
  ta.focus(); setTimeout(() => { if (pop && pop.ta === ta) ta.focus(); }, 30);
}
function closePop() {
  if (!pop) return;
  pop.el.remove(); pop = null; unguardPop && unguardPop(); unguardPop = null;
  for (const e of pins.values()) e.classList.remove('open');
}

// ---------------- edits (all undoable) ----------------
function addNote(c, text) {
  text = (text || '').trim();
  if (!text) { toast('Write something first', 'warn'); return; }
  checkpoint('Add note');
  const note = { uid: c.uid, text, pos: c.pos, part: c.part, local: c.local, author: author(), time: Date.now(), resolved: false };
  if (!note.part) delete note.local;
  doc.comments.set(note.uid, note);
  closePop(); emit('edit');
  toast(`Note ${numberOf(note.uid)} added`, 'ok');
  return note;
}
function saveText(u, text) {
  const c = doc.comments.get(u); if (!c) return;
  text = (text || '').trim(); if (!text || text === c.text) return;
  checkpoint('Edit note'); doc.comments.get(u).text = text; emit('edit');
}
function setResolved(u, val) {
  const c = doc.comments.get(u); if (!c) return;
  checkpoint(val ? 'Resolve note' : 'Reopen note'); doc.comments.get(u).resolved = !!val; emit('edit');
  if (pop && pop.uid === u) openPop(u);
}
function deleteNote(u) {
  if (!doc.comments.has(u)) return;
  checkpoint('Delete note'); doc.comments.delete(u); closePop(); emit('edit');
  toast('Note deleted — Undo brings it back');
}

// ---------------- creating ----------------
let lastDown = null;
let picking = null;
function partCentre(u) {
  const m = vp.meshes.get(u);
  if (m) { m.updateMatrixWorld(); return new THREE.Box3().setFromObject(m).getCenter(new THREE.Vector3()); }
  const p = doc.parts.get(u); return new THREE.Vector3().setFromMatrixPosition(_m.fromArray(p.m));
}
function startNoteAt(partUid, point) {
  const w = point || partCentre(partUid);
  const data = { uid: uid('n'), text: '', pos: w.toArray().map((v) => +v.toFixed(4)), part: partUid || null, local: partUid ? localOf(partUid, w) : null, author: author(), time: Date.now(), resolved: false };
  openPop(null, data);
}
function comment(partUid) {
  cancelPicking();
  if (partUid && doc.parts.has(partUid)) {
    // the spot that was right-clicked, if it was on this part
    let point = null;
    if (lastDown) { const h = pickPart(lastDown); if (h && h.uid === partUid) point = h.point.clone(); }
    startNoteAt(partUid, point); return;
  }
  const sel = selectedParts();
  if (sel.length) { startNoteAt(sel[0].uid, null); return; }
  // click a spot
  setHint('Click a spot on your robot to pin a note · <kbd>Esc</kbd> cancels', [{ label: 'Cancel', run: cancelPicking }]);
  const onDown = (ev) => {
    if (ev.target !== vp.renderer.domElement || ev.button !== 0) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    const h = pickPart(ev);
    const g = h ? null : pickGround(ev, 0);
    cancelPicking();
    if (h) startNoteAt(h.uid, h.point.clone());
    else if (g) startNoteAt(null, g);
  };
  window.addEventListener('pointerdown', onDown, true);
  const unguard = keyGuard((e) => { if (e.key === 'Escape') { cancelPicking(); return true; } return 'pass'; });
  picking = () => { window.removeEventListener('pointerdown', onDown, true); unguard(); setHint(null); vp.renderer.domElement.style.cursor = ''; };
  vp.renderer.domElement.style.cursor = 'crosshair';
}
function cancelPicking() { if (picking) { const p = picking; picking = null; p(); } }

// ---------------- camera ----------------
let tween = null;
function focusNote(u) {
  const c = doc.comments.get(u); if (!c) return;
  const target = worldPos(c);
  const cam = vp.camera, ctl = vp.controls;
  const dir = cam.position.clone().sub(ctl.target); const d = dir.length(); dir.normalize();
  const dist = Math.min(d, 420);
  const p0 = cam.position.clone(), t0 = ctl.target.clone(), p1 = target.clone().addScaledVector(dir, dist); const start = performance.now();
  if (tween) vp.onFrame.delete(tween);
  tween = () => {
    const k = Math.min(1, (performance.now() - start) / 420); const e = 1 - Math.pow(1 - k, 3);
    ctl.target.lerpVectors(t0, target, e); cam.position.lerpVectors(p0, p1, e); vp.needsRender = true;
    if (k >= 1) { vp.onFrame.delete(tween); tween = null; }
  };
  vp.onFrame.add(tween);
}

// ---------------- Notes tab ----------------
function renderNotes(host) {
  if (host) notesHost = host;
  const h = notesHost; if (!h) return;
  const target = h.querySelector('.notes-host') || h;
  target.innerHTML = '';
  const list = ordered();
  const open = list.filter((c) => !c.resolved).length;
  const wrap = el('div', { class: 'notes-tab' });
  wrap.append(el('div', { class: 'notes-tools' },
    el('span', { class: 'muted small' }, list.length ? `${open} open · ${list.length - open} resolved` : ''), el('div', { class: 'grow' }),
    el('label', { class: 'muted small', style: { display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' } },
      el('input', { type: 'checkbox', checked: showResolved, onchange: (e) => { showResolved = e.target.checked; renderNotes(); updatePins(); } }), 'Show resolved'),
    el('button', { class: 'btn small primary', onclick: () => comment() }, '+ Note')));
  if (!list.length) wrap.append(el('div', { class: 'notes-empty' }, el('div', { class: 'empty-title' }, 'No notes yet'), el('div', {}, 'Press C (or right-click a part ▸ Add note) and click a spot to pin a note for your team.')));
  list.forEach((c, i) => {
    if (c.resolved && !showResolved) return;
    const where = c.part && doc.parts.get(c.part) ? partName(doc.parts.get(c.part).type) : 'in space';
    const cb = el('input', { type: 'checkbox', title: c.resolved ? 'Reopen' : 'Mark resolved', checked: !!c.resolved });
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => setResolved(c.uid, cb.checked));
    const row = el('div', { class: 'notes-item' + (c.resolved ? ' resolved' : ''), 'data-uid': c.uid },
      el('div', { class: 'notes-badge' }, c.resolved ? '✓' : String(i + 1)),
      el('div', { style: { minWidth: 0 } }, el('div', { class: 'notes-txt' }, c.text), el('div', { class: 'notes-meta' }, `${c.author || 'Me'} · ${fmtDate(c.time)} · ${where}`)),
      cb);
    row.addEventListener('click', () => { focusNote(c.uid); openPop(c.uid); });
    wrap.append(row);
  });
  target.append(wrap);
}

export function init() {
  features.comment = comment;
  features.renderNotes = renderNotes;
  features.__notes = { addNote: (c, t) => addNote(c, t), setResolved, deleteNote, saveText, focusNote, worldPos, startNoteAt, pins, get pop() { return pop; } };
  ensureLayer();
  // remember where the last click / right-click landed (for "Add note" from the context menu)
  vp.renderer.domElement.addEventListener('pointerdown', (e) => { lastDown = { clientX: e.clientX, clientY: e.clientY }; }, true);
  window.addEventListener('cad-mode', () => { if (features.codeOpen()) { cancelPicking(); closePop(); } });
  onChange((why) => { if (why === 'load') { cancelPicking(); closePop(); } syncPins(); if (notesHost && notesHost.offsetParent) renderNotes(); });
  syncPins();
}
