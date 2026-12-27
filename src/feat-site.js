// Feature: the website version (viqcad.com, made by tools/build-site.mjs). A visitor has no Mac app around VIQCAD, so:
// - the Codex button says where Codex works instead of asking for a bridge a website can't have;
// - robots live only in that browser, so it asks the browser to keep them and reminds people to save a file;
// - two tabs share one autosaved robot, so the second one says so;
// - a screen too small for the parts panels says so (the rest of that is in app.css).
// None of this runs in the Mac app or when index.html is opened from the folder.
import { el, isMac, onSite } from './util.js';
import { modal, toast } from './ui-core.js';
import { features } from './features.js';
import { doc, onChange } from './doc.js';
import { partCount, partsBundled } from './library.js';
import { saveFile } from './files.js';

export const MAC_APP = 'https://github.com/jaikaar15/viqcad/releases/latest';

const KEY = 'viqcad.site.unsaved.v1';
const REMIND_AFTER = 10 * 60000, LATER = 30 * 60000, ENOUGH_PARTS = 5;
let unsaved = { since: 0, later: 0 };   // since: the first change that isn't in a saved file; later: quiet until then
const store = () => { try { localStorage.setItem(KEY, JSON.stringify(unsaved)); } catch { /* private window */ } };

// ---------------------------------------------------------------- one message bar, above the status bar
let bar = null;
function say(kind, text, buttons) {
  if (bar && bar._kind === kind) return;
  if (bar) bar.remove();
  const close = () => { if (bar) bar.remove(); bar = null; };
  bar = el('div', { class: 'site-bar', role: 'status' }, el('span', {}, text),
    ...buttons.map((b) => el('button', { class: 'btn small' + (b.primary ? ' primary' : ''), onclick: () => { close(); b.run && b.run(); } }, b.label)));
  bar._kind = kind;
  document.body.append(bar);
}
function hush(kind) { if (bar && bar._kind === kind) { bar.remove(); bar = null; } }

// ---------------------------------------------------------------- saving
function remindToSave(now = Date.now()) {
  if (!unsaved.since || now - unsaved.since < REMIND_AFTER || now < unsaved.later || doc.parts.size < ENOUGH_PARTS) return;
  if (document.querySelector('.modal-back')) return;
  say('save', 'This robot is only saved in this browser. Save a file so you can’t lose it.', [
    { label: 'Save a file', primary: true, run: saveFile },
    { label: 'Later', run: () => { unsaved.later = Date.now() + LATER; store(); } },
  ]);
}
let asked = false;
function keepStorage() {
  if (asked || !(doc.parts.size || (!partsBundled() && partCount()))) return;
  asked = true;
  const s = navigator.storage;
  if (s && s.persist) s.persisted().then((p) => p || s.persist()).catch(() => {});
}

// ---------------------------------------------------------------- a second tab
async function watchTabs() {
  if (!navigator.locks) return;
  const hold = () => navigator.locks.request('viqcad-open', { ifAvailable: true }, (lock) => (lock ? new Promise(() => {}) : false));
  if (await hold() !== false) return;
  // a page that is just reloading can still hold it for a moment
  await new Promise((r) => setTimeout(r, 1500));
  if (await hold() !== false) return;
  say('tab', 'VIQCAD is open in another tab too. Both tabs save to the same place, so one can replace the other’s robot. Close one of them.', [{ label: 'OK' }]);
}

// ---------------------------------------------------------------- Codex
function codex() {
  modal('Build with Codex', el('div', { class: 'about' },
    el('p', {}, 'Codex can build parts of your robot with you. It works in the VIQCAD Mac app, using your own ChatGPT account, and needs the Codex CLI or the ChatGPT app.'),
    el('p', {}, 'This website can’t connect to Codex yet.' + (isMac ? ' To carry on with this robot in the Mac app, save it as a file here and open that file there.' : ''))), {
    width: 460,
    actions: [
      { label: 'Close' },
      { label: 'Get the Mac app ↗', primary: true, run: () => { window.open(MAC_APP, '_blank', 'noopener'); } },
    ],
  });
}

// ---------------------------------------------------------------- a small screen
function smallScreen() {
  const box = el('div', { class: 'site-small' }, el('div', { class: 'site-small-in' },
    el('span', { class: 'logo-mark' }),
    el('h1', {}, 'VIQCAD needs a bigger screen'),
    el('p', {}, `Building a robot takes a mouse or trackpad and room for the parts. Open ${location.host} on a computer, or make this window wider.`),
    el('button', { class: 'btn', onclick: () => box.remove() }, 'Look around anyway')));
  document.body.append(box);
}

export function init() {
  if (!onSite) return;
  features.ai = codex;
  smallScreen();
  try { unsaved = { ...unsaved, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { /* a fresh start */ }
  onChange((why) => {
    // opening a file or starting over: nothing to save until the next change. The robot restored at start-up keeps its mark.
    if (why === 'load') { if (document.body.classList.contains('ready')) { unsaved = { since: 0, later: 0 }; store(); hush('save'); } }
    else if (!unsaved.since) { unsaved.since = Date.now(); store(); }
    keepStorage();
  });
  window.addEventListener('cad-catalog', keepStorage);
  window.addEventListener('cad-saved', () => { unsaved = { since: 0, later: 0 }; store(); hush('save'); });
  window.addEventListener('cad-autosave-failed', () => say('room', 'This browser can’t keep your robot right now (it’s out of room or in a private window). Save a file before you close the page.', [{ label: 'Save a file', primary: true, run: saveFile }, { label: 'OK' }]));
  setInterval(() => remindToSave(), 30000);
  watchTabs().catch((e) => console.warn('tab check', e));
  window.cadSite = { remindToSave, codex };
}
