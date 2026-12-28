// Make the library's starter models (library/s-*.json): small mechanisms laid out by numbers, so every hole lines up.
//   node tools/make-starters.mjs
// Drawn from the side: u to the right, v up, in hole pitches; layers go across, one per beam thickness (half a pitch).
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), P = 12.7, L = 6.35, rad = Math.PI / 180;
const B1 = { 3: '002', 4: '003', 5: '004', 6: '005', 7: '006', 8: '007', 9: '008', 10: '009', 11: '010', 12: '011', 13: '012', 14: '013', 16: '014' }, B2 = { 4: '019', 5: '020', 6: '021', 7: '022', 8: '023', 10: '025', 12: '026', 14: '027', 16: '028', 18: '029' };
const GEAR = { 12: '213', 36: '214', 48: '228', 60: '215' }, SHAFT = { 2: '117', 3: '119', 4: '120', 5: '121', 6: '122', 12: '263' }, STAND = { 0.5: '064', 1: '065', 1.5: '066', 2: '067', 3: '069', 8: '1061' };
const BLACK = 'black', BLUE = 'blue', RED = 'red', ORANGE = 'orange', GREEN = 'green';

function model() {
  const parts = [], folders = []; let folder = null, n = 0, side = 1, tag = null;
  const mul = (a, b) => a.map((r) => b[0].map((_, j) => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]));
  const rz = (d) => [[Math.cos(d * rad), -Math.sin(d * rad), 0], [Math.sin(d * rad), Math.cos(d * rad), 0], [0, 0, 1]], rx = (d) => [[1, 0, 0], [0, Math.cos(d * rad), -Math.sin(d * rad)], [0, Math.sin(d * rad), Math.cos(d * rad)]];
  const OUT = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];   // u → y, v → z, across → x
  /** Put the point `at` (mm, in the part's own frame) at (u, v, layer), turned by `ang` about the axis across. */
  function put(type, u, v, layer, { ang = 0, base = null, at = [0, 0, 0], color = null } = {}) {
    if (side < 0) layer = -layer;   // the other side of a robot: everything turned over about the direction it drives in
    const R = side < 0 ? mul(rx(180), mul(rz(-ang), base || rz(0))) : mul(rz(ang), base || rz(0)), t = R.map((r, i) => [u * P, v * P, layer * L][i] - (r[0] * at[0] + r[1] * at[1] + r[2] * at[2])), W = mul(OUT, R), w = OUT.map((r) => r[0] * t[0] + r[1] * t[1] + r[2] * t[2]);
    const m = [W[0][0], W[1][0], W[2][0], 0, W[0][1], W[1][1], W[2][1], 0, W[0][2], W[1][2], W[2][2], 0, w[0], w[1], w[2], 1].map((x) => +x.toFixed(5) + 0);
    parts.push({ uid: 'p' + ++n, type: type.includes('-') ? type : '228-2500-' + type, m, color, folder, hidden: false, locked: false }); if (tag) tags.set(parts.at(-1).uid, tag); return parts.at(-1).uid;
  }
  const tags = new Map(), M = {
    parts, folders, put, tags, side: (s) => { side = s; }, tag: (t) => { tag = t; }, module: (name) => { folder = 'f' + (folders.length + 1); folders.push({ uid: folder, name, parent: null, hidden: false, open: false }); },
    beam: (len, u, v, layer, o) => put(B1[len], u, v, layer, o), wide: (len, u, v, layer, o) => put(B2[len], u, v, layer, o),
    pin: (u, v, layer, o) => put('060', u, v, layer, o), longPin: (u, v, layer, o) => put('061', u, v, layer, { base: rx(180), ...o }),   // 061: one layer below `layer`, two above
    gear: (teeth, u, v, layer, o) => put(GEAR[teeth], u, v, layer, o), shaft: (len, u, v, layer, ang = 0) => put(SHAFT[len], u, v, layer, { ang }),
    collar: (u, v, layer, ang = 0) => put('143', u, v, layer, { base: rx(90), at: [4.1, 6.3, 8.1], ang }), space: (u, v, layer) => { put('114', u, v, layer - 0.25); put('114', u, v, layer + 0.25); },
    snap: (u, v, face) => put('091', u, v, face, { base: rx(180) }),   // locks into a motor: one beam, then a gear
    standoff: (len, u, v, layer) => put(STAND[len], u, v, layer - 0.5),   // its body ends where layer `layer` begins
    motor: (u, v, face, ang = 0) => { put('228-2560', u, v, face - 0.5, { base: rx(90), at: [-9.525, -3.175, 0], ang }); for (const [a, b] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) M.pin(u + a, v + b, face); },
    on: (o, ang, r) => [o[0] + r * Math.cos(ang * rad), o[1] + r * Math.sin(ang * rad)],
  };
  return M;
}

