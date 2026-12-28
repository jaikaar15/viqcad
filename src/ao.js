// Ambient occlusion that costs almost nothing while you look around, because none of it depends on the camera:
// - every part TYPE gets its own shading baked in once: how much of the sky each point of its surface can see past the
//   rest of that part (dark holes, gear teeth, the inside of a motor). The GPU does it in a few milliseconds a part, right
//   after the part loads, so there is nothing to store and it works for parts converted long ago too;
// - the ROBOT gets one small 3D picture of how full each bit of space is. Every pixel looks a little way out from its
//   surface in that picture, which darkens where parts crowd together and under the robot on the floor. It is only
//   remade when a part moves.
// (Before this, the whole robot was drawn a second time for every new view and then blurred, so AO had to be switched
// off while anything moved.)
import * as THREE from 'three';

/** Shared by every patched material. `on` is 1 only while the main scene is drawn: thumbnails and the instructions use
 *  the same materials for parts that aren't where the robot is. */
export const aoUniforms = {
  aoVol: { value: null }, aoMin: { value: new THREE.Vector3() }, aoInv: { value: new THREE.Vector3(1, 1, 1) },
  aoTo: { value: new THREE.Matrix4() },   // from the world to the robot's own space (Code mode drives the robot about as one piece)
  aoCell: { value: 5 }, aoOn: { value: 0 }, aoSelf: { value: 1 },
};

const VOL_GLSL = `
uniform highp sampler3D aoVol; uniform mat4 aoTo; uniform vec3 aoMin, aoInv; uniform float aoCell, aoOn, aoSelf;
float aoFull(vec3 p, float lod) { vec3 q = (p - aoMin) * aoInv; vec3 e = step(vec3(0.0), q) * step(q, vec3(1.0)); return textureLod(aoVol, q, lod).r * e.x * e.y * e.z; }
// how much of what a surface at p facing n looks out on is filled by parts close by
float aoCrowd(vec3 wp, vec3 wn) {
  vec3 p = (aoTo * vec4(wp, 1.0)).xyz, n = mat3(aoTo) * wn; float c = aoCell;
  float near = aoFull(p + n * c * 1.5, 0.0), mid = aoFull(p + n * c * 3.0, 1.0), far = aoFull(p + n * c * 6.5, 2.0);
  return 1.0 - (1.0 - 0.62 * smoothstep(0.04, 0.95, near)) * (1.0 - 0.5 * smoothstep(0.03, 0.8, mid)) * (1.0 - 0.38 * smoothstep(0.02, 0.6, far));
}`;

/** Make a lit material use the baked shading. */
export function useAO(mat) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, aoUniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float occ; varying float vOcc; varying vec3 vAoP; varying vec3 vAoN;')
      .replace('#include <project_vertex>', `#include <project_vertex>
  vOcc = occ; vec4 aoW = vec4(transformed, 1.0); vec3 aoN = objectNormal;
  #ifdef USE_INSTANCING
    aoW = instanceMatrix * aoW; aoN = mat3(instanceMatrix) * aoN;
  #endif
  vAoP = (modelMatrix * aoW).xyz; vAoN = mat3(modelMatrix) * aoN;`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying float vOcc; varying vec3 vAoP; varying vec3 vAoN;${VOL_GLSL}`)
      .replace('#include <aomap_fragment>', `
  float aoSee = 1.0 - aoSelf * vOcc * (0.62 + 0.3 * vOcc);   // gentle on shallow relief, dark down a hole
  if (aoOn > 0.0) aoSee *= 1.0 - aoOn * aoCrowd(vAoP, normalize(vAoN));
  // light from all around is blocked fully, the lamps partly: that is what makes a joint read as a joint
  reflectedLight.indirectDiffuse *= aoSee; reflectedLight.indirectSpecular *= mix(aoSee, 1.0, 0.15);
  reflectedLight.directDiffuse *= mix(1.0, aoSee, 0.62); reflectedLight.directSpecular *= aoSee;
  #ifdef USE_CLEARCOAT
    clearcoatSpecularIndirect *= aoSee; clearcoatSpecularDirect *= aoSee;
  #endif`);
  };
  mat.customProgramCacheKey = () => 'ao1';
  return mat;
}

