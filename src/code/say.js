// Turns a line of Python into a sentence with holes in it. The blocks draw the holes as boxes and menus; the flowchart
// reads the sentence out as plain text. Pure: no DOM here.
import { exprSrc, headSrc, parse, parseExpression, isName } from './python.js';
import { API, FUNCS, CHILDREN, GROUPS, params, BUTTONS } from './vexapi.js';

const M = { // motors
  spin: 'spin {self} {direction}', spin_for: 'spin {self} {direction} for {angle} {units}', spin_to_position: 'spin {self} to position {rotation} {units}', stop: 'stop {self}', set_velocity: 'set {self} speed to {velocity} {units}', set_stopping: 'when {self} stops, {mode}', set_position: 'call the position of {self} {position} {units}', reset_position: 'call the position of {self} 0', set_timeout: 'give up on {self} after {value} {units}', set_max_torque: 'limit {self} to {value} {units}',
  position: 'position of {self} in {units}', velocity: 'speed of {self} in {units}', is_done: '{self} is done', is_spinning: '{self} is still moving', direction: 'direction of {self}', current: 'current of {self}', count: 'motors in {self}',
};
const G = { heading: 'heading in {units}', rotation: 'total turning in {units}', set_heading: 'call this heading {value} {units}', set_rotation: 'call the total turning {value} {units}', reset_heading: 'call this heading 0', reset_rotation: 'set the total turning to 0', calibrate: 'calibrate the gyro', is_calibrating: 'the gyro is calibrating', gyro_rate: 'turning speed on {axis} in {units}', changed: 'when the heading changes, run {callback}' };
const P = { pressing: '{self} is pressed', pressed: 'when {self} is pressed, run {callback}', released: 'when {self} is let go, run {callback}' };
const DR = {
  drive: 'drive {direction}', drive_for: 'drive {direction} for {distance} {units}', turn: 'turn {direction}', turn_for: 'turn {direction} for {angle} {units}', turn_to_heading: 'turn to heading {angle} {units}', turn_to_rotation: 'turn to rotation {angle} {units}', stop: 'stop driving', set_drive_velocity: 'set drive speed to {velocity} {units}', set_turn_velocity: 'set turn speed to {velocity} {units}', set_stopping: 'when the robot stops, {mode}', set_timeout: 'give up on a move after {value} {units}',
  heading: 'robot heading in {units}', rotation: 'robot rotation in {units}', set_heading: 'call this heading {heading} {units}', set_rotation: 'call this rotation {rotation} {units}', velocity: 'drive speed in {units}', is_done: 'the drive is done', is_moving: 'the robot is still moving', is_turning: 'the robot is still turning', calibrate_drivetrain: 'calibrate the gyro', set_turn_threshold: 'count a turn as done within {value} degrees',
};
const SEE = { color: 'colour {self} sees', is_near_object: '{self} is near something', hue: 'hue {self} sees', brightness: 'brightness {self} sees', set_light: 'set the light on {self} to {state}', set_light_power: 'set the light on {self} to {value} %', object_detected: 'when {self} sees something, run {callback}', object_lost: 'when {self} stops seeing something, run {callback}' };
export const SAY = {
  Motor: M, MotorGroup: M, DriveTrain: DR, SmartDrive: DR, Inertial: G, Gyro: G,
  Distance: { object_distance: 'distance from {self} in {units}', distance: 'distance from {self} in {units}', is_object_detected: '{self} sees something', object_velocity: 'speed of what {self} sees', object_size: 'size of what {self} sees' }, Sonar: { distance: 'distance from {self} in {units}', is_object_detected: '{self} sees something' },
  Optical: SEE, ColorSensor: SEE, Bumper: P, Button: P,
  Touchled: { ...P, set_color: 'light {self} {color}', on: 'turn {self} on {value}', off: 'turn {self} off', toggle: 'switch {self} on or off', set_brightness: 'set {self} brightness to {value} %', set_blink: 'blink {self} {color}' },
  Axis: { position: '{self} position', changed: 'when {self} moves, run {callback}' },
  Timer: { time: 'timer in {units}', clear: 'reset the timer', event: 'after {delay} ms, run {callback}' }, Battery: { capacity: 'battery %' },
  Screen: { print: 'write {*} on the Brain screen', set_cursor: 'move the Brain cursor to row {row} column {column}', next_row: 'go to the next Brain row', clear_screen: 'clear the Brain screen', set_pen_color: 'set the pen to {color}', set_fill_color: 'set the fill to {color}', set_font: 'set the letters to {font}', draw_rectangle: 'draw a box at {x} {y} size {width} {height}', draw_circle: 'draw a circle at {x} {y} radius {radius}', draw_line: 'draw a line from {x1} {y1} to {x2} {y2}', draw_pixel: 'draw a dot at {x} {y}', clear_row: 'clear the Brain row', print_at: 'write {text} at {x} {y}' },
  Brain: { print: 'print {*}, same line', new_line: 'print a new line', clear: 'clear the console', play_sound: 'play sound {sound}', play_note: 'play note {note} octave {octave} for {duration} ms', program_stop: 'stop the program', sound_off: 'stop the sound' },
  Event: { broadcast: 'broadcast {self}', broadcast_and_wait: 'broadcast {self} and wait' }, Thread: { stop: 'stop thread {self}' },
};
const FN = { wait: 'wait {time} {units}', sleep: 'wait {time} {units}', Thread: 'also run {function}', clear_console: 'clear the console' };
const MODFN = { 'random.randint': 'random from {0} to {1}', 'random.choice': 'random item of {0}', 'random.random': 'random from 0 to 1', 'math.sqrt': 'square root of {0}', 'math.sin': 'sin of {0}', 'math.cos': 'cos of {0}', 'math.radians': '{0} degrees in radians', 'math.floor': '{0} rounded down', 'math.ceil': '{0} rounded up' };
const BUILT = { abs: 'size of {0}', round: '{0} rounded', len: 'length of {0}', str: '{0} as text', int: '{0} as a whole number' };
const KCAT = { Motor: 'motor', MotorGroup: 'motor', DriveTrain: 'drive', SmartDrive: 'drive', Inertial: 'sense', Gyro: 'sense', Distance: 'sense', Sonar: 'sense', Optical: 'sense', ColorSensor: 'sense', Bumper: 'sense', Button: 'event', Axis: 'event', Touchled: 'looks', Timer: 'sense', Battery: 'sense', Screen: 'looks', Brain: 'looks', Event: 'event', Thread: 'event', Pneumatic: 'motor' };

