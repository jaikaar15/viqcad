// Reads a robot for Code mode: which wheels touch the ground and which motors turn them (so the drivetrain sets itself
// up), which motors are geared together, which sensors there are and where they point. Also owns the saved port setup
// (doc.code) and writes the Python that sets the devices up.
import * as THREE from 'three';
import { doc } from '../doc.js';
import { getDefSync, byId } from '../library.js';
import { analyze, partName } from '../feat-motion-kin.js';
import { uid as newId } from '../util.js';
import { isName } from './python.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
export const PORTS = 12;
// CAD part -> what it can be in a program (the first one is the default), and its everyday name.
// The library's sensors are the 1st generation shapes; most teams code a 2nd generation Brain, so both are offered.
export const SENSORS = {
  '228-3011': { kinds: ['Distance', 'Sonar'], name: 'distance' },
  '228-3012': { kinds: ['Optical', 'ColorSensor'], name: 'optical' },
  '228-3010': { kinds: ['Touchled'], name: 'touchled' },
  '228-2677': { kinds: ['Bumper'], name: 'bumper' },
  '228-3014': { kinds: ['Gyro'], name: 'gyro' },
};
export const KIND_LABEL = { Motor: 'Smart Motor', Distance: 'Distance Sensor (2nd gen)', Sonar: 'Distance Sensor (1st gen)', Optical: 'Optical Sensor (2nd gen)', ColorSensor: 'Color Sensor (1st gen)', Touchled: 'Touch LED', Bumper: 'Bumper Switch', Gyro: 'Gyro Sensor (1st gen)' };
const RESERVED = new Set(['brain', 'brain_inertial', 'drivetrain', 'controller', 'left_drive', 'right_drive', 'print', 'wait', 'math', 'random', 'range', 'len', 'max', 'min', 'abs', 'round', 'int', 'str', 'float', 'list', 'sum', 'remote_control_code_enabled', 'rc_loop']);

