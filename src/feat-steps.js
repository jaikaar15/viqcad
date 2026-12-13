// Feature module: steps — build instructions generated from the model, a full-screen instructions viewer with its own
// renderer (the main scene is never modified), read-aloud, print/PDF; plus the printable parts list (features.printList).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { features } from './features.js';
import { doc, isPartVisible } from './doc.js';
import { getDefSync, byId } from './library.js';
import { defaultColorFor } from './viewport.js';
import { connectionGraph, isMale } from './snap.js';
import { thumbFor } from './thumbs.js';
import { bom } from './ops.js';
import { preload } from './files.js';
import { el, COLOR_NAMES, colorHex } from './util.js';
import { toast } from './ui-core.js';
import { Stage, fadedMaterial, baseWeight, injectStyle, keyGuard, printLayout, numberWord, partName, plural } from './feat-docs-render.js';

// ---------------- step generation ----------------
const MAX_PER_STEP = 8;
export function generateSteps() {
  const parts = [...doc.parts.values()].filter((p) => isPartVisible(p) && getDefSync(p.type));
  const inc = new Set(parts.map((p) => p.uid));
  const edges = connectionGraph().filter((e) => inc.has(e.male) && inc.has(e.female));
  const folderOf = (p) => (p.folder && doc.folders.has(p.folder) ? p.folder : null);
  const parentOf = (fid) => { const f = doc.folders.get(fid); return f && f.parent && doc.folders.has(f.parent) ? f.parent : null; };
  // the child of `level` on the path from a part's folder up to `level` (or null when the part sits directly in `level`)
  const childAt = (fid, level) => { let f = fid, prev = null, guard = 0; while (f !== level) { if (f == null || guard++ > 64) return undefined; prev = f; f = parentOf(f); } return prev; };
  const partsUnder = (level) => parts.filter((p) => childAt(folderOf(p), level) !== undefined);
  const info = new Map(parts.map((p) => {
    const def = getDefSync(p.type); const b = def.box.clone().applyMatrix4(new THREE.Matrix4().fromArray(p.m)); const s = b.getSize(new THREE.Vector3());
    // how good a part is as the first piece of a build: frames (beams, plates, connectors) first, wheels / motors / pins last
    const w = baseWeight(p.type);
    return [p.uid, { vol: s.x * s.y * s.z * w, zmin: b.min.z, c: b.getCenter(new THREE.Vector3()), male: def.conn.length > 0 && def.conn.every((c) => isMale(c.t)) }];
  }));
  const steps = [];

  function level(fid, subName) {
    const mine = partsUnder(fid); if (!mine.length) return;
    // child folders first, as sub-assemblies
    const kids = [...doc.folders.values()].filter((f) => parentOf(f.uid) === fid && partsUnder(f.uid).length);
    for (const f of kids) level(f.uid, f.name);
    // nodes at this level: loose parts + one unit per child folder
    const nodes = new Map(); const nodeOfPart = new Map();
    for (const p of mine) {
      const ch = childAt(folderOf(p), fid);
      const id = ch ? 'F:' + ch : p.uid;
      let n = nodes.get(id);
      if (!n) { n = { id, uids: [], unit: ch ? doc.folders.get(ch) : null, type: ch ? null : p.type, color: p.color ?? defaultColorFor(p.type), vol: 0, zmin: Infinity, male: false }; nodes.set(id, n); }
      const inf = info.get(p.uid); n.uids.push(p.uid); n.vol += inf.vol; n.zmin = Math.min(n.zmin, inf.zmin); n.male = !ch && inf.male;
      nodeOfPart.set(p.uid, id);
    }
    const adj = new Map([...nodes.keys()].map((k) => [k, new Set()]));
    for (const e of edges) {
      const a = nodeOfPart.get(e.male), b = nodeOfPart.get(e.female);
      if (!a || !b || a === b) continue; adj.get(a).add(b); adj.get(b).add(a);
    }
    const all = [...nodes.values()];
    const baseScore = (n) => (n.type === '228-2540' ? 1e12 : 0) + (n.unit ? n.vol * 0.05 : n.male ? n.vol * 0.01 : n.vol) - n.zmin * 1e-3;
    const remaining = new Set(nodes.keys()); const placed = new Set(); const shown = [];
    const dist = new Map();
    const bfs = (seed) => { const q = [seed]; if (!dist.has(seed)) dist.set(seed, 0); while (q.length) { const u = q.shift(); for (const v of adj.get(u)) if (!dist.has(v)) { dist.set(v, dist.get(u) + 1); q.push(v); } } };
    const push = (list, opts = {}) => {
      for (const n of list) { remaining.delete(n.id); placed.add(n.id); shown.push(...n.uids); }
      steps.push({ sub: subName || null, newParts: list.flatMap((n) => n.uids), shown: shown.slice(), unit: list[0].unit ? list[0].unit.name : null, first: !!opts.first, seed: !!opts.seed });
    };
    let firstStep = true;
    while (remaining.size) {
      let frontier = [...remaining].filter((id) => [...adj.get(id)].some((v) => placed.has(v))).map((id) => nodes.get(id));
      if (!frontier.length) {
        // start (or restart, for a separate piece) from the biggest remaining part
        const seed = all.filter((n) => remaining.has(n.id)).sort((a, b) => baseScore(b) - baseScore(a))[0];
        bfs(seed.id);
        push([seed], { first: firstStep, seed: true }); firstStep = false; continue;
      }
      frontier.sort((a, b) => (dist.get(a.id) ?? 99) - (dist.get(b.id) ?? 99) || a.zmin - b.zmin || a.id.localeCompare(b.id));
      const primary = frontier[0];
      if (primary.unit) { push([primary]); continue; }
      const take = frontier.filter((n) => !n.unit && n.type === primary.type).slice(0, MAX_PER_STEP);
      if (take.length < 4) {
        const second = frontier.find((n) => !n.unit && n.type !== primary.type);
        if (second) for (const n of frontier) if (!n.unit && n.type === second.type && take.length < MAX_PER_STEP) take.push(n);
      }
      push(take);
    }
  }
  level(null, null);
  steps.forEach((s, i) => { s.n = i + 1; s.groups = groupParts(s.newParts); s.text = describe(s); });
  return steps;
}

