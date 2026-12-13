// Building part definitions in code (game elements): one merged geometry with a group per colour, plus the voxel grid
// that collisions use - the same shape of def the part files decode to.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const srgb = (hex) => [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255];

export function voxelize(bbox, inside, r = 1) {
  const o = [Math.floor(bbox.min.x / r) * r - r, Math.floor(bbox.min.y / r) * r - r, Math.floor(bbox.min.z / r) * r - r];
  const d = [Math.ceil((bbox.max.x - o[0]) / r) + 1, Math.ceil((bbox.max.y - o[1]) / r) + 1, Math.ceil((bbox.max.z - o[2]) / r) + 1];
  const [nx, ny, nz] = d; const bits = new Uint8Array(Math.ceil((nx * ny * nz) / 8)); let count = 0;
  for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) {
    if (!inside(o[0] + (x + 0.5) * r, o[1] + (y + 0.5) * r, o[2] + (z + 0.5) * r)) continue;
    const i = (x * ny + y) * nz + z; bits[i >> 3] |= 1 << (i & 7); count++;
  }
  return { vox: { o, d, r, bits }, vol: count * r * r * r };
}

// Def from a three.js object tree (game elements): one group per material colour; voxels from the meshes' boxes.
export function defFromObject({ id, name, partNo = '', cat, root, colorOf, res }) {
  root.updateMatrixWorld(true);
  const buckets = new Map(); const boxes = [];
  const c = new THREE.Color();
  root.traverse((o) => {
    if (!o.isMesh) return;
    let g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    if (o.isInstancedMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const groups = g.groups.length ? g.groups : [{ start: 0, count: g.index ? g.index.count : g.attributes.position.count, materialIndex: 0 }];
    const ni = g.index ? g : null;
    const flat = ni ? g.toNonIndexed() : g;
    for (const k of Object.keys(flat.attributes)) if (k !== 'position' && k !== 'normal') flat.deleteAttribute(k);
    if (!flat.attributes.normal) flat.computeVertexNormals();
    for (const gr of groups) {
      const m = mats[gr.materialIndex ?? 0] || mats[0];
      const hex = (colorOf && colorOf(o, m)) || '#' + c.copy(m.color).getHexString(THREE.SRGBColorSpace);
      const part = new THREE.BufferGeometry();
      for (const k of ['position', 'normal']) { const a = flat.attributes[k]; part.setAttribute(k, new THREE.BufferAttribute(a.array.slice(gr.start * 3, (gr.start + gr.count) * 3), 3)); }
      (buckets.get(hex) || buckets.set(hex, []).get(hex)).push(part);
    }
    g.computeBoundingBox(); boxes.push(g.boundingBox.clone());
  });
  const keys = [...buckets.keys()];
  const merged = mergeGeometries(keys.map((k) => mergeGeometries(buckets.get(k), false)), true);
  merged.computeBoundingBox(); merged.computeBoundingSphere();
  const s = merged.boundingBox.getSize(new THREE.Vector3());
  const r = res || Math.max(1, Math.ceil(Math.max(s.x, s.y, s.z) / 110));
  const vox = voxelize(merged.boundingBox, (x, y, z) => boxes.some((b) => x >= b.min.x && x <= b.max.x && y >= b.min.y && y <= b.max.y && z >= b.min.z && z <= b.max.z), r);
  return { id, name, partNo, cat, geom: merged, groupColors: keys.map(srgb), box: merged.boundingBox.clone(), conn: [], vox: vox.vox, vol: vox.vol, sym: null };
}
