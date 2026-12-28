// Panels and menus.
import * as THREE from 'three';
import { MAC_APP } from './feat-site.js';
import { el, count, COLORS, COLOR_NAMES, colorHex, PITCH, HALF, modKey, optKey, onSite, debounce, fmtLen } from './util.js';
import { doc, onChange, emit, checkpoint, addFolder, removeFolder, folderChain, partsInFolder, folderDescendants, canUndo, canRedo, undo, redo, isPartVisible } from './doc.js';
import { vp, syncScene, fitView, viewFrom, setOrtho, setIsolate, defaultColorFor, requestRender } from './viewport.js';
import { catalog, byId, searchParts, GROUPS, loadDef, getDefSync, isAvailable, partCount, partsBundled } from './library.js';
import { thumbFor } from './thumbs.js';
import { app, onApp, select, clearSelection, selectedParts, startPlacement, cancelPlacement, dropPlacement, isPlacing, deleteSelection, duplicateSelection, copySelection, pasteClipboard, hideSelection, showAll, isolateSelection, lockSelection, rotateSelection, moveSelection, setGizmoMode, selectConnected, transformSelection, attachGizmo, slideSelection } from './interact.js';
import { toast, setHint, openMenu, modal, promptText } from './ui-core.js';
import * as ops from './ops.js';
import * as files from './files.js';
import { features } from './features.js';

export function initUI() {
  buildTopbar();
  buildLibrary();
  buildRightPanel();
  buildStatus();
  app.contextMenuItems = contextItems;
  onChange(() => { refreshTree(); refreshDetails(); refreshList(); refreshStatus(); refreshUndo(); if (nameInp && document.activeElement !== nameInp) nameInp.value = doc.name; });
  onApp((r) => { if (r === 'selection') { refreshTree(); refreshDetails(); refreshStatus(); if (vp.selected.size) showTab('details', true); } if (r === 'settings' || r === 'mode') refreshToolbar(); if (r === 'hover') refreshStatus(); });
  window.addEventListener('keydown', globalKeys);
  refreshTree(); refreshDetails(); refreshList(); refreshStatus(); refreshToolbar(); refreshUndo();
}

