// The Python that Code mode understands: text -> tree -> text. The tree is what the blocks, the flowchart and the
// interpreter all work from, so the three views always show the same program. It covers the Python people write for
// VEX IQ (functions, loops, lists, f-strings...); anything else gets a plain-words error with its line number.

export class PyError extends Error {
  constructor(kind, msg, line) { super(msg); this.kind = kind; this.line = line; }
}
const KEYWORDS = new Set(['False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield']);
export const isKeyword = (s) => KEYWORDS.has(s);
export const isName = (s) => /^[A-Za-z_]\w*$/.test(s) && !KEYWORDS.has(s);
const UNSUPPORTED = { class: 'classes', try: 'try / except', except: 'try / except', finally: 'try / except', with: '"with" blocks', raise: 'raise', async: 'async', await: 'await', yield: 'yield', assert: 'assert', del: 'del' };

// ---------------- text -> logical lines of tokens ----------------
const OPS = ['**=', '//=', '>>=', '<<=', '...', '->', ':=', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '//', '<<', '>>', '+', '-', '*', '/', '%', '&', '|', '^', '~', '<', '>', '=', '(', ')', '[', ']', '{', '}', ',', ':', '.', ';', '@'];
const err = (msg, line) => new PyError('SyntaxError', msg, line), TOO_DEEP = 'The program is nested too deeply.';

