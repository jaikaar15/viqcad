// The homepage's one long shot: a wheel drawn on a beach at sunset becomes light, then a solid wheel, then a robot, and
// the robot drives off and draws a wheel of its own. `t` runs from 0 to 5 with the scroll; the time of day follows it.
import * as THREE from 'three';
import { bakePart } from '../src/ao.js';
import { WORLD_VERT, WORLD_FRAG, PLASTIC_VERT, PLASTIC_FRAG, LINE_VERT, LINE_FRAG } from './shaders.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const step = (a, b, x) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };
const outBack = (k) => { const c = 1.15, q = k - 1; return 1 + (c + 1) * q * q * q + c * q * q; };
const PATH = 8;             // the circle the robot drives
const N = 512;

// ---------------------------------------------------------------- the noise every surface is made from
function noiseTexture() {
  let s = 7; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const grid = (n) => { const g = new Float32Array(n * n * 2); for (let i = 0; i < n * n; i++) { const a = rnd() * 6.2832; g[i * 2] = Math.cos(a); g[i * 2 + 1] = Math.sin(a); } return g; };
  const layer = (out, n, amp) => {
    const g = grid(n), f = n / N; const fade = (x) => x * x * x * (x * (x * 6 - 15) + 10);
    for (let y = 0; y < N; y++) { const v = y * f, y0 = v | 0, fy = v - y0, wy = fade(fy), r0 = (y0 % n) * n, r1 = ((y0 + 1) % n) * n;
      for (let x = 0; x < N; x++) { const u = x * f, x0 = u | 0, fx = u - x0, wx = fade(fx), c0 = x0 % n, c1 = (x0 + 1) % n;
        const d = (r, c, px, py) => { const k = (r + c) * 2; return g[k] * px + g[k + 1] * py; };
        const a = d(r0, c0, fx, fy), b = d(r0, c1, fx - 1, fy), c = d(r1, c0, fx, fy - 1), e = d(r1, c1, fx - 1, fy - 1); const p = a + (b - a) * wx, q = c + (e - c) * wx; out[y * N + x] += (p + (q - p) * wy) * amp; } }
  };
  const h = new Float32Array(N * N), w = new Float32Array(N * N);
  layer(h, 6, 1); layer(h, 12, 0.55); layer(h, 26, 0.3); layer(h, 54, 0.16); layer(h, 110, 0.09);
  layer(w, 14, 1); layer(w, 30, 0.45); layer(w, 64, 0.2);
  const px = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, r = y * N + ((x + 1) % N), u = ((y + 1) % N) * N + x;
    px[i * 4] = clamp(0.5 + h[i] * 0.72) * 255; px[i * 4 + 1] = clamp(0.5 + (w[r] - w[i]) * 5.5) * 255; px[i * 4 + 2] = clamp(0.5 + (w[u] - w[i]) * 5.5) * 255; px[i * 4 + 3] = rnd() * 255;
  }
  const t = new THREE.DataTexture(px, N, N, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------- the time of day
const sun = (el, az) => { const e = el * Math.PI / 180, a = az * Math.PI / 180; return V(Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)); };
const DAY = [
  //  t      sun      up         middle     horizon    glow (strength)    clouds lit, in shade     light on things (strength)  from all around    night moon
  { t: 0.0, el: 3.6, az: 9, zen: '#37497a', mid: '#a86f73', hor: '#f79a5a', glow: ['#ff8a3a', 1.05], lit: '#ffa05c', sha: '#6f4663', key: ['#ffa35c', 1.9], amb: ['#8a7796', 0.5], night: 0, moon: 0 },
  { t: 0.42, el: 0.3, az: 9, zen: '#2c3763', mid: '#a45f68', hor: '#ff8a4c', glow: ['#ff6a2c', 1.25], lit: '#ff6f48', sha: '#5c4068', key: ['#ff7c40', 1.5], amb: ['#6d6190', 0.42], night: 0.05, moon: 0.05 },
  { t: 0.8, el: -7, az: 9, zen: '#0b1230', mid: '#2a2c5c', hor: '#8f4a62', glow: ['#c04a4a', 0.4], lit: '#5b4478', sha: '#17193a', key: ['#ff7c40', 0], amb: ['#3a4a86', 0.24], night: 0.75, moon: 0.35 },
  { t: 1.2, el: -14, az: 14, zen: '#040817', mid: '#0b1738', hor: '#1d3a63', glow: ['#28508a', 0.15], lit: '#22376a', sha: '#081027', key: ['#ff9a60', 0], amb: ['#31508f', 0.22], night: 1, moon: 0.55 },
  { t: 1.9, el: -7, az: 16, zen: '#0d1c46', mid: '#364f8c', hor: '#cf8a8f', glow: ['#ff8a7a', 0.45], lit: '#8f7fb0', sha: '#1f2c5c', key: ['#ffb070', 0], amb: ['#6a86cf', 0.62], night: 0.4, moon: 0.75 },
  { t: 2.7, el: 0.6, az: 22, zen: '#34548f', mid: '#8f93b4', hor: '#ffb183', glow: ['#ff8f52', 1.15], lit: '#ffbf9c', sha: '#5f638c', key: ['#ff9d62', 1.0], amb: ['#8d9ccc', 0.78], night: 0.05, moon: 0.2 },
  { t: 3.3, el: 7, az: 26, zen: '#3f6fa8', mid: '#9db4c6', hor: '#ffd09a', glow: ['#ffb060', 0.95], lit: '#ffe6c4', sha: '#7f87a3', key: ['#ffc484', 1.9], amb: ['#93a9d0', 0.62], night: 0, moon: 0 },
  { t: 5.0, el: 15, az: 40, zen: '#2f74bd', mid: '#83b4dc', hor: '#ffe4bd', glow: ['#ffcf8a', 0.7], lit: '#fff6e6', sha: '#9aa9c0', key: ['#ffd9a2', 1.75], amb: ['#8fb0dc', 0.6], night: 0, moon: 0 },
];
const col = (c, k = 1) => new THREE.Color(c).multiplyScalar(k);
for (const d of DAY) for (const k of ['zen', 'mid', 'hor', 'lit', 'sha', 'glow', 'key', 'amb']) if (Array.isArray(d[k])) { d[k] = k === 'key' ? Object.assign(col(d[k][0]), { power: d[k][1] }) : col(...d[k]); } else d[k] = col(d[k]);

