// three.js viewport: renderer, lights, post-processing, part meshes synced from the doc, picking, view cube.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutlinePass } from 'three/examples/jsm/postprocessing/OutlinePass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { doc, isPartVisible } from './doc.js';
import { loadDef, getDefSync, byId } from './library.js';
import { colorHex } from './util.js';

export const vp = {
  renderer: null, scene: null, camera: null, persp: null, ortho: null, controls: null, composer: null,
  partsGroup: new THREE.Group(), overlay: new THREE.Group(), ghostGroup: new THREE.Group(), extraGroup: new THREE.Group(),
  meshes: new Map(), // uid -> mesh
  needsRender: true, continuous: false, settings: { ao: true, shadows: true, reflections: true, outline: true, edges: false, grid: true, quality: 'high' },
  clipPlanes: [], selected: new Set(), hover: null, snapTarget: null, onFrame: new Set(), fieldGroup: null,
};

const tmpM = new THREE.Matrix4();

// ---------------- materials ----------------
const matCache = new Map();
export function partMaterial(color, state = 'n') {
  const hex = colorHex(color);
  const key = hex + '|' + state + '|' + (color || '');
  let m = matCache.get(key);
  if (m) return m;
  const name = typeof color === 'string' && color[0] !== '#' ? color : '';
  const opts = { color: new THREE.Color(hex), roughness: 0.42, metalness: 0, clearcoat: 0.25, clearcoatRoughness: 0.35, envMapIntensity: 0.8 };
  if (name === 'steel') Object.assign(opts, { metalness: 0.95, roughness: 0.28, clearcoat: 0 });
  if (name === 'rubber') Object.assign(opts, { roughness: 0.85, clearcoat: 0, envMapIntensity: 0.4 });
  if (name === 'black') Object.assign(opts, { roughness: 0.5 });
  if (name === 'clear') Object.assign(opts, { transparent: true, opacity: 0.45, roughness: 0.05, transmission: 0 });
  // the part being placed: tinted blue and glowing, so it never reads as one of the parts already there
  if (state === 'g') Object.assign(opts, { transparent: true, opacity: 0.72, depthWrite: true, color: new THREE.Color(hex).lerp(new THREE.Color('#4d9bff'), 0.5), emissive: new THREE.Color('#2a6bff'), emissiveIntensity: 0.55, clearcoat: 0 });
  // the part it will plug into: a warm amber glow
  if (state === 't') Object.assign(opts, { emissive: new THREE.Color('#ffa31a'), emissiveIntensity: 0.38 });
  if (state === 'r') Object.assign(opts, { transparent: true, opacity: 0.55, color: new THREE.Color('#ff3b3b'), emissive: new THREE.Color('#ff1a1a'), emissiveIntensity: 0.35 });
  if (state === 'h') Object.assign(opts, { emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0.12 });
  if (state === 'x') Object.assign(opts, { transparent: true, opacity: 0.12, depthWrite: false }); // x-ray / isolate background
  m = new THREE.MeshPhysicalMaterial(opts);
  m.clippingPlanes = vp.clipPlanes;
  m.clipShadows = true;
  m.side = THREE.FrontSide;
  matCache.set(key, m);
  return m;
}
function nativeMaterial(rgb, state) {
  const hex = '#' + new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace).getHexString();
  return partMaterial(hex, state);
}
export function materialsFor(def, color, state = 'n') {
  return def.groupColors.map((c) => (c ? nativeMaterial(c, state) : partMaterial(color, state)));
}
export function defaultColorFor(type) { return byId.get(type)?.color ?? 'lightgrey'; }

