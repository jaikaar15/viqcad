// Edit operations: mirror, replace, colour, modules, parts list, mass.
import * as THREE from 'three';
import { doc, bandsOn, addBands, checkpoint, addPart, addFolder, emit } from './doc.js';
import { vp, syncScene, worldBox, defaultColorFor } from './viewport.js';
import { byId, catalog, loadDef, getDefSync, searchParts } from './library.js';
import { selectedParts, select, attachGizmo } from './interact.js';
import { connectionGraph, findOverlaps } from './snap.js';
import { HALF, el, count, download, COLOR_NAMES } from './util.js';
import { toast, modal } from './ui-core.js';
import { thumbFor } from './thumbs.js';

export function colorSelection(c) {
  const parts = selectedParts(); if (!parts.length) return;
  checkpoint('Colour'); for (const p of parts) p.color = c; syncScene(); emit('edit');
}

export function groupSelection() {
  const parts = selectedParts(); if (!parts.length) { toast('Select some parts first'); return; }
  const parents = new Set(parts.map((p) => p.folder ?? null));
  checkpoint('New module');
  const f = addFolder('Module ' + (doc.folders.size + 1), parents.size === 1 ? [...parents][0] : null);
  for (const p of parts) p.folder = f.uid;
  emit('edit'); toast(`Made module “${f.name}” — double-click it in the Model tab to rename`);
  return f;
}

// ---------- mirror ----------
function counterpartOf(type) {
  const info = byId.get(type); if (!info) return null;
  const n = info.name;
  const swap = n.includes('Left') ? n.replace('Left', 'Right') : n.includes('Right') ? n.replace('Right', 'Left') : n.includes('(CW)') ? n.replace('(CW)', '(CCW)') : n.includes('(CCW)') ? n.replace('(CCW)', '(CW)') : null;
  if (!swap) return null;
  return catalog.find((p) => p.name === swap)?.id || null;
}
function reflectAcross(axis, value) {
  const k = 'xyz'.indexOf(axis); const s = new THREE.Vector3(1, 1, 1); s.setComponent(k, -1);
  const t = new THREE.Vector3(); t.setComponent(k, 2 * value);
  return new THREE.Matrix4().makeScale(s.x, s.y, s.z).premultiply(new THREE.Matrix4().makeTranslation(t.x, t.y, t.z));
}
export async function mirrorSelection(axis, copy) {
  const parts = selectedParts(); if (!parts.length) { toast('Select parts to mirror'); return; }
  const k = 'xyz'.indexOf(axis);
  const selBox = worldBox(new Set(parts.map((p) => p.uid)));
  let plane;
  if (copy) {
    // mirror across the model's centre; if the selection straddles it, put the copy right beside the selection
    const others = new Set([...doc.parts.keys()].filter((u) => !vp.selected.has(u)));
    const all = others.size ? worldBox(others) : selBox;
    plane = all.getCenter(new THREE.Vector3()).getComponent(k);
    if (selBox.min.getComponent(k) < plane - 0.5 && selBox.max.getComponent(k) > plane + 0.5) plane = selBox.max.getComponent(k) + HALF / 2;
    else if (!others.size) plane = selBox.max.getComponent(k) + HALF / 2;
  } else plane = selBox.getCenter(new THREE.Vector3()).getComponent(k);
  plane = Math.round(plane / (HALF / 2)) * (HALF / 2);
  const F = reflectAcross(axis, plane);
  const results = [];
  for (const p of parts) {
    let type = p.type;
    const def = await loadDef(type);
    let S;
    if (def.mirrorScore < 0.9) {
      const cp = counterpartOf(type);
      if (cp) {
        const d2 = await loadDef(cp);
        // which local reflection maps this part onto its counterpart?
        let best = 0, bestErr = Infinity;
        for (let a = 0; a < 3; a++) {
          const b = def.box.clone().applyMatrix4(reflectLocal(a, 0)); const e = b.min.distanceTo(d2.box.min) + b.max.distanceTo(d2.box.max);
          if (e < bestErr) { bestErr = e; best = a; }
        }
        S = reflectLocal(best, 0); type = cp;
      }
    }
    if (!S) S = reflectLocal(def.mirrorAxis, def.mirrorCenter);
    const M = new THREE.Matrix4().fromArray(p.m);
    const out = F.clone().multiply(M).multiply(S);
    results.push({ p, type, m: out, S });
  }
  checkpoint(copy ? 'Mirror copy' : 'Mirror');
  const added = [], now = new Map(), turned = new Map(results.map((r) => [r.p.uid, r])), going = bandsOn(parts.map((p) => p.uid));
  // a band's posts are kept in their part's own coordinates, and those are mirrored too
  const posts = (b) => { for (const q of b.posts || []) { const r = turned.get(q.part); if (r) { q.p = new THREE.Vector3(...q.p).applyMatrix4(r.S).toArray(); q.a = new THREE.Vector3(...q.a).transformDirection(r.S).toArray(); } } };
  if (copy) going.forEach(posts); else for (const b of doc.bands.values()) posts(b);
  for (const r of results) {
    if (copy) { const u = addPart(r.type, r.m, { color: r.p.color, folder: r.p.folder }).uid; added.push(u); now.set(r.p.uid, u); }
    else { r.p.m = r.m.toArray(); r.p.type = r.type; }
  }
  if (copy) addBands(going, now);
  syncScene(); emit('edit');
  if (copy) select(added); else attachGizmo();
  const chiral = results.filter((r) => r.type !== r.p.type).length;
  toast(`${copy ? 'Mirrored copy of' : 'Mirrored'} ${count(parts.length)} across ${axis.toUpperCase()}` + (chiral ? ` · swapped ${count(chiral, 'left/right part')}` : ''));
}
function reflectLocal(a, c) {
  const s = new THREE.Vector3(1, 1, 1); s.setComponent(a, -1); const t = new THREE.Vector3(); t.setComponent(a, 2 * c);
  return new THREE.Matrix4().makeTranslation(t.x, t.y, t.z).multiply(new THREE.Matrix4().makeScale(s.x, s.y, s.z));
}