// ---------------- top bar ----------------
let undoBtn, redoBtn, magnetBtn, stepSel, angleSel, moveBtn, turnBtn, nameInp;
function buildTopbar() {
  const bar = document.querySelector('#topbar');
  const menus = {
    File: () => [
      { label: 'New robot', key: '', run: files.newDoc },
      { label: 'Open…', key: kb('O'), run: files.openFile },
      { label: 'Recent robots…', run: () => features.recent() },
      { label: 'Save', key: kb('S'), run: files.saveFile },
      '-',
      { label: 'Import robot into this one…', run: files.importFile },
      { label: 'Export 3D model (.glb)', run: files.exportGLB },
      { label: 'Export for 3D printing (.stl)', run: files.exportSTL },
      { label: 'Export LDraw model (.ldr / .mpd)', run: files.exportLDraw },
      '-',
      { label: 'Take picture…', key: 'P', run: () => features.picture() },
      { label: 'Build instructions…', run: () => features.steps() },
      { label: 'Parts list / print…', run: () => features.printList() },
      '-',
      { label: 'Versions…', run: () => features.versions() },
      '-',
      { label: 'Community library', run: () => features.library() },
      { label: 'Share to the library…', run: () => features.shareToLibrary() },
      ...(partsBundled() ? [] : ['-', { label: 'Get VEX parts…', run: () => window.cadParts && window.cadParts.open() }]),
    ],
    Edit: () => [
      { label: 'Undo', key: kb('Z'), run: doUndo, disabled: !canUndo() },
      { label: 'Redo', key: kb('⇧Z'), run: doRedo, disabled: !canRedo() },
      '-',
      { label: 'Copy', key: kb('C'), run: () => copySelection() },
      { label: 'Paste', key: kb('V'), run: () => pasteClipboard() },
      { label: 'Duplicate', key: kb('D'), run: duplicateSelection },
      { label: 'Delete', key: '⌫', run: deleteSelection },
      '-',
      { label: 'Select all', key: kb('A'), run: () => select([...doc.parts.values()].filter(isPartVisible).map((p) => p.uid)) },
      { label: 'Select connected', key: 'dbl-click', run: selectConnected },
      '-',
      { label: 'Mirror copy across X', run: () => ops.mirrorSelection('x', true) },
      { label: 'Mirror copy across Y', run: () => ops.mirrorSelection('y', true) },
      { label: 'Mirror copy across Z', run: () => ops.mirrorSelection('z', true) },
      { label: 'Replace part…', run: () => ops.replaceDialog() },
      '-',
      { label: 'New module from selection', key: kb('G'), run: ops.groupSelection },
    ],
    View: () => [
      { label: 'Fit all', key: 'F', run: () => fitView(null) },
      { label: 'Front', run: () => viewFrom(new THREE.Vector3(0, -1, 0)) }, { label: 'Back', run: () => viewFrom(new THREE.Vector3(0, 1, 0)) },
      { label: 'Left', run: () => viewFrom(new THREE.Vector3(-1, 0, 0)) }, { label: 'Right', run: () => viewFrom(new THREE.Vector3(1, 0, 0)) },
      { label: 'Top', run: () => viewFrom(new THREE.Vector3(0, -0.0001, 1)) }, { label: 'Isometric', run: () => viewFrom(new THREE.Vector3(1, -1, 0.8)) },
      { label: (vp.camera.isOrthographicCamera ? '✓ ' : '') + 'Flat (orthographic)', key: '5', run: () => setOrtho(!vp.camera.isOrthographicCamera) },
      '-',
      { label: (vp.settings.shadows ? '✓ ' : '') + 'Shadows', run: () => { vp.settings.shadows = !vp.settings.shadows; requestRender(); } },
      { label: (vp.settings.reflections ? '✓ ' : '') + 'Floor reflections', run: () => { vp.settings.reflections = !vp.settings.reflections; requestRender(); } },
      { label: (vp.settings.ao ? '✓ ' : '') + 'Ambient occlusion', run: () => { vp.settings.ao = !vp.settings.ao; requestRender(); } },
      { label: (vp.settings.grid ? '✓ ' : '') + 'Grid', run: () => { vp.settings.grid = !vp.settings.grid; requestRender(); } },
      '-',
      ...(features.codeOpen() ? [] : [{ label: 'Cut-away view', key: '', run: () => features.cutaway() }]),
      { label: (vp.fieldGroup && vp.fieldGroup.visible ? '✓ ' : '') + 'Competition field', run: () => features.toggleField() },
      ...(features.codeOpen() ? [] : ['-', { label: 'Hide selected', key: 'H', run: hideSelection }, { label: 'Isolate selected', key: 'I', run: isolateSelection }, { label: 'Show all', key: '⇧H', run: showAll }]),
    ],
    Build: () => [
      { label: 'Pin it for me', key: 'J', run: () => features.pin(), disabled: !vp.selected.size },
      '-',
      { label: 'Add chain or tank tread…', run: () => features.chain() },
      { label: 'Stretch a rubber band…', run: () => features.band() },
      { label: 'Connect air tubing…', run: () => features.tubing() },
      '-',
      { label: 'Module library…', run: () => features.moduleLibrary() },
      { label: 'Save selection as module…', run: () => features.saveModule() },
    ],
    Run: () => [
      { label: 'Run motors', key: 'Space', run: () => features.run() },
      '-',
      { label: 'Can it be built?', run: () => features.check('build') },
      { label: 'Find overlapping parts', run: () => features.check('overlap') },
      { label: 'Air check', run: () => features.check('air') },
      { label: 'Drop test', run: () => features.check('drop') },
      { label: 'Mass and size', run: () => features.check('mass') },
    ],
    Help: () => [
      { label: 'Keyboard shortcuts', key: '?', run: showShortcuts },
      ...(onSite ? [{ label: 'Get the Mac app ↗', run: () => { window.open(MAC_APP, '_blank', 'noopener'); } }] : []),
      { label: 'About VIQCAD', run: () => modal('VIQCAD for VEX IQ', el('div', { class: 'about' }, el('p', {}, 'A free 3D builder for VEX IQ robots. Parts come from VEX\'s official IQ CAD (', String(catalog.length), ' parts).'), onSite ? el('p', {}, 'Your robots and parts stay in this browser. Nothing you build is uploaded.') : null, el('p', { class: 'muted' }, 'VEX and VEX IQ are trademarks of Innovation First, Inc. This tool is an independent project.'))) },
    ],
  };
  const left = el('div', { class: 'tb-left' },
    el('div', { class: 'logo' }, el('span', { class: 'logo-mark' }), el('span', { class: 'logo-text' }, 'VIQCAD')),
    nameInp = el('input', { class: 'docname', value: doc.name, title: 'Robot name', onchange: (e) => { doc.name = e.target.value || 'Untitled robot'; emit('rename'); } }),
    el('div', { class: 'menus' }, Object.keys(menus).map((m) => el('button', { class: 'menu-btn', 'data-menu': m, onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); openMenu(menus[m](), r.left, r.bottom + 4); } }, m))));
  const modeB = el('button', { class: 'seg on', title: 'Build the robot', onclick: () => { if (features.codeOpen()) features.code(); } }, 'Build'), modeC = el('button', { class: 'seg', title: 'Program the robot (' + kb('E') + ')', onclick: () => { if (!features.codeOpen()) features.code(); } }, 'Code');
  window.addEventListener('cad-mode', () => { modeB.classList.toggle('on', !features.codeOpen()); modeC.classList.toggle('on', features.codeOpen()); });
  left.append(el('div', { class: 'segs mode-segs' }, modeB, modeC));
  undoBtn = el('button', { class: 'icon-btn', title: 'Undo (' + kb('Z') + ')', onclick: doUndo, html: icon('undo') });
  redoBtn = el('button', { class: 'icon-btn', title: 'Redo', onclick: doRedo, html: icon('redo') });
  moveBtn = el('button', { class: 'seg', title: 'Move arrows (W)', onclick: () => setGizmoMode('translate') }, 'Move');
  turnBtn = el('button', { class: 'seg', title: 'Turn rings (E)', onclick: () => setGizmoMode('rotate') }, 'Turn');
  magnetBtn = el('button', { class: 'icon-btn toggle', title: 'Snapping magnet (M)', onclick: () => { app.settings.magnet = !app.settings.magnet; refreshToolbar(); }, html: icon('magnet') });
  stepSel = el('select', { class: 'sel', title: 'Move step', onchange: (e) => { app.settings.step = +e.target.value; attachGizmo(); } },
    [['¼ pitch', PITCH / 4], ['½ pitch', PITCH / 2], ['1 pitch', PITCH], ['2 pitch', PITCH * 2], ['1 mm', 1]].map(([l, v]) => el('option', { value: v, selected: v === app.settings.step }, '↔ ' + l)));
  angleSel = el('select', { class: 'sel', title: 'Turn step', onchange: (e) => { app.settings.angle = +e.target.value; attachGizmo(); } },
    [5, 15, 30, 45, 90].map((v) => el('option', { value: v, selected: v === app.settings.angle }, '⟳ ' + v + '°')));
  const mid = el('div', { class: 'tb-mid' }, undoBtn, redoBtn, el('div', { class: 'vsep' }), el('div', { class: 'segs' }, moveBtn, turnBtn), magnetBtn, stepSel, angleSel,
    el('div', { class: 'vsep' }),
    el('button', { class: 'icon-btn opt', title: 'Duplicate (' + kb('D') + ')', onclick: duplicateSelection, html: icon('dup') }),
    el('button', { class: 'icon-btn opt', title: 'Mirror copy', onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); openMenu([{ header: 'Mirror a copy across' }, { label: 'X (left ↔ right)', run: () => ops.mirrorSelection('x', true) }, { label: 'Y (front ↔ back)', run: () => ops.mirrorSelection('y', true) }, { label: 'Z (up ↔ down)', run: () => ops.mirrorSelection('z', true) }, '-', { header: 'Mirror in place' }, { label: 'X', run: () => ops.mirrorSelection('x', false) }, { label: 'Y', run: () => ops.mirrorSelection('y', false) }, { label: 'Z', run: () => ops.mirrorSelection('z', false) }], r.left, r.bottom + 4); }, html: icon('mirror') }),
    el('button', { class: 'icon-btn opt', title: 'Turn 90° (R)', onclick: () => rotateSelection(new THREE.Vector3(0, 0, 1), 90), html: icon('rotate') }),
    el('button', { class: 'icon-btn opt', title: 'Delete (⌫)', onclick: deleteSelection, html: icon('trash') }),
    el('div', { class: 'vsep' }),
    el('button', { class: 'icon-btn', title: 'Run motors (Space)', onclick: () => features.run(), html: icon('play') }),
    el('button', { class: 'icon-btn', title: 'Take picture', onclick: () => features.picture(), html: icon('camera') }),
    el('button', { class: 'icon-btn', title: 'Build instructions', onclick: () => features.steps(), html: icon('stairs') }),
    el('button', { class: 'icon-btn', title: 'Competition field', onclick: () => features.toggleField(), html: icon('field') }));
  const right = el('div', { class: 'tb-right' },
    el('button', { class: 'icon-btn', title: 'Versions', onclick: () => features.versions(), html: icon('history') }),
    el('button', { class: 'btn ai', title: 'Build with Codex', onclick: () => features.ai() }, el('span', { html: icon('spark') }), 'Codex'),
    el('button', { class: 'btn primary', onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); openMenu([{ label: 'Save robot file (.iqcad)', run: files.saveFile }, { label: 'Share to the library…', run: () => features.shareToLibrary() }, { label: 'Export 3D model (.glb)', run: files.exportGLB }, { label: 'Export STL', run: files.exportSTL }, { label: 'Export LDraw (.ldr)', run: files.exportLDraw }, { label: 'Copy robot to clipboard', run: files.copyToClipboard }, '-', { label: 'Take picture…', run: () => features.picture() }, { label: 'Build instructions…', run: () => features.steps() }], r.right - 220, r.bottom + 4); } }, 'Share'));
  bar.append(left, mid, right);
}
function refreshToolbar() {
  if (!moveBtn) return;
  moveBtn.classList.toggle('on', app.settings.gizmo === 'translate');
  turnBtn.classList.toggle('on', app.settings.gizmo === 'rotate');
  magnetBtn.classList.toggle('on', app.settings.magnet);
  nameInp.value = doc.name;
}
function refreshUndo() { if (undoBtn) { undoBtn.disabled = !canUndo(); redoBtn.disabled = !canRedo(); } }
function doUndo() { const l = undo(); if (l) { syncScene(); select([...vp.selected]); toast('Undo: ' + l); } }
function doRedo() { const l = redo(); if (l) { syncScene(); select([...vp.selected]); toast('Redo: ' + l); } }
export const kb = (k) => (navigator.platform.includes('Mac') ? '⌘' : 'Ctrl+') + k;

