// Feature module: modules — a personal library of reusable sub-assemblies (localStorage), built-in starter modules made
// from real catalogue parts, import from .iqcad files, and placing a whole module at once (it lands in its own folder).
import * as THREE from 'three';
import { features } from './features.js';
import { doc, bandsOn, emit, onChange } from './doc.js';
import { loadDef, getDefSync } from './library.js';
import { app, onApp, selectedParts, startPlacement } from './interact.js';
import { el, uid, pickFile, PITCH, HALF } from './util.js';
import { toast, modal, promptText, openMenu } from './ui-core.js';
import { renderParts, injectStyle, keyGuard, isTopModal, baseWeight } from './feat-docs-render.js';
import { isMale } from './snap.js';

const KEY = 'viqcad.modules.v1';
const r4 = (v) => Math.round(v * 1e4) / 1e4;

// ---------------- library storage ----------------
function readLib() { try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function writeLib(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); return true; }
  catch (e) { toast('Could not save the module library (storage is full)', 'error'); return false; }
}

// Build a module record from parts with world matrices: positions are stored relative to the module's base part.
async function makeModule(name, parts) {
  await Promise.all([...new Set(parts.map((p) => p.type))].map((t) => loadDef(t).catch(() => null)));
  const known = parts.filter((p) => getDefSync(p.type));
  if (!known.length) throw new Error('none of those parts could be loaded');
  const score = (p) => { const d = getDefSync(p.type); const s = d.box.getSize(new THREE.Vector3()); const male = d.conn.length && d.conn.every((c) => isMale(c.t)); return s.x * s.y * s.z * baseWeight(p.type) * (male ? 0.01 : 1); };
  const base = known.slice().sort((a, b) => score(b) - score(a))[0];
  const Binv = new THREE.Matrix4().fromArray(base.m).invert();
  const rel = [base, ...known.filter((p) => p !== base)].map((p) => ({ was: p.uid, type: p.type, color: p.color ?? null, m: Binv.clone().multiply(new THREE.Matrix4().fromArray(p.m)).toArray().map(r4) }));
  // the base part's orientation, so the module is picked up the way it was built (base relative matrices hold the rest)
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(new THREE.Matrix4().fromArray(base.m))).toArray().map(r4);
  const bands = parts.every((p) => doc.parts.get(p.uid) === p) ? bandsOn(known.map((p) => p.uid)) : [];
  const mod = { id: uid('m'), name: name || 'Module', time: Date.now(), count: rel.length, thumb: null, q, parts: rel, bands };
  mod.thumb = await renderParts(uprightParts(mod), { w: 200, h: 150, type: 'image/jpeg', quality: 0.84, bg: '#1a1c21' }).catch(() => null);
  return mod;
}
// parts of a module turned back to how they stood when it was saved (for thumbnails)
function uprightParts(mod) {
  const R = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().fromArray(mod.q || [0, 0, 0, 1]));
  return mod.parts.map((p) => ({ type: p.type, color: p.color, m: R.clone().multiply(new THREE.Matrix4().fromArray(p.m)) }));
}

async function saveModule(name) {
  const parts = selectedParts();
  if (!parts.length) { toast('Select the parts (or a module in the Model tab) to save first'); return null; }
  const folders = new Set(parts.map((p) => p.folder ?? null));
  const guess = name || (folders.size === 1 && [...folders][0] && doc.folders.get([...folders][0])?.name) || 'My module';
  const n = await promptText('Save as module', guess, `${parts.length} part${parts.length === 1 ? '' : 's'} — saved modules appear in Build › Module library`);
  if (!n) return null;
  try {
    const mod = await makeModule(n.trim() || guess, parts);
    const lib = readLib(); lib.push(mod);
    if (writeLib(lib)) toast(`Saved “${mod.name}” to your module library`, 'ok');
    refreshDialog();
    return mod;
  } catch (e) { toast('Could not save the module: ' + e.message, 'error'); return null; }
}

