// The flowchart: the same program as boxes and arrows. Yes goes down, no goes right, loops come back up on the left.
import { el } from '../util.js';
import { stmtInfo, stmtText, exprText, waitUntil } from './say.js';

const GAP = 26, PADX = 14, LH = 17, MAXW = 210;
let meas = null; const width = (s, bold) => { meas ||= document.createElement('canvas').getContext('2d'); meas.font = `${bold ? '600 ' : ''}12.5px -apple-system, system-ui, sans-serif`; return meas.measureText(s).width; };
function wrap(text, max = MAXW) { const out = []; let cur = ''; for (let w of text.split(' ')) { while (width(w) > max) { let n = w.length; while (width(w.slice(0, n)) > max) n--; if (cur) { out.push(cur); cur = ''; } out.push(w.slice(0, n)); w = w.slice(n); } const t = cur ? cur + ' ' + w : w; if (width(t) > max && cur) { out.push(cur); cur = w; } else cur = t; } if (cur) out.push(cur); if (out.length > 4) { out.length = 4; out[3] = out[3].slice(0, -1) + '…'; } return out; }
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function box(kind, text, line, cat) { const L = wrap(text, kind === 'ask' ? 150 : MAXW); const tw = Math.max(...L.map((s) => width(s, kind === 'end'))); const w = Math.ceil(kind === 'ask' ? tw + 70 : tw + PADX * 2 + (kind === 'loop' ? 14 : 0)), h = L.length * LH + (kind === 'ask' ? 34 : 15); return { kind, L, line, cat, w: Math.max(w, kind === 'ask' ? 120 : 64), h }; }
// every layout: { w, h, cx, falls (does it reach the bottom?), draw(x, y, out) }, entering at (cx, 0) and leaving at (cx, h)
function leaf(b, falls = true) { return { w: b.w, h: b.h, cx: b.w / 2, falls, draw: (x, y, o) => o.node(b, x, y) }; }
function stack(items) {
  if (!items.length) return { w: 40, h: 0, cx: 20, falls: true, draw() {} }; const cx = Math.max(...items.map((i) => i.cx)), right = Math.max(...items.map((i) => i.w - i.cx)); let h = 0; const ys = []; items.forEach((it, i) => { if (i) h += GAP; ys.push(h); h += it.h; }); let falls = true; items.forEach((i) => { if (!i.falls) falls = false; });
  return { w: cx + right, h, cx, falls, draw: (x, y, o) => { let open = true; items.forEach((it, i) => { if (i && open) o.arrow([[x + cx, y + ys[i] - GAP], [x + cx, y + ys[i]]]); it.draw(x + cx - it.cx, y + ys[i], o); if (!it.falls) open = false; }); } };
}
function build(s, ctx) {
  const info = stmtInfo(s, ctx); const text = cap(stmtText(s, ctx));
  if (s.k === 'if') {
    const b = box('ask', cap(exprText(s.test, ctx)) + '?', s.line, 'control'); const yes = list(s.body, ctx), no = s.orelse ? list(s.orelse, ctx) : null; const cx = Math.max(b.w / 2, yes.cx); const lr = Math.max(b.w / 2, yes.w - yes.cx); const G = 34; const nx = cx + lr + G; const nw = no ? no.w : 14; const h = b.h + GAP + Math.max(yes.h, no ? no.h : 0) + GAP; const falls = yes.falls || !no || no.falls;
    return { w: nx + nw, h, cx, falls, draw: (x, y, o) => {
      o.node(b, x + cx - b.w / 2, y); const y1 = y + b.h + GAP, end = y + h; o.arrow([[x + cx, y + b.h], [x + cx, y1]]); o.word('yes', x + cx + 6, y + b.h + 15); yes.draw(x + cx - yes.cx, y1, o); if (yes.falls) o.line([[x + cx, y1 + yes.h], [x + cx, end]]);
      const nc = no ? x + nx + no.cx : x + nx + 7; o.word('no', x + cx + b.w / 2 + 5, y + b.h / 2 - 5); if (no) { o.arrow([[x + cx + b.w / 2, y + b.h / 2], [nc, y + b.h / 2], [nc, y1]]); no.draw(x + nx, y1, o); if (no.falls) o.line([[nc, y1 + no.h], [nc, end], [x + cx, end]]); } else o.line([[x + cx + b.w / 2, y + b.h / 2], [nc, y + b.h / 2], [nc, end], [x + cx, end]]);
    } };
  }
  if ((s.k === 'while' && !info.leaf) || s.k === 'for') {
    const ever = s.k === 'while' && s.test.k === 'const' && s.test.v === 'True'; const b = s.k === 'while' && !ever ? box('ask', cap(exprText(s.test, ctx)) + '?', s.line, 'control') : box('loop', ever ? 'Forever' : text.replace(/, counting \w+$/, ''), s.line, 'control'); const body = list(s.body, ctx); const out = !ever || hasBreak(s.body); const L = 24; const cx = L + Math.max(b.w / 2, body.cx); const r = Math.max(b.w / 2, body.w - body.cx); const w = cx + r + (out ? 28 : 0); const h = b.h + GAP + body.h + GAP + (out ? 14 : 0);
    return { w, h, cx, falls: out, draw: (x, y, o) => {
      o.node(b, x + cx - b.w / 2, y); const y1 = y + b.h + GAP; o.arrow([[x + cx, y + b.h], [x + cx, y1]]); if (b.kind === 'ask') o.word('yes', x + cx + 6, y + b.h + 15); body.draw(x + cx - body.cx, y1, o); const yb = y1 + body.h + GAP / 2; if (body.falls) o.arrow([[x + cx, y1 + body.h], [x + cx, yb], [x + 6, yb], [x + 6, y + b.h / 2], [x + cx - b.w / 2, y + b.h / 2]], 'back');
      if (out) { const rx = x + cx + r + 18; o.line([[x + cx + b.w / 2, y + b.h / 2], [rx, y + b.h / 2], [rx, y + h - 6], [x + cx, y + h - 6], [x + cx, y + h]]); o.word(ever ? 'after leaving' : b.kind === 'ask' ? 'no' : 'done', x + cx + b.w / 2 + 5, y + b.h / 2 - 5); }
    } };
  }
  if (s.k === 'return' || s.k === 'break' || s.k === 'continue') return leaf(box('end', text, s.line, 'control'), false);
  return leaf(box(info.leaf ? 'loop' : 'do', text, s.line, info.cat));
}
let CTX = null; const cap = (s) => (CTX?.vars.has(/^\w*/.exec(s)[0]) || CTX?.sym.has(/^\w*/.exec(s)[0]) ? s : s.charAt(0).toUpperCase() + s.slice(1)); // names keep their own spelling
const hasBreak = (b) => b.some((s) => s.k === 'break' || (s.k === 'if' && (hasBreak(s.body) || (s.orelse && hasBreak(s.orelse)))));
const skip = new Set(['comment', 'global', 'nonlocal', 'import', 'def']);
const list = (body, ctx) => stack(body.filter((s) => !skip.has(s.k) && !(s.k === 'pass' && body.length > 1)).map((s) => build(s, ctx)));