/** The floor's own shading: a soft dark patch wherever parts are just above it. */
export function contactMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: aoUniforms,
    vertexShader: 'varying vec3 vP; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `varying vec3 vP; ${VOL_GLSL}
    void main() { float a = aoOn > 0.0 ? aoOn * aoCrowd(vec3(vP.xy, vP.z), vec3(0.0, 0.0, 1.0)) : 0.0; if (a < 0.004) discard; gl_FragColor = vec4(0.0, 0.0, 0.0, a * 0.85); }`,
  });
}

// ---------------------------------------------------------------- one part's own shading
const SIZE = 192;
const DIRS = (n) => Array.from({ length: n }, (_, i) => { const z = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - z * z), a = i * 2.399963; return new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), z); });
let kit = null;
function tools() {
  if (kit) return kit;
  const depth = new THREE.WebGLRenderTarget(SIZE, SIZE, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, stencilBuffer: false });
  depth.depthTexture = new THREE.DepthTexture(SIZE, SIZE, THREE.UnsignedIntType);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  const solid = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false }));
  const look = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    uniforms: { seen: { value: null }, toMap: { value: new THREE.Matrix4() }, dir: { value: new THREE.Vector3() }, out2: { value: new THREE.Vector2() }, lift: { value: 0.3 }, bias: { value: 0.002 } },
    // every corner of the part is one pixel of the result: how much light arrives from this direction, and how much could
    vertexShader: `uniform sampler2D seen; uniform mat4 toMap; uniform vec3 dir; uniform vec2 out2; uniform float lift, bias; varying vec2 v;
      void main() { float w = max(0.0, dot(normalize(normal), dir)); vec4 q = toMap * vec4(position + normalize(normal) * lift, 1.0); vec3 s = q.xyz * 0.5 + 0.5;
        float open = s.z - bias <= textureLod(seen, s.xy, 0.0).r ? 1.0 : 0.0; v = vec2(w * open, w);
        float id = float(gl_VertexID); vec2 c = vec2(mod(id, out2.x), floor(id / out2.x)); gl_Position = vec4((c + 0.5) / out2 * 2.0 - 1.0, 0.0, 1.0); gl_PointSize = 1.0; }`,
    fragmentShader: 'varying vec2 v; void main() { gl_FragColor = vec4(v, 0.0, 1.0); }',
  });
  const dots = new THREE.Points(new THREE.BufferGeometry(), look);
  solid.frustumCulled = dots.frustumCulled = false; solid.matrixAutoUpdate = dots.matrixAutoUpdate = false;
  const s1 = new THREE.Scene(), s2 = new THREE.Scene(); s1.add(solid); s2.add(dots);
  kit = { depth, cam, solid, dots, look, s1, s2 };
  return kit;
}
const back = new THREE.Vector3(), mapM = new THREE.Matrix4();
/** Bake one shape. Gives it an `occ` attribute: 0 sees everything, 1 sees nothing. */
export function bakePart(renderer, geom) {
  const n = geom.attributes.position.count; if (!n || geom.attributes.occ) return;
  if (!geom.attributes.normal) return;
  const k = tools(); geom.computeBoundingSphere(); const { center: c, radius: r } = geom.boundingSphere; const R = r * 1.02 + 0.5;
  const W = Math.min(1024, Math.ceil(Math.sqrt(n))), H = Math.ceil(n / W);
  const sum = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false });
  k.solid.geometry = geom;
  const pts = new THREE.BufferGeometry(); pts.setAttribute('position', geom.attributes.position); pts.setAttribute('normal', geom.attributes.normal); k.dots.geometry = pts;
  const was = renderer.getRenderTarget(), auto = renderer.autoClear, shadows = renderer.shadowMap.enabled, col = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
  renderer.shadowMap.enabled = false; renderer.autoClear = false; renderer.setClearColor(0, 0);
  const cam = k.cam; cam.left = cam.bottom = -R; cam.right = cam.top = R; cam.near = 0; cam.far = 2 * R; cam.updateProjectionMatrix();
  const u = k.look.uniforms; u.seen.value = k.depth.depthTexture; u.out2.value.set(W, H); u.lift.value = Math.max(0.15, 1.6 * R / SIZE); u.bias.value = 0.35 / (2 * R) + 0.6 / SIZE;
  try {
    renderer.setRenderTarget(sum); renderer.clear(true, false, false);
    for (const d of DIRS(n > 30000 ? 40 : 64)) {
      cam.position.copy(c).addScaledVector(d, R); cam.up.set(Math.abs(d.z) > 0.9 ? 1 : 0, 0, Math.abs(d.z) > 0.9 ? 0 : 1); cam.lookAt(back.copy(c)); cam.updateMatrixWorld(true);
      renderer.setRenderTarget(k.depth); renderer.clear(true, true, false); renderer.render(k.s1, cam);
      u.toMap.value.copy(mapM.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); u.dir.value.copy(d);
      renderer.setRenderTarget(sum); renderer.render(k.s2, cam);
    }
    const px = new Uint16Array(W * H * 4); renderer.readRenderTargetPixels(sum, 0, 0, W, H, px);
    const occ = new Uint8Array(n); const f = THREE.DataUtils.fromHalfFloat;
    for (let i = 0; i < n; i++) { const w = f(px[i * 4 + 1]); occ[i] = w > 0 ? Math.round(255 * Math.min(1, Math.max(0, 1 - f(px[i * 4]) / w))) : 0; }
    geom.setAttribute('occ', new THREE.BufferAttribute(occ, 1, true));
  } finally {
    renderer.setRenderTarget(was); renderer.autoClear = auto; renderer.shadowMap.enabled = shadows; renderer.setClearColor(col, alpha);
    sum.dispose(); k.solid.geometry = k.dots.geometry = EMPTY;   // `pts` shares its buffers with the part, so it isn't disposed
  }
}
const EMPTY = new THREE.BufferGeometry();

// ---------------------------------------------------------------- the robot: how full each bit of space is
/** A part type as a handful of weighted points, from its voxels (about one per 4 mm cube). */
function lumps(def) {
  if (def.lumps) return def.lumps;
  const cells = new Map(); const S = 4;
  const put = (x, y, z, w) => { const key = `${Math.floor(x / S)},${Math.floor(y / S)},${Math.floor(z / S)}`; let c = cells.get(key); if (!c) cells.set(key, c = [0, 0, 0, 0]); c[0] += x * w; c[1] += y * w; c[2] += z * w; c[3] += w; };
  const v = def.vox;
  if (v && v.bits) {
    const [nx, ny, nz] = v.d, w = v.r ** 3;
    for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) { const i = (x * ny + y) * nz + z; if ((v.bits[i >> 3] >> (i & 7)) & 1) put(v.o[0] + (x + 0.5) * v.r, v.o[1] + (y + 0.5) * v.r, v.o[2] + (z + 0.5) * v.r, w); }
  } else { const p = def.geom.attributes.position; const step = Math.max(1, Math.floor(p.count / 600)); for (let i = 0; i < p.count; i += step) put(p.getX(i), p.getY(i), p.getZ(i), 6); }
  const out = new Float32Array(cells.size * 4); let k = 0;
  for (const c of cells.values()) { out[k++] = c[0] / c[3]; out[k++] = c[1] / c[3]; out[k++] = c[2] / c[3]; out[k++] = c[3]; }
  return (def.lumps = out);
}

const MAX = 112;
const V = { tex: null, dims: [0, 0, 0], acc: null, data: null, sig: new Float64Array(0), min: new THREE.Vector3(), cell: 5, ms: 0, at: 0, late: false, box: new THREE.Box3() };
/** Has anything moved since the map was made? Also keeps the new state. */
function changed(meshes) {
  let n = 0; for (const m of meshes) if (m.visible) n++;
  const need = n * 9; let same = V.sig.length === need; if (!same) V.sig = new Float64Array(need);
  let i = 0; const s = V.sig;
  for (const m of meshes) {
    if (!m.visible) continue; const e = m.matrix.elements;
    // one number for the shape, four for where it is and four for how it is turned
    if (s[i] !== m.geometry.id || s[i + 1] !== e[12] || s[i + 2] !== e[13] || s[i + 3] !== e[14] || s[i + 4] !== e[0] || s[i + 5] !== e[1] || s[i + 6] !== e[5] || s[i + 7] !== e[6] || s[i + 8] !== e[10]) {
      same = false; s[i] = m.geometry.id; s[i + 1] = e[12]; s[i + 2] = e[13]; s[i + 3] = e[14]; s[i + 4] = e[0]; s[i + 5] = e[1]; s[i + 6] = e[5]; s[i + 7] = e[6]; s[i + 8] = e[10];
    }
    i += 9;
  }
  return !same;
}
const bb = new THREE.Box3(), b1 = new THREE.Box3();
/** Bring the map up to date with these part meshes (userData.def is the part type). Returns true if it was remade. */
export function updateVolume(partMeshes, force = false) {
  const meshes = [...partMeshes]; V.late = false;
  if (!force && V.ms > 6 && performance.now() - V.at < V.ms * 12) { V.late = true; return false; }   // a huge robot on a slow computer: not every frame
  if (!changed(meshes)) return false;
  bb.makeEmpty();
  for (const m of meshes) if (m.visible && m.userData.def) bb.union(b1.copy(m.userData.def.box).applyMatrix4(m.matrix));
  if (bb.isEmpty()) { aoUniforms.aoVol.value = V.tex || blank(); aoUniforms.aoMin.value.set(1e9, 1e9, 1e9); return true; }
  bb.expandByScalar(4); V.box.copy(bb);
  const sx = bb.max.x - bb.min.x, sy = bb.max.y - bb.min.y, sz = bb.max.z - bb.min.z;
  const cell = Math.max(4.4, Math.max(sx, sy, sz) / MAX);
  // sizes in steps of 8, so a moving arm doesn't need a new texture every frame
  const dims = [sx, sy, sz].map((s) => Math.min(MAX + 8, Math.max(8, Math.ceil(s / cell / 8) * 8)));
  const [nx, ny, nz] = dims, N = nx * ny * nz;
  for (const m of meshes) if (m.visible && m.userData.def) lumps(m.userData.def);   // the first time only, so it isn't timed
  const now = performance.now();
  if (!V.acc || V.acc.length < N) V.acc = new Float32Array(N);
  const acc = V.acc; acc.fill(0, 0, N);
  const ox = bb.min.x, oy = bb.min.y, oz = bb.min.z, inv = 1 / cell, unit = 1 / (cell * cell * cell), row = nx, slab = nx * ny;
  for (const m of meshes) {
    if (!m.visible || !m.userData.def) continue;
    const L = lumps(m.userData.def), e = m.matrix.elements;
    for (let i = 0; i < L.length; i += 4) {
      const x = L[i], y = L[i + 1], z = L[i + 2], w = L[i + 3] * unit;
      const gx = (e[0] * x + e[4] * y + e[8] * z + e[12] - ox) * inv - 0.5, gy = (e[1] * x + e[5] * y + e[9] * z + e[13] - oy) * inv - 0.5, gz = (e[2] * x + e[6] * y + e[10] * z + e[14] - oz) * inv - 0.5;
      const ix = Math.floor(gx), iy = Math.floor(gy), iz = Math.floor(gz), fx = gx - ix, fy = gy - iy, fz = gz - iz;
      if (ix < 0 || iy < 0 || iz < 0 || ix >= nx - 1 || iy >= ny - 1 || iz >= nz - 1) continue;
      const j = ix + iy * row + iz * slab, a = w * (1 - fz), b = w * fz, p = (1 - fx) * (1 - fy), q = fx * (1 - fy), r = (1 - fx) * fy, t = fx * fy;
      acc[j] += a * p; acc[j + 1] += a * q; acc[j + row] += a * r; acc[j + row + 1] += a * t;
      acc[j + slab] += b * p; acc[j + slab + 1] += b * q; acc[j + slab + row] += b * r; acc[j + slab + row + 1] += b * t;
    }
  }
  if (!V.tex || V.dims.join() !== dims.join()) {
    if (V.tex) V.tex.dispose();
    V.data = new Uint8Array(N); V.dims = dims;
    const t = V.tex = new THREE.Data3DTexture(V.data, nx, ny, nz); t.format = THREE.RedFormat; t.type = THREE.UnsignedByteType; t.unpackAlignment = 1;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true;
  }
  const d = V.data; for (let i = 0; i < N; i++) { const a = acc[i]; d[i] = a >= 1 ? 255 : (a * 255) | 0; }
  V.tex.needsUpdate = true;
  aoUniforms.aoVol.value = V.tex; aoUniforms.aoMin.value.copy(bb.min); aoUniforms.aoInv.value.set(1 / (nx * cell), 1 / (ny * cell), 1 / (nz * cell)); aoUniforms.aoCell.value = cell;
  V.ms = performance.now() - now; V.at = performance.now();
  return true;
}
/** The last update was put off: draw once more in a moment. */
export const volumeLate = () => V.late;
/** The middle and size of the mapped space, in the robot's own space. */
export const volumeBox = () => V.box;
export const volumeInfo = () => ({ dims: V.dims, cell: aoUniforms.aoCell.value, ms: V.ms });
let blankTex = null;
function blank() { if (!blankTex) { blankTex = new THREE.Data3DTexture(new Uint8Array(1), 1, 1, 1); blankTex.format = THREE.RedFormat; blankTex.needsUpdate = true; } return blankTex; }
aoUniforms.aoVol.value = blank();

// ---------------------------------------------------------------- part types waiting to be baked
const waiting = new Set();
export function wantBake(geom) { if (geom && !geom.attributes.occ) waiting.add(geom); }
export const bakesWaiting = () => waiting.size;
/** Bake for about this long (all of them if ms is Infinity). Returns true if any shape changed. */
export function bakeSome(renderer, ms = 6) {
  if (!waiting.size) return false;
  const t0 = performance.now();
  for (const g of waiting) { waiting.delete(g); try { bakePart(renderer, g); } catch (e) { console.warn('part shading', e); } if (performance.now() - t0 > ms) break; }
  return true;
}
