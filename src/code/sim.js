// The robot in motion for Code mode: motors with speed limits and gear trains, the base rolling on its real wheels,
// bumping into the Level Up field, and what each sensor sees. Units: mm, seconds, radians. One tick is 10 ms.
// It uses the CAD robot itself: wheel positions and gear ratios come from robot.js, arms from the motion model.
import * as THREE from 'three';
import { getDefSync, byId } from '../library.js';
import { massOf } from '../ops.js';
import { FIELD_PARTS, BAG_STARTS, ROBOT_STARTS } from '../sim/field.ts';

export const DT = 0.01, MAX_W = (120 / 60) * 2 * Math.PI; // a Smart Motor turns 120 times a minute at 100 %
const ACC = 60, BRAKE = 95, COAST = 14; // rad/s^2
const STALL_NM = 0.414, GRIP = 0.9;
const BAG_R = 44, BAG_H = 28; const M2MM = 1000;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---------------- the field as solid shapes ----------------
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
let solidsCache = null;
export function fieldSolids() {
  if (solidsCache) return solidsCache; const out = [];
  const add = (o) => { if (o.poly) { const xs = o.poly.map((q) => q[0]), ys = o.poly.map((q) => q[1]); o.x = (Math.min(...xs) + Math.max(...xs)) / 2; o.y = (Math.min(...ys) + Math.max(...ys)) / 2; o.R = Math.hypot(Math.max(...xs) - o.x, Math.max(...ys) - o.y); } else o.R = o.r; out.push(o); };
  const frames = new Map();
  for (const p of FIELD_PARTS) {
    if (p.hump || p.trim || p.name === 'field:floor') continue; // low strips are driven over
    const color = /red/.test(p.name) ? 'RED' : /blue/.test(p.name) ? 'BLUE' : /sleeve|post|tube/.test(p.name) ? 'YELLOW' : /^goal:L4/.test(p.name) ? 'PURPLE' : null;
    if (/wall-structure/.test(p.name)) { // the A-frame's legs become one thin box
      const id = p.name.split('-')[2]; const f = frames.get(id) || { x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9, z1: 0 }; frames.set(id, f);
      f.x0 = Math.min(f.x0, p.c[0] - p.h[0] * Math.abs(Math.cos(p.pitch || 0))); f.x1 = Math.max(f.x1, p.c[0] + p.h[0] * Math.abs(Math.cos(p.pitch || 0))); f.y0 = Math.min(f.y0, p.c[1] - p.h[1]); f.y1 = Math.max(f.y1, p.c[1] + p.h[1]); f.z1 = Math.max(f.z1, p.c[2] + p.h[2]); continue;
    }
    if (p.shape === 'box') {
      let [x0, y0, x1, y1] = [p.c[0] - p.h[0], p.c[1] - p.h[1], p.c[0] + p.h[0], p.c[1] + p.h[1]].map((v) => v * M2MM); const wall = /perimeter/.test(p.name);
      if (wall) { const T = 400; if (/-n$/.test(p.name)) y1 += T; if (/-s$/.test(p.name)) y0 -= T; if (/-w$/.test(p.name)) x0 -= T; if (/-e$/.test(p.name)) x1 += T; }
      add({ poly: rect(x0, y0, x1, y1), z0: (p.c[2] - p.h[2]) * M2MM, z1: (p.c[2] + p.h[2]) * M2MM, color, wall, name: wall ? 'the field wall' : /goal:(red|blue)/.test(p.name) ? `the ${/red/.test(p.name) ? 'red' : 'blue'} pyramid` : /backstop/.test(p.name) ? 'a backstop' : 'the tall goal' });
    } else if (p.shape === 'cyl') add({ r: p.r * M2MM, x: p.c[0] * M2MM, y: p.c[1] * M2MM, z0: (p.c[2] - p.hh) * M2MM, z1: (p.c[2] + p.hh) * M2MM, color, name: /L4/.test(p.name) ? 'the tall goal' : 'a barrier post' });
    else { const r = p.r * M2MM, [a, b] = [p.a, p.b].map((q) => q.map((v) => v * M2MM)); add({ poly: rect(Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]), Math.max(a[0], b[0]) + r, Math.max(a[1], b[1])), z0: a[2] - r, z1: a[2] + r, color: 'YELLOW', name: 'a barrier rail' }); }
  }
  for (const f of frames.values()) add({ poly: rect(f.x0 * M2MM, f.y0 * M2MM, f.x1 * M2MM, f.y1 * M2MM), z0: 0, z1: f.z1 * M2MM, color: null, name: 'a barrier' });
  return (solidsCache = out);
}
export const STARTS = {
  red: { label: 'Red start', x: ROBOT_STARTS.red.x * M2MM, y: ROBOT_STARTS.red.y * M2MM, yaw: 90 },
  blue: { label: 'Blue start (Skills)', x: ROBOT_STARTS.blue.x * M2MM, y: ROBOT_STARTS.blue.y * M2MM, yaw: -90 },
};

