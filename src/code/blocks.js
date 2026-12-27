// The block editor. Blocks are drawn from the parsed Python and every change is made to that tree and printed back, so
// blocks and Python are always the same program. Lines VIQCAD has no sentence for show as Python you can still edit.
import { el } from '../util.js';
import { openMenu, toast, promptText } from '../ui-core.js';
import { exprSrc, headSrc, toSource, parse, isName, quote, walkStmts } from './python.js';
import { GROUPS } from './vexapi.js';
import { stmtInfo, exprInfo, labelOf, snip, expr, waitUntil, toksText, programNames, kindOf } from './say.js';

let meas = null; const textW = (t) => { meas ||= document.createElement('canvas').getContext('2d'); meas.font = '12px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif'; return Math.ceil(meas.measureText(t).width); };
export const CATS = [['drive', 'Drive'], ['motor', 'Motors'], ['control', 'Control'], ['sense', 'Sensors'], ['event', 'Controller'], ['looks', 'Brain'], ['math', 'Math'], ['vars', 'Variables'], ['func', 'Functions']];

/** The palette: Python snippets that use this robot's own names. */
export function palette(ctx) {
  const by = (...k) => [...ctx.sym].filter(([n, q]) => k.includes(q) && !ctx.driveMotors?.has(n)).map(([n]) => n);
  const out = {}; const drv = by('SmartDrive', 'DriveTrain')[0]; const gyro = drv && ctx.sym.get(drv) === 'SmartDrive';
  out.drive = drv ? [`${drv}.drive_for(FORWARD, 200, MM)`, `${drv}.turn_for(RIGHT, 90, DEGREES)`, ...(gyro ? [`${drv}.turn_to_heading(90, DEGREES)`] : []), `${drv}.drive(FORWARD)`, `${drv}.turn(RIGHT)`, `${drv}.stop()`, `${drv}.set_drive_velocity(50, PERCENT)`, `${drv}.set_turn_velocity(50, PERCENT)`, `${drv}.set_stopping(BRAKE)`, `${drv}.set_timeout(2, SECONDS)`, ...(gyro ? [`${drv}.set_heading(0, DEGREES)`, { e: `${drv}.heading(DEGREES)` }, { e: `${drv}.rotation(DEGREES)` }] : []), { e: `${drv}.is_done()` }] : [{ note: 'VIQCAD found no left and right drive wheels with motors on this robot. Give each side a motor that turns its wheels, or use the Motors blocks.' }];
  const grp = by('MotorGroup'), one = by('Motor'); const m = grp[0] || one[0] || [...ctx.sym].find(([, k]) => k === 'Motor')?.[0];
  out.motor = m ? [`${m}.spin_for(FORWARD, 90, DEGREES)`, `${m}.spin(FORWARD)`, `${m}.stop()`, `${m}.spin_to_position(90, DEGREES)`, `${m}.set_velocity(50, PERCENT)`, `${m}.set_stopping(HOLD)`, `${m}.set_position(0, DEGREES)`, { e: `${m}.position(DEGREES)` }, { e: `${m}.velocity(PERCENT)` }, { e: `${m}.is_done()` }] : [{ note: 'Add a Smart Motor to the robot to get motor blocks.' }];
  out.control = ['wait(1, SECONDS)', 'for i in range(4):\n    pass', 'while True:\n    pass', 'if True:\n    pass', 'if True:\n    pass\nelse:\n    pass', 'while not True:\n    wait(20, MSEC)', 'while True:\n    break', 'break', 'brain.program_stop()', { s: '# note to self', label: 'note' }].filter((x) => x !== 'while True:\n    break');
  const s = []; for (const [n, k] of ctx.sym) { if (k === 'Distance') s.push({ e: `${n}.object_distance(MM)` }, { e: `${n}.is_object_detected()` }); if (k === 'Sonar') s.push({ e: `${n}.distance(MM)` }); if (k === 'Optical') s.push({ e: `${n}.color() == Color.RED` }, { e: `${n}.is_near_object()` }, { e: `${n}.hue()` }); if (k === 'ColorSensor') s.push({ e: `${n}.is_near_object()` }, { e: `${n}.hue()` }); if (k === 'Bumper' || k === 'Touchled') s.push({ e: `${n}.pressing()` }); }
  if (gyro) s.push({ e: 'brain_inertial.heading(DEGREES)' }, { e: 'brain_inertial.rotation(DEGREES)' }, 'brain_inertial.set_heading(0, DEGREES)'); s.push({ e: 'brain.timer.time(SECONDS)' }, 'brain.timer.clear()', { e: 'brain.buttonCheck.pressing()' });
  if (!s.some((x) => /distance|color|pressing\(\)$/.test(x.e || '') && !/brain/.test(x.e))) s.push({ note: 'Add a sensor to your robot in Build (Electronics) and its blocks show up here.' }); out.sense = s;
  const f = [...ctx.funcs.keys()][0] || 'my_function';
  out.event = [{ e: 'controller.buttonLUp.pressing()' }, { e: 'controller.axisA.position()' }, `controller.buttonLUp.pressed(${f})`, `controller.buttonLUp.released(${f})`, 'remote_control_code_enabled = False', `Thread(${f})`];
  out.looks = ['print("hello")', 'brain.screen.print("hello")', 'brain.screen.next_row()', 'brain.screen.clear_screen()', 'brain.play_sound(SoundType.TADA)', ...by('Touchled').flatMap((n) => [`${n}.set_color(Color.GREEN)`, `${n}.off()`])];
  out.math = [{ e: '0 + 0' }, { e: '0 - 0' }, { e: '0 * 0' }, { e: '0 / 0' }, { e: '0 > 50' }, { e: '0 < 50' }, { e: '0 == 50' }, { e: 'True and True' }, { e: 'True or True' }, { e: 'not True' }, { e: 'random.randint(1, 10)' }, { e: 'abs(0)' }, { e: 'round(0)' }];
  const v = [...ctx.vars][0]; out.vars = [{ button: 'Make a variable', run: 'var' }, ...(v ? [`${v} = 0`, `${v} += 1`, ...[...ctx.vars].map((n) => ({ e: n }))] : [])];
  out.func = [{ button: 'Make a function', run: 'def' }, ...[...ctx.funcs].map(([n, d]) => `${n}(${d.params.filter((p) => !p.def).map(() => '0').join(', ')})`), 'return'];
  return out;
}
/** Text as its box shows it: a one-line box can't hold a line break, so that is written \\n, as in Python. */
const shown = (v) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
const meant = (t) => t.replace(/\\([\\nrt])/g, (_, c) => ({ '\\': '\\', n: '\n', r: '\r', t: '\t' })[c]);
const blankFor = (want) => expr(want === 'bool' ? 'True' : want === 'any' ? '0' : GROUPS[want] ? GROUPS[want][0] : '0');

