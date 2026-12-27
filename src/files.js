// New / open / save / import / export.
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { doc, serialize, load, checkpoint, clearHistory, emit, addPart, addFolder } from './doc.js';
import { vp, syncScene, fitView } from './viewport.js';
import { loadDef, byId } from './library.js';
import { parseLDraw, writeLDraw, describeReport } from './ldraw.js';
import { select, clearSelection } from './interact.js';
import { download, pickFile, uid, COLORS } from './util.js';
import { toast } from './ui-core.js';

export function newDoc() {
  if (doc.parts.size && !confirm('Start a new robot? Unsaved changes stay in Versions only if you saved a version.')) return;
  checkpoint('New robot', { all: true });
  load({ name: 'Untitled robot', parts: [], folders: [] }, { keepVersions: false });
  clearSelection(); syncScene(); emit('load'); fitView(null);
}
export function saveFile() {
  download((doc.name || 'robot').replace(/[\\/:*?"<>|]/g, '_') + '.iqcad', JSON.stringify(serialize(true)), 'application/json');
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
    const data = JSON.parse(text); if (!data.parts) throw new Error('not a robot file'); return { data, name: f.name };
  }
  catch (e) { toast('Could not read that file: ' + e.message, 'error'); return null; }
}
export async function openFile() {
  const r = await readRobot(); if (!r) return;
  checkpoint('Open');
  load(r.data); clearHistory(); clearSelection(); await preload(); syncScene(); emit('load'); fitView(null);
  toast(`Opened ${doc.name} (${doc.parts.size} parts)` + (r.note ? '. ' + r.note : ''), r.note ? 'warn' : 'info', r.note ? 9000 : 2600);
}
export async function importFile() {
  const r = await readRobot(); if (!r) return;
  checkpoint('Import');
  const f = addFolder(r.data.name || 'Imported');
  const map = new Map(); const added = [];
  for (const fo of r.data.folders || []) { const nf = addFolder(fo.name, null); map.set(fo.uid, nf.uid); }
  for (const fo of r.data.folders || []) doc.folders.get(map.get(fo.uid)).parent = fo.parent ? map.get(fo.parent) : f.uid;
  for (const p of r.data.parts) added.push(addPart(p.type, p.m, { color: p.color, folder: p.folder ? map.get(p.folder) : f.uid }).uid);
  await preload(); syncScene(); emit('edit'); select(added); fitView(new Set(added));
  toast(`Imported ${added.length} parts as module “${f.name}”` + (r.note ? '. ' + r.note : ''), r.note ? 'warn' : 'info', r.note ? 9000 : 2600);
}
export async function preload() { await Promise.all([...new Set([...doc.parts.values()].map((p) => p.type))].map((t) => loadDef(t).catch(() => null))); }

function exportScene() {
  const g = new THREE.Group();
  for (const m of vp.meshes.values()) { if (!m.visible) continue; const c = new THREE.Mesh(m.geometry, m.material); c.matrixAutoUpdate = false; c.matrix.copy(m.matrix); c.name = m.userData.type; g.add(c); }
  // convert mm Z-up to metres Y-up for viewers
  const root = new THREE.Group(); root.add(g); g.rotation.x = -Math.PI / 2; g.scale.setScalar(0.001); g.updateMatrixWorld(true);
  return root;
}
export function exportGLB() {
  if (!doc.parts.size) { toast('Nothing to export yet'); return; }
  new GLTFExporter().parse(exportScene(), (res) => download((doc.name || 'robot') + '.glb', new Uint8Array(res), 'model/gltf-binary'), (e) => toast('Export failed: ' + e.message, 'error'), { binary: true });
}
export function exportLDraw() {
  if (!doc.parts.size) { toast('Nothing to export yet'); return; }
  const { text, ext } = writeLDraw({ name: doc.name, parts: [...doc.parts.values()], folders: [...doc.folders.values()] });
  download((doc.name || 'robot').replace(/[\\/:*?"<>|]/g, '_') + '.' + ext, text, 'text/plain');
  toast(`Exported ${doc.parts.size} parts as LDraw .${ext}`);
}
export function exportSTL() {
  if (!doc.parts.size) { toast('Nothing to export yet'); return; }
  const g = new THREE.Group();
  for (const m of vp.meshes.values()) { if (!m.visible) continue; const c = new THREE.Mesh(m.geometry); c.matrixAutoUpdate = false; c.matrix.copy(m.matrix); g.add(c); }
  g.updateMatrixWorld(true);
  const data = new STLExporter().parse(g, { binary: true });
  download((doc.name || 'robot') + '.stl', new Uint8Array(data.buffer), 'model/stl');
}
export async function copyToClipboard() {
  try { await navigator.clipboard.writeText(JSON.stringify(serialize())); toast('Robot copied — paste it into a message to share'); } catch (e) { toast('Clipboard not available here; use Save instead', 'warn'); }
}