function groupParts(uids) {
  const m = new Map();
  for (const u of uids) {
    const p = doc.parts.get(u); if (!p) continue;
    const color = p.color ?? defaultColorFor(p.type); const k = p.type + '|' + color;
    let g = m.get(k); if (!g) { g = { type: p.type, color, qty: 0, name: partName(p.type) }; m.set(k, g); } g.qty++;
  }
  return [...m.values()];
}
const colorWord = (c) => (COLOR_NAMES[c] ? COLOR_NAMES[c].toLowerCase() : '');
function listWords(groups) {
  const words = groups.map((g) => `${numberWord(g.qty)} ${plural(g.name.replace(/^VEX IQ /, ''), g.qty)}`);
  return words.length <= 1 ? words.join('') : words.slice(0, -1).join(', ') + ' and ' + words[words.length - 1];
}
function describe(s) {
  const np = `${s.newParts.length} part${s.newParts.length === 1 ? '' : 's'}`;
  if (s.unit) return s.first ? `Start with the ${s.unit} module (${np}).` : s.seed ? `Add the ${s.unit} module (${np}).` : `Attach the ${s.unit} module (${np}).`;
  const w = listWords(s.groups);
  if (s.first) return (s.sub ? `Build the ${s.sub} module. ` : '') + `Start with ${w}.`;
  return `Add ${w}.`;
}
export function speakText(s) { return `Step ${s.n}: ${s.text.charAt(0).toLowerCase() + s.text.slice(1)}`; }

