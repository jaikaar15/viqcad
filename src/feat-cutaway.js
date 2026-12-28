// Cut-away view: one clipping plane (shared vp.clipPlanes array, mutated in place) with a small floating control:
// axis X/Y/Z, flip, a slider across the model, and a translucent outline showing where the cut is.
import * as THREE from 'three';
import { vp, worldBox } from './viewport.js';
import { onChange } from './doc.js';
import { features } from './features.js';
import { el } from './util.js';
import { toast } from './ui-core.js';
import { disposeGroup } from './feat-mech-geom.js';

const plane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
const state = { on: false, axis: 2, flip: false, t: 0.5, box: null };
const outline = new THREE.Group(); outline.name = 'mech-cutaway';
let panel = null, slider = null, valueEl = null, axisBtns = [], flipBtn = null;
const touched = new Set(); // materials switched to double-sided while cutting

function modelBox() {
  const b = worldBox(null);
  if (b.isEmpty()) b.set(new THREE.Vector3(-100, -100, 0), new THREE.Vector3(100, 100, 100));
  return b.expandByScalar(2);
}
function position() { const b = state.box; const k = state.axis; return b.min.getComponent(k) + (b.max.getComponent(k) - b.min.getComponent(k)) * state.t; }

function apply() {
  if (!state.on) return;
  const k = state.axis; const v = position();
  const n = new THREE.Vector3(); n.setComponent(k, state.flip ? 1 : -1);
  // keep points where n·x + c >= 0: unflipped keeps the low side (x <= v), flipped keeps the high side (x >= v)
  plane.normal.copy(n); plane.constant = state.flip ? -v : v;
  if (!vp.clipPlanes.includes(plane)) vp.clipPlanes.push(plane);
  // see inside parts through the cut
  for (const m of vp.meshes.values()) for (const mat of Array.isArray(m.material) ? m.material : [m.material]) if (mat.side !== THREE.DoubleSide && !touched.has(mat)) { mat.side = THREE.DoubleSide; mat.needsUpdate = true; touched.add(mat); }
  drawOutline(v);
  if (valueEl) valueEl.textContent = `${'XYZ'[k]} = ${v.toFixed(1)} mm`;
  vp.needsRender = true;
}
function drawOutline(v) {
  disposeGroup(outline);
  const b = state.box; const k = state.axis; const i = (k + 1) % 3, j = (k + 2) % 3; const m = 6;
  const corner = (u, w) => { const p = new THREE.Vector3(); p.setComponent(k, v); p.setComponent(i, u); p.setComponent(j, w); return p; };
  const u0 = b.min.getComponent(i) - m, u1 = b.max.getComponent(i) + m, w0 = b.min.getComponent(j) - m, w1 = b.max.getComponent(j) + m;
  const pts = [corner(u0, w0), corner(u1, w0), corner(u1, w1), corner(u0, w1)];
  const g = new THREE.BufferGeometry().setFromPoints(pts); g.setIndex([0, 1, 2, 0, 2, 3]); g.computeVertexNormals();
  const fill = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xffc21a, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }));
  fill.renderOrder = 5;
  const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffc21a, transparent: true, opacity: 0.9 }));
  edge.renderOrder = 6;
  outline.add(fill, edge);
}

function restoreMaterials() { for (const mat of touched) { mat.side = THREE.FrontSide; mat.needsUpdate = true; } touched.clear(); }

export function setCutaway(on, opts = {}) {
  Object.assign(state, opts);
  if (on && !state.on) { state.on = true; state.box = modelBox(); showPanel(); }
  if (!on && state.on) {
    state.on = false;
    vp.clipPlanes.length = 0; // empty the shared array in place
    restoreMaterials(); disposeGroup(outline); hidePanel(); vp.needsRender = true; return;
  }
  if (state.on) { syncPanel(); apply(); }
}

function showPanel() {
  injectCSS();
  if (!panel) {
    slider = el('input', { type: 'range', min: '0', max: '1000', value: String(Math.round(state.t * 1000)), class: 'cutaway-slider', oninput: (e) => { state.t = +e.target.value / 1000; apply(); } });
    axisBtns = [0, 1, 2].map((k) => el('button', { class: 'seg', title: `Cut across ${'XYZ'[k]}`, onclick: () => { state.axis = k; state.t = 0.5; syncPanel(); apply(); } }, 'XYZ'[k]));
    flipBtn = el('button', { class: 'btn small', title: 'Show the other side', onclick: () => { state.flip = !state.flip; apply(); } }, '⇄ Flip');
    valueEl = el('span', { class: 'cutaway-val' });
    panel = el('div', { class: 'cutaway-panel' },
      el('div', { class: 'cutaway-head' }, el('b', {}, 'Cut-away'), el('div', { class: 'segs' }, axisBtns), flipBtn,
        el('button', { class: 'icon-btn', title: 'Turn off cut-away', onclick: () => setCutaway(false) }, '✕')),
      el('div', { class: 'cutaway-row' }, slider), el('div', { class: 'cutaway-row muted small' }, valueEl, el('span', {}, 'drag to slide the cut')));
    // keep viewport clicks/keys from reaching the 3D view while using the panel
    panel.addEventListener('pointerdown', (e) => e.stopPropagation());
  }
  document.querySelector('#viewport').append(panel);
  syncPanel();
}
function syncPanel() { if (!panel) return; axisBtns.forEach((b, k) => b.classList.toggle('on', k === state.axis)); slider.value = String(Math.round(state.t * 1000)); }
function hidePanel() { if (panel) panel.remove(); }

let css = false;
function injectCSS() {
  if (css) return; css = true;
  document.head.append(el('style', {}, `
.cutaway-panel { position: absolute; bottom: 12px; right: 12px; z-index: 6; background: rgba(20,21,25,.94); border: 1px solid var(--line2); border-radius: 10px; padding: 8px 10px; box-shadow: 0 6px 24px #0008; min-width: 320px; display: flex; flex-direction: column; gap: 6px; }
.cutaway-head { display: flex; align-items: center; gap: 8px; }
.cutaway-head b { color: var(--accent); margin-right: auto; }
.cutaway-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.cutaway-slider { width: 100%; accent-color: var(--accent); }
.cutaway-val { color: var(--text); font-variant-numeric: tabular-nums; }
`));
}

export function init() {
  vp.renderer.localClippingEnabled = true;
  vp.extraGroup.add(outline);
  features.cutaway = () => { setCutaway(!state.on); if (state.on) toast('Cut-away on — choose X, Y or Z and drag the slider', 'info', 2200); };
  onChange(() => { if (state.on) { const k = state.axis, v = position(); state.box = modelBox(); const span = state.box.max.getComponent(k) - state.box.min.getComponent(k); state.t = Math.min(1, Math.max(0, (v - state.box.min.getComponent(k)) / span)); syncPanel(); apply(); } });
  window.addEventListener('cad-mode', () => { if (state.on && features.codeOpen()) setCutaway(false); });
  onChange((why) => { if (why === 'load' && state.on) setCutaway(false); });
  // new part materials appear as parts are added: keep them double-sided while cutting
  vp.onFrame.add(() => { if (state.on) for (const m of vp.meshes.values()) { const mat = Array.isArray(m.material) ? m.material[0] : m.material; if (mat && mat.side !== THREE.DoubleSide) { apply(); break; } } });
  window.cadMech = Object.assign(window.cadMech || {}, { setCutaway, cutState: state, cutPlane: plane });
}
