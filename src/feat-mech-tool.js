// Click-to-pick tool modes (chain, rubber band, tubing) and right-click menus on bands/tubes.
// A tool intercepts left clicks on parts it accepts; clicks on empty space still orbit the view as usual.
import * as THREE from 'three';
import { vp, pickPart, rayFrom } from './viewport.js';
import { app, onApp } from './interact.js';
import { setHint, toast, openMenu } from './ui-core.js';
import { el } from './util.js';
import { onChange } from './doc.js';
import { features } from './features.js';

let tool = null;     // {name, test(hit, ev) -> 'ok' | reason string | null, pick(hit, ev), done(), cancel(), hint() -> {html, actions, extra}}
let pending = null;  // {x, y, hit, res}
let installed = false;
const ctxProviders = []; // fns(ray) -> {distance, items} | null

export function activeTool() { return tool; }

export function startTool(t) {
  install();
  endTool();
  tool = t;
  refreshHint();
}
export function endTool() {
  if (!tool) return;
  const t = tool; tool = null; pending = null;
  vp.renderer.domElement.style.cursor = '';
  setHint(null);
  try { t.cleanup && t.cleanup(); } catch (e) { console.error(e); }
  vp.needsRender = true;
}
export function refreshHint() {
  if (!tool) return;
  const h = tool.hint();
  setHint(h.html, h.actions || []);
  if (h.extra) { const host = document.querySelector('#hint'); if (host) host.insertBefore(h.extra, host.children[1] || null); }
}

// Segmented control for the hint bar.
export function segs(options, value, onPick) {
  return el('div', { class: 'segs mech-segs' }, options.map(([v, label]) => el('button', { class: 'seg' + (v === value ? ' on' : ''), onclick: () => onPick(v) }, label)));
}

// Right-click menus for things drawn by these features (bands, tubes).
export function addContextProvider(fn) { install(); ctxProviders.push(fn); }

function install() {
  if (installed) return; installed = true;
  const canvas = vp.renderer.domElement;
  window.addEventListener('pointerdown', (ev) => {
    if (ev.target !== canvas) return;
    if (ev.button === 2 && app.mode === 'idle') {
      const ray = rayFrom(ev).ray.clone();
      let best = null;
      for (const f of ctxProviders) { const r = f(ray); if (r && (!best || r.distance < best.distance)) best = r; }
      if (!best) return;
      const ph = pickPart(ev);
      if (ph && ph.distance < best.distance - 0.5) return;
      ev.stopPropagation(); ev.preventDefault();
      pending = { x: ev.clientX, y: ev.clientY, ctx: best, button: 2 };
      return;
    }
    if (!tool || ev.button !== 0 || app.mode !== 'idle') return;
    const hit = pickPart(ev);
    const res = tool.test(hit, ev);
    if (res == null) return; // let it through (orbit on empty space)
    ev.stopPropagation(); ev.preventDefault();
    pending = { x: ev.clientX, y: ev.clientY, hit, res, button: 0 };
  }, true);
  window.addEventListener('pointerup', (ev) => {
    const p = pending; pending = null;
    if (!p) return;
    if (Math.hypot(ev.clientX - p.x, ev.clientY - p.y) > 6) return;
    if (p.button === 2) { if (p.ctx.items) openMenu(p.ctx.items(), ev.clientX, ev.clientY); return; }
    if (!tool) return;
    if (p.res === 'ok') tool.pick(p.hit, ev); else toast(p.res, 'warn');
  }, true);
  window.addEventListener('pointermove', (ev) => {
    if (!tool || ev.target !== canvas || pending || app.mode !== 'idle') return;
    if (tool.hoverTick && performance.now() - tool.hoverTick < 40) return;
    tool.hoverTick = performance.now();
    const hit = pickPart(ev); const r = hit ? tool.test(hit, ev) : null;
    canvas.style.cursor = r === 'ok' ? 'pointer' : '';
    if (tool.hover) tool.hover(hit && r === 'ok' ? hit : null, ev);
  });
  window.addEventListener('keydown', (ev) => {
    if (!tool) return;
    const t = ev.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (ev.key === 'Escape') { ev.stopPropagation(); ev.preventDefault(); const tt = tool; tt.cancel ? tt.cancel() : endTool(); }
    else if (ev.key === 'Enter') { ev.stopPropagation(); ev.preventDefault(); tool.done && tool.done(); }
    else if (ev.key === 'Backspace' || ev.key === 'Delete') { if (tool.undoPick) { ev.stopPropagation(); ev.preventDefault(); tool.undoPick(); } }
  }, true);
  onApp((r) => { if (r === 'mode' && app.mode === 'place' && tool) endTool(); });
  // half-made chains, bands and tubes don't follow you into Code mode or onto another robot
  window.addEventListener('cad-mode', () => { if (features.codeOpen()) endTool(); });
  onChange((why) => { if (why === 'load') endTool(); });
}

// ---------- small 3D markers ----------
const ringGeo = new THREE.TorusGeometry(1, 0.035, 6, 72);
export function ringMarker(center, axis, r, color = 0xffc21a, opacity = 0.95) {
  const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false }));
  m.userData.keepGeom = true;
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis.clone().normalize());
  m.position.copy(center); m.scale.set(r, r, r); m.renderOrder = 12;
  return m;
}
export function lineLoop(pts, color = 0xffc21a, closed = true) {
  const g = new THREE.BufferGeometry().setFromPoints(closed ? [...pts, pts[0]] : pts);
  const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95, depthTest: false }));
  l.renderOrder = 11; return l;
}
export function dotMarker(p, color = 0xffc21a, size = 2.2) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(size, 16, 12), new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }));
  m.position.copy(p); m.renderOrder = 12; return m;
}

// ---------- shared styles ----------
let styled = false;
export function injectStyles() {
  if (styled) return; styled = true;
  document.head.append(el('style', {}, `
#hint .mech-segs { margin: 0 2px; flex: none; }
#hint:has(.mech-segs) { flex-wrap: wrap; justify-content: center; max-width: calc(100% - 24px); width: max-content; }
#hint:has(.mech-segs) .hint-text { min-width: 220px; max-width: 520px; flex: 1 1 220px; }
#hint .mech-segs .seg { font-size: 12px; padding: 3px 9px; }
#hint .mech-warn { color: #ffb347; }
.mech-list { display: flex; flex-direction: column; gap: 6px; max-height: 60vh; overflow: auto; }
.mech-row { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel2); }
.mech-row .mech-sw { width: 14px; height: 14px; border-radius: 50%; flex: none; border: 1px solid #0006; }
.mech-row .mech-name { flex: 1; min-width: 0; }
.mech-row .mech-sub { color: var(--muted); font-size: 12px; }
.mech-row.clickable { cursor: pointer; }
.mech-row.clickable:hover { border-color: var(--accent); }
.mech-sec { margin: 12px 0 6px; font-weight: 600; color: var(--text); }
.mech-sec:first-child { margin-top: 0; }
.mech-badge { font-size: 11px; padding: 2px 7px; border-radius: 10px; font-weight: 600; flex: none; }
.mech-badge.err { background: #4a1d1d; color: #ff9a9a; }
.mech-badge.warn { background: #4a3a12; color: #ffd27a; }
.mech-badge.ok { background: #173d24; color: #7fe3a1; }
.mech-badge.info { background: #1b2f45; color: #8fcaff; }
.mech-summary { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 8px; margin-bottom: 12px; font-weight: 600; }
.mech-summary.ok { background: #13301d; color: #8ff0b0; }
.mech-summary.bad { background: #3a1616; color: #ffaaaa; }
`));
}
