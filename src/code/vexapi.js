// The VEX IQ (2nd gen) Python commands: one table that says what each device can do (used for running, for the blocks,
// for autocomplete and for hints), and the code that makes the simulated robot do it.
import { PyError } from './python.js';
import { Interp, Runner, Host, Native, Const, Func, F, float, num, isNum, str, tuple, truthy, suggest, toList } from './interp.js';
import { MAX_W, DT } from './sim.js';

// ---------------- constants ----------------
export const GROUPS = {
  dir: ['FORWARD', 'REVERSE'], turn: ['LEFT', 'RIGHT'], vel: ['PERCENT', 'RPM', 'VelocityUnits.DPS'], dist: ['MM', 'INCHES', 'DistanceUnits.CM'], angle: ['DEGREES', 'TURNS'], time: ['SECONDS', 'MSEC'], stop: ['BRAKE', 'COAST', 'HOLD'], axis: ['XAXIS', 'YAXIS', 'ZAXIS'],
  color: ['Color.RED', 'Color.ORANGE', 'Color.YELLOW', 'Color.GREEN', 'Color.CYAN', 'Color.BLUE', 'Color.PURPLE', 'Color.WHITE', 'Color.BLACK', 'Color.VIOLET', 'Color.YELLOW_GREEN', 'Color.YELLOW_ORANGE', 'Color.RED_ORANGE', 'Color.RED_VIOLET', 'Color.BLUE_GREEN', 'Color.BLUE_VIOLET', 'Color.TRANSPARENT'],
  torque: ['PERCENT', 'TorqueUnits.NM', 'TorqueUnits.INLB'], temp: ['TemperatureUnits.CELSIUS', 'TemperatureUnits.FAHRENHEIT'], current: ['CurrentUnits.AMP'], volt: ['MV', 'VOLT'], orient: ['OrientationType.ROLL', 'OrientationType.PITCH', 'OrientationType.YAW'],
  font: ['MONO12', 'MONO15', 'MONO20', 'MONO30', 'MONO40', 'MONO60', 'PROP20', 'PROP30', 'PROP40', 'PROP60'].map((f) => 'FontType.' + f), sound: ['TADA', 'SIREN', 'SIREN2', 'ALARM', 'ALARM2', 'FILLUP', 'POWER_DOWN', 'RATCHET', 'RATCHET2', 'TOLLBOOTH', 'WRENCH', 'WRONG_WAY', 'WRONG_WAY_SLOW', 'DOOR_CLOSE', 'HEADLIGHTS_ON', 'HEADLIGHTS_OFF'].map((f) => 'SoundType.' + f),
  fade: ['FadeType.SLOW', 'FadeType.FAST', 'FadeType.OFF'], led: ['LedStateType.ON', 'LedStateType.OFF'], size: ['NONE', 'SMALL', 'MEDIUM', 'LARGE'].map((s) => 'ObjectSizeType.' + s), gears: ['RATIO_1_1', 'RATIO_2_1', 'RATIO_3_1'].map((s) => 'GearSetting.' + s),
};
export const COLOR_HEX = { RED: '#e5342b', ORANGE: '#f28a1c', YELLOW: '#f5d020', GREEN: '#27b34a', CYAN: '#22c3e6', BLUE: '#2a6fe0', PURPLE: '#8a3fd1', WHITE: '#ffffff', BLACK: '#000000', VIOLET: '#7f3fe0', YELLOW_GREEN: '#a6d32a', YELLOW_ORANGE: '#f6ae1f', RED_ORANGE: '#ec5a24', RED_VIOLET: '#b8327e', BLUE_GREEN: '#159c96', BLUE_VIOLET: '#5145c9', TRANSPARENT: '#00000000' };
/** A colour someone wrote as a number (0xff0000) or as text ("#ff0000"), or a colour's own. null when it isn't one. */
const hexOf = (c) => (c instanceof Const ? c.hex || COLOR_HEX[c.name.replace('Color.', '')] || null : isNum(c) ? '#' + (num(c) & 0xffffff).toString(16).padStart(6, '0') : typeof c === 'string' && /^#([\da-f]{3}|[\da-f]{6})$/i.test(c) ? c.toLowerCase() : null);
const HUE = { RED: 5, ORANGE: 30, YELLOW: 52, GREEN: 135, CYAN: 190, BLUE: 215, PURPLE: 275 };
const C = {}; for (const [g, list] of Object.entries(GROUPS)) for (const n of list) { C[n] ||= new Const(n, n, { groups: [] }); C[n].groups.push(g); }
C.NM = C['TorqueUnits.NM'];
export const isConst = (n) => n in C;

// ---------------- what each thing can do: 'name:type=default', and a line for people ----------------
const T = (sig, doc, ret) => ({ sig, doc, ret });
const SPIN = {
  spin: T('direction:dir, velocity:num=None, units:vel=RPM', 'Start turning and carry on with the next line.'),
  spin_for: T('direction:dir, angle:num, units:angle=DEGREES, velocity:num=None, units_v:vel=RPM, wait:bool=True', 'Turn this far, then stop.'),
  spin_to_position: T('rotation:num, units:angle=DEGREES, velocity:num=None, units_v:vel=RPM, wait:bool=True', 'Turn to a position measured from where it started.'),
  stop: T('mode:stop=None', 'Stop turning.'),
  set_velocity: T('velocity:num, units:vel=RPM', 'How fast it turns from now on. It starts at 50 %.'),
  set_stopping: T('mode:stop', 'What it does when it stops: BRAKE stops fast, COAST rolls out, HOLD stays put.'),
  set_position: T('position:num, units:angle=DEGREES', 'Call the current position this number.'), reset_position: T('', 'Call the current position 0.'),
  set_timeout: T('value:num, units:time=MSEC', 'Give up on a "spin for" after this long.'), set_max_torque: T('value:num, units:torque=PERCENT', 'Limit how hard it can push.'),
  position: T('units:angle=DEGREES', 'How far it has turned.', 'num'), velocity: T('units:vel=RPM', 'How fast it is turning right now.', 'num'),
  is_done: T('', 'True when it has finished moving.', 'bool'), is_spinning: T('', 'True while it is on a "spin for" move.', 'bool'), direction: T('', 'FORWARD or REVERSE.', 'dir'),
  current: T('units:current=CurrentUnits.AMP', 'Electric current it is using.', 'num'), power: T('', 'Power in watts.', 'num'), torque: T('units:torque=TorqueUnits.NM', 'How hard it is pushing.', 'num'), efficiency: T('', 'Efficiency in %.', 'num'), temperature: T('units:temp=TemperatureUnits.CELSIUS', 'How hot it is.', 'num'),
};
const HEAD = {
  heading: T('units:angle=DEGREES', 'Which way the robot points: 0 to 359.99, clockwise.', 'num'), rotation: T('units:angle=DEGREES', 'How far it has turned in total. Clockwise counts up.', 'num'),
  set_heading: T('value:num, units:angle=DEGREES', 'Call the current direction this heading.'), set_rotation: T('value:num, units:angle=DEGREES', 'Call the current rotation this number.'),
};
const GYRO = { ...HEAD, reset_heading: T('', 'Call the current direction 0.'), reset_rotation: T('', 'Set the total turning to 0.'), calibrate: T('', 'Set the gyro up. Keep the robot still.'), is_calibrating: T('', 'True while it is setting itself up.', 'bool'), changed: T('callback:func, arg:any=()', 'Run a function when the heading changes.') };
const PRESS = { pressing: T('', 'True while it is pressed.', 'bool'), pressed: T('callback:func, arg:any=()', 'Run a function when it is pressed.'), released: T('callback:func, arg:any=()', 'Run a function when it is let go.') };
const LIGHT = { set_light: T('state:any, units:any=None', 'Turn its light on or off.'), set_light_power: T('value:num', 'How bright its light is, 0 to 100.'), is_near_object: T('', 'True when something is right in front of it.', 'bool'), hue: T('', 'The colour as an angle, 0 to 359.99.', 'num'), installed: T('', 'True when it is plugged in.', 'bool') };
const DRIVE = {
  drive: T('direction:dir, velocity:num=None, units:vel=RPM', 'Start driving and carry on with the next line.'),
  drive_for: T('direction:dir, distance:num, units:dist=INCHES, velocity:num=None, units_v:vel=RPM, wait:bool=True', 'Drive this far, then stop.'),
  turn: T('direction:turn, velocity:num=None, units:vel=RPM', 'Start turning on the spot and carry on with the next line.'),
  turn_for: T('direction:turn, angle:num, units:angle=DEGREES, velocity:num=None, units_v:vel=RPM, wait:bool=True', 'Turn this far, then stop.'),
  turn_to_heading: T('angle:num, units:angle=DEGREES, velocity:num=None, units_v:vel=RPM, wait:bool=True', 'Turn the short way to face this heading.'),
  turn_to_rotation: T('angle:num, units:angle=DEGREES, velocity:num=None, units_v:vel=RPM, wait:bool=True', 'Turn until the total rotation is this.'),
  stop: T('mode:stop=None', 'Stop driving.'), set_drive_velocity: T('velocity:num, units:vel=RPM', 'How fast it drives from now on. It starts at 50 %.'), set_turn_velocity: T('velocity:num, units:vel=RPM', 'How fast it turns from now on. It starts at 50 %.'),
  set_stopping: T('mode:stop', 'BRAKE stops fast, COAST rolls out, HOLD stays put.'), set_timeout: T('value:num, units:time=MSEC', 'Give up on a move after this long, for example when it is stuck on a wall.'),
  ...HEAD, set_heading: T('heading:num, units:angle=DEGREES', 'Call the current direction this heading.'), set_rotation: T('rotation:num, units:angle=DEGREES', 'Call the current rotation this number.'),
  velocity: T('units:vel=RPM', 'How fast it is driving.', 'num'), is_done: T('', 'True when it has finished moving.', 'bool'), is_moving: T('', 'True while it is on a "drive for" or "turn for" move.', 'bool'), is_turning: T('', 'True while it is on a turn.', 'bool'),
  set_turn_threshold: T('value:num', 'How close to the angle counts as there, in degrees.'), set_turn_constant: T('value:num', 'How sharply it slows down near the end of a turn.'), calibrate_drivetrain: T('', 'Set the gyro up. Keep the robot still.'),
  current: SPIN.current, power: SPIN.power, torque: SPIN.torque, efficiency: SPIN.efficiency, temperature: SPIN.temperature,
};
export const API = {
  Motor: { ...SPIN, set_reversed: T('value:bool', 'Swap forward and reverse.'), get_timeout: T('', 'The time limit in milliseconds.', 'num') },
  MotorGroup: { ...SPIN, count: T('', 'How many motors are in the group.', 'num') },
  DriveTrain: DRIVE, SmartDrive: DRIVE,
  Inertial: { ...GYRO, acceleration: T('axis:axis', 'Acceleration in G.', 'num'), gyro_rate: T('axis:axis, units:vel=VelocityUnits.DPS', 'How fast it is turning.', 'num'), orientation: T('axis:orient, units:angle=DEGREES', 'Tilt.', 'num') },
  Gyro: { ...GYRO, rate: T('units:vel=VelocityUnits.DPS', 'How fast it is turning.', 'num'), installed: T('', 'True when it is plugged in.', 'bool') },
  Distance: { object_distance: T('units:dist=MM', 'How far away the nearest thing is.', 'num'), is_object_detected: T('', 'True when it sees something.', 'bool'), object_velocity: T('', 'How fast the thing is coming closer, in m/s.', 'num'), object_size: T('', 'How big the thing looks.', 'size'), distance: T('units:dist=MM', 'How far away the nearest thing is.', 'num'), installed: T('', 'True when it is plugged in.', 'bool') },
  Sonar: { distance: T('units:dist=MM', 'How far away the nearest thing is.', 'num'), is_object_detected: T('', 'True when it sees something.', 'bool'), installed: T('', 'True when it is plugged in.', 'bool') },
  Optical: { color: T('', 'The colour it sees, like Color.RED.', 'color'), ...LIGHT, brightness: T('readraw:bool=False', 'How bright the thing is, in %.', 'num'), rgb: T('raw:bool=False', 'Red, green, blue and brightness.', 'any'), object_detected: T('callback:func, arg:any=()', 'Run a function when something shows up.'), object_lost: T('callback:func, arg:any=()', 'Run a function when it goes away.'), object_detect_threshold: T('value:num=0', 'How close something has to be. Bigger means closer.', 'num') },
  ColorSensor: { color: T('', 'The colour it sees, as text.', 'any'), ...LIGHT, brightness: T('', 'How bright the thing is, 0 to 100.', 'num'), object_detected: T('callback:func, args:any=()', 'Run a function when something shows up.') },
  Touchled: { ...PRESS, set_color: T('color:color', 'Light up in this colour.'), on: T('value:color=Color.WHITE', 'Turn the light on.'), off: T('', 'Turn the light off.'), toggle: T('', 'Switch between on and off.'), set_brightness: T('value:num', 'How bright, 0 to 100.'), set_blink: T('color:color, ontime:num=0.25, offtime:num=0.25', 'Blink in this colour.'), set_fade: T('fade:fade', 'How slowly it changes colour.'), installed: T('', 'True when it is plugged in.', 'bool') },
  Bumper: PRESS,
  Button: PRESS, Axis: { position: T('', 'How far the stick is pushed, -100 to 100.', 'num'), changed: T('callback:func, arg:any=()', 'Run a function when the stick moves.') },
  Timer: { time: T('units:time=MSEC', 'Time since it was cleared.', 'num'), clear: T('', 'Start again from 0.'), system: T('', 'Milliseconds since the Brain came on.', 'num'), system_high_res: T('', 'Microseconds since the Brain came on.', 'num'), event: T('callback:func, delay:num, arg:any=()', 'Run a function once, this many milliseconds from now.') },
  Battery: { capacity: T('', 'Battery left, in %.', 'num'), voltage: T('units:volt=MV', 'Battery voltage.', 'num'), current: T('', 'Current in amps.', 'num') },
  Screen: { print: T('*text, precision:num=2, opaque:bool=False', 'Write on the Brain screen.'), set_cursor: T('row:num, column:num', 'Where the next words go.'), next_row: T('', 'Go to the next line.'), clear_screen: T('color:color=Color.BLACK', 'Wipe the screen.'), clear_row: T('row:num=None, color:color=Color.BLACK', 'Wipe one line.'), row: T('', 'The line the cursor is on.', 'num'), column: T('', 'The column the cursor is on.', 'num'), print_at: T('text:any, x:num=0, y:num=0, precision:num=2, opaque:bool=False', 'Write at a spot on the screen.'), set_font: T('font:font', 'Change the letters.'), set_pen_width: T('width:num', 'How thick lines are.'), set_pen_color: T('color:color', 'The colour of words and lines.'), set_fill_color: T('color:color', 'The colour inside shapes.'), set_origin: T('x:num, y:num', 'Move the corner drawings are measured from.'), draw_pixel: T('x:num, y:num', 'One dot.'), draw_line: T('x1:num, y1:num, x2:num, y2:num', 'A line.'), draw_rectangle: T('x:num, y:num, width:num, height:num, color:color=None', 'A rectangle.'), draw_circle: T('x:num, y:num, radius:num, color:color=None', 'A circle.'), get_string_width: T('string:any', 'How wide words would be.', 'num'), get_string_height: T('string:any', 'How tall words would be.', 'num'), set_clip_region: T('x:num, y:num, width:num, height:num', 'Only draw inside this box.'), render: T('', 'Show what was drawn.') },
  Brain: { print: T('*values, sep:any="", precision:num=2', 'Write in the console.'), new_line: T('', 'Go to the next line of the console.'), clear: T('', 'Clear the console.'), set_print_color: T('color:any', 'Colour of the console text.'), play_sound: T('sound:sound', 'Play a sound.'), play_note: T('octave:num, note:num, duration:num', 'Play a note for this many milliseconds.'), sound_off: T('', 'Be quiet.'), program_stop: T('', 'End the program.') },
  Event: { broadcast: T('', 'Run every function waiting for this event.'), broadcast_and_wait: T('', 'Run them and wait until they finish.') },
  Thread: { stop: T('', 'Stop it.') },
  Pneumatic: { extend: T('cylinder:any', 'Push a cylinder out.'), retract: T('cylinder:any', 'Pull a cylinder in.'), pump_on: T('', 'Start the pump.'), pump_off: T('', 'Stop the pump.'), pump: T('state:any', 'Pump on or off.'), installed: T('', '', 'bool') },
};
export const FUNCS = {
  wait: T('time:num, units:time=MSEC', 'Do nothing for this long.'), sleep: T('time:num, units:time=MSEC', 'Do nothing for this long.'),
  Thread: T('function:func, args:any=()', 'Run a function at the same time as the rest.'), Event: T('', 'Something functions can wait for.'), Timer: T('', 'A stopwatch.'), clear_console: T('', 'Clear the console.'),
};
export const BUTTONS = ['LUp', 'LDown', 'RUp', 'RDown', 'EUp', 'EDown', 'FUp', 'FDown', 'L3', 'R3'];
/** Things inside other things: brain.screen, controller.axisA ... */
export const CHILDREN = { Brain: { screen: 'Screen', timer: 'Timer', battery: 'Battery', buttonCheck: 'Button', buttonLeft: 'Button', buttonRight: 'Button' }, Controller: { ...Object.fromEntries(['axisA', 'axisB', 'axisC', 'axisD'].map((a) => [a, 'Axis'])), ...Object.fromEntries(BUTTONS.map((b) => ['button' + b, 'Button'])) } };
API.Controller = {};

const parsed = new Map();
export function params(sig) {
  if (!sig) return []; if (parsed.has(sig)) return parsed.get(sig);
  const out = sig.split(/,\s*/).map((s) => { const m = /^(\*?)(\w+)(?::(\w+))?(?:=(.*))?$/.exec(s); return { name: m[2], star: !!m[1], type: m[3] || 'any', def: m[4] }; }); parsed.set(sig, out); return out;
}
const defVal = (d) => (d === 'None' ? null : d === 'True' ? true : d === 'False' ? false : d === '()' ? tuple([]) : d === '""' ? '' : d in C ? C[d] : Number(d));
const NEED = { dir: 'FORWARD or REVERSE', turn: 'LEFT or RIGHT', vel: 'PERCENT or RPM', dist: 'MM or INCHES', angle: 'DEGREES or TURNS', time: 'SECONDS or MSEC', stop: 'BRAKE, COAST or HOLD', color: 'a colour like Color.RED', axis: 'XAXIS, YAXIS or ZAXIS', sound: 'a sound like SoundType.TADA' };
function take(name, sig, args, kw) {
  const ps = params(sig); const o = Object.create(null); const pos = ps.filter((p) => !p.star); const star = ps.find((p) => p.star);
  if (star) o[star.name] = args; else { if (args.length > ps.length) throw new PyError('TypeError', ps.length ? `${name}() takes at most ${ps.length} value${ps.length > 1 ? 's' : ''} but got ${args.length}.` : `${name}() doesn't take any values.`); args.forEach((a, i) => (o[ps[i].name] = a)); }
  for (const k of Object.keys(kw || {})) { if (!pos.some((p) => p.name === k)) { const s = suggest(k, pos.map((p) => p.name)); throw new PyError('TypeError', `${name}() has no input called "${k}".` + (s ? ` Did you mean ${s}?` : '')); } if (k in o) throw new PyError('TypeError', `${name}() got "${k}" twice.`); o[k] = kw[k]; }
  for (const p of pos) {
    if (!(p.name in o)) { if (p.def === undefined) throw new PyError('TypeError', `${name}() needs ${NEED[p.type] ? NEED[p.type] + ' for ' : 'a value for '}"${p.name}".`); o[p.name] = defVal(p.def); continue; }
    const v = o[p.name]; if (v === null && p.def === 'None') continue;
    if (p.type === 'num') { if (v instanceof Const) bad(name, p, v, 'a number'); o[p.name] = num(v, `"${p.name}" in ${name}()`); if (!Number.isFinite(o[p.name])) bad(name, p, v, 'a number'); }
    else if (p.type === 'bool') o[p.name] = truthy(v);
    else if (p.type === 'func') { if (!isFunction(v)) throw new PyError('TypeError', `${name}() needs the name of a function, without brackets: ${name}(my_function).`); }
    else if ((p.name === 'arg' || p.name === 'args') && v != null) valuesFor(name + '()', v);
    else if (GROUPS[p.type] && !(v instanceof Const && v.groups?.includes(p.type))) { if (p.type === 'color' && (isNum(v) || typeof v === 'string')) continue; bad(name, p, v, NEED[p.type] || GROUPS[p.type][0]); }
  }
  return o;
}
const isFunction = (v) => v instanceof Func || v instanceof Native || (v instanceof Host && !!v.call);
/** The values a function will be called with later. Checked now, so the mistake shows on the line that made it. */
const valuesFor = (name, v) => { if (!Array.isArray(v)) throw new PyError('TypeError', `${name} needs the values for the function in brackets with a comma, like (5,), but got ${str(v)}.`); return [...v]; };
const tooMany = (what) => { throw new PyError('MemoryError', what); };
const bad = (name, p, v, need) => { throw new PyError('TypeError', `${name}() needs ${need} for "${p.name}", but got ${str(v)}.`); };

// ---------------- units ----------------
const toDeg = (v, u) => (u === C.TURNS ? v * 360 : v), fromDeg = (d, u) => (u === C.TURNS ? d / 360 : d);
const toMM = (v, u) => (u === C.INCHES ? v * 25.4 : u === C['DistanceUnits.CM'] ? v * 10 : v), fromMM = (v, u) => (u === C.INCHES ? v / 25.4 : u === C['DistanceUnits.CM'] ? v / 10 : v);
const toSec = (v, u) => (u === C.SECONDS ? v : v / 1000);
const toRad = (v, u) => (u === C.PERCENT ? (v / 100) * MAX_W : u === C.RPM ? (v * 2 * Math.PI) / 60 : (v * Math.PI) / 180), fromRad = (w, u) => (u === C.PERCENT ? (w / MAX_W) * 100 : u === C.RPM ? (w * 60) / (2 * Math.PI) : (w * 180) / Math.PI);
const D2R = Math.PI / 180; const fl = (x) => float(Math.round(x * 1e4) / 1e4 + 0);
const waitFor = function* (c) { yield { w: () => c.done }; return null; };
const cmdAll = (cs) => ({ get done() { return cs.every((c) => c.done); } });

/** The numbers a program is told about: one Smart Motor seen through its port settings. */
class MotorDev {
  constructor(W, port, rev, slot) { this.W = W; this.slot = slot; this.port = port; this.sgn = rev ? -1 : 1; this.v = 0.5 * MAX_W; this.stopMode = 'BRAKE'; this.timeout = 0; this.zero = 0; this.lastDir = 1; this.ghost = { ang: 0, w: 0, cmd: null }; }
  get o() { return this.slot != null ? this.W.sim.motors[this.slot] : this.ghost; }
  posDeg() { return ((this.o.ang * this.sgn - this.zero) * 180) / Math.PI; }
  velo(v, u) { return v == null ? this.v : clampW(toRad(v, u)); }
  spin(dir, w) { const s = dir === C.REVERSE ? -1 : 1; this.lastDir = Math.sign(s * w) || this.lastDir; return this.slot == null ? { done: true } : this.W.sim.spin(this.slot, s * w * this.sgn); }
  by(rad, w) { return this.to(this.o.ang * this.sgn + rad, w); }
  to(rad, w) { if (this.slot == null) { this.ghost.ang = rad * this.sgn; return { done: true }; } this.o.stop = this.stopMode; this.lastDir = Math.sign(rad - this.o.ang * this.sgn) || this.lastDir; return this.W.sim.goTo(this.slot, rad * this.sgn, w, this.timeout); }
  stop(mode) { if (this.slot != null) this.W.sim.halt(this.slot, mode || this.stopMode); }
  get busy() { const c = this.o.cmd; return !!c && c.type === 'pos'; }
}
const clampW = (w) => Math.max(-MAX_W, Math.min(MAX_W, w));

/** One run of a program: the interpreter, its threads, and every device wired to the simulated robot. */
export class World {
  constructor(sim, D, io = {}) {
    this.sim = sim; this.D = D; this.io = io; this.pollers = []; this.leds = new Map(); this.pressed = new Set(); this.screen = new BrainScreen(io.screenCtx); this.held = io.held || (() => false); this.axis = io.axis || (() => 0); this.t0 = 0; this.console = ''; this.devices = new Map(); this.hooks = 0; this.due = [];
    this.interp = new Interp({ print: (s) => this.print(s), modules: this.modules(), names: this.names() });
    this.interp.host.modules.vex = new Host('module', this.interp.builtins); this.runner = new Runner(this.interp); this.done = false; this.started = false;
  }
  print(s) { this.io.print?.(s); }
  now() { return this.sim.t; }
  start(setupMod, userMod) {
    this.runner.spawn('setup', (th) => this.interp.runModule(setupMod, th), { quiet: true }); this.userMod = userMod;
    for (let i = 0; i < 200 && this.runner.alive && !this.runner.error; i++) { this.runner.tick(); if (this.runner.threads[0].done) break; this.sim.tick(); this.poll(); }
    if (this.runner.error) return; this.sim.t = 0; this.t0 = 0; this.sim.th0 = this.sim.th; for (const g of this.gyros || []) { g.h = 0; g.r = 0; }
    this.main = this.runner.spawn('main', (th) => this.interp.runModule(userMod, th)); this.started = true;
  }
  /** One 10 ms step of program and robot. Returns false when the program paused or failed. */
  tick() { if (!this.runner.tick()) return false; if (this.stopNow) { this.hooks = 0; this.due = []; this.ended = true; for (const t of this.runner.threads) t.done = true; for (let m = 0; m < this.sim.nm; m++) this.sim.halt(m, 'BRAKE'); this.stopNow = false; } this.sim.tick(); this.poll(); return true; }
  poll() {
    for (const p of this.pollers) p();
    if (this.due.length) { const now = this.due.filter((d) => this.sim.t >= d.at); if (now.length) { this.due = this.due.filter((d) => this.sim.t < d.at); for (const d of now) this.runner.spawnCall(d.f, d.a, { quiet: d.quiet }); } }
  }
  /** Is the program waiting for something to happen (a button, a sensor, a timer)? Then it hasn't finished, as on the real Brain. */
  get live() { return this.hooks > 0 || this.due.length > 0; }
  /** Is anything still going to happen? Used to notice the end of a program. */
  get idle() { return this.started && !this.runner.threads.some((t) => !t.done && !t.quiet) && !this.sim.motors.some((m) => m.cmd || Math.abs(m.w) > 0.01); }

  // ---- making devices ----
  host(kind, impl, extra = {}) {
    const h = new Host(kind, {}, `<${kind}>`); h.impl = impl;
    for (const [n, s] of Object.entries(API[kind] || {})) { const f = impl[n]; h.attrs[n] = new Native(n, (a, kw, th) => { const o = take(n, s.sig, a, kw); if (!f) { this.sim.note('no-' + kind + n, `${n}() doesn't do anything in the simulator yet.`, 'info'); return s.ret === 'num' ? 0 : null; } return f.call(impl, o, th); }); }
    Object.assign(h.attrs, extra); return h;
  }
  /** Something to do every tick. A program that keeps making new devices would slow everything down. */
  every(f) { if (this.pollers.length >= 500) tooMany('This program makes too many devices. Make each one once, at the top.'); this.pollers.push(f); }
  /** Remember a function for when something happens. */
  add(cbs, o, on, th) { if (cbs.length >= 100) tooMany('Too many functions are waiting for this (100 is the most).'); cbs.push(this.callback(o, on, th)); }
  edge(get, cbs) { let was = !!get(); this.every(() => { const now = !!get(); if (now !== was) { was = now; for (const c of cbs) if (c.on === now) c.go(); } }); }
  callback(o, on, th) { if (!th?.quiet) this.hooks++; const c = { on, live: null, go: () => { if (this.ended || (c.live && !c.live.done)) return; c.live = this.runner.spawnCall(o.callback, [...(o.arg ?? o.args ?? [])], { quiet: th?.quiet }); } }; return c; }
  press(get, extra = {}) { const cbs = []; this.edge(get, cbs); return { pressing: () => !!get(), pressed: (o, th) => { this.add(cbs, o, true, th); }, released: (o, th) => { this.add(cbs, o, false, th); }, ...extra }; }

  motorImpl(ms, kind) {
    const W = this; const first = ms[0]; const each = (f) => { for (const m of ms) f(m); }; const avg = (f) => ms.reduce((s, m) => s + f(m), 0) / ms.length;
    const fin = (cs, o) => (o.wait ? waitFor(cmdAll(cs)) : null);
    return {
      motors: ms, kind,
      spin: (o) => { each((m) => m.spin(o.direction, m.velo(o.velocity, o.units))); },
      spin_for: (o) => fin(ms.map((m) => { const w = m.velo(o.velocity, o.units_v); return m.by((o.direction === C.REVERSE ? -1 : 1) * Math.sign(w || 1) * toDeg(o.angle, o.units) * D2R, w); }), o),
      spin_to_position: (o) => fin(ms.map((m) => m.to(toDeg(o.rotation, o.units) * D2R + m.zero, m.velo(o.velocity, o.units_v))), o),
      stop: (o) => each((m) => m.stop(o.mode?.name)), set_velocity: (o) => each((m) => { m.v = clampW(toRad(o.velocity, o.units)); if (m.o.cmd?.type === 'vel') m.spin(m.lastDir < 0 ? C.REVERSE : C.FORWARD, Math.abs(m.v)); }),
      set_stopping: (o) => each((m) => { m.stopMode = o.mode.name; if (!m.o.cmd && m.slot != null) m.o.stop = o.mode.name; }), set_position: (o) => each((m) => { m.zero = m.o.ang * m.sgn - toDeg(o.position, o.units) * D2R; }), reset_position: () => each((m) => { m.zero = m.o.ang * m.sgn; }),
      set_timeout: (o) => each((m) => { m.timeout = toSec(o.value, o.units); }), get_timeout: () => Math.round(first.timeout * 1000), set_max_torque: () => W.sim.note('torque', "The simulator doesn't model torque limits, so set_max_torque() has no effect here.", 'info'), set_reversed: (o) => { const s = o.value ? -1 : 1; if (s !== first.sgn) { first.sgn = s; first.zero = -first.zero; } },
      position: (o) => fl(fromDeg(avg((m) => m.posDeg()), o.units)), velocity: (o) => fl(fromRad(avg((m) => (m.o.real ?? m.o.w) * m.sgn), o.units)), is_done: () => !ms.some((m) => m.busy), is_spinning: () => ms.some((m) => m.busy), direction: () => (first.lastDir < 0 ? C.REVERSE : C.FORWARD), count: () => ms.length,
      current: () => fl(avg((m) => (m.o.cmd ? 0.15 + 0.9 * (m.o.load || 0) + 0.1 * Math.abs(m.o.w / MAX_W) : 0))), power: () => fl(avg((m) => Math.abs(m.o.w / MAX_W) * 1.2)), torque: () => fl(avg((m) => 0.05 * (m.o.cmd ? 1 : 0) + 0.36 * (m.o.load || 0))), efficiency: () => fl(avg((m) => (m.o.cmd ? 60 * Math.abs(m.o.w / MAX_W) : 0))), temperature: (o) => (o.units === C['TemperatureUnits.FAHRENHEIT'] ? fl(77) : fl(25)),
    };
  }
  gyro() {
    const s = this.sim; const g = { h: 0, r: 0, rot: () => s.rotation - g.r, head: () => { let v = (s.rotation - g.h) % 360; if (v < 0) v += 360; return v >= 359.995 ? 0 : v; } }; (this.gyros ||= []).push(g); const cbs = []; let last = s.rotation; this.every(() => { if (cbs.length && Math.abs(s.rotation - last) > 0.5) { last = s.rotation; cbs.forEach((c) => c.go()); } });
    g.api = {
      heading: (o) => fl(fromDeg(g.head(), o.units)), rotation: (o) => fl(fromDeg(g.rot(), o.units)), set_heading: (o) => { g.h = s.rotation - toDeg(o.value ?? o.heading, o.units); }, set_rotation: (o) => { g.r = s.rotation - toDeg(o.value ?? o.rotation, o.units); }, reset_heading: () => { g.h = s.rotation; }, reset_rotation: () => { g.r = s.rotation; }, calibrate: () => { g.h = g.r = s.rotation; }, is_calibrating: () => false, changed: (o, th) => { this.add(cbs, o, true, th); },
      gyro_rate: (o) => (o.axis === C.ZAXIS ? fl(fromRad(-s.vel.w, o.units)) : fl(0)), rate: (o) => fl(fromRad(-s.vel.w, o.units)), acceleration: (o) => fl(o.axis === C.ZAXIS ? -1 : 0), orientation: (o) => { if (o.axis !== C['OrientationType.YAW']) return fl(0); const h = g.head(); return fl(fromDeg(h > 180 ? h - 360 : h, o.units)); }, installed: () => true,
    }; return g;
  }
  driveImpl(L, R, gyro, travel, track) {
    const W = this, s = this.sim; const all = [...L, ...R]; const st = { dv: 0.5 * MAX_W, tv: 0.5 * MAX_W, stop: 'BRAKE', timeout: 0, tol: 1, k: 1, cmd: null, turning: false };
    const perMM = (2 * Math.PI) / travel; const begin = () => { if (st.cmd) st.cmd.done = true; st.cmd = null; st.turning = false; }; const vel = (v, u, d) => (v == null ? d : clampW(toRad(v, u))); const need = () => { if (!gyro) throw new PyError('RuntimeError', 'This drivetrain has no gyro. Turn on "Brain gyro" in the robot setup, or use turn_for.'); return gyro; };
    const run = (l, r) => { for (const m of L) m.spin(C.FORWARD, l); for (const m of R) m.spin(C.FORWARD, r); };
    const turnTo = (rot, w, wait) => { // steer by the gyro and slow down near the end
      begin(); const c = { done: false, until: st.timeout ? s.t + st.timeout : null, target: rot, w: Math.max(0.3, Math.abs(w)) }; st.cmd = c; st.turning = true; const perDeg = (D2R * track) / 2 * perMM; // motor radians per degree of turning
      c.step = () => { const e = c.target - s.rotation; const slow = Math.abs(s.vel.w) < 0.25; if ((Math.abs(e) < 0.4 * st.tol && slow) || (c.until != null && s.t >= c.until)) { c.done = true; st.cmd = null; st.turning = false; for (const m of all) m.stop(st.stop); return; } const x = Math.abs(e) * perDeg; const v = Math.sign(e) * Math.min(c.w, Math.sqrt(2 * 45 * x) / st.k, x * 14 + 0.08); run(v, -v); };
      c.step(); return wait ? waitFor(c) : null;
    };
    this.every(() => { if (st.cmd?.step) { if (all.some((m) => m.slot != null && m.o.cmd == null)) { const c = st.cmd; begin(); c.done = true; } else st.cmd.step(); } });
    const go = (l, r, w, wait) => { begin(); const cs = [...L.map((m) => { m.stopMode = st.stop; m.timeout = st.timeout; return m.by(l, w); }), ...R.map((m) => { m.stopMode = st.stop; m.timeout = st.timeout; return m.by(r, w); })]; const c = cmdAll(cs); return wait ? waitFor(c) : null; };
    const G = (n) => (o) => need().api[n](o);
    return {
      motors: all, left: L, right: R,
      drive: (o) => { begin(); const v = vel(o.velocity, o.units, st.dv) * (o.direction === C.REVERSE ? -1 : 1); st.going = 'drive'; run(v, v); }, turn: (o) => { begin(); const v = vel(o.velocity, o.units, st.tv) * (o.direction === C.LEFT ? -1 : 1); st.going = 'turn'; run(v, -v); },
      drive_for: (o) => { const w = vel(o.velocity, o.units_v, st.dv); const d = toMM(o.distance, o.units) * (o.direction === C.REVERSE ? -1 : 1) * Math.sign(w || 1) * perMM; st.turnMove = false; return go(d, d, w, o.wait); },
      turn_for: (o) => { const w = vel(o.velocity, o.units_v, st.tv); const a = toDeg(o.angle, o.units) * (o.direction === C.LEFT ? -1 : 1) * Math.sign(w || 1); if (gyro) return turnTo(s.rotation + a, w, o.wait); const d = ((a * D2R * track) / 2) * perMM; st.turnMove = true; return go(d, -d, w, o.wait); },
      turn_to_heading: (o) => { const g = need(); let e = (toDeg(o.angle, o.units) - g.head()) % 360; if (e > 180) e -= 360; if (e <= -180) e += 360; return turnTo(s.rotation + e, vel(o.velocity, o.units_v, st.tv), o.wait); }, turn_to_rotation: (o) => { const g = need(); return turnTo(toDeg(o.angle, o.units) + g.r, vel(o.velocity, o.units_v, st.tv), o.wait); },
      stop: (o) => { begin(); for (const m of all) m.stop(o.mode?.name || st.stop); },
      set_drive_velocity: (o) => { st.dv = clampW(toRad(o.velocity, o.units)); if (st.going === 'drive' && L[0]?.o.cmd?.type === 'vel' && !st.cmd) { const v = Math.abs(st.dv) * (L[0].lastDir < 0 ? -1 : 1); run(v, v); } }, set_turn_velocity: (o) => { st.tv = clampW(toRad(o.velocity, o.units)); if (st.going === 'turn' && L[0]?.o.cmd?.type === 'vel' && !st.cmd) { const v = Math.abs(st.tv) * (L[0].lastDir < 0 ? -1 : 1); run(v, -v); } }, set_stopping: (o) => { st.stop = o.mode.name; for (const m of all) if (!m.o.cmd && m.slot != null) m.o.stop = st.stop; }, set_timeout: (o) => { st.timeout = toSec(o.value, o.units); }, set_turn_threshold: (o) => { st.tol = Math.max(0.1, o.value); }, set_turn_constant: (o) => { st.k = Math.max(0.2, Math.min(4, 1 / Math.max(0.1, o.value))); }, calibrate_drivetrain: () => { if (gyro) gyro.api.calibrate(); },
      heading: G('heading'), rotation: G('rotation'), set_heading: G('set_heading'), set_rotation: G('set_rotation'), velocity: (o) => fl(fromRad(all.reduce((a, m) => a + (m.o.real ?? m.o.w) * m.sgn, 0) / all.length, o.units)),
      is_done: () => !st.cmd && !all.some((m) => m.busy), is_moving: () => !!st.cmd || all.some((m) => m.busy), is_turning: () => !!st.cmd || (!!st.turnMove && all.some((m) => m.busy)),
      ...(() => { const i = W.motorImpl(all, 'DriveTrain'); return { current: i.current, power: i.power, torque: i.torque, efficiency: i.efficiency, temperature: i.temperature }; })(),
    };
  }
  sensor(port, kinds, kind) { const d = this.D.sensors.find((x) => x.port === port); if (d && kinds.includes(d.type)) return d; this.sim.note('port' + port, d ? `Port ${port} has ${d.name} in it, not a ${kind}.` : `Nothing in your CAD is plugged into port ${port}, so this ${kind} doesn't see anything.`); return null; }

  names() {
    const N = {}; const W = this; const s = this.sim; for (const [n, c] of Object.entries(C)) { const [a, b] = n.split('.'); if (!b) { N[a] = c; continue; } N[a] ||= new Host(a, {}); N[a].attrs[b] = c; }
    N.VelocityUnits.attrs.PERCENT = C.PERCENT; N.VelocityUnits.attrs.RPM = C.RPM; N.DistanceUnits.attrs.MM = C.MM; N.DistanceUnits.attrs.INCHES = C.INCHES; N.TorqueUnits.attrs.PERCENT = C.PERCENT;
    N.Ports = new Host('Ports', Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['PORT' + (i + 1), new Const('Ports.PORT' + (i + 1), i + 1, { port: i + 1 })])));
    N.Color.call = (a) => { const h = a.length === 3 ? '#' + a.map((x) => Math.max(0, Math.min(255, Math.round(num(x, 'A colour value') || 0))).toString(16).padStart(2, '0')).join('') : hexOf(a[0] ?? 0xffffff) ?? str(a[0]); return new Const('Color', h, { hex: h, groups: ['color'] }); };
    const def = (n, f) => { N[n] = new Native(n, f); };
    const port = (n, v) => { if (!(v instanceof Const) || !v.port) throw new PyError('TypeError', `${n}() needs a port, like Ports.PORT1.`); return v.port; };
    const dly = (name) => function* (a, kw) { const o = take(name, FUNCS.wait.sig, a, kw); const until = s.t + Math.max(0, toSec(o.time, o.units)) - 1e-9; yield { w: () => s.t >= until }; return null; }; def('wait', dly('wait')); def('sleep', dly('sleep'));
    def('Motor', (a, kw) => {
      const p = port('Motor', a[0] ?? kw.smartport); let rev = kw.reverse, rest = a.slice(1); if (rest.length > 1) rev = rest[1]; else if (rest.length === 1 && typeof rest[0] === 'boolean') rev = rest[0];
      const d = W.D.motors.find((x) => x.port === p); if (!d) s.note('port' + p, `No motor in your CAD is plugged into port ${p}, so this one won't move anything.`); const m = new MotorDev(W, p, truthy(rev ?? false), d ? d.m : null); return W.host('Motor', W.motorImpl([m], 'Motor'));
    });
    const motorsOf = (n, x) => { const m = x?.impl?.motors; if (!m || !['Motor', 'MotorGroup'].includes(x.type)) throw new PyError('TypeError', `${n}() needs motors.`); return m; };
    def('MotorGroup', (a) => { if (!a.length) throw new PyError('TypeError', 'MotorGroup() needs at least one motor.'); const m = []; for (const x of a) { m.push(...motorsOf('MotorGroup', x)); if (m.length > 100) tooMany("A motor group can't have more than 100 motors."); } return W.host('MotorGroup', W.motorImpl(m, 'MotorGroup')); });
    const drive = (n, smart) => (a, kw) => {
      const keys = ['lm', 'rm', ...(smart ? ['g'] : []), 'wheelTravel', 'trackWidth', 'wheelBase', 'units', 'externalGearRatio']; const o = { wheelTravel: 200, trackWidth: 176, wheelBase: 76, units: C.MM, externalGearRatio: 1 }; a.forEach((v, i) => { if (!keys[i]) throw new PyError('TypeError', `${n}() got too many values.`); o[keys[i]] = v; });
      for (const [k, v] of Object.entries(kw || {})) { const i = keys.indexOf(k), s = i < 0 && suggest(k, keys); if (i < 0) throw new PyError('TypeError', `${n}() has no input called "${k}".` + (s ? ` Did you mean ${s}?` : '')); if (i < a.length) throw new PyError('TypeError', `${n}() got "${k}" twice.`); o[k] = v; }
      const g = smart ? o.g?.impl?.gyroRef : null; if (smart && !g) throw new PyError('TypeError', 'SmartDrive() needs a gyro as its third value, like brain_inertial.'); const travel = toMM(num(o.wheelTravel), o.units) * num(o.externalGearRatio); if (!(travel > 0 && travel < Infinity)) throw new PyError('ValueError', 'The wheel travel has to be more than 0.');
      return W.host(n, W.driveImpl(motorsOf(n, o.lm), motorsOf(n, o.rm), g, travel, toMM(num(o.trackWidth), o.units)));
    }; def('SmartDrive', drive('SmartDrive', true)); def('DriveTrain', drive('DriveTrain', false));
    const gy = (kind) => () => { const g = W.gyro(); g.api.gyroRef = g; return W.host(kind, g.api); }; def('Inertial', gy('Inertial')); def('Gyro', (a) => { W.sensor(port('Gyro', a[0]), ['228-3014'], 'Gyro Sensor'); return gy('Gyro')(); });
    const dist = (kind, lo, hi) => (a) => { const d = W.sensor(port(kind, a[0]), ['228-3011'], 'Distance Sensor'); const see = () => (d ? s.distance(d, hi) : null); let last = null; const read = (o) => { const h = see(); return fl(fromMM(h ? Math.max(lo, h.t) : 9999, o.units)); }; if (d) W.every(() => { if (last && s.t - last.t < 0.05) return; const h = see(); const v = last && h && last.d != null ? (last.d - h.t) / (s.t - last.t || 1) / 1000 : 0; last = { t: s.t, d: h ? h.t : null, v }; }); return W.host(kind, { distance: read, object_distance: read, is_object_detected: () => !!see(), object_velocity: () => fl(last?.v || 0), object_size: () => C['ObjectSizeType.' + ((h) => (!h ? 'NONE' : /bag/.test(h.name) ? 'SMALL' : 'LARGE'))(see())], installed: () => !!d }); };
    def('Distance', dist('Distance', 20, 2000)); def('Sonar', dist('Sonar', 24, 1000));
    const light = (kind) => (a) => {
      const d = W.sensor(port(kind, a[0]), ['228-3012'], kind === 'Optical' ? 'Optical Sensor' : 'Color Sensor'); const see = () => { if (!d) return null; const { p, d: dir } = s.eye(d); return s.cast(p, dir, 57); }; const near = () => !!see(); const cbs = []; W.edge(near, cbs); const st = {};
      const col = () => { const h = see(); return h && HUE[h.color] != null ? h.color : null; }; const bright = () => { const h = see(); return h ? Math.round((h.color === 'FLOOR' ? 25 : h.color ? 70 : 45) * (1 - h.t / 90)) : 0; };
      return W.host(kind, { color: () => { const c0 = col(); return kind === 'Optical' ? C['Color.' + (c0 || 'TRANSPARENT')] : `Color 00${(COLOR_HEX[c0] || '#000000').slice(1).toUpperCase()}`; }, hue: () => fl(HUE[col()] ?? 0), brightness: bright, rgb: () => { const h = COLOR_HEX[col()] || '#000000'; return tuple([1, 3, 5].map((i) => fl(parseInt(h.slice(i, i + 2), 16))).concat(fl(bright() / 100))); }, is_near_object: near, set_light: () => { st.on = 1; }, set_light_power: () => { st.on = 1; }, object_detected: (o, th) => { W.add(cbs, o, true, th); }, object_lost: (o, th) => { W.add(cbs, o, false, th); }, object_detect_threshold: (o) => { if (o.value) st.th = o.value; return st.th || 100; }, installed: () => !!d });
    }; def('Optical', light('Optical')); def('ColorSensor', light('ColorSensor'));
    def('Bumper', (a) => { const d = W.sensor(port('Bumper', a[0]), ['228-2677'], 'Bumper Switch'); return W.host('Bumper', W.press(() => !!d && (W.pressed.has(d.uid) || s.bumped(d)), {})); });
    def('Touchled', (a) => {
      const d = W.sensor(port('Touchled', a[0]), ['228-3010'], 'Touch LED'); const st = { color: 'WHITE', hex: '#ffffff', on: false, bright: 100, blink: null }; if (d) W.leds.set(d.uid, st); const set = (c) => { const h = hexOf(c); if (!h) throw new PyError('TypeError', `The light needs a colour like Color.RED, but got ${str(c)}.`); st.color = c instanceof Const ? c.name.replace('Color.', '') : ''; st.hex = h; };
      return W.host('Touchled', W.press(() => !!d && W.pressed.has(d.uid), { set_color: (o) => { set(o.color); st.on = true; st.blink = null; }, on: (o) => { set(o.value); st.on = true; st.bright = 100; }, off: () => { st.on = false; }, toggle: () => { st.on = !st.on; }, set_brightness: (o) => { st.bright = Math.max(0, Math.min(100, o.value)); if (!st.bright) st.blink = null; st.on = st.bright > 0; }, set_blink: (o) => { set(o.color); st.on = true; st.blink = [Math.max(0.02, o.ontime), Math.max(0.02, o.offtime)]; }, set_fade: () => {}, installed: () => !!d }));
    });
    def('Pneumatic', (a) => { port('Pneumatic', a[0]); s.note('air', "Pneumatics don't move in the simulator yet, so those commands are skipped.", 'info'); return W.host('Pneumatic', Object.fromEntries(Object.keys(API.Pneumatic).map((k) => [k, () => (k === 'installed' ? false : null)]))); });
    for (const v of ['Vision', 'AiVision', 'Signature', 'Code']) def(v, () => { throw new PyError('NotImplementedError', "VIQCAD can't simulate the Vision Sensor yet."); });
    const timer = () => { let z = s.t; return W.host('Timer', { time: (o) => (o.units === C.SECONDS ? fl(s.t - z) : Math.round((s.t - z) * 1000)), clear: () => { z = s.t; }, system: () => Math.round(s.t * 1000), system_high_res: () => Math.round(s.t * 1e6), event: (o, th) => { if (W.due.length >= 100) throw new PyError('MemoryError', 'Too many timer events are waiting (100 is the most).'); W.due.push({ at: s.t + o.delay / 1000, f: o.callback, a: [...(o.arg ?? [])], quiet: !!th?.quiet }); } }); }; def('Timer', timer);
    def('Brain', () => {
      const scr = W.screen; const sc = Object.fromEntries(Object.keys(API.Screen).map((k) => [k, (o) => scr[k](o)])); const press = (b) => W.host('Button', W.press(() => W.held('brain' + b)));
      const out = (vals, sep, prec) => vals.map((v) => brainText(v, prec)).join(str(sep));
      return W.host('Brain', { print: (o) => W.print(out(o.values, o.sep, o.precision)), new_line: () => W.print('\n'), clear: () => W.io.clear?.(), set_print_color: () => {}, play_sound: (o) => { W.io.sound?.(o.sound.name.replace('SoundType.', '')); }, play_note: (o) => { W.io.note?.(o.octave, o.note, o.duration); }, sound_off: () => { W.io.sound?.(null); }, program_stop: function* () { W.stopNow = true; yield { w: () => false }; } }, { screen: W.host('Screen', sc), timer: timer(), battery: W.host('Battery', { capacity: () => 100, voltage: (o) => (o.units === C.VOLT ? fl(7.2) : 7200), current: () => fl(0.3) }), buttonCheck: press('Check'), buttonLeft: press('Left'), buttonRight: press('Right') });
    });
    def('Controller', () => { const at = {}; for (const b of BUTTONS) at['button' + b] = W.host('Button', W.press(() => W.held(b))); for (const x of 'ABCD') { const cbs = []; let last = 0; const get = () => Math.round(W.axis(x)); W.every(() => { const v = get(); if (v !== last) { last = v; cbs.forEach((c) => c.go()); } }); at['axis' + x] = W.host('Axis', { position: get, changed: (o, th) => { W.add(cbs, o, true, th); } }); } return W.host('Controller', {}, at); });
    def('Thread', (a, kw, th) => { const o = take('Thread', FUNCS.Thread.sig, a, kw); W.runner.roomFor(); const t = W.runner.spawnCall(o.function, [...(o.args ?? [])], { quiet: th.quiet }); return W.host('Thread', { stop: () => { t.done = true; } }); });
    def('Event', () => { const fns = []; const fire = (th) => W.runner.roomFor(fns.length) ?? fns.map((c) => W.runner.spawnCall(c.f, c.a, { quiet: th.quiet })); if ((W.events = (W.events || 0) + 1) > 1000) tooMany('Too many events (1000 is the most).'); const h = W.host('Event', { broadcast: (o, th) => { fire(th); }, broadcast_and_wait: function* (o, th) { const l = fire(th); yield { w: () => l.every((t) => t.done) }; return null; } }); h.call = (a) => { if (!isFunction(a[0])) throw new PyError('TypeError', 'An event needs the name of a function, without brackets: my_event(my_function).'); if (fns.length >= 100) tooMany('Too many functions are waiting for this (100 is the most).'); fns.push({ f: a[0], a: a[1] == null ? [] : valuesFor('The event', a[1]) }); }; return h; });
    def('clear_console', () => { W.io.clear?.(); }); def('set_console_text_color', () => {}); def('input', () => { throw new PyError('NotImplementedError', "input() doesn't work in the simulator: there is nobody typing on the robot."); });
    return N;
  }
  modules() {
    const f1 = (n, f) => new Native(n, (a) => { const v = f(...a.map((x) => num(x, `The value in ${n}()`))); if (Number.isNaN(v)) throw new PyError('ValueError', `math.${n}() can't work out that number.`); return float(v); }); const math = {}; for (const n of ['sqrt', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'exp']) math[n] = f1(n, Math[n]);
    Object.assign(math, { log: f1('log', (x, b) => (b ? Math.log(x) / Math.log(b) : Math.log(x))), log10: f1('log10', Math.log10), hypot: f1('hypot', Math.hypot), fabs: f1('fabs', Math.abs), pow: f1('pow', Math.pow), radians: f1('radians', (x) => x * D2R), degrees: f1('degrees', (x) => x / D2R), copysign: f1('copysign', (a, b) => Math.abs(a) * (b < 0 || Object.is(b, -0) ? -1 : 1)), floor: new Native('floor', (a) => Math.floor(num(a[0]))), ceil: new Native('ceil', (a) => Math.ceil(num(a[0])) + 0), trunc: new Native('trunc', (a) => Math.trunc(num(a[0])) + 0), pi: Math.PI, e: Math.E });
    let seed = Math.floor(Math.random() * 2 ** 31) || 1; const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const int = (a, b) => { if (b < a) throw new PyError('ValueError', 'The first number has to be the smaller one.'); return a + Math.floor(rnd() * (b - a + 1)); };
    const random = { random: new Native('random', () => float(rnd())), uniform: new Native('uniform', (a) => float(num(a[0]) + rnd() * (num(a[1]) - num(a[0])))), randint: new Native('randint', (a) => int(num(a[0]), num(a[1]))), randrange: new Native('randrange', (a) => { const [x, y, st = 1] = a.length === 1 ? [0, num(a[0])] : a.map((v) => num(v)); const n = Math.ceil((y - x) / st); if (n < 1) throw new PyError('ValueError', 'randrange() has nothing to choose from.'); return x + st * int(0, n - 1); }), choice: new Native('choice', (a) => { const l = toList(a[0]); if (!l.length) throw new PyError('IndexError', "Can't choose from an empty list."); return l[int(0, l.length - 1)]; }), seed: new Native('seed', (a) => { seed = Math.trunc(num(a[0] ?? 1)); }), getrandbits: new Native('getrandbits', (a) => int(0, 2 ** num(a[0]) - 1)) };
    const time = { sleep: new Native('sleep', (a) => { const s = this.sim, u = s.t + num(a[0]); return (function* () { yield { w: () => s.t >= u }; return null; })(); }), sleep_ms: new Native('sleep_ms', (a) => { const s = this.sim, u = s.t + num(a[0]) / 1000; return (function* () { yield { w: () => s.t >= u }; return null; })(); }), ticks_ms: new Native('ticks_ms', () => Math.round(this.sim.t * 1000)), ticks_diff: new Native('ticks_diff', (a) => num(a[0]) - num(a[1])), time: new Native('time', () => float(this.sim.t)) };
    const m = (a) => new Host('module', a); return { math: m(math), random: m(random), urandom: m(random), time: m(time), utime: m(time), vex: m({}) };
  }
}
/** Numbers on the Brain show 2 decimals unless the program asks for more. */
const brainText = (v, p) => (v instanceof F || (typeof v === 'number' && !Number.isInteger(v)) ? num(v).toFixed(Math.max(0, Math.min(10, p))) : str(v));