// ---------- replace ----------
export function replaceDialog() {
  const parts = selectedParts(); if (!parts.length) { toast('Select a part to replace'); return; }
  const info = byId.get(parts[0].type);
  const base = info.name.replace(/\d+x\d+|\d+x|\d+ Tooth|\(.*?\)/g, '').trim().split(/\s+/).slice(-2).join(' ');
  const inp = el('input', { class: 'inp', value: base, style: { width: '100%' } });
  const grid = el('div', { class: 'lib-grid modal-grid' });
  const render = () => {
    grid.innerHTML = '';
    for (const p of searchParts(inp.value, info.cat === 'Electronics' ? null : null).slice(0, 120)) {
      const img = el('img', { class: 'thumb' }); thumbFor(p.id).then((u) => u && (img.src = u));
      const c = el('div', { class: 'card' + (p.id === info.id ? ' on' : '') }, img, el('div', { class: 'card-name' }, p.name));
      c.onclick = () => { m.close(); replaceSelection(p.id).catch(() => toast(`${p.name} didn't load, so nothing was replaced.`, 'warn', 5000)); };
      grid.append(c);
    }
    if (!grid.firstChild) grid.append(el('div', { class: 'muted', style: { gridColumn: '1 / -1' } }, 'No part matches that. Try fewer words.'));
  };
  inp.oninput = render;
  const m = modal(`Replace ${parts.length > 1 ? parts.length + ' parts' : info.name}`, el('div', {}, el('div', { class: 'muted', style: { marginBottom: '8px' } }, 'Pick the new part. It keeps the hole it is plugged into.'), inp, grid), { width: 720 });
  render(); setTimeout(() => { inp.focus(); inp.select(); }, 30); // typing starts a new search
}
export async function replaceSelection(newType) {
  const parts = selectedParts(); const nd = await loadDef(newType);
  const edges = connectionGraph();
  checkpoint('Replace');
  for (const p of parts) {
    const od = getDefSync(p.type);
    const e = edges.find((x) => x.male === p.uid || x.female === p.uid);
    let M = new THREE.Matrix4().fromArray(p.m);
    if (e && od) {
      const oc = od.conn[e.male === p.uid ? e.mi : e.fi];
      let best = null, bd = Infinity;
      for (const c of nd.conn) { if (c.t !== oc.t || Math.abs(c.av.dot(oc.av)) < 0.99) continue; const d = c.pv.distanceTo(oc.pv); if (d < bd) { bd = d; best = c; } }
      if (best) M = M.multiply(new THREE.Matrix4().makeTranslation(oc.pv.x - best.pv.x, oc.pv.y - best.pv.y, oc.pv.z - best.pv.z));
    }
    p.m = M.toArray(); p.type = newType;
  }
  syncScene(); emit('edit'); attachGizmo();
  toast(`Replaced ${count(parts.length)} with ${nd.name}`);
}

// ---------- parts list & mass ----------
const KNOWN_MASS = { '228-2540': 230, '228-2560': 85, '228-2604': 125, '228-2621': 12, '228-2530': 260, '228-3010': 18, '228-3011': 22, '228-3012': 20, '228-3014': 18, '228-2677': 15 };
export function massOf(type) {
  if (KNOWN_MASS[type]) return KNOWN_MASS[type];
  const info = byId.get(type); const def = getDefSync(type);
  const vol = def?.vol ?? info?.vol; if (!vol) return 2;
  const steel = /^\d+(\.\d+)?x Pitch (Capped )?Shaft|Motor Shaft/.test(info?.name || '') && !/Plastic/.test(info?.name || '');
  return vol * (steel ? 7.85e-3 : /Tire|Tread|Rubber|Band|Belt/.test(info?.name || '') ? 1.15e-3 : 1.05e-3) * (info?.cat === 'Electronics' ? 0.35 : 0.92);
}
export function bom() {
  const m = new Map();
  for (const p of doc.parts.values()) {
    const info = byId.get(p.type);
    let r = m.get(p.type);
    if (!r) { r = { type: p.type, name: info?.name || p.type, partNo: info?.partNo || '', cat: info?.cat || '', qty: 0, uids: [], colors: [] }; m.set(p.type, r); }
    r.qty++; r.uids.push(p.uid);
    const c = p.color ?? defaultColorFor(p.type); if (c && !r.colors.includes(c)) r.colors.push(c);
  }
  return [...m.values()].sort((a, b) => a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name, 'en', { numeric: true }));
}
export function exportCSV() {
  const rows = [['Qty', 'Part', 'Part number', 'Category', 'Colours']].concat(bom().map((r) => [r.qty, r.name, r.partNo, r.cat, r.colors.map((c) => COLOR_NAMES[c] || c).join(' / ')]));
  download((doc.name || 'robot') + ' parts.csv', rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
}