const isWheel = (p) => { const e = byId.get(p.type); return e?.cat === 'Wheels' && /Wheel|Tire|Puck/i.test(e.name) && !/Hub(?! \()|Connector|Flywheel|Hexcalator|Wheel Hub/i.test(e.name.replace(/ on \d+ Hub/, '')); };

/** Everything Code mode needs to know about the robot in the document. */
export function readRobot() {
  const model = analyze(); const nm = model.nm;
  // ---- wheels ----
  const found = [];
  for (const p of model.parts) {
    if (!isWheel(p)) continue;
    const def = getDefSync(p.type); const s = def.box.getSize(V()).toArray();
    // the axle is the odd one out of the three sizes
    const k = Math.abs(s[0] - s[1]) <= Math.min(Math.abs(s[1] - s[2]), Math.abs(s[0] - s[2])) ? 2 : Math.abs(s[1] - s[2]) <= Math.abs(s[0] - s[2]) ? 0 : 1;
    const M = new THREE.Matrix4().fromArray(p.m); const c = def.box.getCenter(V()).applyMatrix4(M); const a = V(); a.setComponent(k, 1); a.transformDirection(M);
    if (Math.abs(a.z) > 0.1) continue; // lying flat: not a wheel the robot rolls on
    const r = Math.max(...[0, 1, 2].filter((i) => i !== k).map((i) => s[i])) / 2;
    const name = partName(p); const cid = model.clusterOf(p.uid);
    const twin = found.find((w) => w.cid === cid && w.c.distanceTo(c) < 6);
    if (twin) { twin.r = Math.max(twin.r, r); twin.uids.push(p.uid); continue; }
    found.push({ uids: [p.uid], cid, c, a: a.normalize(), r, omni: /omni/i.test(name), name });
  }
  let ground = Infinity; for (const w of found) ground = Math.min(ground, w.c.z - w.r);
  const wheels = found.filter((w) => w.c.z - w.r < ground + 4);
  if (!wheels.length) { ground = Infinity; const b = new THREE.Box3(); for (const p of model.parts) { b.copy(getDefSync(p.type).box).applyMatrix4(new THREE.Matrix4().fromArray(p.m)); ground = Math.min(ground, b.min.z); } if (!Number.isFinite(ground)) ground = 0; }
  // how far each motor's turning moves the robot at each wheel: a wheel turning at w rolls its centre at w x (r up)
  for (const w of wheels) {
    const om = model.omegaOf.get(w.cid); w.k = new Float64Array(nm); w.roll = V().crossVectors(w.a, V(0, 0, 1)).normalize();
    if (om) for (let m = 0; m < nm; m++) w.k[m] = om[m].dot(w.a) * w.r; // mm of rolling along w.roll per radian of motor
    w.driven = w.k.some((x) => Math.abs(x) > 1e-6);
  }

  // ---- which way is forward: square to the axle most driven wheels share ----
  const driven = wheels.filter((w) => w.driven);
  let axis = null; { let best = 0; for (const w of driven) { const n = driven.filter((o) => Math.abs(o.a.dot(w.a)) > 0.99).length; if (n > best) { best = n; axis = w.a.clone(); } } }
  if (!axis && wheels.length) axis = wheels[0].a.clone();
  let fwd = axis ? V().crossVectors(axis, V(0, 0, 1)).normalize() : V(0, -1, 0);
  // the CAD "Front" view looks at the -Y side, so that side is the front unless the person flips it
  if (fwd.y > 0.01 || (Math.abs(fwd.y) <= 0.01 && fwd.x < 0)) fwd.negate();

  const coupling = couplings(model);
  return { model, nm, wheels, ground, fwd, coupling, sensors: readSensors(model), parts: model.parts.length };
}

/** Motors that turn each other through gears, chains or a shared shaft: groups of {m, k} with speed(m) = k * speed. */
function couplings(model) {
  const nm = model.nm; const link = Array.from({ length: nm }, () => []);
  for (const c of model.constraints) {
    if (c.linkage) continue;
    for (const r of c.rows) {
      const nz = []; for (let m = 0; m < nm; m++) if (Math.abs(r[m]) > c.tol[m]) nz.push(m);
      if (nz.length !== 2) continue; const [a, b] = nz; if (link[a].some((l) => l.to === b)) continue;
      const k = -r[a] / r[b]; link[a].push({ to: b, k }); link[b].push({ to: a, k: 1 / k });
    }
  }
  const seen = new Set(), groups = [];
  for (let m = 0; m < nm; m++) {
    if (seen.has(m)) continue; const g = [{ m, k: 1 }]; seen.add(m);
    for (let i = 0; i < g.length; i++) for (const l of link[g[i].m]) if (!seen.has(l.to)) { seen.add(l.to); g.push({ m: l.to, k: g[i].k * l.k }); }
    groups.push(g);
  }
  return groups;
}

function readSensors(model) {
  const out = [];
  for (const p of model.parts) {
    const s = SENSORS[p.type]; if (!s) continue; const def = getDefSync(p.type);
    const c = def.box.getCenter(V()); c.y = def.box.max.y; // they all look out of their +Y face, away from the pin holes
    out.push({ uid: p.uid, type: p.type, cid: model.clusterOf(p.uid), p: c, half: V((def.box.max.x - def.box.min.x) / 2, 0, (def.box.max.z - def.box.min.z) / 2) });
  }
  return out;
}

// ---------------- the saved setup ----------------
export function ensureCode() {
  if (!doc.code || typeof doc.code !== 'object') doc.code = { v: 1, id: newId('c'), src: null };
  const c = doc.code; c.devices ||= {}; c.controller ||= { mode: 'split', buttons: {} }; c.controller.buttons ||= {}; if (c.front !== -1) c.front = 1; if (c.gyro !== false) c.gyro = true;
  if (typeof c.src !== 'string' && c.src !== null) c.src = null;
  return c;
}

const clean = (s) => { let n = String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24); if (/^\d/.test(n)) n = 'm_' + n; return n; };
/** The folder most of the parts this motor moves are in ("Intake", "Arm") makes a better name than "motor_5". */
function nameFromFolder(R, members) {
  const count = new Map(); const add = (u) => { const f = doc.parts.get(u)?.folder; if (f) count.set(f, (count.get(f) || 0) + 1); };
  for (const [c, om] of R.model.omegaOf) if (members.some((m) => om[m].length() > 1e-6)) R.model.clusters.get(c).parts.forEach(add);
  if (R.model.link && members.length) for (const c of R.model.link.F) R.model.clusters.get(c)?.parts.forEach(add);
  const top = [...count].sort((a, b) => b[1] - a[1])[0]; if (!top) return null;
  const n = clean(doc.folders.get(top[0])?.name); return n && n.length > 1 && !/^(module|imported|untitled|folder|part|robot|new|drive|base|chassis|left|right)/.test(n) ? n : null;
}