export const LABEL = {
  FORWARD: 'forward', REVERSE: 'reverse', LEFT: 'left', RIGHT: 'right', MM: 'mm', INCHES: 'inches', 'DistanceUnits.CM': 'cm', DEGREES: 'degrees', TURNS: 'turns', PERCENT: '%', RPM: 'rpm', 'VelocityUnits.DPS': 'degrees/s', SECONDS: 'seconds', MSEC: 'ms', BRAKE: 'brake', COAST: 'coast', HOLD: 'hold', XAXIS: 'x', YAXIS: 'y', ZAXIS: 'z', MV: 'mV', VOLT: 'volts', 'CurrentUnits.AMP': 'amps', 'TorqueUnits.NM': 'Nm', 'TorqueUnits.INLB': 'in-lb',
};
export const labelOf = (c) => LABEL[c] || (/^\w+\.\w+$/.test(c) ? c.split('.')[1].toLowerCase().replace(/_/g, ' ') : c);
const AX = { A: 'left stick up/down', B: 'left stick sideways', C: 'right stick sideways', D: 'right stick up/down' };
export const childLabel = (n) => (/^axis[ABCD]$/.test(n) ? AX[n[4]] : /^button/.test(n) ? 'button ' + n.slice(6).replace(/(Up|Down)$/, ' $1').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : n);
export const snip = (src) => parse(src + '\n', { loose: true }).body[0];
export const expr = (src) => parseExpression(src);

/** What kind of thing an expression names: 'Motor', 'Screen', ... or null. */
export function kindOf(e, sym) { if (e.k === 'name') return sym.get(e.v) || null; if (e.k === 'attr') { const k = kindOf(e.a, sym); return (k && CHILDREN[k]?.[e.name]) || null; } return null; }