function globalKeys(ev) {
  const t = ev.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (document.querySelector('.modal-back')) return;
  const k = ev.key.length === 1 && !ev.shiftKey ? ev.key.toLowerCase() : ev.key; const mod = modKey(ev); // Caps Lock is not Shift
  if (mod && k === 'e') { ev.preventDefault(); features.code(); return; }
  if (mod && k === 's') { ev.preventDefault(); files.saveFile(); }
  else if (mod && k === 'o') { ev.preventDefault(); files.openFile(); }
  else if (app.mode === 'code') { if (!mod && k === '?') showShortcuts(); } // the rest are for building
  else if (mod && k === 'g') { ev.preventDefault(); ops.groupSelection(); }
  else if (!mod && k === ' ') { ev.preventDefault(); features.run(); }
  else if (!mod && (k === 'p' || k === 'P') && app.mode === 'idle') { ev.preventDefault(); features.picture(); }
  else if (!mod && (k === 'c' || k === 'C') && app.mode === 'idle') { ev.preventDefault(); features.comment(vp.selected.size === 1 ? [...vp.selected][0] : undefined); }
  else if (!mod && k === '?') showShortcuts();
  else if (!mod && k === '/') { ev.preventDefault(); document.querySelector('.lib-search')?.focus(); }
}

function showShortcuts() {
  const rows = [
    ['Pick up a part', 'Click it in the parts panel (or drag it in)'], ['Place / place another', 'Click / Shift+click'], ['Turn the part in your hand', 'R or Shift+scroll (round its pin) · Shift+R reverses'], ['Flip it over / tip it over', 'F / X, Y, Z'],
    ['Slide along a pin or shaft', ', and .'], ['Use a different hole to grab', 'Tab'], ['Swing a loose arm so a beam reaches both pins', 'S (while placing)'], ['Pin the selected parts together', 'J'], ['Make a beam or shaft longer or shorter', 'Click it, then drag an end'], ['Move or place freely, even inside other parts', 'Hold ' + optKey], ['Snapping on/off', 'M'],
    ['Move arrows / turn rings', 'W / E'], ['Nudge half a pitch', 'Arrow keys · Shift+↑↓ or PgUp/PgDn = up/down'], ['Quarter turn selection', 'R, X, Y, Z'],
    ['Select connected parts', 'Double-click'], ['Box select', 'Shift+drag on empty space'], ['Duplicate / copy / paste', kb('D') + ' / ' + kb('C') + ' / ' + kb('V')],
    ['Undo / redo', kb('Z') + ' / ' + kb('⇧Z')], ['Hide / isolate / show all', 'H / I / Shift+H'], ['Lock parts', 'L'], ['New module from selection', kb('G')],
    ['Fit view / flat view', 'F (when not placing) / 5'], ['Orbit / pan / zoom', 'Left-drag / right-drag / scroll'], ['Run motors', 'Space'], ['Build / Code', kb('E')], ['In Code: run or pause, stop', 'Space / ' + kb('↵')], ['Picture', 'P'], ['Add note', 'C'], ['Save / open', kb('S') + ' / ' + kb('O')], ['Search parts', '/'],
  ];
  modal('Keyboard shortcuts', el('table', { class: 'keys' }, rows.map(([a, b]) => el('tr', {}, el('td', {}, a), el('td', {}, el('kbd', {}, b))))), { width: 560 });
}

