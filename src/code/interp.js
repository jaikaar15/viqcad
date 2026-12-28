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
export const tuple = (a) => { const t = new Tuple(); for (const x of a) t.push(x); grew(80 + 8 * t.length); return t; };
export class Range { constructor(a, b, s) { this.a = a; this.b = b; this.s = s; this.length = Math.max(0, Math.ceil((b - a) / s)); } }
export class Func { constructor(name, params, body, env, lam) { Object.assign(this, { name, params, body, env, lam }); } }
/** A function made of JavaScript. fn(args, kw, thread) returns a value, or a generator when it has to wait. */
export class Native { constructor(name, fn) { this.name = name; this.fn = fn; } }
/** Things from the robot: attrs is a plain object of values and Natives. */
export class Host { constructor(type, attrs = {}, repr) { this.type = type; this.attrs = attrs; this.repr = repr || `<${type}>`; } }
/** Named constants like FORWARD or Color.RED. */
export class Const { constructor(name, v, extra) { this.name = name; this.v = v; Object.assign(this, extra || {}); } }

// ---------------- keeping a runaway program in check ----------------
/** What one line has done since it last let the others have a turn, in small steps. */
let work = 0;
const spend = (n) => { if ((work += n) > 3e7) throw new PyError('TimeoutError', 'This line is too much work for the Brain.'); };
/** Said by long jobs inside one line (lists built in place, map, sorting with a key), so the page can carry on in between. */
const BUSY = { busy: true };
/** Bytes the program has made so far (text apart), and when to look again at how much of it is still in use. */
const made = { all: 0, text: 0, next: 64e6 }, MOST = 256e6;
const grew = (n) => { made.all += n; };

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
const TYPES = new Set(['int', 'float', 'str', 'bool', 'list', 'tuple', 'dict', 'range', 'type']);
/** A whole number with all its digits: 2 ** 70 has 22 of them. */
const intStr = (v) => (Number.isSafeInteger(v) ? String(v + 0) : BigInt(v).toString());
/** How many letters: each one counts once, also an emoji, which JavaScript keeps in two halves. */
const HALF = /[\ud800-\udfff]/, letters = (s) => (HALF.test(s) ? [...s].length : s.length);
export function str(x) { return typeof x === 'string' ? x : repr(x); }
/** A value as Python writes it. A huge list stops after about 2 million letters. */
export function repr(x) { const o = { left: 2e6 }; return write(x, 0, o); }
function write(x, depth, o) {
  const s = written(x, depth, o); if (depth) o.left -= Array.isArray(x) || x instanceof Map ? 2 : s.length; return s;
}
function written(x, depth, o) {
  const all = (items, one) => { const out = []; for (const y of items) { if (o.left < 0) { out.push('...'); break; } out.push(one(y)); } return out.join(', '); };
  if (x === null || x === undefined) return 'None';
  if (x === true) return 'True'; if (x === false) return 'False';
  if (isFloat(x)) return floatStr(num(x));
  if (typeof x === 'number') return intStr(x);
  if (typeof x === 'string') { const q = x.includes("'") && !x.includes('"') ? '"' : "'"; return q + x.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t').split(q).join('\\' + q) + q; }
  if (depth > 6) return '...';
  if (x instanceof Tuple) return '(' + all(x, (y) => write(y, depth + 1, o)) + (x.length === 1 ? ',' : '') + ')';
  if (Array.isArray(x)) return '[' + all(x, (y) => write(y, depth + 1, o)) + ']';
  if (x instanceof Map) return '{' + all(x.values(), ([k, v]) => write(k, depth + 1, o) + ': ' + write(v, depth + 1, o)) + '}';
  if (x instanceof Range) return `range(${x.a}, ${x.b}${x.s !== 1 ? ', ' + x.s : ''})`;
  if (x instanceof Native && TYPES.has(x.name)) return `<class '${x.name}'>`; if (x instanceof Func || x instanceof Native) return `<function ${x.name}>`;
  if (x instanceof Const) return x.name;
  if (x instanceof Host) return x.repr;
  return String(x);
}
// dict = Map from a plain key to [key, value]. Things without a value of their own (functions, devices) go by a number.
const ids = new WeakMap(); let lastId = 0;
const hkey = (k) => {
  if (k === null || k === undefined) return '0'; if (isNum(k) || typeof k === 'boolean') return 'n' + num(k); if (typeof k === 'string') return 's' + k;
  if (k instanceof Tuple) { spend(k.length); return 't' + Array.from(k, (x) => { const h = hkey(x); return h.length + ':' + h; }).join(''); } // with lengths, so ("a", "b") and ("a|sb",) stay two keys
  if (Array.isArray(k) || k instanceof Map) throw new PyError('TypeError', `A dict key can't be ${aType(k)}.`);
  if (k instanceof Const) return 'c' + k.name + (k.hex || ''); if (!ids.has(k)) ids.set(k, ++lastId); return 'o' + ids.get(k);
};
const put = (d, k, v) => { const h = hkey(k), old = d.get(h); if (old) { old[1] = v; return; } room(d.size + 1, 'dict'); grew(100); d.set(h, [k, v]); };
export const dict = (pairs) => { const m = new Map(); for (const [k, v] of pairs) put(m, k, v); return m; };
const pairsOf = (x) => (x instanceof Map ? [...x.values()] : toList(x).map((q) => { if (!Array.isArray(q) || q.length !== 2) throw new PyError('TypeError', 'A dict needs pairs, like [("a", 1), ("b", 2)].'); return [q[0], q[1]]; }));
export function eq(a, b) {
  if (a === b) return true; if (a == null || b == null) return a == b; // eslint-disable-line eqeqeq
  const na = isNum(a) || typeof a === 'boolean', nb = isNum(b) || typeof b === 'boolean';
  if (na && nb) return num(a) === num(b);
  if (Array.isArray(a) && Array.isArray(b)) { if ((a instanceof Tuple) !== (b instanceof Tuple) || a.length !== b.length) return false; for (let i = 0; i < a.length; i++) { spend(1); if (!eq(a[i], b[i])) return false; } return true; }
  if (a instanceof Map && b instanceof Map) { if (a.size !== b.size) return false; for (const [k, v] of a) { spend(1); if (!b.has(k) || !eq(v[1], b.get(k)[1])) return false; } return true; }
  if (a instanceof Const && b instanceof Const) return a.name === b.name && a.hex === b.hex;
  if (a instanceof Const && b instanceof Native) return a.name === `<class '${b.name}'>`; if (b instanceof Const && a instanceof Native) return eq(b, a); // type(x) == int
  return false;
}
function less(a, b, op) {
  if ((isNum(a) || typeof a === 'boolean') && (isNum(b) || typeof b === 'boolean')) return num(a) < num(b);
  if (typeof a === 'string' && typeof b === 'string') { spend(1); return a < b; }
  if (Array.isArray(a) && Array.isArray(b) && (a instanceof Tuple) === (b instanceof Tuple)) { for (let i = 0; i < Math.min(a.length, b.length); i++) { spend(1); if (!eq(a[i], b[i])) return less(a[i], b[i], op); } return a.length < b.length; }
  throw new PyError('TypeError', `Can't use ${op} between ${aType(a)} and ${aType(b)}.`);
}
export function iterate(x) {
  if (Array.isArray(x)) return x[Symbol.iterator](); if (typeof x === 'string') return x[Symbol.iterator]();
  if (x instanceof Range) return (function* () { for (let i = 0; i < x.length; i++) yield x.a + i * x.s; })();
  if (x instanceof Map) return [...x.values()].map((v) => v[0])[Symbol.iterator]();
  throw new PyError('TypeError', isNum(x) ? `Can't loop over a number. Did you mean range(${str(x)})?` : `Can't loop over ${aType(x)}.`);
}
/** Refuse to build something so big that it would freeze the page (a real Brain runs out of memory far sooner). */
export const room = (n, what = 'list') => { if (n > (what === 'text' ? 1e6 : 1e5)) throw new PyError('MemoryError', `This ${what} would get too long for the Brain (${n >= 1e15 ? 'over a quadrillion' : Math.round(n).toLocaleString('en-US')} ${what === 'text' ? 'letters' : 'items'}).`); };
export const toList = (x) => { if (x instanceof Range) room(x.length); const o = [...iterate(x)]; spend(o.length / 8); grew(80 + 8 * o.length); return o; };
const list = (a) => { grew(80 + 8 * a.length); return a; };
const text = (s) => { made.text += 2 * s.length; spend(s.length / 64); return s; };
/** Whole numbers only: for positions, sizes and the like. */
const whole = (v, what) => { const x = num(v, what); if (isFloat(v)) throw new PyError('TypeError', `${what} should be a whole number. Use int(${str(v)}).`); return x; };
const finite = (r) => { if (!Number.isFinite(r)) throw new PyError('OverflowError', 'That number is too big to work out.'); return r; };

// ---------------- operators ----------------
/** Python's rules: the remainder has the sign of what you divide by, and // goes down (1.0 // 0.1 is 9.0: 0.1 is a hair more than a tenth). */
const remainder = (x, y) => { const r = x % y; return r === 0 ? (y < 0 ? -0 : 0) : (r < 0) !== (y < 0) ? r + y : r; };
const wholes = (x, y) => { const d = (x - remainder(x, y)) / y, f = Math.floor(d), n = d - f > 0.5 ? f + 1 : f; return n === 0 ? (x / y < 0 || Object.is(x / y, -0) ? -0 : 0) : n; };
const BIT = { '&': (x, y) => x & y, '|': (x, y) => x | y, '^': (x, y) => x ^ y };
/** JavaScript's own & | ^ only know 32 bits. */
const bits = (op, x, y) => ((x | 0) === x && (y | 0) === y ? BIT[op](x, y) : Number(BIT[op](BigInt(x), BigInt(y))));
export function binop(op, a, b) {
  const na = isNum(a) || typeof a === 'boolean', nb = isNum(b) || typeof b === 'boolean';
  if (na && nb) {
    const x = num(a), y = num(b), fl = isFloat(a) || isFloat(b); const out = (v) => (fl ? float(v) : v + 0); // + 0: a whole number has no -0
    switch (op) {
      case '+': return out(x + y); case '-': return out(x - y); case '*': return out(x * y);
      case '/': if (y === 0) throw new PyError('ZeroDivisionError', "Can't divide by zero."); return float(x / y);
      case '//': if (y === 0) throw new PyError('ZeroDivisionError', "Can't divide by zero."); return out(fl ? wholes(x, y) : Math.floor(x / y));
      case '%': if (y === 0) throw new PyError('ZeroDivisionError', "Can't divide by zero."); return out(remainder(x, y));
      case '**': if (x === 0 && y < 0) throw new PyError('ZeroDivisionError', "Can't divide by zero."); finite(x ** y); return fl || y < 0 ? float(x ** y) : x ** y;
      default:
        if (fl) throw new PyError('TypeError', `${op} only works on whole numbers.`); if (op in BIT) { const v = bits(op, x, y); return typeof a === 'boolean' && typeof b === 'boolean' ? !!v : v; }
        if (y < 0) throw new PyError('ValueError', `${op} can't move by less than 0.`); return op === '<<' ? finite(x * 2 ** y) + 0 : Math.floor(x / 2 ** y) + 0;
    }
  }
  if (op === '+') {
    if (typeof a === 'string' && typeof b === 'string') { room(a.length + b.length, 'text'); return text(a + b); }
    if (Array.isArray(a) && Array.isArray(b)) room(a.length + b.length);
    if (a instanceof Tuple && b instanceof Tuple) return tuple([...a, ...b]);
    if (Array.isArray(a) && Array.isArray(b) && !(a instanceof Tuple) && !(b instanceof Tuple)) return list([...a, ...b]);
    if (typeof a === 'string' || typeof b === 'string') throw new PyError('TypeError', `Can't add text and ${aType(typeof a === 'string' ? b : a)}. Wrap it in str( ) first, like "score " + str(x).`);
  }
  if (op === '*') { const [s, q] = nb ? [a, b] : [b, a], n = typeof q === 'boolean' ? +q : q; if (isNum(n) && !isFloat(n)) { if (typeof s === 'string') { room(s.length * n, 'text'); return text(s.repeat(s ? Math.max(0, n) : 0)); } if (Array.isArray(s)) { room(s.length * n); const o = []; for (let i = 0; i < n && s.length; i++) for (const q of s) o.push(q); spend(o.length / 8); return s instanceof Tuple ? tuple(o) : list(o); } } }
  if (op === '%' && typeof a === 'string') return percentFormat(a, b);
  throw new PyError('TypeError', `Can't use ${op} between ${aType(a)} and ${aType(b)}.` + (a == null || b == null ? ' (Does a function forget to return something?)' : ''));
}
function compare(op, a, b) {
  switch (op) {
    case '==': return eq(a, b); case '!=': return !eq(a, b);
    case '<': return less(a, b, op); case '>': return less(b, a, op); case '<=': return !less(b, a, op); case '>=': return !less(a, b, op);
    case 'is': return a === b || (a == null && b == null) || ((a instanceof Const || b instanceof Const) && eq(a, b)) || (isNum(a) && isNum(b) && eq(a, b)); case 'is not': return !compare('is', a, b);
    case 'in': if (typeof b === 'string') { if (typeof a !== 'string') throw new PyError('TypeError', `Can only look for text inside text, not ${aType(a)}.`); return b.includes(a); } if (b instanceof Map) return b.has(hkey(a)); if (b instanceof Range) { const i = isNum(a) ? (num(a) - b.a) / b.s : -1; return Number.isInteger(i) && i >= 0 && i < b.length; } return toList(b).some((x) => eq(x, a));
    case 'not in': return !compare('in', a, b);
    default: throw new Error(op);
  }
}
export function format(v, spec) {
  if (!spec) return str(v);
  const m = /^(?:(.)?([<>=^]))?([+\- ])?(0)?(\d+)?(,)?(?:\.(\d+))?([bcdeEfFgGnosxX%])?$/su.exec(spec);
  if (!m) throw new PyError('ValueError', `Python doesn't know the format "${spec}".`);
  let [, fill = ' ', align, sign, zero, width, comma, prec, type] = m; let s, neg = ''; if (prec != null) prec = Math.min(100, +prec);
  if (isNum(v) || typeof v === 'boolean') {
    let x = num(v); if (x < 0 || Object.is(x, -0)) { neg = '-'; x = -x; } else if (sign === '+' || sign === ' ') neg = sign;
    if (type === 'd' && isFloat(v)) throw new PyError('ValueError', ':d only works on whole numbers. Use :.0f, or int( ).');
    if (type && 'xXbo'.includes(type) && isFloat(v)) throw new PyError('ValueError', `:${type} only works on whole numbers. Use int( ).`);
    if (!Number.isFinite(x)) s = floatStr(x) + (type === '%' ? '%' : ''); else if (type === 'f' || type === 'F') s = x.toFixed(prec == null ? 6 : +prec); else if (type === '%') s = (x * 100).toFixed(prec == null ? 6 : +prec) + '%';
    else if (type === 'e' || type === 'E') s = x.toExponential(prec == null ? 6 : +prec).replace(/e([+-])(\d)$/, 'e$10$2'); else if (type === 'x') s = x.toString(16); else if (type === 'X') s = x.toString(16).toUpperCase(); else if (type === 'b') s = x.toString(2); else if (type === 'o') s = x.toString(8);
    else if (type === 'g' || prec != null) s = String(+x.toPrecision(Math.max(1, prec == null ? 6 : +prec))); else s = isFloat(v) ? floatStr(x) : intStr(x);
    if (comma) s = s.replace(/^\d+/, (d) => d.replace(/\B(?=(\d{3})+$)/g, ','));
    align ||= '>'; if (zero && !m[2]) { align = '='; fill = '0'; }
  } else { if (type && type !== 's') throw new PyError('ValueError', `:${type} only works on numbers, but this is ${aType(v)}.`); s = str(v); if (prec != null) s = HALF.test(s) ? [...s].slice(0, prec).join('') : s.slice(0, prec); align ||= '<'; }
  const pad = Math.max(0, (+width || 0) - letters(s) - neg.length); room(pad, 'text');
  if (align === '=') return neg + fill.repeat(pad) + s; s = neg + s;
  return align === '<' ? s + fill.repeat(pad) : align === '>' ? fill.repeat(pad) + s : fill.repeat(Math.floor(pad / 2)) + s + fill.repeat(Math.ceil(pad / 2));
}
function percentFormat(s, arg) {
  const args = arg instanceof Tuple ? [...arg] : [arg]; let i = 0;
  const out = s.replace(/%([-+0 ]*)(\d+)?(?:\.(\d+))?([dfsgxiXr%])/g, (_, fl, w, p, t) => {
    if (t === '%') return '%'; if (i >= args.length) throw new PyError('TypeError', 'There are more % signs than values.'); const v = args[i++];
    if (t === 's' || t === 'r') return format(t === 'r' ? repr(v) : str(v), (fl.includes('-') ? '<' : '>') + (w || '') + (p ? '.' + p : ''));
    const x = t === 'd' || t === 'i' ? Math.trunc(num(v)) + 0 : v;
    return format(x, (fl.includes('-') ? '<' : '') + (fl.includes('+') ? '+' : '') + (fl.includes('0') ? '0' : '') + (w || '') + (p ? '.' + p : '') + (t === 'i' ? 'd' : t));
  });
  if (i < args.length && !(args[0] instanceof Map) && !(Array.isArray(args[0]) && i === 0)) throw new PyError('TypeError', 'There are more values than % signs.'); return text(out);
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
  constructor(host) { this.globals = new Map(); this.host = host; this.builtins = makeBuiltins(this); made.all = made.text = 0; made.next = 64e6; }

  /** Refuse to eat all the computer's memory: every 64 MB or so, count what the program can still reach. */
  checkMemory(threads) {
    if (made.all + made.text < made.next) return; const n = this.inUse(threads); if (n > MOST) throw new PyError('MemoryError', 'This program needs more memory than the Brain has.');
    made.next = made.all + made.text + Math.max(64e6, n / 2);
  }
  inUse(threads) {
    let n = 0, chars = 0; const seen = new Set(), todo = [...this.globals.values()]; const env = (e) => { for (; e && !seen.has(e); e = e.parent) { seen.add(e); n += 200; for (const v of e.vars.values()) todo.push(v); } };
    for (const t of threads) { if (t.done) continue; env(t.env); for (const f of t.frames) env(f.env); for (const l of t.hold) todo.push(l); }
    while (todo.length) {
      const v = todo.pop(); if (typeof v === 'string') { chars += 2 * v.length; continue; } if (v === null || typeof v !== 'object' || seen.has(v)) continue; if (v instanceof F) { n += 24; continue; } seen.add(v);
      if (Array.isArray(v)) { n += 80 + 8 * v.length; for (const x of v) if (typeof x === 'string' || typeof x === 'object') todo.push(x); }
      else if (v instanceof Map) for (const [k, x] of v.values()) { n += 100; todo.push(k, x); } else if (v instanceof Func) { env(v.env); for (const q of v.params) todo.push(q.def); }
    }
    return n + Math.min(chars, made.text); // the same text in many places is there only once
  }

  lookup(name, env, line) {
    for (let e = env; e; e = e.parent) {
      if (e.vars.has(name)) return e.vars.get(name); if (e.glob?.has(name)) break; // it said "global": not the one from a function around it
      if (e.locals?.has(name)) throw new PyError('UnboundLocalError', this.globals.has(name) ? `"${name}" is given a value inside ${e.fname}(), so Python treats it as a new variable there. To use the one from outside, put "global ${name}" at the top of ${e.fname}().` : `"${name}" is used before it has a value.`, line);
    }
    if (this.globals.has(name)) return this.globals.get(name);
    if (Object.hasOwn(this.builtins, name)) return this.builtins[name];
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
    const mods = this.host.modules; const get = (m) => { if (!Object.hasOwn(mods, m)) throw new PyError('ImportError', `VIQCAD doesn't have a module called "${m}".` + did(suggest(m, Object.keys(mods))), s.line); return mods[m]; };
    if (!s.from) { for (const [a, b] of s.names) this.setName(b || a, get(a), env); return; }
    const m = get(s.from);
    for (const [a, b] of s.names) {
      if (a === '*') { if (m !== mods.vex) for (const [k, v] of Object.entries(m.attrs)) this.setName(k, v, env); continue; }
      const from = m === mods.vex ? this.builtins : m.attrs, v = Object.hasOwn(from, a) ? from[a] : undefined;
      if (v === undefined) throw new PyError('ImportError', `"${s.from}" has nothing called "${a}".` + did(suggest(a, Object.keys(from))), s.line);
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
    if (o instanceof Map) { put(o, i, v); return; }
    throw new PyError('TypeError', `Can't change part of ${aType(o)}.`);
  }
  /** A position someone wrote, as a number. True and False count as 1 and 0. */
  place(i) { if (typeof i === 'boolean') return +i; if (!isNum(i) || isFloat(i)) throw new PyError('TypeError', `A position in a list has to be a whole number, but this is ${aType(i)}.`); return i; }
  idx(o, i, len = o.length) {
    i = this.place(i); const n = i < 0 ? i + len : i; if (n < 0 || n >= len) throw new PyError('IndexError', `Position ${i} is past the end. There ${len === 1 ? 'is' : 'are'} ${len} item${len === 1 ? '' : 's'}${len ? `, numbered 0 to ${len - 1}` : ''}.`); return n;
  }
  getItem(o, i) {
    if (o instanceof Map) { const e = o.get(hkey(i)); if (!e) throw new PyError('KeyError', `This dict has no ${repr(i)}.`); return e[1]; }
    if (typeof o === 'string' && HALF.test(o)) o = [...o];
    if (Array.isArray(o) || typeof o === 'string') return o[this.idx(o, i)];
    if (o instanceof Range) return o.a + this.idx(o, i) * o.s;
    throw new PyError('TypeError', `Can't use [ ] on ${aType(o)}.`);
  }
  getAttr(o, name) {
    if (o instanceof Host) {
      if (Object.hasOwn(o.attrs, name)) return o.attrs[name];
      throw new PyError('AttributeError', `${o.label || o.type} doesn't have "${name}".` + did(suggest(name, Object.keys(o.attrs))));
    }
    if (o instanceof Const && o.attrs && Object.hasOwn(o.attrs, name)) return o.attrs[name];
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
    if (f.lam) { grew(200); if ((++th.quick & 63) === 0) yield BUSY; return yield* this.ev(f.body, env, th); }
    grew(200); const L = localsOf(f.node); env.locals = L.set; env.glob = L.glob; env.nonl = L.nonl;
    th.frames.push({ name: f.name, env, line });
    try { const r = yield* this.block(f.body, env, th); return r && 'value' in r ? r.value : null; } finally { th.frames.pop(); }
  }

  *ev(e, env, th) {
    switch (e.k) {
      case 'num': return e.float ? float(e.v) : e.v;
      case 'str': return e.v;
      case 'const': return e.v === 'True' ? true : e.v === 'False' ? false : null;
      case 'name': return this.lookup(e.v, env, e.line);
      case 'fstr': { let out = ''; for (const q of e.parts) { if (q.s != null) { out += q.s; continue; } const v = yield* this.ev(q.e, env, th); let fmt = q.fmt; if (fmt.includes('{')) fmt = fmt.replace(/\{(\w+)\}/g, (_, w) => str(this.lookup(w, env, e.line))); out += format(q.conv ? (q.conv === 's' ? str(v) : repr(v)) : v, fmt); room(out.length, 'text'); } return text(out); }
      case 'list': { const o = []; for (const x of e.items) o.push(yield* this.ev(x, env, th)); return list(o); }
      case 'tuple': { const o = []; for (const x of e.items) o.push(yield* this.ev(x, env, th)); return tuple(o); }
      case 'dict': { const o = []; for (const [a, b] of e.items) o.push([yield* this.ev(a, env, th), yield* this.ev(b, env, th)]); return dict(o); }
      case 'un': { const v = yield* this.ev(e.a, env, th); const x = num(v, `The value after ${e.op}`); if (e.op === '~' && isFloat(v)) throw new PyError('TypeError', '~ only works on whole numbers.'); return e.op === '-' ? (isFloat(v) ? float(-x) : 0 - x) : e.op === '+' ? (typeof v === 'boolean' ? x : v) : -x - 1; }
      case 'not': return !truthy(yield* this.ev(e.a, env, th));
      case 'bool': { const a = yield* this.ev(e.a, env, th); return e.op === 'and' ? (truthy(a) ? yield* this.ev(e.b, env, th) : a) : truthy(a) ? a : yield* this.ev(e.b, env, th); }
      case 'bin': { const a = yield* this.ev(e.a, env, th); const b = yield* this.ev(e.b, env, th); return binop(e.op, a, b); }
      case 'cmp': { let a = yield* this.ev(e.a, env, th); for (let i = 0; i < e.ops.length; i++) { const b = yield* this.ev(e.rest[i], env, th); if (!compare(e.ops[i], a, b)) return false; a = b; } return true; }
      case 'cond': return truthy(yield* this.ev(e.test, env, th)) ? yield* this.ev(e.a, env, th) : yield* this.ev(e.b, env, th);
      case 'lambda': { const ps = []; for (const q of e.params) ps.push({ name: q.name, def: q.def ? yield* this.ev(q.def, env, th) : undefined }); return new Func('lambda', ps, e.body, env, true); }
      case 'attr': return this.getAttr(yield* this.ev(e.a, env, th), e.name);
      case 'index': return this.getItem(yield* this.ev(e.a, env, th), yield* this.ev(e.i, env, th));
      case 'slice': {
        const was = yield* this.ev(e.a, env, th); const g = []; for (const x of [e.lo, e.hi, e.st]) g.push(x ? yield* this.ev(x, env, th) : null);
        if (!Array.isArray(was) && typeof was !== 'string') throw new PyError('TypeError', `Can't take a slice of ${aType(was)}.`);
        const o = typeof was === 'string' && HALF.test(was) ? [...was] : was, n = o.length, st = g[2] == null ? 1 : this.place(g[2]); if (!st) throw new PyError('ValueError', "A slice can't step by 0."); const cl = (v, d) => { if (v == null) return d; const x = this.place(v); return Math.max(st < 0 ? -1 : 0, Math.min(st < 0 ? n - 1 : n, x < 0 ? x + n : x)); };
        const out = []; for (let i = cl(g[0], st < 0 ? n - 1 : 0), end = cl(g[1], st < 0 ? -1 : n); st < 0 ? i > end : i < end; i += st) out.push(o[i]); spend(out.length / 8);
        return typeof was === 'string' ? text(out.join('')) : was instanceof Tuple ? tuple(out) : list(out);
      }
      case 'comp': {
        const inner = new Env(new Map(), env, null, env?.fname); const out = []; let guard = 0; th.hold.push(out);
        try {
          for (const v of iterate(yield* this.ev(e.iter, env, th))) {
            if (++guard > 100000) throw new PyError('MemoryError', 'This list is too long for the Brain.', e.line); if ((guard & 15) === 0) yield BUSY;
            yield* this.assign(e.target, v, inner, th); let ok = true; for (const c of e.conds) if (!truthy(yield* this.ev(c, inner, th))) { ok = false; break; } if (ok) { out.push(yield* this.ev(e.e, inner, th)); grew(8); }
          }
        } finally { th.hold.pop(); }
        return out;
      }
      case 'call': {
        const f = yield* this.ev(e.fn, env, th); const args = []; for (const a of e.args) args.push(yield* this.ev(a, env, th));
        const kw = Object.create(null); for (const [n, v] of e.kw) kw[n] = yield* this.ev(v, env, th);
        try { return yield* this.call(f, args, kw, th, e.line); } catch (x) { throw tag(x, e.line); }
      }
      default: throw new Error('ev ' + e.k);
    }
  }
}
const tag = (e, line) => { if (e instanceof PyError) { if (e.line == null) e.line = line; return e; } if (/call stack|too much recursion/i.test(e?.message)) return new PyError('RecursionError', 'The program is nested too deeply.', line); return e; };

/** Read named or positional values for a built-in: bind('spin_for', ['direction', ['angle'], ['units', DEGREES]], args, kw) */
export function bind(name, spec, args, kw = {}) {
  const names = spec.map((s) => (Array.isArray(s) ? s[0] : s)); const out = [];
  if (args.length > spec.length) throw new PyError('TypeError', `${name}() takes at most ${spec.length} value${spec.length === 1 ? '' : 's'} but got ${args.length}.`);
  for (const k of Object.keys(kw)) { const i = names.indexOf(k); if (i < 0) throw new PyError('TypeError', `${name}() has no input called "${k}".` + did(suggest(k, names))); if (i < args.length) throw new PyError('TypeError', `${name}() got "${k}" twice.`); }
  spec.forEach((s, i) => { const nm = names[i]; if (i < args.length) out.push(args[i]); else if (Object.hasOwn(kw, nm)) out.push(kw[nm]); else if (Array.isArray(s) && s.length > 1) out.push(s[1]); else throw new PyError('TypeError', `${name}() needs a value for "${nm}".`); });
  return out;
}

// ---------------- built-in functions and methods ----------------
function makeBuiltins(I) {
  const B = Object.create(null); const wrong = (m) => new PyError('TypeError', m);
  /** names: the inputs it also takes by name. */
  const def = (n, f, names = []) => { B[n] = new Native(n, (a, kw, th) => { onlyNamed(n, kw, names); return f(a, kw || {}, th); }); };
  def('print', (a, kw) => { const part = (n, or) => (kw[n] == null ? or : str(kw[n])); const t = a.map(str).join(part('sep', ' ')) + part('end', '\n'); spend(t.length / 4); I.host.print(t); }, ['sep', 'end', 'file', 'flush']);
  def('range', (a) => { if (!a.length || a.length > 3) throw wrong('range() takes 1 to 3 values.'); const v = a.map((x) => { if (isFloat(x)) throw wrong(`range() needs whole numbers. Use int(${str(x)}).`); return num(x, 'The value in range()'); }); if (v[2] === 0) throw new PyError('ValueError', "range() can't step by 0."); return v.length === 1 ? new Range(0, v[0], 1) : new Range(v[0], v[1], v[2] ?? 1); });
  def('len', (a) => { const x = a[0]; if (typeof x === 'string') return letters(x); if (Array.isArray(x) || x instanceof Range) return x.length; if (x instanceof Map) return x.size; throw wrong(`len() can't measure ${aType(x)}.`); });
  def('abs', (a) => { const v = Math.abs(num(a[0])); return isFloat(a[0]) ? float(v) : v; });
  for (const n of ['min', 'max']) def(n, function* (a, kw, th) {
    const s = a.length === 1 && !isNum(a[0]) ? toList(a[0]) : a; if (!s.length) { if ('default' in kw) return kw.default; throw new PyError('ValueError', `${n}() got an empty list.`); }
    const keys = kw.key == null ? s : yield* callEach(I, kw.key, s.map((x) => [x]), th); let b = 0; for (let i = 1; i < s.length; i++) if (n === 'min' ? less(keys[i], keys[b], '<') : less(keys[b], keys[i], '<')) b = i; return s[b];
  }, ['key', 'default']);
  def('sum', (a, kw) => toList(a[0]).reduce((x, y) => binop('+', x, y), a[1] ?? kw.start ?? 0), ['start']);
  def('round', (a, kw) => {
    const v = num(a[0]), to = a[1] ?? kw.ndigits; const even = (x) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r; };
    if (to == null) return finite(even(v)) + 0; const n = whole(to, 'The number of decimals'); if (n >= 0) return isFloat(a[0]) ? float(Number.isFinite(v) ? +v.toFixed(Math.min(15, n)) : v) : v;
    const q = 10 ** -n, r = Number.isFinite(q) ? even(v / q) * q : 0; return isFloat(a[0]) ? float(r) : r + 0;
  }, ['ndigits']);
  def('int', (a, kw) => {
    const x = a[0]; if (x === undefined) return 0; if (typeof x !== 'string') { const v = num(x); if (!Number.isFinite(v)) throw new PyError('OverflowError', `Can't turn ${str(x)} into a whole number.`); return Math.trunc(v) + 0; }
    const base = num(a[1] ?? kw.base ?? 10), no = new PyError('ValueError', `Can't turn ${repr(x)} into a whole number.`); let s = x.trim().toLowerCase(); const neg = s[0] === '-'; if (neg || s[0] === '+') s = s.slice(1);
    if (s.startsWith({ 2: '0b', 8: '0o', 16: '0x' }[base] ?? '?')) s = s.slice(2); if (!s || !(base >= 2 && base <= 36 && Number.isInteger(base))) throw no;
    let v = 0; for (const c of s) { const d = /\d/.test(c) ? +c : /[a-z]/.test(c) ? c.charCodeAt(0) - 87 : 99; if (d >= base) throw no; v = v * base + d; } if (base === 10) v = Number(s); finite(v); return neg ? 0 - v : v;
  }, ['base']);
  def('float', (a) => { const x = a[0]; if (x === undefined) return float(0); if (typeof x !== 'string') return float(num(x)); const m = /^([+-]?)(?:(inf|infinity)|(nan)|((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?))$/i.exec(x.trim()); if (!m) throw new PyError('ValueError', `Can't turn ${repr(x)} into a number.`); return float((m[1] === '-' ? -1 : 1) * (m[2] ? Infinity : m[3] ? NaN : Number(m[4]))); });
  def('str', (a) => (a.length ? text(str(a[0])) : '')); def('repr', (a) => text(repr(a[0]))); def('bool', (a) => truthy(a[0]));
  def('list', (a) => (a.length ? toList(a[0]) : [])); def('tuple', (a) => tuple(a.length ? toList(a[0]) : []));
  B.dict = new Native('dict', (a, kw) => dict([...(a.length ? pairsOf(a[0]) : []), ...Object.entries(kw || {})]));
  def('sorted', (a, kw, th) => sortList(I, toList(a[0]), kw, th), ['key', 'reverse']);
  def('reversed', (a) => toList(a[0]).reverse()); def('enumerate', (a, kw) => { const from = whole(a[1] ?? kw.start ?? 0, 'The start of enumerate()'); return list(toList(a[0]).map((x, i) => tuple([i + from, x]))); }, ['start']);
  def('zip', (a) => { const l = a.map(toList); const n = Math.min(...l.map((x) => x.length)); return list(Array.from({ length: l.length ? n : 0 }, (_, i) => tuple(l.map((x) => x[i])))); });
  def('any', (a) => toList(a[0]).some(truthy)); def('all', (a) => toList(a[0]).every(truthy));
  def('map', (a, kw, th) => { if (a.length < 2) throw wrong('map() needs a function and a list.'); const l = a.slice(1).map(toList); return callEach(I, a[0], Array.from({ length: Math.min(...l.map((x) => x.length)) }, (_, i) => l.map((x) => x[i])), th); });
  def('filter', function* (a, kw, th) { if (a.length < 2) throw wrong('filter() needs a function and a list.'); const l = toList(a[1]); const ok = a[0] == null ? l : yield* callEach(I, a[0], l.map((x) => [x]), th); return l.filter((_, i) => truthy(ok[i])); });
  def('divmod', (a) => tuple([binop('//', a[0], a[1]), binop('%', a[0], a[1])])); def('pow', (a) => (a[2] == null ? binop('**', a[0], a[1]) : binop('%', binop('**', a[0], a[1]), a[2])));
  def('chr', (a) => { const v = whole(a[0], 'The value in chr()'); if (!(v >= 0 && v <= 0x10ffff)) throw new PyError('ValueError', 'chr() needs a number from 0 to 1114111.'); return String.fromCodePoint(v); }); def('ord', (a) => { if (typeof a[0] !== 'string' || letters(a[0]) !== 1) throw wrong('ord() needs one letter.'); return a[0].codePointAt(0); });
  for (const [n, base, pre] of [['hex', 16, '0x'], ['bin', 2, '0b'], ['oct', 8, '0o']]) def(n, (a) => { const v = whole(a[0], `The value in ${n}()`); return (v < 0 ? '-' : '') + pre + Math.abs(v).toString(base); });
  def('type', (a) => new Const(`<class '${typeName(a[0])}'>`));
  def('isinstance', (a) => { const names = (Array.isArray(a[1]) ? [...a[1]] : [a[1]]).map((x) => (x instanceof Const ? /^<class '(.*)'>$/.exec(x.name)?.[1] ?? x.name : x?.name)); return names.includes(typeName(a[0])) || (names.includes('int') && typeof a[0] === 'boolean'); });
  def('callable', (a) => a[0] instanceof Func || a[0] instanceof Native || (a[0] instanceof Host && !!a[0].call));
  Object.assign(B, I.host.names || {});
  return B;
}
/** Say so when a value is given by a name nothing uses, instead of quietly ignoring it. */
function onlyNamed(n, kw, names) { for (const k of Object.keys(kw || {})) if (!names.includes(k)) throw new PyError('TypeError', names.length ? `${n}() has no input called "${k}".` + did(suggest(k, names)) : `${n}() doesn't take named values.`); }
/** What a function says about each set of values, one after another. */
function* callEach(I, f, sets, th) { const out = []; th.hold.push(out); try { for (let i = 0; i < sets.length; i++) { if ((i & 15) === 15) yield BUSY; out.push(yield* I.call(f, sets[i], {}, th)); grew(8); } } finally { th.hold.pop(); } return out; }
/** Equal things keep their order, also backwards. */
function* sortList(I, l, kw, th) {
  const keys = kw.key == null ? l : yield* callEach(I, kw.key, l.map((x) => [x]), th); const back = truthy(kw.reverse); const cmp = (a, b) => (less(a, b, '<') ? -1 : less(b, a, '<') ? 1 : 0);
  return list(l.map((x, i) => [keys[i], x]).sort((a, b) => (back ? cmp(b[0], a[0]) : cmp(a[0], b[0]))).map((k) => k[1]));
}
// What text, lists and dicts can do: [how many values it needs, how many it can take, what it does]
const needText = (name, v) => { if (typeof v !== 'string') throw new PyError('TypeError', `${name}() needs text, but it got ${aType(v)}.`); return v; };
const most = (v) => { if (v == null) return Infinity; const m = whole(v, 'The most'); return m < 0 ? Infinity : m; };
/** The part of a text between two positions, and where it starts: for find() and count(). */
const part = (s, from, to) => { const u = HALF.test(s) ? [...s] : s, n = u.length, at = (v, or) => { if (v == null) return or; const x = whole(v, 'The position'); return Math.max(0, Math.min(n, x < 0 ? x + n : x)); }; const a = at(from, 0), b = at(to, n), q = u.slice(a, Math.max(a, b)); return [typeof q === 'string' ? q : q.join(''), a]; };
const padded = (name, side) => (s, width, fill = ' ') => { const n = num(width); room(n, 'text'); if (letters(needText(name, fill)) !== 1) throw new PyError('TypeError', `${name}() fills with one letter.`); const k = Math.max(0, Math.trunc(n) - letters(s)), half = Math.floor(k / 2); return side === '<' ? s + fill.repeat(k) : side === '>' ? fill.repeat(k) + s : fill.repeat(half) + s + fill.repeat(k - half); };
const stripped = (name, w) => (s, c) => { if (c == null) return w === 3 ? s.trim() : w === 1 ? s.trimStart() : s.trimEnd(); const set = new Set(needText(name, c)), u = [...s]; let a = 0, b = u.length; if (w & 1) while (a < b && set.has(u[a])) a++; if (w & 2) while (b > a && set.has(u[b - 1])) b--; return u.slice(a, b).join(''); };
const starts = (name) => (s, a) => (Array.isArray(a) ? [...a] : [a]).some((x) => (name === 'startswith' ? s.startsWith(needText(name, x)) : s.endsWith(needText(name, x))));
const S = { // text
  upper: [0, 0, (s) => s.toUpperCase()], lower: [0, 0, (s) => s.toLowerCase()], strip: [0, 1, stripped('strip', 3)], lstrip: [0, 1, stripped('lstrip', 1)], rstrip: [0, 1, stripped('rstrip', 2)],
  split: [0, 2, (s, sep, max) => {
    const n = most(max); if (sep == null) { const o = []; let t = s.trimStart(); while (t) { if (o.length >= n) { o.push(t); break; } const w = /^\S+/.exec(t)[0]; o.push(w); t = t.slice(w.length).trimStart(); if (o.length > 1e5) room(o.length); } return o; }
    if (needText('split', sep) === '') throw new PyError('ValueError', "Can't split on empty text."); const p = s.split(sep); room(p.length); return p.length <= n + 1 ? p : [...p.slice(0, n), p.slice(n).join(sep)];
  }],
  join: [1, 1, (s, l) => { const p = toList(l); let n = 0; for (const x of p) { if (typeof x !== 'string') throw new PyError('TypeError', `join() needs a list of text, but it has ${aType(x)} in it.`); n += x.length + s.length; } room(n - s.length, 'text'); return p.join(s); }],
  replace: [2, 3, (s, a, b, max) => { const n = most(max), p = needText('replace', a) === '' ? ['', ...s, ...(s ? [''] : [])] : s.split(a); room(s.length + p.length * needText('replace', b).length, 'text'); if (a === '' && !s) return n > 0 ? b : ''; let o = p[0]; for (let i = 1; i < p.length; i++) o += (i <= n ? b : a) + p[i]; return o; }],
  find: [1, 3, (s, a, from, to) => { const [q, at] = part(s, from, to), i = q.indexOf(needText('find', a)); return i < 0 ? -1 : at + letters(q.slice(0, i)); }], count: [1, 3, (s, a, from, to) => { const [q] = part(s, from, to); return needText('count', a) === '' ? letters(q) + 1 : q.split(a).length - 1; }],
  startswith: [1, 1, starts('startswith')], endswith: [1, 1, starts('endswith')], isdigit: [0, 0, (s) => /^\d+$/.test(s)], isalpha: [0, 0, (s) => /^\p{L}+$/u.test(s)], center: [1, 2, padded('center', '^')], ljust: [1, 2, padded('ljust', '<')], rjust: [1, 2, padded('rjust', '>')],
  zfill: [1, 1, (s, w) => { const n = num(w), sign = /^[+-]/.test(s) ? s[0] : ''; room(n, 'text'); return sign + '0'.repeat(Math.max(0, Math.trunc(n) - letters(s))) + s.slice(sign.length); }],
  title: [0, 0, (s) => s.toLowerCase().replace(/\p{L}[\p{L}\p{M}]*/gu, (w) => { const [c] = w; return c.toUpperCase() + w.slice(c.length); })], capitalize: [0, 0, (s) => { const [c = ''] = s; return c.toUpperCase() + s.slice(c.length).toLowerCase(); }],
};
const ix = (l, v) => { const i = l.findIndex((x) => { spend(1); return eq(x, v); }); if (i < 0) throw new PyError('ValueError', `${repr(v)} isn't in the list.`); return i; }, tally = (l, v) => { let n = 0; for (const x of l) { spend(1); if (eq(x, v)) n++; } return n; };
const L = { // lists
  append: [1, 1, (l, v) => { room(l.length + 1); l.push(v); grew(8); }], extend: [1, 1, (l, v) => { const q = toList(v); room(l.length + q.length); for (const x of q) l.push(x); }], insert: [2, 2, (l, i, v) => { const k = whole(i, 'The position'); room(l.length + 1); spend(l.length / 16); l.splice(k < 0 ? Math.max(0, l.length + k) : k, 0, v); grew(8); }],
  pop: [0, 1, (l, i) => { if (!l.length) throw new PyError('IndexError', "Can't pop from an empty list."); const g = i == null ? l.length - 1 : whole(i, 'The position'), n = g < 0 ? g + l.length : g; if (n < 0 || n >= l.length) throw new PyError('IndexError', `Position ${str(i)} is past the end of the list.`); spend((l.length - n) / 16); return l.splice(n, 1)[0]; }],
  remove: [1, 1, (l, v) => { l.splice(ix(l, v), 1); }], index: [1, 1, ix], count: [1, 1, tally], reverse: [0, 0, (l) => { l.reverse(); }], clear: [0, 0, (l) => { l.length = 0; }], copy: [0, 0, (l) => list(l.slice())],
};
const D = { // dicts
  get: [1, 2, (d, k, v = null) => (d.has(hkey(k)) ? d.get(hkey(k))[1] : v)], keys: [0, 0, (d) => list([...d.values()].map((x) => x[0]))], values: [0, 0, (d) => list([...d.values()].map((x) => x[1]))], items: [0, 0, (d) => list([...d.values()].map((x) => tuple(x)))], clear: [0, 0, (d) => { d.clear(); }], copy: [0, 0, (d) => dict(d.values())],
  pop: [1, 2, (d, k, v) => { const h = hkey(k); if (!d.has(h)) { if (v !== undefined) return v; throw new PyError('KeyError', `This dict has no ${repr(k)}.`); } const r = d.get(h)[1]; d.delete(h); return r; }], update: [1, 1, (d, o) => { for (const [k, v] of pairsOf(o)) put(d, k, v); }], setdefault: [1, 2, (d, k, v = null) => { if (!d.has(hkey(k))) put(d, k, v); return d.get(hkey(k))[1]; }],
};
const T = { index: L.index, count: L.count };
const tableOf = (o) => (typeof o === 'string' ? S : o instanceof Tuple ? T : Array.isArray(o) ? L : o instanceof Map ? D : null);
const methodNames = (o) => { const t = tableOf(o); return t ? [...Object.keys(t), ...(t === L ? ['sort'] : t === S ? ['format'] : [])] : []; };
function methodOf(o, name) {
  const t = tableOf(o); if (!t) return null;
  if (t === L && name === 'sort') return new Native('sort', function* (a, kw, th) { if (a.length) throw new PyError('TypeError', `sort() takes at most 0 values but got ${a.length}.`); onlyNamed('sort', kw, ['key', 'reverse']); const s = yield* sortList(sortList.I, o, kw, th); o.length = 0; for (const x of s) o.push(x); });
  if (t === S && name === 'format') return new Native('format', (a, kw) => {
    let n = 0, long = 0; return text(o.replace(/\{\{|\}\}|\{([^{}:]*)(?::([^{}]*))?\}/g, (m, k, f) => {
      if (m === '{{') return '{'; if (m === '}}') return '}'; const key = k === '' ? n++ : /^\d+$/.test(k) ? +k : k; const v = typeof key === 'number' ? a[key] : Object.hasOwn(kw, key) ? kw[key] : undefined;
      if (v === undefined) throw new PyError('IndexError', `There's no value for {${k}} in this text.`); const p = format(v, f || ''); room(long += p.length, 'text'); return p;
    }));
  });
  if (!Object.hasOwn(t, name)) return null; const [needs, takes, f] = t[name];
  return new Native(name, (a, kw) => {
    onlyNamed(name, kw, []); if (a.length < needs) throw new PyError('TypeError', `${name}() needs ${needs} value${needs === 1 ? '' : 's'}.`); if (a.length > takes) throw new PyError('TypeError', `${name}() takes at most ${takes} value${takes === 1 ? '' : 's'} but got ${a.length}.`);
    if (t === S) spend(o.length / 16); const r = f(o, ...a); return typeof r === 'string' && t === S ? text(r) : r;
  });
}

// ---------------- taking turns ----------------
/** Runs the threads of one program. tick() is called with the simulation clock; it stops at breakpoints and steps. */
export class Runner {
  constructor(interp, { budget = 250 } = {}) { this.I = interp; sortList.I = interp; this.threads = []; this.budget = budget; this.breaks = new Set(); this.paused = false; this.stepping = null; this.error = null; this.nextId = 1; this.onLine = null; }
  /** hold: the lists a thread is still making, which nothing else points at yet. */
  spawn(name, gen, { quiet = false } = {}) { const th = { id: this.nextId++, name, frames: [], wake: null, line: null, node: null, quiet, done: false, gen: null, ran: 0, quick: 0, hold: [] }; th.gen = gen(th); this.threads.push(th); return th; }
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
        let r; try { this.I.checkMemory(this.threads); work = 0; r = th.gen.next(); } catch (e) { th.done = true; this.error = e instanceof PyError ? e : Object.assign(new PyError('InternalError', 'VIQCAD hit a problem of its own: ' + (e?.message || e)), { cause: e }); this.error.line ??= th.line; this.error.thread = th; return false; }
        if (r.done) { th.done = true; break; }
        const y = r.value, late = (work > 1e5 || y.busy || (++k & 15) === 0) && performance.now() - t0 > 20;
        if (y.busy) { if (late) break; continue; }
        if (y.w) { if (y.w()) continue; th.wake = y.w; break; }
        if (y.s) {
          const s = y.s; th.node = s; th.line = s.line; th.env = y.env; th.ran++;
          if (!th.quiet) {
            this.onLine?.(s, th);
            if (this.stepping && (this.stepping === th.id || this.stepping === 'any')) { this.stepping = null; this.paused = true; this.at = th; return false; }
            if (this.breaks.has(s.line)) { this.stepping = null; this.paused = true; this.at = th; return false; }
          }
          if (--n <= 0 || late) break; // one slow line after another must not freeze the page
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