// ---- reading and changing the inputs of a call ----
export function getArg(call, ps, name) { const i = ps.findIndex((p) => p.name === name); if (i >= 0 && i < call.args.length && !ps.some((p) => p.star)) return call.args[i]; return call.kw.find(([n]) => n === name)?.[1]; }
export function setArg(call, ps, name, e) {
  const i = ps.findIndex((p) => p.name === name); const k = call.kw.findIndex(([n]) => n === name); const star = ps.some((p) => p.star);
  if (e == null) { if (k >= 0) call.kw.splice(k, 1); else if (i >= 0 && i < call.args.length) { const rest = call.args.splice(i); rest.slice(1).forEach((x, j) => call.kw.push([ps[i + 1 + j].name, x])); } return; }
  if (!star && i >= 0 && i < call.args.length) call.args[i] = e; else if (k >= 0) call.kw[k][1] = e; else if (!star && i === call.args.length && !call.kw.length) call.args.push(e); else call.kw.push([name, e]);
}

const same = (a) => new Set(['Motor', 'MotorGroup']).has(a) ? ['Motor', 'MotorGroup'] : ['Distance', 'Sonar'].includes(a) ? [a] : [a];
/** Tokens: a string, or {t:'slot', e, set, want}, {t:'enum', group, v, set, dim}, {t:'self', v, options, set}, {t:'fn', e, set}. */
function callTokens(call, tpl, ps, ctx, target) {
  const out = []; const slot = (e, set, want) => { out.push({ t: 'slot', e, set, want }); };
  for (const part of tpl.split(/(\{[^}]+\})/)) {
    if (!part) continue; const m = /^\{(.+)\}$/.exec(part); if (!m) { if (part.trim()) out.push(part.trim()); continue; } const n = m[1];
    if (n === 'self') {
      if (target.k === 'attr' && /^(button|axis)/.test(target.name)) { const ax = target.name.startsWith('axis'); const own = kindOf(target.a, ctx.sym); const opts = own === 'Brain' ? ['buttonCheck', 'buttonLeft', 'buttonRight'] : ax ? ['axisA', 'axisB', 'axisC', 'axisD'] : BUTTONS.map((b) => 'button' + b); out.push({ t: 'self', v: target.name, options: opts.map((o) => [o, childLabel(o)]), set: (v) => { target.name = v; } }); }
      else { const k = kindOf(target, ctx.sym); const names = [...ctx.sym].filter(([, q]) => same(k).includes(q)).map(([a]) => a); out.push({ t: 'self', v: exprSrc(target), options: names.map((a) => [a, a]), set: (v) => { Object.keys(target).forEach((q) => delete target[q]); Object.assign(target, expr(v)); } }); }
    } else if (n === '*') call.args.forEach((a, i) => { if (i) out.push('and'); slot(a, (x) => { call.args[i] = x; }, 'any'); });
    else if (/^\d+$/.test(n)) { const i = +n; if (call.args[i]) slot(call.args[i], (x) => { call.args[i] = x; }, 'any'); }
    else {
      const p = ps.find((q) => q.name === n); const e = getArg(call, ps, n); const set = (x) => setArg(call, ps, n, x);
      if (GROUPS[p.type]) { const src = e ? exprSrc(e) : p.def; if (GROUPS[p.type].includes(src)) out.push({ t: 'enum', group: p.type, v: src, dim: !e, set: (v) => set(expr(v)) }); else slot(e || expr(p.def || GROUPS[p.type][0]), set, p.type); }
      else if (p.type === 'func') out.push({ t: 'fn', e, v: e ? exprSrc(e) : '', set: (v) => set(expr(v)) });
      else if (e || p.def !== 'None') slot(e || expr(p.def === undefined ? '0' : p.def === '()' ? '()' : p.def), set, p.type);
    }
  }
  return out;
}
function plainCall(call, ps, name, ctx, target) { // anything without its own sentence
  const words = name.replace(/_/g, ' '); const out = target ? callTokens(call, '{self} ' + words, ps, ctx, target) : [words];
  call.args.forEach((a, i) => { const p = ps[i]; const src = exprSrc(a); if (p && GROUPS[p.type]?.includes(src)) out.push({ t: 'enum', group: p.type, v: src, set: (v) => { call.args[i] = expr(v); } }); else out.push({ t: 'slot', e: a, set: (x) => { call.args[i] = x; }, want: p?.type || 'any' }); });
  call.kw.forEach((q) => { out.push(q[0]); out.push({ t: 'slot', e: q[1], set: (x) => { q[1] = x; }, want: 'any' }); }); return out;
}
/** What a call does: { cat, toks, ps, ret, extras } */
export function callInfo(call, ctx) {
  const f = call.fn;
  if (f.k === 'attr') {
    const kind = kindOf(f.a, ctx.sym); const spec = kind && API[kind]?.[f.name];
    if (spec) {
      const ps = params(spec.sig); const tpl = SAY[kind]?.[f.name]; const cat = KCAT[kind] || 'func'; const toks = tpl ? callTokens(call, tpl, ps, ctx, f.a) : plainCall(call, ps, f.name, ctx, f.a); const extras = [];
      const has = (n) => ps.some((p) => p.name === n);
      if (tpl && has('velocity') && !/\{velocity\}/.test(tpl)) { const u = has('units_v') ? 'units_v' : 'units'; const v = getArg(call, ps, 'velocity'); if (v && !(v.k === 'const' && v.v === 'None')) { toks.push('at'); toks.push({ t: 'slot', e: v, set: (x) => setArg(call, ps, 'velocity', x), want: 'num' }); const src = getArg(call, ps, u); toks.push({ t: 'enum', group: 'vel', v: src ? exprSrc(src) : 'RPM', dim: !src, set: (x) => setArg(call, ps, u, expr(x)) }); extras.push(['Use the normal speed', () => { setArg(call, ps, u, null); setArg(call, ps, 'velocity', null); }]); } else extras.push(['Set the speed for this one', () => { setArg(call, ps, 'velocity', expr('50')); setArg(call, ps, u, expr('PERCENT')); }]); }
      if (has('wait')) { const w = getArg(call, ps, 'wait'); if (w && w.k === 'const' && w.v === 'False') { toks.push("and don't wait"); extras.push(['Wait until it is finished', () => setArg(call, ps, 'wait', null)]); } else extras.push(["Don't wait, carry on right away", () => setArg(call, ps, 'wait', expr('False'))]); }
      if (kind === 'Screen' && f.name === 'print') extras.push(['Add another value', () => call.args.push(expr('""'))]);
      return { cat, toks, ret: spec.ret, doc: spec.doc, extras };
    }
    const path = exprSrc(f); const mod = f.a.k === 'name' ? f.a.v : ''; const key = path.replace(/^urandom\./, 'random.'); if (mod && !ctx.vars.has(mod) && MODFN[key]) return { cat: 'math', toks: callTokens(call, MODFN[key], [], ctx), ret: 'num', extras: [] };
    return null;
  }
  if (f.k !== 'name') return null;
  if (ctx.funcs.has(f.v)) { const d = ctx.funcs.get(f.v); const toks = [{ t: 'fnname', v: f.v }]; call.args.forEach((a, i) => { if (d.params[i]) toks.push(d.params[i].name); toks.push({ t: 'slot', e: a, set: (x) => { call.args[i] = x; }, want: 'any' }); }); call.kw.forEach((q) => { toks.push(q[0]); toks.push({ t: 'slot', e: q[1], set: (x) => { q[1] = x; }, want: 'any' }); }); return { cat: 'func', toks: ['do', ...toks], ret: 'any', extras: [] }; }
  if (ctx.vars.has(f.v)) return null;
  if (f.v === 'print') return { cat: 'looks', toks: ['print', ...call.args.flatMap((a, i) => [...(i ? ['and'] : []), { t: 'slot', e: a, set: (x) => { call.args[i] = x; }, want: 'any' }]), ...call.kw.flatMap((q) => [q[0], { t: 'slot', e: q[1], set: (x) => { q[1] = x; }, want: 'any' }])], extras: [['Add another value', () => call.args.push(expr('""'))]] };
  if (FUNCS[f.v]) { const ps = params(FUNCS[f.v].sig); return { cat: f.v === 'Thread' ? 'event' : 'control', toks: FN[f.v] ? callTokens(call, FN[f.v], ps, ctx) : plainCall(call, ps, f.v, ctx), doc: FUNCS[f.v].doc, extras: [] }; }
  if (BUILT[f.v] && call.args.length && !call.kw.length && call.args.length === 1) return { cat: 'math', toks: callTokens(call, BUILT[f.v], [], ctx), ret: 'num', extras: [] };
  return null;
}

