// Competition field: shows the VEX IQ Level Up field (src/field.js) around the robot; not part of the document. The game
// elements are also placeable library items (category 'Game').
import * as THREE from 'three';
import { vp, updateShadowBounds } from './viewport.js';
import { registerProcedural } from './library.js';
import { features } from './features.js';
import { toast } from './ui-core.js';
import { buildField, GAME_ELEMENTS } from './field.js';
import { defFromObject } from './feat-mech-proc.js';

const KEY = 'viqcad.field.v1';
let building = null, framed = false, gridWas = null;

const BAG = { red: '#d42a2a', blue: '#18a6df', yellow: '#f2cc1a' };
function colorOf(mesh, mat) { if (mat && mat.map) { const m = /(red|blue|yellow)/.exec(mesh.name || mesh.parent?.name || ''); if (m) return BAG[m[1]]; } return null; }

function registerElements() {
  for (const g of GAME_ELEMENTS) {
    const id = 'game-' + g.id;
    registerProcedural({ id, name: g.name, partNo: 'Level Up game element', cat: 'Game', color: null }, () => defFromObject({ id, name: g.name, partNo: 'Level Up game element', cat: 'Game', root: g.build(), colorOf }));
  }
}

async function ensureField() {
  if (vp.fieldGroup) return vp.fieldGroup;
  // the field CAD data script is deferred; wait for it when the app starts up with the field on
  if (!window.CAD_FIELD_GLB && document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
  if (!building) building = buildField().then((f) => { f.visible = false; f.name = 'competition-field'; vp.scene.add(f); vp.fieldGroup = f; return f; });
  return building;
}

function frameField() {
  // whole field from the audience side, slightly raised
  const target = new THREE.Vector3(0, 0, 60); const dir = new THREE.Vector3(0.35, -1, 0.85).normalize();
  // fit the 8 x 6 ft field (plus walls) in whichever of the vertical / horizontal view angles is narrower
  const v = THREE.MathUtils.degToRad(vp.persp.fov / 2); const h = Math.atan(Math.tan(v) * vp.persp.aspect);
  const dist = 1300 / Math.sin(Math.min(v, h));
  const t0 = vp.controls.target.clone(), p0 = vp.camera.position.clone(), p1 = target.clone().addScaledVector(dir, dist); const start = performance.now();
  const step = () => {
    const k = Math.min(1, (performance.now() - start) / 450); const e = 1 - Math.pow(1 - k, 3);
    vp.controls.target.lerpVectors(t0, target, e); vp.camera.position.lerpVectors(p0, p1, e); vp.needsRender = true;
    if (k >= 1) vp.onFrame.delete(step);
  };
  vp.onFrame.add(step);
}

export async function setField(on, { frame = true, save = true } = {}) {
  if (on) {
    let f;
    try { f = await ensureField(); } catch (e) { console.error(e); toast('Could not build the field: ' + e.message, 'error'); return; }
    f.visible = true;
    // the grid sits at the tile tops (z = 0); hide it while the field is shown
    if (gridWas === null) { gridWas = vp.settings.grid; vp.settings.grid = false; }
    // the floor disc and shadow catcher sit at z = 0, exactly on the tile tops: drop them to the real floor under the
    // 12.5 mm tiles while the field is shown (they would z-fight with the tiles otherwise)
    floorZ(true);
    if (frame && !framed) { framed = true; frameField(); }
  } else if (vp.fieldGroup) {
    vp.fieldGroup.visible = false;
    if (gridWas !== null) { vp.settings.grid = gridWas; gridWas = null; }
    floorZ(false);
  }
  if (save) try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) { /* private mode */ }
  updateShadowBounds(); vp.needsRender = true;
}
let floorWas = null;
function floorZ(down) {
  const objs = [vp.ground, vp.catcher].filter(Boolean);
  if (down && !floorWas) { floorWas = objs.map((o) => o.position.z); objs.forEach((o, i) => (o.position.z = -12.6 - i * 0.05)); }
  else if (!down && floorWas) { objs.forEach((o, i) => (o.position.z = floorWas[i])); floorWas = null; }
}
const isOn = () => !!(vp.fieldGroup && vp.fieldGroup.visible);

export function init() {
  registerElements();
  window.dispatchEvent(new Event('cad-catalog'));
  features.toggleField = () => setField(!isOn()).then(() => toast(isOn() ? (features.codeOpen() ? 'Competition field on' : 'Competition field on — click a part, then click on the field to place it') : 'Field hidden', 'info', 2200));
  let saved = null; try { saved = localStorage.getItem(KEY); } catch (e) { /* ignore */ }
  if (saved === '1') setField(true, { frame: false });
  window.cadMech = Object.assign(window.cadMech || {}, { setField, fieldOn: isOn });
}