// ---------------------------------------------------------------- the camera
const SHOTS = [
  { t: 0.0, p: [-0.5, -5.0, 1.5], l: [-1.0, 3, 1.02], f: 40 },
  { t: 0.45, p: [-0.3, -4.7, 1.7], l: [-0.7, 2, 0.9], f: 40 },
  { t: 1.0, p: [-0.25, -5.4, 1.45], l: [-0.35, 0, 1.5], f: 40 },
  { t: 1.22, p: [-0.4, -6.4, 1.5], l: [-0.5, 0, 1.6], f: 40 },
  { t: 1.52, p: [-3.6, -18.6, 3.4], l: [-1.5, -6.5, 2.1], f: 40 },
  { t: 2.0, p: [-5.4, -20.0, 4.3], l: [-2.1, -8, 2.0], f: 38 },
  { t: 2.45, p: [-4.6, -20.2, 3.6], l: [-2.0, -8, 2.75], f: 38 },
  { t: 3.0, p: [1.4, -22.6, 1.6], l: [-3.0, -8, 3.35], f: 38 },
  { t: 3.45, p: [-0.6, -21.6, 2.9], l: [-2.6, -8, 2.3], f: 39 },
  { t: 4.0, p: [-4.5, -24.5, 9.5], l: [-3.6, -3.6, 0.4], f: 42 },
  { t: 4.7, p: [-4.6, -21.0, 20.0], l: [-4.6, -0.6, 0], f: 44 },
  { t: 5.0, p: [-4.6, -20.6, 21.5], l: [-4.6, -0.4, 0], f: 44 },
];
// the same shots for a phone held upright: the subject in the upper half, the words below it
const TALL = [
  { t: 0.0, p: [0, -7.4, 2.0], l: [0, 3, 3.3], f: 60 },
  { t: 0.42, p: [0, -7.0, 2.1], l: [0, 2, 2.3], f: 60 },
  { t: 1.0, p: [-0.3, -7.8, 1.6], l: [0, 0, 0.35], f: 58 },
  { t: 1.25, p: [-0.6, -9.4, 1.8], l: [0, 0, 0.2], f: 58 },
  { t: 1.6, p: [-4.4, -21.5, 3.4], l: [0.2, -7, 0.6], f: 60 },
  { t: 2.0, p: [-5.2, -21.6, 4.0], l: [0.5, -8, 0.3], f: 60 },
  { t: 3.0, p: [2.4, -24.6, 2.2], l: [0.0, -8, 0.2], f: 60 },
  { t: 3.45, p: [1.4, -24.6, 3.6], l: [0.4, -8, -0.2], f: 60 },
  { t: 4.0, p: [1.9, -31.0, 21.0], l: [1.5, -5.6, -1.5], f: 60 },
  { t: 4.7, p: [0, -25.0, 34.0], l: [0, -6.6, 0], f: 60 },
  { t: 5.0, p: [0, -24.0, 35.0], l: [0, -6.6, 0], f: 60 },
];
function between(list, t) { let i = 0; while (i < list.length - 2 && t > list[i + 1].t) i++; const a = list[i], b = list[i + 1]; return [a, b, clamp((t - a.t) / (b.t - a.t)), list[i - 1] || a, list[i + 2] || b]; }
const curve = (a, b, c, d, k) => { const k2 = k * k, k3 = k2 * k; return 0.5 * (2 * b + (c - a) * k + (2 * a - 5 * b + 4 * c - d) * k2 + (3 * b - a - 3 * c + d) * k3); };