// ---------------- instructions viewer ----------------
injectStyle('steps-css', `
.steps-view { position: fixed; inset: 0; z-index: 55; background: #0f1013; display: grid; grid-template-rows: 52px 1fr 64px; color: var(--text); }
.steps-head { display: flex; align-items: center; gap: 10px; padding: 0 14px; background: var(--panel); border-bottom: 1px solid var(--line); }
.steps-head .steps-title { font-weight: 700; font-size: 15px; }
.steps-head .steps-doc { color: var(--muted); }
.steps-head .grow { flex: 1; }
.steps-stage { position: relative; overflow: hidden; background: radial-gradient(ellipse at 50% 40%, #23262d 0%, #121317 70%); }
.steps-stage canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; outline: none; }
.steps-mid { display: grid; grid-template-columns: 300px 1fr; min-height: 0; }
.steps-call { background: var(--panel); border-right: 1px solid var(--line); padding: 16px; overflow-y: auto; }
.steps-num { display: flex; align-items: baseline; gap: 10px; margin-bottom: 8px; }
.steps-num b { font-size: 34px; line-height: 1; color: var(--accent); font-weight: 800; }
.steps-num span { color: var(--muted); }
.steps-sub { display: inline-block; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #1a1400; background: var(--accent); border-radius: 5px; padding: 2px 7px; margin-bottom: 8px; }
.steps-text { font-size: 14px; margin-bottom: 10px; color: #e7e9ec; }
.steps-parts { display: flex; flex-direction: column; gap: 8px; }
.steps-part { display: flex; align-items: center; gap: 8px; background: #20232a; border: 1px solid var(--line2); border-radius: 9px; padding: 4px 9px 4px 4px; }
.steps-plabel { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 4px 0 8px; }
.steps-part img { width: 56px; height: 56px; object-fit: contain; flex: 0 0 auto; }
.steps-part .q { font-weight: 800; font-size: 16px; color: var(--accent); }
.steps-part .nm { font-size: 11.5px; color: #c6cad1; line-height: 1.2; }
.steps-part .sw { width: 10px; height: 10px; border-radius: 3px; display: inline-block; margin-right: 4px; box-shadow: inset 0 0 0 1px #0005; vertical-align: -1px; }
.steps-foot { display: flex; align-items: center; gap: 12px; padding: 0 16px; background: var(--panel); border-top: 1px solid var(--line); }
.steps-foot input[type=range] { flex: 1; }
.steps-foot .btn { min-width: 86px; justify-content: center; }
.steps-count { min-width: 110px; text-align: center; color: var(--muted); }
.steps-done { position: absolute; right: 16px; top: 16px; color: var(--muted); font-size: 12px; background: #16181dcc; border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px; }
.btn.steps-on { border-color: var(--accent); color: var(--accent); }
`);