const TEXT = /([fFrRbBuU]{0,2})('''|"""|'|")/y, NUM = /0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*)?\.\d[\d_]*(?:[eE][+-]?\d+)?|\d[\d_]*\.?(?:[eE][+-]?\d+)?/y, WORD = /[A-Za-z_]\w*/y;
const readAt = (re, src, i) => { re.lastIndex = i; return re.exec(src); };
/** first: the line the text starts on, for the parts of an f-string. */
function lex(src, first = 1) {
  const lines = []; let i = 0, line = first, blank = 0;
  const n = src.length;
  while (i < n) {
    // start of a logical line: measure the indent
    let ind = 0;
    while (i < n && (src[i] === ' ' || src[i] === '\t')) { ind += src[i] === '\t' ? 4 - (ind % 4) : 1; i++; }
    if (i >= n) break;
    if (src[i] === '\r') { i++; continue; }
    if (src[i] === '\n') { i++; line++; blank++; continue; }
    if (src[i] === '#') {
      let j = i; while (j < n && src[j] !== '\n') j++;
      lines.push({ comment: true, text: src.slice(i, j).replace(/\r$/, ''), indent: ind, line, gap: Math.min(2, blank) }); blank = 0;
      i = j; if (i < n) { i++; line++; } continue;
    }
    const L = { indent: ind, line, gap: Math.min(2, blank), toks: [], tail: null }; blank = 0;
    let depth = []; let done = false;
    while (i < n && !done) {
      const c = src[i];
      if (c === '\n') { if (depth.length) { i++; line++; continue; } i++; line++; done = true; break; }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\f') { i++; continue; }
      if (c === '\\' && /^\\\r?\n/.test(src.slice(i, i + 3))) { i = src.indexOf('\n', i) + 1; line++; continue; }
      if (c === '#') { let j = i; while (j < n && src[j] !== '\n') j++; const t = src.slice(i, j).replace(/\r$/, ''); L.tail = L.tail ? L.tail + ' ' + t.replace(/^#\s*/, '') : t; i = j; continue; }
      const sm = readAt(TEXT, src, i);
      if (sm) {
        const pre = sm[1].toLowerCase(), q = sm[2]; const start = i, l0 = line; i += sm[0].length; let body = '';
        for (;;) {
          if (i >= n || (q.length === 1 && src[i] === '\n')) throw err(`This text never ends: add a closing ${q} quote.`, l0);
          if (src.startsWith(q, i)) { i += q.length; break; }
          if (src[i] === '\\' && i + 1 < n) { body += src[i] + src[i + 1]; if (src[i + 1] === '\n') line++; i += 2; continue; }
          if (src[i] === '\n') line++;
          body += src[i++];
        }
        L.toks.push({ t: 'str', f: pre.includes('f'), raw: src.slice(start, i), v: body, r: pre.includes('r'), line: l0 });
        continue;
      }
      const nm = readAt(NUM, src, i);
      if (nm && /[\d.]/.test(c)) {
        i += nm[0].length;
        if (/[A-Za-z_]/.test(src[i] || '')) throw err(`"${nm[0] + readAt(WORD, src, i)[0]}" isn't a number or a name. Names can't start with a digit.`, line);
        L.toks.push({ t: 'num', raw: nm[0], line }); continue;
      }
      const id = readAt(WORD, src, i);
      if (id) { i += id[0].length; L.toks.push({ t: KEYWORDS.has(id[0]) ? 'kw' : 'name', v: id[0], line }); continue; }
      const op = OPS.find((o) => src.startsWith(o, i));
      if (!op) throw err(/[“”‘’]/.test(c) ? 'These are curly quotes. Python needs straight quotes: " or \'.' : `Python doesn't know the character ${String.fromCodePoint(src.codePointAt(i))} here.`, line);
      if ('([{'.includes(op)) depth.push({ op, line });
      if (')]}'.includes(op)) { const o = depth.pop(); if (!o) throw err(`There's an extra ${op} here.`, line); if ({ '(': ')', '[': ']', '{': '}' }[o.op] !== op) throw err(`The ${o.op} on line ${o.line} is closed with ${op}.`, line); }
      L.toks.push({ t: 'op', v: op, line }); i += op.length;
    }
    if (depth.length) throw err(`The ${depth[0].op} here is never closed.`, depth[0].line);
    L.end = line - (done ? 1 : 0);
    if (L.toks.length) lines.push(L);
  }
  // a comment's own indent means nothing to Python: keep it with the code it sits in
  let next = 0, prev = 0; const before = [], seen = new Map(); // before: the indent of the code above each line; seen: the first line with each indent
  lines.forEach((L, k) => { before.push(prev); if (!L.comment) { prev = L.indent; if (!seen.has(prev)) seen.set(prev, k); } });
  for (let k = lines.length - 1; k >= 0; k--) {
    const L = lines[k]; if (!L.comment) { next = L.indent; continue; }
    L.indent = Math.max(next, Math.min(L.indent, before[k]));
    if (L.indent > next && !(seen.get(L.indent) < k)) L.indent = next;
    next = L.indent;
  }
  return lines;
}

// ---------------- lines -> tree ----------------
/** loose: allow break and return on their own (for one block at a time). */
export function parse(src, { loose = false } = {}) {
  const lines = lex(src); let k = 0; const loops = loose ? [1] : []; let inDef = loose ? 1 : 0;
  // --- expressions (one token list at a time) ---
  let T = [], p = 0, L = null;
  const at = (v) => p < T.length && (T[p].t === 'op' || T[p].t === 'kw') && T[p].v === v;
  const eat = (v) => (at(v) ? (p++, true) : false);
  const lineNo = () => (T[Math.min(p, T.length - 1)] || L).line;
  const show = () => (p >= T.length ? 'the end of the line' : `"${T[p].raw ?? T[p].v}"`);
  const need = (v, why) => { if (!eat(v)) throw err(why || `Expected ${v} but found ${show()}.`, lineNo()); };
  const N = (o) => { o.line = lineNo(); return o; };
  let level = 0; const deeper = (f) => { if (level >= 90) throw err(TOO_DEEP, lineNo()); level++; try { return f(); } finally { level--; } }; // brackets in brackets, blocks in blocks

  const expr = () => deeper(choice);
  const choice = () => {
    if (at('lambda')) { const n = N({ k: 'lambda' }); p++; n.params = []; while (!at(':')) { n.params.push(param(false)); if (!eat(',')) break; } need(':'); n.body = expr(); return n; }
    const a = orE();
    if (at('if')) { const n = N({ k: 'cond', a }); p++; n.test = orE(); need('else', 'A one-line "if" also needs an "else".'); n.b = expr(); return n; }
    return a;
  };
  const orE = () => { let a = andE(); while (at('or')) { const n = N({ k: 'bool', op: 'or' }); p++; n.a = a; n.b = andE(); a = n; } return a; };
  const andE = () => { let a = notE(); while (at('and')) { const n = N({ k: 'bool', op: 'and' }); p++; n.a = a; n.b = notE(); a = n; } return a; };
  const notE = () => { if (at('not')) { const n = N({ k: 'not' }); p++; n.a = deeper(notE); return n; } return cmpE(); };
  const cmpE = () => {
    const a = bin(0); const ops = [], rest = []; const line = lineNo();
    for (;;) {
      let op = null;
      for (const o of ['<', '>', '==', '>=', '<=', '!=', 'in', 'is']) if (at(o)) op = o;
      if (at('not') && T[p + 1]?.v === 'in') { p++; op = 'not in'; }
      if (!op) break;
      p++; if (op === 'is' && eat('not')) op = 'is not';
      ops.push(op); rest.push(bin(0));
    }
    return ops.length ? { k: 'cmp', a, ops, rest, line } : a;
  };
  const LV = [['|'], ['^'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/', '//', '%']];
  const bin = (l) => {
    if (l >= LV.length) return unary();
    let a = bin(l + 1);
    for (;;) { const op = LV[l].find(at); if (!op) return a; const n = N({ k: 'bin', op }); p++; n.a = a; n.b = bin(l + 1); a = n; }
  };
  const unary = () => { for (const o of ['-', '+', '~']) if (at(o)) { const n = N({ k: 'un', op: o }); p++; n.a = deeper(unary); return n; } return power(); };
  const power = () => { const a = postfix(); if (at('**')) { const n = N({ k: 'bin', op: '**' }); p++; n.a = a; n.b = deeper(unary); return n; } return a; };
  const postfix = () => {
    let a = atom();
    for (;;) {
      if (at('.')) { const n = N({ k: 'attr' }); p++; const t = T[p]; if (!t || (t.t !== 'name' && t.t !== 'kw')) throw err('A name should come after the dot.', lineNo()); p++; n.a = a; n.name = t.v; a = n; }
      else if (at('(')) { const n = N({ k: 'call', fn: a, args: [], kw: [] }); p++; callArgs(n); a = n; }
      else if (at('[')) {
        const n = N({ k: 'index', a }); p++;
        let lo = null, hi = null, st = null, sl = false;
        if (!at(':')) lo = tupleOr(']');
        if (eat(':')) { sl = true; if (!at(']') && !at(':')) hi = expr(); if (eat(':') && !at(']')) st = expr(); }
        need(']'); if (sl) Object.assign(n, { k: 'slice', lo, hi, st }); else n.i = lo; a = n;
      } else return a;
    }
  };
  const callArgs = (n) => {
    while (!at(')')) {
      if (at('*') || at('**')) throw err("VIQCAD can't unpack arguments with * yet.", lineNo());
      if (T[p]?.t === 'name' && T[p + 1]?.v === '=' && T[p + 1].t === 'op') { const name = T[p].v; p += 2; n.kw.push([name, expr()]); }
      else {
        if (n.kw.length) throw err('Named values (like wait=False) have to come last.', lineNo());
        const e = expr(); n.args.push(at('for') ? comp(e, 'gen') : e);
      }
      if (!eat(',')) break;
    }
    need(')', `Expected , or ) but found ${show()}.`);
  };
  const comp = (e, kind) => {
    const n = N({ k: 'comp', kind, e, conds: [] }); need('for'); n.target = target(); need('in'); n.iter = orE();
    while (eat('if')) n.conds.push(orE());
    if (at('for')) throw err("VIQCAD can't run two for's inside one list yet. Use normal loops.", lineNo());
    return n;
  };
  const atom = () => {
    const t = T[p];
    if (!t) throw err('Something is missing at the end of this line.', L.line);
    if (t.t === 'num') {
      p++; const raw = t.raw.replace(/_/g, '');
      if (/^0\d/.test(raw) && !/[.eE]/.test(raw)) throw err(`Write ${+raw} instead of ${raw}: numbers can't start with 0.`, t.line);
      return { k: 'num', raw: t.raw, v: Number(raw), float: !/^0[xXbBoO]/.test(raw) && /[.eE]/.test(raw), line: t.line };
    }
    if (t.t === 'str') {
      const parts = []; let raw = [];
      while (T[p]?.t === 'str') { const s = T[p++]; raw.push(s.raw); parts.push(...(s.f ? fparts(s) : [{ s: s.r ? s.v : unescape(s.v) }])); }
      raw = raw.join(' ');
      if (parts.every((x) => x.s != null)) return { k: 'str', raw, v: parts.map((x) => x.s).join(''), line: t.line };
      return { k: 'fstr', raw, parts, line: t.line };
    }
    if (t.t === 'name') { p++; return { k: 'name', v: t.v, line: t.line }; }
    if (t.t === 'kw' && ['True', 'False', 'None'].includes(t.v)) { p++; return { k: 'const', v: t.v, line: t.line }; }
    if (eat('(')) {
      if (eat(')')) return { k: 'tuple', items: [], line: t.line };
      const e = tupleOr(')'); if (at('for')) { const c = comp(e, 'gen'); need(')'); return c; }
      need(')', `Expected ) but found ${show()}.`); if (e.k !== 'tuple') e.paren = true; else e.bare = false; return e;
    }
    if (eat('[')) {
      const items = [];
      while (!at(']')) { const e = expr(); if (!items.length && at('for')) { const c = comp(e, 'list'); need(']'); return c; } items.push(e); if (!eat(',')) break; }
      need(']', `Expected , or ] but found ${show()}.`); return { k: 'list', items, line: t.line };
    }
    if (eat('{')) {
      const items = []; let set = false;
      while (!at('}')) { const a = expr(); if (eat(':')) items.push([a, expr()]); else { set = true; items.push([a, null]); } if (!eat(',')) break; }
      need('}', `Expected , or } but found ${show()}.`); if (set) throw err("VIQCAD doesn't have sets yet. Use a list: [ ].", t.line);
      return { k: 'dict', items, line: t.line };
    }
    if (t.t === 'kw' && UNSUPPORTED[t.v]) throw err(`VIQCAD can't run ${UNSUPPORTED[t.v]} yet.`, t.line);
    throw err(t.t === 'kw' ? `"${t.v}" is a Python word, so it can't go here.` : `Didn't expect ${show()} here.`, t.line);
  };
  const tupleOr = (close) => {
    const e = expr(); if (!at(',')) return e;
    const n = { k: 'tuple', items: [e], line: e.line, bare: true };
    while (eat(',')) { if (p >= T.length || at(close) || at('=')) break; n.items.push(expr()); }
    return n;
  };
  const target = () => { const one = () => { if (eat('(')) { const t = deeper(target); need(')'); return t; } return postfix(); }; const a = one(); if (!at(',')) return a; const n = { k: 'tuple', items: [a], line: a.line, bare: true }; while (eat(',')) { if (at('in') || at('=')) break; n.items.push(one()); } return n; };
  const param = (hints = true) => { const t = T[p]; if (at('*') || at('**')) throw err("VIQCAD can't use *args yet.", lineNo()); if (!t || t.t !== 'name') throw err(`Expected a name but found ${show()}.`, lineNo()); p++; let def = null; if (hints && eat(':')) expr(); if (eat('=')) def = expr(); return { name: t.v, def }; };
  const fparts = (tok) => {
    const s = tok.v, out = []; let lit = '', i = 0; const here = () => tok.line + (s.slice(0, i).match(/\n/g) || []).length; // the line of the { in a long text
    const push = () => { if (lit) { out.push({ s: tok.r ? lit : unescape(lit) }); lit = ''; } };
    while (i < s.length) {
      if (s[i] === '{' && s[i + 1] === '{') { lit += '{'; i += 2; continue; }
      if (s[i] === '}' && s[i + 1] === '}') { lit += '}'; i += 2; continue; }
      if (s[i] === '}') throw err('There\'s a } without a { in this f-string.', here());
      if (s[i] !== '{') { lit += s[i++]; continue; }
      push(); let d = 0, j = i + 1, q = null, colon = -1;
      for (; j < s.length; j++) { const c = s[j]; if (q) { if (c === q) q = null; continue; } if (c === '"' || c === "'") q = c; else if ('([{'.includes(c)) d++; else if (c === '}' && !d) break; else if (')]}'.includes(c)) d--; else if (c === ':' && !d && colon < 0) colon = j; }
      if (j >= s.length) throw err('There\'s a { without a } in this f-string.', here());
      let code = s.slice(i + 1, colon < 0 ? j : colon); const fmt = colon < 0 ? '' : s.slice(colon + 1, j); let conv = null;
      const cm = /!([rsa])$/.exec(code); if (cm) { conv = cm[1]; code = code.slice(0, -2); }
      if (!code.trim()) throw err('Put something between { and } in this f-string.', here());
      const e = parseExpr(code, here()); out.push({ e, fmt, conv }); i = j + 1;
    }
    push(); return out;
  };

  // --- statements ---
  const start = (line) => { L = line; T = line.toks; p = 0; };
  const endLine = () => { if (p < T.length && !at(';')) {
    const prev = T[p - 1];
    if (prev && prev.t === 'name' && prev.v === 'print' && T.length > p) throw err('print needs brackets: print("hello").', lineNo());
    throw err(`Didn't expect ${show()} here.`, lineNo());
  } };
  const simple = () => {
    const t = T[p]; const n = { line: t.line };
    if (t.t === 'kw') {
      if (UNSUPPORTED[t.v]) throw err(`VIQCAD can't run ${UNSUPPORTED[t.v]} yet.`, t.line);
      if (t.v === 'pass') { p++; return { ...n, k: 'pass' }; }
      if (t.v === 'break' || t.v === 'continue') { if (!loops.length) throw err(`"${t.v}" only works inside a loop.`, t.line); p++; return { ...n, k: t.v }; }
      if (t.v === 'return') { if (!inDef) throw err('"return" only works inside a function (def).', t.line); p++; return { ...n, k: 'return', value: p < T.length && !at(';') ? tupleOr() : null }; }
      if (t.v === 'global' || t.v === 'nonlocal') { p++; const names = []; do { if (T[p]?.t !== 'name') throw err(`Expected a variable name but found ${show()}.`, lineNo()); names.push(T[p++].v); } while (eat(',')); return { ...n, k: t.v, names }; }
      if (t.v === 'import' || t.v === 'from') {
        const from = t.v === 'from'; p++; const word = () => { let s = ''; while (p < T.length && (T[p].t === 'name' || at('.'))) s += T[p++].v; if (!s) throw err(`Expected a name but found ${show()}.`, lineNo()); return s; };
        if (from) { const mod = word(); need('import'); const names = []; const br = eat('('); if (eat('*')) names.push(['*', null]); else do { if (at(')')) break; const a = word(); names.push([a, eat('as') ? word() : null]); } while (eat(',')); if (br) need(')'); return { ...n, k: 'import', from: mod, names }; }
        const names = []; do { const a = word(); names.push([a, eat('as') ? word() : null]); } while (eat(',')); return { ...n, k: 'import', from: null, names };
      }
    }
    const e = tupleOr();
    if (at(':') && e.k === 'name') { p++; expr(); if (!at('=')) return { ...n, k: 'pass' }; } // a type hint: x: int = 3
    const aug = ['+=', '-=', '*=', '/=', '//=', '%=', '**=', '&=', '|=', '^=', '<<=', '>>='].find(at);
    if (aug) { p++; if (!['name', 'attr', 'index'].includes(e.k)) throw err('Only a variable can be changed like this.', t.line); return { ...n, k: 'aug', op: aug.slice(0, -1), target: e, value: tupleOr() }; }
    if (at('=')) {
      const targets = [e]; let value;
      while (eat('=')) { value = tupleOr(); if (at('=')) targets.push(value); }
      for (const x of targets) checkTarget(x, t.line);
      return { ...n, k: 'assign', targets, value };
    }
    return { ...n, k: 'expr', e };
  };
  const checkTarget = (x, line) => {
    if (x.k === 'tuple' || x.k === 'list') return x.items.forEach((y) => checkTarget(y, line));
    if (!['name', 'attr', 'index', 'slice'].includes(x.k)) throw err(x.k === 'call' ? "A function call can't be on the left of =." : 'Only a variable can go on the left of =.', line);
  };
  const suite = (indent, what, line) => {
    // the body of an if / while / for / def: on the same line, or indented below
    if (p < T.length) { const out = []; do { if (p >= T.length) break; out.push(simple()); endLine(); } while (eat(';')); k++; return out; }
    k++;
    const nx = lines[k];
    if (!nx || nx.indent <= indent) throw err(`Indent the lines that belong to this ${what} (press Tab). If it should do nothing yet, put "pass" there.`, nx && !nx.comment ? nx.line : line);
    const b = deeper(() => block(nx.indent));
    if (b.every((s) => s.k === 'comment')) throw err(`This ${what} only has a comment in it. Add a line, or "pass".`, line);
    return b;
  };
  const EQ = 'Use == to compare two things. A single = gives a variable a value.';
  const colon = (what) => at('=') && what !== 'for' && what !== 'def' ? (() => { throw err(EQ, lineNo()); })() : need(':', p >= T.length ? `Add a : at the end of this ${what} line.` : `Expected : but found ${show()}.`);
  const block = (indent) => {
    const out = [];
    while (k < lines.length) {
      const l = lines[k];
      if (l.indent < indent) break;
      if (l.indent > indent) throw err('This line is indented more than the one above it.', l.line);
      if (l.comment) { out.push({ k: 'comment', text: l.text, line: l.line, end: l.line, gap: l.gap }); k++; continue; }
      start(l); const t = T[0]; const meta = { line: l.line, gap: l.gap, tail: l.tail || undefined };
      let n;
      if (t.t === 'kw' && ['if', 'while', 'for', 'def'].includes(t.v)) {
        p++;
        if (t.v === 'if') n = ifTail(l, meta);
        else if (t.v === 'while') { const test = expr(); colon('while'); loops.push(1); n = { k: 'while', test, body: suite(l.indent, 'loop', l.line) }; loops.pop(); noElse(l); }
        else if (t.v === 'for') { const tg = target(); need('in', 'A for loop looks like: for i in range(4):'); const iter = tupleOr(); colon('for'); loops.push(1); n = { k: 'for', target: tg, iter, body: suite(l.indent, 'loop', l.line) }; loops.pop(); noElse(l); }
        else {
          const nm = T[p]; if (!nm || nm.t !== 'name') throw err('Give the function a name: def my_function():', l.line); p++;
          need('(', `Add brackets after the name: def ${nm.v}():`); const params = []; while (!at(')')) { params.push(param()); if (!eat(',')) break; } need(')');
          if (eat('->')) expr(); colon('def'); const keep = loops.splice(0); inDef++; n = { k: 'def', name: nm.v, params, body: suite(l.indent, 'function', l.line) }; inDef--; loops.push(...keep);
        }
        Object.assign(n, meta); n.end = (lines[k - 1] || l).end ?? (lines[k - 1] || l).line; out.push(n); continue;
      }
      if (t.t === 'kw' && (t.v === 'else' || t.v === 'elif')) throw err(`This "${t.v}" doesn't line up with an "if".`, l.line);
      if (t.t === 'op' && t.v === '@') throw err("VIQCAD can't run decorators (@) yet.", l.line);
      let first = true;
      do { if (p >= T.length) break; n = simple(); endLine(); Object.assign(n, first ? meta : { line: l.line, gap: 0 }); n.end = l.end; out.push(n); first = false; } while (eat(';'));
      k++;
    }
    return out;
  };
  const noElse = (l) => { const nx = lines[k]; if (nx && !nx.comment && nx.indent === l.indent && nx.toks[0].v === 'else') throw err('VIQCAD can\'t run "else" on a loop yet.', nx.line); };
  const ifTail = (l, meta, nth = 1) => {
    if (nth > 150) throw err(TOO_DEEP, l.line);
    const test = expr(); colon('if');
    const n = { k: 'if', test, body: suite(l.indent, 'if', l.line), orelse: null };
    // comments sitting between the body and its else / elif stay with the body
    let j = k; while (lines[j]?.comment && lines[j].indent === l.indent) j++;
    const nx = lines[j];
    if (nx && !nx.comment && nx.indent === l.indent && nx.toks[0].t === 'kw' && (nx.toks[0].v === 'else' || nx.toks[0].v === 'elif')) {
      while (k < j) { const c = lines[k++]; n.body.push({ k: 'comment', text: c.text, line: c.line, end: c.line, gap: c.gap }); }
      start(nx); p = 1;
      if (nx.toks[0].v === 'elif') { const e = ifTail(nx, {}, nth + 1); Object.assign(e, { line: nx.line, gap: 0, tail: nx.tail || undefined, elif: true }); e.end = lines[k - 1]?.end ?? nx.line; n.orelse = [e]; }
      else { colon('else'); n.elseLine = nx.line; n.elseTail = nx.tail || undefined; n.orelse = suite(nx.indent, 'else', nx.line); }
    }
    return n;
  };
  const parseExpr = (code, line) => {
    const save = [T, p, L]; const ls = lex(code.trim().replace(/\n/g, ' '), line);
    if (ls.length !== 1 || ls[0].comment) throw err('This isn\'t something Python can work out.', line);
    for (const t of ls[0].toks) t.line = line; L = ls[0]; L.line = line; T = ls[0].toks; p = 0;
    const e = deeper(tupleOr); if (p < T.length) throw err(`Didn't expect ${show()} here.`, line);
    [T, p, L] = save; return checkDepth(e, line);
  };
  if (parse.expr === true) { parse.expr = false; return parseExpr(src, 1); }
  if (lines.length && lines[0].indent > 0) throw err('The first line shouldn\'t be indented.', lines[0].line);
  const body = block(0); for (const s of walkStmts(body)) for (const e of partsOf(s)) checkDepth(e, s.line); return { k: 'module', body };
}
/** A sum of thousands of numbers is nested as deeply as brackets are: too deep to run or to draw. */
function checkDepth(e, line) { const todo = [[e, 1]]; while (todo.length) { const [x, d] = todo.pop(); if (d > 200) throw err(TOO_DEEP, x.line ?? line); for (const q of kidsOf(x)) if (q) todo.push([q, d + 1]); } return e; }
/** One expression, e.g. what someone typed into a block. */
export function parseExpression(text) { if (!text.trim()) throw err('Type something here.', 1); parse.expr = true; try { return parse(text); } finally { parse.expr = false; } }

function unescape(s) {
  return s.replace(/\\(\r?\n|x[\da-fA-F]{2}|u[\da-fA-F]{4}|.)/g, (_, c) => ({ n: '\n', t: '\t', r: '\r', 0: '\0', '\\': '\\', "'": "'", '"': '"', a: '', b: '\b' }[c] ?? (c[0] === '\n' || c[0] === '\r' ? '' : /^[xu]./.test(c) ? String.fromCharCode(parseInt(c.slice(1), 16)) : '\\' + c)));
}
export const quote = (s) => (s.includes('"') && !s.includes("'") ? "'" + esc(s, "'") + "'" : '"' + esc(s, '"') + '"');
const esc = (s, q) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(new RegExp(q, 'g'), '\\' + q);

// ---------------- tree -> text ----------------
const PREC = { lambda: 0, cond: 1, or: 2, and: 3, not: 4, cmp: 5, '|': 6, '^': 7, '&': 8, '<<': 9, '>>': 9, '+': 10, '-': 10, '*': 11, '/': 11, '//': 11, '%': 11, un: 12, '**': 13, post: 14, atom: 15 };
const precOf = (e) => (e.k === 'bin' ? PREC[e.op] : e.k === 'bool' ? PREC[e.op] : e.k === 'tuple' ? (e.items.length && e.bare !== false ? -1 : 15) : PREC[e.k] ?? (['attr', 'call', 'index', 'slice'].includes(e.k) ? 14 : 15));
const px = (e, min) => { const s = exprSrc(e); return precOf(e) < min ? '(' + s + ')' : s; };
export function exprSrc(e, top = false) {
  const s = exprCore(e); return e.paren && !top && precOf(e) < 14 ? '(' + s + ')' : s;
}
const inner = (e, min) => { const wrap = precOf(e) < min; return wrap ? '(' + exprCore(e) + ')' : exprSrc(e); };
function exprCore(e) {
  switch (e.k) {
    case 'num': case 'str': case 'fstr': return e.raw;
    case 'name': case 'const': return e.v;
    case 'list': return '[' + e.items.map((x) => px(x, 0)).join(', ') + ']';
    case 'tuple': { const s = e.items.map((x) => px(x, 0)).join(', ') + (e.items.length === 1 ? ',' : ''); return e.bare !== true ? '(' + s + ')' : s; }
    case 'dict': return '{' + e.items.map(([a, b]) => exprSrc(a) + ': ' + exprSrc(b)).join(', ') + '}';
    case 'un': return e.op + inner(e.a, 12);
    case 'not': return 'not ' + inner(e.a, 4);
    case 'bool': return inner(e.a, PREC[e.op]) + ' ' + e.op + ' ' + inner(e.b, PREC[e.op] + 1);
    case 'bin': return e.op === '**' ? inner(e.a, 14) + ' ** ' + inner(e.b, 12) : inner(e.a, PREC[e.op]) + ' ' + e.op + ' ' + inner(e.b, PREC[e.op] + 1);
    case 'cmp': return inner(e.a, 6) + e.ops.map((o, i) => ' ' + o + ' ' + inner(e.rest[i], 6)).join('');
    case 'cond': return inner(e.a, 2) + ' if ' + inner(e.test, 2) + ' else ' + inner(e.b, 1);
    case 'lambda': return 'lambda' + (e.params.length ? ' ' : '') + paramsSrc(e.params) + ': ' + exprSrc(e.body);
    case 'attr': return (e.a.k === 'num' ? '(' + exprSrc(e.a) + ')' : inner(e.a, 14)) + '.' + e.name;
    case 'call': return inner(e.fn, 14) + '(' + [...e.args.map((a) => px(a, 0)), ...e.kw.map(([n, v]) => n + '=' + px(v, 0))].join(', ') + ')';
    case 'index': return inner(e.a, 14) + '[' + exprSrc(e.i) + ']';
    case 'slice': return inner(e.a, 14) + '[' + (e.lo ? exprSrc(e.lo) : '') + ':' + (e.hi ? exprSrc(e.hi) : '') + (e.st ? ':' + exprSrc(e.st) : '') + ']';
    case 'comp': { const s = exprSrc(e.e) + ' for ' + exprSrc(e.target) + ' in ' + inner(e.iter, 2) + e.conds.map((c) => ' if ' + inner(c, 2)).join(''); return e.kind === 'list' ? '[' + s + ']' : '(' + s + ')'; }
    default: throw new Error('exprSrc ' + e.k);
  }
}
const paramsSrc = (ps) => ps.map((q) => q.name + (q.def ? '=' + exprSrc(q.def) : '')).join(', ');
export function headSrc(s) {
  switch (s.k) {
    case 'expr': return exprSrc(s.e, true);
    case 'assign': return s.targets.map((t) => exprSrc(t, true)).join(' = ') + ' = ' + exprSrc(s.value, true);
    case 'aug': return exprSrc(s.target) + ' ' + s.op + '= ' + exprSrc(s.value, true);
    case 'pass': case 'break': case 'continue': return s.k;
    case 'return': return 'return' + (s.value ? ' ' + exprSrc(s.value, true) : '');
    case 'global': case 'nonlocal': return s.k + ' ' + s.names.join(', ');
    case 'comment': return s.text;
    case 'import': { const ns = s.names.map(([a, b]) => a + (b ? ' as ' + b : '')).join(', '); return s.from ? `from ${s.from} import ${ns}` : 'import ' + ns; }
    case 'if': return (s.elif ? 'elif ' : 'if ') + exprSrc(s.test, true) + ':';
    case 'while': return 'while ' + exprSrc(s.test, true) + ':';
    case 'for': return 'for ' + exprSrc(s.target, true) + ' in ' + exprSrc(s.iter, true) + ':';
    case 'def': return `def ${s.name}(${paramsSrc(s.params)}):`;
    default: throw new Error('headSrc ' + s.k);
  }
}
export function toSource(mod) {
  const out = [];
  const tail = (t) => (t ? '  ' + t : '');
  const list = (body, ind, top) => {
    if (!body.some((s) => s.k !== 'comment')) { for (const s of body) out.push(ind + s.text); if (!top) out.push(ind + 'pass'); return; }
    body.forEach((s, i) => {
      let gap = s.gap || 0; const prev = body[i - 1];
      if (i && top && (s.k === 'def' || prev.k === 'def') && prev.k !== 'comment') gap = Math.max(gap, 1);
      if (i || !top) { if (i) for (let g = 0; g < gap; g++) out.push(''); }
      stmt(s, ind);
    });
  };
  const stmt = (s, ind) => {
    s.newLine = out.length + 1; out.push(ind + headSrc(s) + tail(s.tail));
    if (s.k === 'if') {
      list(s.body, ind + '    ');
      if (s.orelse?.length === 1 && s.orelse[0].k === 'if' && s.orelse[0].elif) stmt(s.orelse[0], ind);
      else if (s.orelse) { out.push(ind + 'else:' + tail(s.elseTail)); list(s.orelse, ind + '    '); }
    } else if (s.body) list(s.body, ind + '    ');
  };
  list(mod.body, '', true);
  return out.join('\n') + (out.length ? '\n' : '');
}

// ---------------- walking ----------------
export function* walkStmts(body) { for (const s of body) { yield s; if (s.body) yield* walkStmts(s.body); if (s.orelse) yield* walkStmts(s.orelse); } }
/** The expressions a statement is made of. */
const PARTS = { expr: (s) => [s.e], assign: (s) => [...s.targets, s.value], aug: (s) => [s.target, s.value], return: (s) => (s.value ? [s.value] : []), if: (s) => [s.test], while: (s) => [s.test], for: (s) => [s.target, s.iter], def: (s) => s.params.map((q) => q.def).filter(Boolean) };
const partsOf = (s) => PARTS[s.k]?.(s) || [];
export function* exprsOf(s) { for (const e of partsOf(s)) yield* walkExpr(e); }
/** What an expression is made of. */
const KIDS = { list: (e) => e.items, tuple: (e) => e.items, dict: (e) => e.items.flat(), un: (e) => [e.a], not: (e) => [e.a], bool: (e) => [e.a, e.b], bin: (e) => [e.a, e.b], cmp: (e) => [e.a, ...e.rest], cond: (e) => [e.a, e.test, e.b], lambda: (e) => [e.body], attr: (e) => [e.a], call: (e) => [e.fn, ...e.args, ...e.kw.map((x) => x[1])], index: (e) => [e.a, e.i], slice: (e) => [e.a, e.lo, e.hi, e.st], comp: (e) => [e.e, e.target, e.iter, ...e.conds], fstr: (e) => e.parts.map((x) => x.e) };
const kidsOf = (e) => KIDS[e.k]?.(e) || [];
export function* walkExpr(e) { if (!e) return; yield e; for (const x of kidsOf(e)) yield* walkExpr(x); }
/**
 * Rename a device everywhere the program uses it. Works on the text, so the person's layout and comments stay.
 * Left alone: text in quotes, x.name, and name= when it is another command's own value name, as in drive_for(FORWARD, distance=200).
 */
export function renameIn(src, from, to) {
  const own = new Set(); const has = new RegExp(`(^|[,\\s*])${from}\\b`); for (const m of src.matchAll(/\bdef\s+(\w+)\s*\(([^)]*)\)/g)) if (has.test(m[2])) own.add(m[1]); // this program's functions with a value of that name
  return swapName(src, from, to, own);
}
function swapName(src, from, to, own) {
  const re = /('''|"""|'|")|#[^\n]*|[A-Za-z_]\w*|\d[\w.]*|[\s\S]/g; let out = '', m, last = '', a = '', b = ''; const open = []; // a: the token before (spaces skipped), b: the one before that
  while ((m = re.exec(src))) {
    let w = m[0];
    if (m[1]) {
      const q = m[1]; let j = re.lastIndex; while (j < src.length && !src.startsWith(q, j)) { if (src[j] === '\\') j++; j++; }
      j = Math.min(src.length, j + q.length); w = src.slice(m.index, j); out += /^([fF][rR]?|[rR][fF])$/.test(last) ? swapInF(w, from, to, own) : w; re.lastIndex = j; last = ''; b = a; a = q; continue;
    }
    if (w === '(') open.push({ named: b !== 'def' && !own.has(b === '.' ? '' : a) }); else if (w === '[' || w === '{') open.push({}); else if (w === ')' || w === ']' || w === '}') open.pop();
    else if (w === from && a !== '.' && !(open[open.length - 1]?.named && (a === '(' || a === ',') && /^\s*=(?!=)/.test(src.slice(re.lastIndex, re.lastIndex + 80)))) w = to;
    out += w; last = m[0]; if (/\S/.test(m[0]) && m[0][0] !== '#') { b = a; a = m[0]; }
  }
  return out;
}
/** Inside an f-string only the {parts} are code; {{ and }} are plain braces. */
function swapInF(s, from, to, own) {
  let out = ''; for (let i = 0; i < s.length;) {
    const c = s[i]; if ((c === '{' || c === '}') && s[i + 1] === c) { out += c + c; i += 2; continue; } if (c !== '{') { out += c; i++; continue; }
    let j = i + 1, deep = 0, q = '', colon = -1; for (; j < s.length; j++) { const x = s[j]; if (q) { if (x === q) q = ''; } else if (x === '"' || x === "'") q = x; else if (x === '}' && !deep) break; else if ('([{'.includes(x)) deep++; else if (')]}'.includes(x)) deep--; else if (x === ':' && !deep && colon < 0) colon = j; }
    out += '{' + swapName(s.slice(i + 1, colon < 0 ? j : colon), from, to, own) + (colon < 0 ? '' : ':' + swapInF(s.slice(colon + 1, j), from, to, own)) + (j < s.length ? '}' : ''); i = j + 1;
  }
  return out;
}