export class Blocks {
  /** api: { mod(), ctx(), commit(), breaks:Set, toggleBreak(line), show(line), readOnly() } */
  constructor(host, api) {
    this.api = api; this.slots = new WeakMap(); this.lists = new WeakMap(); this.stmts = new WeakMap(); this.byLine = new Map(); this.sel = null; this.cat = 'drive';
    this.cats = el('div', { class: 'cb-cats' }); this.pal = el('div', { class: 'cb-pal' }); this.canvas = el('div', { class: 'cb-canvas', tabindex: 0 }); this.msg = el('div', { class: 'cb-msg' });
    this.root = el('div', { class: 'cb-root' }, el('div', { class: 'cb-side' }, this.cats, this.pal), el('div', { class: 'cb-main' }, this.msg, this.canvas)); host.append(this.root);
    for (const [k, l] of CATS) this.cats.append(el('button', { class: `cb-cat cat-${k}`, 'data-cat': k, title: l, onclick: () => { const again = this.cat === k && this.root.classList.contains('open'); this.root.classList.toggle('open', !again); this.cat = k; this.pal.querySelector(`[data-sec="${k}"]`)?.scrollIntoView({ block: 'start' }); this.markCat(); } }, el('i'), el('span', {}, l)));
    this.pal.addEventListener('scroll', () => { const t = this.pal.getBoundingClientRect().top + 30; let c = 'drive'; for (const s of this.pal.querySelectorAll('[data-sec]')) if (s.getBoundingClientRect().top <= t) c = s.dataset.sec; if (this.pal.scrollTop + this.pal.clientHeight > this.pal.scrollHeight - 4 && this.pal.scrollTop > 0 && CATS.findIndex(([k]) => k === this.cat) > CATS.findIndex(([k]) => k === c)) c = this.cat; if (c !== this.cat) { this.cat = c; this.markCat(); } });
    this.root.addEventListener('pointerdown', (e) => this.down(e)); this.root.addEventListener('contextmenu', (e) => this.menu(e)); this.canvas.addEventListener('keydown', (e) => this.key(e)); this.canvas.addEventListener('pointerdown', () => this.root.classList.remove('open'), true);
  }
  markCat() { for (const b of this.cats.children) b.classList.toggle('on', b.dataset.cat === this.cat); }
  commit() { if (!this.locked()) this.api.commit(); }
  /** While the Python has a mistake, the blocks are the program from before it: changing them would throw away what was typed since. */
  locked() { if (this.problem) toast(`Fix line ${this.problem.line} in Python first. Then you can use the blocks again.`, 'warn', 3500); return !!this.problem; }

