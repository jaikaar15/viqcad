// Feature module: versions — named snapshots of the robot kept in the document (doc.versions, saved in autosave and
// .iqcad files), restore (undoable), compare, rename, delete; plus "share codes" (compact text copy of the model).
import { features } from './features.js';
import { doc, serialize, load, cleanRobot, checkpoint, emit, autosave, isPartVisible } from './doc.js';
import { syncScene, fitView } from './viewport.js';
import { clearSelection } from './interact.js';
import { preload } from './files.js';
import { keepRecent } from './feat-recent.js';
import { el, uid, count, bytesToB64, b64ToBytes, inflateRaw } from './util.js';
import { toast, modal, promptText } from './ui-core.js';
import { renderParts, injectStyle, keyGuard, fmtDate, partName, isTopModal } from './feat-docs-render.js';

injectStyle('versions-css', `
.versions-new { display: flex; gap: 8px; margin-bottom: 12px; }
.versions-new .inp { flex: 1; }
.versions-list { display: flex; flex-direction: column; gap: 8px; max-height: 52vh; overflow-y: auto; }
.versions-row { display: grid; grid-template-columns: 112px 1fr auto; gap: 12px; align-items: center; background: var(--panel2); border: 1px solid var(--line); border-radius: 10px; padding: 8px; }
.versions-row img, .versions-row .versions-noimg { width: 112px; height: 70px; object-fit: cover; border-radius: 7px; background: #0f1013; display: block; }
.versions-name { font-weight: 600; margin-bottom: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.versions-meta { color: var(--muted); font-size: 11.5px; }
.versions-btns { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; max-width: 250px; }
.versions-cmp { grid-column: 1 / -1; background: #121317; border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; font-size: 12px; }
.versions-cmp .add { color: var(--green); } .versions-cmp .rem { color: var(--red); } .versions-cmp .mov { color: var(--blue); }
.versions-cmp table { width: 100%; border-collapse: collapse; margin-top: 6px; } .versions-cmp td { padding: 2px 4px; border-top: 1px solid var(--line); }
.versions-cmp td.n { text-align: right; font-weight: 700; width: 46px; }
.versions-share { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.versions-share .muted { flex: 1 1 220px; font-size: 12px; }
.versions-empty { text-align: center; color: var(--muted); padding: 22px 10px; border: 1px dashed var(--line2); border-radius: 10px; }
.versions-code { width: 100%; min-height: 120px; font: 11.5px/1.4 ui-monospace, Menlo, monospace; resize: vertical; }
`);

// ---------------- versions ----------------
async function thumbOfDoc() {
  try {
    const list = [...doc.parts.values()].filter(isPartVisible).map((p) => ({ type: p.type, m: p.m, color: p.color }));
    if (!list.length) return null;
    return await renderParts(list, { w: 224, h: 140, type: 'image/jpeg', quality: 0.82, bg: '#1a1c21' });
  } catch (e) { console.warn('version thumbnail failed', e); return null; }
}
export async function saveVersion(name) {
  const data = JSON.parse(JSON.stringify(serialize(false)));
  const v = { id: uid('v'), name: (name || '').trim() || defaultName(), time: Date.now(), data, count: data.parts.length, thumb: await thumbOfDoc() };
  doc.versions.push(v);
  persist();
  return v;
}
function defaultName() { return 'Version ' + (doc.versions.length + 1); }
function persist() {
  autosave();
  const size = JSON.stringify(doc.versions).length;
  if (size > 3.5e6) toast('Your saved versions are getting large — delete old ones or save the robot to a file', 'warn', 4000);
}
export async function restoreVersion(id) {
  const v = doc.versions.find((x) => x.id === id); if (!v) return false;
  checkpoint(`Restore “${v.name}”`, { all: true });
  load(JSON.parse(JSON.stringify(v.data)), { keepVersions: true });
  clearSelection(); await preload(); syncScene(); emit('load');
  toast(`Restored “${v.name}” — Undo brings back what you had`, 'ok', 3200);
  return true;
}
export function compareVersion(id) {
  const v = doc.versions.find((x) => x.id === id); if (!v) return null;
  const count = (parts) => { const m = new Map(); for (const p of parts) m.set(p.type, (m.get(p.type) || 0) + 1); return m; };
  const a = count(v.data.parts || []), b = count([...doc.parts.values()]);
  const rows = [];
  for (const t of new Set([...a.keys(), ...b.keys()])) { const d = (b.get(t) || 0) - (a.get(t) || 0); if (d) rows.push({ type: t, name: partName(t), delta: d }); }
  rows.sort((x, y) => y.delta - x.delta || x.name.localeCompare(y.name, 'en', { numeric: true }));
  const old = new Map((v.data.parts || []).map((p) => [p.uid, p]));
  let moved = 0, recoloured = 0;
  for (const p of doc.parts.values()) {
    const o = old.get(p.uid); if (!o || o.type !== p.type) continue;
    if (o.m.some((x, i) => Math.abs(x - p.m[i]) > 1e-3)) moved++;
    if ((o.color ?? null) !== (p.color ?? null)) recoloured++;
  }
  return { rows, added: rows.filter((r) => r.delta > 0).reduce((s, r) => s + r.delta, 0), removed: -rows.filter((r) => r.delta < 0).reduce((s, r) => s + r.delta, 0), moved, recoloured, then: v.data.parts.length, now: doc.parts.size };
}
export function renameVersion(id, name) { const v = doc.versions.find((x) => x.id === id); if (!v || !name) return; v.name = name.trim() || v.name; persist(); }
export function deleteVersion(id) { const i = doc.versions.findIndex((x) => x.id === id); if (i < 0) return; doc.versions.splice(i, 1); persist(); }

