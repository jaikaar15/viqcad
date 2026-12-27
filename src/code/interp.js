// Runs the tree from python.js. Every function is a JavaScript generator, so many program threads can take turns, any
// line can be paused before it runs, and "wait" costs nothing. The host (sim.js) supplies the robot's own names.
//   yields {s: stmt}      before each statement (the runner uses it for highlighting, breakpoints and stepping)
//   yields {w: () => bool} to wait until something is true
import { PyError, walkStmts, walkExpr } from './python.js';

// ---------------- values ----------------
// int -> JS integer; float -> JS number, or F(v) when a float happens to be whole (so 10/2 prints 5.0, like Python).
export class F { constructor(v) { this.v = v; } }
export const float = (v) => (Number.isInteger(v) ? new F(v) : v);
export const isNum = (x) => typeof x === 'number' || x instanceof F;
const isFloat = (x) => x instanceof F || (typeof x === 'number' && !Number.isInteger(x));
export const num = (x, what = 'This') => { if (typeof x === 'number') return x; if (x instanceof F) return x.v; if (typeof x === 'boolean') return x ? 1 : 0; throw new PyError('TypeError', `${what} should be a number, but it is ${aType(x)}.`); };
export class Tuple extends Array { static get [Symbol.species]() { return Array; } }
export const tuple = (a) => { const t = new Tuple(); for (const x of a) t.push(x); return t; };
export class Range { constructor(a, b, s) { this.a = a; this.b = b; this.s = s; this.length = Math.max(0, Math.ceil((b - a) / s)); } }
export class Func { constructor(name, params, body, env, lam) { Object.assign(this, { name, params, body, env, lam }); } }
/** A function made of JavaScript. fn(args, kw, thread) returns a value, or a generator when it has to wait. */
export class Native { constructor(name, fn) { this.name = name; this.fn = fn; } }
/** Things from the robot: attrs is a plain object of values and Natives. */
export class Host { constructor(type, attrs = {}, repr) { this.type = type; this.attrs = attrs; this.repr = repr || `<${type}>`; } }
/** Named constants like FORWARD or Color.RED. */
export class Const { constructor(name, v, extra) { this.name = name; this.v = v; Object.assign(this, extra || {}); } }

const typeName = (x) => (x === null || x === undefined ? 'None' : typeof x === 'boolean' ? 'bool' : isFloat(x) ? 'float' : typeof x === 'number' ? 'int' : typeof x === 'string' ? 'str' : x instanceof Tuple ? 'tuple' : Array.isArray(x) ? 'list' : x instanceof Map ? 'dict' : x instanceof Range ? 'range' : x instanceof Func || x instanceof Native ? 'function' : x instanceof Host ? x.type : x instanceof Const ? 'constant' : 'object');
const aType = (x) => { const t = typeName(x); return t === 'None' ? 'None (nothing)' : ({ int: 'a whole number', float: 'a decimal number', str: 'text', bool: 'True/False', list: 'a list', tuple: 'a tuple', dict: 'a dict', function: 'a function' }[t] || 'a ' + t); };
export const truthy = (x) => !(x === null || x === undefined || x === false || x === 0 || x === '' || (x instanceof F && x.v === 0) || ((Array.isArray(x) || x instanceof Range) && !x.length) || (x instanceof Map && !x.size));