// ---------------- library ----------------
let libGrid, libCat = 'Beams', libQuery = '';
function buildLibrary() {
  const host = document.querySelector('#library');
  const search = el('input', { class: 'lib-search inp', placeholder: 'Search parts  ( / )', onkeydown: (e) => { if (e.key !== 'Escape') return; e.preventDefault(); e.stopPropagation(); if (isPlacing()) cancelPlacement(); else if (search.value) { search.value = ''; libQuery = ''; renderLib(); } search.blur(); }, oninput: debounce((e) => { libQuery = e.target.value; renderLib(); }, 120) });
  const groups = el('div', { class: 'lib-groups' });
  const cats = el('div', { class: 'lib-cats' });
  let activeGroup = GROUPS[0].name;
  const counts = {}; for (const p of catalog) if (isAvailable(p.id) && !p.hidden) counts[p.cat] = (counts[p.cat] || 0) + 1;
  const renderCats = () => {
    groups.innerHTML = ''; cats.innerHTML = '';
    for (const g of GROUPS) groups.append(el('button', { class: 'chip' + (g.name === activeGroup ? ' on' : ''), onclick: () => { activeGroup = g.name; libCat = g.cats.find((c) => counts[c]) || g.cats[0]; renderCats(); renderLib(); } }, g.name));
    const g = GROUPS.find((x) => x.name === activeGroup);
    for (const c of g.cats) if (counts[c]) cats.append(el('button', { class: 'chip small' + (c === libCat ? ' on' : ''), onclick: () => { libCat = c; renderCats(); renderLib(); } }, c, el('span', { class: 'cnt' }, counts[c])));
  };
  libGrid = el('div', { class: 'lib-grid' });
  host.append(el('div', { class: 'panel-head' }, 'Parts'), search, groups, cats, libGrid);
  renderCats(); renderLib();
  // live counts change when procedural parts register
  window.addEventListener('cad-catalog', () => { for (const k in counts) delete counts[k]; for (const p of catalog) if (isAvailable(p.id) && !p.hidden) counts[p.cat] = (counts[p.cat] || 0) + 1; renderCats(); renderLib(); });
}
const io = new IntersectionObserver((ents) => {
  for (const e of ents) if (e.isIntersecting) { const img = e.target; io.unobserve(img); thumbFor(img.dataset.id).then((u) => { if (u) img.src = u; img.classList.add('loaded'); }); }
}, { rootMargin: '200px' });
let twins = null; /** Names that more than one part has (VEX changed some moulds): those cards show the part number too. */
const sameName = () => (twins ||= new Set(catalog.filter((p, i) => catalog.findIndex((q) => q.name === p.name) !== i).map((p) => p.name)));
function renderLib() {
  libGrid.innerHTML = '';
  const list = libQuery ? searchParts(libQuery) : searchParts('', libCat);
  if (!partsBundled() && partCount() === 0) {
    libGrid.append(el('div', { class: 'lib-empty' },
      el('div', {}, "VIQCAD builds its parts from VEX's own CAD files, which you download free from VEX."),
      el('button', { class: 'btn primary', onclick: () => window.cadParts && window.cadParts.open() }, 'Get the VEX parts')));
  }
  if (libQuery) libGrid.append(el('div', { class: 'lib-note' }, `${list.length} result${list.length === 1 ? '' : 's'}`));
  for (const p of list.slice(0, 400)) {
    const img = el('img', { class: 'thumb', 'data-id': p.id, alt: '', draggable: 'false' });
    if (p.icon) { img.src = p.icon; img.classList.add('loaded'); } else io.observe(img);
    const card = el('div', { class: 'card', title: `${p.name}\n${p.partNo}` }, img, el('div', { class: 'card-name' }, p.name, sameName().has(p.name) ? el('span', { class: 'muted' }, ' ' + p.partNo.replace(/^228-/, '')) : null));
    card.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      pickFromLibrary(p, ev);
    });
    libGrid.append(card);
  }
}
function pickFromLibrary(p, ev) {
  if (p.special) { p.special(); return; }
  document.activeElement?.blur?.(); // R, F and Tab are for the part now, not the search box
  const ready = startPlacement([{ type: p.id, color: null }], { fromLibrary: true, label: 'Add ' + p.name });
  // drag-and-drop: releasing over the viewport places it there
  const up = (e) => {
    window.removeEventListener('pointerup', up);
    const canvas = vp.renderer.domElement;
    if (e.target === canvas && Math.hypot(e.clientX - ev.clientX, e.clientY - ev.clientY) > 8) ready.then((ok) => { if (ok) dropPlacement(e); }, () => {});
  };
  window.addEventListener('pointerup', up);
  ready.catch(() => toast(`${p.name} didn't load. ${onSite ? 'Check your internet connection, then pick it again.' : 'Pick it again to retry.'}`, 'warn', 5000));
  toast(`Picked up ${p.name} — click in the model to place it`, 'info', 1800);
}