let view = null;
const edgeCache = new WeakMap();
async function openSteps() {
  if (view) return;
  if (!doc.parts.size) { toast('Add some parts first — instructions are made from your model'); return; }
  await preload();
  const steps = generateSteps();
  if (!steps.length) { toast('No visible parts to make instructions from', 'warn'); return; }
  const v = { steps, i: 0, colourEarlier: false, speak: false, raf: 0 };
  view = v;
  const canvas = el('canvas', { tabindex: 0 });
  const stageHost = el('div', { class: 'steps-stage' }, canvas);
  const call = el('div', { class: 'steps-call' });
  const total = el('div', { class: 'steps-done' }, `${doc.parts.size} parts · ${steps.length} steps`); stageHost.append(total);
  const count = el('div', { class: 'steps-count' });
  const slider = el('input', { type: 'range', min: 1, max: steps.length, value: 1, oninput: (e) => go(+e.target.value - 1) });
  const speakBtn = el('button', { class: 'btn', title: 'Read each step aloud', onclick: () => toggleSpeak() }, 'Read aloud');
  const colourBtn = el('button', { class: 'btn', title: 'Show the parts from earlier steps in their real colours', onclick: () => { v.colourEarlier = !v.colourEarlier; colourBtn.classList.toggle('steps-on', v.colourEarlier); show(false); } }, 'Colour earlier parts');
  const backBtn = el('button', { class: 'btn', onclick: () => go(v.i - 1) }, '‹ Back');
  const nextBtn = el('button', { class: 'btn primary', onclick: () => go(v.i + 1) }, 'Next ›');
  const root = el('div', { class: 'steps-view' },
    el('div', { class: 'steps-head' }, el('div', { class: 'steps-title' }, 'Build instructions'), el('div', { class: 'steps-doc' }, doc.name), el('div', { class: 'grow' }),
      colourBtn, speakBtn, el('button', { class: 'btn', onclick: () => printSteps(v) }, 'Print / PDF'), el('button', { class: 'icon-btn', title: 'Close (Esc)', onclick: closeSteps }, '✕')),
    el('div', { class: 'steps-mid' }, call, stageHost),
    el('div', { class: 'steps-foot' }, backBtn, count, slider, nextBtn));
  document.body.append(root);
  v.root = root;
  // stage
  const stage = new Stage({ canvas, alpha: true }); v.stage = stage;
  const controls = new OrbitControls(stage.cam, canvas); controls.enableDamping = true; controls.dampingFactor = 0.12; controls.screenSpacePanning = true;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  v.controls = controls;
  v.meshes = new Map();
  for (const p of doc.parts.values()) {
    if (!isPartVisible(p)) continue;
    const m = stage.addPart(p.type, p.m, p.color ?? defaultColorFor(p.type)); if (!m) continue;
    m.userData.uid = p.uid; m.userData.def = getDefSync(p.type); m.userData.normal = m.material; v.meshes.set(p.uid, m);
  }
  const sizeIt = () => { const r = stageHost.getBoundingClientRect(); stage.setSize(Math.max(2, r.width), Math.max(2, r.height), Math.min(window.devicePixelRatio, 2)); canvas.style.width = '100%'; canvas.style.height = '100%'; };
  v.ro = new ResizeObserver(() => { sizeIt(); }); v.ro.observe(stageHost); sizeIt();
  v.dir = new THREE.Vector3(0.75, -1.1, 0.8);
  const loop = () => { v.raf = requestAnimationFrame(loop); if (v.tween) v.tween(); controls.update(); stage.render(null); };
  loop();
  v.unguard = keyGuard((e, typing) => {
    if (e.key === 'Escape') { closeSteps(); return true; }
    if (typing) return 'pass';
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(e.key)) { go(v.i + 1); return true; }
    if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(e.key)) { go(v.i - 1); return true; }
    if (e.key === 'Home') { go(0); return true; }
    if (e.key === 'End') { go(steps.length - 1); return true; }
    return false;
  });

  // new parts: their own colours plus a yellow outline; earlier parts grey (or in colour if chosen)
  const edgeGroup = new THREE.Group(); stage.scene.add(edgeGroup);
  const edgeMat = new THREE.LineBasicMaterial({ color: 0xffc21a, transparent: true, opacity: 0.9 });
  function edgesOf(m) {
    if (m.userData.edges) return m.userData.edges;
    let g = edgeCache.get(m.geometry); if (!g) { g = new THREE.EdgesGeometry(m.geometry, 40); edgeCache.set(m.geometry, g); }
    const ls = new THREE.LineSegments(g, edgeMat); ls.matrixAutoUpdate = false; ls.matrix.copy(m.matrix); edgeGroup.add(ls);
    m.userData.edges = ls; return ls;
  }
  function lookFor(i, final = false) {
    const s = steps[i]; const shown = new Set(s.shown), fresh = new Set(final ? [] : s.newParts);
    for (const [u, m] of v.meshes) {
      m.visible = final || shown.has(u);
      const isNew = m.visible && fresh.has(u);
      if (m.userData.edges || isNew) edgesOf(m).visible = isNew;
      if (!m.visible) continue;
      m.material = isNew || v.colourEarlier || final ? m.userData.normal : fadedMaterial('grey');
    }
  }
  function frameTo(i, animate) {
    const s = steps[i];
    const box = new THREE.Box3(); for (const u of s.shown) { const m = v.meshes.get(u); if (m) { m.updateMatrixWorld(); box.expandByObject(m); } }
    const fresh = new THREE.Box3(); for (const u of s.newParts) { const m = v.meshes.get(u); if (m) fresh.expandByObject(m); }
    // keep the user's viewing direction; frame the whole assembly so far
    const dir = stage.cam.position.clone().sub(controls.target); if (dir.lengthSq() < 1e-6 || !animate) dir.copy(v.dir);
    const fromP = stage.cam.position.clone(), fromT = controls.target.clone();
    const res = stage.frame(dir, 0.12, box);
    const toP = stage.cam.position.clone(), toT = res.target.clone();
    if (!animate) { controls.target.copy(toT); v.tween = null; return; }
    stage.cam.position.copy(fromP); const t0 = performance.now();
    v.tween = () => {
      const k = Math.min(1, (performance.now() - t0) / 420); const e = 1 - Math.pow(1 - k, 3);
      stage.cam.position.lerpVectors(fromP, toP, e); controls.target.lerpVectors(fromT, toT, e);
      if (k >= 1) v.tween = null;
    };
  }
  function callout(i) {
    const s = steps[i];
    call.innerHTML = '';
    if (s.sub) call.append(el('div', { class: 'steps-sub' }, 'Module: ' + s.sub));
    call.append(el('div', { class: 'steps-num' }, el('b', {}, String(s.n)), el('span', {}, 'of ' + steps.length)));
    call.append(el('div', { class: 'steps-text' }, s.text));
    call.append(el('div', { class: 'steps-plabel' }, 'You need'));
    const list = el('div', { class: 'steps-parts' });
    if (s.unit) list.append(el('div', { class: 'steps-part' }, el('span', { class: 'q' }, '1×'), el('span', { class: 'nm' }, `${s.unit} module (built earlier)`)));
    else for (const g of s.groups) {
      const img = el('img', { alt: '' }); thumbFor(g.type).then((u) => { if (u) img.src = u; });
      list.append(el('div', { class: 'steps-part', title: g.name + (byId.get(g.type)?.partNo ? ' · ' + byId.get(g.type).partNo : '') }, img, el('span', { class: 'q' }, g.qty + '×'),
        el('span', { class: 'nm' }, el('span', { class: 'sw', style: { background: colorHex(g.color) } }), g.name)));
    }
    call.append(list);
  }
  function show(animate = true) {
    const i = v.i; lookFor(i); frameTo(i, animate); callout(i);
    count.textContent = `Step ${i + 1} of ${steps.length}`; slider.value = String(i + 1);
    backBtn.disabled = i === 0; nextBtn.textContent = i === steps.length - 1 ? 'Done' : 'Next ›';
  }
  function go(i) {
    if (i >= steps.length) { closeSteps(); toast('Finished — nice build!', 'ok'); return; }
    v.i = Math.max(0, Math.min(steps.length - 1, i)); show(true); if (v.speak) say(steps[v.i]);
  }
  function toggleSpeak() {
    if (!window.speechSynthesis) { toast('Reading aloud is not supported here', 'warn'); return; }
    v.speak = !v.speak; speakBtn.classList.toggle('steps-on', v.speak);
    if (v.speak) say(steps[v.i]); else window.speechSynthesis.cancel();
  }
  v.go = go; v.show = show; v.lookFor = lookFor; v.frameTo = frameTo;
  show(false);
  canvas.focus();
}
function say(s) {
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(speakText(s)); u.rate = 0.98; window.speechSynthesis.speak(u);
}
function closeSteps() {
  const v = view; if (!v) return; view = null;
  cancelAnimationFrame(v.raf); v.unguard && v.unguard(); v.ro && v.ro.disconnect();
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  v.controls.dispose(); v.stage.dispose(); v.root.remove();
}