const OPS = { '+': '+', '-': '−', '*': '×', '/': '÷', '//': '÷ whole', '%': 'remainder', '**': 'to the power' };
const CMP = { '==': '=', '!=': '≠', '<': '<', '>': '>', '<=': '≤', '>=': '≥', in: 'is in', 'not in': "isn't in" };
/** Tokens for an expression, or null when it is a plain value or something only Python can show. */
export function exprInfo(e, ctx) {
  const s = (key, want) => ({ t: 'slot', e: e[key], set: (x) => { e[key] = x; }, want });
  if (e.k === 'call') { const i = callInfo(e, ctx); return i && { cat: i.cat, toks: i.toks, ret: i.ret, doc: i.doc }; }
  if (e.k === 'bin' && OPS[e.op]) return { cat: 'math', ret: 'num', toks: [s('a', 'num'), { t: 'op', v: e.op, options: Object.entries(OPS), set: (v) => { e.op = v; } }, s('b', 'num')] };
  if (e.k === 'cmp' && e.ops.length === 1 && CMP[e.ops[0]]) return { cat: 'math', ret: 'bool', toks: [s('a', 'any'), { t: 'op', v: e.ops[0], options: Object.entries(CMP), set: (v) => { e.ops[0] = v; } }, { t: 'slot', e: e.rest[0], set: (x) => { e.rest[0] = x; }, want: 'any' }] };
  if (e.k === 'bool') return { cat: 'math', ret: 'bool', toks: [s('a', 'bool'), { t: 'op', v: e.op, options: [['and', 'and'], ['or', 'or']], set: (v) => { e.op = v; } }, s('b', 'bool')] };
  if (e.k === 'not') return { cat: 'math', ret: 'bool', toks: ['not', s('a', 'bool')] };
  return null;
}

