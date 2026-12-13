// Feature module: picture — "Take picture" dialog with live preview. Renders through the main renderer and
// post-processing (so pictures match the viewport quality) with a temporary camera; every bit of scene state that is
// touched (lights, background, materials, clip planes, grid, helpers) is saved first and restored afterwards.
import * as THREE from 'three';
import { features } from './features.js';
import { vp, render, resize, worldBox, applyLook } from './viewport.js';
import { doc } from './doc.js';
import { el, download, isMac } from './util.js';
import { toast, modal } from './ui-core.js';
import { fitCamera, injectStyle, keyGuard, isTopModal } from './feat-docs-render.js';

const VIEWS = {
  front: { dir: [0, -1, 0], label: 'Front' }, back: { dir: [0, 1, 0], label: 'Back' }, left: { dir: [-1, 0, 0], label: 'Left side' },
  right: { dir: [1, 0, 0], label: 'Right side' }, top: { dir: [0, 0, 1], up: [0, 1, 0], label: 'Top' }, iso: { dir: [0.78, -1.05, 0.82], label: '3D view' },
};
const SIZES = { '1080p': [1920, 1080], '4k': [3840, 2160], square: [2048, 2048] };
const MARGINS = { tight: 0.03, normal: 0.08, roomy: 0.16 };
const opts = { angle: 'current', size: '1080p', w: 1600, h: 1200, bg: 'dark', light: 'studio', style: 'realistic', fit: true, margin: 'normal', grid: false };

// ---------------- scene state save / restore ----------------
function saveState() {
  const s = vp.scene, r = vp.renderer;
  const lights = [vp.hemi, vp.key, vp.fill, vp.rim].map((l) => ({ l, i: l.intensity, p: l.position.clone(), c: l.color.clone() }));
  const helpers = [];
  for (const c of s.children) if (c === vp.overlay || c === vp.ghostGroup || c.isTransformControlsRoot) helpers.push({ o: c, v: c.visible });
  return {
    bg: s.background, envI: s.environmentIntensity, tm: r.toneMapping, exp: r.toneMappingExposure, pr: r.getPixelRatio(),
    settings: { ...vp.settings }, lights, keyTarget: vp.key.target.position.clone(), helpers,
    groundVis: vp.ground.material.visible, groundCol: vp.ground.material.color.clone(),
    gridCol: vp.grid.material.uniforms.color.value.clone(), gridMaj: vp.grid.material.uniforms.colorMajor.value.clone(),
    clip: vp.clipPlanes.slice(), outlineSel: vp.outline.selectedObjects.slice(), hover: vp.hover,
    meshMats: new Map([...vp.meshes.values()].map((m) => [m, m.material])), sides: new Map(), temp: [],
    shadowC: vp.shadowC, catcherVis: vp.catcher ? vp.catcher.visible : null,
    partsVis: vp.partsGroup.visible, extraVis: vp.extraGroup.visible, fieldVis: vp.fieldGroup ? vp.fieldGroup.visible : null,
  };
}
function restoreState(st) {
  const s = vp.scene, r = vp.renderer;
  s.background = st.bg; s.environmentIntensity = st.envI; r.toneMapping = st.tm; r.toneMappingExposure = st.exp;
  Object.assign(vp.settings, st.settings);
  for (const { l, i, p, c } of st.lights) { l.intensity = i; l.position.copy(p); l.color.copy(c); }
  vp.key.target.position.copy(st.keyTarget); vp.key.target.updateMatrixWorld();
  for (const { o, v } of st.helpers) o.visible = v;
  vp.ground.material.visible = st.groundVis; vp.ground.material.color.copy(st.groundCol);
  vp.grid.material.uniforms.color.value.copy(st.gridCol); vp.grid.material.uniforms.colorMajor.value.copy(st.gridMaj);
  vp.clipPlanes.length = 0; vp.clipPlanes.push(...st.clip);
  vp.outline.selectedObjects = st.outlineSel;
  for (const [m, mat] of st.meshMats) m.material = mat;
  for (const [mat, side] of st.sides) mat.side = side;
  for (const o of st.temp) o.parent && o.parent.remove(o);
  vp.shadowC = st.shadowC; if (vp.catcher && st.catcherVis != null) vp.catcher.visible = st.catcherVis;
  vp.partsGroup.visible = st.partsVis; vp.extraGroup.visible = st.extraVis; if (vp.fieldGroup && st.fieldVis != null) vp.fieldGroup.visible = st.fieldVis;
  if (st.hover) { vp.hover = st.hover; const m = vp.meshes.get(st.hover), p = doc.parts.get(st.hover); if (m && p) applyLook(m, p); }
  r.setPixelRatio(st.pr); resize(); vp.needsRender = true;
}

