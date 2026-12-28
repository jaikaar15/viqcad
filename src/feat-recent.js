// Feature: File › Recent robots. New, Open and opening a shared robot replace the one on screen; the replaced robot is
// kept here, in this browser or app only, so nothing is lost if it was never saved to a file.
import { doc, serialize, load, checkpoint, emit, isPartVisible } from './doc.js';
import { el, uid, count } from './util.js';
import { toast, modal } from './ui-core.js';
import { features } from './features.js';
import { preload } from './files.js';
import { syncScene, fitView } from './viewport.js';
import { clearSelection } from './interact.js';
import { renderParts, fmtDate } from './feat-docs-render.js';

const MOST = 12, SAME_ROBOT = 3; // how many are kept, and how many of one robot
const memory = new Map();         // where the browser won't keep anything (a private window)
let dbp = null;
const open = () => (dbp ||= new Promise((resolve) => {
  let r; try { r = indexedDB.open('viqcad-recent', 1); } catch { resolve(null); return; }
  r.onupgradeneeded = () => r.result.createObjectStore('robots', { keyPath: 'id' }); r.onsuccess = () => resolve(r.result); r.onerror = r.onblocked = () => resolve(null);
}));
async function store(mode, fn) {
  const db = await open(); if (!db) return null;
  return new Promise((resolve, reject) => { const t = db.transaction('robots', mode), q = fn(t.objectStore('robots')); t.oncomplete = () => resolve(q ? q.result : null); t.onerror = t.onabort = () => reject(t.error); });
}
const put = async (r) => { memory.set(r.id, r); try { if (await open()) { await store('readwrite', (s) => s.put(r)); memory.delete(r.id); } } catch { /* no room: it stays in memory */ } };
const drop = async (id) => { memory.delete(id); try { await store('readwrite', (s) => s.delete(id)); } catch { /* already gone */ } };
export async function recentRobots() { let l = []; try { l = (await store('readonly', (s) => s.getAll())) || []; } catch { /* memory only */ } return [...l, ...memory.values()].sort((a, b) => b.time - a.time); }

/** Keep the robot on screen before something else replaces it. */
export async function keepRecent() {
  if (!doc.parts.size) return;
  const r = { id: uid('r'), name: doc.name, time: Date.now(), robot: doc.meta?.created ?? 0, count: doc.parts.size, data: JSON.stringify(serialize(true)), thumb: null };
  const seen = [...doc.parts.values()].filter(isPartVisible).map((p) => ({ type: p.type, m: p.m.slice(), color: p.color }));
  const list = await recentRobots(); for (const o of list) if (o.data === r.data) await drop(o.id);
  await put(r);
  const left = [r, ...list.filter((o) => o.data !== r.data)], mine = left.filter((o) => o.robot && o.robot === r.robot && o.name === r.name);
  for (const o of new Set([...mine.slice(SAME_ROBOT), ...left.slice(MOST)])) await drop(o.id);
  try { if (seen.length) { r.thumb = await renderParts(seen, { w: 224, h: 140, type: 'image/jpeg', quality: 0.82, bg: '#1a1c21' }); await put(r); } } catch (e) { console.warn('recent robot picture failed', e); }
}

let dlg = null;
async function panel() {
  if (dlg) return;
  const list = el('div', { class: 'versions-list' });
  const draw = async () => {
    const all = await recentRobots(); list.replaceChildren();
    if (!all.length) list.append(el('div', { class: 'versions-empty' }, 'Nothing here yet. When New or Open replaces a robot, the old one is kept here.'));
    for (const r of all) list.append(el('div', { class: 'versions-row' },
      r.thumb ? el('img', { src: r.thumb, alt: '' }) : el('div', { class: 'versions-noimg' }),
      el('div', { style: { minWidth: 0 } }, el('div', { class: 'versions-name', title: r.name }, r.name), el('div', { class: 'versions-meta' }, `${fmtDate(r.time)} · ${count(r.count)}`)),
      el('div', { class: 'versions-btns' }, el('button', { class: 'btn small', onclick: () => { m.close(); bringBack(r); } }, 'Open'), el('button', { class: 'btn small danger', onclick: async () => { await drop(r.id); draw(); } }, 'Remove'))));
  };
  const m = modal('Recent robots', el('div', {}, el('div', { class: 'muted', style: { marginBottom: '10px' } }, `Robots that New or Open replaced. The last ${MOST} are kept on this computer; save a file to keep one for good.`), list), { width: 600, onClose: () => { dlg = null; } });
  dlg = m; draw();
}
async function bringBack(r) {
  await keepRecent(); checkpoint('Open recent', { all: true });
  load(JSON.parse(r.data)); clearSelection(); await preload(); syncScene(); emit('load'); fitView(null); await drop(r.id);
  toast(`Opened ${doc.name} (${count(doc.parts.size)})`, 'ok');
}
export function init() { features.recent = panel; features.__recent = { recentRobots, keepRecent }; }