/** Tokens for a whole line. raw:true means "show it as Python". */
export function stmtInfo(s, ctx) {
  const slot = (o, key, want) => ({ t: 'slot', e: o[key], set: (x) => { o[key] = x; }, want }); const vname = (o, key) => ({ t: 'var', v: o[key].v, set: (v) => { o[key] = { k: 'name', v }; } });
  switch (s.k) {
    case 'expr': { if (s.e.k === 'call') { const i = callInfo(s.e, ctx); if (i) return i; } return { cat: 'python', raw: true, toks: [], extras: [] }; }
    case 'assign': if (s.targets.length === 1 && s.targets[0].k === 'name') return { cat: 'vars', toks: ['set', vname(s.targets, 0), 'to', slot(s, 'value', 'any')], extras: [] }; break;
    case 'aug': if (s.target.k === 'name' && (s.op === '+' || s.op === '-')) return { cat: 'vars', toks: [s.op === '+' ? 'change' : 'lower', vname(s, 'target'), 'by', slot(s, 'value', 'num')], extras: [] }; break;
    case 'if': return { cat: 'control', toks: ['if', slot(s, 'test', 'bool')], extras: [] };
    case 'while': {
      if (s.test.k === 'const' && s.test.v === 'True') return { cat: 'control', toks: ['forever'], extras: [] };
      const w = waitUntil(s); if (w) return { cat: 'control', toks: ['wait until', { t: 'slot', e: s.test.a, set: (x) => { s.test.a = x; }, want: 'bool' }], leaf: true, extras: [] };
      return { cat: 'control', toks: ['while', slot(s, 'test', 'bool')], extras: [] };
    }
    case 'for': { const it = s.iter; if (s.target.k === 'name' && it.k === 'call' && it.fn.k === 'name' && it.fn.v === 'range' && it.args.length === 1 && !it.kw.length) return { cat: 'control', toks: ['repeat', { t: 'slot', e: it.args[0], set: (x) => { it.args[0] = x; }, want: 'num' }, 'times, counting', vname(s, 'target')], extras: [] }; if (s.target.k === 'name') return { cat: 'control', toks: ['for each', vname(s, 'target'), 'in', slot(s, 'iter', 'any')], extras: [] }; break; }
    case 'def': return { cat: 'func', toks: [`to do ${s.name}` + (s.params.length ? ` with ${s.params.map((p) => p.name).join(', ')}` : '')], extras: [] };
    case 'return': return { cat: 'func', toks: s.value ? ['give back', slot(s, 'value', 'any')] : ['leave this function'], extras: [] };
    case 'break': return { cat: 'control', toks: ['leave the loop'], extras: [] }; case 'continue': return { cat: 'control', toks: ['go to the next round'], extras: [] };
    case 'pass': return { cat: 'control', toks: ['do nothing'], extras: [], pass: true };
    case 'global': case 'nonlocal': return { cat: 'vars', toks: ['use ' + s.names.join(', ') + ' from outside'], extras: [], quiet: true };
    case 'import': return { cat: 'python', toks: [], raw: true, extras: [] };
    default:
  }
  return { cat: 'python', raw: true, toks: [], extras: [] };
}
export function waitUntil(s) { if (s.k !== 'while' || s.test.k !== 'not') return false; const b = s.body.filter((x) => x.k !== 'comment'); return b.length === 1 && s.body.length === 1 && !s.tail && (b[0].k === 'pass' || (b[0].k === 'expr' && b[0].e.k === 'call' && b[0].e.fn.k === 'name' && ['wait', 'sleep'].includes(b[0].e.fn.v))); }

