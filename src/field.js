// VEX IQ Level Up (2026-27) field and game elements, built by the sim project's own field code (copied unchanged into
// src/sim/ from "level up sim with 1 dollar budget/src": game/field.ts, physics/bag.ts, render/bagMesh.ts, types.ts;
// only their import paths differ). The sim works in metres; everything is wrapped in a x1000 group so the app sees mm.
// App conventions match the sim's: Z up, tile tops at z = 0, field centred on the origin, +X along the 8 ft side.
// The perimeter is the real VEX CAD wall and corner pieces (assets/field-data.js), laid out exactly as the sim's
// render/fieldCad.ts does; the sim's plain box walls are hidden when the CAD loads.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildFieldMeshes, BAG_STARTS as SIM_BAGS } from './sim/field.ts';
import { BagMesh } from './sim/bagMesh.ts';
import { BAG } from './sim/bag.ts';
import { IN as M_IN, FIELD } from './sim/types.ts';

const S = 1000; // metres -> mm

/** 20 bags in their start spots, in mm (the sim's BAG_STARTS are in metres). */
export const BAG_STARTS = SIM_BAGS.map((b) => ({ ...b, x: b.x * S, y: b.y * S }));

function finish(root) {
  root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.userData.field = true; } });
  return root;
}

/** a bag at rest, lying flat with its underside on z = 0 (sim units: metres) */
function bagMesh(color) {
  const m = new BagMesh(color).mesh;
  m.frustumCulled = true;
  m.geometry.computeBoundingBox(); m.geometry.computeBoundingSphere();
  m.position.z = -m.geometry.boundingBox.min.z;
  m.name = `bag-${color}`;
  return m;
}

// ---- CAD perimeter (sim: render/fieldCad.ts) -------------------------------------------------------------------------
function b64ToBuffer(b64) {
  const s = atob(b64), u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u.buffer;
}
async function loadPiece(b64) {
  const gltf = await new Promise((res, rej) => new GLTFLoader().parse(b64ToBuffer(b64), '', res, rej));
  let mesh = null;
  gltf.scene.traverse((o) => { if (o.isMesh && !mesh) mesh = o; });
  if (!mesh) throw new Error('field GLB has no mesh');
  let g = mesh.geometry.clone(); // metres, same frame as the sim
  g.deleteAttribute('normal'); if (g.getAttribute('uv')) g.deleteAttribute('uv');
  g = toCreasedNormals(g, (35 * Math.PI) / 180); // hard along real edges (the pieces are decimated)
  return g;
}
function perimeterLayout() {
  const HL = FIELD.length / 2 / M_IN, HW = FIELD.width / 2 / M_IN, wall = [], corner = [];
  for (let x = -HL + 12; x <= HL - 12 + 1e-6; x += 12) wall.push([x, -HW, 0], [x, HW, Math.PI]);
  for (let y = -HW + 12; y <= HW - 12 + 1e-6; y += 12) wall.push([-HL, y, -Math.PI / 2], [HL, y, Math.PI / 2]);
  corner.push([-HL, -HW, 0], [HL, -HW, Math.PI / 2], [HL, HW, Math.PI], [-HL, HW, -Math.PI / 2]);
  return { wall, corner };
}
async function addCadPerimeter(field) {
  const data = typeof window !== 'undefined' ? window.CAD_FIELD_GLB : undefined;
  if (!data || !data.wall || !data.corner) return false;
  try {
    const [wall, corner] = await Promise.all([loadPiece(data.wall), loadPiece(data.corner)]);
    const lay = perimeterLayout(), m = new THREE.Matrix4();
    const place = (g, [x, y, rz]) => g.clone().applyMatrix4(m.makeRotationZ(rz).setPosition(x * M_IN, y * M_IN, 0));
    const merged = mergeGeometries([...lay.wall.map((p) => place(wall, p)), ...lay.corner.map((p) => place(corner, p))], false);
    if (!merged) throw new Error('could not merge the perimeter pieces');
    const boxes = ['n', 's', 'e', 'w'].map((s) => field.getObjectByName(`field:perimeter-${s}`));
    const material = boxes[0]?.material ?? new THREE.MeshStandardMaterial({ color: '#e4e6e8', roughness: 0.85 });
    const mesh = new THREE.Mesh(merged, material);
    mesh.name = 'field:perimeter-cad';
    field.add(mesh);
    for (const b of boxes) if (b) b.visible = false;
    return true;
  } catch (e) {
    console.warn('field CAD perimeter unavailable, keeping the simple walls', e);
    return false;
  }
}