// The outer holes of a 60T gear are 30°, 90°, 150°… round from its own x axis, never at 0°. So a gear with an arm pinned across
// it is turned 90° from the arm (15 teeth, so it still meshes).
function fourBar() {
  const m = model(), low = [0, 7], high = [0, 10], lift = 153, len = 9;   // on this side, a motor running forward raises it
  m.module('Stand'); for (const s of [0, 3]) { m.wide(12, 0, 6, s, { ang: 90 }); m.wide(16, 0, 1, s ? 4 : -1, { color: BLACK }); for (const u of [-0.5, 0.5]) for (const v of [0.5, 1.5]) m.pin(u, v, s ? 3.5 : -0.5); }
  for (const [u, v] of [[-0.5, 11.5], [-0.5, 2.5], [0.5, 2.5]]) m.standoff(1, u, v, 3); for (const u of [-7.5, 7.5]) for (const v of [0.5, 1.5]) m.standoff(2, u, v, 4);
  m.module('Drive'); m.motor(0, 4, -0.5, 180); m.shaft(3, 0, 4, 1.5); m.gear(12, 0, 4, 1); m.collar(0, 4, 2);
  m.gear(60, ...low, 1, { ang: lift + 90 }); m.shaft(3, ...low, 1.5, lift); m.collar(...low, -1, lift); m.collar(...low, 4, lift);
  m.module('Lift arms'); m.beam(12, ...m.on(low, lift, 3.5), 2, { ang: lift, color: BLUE }); for (const r of [-2, 2]) m.pin(...m.on(low, lift, r), 1.5);
  m.beam(10, ...m.on(high, lift, 4.5), 2, { ang: lift, color: BLUE }); m.shaft(3, ...high, 1.5); m.space(...high, 1); m.collar(...high, -1); m.collar(...high, 4);
  const a = m.on(low, lift, len), b = m.on(high, lift, len);
  m.module('Fork'); for (const s of [1, 3]) { m.wide(7, a[0], a[1] + 0.5, s, { ang: 90, color: ORANGE }); for (const e of [a, b]) m.pin(...e, (s + 2) / 2); }
  m.beam(10, a[0] - 4, a[1] - 2.5, 2); for (const s of [1.5, 2.5]) for (const u of [-0.5, 0.5]) m.pin(a[0] + u, a[1] - 2.5, s);
  return m;
}
function claw() {
  const m = model(), A = [-2, 0], B = [2, 0], open = { a: 24.375, b: -28.125 };
  m.module('Frame'); for (const s of [0, 4]) m.wide(10, 0, 0, s, { color: BLACK }); for (const u of [-4.5, 4.5]) for (const v of [-0.5, 0.5]) m.standoff(1.5, u, v, 4);
  m.module('Drive'); m.motor(...A, -0.5, 180);
  for (const [o, g, side] of [[A, open.a, 1], [B, open.b, -1]]) {
    if (side < 0) { m.module('Right finger'); m.collar(...o, -1, g); } else m.module('Left finger');
    m.shaft(3, ...o, 1.5, g); m.collar(...o, 3, g); m.gear(48, ...o, 1, { ang: g });
    const c = Math.cos(g * rad), s = Math.sin(g * rad), at = (x, y) => [o[0] + x * c - y * s, o[1] + x * s + y * c];
    m.wide(8, ...at(0, 3), 2, { ang: g + 90, color: RED }); for (const [x, y] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) m.pin(...at(x, y), 1.5);
    for (const y of [5.5, 6.5]) { m.beam(3, ...at(side * 0.5, y), 3, { ang: g }); for (const x of [-0.5, 0.5]) m.pin(...at(x, y), 2.5); }
  }
  return m;
}
function gearbox() {
  const m = model(), t1 = 3, t2 = 3 - 0.6;   // half a tooth on from the gear before, so the teeth sit in the gaps. The second pinion is turned 3° with its shaft, which is 0.6° on the big gear
  m.module('Frame'); for (const s of [0, 3]) m.wide(12, 4, 0, s, { color: BLACK }); for (const u of [-1.5, 9.5]) for (const v of [-0.5, 0.5]) m.standoff(1, u, v, 3);
  m.module('First stage, 5 to 1'); m.motor(0, 0, -0.5, 180); m.shaft(3, 0, 0, 1.5); m.gear(12, 0, 0, 1); m.collar(0, 0, 2);
  m.gear(60, 3, 0, 1, { ang: t1 }); m.shaft(3, 3, 0, 1.5, t1); m.collar(3, 0, -1, t1); m.collar(3, 0, 4, t1);
  m.module('Second stage, 5 to 1'); m.gear(12, 3, 0, 2, { ang: t1 }); m.gear(60, 6, 0, 2, { ang: t2 }); m.space(6, 0, 1); m.shaft(5, 6, 0, 3, t2); m.collar(6, 0, -1, t2); m.collar(6, 0, 4, t2);
  m.module('Winch drum'); m.put('208', 6, 0, 5, { ang: t2 }); m.put('210', 6, 0, 6, { ang: t2 });
  return m;
}
function crank() {
  const m = model(), O = [0, 0], G = [5, 0], r = 1, c = 6, k = 3, a = 60;
  const p = m.on(O, a, r), d = Math.hypot(G[0] - p[0], G[1] - p[1]), base = Math.atan2(G[1] - p[1], G[0] - p[0]), t = base + Math.acos((d * d + c * c - k * k) / (2 * d * c)), q = [p[0] + c * Math.cos(t), p[1] + c * Math.sin(t)], w = Math.atan2(q[1] - G[1], q[0] - G[0]) / rad;
  m.module('Base'); for (const l of [0, 2]) m.wide(12, 2, 0, l, { color: BLACK }); for (const u of [-3.5, 7.5]) for (const v of [-0.5, 0.5]) m.standoff(0.5, u, v, 2); m.motor(...O, -0.5, 180);
  m.module('Crank'); m.shaft(3, ...O, 0.5, a); m.collar(...O, 1, a); m.gear(36, ...O, 3, { ang: a });
  m.module('Linkage'); m.pin(...p, 3.5); m.beam(8, ...m.on(p, t / rad, 2.5), 4, { ang: t / rad, color: BLUE }); m.pin(...q, 3.5);
  m.beam(12, ...m.on(G, w, 4.5), 3, { ang: w, color: ORANGE }); m.shaft(3, ...G, 1.5); m.collar(...G, -1); m.collar(...G, 4);
  return m;
}
function scissor() {
  const m = model(), A = [-2, 0], B = [2, 0], th = 50, lean = 1.875, len = 9, h = 6, a = th + lean, b = 180 - th + lean;
  m.module('Base'); for (const s of [0, 4]) m.wide(12, 0, 0, s, { color: BLACK }); for (const u of [-5.5, 5.5]) for (const v of [-0.5, 0.5]) m.standoff(1.5, u, v, 4); m.motor(...A, -0.5, 180);
  m.module('Bottom arms'); const tip = {};
  for (const [o, g, s] of [[A, a, 2], [B, b, 3]]) {
    const turn = s === 2 ? a : b; m.shaft(4, ...o, 2.5, turn); if (s === 2) m.collar(...o, 3, turn); else { m.collar(...o, 5, turn); m.collar(...o, -1, turn); } m.gear(48, ...o, 1, { ang: turn });
    m.beam(11, ...m.on(o, g, 4), s, { ang: g, color: s === 2 ? BLUE : GREEN }); if (s === 2) for (const r of [-1, 1]) m.pin(...m.on(o, g, r), 1.5); else { m.beam(3, ...o, 2, { ang: g, color: GREEN }); for (const r of [-1, 1]) m.longPin(...m.on(o, g, r), 1.5); }
    tip[s] = m.on(o, g, len);
  }
  // each stage: two crossed beams from the last stage's ends, pinned in the middle, swapping layers every time
  let right = { p: tip[2], s: 2 }, left = { p: tip[3], s: 3 };
  for (let i = 0; i < 2; i++) {
    m.module('Stage ' + (i + 2)); const dx = right.p[0] - left.p[0], dy = right.p[1] - left.p[1], D = Math.hypot(dx, dy), tilt = Math.atan2(dy, dx) / rad, f = Math.acos(D / 2 / h) / rad;
    const mid = [(right.p[0] + left.p[0]) / 2 - Math.sin(tilt * rad) * h * Math.sin(f * rad), (right.p[1] + left.p[1]) / 2 + Math.cos(tilt * rad) * h * Math.sin(f * rad)], sr = 5 - right.s, sl = 5 - left.s;
    m.beam(13, ...mid, sr, { ang: tilt + 180 - f, color: BLUE }); m.beam(13, ...mid, sl, { ang: tilt + f, color: GREEN }); m.pin(...right.p, 2.5); m.pin(...left.p, 2.5); m.pin(...mid, 2.5);
    left = { p: m.on(mid, tilt + 180 - f, h), s: sr }; right = { p: m.on(mid, tilt + f, h), s: sl };
  }
  return m;
}