// ---------------- right panel ----------------
let tabs = {}, panes = {}, curTab = 'model';
function buildRightPanel() {
  const host = document.querySelector('#rightpanel');
  const head = el('div', { class: 'tabs' });
  for (const [id, label] of [['model', 'Model'], ['details', 'Details'], ['list', 'Parts list'], ['notes', 'Notes']]) {
    tabs[id] = el('button', { class: 'tab', onclick: () => showTab(id) }, label); head.append(tabs[id]);
    panes[id] = el('div', { class: 'pane' });
  }
  host.append(head, ...Object.values(panes));
  showTab('model');
  panes.notes.append(el('div', { class: 'notes-host' }));
}
export function showTab(id, soft) {
  if (soft && curTab === 'model') return; // keep the tree visible while selecting from it
  curTab = id;
  for (const k in tabs) { tabs[k].classList.toggle('on', k === id); panes[k].style.display = k === id ? '' : 'none'; }
  if (id === 'notes') features.renderNotes && features.renderNotes(panes.notes);
}

// ----- model tree with folders (modules) -----
let dragRow = null;
function refreshTree() {
  const host = panes.model; if (!host) return;
  const scroll = host.scrollTop;
  host.innerHTML = '';
  const tools = el('div', { class: 'tree-tools' },
    el('button', { class: 'btn small', onclick: async () => { const n = await promptText('New module', 'Module ' + (doc.folders.size + 1)); if (n) { checkpoint('New module'); addFolder(n); emit('edit'); } } }, '+ Module'),
    el('button', { class: 'btn small', onclick: ops.groupSelection, disabled: !vp.selected.size }, 'Group selected'),
    el('span', { class: 'muted small' }, `${doc.parts.size} parts`));
  host.append(tools);
  const root = el('div', { class: 'tree' });
  const renderFolder = (fid, depth) => {
    const kids = [...doc.folders.values()].filter((f) => (f.parent ?? null) === fid);
    for (const f of kids) {
      const parts = partsInFolder(f.uid);
      const allSel = parts.length && parts.every((p) => vp.selected.has(p.uid));
      const row = el('div', { class: 'row folder' + (allSel ? ' sel' : ''), style: { paddingLeft: 6 + depth * 14 + 'px' }, draggable: 'true' },
        el('span', { class: 'caret' + (f.open ? ' open' : ''), onclick: (e) => { e.stopPropagation(); f.open = !f.open; refreshTree(); } }, '▸'),
        el('span', { class: 'ficon', html: icon('folder') }),
        el('span', { class: 'rname' }, f.name), el('span', { class: 'cnt' }, parts.length),
        el('span', { class: 'ricons' },
          el('button', { class: 'mini' + (f.locked ? ' on' : ''), title: f.locked ? 'Unlock' : 'Lock', onclick: (e) => { e.stopPropagation(); checkpoint('Lock module'); f.locked = !f.locked; emit('edit'); attachGizmo(); }, html: icon(f.locked ? 'lock' : 'unlock') }),
          el('button', { class: 'mini' + (f.hidden ? ' off' : ''), title: f.hidden ? 'Show' : 'Hide', onclick: (e) => { e.stopPropagation(); checkpoint('Hide module'); f.hidden = !f.hidden; syncScene(); emit('edit'); }, html: icon(f.hidden ? 'eyeoff' : 'eye') })));
      row.addEventListener('click', (e) => { const u = parts.map((p) => p.uid); if (e.shiftKey || modKey(e)) select(u, true); else select(u); });
      row.addEventListener('dblclick', async () => { const n = await promptText('Rename module', f.name); if (n) { checkpoint('Rename'); f.name = n; emit('edit'); } });
      row.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu(folderMenu(f), e.clientX, e.clientY); });
      dndRow(row, { folder: f.uid });
      root.append(row);
      if (f.open) { renderFolder(f.uid, depth + 1); renderParts(f.uid, depth + 1); }
    }
  };
  const renderParts = (fid, depth) => {
    const list = [...doc.parts.values()].filter((p) => (p.folder ?? null) === fid);
    // collapse identical parts into counted rows when many
    for (const p of list.slice(0, 800)) {
      const info = byId.get(p.type);
      const row = el('div', { class: 'row part' + (vp.selected.has(p.uid) ? ' sel' : '') + (vp.hover === p.uid ? ' hover' : ''), style: { paddingLeft: 20 + depth * 14 + 'px' }, draggable: 'true' },
        el('span', { class: 'swatch', style: { background: colorHex(p.color ?? defaultColorFor(p.type)) } }),
        el('span', { class: 'rname' }, info ? info.name : p.type),
        el('span', { class: 'ricons' },
          p.locked ? el('span', { class: 'mini on', html: icon('lock') }) : null,
          el('button', { class: 'mini' + (p.hidden ? ' off' : ''), title: p.hidden ? 'Show' : 'Hide', onclick: (e) => { e.stopPropagation(); checkpoint('Hide'); p.hidden = !p.hidden; syncScene(); emit('edit'); }, html: icon(p.hidden ? 'eyeoff' : 'eye') })));
      row.addEventListener('click', (e) => { if (e.shiftKey || modKey(e)) select([p.uid], true); else select([p.uid]); });
      row.addEventListener('dblclick', () => fitView(new Set([p.uid])));
      row.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!vp.selected.has(p.uid)) select([p.uid]); openMenu(contextItems(p.uid), e.clientX, e.clientY); });
      dndRow(row, { part: p.uid });
      root.append(row);
    }
    if (list.length > 800) root.append(el('div', { class: 'muted small', style: { paddingLeft: 20 + depth * 14 + 'px' } }, `…and ${list.length - 800} more`));
  };
  renderFolder(null, 0);
  renderParts(null, 0);
  if (!doc.parts.size) root.append(el('div', { class: 'empty' }, el('div', { class: 'empty-title' }, 'No parts yet'), el('div', { class: 'muted' }, 'Click a part on the left to pick it up, then click in the model to place it. Pins find their holes on their own.')));
  // drop on empty tree space = move to top level
  root.addEventListener('dragover', (e) => e.preventDefault());
  root.addEventListener('drop', (e) => { if (e.target === root) moveIntoFolder(null); });
  host.append(root);
  host.scrollTop = scroll;
}
function dndRow(row, what) {
  row.addEventListener('dragstart', (e) => {
    dragRow = what; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'x');
    if (what.part && !vp.selected.has(what.part)) select([what.part]);
  });
  row.addEventListener('dragover', (e) => { if (!dragRow) return; e.preventDefault(); row.classList.add('dropover'); });
  row.addEventListener('dragleave', () => row.classList.remove('dropover'));
  row.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation(); row.classList.remove('dropover');
    if (!dragRow) return;
    const target = what.folder ?? doc.parts.get(what.part)?.folder ?? null;
    if (dragRow.folder) {
      if (dragRow.folder === target || folderDescendants(dragRow.folder).has(target)) return;
      checkpoint('Move module'); doc.folders.get(dragRow.folder).parent = target; emit('edit');
    } else moveIntoFolder(target);
    dragRow = null;
  });
  row.addEventListener('dragend', () => (dragRow = null));
}
function moveIntoFolder(fid) {
  const parts = selectedParts(); if (!parts.length) return;
  checkpoint('Move to module'); for (const p of parts) p.folder = fid; emit('edit');
  toast(fid ? `Moved ${count(parts.length)} into “${doc.folders.get(fid).name}”` : 'Moved to top level');
}
function folderMenu(f) {
  return [
    { label: 'Select parts', run: () => select(partsInFolder(f.uid).map((p) => p.uid)) },
    { label: 'Rename…', run: async () => { const n = await promptText('Rename module', f.name); if (n) { checkpoint('Rename'); f.name = n; emit('edit'); } } },
    { label: 'New sub-module', run: async () => { const n = await promptText('New module', 'Module'); if (n) { checkpoint('New module'); addFolder(n, f.uid); f.open = true; emit('edit'); } } },
    { label: 'Move selected parts here', run: () => moveIntoFolder(f.uid), disabled: !vp.selected.size },
    { label: 'Colour all parts', sub: colorItems((c) => { checkpoint('Colour'); for (const p of partsInFolder(f.uid)) p.color = c; syncScene(); emit('edit'); }) },
    { label: 'Duplicate module', run: () => { select(partsInFolder(f.uid).map((p) => p.uid)); duplicateSelection(); } },
    { label: 'Save as module in library…', run: () => { select(partsInFolder(f.uid).map((p) => p.uid)); features.saveModule(f.name); } },
    { label: f.hidden ? 'Show' : 'Hide', run: () => { checkpoint('Hide module'); f.hidden = !f.hidden; syncScene(); emit('edit'); } },
    { label: f.locked ? 'Unlock' : 'Lock', run: () => { checkpoint('Lock module'); f.locked = !f.locked; emit('edit'); } },
    '-',
    { label: 'Ungroup (keep parts)', run: () => { checkpoint('Ungroup'); removeFolder(f.uid, true); emit('edit'); } },
    { label: 'Delete module and its parts', run: () => { checkpoint('Delete module'); removeFolder(f.uid, false); syncScene(); emit('edit'); } },
  ];
}
function colorItems(run) { return Object.keys(COLORS).map((c) => ({ label: COLOR_NAMES[c], swatch: COLORS[c], run: () => run(c) })); }