// ---------------- scene set-up for an option set ----------------
let lightBg = null;
function lightGradient() {
  if (lightBg) return lightBg;
  const c = document.createElement('canvas'); c.width = 4; c.height = 512; const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 512); grd.addColorStop(0, '#fbfcfd'); grd.addColorStop(0.6, '#eef0f3'); grd.addColorStop(1, '#dfe3e8');
  g.fillStyle = grd; g.fillRect(0, 0, 4, 512);
  lightBg = new THREE.CanvasTexture(c); lightBg.colorSpace = THREE.SRGBColorSpace; return lightBg;
}
const edgeCache = new WeakMap();
const bpFill = new THREE.MeshBasicMaterial({ color: '#2a63ad', polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
const bpLine = new THREE.LineBasicMaterial({ color: '#ffffff', toneMapped: false });

function modelBox() {
  const b = worldBox(null);
  if (vp.extraGroup.visible) { vp.extraGroup.updateMatrixWorld(true); const e = new THREE.Box3().setFromObject(vp.extraGroup); if (!e.isEmpty()) b.union(e); }
  if (b.isEmpty()) b.set(new THREE.Vector3(-120, -120, 0), new THREE.Vector3(120, 120, 100));
  return b;
}

function applyScene(o, st, box) {
  const s = vp.scene;
  // helpers off: selection outline, hover glow, gizmo, snap rings, placement ghost
  for (const { o: h } of st.helpers) h.visible = false;
  vp.outline.selectedObjects = [];
  if (vp.hover) { const u = vp.hover; vp.hover = null; const m = vp.meshes.get(u), p = doc.parts.get(u); if (m && p) applyLook(m, p); }
  vp.settings.grid = !!o.grid;
  // background
  if (o.bg === 'light') { s.background = lightGradient(); vp.ground.material.color.set('#cfd4db'); }
  if (o.bg === 'transparent') { vp.ground.material.visible = false; vp.settings.grid = false; vp.settings.reflections = false; }
  // lighting: the key light is aimed from each picture's own camera (see placeKey), not from the user's view
  st.keyC = vp.shadowC ? vp.shadowC.clone() : box.getCenter(new THREE.Vector3());
  st.keyR = vp.shadowR || Math.max(200, box.getSize(new THREE.Vector3()).length() * 0.62);
  vp.shadowC = null; // stops the viewport re-aiming the key light at the user's camera while we render
  const c = box.getCenter(new THREE.Vector3()); const dist = st.keyR * 2.5;
  if (o.light === 'soft') {
    vp.key.intensity *= 0.5; vp.fill.intensity *= 1.9; vp.rim.intensity *= 0.6; vp.hemi.intensity = 1.05; s.environmentIntensity = 1.05;
  } else if (o.light === 'dramatic') {
    vp.key.intensity *= 1.5;
    vp.fill.intensity *= 0.15; vp.hemi.intensity = 0.12; vp.rim.intensity = 1.7; vp.rim.position.copy(c).addScaledVector(new THREE.Vector3(0.5, 1, 0.45).normalize(), dist);
    s.environmentIntensity = 0.22; vp.renderer.toneMappingExposure = st.exp * 1.05;
  }
  // styles
  if (o.style === 'blueprint') {
    if (o.bg !== 'transparent') s.background = new THREE.Color('#1c4f93');
    vp.ground.material.visible = false; vp.settings.ao = false; vp.settings.shadows = false; vp.settings.reflections = false; vp.renderer.toneMapping = THREE.NoToneMapping;
    vp.settings.grid = o.bg !== 'transparent';
    vp.grid.material.uniforms.color.value.set('#3f74b8'); vp.grid.material.uniforms.colorMajor.value.set('#79a6dc');
    const lines = new THREE.Group(); lines.name = 'picture-blueprint-edges';
    for (const m of vp.meshes.values()) {
      if (!m.visible) continue;
      m.material = Array.isArray(m.material) ? m.material.map(() => bpFill) : bpFill;
      let eg = edgeCache.get(m.geometry); if (!eg) { eg = new THREE.EdgesGeometry(m.geometry, 32); edgeCache.set(m.geometry, eg); }
      const ls = new THREE.LineSegments(eg, bpLine); ls.matrixAutoUpdate = false; ls.matrix.copy(m.matrix); lines.add(ls);
    }
    s.add(lines); st.temp.push(lines);
  }
  if (o.style === 'section') {
    vp.settings.reflections = false; // a mirrored floor would show the uncut model
    vp.settings.ao = false; // the AO pre-pass ignores clip planes and would leave a ghost of the cut-away half
    for (const m of vp.meshes.values()) for (const mat of [].concat(m.material)) if (!st.sides.has(mat)) { st.sides.set(mat, mat.side); mat.side = THREE.DoubleSide; }
  }
}

// ---------------- cameras ----------------
function makeCamera(angle, w, h, o, box) {
  const margin = MARGINS[o.margin] ?? 0.08;
  if (angle === 'current') {
    const src = vp.camera; const t = vp.controls.target.clone();
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(src.quaternion);
    if (o.fit) {
      const cam = new THREE.PerspectiveCamera(src.isPerspectiveCamera ? src.fov : 8, w / h, 1, 1e5);
      fitCamera(cam, box, back, src.up.clone(), w / h, margin); return cam;
    }
    if (src.isPerspectiveCamera) {
      const cam = new THREE.PerspectiveCamera(src.fov, w / h, src.near, src.far);
      cam.position.copy(src.position); cam.quaternion.copy(src.quaternion); cam.up.copy(src.up); cam.updateMatrixWorld(); cam.updateProjectionMatrix(); return cam;
    }
    // flat (orthographic) view on screen: an almost-flat narrow lens showing the same area
    const hh = (src.top - src.bottom) / 2 / (src.zoom || 1); const fov = 6;
    const D = hh / Math.tan(THREE.MathUtils.degToRad(fov / 2));
    const axisT = src.position.clone().add(new THREE.Vector3(0, 0, -1).applyQuaternion(src.quaternion).multiplyScalar(src.position.distanceTo(t)));
    const cam = new THREE.PerspectiveCamera(fov, w / h, Math.max(1, D - 20000), D + 20000);
    cam.position.copy(axisT).addScaledVector(back, D); cam.quaternion.copy(src.quaternion); cam.up.copy(src.up); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    return cam;
  }
  const v = VIEWS[angle];
  const flat = o.style === 'four' && angle !== 'iso';
  const cam = new THREE.PerspectiveCamera(flat ? 10 : angle === 'iso' ? 30 : 20, w / h, 1, 1e5);
  fitCamera(cam, box, new THREE.Vector3(...v.dir), new THREE.Vector3(...(v.up || [0, 0, 1])), w / h, margin);
  return cam;
}

// ---------------- rendering ----------------
function renderWith(cam, w, h) {
  const r = vp.renderer;
  r.setPixelRatio(1); r.setSize(w, h, false); vp.composer.setSize(w, h);
  const passCams = vp.composer.passes.filter((p) => 'camera' in p).map((p) => [p, p.camera]);
  for (const [p] of passCams) p.camera = cam;
  const oc = vp.outline.renderCamera; vp.outline.renderCamera = cam;
  cam.updateMatrixWorld();
  try { render({ full: true }); } finally { for (const [p, c] of passCams) p.camera = c; vp.outline.renderCamera = oc; }
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  out.getContext('2d').drawImage(r.domElement, 0, 0, w, h);
  return out;
}
function setSection(o, cam, box, st) {
  if (o.style !== 'section') return;
  vp.clipPlanes.length = 0; vp.clipPlanes.push(...st.clip);
  const n = cam.getWorldDirection(new THREE.Vector3());
  vp.clipPlanes.push(new THREE.Plane().setFromNormalAndCoplanarPoint(n, box.getCenter(new THREE.Vector3())));
}
// Aim the key light like the viewport does (from the camera's side, high up) — but from the picture camera.
function placeKey(cam, o, st) {
  const d = cam.position.clone().sub(st.keyC);
  const az = Math.atan2(d.y, d.x) + (o.light === 'dramatic' ? -2.05 : -1.35), el = o.light === 'dramatic' ? 0.5 : 0.88;
  const k = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el));
  vp.key.position.copy(st.keyC).addScaledVector(k, st.keyR * 2.5); vp.key.target.position.copy(st.keyC); vp.key.target.updateMatrixWorld();
}
// One view, honouring the background option (transparent = difference matting of a black and a white render).
function shot(cam, w, h, o, st, box) {
  setSection(o, cam, box, st); placeKey(cam, o, st);
  if (o.bg !== 'transparent') return renderWith(cam, w, h);
  const s = vp.scene;
  s.background = new THREE.Color(0x000000); const B = renderWith(cam, w, h);
  s.background = new THREE.Color(0xffffff); const W = renderWith(cam, w, h);
  // the white background's final value after tone mapping
  const pv = vp.partsGroup.visible, ev = vp.extraGroup.visible, fv = vp.fieldGroup?.visible; const temps = st.temp.map((t) => t.visible);
  vp.partsGroup.visible = false; vp.extraGroup.visible = false; if (vp.fieldGroup) vp.fieldGroup.visible = false; st.temp.forEach((t) => (t.visible = false));
  const ref = renderWith(cam, 4, 4).getContext('2d').getImageData(1, 1, 1, 1).data;
  vp.partsGroup.visible = pv; vp.extraGroup.visible = ev; if (vp.fieldGroup) vp.fieldGroup.visible = fv; st.temp.forEach((t, i) => (t.visible = temps[i]));
  s.background = null;
  const bw = [Math.max(1, ref[0]), Math.max(1, ref[1]), Math.max(1, ref[2])];
  const bd = B.getContext('2d').getImageData(0, 0, w, h), wd = W.getContext('2d').getImageData(0, 0, w, h);
  const a = bd.data, b = wd.data;
  for (let i = 0; i < a.length; i += 4) {
    const d = ((b[i] - a[i]) / bw[0] + (b[i + 1] - a[i + 1]) / bw[1] + (b[i + 2] - a[i + 2]) / bw[2]) / 3;
    const al = Math.min(1, Math.max(0, 1 - d));
    if (al < 0.004) { a[i] = a[i + 1] = a[i + 2] = a[i + 3] = 0; continue; }
    a[i] = Math.min(255, a[i] / al); a[i + 1] = Math.min(255, a[i + 1] / al); a[i + 2] = Math.min(255, a[i + 2] / al); a[i + 3] = Math.round(al * 255);
  }
  B.getContext('2d').putImageData(bd, 0, 0);
  return B;
}

