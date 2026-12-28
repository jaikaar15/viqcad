// "Stretch parts": a grip on each end of a picked beam, plate, shaft or standoff. Dragging it steps through the real lengths; the other end stays put.
import * as THREE from 'three';
import { doc, checkpoint, emit, onChange, isPartVisible, isPartLocked } from './doc.js';
import { byId, loadDef, getDefSync } from './library.js';
import { vp, syncScene, requestRender } from './viewport.js';
import { app, onApp, attachGizmo, arrowTips, selectedParts } from './interact.js';
import { lengthsOf, readyToStretch, tryLength, setLength } from './stretch.js';
import { activeTool } from './feat-mech-tool.js';
import { motionOn } from './feat-motion-kin.js';
import { features } from './features.js';
import { setHint, setHintNote, toast } from './ui-core.js';
import { el, count, optKey } from './util.js';

const AX = ['x', 'y', 'z']; let layer = null, grips = null, cur = null, drag = null, asked = 0;
const nameOf = (id) => byId.get(id)?.name || 'part';
const partAt = (uid) => nameOf(doc.parts.get(uid)?.type);

/** The one picked part, when it comes in other lengths. */
async function look() {
  if (drag) return; const l = selectedParts(), p = l.length === 1 && l[0]; if (!p || isPartLocked(p) || !lengthsOf(p.type)) { cur = null; return place(); }
  if (cur?.uid === p.uid && cur.type === p.type) return place();
  const mine = ++asked; cur = null; place(); const r = await readyToStretch(p.type); if (mine !== asked || !r || !doc.parts.has(p.uid)) return;
  cur = { uid: p.uid, type: p.type, ...r }; place();
}
const showing = () => cur && doc.parts.has(cur.uid) && doc.parts.get(cur.uid).type === cur.type && vp.selected.has(cur.uid) && isPartVisible(doc.parts.get(cur.uid)) && (drag || app.mode === 'idle') && !features.codeOpen() && !motionOn() && !activeTool();
const px = (w, r) => { const v = w.clone().project(vp.camera); return { x: (v.x + 1) / 2 * r.width, y: (1 - v.y) / 2 * r.height, z: v.z }; };
function ends(uid) { // the middle of each end face, in the world
  const p = doc.parts.get(uid), d = getDefSync(p.type), k = AX[cur.axis], M = new THREE.Matrix4().fromArray(p.m); if (!d) return null;
  return [-1, 1].map((e) => { const v = d.box.getCenter(new THREE.Vector3()); v[k] = e > 0 ? d.box.max[k] : d.box.min[k]; return v.applyMatrix4(M); });
}
let shown = '';
function place() {
  if (!layer) return; const at = showing() && ends(cur.uid); if (!at) { if (shown) { layer.style.display = 'none'; shown = ''; } return; }
  const r = layer.parentElement.getBoundingClientRect(), [a, b] = at.map((w) => px(w, r)), len = Math.hypot(b.x - a.x, b.y - a.y), off = a.z > 1 || b.z > 1 || (len < 26 && !drag);
  const u = len > 1 ? { x: (b.x - a.x) / len, y: (b.y - a.y) / len } : { x: 1, y: 0 }, turn = Math.atan2(u.y, u.x) * 180 / Math.PI, tips = off ? [] : arrowTips().map((w) => px(w, r)), key = off ? '-' : [a, b, ...tips].flatMap((q) => [q.x.toFixed(1), q.y.toFixed(1)]).join(); if (key === shown) return; shown = key;
  layer.style.display = off ? 'none' : ''; if (off) return;
  [a, b].forEach((q, i) => { const s = i ? 1 : -1; let o = 20; while (o < 90 && tips.some((t) => Math.hypot(q.x + u.x * s * o - t.x, q.y + u.y * s * o - t.y) < 25)) o += 3; // clear of the move arrows
    grips[i].style.transform = `translate(${(q.x + u.x * s * o).toFixed(1)}px, ${(q.y + u.y * s * o).toFixed(1)}px) rotate(${turn.toFixed(1)}deg)`; });
}

