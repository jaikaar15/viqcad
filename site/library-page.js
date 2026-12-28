// viqcad.com/library: look through what people shared, open one in the builder, like it or report it.
import { KINDS, make, ask, starters, picture, openLink, partsText, card } from './shelf.js';
const $ = (s) => document.querySelector(s), grid = $('#grid'), note = $('#note'), more = $('#more'), look = $('#look'), q = $('#q'), cat = $('#cat'), sort = $('#sort');
for (const [k, v] of Object.entries(KINDS)) cat.append(make('option', { value: k }, v));
const LIKED = 'viqcad.library.liked.v1'; const liked = new Set(); try { for (const id of JSON.parse(localStorage.getItem(LIKED) || '[]')) liked.add(id); } catch { /* a fresh start */ }
let own = [], shown = new Map(), page = 0, turn = 0;
const params = new URLSearchParams(location.search); if (KINDS[params.get('kind')]) cat.value = params.get('kind'); q.value = (params.get('q') || '').slice(0, 40);

const say = (t) => { note.hidden = !t; note.textContent = t || ''; };
const fits = (m) => { const w = q.value.trim().toLowerCase(); return (!cat.value || m.cat === cat.value) && (!w || `${m.title} ${m.about}`.toLowerCase().includes(w)); };
const add = (list) => { for (const m of list) if (!shown.has(m.id)) { shown.set(m.id, m); grid.append(card(m, { onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); open(m); } })); } };

async function load(next = false) {
  const me = ++turn; page = next ? page + 1 : 0; grid.setAttribute('aria-busy', 'true'); more.disabled = true;
  const ps = new URLSearchParams({ sort: sort.value, page }); if (cat.value) ps.set('cat', cat.value); if (q.value.trim()) ps.set('q', q.value.trim());
  let r = null, why = ''; try { r = await ask('library?' + ps); } catch (e) { why = e.status === 429 ? e.message : ''; }
  if (me !== turn) return;
  if (!next) { shown = new Map(); grid.replaceChildren(); }
  add(r ? r.models : []); more.hidden = !(r && r.more); more.disabled = false; if (more.hidden) add(own.filter(fits));
  grid.setAttribute('aria-busy', 'false');
  say(why || (!shown.size ? 'Nothing here matches that. Try another word or kind.' : !r ? 'Shared models can’t be reached right now. These starters come with VIQCAD.' : ''));
}

function open(m) {
  const mine = liked.has(m.id), heart = make('button', { type: 'button', class: 'quiet', 'aria-pressed': String(mine) }, mine ? 'Liked' : 'Like'), told = make('p', { class: 'small', role: 'status' });
  const facts = [KINDS[m.cat], partsText(m), m.opens ? `opened ${m.opens} time${m.opens === 1 ? '' : 's'}` : '', m.likes ? `${m.likes} like${m.likes === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
  heart.onclick = async () => { if (liked.has(m.id)) return; heart.disabled = true; try { await ask(`library/${m.id}/like`, { method: 'POST' }); liked.add(m.id); m.likes++; heart.textContent = 'Liked'; heart.setAttribute('aria-pressed', 'true'); try { localStorage.setItem(LIKED, JSON.stringify([...liked].slice(-500))); } catch { /* private window */ } } catch (e) { told.textContent = e.message; } heart.disabled = false; };
  const report = make('button', { type: 'button', class: 'quiet', onclick: async () => { report.disabled = true; try { await ask(`library/${m.id}/report`, { method: 'POST' }); told.textContent = 'Thanks. Someone will look at it.'; } catch (e) { told.textContent = e.message; report.disabled = false; } } }, 'Report a problem');
  look.replaceChildren(
    make('button', { type: 'button', class: 'shut', 'aria-label': 'Close', onclick: () => look.close() }, '×'),
    make('div', { class: 'pic' }, make('img', { src: picture(m), alt: `A picture of ${m.title}`, width: 640, height: 480 })),
    make('div', { class: 'about' }, make('h2', { id: 'look-title' }, m.title), make('p', { class: 'small' }, `By ${m.nick}. ${facts}.`), m.about && make('p', {}, m.about),
      make('div', { class: 'acts' }, make('a', { class: 'go dark', href: openLink(m) }, 'Open in the builder'), !m.starter && heart, !m.starter && report), told));
  look.showModal();
}
look.addEventListener('click', (e) => { if (e.target === look) look.close(); });
let wait = 0; const again = () => { const p = new URLSearchParams(); if (q.value.trim()) p.set('q', q.value.trim()); if (cat.value) p.set('kind', cat.value); history.replaceState(null, '', location.pathname + (p.size ? '?' + p : '')); load(); };
q.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(again, 250); }); cat.addEventListener('change', again); sort.addEventListener('change', again);
$('#find').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(wait); again(); }); more.addEventListener('click', () => load(true));
starters().then((s) => { own = s; load(); });