// ---------------- printing ----------------
async function thumbs(types) {
  const out = new Map();
  await Promise.all([...new Set(types)].map(async (t) => { try { out.set(t, await Promise.race([thumbFor(t), new Promise((r) => setTimeout(() => r(null), 4000))])); } catch (e) { out.set(t, null); } }));
  return out;
}
const today = () => new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

async function printSteps(v) {
  toast('Preparing the printable instructions…', 'info', 1800);
  const { steps, stage } = v;
  const th = await thumbs(steps.flatMap((s) => s.groups.map((g) => g.type)));
  // render every step at print size with the same look, then put the live view back
  const W = 1200, H = 760;
  const keepI = v.i, keepCol = v.colourEarlier; const camP = stage.cam.position.clone(), camT = v.controls.target.clone();
  const r = stage.r; const prevPR = r.getPixelRatio(); const prevSize = r.getSize(new THREE.Vector2());
  stage.setSize(W, H, 1);
  const imgs = [];
  const all = new THREE.Box3(); for (const m of v.meshes.values()) all.expandByObject(m);
  try {
    for (let i = 0; i < steps.length; i++) {
      v.lookFor(i);
      const box = new THREE.Box3(); for (const u of steps[i].shown) { const m = v.meshes.get(u); if (m) box.expandByObject(m); }
      stage.frame(v.dir, 0.08, box); stage.render('#f4f5f7'); imgs.push(stage.dataURL('image/jpeg', 0.88));
    }
    v.lookFor(steps.length - 1, true); stage.frame(v.dir, 0.06, all); stage.render('#f4f5f7');
    imgs.final = stage.dataURL('image/jpeg', 0.9);
  } finally {
    v.colourEarlier = keepCol; stage.setSize(prevSize.x, prevSize.y, prevPR); v.lookFor(keepI);
    stage.cam.position.copy(camP); v.controls.target.copy(camT); stage.cam.lookAt(camT); stage.cam.aspect = prevSize.x / prevSize.y; stage.cam.updateProjectionMatrix();
  }
  const rows = bom(); const bth = await thumbs(rows.map((r) => r.type));
  const cover = el('div', { class: 'pp-page' },
    el('h1', {}, doc.name), el('div', { class: 'pp-sub' }, `Build instructions · ${steps.length} steps · ${doc.parts.size} parts · ${today()}`),
    el('img', { class: 'pp-img', src: imgs.final }), bomTable(rows, bth));
  const pages = [cover];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    const parts = el('div', { class: 'pp-parts' }, s.unit ? el('div', { class: 'pp-part' }, el('b', {}, '1×'), ` ${s.unit} module`) : s.groups.map((g) => el('div', { class: 'pp-part' }, th.get(g.type) ? el('img', { src: th.get(g.type) }) : null, el('b', {}, g.qty + '×'), el('span', {}, el('span', { class: 'pp-swatch', style: { background: colorHex(g.color) } }), g.name))));
    pages.push(el('div', { class: 'pp-page' },
      el('h2', {}, el('span', { class: 'pp-step' }, String(s.n)), s.sub ? `${s.sub} module — ` : '', s.text),
      el('div', { class: 'pp-sub' }, `Step ${s.n} of ${steps.length}`), parts, el('img', { class: 'pp-img', src: imgs[i], style: { marginTop: '12px' } })));
  }
  printLayout(pages, `${doc.name} — build instructions`);
}

