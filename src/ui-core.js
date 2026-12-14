// Small UI primitives: toasts, hint bar, context menus, modals.
import { el } from './util.js';

export function toast(msg, kind = 'info', ms = 2600) {
  let host = document.querySelector('.toasts');
  if (!host) { host = el('div', { class: 'toasts' }); document.body.append(host); }
  // the same message again while it's still showing (a key held down, say) keeps that one up instead of stacking
  const same = [...host.children].find((x) => !x._gone && x.textContent === msg && x.classList.contains(kind));
  const t = same || el('div', { class: 'toast ' + kind }, msg);
  if (!same) { host.append(t); requestAnimationFrame(() => t.classList.add('in')); }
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

let menuEl = null;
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
      } else if (!it.disabled) row.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); it.run && it.run(); });
      m.append(row);
    }
    return m;
  };
  menuEl = build(items);
  document.body.append(menuEl);
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = Math.min(x, window.innerWidth - r.width - 6) + 'px';
  menuEl.style.top = Math.min(y, window.innerHeight - r.height - 6) + 'px';
}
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