// ---------------- setup ----------------
export function initViewport(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: true, logarithmicDepthBuffer: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // the AO pass and the floor reflection render the scene again; without this each of them redrew the shadow map too
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.localClippingEnabled = true;
  container.append(renderer.domElement);
  renderer.domElement.className = 'gl';
  vp.renderer = renderer; vp.container = container;

  const scene = new THREE.Scene();
  vp.scene = scene;
  scene.background = gradientTexture();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.75;

  const persp = new THREE.PerspectiveCamera(35, 1, 2, 60000);
  persp.up.set(0, 0, 1); persp.position.set(420, -520, 360);
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -50000, 50000);
  ortho.up.set(0, 0, 1);
  vp.persp = persp; vp.ortho = ortho; vp.camera = persp;

  const controls = new OrbitControls(persp, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.12;
  controls.screenSpacePanning = true; controls.zoomToCursor = true;
  controls.minDistance = 20; controls.maxDistance = 30000;
  controls.target.set(0, 0, 40);
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  controls.addEventListener('change', () => { vp.needsRender = true; markInteractive(); });
  vp.controls = controls;

  // lights
  const hemi = new THREE.HemisphereLight(0xe8eeff, 0x2b2621, 0.55); scene.add(hemi);
  const key = new THREE.DirectionalLight(0xfff4e8, 2.3);
  key.position.set(300, -420, 700); key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096); key.shadow.bias = -0.0004; key.shadow.normalBias = 0.6; key.shadow.radius = 4;
  key.shadow.camera.near = 10; key.shadow.camera.far = 5000;
  scene.add(key); scene.add(key.target); vp.key = key;
  const fill = new THREE.DirectionalLight(0xcfe0ff, 0.55); fill.position.set(-500, 300, 300); scene.add(fill); vp.fill = fill;
  const rim = new THREE.DirectionalLight(0xffffff, 0.45); rim.position.set(-200, 600, 120); scene.add(rim); vp.rim = rim;
  vp.hemi = hemi;

  // ground: shadow catcher + procedural grid
  // floor: a glossy disc that reflects the robot and fades into the background
  const ground = makeFloor();
  ground.position.z = -0.05; ground.scale.set(2500, 2500, 1); ground.userData.ground = true; ground.renderOrder = -2;
  // shadow catcher: only darkens, so shadows read clearly whatever the ambient light
  const catcher = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.55, transparent: true, depthWrite: false }));
  catcher.receiveShadow = true; catcher.renderOrder = -1.5; catcher.userData.ground = true; catcher.position.z = 0.01; catcher.scale.set(2500, 2500, 1);
  scene.add(ground, catcher); vp.ground = ground; vp.catcher = catcher;
  vp.grid = gridMesh(); scene.add(vp.grid);

  scene.add(vp.partsGroup, vp.extraGroup, vp.ghostGroup, vp.overlay);

  // post-processing
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
  composer.addPass(new RenderPass(scene, persp));
  const gtao = new GTAOPass(scene, persp, 1, 1);
  gtao.output = GTAOPass.OUTPUT.Default;
  gtao.blendIntensity = 1.0;
  // thickness matches the radius: a thinner one threw away most occluders, so the AO barely showed
  gtao.updateGtaoMaterial({ radius: 14, distanceExponent: 1.4, thickness: 14, scale: 1.3, samples: 12, distanceFallOff: 1.0 });
  gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 8 });
  fastAO(gtao);
  composer.addPass(gtao);
  const outline = new OutlinePass(new THREE.Vector2(1, 1), scene, persp);
  outline.edgeStrength = 4; outline.edgeGlow = 0; outline.edgeThickness = 1.2; outline.pulsePeriod = 0;
  outline.visibleEdgeColor.set('#ffc21a'); outline.hiddenEdgeColor.set('#a8790a');
  composer.addPass(outline);
  composer.addPass(new OutputPass());
  vp.composer = composer; vp.gtao = gtao; vp.outline = outline; vp.renderPass = composer.passes[0];

  const ro = new ResizeObserver(() => resize()); ro.observe(container);
  resize();
  initViewCube(container);
  loop();
  return vp;
}