// ---- the same thing as plain text ----
export function exprText(e, ctx) {
  if (e.k === 'un' && e.a.k === 'num') return e.op + e.a.raw; if (e.k === 'const') return e.v.toLowerCase(); if (e.k === 'str') return `“${e.v}”`;
  const src = exprSrc(e, true); if (src in LABEL || /^(Color|SoundType|FontType)\.\w+$/.test(src)) return labelOf(src);
  const i = exprInfo(e, ctx); return i ? toksText(i.toks, ctx) : src;
}
export function toksText(toks, ctx) { return toks.map((t) => (typeof t === 'string' ? t : t.t === 'slot' ? exprText(t.e, ctx) : t.t === 'enum' ? labelOf(t.v) : t.t === 'op' ? (t.options.find(([k]) => k === t.v)?.[1] ?? t.v) : t.t === 'self' ? (t.options.find(([k]) => k === t.v)?.[1] ?? t.v) : t.v)).join(' ').replace(/ ([,%])/g, '$1'); }
export function stmtText(s, ctx) { const i = stmtInfo(s, ctx); return i.raw ? headSrc(s) : toksText(i.toks, ctx); }

/** Names the program makes: { vars:Set, funcs:Map(name -> def) } on top of the robot's own symbols. */
export function programNames(mod, sym) {
  const vars = new Set(), funcs = new Map(), extra = new Map(sym);
  const tgt = (t) => { if (t.k === 'name') { if (!sym.has(t.v)) vars.add(t.v); } else if (t.items) t.items.forEach(tgt); };
  const walk = (body) => { for (const s of body) { if (s.k === 'assign') { const c = s.value; if (c.k === 'call' && c.fn.k === 'name' && s.targets.length === 1 && s.targets[0].k === 'name' && (API[c.fn.v] || c.fn.v === 'Controller')) { extra.set(s.targets[0].v, c.fn.v); continue; } s.targets.forEach(tgt); } else if (s.k === 'for') tgt(s.target); else if (s.k === 'aug') tgt(s.target); else if (s.k === 'def') { funcs.set(s.name, s); s.params.forEach((p) => vars.add(p.name)); } if (s.body) walk(s.body); if (s.orelse) walk(s.orelse); } }; walk(mod.body);
  for (const f of funcs.keys()) vars.delete(f); return { sym: extra, vars, funcs };
}
export { isName };