// ---------------- the Brain's screen: 160 x 108 dots ----------------
const FONT = { 12: 6, 15: 8, 20: 10, 30: 15, 40: 20, 60: 30 };
class BrainScreen {
  constructor(ctx) { this.g = ctx; this.reset(); }
  reset() { this.r = 1; this.c = 1; this.size = 20; this.prop = false; this.pen = '#ffffff'; this.fill = '#000000'; this.pw = 1; this.ox = this.oy = 0; this.used = false; this.text = ''; if (this.g) { this.g.restore?.(); this.g.save(); this.g.fillStyle = '#000'; this.g.fillRect(0, 0, 160, 108); } }
  hex(c, d) { return c == null ? d : hexOf(c) || d; }
  get cw() { return FONT[this.size]; }
  put(s, x, y, opaque) { this.used = true; const g = this.g; if (!g) return; g.font = `${this.prop ? '' : '600 '}${this.size * 0.82}px ${this.prop ? 'system-ui, sans-serif' : 'ui-monospace, Menlo, monospace'}`; g.textBaseline = 'middle'; if (opaque) { g.fillStyle = this.fill; g.fillRect(x, y, s.length * this.cw, this.size); } g.fillStyle = this.pen; if (this.prop) g.fillText(s, x, y + this.size / 2 + 1); else [...s].forEach((ch, i) => { g.textAlign = 'center'; g.fillText(ch, x + (i + 0.5) * this.cw, y + this.size / 2 + 1); g.textAlign = 'left'; }); }
  print(o) { const s = o.text.map((v) => brainText(v, o.precision)).join(''); this.text += s; this.put(s, this.ox + (this.c - 1) * this.cw, this.oy + (this.r - 1) * this.size, o.opaque); this.c += s.length; }
  print_at(o) { const s = brainText(o.text, o.precision); this.text += s; this.put(s, this.ox + o.x, this.oy + o.y, o.opaque); }
  set_cursor(o) { this.r = Math.max(1, Math.trunc(o.row)); this.c = Math.max(1, Math.trunc(o.column)); } next_row() { this.r++; this.c = 1; this.text += '\n'; } row() { return this.r; } column() { return this.c; }
  clear_screen(o) { this.used = true; this.r = this.c = 1; this.text = ''; if (this.g) { this.g.fillStyle = this.hex(o.color, '#000'); this.g.fillRect(0, 0, 160, 108); } }
  clear_row(o) { const r = o.row ?? this.r; if (this.g) { this.g.fillStyle = this.hex(o.color, '#000'); this.g.fillRect(0, (r - 1) * this.size, 160, this.size); } if (o.row == null) this.c = 1; }
  set_font(o) { const m = /(MONO|PROP)(\d+)/.exec(o.font.name); this.prop = m[1] === 'PROP'; this.size = +m[2]; } set_pen_width(o) { this.pw = Math.max(0, Math.min(32, o.width)); } set_pen_color(o) { this.pen = this.hex(o.color, '#fff'); } set_fill_color(o) { this.fill = this.hex(o.color, '#000'); } set_origin(o) { this.ox = o.x; this.oy = o.y; }
  shape(f, color) { this.used = true; const g = this.g; if (!g) return; g.beginPath(); f(g); if (color !== undefined) { g.fillStyle = this.hex(color, this.fill); g.fill(); } if (this.pw) { g.strokeStyle = this.pen; g.lineWidth = this.pw; g.stroke(); } }
  draw_pixel(o) { this.used = true; if (this.g) { this.g.fillStyle = this.pen; this.g.fillRect(this.ox + o.x, this.oy + o.y, 1, 1); } } draw_line(o) { this.shape((g) => { g.moveTo(this.ox + o.x1, this.oy + o.y1); g.lineTo(this.ox + o.x2, this.oy + o.y2); }); }
  draw_rectangle(o) { this.shape((g) => g.rect(this.ox + o.x, this.oy + o.y, o.width, o.height), o.color); } draw_circle(o) { this.shape((g) => g.arc(this.ox + o.x, this.oy + o.y, Math.max(0, o.radius), 0, 7), o.color); }
  get_string_width(o) { return str(o.string).length * this.cw; } get_string_height() { return this.size; } set_clip_region(o) { if (this.g) { this.g.restore(); this.g.save(); this.g.beginPath(); this.g.rect(this.ox + o.x, this.oy + o.y, o.width, o.height); this.g.clip(); } } render() {}
}