// Glossy floor: a planar reflection (rendered once per frame, robot only), softened and faded with distance.
const FLOOR_SHADER = {
  name: 'GlossyFloor',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null },
    floorColor: { value: new THREE.Color('#33363d') }, strength: { value: 0.32 }, texel: { value: new THREE.Vector2(1 / 1024, 1 / 1024) } },
  vertexShader: `uniform mat4 textureMatrix; varying vec4 vUv; varying vec2 vLocal; varying vec3 vWorld;
    void main(){ vUv = textureMatrix * vec4(position, 1.0); vLocal = position.xy; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec3 floorColor; uniform float strength; uniform vec2 texel;
    varying vec4 vUv; varying vec2 vLocal; varying vec3 vWorld;
    void main(){
      float fade = 1.0 - smoothstep(0.3, 1.0, length(vLocal));
      vec3 refl = vec3(0.0);
      if (strength > 0.0) {
        vec2 uv = vUv.xy / vUv.w; vec2 t = texel * 1.6;
        refl = texture2D(tDiffuse, uv).rgb * 0.36
          + (texture2D(tDiffuse, uv + vec2(t.x, 0.0)).rgb + texture2D(tDiffuse, uv - vec2(t.x, 0.0)).rgb
          +  texture2D(tDiffuse, uv + vec2(0.0, t.y)).rgb + texture2D(tDiffuse, uv - vec2(0.0, t.y)).rgb) * 0.16;
      }
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = 0.45 + 0.55 * pow(1.0 - clamp(abs(V.z), 0.0, 1.0), 3.0);
      gl_FragColor = vec4(floorColor + refl * strength * fres, fade);
    }`,
};
function makeFloor() {
  const f = new Reflector(new THREE.CircleGeometry(1, 96), { shader: FLOOR_SHADER, textureWidth: 1024, textureHeight: 1024, clipBias: 0.0005 });
  f.material.transparent = true; f.material.depthWrite = false;
  f.material.color = f.material.uniforms.floorColor.value; // so code can tint the floor like a standard material
  const reflect = f.onBeforeRender; let lastFrame = -1;
  const keep = () => [vp.partsGroup, vp.ghostGroup, vp.fieldGroup]; // not extraGroup: tool markers and previews live there
  f.onBeforeRender = function (renderer, scene, camera, ...rest) {
    // once per frame (the AO and outline passes render the scene again), only when switched on
    if (!vp.settings.reflections || vp.fast || frameNo === lastFrame) return;
    lastFrame = frameNo;
    const hidden = [];
    const k = keep();
    for (const o of scene.children) if (o.visible && !o.isLight && !k.includes(o)) { o.visible = false; hidden.push(o); }
    try { reflect.call(this, renderer, scene, camera, ...rest); } finally { for (const o of hidden) o.visible = true; }
  };
  return f;
}
let frameNo = 0;