export class Flow {
  constructor(host, api) {
    this.api = api; this.zoom = 1; this.nodes = new Map(); this.msg = el('div', { class: 'cb-msg' }); this.scroll = el('div', { class: 'fl-scroll' }); const z = (k) => { this.zoom = Math.max(0.3, Math.min(2, k ? this.zoom * k : 1)); this.size(); };
    this.root = el('div', { class: 'fl-root' }, this.msg, this.scroll, el('div', { class: 'fl-zoom' }, el('button', { class: 'icon-btn', title: 'Smaller', onclick: () => z(1 / 1.2) }, '−'), el('button', { class: 'icon-btn', title: 'Actual size', onclick: () => z(0) }, '1:1'), el('button', { class: 'icon-btn', title: 'Bigger', onclick: () => z(1.2) }, '+'))); host.append(this.root);
    this.scroll.addEventListener('wheel', (e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); z(e.deltaY < 0 ? 1.08 : 1 / 1.08); } }, { passive: false }); this.scroll.addEventListener('click', (e) => { const n = e.target.closest('[data-line]'); if (n) api.show(+n.dataset.line); });
  }
  size() { const s = this.scroll.firstChild; if (s && s.dataset) { s.setAttribute('width', s.dataset.w * this.zoom); s.setAttribute('height', s.dataset.h * this.zoom); } }
  render(problem) {
    this.msg.textContent = ''; this.msg.classList.toggle('on', !!problem); this.scroll.classList.toggle('stale', !!problem); if (problem) { this.msg.append(el('b', {}, `Line ${problem.line}: `), problem.message + ' ', el('button', { class: 'cb-link', onclick: () => this.api.show(problem.line, 'python') }, 'Fix it in Python')); return; }
    const mod = this.api.mod(), ctx = this.api.ctx(); CTX = ctx; const cols = [['Start', mod.body, null, true], ...mod.body.filter((s) => s.k === 'def').map((d) => [`${d.name}${d.params.length ? ` (${d.params.map((p) => p.name).join(', ')})` : ''}`, d.body, d.line, false])];
    let x = 24, H = 0; const out = []; const P = (pts) => pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('');
    const o = { node: (b, X, Y) => { const a = `data-line="${b.line ?? ''}"`; const cx = X + b.w / 2, cy = Y + b.h / 2; const shape = b.kind === 'ask' ? `<path d="M${cx} ${Y}L${X + b.w} ${cy}L${cx} ${Y + b.h}L${X} ${cy}Z"/>` : b.kind === 'loop' ? `<path d="M${X + 10} ${Y}H${X + b.w - 10}L${X + b.w} ${cy}L${X + b.w - 10} ${Y + b.h}H${X + 10}L${X} ${cy}Z"/>` : `<rect x="${X}" y="${Y}" width="${b.w}" height="${b.h}" rx="${b.kind === 'end' ? b.h / 2 : 7}"/>`; const t = b.L.map((s, i) => `<text x="${cx}" y="${cy + (i - (b.L.length - 1) / 2) * LH + 4.3}">${esc(s)}</text>`).join(''); out.push(`<g class="fl-n ${b.kind} cat-${b.cat || 'control'}" ${b.line ? a : ''}>${shape}${t}</g>`); }, arrow: (p, c = '') => out.push(`<path class="fl-a ${c}" marker-end="url(#fl-h)" d="${P(p)}"/>`), line: (p) => out.push(`<path class="fl-a" d="${P(p)}"/>`), word: (s, X, Y) => out.push(`<text class="fl-w" x="${X}" y="${Y}">${s}</text>`) };
    for (const [title, body, line, main] of cols) { const top = leaf(box('end', title, line, main ? 'drive' : 'func')); const L = stack([top, list(body, ctx), leaf(box('end', main ? 'End' : 'Done', null, main ? 'drive' : 'func'))].filter((q) => q.h)); L.draw(x, 24, o); x += L.w + 56; H = Math.max(H, L.h); }
    const W = x, HH = H + 60; this.scroll.innerHTML = `<svg data-w="${W}" data-h="${HH}" viewBox="0 0 ${W} ${HH}" xmlns="http://www.w3.org/2000/svg"><defs><marker id="fl-h" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8Z"/></marker></defs>${out.join('')}</svg>`; this.nodes.clear(); for (const n of this.scroll.querySelectorAll('[data-line]')) this.nodes.set(+n.dataset.line, n); this.size(); this.markRun(this.running);
  }
  markRun(lines) { this.running = lines; for (const n of this.scroll.querySelectorAll('.run')) n.classList.remove('run'); if (lines) for (const l of lines) this.nodes.get(l)?.classList.add('run'); }
  reveal(line) { const n = this.nodes.get(line); if (!n) return; const r = n.getBoundingClientRect(), c = this.scroll.getBoundingClientRect(); if (r.top < c.top + 10 || r.bottom > c.bottom - 10) this.scroll.scrollTop += r.top - c.top - c.height / 3; if (r.left < c.left || r.right > c.right) this.scroll.scrollLeft += r.left - c.left - c.width / 3; }
  goto(line) { this.reveal(line); for (const n of this.scroll.querySelectorAll('.sel')) n.classList.remove('sel'); this.nodes.get(line)?.classList.add('sel'); }
}
