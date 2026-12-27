// What Code mode shows in the 3D view: the robot at its place on the field, its moving parts, the start marker, the
// path it drove, Touch LEDs, pushed bags, and the cameras. Only meshes move; the document is never touched.
import * as THREE from 'three';
import { vp, updateShadowBounds, markInteractive, pickGround, pickPart, rayFrom, setOrtho, stopCamera, shiftView } from '../viewport.js';
import { doc } from '../doc.js';

const M4 = () => new THREE.Matrix4(); const TRAIL = 6000;
export class Stage {
  constructor() {
    this.g = new THREE.Group(); this.g.name = 'code-stage'; this.g.visible = false; vp.scene.add(this.g); this.rest = new Map(); this.touched = new Set(); this.cam = 'follow'; this.leds = new Map(); this.tmp = M4(); this.last = null;
    const s = new THREE.Shape(); s.moveTo(0, 34); s.lineTo(30, -14); s.lineTo(13, -14); s.lineTo(13, -40); s.lineTo(-13, -40); s.lineTo(-13, -14); s.lineTo(-30, -14); s.closePath();
    this.arrow = new THREE.Mesh(new THREE.ShapeGeometry(s), new THREE.MeshBasicMaterial({ color: 0xffc21a, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide })); this.arrow.renderOrder = 5; this.g.add(this.arrow);
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3)); geo.setDrawRange(0, 0); this.trail = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffc21a, transparent: true, opacity: 0.85 })); this.trail.frustumCulled = false; this.g.add(this.trail); this.tn = 0;
  }
  enter() { stopCamera(); this.g.visible = true; this.back = { t: vp.controls.target.clone(), p: vp.camera.position.clone(), ortho: !!vp.camera.isOrthographicCamera, zoom: vp.camera.zoom }; if (this.back.ortho) setOrtho(false); vp.partsGroup.matrixAutoUpdate = false; vp.extraGroup.matrixAutoUpdate = false; this.snapshot(); }
  leave() {
    stopCamera();     this.restoreParts(); for (const g of [vp.partsGroup, vp.extraGroup]) { g.matrix.identity(); g.matrixAutoUpdate = true; g.matrixWorldNeedsUpdate = true; } this.bags(null); this.g.visible = false; this.sim = null; this.last = null;
    if (this.back) { if (this.back.ortho) { setOrtho(true); vp.camera.zoom = this.back.zoom; vp.camera.updateProjectionMatrix(); } vp.controls.target.copy(this.back.t); vp.camera.position.copy(this.back.p); vp.camera.up.set(0, 0, 1); vp.controls.enabled = true; vp.controls.update(); } updateShadowBounds(); vp.needsRender = true;
  }
  snapshot() { this.restoreParts(); this.rest.clear(); for (const p of doc.parts.values()) this.rest.set(p.uid, M4().fromArray(p.m)); }
  restoreParts() { for (const u of this.touched) { const m = vp.meshes.get(u), p = doc.parts.get(u); if (m && p) { m.matrix.fromArray(p.m); m.matrixWorldNeedsUpdate = true; } } this.touched.clear(); }
  use(sim) { this.restoreParts(); this.sim = sim; this.posed = null; this.clearTrail(); this.last = null; for (const l of this.leds.values()) { this.g.remove(l); } this.leds.clear(); this.draw(null, true); this.shadows(); }
  shadows() { updateShadowBounds(); }
  clearTrail() { this.tn = 0; this.trail.geometry.setDrawRange(0, 0); this.lx = null; }

  draw(world, force = false) {
    const s = this.sim; if (!s) return; const key = `${s.x.toFixed(2)},${s.y.toFixed(2)},${s.th.toFixed(4)}`; const moved = key !== this.last || force; const arms = s.mats !== this.posed || force || [...s.wheels].some((q) => q.spin);
    if (moved) { this.last = key; s.base(this.tmp); for (const g of [vp.partsGroup, vp.extraGroup]) { g.matrix.copy(this.tmp); g.matrixWorldNeedsUpdate = true; } const c = s.centre(); this.follow(c); if (world) { if (this.lx == null || Math.hypot(c.x - this.lx, c.y - this.ly) > 6) { this.lx = c.x; this.ly = c.y; if (this.tn < TRAIL) { const p = this.trail.geometry.attributes.position; p.setXYZ(this.tn++, c.x, c.y, 2.5); p.needsUpdate = true; this.trail.geometry.setDrawRange(0, this.tn); } } } }
    if (arms) { this.posed = s.mats; for (const map of [s.mats, s.freeWheels()]) for (const [c, M] of map) for (const u of s.model.clusters.get(c).parts) { const mesh = vp.meshes.get(u), R = this.rest.get(u); if (!mesh || !R) continue; mesh.matrix.multiplyMatrices(M, R); mesh.matrixWorldNeedsUpdate = true; this.touched.add(u); } }
    const c = s.centre(); const f = Math.max(s.foot[2] - s.foot[0], s.foot[3] - s.foot[1]) / 2 + 62; const a = (c.yaw * Math.PI) / 180; this.arrow.visible = !world; this.arrow.position.set(c.x + Math.cos(a) * f, c.y + Math.sin(a) * f, 3); this.arrow.rotation.z = a - Math.PI / 2;
    this.bags(s); if (world) this.lights(world); if (moved || arms) { markInteractive(180); vp.needsRender = true; }
  }
  bags(s) { const g = vp.fieldGroup?.getObjectByName('bags'); if (!g) return; const by = new Map((s?.bags || []).map((b) => [b.id, b])); for (const m of g.children) { const h = (m.userData.home ||= { x: m.position.x, y: m.position.y }); const b = by.get(m.name.replace(/^bag-/, '')); const x = b ? b.x / 1000 : h.x, y = b ? b.y / 1000 : h.y; const vis = !s || !!b; if (Math.abs(m.position.x - x) > 1e-6 || Math.abs(m.position.y - y) > 1e-6 || m.visible !== vis) { m.position.x = x; m.position.y = y; m.visible = vis; vp.needsRender = true; } } }
  lights(world) {
    for (const [uid, st] of world.leds) {
      let l = this.leds.get(uid); if (!l) { l = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 1.6), new THREE.MeshBasicMaterial({ transparent: true })); l.renderOrder = 4; this.leds.set(uid, l); this.g.add(l); } const d = world.D.sensors.find((x) => x.uid === uid); if (!d) continue;
      const blink = st.blink ? world.now() % (st.blink[0] + st.blink[1]) < st.blink[0] : true; const on = st.on && blink && st.hex !== '#00000000'; const { p, d: dir } = this.sim.eye(d); l.position.copy(p).addScaledVector(dir, 1); l.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir); if (l.visible !== on || l.userData.hex !== st.hex) vp.needsRender = true; l.visible = on; l.userData.hex = st.hex; l.material.color.set(st.hex.slice(0, 7)); l.material.opacity = 0.35 + 0.6 * (st.bright / 100);
    }
  }

  // ---- cameras ----
  setCam(k) { this.cam = k; this.fc = null; if (this.sim) this.frame(); }
  frame() {
    stopCamera(); const c = this.sim.centre(); const t = vp.controls.target, p = vp.camera.position; const tv = Math.tan(THREE.MathUtils.degToRad(vp.persp.fov / 2)), th = tv * vp.persp.aspect; const fit = (r) => r / Math.sin(Math.atan(Math.min(tv, th))), flat = (w, h) => Math.max(w / th, h / tv);
    if (this.cam === 'top') { const on = vp.fieldGroup?.visible; const d = on ? flat(1290, 1120) : fit(800); t.set(on ? 0 : c.x, on ? 0 : c.y, 0); p.set(t.x, t.y - 1, d); } else if (this.cam === 'field') { const d = flat(1420, 1050); t.set(0, -60, 40); p.set(0, -0.78 * d, 0.7 * d); } else { const a = (c.yaw * Math.PI) / 180 + Math.PI * 0.82, d = fit(430); t.set(c.x, c.y, 60); p.set(c.x + Math.cos(a) * d * 0.8, c.y + Math.sin(a) * d * 0.8, 60 + d * 0.58); } vp.controls.update(); this.fc = { x: c.x, y: c.y }; vp.needsRender = true;
  }
  follow(c) { if (this.cam !== 'follow') return; if (!this.fc) { this.fc = { x: c.x, y: c.y }; return; } const dx = c.x - this.fc.x, dy = c.y - this.fc.y; if (!dx && !dy) return; this.fc = { x: c.x, y: c.y }; shiftView(dx, dy); vp.controls.update(); }

  // ---- mouse ----
  hit(ev) { return pickPart(ev); } ground(ev) { return pickGround(ev); } ray(ev) { return rayFrom(ev); }
}
