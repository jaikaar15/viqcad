// The film's stand-in robot, for a site built without VEX's models (robot.js loads the real one). Every part is made here
// from a few numbers, so it needs no model files at all.
// Lengths are in pitches (the distance between two holes); z is up, y is forward, axles run along x.
import * as THREE from 'three';

const TAU = Math.PI * 2;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const extrude = (shape, depth, bevel = 0.05, seg = 7) => {
  const g = new THREE.ExtrudeGeometry(shape, { depth: depth - bevel * 2, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 1, curveSegments: seg });
  g.translate(0, 0, -(depth - bevel * 2) / 2); return g;
};
// circles are given point by point: an arc from 0 to 360° ends where it began, and the doubled point spoils the bevel
const ringPts = (x, y, r, n, dir = 1) => Array.from({ length: n }, (_, i) => new THREE.Vector2(x + Math.cos((dir * i / n) * TAU) * r, y + Math.sin((dir * i / n) * TAU) * r));
const hole = (x, y, r, n = r > 1 ? 96 : 14) => new THREE.Path(ringPts(x, y, r, n, -1));
function roundRect(w, h, r) {
  const s = new THREE.Shape(), x = w / 2, y = h / 2;
  s.moveTo(-x + r, -y); s.lineTo(x - r, -y); s.absarc(x - r, -y + r, r, -Math.PI / 2, 0, false); s.lineTo(x, y - r); s.absarc(x - r, y - r, r, 0, Math.PI / 2, false);
  s.lineTo(-x + r, y); s.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI, false); s.lineTo(-x, -y + r); s.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5, false); return s;
}
/** A flat bar w holes wide and n long, lying in xy with its length along y. */
const bar = (w, n, t = 0.5) => { const s = roundRect(w, n, 0.48); for (let i = 0; i < w; i++) for (let j = 0; j < n; j++) s.holes.push(hole(i - (w - 1) / 2, j - (n - 1) / 2, 0.3)); return extrude(s, t, 0.05, 6); };
function toothed(R, teeth, depth, top, base) {
  const s = new THREE.Shape();
  for (let i = 0; i < teeth; i++) {
    const a = (i / teeth) * TAU, w = TAU / teeth;
    const at = (r, k) => [Math.cos(a + w * k) * r, Math.sin(a + w * k) * r];
    if (!i) s.moveTo(...at(R - depth, -base)); else s.lineTo(...at(R - depth, -base));
    s.lineTo(...at(R, -top)); s.lineTo(...at(R, top)); s.lineTo(...at(R - depth, base));
  }
  s.closePath(); return s;
}
function gear(T, t = 0.5) {
  const R = T / 24, s = toothed(R + 0.05, T, 0.13, 0.12, 0.27);
  s.holes.push(hole(0, 0, 0.17));
  if (R > 0.9) { const n = R > 1.6 ? 8 : 6, r = R > 1.6 ? 0.34 : 0.2, at = R * 0.62; for (let i = 0; i < n; i++) s.holes.push(hole(Math.cos((i / n) * TAU) * at, Math.sin((i / n) * TAU) * at, r)); }
  return extrude(s, t, 0.03, 6);
}
const WR = 2.6;   // wheel radius
/** The wheel that starts as a drawing: rim, six spokes, hub. */
function rimShape() {
  const s = new THREE.Shape(ringPts(0, 0, WR - 0.34, 96));
  const ri = 0.62, ro = WR - 0.72, n = 6, half = 0.2;
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * TAU, a1 = ((i + 1) / n) * TAU, p = new THREE.Path();
    const di = half / ri, dq = half / ro;
    p.absarc(0, 0, ro, a1 - dq, a0 + dq, true); p.absarc(0, 0, ri, a0 + di, a1 - di, false); p.closePath(); s.holes.push(p);
  }
  s.holes.push(hole(0, 0, 0.17));
  return s;
}
function tireShape() { const s = toothed(WR, 30, 0.16, 0.3, 0.36); s.holes.push(hole(0, 0, WR - 0.36)); return s; }
/** The wheel's outlines as line segments [ax, ay, az, bx, by, bz]: both faces, and the edges across at the corners. */
function wheelLines() {
  const out = [];
  for (const [shape, depth] of [[rimShape(), 0.95], [tireShape(), 1.25]]) {
    const e = shape.extractPoints(14);
    for (const ring of [e.shape, ...e.holes]) {
      const pts = ring.filter((p, i) => p.distanceTo(ring[(i + 1) % ring.length]) > 1e-4), n = pts.length, z = depth / 2;
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n], c = pts[(i + n - 1) % n];
        out.push([a.x, a.y, z, b.x, b.y, z], [a.x, a.y, -z, b.x, b.y, -z]);
        const turn = Math.abs(Math.atan2((a.x - c.x) * (b.y - a.y) - (a.y - c.y) * (b.x - a.x), (a.x - c.x) * (b.x - a.x) + (a.y - c.y) * (b.y - a.y)));
        if (turn > 0.45) out.push([a.x, a.y, z, a.x, a.y, -z]);
      }
    }
  }
  return out;
}
const rod = (r, len, n = 14) => { const g = new THREE.CylinderGeometry(r, r, len, n, 1); g.rotateZ(Math.PI / 2); return g; };   // along x
const box = (x, y, z, r = 0.35, b = 0.12) => extrude(roundRect(x, y, r), z, b, 5);

