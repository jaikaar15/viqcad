// Shared helpers for the "docs" features (pictures, build instructions, versions, notes, modules):
// a small self-contained 3D stage (own renderer + scene, never touches the main viewport), camera framing,
// keyboard guards for overlays, and the print-layout helper.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { getDefSync, loadDef, byId } from './library.js';
import { materialsFor, defaultColorFor } from './viewport.js';
import { el } from './util.js';

// ---------------- styles ----------------
export function injectStyle(id, css) {
  if (document.getElementById(id)) return;
  document.head.append(el('style', { id }, css));
}

// ---------------- camera framing ----------------
// Place a perspective camera looking along -dir (dir points from the model towards the camera) so that the
// box fills the frame with `margin` (fraction of the frame kept free on each side). Exact for the 8 box corners.
export function fitCamera(cam, box, dir, up = new THREE.Vector3(0, 0, 1), aspect = cam.aspect, margin = 0.08) {
  const c = box.getCenter(new THREE.Vector3());
  const z = dir.clone().normalize();
  let u = up.clone(); if (Math.abs(u.dot(z)) > 0.999) u = new THREE.Vector3(0, 1, 0);
  const x = new THREE.Vector3().crossVectors(u, z).normalize(); const y = new THREE.Vector3().crossVectors(z, x);
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const q = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(c);
    pts.push([q.dot(x), q.dot(y), q.dot(z)]);
  }
  const k = Math.max(0.05, 1 - 2 * margin);
  const tv = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * k, th = tv * aspect;
  const span = (D, t, j) => { let lo = -Infinity, hi = Infinity; for (const p of pts) { const d = Math.max(1e-6, D - p[2]); lo = Math.max(lo, p[j] - t * d); hi = Math.min(hi, p[j] + t * d); } return [lo, hi]; };
  const ok = (D) => { const a = span(D, th, 0), b = span(D, tv, 1); return a[0] <= a[1] && b[0] <= b[1]; };
  const R = Math.max(1, box.getSize(new THREE.Vector3()).length() / 2);
  let lo = R * 0.2, hi = R * 400;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (ok(m)) hi = m; else lo = m; }
  const D = hi; const sx = span(D, th, 0), sy = span(D, tv, 1);
  const ox = (sx[0] + sx[1]) / 2, oy = (sy[0] + sy[1]) / 2;
  const target = c.clone().addScaledVector(x, ox).addScaledVector(y, oy);
  cam.position.copy(target).addScaledVector(z, D);
  cam.up.copy(u); cam.lookAt(target);
  cam.near = Math.max(0.5, D - R * 1.6); cam.far = D + R * 3 + 100; cam.aspect = aspect; cam.updateProjectionMatrix();
  return { target, distance: D };
}

