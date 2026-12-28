// The film's robot made of real VEX parts: reads the file tools/film-robot.mjs writes. A site built without VEX's
// models doesn't have that file, and gets the stand-in from kit.js instead.
import * as THREE from 'three';
import { makeRobot } from './kit.js';

const X = new THREE.Vector3(1, 0, 0), turn = new THREE.Quaternion(), arm = new THREE.Vector3();

export async function loadRobot(url = 'robot.bin') {
  try {
    const r = await fetch(url); if (!r.ok) return makeRobot();
    return unpack(await new Response(r.body.pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  } catch (e) { console.warn('using the stand-in robot', e); return makeRobot(); }
}

function unpack(buf) {
  const v = new DataView(buf), at = v.getUint32(0, true), h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, v.getUint32(4, true)))), { WR, beach } = h;
  const shapes = h.shapes.map((s) => {
    const q = new Uint16Array(buf, at + s.p, s.nv * 3), pos = new Float32Array(s.nv * 3), g = new THREE.BufferGeometry(); for (let i = 0; i < pos.length; i++) pos[i] = s.lo[i % 3] + (q[i] / 65535) * (s.hi[i % 3] - s.lo[i % 3]);
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(buf, at + s.n, s.nv * 3), 3, true)); g.setIndex(new THREE.BufferAttribute(new Uint16Array(buf, at + s.i, s.ni), 1));
    g.setAttribute('occ', new THREE.BufferAttribute(new Uint8Array(buf, at + s.o, s.nv), 1, true));   // its shading, worked out beforehand
    if (s.c !== undefined) g.setAttribute('tint', new THREE.BufferAttribute(new Uint8Array(buf, at + s.c, s.nv * 3), 3, true)); return g;
  });
  const parts = h.parts.map((p) => ({ shape: shapes[p.s], color: p.c, rough: p.r, pos: new THREE.Vector3(...p.p), quat: new THREE.Quaternion(...p.q), late: p.late, from: new THREE.Vector3(...p.from), tag: p.tag, hero: p.hero || 0 }));
  const flat = new Int16Array(buf, at + h.lines.at, h.lines.n * 6), lines = Array.from({ length: h.lines.n }, (_, i) => Array.from(flat.subarray(i * 6, i * 6 + 6), (x) => x / 8000));
  // what turns about what: y and z of the axle
  const rest = beach.lift * Math.PI / 180, [low, high] = beach.pivots.map(([y, z]) => [y, z + WR]), axle = { front: [beach.wheels, WR], back: [-beach.wheels, WR], middle: [0, WR], low, high, pinion: [beach.motor[0], beach.motor[1] + WR] };
  const down = -Math.asin((WR + 0.1) / beach.arm);   // the arm's angle when the pen is just in the sand
  const reach = beach.pivots[0][0] + beach.arm * Math.cos(down) + beach.pen, wide = Math.abs(parts.find((p) => p.hero).pos.x + 0) / WR;
  return {
    WR, shapes, parts, lines, pen: reach / WR, wheels: wide,
    angle: (lift, lower) => { const a = 0.12 + lift * 0.75; return a + (down - a) * lower; },
    /** Where a part is with the arm at `theta` and the wheels rolled `roll` (in wheel sizes). */
    place(p, theta, roll, pos, quat) {
      if (!p.tag) return;
      if (p.tag === 'fork') { pos.y += beach.arm * (Math.cos(theta) - Math.cos(rest)); pos.z += beach.arm * (Math.sin(theta) - Math.sin(rest)); return; }
      const o = axle[p.tag], a = p.tag === 'middle' ? roll : p.tag === 'pinion' ? -5 * (theta - rest) : p.tag === 'low' || p.tag === 'high' ? theta - rest : -roll;
      turn.setFromAxisAngle(X, a); arm.set(0, pos.y - o[0], pos.z - o[1]).applyQuaternion(turn); pos.y = o[0] + arm.y; pos.z = o[1] + arm.z; quat.premultiply(turn);
    },
  };
}