export function renderPicture(o, W, H) {
  const box = modelBox();
  const st = saveState();
  try {
    applyScene(o, st, box);
    if (o.style !== 'four') return shot(makeCamera(o.angle, W, H, o, box), W, H, o, st, box);
    // four views on one sheet
    const out = document.createElement('canvas'); out.width = W; out.height = H; const g = out.getContext('2d');
    const cw = Math.floor(W / 2), ch = Math.floor(H / 2);
    const cells = [['front', 0, 0], ['top', 1, 0], ['right', 0, 1], ['iso', 1, 1]];
    for (const [v, cx, cy] of cells) {
      const img = shot(makeCamera(v, cw, ch, o, box), cw, ch, o, st, box);
      g.drawImage(img, cx * cw, cy * ch);
    }
    const dark = o.bg === 'dark' || o.style === 'blueprint';
    const fs = Math.max(14, Math.round(H / 34));
    g.font = `600 ${fs}px -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`; g.textBaseline = 'top';
    g.strokeStyle = dark ? '#ffffff33' : '#00000026'; g.lineWidth = Math.max(1, Math.round(H / 900));
    g.beginPath(); g.moveTo(cw + 0.5, 0); g.lineTo(cw + 0.5, H); g.moveTo(0, ch + 0.5); g.lineTo(W, ch + 0.5); g.stroke();
    for (const [v, cx, cy] of cells) {
      const label = VIEWS[v].label; const x = cx * cw + fs * 0.8, y = cy * ch + fs * 0.7;
      const tw = g.measureText(label).width;
      g.fillStyle = dark ? '#00000066' : '#ffffffb0'; roundRect(g, x - fs * 0.45, y - fs * 0.3, tw + fs * 0.9, fs * 1.6, fs * 0.35); g.fill();
      g.fillStyle = dark ? '#ffffff' : '#1b1d22'; g.fillText(label, x, y);
    }
    return out;
  } finally { restoreState(st); }
}
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