// ---------------- a tiny independent renderer ----------------
const greyCache = new Map();
export function fadedMaterial(kind = 'grey') {
  if (greyCache.has(kind)) return greyCache.get(kind);
  const m = kind === 'ghost'
    ? new THREE.MeshStandardMaterial({ color: 0xc9ced6, roughness: 0.6, transparent: true, opacity: 0.28, depthWrite: false })
    : new THREE.MeshStandardMaterial({ color: 0x8e949c, roughness: 0.75, metalness: 0 });
  greyCache.set(kind, m); return m;
}
export class Stage {
  constructor({ width = 320, height = 200, alpha = true, canvas = null } = {}) {
    const r = new THREE.WebGLRenderer({ antialias: true, alpha, preserveDrawingBuffer: true, canvas: canvas || undefined });
    r.setPixelRatio(1); r.setSize(width, height, false);
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.08;
    r.localClippingEnabled = false;
    this.r = r; this.w = width; this.h = height;
    const scene = new THREE.Scene(); this.scene = scene;
    const pm = new THREE.PMREMGenerator(r); scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture; pm.dispose();
    scene.environmentIntensity = 0.85;
    const key = new THREE.DirectionalLight(0xfff4e8, 2.0); key.position.set(0.6, -1, 1.6); scene.add(key); scene.add(key.target); this.key = key;
    scene.add(new THREE.HemisphereLight(0xe8eeff, 0x2b2621, 0.6));
    const fill = new THREE.DirectionalLight(0xcfe0ff, 0.5); fill.position.set(-1, 0.6, 0.5); scene.add(fill);
    this.cam = new THREE.PerspectiveCamera(30, width / height, 1, 50000); this.cam.up.set(0, 0, 1);
    this.group = new THREE.Group(); scene.add(this.group);
  }
  setSize(w, h, pr = 1) { this.w = w; this.h = h; this.r.setPixelRatio(pr); this.r.setSize(w, h, false); this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); }
  clear() { for (const c of [...this.group.children]) { this.group.remove(c); } }
  addPart(type, m, color, materials) {
    const def = getDefSync(type); if (!def) return null;
    const mesh = new THREE.Mesh(def.geom, materials || materialsFor(def, color ?? defaultColorFor(type)));
    mesh.matrixAutoUpdate = false; if (m.isMatrix4) mesh.matrix.copy(m); else mesh.matrix.fromArray(m);
    mesh.userData.type = type; mesh.userData.color = color ?? defaultColorFor(type);
    this.group.add(mesh); return mesh;
  }
  box(onlyVisible = true) {
    const b = new THREE.Box3();
    for (const m of this.group.children) { if (onlyVisible && !m.visible) continue; m.updateMatrixWorld(true); b.expandByObject(m); }
    return b;
  }
  frame(dir = new THREE.Vector3(0.75, -1.1, 0.8), margin = 0.08, box = this.box()) {
    if (box.isEmpty()) box = new THREE.Box3(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 50));
    const res = fitCamera(this.cam, box, dir, new THREE.Vector3(0, 0, 1), this.w / this.h, margin);
    const c = res.target; this.key.target.position.copy(c); this.key.position.copy(c).add(new THREE.Vector3(0.6, -1, 1.6).multiplyScalar(res.distance));
    return res;
  }
  render(bg = null) {
    if (bg == null) { this.scene.background = null; this.r.setClearColor(0x000000, 0); } else { this.scene.background = new THREE.Color(bg); }
    this.r.render(this.scene, this.cam);
  }
  dataURL(type = 'image/png', q) { return this.r.domElement.toDataURL(type, q); }
  dispose() { this.clear(); this.r.dispose(); this.r.forceContextLoss?.(); }
}

// One shared off-screen stage for thumbnails (modules, versions, print pages).
let shared = null;
export async function renderParts(list, { w = 240, h = 180, dir, bg = null, margin = 0.06, type = 'image/png', quality = 0.85 } = {}) {
  await Promise.all([...new Set(list.map((p) => p.type))].map((t) => loadDef(t).catch(() => null)));
  shared ||= new Stage({ width: w, height: h });
  const s = shared; s.setSize(w, h); s.clear();
  for (const p of list) s.addPart(p.type, p.m, p.color);
  s.frame(dir, margin);
  s.render(bg);
  const url = s.dataURL(type, quality);
  s.clear();
  return url;
}

// ---------------- keyboard guard for full-screen overlays / dialogs ----------------
// Runs before the app's own shortcut handlers (window capture phase) so nothing edits the model underneath.
export function keyGuard(handler) {
  // handler(e, typing) -> true: handled (default prevented) · 'pass': let the app see it · anything else: swallowed.
  // While typing in a field the event always reaches the field (the app's shortcuts ignore fields anyway).
  const fn = (e) => {
    const t = e.target;
    const typing = !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable));
    const r = handler(e, typing);
    if (r === 'pass' || (typing && r !== true)) return;
    if (r === true) e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener('keydown', fn, true);
  return () => window.removeEventListener('keydown', fn, true);
}

// Is this dialog (its .modal box) the one on top? Escape should only close the top-most dialog.
export function isTopModal(box) {
  const all = document.querySelectorAll('.modal-back');
  return !!box && all.length > 0 && all[all.length - 1] === box.parentElement;
}

