// Rubber bands: click two or more posts (pins, standoffs, shafts, any part), pick a band size; a ribbon is wrapped around
// the posts (tangent lines + arcs). Stored in doc.bands (kind 'band') in the parts' own frames, so bands follow the parts.
import * as THREE from 'three';
import { doc, onChange, emit, checkpoint } from './doc.js';
import { vp } from './viewport.js';
import { byId, getDefSync, loadDef } from './library.js';
import { select } from './interact.js';
import { features } from './features.js';
import { toast, modal } from './ui-core.js';
import { el, uid } from './util.js';
import { startTool, endTool, refreshHint, segs, ringMarker, injectStyles, addContextProvider } from './feat-mech-tool.js';
import { basisFor, circleLoop, sampleLoop, ribbonGeometry, disposeGroup } from './feat-mech-geom.js';

// Unstretched loop lengths: #32 and #64 are 95 mm long laid flat (VEX spec) = 190 mm around; #117B is 7 in flat
// (its catalogue model measures 354 mm around the middle). Widths/thickness from the catalogue models.
export const BANDS = {
  32: { name: '#32', len: 190, width: 3.15, thick: 1.6, color: '#d8342c', part: '228-2500-468' },
  64: { name: '#64', len: 190, width: 6.3, thick: 1.6, color: '#2f6fe0', part: '228-2500-475' },
  '117B': { name: '#117B', len: 355.6, width: 6.3, thick: 1.5, color: '#2a2c30', part: '228-2500-470' },
};
const OVER = 2.5; // warn above 250 % of the unstretched length

let size = '64';
let posts = [];   // [{part, p:[local], a:[local], r}]
const group = new THREE.Group(); group.name = 'mech-bands';
const preview = new THREE.Group(); preview.name = 'mech-band-preview';
const bands = () => [...doc.bands.values()].filter((b) => b.kind === 'band');

// ---------- posts ----------
function liveMatrix(u) { const m = vp.meshes.get(u); if (m) return m.matrix; const p = doc.parts.get(u); return p ? new THREE.Matrix4().fromArray(p.m) : null; }
function postWorld(post) {
  const M = liveMatrix(post.part); if (!M) return null;
  return { p: new THREE.Vector3(...post.p).applyMatrix4(M), a: new THREE.Vector3(...post.a).applyMatrix3(new THREE.Matrix3().setFromMatrix4(M)).normalize(), r: post.r };
}
// Post under a click: the part's connector nearest the click gives the axis; the click is projected onto that axis; the
// post radius is how far the part's surface reaches from the axis around that height.
export function postFromHit(hit) {
  const p = doc.parts.get(hit.uid); const def = p && getDefSync(p.type); if (!def) return null;
  const M = new THREE.Matrix4().fromArray(p.m); const local = hit.point.clone().applyMatrix4(M.clone().invert());
  let c = null, bd = Infinity;
  for (const k of def.conn) { const d = k.pv.distanceTo(local); if (d < bd) { bd = d; c = k; } }
  let axis, pt;
  if (c && bd < 25) { axis = c.av.clone(); pt = c.pv.clone().addScaledVector(axis, local.clone().sub(c.pv).dot(axis)); }
  else { axis = hit.normal.clone().transformDirection(M.clone().invert()); axis.set(Math.round(axis.x), Math.round(axis.y), Math.round(axis.z)); if (axis.lengthSq() < 0.5) axis.set(0, 0, 1); axis.normalize(); pt = local.clone(); }
  const pos = def.geom.attributes.position.array; let r = 0; const v = new THREE.Vector3();
  for (let i = 0; i < pos.length; i += 3) {
    v.set(pos[i] - pt.x, pos[i + 1] - pt.y, pos[i + 2] - pt.z);
    const along = v.dot(axis); if (Math.abs(along) > 1.2) continue;
    const rad = Math.sqrt(Math.max(0, v.lengthSq() - along * along)); if (rad < 9 && rad > r) r = rad;
  }
  r = Math.min(9, Math.max(1.2, r || 2.5));
  return { part: p.uid, p: pt.toArray().map((x) => +x.toFixed(3)), a: axis.toArray().map((x) => +x.toFixed(5)), r: +r.toFixed(2) };
}