export function floatStr(v) {
  if (Number.isNaN(v)) return 'nan'; if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
  let s = String(v); if (Object.is(v, -0)) return '-0.0';
  const a = Math.abs(v);
  if (a >= 1e16 || (a !== 0 && a < 1e-4)) { s = v.toExponential(); s = s.replace(/e([+-])(\d)$/, 'e$10$2'); return s; }
  return Number.isInteger(v) ? s + '.0' : s;
}
export function str(x) { return typeof x === 'string' ? x : repr(x); }
export function repr(x, depth = 0) {
  if (x === null || x === undefined) return 'None';
  if (x === true) return 'True'; if (x === false) return 'False';
  if (isFloat(x)) return floatStr(num(x));
  if (typeof x === 'number') return String(x);
  if (typeof x === 'string') { const q = x.includes("'") && !x.includes('"') ? '"' : "'"; return q + x.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t').split(q).join('\\' + q) + q; }
  if (depth > 6) return '...';
  if (x instanceof Tuple) return '(' + [...x].map((y) => repr(y, depth + 1)).join(', ') + (x.length === 1 ? ',' : '') + ')';
  if (Array.isArray(x)) return '[' + x.map((y) => repr(y, depth + 1)).join(', ') + ']';
  if (x instanceof Map) return '{' + [...x.values()].map(([k, v]) => repr(k, depth + 1) + ': ' + repr(v, depth + 1)).join(', ') + '}';
  if (x instanceof Range) return `range(${x.a}, ${x.b}${x.s !== 1 ? ', ' + x.s : ''})`;
  if (x instanceof Func || x instanceof Native) return `<function ${x.name}>`;
  if (x instanceof Const) return x.name;
  if (x instanceof Host) return x.repr;
  return String(x);
}
// dict = Map from a plain key to [key, value]
const hkey = (k) => { if (isNum(k) || typeof k === 'boolean') return 'n' + num(k); if (typeof k === 'string') return 's' + k; if (k instanceof Tuple) return 't' + [...k].map(hkey).join('|'); if (Array.isArray(k) || k instanceof Map) throw new PyError('TypeError', `A dict key can't be ${aType(k)}.`); return k; };
export const dict = (pairs) => { const m = new Map(); for (const [k, v] of pairs) m.set(hkey(k), [k, v]); return m; };
export function eq(a, b) {
  if (a === b) return true; if (a == null || b == null) return a == b; // eslint-disable-line eqeqeq
  const na = isNum(a) || typeof a === 'boolean', nb = isNum(b) || typeof b === 'boolean';
  if (na && nb) return num(a) === num(b);
  if (Array.isArray(a) && Array.isArray(b)) return (a instanceof Tuple) === (b instanceof Tuple) && a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (a instanceof Map && b instanceof Map) return a.size === b.size && [...a].every(([k, v]) => b.has(k) && eq(v[1], b.get(k)[1]));
  if (a instanceof Const && b instanceof Const) return a.name === b.name;
  return false;
}
function less(a, b, op) {
  if ((isNum(a) || typeof a === 'boolean') && (isNum(b) || typeof b === 'boolean')) return num(a) < num(b);
  if (typeof a === 'string' && typeof b === 'string') return a < b;
  if (Array.isArray(a) && Array.isArray(b)) { for (let i = 0; i < Math.min(a.length, b.length); i++) if (!eq(a[i], b[i])) return less(a[i], b[i], op); return a.length < b.length; }
  throw new PyError('TypeError', `Can't use ${op} between ${aType(a)} and ${aType(b)}.`);
}
export function iterate(x) {
  if (Array.isArray(x)) return x[Symbol.iterator](); if (typeof x === 'string') return x[Symbol.iterator]();
  if (x instanceof Range) return (function* () { for (let i = 0; i < x.length; i++) yield x.a + i * x.s; })();
  if (x instanceof Map) return [...x.values()].map((v) => v[0])[Symbol.iterator]();
  throw new PyError('TypeError', isNum(x) ? `Can't loop over a number. Did you mean range(${str(x)})?` : `Can't loop over ${aType(x)}.`);
}
/** Refuse to build something so big that it would freeze the page (a real Brain runs out of memory far sooner). */
const room = (n, what = 'list') => { if (n > (what === 'list' ? 1e5 : 1e6)) throw new PyError('MemoryError', `This ${what} would get too long for the Brain (${n >= 1e15 ? 'over a quadrillion' : Math.round(n).toLocaleString('en-US')} ${what === 'list' ? 'items' : 'letters'}).`); };
const toList = (x) => { if (x instanceof Range) room(x.length); return [...iterate(x)]; };
const finite = (r) => { if (!Number.isFinite(r)) throw new PyError('OverflowError', 'That number is too big to work out.'); return r; };

// ---------------- operators ----------------
export function binop(op, a, b) {
  const na = isNum(a) || typeof a === 'boolean', nb = isNum(b) || typeof b === 'boolean';
  if (na && nb) {
    const x = num(a), y = num(b), fl = isFloat(a) || isFloat(b); const out = (v) => (fl ? float(v) : v);
    switch (op) {
      case '+': return out(x + y); case '-': return out(x - y); case '*': return out(x * y);
      case '/': if (y === 0) throw new PyError('ZeroDivisionError', "Can't divide by zero."); return float(x / y);
      case '//': if (y === 0) throw new PyError('ZeroDivisionError', "Can't divide by zero."); return out(Math.floor(x / y));
      case '%': if (y === 0) throw new PyError('ZeroDivisionError', "Can't divide by zero."); { const r = x % y; return out(r !== 0 && (r < 0) !== (y < 0) ? r + y : r + 0); }
      case '**': finite(x ** y); return fl || y < 0 ? float(x ** y) : x ** y;
      default: if (fl) throw new PyError('TypeError', `${op} only works on whole numbers.`); return { '&': x & y, '|': x | y, '^': x ^ y, '<<': op === '<<' ? finite(x * 2 ** y) : 0, '>>': Math.floor(x / 2 ** y) }[op];
    }
  }
  if (op === '+') {
    if (typeof a === 'string' && typeof b === 'string') { room(a.length + b.length, 'text'); return a + b; }
    if (Array.isArray(a) && Array.isArray(b)) room(a.length + b.length);
    if (a instanceof Tuple && b instanceof Tuple) return tuple([...a, ...b]);
    if (Array.isArray(a) && Array.isArray(b) && !(a instanceof Tuple) && !(b instanceof Tuple)) return [...a, ...b];
    if (typeof a === 'string' || typeof b === 'string') throw new PyError('TypeError', `Can't add text and ${aType(typeof a === 'string' ? b : a)}. Wrap it in str( ) first, like "score " + str(x).`);
  }
  if (op === '*') { const [s, n] = nb ? [a, b] : [b, a]; if (isNum(n) && !isFloat(n)) { if (typeof s === 'string') { room(s.length * n, 'text'); return s.repeat(Math.max(0, n)); } if (Array.isArray(s)) { room(s.length * n); const o = []; for (let i = 0; i < n && s.length; i++) for (const q of s) o.push(q); return s instanceof Tuple ? tuple(o) : o; } } }
  if (op === '%' && typeof a === 'string') return percentFormat(a, b);
  throw new PyError('TypeError', `Can't use ${op} between ${aType(a)} and ${aType(b)}.` + (a == null || b == null ? ' (Does a function forget to return something?)' : ''));
}
function compare(op, a, b) {
  switch (op) {
    case '==': return eq(a, b); case '!=': return !eq(a, b);
    case '<': return less(a, b, op); case '>': return less(b, a, op); case '<=': return !less(b, a, op); case '>=': return !less(a, b, op);
    case 'is': return a === b || (a == null && b == null) || (a instanceof Const && eq(a, b)) || (isNum(a) && isNum(b) && eq(a, b)); case 'is not': return !compare('is', a, b);
    case 'in': if (typeof b === 'string') { if (typeof a !== 'string') throw new PyError('TypeError', `Can only look for text inside text, not ${aType(a)}.`); return b.includes(a); } if (b instanceof Map) return b.has(hkey(a)); if (b instanceof Range) { const i = isNum(a) ? (num(a) - b.a) / b.s : -1; return Number.isInteger(i) && i >= 0 && i < b.length; } return toList(b).some((x) => eq(x, a));
    case 'not in': return !compare('in', a, b);
    default: throw new Error(op);
  }
}
export function format(v, spec) {
  if (!spec) return str(v);
  const m = /^(?:(.)?([<>=^]))?([+\- ])?(0)?(\d+)?(,)?(?:\.(\d+))?([bcdeEfFgGnosxX%])?$/.exec(spec);
  if (!m) throw new PyError('ValueError', `Python doesn't know the format "${spec}".`);
  let [, fill = ' ', align, sign, zero, width, comma, prec, type] = m; let s, neg = ''; if (prec != null) prec = Math.min(100, +prec);
  if (isNum(v) || typeof v === 'boolean') {
    let x = num(v); if (x < 0 || Object.is(x, -0)) { neg = '-'; x = -x; } else if (sign === '+' || sign === ' ') neg = sign;
    if (type === 'd' && isFloat(v)) throw new PyError('ValueError', ':d only works on whole numbers. Use :.0f, or int( ).');
    if (type === 'f' || type === 'F') s = x.toFixed(prec == null ? 6 : +prec); else if (type === '%') s = (x * 100).toFixed(prec == null ? 6 : +prec) + '%';
    else if (type === 'e' || type === 'E') s = x.toExponential(prec == null ? 6 : +prec).replace(/e([+-])(\d)$/, 'e$10$2'); else if (type === 'x') s = x.toString(16); else if (type === 'X') s = x.toString(16).toUpperCase(); else if (type === 'b') s = x.toString(2); else if (type === 'o') s = x.toString(8);
    else if (type === 'g' || prec != null) s = String(+x.toPrecision(Math.max(1, prec == null ? 6 : +prec))); else s = isFloat(v) ? floatStr(x) : String(x);
    if (comma) s = s.replace(/^\d+/, (d) => d.replace(/\B(?=(\d{3})+$)/g, ','));
    align ||= '>'; if (zero && !m[2]) { align = '='; fill = '0'; }
  } else { if (type && type !== 's') throw new PyError('ValueError', `:${type} only works on numbers, but this is ${aType(v)}.`); s = str(v); if (prec != null) s = s.slice(0, +prec); align ||= '<'; }
  const pad = Math.max(0, (+width || 0) - s.length - neg.length); room(pad, 'text');
  if (align === '=') return neg + fill.repeat(pad) + s; s = neg + s;
  return align === '<' ? s + fill.repeat(pad) : align === '>' ? fill.repeat(pad) + s : fill.repeat(Math.floor(pad / 2)) + s + fill.repeat(Math.ceil(pad / 2));
}
function percentFormat(s, arg) {
  const args = arg instanceof Tuple ? [...arg] : [arg]; let i = 0;
  return s.replace(/%([-+0 ]*)(\d+)?(?:\.(\d+))?([dfsgxiXr%])/g, (_, fl, w, p, t) => {
    if (t === '%') return '%'; if (i >= args.length) throw new PyError('TypeError', 'There are more % signs than values.'); const v = args[i++];
    if (t === 's' || t === 'r') return format(t === 'r' ? repr(v) : str(v), (fl.includes('-') ? '<' : '>') + (w || '') + (p ? '.' + p : ''));
    const x = t === 'd' || t === 'i' ? Math.trunc(num(v)) : v;
    return format(x, (fl.includes('-') ? '<' : '') + (fl.includes('+') ? '+' : '') + (fl.includes('0') ? '0' : '') + (w || '') + (p ? '.' + p : '') + (t === 'i' ? 'd' : t));
  });
}

// ---------------- names ----------------
class Env {
  constructor(vars, parent, locals, fname) { this.vars = vars; this.parent = parent; this.locals = locals; this.fname = fname; }
}
export function suggest(name, options) {
  const lower = name.toLowerCase(); let best = null, bd = Math.max(2, Math.ceil(name.length / 3)) + 0.5;
  for (const o of options) {
    if (o.toLowerCase() === lower) return o;
    const a = lower, b = o.toLowerCase(); if (Math.abs(a.length - b.length) > bd) continue;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    const d = prev[b.length] + (o[0] === name[0] ? 0 : 0.25); if (d < bd) { bd = d; best = o; } // same capital letter first: drivetrain before DriveTrain
  }
  return best;
}
const did = (s) => (s ? ` Did you mean ${s}?` : '');

/** Names a function body gives a value to (they're local unless "global" says otherwise). */
function localsOf(def) {
  if (def._locals) return def._locals;
  const set = new Set(def.params.map((q) => q.name)), glob = new Set(), nonl = new Set();
  const tgt = (t) => { if (t.k === 'name') set.add(t.v); else if (t.k === 'tuple' || t.k === 'list') t.items.forEach(tgt); };
  const walk = (body) => { for (const s of body) { if (s.k === 'global') s.names.forEach((n) => glob.add(n)); else if (s.k === 'nonlocal') s.names.forEach((n) => nonl.add(n)); else if (s.k === 'assign') s.targets.forEach(tgt); else if (s.k === 'aug' || s.k === 'for') tgt(s.target); else if (s.k === 'def') set.add(s.name); else if (s.k === 'import') s.names.forEach(([a, b]) => set.add(b || a)); if (s.k !== 'def') { if (s.body) walk(s.body); if (s.orelse) walk(s.orelse); } } };
  if (Array.isArray(def.body)) walk(def.body);
  for (const g of glob) set.delete(g); for (const g of nonl) set.delete(g);
  return (def._locals = { set, glob, nonl });
}

const BREAK = { break: 1 }, CONTINUE = { continue: 1 };

// ---------------- the interpreter ----------------
export class Interp {
  constructor(host) { this.globals = new Map(); this.host = host; this.builtins = makeBuiltins(this); }

  lookup(name, env, line) {
    for (let e = env; e; e = e.parent) {
      if (e.vars.has(name)) return e.vars.get(name);
      if (e.locals?.has(name)) throw new PyError('UnboundLocalError', this.globals.has(name) ? `"${name}" is given a value inside ${e.fname}(), so Python treats it as a new variable there. To use the one from outside, put "global ${name}" at the top of ${e.fname}().` : `"${name}" is used before it has a value.`, line);
    }
    if (this.globals.has(name)) return this.globals.get(name);
    if (name in this.builtins) return this.builtins[name];
    throw new PyError('NameError', `"${name}" isn't defined.` + did(suggest(name, [...(env ? env.vars.keys() : []), ...this.globals.keys(), ...Object.keys(this.builtins)])), line);
  }
  setName(name, v, env) {
    if (!env) { this.globals.set(name, v); return; }
    if (env.glob?.has(name)) { this.globals.set(name, v); return; }
    if (env.nonl?.has(name)) { for (let e = env.parent; e; e = e.parent) if (e.vars.has(name)) { e.vars.set(name, v); return; } }
    env.vars.set(name, v);
  }

  *runModule(mod, th) { yield* this.block(mod.body, null, th); }

  *block(body, env, th) {
    for (const s of body) { const r = yield* this.stmt(s, env, th); if (r) return r; }
    return null;
  }
  *stmt(s, env, th) {
    if (s.k === 'comment') return null;
    yield { s, env };
    try {
      switch (s.k) {
        case 'expr': yield* this.ev(s.e, env, th); return null;
        case 'assign': { const v = yield* this.ev(s.value, env, th); for (const t of s.targets) yield* this.assign(t, v, env, th); return null; }
        case 'aug': {
          const t = s.target;
          if (t.k === 'name') { const cur = this.lookup(t.v, env, s.line); const v = yield* this.ev(s.value, env, th); this.setName(t.v, this.augment(s.op, cur, v), env); }
          else if (t.k === 'index') { const o = yield* this.ev(t.a, env, th), i = yield* this.ev(t.i, env, th); const v = yield* this.ev(s.value, env, th); this.setItem(o, i, this.augment(s.op, this.getItem(o, i), v)); }
          else { const o = yield* this.ev(t.a, env, th); const v = yield* this.ev(s.value, env, th); this.setAttr(o, t.name, this.augment(s.op, this.getAttr(o, t.name), v)); }
          return null;
        }
        case 'pass': case 'global': case 'nonlocal': return null;
        case 'break': return BREAK; case 'continue': return CONTINUE;
        case 'return': return { value: s.value ? yield* this.ev(s.value, env, th) : null };
        case 'if': { const c = truthy(yield* this.ev(s.test, env, th)); const b = c ? s.body : s.orelse; return b ? yield* this.block(b, env, th) : null; }
        case 'while': {
          let first = true;
          for (;;) {
            if (!first) yield { s, env, again: true }; first = false;
            if (!truthy(yield* this.ev(s.test, env, th))) return null;
            const r = yield* this.block(s.body, env, th);
            if (r === BREAK) return null; if (r && r !== CONTINUE) return r;
          }
        }
        case 'for': {
          const it = iterate(yield* this.ev(s.iter, env, th)); let first = true;
          for (;;) {
            if (!first) yield { s, env, again: true }; first = false;
            const n = it.next(); if (n.done) return null;
            yield* this.assign(s.target, n.value, env, th);
            const r = yield* this.block(s.body, env, th);
            if (r === BREAK) return null; if (r && r !== CONTINUE) return r;
          }
        }
        case 'def': { const ps = []; for (const q of s.params) ps.push({ name: q.name, def: q.def ? yield* this.ev(q.def, env, th) : undefined }); const f = new Func(s.name, ps, s.body, env); f.node = s; this.setName(s.name, f, env); return null; }
        case 'import': this.doImport(s, env); return null;
        default: throw new Error('stmt ' + s.k);
      }
    } catch (e) { throw tag(e, s.line); }
  }
  augment(op, cur, v) { if (op === '+' && Array.isArray(cur) && !(cur instanceof Tuple)) { const q = toList(v); room(cur.length + q.length); for (const x of q) cur.push(x); return cur; } /* copied first, for a += a */ return binop(op, cur, v); }

  doImport(s, env) {
    const mods = this.host.modules; const get = (m) => { if (!(m in mods)) throw new PyError('ImportError', `VIQCAD doesn't have a module called "${m}".` + did(suggest(m, Object.keys(mods))), s.line); return mods[m]; };
    if (!s.from) { for (const [a, b] of s.names) this.setName(b || a, get(a), env); return; }
    const m = get(s.from);
    for (const [a, b] of s.names) {
      if (a === '*') { if (m !== mods.vex) for (const [k, v] of Object.entries(m.attrs)) this.setName(k, v, env); continue; }
      const v = m === mods.vex ? this.builtins[a] : m.attrs[a];
      if (v === undefined) throw new PyError('ImportError', `"${s.from}" has nothing called "${a}".` + did(suggest(a, Object.keys(m.attrs))), s.line);
      this.setName(b || a, v, env);
    }
  }

  *assign(t, v, env, th) {
    if (t.k === 'name') { this.setName(t.v, v, env); return; }
    if (t.k === 'tuple' || t.k === 'list') { const vs = toList(v); if (vs.length !== t.items.length) throw new PyError('ValueError', `There are ${t.items.length} names on the left but ${vs.length} value${vs.length === 1 ? '' : 's'} on the right.`); for (let i = 0; i < vs.length; i++) yield* this.assign(t.items[i], vs[i], env, th); return; }
    if (t.k === 'index') { const o = yield* this.ev(t.a, env, th), i = yield* this.ev(t.i, env, th); this.setItem(o, i, v); return; }
    if (t.k === 'attr') { const o = yield* this.ev(t.a, env, th); this.setAttr(o, t.name, v); return; }
    throw new PyError('TypeError', "Can't give that a value.");
  }
  setItem(o, i, v) {
    if (o instanceof Tuple) throw new PyError('TypeError', "A tuple can't be changed. Use a list: [ ].");
    if (Array.isArray(o)) { o[this.idx(o, i)] = v; return; }
    if (o instanceof Map) { o.set(hkey(i), [i, v]); return; }
    throw new PyError('TypeError', `Can't change part of ${aType(o)}.`);
  }
  idx(o, i, len = o.length) {
    if (!isNum(i) || isFloat(i)) throw new PyError('TypeError', `A position in a list has to be a whole number, but this is ${aType(i)}.`);
    const n = i < 0 ? i + len : i; if (n < 0 || n >= len) throw new PyError('IndexError', `Position ${i} is past the end. There ${len === 1 ? 'is' : 'are'} ${len} item${len === 1 ? '' : 's'}${len ? `, numbered 0 to ${len - 1}` : ''}.`); return n;
  }
  getItem(o, i) {
    if (o instanceof Map) { const e = o.get(hkey(i)); if (!e) throw new PyError('KeyError', `This dict has no ${repr(i)}.`); return e[1]; }
    if (Array.isArray(o) || typeof o === 'string') return o[this.idx(o, i)];
    if (o instanceof Range) return o.a + this.idx(o, i) * o.s;
    throw new PyError('TypeError', `Can't use [ ] on ${aType(o)}.`);
  }
  getAttr(o, name) {
    if (o instanceof Host) {
      if (name in o.attrs) return o.attrs[name];
      throw new PyError('AttributeError', `${o.label || o.type} doesn't have "${name}".` + did(suggest(name, Object.keys(o.attrs))));
    }
    if (o instanceof Const && o.attrs && name in o.attrs) return o.attrs[name];
    const m = methodOf(o, name); if (m) return m;
    throw new PyError('AttributeError', o == null ? `This is None (nothing), so it has no "${name}".` : `${aType(o)[0].toUpperCase() + aType(o).slice(1)} doesn't have "${name}".` + did(suggest(name, methodNames(o))));
  }
  setAttr(o, name, v) { if (o instanceof Host && o.set) { o.set(name, v); return; } throw new PyError('AttributeError', `Can't set "${name}" on ${aType(o)}.`); }

  *call(f, args, kw, th, line) {
    if (f instanceof Native) { const r = f.fn(args, kw, th); return r && typeof r.next === 'function' && !(Array.isArray(r)) ? yield* r : r === undefined ? null : r; }
    if (f instanceof Host && f.call) { const r = f.call(args, kw, th); return r && typeof r.next === 'function' ? yield* r : r === undefined ? null : r; }
    if (!(f instanceof Func)) throw new PyError('TypeError', `${aType(f)[0].toUpperCase() + aType(f).slice(1)} can't be used like a function with ( ).`, line);
    if (th.frames.length > 80) throw new PyError('RecursionError', `${f.name}() keeps calling itself and never stops.`, line);
    const env = new Env(new Map(), f.env, null, f.name); const nm = f.name || 'This function';
    if (args.length > f.params.length) throw new PyError('TypeError', `${nm}() takes ${f.params.length} value${f.params.length === 1 ? '' : 's'} but got ${args.length}.`, line);
    f.params.forEach((q, i) => { if (i < args.length) env.vars.set(q.name, args[i]); });
    for (const k of Object.keys(kw || {})) { if (!f.params.some((q) => q.name === k)) throw new PyError('TypeError', `${nm}() has no input called "${k}".` + did(suggest(k, f.params.map((q) => q.name))), line); if (env.vars.has(k)) throw new PyError('TypeError', `${nm}() got "${k}" twice.`, line); env.vars.set(k, kw[k]); }
    for (const q of f.params) if (!env.vars.has(q.name)) { if (q.def === undefined) throw new PyError('TypeError', `${nm}() needs a value for "${q.name}".`, line); env.vars.set(q.name, q.def); }
    if (f.lam) return yield* this.ev(f.body, env, th);
    const L = localsOf(f.node); env.locals = L.set; env.glob = L.glob; env.nonl = L.nonl;
    th.frames.push({ name: f.name, env, line });
    try { const r = yield* this.block(f.body, env, th); return r && 'value' in r ? r.value : null; } finally { th.frames.pop(); }
  }

  *ev(e, env, th) {
    switch (e.k) {
      case 'num': return e.float ? float(e.v) : e.v;
      case 'str': return e.v;
      case 'const': return e.v === 'True' ? true : e.v === 'False' ? false : null;
      case 'name': return this.lookup(e.v, env, e.line);
      case 'fstr': { let out = ''; for (const q of e.parts) { if (q.s != null) { out += q.s; continue; } const v = yield* this.ev(q.e, env, th); let fmt = q.fmt; if (fmt.includes('{')) { const m = /\{(\w+)\}/.exec(fmt); if (m) fmt = fmt.replace(m[0], str(this.lookup(m[1], env, e.line))); } out += format(q.conv ? (q.conv === 's' ? str(v) : repr(v)) : v, fmt); } return out; }
      case 'list': { const o = []; for (const x of e.items) o.push(yield* this.ev(x, env, th)); return o; }
      case 'tuple': { const o = []; for (const x of e.items) o.push(yield* this.ev(x, env, th)); return tuple(o); }
      case 'dict': { const o = []; for (const [a, b] of e.items) o.push([yield* this.ev(a, env, th), yield* this.ev(b, env, th)]); return dict(o); }
      case 'un': { const v = yield* this.ev(e.a, env, th); const x = num(v, `The value after ${e.op}`); return e.op === '-' ? (isFloat(v) ? float(-x) : x === 0 ? 0 : -x) : e.op === '+' ? v : ~x; }
      case 'not': return !truthy(yield* this.ev(e.a, env, th));
      case 'bool': { const a = yield* this.ev(e.a, env, th); return e.op === 'and' ? (truthy(a) ? yield* this.ev(e.b, env, th) : a) : truthy(a) ? a : yield* this.ev(e.b, env, th); }
      case 'bin': { const a = yield* this.ev(e.a, env, th); const b = yield* this.ev(e.b, env, th); return binop(e.op, a, b); }
      case 'cmp': { let a = yield* this.ev(e.a, env, th); for (let i = 0; i < e.ops.length; i++) { const b = yield* this.ev(e.rest[i], env, th); if (!compare(e.ops[i], a, b)) return false; a = b; } return true; }
      case 'cond': return truthy(yield* this.ev(e.test, env, th)) ? yield* this.ev(e.a, env, th) : yield* this.ev(e.b, env, th);
      case 'lambda': { const ps = []; for (const q of e.params) ps.push({ name: q.name, def: q.def ? yield* this.ev(q.def, env, th) : undefined }); return new Func('lambda', ps, e.body, env, true); }
      case 'attr': return this.getAttr(yield* this.ev(e.a, env, th), e.name);
      case 'index': return this.getItem(yield* this.ev(e.a, env, th), yield* this.ev(e.i, env, th));
      case 'slice': {
        const o = yield* this.ev(e.a, env, th); const g = []; for (const x of [e.lo, e.hi, e.st]) g.push(x ? yield* this.ev(x, env, th) : null);
        if (!Array.isArray(o) && typeof o !== 'string') throw new PyError('TypeError', `Can't take a slice of ${aType(o)}.`);
        const n = o.length, st = g[2] == null ? 1 : num(g[2]); if (!st) throw new PyError('ValueError', "A slice can't step by 0."); const cl = (v, d) => (v == null ? d : Math.max(st < 0 ? -1 : 0, Math.min(st < 0 ? n - 1 : n, num(v) < 0 ? num(v) + n : num(v))));
        const out = []; for (let i = cl(g[0], st < 0 ? n - 1 : 0), end = cl(g[1], st < 0 ? -1 : n); st < 0 ? i > end : i < end; i += st) out.push(o[i]);
        return typeof o === 'string' ? out.join('') : o instanceof Tuple ? tuple(out) : out;
      }
      case 'comp': {
        const inner = new Env(new Map(), env, null, env?.fname); const out = []; let guard = 0;
        for (const v of iterate(yield* this.ev(e.iter, env, th))) { if (++guard > 100000) throw new PyError('MemoryError', 'This list is too long for the Brain.', e.line); yield* this.assign(e.target, v, inner, th); let ok = true; for (const c of e.conds) if (!truthy(yield* this.ev(c, inner, th))) { ok = false; break; } if (ok) out.push(yield* this.ev(e.e, inner, th)); }
        return out;
      }
      case 'call': {
        const f = yield* this.ev(e.fn, env, th); const args = []; for (const a of e.args) args.push(yield* this.ev(a, env, th));
        const kw = {}; for (const [n, v] of e.kw) kw[n] = yield* this.ev(v, env, th);
        try { return yield* this.call(f, args, kw, th, e.line); } catch (x) { throw tag(x, e.line); }
      }
      default: throw new Error('ev ' + e.k);
    }
  }
}
const tag = (e, line) => { if (e instanceof PyError) { if (e.line == null) e.line = line; return e; } if (e instanceof RangeError && /call stack/i.test(e.message)) return new PyError('RecursionError', 'The program is nested too deeply.', line); return e; };

/** Read named or positional values for a built-in: bind('spin_for', ['direction', ['angle'], ['units', DEGREES]], args, kw) */
export function bind(name, spec, args, kw = {}) {
  const names = spec.map((s) => (Array.isArray(s) ? s[0] : s)); const out = [];
  if (args.length > spec.length) throw new PyError('TypeError', `${name}() takes at most ${spec.length} value${spec.length === 1 ? '' : 's'} but got ${args.length}.`);
  for (const k of Object.keys(kw)) { const i = names.indexOf(k); if (i < 0) throw new PyError('TypeError', `${name}() has no input called "${k}".` + did(suggest(k, names))); if (i < args.length) throw new PyError('TypeError', `${name}() got "${k}" twice.`); }
  spec.forEach((s, i) => { const nm = names[i]; if (i < args.length) out.push(args[i]); else if (nm in kw) out.push(kw[nm]); else if (Array.isArray(s) && s.length > 1) out.push(s[1]); else throw new PyError('TypeError', `${name}() needs a value for "${nm}".`); });
  return out;
}

// ---------------- built-in functions and methods ----------------
function makeBuiltins(I) {
  const B = {}; const def = (n, f) => { B[n] = new Native(n, f); };
  const seq = (n, a) => (a.length === 1 && !isNum(a[0]) ? toList(a[0]) : a);
  def('print', (a, kw) => { I.host.print(a.map(str).join('sep' in kw ? str(kw.sep) : ' ') + ('end' in kw ? str(kw.end) : '\n')); });
  def('range', (a) => { if (!a.length || a.length > 3) throw new PyError('TypeError', 'range() takes 1 to 3 values.'); const v = a.map((x) => { if (isFloat(x)) throw new PyError('TypeError', `range() needs whole numbers. Use int(${str(x)}).`); return num(x, 'The value in range()'); }); if (v[2] === 0) throw new PyError('ValueError', "range() can't step by 0."); return v.length === 1 ? new Range(0, v[0], 1) : new Range(v[0], v[1], v[2] ?? 1); });
  def('len', (a) => { const x = a[0]; if (typeof x === 'string' || Array.isArray(x) || x instanceof Range) return x.length; if (x instanceof Map) return x.size; throw new PyError('TypeError', `len() can't measure ${aType(x)}.`); });
  def('abs', (a) => { const v = Math.abs(num(a[0])); return isFloat(a[0]) ? float(v) : v; });
  def('min', (a) => { const s = seq('min', a); if (!s.length) throw new PyError('ValueError', 'min() got an empty list.'); return s.reduce((x, y) => (less(y, x, '<') ? y : x)); });
  def('max', (a) => { const s = seq('max', a); if (!s.length) throw new PyError('ValueError', 'max() got an empty list.'); return s.reduce((x, y) => (less(x, y, '<') ? y : x)); });
  def('sum', (a) => toList(a[0]).reduce((x, y) => binop('+', x, y), a[1] ?? 0));
  def('round', (a) => {
    const v = num(a[0]); const even = (x) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r; };
    if (a[1] == null) return even(v) + 0; if (!isFloat(a[0])) { const q = 10 ** -num(a[1]); return num(a[1]) >= 0 ? v : even(v / q) * q; } const k = 10 ** num(a[1]); return float(num(a[1]) >= 0 ? +v.toFixed(Math.min(15, num(a[1]))) : even(v * k) / k);
  });
  def('int', (a) => { const x = a[0]; if (x === undefined) return 0; if (typeof x === 'string') { const s = x.trim(), base = a[1] ? num(a[1]) : 10; if (base === 10 ? !/^[+-]?\d+$/.test(s) : Number.isNaN(parseInt(s, base))) throw new PyError('ValueError', `Can't turn ${repr(x)} into a whole number.`); return parseInt(s, base); } return Math.trunc(num(x)) + 0; });
  def('float', (a) => { const x = a[0]; if (x === undefined) return float(0); if (typeof x === 'string') { const v = Number(x.trim()); if (!x.trim() || Number.isNaN(v)) throw new PyError('ValueError', `Can't turn ${repr(x)} into a number.`); return float(v); } return float(num(x)); });
  def('str', (a) => (a.length ? str(a[0]) : '')); def('repr', (a) => repr(a[0])); def('bool', (a) => truthy(a[0]));
  def('list', (a) => (a.length ? toList(a[0]) : [])); def('tuple', (a) => tuple(a.length ? toList(a[0]) : []));
  def('dict', (a, kw) => dict([...(a[0] instanceof Map ? a[0].values() : a.length ? toList(a[0]).map((q) => [q[0], q[1]]) : []), ...Object.entries(kw)]));
  def('sorted', function* (a, kw, th) { return yield* sortList(I, toList(a[0]), kw, th); });
  def('reversed', (a) => toList(a[0]).reverse()); def('enumerate', (a, kw) => toList(a[0]).map((x, i) => tuple([i + num(a[1] ?? kw.start ?? 0), x])));
  def('zip', (a) => { const l = a.map(toList); const n = Math.min(...l.map((x) => x.length)); return Array.from({ length: l.length ? n : 0 }, (_, i) => tuple(l.map((x) => x[i]))); });
  def('any', (a) => toList(a[0]).some(truthy)); def('all', (a) => toList(a[0]).every(truthy));
  def('map', function* (a, kw, th) { const o = []; const ls = a.slice(1).map(toList); for (let i = 0; i < Math.min(...ls.map((x) => x.length)); i++) o.push(yield* I.call(a[0], ls.map((l) => l[i]), {}, th)); return o; });
  def('filter', function* (a, kw, th) { const o = []; for (const x of toList(a[1])) if (truthy(a[0] == null ? x : yield* I.call(a[0], [x], {}, th))) o.push(x); return o; });
  def('divmod', (a) => tuple([binop('//', a[0], a[1]), binop('%', a[0], a[1])])); def('pow', (a) => (a[2] == null ? binop('**', a[0], a[1]) : binop('%', binop('**', a[0], a[1]), a[2])));
  def('chr', (a) => String.fromCodePoint(num(a[0]))); def('ord', (a) => { if (typeof a[0] !== 'string' || [...a[0]].length !== 1) throw new PyError('TypeError', 'ord() needs one letter.'); return a[0].codePointAt(0); });
  def('hex', (a) => { const v = num(a[0]); return (v < 0 ? '-' : '') + '0x' + Math.abs(v).toString(16); }); def('bin', (a) => { const v = num(a[0]); return (v < 0 ? '-' : '') + '0b' + Math.abs(v).toString(2); });
  def('type', (a) => new Const(`<class '${typeName(a[0])}'>`));
  def('isinstance', (a) => { const names = (a[1] instanceof Tuple ? [...a[1]] : [a[1]]).map((x) => x?.name); return names.includes(typeName(a[0])) || (names.includes('int') && typeof a[0] === 'boolean'); });
  def('callable', (a) => a[0] instanceof Func || a[0] instanceof Native);
  Object.assign(B, I.host.names || {});
  return B;
}
function* sortList(I, list, kw, th) {
  const keys = []; for (const x of list) keys.push([kw.key ? yield* I.call(kw.key, [x], {}, th) : x, x]);
  keys.sort((a, b) => (less(a[0], b[0], '<') ? -1 : less(b[0], a[0], '<') ? 1 : 0)); if (truthy(kw.reverse)) keys.reverse(); return keys.map((k) => k[1]);
}
const S = { // text
  upper: (s) => s.toUpperCase(), lower: (s) => s.toLowerCase(), strip: (s, c) => (c == null ? s.trim() : trimSet(s, c, 3)), lstrip: (s, c) => (c == null ? s.trimStart() : trimSet(s, c, 1)), rstrip: (s, c) => (c == null ? s.trimEnd() : trimSet(s, c, 2)),
  split: (s, sep, max) => { if (sep == null) return s.trim() ? s.trim().split(/\s+/) : []; if (sep === '') throw new PyError('ValueError', "Can't split on empty text."); const p = s.split(sep); return max == null || p.length <= max + 1 ? p : [...p.slice(0, max), p.slice(max).join(sep)]; },
  join: (s, l) => toList(l).map((x) => { if (typeof x !== 'string') throw new PyError('TypeError', `join() needs a list of text, but it has ${aType(x)} in it.`); return x; }).join(s), replace: (s, a, b) => { const p = s.split(a); room(s.length + p.length * b.length, 'text'); return p.join(b); }, find: (s, a) => s.indexOf(a), count: (s, a) => s.split(a).length - 1,
  startswith: (s, a) => s.startsWith(a), endswith: (s, a) => s.endsWith(a), isdigit: (s) => /^\d+$/.test(s), isalpha: (s) => /^[A-Za-z]+$/.test(s), center: (s, n) => format(s, '^' + n), ljust: (s, n) => { room(n, 'text'); return s.padEnd(n); }, rjust: (s, n) => { room(n, 'text'); return s.padStart(n); }, zfill: (s, n) => { room(n, 'text'); return s.padStart(n, '0'); }, title: (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()), capitalize: (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(),
};
const trimSet = (s, set, w) => { let a = 0, b = s.length; if (w & 1) while (a < b && set.includes(s[a])) a++; if (w & 2) while (b > a && set.includes(s[b - 1])) b--; return s.slice(a, b); };
const ix = (l, v) => { const i = l.findIndex((x) => eq(x, v)); if (i < 0) throw new PyError('ValueError', `${repr(v)} isn't in the list.`); return i; };
const L = { // lists
  append: (l, v) => { room(l.length + 1); l.push(v); }, extend: (l, v) => { const q = toList(v); room(l.length + q.length); for (const x of q) l.push(x); }, insert: (l, i, v) => { l.splice(num(i) < 0 ? Math.max(0, l.length + num(i)) : num(i), 0, v); },
  pop: (l, i) => { if (!l.length) throw new PyError('IndexError', "Can't pop from an empty list."); const n = i == null ? l.length - 1 : num(i) < 0 ? num(i) + l.length : num(i); if (n < 0 || n >= l.length) throw new PyError('IndexError', `Position ${str(i)} is past the end of the list.`); return l.splice(n, 1)[0]; },
  remove: (l, v) => { l.splice(ix(l, v), 1); }, index: ix, count: (l, v) => l.filter((x) => eq(x, v)).length, reverse: (l) => { l.reverse(); }, clear: (l) => { l.length = 0; }, copy: (l) => l.slice(),
};
const D = { // dicts
  get: (d, k, v = null) => (d.has(hkey(k)) ? d.get(hkey(k))[1] : v), keys: (d) => [...d.values()].map((x) => x[0]), values: (d) => [...d.values()].map((x) => x[1]), items: (d) => [...d.values()].map((x) => tuple(x)), clear: (d) => { d.clear(); }, copy: (d) => new Map([...d].map(([k, v]) => [k, v.slice()])),
  pop: (d, k, v) => { const h = hkey(k); if (!d.has(h)) { if (v !== undefined) return v; throw new PyError('KeyError', `This dict has no ${repr(k)}.`); } const r = d.get(h)[1]; d.delete(h); return r; }, update: (d, o) => { for (const [k, v] of o) d.set(k, v.slice()); }, setdefault: (d, k, v = null) => { const h = hkey(k); if (!d.has(h)) d.set(h, [k, v]); return d.get(h)[1]; },
};
const tableOf = (o) => (typeof o === 'string' ? S : o instanceof Tuple ? { index: L.index, count: L.count } : Array.isArray(o) ? L : o instanceof Map ? D : null);
const methodNames = (o) => { const t = tableOf(o); return t ? [...Object.keys(t), ...(t === L ? ['sort'] : t === S ? ['format'] : [])] : []; };
function methodOf(o, name) {
  const t = tableOf(o); if (!t) return null;
  if (t === L && name === 'sort') return new Native('sort', function* (a, kw, th) { const s = yield* sortList(sortList.I, o, kw, th); o.splice(0, o.length, ...s); });
  if (t === S && name === 'format') return new Native('format', (a, kw) => { let n = 0; return o.replace(/\{\{|\}\}|\{([^{}:]*)(?::([^{}]*))?\}/g, (m, k, f) => { if (m === '{{') return '{'; if (m === '}}') return '}'; const key = k === '' ? n++ : /^\d+$/.test(k) ? +k : k; const v = typeof key === 'number' ? a[key] : kw[key]; if (v === undefined) throw new PyError('IndexError', `There's no value for {${k}} in this text.`); return format(v, f || ''); }); });
  if (!Object.hasOwn(t, name)) return null;
  return new Native(name, (a, kw) => { if (Object.keys(kw || {}).length) throw new PyError('TypeError', `${name}() doesn't take named values.`); const f = t[name]; if (a.length < f.length - 1 && !['strip', 'lstrip', 'rstrip', 'split', 'pop', 'get', 'setdefault'].includes(name)) throw new PyError('TypeError', `${name}() needs ${f.length - 1} value${f.length === 2 ? '' : 's'}.`); return f(o, ...a); });
}

// ---------------- taking turns ----------------
/** Runs the threads of one program. tick() is called with the simulation clock; it stops at breakpoints and steps. */
export class Runner {
  constructor(interp, { budget = 250 } = {}) { this.I = interp; sortList.I = interp; this.threads = []; this.budget = budget; this.breaks = new Set(); this.paused = false; this.stepping = null; this.error = null; this.nextId = 1; this.onLine = null; }
  spawn(name, gen, { quiet = false } = {}) { const th = { id: this.nextId++, name, frames: [], wake: null, line: null, node: null, quiet, done: false, gen: null, ran: 0 }; th.gen = gen(th); this.threads.push(th); return th; }
  spawnCall(f, args = [], opts) { return this.spawn(f.name || 'function', (th) => this.I.call(f, args, {}, th), { quiet: !!f.quiet, ...opts }); }
  /** Refuse to start more threads than any real program needs: threads that start threads would never end. */
  roomFor(n = 1) { let live = n; for (const t of this.threads) if (!t.done) live++; if (live > 100) throw new PyError('MemoryError', 'Too many threads are running at once (100 is the most). Is a function starting itself again?'); }
  get alive() { return this.threads.some((t) => !t.done); }
  /** Run every thread that isn't waiting for up to its share of statements. Returns false when it stopped to pause. */
  tick() {
    if (this.paused || this.error) return false; const t0 = performance.now(); let k = 0;
    // the thread being stepped has ended: carry on with whichever one runs next
    if (typeof this.stepping === 'number' && !this.threads.some((t) => t.id === this.stepping && !t.done)) this.stepping = this.threads.some((t) => !t.done && !t.quiet) ? 'any' : null;
    for (let i = 0, most = this.threads.length + 100; i < this.threads.length && i < most; i++) { // threads started now run too, but not without end: they may start more
      const th = this.threads[i]; if (th.done) continue;
      if (th.wake) { if (!th.wake()) continue; th.wake = null; }
      let n = this.budget;
      while (!th.done) {
        let r; try { r = th.gen.next(); } catch (e) { th.done = true; this.error = e instanceof PyError ? e : Object.assign(new PyError('InternalError', 'VIQCAD hit a problem of its own: ' + (e?.message || e)), { cause: e }); this.error.thread = th; return false; }
        if (r.done) { th.done = true; break; }
        const y = r.value;
        if (y.w) { if (y.w()) continue; th.wake = y.w; break; }
        if (y.s) {
          const s = y.s; th.node = s; th.line = s.line; th.env = y.env; th.ran++;
          if (!th.quiet) {
            this.onLine?.(s, th);
            if (this.stepping && (this.stepping === th.id || this.stepping === 'any')) { this.stepping = null; this.paused = true; this.at = th; return false; }
            if (this.breaks.has(s.line)) { this.stepping = null; this.paused = true; this.at = th; return false; }
          }
          if (--n <= 0 || ((++k & 15) === 0 && performance.now() - t0 > 20)) break; // one slow line after another must not freeze the page
        }
      }
    }
    if (this.threads.length > 60) this.threads = this.threads.filter((t) => !t.done);
    return true;
  }
  resume() { this.paused = false; this.stepping = null; }
  /** Run until this thread is about to run its next line. */
  step() { const t = this.at && !this.at.done ? this.at : this.threads.find((x) => !x.done && !x.quiet); this.stepping = t ? t.id : 'any'; this.paused = false; }
}

/** Names in the program that nothing defines: shown before running, while typing. */
export function undefinedNames(mod, known) {
  const defined = new Set(known); const out = [];
  const tgt = (t) => { if (!t) return; if (t.k === 'name') defined.add(t.v); else if (t.items) t.items.forEach(tgt); };
  for (const s of walkStmts(mod.body)) {
    if (s.k === 'assign') s.targets.forEach(tgt); else if (s.k === 'aug' || s.k === 'for') tgt(s.target); else if (s.k === 'def') { defined.add(s.name); s.params.forEach((q) => defined.add(q.name)); } else if (s.k === 'import') s.names.forEach(([a, b]) => defined.add(b || a));
  }
  const each = (e, line) => { for (const x of walkExpr(e)) { if (x.k === 'comp') tgt(x.target); if (x.k === 'lambda') x.params.forEach((q) => defined.add(q.name)); } for (const x of walkExpr(e)) if (x.k === 'name' && !defined.has(x.v)) out.push({ name: x.v, line: x.line ?? line, hint: suggest(x.v, defined) }); };
  for (const s of walkStmts(mod.body)) { for (const key of ['e', 'value', 'test', 'iter']) if (s[key] && typeof s[key] === 'object') each(s[key], s.line); if (s.targets) s.targets.forEach((t) => each(t, s.line)); }
  return out;
}
