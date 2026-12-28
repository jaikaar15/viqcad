// The library's list, for the homepage strip and the library page: what people shared (from the library's server) and
// VIQCAD's own starters (plain files on this site, so there is something to open even without the server).
export const KINDS = { drivetrain: 'Drivetrains', lift: 'Lifts', arm: 'Arms', claw: 'Claws', intake: 'Intakes', gears: 'Gears and chains', sensor: 'Sensor mounts', other: 'Other mechanisms' };

export function make(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (v === false || v == null) continue; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else e.setAttribute(k, v === true ? '' : v);
  e.append(...kids.filter((x) => x != null && x !== false)); return e;
}
export async function ask(path, opts) {
  const r = await fetch('/api/' + path, opts); let j = null; try { j = await r.json(); } catch { /* the site is up without its library server */ }
  if (!r.ok || !j) throw Object.assign(new Error((j && j.error) || 'The library can’t be reached right now.'), { status: j ? r.status : 0 }); return j;
}
export async function starters() {
  try { const r = await fetch('/library/index.json'); const j = await r.json(); return j.map((m) => ({ ...m, starter: true, nick: 'VIQCAD', likes: 0, opens: 0 })); } catch { return []; }
}
export const picture = (m) => (m.starter ? `/library/${m.id}.webp` : `/api/library/${m.id}/picture`);
export const openLink = (m) => `/build#lib=${m.id}`;
export const partsText = (m) => `${m.parts} parts`;

export function card(m, { onclick } = {}) {
  return make('a', { class: 'card', href: openLink(m), onclick, 'data-id': m.id },
    make('div', { class: 'pic' }, make('img', { src: picture(m), alt: '', loading: 'lazy', width: 640, height: 480 })),
    make('strong', {}, m.title), make('span', {}, `${partsText(m)}, by ${m.nick}`));
}
/** The strip on the homepage: the best liked models first, then the starters. */
export async function loadShelf(box) {
  const [shared, own] = await Promise.all([ask('library?sort=liked').then((r) => r.models, () => []), starters()]);
  const all = [...shared.slice(0, 8), ...own].slice(0, 12); if (!all.length) { box.closest('.shelf').classList.add('bare'); return; }
  box.replaceChildren(...all.map((m) => card(m)));
}