// ---------- band shape ----------
export function bandShape(postList, sz) {
  const B = BANDS[sz] || BANDS[64];
  const w = postList.map(postWorld); if (w.some((x) => !x)) return { error: 'A post is missing' };
  if (w.length < 2) return { error: 'Pick at least two posts' };
  const a = w[0].a.clone(); let tilted = false;
  for (const x of w) if (Math.abs(x.a.dot(a)) < 0.97) tilted = true;
  const { e1, e2 } = basisFor(a); const O = w[0].p.clone();
  const circles = w.map((x) => { const d = x.p.clone().sub(O); return { x: d.dot(e1), y: d.dot(e2), h: d.dot(a), r: x.r + B.thick / 2 }; });
  for (let i = 0; i < circles.length; i++) for (let j = i + 1; j < circles.length; j++)
    if (Math.hypot(circles[i].x - circles[j].x, circles[i].y - circles[j].y) < 0.5) return { error: 'Two posts are on the same spot' };
  const loop = circleLoop(circles); if (loop.error) return { error: loop.error };
  const poly = sampleLoop(loop, circles, { O, e1, e2, a }, 0.8);
  const stretch = poly.length / B.len;
  return { poly, axis: a, stretch, length: poly.length, B, tilted, inside: loop.inside.length };
}
export const stretchText = (s) => (s < 1 ? `loose (${Math.round(s * 100)} % of its length)` : `stretched to ${Math.round(s * 100)} %`);

// ---------- rendering ----------
const mats = new Map();
const PICK_MAT = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
function bandMat(color) {
  let m = mats.get(color);
  if (!m) { m = new THREE.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0, side: THREE.DoubleSide }); m.clippingPlanes = vp.clipPlanes; mats.set(color, m); }
  return m;
}
let key = '';
function liveKey() {
  let k = '';
  for (const b of bands()) { k += b.uid + b.size + b.color; for (const u of b.parts) { const m = vp.meshes.get(u); k += m ? m.matrix.elements.join(',') : 'x'; } }
  return k;
}
function bandMesh(shape, color) {
  const g = ribbonGeometry(shape.poly.pts, () => shape.axis, shape.B.width, shape.B.thick, 12);
  const m = new THREE.Mesh(g, bandMat(color)); m.castShadow = true; m.receiveShadow = true; return m;
}
function rebuild() {
  disposeGroup(group);
  for (const b of bands()) {
    const s = bandShape(b.posts, b.size); if (s.error) continue;
    const m = bandMesh(s, b.color || s.B.color); m.userData.band = b.uid; group.add(m);
    // fatter invisible copy so the thin band is easy to right-click
    const pick = new THREE.Mesh(ribbonGeometry(s.poly.pts, () => s.axis, s.B.width + 6, s.B.thick + 6, 8), PICK_MAT); pick.userData.band = b.uid; pick.userData.pick = true; group.add(pick);
  }
  key = liveKey(); vp.needsRender = true;
}

// ---------- tool ----------
function redrawPreview() {
  disposeGroup(preview);
  for (const p of posts) { const w = postWorld(p); if (w) preview.add(ringMarker(w.p, w.a, w.r + 1.2, 0xffc21a)); }
  if (posts.length >= 2) { const s = bandShape(posts, size); if (!s.error) { const m = bandMesh(s, BANDS[size].color); m.material = m.material.clone(); m.material.transparent = true; m.material.opacity = 0.8; preview.add(m); } }
  vp.needsRender = true;
}
function addBand() {
  if (posts.length < 2) { toast('Click at least two posts', 'warn'); return; }
  const s = bandShape(posts, size); if (s.error) { toast(s.error, 'warn'); return; }
  checkpoint('Add rubber band');
  const b = { uid: uid('b'), kind: 'band', size, parts: [...new Set(posts.map((p) => p.part))], posts: posts.map((p) => ({ ...p })), color: BANDS[size].color };
  doc.bands.set(b.uid, b); emit('edit');
  endTool();
  const over = s.stretch > OVER;
  toast(`Rubber band ${s.B.name}: ${stretchText(s.stretch)}` + (over ? ' — over-stretched, it may snap. Use a longer band.' : ''), over ? 'warn' : 'info', 4500);
}
function bandTool() {
  injectStyles(); posts = [];
  startTool({
    name: 'band',
    test: (hit) => (hit ? 'ok' : null),
    pick(hit) {
      const p = postFromHit(hit); if (!p) return;
      const same = posts.findIndex((q) => q.part === p.part && new THREE.Vector3(...q.p).distanceTo(new THREE.Vector3(...p.p)) < 1);
      if (same >= 0) posts.splice(same, 1); else posts.push(p);
      redrawPreview(); refreshHint();
    },
    undoPick() { posts.pop(); redrawPreview(); refreshHint(); },
    hint() {
      let html = `<b>Rubber band</b> — click the posts it goes around (${posts.length} picked)`;
      if (posts.length >= 2) {
        const s = bandShape(posts, size);
        if (s.error) html += ` · <span class="mech-warn">${s.error}</span>`;
        else {
          html += ` · ${stretchText(s.stretch)}`;
          if (s.stretch > OVER) html += ' <span class="mech-warn">— over-stretched, try a longer band</span>';
          if (s.tilted) html += ' <span class="mech-warn">· posts are not parallel</span>';
          if (s.inside) html += ` <span class="mech-warn">· ${s.inside} post${s.inside > 1 ? 's are' : ' is'} inside the loop</span>`;
        }
      }
      return { html, extra: segs(Object.keys(BANDS).map((k) => [k, BANDS[k].name]), size, (v) => { size = v; redrawPreview(); refreshHint(); }),
        actions: [{ label: 'Add band', primary: true, run: addBand }, { label: 'Bands…', run: () => { endTool(); manage(); } }, { label: 'Cancel', run: () => endTool() }] };
    },
    done: addBand,
    cleanup() { posts = []; disposeGroup(preview); vp.needsRender = true; },
  });
  redrawPreview();
}