function gradientTexture() {
  const c = document.createElement('canvas'); c.width = 4; c.height = 512;
  const g = c.getContext('2d'); const grd = g.createLinearGradient(0, 0, 0, 512);
  grd.addColorStop(0, '#1b1d22'); grd.addColorStop(0.55, '#111215'); grd.addColorStop(1, '#0a0a0c');
  g.fillStyle = grd; g.fillRect(0, 0, 4, 512);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function gridMesh() {
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { minor: { value: 12.7 }, major: { value: 127 }, fade: { value: 2600 }, color: { value: new THREE.Color('#3a3f48') }, colorMajor: { value: new THREE.Color('#566070') }, camPos: { value: new THREE.Vector3() } },
    vertexShader: `varying vec3 wp; void main(){ vec4 w = modelMatrix*vec4(position,1.); wp=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `uniform float minor; uniform float major; uniform float fade; uniform vec3 color; uniform vec3 colorMajor; uniform vec3 camPos; varying vec3 wp;
      float line(float s){ vec2 g = abs(fract(wp.xy/s - 0.5) - 0.5) / fwidth(wp.xy/s); return 1.0 - min(min(g.x,g.y),1.0); }
      void main(){ float d = length(wp.xy - camPos.xy); float f = 1.0 - smoothstep(fade*0.35, fade, d);
        float a = line(minor)*0.35; float b = line(major)*0.8;
        vec3 c = mix(color, colorMajor, b); float al = max(a,b)*f*0.85; if(al<0.01) discard; gl_FragColor = vec4(c, al); }`,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(30000, 30000), mat);
  m.renderOrder = -1; m.userData.grid = true; m.onBeforeRender = (r, s, cam) => { mat.uniforms.camPos.value.copy(cam.position); mat.uniforms.fade.value = Math.max(1500, cam.position.length() * 3); };
  return m;
}

export function resize() {
  const w = vp.container.clientWidth, h = vp.container.clientHeight;
  if (!w || !h) return;
  vp.renderer.setSize(w, h, false);
  vp.renderer.domElement.style.width = w + 'px'; vp.renderer.domElement.style.height = h + 'px';
  vp.persp.aspect = w / h; vp.persp.updateProjectionMatrix();
  updateOrthoFrustum();
  vp.composer.setSize(w, h);
  const pr = vp.renderer.getPixelRatio(); const rw = Math.min(2048, Math.round(w * pr * 0.75)), rh = Math.min(2048, Math.round(h * pr * 0.75));
  vp.ground.getRenderTarget().setSize(rw, rh); vp.ground.material.uniforms.texel.value.set(1 / rw, 1 / rh);
  vp.needsRender = true;
}
function updateOrthoFrustum() {
  const w = vp.container.clientWidth, h = vp.container.clientHeight; const o = vp.ortho;
  const d = vp.persp.position.distanceTo(vp.controls.target);
  const hh = d * Math.tan(THREE.MathUtils.degToRad(vp.persp.fov / 2));
  o.left = -hh * w / h; o.right = hh * w / h; o.top = hh; o.bottom = -hh; o.updateProjectionMatrix();
}

export function setOrtho(on) {
  const from = vp.camera;
  if (on && from === vp.persp) {
    updateOrthoFrustum(); vp.ortho.position.copy(vp.persp.position); vp.ortho.quaternion.copy(vp.persp.quaternion); vp.ortho.zoom = 1; vp.ortho.updateProjectionMatrix();
    vp.camera = vp.ortho;
  } else if (!on && from === vp.ortho) {
    const d = vp.ortho.position.distanceTo(vp.controls.target) / vp.ortho.zoom;
    const dir = vp.ortho.position.clone().sub(vp.controls.target).normalize();
    vp.persp.position.copy(vp.controls.target).addScaledVector(dir, d);
    vp.camera = vp.persp;
  } else return;
  vp.controls.object = vp.camera; vp.controls.update();
  for (const p of vp.composer.passes) if ('camera' in p) p.camera = vp.camera;
  vp.outline.renderCamera = vp.camera;
  vp.needsRender = true;
}

// ---------------- render loop ----------------
let lastT = performance.now();
function loop() {
  requestAnimationFrame(loop);
  const now = performance.now(); const dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
  const moved = vp.controls.update();
  for (const f of vp.onFrame) f(dt);
  if (moved) vp.needsRender = true;
  if (!vp.needsRender && !vp.continuous) { renderCube(); return; }
  vp.needsRender = false;
  render();
  renderCube();
}
// While the view or a part is moving, frames skip the two costly extras (ambient occlusion and the floor reflection,
// each a full extra pass over every triangle); a moment after things stop, one full-quality frame is drawn.
let fastUntil = 0, settleTimer = 0;
export function markInteractive(ms = 160) {
  fastUntil = performance.now() + ms;
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => { vp.needsRender = true; }, ms + 30);
}
export function render(opts = {}) {
  const s = vp.settings;
  vp.fast = !opts.full && performance.now() < fastUntil; // pictures and snapshots always get the full look
  vp.gtao.enabled = s.ao && !vp.fast;
  vp.renderer.shadowMap.needsUpdate = true; // once per frame, in the first scene pass
  vp.outline.enabled = s.outline && vp.outline.selectedObjects.length > 0;
  vp.renderer.shadowMap.enabled = s.shadows; vp.key.castShadow = s.shadows;
  vp.grid.visible = s.grid; vp.ground.visible = true; vp.catcher.visible = s.shadows;
  frameNo++; vp.ground.material.uniforms.strength.value = s.reflections && !vp.fast ? 0.32 : 0;
  placeKeyLight();
  vp.composer.render();
}
export const requestRender = () => (vp.needsRender = true);

// Ambient occlusion, made cheap:
// - its depth/normal buffer, the AO itself and its denoise run at half the canvas size (AO is soft by nature;
//   the blend onto the full-size picture is bilinear), a quarter of the pixels;
// - the result is kept and reused while nothing that shapes it has changed (camera, and the position, shape and
//   visibility of every mesh), so hover, selection and outline redraws only re-blend it instead of recomputing it.
function fastAO(gtao) {
  const setSize = gtao.setSize.bind(gtao);
  gtao.setSize = (w, h) => { setSize(Math.max(1, Math.ceil(w / 2)), Math.max(1, Math.ceil(h / 2))); gtao.aoValid = false; };
  const updG = gtao.updateGtaoMaterial.bind(gtao), updP = gtao.updatePdMaterial.bind(gtao);
  gtao.updateGtaoMaterial = (p) => { updG(p); gtao.aoValid = false; };
  gtao.updatePdMaterial = (p) => { updP(p); gtao.aoValid = false; };
  let sig = new Float64Array(0), next = new Float64Array(1024), skip = false;
  const signature = () => {
    let n = 0;
    const put = (v) => { if (n === next.length) { const g = new Float64Array(n * 2); g.set(next); next = g; } next[n++] = v; };
    const cam = gtao.camera;
    for (const v of cam.matrixWorld.elements) put(v);
    for (const v of cam.projectionMatrix.elements) put(v);
    for (const p of vp.clipPlanes) { put(p.normal.x); put(p.normal.y); put(p.normal.z); put(p.constant); }
    gtao.scene.traverseVisible((o) => {
      if (!o.isMesh) return;
      put(o.id); put(o.geometry.id); put(o.geometry.attributes.position?.version ?? 0);
      if (o.isInstancedMesh) { put(o.count); put(o.instanceMatrix.version); }
      for (const v of o.matrixWorld.elements) put(v);
    });
    return n;
  };
  const render = gtao.render.bind(gtao);
  gtao.render = (renderer, writeBuffer, readBuffer, dt, mask) => {
    const n = signature();                     // matrices are current: the scene pass has just drawn
    let same = gtao.aoValid && n === sig.length;
    for (let i = 0; same && i < n; i++) same = next[i] === sig[i];
    if (!same) { if (sig.length !== n) sig = new Float64Array(n); sig.set(next.subarray(0, n)); }
    skip = same;
    render(renderer, writeBuffer, readBuffer, dt, mask);
    skip = false; gtao.aoValid = true;
  };
  // while the cached result is good, the three AO-building passes are skipped; the copy and blend still run
  const renderPass = gtao._renderPass.bind(gtao), renderOverride = gtao._renderOverride.bind(gtao);
  gtao._renderPass = (r, m, t, ...rest) => { if (skip && (t === gtao.gtaoRenderTarget || t === gtao.pdRenderTarget)) return; renderPass(r, m, t, ...rest); };
  gtao._renderOverride = (r, m, t, ...rest) => { if (skip && t === gtao.normalRenderTarget) return; renderOverride(r, m, t, ...rest); };
  gtao.aoValid = false;
}

// ---------------- sync doc -> meshes ----------------
// Part types still loading for the scene: each is loaded once, and the scene syncs once when loads finish. (It used to
// re-sync per missing part, and each sync asked again for every part still missing, which snowballed and froze the page
// when a robot arrived before its parts had loaded.)
const sceneLoads = new Set();
let resyncQueued = false;
function resyncSoon() { if (resyncQueued) return; resyncQueued = true; Promise.resolve().then(() => { resyncQueued = false; syncScene(); }); }
export function syncScene() {
  const seen = new Set();
  for (const p of doc.parts.values()) {
    seen.add(p.uid);
    let mesh = vp.meshes.get(p.uid);
    const def = getDefSync(p.type);
    if (!mesh && def) mesh = createMesh(p, def);
    if (!mesh) {
      if (!sceneLoads.has(p.type)) {
        sceneLoads.add(p.type);
        loadDef(p.type).then(() => { sceneLoads.delete(p.type); resyncSoon(); }, (e) => { sceneLoads.delete(p.type); console.warn(e); });
      }
      continue;
    }
    if (mesh.userData.type !== p.type) { disposeMesh(p.uid); if (def) mesh = createMesh(p, def); else continue; }
    mesh.matrix.fromArray(p.m); mesh.matrixWorldNeedsUpdate = true;
    applyLook(mesh, p);
  }
  for (const u of [...vp.meshes.keys()]) if (!seen.has(u)) disposeMesh(u);
  updateOutline();
  updateShadowBounds();
  vp.needsRender = true;
}
function createMesh(p, def) {
  const mesh = new THREE.Mesh(def.geom, materialsFor(def, p.color ?? defaultColorFor(p.type)));
  mesh.matrixAutoUpdate = false; mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.userData = { uid: p.uid, type: p.type, def };
  vp.partsGroup.add(mesh); vp.meshes.set(p.uid, mesh);
  return mesh;
}
function disposeMesh(u) { const m = vp.meshes.get(u); if (m) { vp.partsGroup.remove(m); vp.meshes.delete(u); } }

export let isolateSet = null; // Set of uids shown solid; others x-ray
export function setIsolate(set) { isolateSet = set; syncScene(); }

export function applyLook(mesh, p, state) {
  const def = mesh.userData.def;
  let st = state || 'n';
  if (!state && isolateSet && !isolateSet.has(p.uid)) st = 'x';
  if (!state && vp.snapTarget === p.uid && (st === 'n' || st === 'x')) st = 't';
  else if (!state && vp.hover === p.uid && st === 'n') st = 'h';
  const key = (p.color ?? '') + st;
  if (mesh.userData.lookKey !== key) { mesh.material = materialsFor(def, p.color ?? defaultColorFor(p.type), st); mesh.userData.lookKey = key; }
  mesh.visible = isPartVisible(p) && !mesh.userData.dragHidden;
  mesh.castShadow = st !== 'x';
}

export function updateOutline() {
  const sel = [];
  for (const u of vp.selected) { const m = vp.meshes.get(u); if (m && m.visible) sel.push(m); }
  vp.outline.selectedObjects = sel; vp.needsRender = true;
}

// The key light follows the camera, coming from its upper left, so shadows always fall where they can be seen.
const _kd = new THREE.Vector3();
function placeKeyLight() {
  const c = vp.shadowC; if (!c) return;
  _kd.copy(vp.camera.position).sub(vp.controls.target);
  const az = Math.atan2(_kd.y, _kd.x) - 1.35, el = 0.88;
  _kd.set(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el));
  vp.key.position.copy(c).addScaledVector(_kd, vp.shadowR * 2.5); vp.key.target.position.copy(c);
  vp.key.target.updateMatrixWorld();
}
let shadowTimer = 0;
export function updateShadowBounds() {
  clearTimeout(shadowTimer);
  shadowTimer = setTimeout(() => {
    const box = new THREE.Box3();
    for (const m of vp.meshes.values()) if (m.visible) { m.updateMatrixWorld(); box.expandByObject(m); }
    if (vp.fieldGroup && vp.fieldGroup.visible) box.expandByObject(vp.fieldGroup);
    if (box.isEmpty()) box.set(new THREE.Vector3(-300, -300, 0), new THREE.Vector3(300, 300, 200));
    const c = box.getCenter(new THREE.Vector3()); const r = Math.max(200, box.getSize(new THREE.Vector3()).length() * 0.62);
    vp.shadowC = c; vp.shadowR = r; placeKeyLight();
    const cam = vp.key.shadow.camera; cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r; cam.near = 1; cam.far = r * 5; cam.updateProjectionMatrix();
    vp.key.shadow.mapSize.set(r > 900 ? 4096 : 2048, r > 900 ? 4096 : 2048);
    if (vp.key.shadow.map) { vp.key.shadow.map.dispose(); vp.key.shadow.map = null; }
    const gs = Math.max(900, r * 4);
    vp.ground.position.x = c.x; vp.ground.position.y = c.y; vp.ground.scale.set(gs, gs, 1);
    vp.catcher.position.x = c.x; vp.catcher.position.y = c.y; vp.catcher.scale.set(gs, gs, 1);
    vp.gtao.setSceneClipBox(box.clone().expandByScalar(50));
    vp.needsRender = true;
  }, 60);
}

// ---------------- picking ----------------
const ray = new THREE.Raycaster();
export function ndc(ev) {
  const r = vp.renderer.domElement.getBoundingClientRect();
  return new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
}
export function rayFrom(ev) { ray.setFromCamera(ndc(ev), vp.camera); return ray; }
export function pickPart(ev, exclude) {
  const r = rayFrom(ev);
  const objs = [];
  for (const m of vp.meshes.values()) if (m.visible && !(exclude && exclude.has(m.userData.uid)) && m.userData.lookKey?.slice(-1) !== 'x') objs.push(m);
  const hits = r.intersectObjects(objs, false);
  for (const h of hits) {
    if (vp.clipPlanes.length && vp.clipPlanes.some((pl) => pl.distanceToPoint(h.point) < 0)) continue;
    const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 0, 1);
    return { uid: h.object.userData.uid, point: h.point, normal: n, object: h.object, distance: h.distance };
  }
  return null;
}
export function pickGround(ev, z = 0) {
  const r = rayFrom(ev); const pl = new THREE.Plane(new THREE.Vector3(0, 0, 1), -z);
  const p = new THREE.Vector3(); return r.ray.intersectPlane(pl, p) ? p : null;
}
export function pickField(ev) {
  if (!vp.fieldGroup || !vp.fieldGroup.visible) return null;
  const hits = rayFrom(ev).intersectObject(vp.fieldGroup, true);
  return hits[0] || null;
}
/** height a part would rest at on the field: the highest field surface straight below any of the given xy points */
const _down = new THREE.Raycaster(); const _dn = new THREE.Vector3(0, 0, -1);
export function fieldRestZ(points) {
  if (!vp.fieldGroup || !vp.fieldGroup.visible) return 0;
  let z = -Infinity;
  for (const [x, y] of points) {
    _down.set(new THREE.Vector3(x, y, 5000), _dn);
    const h = _down.intersectObject(vp.fieldGroup, true)[0];
    z = Math.max(z, h ? h.point.z : 0);
  }
  return Number.isFinite(z) ? z : 0;
}
export function project(v) {
  const p = v.clone().project(vp.camera); const r = vp.renderer.domElement.getBoundingClientRect();
  return { x: (p.x * 0.5 + 0.5) * r.width + r.left, y: (-p.y * 0.5 + 0.5) * r.height + r.top, z: p.z };
}

// ---------------- camera helpers ----------------
export function worldBox(uids) {
  const box = new THREE.Box3();
  for (const [u, m] of vp.meshes) { if (uids && !uids.has(u)) continue; if (!m.visible) continue; m.updateMatrixWorld(); box.expandByObject(m); }
  return box;
}
export function fitView(uids, dir) {
  let box = worldBox(uids && uids.size ? uids : null);
  if (box.isEmpty()) box = new THREE.Box3(new THREE.Vector3(-150, -150, 0), new THREE.Vector3(150, 150, 120));
  const c = box.getCenter(new THREE.Vector3()); const r = Math.max(40, box.getSize(new THREE.Vector3()).length() / 2);
  const d = dir ? dir.clone().normalize() : vp.camera.position.clone().sub(vp.controls.target).normalize();
  const dist = r / Math.sin(THREE.MathUtils.degToRad(vp.persp.fov / 2)) * 1.08;
  animateCamera(c, c.clone().addScaledVector(d, dist), vp.camera.isOrthographicCamera ? (vp.ortho.top * 2) / (r * 2.4) * (vp.ortho.zoom || 1) : null);
}
export function viewFrom(dir) {
  const t = vp.controls.target.clone(); const d = vp.camera.position.distanceTo(t);
  animateCamera(t, t.clone().addScaledVector(dir.clone().normalize(), d));
}
let camAnim = null, camEnds = null;
/** Drop a camera move that is still playing (Code mode places the camera itself). */
export function stopCamera() { if (camAnim) vp.onFrame.delete(camAnim); camAnim = camEnds = null; }
/** Slide the view sideways, also while a camera move is playing, so it can keep up with a driving robot. */
export function shiftView(dx, dy) {
  for (const v of camEnds && vp.onFrame.has(camAnim) ? camEnds : [vp.controls.target, vp.camera.position]) { v.x += dx; v.y += dy; }
}
function animateCamera(target, pos, zoom) {
  const t0 = vp.controls.target.clone(), p0 = vp.camera.position.clone(), z0 = vp.camera.zoom; const start = performance.now();
  stopCamera(); target = target.clone(); pos = pos.clone(); camEnds = [t0, p0, target, pos];
  camAnim = () => {
    const k = Math.min(1, (performance.now() - start) / 380); const e = 1 - Math.pow(1 - k, 3);
    vp.controls.target.lerpVectors(t0, target, e); vp.camera.position.lerpVectors(p0, pos, e);
    if (zoom && vp.camera.isOrthographicCamera) { vp.camera.zoom = z0 + (zoom - z0) * e; vp.camera.updateProjectionMatrix(); }
    // keep the camera upright when looking straight down
    if (Math.abs(vp.camera.position.clone().sub(vp.controls.target).normalize().z) > 0.999) vp.camera.position.y -= 0.01;
    vp.needsRender = true;
    if (k >= 1) { vp.onFrame.delete(camAnim); camAnim = null; }
  };
  vp.onFrame.add(camAnim);
}

// ---------------- view cube ----------------
let cube = null;
function initViewCube(container) {
  const size = 104;
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  r.setPixelRatio(Math.min(window.devicePixelRatio, 2)); r.setSize(size, size);
  r.domElement.className = 'viewcube';
  container.append(r.domElement);
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1.7, 1.7, 1.7, -1.7, 0.1, 20); cam.up.set(0, 0, 1);
  const faces = [['RIGHT', 1, 0, 0], ['LEFT', -1, 0, 0], ['BACK', 0, 1, 0], ['FRONT', 0, -1, 0], ['TOP', 0, 0, 1], ['BOTTOM', 0, 0, -1]];
  const geo = new THREE.BoxGeometry(2, 2, 2);
  const box = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x2a2d33 })); scene.add(box);
  for (const [label, x, y, z] of faces) {
    const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
    g.fillStyle = '#2a2d33'; g.fillRect(0, 0, 128, 128); g.strokeStyle = '#4b505a'; g.lineWidth = 6; g.strokeRect(3, 3, 122, 122);
    g.fillStyle = '#d7dbe2'; g.font = 'bold 26px system-ui, -apple-system, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(label, 64, 66);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: t }));
    const n = new THREE.Vector3(x, y, z); const up = z ? new THREE.Vector3(0, z > 0 ? 1 : -1, 0) : new THREE.Vector3(0, 0, 1);
    const right = new THREE.Vector3().crossVectors(up, n);
    plane.matrix.makeBasis(right, up, n).setPosition(n.clone().multiplyScalar(1.002)); plane.matrixAutoUpdate = false;
    box.add(plane);
  }
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0x6b7280 })); box.add(edges);
  const hl = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), new THREE.MeshBasicMaterial({ color: 0xffc21a, transparent: true, opacity: 0.55, depthTest: false }));
  hl.visible = false; scene.add(hl);
  cube = { r, scene, cam, box, hl };
  const rc = new THREE.Raycaster();
  const dirAt = (ev) => {
    const rect = r.domElement.getBoundingClientRect();
    rc.setFromCamera(new THREE.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1), cam);
    const h = rc.intersectObject(box, true)[0]; if (!h) return null;
    const p = h.point; const d = new THREE.Vector3(Math.abs(p.x) > 0.55 ? Math.sign(p.x) : 0, Math.abs(p.y) > 0.55 ? Math.sign(p.y) : 0, Math.abs(p.z) > 0.55 ? Math.sign(p.z) : 0);
    if (d.lengthSq() === 0) d.copy(h.face.normal);
    return d;
  };
  r.domElement.addEventListener('pointermove', (ev) => { const d = dirAt(ev); hl.visible = !!d; if (d) { hl.position.copy(d).multiplyScalar(0.85); hl.scale.set(d.x ? 0.4 : 2.6, d.y ? 0.4 : 2.6, d.z ? 0.4 : 2.6).multiplyScalar(0.5); } });
  r.domElement.addEventListener('pointerleave', () => (hl.visible = false));
  r.domElement.addEventListener('click', (ev) => { const d = dirAt(ev); if (d) { if (d.z && !d.x && !d.y) d.y -= 0.0001; viewFrom(d); } });
}
function renderCube() {
  if (!cube) return;
  const d = vp.camera.position.clone().sub(vp.controls.target).normalize();
  cube.cam.position.copy(d).multiplyScalar(6); cube.cam.up.copy(vp.camera.up); cube.cam.lookAt(0, 0, 0);
  cube.r.render(cube.scene, cube.cam);
}

// ---------------- screenshots ----------------
export function snapshot(width, height, opts = {}) {
  const r = vp.renderer; const oldSize = r.getSize(new THREE.Vector2()); const oldPR = r.getPixelRatio();
  const cam = vp.camera; const oldAspect = cam.aspect;
  r.setPixelRatio(1); r.setSize(width, height, false); vp.composer.setSize(width, height);
  if (cam.isPerspectiveCamera) { cam.aspect = width / height; cam.updateProjectionMatrix(); }
  const bg = vp.scene.background; if (opts.transparent) { vp.scene.background = null; r.setClearColor(0x000000, 0); }
  const gridVis = vp.grid.visible; if (opts.hideGrid) vp.settings.grid = false;
  render({ full: true });
  const url = r.domElement.toDataURL('image/png');
  vp.scene.background = bg; vp.settings.grid = gridVis || vp.settings.grid;
  if (opts.hideGrid) vp.settings.grid = gridVis;
  r.setPixelRatio(oldPR); r.setSize(oldSize.x, oldSize.y, false); vp.composer.setSize(oldSize.x, oldSize.y);
  if (cam.isPerspectiveCamera) { cam.aspect = oldAspect; cam.updateProjectionMatrix(); }
  resize(); vp.needsRender = true;
  return url;
}
