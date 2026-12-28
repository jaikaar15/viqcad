// The Python editor: a plain text box with colours, line numbers, pause points, suggestions and a hint line.
import { el } from '../util.js';
import { API, FUNCS, CHILDREN, GROUPS, params } from './vexapi.js';
import { suggest } from './interp.js';

const KW = /^(?:and|as|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield|assert)$/;
const BUILTIN = ['print', 'range', 'len', 'abs', 'min', 'max', 'sum', 'round', 'int', 'float', 'str', 'bool', 'list', 'dict', 'tuple', 'sorted', 'enumerate', 'zip', 'reversed', 'any', 'all'];
const MODS = { math: ['pi', 'sqrt', 'sin', 'cos', 'tan', 'atan2', 'radians', 'degrees', 'floor', 'ceil', 'hypot'], random: ['randint', 'random', 'choice', 'uniform'], Color: GROUPS.color.map((c) => c.slice(6)), SoundType: GROUPS.sound.map((c) => c.slice(10)), FontType: GROUPS.font.map((c) => c.slice(9)) };
const CONST = new Set(Object.values(GROUPS).flat().map((c) => c.split('.')[0])); const PLAIN = Object.values(GROUPS).flat().filter((c) => !c.includes('.'));
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
/** A line without its comment, and with "" for every text in it: what's in a text or a comment isn't code. */
const bare = (line) => line.replace(/("(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$))|#.*$/g, (_, s) => (s ? '""' : ''));
const RE = /([fFrRbBuU]{0,2}"""[\s\S]*?(?:"""|(?![\s\S]))|[fFrRbBuU]{0,2}'''[\s\S]*?(?:'''|(?![\s\S]))|[fFrRbB]{0,2}"(?:\\.|[^"\\\n])*(?:"|$)|[fFrRbB]{0,2}'(?:\\.|[^'\\\n])*(?:'|$))|(#[^\n]*)|(\b\d[\w.]*)|([A-Za-z_]\w*)|([^\sA-Za-z_0-9#"']+|\s+|.)/gm;
export function highlight(src, ctx) {
  let out = '', prev = ''; const s = (c, t) => `<i class="${c}">${esc(t)}</i>`; let after = '';
  for (const m of src.matchAll(RE)) {
    const [t, str, com, num, name] = m; if (str) out += s('s', t); else if (com) out += s('c', t); else if (num) out += s('n', t);
    else if (name) { const call = /^\s*\(/.test(src.slice(m.index + t.length, m.index + t.length + 8)); out += KW.test(t) ? s('k', t) : /^(True|False|None)$/.test(t) ? s('n', t) : prev === '.' ? s(call ? 'f' : 'a', t) : after === 'def' ? s('d', t) : CONST.has(t) ? s('o', t) : ctx?.sym.has(t) ? s('v', t) : call ? s('f', t) : esc(t); after = t; } else out += esc(t);
    if (t.trim() && !com) prev = str || num ? '' : t.trim().slice(-1); }
  return out;
}

export class Editor {
  /** api: { ctx(), change(text), undo(), redo(), breaks, toggleBreak(line), caret(line) } */
  constructor(host, api) {
    this.api = api; this.ta = el('textarea', { class: 'ed-ta', spellcheck: 'false', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', wrap: 'off', 'aria-label': 'Python program' }); this.pre = el('pre', { class: 'ed-pre', 'aria-hidden': 'true' }); this.marks = el('div', { class: 'ed-marks' }); this.gut = el('div', { class: 'ed-gut' }); this.hint = el('div', { class: 'ed-hint' }); this.pop = el('div', { class: 'ed-pop' }); this.err = null; this.items = [];
    this.root = el('div', { class: 'ed-root' }, el('div', { class: 'ed-area' }, this.gut, el('div', { class: 'ed-code' }, this.marks, this.pre, this.ta)), this.hint, this.pop); host.append(this.root); const ta = this.ta;
    ta.addEventListener('scroll', () => this.sync()); ta.addEventListener('input', () => { this.paint(); this.api.change(ta.value, true); this.complete(); this.where(); }); ta.addEventListener('keydown', (e) => this.key(e)); for (const n of ['click', 'keyup', 'focus']) ta.addEventListener(n, (e) => { if (n !== 'keyup' || /^(Arrow|Home|End|Page)/.test(e.key)) { if (n === 'click' || !['ArrowUp', 'ArrowDown'].includes(e.key)) this.close(); this.where(); } }); ta.addEventListener('blur', () => setTimeout(() => this.close(), 150));
    this.gut.addEventListener('click', (e) => { const l = e.target.closest('[data-l]'); if (l) this.api.toggleBreak(+l.dataset.l); });
  }
  get value() { return this.ta.value; }
  set(text) { if (text === this.ta.value) { this.paint(); return; } const { selectionStart: a, scrollTop: t, scrollLeft: l } = this.ta; const focused = document.activeElement === this.ta; this.ta.value = text; if (focused) this.ta.setSelectionRange(Math.min(a, text.length), Math.min(a, text.length)); this.paint(); this.ta.scrollTop = t; this.ta.scrollLeft = l; this.close(); }
  metrics() { if (this.cw) return; const p = el('span', { style: { position: 'absolute', visibility: 'hidden' } }, 'x'.repeat(100)); this.pre.append(p); this.cw = p.getBoundingClientRect().width / 100; p.remove(); this.lh = 20; }
  paint() {
    const v = this.ta.value; this.pre.innerHTML = highlight(v, this.api.ctx()) + '\n'; const n = v.split('\n').length; let g = ''; for (let i = 1; i <= n; i++) g += `<div data-l="${i}" class="${this.api.breaks.has(i) ? 'brk ' : ''}${this.err?.line === i ? 'err ' : ''}${this.warn?.has(i) ? 'wrn' : ''}" title="Click to pause here when running">${i}</div>`; this.gut.innerHTML = `<div class="ed-gi">${g}</div>`; this.lines(); this.sync();
  }
  lines() { let h = ''; const bar = (l, c) => { h += `<div class="${c}" style="top:${8 + (l - 1) * 20}px"></div>`; }; for (const l of this.api.breaks) bar(l, 'brk'); if (this.running) for (const l of this.running) bar(l, 'run'); if (this.err) bar(this.err.line, 'err'); this.marks.innerHTML = `<div class="ed-mi">${h}</div>`; this.sync(); }
  sync() { const { scrollTop: t, scrollLeft: l } = this.ta; this.pre.style.transform = `translate(${-l}px, ${-t}px)`; for (const x of [this.gut.firstChild, this.marks.firstChild]) if (x) x.style.transform = `translateY(${-t}px)`; if (this.items.length) this.close(); }
  problem(err, warns) { const w = new Map((warns || []).map((x) => [x.line, x.message])); if (err?.line === this.err?.line && err?.message === this.err?.message && JSON.stringify([...w]) === JSON.stringify([...(this.warn || [])])) return; this.err = err; this.warn = w; this.paint(); this.where(); }
  markRun(lines) { this.running = lines; this.lines(); }
  reveal(line) { const y = 8 + (line - 1) * 20, t = this.ta; if (y < t.scrollTop + 20 || y > t.scrollTop + t.clientHeight - 60) t.scrollTop = Math.max(0, y - t.clientHeight / 3); }
  goto(line, focus = true) { const ls = this.ta.value.split('\n'); let a = 0; for (let i = 0; i < line - 1 && i < ls.length; i++) a += ls[i].length + 1; const ln = ls[line - 1] || ''; const s = a + (ln.length - ln.trimStart().length); if (focus) this.ta.focus({ preventScroll: true }); this.ta.setSelectionRange(s, a + ln.length); this.reveal(line); this.where(); }
  caret() { const v = this.ta.value.slice(0, this.ta.selectionStart); const l = v.split('\n'); return { line: l.length, col: l[l.length - 1].length, before: l[l.length - 1] }; }

  // ---- hint line: what this command wants, or what is wrong on this line ----
  where() {
    const c = this.caret(); const say = (cls, ...k) => { this.hint.className = 'ed-hint ' + cls; this.hint.replaceChildren(...k.map((x) => (typeof x === 'string' ? document.createTextNode(x) : x))); };
    if (this.err && (this.err.line === c.line || !this.ta.value.slice(this.ta.selectionStart).trim())) return say('bad', el('b', {}, `Line ${this.err.line}: `), this.err.message);
    if (this.warn?.has(c.line)) return say('warn', this.warn.get(c.line)); let d = 0, i = c.before.length - 1, q = null; for (; i >= 0; i--) { const ch = c.before[i]; if (q) { if (ch === q) q = null; continue; } if (ch === '"' || ch === "'") q = ch; else if (ch === ')') d++; else if (ch === '(') { if (!d) break; d--; } }
    if (i > 0) { const m = /([\w.]+)$/.exec(c.before.slice(0, i)); const spec = m && this.specOf(m[1]); if (spec) { let n = 0, dd = 0; for (const ch of c.before.slice(i + 1)) { if ('([{'.includes(ch)) dd++; else if (')]}'.includes(ch)) dd--; else if (ch === ',' && !dd) n++; } const kw = /(\w+)\s*=\s*[^,=]*$/.exec(c.before.slice(i + 1))?.[1]; const ps = params(spec.sig); return say('', el('b', {}, m[1].split('.').pop()), '(', ...ps.flatMap((p, j) => [j ? ', ' : '', el('span', { class: (kw ? p.name === kw : j === n) ? 'now' : '' }, p.name + (p.def ? '=' + p.def : ''))]), ')  ', el('span', { class: 'muted' }, spec.doc)); } }
    if (this.err) return say('bad', el('b', {}, `Line ${this.err.line}: `), this.err.message); if (this.warn?.size) { const [l, t] = [...this.warn][0]; return say('warn', `Line ${l}: ${t}`); } say('', '');
  }
  kind(path) { const sym = this.api.ctx().sym; const [a, ...r] = path.split('.'); let k = sym.get(a); for (const n of r) k = k && CHILDREN[k]?.[n]; return k || null; }
  specOf(path) { const i = path.lastIndexOf('.'); if (i < 0) return FUNCS[path] || null; const k = this.kind(path.slice(0, i)); return (k && API[k]?.[path.slice(i + 1)]) || null; }

  // ---- suggestions ----
  complete(force = false) {
    const c = this.caret(); if (/[#"']/.test(c.before.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '')) || this.ta.selectionStart !== this.ta.selectionEnd) return this.close(); const m = /((?:[A-Za-z_]\w*\.)*)([A-Za-z_]\w*)?$/.exec(c.before); if (!m) return this.close(); const base = m[1].slice(0, -1), word = m[2] || ''; if (!base && !word && !force) return this.close(); if (/\d$/.test(c.before.slice(0, c.before.length - m[0].length))) return this.close();
    const ctx = this.api.ctx(); let list = []; const put = (n, k, d, ins) => list.push({ n, k, d, ins: ins ?? n });
    if (base) { const k = this.kind(base); if (k) { for (const [n, s] of Object.entries(API[k] || {})) put(n, 'f', s.doc, n + (s.sig ? '(' : '()')); for (const [n, q] of Object.entries(CHILDREN[k] || {})) put(n, 'a', q === 'Axis' ? 'Controller stick' : q); } else if (MODS[base] && !ctx.vars.has(base)) for (const n of MODS[base]) put(n, 'a', base); else return this.close(); }
    else { if (/\b(def|for|import)\s+\w*$/.test(c.before)) return this.close(); for (const [n, k] of ctx.sym) put(n, 'v', k); for (const n of ctx.vars) put(n, 'v', 'variable'); for (const [n, d] of ctx.funcs) put(n, 'f', 'your function', n + (d.params.length ? '(' : '()')); for (const [n, s] of Object.entries(FUNCS)) put(n, 'f', s.doc, n + (s.sig ? '(' : '()')); for (const n of PLAIN) put(n, 'o', 'constant'); for (const n of ['Color', 'SoundType', 'random', 'math']) put(n, 'o', ''); for (const n of BUILTIN) put(n, 'f', '', n + '('); for (const n of ['while True:', 'while', 'for', 'if', 'elif', 'else:', 'def', 'return', 'break', 'continue', 'global', 'and', 'or', 'not', 'True', 'False', 'None', 'in', 'pass', 'import']) put(n, 'k', '', /:$|True|False|None|break|continue|pass/.test(n) ? n : n + ' '); }
    const w = word.toLowerCase(); const seen = new Set(); list = list.filter((x) => !seen.has(x.n) && seen.add(x.n) && x.n.toLowerCase().includes(w) && x.n !== word).map((x) => ({ ...x, r: x.n.startsWith(word) ? 0 : x.n.toLowerCase().startsWith(w) ? 1 : 2 })).sort((a, b) => a.r - b.r).slice(0, 40); if (word.length < 2 && !base && !force) list = list.filter((x) => x.r < 2); if (!list.length) return this.close();
    this.items = list; this.at = 0; this.word = word; this.metrics(); this.drawPop(); const a = this.ta.getBoundingClientRect(), r = this.root.getBoundingClientRect(); const x = a.left - r.left + 10 + (c.col - word.length) * this.cw - this.ta.scrollLeft, y = a.top - r.top + 8 + c.line * 20 - this.ta.scrollTop; const h = Math.min(230, list.length * 26 + 8); this.pop.style.left = Math.max(4, Math.min(x, r.width - 330)) + 'px'; this.pop.style.top = (y + h > r.height - 10 && y > h + 30 ? y - 22 - h : y + 2) + 'px'; this.pop.classList.add('on');
  }
  drawPop() { this.pop.replaceChildren(...this.items.map((x, i) => el('div', { class: 'ed-it' + (i === this.at ? ' on' : ''), onpointerdown: (e) => { e.preventDefault(); this.at = i; this.accept(); } }, el('i', { class: 'k-' + x.k }), el('b', {}, x.n), el('span', {}, x.d || '')))); this.pop.children[this.at]?.scrollIntoView({ block: 'nearest' }); }
  close() { if (this.items.length) { this.items = []; this.pop.classList.remove('on'); } }
  accept() { const x = this.items[this.at]; const s = this.ta.selectionStart; let ins = x.ins; if (/\($/.test(ins) && this.ta.value[s] === '(') ins = ins.slice(0, -1); this.close(); this.replace(s - this.word.length, s, ins); if (/[.(]$/.test(ins)) this.where(); }
  replace(a, b, text, sel) { this.ta.setRangeText(text, a, b, 'end'); if (sel) this.ta.setSelectionRange(...sel); this.paint(); this.api.change(this.ta.value, false); this.where(); const c = this.caret(); const x = 10 + c.col * (this.cw || 7.8); if (x > this.ta.scrollLeft + this.ta.clientWidth - 20) this.ta.scrollLeft = x - this.ta.clientWidth / 2; }
  key(e) {
    const ta = this.ta, v = ta.value, a = ta.selectionStart, b = ta.selectionEnd; const mod = e.metaKey || e.ctrlKey; const done = () => { e.preventDefault(); e.stopPropagation(); };
    if (this.items.length) { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { this.at = (this.at + (e.key === 'ArrowDown' ? 1 : this.items.length - 1)) % this.items.length; this.drawPop(); return done(); } if (e.key === 'Tab' || (e.key === 'Enter' && (this.word || this.moved))) { this.accept(); return done(); } if (e.key === 'Escape') { this.close(); return done(); } }
    if (mod && !e.altKey && e.key.toLowerCase() === 'z') { e.shiftKey ? this.api.redo() : this.api.undo(); return done(); } if (e.ctrlKey && e.key === ' ') { this.complete(true); return done(); } if (e.key === 'Escape') { ta.blur(); return done(); }
    const ls = a ? v.lastIndexOf('\n', a - 1) + 1 : 0; const block = (f) => { const le = v.indexOf('\n', b > a && v[b - 1] === '\n' ? b - 1 : b); const end = le < 0 ? v.length : le; const old = v.slice(ls, end); const nw = old.split('\n').map(f).join('\n'); const d0 = nw.split('\n')[0].length - old.split('\n')[0].length; this.replace(ls, end, nw, a === b ? [Math.max(ls, a + d0), Math.max(ls, a + d0)] : [ls, ls + nw.length]); };
    if (e.key === 'Tab') { if (e.shiftKey) block((l) => l.replace(/^ {1,4}|^\t/, '')); else if (a !== b && v.slice(a, b).includes('\n')) block((l) => (l ? '    ' + l : l)); else this.replace(a, b, ' '.repeat(4 - ((a - ls) % 4))); return done(); }
    if (mod && e.key === '/') { const sel = v.slice(ls, b).split('\n').filter((l) => l.trim()); const un = sel.length && sel.every((l) => /^\s*#/.test(l)); block((l) => (un ? l.replace(/^(\s*)# ?/, '$1') : l.trim() ? l.replace(/^(\s*)/, '$1# ') : l)); return done(); }
    if (e.key === 'Enter' && !mod) { const line = v.slice(ls, a); let ind = /^\s*/.exec(line)[0]; const code = bare(line).trimEnd(); if (code.endsWith(':')) ind += '    '; else if (/^\s*(return|break|continue|pass)\b/.test(code)) ind = ind.slice(4); this.replace(a, b, '\n' + ind); const y = this.caret().line * 20 + 8; if (y > ta.scrollTop + ta.clientHeight - 16) ta.scrollTop = y - ta.clientHeight + 30; return done(); }
    if (e.key === 'Backspace' && a === b && !mod && !e.altKey && a > ls && !v.slice(ls, a).trim()) { this.replace(a - (((a - ls - 1) % 4) + 1), a, ''); return done(); }
  }
}
export { suggest };
