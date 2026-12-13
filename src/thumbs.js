// Part thumbnails: pre-baked (assets/thumbs.js -> window.CAD_THUMBS) or rendered on demand and cached.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { loadDef } from './library.js';
import { materialsFor, defaultColorFor } from './viewport.js';

const baked = window.CAD_THUMBS || {};
const cache = new Map();
let R = null;
const queue = []; let busy = false;

function renderer() {
  if (R) return R;
  const size = 160;
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setPixelRatio(1); r.setSize(size, size); r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.1;
  const scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(r); scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(1, -1.3, 2); scene.add(key);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x333333, 0.7));
  const cam = new THREE.PerspectiveCamera(28, 1, 0.1, 10000); cam.up.set(0, 0, 1);
  R = { r, scene, cam, size };
  return R;
}

export function thumbFor(id) {
  if (baked[id]) return Promise.resolve(baked[id]);
  if (cache.has(id)) return cache.get(id);
  const p = new Promise((resolve) => { queue.push({ id, resolve }); pump(); });
  cache.set(id, p);
  return p;
}
async function pump() {
  if (busy) return; busy = true;
  while (queue.length) {
    const { id, resolve } = queue.shift();
    try { resolve(await renderThumb(id)); } catch (e) { resolve(null); }
    await new Promise((r) => setTimeout(r, 0));
  }
  busy = false;
}
export async function renderThumb(id, color) {
  const def = await loadDef(id);
  const { r, scene, cam } = renderer();
  const mesh = new THREE.Mesh(def.geom, materialsFor(def, color ?? defaultColorFor(id)));
  scene.add(mesh);
  const box = def.box; const c = box.getCenter(new THREE.Vector3()); const s = box.getSize(new THREE.Vector3());
  const rad = s.length() / 2;
  // view from a 3/4 angle, looking at the largest face
  const dir = new THREE.Vector3(0.75, -1.1, 0.95);
  if (s.z > s.x * 1.4 && s.z > s.y * 1.4) dir.set(1, -1.3, 0.5); // tall parts (shafts, standoffs, pins)
  dir.normalize();
  const d = rad / Math.sin(THREE.MathUtils.degToRad(cam.fov / 2)) * 1.02;
  cam.position.copy(c).addScaledVector(dir, d); cam.near = d / 50; cam.far = d * 4; cam.lookAt(c); cam.updateProjectionMatrix();
  r.setClearColor(0x000000, 0);
  r.render(scene, cam);
  scene.remove(mesh);
  return r.domElement.toDataURL('image/png');
}