async function importModule() {
  const f = await pickFile('.iqcad,.json'); if (!f) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(f.bytes));
    if (!data || !Array.isArray(data.parts) || !data.parts.length) throw new Error('there are no parts in that file');
    const mod = await makeModule(data.name || f.name.replace(/\.[^.]+$/, ''), data.parts.filter((p) => p && p.type && Array.isArray(p.m) && p.m.length === 16));
    const lib = readLib(); lib.push(mod);
    if (writeLib(lib)) toast(`Added “${mod.name}” (${mod.count} parts) to your library`, 'ok');
    refreshDialog();
    return mod;
  } catch (e) { toast('Could not import that file: ' + e.message, 'error'); return null; }
}

// ---------------- built-in starter modules ----------------
// Built from real parts with exact hole maths (units mm, 12.7 pitch). Verified by the test suite: every pin/shaft sits in
// a hole (cad.connectionGraph) and nothing overlaps (findOverlaps).
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const nY = new THREE.Vector3(0, -1, 0), nZ = new THREE.Vector3(0, 0, -1);
// a matrix whose local x / y axes point along world `xa` / `ya` (z follows), at `pos`
function M(x, y, z, xa = X, ya = Y) { const za = new THREE.Vector3().crossVectors(xa, ya); return new THREE.Matrix4().makeBasis(xa, ya, za).setPosition(x, y, z); }
const zAlongY = (x, y, z) => M(x, y, z, X, nZ); // local z -> world +Y (holes / pins / shafts pointing sideways)
const P = { motor: '228-2560', beam2x8: '228-2500-023', beam1x8: '228-2500-007', pin1x1: '228-2500-060', pin1x2: '228-2500-061', shaft3: '228-2500-119', shaft2: '228-2500-117',
  gear36: '228-2500-214', hub44: '228-2500-1208', tire: '228-2500-1958', so8: '228-2500-1061', so4: '228-2500-070', plate4x4: '228-2500-040' };

function drivetrain() {
  const Y0 = 4 * PITCH; // motor face; the 8x standoff spans the rails exactly (8 pitch + one beam)
  const ax = -0.75 * PITCH; // motor output socket (x) — the 2x8 rail is centred on it so all holes line up
  const side = [
    { type: P.beam2x8, m: M(ax, Y0 + HALF / 2, 0, X, Z) }, // side rail (holes along Y)
    { type: P.motor, m: M(0, Y0, 0), color: null },
    { type: P.pin1x1, m: zAlongY(ax - PITCH, Y0, 0) }, { type: P.pin1x1, m: zAlongY(ax + 2 * PITCH, Y0, 0) }, // motor ↔ rail
    { type: P.shaft3, m: zAlongY(ax, Y0 + 1.5 * HALF, 0) }, // through the motor socket (~11 mm deep), the rail and the hub
    { type: P.hub44, m: zAlongY(ax, Y0 + PITCH, 0) },
    { type: P.tire, m: zAlongY(ax, Y0 + 1.5 * HALF, 0) }, // 5x pitch balloon tyre on the hub rim
  ];
  const flip = new THREE.Matrix4().makeRotationX(Math.PI); // the other side: same build turned upside-down across the middle
  const out = [...side, ...side.map((p) => ({ ...p, m: flip.clone().multiply(p.m) }))];
  // two 8x standoffs tie the rails together, clear of the motors
  out.push({ type: P.so8, m: zAlongY(ax - 3 * PITCH, Y0, 0) }, { type: P.so8, m: zAlongY(ax + 3.5 * PITCH, Y0, HALF) });
  return out;
}
function claw() {
  const ax = -0.75 * PITCH;
  return [
    { type: P.beam2x8, m: M(ax, HALF / 2, 0, X, Z) }, // bracket on the motor face
    { type: P.motor, m: M(0, 0, 0) },
    { type: P.pin1x1, m: zAlongY(ax - PITCH, 0, 0) }, { type: P.pin1x1, m: zAlongY(ax + 2 * PITCH, 0, 0) },
    { type: P.shaft2, m: zAlongY(ax, HALF / 2, 0) }, // motor → bracket → gear
    { type: P.gear36, m: zAlongY(ax, 1.5 * HALF, 0) },
    { type: P.beam1x8, m: M(ax, 2.5 * HALF, -1.5 * PITCH, Z, X) }, // moving jaw, pinned to the gear
    { type: P.pin1x1, m: zAlongY(ax, 2 * HALF, PITCH) }, { type: P.pin1x1, m: zAlongY(ax, 2 * HALF, -PITCH) },
    { type: P.beam1x8, m: M(ax - 3.5 * PITCH, 2.5 * HALF, 0, Z, X) }, // fixed jaw on long pins from the bracket
    { type: P.pin1x2, m: zAlongY(ax - 3.5 * PITCH, PITCH, HALF) }, { type: P.pin1x2, m: zAlongY(ax - 3.5 * PITCH, PITCH, -HALF) },
  ];
}
function tower() {
  const out = [];
  const z0 = HALF / 2, rise = 4.5 * PITCH; // 4x standoffs: plate-to-plate hole centres 4.5 pitch apart
  for (let k = 0; k < 3; k++) out.push({ type: P.plate4x4, m: M(0, 0, z0 + k * rise) });
  for (const [k, o] of [[0, 1.5 * PITCH], [1, 0.5 * PITCH]]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) out.push({ type: P.so4, m: M(sx * o, sy * o, z0 + k * rise + 4 * PITCH + HALF / 2) });
  return out;
}
const BUILTINS = [
  { id: 'builtin-drivetrain', name: '2-motor drivetrain base', make: drivetrain, about: 'Two Smart Motors on 2x8 rails, each driving a 44 mm hub with a balloon tyre' },
  { id: 'builtin-claw', name: 'Claw with 36T gear', make: claw, about: 'A motor turns a 36 tooth gear that swings the moving jaw' },
  { id: 'builtin-tower', name: 'Simple tower', make: tower, about: 'Three 4x4 plates stacked on 4x pitch standoffs' },
];
const builtinCache = new Map();
function builtinModule(b) {
  if (builtinCache.has(b.id)) return builtinCache.get(b.id);
  const raw = b.make();
  const Binv = raw[0].m.clone().invert();
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(raw[0].m)).toArray().map(r4);
  const mod = { id: b.id, name: b.name, about: b.about, builtin: true, count: raw.length, thumb: null, q,
    parts: raw.map((p) => ({ type: p.type, color: p.color ?? null, m: Binv.clone().multiply(p.m).toArray().map(r4) })),
    world: raw.map((p) => ({ type: p.type, color: p.color ?? null, m: p.m.toArray().map(r4) })) };
  builtinCache.set(b.id, mod); return mod;
}
const builtins = () => BUILTINS.map(builtinModule);

