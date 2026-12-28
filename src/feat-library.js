// Feature: the community library. Opening a shared model (viqcad.com/build#lib=<id>, or a starter that ships with the
// site) and sharing one. The server is cloud/library-worker.js; nothing is sent anywhere until the person presses Share.
import { doc, serialize, load, checkpoint, emit } from './doc.js';
import { el, count, onSite } from './util.js';
import { keepRecent } from './feat-recent.js';
import { modal, toast } from './ui-core.js';
import { features } from './features.js';
import { partCount } from './library.js';
import { preload, addRobot } from './files.js';
import { syncScene, fitView } from './viewport.js';
import { select, selectedParts, clearSelection } from './interact.js';
import { renderPicture } from './feat-picture.js';

export const SITE = 'https://viqcad.com';
const API = () => (window.VIQCAD_LIBRARY ?? (onSite ? '' : SITE)) + '/api/';
const KINDS = [['drivetrain', 'Drivetrain'], ['lift', 'Lift'], ['arm', 'Arm'], ['claw', 'Claw'], ['intake', 'Intake'], ['gears', 'Gears and chains'], ['sensor', 'Sensor mount'], ['other', 'Something else']];
const MOST = 600;

async function ask(path, opts) {
  let r, j = null; try { r = await fetch(API() + path, opts); j = await r.json(); } catch { /* no answer, or not from the library */ }
  if (!r || !r.ok || !j) throw new Error((j && j.error) || 'The library can’t be reached right now.'); return j;
}

// ---------------------------------------------------------------- a made-up name, so nobody types their own
const FIRST = 'Quick Quiet Clever Sunny Brave Lucky Steady Swift Cosmic Mighty Curious Gentle Rapid Golden Copper Silver Jolly Nimble Bright Patient'.split(' ');
const LAST = 'Otter Falcon Gear Comet Badger Heron Lynx Pixel Turtle Rocket Beaver Magnet Dolphin Sprocket Panda Raven Gecko Piston Walrus Kestrel'.split(' ');
const NICK = 'viqcad.library.nick.v1', any = (a) => a[Math.floor(Math.random() * a.length)];
const newNick = () => { const n = `${any(FIRST)} ${any(LAST)}`; try { localStorage.setItem(NICK, n); } catch { /* private window */ } return n; };
const nick = () => { let n = null; try { n = localStorage.getItem(NICK); } catch { /* private window */ } return n && /^[A-Z][a-z]+ [A-Z][a-z]+$/.test(n) ? n : newNick(); };

// ---------------------------------------------------------------- opening
async function fetchModel(id) {
  if (/^s-[a-z0-9-]{2,40}$/.test(id)) { // a starter: a file on this site
    const r = await fetch((onSite ? '' : SITE) + `/library/${id}.json`); if (!r.ok) throw new Error('that model isn’t in the library'); const data = await r.json(); return { id, title: data.name, data };
  }
  const m = await ask(`library/${id}?open=1`); return { id, title: m.title, remix: m.id, data: await features.__share.decodeShare(m.code) };
}
async function openAlone(m) {
  if (doc.parts.size) { keepRecent(); await features.saveVersion(`Before opening “${m.title}”`); checkpoint('Open from the library', { all: true }); }
  load({ ...m.data, name: m.title, meta: { created: Date.now(), ...(m.remix ? { library: m.remix } : {}) } }, { keepVersions: true });
  clearSelection(); await preload(); syncScene(); emit('load'); fitView(null); toast(`Opened “${m.title}” (${count(doc.parts.size)})`, 'ok');
}
export async function openFromLibrary(id) {
  if (!partCount()) { toast('This model is made of VEX parts, and they aren’t on this computer yet. Add them, then open it again.', 'warn', 8000); if (window.cadParts) window.cadParts.open(); return; }
  let m; try { m = await fetchModel(id); } catch (e) { toast('Could not open that model: ' + e.message, 'error', 5000); return; }
  if (!doc.parts.size) return openAlone(m);
  modal(`Open “${m.title}”`, el('div', { class: 'about' }, el('p', {}, `You have “${doc.name}” open (${count(doc.parts.size)}).`), el('p', {}, 'Add this model to it as a new module, or open it on its own. If you open it on its own, your robot is kept under File → Versions.')), {
    width: 460, actions: [{ label: 'Cancel' }, { label: 'Open on its own', run: () => { openAlone(m); } }, { label: 'Add to my robot', primary: true, run: () => { addRobot({ ...m.data, name: m.title }); } }],
  });
}
function fromAddress() {
  const id = /^#lib=([a-z0-9-]{3,42})$/.exec(location.hash)?.[1]; if (!id) return;
  history.replaceState(null, '', location.pathname + location.search);   // so a reload doesn't open it again
  openFromLibrary(id);
}