// ----- context menu for parts / empty space -----
function contextItems(uid) {
  if (!uid) return [
    { label: 'Paste', key: kb('V'), run: () => pasteClipboard(), disabled: !app.clipboard },
    { label: 'Fit all', key: 'F', run: () => fitView(null) },
    { label: 'Show all', key: '⇧H', run: showAll },
    { label: 'Add note here', key: 'C', run: () => features.comment() },
  ];
  const n = vp.selected.size;
  return [
    { header: n > 1 ? `${n} parts` : (byId.get(doc.parts.get(uid)?.type)?.name || 'Part') },
    { label: 'Pin it for me', key: 'J', run: () => features.pin() },
    { label: 'Select connected', key: 'dbl-click', run: selectConnected },
    { label: 'Duplicate', key: kb('D'), run: duplicateSelection },
    { label: 'Copy', key: kb('C'), run: () => copySelection() },
    { label: 'Mirror copy', sub: [{ label: 'Across X', run: () => ops.mirrorSelection('x', true) }, { label: 'Across Y', run: () => ops.mirrorSelection('y', true) }, { label: 'Across Z', run: () => ops.mirrorSelection('z', true) }] },
    { label: 'Mirror in place', sub: [{ label: 'Across X', run: () => ops.mirrorSelection('x', false) }, { label: 'Across Y', run: () => ops.mirrorSelection('y', false) }, { label: 'Across Z', run: () => ops.mirrorSelection('z', false) }] },
    { label: 'Turn', sub: [{ label: '90° about up (R)', run: () => rotateSelection(new THREE.Vector3(0, 0, 1), 90) }, { label: '90° about X', run: () => rotateSelection(new THREE.Vector3(1, 0, 0), 90) }, { label: '90° about Y', run: () => rotateSelection(new THREE.Vector3(0, 1, 0), 90) }, { label: 'By angle…', run: () => showTab('details') }] },
    ...(n <= 1 && features.lengths(uid) ? [{ label: 'Length', sub: features.lengths(uid) }] : []),
    { label: 'Replace…', run: () => ops.replaceDialog() },
    { label: 'Colour', sub: colorItems((c) => ops.colorSelection(c)) },
    '-',
    { label: 'New module from selection', key: kb('G'), run: ops.groupSelection },
    { label: 'Move to module', sub: [{ label: 'Top level', run: () => moveIntoFolder(null) }, ...[...doc.folders.values()].map((f) => ({ label: f.name, run: () => moveIntoFolder(f.uid) }))] },
    { label: 'Hide', key: 'H', run: hideSelection }, { label: 'Isolate', key: 'I', run: isolateSelection }, { label: 'Lock / unlock', key: 'L', run: lockSelection },
    { label: 'Add note', run: () => features.comment(uid) },
    '-',
    { label: 'Delete', key: '⌫', run: deleteSelection },
  ];
}