// ---------------- printing ----------------
// Builds a print-only layout (hidden on screen) and opens the print dialog. The native app overrides window.print.
injectStyle('docs-print-css', `
@media screen { .docs-print { display: none !important; } }
@media print {
  html, body { height: auto !important; overflow: visible !important; background: #fff !important; color: #111 !important; }
  body > *:not(.docs-print) { display: none !important; }
  .docs-print { display: block !important; font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color: #111; }
  .docs-print .pp-page { page-break-after: always; break-after: page; padding: 0; }
  .docs-print .pp-page:last-child { page-break-after: auto; break-after: auto; }
  @page { margin: 14mm; }
}
.docs-print h1 { font-size: 22px; margin: 0 0 4px; } .docs-print h2 { font-size: 18px; margin: 0 0 8px; }
.docs-print .pp-sub { color: #555; margin-bottom: 14px; }
.docs-print .pp-img { width: 100%; max-height: 150mm; object-fit: contain; border: 1px solid #ddd; border-radius: 6px; background: #f6f7f9; }
.docs-print table { width: 100%; border-collapse: collapse; margin-top: 10px; }
.docs-print th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #555; border-bottom: 2px solid #222; padding: 4px 6px; }
.docs-print td { border-bottom: 1px solid #ddd; padding: 4px 6px; vertical-align: middle; }
.docs-print td.pp-q { font-weight: 700; font-size: 14px; width: 48px; }
.docs-print td img { width: 40px; height: 40px; object-fit: contain; }
.docs-print .pp-parts { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 10px; }
.docs-print .pp-part { display: flex; align-items: center; gap: 6px; border: 1px solid #ccc; border-radius: 6px; padding: 4px 8px 4px 4px; }
.docs-print .pp-part img { width: 44px; height: 44px; object-fit: contain; }
.docs-print .pp-part b { font-size: 15px; }
.docs-print .pp-step { display: inline-block; background: #ffc21a; color: #111; font-weight: 800; border-radius: 6px; padding: 2px 10px; margin-right: 8px; }
.docs-print .pp-swatch { display: inline-block; width: 10px; height: 10px; border-radius: 2px; border: 1px solid #0003; margin-right: 4px; vertical-align: -1px; }
`);
export function printLayout(pages, title) {
  for (const old of document.querySelectorAll('.docs-print')) old.remove();
  const host = el('div', { class: 'docs-print', 'data-title': title || '' }, pages);
  document.body.append(host);
  const oldTitle = document.title; if (title) document.title = title;
  const done = () => { window.removeEventListener('afterprint', done); document.title = oldTitle; };
  window.addEventListener('afterprint', done);
  // give images a moment to decode before the print snapshot
  return Promise.all([...host.querySelectorAll('img')].map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })))).then(() => {
    try { window.print(); } catch (e) { console.warn(e); }
    setTimeout(() => { if (document.title === title) document.title = oldTitle; }, 4000);
    return host;
  });
}

// How good a part is as the "base" of a build or module: frames (beams, plates, connectors) first; wheels, gears,
// motors and pins last. Multiply by the part's box volume.
export function baseWeight(type) {
  const cat = byId.get(type)?.cat || '';
  return type === '228-2540' ? 50 : /Beams|Plates|Connectors|Special/.test(cat) ? 1 : /Electronics|Pneumatics/.test(cat) ? 0.15 : /Wheels|Chain|Gears/.test(cat) ? 0.08 : 0.3;
}

// ---------------- words ----------------
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
export const numberWord = (n) => WORDS[n] || String(n);
export const partName = (type) => byId.get(type)?.name || type;
export function plural(name, n) {
  if (n === 1) return name;
  // "Corner Connector (Weak)" → "Corner Connectors (Weak)"
  const m = /^(.*\S)(\s+\([^()]*\))$/.exec(name); if (m) return plural(m[1], n) + m[2];
  if (/(ss|x|ch|sh)$/i.test(name)) return name + 'es';
  if (/s$/i.test(name)) return name; // already plural ("Tee Fittings")
  if (/[^aeiou]y$/i.test(name)) return name.slice(0, -1) + 'ies';
  return name + 's';
}
export function fmtDate(t) { const d = new Date(t); return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }
export function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