// ---------- editing ----------
function setSize(b, sz) { checkpoint('Change band'); b.size = sz; b.color = BANDS[sz].color; emit('edit'); const s = bandShape(b.posts, sz); if (!s.error) toast(`Band ${BANDS[sz].name}: ${stretchText(s.stretch)}`, s.stretch > OVER ? 'warn' : 'info'); }
function del(b) { checkpoint('Delete rubber band'); doc.bands.delete(b.uid); emit('edit'); toast('Rubber band deleted'); }
function bandLabel(b) { const s = bandShape(b.posts, b.size); return `${BANDS[b.size]?.name || b.size} · ${b.posts.length} posts · ` + (s.error ? s.error : stretchText(s.stretch)); }
function manage() {
  injectStyles();
  const list = el('div', { class: 'mech-list' });
  const render = () => {
    list.innerHTML = '';
    const all = bands();
    if (!all.length) list.append(el('div', { class: 'muted' }, 'No rubber bands yet. Use Build › Stretch a rubber band, then click the posts.'));
    for (const b of all) {
      const s = bandShape(b.posts, b.size); const over = !s.error && s.stretch > OVER;
      list.append(el('div', { class: 'mech-row' },
        el('span', { class: 'mech-sw', style: { background: b.color || BANDS[b.size].color } }),
        el('div', { class: 'mech-name' }, el('div', {}, `Rubber band ${BANDS[b.size]?.name || b.size}`), el('div', { class: 'mech-sub' }, bandLabel(b))),
        over ? el('span', { class: 'mech-badge warn' }, 'Over-stretched') : null,
        el('select', { class: 'sel small', onchange: (e) => { setSize(b, e.target.value); render(); } }, Object.keys(BANDS).map((k) => el('option', { value: k, selected: k === b.size }, BANDS[k].name))),
        el('button', { class: 'btn small', onclick: () => select(b.parts) }, 'Select posts'),
        el('button', { class: 'btn small danger', onclick: () => { del(b); render(); } }, 'Delete')));
    }
  };
  render();
  const off = onChange(() => { if (list.isConnected) render(); else off(); });
  modal('Rubber bands', list, { width: 640, actions: [{ label: 'Add a band…', run: () => bandTool() }, { label: 'Close', primary: true }] });
}

const rc = new THREE.Raycaster();
function bandContext(ray) {
  rc.ray.copy(ray);
  const h = rc.intersectObjects(group.children.filter((o) => o.userData.pick), false)[0]; if (!h) return null;
  const b = doc.bands.get(h.object.userData.band); if (!b) return null;
  return {
    distance: h.distance,
    items: () => [
      { header: bandLabel(b) },
      { label: 'Band size', sub: Object.keys(BANDS).map((k) => ({ label: (k === b.size ? '✓ ' : '') + BANDS[k].name + ` (${BANDS[k].len} mm round)`, swatch: BANDS[k].color, run: () => setSize(b, k) })) },
      { label: 'Select its posts', run: () => select(b.parts) },
      { label: 'All rubber bands…', run: manage },
      '-',
      { label: 'Delete band', run: () => del(b) },
    ],
  };
}

export function init() {
  injectStyles();
  vp.extraGroup.add(group, preview);
  features.band = bandTool;
  features.bands = manage;
  addContextProvider(bandContext);
  onChange(() => {
    const need = new Set(); for (const b of bands()) for (const u of b.parts) { const p = doc.parts.get(u); if (p && !getDefSync(p.type)) need.add(p.type); }
    if (need.size) Promise.all([...need].map((t) => loadDef(t).catch(() => null))).then(rebuild);
    rebuild();
  });
  vp.onFrame.add(() => { if (!bands().length && !group.children.length) return; const k = liveKey(); if (k !== key) rebuild(); });
  window.cadMech = Object.assign(window.cadMech || {}, { bandShape, postFromHit, BANDS });
}