/** Everything the scene needs: shapes, the parts and how they move. Positions are in the robot's own space. */
export function makeRobot() {
  const G = {
    side: bar(2, 13), cross: bar(1, 13), deck: bar(4, 11), up: bar(2, 12), arm: bar(1, 11), link: bar(1, 5), short: bar(1, 3),
    g48: gear(48), g24: gear(24), g60: gear(60), rim: extrude(rimShape(), 0.95, 0.07, 18), tire: extrude(tireShape(), 1.25, 0.1, 40), motor: box(2.6, 3.6, 2.6, 0.4, 0.14), nose: box(1.5, 1.5, 0.5, 0.3, 0.08),
    brain: box(6, 4, 1.5, 0.5, 0.16), screen: box(3.6, 2.2, 0.12, 0.18, 0.03), pin: rod(0.24, 0.16, 12), axle: rod(0.15, 3.1, 8), post: rod(0.26, 6.2, 6), long: rod(0.26, 9.2, 6), stick: rod(0.16, 9, 9), finger: bar(1, 4),
  };
  const X = new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), Math.PI / 2);                 // flat shape → facing sideways (its normal along x)
  const UP = new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), Math.PI / 2);                // length along y → along z
  const FLAT = new THREE.Quaternion();
  const TURN = new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), Math.PI / 2);             // length along y → along x
  const parts = [];
  const add = (shape, color, pos, quat = FLAT, o = {}) => { const p = { shape: G[shape], color, pos: V(...pos), quat: quat.clone(), rough: 0.42, late: 0.3, from: V(0, 0, 6), spin: 0, arm: 0, ...o }; if (o.from) p.from = V(...o.from); parts.push(p); return p; };
  const C = { bar: '#efe6d3', deep: '#175a8f', gold: '#f4a60a', pin: '#e0452a', dark: '#2b2d33', tire: '#26272b', rim: '#f6f1e6', wood: '#a8703d', screen: '#9fe8ff', sky: '#4aa3d8' };
  const upright = X.clone().multiply(new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), 0));
  const tall = UP.clone().premultiply(new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), Math.PI / 2));   // stands up, faces sideways
  for (const s of [-1, 1]) {
    add('side', C.deep, [s * 6.1, 0, WR], upright, { from: [s * 11, -1, 1], late: 0.06 });
    add('side', C.deep, [s * 4.1, 0, WR], upright, { from: [s * 9, 2, 5], late: 0.12 });
    for (const y of [-5, 5]) {
      const hero = s === 1 && y === 5;
      add('rim', C.rim, [s * 5.1, y, WR], upright, { from: [s * 12, y, 2], late: 0.34 + (y > 0 ? 0 : 0.06), spin: 2, hero: hero ? 1 : 0, rough: 0.35 });
      add('tire', C.tire, [s * 5.1, y, WR], upright, { from: [s * 14, y, 2], late: 0.38 + (y > 0 ? 0 : 0.06), spin: 2, hero: hero ? 1 : 0, rough: 0.9 });
      add('axle', C.dark, [s * 5.4, y, WR], FLAT, { from: [s * 10, 0, 0], late: 0.44, spin: 2 });
      add('g24', C.gold, [s * 6.75, y, WR], upright, { from: [s * 12, y * 0.4, 2], late: 0.52, spin: 2, phase: 0.5 });
      add('g24', C.gold, [s * 6.75, y * 0.6, WR], upright, { from: [s * 13, y * 0.3, 5], late: 0.56, spin: -2, phase: 0 });
    }
    add('g48', C.pin, [s * 6.75, 0, WR], upright, { from: [s * 14, 0, 4], late: 0.6, spin: 1, phase: 0.5 });
    add('motor', C.dark, [s * 2.55, 0, WR + 0.1], FLAT, { from: [0, -3, 11], late: 0.24, rough: 0.55 });
    add('up', C.bar, [s * 2.75, -3.6, WR + 6.4], tall, { from: [s * 3, -4, 12], late: 0.4 });
    for (const z of [9.6, 12.4]) add('arm', C.bar, [s * 3.3, -3.6, z], upright, { from: [s * 5, 8, 9], late: 0.66, arm: 1, reach: 5, rough: 0.35 });
    add('link', C.pin, [s * 3.85, -3.6, 11], tall, { from: [s * 5, 12, 6], late: 0.72, arm: 2, reach: 10 });
    add('finger', C.sky, [s * 0.62, -3.6, 10.2], upright, { from: [s * 4, 14, 3], late: 0.8, arm: 2, reach: 11.4 });
    add('g60', C.gold, [s * 2.2, -3.6, 9.6], upright, { from: [s * 8, -8, 6], late: 0.62, armGear: 1 });
    for (const y of [-6, -2.6, 2.6, 6]) add('pin', C.pin, [s * 6.42, y, WR + 0.5], FLAT, { from: [s * 9, 0, 0], late: 0.78 });
    for (const z of [6.2, 9.6, 12.4]) add('pin', C.pin, [s * 3.62, -3.6, z], FLAT, { from: [s * 9, 0, 2], late: 0.82 });
  }
  for (const y of [-6.2, 6.2]) add('cross', C.bar, [0, y, WR + 1.35], TURN, { from: [0, y * 1.2, 8], late: 0.18 });
  add('deck', C.bar, [0, -0.2, WR + 2.0], TURN, { from: [0, 0, 12], late: 0.3 });
  add('brain', C.dark, [0, 2.6, WR + 3.0], FLAT, { from: [0, 6, 12], late: 0.48, rough: 0.5 });
  add('screen', C.screen, [0, 2.6, WR + 3.8], FLAT, { from: [0, 6, 13], late: 0.5, glow: 1 });
  add('post', C.pin, [0, -3.6, WR + 11.6], FLAT, { from: [0, -10, 6], late: 0.58 });
  add('post', C.pin, [0, -3.6, WR + 3.4], FLAT, { from: [0, -10, 3], late: 0.56 });
  add('long', C.gold, [0, -3.6, 12.6], FLAT, { from: [0, 14, 4], late: 0.76, arm: 2, reach: 10, scale: 0.86 });
  add('long', C.gold, [0, -3.6, 9.4], FLAT, { from: [0, 14, 4], late: 0.76, arm: 2, reach: 10, scale: 0.86 });
  add('stick', C.wood, [0, -3.6, 9.2], UP.clone().premultiply(TURN).multiply(TURN), { from: [0, 16, 8], late: 0.88, arm: 2, reach: 12.6, rough: 0.8, stick: 1 });
  const X1 = V(1, 0, 0), T = new THREE.Quaternion();
  for (const p of parts) if (p.stick) p.quat.setFromUnitVectors(X1, V(0, 0, 1));
  return {
    WR, shapes: Object.values(G), parts, lines: wheelLines(), pen: 3.236, wheels: 5.1 / WR, angle: (lift, lower) => 0.12 + lift * 0.75 - lower * 0.47,
    place(p, theta, roll, pos, quat) {
      if (p.arm === 1) { pos.y += Math.cos(theta) * p.reach; pos.z += Math.sin(theta) * p.reach; }
      if (p.arm === 2) { pos.y += Math.cos(theta) * 10 + p.reach - 10; pos.z += Math.sin(theta) * 10; if (p.stick) pos.z -= 1.35; }
      if (p.arm === 1 || p.armGear) quat.premultiply(T.setFromAxisAngle(X1, theta));
      if (p.spin) quat.premultiply(T.setFromAxisAngle(X1, (-roll / 2) * p.spin + (p.phase || 0) * (TAU / (p.shape === G.g48 ? 48 : 24))));
    },
  };
}