// ---- public API ------------------------------------------------------------------------------------------------------
/** The whole field with its 20 starting bags, in mm. */
export async function buildField() {
  const sim = buildFieldMeshes(); // metres
  await addCadPerimeter(sim);
  const bags = new THREE.Group(); bags.name = 'bags';
  for (const s of SIM_BAGS) {
    const b = bagMesh(s.color);
    b.name = `bag-${s.id}`;
    b.position.x = s.x; b.position.y = s.y;
    b.rotation.z = (s.yawDeg * Math.PI) / 180;
    bags.add(b);
  }
  sim.add(bags);
  const field = new THREE.Group(); field.name = 'field';
  sim.scale.setScalar(S);
  field.add(sim);
  return finish(field);
}

// Individually placeable pieces: the matching objects of one sim field, real size (mm), base on z = 0, centred in x/y.
let simCache = null;
const simField = () => (simCache ??= buildFieldMeshes());
function pick(name, test, rotZ = 0) {
  const inner = new THREE.Group();
  for (const c of simField().children) if (test(c.name)) inner.add(c.clone());
  inner.scale.setScalar(S); inner.rotation.z = rotZ;
  return grounded(inner, name);
}
function grounded(obj, name) {
  const g = new THREE.Group(); g.name = name;
  g.add(obj);
  g.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(g);
  obj.position.x -= (b.min.x + b.max.x) / 2;
  obj.position.y -= (b.min.y + b.max.y) / 2;
  obj.position.z -= b.min.z;
  return g;
}
function bagElement(color) {
  const inner = new THREE.Group(); inner.add(bagMesh(color)); inner.scale.setScalar(S);
  return grounded(inner, `bag-${color}`);
}
const re = (r) => (n) => r.test(n);

export const GAME_ELEMENTS = [
  ...['red', 'blue', 'yellow'].map((c) => ({ id: `bag-${c}`, name: `Bean bag (${c})`, build: () => finish(bagElement(c)) })),
  { id: 'pyramid-red', name: 'Pyramid (red, L1/L2/L3)', build: () => finish(pick('pyramid-red', re(/^(goal:red-L[123]|field:red-backstop)/))) },
  { id: 'pyramid-blue', name: 'Pyramid (blue, L1/L2/L3)', build: () => finish(pick('pyramid-blue', re(/^(goal:blue-L[123]|field:blue-backstop)/))) },
  { id: 'goal-l4', name: 'L4 goal (24 in)', build: () => finish(pick('goal-l4', re(/^(goal:L4-a$|field:L4-a-)/))) },
  { id: 'barrier', name: 'Barrier (wall frame, rail, post, floor strip)', build: () => finish(pick('barrier', re(/^field:(barrier|wall-structure)-A-/))) },
  { id: 'floor-goal-red', name: 'Floor goal border (red)', build: () => finish(pick('floor-goal-red', re(/^field:beam-red-floor-/))) },
  { id: 'floor-goal-blue', name: 'Floor goal border (blue)', build: () => finish(pick('floor-goal-blue', re(/^field:beam-blue-floor-/))) },
  { id: 'load-zone-red', name: 'Load zone border (red)', build: () => finish(pick('load-zone-red', re(/^field:beam-red-load-/))) },
  { id: 'load-zone-blue', name: 'Load zone border (blue)', build: () => finish(pick('load-zone-blue', re(/^field:beam-blue-load-/))) },
];

export const BAG_SIZE_MM = { len: BAG.len * S, wid: BAG.wid * S, thick: BAG.thick * S };