/** The robot on the homepage: four big wheels, a geared four-bar lift on both sides, and a long pen that draws in the sand.
 *  Layers count from the middle. The tags say how each part moves, for tools/film-robot.mjs. */
export const BEACH = { wheels: 5, pivots: [[-3, 7], [-3, 10]], motor: [-3, 4], arm: 9, lift: 27, pen: 4.5 };
export function beach() {
  const m = model(), { pivots: [low, high], motor, arm, lift } = BEACH, both = (f) => { for (const s of [1, -1]) { m.side(s); f(s); } m.side(1); m.tag(null); };
  const a = m.on(low, lift, arm), b = m.on(high, lift, arm), mid = (a[1] + b[1]) / 2, SQUARE = [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]];
  m.module('Drivetrain'); both((s) => {
    m.wide(18, 0, 0, 8.5, { color: BLUE }); m.wide(18, 0, 0, 10.5, { color: BLUE }); for (const u of [-8.5, 8.5]) for (const v of [-0.5, 0.5]) m.standoff(0.5, u, v, 10.5);
    m.motor(0, 0, 8); m.tag('middle'); m.snap(0, 0, 8); m.gear(60, 0, 0, 9.5, { color: RED }); m.tag(null);
    for (const u of [-5, 5]) { m.tag(u > 0 ? 'front' : 'back'); m.shaft(5, u, 0, 11, 3); m.collar(u, 0, 7.5, 3); m.gear(60, u, 0, 9.5, { ang: 3, color: 'yellow' }); m.put('114', u, 0, 11.25, { ang: 3 }); m.put('211', u, 0, 12, { ang: 3 }); m.put('212', u, 0, 12 + 6.3 / L, { ang: 3 }); m.collar(u, 0, 15, 3); m.tag(null); }
  }); for (const u of [-7.5, 7.5]) for (const v of [-0.5, 0.5]) m.standoff(8, u, v, 8.5);
  m.module('Brain'); m.put('228-2540', 3, 2.5, 0, { at: [0, -6.2, 0] });
  both(() => { m.beam(11, 1.5, 2.5, 6.5); for (const u of [-0.5, 1.5, 4.5, 5.5]) m.pin(u, 2.5, 6); for (const u of [3.5, 6.5]) { m.beam(3, u, 1.5, 7.5, { ang: 90 }); m.pin(u, 0.5, 8); m.pin(u, 2.5, 7); } });
  m.module('Towers'); both(() => { m.wide(12, low[0], 5, 7.5, { ang: 90 }); for (const [x, y] of SQUARE) m.pin(low[0] + x, y, 8); for (const x of [-0.5, 0.5]) m.pin(low[0] + x, 2.5, 7); });
  m.module('Lift'); m.side(-1); m.motor(...motor, 7, 180); m.tag('pinion'); m.snap(...motor, 7); m.gear(12, ...motor, 8.5, { color: RED }); m.side(1);   // on this side, running forward raises the lift
  m.tag('low'); m.shaft(12, ...low, 0, lift); m.tag('high'); m.shaft(12, ...high, 0);
  both(() => {
    m.tag('low'); m.gear(60, ...low, 8.5, { ang: lift + 90, color: 'yellow' }); m.beam(12, ...m.on(low, lift, 3.5), 9.5, { ang: lift }); for (const r of [-2, 2]) m.pin(...m.on(low, lift, r), 9); m.collar(...low, 10.5, lift); m.collar(...low, 6.5, lift);
    m.tag('high'); m.beam(10, ...m.on(high, lift, 4.5), 9.5, { ang: lift }); m.space(...high, 8.5); m.collar(...high, 10.5); m.collar(...high, 6.5);
    m.tag('fork'); m.wide(5, a[0], mid, 8.5, { ang: 90, color: RED }); m.beam(4, a[0], mid, 10.5, { ang: 90, color: RED }); for (const e of [a, b]) { m.pin(...e, 9); m.pin(...e, 10); }
  });
  m.module('Pen'); both(() => {
    m.tag('fork'); m.wide(6, a[0] + 2, mid + 0.5, 7.5, { color: BLUE }); for (const x of [-0.5, 0.5]) for (const y of [0, 1]) m.pin(a[0] + x, mid + y, 8);
    for (const y of [0, 1]) m.standoff(3, a[0] + BEACH.pen, mid + y, 7.5); m.beam(10, a[0] + BEACH.pen, mid - 3.5, 0.5, { ang: 90, color: 'yellow' });
  }); m.tag('fork'); for (const y of [-1, -3, -5, -7]) m.pin(a[0] + BEACH.pen, mid + y, 0); m.tag(null);
  return m;
}