/**
 * The robot's devices with their ports and names: what was found in the CAD plus the person's own changes.
 * Returns { motors, sensors, drive, groups, fwd, left } where drive is null when the wheels don't make a left and a right side.
 */
export function devicesOf(R, code) {
  const { model } = R; const fwd = R.fwd.clone().multiplyScalar(code.front); const left = V(-fwd.y, fwd.x, 0);
  const saved = code.devices; const used = new Set(), names = new Set(RESERVED);
  // what belongs to a part that is still on the robot is kept for it; a deleted part's name and port are free again
  const here = new Set([...model.motors.map((m) => m.uid), ...R.sensors.map((s) => s.uid)]); const mine = Object.entries(saved).filter(([k]) => here.has(k.replace(/^group:/, '')));
  const claimed = new Set(mine.map(([, d]) => d.port).filter(Boolean)); const owner = new Map(); for (const [k, d] of mine) if (d.name && !owner.has(d.name)) owner.set(d.name, k);
  const port = (u) => { const s = saved[u]?.port; if (s && s <= PORTS && !used.has(s)) { used.add(s); return s; } for (let i = 1; i <= PORTS; i++) if (!used.has(i) && !claimed.has(i)) { used.add(i); return i; } for (let i = 1; i <= PORTS; i++) if (!used.has(i)) { used.add(i); return i; } return 0; };
  const name = (u, want) => {
    const s = saved[u]?.name; let n = s && isName(s) ? s : want; const taken = (x) => names.has(x) || (owner.has(x) && owner.get(x) !== u); const num = /^(motors?_)(\d+)$/.exec(n); const b = n;
    for (let i = num ? +num[2] + 1 : 2; taken(n); i++) n = num ? num[1] + i : `${b}_${i}`; names.add(n); return n;
  };

  // left and right sides, from the wheels each motor drives
  const mid = V(); let cnt = 0; const drv = R.wheels.filter((w) => w.driven && Math.abs(w.roll.dot(fwd)) > 0.99);
  for (const w of drv) { mid.add(w.c); cnt++; } if (cnt) mid.divideScalar(cnt);
  const side = Array.from({ length: R.nm }, () => null); const per = Array(R.nm).fill(0); const flips = Array(R.nm).fill(false);
  if (cnt) for (let m = 0; m < R.nm; m++) {
    const ws = drv.filter((w) => Math.abs(w.k[m]) > 1e-6); if (!ws.length) continue;
    const s = ws.map((w) => w.c.clone().sub(mid).dot(left)); const f = ws.map((w) => w.k[m] * w.roll.dot(fwd));
    if (!(s.every((x) => x > 8) || s.every((x) => x < -8)) || !(f.every((x) => x > 0) || f.every((x) => x < 0))) continue;
    side[m] = s[0] > 0 ? 'left' : 'right'; flips[m] = f[0] < 0; per[m] = Math.abs(f[0]) * 2 * Math.PI;
  }
  const L = side.map((s, m) => (s === 'left' ? m : -1)).filter((m) => m >= 0), Rt = side.map((s, m) => (s === 'right' ? m : -1)).filter((m) => m >= 0);
  const hasDrive = L.length > 0 && Rt.length > 0 && code.drivetrain !== false;

  const motors = model.motors.map((mo) => ({ uid: mo.uid, m: mo.i, kind: 'Motor', problem: mo.out ? mo.problem : 'nothing', role: null, group: null, auto: {} }));
  const groups = [];
  if (hasDrive) for (const [list, s] of [[L, 'left'], [Rt, 'right']]) list.forEach((m, i) => { const d = motors[m]; d.role = s; d.auto.name = s + '_motor' + (list.length > 1 ? '_' + 'abcdef'[i] : ''); d.auto.rev = flips[m]; });
  let n = 1;
  for (const g of R.coupling) {
    const free = g.filter((q) => !motors[q.m].role); if (!free.length) continue;
    const base = nameFromFolder(R, free.map((q) => q.m));
    if (free.length > 1 && free.length === g.length) {
      const G = { name: null, members: free.map((q) => q.m), base: base || 'motors_' + n }; groups.push(G); if (!base) n++;
      free.forEach((q, i) => { motors[q.m].auto = { name: G.base + '_' + 'abcdef'[i], rev: q.k * free[0].k < 0 }; motors[q.m].group = G; });
    } else for (const q of free) { motors[q.m].auto = { name: base ? (names.has(base) ? base + '_2' : base) : 'motor_' + n++, rev: false }; }
  }
  // names and ports: drive motors first, then the rest, then sensors
  const order = [...motors].sort((a, b) => (a.role ? (a.role === 'left' ? 0 : 1) : 2) - (b.role ? (b.role === 'left' ? 0 : 1) : 2) || a.m - b.m);
  for (const d of order) { d.port = port(d.uid); d.name = name(d.uid, d.auto.name); d.rev = saved[d.uid]?.rev ?? d.auto.rev; }
  for (const G of groups) { const key = 'group:' + motors[G.members[0]].uid; G.key = key; G.name = name(key, G.base); }
  const seen = {};
  const sensors = R.sensors.map((s) => { const i = SENSORS[s.type]; const kind = i.kinds.includes(saved[s.uid]?.kind) ? saved[s.uid].kind : i.kinds[0]; seen[i.name] = (seen[i.name] || 0) + 1; const total = R.sensors.filter((o) => o.type === s.type).length; return { ...s, kind, kinds: i.kinds, port: port(s.uid), name: name(s.uid, total > 1 ? `${i.name}_${seen[i.name]}` : i.name) }; });

  let drive = null;
  if (hasDrive) {
    const along = (list, dir) => { const ws = drv.filter((w) => list.some((m) => Math.abs(w.k[m]) > 1e-6)); return ws.map((w) => w.c.dot(dir)); };
    const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length; const lf = [...along(L, fwd), ...along(Rt, fwd)];
    const all = R.wheels.map((w) => w.c.dot(fwd));
    drive = { left: L, right: Rt, travel: avg([...L, ...Rt].map((m) => per[m])), track: avg(along(L, left)) - avg(along(Rt, left)), base: Math.max(...all) - Math.min(...all), wheel: drv[0].r * 2 * Math.PI, uneven: Math.max(...[...L, ...Rt].map((m) => per[m])) / Math.min(...[...L, ...Rt].map((m) => per[m])) > 1.02, lf };
    drive.gear = drive.travel / drive.wheel;
  }
  return { motors, order, sensors, groups, drive, fwd, left, mid: cnt ? mid : null };
}