// ---------------- placing ----------------
let pending = null; // {items, fid, name}
function placeModule(mod) {
  if (!mod || !mod.parts.length) return;
  const fid = uid('f');
  const items = mod.parts.map((p) => ({ type: p.type, color: p.color ?? null, rel: new THREE.Matrix4().fromArray(p.m), folder: fid, was: p.was }));
  const pr = startPlacement(items, { label: 'Add module ' + mod.name, bands: mod.bands, q: new THREE.Quaternion().fromArray(mod.q || [0, 0, 0, 1]) });
  pending = { items, fid, name: mod.name };
  toast(`Picked up “${mod.name}” (${mod.count} parts) — click to place it`, 'info', 2200);
  return pr;
}
function uniqueFolderName(name) {
  const names = new Set([...doc.folders.values()].map((f) => f.name));
  if (!names.has(name)) return name;
  for (let i = 2; ; i++) if (!names.has(`${name} ${i}`)) return `${name} ${i}`;
}
function onEdit() {
  if (!pending) return;
  const { fid } = pending;
  if (doc.folders.has(fid) || ![...doc.parts.values()].some((p) => p.folder === fid)) return;
  // the placement just landed: give its parts their folder (part of the same undo step as the placement)
  doc.folders.set(fid, { uid: fid, name: uniqueFolderName(pending.name), parent: null, open: true, hidden: false, locked: false });
  const nf = uid('f'); for (const it of pending.items) it.folder = nf; pending.fid = nf; // Shift+click places another copy in a new folder
  emit('edit');
}