// The last number lifts a model so its lowest gear or wheel stands on the floor.
const LIST = [
  ['s-beach-robot', 'Beach robot', 'drivetrain', 'The one from the homepage: four-wheel drive, a lift geared 5 to 1 on both sides, and a long pen. Run its motors, then make it yours.', beach, 39.8],
  ['s-omni-drivetrain', 'Geared omni drivetrain', 'drivetrain', 'Four omni wheels, two motors. The big gear between the wheels turns front and back together.', null],
  ['s-four-bar-lift', 'Four-bar lift', 'lift', 'The fork stays level all the way up because its two arms are the same length. Geared 5 to 1, so one motor can hold it.', fourBar],
  ['s-gear-claw', 'Geared claw', 'claw', 'One motor, two meshed gears: the fingers always open and close together.', claw, 26.5],
  ['s-gearbox', '25 to 1 gearbox', 'gears', 'Two 5 to 1 stages in one narrow frame. The drum turns once for every 25 turns of the motor.', gearbox, 32.85],
  ['s-crank-rocker', 'Crank and rocker', 'other', 'A motor that never changes direction swings the long arm back and forth. Change the lengths and watch the swing change.', crank, 20.15],
  ['s-scissor-lift', 'Scissor lift', 'lift', 'Two gears spread the bottom arms, and every stage above follows. Try adding another one.', scissor, 26.5],
];
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.join(root, 'library'); fs.mkdirSync(out, { recursive: true }); const index = [];
  for (const [id, title, cat, about, make, up = 0] of LIST) {
    let d; if (make) { const m = make(); for (const p of m.parts) p.m[14] = +(p.m[14] + up).toFixed(5); d = { parts: m.parts, folders: m.folders }; } else { const f = path.join(root, 'film/assets/hero-robot.iqcad'); if (fs.existsSync(f)) { const h = JSON.parse(fs.readFileSync(f, 'utf8')); d = { parts: h.parts, folders: h.folders, ...(h.bands ? { bands: h.bands } : {}) }; } else d = JSON.parse(fs.readFileSync(path.join(out, id + '.json'), 'utf8')); }
    fs.writeFileSync(path.join(out, id + '.json'), JSON.stringify({ format: 'viqcad', version: 1, name: title, meta: {}, parts: d.parts, folders: d.folders, bands: d.bands || [], comments: [] })); index.push({ id, title, cat, about, parts: d.parts.length });
  }
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index, null, 1)); console.log(index.map((m) => `${m.id}: ${m.parts} parts`).join('\n'));
}