// ---------------- the setup Python ----------------
const py = (b) => (b ? 'True' : 'False'); const mm = (x) => String(Math.round(x * 10) / 10);
/**
 * Write down every device's name and port. From the moment there is a program, they must not move to another part
 * when the robot is edited: motor_2 has to stay the same motor.
 */
export function pinDevices(D, code) {
  const put = (k, d, port) => { const o = (code.devices[k] ||= {}); o.name = d.name; if (port) o.port = d.port; };
  for (const d of [...D.order, ...D.sensors]) put(d.uid, d, d.port); for (const g of D.groups) put(g.key, g);
}
/** What the program calls each thing: name -> kind. Used by the blocks, hints and autocomplete. */
export function symbolsOf(D, code) {
  const s = new Map([['brain', 'Brain'], ['controller', 'Controller']]);
  if (D.drive) { s.set('drivetrain', code.gyro ? 'SmartDrive' : 'DriveTrain'); }
  s.set('brain_inertial', 'Inertial');
  s.set('remote_control_code_enabled', 'flag');
  if (D.drive) { if (D.drive.left.length > 1) s.set('left_drive', 'MotorGroup'); if (D.drive.right.length > 1) s.set('right_drive', 'MotorGroup'); }
  for (const G of D.groups) s.set(G.name, 'MotorGroup');
  for (const d of D.order) s.set(d.name, 'Motor'); for (const d of D.sensors) s.set(d.name, d.kind);
  return s;
}
export const CONTROLLER_MODES = { split: 'Left stick drives, right stick turns', left: 'Left stick does both', right: 'Right stick does both', tank: 'Tank: one stick per side', none: "Don't drive with the sticks" };
export const BUTTON_PAIRS = ['L', 'R', 'E', 'F'];