// ---------------------------------------------------------------- sharing
/** The robot, or just some of its parts, without anything the library doesn't need. */
export function forSharing(uids, title, withCode) {
  const d = serialize(false), keep = new Set(uids), parts = d.parts.filter((p) => keep.has(p.uid)).map((p) => ({ ...p, hidden: false, locked: false }));
  const folders = new Map(d.folders.map((f) => [f.uid, f])), used = new Set(); for (const p of parts) for (let f = p.folder; f && folders.has(f) && !used.has(f); f = folders.get(f).parent) used.add(f);
  const all = new Set(d.parts.map((p) => p.uid)), names = (v, out = []) => { if (typeof v === 'string') { if (all.has(v)) out.push(v); } else if (v && typeof v === 'object') for (const x of Object.values(v)) names(x, out); return out; };
  return { format: d.format, version: d.version, name: title, meta: {}, parts, folders: d.folders.filter((f) => used.has(f.uid)), bands: d.bands.filter((b) => names(b).every((u) => keep.has(u))), comments: [], ...(withCode && d.code ? { code: d.code } : {}) };
}
function pictureOf(uids) {
  const keep = new Set(uids), was = new Map(); for (const p of doc.parts.values()) { was.set(p.uid, p.hidden); p.hidden = !keep.has(p.uid); }
  const sel = selectedParts().map((p) => p.uid); clearSelection(); syncScene();
  try { const c = renderPicture({ angle: 'iso', bg: 'transparent', light: 'studio', style: 'realistic', fit: true, margin: 'normal', grid: false }, 1280, 960), s = document.createElement('canvas'); s.width = 640; s.height = 480; const g = s.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, 640, 480);
    let url = s.toDataURL('image/webp', 0.86); if (!url.startsWith('data:image/webp')) url = s.toDataURL('image/png'); // Safari can't write WebP
    if (url.length > 139000) { g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#e6d8bd'; g.fillRect(0, 0, 640, 480); for (const q of [0.85, 0.7, 0.5]) { url = s.toDataURL('image/jpeg', q); if (url.length < 139000) break; } }
    return url;
  } finally { for (const p of doc.parts.values()) p.hidden = was.get(p.uid); syncScene(); if (sel.length) select(sel); }
}
export function shareToLibrary() {
  if (doc.parts.size < 2) { toast('Build something first, then share it'); return; }
  const picked = selectedParts().map((p) => p.uid), all = [...doc.parts.values()].filter((p) => !p.hidden).map((p) => p.uid); let uids = picked.length > 1 && picked.length < all.length ? picked : all, name = nick(), thumb = '';
  const title = el('input', { class: 'inp', maxlength: 60, value: /^Untitled/.test(doc.name) ? '' : doc.name.slice(0, 60), placeholder: 'Two-stage chain lift' }), kind = el('select', { class: 'inp' }, el('option', { value: '' }, 'Choose one…'), ...KINDS.map(([v, t]) => el('option', { value: v }, t)));
  const about = el('textarea', { class: 'inp', maxlength: 280, rows: 3, placeholder: 'How it works, or what to watch out for (optional)' }), code = el('input', { type: 'checkbox' }), img = el('img', { alt: 'How it will look in the library' }), count = el('div', { class: 'muted' }), err = el('div', { class: 'share-err', role: 'alert' });
  const who = el('span', {}, name), draw = () => { thumb = pictureOf(uids); img.src = thumb; count.textContent = `${uids.length} parts`; err.textContent = uids.length > MOST ? `That’s ${uids.length} parts, and the library takes up to ${MOST}. Select one mechanism first, then share just that.` : ''; };
  const which = picked.length > 1 && picked.length < all.length ? el('div', { class: 'share-which' }, ...[['The selected parts', picked], ['The whole robot', all]].map(([t, u], i) => el('label', {}, el('input', { type: 'radio', name: 'share-which', checked: i === 0 ? true : undefined, onchange: () => { uids = u; draw(); } }), ` ${t} (${u.length})`))) : null;
  const m = modal('Share to the library', el('div', { class: 'share' }, el('div', { class: 'share-pic' }, img, count), el('div', { class: 'share-form' }, which,
    el('label', {}, 'Title', title), el('label', {}, 'Kind', kind), el('label', {}, 'Note', about), doc.code ? el('label', { class: 'share-tick' }, code, ' Include my program') : null,
    el('div', { class: 'share-nick' }, 'Shown as made by ', who, ' ', el('button', { class: 'btn small', onclick: () => { name = newNick(); who.textContent = name; } }, 'Another name')),
    el('p', { class: 'muted' }, 'This sends the parts, their module names and this picture to viqcad.com, where anyone can open and change them. Your notes and saved versions stay with you. Someone looks at every model before it goes up. Please leave out names, teams and schools.'), err)), {
    width: 760, actions: [{ label: 'Cancel' }, { label: 'Share', primary: true, keep: true, run: async () => {
      if (busy) return; err.textContent = ''; if (!title.value.trim()) { err.textContent = 'Give it a title.'; title.focus(); return; } if (!kind.value) { err.textContent = 'Choose what kind of mechanism it is.'; kind.focus(); return; } if (uids.length > MOST) { draw(); return; }
      busy = true; try {
        const body = { title: title.value, cat: kind.value, about: about.value, nick: name, remix: doc.meta?.library, thumb, code: await features.__share.encodeShare(forSharing(uids, title.value.trim(), code.checked)) };
        await ask('library', { method: 'POST', body: JSON.stringify(body) }); m.close(); toast('Sent. It will be in the library once someone has looked at it.', 'ok', 6000);
      } catch (e) { err.textContent = e.message; } busy = false;
    } }] });
  let busy = false; draw(); setTimeout(() => title.focus(), 30); return m;
}

export function init() {
  features.library = () => { window.open((onSite ? '' : SITE) + '/library', onSite ? '_self' : '_blank', 'noopener'); };
  features.shareToLibrary = shareToLibrary; features.openFromLibrary = openFromLibrary; features.__library = { forSharing, pictureOf };
  document.head.append(el('style', { id: 'library-css' }, `.share { display: grid; grid-template-columns: 300px 1fr; gap: 20px; } .share-pic img { width: 100%; aspect-ratio: 4/3; object-fit: contain; background: #e6d8bd; border-radius: 8px; display: block; margin-bottom: 6px; }
    .share-form { display: grid; gap: 10px; align-content: start; } .share-form > label:not(.share-tick) { display: grid; gap: 4px; } .share-form textarea { resize: vertical; font: inherit; } .share-which { display: flex; gap: 16px; } .share-err { color: var(--red); min-height: 18px; } .share-form p { margin: 0; }
    @media (max-width: 720px) { .share { grid-template-columns: 1fr; } }`));
  if (onSite) { window.addEventListener('hashchange', fromAddress); features.__openAddress = fromAddress; }
}