// ----- details (properties) -----
function refreshDetails() {
  const host = panes.details; if (!host) return;
  host.innerHTML = '';
  const parts = selectedParts();
  if (!parts.length) {
    host.append(el('div', { class: 'empty' }, el('div', { class: 'empty-title' }, 'Nothing selected'), el('div', { class: 'muted' }, 'Click a part to see its details. Shift+click or Shift+drag to select several. Double-click selects everything plugged together.')));
    host.append(statsBlock());
    return;
  }
  const p0 = parts[0]; const info = byId.get(p0.type);
  if (parts.length === 1) {
    host.append(el('div', { class: 'det-title' }, info?.name || p0.type), el('div', { class: 'muted small' }, `${info?.partNo || ''} · ${info?.cat || ''}`));
  } else {
    const types = new Set(parts.map((p) => p.type));
    host.append(el('div', { class: 'det-title' }, `${parts.length} parts`), el('div', { class: 'muted small' }, `${types.size} kind${types.size > 1 ? 's' : ''}`));
  }
  // colour
  const sw = el('div', { class: 'swatches' });
  for (const c of Object.keys(COLORS)) sw.append(el('button', { class: 'swatch-btn' + (parts.every((p) => (p.color ?? defaultColorFor(p.type)) === c) ? ' on' : ''), title: COLOR_NAMES[c], style: { background: COLORS[c] }, onclick: () => ops.colorSelection(c) }));
  sw.append(el('label', { class: 'swatch-btn custom', title: 'Custom colour' }, el('input', { type: 'color', value: colorHex(p0.color ?? defaultColorFor(p0.type)), onchange: (e) => ops.colorSelection(e.target.value) })));
  sw.append(el('button', { class: 'btn small', title: 'Back to the part\'s usual colour', onclick: () => ops.colorSelection(null) }, 'Reset'));
  host.append(section('Colour', sw));

  // position / rotation for a single part
  if (parts.length === 1) {
    const M = new THREE.Matrix4().fromArray(p0.m); const pos = new THREE.Vector3(), q = new THREE.Quaternion(); M.decompose(pos, q, new THREE.Vector3());
    const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
    const unit = app.settings.units;
    const k = unit === 'pitch' ? PITCH : unit === 'in' ? 25.4 : 1;
    const num = (v, on) => el('input', { class: 'inp num', type: 'number', step: unit === 'mm' ? '0.5' : unit === 'pitch' ? '0.25' : '0.05', value: +(v / k).toFixed(3), onchange: (ev) => on(+ev.target.value * k) });
    const setPos = (i, v) => { const P = pos.clone(); P.setComponent(i, v); transformSelection(() => new THREE.Matrix4().compose(P, q, new THREE.Vector3(1, 1, 1)), 'Move', { collide: false }); };
    const rows = el('div', { class: 'xyz' }, ['X', 'Y', 'Z'].map((a, i) => el('label', {}, el('span', { class: 'ax ax' + a }, a), num(pos.getComponent(i), (v) => setPos(i, v)))));
    const unitSel = el('select', { class: 'sel small', onchange: (ev) => { app.settings.units = ev.target.value; refreshDetails(); } }, [['mm', 'mm'], ['pitch', 'pitch'], ['in', 'inches']].map(([v, l]) => el('option', { value: v, selected: v === unit }, l)));
    host.append(section(el('span', {}, 'Position ', unitSel), rows));
    const setRot = (i, deg) => { const E = e.clone(); E[['x', 'y', 'z'][i]] = THREE.MathUtils.degToRad(deg); transformSelection(() => new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromEuler(E), new THREE.Vector3(1, 1, 1)), 'Turn', { collide: false }); };
    const rrows = el('div', { class: 'xyz' }, ['X', 'Y', 'Z'].map((a, i) => el('label', {}, el('span', { class: 'ax ax' + a }, a), el('input', { class: 'inp num', type: 'number', step: '15', value: +THREE.MathUtils.radToDeg(e[['x', 'y', 'z'][i]]).toFixed(2), onchange: (ev) => setRot(i, +ev.target.value) }), el('span', { class: 'muted small' }, '°'))));
    host.append(section('Rotation', rrows));
  }
  // turn by any angle
  const ang = el('input', { class: 'inp num', type: 'number', value: app.settings.angle, step: '1' });
  const axSel = el('select', { class: 'sel small' }, ['Z (up)', 'X', 'Y'].map((l, i) => el('option', { value: i }, l)));
  const AX = [new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)];
  host.append(section('Turn by angle', el('div', { class: 'rowflex' }, ang, el('span', { class: 'muted' }, '° about'), axSel,
    el('button', { class: 'btn small', onclick: () => rotateSelection(AX[+axSel.value], -(+ang.value)) }, '↺'),
    el('button', { class: 'btn small', onclick: () => rotateSelection(AX[+axSel.value], +ang.value) }, '↻'))));
  // move by
  const mv = el('div', { class: 'rowflex' }, ['X', 'Y', 'Z'].map((a, i) => {
    const v = new THREE.Vector3(); v.setComponent(i, 1);
    return el('span', { class: 'nudge' }, el('button', { class: 'btn small', onclick: () => moveSelection(v.clone().multiplyScalar(-app.settings.step)) }, '−' + a), el('button', { class: 'btn small', onclick: () => moveSelection(v.clone().multiplyScalar(app.settings.step)) }, '+' + a));
  }));
  host.append(section('Move by step', mv));
  host.append(section('Actions', el('div', { class: 'rowflex wrap' },
    el('button', { class: 'btn small', title: 'Puts the right pins in the holes that line up (J)', onclick: () => features.pin() }, 'Pin it for me'),
    el('button', { class: 'btn small', onclick: duplicateSelection }, 'Duplicate'),
    el('button', { class: 'btn small', onclick: () => ops.mirrorSelection('x', true) }, 'Mirror X'),
    el('button', { class: 'btn small', onclick: () => ops.mirrorSelection('y', true) }, 'Mirror Y'),
    el('button', { class: 'btn small', onclick: () => ops.replaceDialog() }, 'Replace…'),
    el('button', { class: 'btn small', onclick: selectConnected }, 'Select connected'),
    el('button', { class: 'btn small', onclick: ops.groupSelection }, 'Make module'),
    el('button', { class: 'btn small', onclick: lockSelection }, parts.every((p) => p.locked) ? 'Unlock' : 'Lock'),
    el('button', { class: 'btn small danger', onclick: deleteSelection }, 'Delete'))));
  if (parts.length === 1) {
    const def = getDefSync(p0.type);
    if (def) {
      const s = def.box.getSize(new THREE.Vector3());
      const kinds = {}; for (const c of def.conn) kinds[c.t] = (kinds[c.t] || 0) + 1;
      const names = { H: 'holes', A: 'square shaft holes', P: 'pin ends', S: 'shaft positions', W: 'tire seats', T: 'wheel openings', Q: 'air ports' };
      host.append(section('Part', el('div', { class: 'kv' },
        el('div', {}, 'Size'), el('div', {}, `${fmtLen(s.x, 'mm')} × ${fmtLen(s.y, 'mm')} × ${fmtLen(s.z, 'mm')}`),
        el('div', {}, 'In pitches'), el('div', {}, `${(s.x / PITCH).toFixed(1)} × ${(s.y / PITCH).toFixed(1)} × ${(s.z / PITCH).toFixed(1)}`),
        el('div', {}, 'Connects'), el('div', {}, Object.entries(kinds).map(([k, v]) => `${v} ${v === 1 ? names[k].slice(0, -1) : names[k]}`).join(', ') || '—'),
        el('div', {}, 'Mass (est.)'), el('div', {}, ops.massOf(p0.type).toFixed(1) + ' g'))));
    }
  }
}
function statsBlock() {
  const n = doc.parts.size; if (!n) return el('div');
  let mass = 0; for (const p of doc.parts.values()) mass += ops.massOf(p.type);
  const box = (() => { const b = new THREE.Box3(); for (const m of vp.meshes.values()) if (m.visible) b.expandByObject(m); return b; })();
  const s = box.isEmpty() ? new THREE.Vector3() : box.getSize(new THREE.Vector3());
  return section('Robot', el('div', { class: 'kv' }, el('div', {}, 'Parts'), el('div', {}, String(n)), el('div', {}, 'Mass (est.)'), el('div', {}, (mass / 1000).toFixed(2) + ' kg'),
    el('div', {}, 'Size'), el('div', {}, `${(s.x / 25.4).toFixed(1)} × ${(s.y / 25.4).toFixed(1)} × ${(s.z / 25.4).toFixed(1)} in`)));
}
function section(title, body) { return el('div', { class: 'section' }, el('div', { class: 'section-title' }, title), body); }