// ---------- dragging ----------
/** How far along the part's own line the pointer is, in mm. */
function along(ev, g) {
  const r = vp.renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), vp.camera);
  const w = g.from.clone().sub(ray.ray.origin), k = g.dir.dot(ray.ray.direction), den = 1 - k * k; if (den < 1e-3) return null;
  return (k * w.dot(ray.ray.direction) - w.dot(g.dir)) / den;
}
async function start(ev, end) {
  if (ev.button || !showing()) return; ev.preventDefault(); ev.stopPropagation();
  const p = doc.parts.get(cur.uid), at = ends(cur.uid), i = end > 0 ? 1 : 0, g = { p, end, type0: p.type, m0: p.m.slice(), from: at[i], dir: at[i].clone().sub(at[1 - i]).normalize(), len0: at[0].distanceTo(at[1]), tried: new Map(), r: null, el: ev.currentTarget, id: ev.pointerId };
  g.t0 = along(ev, g); if (g.t0 === null) return; drag = g; app.mode = 'gizmo'; vp.controls.enabled = false; try { g.el.setPointerCapture(ev.pointerId); } catch { /* the pointer is gone already */ }
  g.el.classList.add('on'); attachGizmoOff(); say(); cur.list.forEach((x) => loadDef(x.id).catch(() => null));
}
const attachGizmoOff = () => { const was = app.settings.gizmo; app.settings.gizmo = 'none'; attachGizmo(); app.settings.gizmo = was; };
function move(ev) {
  const g = drag; if (!g) return; const t = along(ev, g); if (t === null) return; const want = g.len0 + (t - g.t0), free = ev.altKey, k = AX[cur.axis];
  const sz = (x) => { const d = getDefSync(x.id); return d ? d.box.max[k] - d.box.min[k] : null; };
  let to = cur.i, bd = Infinity; cur.list.forEach((x, i) => { const s = sz(x); if (s === null) return; const d = Math.abs(s - want); if (d < bd) { bd = d; to = i; } });
  // go there length by length: it stops at the first one that would go into another part
  const get = (i) => { const id = cur.list[i].id, key = id + free; if (!g.tried.has(key)) g.tried.set(key, sz(cur.list[i]) === null ? null : tryLength(g.p, g.type0, g.m0, id, cur.axis, g.end, free)); return g.tried.get(key); };
  let best = null, block = null; for (let i = cur.i; ; i += Math.sign(to - cur.i)) { const r = i === cur.i ? { id: g.type0, m: g.m0, same: true } : get(i); if (r) { if (r.hits?.length || r.band) { block = r; break; } best = r; } if (i === to) break; }
  const changed = best.id !== g.p.type; g.r = best; if (changed) { g.p.type = best.id; g.p.m = best.m; cur.type = best.id; syncScene(); } say(block); place(); requestRender();
}
function say(block) {
  const r = drag.r, html = `<b>${nameOf(drag.p.type)}</b>` + (r && !r.same ? '' : ' — drag to make it longer or shorter'); if (html !== drag.html) setHint(drag.html = html);
  if (block) setHintNote(block.band ? 'A rubber band is on that end.' : `The ${partAt(block.hits[0])} is in the way. Hold ${optKey} to go through it.`, 'warn');
  else if (r?.lost) setHintNote(`${count(r.lost, 'joint')} come${r.lost === 1 ? 's' : ''} apart at this length.`, 'warn');
  else setHintNote(r?.more ? `Reaches ${count(r.more, 'more joint')}.` : '', 'good');
}
function stop(ev, keep = true) {
  const g = drag; if (!g) return; drag = null; app.mode = 'idle'; vp.controls.enabled = true; g.el.classList.remove('on'); try { g.el.releasePointerCapture(g.id); } catch { /* already let go */ }
  setHintNote(''); setHint(null); const r = g.r; g.p.type = g.type0; g.p.m = g.m0; // undo goes back to how it was
  if (keep && r && !r.same) { checkpoint('Stretch'); setLength(g.p, r); syncScene(); emit('edit'); toast(`${nameOf(g.type0)} → ${nameOf(r.id)}`); } else syncScene();
  cur = null; attachGizmo(); look();
}

/** From the menu: this length, keeping the end that keeps more joints (a capped shaft keeps its cap where it is). */
export async function stretchTo(uid, id) {
  const p = doc.parts.get(uid); if (!p || p.type === id || isPartLocked(p)) return; const r = await readyToStretch(p.type), d = await loadDef(id).catch(() => null); if (!r || !d || doc.parts.get(uid) !== p) { toast(`${nameOf(id)} didn’t load. Try again.`, 'warn', 4000); return; }
  const both = [1, -1].map((e) => tryLength(p, p.type, p.m, id, r.axis, e)).filter(Boolean), ok = both.filter((x) => !x.hits.length && !x.band).sort((a, b) => b.joins - a.joins || a.shift.length() - b.shift.length())[0]; if (!both.length) return;
  if (!ok) { const h = both.find((x) => x.hits.length); toast(h ? `No room for a ${nameOf(id)}: it would go into the ${partAt(h.hits[0])}.` : 'A rubber band is on the end that would go.', 'warn', 4500); return; }
  const was = nameOf(p.type); checkpoint('Stretch'); setLength(p, ok); syncScene(); emit('edit'); attachGizmo(); toast(`${was} → ${nameOf(id)}` + (ok.lost ? ` · ${count(ok.lost, 'joint')} came apart` : ''));
}
export function lengthItems(uid) {
  const p = doc.parts.get(uid), l = p && lengthsOf(p.type); return l ? l.map((x) => ({ label: (x.id === p.type ? '✓ ' : '') + x.name, run: () => stretchTo(uid, x.id) })) : null;
}
export function init() {
  features.lengths = lengthItems;
  layer = el('div', { class: 'grips' }); layer.style.display = 'none';
  grips = [-1, 1].map((e) => el('button', { class: 'grip', title: 'Drag to make it longer or shorter', 'aria-label': 'Drag to make it longer or shorter', tabindex: '-1', onpointerenter: () => cur?.list.forEach((x) => loadDef(x.id).catch(() => null)), onpointerdown: (ev) => start(ev, e), onpointermove: move, onpointerup: (ev) => stop(ev), onpointercancel: (ev) => stop(ev, false), oncontextmenu: (ev) => ev.preventDefault() }));
  layer.append(...grips); vp.container.append(layer); vp.onFrame.add(place);
  onApp(look); onChange(look); window.addEventListener('keydown', (ev) => { if (drag && ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); stop(ev, false); } }, true);
}
