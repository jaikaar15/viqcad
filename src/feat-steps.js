// Feature module: steps — build instructions generated from the model, a full-screen instructions viewer with its own
// renderer (the main scene is never modified), read-aloud, print/PDF; plus the printable parts list (features.printList).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { features } from './features.js';
import { doc, isPartVisible } from './doc.js';
import { getDefSync, byId } from './library.js';
import { defaultColorFor } from './viewport.js';
import { connectionGraph, isMale, partConn } from './snap.js';
import { thumbFor } from './thumbs.js';
import { bom } from './ops.js';
import { preload } from './files.js';
import { el, COLOR_NAMES, COLORS, colorHex, HALF } from './util.js';
import { toast } from './ui-core.js';
import { sprocketInfo } from './feat-chain.js';
import { Stage, fadedMaterial, baseWeight, injectStyle, keyGuard, printLayout, numberWord, partName, plural } from './feat-docs-render.js';

// ---------------- step generation ----------------
// The build is worked out from what actually holds each part on:
//  - parts go on only once something already built holds them (a pin, shaft or hub joins them; failing that, they rest
//    against it), so nothing is ever placed in mid-air;
//  - a folder is built as a module on its own only where its parts really hold together; a part (or a piece) of a folder
//    that only fixes onto the rest of the robot is added when the robot gets there instead;
//  - a chain or tank tread is one step: the whole loop, wrapped around its sprockets once all of them are on.
const MAX_PER_STEP = 8;
const CHAIN_LINK = '228-2500-230', TREAD_LINK = '228-2500-231', TREAD_PAD = '228-2500-239';
const LOOP_TYPES = new Set([CHAIN_LINK, TREAD_LINK, TREAD_PAD]);
const TOUCH = 1.0; // mm: boxes this close count as resting against each other
const radialOff = (ln, p) => { const d = p.clone().sub(ln.p0); const t = d.dot(ln.a); return Math.sqrt(Math.max(0, d.lengthSq() - t * t)); };

// Chain / tread loops: links in one plane, each next to the next; traction pads join the tread link they clip onto.
function findLoops(parts) {
  const links = parts.filter((p) => LOOP_TYPES.has(p.type));
  if (!links.length) return [];
  const at = new Map(), axis = new Map();
  for (const p of links) { const M = new THREE.Matrix4().fromArray(p.m); at.set(p.uid, new THREE.Vector3().setFromMatrixPosition(M)); axis.set(p.uid, new THREE.Vector3().setFromMatrixColumn(M, 0).normalize()); }
  const up = new Map(links.map((p) => [p.uid, p.uid]));
  const find = (u) => { while (up.get(u) !== u) { up.set(u, up.get(up.get(u))); u = up.get(u); } return u; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) up.set(a, b); };
  const d = new THREE.Vector3();
  for (const type of [CHAIN_LINK, TREAD_LINK]) {
    const ls = links.filter((p) => p.type === type); if (ls.length < 2) continue;
    // the pitch, from the links themselves: the usual distance to the nearest link in the same plane
    const nn = ls.map((p) => { let best = Infinity; for (const q of ls) { if (q === p) continue; d.subVectors(at.get(q.uid), at.get(p.uid)); if (Math.abs(d.dot(axis.get(p.uid))) < 2) best = Math.min(best, d.length()); } return best; }).filter(Number.isFinite).sort((a, b) => a - b);
    const pitch = nn.length ? nn[nn.length >> 1] : 6.35;
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) {
      d.subVectors(at.get(ls[j].uid), at.get(ls[i].uid));
      if (Math.abs(d.dot(axis.get(ls[i].uid))) < 2 && d.length() <= pitch * 1.7) join(ls[i].uid, ls[j].uid);
    }
  }
  const treads = links.filter((p) => p.type === TREAD_LINK);
  for (const p of links.filter((q) => q.type === TREAD_PAD)) {
    let best = null, bd = 30; for (const t of treads) { const dd = at.get(t.uid).distanceTo(at.get(p.uid)); if (dd < bd) { bd = dd; best = t; } }
    if (best) join(p.uid, best.uid);
  }
  const groups = new Map(); for (const p of links) { const r = find(p.uid); (groups.get(r) || groups.set(r, []).get(r)).push(p.uid); }
  // which sprockets each loop goes round: link bars sit just inside the tooth tips, in the sprocket's plane
  const sprockets = parts.map((p) => (/Sprocket/i.test(byId.get(p.type)?.name || '') ? sprocketInfo(p) : null)).filter(Boolean);
  const v = new THREE.Vector3();
  return [...groups.values()].map((uids, i) => {
    const wraps = new Set();
    for (const s of sprockets) {
      let hits = 0;
      for (const u of uids) {
        if (doc.parts.get(u).type === TREAD_PAD) continue;
        v.subVectors(at.get(u), s.center); const along = v.dot(s.axis); const radial = Math.sqrt(Math.max(0, v.lengthSq() - along * along));
        if (Math.abs(along) < 4 && radial > s.tip - 9 && radial < s.tip + 4 && ++hits >= 2) { wraps.add(s.uid); break; }
      }
    }
    const kind = uids.some((u) => doc.parts.get(u).type === TREAD_LINK) ? 'tread' : 'chain';
    return { id: 'L:' + i, uids, wraps, kind };
  });
}