function bomTable(rows, th) {
  return el('table', {},
    el('thead', {}, el('tr', {}, el('th', {}, 'Qty'), el('th', {}, ''), el('th', {}, 'Part'), el('th', {}, 'Part number'), el('th', {}, 'Colour'))),
    el('tbody', {}, rows.map((r) => el('tr', {},
      el('td', { class: 'pp-q' }, r.qty + '×'),
      el('td', {}, th.get(r.type) ? el('img', { src: th.get(r.type) }) : ''),
      el('td', {}, r.name), el('td', {}, r.partNo || '—'),
      el('td', {}, r.colors.map((c) => el('span', { style: { marginRight: '8px', whiteSpace: 'nowrap' } }, el('span', { class: 'pp-swatch', style: { background: colorHex(c) } }), COLOR_NAMES[c] || c)))))));
}

async function printList() {
  const rows = bom();
  if (!rows.length) { toast('The parts list is empty — add some parts first'); return; }
  toast('Preparing the parts list…', 'info', 1500);
  const th = await thumbs(rows.map((r) => r.type));
  const total = rows.reduce((a, r) => a + r.qty, 0);
  const page = el('div', { class: 'pp-page' },
    el('h1', {}, doc.name + ' — parts list'),
    el('div', { class: 'pp-sub' }, `${total} parts · ${rows.length} different kinds · ${today()}`),
    bomTable(rows, th));
  return printLayout([page], `${doc.name} — parts list`);
}

export function init() {
  features.steps = openSteps;
  features.printList = printList;
  features.generateSteps = generateSteps;
  features.__steps = () => view;
}
