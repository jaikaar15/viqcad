// New / open / save / import / export.
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { doc, serialize, load, cleanRobot, checkpoint, emit, addPart, addFolder, addBands } from './doc.js';
import { vp, syncScene, fitView, materialsFor, defaultColorFor } from './viewport.js';
import { loadDef, byId } from './library.js';
import { parseLDraw, writeLDraw, describeReport } from './ldraw.js';
import { select, clearSelection } from './interact.js';
import { download, pickFile, count, COLORS } from './util.js';
import { keepRecent } from './feat-recent.js';
import { toast } from './ui-core.js';

export function newDoc() {
  const old = doc.parts.size ? doc.name : null; keepRecent();
  checkpoint('New robot', { all: true });
  load({ name: 'Untitled robot', parts: [], folders: [] }, { keepVersions: false });
  clearSelection(); syncScene(); emit('load'); fitView(null);
  if (old) toast(`“${old}” is kept in File › Recent robots. Undo brings it back too.`, 'info', 5000);
}
export function saveFile() {
  download((doc.name || 'robot') + '.iqcad', JSON.stringify(serialize(true)), 'application/json');
  toast('Saved ' + doc.name + '.iqcad');
  window.dispatchEvent(new Event('cad-saved'));
}
async function readRobot() {
  const f = await pickFile('.iqcad,.json,.ldr,.mpd'); if (!f) return null;
  try {
    const text = new TextDecoder().decode(f.bytes);
    if (/\.(ldr|mpd)$/i.test(f.name)) {
      const lower = new Map([...byId.keys()].map((k) => [k.toLowerCase(), k]));
      const { data, report } = parseLDraw(text, f.name, { resolve: (k) => lower.get(k) || null, palette: COLORS });
      const note = describeReport(report);
      if (!data.parts.length) throw new Error('no VEX IQ parts VIQCAD knows. ' + note);
      return { data, name: f.name, note };
    }
    let raw; try { raw = JSON.parse(text); } catch { throw new Error('not a robot file, or only part of one'); }
    const { data, lost } = cleanRobot(raw), strange = data.parts.filter((p) => !byId.has(p.type)).length;
    return { data, name: f.name, note: [lost && `${count(lost)} in the file ${lost === 1 ? 'was' : 'were'} damaged and left out.`, strange && `${count(strange)} ${strange === 1 ? 'isn’t' : 'aren’t'} in this version of VIQCAD, so you can’t see ${strange === 1 ? 'it' : 'them'}.`].filter(Boolean).join(' ') };
  }
  catch (e) { toast('Could not read that file: ' + e.message, 'error'); return null; }
}
export async function openFile() {
  const r = await readRobot(); if (!r) return;
  keepRecent(); checkpoint('Open', { all: true });
  load(r.data); clearSelection(); await preload(); syncScene(); emit('load'); fitView(null);
  toast(`Opened ${doc.name} (${count(doc.parts.size)})` + (r.note ? '. ' + r.note : ''), r.note ? 'warn' : 'info', r.note ? 9000 : 2600);
}
export async function importFile() {
  const r = await readRobot(); if (r) await addRobot(r.data, r.note);
}
/** Put another robot's parts into this one, as a new module. */
export async function addRobot(data, note = '') {
  checkpoint('Import');
  const f = addFolder(data.name || 'Imported');
  const map = new Map(); const added = [];
  for (const fo of data.folders || []) { const nf = addFolder(fo.name, null); map.set(fo.uid, nf.uid); }
  for (const fo of data.folders || []) doc.folders.get(map.get(fo.uid)).parent = fo.parent ? map.get(fo.parent) : f.uid;
  const now = new Map(); for (const p of data.parts) { const u = addPart(p.type, p.m, { color: p.color, folder: map.get(p.folder) ?? f.uid }).uid; now.set(p.uid, u); added.push(u); }
  addBands(data.bands, now); // they name the parts they sit on, and those have new ids here
  await preload(); syncScene(); emit('edit'); select(added); fitView(new Set(added));
  toast(`Imported ${count(added.length)} as module “${f.name}”` + (note ? '. ' + note : ''), note ? 'warn' : 'info', note ? 9000 : 2600);
}
export async function preload() { await Promise.all([...new Set([...doc.parts.values()].map((p) => p.type))].map((t) => loadDef(t).catch(() => null))); }

/** What an export would hold: every part that isn't hidden. Says so when there is nothing. */
function shown() {
  const list = [...vp.meshes.values()].filter((m) => m.visible);
  if (!list.length) toast(doc.parts.size ? 'Every part is hidden, so there is nothing to export. Shift+H shows them all.' : 'Nothing to export yet', doc.parts.size ? 'warn' : 'info');
  return list;
}
function exportScene(list) {
  const g = new THREE.Group();
  for (const m of list) { const p = doc.parts.get(m.userData.uid); const c = new THREE.Mesh(m.geometry, materialsFor(m.userData.def, p?.color ?? defaultColorFor(m.userData.type))); // its own colours, not how it looks while selected or see-through
    c.matrixAutoUpdate = false; c.matrix.copy(m.matrix); c.name = m.userData.type; g.add(c); }
  // convert mm Z-up to metres Y-up for viewers
  const root = new THREE.Group(); root.add(g); g.rotation.x = -Math.PI / 2; g.scale.setScalar(0.001); g.updateMatrixWorld(true);
  return root;
}
export function exportGLB() {
  const list = shown(); if (!list.length) return;
  new GLTFExporter().parse(exportScene(list), (res) => download((doc.name || 'robot') + '.glb', new Uint8Array(res), 'model/gltf-binary'), (e) => toast('Export failed: ' + e.message, 'error'), { binary: true });
}
export function exportLDraw() {
  if (!doc.parts.size) { toast('Nothing to export yet'); return; }
  const { text, ext } = writeLDraw({ name: doc.name, parts: [...doc.parts.values()], folders: [...doc.folders.values()] });
  download((doc.name || 'robot') + '.' + ext, text, 'text/plain');
  toast(`Exported ${count(doc.parts.size)} as LDraw .${ext}`);
}
export function exportSTL() {
  const list = shown(); if (!list.length) return;
  const g = new THREE.Group();
  for (const m of list) { const c = new THREE.Mesh(m.geometry); c.matrixAutoUpdate = false; c.matrix.copy(m.matrix); g.add(c); }
  g.updateMatrixWorld(true);
  const data = new STLExporter().parse(g, { binary: true });
  download((doc.name || 'robot') + '.stl', new Uint8Array(data.buffer), 'model/stl');
}
export async function copyToClipboard() {
  try { await navigator.clipboard.writeText(JSON.stringify(serialize())); toast('Robot copied — paste it into a message to share'); } catch (e) { toast('Clipboard not available here; use Save instead', 'warn'); }
}