let dlg = null;
function versionsPanel() {
  if (dlg) return;
  const nameInp = el('input', { class: 'inp', placeholder: 'Name this version, e.g. “Before the arm”', maxlength: 80 });
  const saveBtn = el('button', { class: 'btn primary' }, 'Save version');
  const list = el('div', { class: 'versions-list' });
  const cmpOpen = new Set();
  const doSave = async () => {
    saveBtn.disabled = true;
    try { const v = await saveVersion(nameInp.value); nameInp.value = ''; toast(`Saved version “${v.name}”`, 'ok'); draw(); } finally { saveBtn.disabled = false; }
  };
  saveBtn.onclick = doSave;
  nameInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSave(); } });
  function draw() {
    list.innerHTML = '';
    const vs = [...doc.versions].sort((a, b) => b.time - a.time);
    if (!vs.length) { list.append(el('div', { class: 'versions-empty' }, 'No versions yet. Save one before a big change — you can always come back to it.')); return; }
    for (const v of vs) {
      const btns = el('div', { class: 'versions-btns' },
        el('button', { class: 'btn small', onclick: async () => { if (await restoreVersion(v.id)) { m.close(); } } }, 'Restore'),
        el('button', { class: 'btn small', onclick: () => { cmpOpen.has(v.id) ? cmpOpen.delete(v.id) : cmpOpen.add(v.id); draw(); } }, cmpOpen.has(v.id) ? 'Hide compare' : 'Compare'),
        el('button', { class: 'btn small', onclick: async () => { const n = await promptText('Rename version', v.name); if (n) { renameVersion(v.id, n); draw(); } } }, 'Rename'),
        el('button', { class: 'btn small danger', onclick: () => { if (confirm(`Delete the version “${v.name}”? This can't be undone.`)) { deleteVersion(v.id); draw(); } } }, 'Delete'));
      const row = el('div', { class: 'versions-row', 'data-id': v.id },
        v.thumb ? el('img', { src: v.thumb, alt: '' }) : el('div', { class: 'versions-noimg' }),
        el('div', { style: { minWidth: 0 } }, el('div', { class: 'versions-name', title: v.name }, v.name), el('div', { class: 'versions-meta' }, `${fmtDate(v.time)} · ${v.count ?? v.data.parts.length} parts`)),
        btns);
      if (cmpOpen.has(v.id)) row.append(compareBox(v.id));
      list.append(row);
    }
  }
  function compareBox(id) {
    const c = compareVersion(id);
    const box = el('div', { class: 'versions-cmp' });
    if (!c.rows.length && !c.moved && !c.recoloured) { box.append('Same parts as now — nothing has changed.'); return box; }
    box.append(el('div', {}, `Then ${c.then} parts → now ${c.now}. Since this version: `, el('span', { class: 'add' }, `+${c.added} added`), ', ', el('span', { class: 'rem' }, `−${c.removed} removed`),
      c.moved ? [', ', el('span', { class: 'mov' }, `${c.moved} moved`)] : null, c.recoloured ? `, ${c.recoloured} recoloured` : null, '.'));
    if (c.rows.length) box.append(el('table', {}, c.rows.map((r) => el('tr', {}, el('td', { class: 'n ' + (r.delta > 0 ? 'add' : 'rem') }, (r.delta > 0 ? '+' : '−') + Math.abs(r.delta)), el('td', {}, r.name)))));
    return box;
  }
  const share = el('div', { class: 'versions-share' },
    el('div', { class: 'muted' }, 'Share code: a short piece of text that holds the whole robot — paste it into a message, then “Open from code” to load it.'),
    el('button', { class: 'btn', onclick: () => copyShareCode() }, 'Copy share code'),
    el('button', { class: 'btn', onclick: () => { m.close(); openFromCode(); } }, 'Open from code…'));
  const body = el('div', {}, el('div', { class: 'versions-new' }, nameInp, saveBtn), list, share);
  let unguard = null;
  const m = modal('Versions', body, { width: 640, onClose: () => { dlg = null; unguard && unguard(); } });
  dlg = m;
  unguard = keyGuard((e) => { if (e.key === 'Escape' && isTopModal(m.box)) { m.close(); return true; } return false; });
  draw();
  setTimeout(() => nameInp.focus(), 30);
}