  // ---------------- drawing ----------------
  render(problem) {
    const mod = this.api.mod(), ctx = this.api.ctx(); this.ctx = ctx; const at = this.canvas.scrollTop; this.problem = problem; this.canvas.inert = !!problem; this.msg.textContent = ''; this.msg.classList.toggle('on', !!problem); this.canvas.classList.toggle('stale', !!problem);
    if (problem) { if (this.drawn !== mod) { this.drawn = mod; this.byLine.clear(); this.canvas.textContent = ''; this.drawPalette(ctx); } this.msg.append(el('b', {}, `Line ${problem.line}: `), problem.message + ' ', el('button', { class: 'cb-link', onclick: () => this.api.show(problem.line, 'python') }, 'Fix it in Python')); return; }
    this.drawn = mod; this.byLine.clear(); this.canvas.textContent = ''; this.drawPalette(ctx);
    const defs = mod.body.filter((s) => s.k === 'def').length; const hat = el('div', { class: 'cb-hat' }, 'When the program starts'); this.canvas.append(hat, this.list(mod.body, mod, true));
    if (!mod.body.some((s) => s.k !== 'comment' && s.k !== 'pass') && !defs) this.canvas.append(el('div', { class: 'cb-empty' }, 'Drag blocks here, or click one to add it.'));
    this.canvas.scrollTop = at; if (this.selLine) this.select(this.byLine.get(this.selLine) || null); this.markRun(this.running);
  }
  drawPalette(ctx) {
    const key = JSON.stringify([[...ctx.sym], [...ctx.vars], [...ctx.funcs].map(([n, d]) => [n, d.params.map((p) => p.name)])]); if (key === this.palKey) return; this.palKey = key; const at = this.pal.scrollTop; this.pal.textContent = ''; const items = palette(ctx);
    for (const [k, label] of CATS) {
      const sec = el('div', { class: 'cb-sec', 'data-sec': k }, el('div', { class: 'cb-sech' }, label));
      for (const it of items[k]) {
        if (it.note) { sec.append(el('div', { class: 'cb-note' }, it.note)); continue; }
        if (it.button) { sec.append(el('button', { class: 'btn small', onclick: () => (it.run === 'var' ? this.makeVar() : this.makeDef()) }, '+ ' + it.button)); continue; }
        const src = typeof it === 'string' ? it : it.s || it.e; let node;
        try { node = it.e ? this.exprEl(expr(src), () => {}, 'any', true) : this.stmtEl(snip(src), null, true); } catch (e) { console.warn('palette', src, e); continue; }
        node.classList.add('cb-item'); node.dataset.src = src; node.dataset.kind = it.e ? 'e' : 's'; for (const x of node.querySelectorAll('input,select,button')) x.tabIndex = -1; sec.append(node);
      }
      this.pal.append(sec);
    }
    this.pal.scrollTop = at; this.markCat();
  }
  list(body, owner, top = false) {
    const L = el('div', { class: 'cb-list' + (top ? ' top' : '') }); this.lists.set(L, { body, owner, top }); let prev = null;
    for (const s of body) {
      if (top && s.k === 'def' && prev?.k !== 'def') L.append(el('div', { class: 'cb-gap' })); if (top && prev?.k === 'def' && s.k !== 'def') L.append(el('div', { class: 'cb-gap' }), el('div', { class: 'cb-hat more' }, 'then')); if (top && prev?.k === 'def' && s.k === 'def') L.append(el('div', { class: 'cb-gap' })); prev = s; L.append(this.stmtEl(s, body));
    }
    return L;
  }
  stmtEl(s, body, inPal = false) {
    const info = stmtInfo(s, this.ctx); const raw = info.raw; const B = el('div', { class: `cb cat-${s.k === 'comment' ? 'note' : info.cat}` + (info.pass ? ' pass' : '') + (info.quiet ? ' quiet' : ''), title: info.doc || '' });
    if (!inPal) { this.stmts.set(B, { s, body, info }); for (let l = s.line; l <= (s.body ? s.line : s.end || s.line); l++) if (!this.byLine.has(l)) this.byLine.set(l, B); if (this.api.breaks.has(s.line)) B.classList.add('brk'); }
    const head = el('div', { class: 'cb-head' }); B.append(head);
    if (s.k === 'comment') { head.append(this.textBox(s.text.replace(/^#\s?/, ''), (v) => { s.text = '# ' + v.replace(/\n/g, ' '); this.commit(); }, 'cb-cmt')); return B; }
    if (info.pass && !inPal) { head.append(el('span', { class: 'cb-ph' }, 'drag blocks here')); return B; }
    if (raw) head.append(...this.rawStmt(s)); else head.append(...this.toks(info.toks, body && (() => this.outside(s, body))));
    if (!inPal && info.extras?.length) head.append(el('button', { class: 'cb-more', title: 'More choices', onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); openMenu(info.extras.map(([label, run]) => ({ label, run: () => { run(); this.commit(); } })), r.left, r.bottom + 4); } }, '⋯'));
    if (s.tail && !inPal) head.append(el('span', { class: 'cb-tail', title: s.tail }, s.tail.replace(/^#\s?/, '')));
    if (info.leaf) return B;
    if (s.k === 'if') {
      B.classList.add('c'); let n = s; B.append(this.list(n.body, n));
      while (n.orelse) {
        const holder = n; const drop = el('button', { class: 'cb-more', title: 'Remove this branch', onclick: () => { const kill = holder.orelse[0]; if (kill.elif && holder.orelse.length === 1) holder.orelse = kill.orelse; else holder.orelse = null; this.commit(); } }, '✕');
        if (n.orelse.length === 1 && n.orelse[0].elif) { n = n.orelse[0]; const q = n; const mid = el('div', { class: 'cb-mid' }, ...this.toks(['else if', { t: 'slot', e: q.test, set: (x) => { q.test = x; }, want: 'bool' }]), inPal ? null : drop); if (!inPal) this.byLine.set(q.line, mid); B.append(mid, this.list(n.body, n)); } else { B.append(el('div', { class: 'cb-mid' }, 'else', inPal ? null : drop), this.list(n.orelse, n)); break; }
      }
      const last = n; B.append(el('div', { class: 'cb-foot' }, inPal || last.orelse ? null : el('button', { class: 'cb-more', title: 'Add else', onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); openMenu([{ label: 'Add “else”', run: () => { last.orelse = [snip('pass')]; this.commit(); } }, { label: 'Add “else if”', run: () => { const q = snip('if True:\n    pass'); q.elif = true; last.orelse = [q]; this.commit(); } }], r.left, r.bottom + 4); } }, '+')));
    } else if (s.body) { B.classList.add('c'); if (s.k === 'def') B.classList.add('def'); B.append(this.list(s.body, s), el('div', { class: 'cb-foot' })); if (s.orelse) B.append(this.list(s.orelse, s)); }
    return B;
  }
  rawStmt(s) {
    if (s.body) return [el('code', { class: 'cb-code' }, headSrc(s))];
    return [this.textBox(headSrc(s), (v) => { let n; try { const m = parse(v + '\n'); if (m.body.length !== 1 || m.body[0].body) throw new Error('Write one line here.'); n = m.body[0]; } catch (e) { toast(e.message, 'warn'); this.render(); return; } const { gap, tail } = s; for (const k of Object.keys(s)) delete s[k]; Object.assign(s, n, { gap, tail: n.tail || tail }); this.commit(); }, 'cb-raw')];
  }
  textBox(v, set, cls) {
    const i = el('input', { class: 'cb-in ' + (cls || ''), value: v, spellcheck: 'false', autocomplete: 'off' }); const size = () => { i.style.width = Math.max(16, Math.min(340, (/raw/.test(cls) ? i.value.length * 7 : textW(i.value)) + 6)) + 'px'; }; size(); i.addEventListener('input', size);
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); i.blur(); } else if (e.key === 'Escape') { i.value = v; i.blur(); } e.stopPropagation(); }); i.addEventListener('change', () => { if (i.value !== v) set(i.value); }); i.addEventListener('focus', () => { if (cls !== 'cb-cmt') i.select(); }); return i;
  }
  pick(options, v, set, cls = '', dim = false) { const known = options.some(([k]) => k === v); const s = el('select', { class: 'cb-sel ' + cls + (dim ? ' dim' : '') }, (known ? options : [[v, v], ...options]).map(([k, l]) => el('option', { value: k, selected: k === v }, l))); s.style.width = Math.min(170, textW(s.selectedOptions[0]?.textContent || v) + 20) + 'px'; s.addEventListener('change', () => { set(s.value); this.commit(); }); s.addEventListener('keydown', (e) => e.stopPropagation()); return s; }
  /** varSet runs after another variable was picked, before the program is written out. */
  toks(list, varSet) {
    return list.map((t) => {
      if (typeof t === 'string') return el('span', { class: 'cb-w' }, t);
      if (t.t === 'enum') { if (t.group === 'color') { const p = this.pick(GROUPS.color.map((c) => [c, labelOf(c)]), t.v, t.set, 'col'); return p; } return this.pick(GROUPS[t.group].map((c) => [c, labelOf(c)]), t.v, t.set, '', t.dim); }
      if (t.t === 'op') return this.pick(t.options, t.v, t.set, 'op'); if (t.t === 'self') return this.pick(t.options, t.v, t.set, 'self');
      if (t.t === 'var') return this.pick([...this.ctx.vars].map((n) => [n, n]), t.v, (v) => { t.set(v); varSet?.(); }, 'var');
      if (t.t === 'fn') { const f = [...this.ctx.funcs.keys()].map((n) => [n, n]); return this.pick(f.length ? f : [[t.v, t.v]], t.v, t.set, 'fn'); }
      if (t.t === 'fnname') return el('b', { class: 'cb-w' }, t.v); return this.exprEl(t.e, t.set, t.want);
    });
  }
  /** One value: a number box, a text box, a menu, or a round block made of more values. */
  exprEl(e, set, want, inPal = false) {
    const put = (x) => { set(x); this.commit(); }; const reg = (n) => { this.slots.set(n, { set, want, e, inPal }); n.classList.add('cb-slot'); return n; };
    const typed = (v) => { try { put(expr(v)); } catch (x) { toast(x.message, 'warn'); this.render(); } };
    if (e.k === 'num' || (e.k === 'un' && e.a.k === 'num')) return reg(this.textBox(exprSrc(e), typed, 'num'));
    if (e.k === 'str') return reg(el('span', { class: 'cb-str' }, '“', this.textBox(shown(e.v), (t) => { const v = meant(t); put({ k: 'str', raw: quote(v), v }); }, 'txt'), '”'));
    if (e.k === 'const' && e.v !== 'None') return reg(this.pick([['True', 'true'], ['False', 'false']], e.v, (v) => set(expr(v)), 'bool'));
    if (e.k === 'name' && this.ctx.vars.has(e.v)) return reg(inPal ? el('span', { class: 'cb-x cat-vars' }, e.v) : this.pick([...this.ctx.vars].map((n) => [n, n]), e.v, (v) => set({ k: 'name', v }), 'var'));
    const src = exprSrc(e, true); for (const g of ['color', 'dir', 'turn']) if (GROUPS[g].includes(src)) return reg(this.pick(GROUPS[g].map((c) => [c, labelOf(c)]), src, (v) => set(expr(v))));
    const i = exprInfo(e, this.ctx); if (i) { const n = reg(el('span', { class: `cb-x cat-${i.cat}` + (i.ret === 'bool' ? ' bool' : ''), title: i.doc || '' }, ...this.toks(i.toks))); return n; }
    return reg(this.textBox(src, typed, 'cb-raw'));
  }

  // ---------------- running, selecting ----------------
  markRun(lines) { this.running = lines; for (const x of this.canvas.querySelectorAll('.run')) x.classList.remove('run'); if (!lines) return; for (const l of lines) this.byLine.get(l)?.classList.add('run'); }
  reveal(line) { const b = this.byLine.get(line); if (!b) return; const r = b.getBoundingClientRect(), c = this.canvas.getBoundingClientRect(); if (r.top < c.top + 20 || r.top > c.bottom - 60) this.canvas.scrollTop += r.top - c.top - c.height / 3; }
  select(b) { this.sel?.classList.remove('sel'); this.sel = b; const d = b && this.stmts.get(b); this.selLine = d?.s.line ?? null; if (d) b.classList.add('sel'); }
  goto(line) { const b = this.byLine.get(line); if (b) { this.select(b); this.reveal(line); } }

  // ---------------- changing the program ----------------
  insert(body, i, s) {
    if (body.length === 1 && body[0].k === 'pass') { body.length = 0; i = 0; } body.splice(i, 0, s); this.outside(s, body);
  }
  /** Python treats a name set inside a function as new there; blocks mean the shared one, so say so with "global". */
  outside(s, body) {
    const mod = this.api.mod(); const find = (list) => { for (const d of list) { if (d.k === 'def') { if (d.body === body || [...walkStmts(d.body)].some((x) => x.body === body || x.orelse === body)) return d; } else for (const q of [d.body, d.orelse]) if (q) { const r = find(q); if (r) return r; } } return null; };
    const d = find(mod.body); if (!d) return; const names = new Set(); for (const x of walkStmts([s])) { const t = x.k === 'assign' ? x.targets : x.k === 'aug' ? [x.target] : []; for (const q of t) if (q.k === 'name') names.add(q.v); }
    const top = new Set(); for (const x of mod.body) if (x.k === 'assign') for (const q of x.targets) if (q.k === 'name') top.add(q.v); top.add('remote_control_code_enabled');
    for (const n of names) { if (!top.has(n) || d.params.some((p) => p.name === n)) continue; let g = d.body.find((x) => x.k === 'global'); if (g) { if (!g.names.includes(n)) g.names.push(n); } else d.body.unshift(snip('global ' + n)); }
  }
  remove(s, body) { const i = body.indexOf(s); if (i >= 0) body.splice(i, 1); if (body !== this.api.mod().body && !body.some((x) => x.k !== 'comment')) body.push(snip('pass')); }
  /** Add at the selected block, or at the end of the main program (before the functions' own code never matters). */
  add(src) {
    const s = snip(src); const d = this.sel && this.stmts.get(this.sel); const mod = this.api.mod();
    if (d && d.body?.includes(d.s)) { if (d.s.k === 'pass') this.insert(d.body, 0, s); else if (d.s.body && d.s.body.length === 1 && d.s.body[0].k === 'pass') this.insert(d.s.body, 0, s); else this.insert(d.body, d.body.indexOf(d.s) + 1, s); } else mod.body.push(s);
    this.pickNew = s; this.commit(); this.selectStmt(s);
  }
  /** After a commit the tree is a new one: find the same line again by its place in the printout. */
  selectStmt(s) { const l = s.newLine; if (l) this.goto(l); }
  async makeVar() { if (this.locked()) return; const n = (await promptText('New variable', '', 'A short name without spaces, like score or turns_done.'))?.trim().replace(/\s+/g, '_'); if (!n) return; if (!isName(n) || this.ctx.sym.has(n) || this.ctx.funcs.has(n)) { toast(this.ctx.sym.has(n) || this.ctx.funcs.has(n) ? `"${n}" is already used for something else.` : 'Use letters, numbers and _ only, and start with a letter.', 'warn'); return; } const b = this.api.mod().body; let i = 0; while (i < b.length && ['comment', 'import'].includes(b[i].k)) i++; b.splice(i, 0, snip(`${n} = 0`)); this.commit(); }
  async makeDef() { if (this.locked()) return; const n = (await promptText('New function', '', 'What does it do? Like grab_bag or drive_square.'))?.trim().replace(/\s+/g, '_'); if (!n) return; if (!isName(n) || this.ctx.sym.has(n) || this.ctx.vars.has(n) || this.ctx.funcs.has(n)) { toast(isName(n) ? `"${n}" is already used for something else.` : 'Use letters, numbers and _ only, and start with a letter.', 'warn'); return; } const b = this.api.mod().body; let i = 0; b.forEach((s, j) => { if (s.k === 'def') i = j + 1; }); if (!i) while (i < b.length && (['comment', 'import'].includes(b[i].k) || (b[i].k === 'assign' && b[i].value.k !== 'call'))) i++; b.splice(i, 0, snip(`def ${n}():\n    pass`)); this.commit(); }

  key(e) {
    if (e.target !== this.canvas || this.problem) return; const d = this.sel && this.stmts.get(this.sel); const mod = e.metaKey || e.ctrlKey; const done = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const all = [...this.canvas.querySelectorAll('.cb')]; const i = all.indexOf(this.sel); const n = all[i < 0 ? 0 : Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]; if (n) { this.select(n); this.reveal(this.selLine); } done(); return; }
    if (mod && e.key === 'v' && this.clip) { this.add(this.clip); done(); return; } if (!d) return;
    if (e.key === 'Backspace' || e.key === 'Delete') { this.remove(d.s, d.body); this.select(null); this.commit(); done(); } else if (mod && (e.key === 'c' || e.key === 'x')) { this.clip = toSource({ k: 'module', body: [d.s] }); if (e.key === 'x') { this.remove(d.s, d.body); this.select(null); this.commit(); } done(); } else if (mod && e.key === 'd') { this.add(toSource({ k: 'module', body: [d.s] })); done(); } else if (e.key === 'Escape') { this.select(null); done(); }
  }
  menu(e) {
    if (this.problem || e.target.closest('.cb-side')) { e.preventDefault(); return; } const sl = e.target.closest('.cb-slot'); const b = e.target.closest('.cb'); if (!b || !this.stmts.has(b)) return; e.preventDefault(); const { s, body, info } = this.stmts.get(b); this.select(b); const items = [];
    if (sl && this.slots.get(sl)) {
      const q = this.slots.get(sl); const put = (src) => () => { q.set(expr(src)); this.commit(); }; const pal = palette(this.ctx); const nice = (src) => toksText([{ t: 'slot', e: expr(src) }], this.ctx); const sub = (k) => pal[k].filter((x) => x.e).map((x) => ({ label: nice(x.e), run: put(x.e) }));
      items.push({ header: 'This value' }, { label: 'Write it as Python…', run: async () => { const v = await promptText('Value', exprSrc(q.e, true), 'Any Python value, like speed * 2'); if (v == null) return; try { q.set(expr(v)); this.commit(); } catch (x) { toast(x.message, 'warn'); } } });
      if (this.ctx.vars.size) items.push({ label: 'Use a variable', sub: [...this.ctx.vars].map((n) => ({ label: n, run: put(n) })) }); if (sub('sense').length) items.push({ label: 'Use a sensor', sub: sub('sense') }); items.push({ label: 'Use math', sub: sub('math') }, { label: 'Clear', run: () => { q.set(blankFor(q.want)); this.commit(); } }, '-');
    }
    for (const [label, run] of info.extras || []) items.push({ label, run: () => { run(); this.commit(); } }); if (info.extras?.length) items.push('-');
    items.push({ label: 'Duplicate', run: () => { this.select(b); this.add(toSource({ k: 'module', body: [s] })); } }, { label: 'Add a note above', run: () => { body.splice(body.indexOf(s), 0, snip('# note')); this.commit(); } }, { label: this.api.breaks.has(s.line) ? 'Don\'t pause here' : 'Pause here when running', run: () => this.api.toggleBreak(s.line) }, { label: 'Show in Python', run: () => this.api.show(s.line, 'python') }, '-', { label: 'Delete', run: () => { this.remove(s, body); this.commit(); } });
    openMenu(items, e.clientX, e.clientY);
  }

  // ---------------- dragging ----------------
  down(e) {
    if (e.button !== 0) return; const t = e.target; if (t.closest('button')) return; const item = t.closest('.cb-item'); const form = t.closest('input,select'); if (this.problem) { if (item) { e.preventDefault(); this.locked(); } return; }
    if (!item && form) return; if (item) e.preventDefault(); const ex = !item && t.closest('.cb-x'); const b = !item && t.closest('.cb'); if (!item && !b) { if (t.closest('.cb-canvas')) { this.select(null); this.canvas.focus({ preventScroll: true }); } return; }
    let src, kind, from = null, node;
    if (item) { src = item.dataset.src; kind = item.dataset.kind; node = item; } else if (ex) { const q = this.slots.get(ex); src = exprSrc(q.e, true); kind = 'e'; from = { slot: q }; node = ex; } else { const d = this.stmts.get(b); this.select(b); this.canvas.focus({ preventScroll: true }); if (d.info.pass) return; src = null; kind = 's'; from = { s: d.s, body: d.body }; node = b; }
    const x0 = e.clientX, y0 = e.clientY; let ghost = null, mark = null, drop = null, timer = 0, last = e;
    const move = (ev) => {
      last = ev; if (!ghost) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return; const r = node.getBoundingClientRect(); ghost = node.cloneNode(true); ghost.classList.add('cb-ghost'); ghost.classList.remove('sel', 'cb-item', 'run'); ghost.style.width = r.width + 'px'; ghost._dx = x0 - r.left; ghost._dy = y0 - r.top; document.body.append(ghost); if (from) node.classList.add('lift'); mark = el('div', { class: 'cb-mark' }); document.body.classList.add('cb-dragging'); if (item) this.root.classList.remove('open'); timer = setInterval(() => { const c = this.canvas.getBoundingClientRect(); if (last.clientX < c.left || last.clientX > c.right) return; const d = last.clientY < c.top + 36 ? -10 : last.clientY > c.bottom - 36 ? 10 : 0; if (d) { this.canvas.scrollTop += d; aim(last); } }, 16); }
      ghost.style.transform = `translate(${ev.clientX - ghost._dx}px, ${ev.clientY - ghost._dy}px)`; aim(ev);
    };
    const aim = (ev) => {
      for (const s of this.canvas.querySelectorAll('.aim')) s.classList.remove('aim'); mark.remove(); drop = null; const c = this.canvas.getBoundingClientRect(); const over = ev.clientX >= c.left && ev.clientX <= c.right && ev.clientY >= c.top - 10 && ev.clientY <= c.bottom + 10; const kill = from && ev.clientX < this.root.querySelector('.cb-side').getBoundingClientRect().right && ev.clientX > this.root.getBoundingClientRect().left; ghost.classList.toggle('kill', !!kill); if (kill) { drop = { kill: true }; return; } if (!over) return;
      if (kind === 'e') { for (const n of document.elementsFromPoint(ev.clientX, ev.clientY)) { const s = n.closest?.('.cb-slot'); if (s && this.canvas.contains(s) && !node.contains(s) && this.slots.has(s)) { s.classList.add('aim'); drop = { slot: this.slots.get(s) }; return; } } return; }
      let best = null; for (const L of this.canvas.querySelectorAll('.cb-list')) {
        if (node.contains(L) && from) continue; const { body } = this.lists.get(L); const r = L.getBoundingClientRect(); if (ev.clientX < r.left - 40) continue; const kids = [...L.children].filter((k) => k.classList.contains('cb')); const isDef = from?.s?.k === 'def' || /^def /.test(src || ''); if (isDef && !this.lists.get(L).top) continue;
        const ys = kids.length ? [...kids.map((k) => k.getBoundingClientRect().top), kids[kids.length - 1].getBoundingClientRect().bottom] : [r.top]; ys.forEach((y, i) => { const d = Math.abs(ev.clientY - ghost._dy - y + 4) + Math.max(0, ev.clientX - ghost._dx - r.left) * 0.25 + Math.max(0, r.left - (ev.clientX - ghost._dx)) * 0.6; if (!best || d < best.d) best = { d, L, i, y, body, kid: kids[i] }; });
      }
      if (best) { best.kid ? best.L.insertBefore(mark, best.kid) : best.L.append(mark); drop = { body: best.body, before: best.body[best.i] }; }
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', esc, true); clearInterval(timer); document.body.classList.remove('cb-dragging'); node.classList.remove('lift'); for (const s of this.canvas.querySelectorAll('.aim')) s.classList.remove('aim'); mark?.remove(); const dragged = !!ghost; ghost?.remove();
      if (ev?.type === 'pointercancel' || ev === null) return; if (!dragged) { if (item && kind === 's') { this.root.classList.remove('open'); this.add(src); } else if (item) toast('Drag this one into a value box.', 'info', 1600); return; } if (!drop) return;
      if (drop.kill) { if (from.slot) from.slot.set(blankFor(from.slot.want)); else { this.remove(from.s, from.body); this.select(null); } this.commit(); return; }
      if (drop.slot) { drop.slot.set(expr(src)); if (from?.slot && from.slot !== drop.slot) from.slot.set(blankFor(from.slot.want)); this.commit(); return; }
      const s = from ? from.s : snip(src); if (from) { if (drop.before === s) return; const i = from.body.indexOf(s); from.body.splice(i, 1); } const i = drop.before ? drop.body.indexOf(drop.before) : drop.body.length; this.insert(drop.body, i < 0 ? drop.body.length : i, s); if (from && from.body !== this.api.mod().body && !from.body.some((x) => x.k !== 'comment')) from.body.push(snip('pass')); this.commit(); this.selectStmt(s);
    };
    const cancel = () => up(null); const esc = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); up(null); } };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', esc, true);
  }
}
export { programNames, waitUntil, kindOf };