export function generateSteps() {
  // game elements (balls, bean bags…) aren't part of the robot
  const parts = [...doc.parts.values()].filter((p) => isPartVisible(p) && getDefSync(p.type) && byId.get(p.type)?.cat !== 'Game');
  const inc = new Set(parts.map((p) => p.uid));
  const edges = connectionGraph().filter((e) => inc.has(e.male) && inc.has(e.female));
  const folderOf = (p) => (p.folder && doc.folders.has(p.folder) ? p.folder : null);
  const parentOf = (fid) => { const f = doc.folders.get(fid); return f && f.parent && doc.folders.has(f.parent) ? f.parent : null; };
  const ancestors = (fid) => { const out = []; let f = fid, guard = 0; while (f != null && guard++ < 64) { out.push(f); f = parentOf(f); } return out; };
  const info = new Map(parts.map((p) => {
    const def = getDefSync(p.type); const b = def.box.clone().applyMatrix4(new THREE.Matrix4().fromArray(p.m)); const s = b.getSize(new THREE.Vector3());
    // how good a part is as the first piece of a build: frames (beams, plates, connectors) first, wheels / motors / pins last
    const w = baseWeight(p.type);
    return [p.uid, { box: b, vol: s.x * s.y * s.z * w, svol: s.x * s.y * s.z * (p.type === '228-2540' ? 1 : w), zmin: b.min.z, zc: (b.min.z + b.max.z) / 2, male: def.conn.length > 0 && def.conn.every((c) => isMale(c.t)) }];
  }));

  // atoms: single parts, and whole chain / tread loops (never split up)
  const loops = findLoops(parts);
  const loopOf = new Map(); for (const L of loops) for (const u of L.uids) loopOf.set(u, L);
  const atoms = new Map();
  for (const p of parts) if (!loopOf.has(p.uid)) atoms.set(p.uid, { id: p.uid, uids: [p.uid], folder: folderOf(p), type: p.type, color: p.color ?? defaultColorFor(p.type), loop: null });
  for (const L of loops) {
    const fs = [...L.uids, ...L.wraps].map((u) => folderOf(doc.parts.get(u)));
    // a loop belongs where its links and the sprockets it wraps meet: a module gets it only when all of them are inside
    let common = ancestors(fs[0]); for (const f of fs) { const a = new Set(ancestors(f)); common = common.filter((x) => a.has(x)); }
    atoms.set(L.id, { id: L.id, uids: L.uids, folder: common[0] ?? null, type: null, color: null, loop: L });
  }
  const atomOf = (u) => (loopOf.has(u) ? loopOf.get(u).id : u);
  const adj = new Map([...atoms.keys()].map((k) => [k, new Set()]));
  const link = (a, b) => { if (a !== b && adj.has(a) && adj.has(b)) { adj.get(a).add(b); adj.get(b).add(a); } };
  for (const e of edges) link(atomOf(e.male), atomOf(e.female));
  for (const L of loops) for (const s of L.wraps) link(L.id, atomOf(s));
  // gears, collars, spools, wheels… held anywhere along a shaft (the pin-by-pin graph only sees them at the shaft's slots)
  const lines = [];
  for (const p of parts) {
    for (const c of partConn(p)) {
      if (c.t !== 'S') continue;
      let ln = lines.find((l) => l.uid === p.uid && Math.abs(l.a.dot(c.a)) > 0.995 && radialOff(l, c.p) < 0.6);
      if (!ln) { ln = { uid: p.uid, p0: c.p.clone(), a: c.a.clone().normalize(), lo: 0, hi: 0 }; lines.push(ln); }
      const t = c.p.clone().sub(ln.p0).dot(ln.a); ln.lo = Math.min(ln.lo, t); ln.hi = Math.max(ln.hi, t);
    }
  }
  if (lines.length) for (const p of parts) {
    for (const c of partConn(p)) {
      if (c.t !== 'A' && c.t !== 'H') continue;
      for (const ln of lines) {
        if (ln.uid === p.uid || Math.abs(ln.a.dot(c.a)) < 0.995 || radialOff(ln, c.p) > 0.8) continue;
        const t = c.p.clone().sub(ln.p0).dot(ln.a);
        if (t >= ln.lo - HALF && t <= ln.hi + HALF) link(atomOf(p.uid), atomOf(ln.uid));
      }
    }
  }
  // a part held by nothing at all (a pump on a plate, a part whose pins aren't in the model) goes on with what it rests against
  const atomBoxes = (a) => a.uids.map((u) => info.get(u).box);
  for (const a of atoms.values()) {
    if (a.loop || adj.get(a.id).size) continue;
    const mine = atomBoxes(a).map((b) => b.clone().expandByScalar(TOUCH));
    for (const o of atoms.values()) if (o !== a && atomBoxes(o).some((b) => mine.some((m) => m.intersectsBox(b)))) link(a.id, o.id);
  }
  const weight = (a) => (a.loop ? 1 : a.uids.length);

  // folders → modules: each piece of a folder that holds together and is big enough is built on its own
  const under = (fid) => [...atoms.values()].filter((a) => a.folder != null && ancestors(a.folder).includes(fid));
  const components = (set) => {
    const left = new Set(set.map((a) => a.id)); const out = [];
    while (left.size) {
      const s = left.values().next().value; left.delete(s); const comp = [s]; const q = [s];
      while (q.length) { const u = q.pop(); for (const v of adj.get(u)) if (left.has(v)) { left.delete(v); comp.push(v); q.push(v); } }
      out.push(comp.map((id) => atoms.get(id)));
    }
    return out;
  };
  const pieces = []; const pieceAt = new Map(); // folder → [piece]
  for (const f of doc.folders.values()) {
    const mine = under(f.uid); if (!mine.length) continue;
    const total = mine.reduce((n, a) => n + weight(a), 0);
    const comps = components(mine).map((c) => ({ atoms: c, w: c.reduce((n, a) => n + weight(a), 0), hasPart: c.some((a) => !a.loop) }))
      .filter((c) => c.hasPart && c.w >= 2 && (c.w === total || c.w >= Math.max(4, total * 0.15))).sort((a, b) => b.w - a.w);
    const list = comps.map((c, k) => ({ id: 'P:' + f.uid + ':' + k, folder: f.uid, name: comps.length > 1 ? `${f.name.trim()} (piece ${k + 1})` : f.name.trim(), atoms: new Set(c.atoms.map((a) => a.id)), owner: undefined }));
    pieces.push(...list); pieceAt.set(f.uid, list);
  }
  // where each atom / piece is built: in the innermost module that holds it, else in the robot itself (null)
  const ownerFrom = (fid, atomId) => { for (const f of ancestors(fid)) for (const pc of pieceAt.get(f) || []) if (pc.atoms.has(atomId)) return pc; return null; };
  const atomOwner = new Map(); for (const a of atoms.values()) atomOwner.set(a.id, a.folder == null ? null : ownerFrom(a.folder, a.id));
  for (const pc of pieces) { const first = pc.atoms.values().next().value; pc.owner = ownerFrom(parentOf(pc.folder), first); }
  // the node an atom counts as at a given level (the module it's inside, or itself), or undefined when it's elsewhere
  const nodeAt = (atomId, level) => { let o = atomOwner.get(atomId); if (o === level) return atomId; while (o) { if (o.owner === level) return o.id; o = o.owner; } return undefined; };

  const steps = [];
  const folderOrder = [...doc.folders.keys()];
  function build(level) {
    // sub-assemblies first, in folder order
    const kids = pieces.filter((pc) => pc.owner === level).sort((a, b) => folderOrder.indexOf(a.folder) - folderOrder.indexOf(b.folder) || a.id.localeCompare(b.id));
    for (const pc of kids) build(pc);
    const nodes = new Map();
    for (const a of atoms.values()) {
      const id = nodeAt(a.id, level); if (id === undefined) continue;
      let n = nodes.get(id);
      if (!n) { const pc = id === a.id ? null : pieces.find((x) => x.id === id); n = { id, uids: [], unit: pc ? pc.name : null, loop: pc ? null : a.loop, type: pc ? null : a.type, color: pc ? null : a.color, vol: 0, zmin: Infinity, male: false }; nodes.set(id, n); }
      n.uids.push(...a.uids);
      for (const u of a.uids) { const inf = info.get(u); n.vol += inf.vol; n.svol = (n.svol || 0) + inf.svol; n.zmin = Math.min(n.zmin, inf.zmin); n.zsum = (n.zsum || 0) + inf.zc; }
      n.male = !n.unit && !n.loop && info.get(a.uids[0]).male;
    }
    if (!nodes.size) return;
    const nadj = new Map([...nodes.keys()].map((k) => [k, new Set()]));
    for (const [a, set] of adj) { const na = nodeAt(a, level); if (na === undefined) continue; for (const b of set) { const nb = nodeAt(b, level); if (nb !== undefined && nb !== na) { nadj.get(na).add(nb); nadj.get(nb).add(na); } } }
    // a loop goes on once every sprocket it wraps is on
    const needs = new Map(); for (const n of nodes.values()) if (n.loop) needs.set(n.id, new Set([...n.loop.wraps].map((s) => nodeAt(atomOf(s), level)).filter((x) => x !== undefined)));
    const all = [...nodes.values()];
    const baseScore = (n) => (n.loop ? -1e12 : 0) + (n.male ? n.svol * 0.01 : n.svol);
    const remaining = new Set(nodes.keys()); const placed = new Set(); const shown = [];
    const dist = new Map();
    const bfs = (seed) => { const q = [seed]; if (!dist.has(seed)) dist.set(seed, 0); while (q.length) { const u = q.shift(); for (const v of nadj.get(u)) if (!dist.has(v)) { dist.set(v, dist.get(u) + 1); q.push(v); } } };
    const sub = level ? level.name : null;
    const push = (list, opts = {}) => {
      for (const n of list) { remaining.delete(n.id); placed.add(n.id); shown.push(...n.uids); }
      const L = list[0].loop;
      steps.push({ sub, newParts: list.flatMap((n) => n.uids), shown: shown.slice(), unit: list[0].unit, first: !!opts.first, seed: !!opts.seed, rests: !!opts.rests,
        loop: L ? { kind: L.kind, wraps: [...L.wraps] } : null });
    };
    const ready = (id) => !needs.has(id) || [...needs.get(id)].every((x) => placed.has(x));
    const placedBoxes = () => shown.map((u) => info.get(u).box);
    const touching = (n, boxes) => n.uids.some((u) => { const b = info.get(u).box.clone().expandByScalar(TOUCH); return boxes.some((c) => b.intersectsBox(c)); });
    let firstStep = true;
    while (remaining.size) {
      const frontier = [...remaining].filter((id) => ready(id) && [...nadj.get(id)].some((v) => placed.has(v))).map((id) => nodes.get(id));
      if (!frontier.length) {
        const rest = all.filter((n) => remaining.has(n.id) && ready(n.id));
        const pool = rest.length ? rest : all.filter((n) => remaining.has(n.id));
        if (placed.size) {
          // nothing pinned on is left: next, something that rests against what's built
          const boxes = placedBoxes();
          const lean = pool.filter((n) => touching(n, boxes)).sort((a, b) => baseScore(b) - baseScore(a))[0];
          if (lean) { bfs(lean.id); push([lean], { rests: true }); continue; }
        }
        // start (or, for a separate piece, start again) from the base: the lowest of the big pieces (the chassis, on its
        // wheels), so the build grows up from the ground
        // (modules are sized by how many parts they have: a big plastic sheet shouldn't make a basket look like a chassis)
        const units = pool.filter((n) => n.unit);
        const size = (n) => (n.unit ? n.uids.length : baseScore(n));
        let cands = units.length ? units : pool;
        // single parts: start from the frame (beams, plates, connectors, the brain), not a motor or a wheel
        if (!units.length) { const frame = pool.filter((n) => n.type && (n.type === '228-2540' || /Beams|Plates|Connectors/.test(byId.get(n.type)?.cat || ''))); if (frame.length) cands = frame; }
        const big = Math.max(...cands.map(size));
        const bigOnes = cands.filter((n) => size(n) >= big * 0.25); if (bigOnes.length) cands = bigOnes;
        // among modules, the chassis is the one with the wheels on
        const wheeled = cands.filter((n) => n.unit && n.uids.some((u) => byId.get(doc.parts.get(u).type)?.cat === 'Wheels'));
        if (wheeled.length) cands = wheeled;
        const seed = cands.sort((a, b) => { const za = a.zsum / a.uids.length, zb = b.zsum / b.uids.length; return za - zb > 2 ? 1 : zb - za > 2 ? -1 : baseScore(b) - baseScore(a); })[0];
        bfs(seed.id);
        push([seed], { first: firstStep, seed: true }); firstStep = false; continue;
      }
      // a chain goes on as soon as its sprockets are on, before anything else can close it in
      frontier.sort((a, b) => !!b.loop - !!a.loop || (dist.get(a.id) ?? 99) - (dist.get(b.id) ?? 99) || a.zmin - b.zmin || a.id.localeCompare(b.id));
      const primary = frontier[0];
      if (primary.unit || primary.loop) { push([primary]); continue; }
      const take = frontier.filter((n) => !n.unit && !n.loop && n.type === primary.type).slice(0, MAX_PER_STEP);
      if (take.length < 4) {
        const second = frontier.find((n) => !n.unit && !n.loop && n.type !== primary.type);
        if (second) for (const n of frontier) if (!n.unit && !n.loop && n.type === second.type && take.length < MAX_PER_STEP) take.push(n);
      }
      push(take);
    }
  }
  build(null);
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
function colorWord(c) {
  if (COLOR_NAMES[c]) return COLOR_NAMES[c].toLowerCase();
  const h = colorHex(c); if (!/^#[0-9a-f]{6}$/i.test(h)) return '';
  const rgb = (x) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16));
  const [r, g, b] = rgb(h); let best = '', bd = Infinity;
  for (const [k, v] of Object.entries(COLORS)) { if (k === 'steel' || k === 'rubber' || k === 'clear') continue; const [R, G, B] = rgb(v); const d = (r - R) ** 2 + (g - G) ** 2 + (b - B) ** 2; if (d < bd) { bd = d; best = k; } }
  return best ? COLOR_NAMES[best].toLowerCase() : '';
}
function listWords(groups) {
  // parts that differ only in colour get their colour said, so the list never reads "one X, one X"
  const merged = [];
  for (const g of groups) {
    const name = g.name.replace(/^VEX IQ /, ''), cw = colorWord(g.color);
    const m = merged.find((x) => x.name === name && x.cw === cw); if (m) m.qty += g.qty; else merged.push({ name, cw, qty: g.qty });
  }
  const words = merged.map((g) => { const c = merged.filter((x) => x.name === g.name).length > 1 ? g.cw : ''; return `${numberWord(g.qty)} ${c ? c + ' ' : ''}${plural(g.name, g.qty)}`; });
  return words.length <= 1 ? words.join('') : words.slice(0, -1).join(', ') + ' and ' + words[words.length - 1];
}
function aroundWords(uids) {
  const gs = groupParts(uids).map((g) => ({ ...g, name: g.name.replace(/^VEX IQ /, '') }));
  const w = gs.map((g) => (g.qty === 1 ? `the ${g.name}` : `the ${numberWord(g.qty)} ${plural(g.name, g.qty)}`));
  return w.length <= 1 ? w.join('') : w.slice(0, -1).join(', ') + ' and ' + w[w.length - 1];
}
function describe(s) {
  const np = `${s.newParts.length} part${s.newParts.length === 1 ? '' : 's'}`;
  if (s.unit) return s.first ? `Start with the ${s.unit} module (${np}).` : s.seed ? `Add the ${s.unit} module (${np}).` : `Attach the ${s.unit} module (${np}).`;
  const lead = s.first && s.sub ? `Build the ${s.sub} module. ` : '';
  if (s.loop) {
    const types = s.newParts.map((u) => doc.parts.get(u)?.type);
    const links = types.filter((t) => t !== TREAD_PAD).length, pads = types.length - links;
    const what = s.loop.kind === 'tread' ? `${numberWord(links)} tank tread links${pads ? ` (with ${numberWord(pads)} traction links clipped on)` : ''}` : `${numberWord(links)} chain links`;
    const round = s.loop.wraps.length ? ` and wrap it around ${aroundWords(s.loop.wraps)}` : '';
    return `${lead}${s.first ? 'Start by joining' : 'Join'} ${what} into a loop${round}.`;
  }
  const w = listWords(s.groups);
  if (s.first) return lead + `Start with ${w}.`;
  if (s.seed) return `Build a separate piece: start with ${w}.`;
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
  const total = el('div', { class: 'steps-done' }, `${steps[steps.length - 1].shown.length} parts · ${steps.length} steps`); stageHost.append(total);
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
  const rows = bom().filter((r) => r.cat !== 'Game'); const bth = await thumbs(rows.map((r) => r.type));
  const cover = el('div', { class: 'pp-page' },
    el('h1', {}, doc.name), el('div', { class: 'pp-sub' }, `Build instructions · ${steps.length} steps · ${steps[steps.length - 1].shown.length} parts · ${today()}`),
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
