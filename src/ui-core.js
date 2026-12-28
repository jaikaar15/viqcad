// Small UI primitives: toasts, hint bar, context menus, modals.
import { el } from './util.js';

export function toast(msg, kind = 'info', ms = 2600) {
  let host = document.querySelector('.toasts');
  if (!host) { host = el('div', { class: 'toasts' }); document.body.append(host); }
  // the same message again while it's still showing (a key held down, say) keeps that one up instead of stacking
  const same = [...host.children].find((x) => !x._gone && x.textContent === msg && x.classList.contains(kind));
  const t = same || el('div', { class: 'toast ' + kind }, msg);
  if (!same) { host.append(t); for (const old of [...host.children].slice(0, -3)) old.remove(); requestAnimationFrame(() => t.classList.add('in')); }
  clearTimeout(t._hide);
  t._hide = setTimeout(() => { t._gone = true; t.classList.remove('in'); setTimeout(() => t.remove(), 300); }, ms);
}

let hintEl = null;
export function setHint(html, actions = []) {
  hintEl ||= document.querySelector('#hint');
  if (!hintEl) return;
  if (!html) { hintEl.classList.remove('show'); return; }
  hintEl.innerHTML = '';
  hintEl.append(el('div', { class: 'hint-text', html }));
  for (const a of actions) hintEl.append(el('button', { class: 'btn ' + (a.primary ? 'primary' : ''), onclick: a.run, ...(a.title ? { title: a.title } : {}) }, a.label));
  hintEl.classList.add('show');
}

/** A short line above the hint bar about the part in hand ("On 2 pins"). tone: 'good', 'warn' or ''. */
export function setHintNote(text, tone = '') {
  if (!hintEl) return; let n = hintEl.querySelector('.hint-note');
  if (!text) { n?.remove(); return; }
  if (!n) hintEl.append(n = el('div', { class: 'hint-note' }));
  if (n.textContent !== text) n.textContent = text; n.className = 'hint-note ' + tone;
}

let menuEl = null;
const EDGE = 6; // menus keep this far from the window's edges
/** Move a menu that is showing to x, y, or as near to it as keeps the whole menu inside the window. */
function placeMenu(m, x, y) {
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(EDGE, Math.min(x, window.innerWidth - r.width - EDGE)) + 'px';
  m.style.top = Math.max(EDGE, Math.min(y, window.innerHeight - r.height - EDGE)) + 'px';
}
/** Open a submenu beside its row: on the right, or on the left when the right has no room for it. */
function placeSub(row, sm) {
  sm.style.display = 'block'; // showing while it's measured; after that app.css shows it only under the pointer
  const r = row.getBoundingClientRect(), w = sm.getBoundingClientRect().width, parent = row.parentElement;
  const right = r.right + w <= window.innerWidth - EDGE, left = r.left - w >= EDGE;
  // a submenu inside one that already went left keeps going left, so it doesn't cover the menu it came from
  const goLeft = left && (!right || parent.dataset.side === 'left');
  sm.dataset.side = goLeft ? 'left' : 'right';
  placeMenu(sm, goLeft ? r.left - w : r.right, r.top - EDGE);
  sm.style.display = '';
}
export function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
export function openMenu(items, x, y) {
  closeMenu();
  const build = (list) => {
    const m = el('div', { class: 'ctxmenu' });
    for (const it of list) {
      if (!it) continue;
      if (it === '-') { m.append(el('div', { class: 'sep' })); continue; }
      if (it.header) { m.append(el('div', { class: 'mhead' }, it.header)); continue; }
      const row = el('div', { class: 'mitem' + (it.disabled ? ' disabled' : '') + (it.sub ? ' has-sub' : '') },
        it.swatch ? el('span', { class: 'swatch', style: { background: it.swatch } }) : null,
        el('span', { class: 'mlabel' }, it.label), it.key ? el('span', { class: 'mkey' }, it.key) : null, it.sub ? el('span', { class: 'mkey' }, '›') : null);
      if (it.sub) {
        const sm = build(it.sub); sm.classList.add('sub'); row.append(sm);
        row.addEventListener('pointerenter', () => placeSub(row, sm));
      } else if (!it.disabled) row.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); it.run && it.run(); });
      m.append(row);
    }
    return m;
  };
  menuEl = build(items);
  document.body.append(menuEl);
  placeMenu(menuEl, x, y);
  // the pointer may already be on a row that has a submenu, so have those ready too
  for (const row of menuEl.children) if (row.lastElementChild?.classList.contains('sub')) placeSub(row, row.lastElementChild);
}
window.addEventListener('resize', closeMenu);
window.addEventListener('pointerdown', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }, true);
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
// Escape closes the topmost dialog made by modal() (and nothing else gets that key press)
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const open = [...document.querySelectorAll('.modal-back')].filter((b) => b._close);
  if (!open.length) return;
  e.preventDefault(); e.stopImmediatePropagation();
  open[open.length - 1]._close();
}, true);

export function modal(title, body, { width = 520, actions = [], onClose } = {}) {
  const back = el('div', { class: 'modal-back' });
  const close = () => { back.remove(); onClose && onClose(); };
  const box = el('div', { class: 'modal', style: { width: typeof width === 'number' ? width + 'px' : width } },
    el('div', { class: 'modal-head' }, el('div', { class: 'modal-title' }, title), el('button', { class: 'icon-btn', title: 'Close', onclick: close }, '✕')),
    el('div', { class: 'modal-body' }, body),
    actions.length ? el('div', { class: 'modal-foot' }, actions.map((a) => el('button', { class: 'btn ' + (a.primary ? 'primary' : ''), onclick: () => { if (a.run && a.run() === false) return; if (!a.keep) close(); } }, a.label))) : null);
  back.append(box);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  back._close = close;
  document.body.append(back);
  return { close, box, body };
}

export function promptText(title, value = '', label = '') {
  return new Promise((resolve) => {
    const inp = el('input', { class: 'inp', value, style: { width: '100%' } });
    const m = modal(title, el('div', {}, label ? el('div', { class: 'muted', style: { marginBottom: '8px' } }, label) : null, inp), {
      width: 380, actions: [{ label: 'Cancel', run: () => resolve(null) }, { label: 'OK', primary: true, run: () => resolve(inp.value) }], onClose: () => resolve(null),
    });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { resolve(inp.value); m.close(); } });
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
  });
}