export function createScene(canvas, { still = false } = {}) {
  const small = Math.min(innerWidth, innerHeight) < 600;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !small, powerPreference: 'high-performance', alpha: false });
  renderer.toneMapping = THREE.NoToneMapping; renderer.outputColorSpace = THREE.LinearSRGBColorSpace; renderer.autoClear = false;
  const scene = new THREE.Scene(), back = new THREE.Scene(), cam = new THREE.PerspectiveCamera(40, 1, 0.1, 900); cam.up.set(0, 0, 1);

  // what you draw in the sand with the pointer
  const mk = document.createElement('canvas'); mk.width = mk.height = 768; const mc = mk.getContext('2d'); mc.fillRect(0, 0, 768, 768);
  const marks = new THREE.CanvasTexture(mk); marks.generateMipmaps = false; marks.minFilter = THREE.LinearFilter; marks.flipY = false;
  const shadowRT = new THREE.WebGLRenderTarget(1024, 1024, { depthBuffer: true }); shadowRT.depthTexture = new THREE.DepthTexture(1024, 1024, THREE.UnsignedIntType);
  const shadowCam = new THREE.OrthographicCamera(-4.4, 4.4, 4.4, -4.4, 0.1, 40); shadowCam.up.set(0, 0, 1);
  const c0 = () => ({ value: new THREE.Color() }), v0 = () => ({ value: V(0, 0, 1) });
  const U = {
    uNoise: { value: noiseTexture() }, uTime: { value: 0 }, uNight: { value: 0 }, uSun: v0(), uZen: c0(), uMid: c0(), uHor: c0(), uGlow: c0(), uLit: c0(), uShade: c0(),
    uKeyDir: v0(), uKeyCol: c0(), uKeyI: { value: 0 }, uMoonDir: { value: V(-0.45, -0.62, 0.64).normalize() }, uMoonCol: { value: col('#9fc0ff', 1.0) }, uMoonI: { value: 0 }, uAmb: c0(),
    uLine: { value: col('#9fd4ff', 1) }, uLight: { value: 0 }, uLamp: { value: V(0, 0, 0) }, uShadow: { value: shadowRT.depthTexture }, uShadowM: { value: new THREE.Matrix4() }, uRes: { value: new THREE.Vector2(1, 1) }, uCamP: { value: cam.position },
  };
  const W = new THREE.ShaderMaterial({
    vertexShader: WORLD_VERT, fragmentShader: WORLD_FRAG.replaceAll('256.0', N + '.0'), depthTest: false, depthWrite: false, defines: small ? {} : { FINE: 1 },
    uniforms: { ...U, uUnproject: { value: new THREE.Matrix4() }, uCam: { value: cam.position }, uDraw: { value: 0 }, uArc0: { value: 0 }, uArc1: { value: 0 }, uPen: { value: 8.6 }, uWheels: { value: 2 }, uTrack: { value: 0 }, uShore: { value: 15.5 }, uFoot: { value: 1 }, uRobot: v0(), uYaw: { value: 0 }, uMarks: { value: marks }, uHasRobot: { value: 0 }, uSkyA: { value: null }, uSkyB: { value: null }, uSkies: { value: new THREE.Vector4() }, uSunOn: c0(), uSunOn2: c0(), uMoonOn: c0() },
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), W); quad.frustumCulled = false; back.add(quad);

  // the clouds, baked into two pictures (tools/bake-clouds.mjs), each with four grey ones stacked in it. They fade in when they arrive
  const born = [-1, -1]; let now = 0;
  async function clouds(i, name) {
    const r = await fetch(`/img/sky-${name}.webp`); if (!r.ok) return; const im = await createImageBitmap(await r.blob()); const small2 = small ? 2 : 1, w = im.width / small2, h = im.height / 4 / small2;
    const from = new THREE.Texture(im); from.flipY = false; from.generateMipmaps = false; from.minFilter = from.magFilter = THREE.LinearFilter; from.needsUpdate = true;
    const to = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    const m = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, uniforms: { uFrom: { value: from }, uSize: { value: new THREE.Vector2(w, h) } }, vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform sampler2D uFrom; uniform vec2 uSize; float at(float n) { return texture2D(uFrom, vec2(gl_FragCoord.x / uSize.x, (n + 1.0 - gl_FragCoord.y / uSize.y) / 4.0)).r; } void main() { gl_FragColor = vec4(at(0.0), at(1.0), at(2.0), at(3.0)); }' });
    const q = new THREE.Mesh(quad.geometry, m); q.frustumCulled = false; const one = new THREE.Scene(); one.add(q); renderer.setRenderTarget(to); renderer.render(one, cam); renderer.setRenderTarget(null); from.dispose(); m.dispose(); im.close?.();
    W.uniforms[i ? 'uSkyB' : 'uSkyA'].value = to.texture; born[i] = now;
  }
  const sky = clouds(0, 'evening').then(() => clouds(1, 'morning')).catch((e) => console.warn('no clouds', e));

  // the robot, which arrives a moment after the page (see robot.js), and its wheel as lines of light
  const robot = new THREE.Group(), flat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }); scene.add(robot);
  const material = (p) => new THREE.ShaderMaterial({ vertexShader: PLASTIC_VERT, fragmentShader: PLASTIC_FRAG.replaceAll('256.0', N + '.0'), side: THREE.DoubleSide,
    uniforms: { ...U, uCol: { value: col(p.color) }, uRough: { value: p.rough }, uShow: { value: 1 }, uGlowing: { value: p.glow || 0 }, uFill: { value: 2 }, uWR: { value: kit.WR }, uTinted: { value: p.shape.attributes.tint ? 1 : 0 } } });
  const LM = new THREE.ShaderMaterial({ vertexShader: LINE_VERT, fragmentShader: LINE_FRAG, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uRes: U.uRes, uLine: U.uLine, uWide: { value: 0.075 }, uDrawn: { value: 0 }, uAlpha: { value: 1 } } });
  const lg = new THREE.InstancedBufferGeometry(), lines = new THREE.Mesh(lg, LM); lines.frustumCulled = false; lines.matrixAutoUpdate = false; lines.renderOrder = 5; lines.visible = false; scene.add(lines);
  let kit = { parts: [], lines: [], WR: 1, angle: () => 0 }, K = 1, wheel = null;
  async function give(k) {
    for (const g of k.shapes) if (!g.attributes.occ) { bakePart(renderer, g); await new Promise(requestAnimationFrame); }   // the stand-in's shading, a little each frame
    kit = k; K = 1 / k.WR;
    for (const p of k.parts) { p.mesh = new THREE.Mesh(p.shape, material(p)); p.mesh.matrixAutoUpdate = false; p.mesh.frustumCulled = false; p.mesh.visible = false; scene.add(p.mesh); }
    const segs = small ? k.lines.filter((s) => Math.hypot(s[0], s[1]) < k.WR * 0.76 || Math.hypot(s[0] - s[3], s[1] - s[4], s[2] - s[5]) > 0.2) : k.lines, A = new Float32Array(segs.length * 3), B = new Float32Array(segs.length * 3), O = new Float32Array(segs.length);
    segs.forEach((s, i) => { A.set(s.slice(0, 3), i * 3); B.set(s.slice(3), i * 3); O[i] = 0.55 * (Math.atan2(s[1], s[0]) / 6.2832 + 0.5) + 0.4 * (1 - Math.hypot(s[0], s[1]) / k.WR) + 0.05 * (s[2] > 0 ? 1 : 0); });
    lg.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3)); lg.setIndex([0, 1, 2, 0, 2, 3]);
    lg.setAttribute('a', new THREE.InstancedBufferAttribute(A, 3)); lg.setAttribute('b', new THREE.InstancedBufferAttribute(B, 3)); lg.setAttribute('order', new THREE.InstancedBufferAttribute(O, 1)); lg.instanceCount = segs.length;
    // the wheel that starts as a drawing is made of a few parts that travel together
    const heroes = k.parts.filter((p) => p.hero); wheel = heroes.find((p) => p.rough > 0.8) || heroes[0];
    const inv = new THREE.Matrix4().compose(wheel.pos, wheel.quat, V(1, 1, 1)).invert(); for (const p of heroes) p.off = new THREE.Matrix4().compose(p.pos, p.quat, V(1, 1, 1)).premultiply(inv);
    W.uniforms.uPen.value = Math.hypot(PATH, k.pen); W.uniforms.uWheels.value = k.wheels; W.uniforms.uArc0.value = -Math.PI / 2 + Math.atan(k.pen / PATH);
  }

  // ---------------------------------------------------------------- one frame
  const Q = () => new THREE.Quaternion(), q1 = Q(), q2 = Q(), qa = Q(), p1 = V(0, 0, 0), p2 = V(0, 0, 0), one = V(1, 1, 1), mw = new THREE.Matrix4(), sA = V(1, 1, 1), axX = V(1, 0, 0), axY = V(0, 1, 0), axZ = V(0, 0, 1), look = V(0, 0, 0), q3 = V(0, 0, 0);
  const pointer = { x: 0, y: 0, sx: 0, sy: 0 }; let roll = 0, lastPhi = -Math.PI / 2;
  function day(t) {
    const [a, b, k0] = between(DAY, t), k = k0; const mix = (n, u) => u.value.copy(a[n]).lerp(b[n], k);
    mix('zen', U.uZen); mix('mid', U.uMid); mix('hor', U.uHor); mix('glow', U.uGlow); mix('lit', U.uLit); mix('sha', U.uShade); mix('amb', U.uAmb); mix('key', U.uKeyCol);
    const num = (f) => f(a) + (f(b) - f(a)) * k; U.uKeyI.value = num((d) => d.key.power); U.uNight.value = num((d) => d.night); U.uMoonI.value = num((d) => d.moon);
    const el = num((d) => d.el); U.uSun.value.copy(sun(el, num((d) => d.az)));
    // which clouds, how far the wind has taken them, and which of their two suns is up
    const am = step(1.12, 1.62, t), here = (i) => (born[i] < 0 ? 0 : still ? 1 : step(0, 1.6, now - born[i])), wind = 0.018 * Math.sin(now * 0.011);
    W.uniforms.uSkies.value.set((1 - am) * here(0), am * here(1), wind + t * 0.03, wind + (t - 3) * 0.03);
    const e1 = t < 1.35 ? step(-2, 2.5, el) : step(-6, 1, el) * (1 - step(3, 12, el)), e2 = t < 1.35 ? step(-9, -2, el) * (1 - 0.8 * step(0, 3.6, el)) : step(3, 12, el);
    W.uniforms.uSunOn.value.copy(U.uLit.value).multiplyScalar((t < 1.35 ? 1.6 : 2.1) * e1); W.uniforms.uSunOn2.value.copy(U.uLit.value).multiplyScalar((t < 1.35 ? 1.5 : 1.75) * e2); W.uniforms.uMoonOn.value.copy(U.uMoonCol.value).multiplyScalar(0.34 * U.uMoonI.value); U.uKeyDir.value.copy(sun(3 + Math.max(0, el) * 1.3, num((d) => d.az)));   // a little higher than the sun you see, or the shadows never end
  }
  function camera(t, w, h, time) {
    const aspect = w / h, tall = 1 - step(0.72, 1.25, aspect); cam.position.set(0, 0, 0); look.set(0, 0, 0); let f = 0;
    for (const [list, much] of [[SHOTS, 1 - tall], [TALL, tall]]) if (much) { const [a, b, k, z, y] = between(list, t), g = (n, i) => much * curve(z[n][i], a[n][i], b[n][i], y[n][i], k); cam.position.add(q3.set(g('p', 0), g('p', 1), g('p', 2))); look.add(q3.set(g('l', 0), g('l', 1), g('l', 2))); f += much * (a.f + (b.f - a.f) * k); }
    const d = cam.position.distanceTo(look) * 0.012; pointer.sx += (pointer.x - pointer.sx) * 0.05; pointer.sy += (pointer.y - pointer.sy) * 0.05;
    const breathe = still ? 0 : Math.sin(time * 0.35) * 0.02; cam.position.x += (pointer.sx * 2.2 + breathe) * d * 2; cam.position.z = Math.max(0.5, cam.position.z + (-pointer.sy * 1.4 + breathe) * d * 1.4);
    const least = 1.5; cam.fov = tall || aspect >= least ? f : THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(f / 2)) * least / aspect));   // a squarer window keeps the same width in view
    cam.aspect = aspect; cam.updateProjectionMatrix(); cam.lookAt(look); cam.updateMatrixWorld();
    W.uniforms.uUnproject.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).invert();
  }
  /** Draw the scene at scroll position t (0–5). `drawn` is how much of the sand drawing is there (0–1). */
  function frame(t, time, drawn) {
    U.uTime.value = now = time; day(t); const w = renderer.domElement.width, h = renderer.domElement.height; U.uRes.value.set(w, h); camera(t, w, h, time);
    // where the robot is, and how far it has rolled
    const wiggle = step(2.35, 2.75, t) * (1 - step(3.35, 3.6, t)), drive = step(3.5, 4.75, t);
    const phi = -Math.PI / 2 + wiggle * 0.075 * Math.sin(time * 0.75) + drive * 5.75;
    roll += (phi - lastPhi) * PATH; lastPhi = phi; if (still) roll = (phi + Math.PI / 2) * PATH;
    robot.position.set(Math.cos(phi) * PATH, Math.sin(phi) * PATH, 0); robot.quaternion.setFromAxisAngle(axZ, phi); robot.scale.setScalar(K); robot.updateMatrixWorld();
    const lift = wiggle * (0.42 + 0.42 * Math.sin(time * 0.9)), theta = kit.angle(lift, step(3.3, 3.6, t));
    const a = clamp((t - 1.28) / 0.72);
    // the wheel: flat on the sand → up into the air → onto the robot
    const up = step(0.42, 0.95, t), mount = step(1.38, 1.78, t); const side = 1.12 * step(0.72, 1.25, cam.aspect);
    p1.set(side * up, 0, 0.02 + (1.5 + (still ? 0 : Math.sin(time * 0.9) * 0.05)) * up); q1.setFromAxisAngle(axX, up * Math.PI / 2); q2.setFromAxisAngle(axZ, -0.55 * up + 0.35 * (t - 1)); q1.premultiply(q2); q2.setFromAxisAngle(axZ, Math.PI / 6 + up * 0.8 + time * 0.22 * step(0.6, 1, t)); q1.multiply(q2);
    U.uLamp.value.copy(p1); U.uLight.value = step(0.3, 0.62, t) * (1 - step(1.45, 1.95, t));
    const fill = step(0.98, 1.3, t) * 1.05, solid = t > 1.3 ? 2 : fill;
    lines.visible = !!wheel && t > 0.28 && t < 1.5; LM.uniforms.uDrawn.value = step(0.3, 0.72, t); LM.uniforms.uAlpha.value = (kit.lines.length > 3000 && !small ? 0.4 : 0.62) * (1 - 0.8 * step(1.02, 1.32, t)) * (1 - step(1.32, 1.48, t)); LM.uniforms.uWide.value = kit.lines.length > 3000 && !small ? 0.034 : 0.05;
    lines.matrix.compose(p1, q1, one.setScalar(K)); one.setScalar(1);
    let any = false;
    if (wheel && t > 0.97) {   // the drawn wheel, on its way from the light to the robot
      p1.copy(wheel.pos); qa.copy(wheel.quat); kit.place(wheel, theta, roll, p1, qa); mw.compose(p1, qa, one).premultiply(robot.matrixWorld);
      if (mount < 1) { lines.matrix.decompose(p1, qa, sA); mw.decompose(p2, q1, sA); p1.lerp(p2, mount); p1.z += Math.sin(mount * Math.PI) * 1.4; qa.slerp(q1, mount); mw.compose(p1, qa, sA); }
    }
    for (const p of kit.parts) {
      const m = p.mesh;
      if (p.hero) { m.visible = t > 0.97; m.material.uniforms.uFill.value = solid; if (m.visible) m.matrix.multiplyMatrices(mw, p.off); } else {
        const k = clamp((a * 1.24 - p.late * 1.02) / 0.32); m.visible = k > 0.001; if (!m.visible) continue;
        p1.copy(p.pos); qa.copy(p.quat); kit.place(p, theta, roll, p1, qa); const e = 1 - outBack(k); p1.addScaledVector(p.from, e * 1.15); if (e) qa.multiply(q2.setFromAxisAngle(axY, e * 1.1));
        m.matrix.compose(p1, qa, p.scale ? sA.set(p.scale, 1, 1) : one).premultiply(robot.matrixWorld); m.material.uniforms.uShow.value = step(0, 0.3, k); any = true;
      }
      m.matrixWorldNeedsUpdate = true;
    }
    W.uniforms.uHasRobot.value = any ? step(0.55, 1, a) : 0; W.uniforms.uRobot.value.copy(robot.position); W.uniforms.uYaw.value = phi;
    const gone = phi + Math.PI / 2; W.uniforms.uDraw.value = drawn; W.uniforms.uTrack.value = drive > 0 ? gone : 0; W.uniforms.uArc1.value = drive > 0 ? gone : 0;
    // the robot's shadow, seen from the sun
    if (any && U.uKeyI.value > 0.02) {
      shadowCam.position.copy(robot.position).addScaledVector(U.uKeyDir.value, 20); shadowCam.position.z += 2; look.copy(robot.position); look.z += 2; shadowCam.lookAt(look); shadowCam.updateMatrixWorld(); U.uShadowM.value.multiplyMatrices(shadowCam.projectionMatrix, shadowCam.matrixWorldInverse);
      const lv = lines.visible; lines.visible = false; scene.overrideMaterial = flat; U.uShadow.value = null; renderer.setRenderTarget(shadowRT); renderer.clear(); renderer.render(scene, shadowCam); renderer.setRenderTarget(null); scene.overrideMaterial = null; U.uShadow.value = shadowRT.depthTexture; lines.visible = lv;
    }
    renderer.clear(); renderer.render(back, cam); renderer.render(scene, cam);
  }

  // ---------------------------------------------------------------- drawing in the sand
  const ray = new THREE.Raycaster(), nd = new THREE.Vector2(); let strokes = [], last = null, dirty = false;
  function groundAt(x, y) { nd.set(x, y); ray.setFromCamera(nd, cam); const d = ray.ray.direction, o = ray.ray.origin; if (d.z > -0.02) return null; const k = -o.z / d.z; const g = [o.x + d.x * k, o.y + d.y * k]; return Math.abs(g[0]) < 6.9 && Math.abs(g[1]) < 6.9 ? g : null; }
  function touch(x, y, press, time) {
    pointer.x = x; pointer.y = y; const g = groundAt(x, y); if (!g) { last = null; return; }
    if (last) { const l = Math.hypot(g[0] - last[0], g[1] - last[1]); if (l < 0.03) return; if (l < 2.5) { strokes.push({ a: last, b: g, at: time, w: press ? 1 : 0.55, keep: press ? 26 : 9 }); dirty = true; if (strokes.length > 700) strokes.shift(); } }
    last = g;
  }
  function wash(time) {
    if (!strokes.length && !dirty) return; strokes = strokes.filter((s) => time - s.at < s.keep); dirty = strokes.length > 0;
    const S = 768 / 14, at = (p) => [(p[0] + 7) * S, (p[1] + 7) * S]; mc.globalAlpha = 1; mc.fillStyle = '#000'; mc.fillRect(0, 0, 768, 768); mc.lineCap = 'round'; mc.globalCompositeOperation = 'lighten';   // where two pieces of a stroke meet, the groove is as deep as either, not both
    for (const s of strokes) { const age = (time - s.at) / s.keep, f = s.w * (1 - age * age); for (const [wd, deep] of [[9.5, 0.06], [8, 0.2], [6.4, 0.42], [4.8, 0.62], [3, 0.76]]) { const v = Math.round(255 * f * deep); if (v < 1) continue; mc.strokeStyle = `rgb(${v},${v},${v})`; mc.lineWidth = wd * (0.7 + s.w * 0.5); mc.beginPath(); mc.moveTo(...at(s.a)); mc.lineTo(...at(s.b)); mc.stroke(); } }
    mc.globalCompositeOperation = 'source-over'; marks.needsUpdate = true;
  }
  return {
    renderer, sky, frame, touch, wash, give, look: (x, y) => { pointer.x = x; pointer.y = y; last = null; }, lift: () => { last = null; }, info: () => ({ parts: kit.parts.length, lines: kit.lines.length, calls: renderer.info.render.calls, tris: kit.parts.reduce((n, p) => n + (p.shape.index ? p.shape.index.count : p.shape.attributes.position.count) / 3, 0) }),
    resize(w, h, ratio) { renderer.setPixelRatio(ratio); renderer.setSize(w, h, false); },
  };
}