// ----- parts list (BOM) -----
function refreshList() {
  const host = panes.list; if (!host) return;
  host.innerHTML = '';
  const rows = ops.bom();
  if (!rows.length) { host.append(el('div', { class: 'empty' }, el('div', { class: 'muted' }, 'The parts list fills in as you build.'))); return; }
  host.append(el('div', { class: 'tree-tools' }, el('span', { class: 'muted small' }, `${doc.parts.size} parts · ${rows.length} kinds`), el('button', { class: 'btn small', onclick: () => features.printList() }, 'Print / PDF'), el('button', { class: 'btn small', onclick: ops.exportCSV }, 'CSV')));
  const t = el('div', { class: 'bom' });
  for (const r of rows) {
    const img = el('img', { class: 'bthumb', 'data-id': r.type }); io.observe(img);
    const row = el('div', { class: 'bom-row' }, el('span', { class: 'bqty' }, r.qty + '×'), img, el('div', { class: 'bname' }, el('div', {}, r.name), el('div', { class: 'muted small' }, r.partNo + (r.colors.length ? ' · ' + r.colors.map((c) => COLOR_NAMES[c] || c).join(', ') : ''))));
    row.addEventListener('click', () => select(r.uids));
    t.append(row);
  }
  host.append(t);
}

// ----- status bar -----
let statusL, statusR;
function buildStatus() {
  const s = document.querySelector('#statusbar');
  statusL = el('div', { class: 'st-left' }); statusR = el('div', { class: 'st-right' });
  s.append(statusL, statusR);
}
function refreshStatus() {
  if (!statusL) return;
  const hov = vp.hover && doc.parts.get(vp.hover);
  statusL.textContent = `${doc.parts.size} parts · ${vp.selected.size} selected` + (hov ? ` · ${byId.get(hov.type)?.name || ''}` : '');
  statusR.textContent = (app.settings.magnet ? 'Snap on' : 'Snap off') + ` · step ${(app.settings.step / PITCH).toFixed(2).replace(/\.?0+$/, '')} pitch · ${app.settings.angle}°`;
}

// ---------------- icons ----------------
export function icon(name) {
  const p = {
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
    magnet: '<path d="M6 15V7a6 6 0 0 1 12 0v8"/><path d="M6 15a6 6 0 0 0 12 0"/><path d="M6 11h3M15 11h3"/>',
    dup: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/>',
    mirror: '<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M8 7 3 17h5z"/><path d="M16 7l5 10h-5z"/>',
    rotate: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/>',
    trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/>',
    play: '<path d="M7 4v16l13-8z"/>',
    camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    stairs: '<path d="M4 20h5v-5h5v-5h5V5"/>',
    field: '<rect x="3" y="6" width="18" height="12" rx="1"/><path d="M12 6v12"/><circle cx="12" cy="12" r="2"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeoff: '<path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9M6.6 6.6C3.8 8.4 2 12 2 12s4 7 10 7a9.6 9.6 0 0 0 5.4-1.6"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    unlock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
    spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  }[name] || '';
  return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
}