// ---------------- 2D shapes ----------------
export function hull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]); if (p.length < 3) return p; const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => { const h = []; for (const q of list) { while (h.length > 1 && cr(h[h.length - 2], h[h.length - 1], q) <= 1e-9) h.pop(); h.push(q); } h.pop(); return h; };
  return [...half(p), ...half(p.reverse())];
}
const inside = (poly, x, y, pad = 0) => { for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; const ex = b[0] - a[0], ey = b[1] - a[1]; if ((x - a[0]) * ey - (y - a[1]) * ex > pad * Math.hypot(ex, ey)) return false; } return true; };
/** How far (and which way) polygon A has to move to get out of polygon B. Both counter-clockwise. */
function polyPoly(A, B) {
  let d = Infinity, nx = 0, ny = 0;
  for (const [P, s] of [[A, -1], [B, 1]]) for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length]; let ax = b[1] - a[1], ay = a[0] - b[0]; const l = Math.hypot(ax, ay); if (l < 1e-6) continue; ax /= l; ay /= l; // outward normal of P
    const Q = P === A ? B : A; let top = -Infinity, low = Infinity; for (const q of P) top = Math.max(top, q[0] * ax + q[1] * ay); for (const q of Q) low = Math.min(low, q[0] * ax + q[1] * ay);
    const o = top - low; if (o <= 0) return null; if (o < d) { d = o; nx = ax * s; ny = ay * s; }
  }
  let cx = 0, cy = 0, n = 0; for (const q of A) if (inside(B, q[0], q[1], 0.5)) { cx += q[0]; cy += q[1]; n++; } for (const q of B) if (inside(A, q[0], q[1], 0.5)) { cx += q[0]; cy += q[1]; n++; }
  if (!n) { for (const q of A) { cx += q[0]; cy += q[1]; n++; } }
  return { d, nx, ny, cx: cx / n, cy: cy / n };
}
/** The same for a circle against polygon B (the circle is what moves). */
function circlePoly(x, y, r, B) {
  let best = Infinity, px = 0, py = 0, deep = -Infinity, dx = 0, dy = 0, inn = true;
  for (let i = 0; i < B.length; i++) {
    const a = B[i], b = B[(i + 1) % B.length]; const ex = b[0] - a[0], ey = b[1] - a[1], l2 = ex * ex + ey * ey; if (l2 < 1e-9) continue; const l = Math.sqrt(l2);
    const side = ((x - a[0]) * ey - (y - a[1]) * ex) / l; if (side > 0) inn = false; if (side > deep) { deep = side; dx = ey / l; dy = -ex / l; }
    const t = clamp(((x - a[0]) * ex + (y - a[1]) * ey) / l2, 0, 1); const qx = a[0] + ex * t, qy = a[1] + ey * t, d = Math.hypot(x - qx, y - qy); if (d < best) { best = d; px = qx; py = qy; }
  }
  if (inn) return { d: r - deep, nx: dx, ny: dy, cx: x, cy: y };
  if (best >= r) return null; const l = best || 1; return { d: r - best, nx: (x - px) / l, ny: (y - py) / l, cx: px, cy: py };
}

