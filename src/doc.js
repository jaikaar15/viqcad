// The document: parts, folders (modules), rubber bands, tubing, comments. Snapshot-based undo/redo.
import * as THREE from 'three';
import { uid } from './util.js';

const listeners = new Set();
export const doc = {
  name: 'Untitled robot',
  parts: new Map(),     // uid -> {uid, type, m:number[16], color, folder, hidden, locked}
  folders: new Map(),   // uid -> {uid, name, parent, open, hidden, locked}
  bands: new Map(),     // uid -> {uid, kind:'band'|'tube'|'chain', ...}
  comments: new Map(),  // uid -> {uid, text, pos:[x,y,z], part, author, time, resolved}
  versions: [],         // [{id, name, time, data}]
  code: null,           // Code mode's program and port setup (code/robot.js), or null
  meta: { created: Date.now() },
};

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emit(reason = 'edit') { for (const fn of listeners) fn(reason); }

// ---------- serialisation ----------
const r4 = (v) => Math.round(v * 1e4) / 1e4;
export function serialize(includeVersions = false) {
  return {
    format: 'viqcad', version: 1, name: doc.name, meta: doc.meta,
    parts: [...doc.parts.values()].map((p) => ({ ...p, m: p.m.map(r4) })),
    folders: [...doc.folders.values()],
    bands: [...doc.bands.values()],
    comments: [...doc.comments.values()],
    ...(doc.code ? { code: doc.code } : {}),
    ...(includeVersions ? { versions: doc.versions } : {}),
  };
}
export function load(data, { keepVersions = false, keepCode = false } = {}) {
  // undoing a change to the parts must not undo the program too (Code mode has its own undo)
  if (!(keepCode && (doc.meta?.created ?? 0) === (data.meta?.created ?? 0))) doc.code = data.code ? JSON.parse(JSON.stringify(data.code)) : null;
  doc.name = data.name || 'Untitled robot';
  doc.meta = data.meta || { created: Date.now() };
  doc.parts = new Map((data.parts || []).map((p) => [p.uid, { ...p, m: p.m.slice() }]));
  doc.folders = new Map((data.folders || []).map((f) => [f.uid, { ...f }]));
  doc.bands = new Map((data.bands || []).map((b) => [b.uid, JSON.parse(JSON.stringify(b))]));
  doc.comments = new Map((data.comments || []).map((c) => [c.uid, { ...c }]));
  if (!keepVersions) doc.versions = data.versions || [];
}