// ---------------- share codes ----------------
const PREFIX = 'IQCAD1:';
async function deflateRaw(bytes) {
  const cs = new CompressionStream('deflate-raw');
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(cs)).arrayBuffer());
}
export async function encodeShare(data = serialize(false)) {
  const json = JSON.stringify(data);
  const b64 = bytesToB64(await deflateRaw(new TextEncoder().encode(json)));
  return PREFIX + b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function decodeShare(code) {
  let s = String(code || '').trim();
  const i = s.indexOf(PREFIX); if (i >= 0) s = s.slice(i + PREFIX.length);
  s = s.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) throw new Error('that doesn’t look like a share code');
  while (s.length % 4) s += '=';
  let data;
  try { data = JSON.parse(new TextDecoder().decode(await inflateRaw(b64ToBytes(s)))); }
  catch (e) { throw new Error('that code is incomplete or damaged — copy the whole thing and try again'); }
  if (!data || !Array.isArray(data.parts)) throw new Error('the code has no robot in it');
  return cleanRobot(data).data;
}
export async function copyShareCode() {
  if (!doc.parts.size) { toast('Nothing to share yet — add some parts first'); return null; }
  const code = await encodeShare();
  try { await navigator.clipboard.writeText(code); toast(`Share code copied (${(code.length / 1024).toFixed(1)} KB of text)`, 'ok'); }
  catch (e) {
    const ta = el('textarea', { class: 'inp versions-code', readonly: true }, code);
    modal('Share code', el('div', {}, el('div', { class: 'muted', style: { marginBottom: '8px' } }, 'Copying was blocked — select the text below and copy it.'), ta), { width: 560 });
    setTimeout(() => { ta.focus(); ta.select(); }, 30);
  }
  return code;
}
export async function openCode(code) {
  const data = await decodeShare(code);
  keepRecent(); checkpoint('Open from code', { all: true });
  load(data, { keepVersions: true });
  clearSelection(); await preload(); syncScene(); emit('load');
  fitView(null);
  toast(`Opened “${doc.name}” (${count(doc.parts.size)}) — Undo goes back`, 'ok');
  return data;
}
function openFromCode() {
  const ta = el('textarea', { class: 'inp versions-code', placeholder: 'Paste a share code here (starts with IQCAD1:)' });
  const err = el('div', { style: { color: 'var(--red)', marginTop: '6px', minHeight: '16px', fontSize: '12px' } });
  const m = modal('Open from share code', el('div', {}, ta, err), {
    width: 560,
    actions: [{ label: 'Cancel' }, { label: 'Open', primary: true, keep: true, run: async () => {
      try { await openCode(ta.value); m.close(); } catch (e) { err.textContent = 'Could not open: ' + e.message; }
    } }],
  });
  setTimeout(() => ta.focus(), 30);
}

export function init() {
  features.versions = versionsPanel;
  features.saveVersion = saveVersion;
  features.restoreVersion = restoreVersion;
  features.compareVersion = compareVersion;
  features.copyShareCode = copyShareCode;
  features.openShareCode = openFromCode;
  features.__share = { encodeShare, decodeShare, openCode, renameVersion, deleteVersion };
}