// ---------------- dialog ----------------
injectStyle('modules-css', `
.modules-tools { display: flex; gap: 8px; margin-bottom: 12px; align-items: center; }
.modules-tools .grow { flex: 1; }
.modules-h { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 10px 0 8px; }
.modules-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
.modules-card { background: var(--panel2); border: 1px solid var(--line); border-radius: 10px; padding: 6px; cursor: pointer; position: relative; transition: border-color .12s, background .12s; }
.modules-card:hover { border-color: #ffc21a70; background: #1e2026; }
.modules-card img, .modules-card .modules-noimg { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 7px; background: #1a1c21; display: block; }
.modules-name { font-weight: 600; font-size: 12.5px; margin: 6px 2px 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.modules-meta { color: var(--muted); font-size: 11px; margin: 1px 2px 2px; }
.modules-more { position: absolute; right: 8px; top: 8px; background: #16181dd0; }
.modules-empty { color: var(--muted); padding: 16px; border: 1px dashed var(--line2); border-radius: 10px; text-align: center; grid-column: 1 / -1; }
`);
let dlg = null;
function refreshDialog() { if (dlg) dlg.draw(); }
function moduleLibrary() {
  if (dlg) return;
  const body = el('div');
  const draw = () => {
    body.innerHTML = '';
    body.append(el('div', { class: 'modules-tools' },
      el('div', { class: 'muted small grow' }, 'Click a module to pick it up, then click in your model to place it. It goes into its own folder.'),
      el('button', { class: 'btn', onclick: () => importModule() }, 'Import from file…'),
      el('button', { class: 'btn primary', onclick: async () => { if (!selectedParts().length) { toast('Select some parts in your model first'); return; } await saveModule(); } }, 'Save selection')));
    body.append(el('div', { class: 'modules-h' }, 'Starter modules'));
    const g1 = el('div', { class: 'modules-grid' }); body.append(g1);
    for (const mod of builtins()) g1.append(card(mod));
    body.append(el('div', { class: 'modules-h' }, 'My modules'));
    const g2 = el('div', { class: 'modules-grid' }); body.append(g2);
    const lib = readLib().sort((a, b) => b.time - a.time);
    if (!lib.length) g2.append(el('div', { class: 'modules-empty' }, 'Nothing saved yet. Select parts and choose “Save selection”, or right-click a folder ▸ Save as module.'));
    for (const mod of lib) g2.append(card(mod));
  };
  const card = (mod) => {
    const img = mod.thumb ? el('img', { src: mod.thumb, alt: '' }) : el('img', { alt: '' });
    if (!mod.thumb) renderParts(uprightParts(mod), { w: 200, h: 150, type: 'image/jpeg', quality: 0.84, bg: '#1a1c21' }).then((u) => { mod.thumb = u; img.src = u; }).catch(() => {});
    const c = el('div', { class: 'modules-card', title: mod.about || mod.name, 'data-id': mod.id }, img, el('div', { class: 'modules-name' }, mod.name), el('div', { class: 'modules-meta' }, `${mod.count} parts${mod.builtin ? ' · starter' : ''}`));
    c.addEventListener('click', () => { m.close(); placeModule(mod); });
    if (!mod.builtin) {
      const more = el('button', { class: 'mini modules-more', title: 'Rename or delete' }, '⋯');
      more.addEventListener('click', (e) => {
        e.stopPropagation(); const r = more.getBoundingClientRect();
        openMenu([
          { label: 'Rename…', run: async () => { const n = await promptText('Rename module', mod.name); if (n && n.trim()) { const lib = readLib(); const x = lib.find((q) => q.id === mod.id); if (x) { x.name = n.trim(); writeLib(lib); draw(); } } } },
          { label: 'Delete', run: () => { if (confirm(`Delete “${mod.name}” from your module library? This can't be undone.`)) { writeLib(readLib().filter((q) => q.id !== mod.id)); draw(); } } },
        ], r.left, r.bottom + 4);
      });
      c.append(more);
    }
    return c;
  };
  let unguard = null;
  const m = modal('Module library', body, { width: 760, onClose: () => { dlg = null; unguard && unguard(); } });
  dlg = { draw, m };
  unguard = keyGuard((e) => { if (e.key === 'Escape' && isTopModal(m.box)) { m.close(); return true; } return e.key === 'Escape' ? 'pass' : false; });
  draw();
}

export function init() {
  features.saveModule = saveModule;
  features.moduleLibrary = moduleLibrary;
  features.__modules = { builtins, placeModule, makeModule, readLib, writeLib, importModule, get pending() { return pending; } };
  onChange((reason) => { if (reason === 'edit') onEdit(); });
  onApp((r) => { if (r === 'mode' && app.mode !== 'place') pending = null; });
}