/** A robot that came from outside (a file, a code, the library), made safe to load: damaged bits are left out, not trusted. */
export function cleanRobot(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.parts)) throw new Error('not a robot file');
  const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []), text = (v, most) => (typeof v === 'string' ? v.slice(0, most) : ''), nums = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
  const folders = new Map(); for (const f of list(data.folders)) if (typeof f.uid === 'string' && !folders.has(f.uid)) folders.set(f.uid, { ...f, name: text(f.name, 200) || 'Module' });
  for (const f of folders.values()) { const seen = new Set([f.uid]); for (let q = f; q; q = folders.get(q.parent)) { if (q !== f && seen.has(q.uid)) { f.parent = null; break; } seen.add(q.uid); } if (!folders.has(f.parent)) f.parent = null; } // no module inside itself
  const parts = [], used = new Set(); let lost = 0;
  for (const p of data.parts) {
    if (!p || typeof p !== 'object' || typeof p.type !== 'string' || !/^[\w.:-]{1,80}$/.test(p.type) || !nums(p.m, 16)) { lost++; continue; }
    const id = typeof p.uid === 'string' && p.uid && !used.has(p.uid) ? p.uid : uid('p'); used.add(id);
    parts.push({ ...p, uid: id, color: typeof p.color === 'string' && /^#?[\w-]{1,30}$/.test(p.color) ? p.color : null, folder: folders.has(p.folder) ? p.folder : null, hidden: !!p.hidden, locked: !!p.locked });
  }
  if (lost && !parts.length) throw new Error('its parts are damaged');
  const comments = list(data.comments).filter((c) => typeof c.uid === 'string' && nums(c.pos, 3)).map((c) => ({ ...c, text: text(c.text, 5000) }));
  const versions = list(data.versions).filter((v) => v.data && Array.isArray(v.data.parts)).flatMap((v) => { try { return [{ ...v, data: cleanRobot(v.data).data }]; } catch { return []; } });
  return { data: { ...data, name: text(data.name, 200) || 'Untitled robot', meta: data.meta && typeof data.meta === 'object' ? data.meta : { created: Date.now() }, parts, folders: [...folders.values()], comments, bands: list(data.bands).filter((b) => typeof b.uid === 'string'), versions }, lost };
}

// ---------- history ----------
const undoStack = [], redoStack = [];
let lastSaved = null;
/** all: the change swaps the whole robot, program included, so undoing it must bring the program back too. */
export function checkpoint(label = 'Edit', { all = false } = {}) {
  undoStack.push({ label, all, versions: doc.versions, state: JSON.stringify(serialize()) });
  if (undoStack.length > 150) undoStack.shift();
  redoStack.length = 0;
}
export function undo() {
  const s = undoStack.pop(); if (!s) return null;
  redoStack.push({ label: s.label, all: s.all, versions: doc.versions, state: JSON.stringify(serialize()) });
  load(JSON.parse(s.state), { keepVersions: true, keepCode: !s.all }); if (s.all) doc.versions = s.versions; emit('undo'); return s.label;
}
export function redo() {
  const s = redoStack.pop(); if (!s) return null;
  undoStack.push({ label: s.label, all: s.all, versions: doc.versions, state: JSON.stringify(serialize()) });
  load(JSON.parse(s.state), { keepVersions: true, keepCode: !s.all }); if (s.all) doc.versions = s.versions; emit('redo'); return s.label;
}
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;
export function clearHistory() { undoStack.length = 0; redoStack.length = 0; }

// ---------- edits ----------
export function addPart(type, matrix, opts = {}) {
  const p = {
    uid: opts.uid || uid('p'), type, m: matrix.toArray ? matrix.toArray() : matrix.slice(),
    color: opts.color ?? null, folder: opts.folder ?? null, hidden: false, locked: false,
  };
  doc.parts.set(p.uid, p);
  return p;
}
export function removeParts(uids) {
  for (const u of uids) doc.parts.delete(u);
  for (const c of doc.comments.values()) if (c.part && !doc.parts.has(c.part)) c.part = null;
  for (const b of [...doc.bands.values()]) if (b.parts && b.parts.some((u) => uids.includes(u))) doc.bands.delete(b.uid);
}
/** The rubber bands and air tubes that sit only on these parts: they go along when the parts are copied. */
export const bandsOn = (uids) => { const s = new Set(uids); return [...doc.bands.values()].filter((b) => b.parts?.length && b.parts.every((u) => s.has(u))).map((b) => JSON.parse(JSON.stringify(b))); };
/** The same bands and tubes with other part ids (`now`: old id -> new id). */
export const renameParts = (v, now) => (typeof v === 'string' ? now.get(v) ?? v : Array.isArray(v) ? v.map((x) => renameParts(x, now)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renameParts(x, now)])) : v);
export function addBands(list, now) { for (const b of list || []) { const n = { ...renameParts(b, now), uid: uid('b') }; doc.bands.set(n.uid, n); } }
export function partMatrix(p, out = new THREE.Matrix4()) { return out.fromArray(p.m); }
export function setPartMatrix(p, m) { p.m = m.toArray(); }

export function addFolder(name, parent = null) {
  const f = { uid: uid('f'), name, parent, open: true, hidden: false, locked: false };
  doc.folders.set(f.uid, f); return f;
}
export function folderChain(fid) { const out = []; let f = doc.folders.get(fid); while (f) { out.push(f); f = doc.folders.get(f.parent); } return out; }
export function isPartVisible(p) { return !p.hidden && !folderChain(p.folder).some((f) => f.hidden); }
export function isPartLocked(p) { return p.locked || folderChain(p.folder).some((f) => f.locked); }
export function folderDescendants(fid) {
  const out = new Set([fid]); let grew = true;
  while (grew) { grew = false; for (const f of doc.folders.values()) if (f.parent && out.has(f.parent) && !out.has(f.uid)) { out.add(f.uid); grew = true; } }
  return out;
}
export function partsInFolder(fid) { const fs = folderDescendants(fid); return [...doc.parts.values()].filter((p) => fs.has(p.folder)); }
export function removeFolder(fid, keepParts = true) {
  const fs = folderDescendants(fid); const parentOf = doc.folders.get(fid)?.parent ?? null; const mine = [...doc.parts.values()].filter((p) => fs.has(p.folder));
  if (keepParts) for (const p of mine) p.folder = parentOf; else removeParts(mine.map((p) => p.uid)); // bands and notes on them too
  for (const f of fs) doc.folders.delete(f);
}

// ---------- autosave ----------
const KEY = 'viqcad.autosave.v1';
export function autosave() {
  try { const s = JSON.stringify(serialize(true)); if (s !== lastSaved) { localStorage.setItem(KEY, s); lastSaved = s; } } catch (e) { window.dispatchEvent(new Event('cad-autosave-failed')); }   // no room, or a private window
}
export function restoreAutosave() {
  try { const s = localStorage.getItem(KEY); if (!s) return false; load(JSON.parse(s)); lastSaved = s; return doc.parts.size > 0 || doc.folders.size > 0; } catch (e) { return false; }
}