export function setupSource(D, code) {
  const o = []; const p = (s) => o.push(s);
  p('from vex import *'); p('import urandom'); p('import urandom as random'); p('import math'); p('');
  p('brain = Brain()'); p('brain_inertial = Inertial()'); p('controller = Controller()');
  for (const d of D.order) if (d.port) p(`${d.name} = Motor(Ports.PORT${d.port}, 1.0, ${py(d.rev)})`);
  for (const G of D.groups) p(`${G.name} = MotorGroup(${G.members.map((m) => D.motors[m].name).join(', ')})`);
  for (const s of D.sensors) if (s.port) p(`${s.name} = ${s.kind}(Ports.PORT${s.port})`);
  if (D.drive) {
    const one = (list, nm) => { if (list.length === 1) return D.motors[list[0]].name; p(`${nm} = MotorGroup(${list.map((m) => D.motors[m].name).join(', ')})`); return nm; };
    const l = one(D.drive.left, 'left_drive'), r = one(D.drive.right, 'right_drive');
    p(`# wheel travel per motor turn (gears included), track width and wheelbase, measured from the CAD`);
    p(`drivetrain = ${code.gyro ? 'SmartDrive' : 'DriveTrain'}(${l}, ${r}, ${code.gyro ? 'brain_inertial, ' : ''}${mm(D.drive.travel)}, ${mm(D.drive.track)}, ${mm(D.drive.base)}, MM, 1)`);
  }
  if (code.gyro) { p(''); p('brain_inertial.calibrate()'); p('while brain_inertial.is_calibrating():'); p('    wait(25, MSEC)'); }
  const rc = controllerSource(D, code); if (rc.length) { p(''); o.push(...rc); }
  return o.join('\n') + '\n';
}
/** The controller's own thread: sticks drive, buttons run motors. Off while the program sets remote_control_code_enabled = False. */
function controllerSource(D, code) {
  const C = code.controller; const mode = D.drive && C.mode !== 'none' ? C.mode : null;
  const names = new Set([...D.groups.map((g) => g.name), ...D.motors.filter((d) => !d.role && !d.group).map((d) => d.name)]);
  const btn = BUTTON_PAIRS.filter((b) => names.has(C.buttons[b])); if (!mode && !btn.length) return [];
  const o = ['remote_control_code_enabled = True', '', 'def rc_loop():']; const p = (n, s) => o.push('    '.repeat(n) + s);
  if (mode) p(1, 'driving = False'); for (const b of btn) p(1, `moving_${b.toLowerCase()} = False`);
  p(1, 'while True:'); p(2, 'if remote_control_code_enabled:');
  if (mode) {
    const [l, r] = [D.drive.left, D.drive.right].map((x, i) => (x.length > 1 ? ['left_drive', 'right_drive'][i] : D.motors[x[0]].name));
    if (mode === 'tank') { p(3, 'left_speed = controller.axisA.position()'); p(3, 'right_speed = controller.axisD.position()'); }
    else { const [f, t] = { split: ['axisA', 'axisC'], left: ['axisA', 'axisB'], right: ['axisD', 'axisC'] }[mode]; p(3, `left_speed = controller.${f}.position() + controller.${t}.position()`); p(3, `right_speed = controller.${f}.position() - controller.${t}.position()`); }
    p(3, 'if abs(left_speed) > 5 or abs(right_speed) > 5:'); p(4, `${l}.set_velocity(max(-100, min(100, left_speed)), PERCENT)`); p(4, `${r}.set_velocity(max(-100, min(100, right_speed)), PERCENT)`); p(4, `${l}.spin(FORWARD)`); p(4, `${r}.spin(FORWARD)`); p(4, 'driving = True');
    p(3, 'elif driving:'); p(4, `${l}.stop()`); p(4, `${r}.stop()`); p(4, 'driving = False');
  }
  for (const b of btn) {
    const m = C.buttons[b], v = `moving_${b.toLowerCase()}`; p(3, `if controller.button${b}Up.pressing():`); p(4, `${m}.spin(FORWARD)`); p(4, `${v} = True`); p(3, `elif controller.button${b}Down.pressing():`); p(4, `${m}.spin(REVERSE)`); p(4, `${v} = True`); p(3, `elif ${v}:`); p(4, `${m}.stop()`); p(4, `${v} = False`);
  }
  p(2, 'wait(20, MSEC)'); o.push('', 'Thread(rc_loop)'); return o;
}