function outSize(o) {
  if (o.size === 'custom') return [clampDim(o.w), clampDim(o.h)];
  return SIZES[o.size] || SIZES['1080p'];
}
const clampDim = (v) => Math.max(64, Math.min(8192, Math.round(+v || 0)));
const toBlob = (c) => new Promise((res) => c.toBlob(res, 'image/png'));
const fileBase = () => (doc.name || 'robot').replace(/[\\/:*?"<>|]/g, '_');

// ---------------- dialog ----------------
injectStyle('picture-css', `
.picture-wrap { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: 16px; }
.picture-prev { background: #0b0c0e; border: 1px solid var(--line); border-radius: 10px; display: grid; place-items: center; min-height: 330px; position: relative; overflow: hidden; }
.picture-prev.checker { background: repeating-conic-gradient(#2a2d33 0 25%, #1e2025 0 50%) 0 0 / 18px 18px; }
.picture-prev img { max-width: 100%; max-height: 420px; display: block; box-shadow: 0 6px 24px #0008; }
.picture-prev .picture-busy { position: absolute; right: 8px; bottom: 6px; font-size: 11px; color: var(--muted); }
.picture-opts { display: flex; flex-direction: column; gap: 10px; max-height: 460px; overflow-y: auto; padding-right: 2px; }
.picture-opts .picture-lbl { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin-bottom: 5px; }
.picture-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.picture-custom { display: flex; gap: 6px; align-items: center; margin-top: 6px; }
.picture-custom .inp { width: 74px; padding: 4px 6px; }
.picture-dim { color: var(--muted); font-size: 11.5px; margin-top: 4px; }
`);

let open = null;
function pictureDialog() {
  if (open) return;
  if (!doc.parts.size) toast('There are no parts yet — the picture will be empty', 'warn');
  const img = el('img', { alt: 'Preview' });
  const busy = el('div', { class: 'picture-busy' }, '');
  const prev = el('div', { class: 'picture-prev' }, img, busy);
  const optsHost = el('div', { class: 'picture-opts' });
  const dim = el('div', { class: 'picture-dim' });
  const group = (label, key, items, after) => {
    const chips = el('div', { class: 'picture-chips' });
    const draw = () => { chips.innerHTML = ''; for (const [v, l] of items) chips.append(el('button', { class: 'chip' + (opts[key] === v ? ' on' : ''), onclick: () => { opts[key] = v; draw(); refresh(); } }, l)); };
    draw();
    return el('div', { 'data-key': key }, el('div', { class: 'picture-lbl' }, label), chips, after || null);
  };
  const cw = el('input', { class: 'inp', type: 'number', min: 64, max: 8192, value: opts.w, oninput: (e) => { opts.w = e.target.value; refresh(); } });
  const chh = el('input', { class: 'inp', type: 'number', min: 64, max: 8192, value: opts.h, oninput: (e) => { opts.h = e.target.value; refresh(); } });
  const custom = el('div', { class: 'picture-custom' }, cw, '×', chh, el('span', { class: 'muted small' }, 'px'));
  const fitRow = group('Frame', 'fit', [[true, 'Fit model'], [false, 'As on screen']]);
  const marginRow = group('Margin', 'margin', [['tight', 'Tight'], ['normal', 'Normal'], ['roomy', 'Roomy']]);
  optsHost.append(
    group('Angle', 'angle', [['current', 'Current view'], ['front', 'Front'], ['back', 'Back'], ['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['iso', '3D (iso)']]),
    fitRow, marginRow,
    group('Size', 'size', [['1080p', '1080p'], ['4k', '4K'], ['square', 'Square'], ['custom', 'Custom']], el('div', {}, custom, dim)),
    group('Background', 'bg', [['dark', 'Dark'], ['light', 'Light'], ['transparent', 'Transparent']]),
    group('Lighting', 'light', [['studio', 'Studio'], ['soft', 'Soft'], ['dramatic', 'Dramatic']]),
    group('Style', 'style', [['realistic', 'Realistic'], ['blueprint', 'Blueprint'], ['section', 'Cut in half'], ['four', 'Four views on one sheet']]),
    group('Floor grid', 'grid', [[false, 'Hidden'], [true, 'Shown']]),
  );
  let timer = 0;
  function refresh() {
    custom.style.display = opts.size === 'custom' ? '' : 'none';
    const showFit = opts.angle === 'current' && opts.style !== 'four';
    // dim (rather than hide) options that don't apply, so the dialog doesn't jump around
    const dimRow = (row, on) => { row.style.opacity = on ? '' : '0.35'; row.style.pointerEvents = on ? '' : 'none'; };
    dimRow(fitRow, showFit); dimRow(marginRow, !showFit || opts.fit);
    const [W, H] = outSize(opts); dim.textContent = `${W} × ${H} pixels`;
    prev.classList.toggle('checker', opts.bg === 'transparent');
    busy.textContent = 'Updating…';
    clearTimeout(timer); timer = setTimeout(drawPreview, 70);
  }
  function drawPreview() {
    if (!open) return;
    const [W, H] = outSize(opts); const k = Math.min(560 / W, 400 / H);
    const pw = Math.max(32, Math.round(W * k)), ph = Math.max(32, Math.round(H * k));
    try { const c = renderPicture(opts, pw, ph); img.src = c.toDataURL('image/png'); busy.textContent = ''; }
    catch (e) { console.error(e); busy.textContent = 'Preview failed: ' + e.message; }
  }
  async function make() {
    const [W, H] = outSize(opts);
    busy.textContent = 'Rendering ' + W + '×' + H + '…';
    await new Promise((r) => setTimeout(r, 30));
    try { return renderPicture(opts, W, H); } catch (e) { console.error(e); toast('Could not render the picture: ' + e.message, 'error'); return null; } finally { busy.textContent = ''; }
  }
  const viewName = () => (opts.style === 'four' ? 'four views' : opts.angle === 'current' ? 'picture' : VIEWS[opts.angle].label.toLowerCase());
  async function save() {
    const c = await make(); if (!c) return;
    const blob = await toBlob(c); const bytes = new Uint8Array(await blob.arrayBuffer());
    download(`${fileBase()} - ${viewName()}.png`, bytes, 'image/png');
    toast(`Saved ${c.width}×${c.height} picture`, 'ok');
  }
  async function copy() {
    if (!navigator.clipboard || !window.ClipboardItem) { toast('Copying pictures is not supported here — use Save PNG', 'warn'); return; }
    try {
      const c = await make(); if (!c) return;
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': toBlob(c) })]);
      toast('Picture copied — paste it anywhere', 'ok');
    } catch (e) { toast('Copy was blocked by the browser — use Save PNG instead', 'warn'); }
  }
  const body = el('div', { class: 'picture-wrap' }, prev, optsHost);
  let unguard = null;
  const m = modal('Take a picture', body, {
    width: 900,
    actions: [{ label: 'Cancel' }, { label: 'Copy', keep: true, run: () => { copy(); } }, { label: 'Save PNG', primary: true, keep: true, run: () => { save(); } }],
    onClose: () => { open = null; clearTimeout(timer); unguard && unguard(); },
  });
  open = m;
  unguard = keyGuard((e, typing) => {
    if (!isTopModal(m.box)) return 'pass';
    if (e.key === 'Escape') { m.close(); return true; }
    if (typing) return 'pass';
    if (e.key === 'Enter') { save(); return true; }
    if ((isMac ? e.metaKey : e.ctrlKey) && e.key === 'c') { copy(); return true; }
    return false;
  });
  refresh();
}

export function init() {
  features.picture = pictureDialog;
  features.renderPicture = renderPicture; // used by tests / other features
  window.cadFeatures ||= features; // scripting / test access to the feature registry
}
