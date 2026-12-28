// viqcad.com/review: the owner looks at what people sent before anyone else can see it. The key stays in this page's
// memory only: reloading the page asks for it again.
import { KINDS, make, ask, partsText } from './shelf.js';
const $ = (s) => document.querySelector(s), queue = $('#queue'), note = $('#note'); let key = '';
const say = (t) => { note.hidden = !t; note.textContent = t || ''; };
const mine = (path, method = 'GET') => ask('review' + path, { method, headers: { authorization: 'Bearer ' + key } });
async function show() {
  const r = await mine(''); $('#enter').hidden = true; $('#state').textContent = `${r.models.filter((m) => m.state === 'waiting').length} waiting, ${r.on} in the library.`;
  queue.replaceChildren(...r.models.map((m) => {
    const row = make('article', { class: 'wait' }, make('div', { class: 'pic' }, make('img', { src: m.thumb, alt: '' })));
    const act = (label, what, cls) => make('button', { type: 'button', class: cls, onclick: async (e) => { if (what === 'remove' && !confirm(`Delete “${m.title}” for good?`)) return; e.target.disabled = true; try { await mine(`/${m.id}/${what}`, 'POST'); await show(); } catch (x) { say(x.message); e.target.disabled = false; } } }, label);
    const code = make('button', { type: 'button', class: 'quiet', onclick: async () => { try { const { code: c } = await mine('/' + m.id); await navigator.clipboard.writeText(c); say('Share code copied. In the builder: Versions → Open from code.'); } catch (x) { say(x.message); } } }, 'Copy its share code');
    row.append(make('div', { class: 'about' }, make('h2', {}, m.title), make('p', { class: 'small' }, `${KINDS[m.cat]}, ${partsText(m)}, by ${m.nick}, sent ${new Date(m.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short', hour12: true })}${m.reports ? `, reported ${m.reports}×` : ''}`), m.about && make('p', {}, m.about),
      make('div', { class: 'acts' }, m.state === 'waiting' ? act('Put it in the library', 'approve', 'go dark') : act('It’s fine', 'keep', 'go dark'), code, act('Delete', 'remove', 'quiet'))));
    return row;
  }));
  if (!r.models.length) say('Nothing is waiting.');
}
$('#enter').addEventListener('submit', async (e) => { e.preventDefault(); key = $('#key').value.trim(); $('#key').value = ''; say(''); try { await show(); } catch (x) { key = ''; say(x.message); } });