// ---------------- the simulation ----------------
export class Sim {
  /** R from readRobot(), D from devicesOf(). opts: { field: bool, bags: bool } */
  constructor(R, D, opts = {}) {
    this.R = R; this.D = D; this.model = R.model; this.nm = R.nm; this.opts = { field: true, bags: true, ...opts };
    this.motors = Array.from({ length: this.nm }, (_, i) => ({ i, ang: 0, w: 0, cmd: null, stop: 'BRAKE', load: 0, blocked: 0, stalledFor: 0 }));
    this.solids = this.opts.field ? fieldSolids() : [];
    this.buildPieces(); this.buildBase(); this.buildLocks();
    this.x = this.y = this.th = 0; this.t = 0; this.vel = { x: 0, y: 0, w: 0 }; this.notes = new Map(); this.touching = null; this.mats = new Map(); this.free = new Map();
    this.good = new Float64Array(this.nm); this.resetBags();
  }

  // the robot's parts as upright prisms, seen from above
  buildPieces() {
    const { model, ground } = this.R; const wheelC = new Set(this.R.wheels.map((w) => w.cid)); this.pieces = []; const box = new THREE.Box3();
    let mass = 0; const swing = new Set();
    for (const c of model.moving) if (!wheelC.has(c) && model.clusters.get(c).parts.some((u) => /Beams|Plates|Special|Game/.test(byId.get(model.parts.find((p) => p.uid === u)?.type)?.cat || ''))) swing.add(c);
    for (const p of model.parts) {
      mass += massOf(p.type); const def = getDefSync(p.type); box.copy(def.box); const M = new THREE.Matrix4().fromArray(p.m); const c = [];
      for (let i = 0; i < 8; i++) c.push(V(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(M));
      const cid = model.clusterOf(p.uid); const q = { uid: p.uid, cid, corners: c, swing: swing.has(cid) }; this.shape(q, c); q.z0 -= ground; q.z1 -= ground; this.pieces.push(q);
    }
    this.mass = mass / 1000; let big = 0; for (const [c, k] of model.clusters) if (k.parts.length > big) { big = k.parts.length; this.frame = c; }
    // a piece completely inside a bigger one can never touch anything first
    const by = this.pieces.slice().sort((a, b) => b.area - a.area); const keep = [];
    for (const q of by) if (q.swing || !keep.some((k) => !k.swing && k.z0 <= q.z0 + 0.5 && k.z1 >= q.z1 - 0.5 && q.poly.every((v) => inside(k.poly, v[0], v[1], 0.2)))) keep.push(q);
    this.pieces = keep;
    const b = this.pieces.reduce((o, q) => { for (const v of q.poly) { o[0] = Math.min(o[0], v[0]); o[1] = Math.min(o[1], v[1]); o[2] = Math.max(o[2], v[0]); o[3] = Math.max(o[3], v[1]); } return o; }, [1e9, 1e9, -1e9, -1e9]);
    this.foot = b[0] < 1e8 ? b : [-100, -100, 100, 100];
  }
  shape(q, corners) { q.poly = hull(corners.map((v) => [v.x, v.y])); if (q.poly.length < 3) { const [a] = q.poly; q.poly = rect(a[0] - 0.5, a[1] - 0.5, a[0] + 0.5, a[1] + 0.5); } q.z0 = Math.min(...corners.map((v) => v.z)); q.z1 = Math.max(...corners.map((v) => v.z)); let a = 0; q.poly.forEach((p, i) => { const n = q.poly[(i + 1) % q.poly.length]; a += p[0] * n[1] - n[0] * p[1]; }); q.area = a / 2; }

  // how wheel speeds become robot motion: the best fit when wheels disagree (they roll along, and slide sideways: omni
  // wheels almost freely, rubber ones with drag), so tank, H, X and holonomic drives all come out of the same sum
  buildBase() {
    const ws = this.R.wheels; const mid = V(); const dr = ws.filter((w) => w.driven); for (const w of dr.length ? dr : ws) mid.add(w.c); const n = (dr.length || ws.length); if (n) mid.divideScalar(n); else mid.set((this.foot[0] + this.foot[2]) / 2, (this.foot[1] + this.foot[3]) / 2, 0);
    this.cx = mid.x; this.cy = mid.y; const SC = 100; const A = [[1e-9, 0, 0], [0, 1e-9, 0], [0, 0, 1e-9]];
    const row = (d, w) => [d.x, d.y, (d.y * (w.c.x - this.cx) - d.x * (w.c.y - this.cy)) / SC]; const acc = (r, k) => { for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A[i][j] += k * r[i] * r[j]; };
    this.wheels = ws.map((w) => ({ w, roll: row(w.roll, w), side: row(w.a, w), spin: 0 }));
    for (const q of this.wheels) { if (q.w.driven) acc(q.roll, 1); acc(q.side, q.w.omni ? 0.0005 : 0.05); }
    const I = inv3(A); // twist = I * sum(roll_i * speed_i)
    this.T = Array.from({ length: 3 }, () => new Float64Array(this.nm));
    if (dr.length) for (const q of this.wheels) if (q.w.driven) for (let m = 0; m < this.nm; m++) if (q.w.k[m]) for (let i = 0; i < 3; i++) this.T[i][m] += (I[i][0] * q.roll[0] + I[i][1] * q.roll[1] + I[i][2] * q.roll[2]) * q.w.k[m] * (i === 2 ? 1 / SC : 1);
    this.SC = SC; const rx = Math.max(this.foot[2] - this.cx, this.cx - this.foot[0]), ry = Math.max(this.foot[3] - this.cy, this.cy - this.foot[1]); this.radius = Math.hypot(rx, ry) + 5; this.gyr2 = (rx * rx + ry * ry) / 3;
    const drive = new Set(); for (const w of dr) w.k.forEach((k, m) => { if (Math.abs(k) > 1e-6) drive.add(m); }); this.driveMotors = drive;
    let push = 0; for (const m of drive) { const k = Math.max(...dr.map((w) => Math.abs(w.k[m]))); push += STALL_NM / (k / 1000); }
    this.slips = push > GRIP * this.mass * 9.81; // strong enough to spin its wheels against a wall, or do the motors stall?
  }
  buildLocks() {
    this.locked = new Map(); // motors that can't turn at all
    const why = { socket: 'its shaft is locked to the frame', gear: 'one of its gears is jammed against a part that can\'t turn', chain: 'its chain is pulled two ways', drive: 'something else holds its shaft still' };
    for (const [m, c] of this.model.locked) this.locked.set(m, why[c.kind] || 'something it drives is locked to the frame');
  }
  nameOf(m) { return this.D.motors[m]?.name || 'motor'; }
  note(key, text, level = 'warn') { if (!this.notes.has(key)) { this.notes.set(key, { key, text, level, t: this.t }); this.onNote?.(this.notes.get(key)); } }

  // ---- placing ----
  /** Put the middle of the robot's footprint at x, y with its front pointing at yaw (degrees, 0 = +X, 90 = +Y). */
  place(x, y, yawDeg) {
    const f = this.D.fwd; this.th = (yawDeg * Math.PI) / 180 - Math.atan2(f.y, f.x); const c = Math.cos(this.th), s = Math.sin(this.th);
    const ox = (this.foot[0] + this.foot[2]) / 2 - this.cx, oy = (this.foot[1] + this.foot[3]) / 2 - this.cy; this.x = x - (c * ox - s * oy); this.y = y - (s * ox + c * oy);
    // clear of everything first as one solid shape, so a goal never ends up inside the frame
    const all = this.pieces; const f0 = this.foot; const body = { poly: hull(all.flatMap((q) => q.poly)), z0: 0, z1: Math.max(1, ...all.map((q) => q.z1)) }; if (body.poly.length < 3) body.poly = rect(...f0);
    this.pieces = [body]; let free = false; for (let i = 0; i < 60 && !free; i++) free = !this.resolve(false); this.pieces = all; this.clean = true;
    this.vel = { x: 0, y: 0, w: 0 }; this.th0 = this.th; this.fits = free; return free;
  }
  centre() { const c = Math.cos(this.th), s = Math.sin(this.th); const ox = (this.foot[0] + this.foot[2]) / 2 - this.cx, oy = (this.foot[1] + this.foot[3]) / 2 - this.cy; return { x: this.x + c * ox - s * oy, y: this.y + s * ox + c * oy, yaw: ((this.th + Math.atan2(this.D.fwd.y, this.D.fwd.x)) * 180) / Math.PI }; }
  base(M = new THREE.Matrix4()) { const c = Math.cos(this.th), s = Math.sin(this.th); return M.set(c, -s, 0, this.x - c * this.cx + s * this.cy, s, c, 0, this.y - s * this.cx - c * this.cy, 0, 0, 1, -this.R.ground, 0, 0, 0, 1); }
  resetBags() { this.bags = this.opts.field && this.opts.bags ? BAG_STARTS.map((b) => ({ id: b.id, color: b.color, x: b.x * M2MM, y: b.y * M2MM, x0: b.x * M2MM, y0: b.y * M2MM })) : []; }
  /** turning since the program started, clockwise positive like VEX */
  get rotation() { return (-(this.th - this.th0) * 180) / Math.PI; }

  // ---- one 10 ms step ----
  tick() {
    const dt = DT; this.stepMotors(dt);
    const w = this.motors.map((m) => m.w); const tw = [0, 0, 0]; for (let i = 0; i < 3; i++) for (let m = 0; m < this.nm; m++) tw[i] += this.T[i][m] * w[m];
    const x0 = this.x, y0 = this.y, th0 = this.th; const a = this.th + (tw[2] * dt) / 2, c = Math.cos(a), s = Math.sin(a);
    this.x += (c * tw[0] - s * tw[1]) * dt; this.y += (s * tw[0] + c * tw[1]) * dt; this.th += tw[2] * dt;
    const moved = Math.abs(tw[0]) + Math.abs(tw[1]) + Math.abs(tw[2]) * 100 > 1e-6;
    let hit = null; if (moved || this.swung) {
      let left = true; for (let i = 0; i < 10; i++) { const h = this.resolve(true); if (!h || h.d < 0.1) { left = false; hit = hit || h; break; } hit = hit || h; }
      if (left && this.clean) { this.x = x0; this.y = y0; this.th = th0; } else this.clean = !left; this.swung = false; // wedged between two things: stay put
    } else hit = this.touching;
    this.touching = hit;
    // what the robot really did, in its own frame
    const dx = this.x - x0, dy = this.y - y0; const act = [(c * dx + s * dy) / dt, (-s * dx + c * dy) / dt, (this.th - th0) / dt]; this.vel = { x: dx / dt, y: dy / dt, w: act[2] };
    for (const m of this.motors) {
      let k = 1;
      if (hit && moved && this.driveMotors.has(m.i) && Math.abs(m.w) > 1e-6) {
        let want = 0, got = 0; for (const q of this.wheels) { const s0 = q.w.k[m.i] * m.w; if (!s0) continue; want += Math.abs(s0); got += Math.sign(s0) * (q.roll[0] * act[0] + q.roll[1] * act[1] + q.roll[2] * act[2] * this.SC); }
        const r = clamp(got / want, 0, 1); m.load = 1 - r; k = this.slips ? 1 : r;
      } else m.load = 0;
      m.real = m.w * k; if (k < 1) m.w *= Math.max(k, 0.02);
      m.stalledFor = m.load > 0.6 && m.cmd ? m.stalledFor + dt : 0;
      if (m.stalledFor > 0.35) this.note('push', `The robot is pushing against ${hit?.name || 'something'}. ` + (this.slips ? 'Its wheels are spinning in place, so the distance the motors measure is wrong from here.' : 'Its motors have stalled, so a "drive for" can wait here forever. drivetrain.set_timeout(3, SECONDS) makes it give up.'));
    }
    // motors that turn each other stay in step, also when only one of them is held up
    if (this.model.mech.simple.length) { const real = this.model.settle(this.motors.map((m) => m.real), this.motors.map(() => 1)); this.motors.forEach((m, i) => { m.real = real[i]; }); }
    for (const m of this.motors) m.ang += m.real * dt;
    for (const q of this.wheels) if (!q.w.driven) q.spin += ((q.roll[0] * act[0] + q.roll[1] * act[1] + q.roll[2] * act[2] * this.SC) / q.w.r) * dt; else q.spin = 0;
    if (this.bags.length) this.moveBags(); this.t += dt; this.n = (this.n || 0) + 1;
    if (this.n % 2 === 0) this.poseParts();
  }

  stepMotors(dt) {
    for (const g of this.R.coupling) {
      let want = 0, n = 0, pos = false, neg = false, brake = false, hold = null, locked = null; const S = this.motors[g[0].m].w / g[0].k;
      for (const { m, k } of g) {
        const o = this.motors[m]; if (this.locked.has(m)) locked = m; const c = o.cmd;
        if (c) {
          let v = c.v; // rad/s of this motor
          if (c.type === 'pos') {
            const e = c.target - o.ang;
            if (c.until != null && this.t >= c.until) { this.finish(o, true); brake = true; continue; }
            if (Math.abs(e) < 0.006 && Math.abs(o.w) < 0.6) { this.finish(o); brake = true; continue; }
            v = Math.sign(e) * Math.min(Math.abs(c.v), Math.sqrt(2 * 0.7 * BRAKE * Math.abs(e)), Math.abs(e) * 22 + 0.05);
          }
          if (o.blocked && Math.sign(v) === o.blocked) { v = 0; } else if (v) o.blocked = 0;
          const u = v / k; want += u; n++; if (u > 1e-3) pos = true; if (u < -1e-3) neg = true;
        } else if (o.stop === 'HOLD') hold = m; else if (o.stop === 'BRAKE') brake = true;
      }
      let target = n ? want / n : 0;
      if (n && locked != null) { target = 0; this.note('lock' + locked, `${this.nameOf(locked)} can't turn: ${this.locked.get(locked)}.`); }
      else if (pos && neg) { target = 0; const roles = new Set(g.map((q) => this.D.motors[q.m]?.role));
        if (roles.has('left') && roles.has('right')) this.note('fight-drive', "This robot can't turn: its left and right wheels are geared together, so they can only go the same way." + (this.model.stuckDiffs.length ? ' The differential between them is locked, because its two inner bevel gears share a shaft. Take one of the two out.' : ''));
        else this.note('fight' + g[0].m, `${g.map((q) => this.nameOf(q.m)).join(' and ')} are geared together but were told to turn against each other, so nothing moves. Reverse one of them.`);
      }
      else if (n && hold != null && Math.abs(target) > 1e-3) { target = 0; this.note('hold' + hold, `${this.nameOf(hold)} is holding still (HOLD) while a motor geared to it tries to turn. Move them together as a motor group.`); }
      const rate = Math.abs(target) > Math.abs(S) && target * S >= 0 ? ACC : n || brake || hold != null ? BRAKE : COAST; const kmax = Math.max(...g.map((q) => Math.abs(q.k))); const lim = (rate * dt) / kmax;
      const next = S + clamp(target - S, -lim, lim); for (const { m, k } of g) this.motors[m].w = clamp(next * k, -MAX_W * 1.001 * kmax, MAX_W * 1.001 * kmax);
    }
    // three or more motors on one differential: their speeds have to add up; one that isn't told to run goes along
    if (this.model.mixed.length) {
      const w = this.model.settle(this.motors.map((o) => o.w), this.motors.map((o) => (o.cmd ? 1 : o.stop === 'HOLD' ? 0.5 : o.stop === 'BRAKE' ? 0.05 : 0.001))); this.motors.forEach((o, m) => { o.w = w[m]; });
      for (const x of this.model.mixed) { const idle = x.motors.filter((m) => !this.motors[m].cmd && Math.abs(this.motors[m].w) > 0.5); if (idle.length && idle.length < x.motors.length) this.note('mixed' + idle[0], `${this.nameOf(idle[0])} shares a differential with ${x.motors.filter((m) => m !== idle[0]).map((m) => this.nameOf(m)).join(' and ')}, so it is dragged along. Run it with them for full power.`, 'info'); }
    }
  }
  finish(o, timedOut) { const c = o.cmd; if (!c) return; c.done = true; c.timedOut = !!timedOut; o.cmd = null; if (!timedOut) return; const wheels = this.D.motors[o.i]?.role; this.note(wheels ? 'timeout-drive' : 'timeout' + o.i, `${wheels ? 'The drivetrain' : this.nameOf(o.i)} hit its time limit before it got where it was told to go.`, 'info'); }
  /** v in rad/s of the motor itself. */
  spin(m, v) { const o = this.motors[m]; if (o.cmd) o.cmd.done = true; o.cmd = { type: 'vel', v, done: false }; return o.cmd; }
  goTo(m, target, v, timeout) { const o = this.motors[m]; if (o.cmd) o.cmd.done = true; o.cmd = { type: 'pos', target, v: Math.max(0.2, Math.abs(v)), done: false, until: timeout ? this.t + timeout : null }; return o.cmd; }
  halt(m, mode) { const o = this.motors[m]; if (o.cmd) o.cmd.done = true; o.cmd = null; if (mode) o.stop = mode; }

  // ---- arms, gears, chains ----
  poseParts() {
    const ang = Float64Array.from(this.motors, (m) => m.ang); let same = this.mats.size > 0; for (let m = 0; m < this.nm && same; m++) if (Math.abs(ang[m] - this.good[m]) > 1e-9) same = false; if (same) return;
    const res = this.model.advance(this.good, ang);
    for (const m of res.blocked) { // an arm or linkage can't go further: stop the motors that push it there
      const o = this.motors[m]; o.blocked = Math.sign(ang[m] - res.angles[m]) || Math.sign(o.w); o.ang = res.angles[m]; o.w = 0; this.note('end' + m, `${this.nameOf(m)} reached the end of its travel: what it drives can't go any further that way.`);
    }
    this.good = res.angles;
    this.mats = res.mats; const v = V(); const ground = this.R.ground;
    for (const q of this.pieces) if (q.swing) { const M = this.mats.get(q.cid); if (!M) continue; this.shape(q, q.corners.map((c) => v.copy(c).applyMatrix4(M).clone())); q.z0 -= ground; q.z1 -= ground; this.swung = true; }
  }
  /** Extra turning for wheels no motor drives: Map(cluster -> Matrix4). */
  freeWheels() { for (const q of this.wheels) if (!q.w.driven && !this.model.moving.has(q.w.cid) && q.w.cid !== this.frame && q.spin) this.free.set(q.w.cid, new THREE.Matrix4().makeTranslation(q.w.c.x, q.w.c.y, q.w.c.z).multiply(new THREE.Matrix4().makeRotationAxis(q.w.a, q.spin)).multiply(new THREE.Matrix4().makeTranslation(-q.w.c.x, -q.w.c.y, -q.w.c.z))); return this.free; }

  // ---- bumping into things ----
  resolve(rotate) {
    const near = []; const rr = this.radius + 150; for (const o of this.solids) if (Math.hypot(o.x - this.x, o.y - this.y) < o.R + rr) near.push(o); if (!near.length) return null;
    const c = Math.cos(this.th), s = Math.sin(this.th); let worst = null;
    for (const q of this.pieces) {
      let W = null;
      for (const o of near) {
        if (q.z1 <= o.z0 + 0.5 || q.z0 >= o.z1 - 0.5) continue;
        W ||= q.poly.map(([x, y]) => [this.x + c * (x - this.cx) - s * (y - this.cy), this.y + s * (x - this.cx) + c * (y - this.cy)]);
        let h; if (o.poly) h = polyPoly(W, o.poly); else { h = circlePoly(o.x, o.y, o.r, W); if (h) { h.nx = -h.nx; h.ny = -h.ny; } }
        if (h && h.d > 0.05 && (!worst || h.d > worst.d)) { worst = h; worst.name = o.name; worst.wall = o.wall; }
      }
    }
    if (!worst) return null;
    const rx = worst.cx - this.x, ry = worst.cy - this.y; const k = rotate ? rx * worst.ny - ry * worst.nx : 0; const f = worst.d / (1 + (k * k) / this.gyr2); this.x += worst.nx * f; this.y += worst.ny * f; this.th += clamp((k * f) / this.gyr2, -0.05, 0.05);
    return worst;
  }
  moveBags() {
    const c = Math.cos(this.th), s = Math.sin(this.th); let any = false;
    for (const b of this.bags) {
      if (Math.hypot(b.x - this.x, b.y - this.y) > this.radius + BAG_R) continue;
      const lx = c * (b.x - this.x) + s * (b.y - this.y) + this.cx, ly = -s * (b.x - this.x) + c * (b.y - this.y) + this.cy; let best = null;
      for (const q of this.pieces) { if (q.z0 >= BAG_H - 3) continue; const h = circlePoly(lx, ly, BAG_R, q.poly); if (h && (!best || h.d > best.d)) best = h; }
      if (best && best.d > 0.2) { const d = Math.min(best.d, 12); b.x += (c * best.nx - s * best.ny) * d; b.y += (s * best.nx + c * best.ny) * d; b.moved = any = true; }
    }
    if (!any) return;
    for (let i = 0; i < 2; i++) for (const b of this.bags) {
      for (const o of this.bags) if (o !== b) { const dx = b.x - o.x, dy = b.y - o.y, d = Math.hypot(dx, dy); if (d < 2 * BAG_R - 1 && d > 1e-6 && (b.moved || o.moved)) { const p = (2 * BAG_R - 1 - d) / 2; b.x += (dx / d) * p; b.y += (dy / d) * p; o.x -= (dx / d) * p; o.y -= (dy / d) * p; b.moved = o.moved = true; } }
      if (b.moved) for (const o of this.solids) { if (o.z0 >= BAG_H) continue; if (Math.hypot(o.x - b.x, o.y - b.y) > o.R + BAG_R) continue; const h = o.poly ? circlePoly(b.x, b.y, BAG_R, o.poly) : (() => { const dx = b.x - o.x, dy = b.y - o.y, d = Math.hypot(dx, dy) || 1; return d < o.r + BAG_R ? { d: o.r + BAG_R - d, nx: dx / d, ny: dy / d } : null; })(); if (h) { b.x += h.nx * h.d; b.y += h.ny * h.d; } }
    }
  }

  // ---- what the sensors see ----
  /** The sensor's face: a point and a direction in the world. */
  eye(s, off = 0, side = 0) {
    const part = this.model.parts.find((p) => p.uid === s.uid); const M = this.base(); const C = this.mats.get(s.cid); if (C) M.multiply(C); M.multiply(new THREE.Matrix4().fromArray(part.m));
    const a = off ? new THREE.Vector3(Math.sin(off), Math.cos(off), 0) : V(0, 1, 0); return { p: s.p.clone().add(V(side * s.half.x, 0, 0)).applyMatrix4(M), d: a.transformDirection(M) };
  }
  /** The nearest thing along a ray: { t, color, name } or null. */
  cast(p, d, max) {
    let best = null; const hit = (t, color, name) => { if (t >= 0 && t <= max && (!best || t < best.t)) best = { t, color, name }; };
    if (d.z < -1e-6) hit(-p.z / d.z, 'FLOOR', 'the floor');
    const test = (o) => {
      let t0 = 0, t1 = max;
      if (Math.abs(d.z) < 1e-9) { if (p.z < o.z0 || p.z > o.z1) return; } else { const a = (o.z0 - p.z) / d.z, b = (o.z1 - p.z) / d.z; t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b)); }
      if (o.poly) for (let i = 0; i < o.poly.length; i++) { const a = o.poly[i], b = o.poly[(i + 1) % o.poly.length]; const nx = b[1] - a[1], ny = a[0] - b[0]; const den = nx * d.x + ny * d.y, num = nx * (a[0] - p.x) + ny * (a[1] - p.y); if (Math.abs(den) < 1e-9) { if (num < 0) return; } else if (den < 0) t0 = Math.max(t0, num / den); else t1 = Math.min(t1, num / den); }
      else { const ox = p.x - o.x, oy = p.y - o.y; const A = d.x * d.x + d.y * d.y, B = ox * d.x + oy * d.y, C = ox * ox + oy * oy - o.r * o.r; if (A < 1e-9) { if (C > 0) return; } else { const D = B * B - A * C; if (D < 0) return; const q = Math.sqrt(D); t0 = Math.max(t0, (-B - q) / A); t1 = Math.min(t1, (-B + q) / A); } }
      if (t0 <= t1) hit(t0, o.color, o.name);
    };
    for (const o of this.solids) test(o); for (const b of this.bags) test({ x: b.x, y: b.y, r: BAG_R, z0: 0, z1: BAG_H, color: b.color.toUpperCase(), name: `a ${b.color} bean bag` });
    return best;
  }
  /** Distance in mm to the nearest thing in the sensor's narrow cone, or null. */
  distance(s, max) { let best = null; for (const a of [-0.07, 0, 0.07]) { const { p, d } = this.eye(s, a); const h = this.cast(p, d, max); if (h && (!best || h.t < best.t)) best = h; } return best; }
  bumped(s) { for (const k of [-0.8, 0, 0.8]) { const { p, d } = this.eye(s, 0, k); p.addScaledVector(d, -6); const h = this.cast(p, d, 9); if (h && h.name !== 'the floor') return true; } return false; }
}

function inv3(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m; const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g; const det = a * A + b * B + c * C || 1e-30;
  return [[A, c * h - b * i, b * f - c * e], [B, a * i - c * g, c * d - a * f], [C, b * g - a * h, a * e - b * d]].map((r) => r.map((x) => x / det));
}
