// Claude co-designer: a chat panel plus the CAD tools Claude calls through the local bridge (bridge/claude-bridge.mjs).
// The bridge runs the Claude Code CLI with the user's own Claude subscription and serves these tools to it over MCP; each
// tool call arrives here as an event, runs on the model (one undoable step per change) and its result goes back.
import * as THREE from 'three';
import { doc, checkpoint, addPart, removeParts, emit, undo, addFolder, isPartLocked } from './doc.js';
import { vp, syncScene, fitView } from './viewport.js';
import { catalog, byId, loadDef, getDefSync, searchParts } from './library.js';
import { select, selectedParts } from './interact.js';
import { partConn, connectionGraph, findOverlaps, fitMode, radiusOk, SLOT, rotationCandidates } from './snap.js';
import { features } from './features.js';
import { el, COLORS, COLOR_NAMES, quatAngle } from './util.js';
import { toast } from './ui-core.js';
import { checkData } from './feat-check.js';
import { motionReport } from './feat-run.js';
import { airCheck } from './feat-pneumatics.js';
import { renderPicture } from './feat-picture.js';

const KIND = { H: 'round hole', A: 'square hole', P: 'pin end', S: 'shaft end', W: 'hub rim', T: 'tire bore', Q: 'air port' };
const r1 = (v) => Math.round(v * 10) / 10;
const v3 = (v) => [r1(v.x), r1(v.y), r1(v.z)];
const nameOf = (p) => byId.get(p.type)?.name || p.type;
const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t) }] });
const fail = (t) => ({ content: [{ type: 'text', text: t }], isError: true });
const M4 = () => new THREE.Matrix4();

// ---------------------------------------------------------------------------------------------------------------------
// helpers on the model
// ---------------------------------------------------------------------------------------------------------------------
function colorOf(c) {
  if (!c) return null;
  const s = String(c).trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  const alias = { grey: 'lightgrey', gray: 'lightgrey', lightgray: 'lightgrey', darkgray: 'darkgrey', silver: 'steel' };
  const k = alias[s] || s;
  if (COLORS[k]) return k;
  throw new Error(`Unknown colour "${c}". Use a hex like #d6262b or one of: ${Object.keys(COLORS).join(', ')}.`);
}
function folderByName(name) {
  if (!name) return null;
  for (const f of doc.folders.values()) if (f.name.toLowerCase() === String(name).toLowerCase()) return f.uid;
  return addFolder(String(name)).uid;
}
const folderName = (fid) => (fid && doc.folders.get(fid)?.name) || null;
function partBox(p) {
  const def = getDefSync(p.type); if (!def) return null;
  return def.box.clone().applyMatrix4(M4().fromArray(p.m));
}
function pose(p) {
  const pos = new THREE.Vector3(), q = new THREE.Quaternion(); M4().fromArray(p.m).decompose(pos, q, new THREE.Vector3());
  const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
  return { position: v3(pos), rotation_deg: [e.x, e.y, e.z].map((a) => Math.round(THREE.MathUtils.radToDeg(a) * 10) / 10) };
}
function edgesByPart(edges = connectionGraph()) {
  const m = new Map();
  for (const e of edges) {
    (m.get(e.male) || m.set(e.male, []).get(e.male)).push({ uid: e.female, how: `its ${KIND[e.mt]} #${e.mi} is in ${KIND[e.ft]} #${e.fi} of` });
    (m.get(e.female) || m.set(e.female, []).get(e.female)).push({ uid: e.male, how: `its ${KIND[e.ft]} #${e.fi} holds ${KIND[e.mt]} #${e.mi} of` });
  }
  return m;
}
function connectionsOf(uid, byPart) {
  return (byPart.get(uid) || []).map((c) => `${c.how} ${c.uid} (${nameOf(doc.parts.get(c.uid))})`);
}
function connSummary(def) {
  const n = {}; for (const c of def.conn) n[c.t] = (n[c.t] || 0) + 1;
  return Object.entries(n).map(([t, k]) => `${k} ${KIND[t]}${k > 1 ? 's' : ''}`).join(', ') || 'no connectors';
}
function mustPart(uid) {
  const p = doc.parts.get(uid); if (!p) throw new Error(`There is no part ${uid} in the model (get_model lists them).`);
  return p;
}
function mustUnlocked(ps) {
  const locked = ps.filter((p) => isPartLocked(p));
  if (locked.length) throw new Error(`These parts are locked by the user: ${locked.map((p) => p.uid).join(', ')}.`);
}
const edited = (label) => { syncScene(); emit('edit'); return label; };

// ---------------------------------------------------------------------------------------------------------------------
// tools
// ---------------------------------------------------------------------------------------------------------------------
const tools = {
  get_model({ folder } = {}) {
    let parts = [...doc.parts.values()];
    if (folder) { const f = [...doc.folders.values()].find((x) => x.name.toLowerCase() === folder.toLowerCase()); parts = parts.filter((p) => f && p.folder === f.uid); }
    const byPart = edgesByPart();
    const all = new THREE.Box3();
    const list = parts.slice(0, 400).map((p) => {
      const b = partBox(p); if (b) all.union(b);
      return { uid: p.uid, part_id: p.type, name: nameOf(p), color: p.color || 'default', folder: folderName(p.folder), ...pose(p),
        box_mm: b ? { min: v3(b.min), max: v3(b.max) } : null, connected: connectionsOf(p.uid, byPart), locked: isPartLocked(p) || undefined, hidden: p.hidden || undefined };
    });
    const ov = doc.parts.size ? checkData('overlap') : null;
    return text({
      name: doc.name, part_count: doc.parts.size, shown: list.length,
      folders: [...doc.folders.values()].map((f) => f.name),
      model_box_mm: all.isEmpty() ? null : { min: v3(all.min), max: v3(all.max) },
      selected_by_user: [...vp.selected],
      overlaps: ov ? ov.rows.map((r) => r.text) : [],
      parts: list,
    });
  },

  async search_parts({ query, category, limit = 20 }) {
    let res = searchParts(query || '', category);
    if (!res.length) {
      // fall back to "most words matched"
      const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
      res = catalog.filter((p) => !p.hidden && (!category || p.cat === category))
        .map((p) => ({ p, n: terms.filter((t) => (p.name + ' ' + p.partNo + ' ' + p.cat).toLowerCase().includes(t)).length }))
        .filter((x) => x.n > 0).sort((a, b) => b.n - a.n).map((x) => x.p);
    }
    res = res.slice(0, Math.min(60, limit));
    const out = [];
    for (const p of res) {
      let conn = null; try { conn = connSummary(await loadDef(p.id)); } catch { /* still list it */ }
      out.push({ part_id: p.id, name: p.name, category: p.cat, size_mm: p.size, connectors: conn });
    }
    return text(out.length ? out : `Nothing matched "${query}". Try fewer or different words (e.g. "beam", "gear 36", "pin").`);
  },

  async part_info({ part_id }) {
    if (!byId.has(part_id)) return fail(`Unknown part_id ${part_id}. Use search_parts.`);
    const def = await loadDef(part_id); const e = byId.get(part_id);
    return text({
      part_id, name: e.name, category: e.cat, size_mm: e.size, box_local_mm: { min: v3(def.box.min), max: v3(def.box.max) }, centre_local: v3(def.center),
      connectors: def.conn.map((c, i) => ({ index: i, kind: c.t, meaning: KIND[c.t], position: v3(c.pv), axis: v3(c.av), ...(c.r ? { radius: r1(c.r) } : {}) })),
    });
  },

  list_connectors({ uid, kinds, free_only }) {
    const p = mustPart(uid);
    const used = new Set();
    for (const e of connectionGraph()) { if (e.male === uid) used.add(e.mi); if (e.female === uid) used.add(e.fi); }
    const list = partConn(p).map((c, k) => ({ index: c.i ?? k, kind: c.t, meaning: KIND[c.t], position: v3(c.p), axis: v3(c.a), in_use: used.has(c.i ?? k) }))
      .filter((c) => (!kinds || !kinds.length || kinds.includes(c.kind)) && (!free_only || !c.in_use));
    return text({ uid, name: nameOf(p), connectors: list });
  },

  async attach_part(a) {
    if (!byId.has(a.part_id)) return fail(`Unknown part_id ${a.part_id}. Use search_parts.`);
    const def = await loadDef(a.part_id);
    const tp = mustPart(a.to_uid); const tdef = getDefSync(tp.type);
    const tconns = partConn(tp); const tc = tconns.find((c) => c.i === a.to_connector) || tconns[a.to_connector];
    if (!tc) return fail(`${a.to_uid} (${nameOf(tp)}) has no connector #${a.to_connector}; it has ${tconns.length} (list_connectors).`);
    const tc0 = tdef.conn[tc.i ?? a.to_connector];
    // which of the new part's connectors can plug into it
    let movers = def.conn.map((c, i) => ({ c, i })).filter(({ c }) => fitMode(c.t, tc.t) && radiusOk(c, tc0));
    if (a.using_connector != null) {
      const c = def.conn[a.using_connector];
      if (!c) return fail(`${byId.get(a.part_id).name} has no connector #${a.using_connector} (part_info lists them).`);
      if (!movers.some((m) => m.i === a.using_connector)) return fail(`Its connector #${a.using_connector} is a ${KIND[c.t]}; that does not fit a ${KIND[tc.t]}. It fits: ${movers.map((m) => '#' + m.i + ' ' + KIND[m.c.t]).join(', ') || 'none of its connectors'}.`);
      movers = movers.filter((m) => m.i === a.using_connector);
    } else movers.sort((x, y) => x.c.pv.distanceTo(def.center) - y.c.pv.distanceTo(def.center));
    if (!movers.length) return fail(`No connector of ${byId.get(a.part_id).name} fits a ${KIND[tc.t]}. (${KIND[tc.t]}s take: ${tc.t === 'H' ? 'pins, shafts, or other holes face to face' : tc.t === 'A' ? 'shafts, or holes face to face' : tc.t === 'P' || tc.t === 'S' ? 'holes' : tc.t === 'W' ? 'tires' : tc.t === 'T' ? 'hubs' : 'tubing only'}.)`);
    // a hole holds one pin or shaft: refuse to push a second one into it
    if (movers.some((m) => m.c.t === 'P' || m.c.t === 'S') && (tc.t === 'H' || tc.t === 'A')) {
      const taken = connectionGraph().find((e) => e.female === tp.uid && e.fi === tc.i && (e.mt === 'P' || e.mt === 'S'));
      if (taken) return fail(`${KIND[tc.t]} #${tc.i} of ${tp.uid} (${nameOf(tp)}) already has ${nameOf(doc.parts.get(taken.male))} ${taken.male} in it. Pick a free one (list_connectors with free_only).`);
    }
    const Rt = new THREE.Quaternion(); M4().fromArray(tp.m).decompose(new THREE.Vector3(), Rt, new THREE.Vector3());
    const RtInv = Rt.clone().invert();
    // square shafts in square holes only go in at quarter turns
    const onGrid = (R) => { const e = new THREE.Matrix4().makeRotationFromQuaternion(RtInv.clone().multiply(R)).elements; return [0, 1, 2, 4, 5, 6, 8, 9, 10].every((k) => Math.abs(e[k]) < 0.01 || Math.abs(Math.abs(e[k]) - 1) < 0.01); };
    const tCentre = partBox(tp).getCenter(new THREE.Vector3());
    const out = [];
    // Try the part's fitting connectors nearest its middle first, and keep going until one goes in without a collision:
    // e.g. a motor shaft only fits the motor's socket by the slot next to its tip (the rest of it would be inside the motor)
    let tests = 0;
    for (const { c: m, i: mi } of movers) {
      if (tests > 900) break;
      const mode = fitMode(m.t, tc.t);
      const offAbs = mode === 's' ? ((tc0.th || SLOT) + (m.th || SLOT)) / 2 : 0;
      const mine = [];
      for (const flip of [1, -1]) {
        const D = tc.a.clone().multiplyScalar(flip);
        const square = (m.t === 'S' && tc.t === 'A') || (m.t === 'A' && tc.t === 'S');
        for (const R of rotationCandidates(Rt, m.av, D)) {
          if (square && !onGrid(R)) continue;
          for (const off of offAbs ? [offAbs, -offAbs] : [0]) {
            const pos = tc.p.clone().addScaledVector(tc.a, off + (a.slide_mm || 0)).sub(m.pv.clone().applyQuaternion(R));
            if (mine.some((o) => o.pos.distanceTo(pos) < 0.05 && quatAngle(o.R, R) < 0.01)) continue;
            const M = new THREE.Matrix4().compose(pos, R, new THREE.Vector3(1, 1, 1));
            const centre = def.center.clone().applyMatrix4(M);
            mine.push({ M, R, pos, mi, outward: centre.distanceTo(tCentre), align: quatAngle(R, Rt) });
          }
        }
      }
      let ok = false;
      for (const o of mine) {
        // the same placement reached through another connector (symmetric parts) is not a new option
        if (out.some((q) => q.pos.distanceTo(o.pos) < 0.05 && quatAngle(q.R, o.R) < 0.01)) continue;
        o.hit = findOverlaps(def, o.M, null); tests++;
        if (!o.hit.length) ok = true;
        out.push(o);
      }
      if (ok && a.using_connector == null) break;
    }
    const sorted = out.sort((x, y) => (x.hit.length > 0) - (y.hit.length > 0) || (x.align * 25 - x.outward) - (y.align * 25 - y.outward));
    const free = sorted.filter((o) => !o.hit.length);
    const pool = a.allow_overlap ? sorted : free;
    if (!pool.length) {
      const blockers = [...new Set(sorted.flatMap((o) => o.hit))].slice(0, 6).map((u) => `${u} (${nameOf(doc.parts.get(u))})`);
      return fail(`Every way of fitting it there overlaps another part (${blockers.join(', ')}). Try another connector, slide_mm, or allow_overlap.`);
    }
    const k = Math.min(a.orientation || 0, pool.length - 1);
    const pick = pool[k];
    let color = null, folder = null;
    try { color = colorOf(a.color); folder = folderByName(a.folder); } catch (e) { return fail(e.message); }
    checkpoint('Claude: add ' + byId.get(a.part_id).name);
    const p = addPart(a.part_id, pick.M, { color, folder });
    edited();
    const byPart = edgesByPart();
    return text({
      added: p.uid, name: nameOf(p), ...pose(p), used_connector: pick.mi, orientation: k, orientations_available: pool.length,
      connected: connectionsOf(p.uid, byPart), overlaps: pick.hit.map((u) => `${u} (${nameOf(doc.parts.get(u))})`),
    });
  },

  async add_part(a) {
    if (!byId.has(a.part_id)) return fail(`Unknown part_id ${a.part_id}. Use search_parts.`);
    const def = await loadDef(a.part_id);
    const r = (a.rotation_deg || [0, 0, 0]).map((d) => THREE.MathUtils.degToRad(d || 0));
    const M = new THREE.Matrix4().compose(new THREE.Vector3(...(a.position || [0, 0, 0])), new THREE.Quaternion().setFromEuler(new THREE.Euler(r[0], r[1], r[2], 'XYZ')), new THREE.Vector3(1, 1, 1));
    const hit = findOverlaps(def, M, null);
    if (hit.length && !a.allow_overlap) return fail(`That spot overlaps ${hit.map((u) => `${u} (${nameOf(doc.parts.get(u))})`).join(', ')}. Pick another position, or attach_part to connect it.`);
    let color = null, folder = null;
    try { color = colorOf(a.color); folder = folderByName(a.folder); } catch (e) { return fail(e.message); }
    checkpoint('Claude: add ' + byId.get(a.part_id).name);
    const p = addPart(a.part_id, M, { color, folder });
    edited();
    return text({ added: p.uid, name: nameOf(p), ...pose(p), connected: connectionsOf(p.uid, edgesByPart()), overlaps: hit });
  },

  move_parts({ uids, offset }) {
    const ps = uids.map(mustPart); mustUnlocked(ps);
    const T = new THREE.Matrix4().makeTranslation(...offset);
    checkpoint('Claude: move');
    for (const p of ps) p.m = T.clone().multiply(M4().fromArray(p.m)).toArray();
    edited();
    return text({ moved: uids.length, parts: ps.map((p) => ({ uid: p.uid, ...pose(p) })) });
  },

  rotate_parts({ uids, degrees, axis, pivot, about_connector }) {
    const ps = uids.map(mustPart); mustUnlocked(ps);
    let ax, pv;
    if (about_connector) {
      const c = partConn(mustPart(about_connector.uid)).find((x) => x.i === about_connector.connector);
      if (!c) return fail(`No connector #${about_connector.connector} on ${about_connector.uid}.`);
      ax = c.a.clone(); pv = c.p.clone();
    } else {
      ax = new THREE.Vector3(...(axis || [0, 0, 1]));
      if (ax.lengthSq() < 1e-9) return fail('The axis is zero.');
      if (pivot) pv = new THREE.Vector3(...pivot);
      else { const b = new THREE.Box3(); for (const p of ps) { const pb = partBox(p); if (pb) b.union(pb); } pv = b.getCenter(new THREE.Vector3()); }
    }
    const R = new THREE.Matrix4().makeTranslation(pv.x, pv.y, pv.z).multiply(new THREE.Matrix4().makeRotationAxis(ax.normalize(), THREE.MathUtils.degToRad(degrees))).multiply(new THREE.Matrix4().makeTranslation(-pv.x, -pv.y, -pv.z));
    checkpoint('Claude: turn');
    for (const p of ps) p.m = R.clone().multiply(M4().fromArray(p.m)).toArray();
    edited();
    return text({ turned: uids.length, degrees, axis: v3(ax), pivot: v3(pv), parts: ps.map((p) => ({ uid: p.uid, ...pose(p) })) });
  },

  delete_parts({ uids }) {
    const ps = uids.map(mustPart); mustUnlocked(ps);
    checkpoint('Claude: delete'); removeParts(uids); for (const u of uids) vp.selected.delete(u); edited();
    return text({ deleted: uids });
  },

  set_color({ uids, color }) {
    const ps = uids.map(mustPart); let c; try { c = colorOf(color); } catch (e) { return fail(e.message); }
    checkpoint('Claude: colour'); for (const p of ps) p.color = c; edited();
    return text({ recoloured: uids.length, color: COLOR_NAMES[c] || c });
  },

  group_parts({ uids, folder }) {
    const ps = uids.map(mustPart);
    checkpoint('Claude: group'); const f = folderByName(folder); for (const p of ps) p.folder = f; edited();
    return text({ folder, parts: uids.length });
  },

  select_parts({ uids, frame = true }) {
    const ok = uids.filter((u) => doc.parts.has(u));
    select(ok);
    if (frame && ok.length) fitView(new Set(ok));
    return text({ selected: ok });
  },

  async run_check({ kind }) {
    if (kind === 'air') {
      const r = airCheck();
      if (!r.parts) return text('There are no pneumatic parts in the model.');
      return text({ ok: r.ok, errors: r.errors, warnings: r.warnings, cylinders: r.cylinders, tubes: r.tubes, issues: r.issues.map((i) => ({ level: i.sev, text: i.text, parts: i.parts })) });
    }
    if (kind === 'motion') return text(motionReport());
    const r = checkData(kind); if (!r) return fail('Unknown check ' + kind);
    return text({ summary: r.summary?.text, findings: r.rows.map((x) => ({ level: x.level, text: x.text, detail: x.sub && String(x.sub).replace(/ ?The yellow dot in the view marks it\.?/, ''), parts: x.parts?.length ? x.parts : undefined })), details: r.extra });
  },

  async look({ angle = 'iso', highlight = [] } = {}) {
    if (!doc.parts.size) return text('The model is empty.');
    const restore = [];
    for (const u of highlight || []) { const p = doc.parts.get(u); if (p) { restore.push([p, p.color]); p.color = 'yellow'; } }
    if (restore.length) syncScene();
    let cv;
    try {
      cv = renderPicture({ angle, size: 'custom', w: 960, h: 720, bg: 'dark', light: 'studio', style: 'realistic', fit: true, margin: 'normal', grid: true }, 960, 720);
    } finally { for (const [p, c] of restore) p.color = c; if (restore.length) syncScene(); }
    const data = cv.toDataURL('image/jpeg', 0.85).split(',')[1];
    return { content: [{ type: 'image', data, mimeType: 'image/jpeg' }, { type: 'text', text: `${angle} view of ${doc.parts.size} parts${restore.length ? '; highlighted parts are yellow' : ''}.` }] };
  },

  ask_user({ question, options = [] }) { return askUser(question, options).then((ans) => text(ans == null ? 'The user did not answer (they closed the question).' : `The user answered: ${ans}`)); },

  undo({ steps = 1 } = {}) {
    const done = [];
    for (let i = 0; i < steps; i++) { const l = undo(); if (!l) break; done.push(l); }
    syncScene(); select([...vp.selected].filter((u) => doc.parts.has(u)));
    return text(done.length ? { undone: done } : 'Nothing to undo.');
  },
};

// a short human label for the activity chip in the chat
function describe(name, a, r) {
  const res = (() => { try { return JSON.parse(r?.content?.find((c) => c.type === 'text')?.text || '{}'); } catch { return {}; } })();
  switch (name) {
    case 'get_model': return 'Looked at the model';
    case 'search_parts': return `Searched parts: “${a.query}”`;
    case 'part_info': return `Read ${byId.get(a.part_id)?.name || a.part_id}`;
    case 'list_connectors': return `Checked the holes of ${nameOf(doc.parts.get(a.uid) || { type: a.uid })}`;
    case 'attach_part': case 'add_part': return `Added ${byId.get(a.part_id)?.name || a.part_id}`;
    case 'move_parts': return `Moved ${a.uids.length} part${a.uids.length > 1 ? 's' : ''}`;
    case 'rotate_parts': return `Turned ${a.uids.length} part${a.uids.length > 1 ? 's' : ''} ${a.degrees}°`;
    case 'delete_parts': return `Removed ${a.uids.length} part${a.uids.length > 1 ? 's' : ''}`;
    case 'set_color': return `Coloured ${a.uids.length} part${a.uids.length > 1 ? 's' : ''} ${a.color}`;
    case 'group_parts': return `Grouped into “${a.folder}”`;
    case 'select_parts': return a.uids.length ? `Pointed at ${a.uids.length} part${a.uids.length > 1 ? 's' : ''}` : 'Cleared the selection';
    case 'run_check': return `Ran the ${a.kind} check`;
    case 'look': return `Took a look (${a.angle || 'iso'})`;
    case 'ask_user': return r ? 'Asked you a question' : 'Waiting for your answer';
    case 'undo': return 'Undid ' + (res.undone ? res.undone.length : 0) + ' step(s)';
    default: return name;
  }
}
function touchedParts(name, a, r) {
  try {
    const j = JSON.parse(r?.content?.find((c) => c.type === 'text')?.text || '{}');
    if (j.added) return [j.added];
  } catch { /* not JSON */ }
  return ['move_parts', 'rotate_parts', 'set_color', 'group_parts', 'select_parts'].includes(name) ? (a.uids || []).filter((u) => doc.parts.has(u)) : [];
}

// ---------------------------------------------------------------------------------------------------------------------
// bridge link
// ---------------------------------------------------------------------------------------------------------------------
const L = {
  cfg: null, es: null, state: 'off', cli: null, busy: false, model: localStorage.getItem('viqcad.claude.model') || 'sonnet',
  page: sessionStorage.getItem('viqcad.claude.page') || (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)),
  errors: 0, mcpUrl: null, token: null,
};
sessionStorage.setItem('viqcad.claude.page', L.page);

function connect() {
  L.cfg = window.CLAUDE_BRIDGE || null;
  if (!L.cfg || !L.cfg.url) { setState('nobridge'); return; }
  // a self-test window must never take tool calls from a Claude session running in another window
  if (window.VIQCAD_SELFTEST === 'nobridge') { setState('offline'); L.selftestSkipped = true; return; }
  if (L.es) L.es.close();
  setState('connecting');
  const es = new EventSource(`${L.cfg.url}/events?token=${encodeURIComponent(L.cfg.token)}&page=${encodeURIComponent(L.page)}${window.VIQCAD_SELFTEST ? '&passive=1' : ''}`);
  L.es = es;
  es.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } onEvent(m); };
  es.onerror = () => { L.errors++; if (es.readyState === EventSource.CLOSED || L.errors > 1) setState('offline'); };
}
async function post(path, bodyObj) {
  const r = await fetch(L.cfg.url + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bridge-token': L.cfg.token }, body: JSON.stringify(bodyObj || {}) });
  let j = {}; try { j = await r.json(); } catch { /* empty */ }
  if (!r.ok) throw new Error(j.error || `bridge said ${r.status}`);
  return j;
}

async function onEvent(m) {
  switch (m.type) {
    case 'hello':
      L.errors = 0; L.cli = m.cli; L.busy = m.busy; L.mcpUrl = m.mcpUrl; L.token = m.token; L.dictation = m.dictation || null; Mic.render();
      setState(!m.cli.found ? 'nocli' : !m.cli.loggedIn ? 'login' : 'ready');
      if (m.model !== L.model) post('/model', { model: L.model }).catch(() => {});
      break;
    case 'tool_call': {
      // whatever happens in the UI, a result always goes back, so Claude is never left waiting
      const fn = tools[m.name]; const args = m.args || {};
      let chip = null; try { chip = UI.chip(describeStart(m.name, args)); } catch (e) { console.warn(e); }
      let result;
      try { result = fn ? await fn(args) : fail('Unknown tool ' + m.name); } catch (e) { console.error(e); result = fail(String(e.message || e)); }
      try { if (chip) UI.finishChip(chip, describe(m.name, args, result), !!result.isError, touchedParts(m.name, args, result), result.isError ? result.content?.[0]?.text : null); } catch (e) { console.warn(e); }
      post('/tool_result', { id: m.id, result }).catch((e) => console.warn('tool result not delivered', e));
      break;
    }
    case 'claude': UI.claude(m.msg); break;
    case 'exit': {
      const wasWorking = L.busy;
      UI.cancelAsks();
      if (m.wasBusy) UI.error('Claude stopped unexpectedly' + (m.stderr ? ': ' + m.stderr : '.'));
      else { UI.closeText(); UI.endTurn(); if (m.stopped && wasWorking) UI.note('Stopped.'); }
      setBusy(false);
      break;
    }
    case 'error': UI.error(m.text); setBusy(false); break;
  }
}
function describeStart(name, a) {
  const d = describe(name, a || {}, null);
  return d.replace(/^Added/, 'Adding').replace(/^Moved/, 'Moving').replace(/^Turned/, 'Turning').replace(/^Removed/, 'Removing').replace(/^Searched/, 'Searching').replace(/^Took a look/, 'Taking a look').replace(/^Ran the/, 'Running the') + '…';
}
function setState(s) { L.state = s; UI.render(); }
function setBusy(b) { L.busy = b; UI.renderComposer(); }

async function sendMessage(textIn, { withView } = {}) {
  const t = textIn.trim(); if (!t || L.busy) return;
  const sel = selectedParts();
  let full = t;
  if (sel.length) full += `\n\n[In the CAD the user has selected: ${sel.slice(0, 20).map((p) => `${p.uid} (${nameOf(p)})`).join(', ')}${sel.length > 20 ? ` and ${sel.length - 20} more` : ''}]`;
  const images = [];
  if (withView && doc.parts.size) {
    try { images.push(renderPicture({ angle: 'current', size: 'custom', w: 960, h: 720, bg: 'dark', light: 'studio', style: 'realistic', fit: false, margin: 'normal', grid: true }, 960, 720).toDataURL('image/jpeg', 0.85)); } catch (e) { console.warn(e); }
  }
  UI.user(t, images.length > 0);
  setBusy(true); UI.startTurn();
  try { await post('/send', { text: full, images, page: L.page }); }
  catch (e) { UI.error(e.message); setBusy(false); if (/signed in/i.test(e.message)) setState('login'); }
}

// ---------------------------------------------------------------------------------------------------------------------
// ask_user
// ---------------------------------------------------------------------------------------------------------------------
function askUser(question, options) {
  openPanel();
  return new Promise((resolve) => UI.ask(question, options, resolve));
}

// ---------------------------------------------------------------------------------------------------------------------
// panel UI
// ---------------------------------------------------------------------------------------------------------------------
const HIST_KEY = 'viqcad.claude.chat.v1';
const UI = {
  root: null, log: null, composer: null, input: null, cur: null, curText: '', streamed: new Set(), msgId: null, hist: [], histLoaded: false,
  render() {
    if (!this.root) return;
    const st = this.root.querySelector('.cl-state');
    st.innerHTML = '';
    const B = (label, run, primary) => el('button', { class: 'btn small' + (primary ? ' primary' : ''), onclick: run }, label);
    const msg = {
      nobridge: window.__isNativeApp
        ? [{ node: 'VIQCAD needs Node.js (version 18 or newer) to talk to Claude. Install it from nodejs.org, then quit and reopen VIQCAD.',
          missing: 'This copy of VIQCAD is missing its Claude bridge. Rebuild the app with tools/make-app.sh.',
          token: 'Could not create the Claude connection key in ~/.viqcad. Check that folder can be written, then reopen VIQCAD.',
          start: 'Could not start the Claude bridge. See ~/.viqcad/bridge.log, then reopen VIQCAD.' }[window.CLAUDE_BRIDGE_PROBLEM] || 'Claude is not connected. Quit and reopen VIQCAD.']
        : [`Claude isn't connected. Start the bridge in Terminal from the VIQCAD folder (needs Node 18 or newer), then press Try again:`, el('code', { class: 'cl-cmd' }, 'node bridge/claude-bridge.mjs'), B('Try again', () => { reloadBridgeConfig(); }, true)],
      connecting: ['Connecting to Claude…'],
      offline: window.__isNativeApp
        ? ["Can't reach the Claude bridge. It may still be starting.", B('Try again', connect, true)]
        : ["Can't reach the Claude bridge. Start it in Terminal from the VIQCAD folder:", el('code', { class: 'cl-cmd' }, 'node bridge/claude-bridge.mjs'), B('Try again', () => { reloadBridgeConfig(); }, true)],
      nocli: ['Claude Code was not found on this Mac. Install the Claude desktop app or Claude Code, then try again.', B('Try again', () => post('/recheck').then(connect).catch((e) => toast(e.message, 'error')), true)],
      login: ['Sign in once with your Claude subscription (Pro or Max). A Terminal window opens and your browser asks you to sign in; nothing here sees your password.',
        B('Sign in…', () => post('/login').catch((e) => toast(e.message, 'error')), true),
        B("I've signed in", () => post('/recheck').then((s) => { if (s.loggedIn) { setState('ready'); toast('Claude is ready', 'info'); } else toast('Not signed in yet', 'warn'); }).catch((e) => toast(e.message, 'error')))],
      ready: null,
    }[L.state];
    st.hidden = !msg;
    if (msg) st.append(...msg.map((x) => (typeof x === 'string' ? el('div', {}, x) : x)));
    this.renderComposer();
  },
  renderComposer() {
    if (!this.root) return;
    const ready = L.state === 'ready';
    this.input.disabled = !ready;
    this.input.placeholder = ready ? (L.busy ? 'Claude is working…' : 'Ask Claude to build or change something…') : 'Connect Claude first';
    this.sendBtn.textContent = L.busy ? 'Stop' : 'Send';
    this.sendBtn.classList.toggle('stop', L.busy);
    this.sendBtn.disabled = !ready;
    Mic.render();
    this.root.classList.toggle('busy', L.busy);
  },
  scroll() { requestAnimationFrame(() => { if (this.log) this.log.scrollTop = this.log.scrollHeight; }); },
  add(node, rec) { if (this.log) { this.log.querySelector('.cl-empty')?.remove(); this.log.append(node); } if (rec) { this.hist.push(rec); this.save(); } this.scroll(); return node; },
  save() {
    try {
      // messages can arrive before the panel has loaded the stored history: keep it rather than save over it
      if (!this.histLoaded) { let h = []; try { h = JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); } catch { /* */ } this.hist = (Array.isArray(h) ? h : []).concat(this.hist); this.histLoaded = true; }
      localStorage.setItem(HIST_KEY, JSON.stringify(this.hist.slice(-200)));
    } catch { /* full */ }
  },
  user(t, withView) { this.add(el('div', { class: 'cl-msg user' }, t, withView ? el('div', { class: 'cl-sub' }, '📷 with your current view') : null), { r: 'user', t }); },
  startTurn() { this.cur = null; this.curText = ''; this.dots = this.add(el('div', { class: 'cl-dots' }, el('i'), el('i'), el('i'))); },
  endTurn() { this.dots?.remove(); this.dots = null; if (this.cur && this.curText) { this.hist.push({ r: 'claude', t: this.curText }); this.save(); } this.cur = null; this.curText = ''; },
  textBlock() {
    if (!this.cur) { this.cur = el('div', { class: 'cl-msg claude' }); this.curText = ''; if (this.dots) this.log.insertBefore(this.cur, this.dots); else this.add(this.cur); }
    return this.cur;
  },
  appendText(t) {
    const b = this.textBlock(); this.curText += t;
    b.innerHTML = md(this.curText); this.scroll();
  },
  closeText() { if (this.cur && this.curText) { this.hist.push({ r: 'claude', t: this.curText }); this.save(); } this.cur = null; this.curText = ''; },
  chip(label) {
    this.closeText();
    const c = el('div', { class: 'cl-chip run' }, el('span', { class: 'cl-ic' }), el('span', { class: 'cl-lab' }, label));
    if (this.dots && this.log) this.log.insertBefore(c, this.dots); else this.add(c);
    this.scroll(); return c;
  },
  finishChip(c, label, bad, parts, err) {
    c.classList.remove('run'); c.classList.toggle('bad', bad);
    c.querySelector('.cl-lab').textContent = label + (bad && err ? ' — ' + err.slice(0, 160) : '');
    if (parts && parts.length) { c.classList.add('link'); c.title = 'Show these parts'; c.onclick = () => { const ok = parts.filter((u) => doc.parts.has(u)); select(ok); if (ok.length) fitView(new Set(ok)); }; }
    this.hist.push({ r: 'chip', t: c.querySelector('.cl-lab').textContent, bad }); this.save();
  },
  note(t) { this.add(el('div', { class: 'cl-note' }, t), { r: 'note', t }); },
  openAsks: new Set(),
  cancelAsks() { for (const f of [...this.openAsks]) f(null, 'Cancelled — Claude stopped'); },
  error(t) { this.closeText(); this.cancelAsks(); this.dots?.remove(); this.dots = null; this.add(el('div', { class: 'cl-msg err' }, t), { r: 'err', t }); },
  ask(question, options, resolve) {
    this.closeText();
    let done = false;
    const card = el('div', { class: 'cl-ask' }, el('div', { class: 'cl-q' }, '❓ ' + question));
    const finish = (ans, why) => {
      if (done) return; done = true; this.openAsks.delete(finish); card.classList.add('answered');
      card.querySelectorAll('button, input').forEach((b) => (b.disabled = true));
      const label = why || (ans == null ? 'Skipped' : 'You answered: ' + ans);
      card.append(el('div', { class: 'cl-sub' }, label));
      this.hist.push({ r: 'ask', t: question, a: ans, why: label }); this.save();
      resolve(ans);
    };
    this.openAsks.add(finish);
    const opts = el('div', { class: 'cl-opts' }, ...options.map((o) => el('button', { class: 'btn small', onclick: () => finish(o) }, o)));
    const inp = el('input', { class: 'inp', placeholder: options.length ? 'Or type an answer…' : 'Type your answer…', onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter' && inp.value.trim()) finish(inp.value.trim()); } });
    card.append(opts, el('div', { class: 'cl-row' }, inp, el('button', { class: 'btn small primary', onclick: () => inp.value.trim() && finish(inp.value.trim()) }, 'Answer'), el('button', { class: 'btn small', onclick: () => finish(null) }, 'Skip')));
    if (this.dots) this.log.insertBefore(card, this.dots); else this.add(card);
    this.scroll(); setTimeout(() => inp.focus(), 50);
  },
  claude(msg) {
    if (msg.type === 'stream_event') {
      const e = msg.event || {};
      if (e.type === 'message_start') { this.msgId = e.message?.id; if (this.msgId) this.streamed.add(this.msgId); }
      else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') this.appendText(e.delta.text);
      else if (e.type === 'content_block_stop') { /* keep the block open; a tool chip closes it */ }
      return;
    }
    if (msg.type === 'assistant') {
      // with partial messages on, the text has already streamed in; otherwise show it now
      const id = msg.message?.id;
      if (id && this.streamed.has(id)) return;
      for (const b of msg.message?.content || []) if (b.type === 'text' && b.text) this.appendText(b.text);
      return;
    }
    if (msg.type === 'system' && msg.subtype === 'init') {
      const cad = (msg.mcp_servers || []).find((s) => s.name === 'cad');
      if (cad && cad.status !== 'connected') this.error(`Claude could not reach the CAD tools (${cad.status}).`);
      return;
    }
    if (msg.type === 'result') {
      const shown = this.cur, shownText = this.curText;
      const failed = msg.is_error || (msg.subtype && msg.subtype !== 'success');
      const why = failed ? String(msg.result || (msg.errors || []).join('; ') || msg.subtype) : '';
      if (failed && shown && shownText.trim() === why.trim()) {
        // the CLI already sent this error as a message: show it once, as an error
        shown.remove(); this.cur = null; this.curText = '';
      }
      this.closeText(); this.endTurn(); setBusy(false);
      if (failed) {
        if (/log ?in|sign ?in|auth/i.test(why)) setState('login');
        if (!/interrupt|abort/i.test(why)) this.error(/not logged in/i.test(why) ? 'Claude Code is not signed in yet. Use “Sign in…” above.' : why);
      }
    }
  },
  restore() {
    let h = []; try { h = JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); } catch { /* */ }
    this.hist = Array.isArray(h) ? h : []; this.histLoaded = true;
    for (const x of h) {
      if (x.r === 'user') this.log.append(el('div', { class: 'cl-msg user' }, x.t));
      else if (x.r === 'claude') this.log.append(el('div', { class: 'cl-msg claude', html: md(x.t) }));
      else if (x.r === 'chip') this.log.append(el('div', { class: 'cl-chip' + (x.bad ? ' bad' : '') }, el('span', { class: 'cl-ic' }), el('span', { class: 'cl-lab' }, x.t)));
      else if (x.r === 'ask') this.log.append(el('div', { class: 'cl-ask answered' }, el('div', { class: 'cl-q' }, '❓ ' + x.t), el('div', { class: 'cl-sub' }, x.why || (x.a == null ? 'Skipped' : 'You answered: ' + x.a))));
      else if (x.r === 'note') this.log.append(el('div', { class: 'cl-note' }, x.t));
      else if (x.r === 'err') this.log.append(el('div', { class: 'cl-msg err' }, x.t));
    }
    if (!h.length) this.log.append(empty());
    this.scroll();
  },
  clear() { this.hist = []; this.save(); this.log.innerHTML = ''; this.log.append(empty()); },
};

function empty() {
  const ex = ['Build a 2-motor drivetrain with four 200 mm wheels', 'Add a claw on the front that a motor opens and closes', 'Check if my robot can be built and fix what is loose', 'What gear ratio does my arm have?'];
  return el('div', { class: 'cl-empty' },
    el('div', { class: 'cl-hello' }, 'Build with Claude'),
    el('div', { class: 'cl-sub' }, 'Claude can add and connect parts, run the checks, look at the model and ask you questions. Every change is one undo step.'),
    ...ex.map((t) => el('button', { class: 'cl-ex', onclick: () => { UI.input.value = t; UI.input.focus(); } }, t)));
}

// tiny, safe Markdown: escape first, then **bold**, `code`, lists, paragraphs
function md(src) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
  const out = []; let list = null;
  for (const raw of String(src).split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const m = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (m) { if (!list) { list = []; } list.push(`<li>${inline(m[1])}</li>`); continue; }
    if (list) { out.push(`<ul>${list.join('')}</ul>`); list = null; }
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    if (h) out.push(`<p><b>${inline(h[1])}</b></p>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push(`<ul>${list.join('')}</ul>`);
  return out.join('');
}

// ---------------------------------------------------------------------------------------------------------------------
// dictation: record the microphone, send 16 kHz WAV to the bridge, which runs Whisper on this Mac; the words go into the
// message box for you to check before sending
// ---------------------------------------------------------------------------------------------------------------------
const MAX_SECONDS = 300;
const Mic = {
  btn: null, state: 'idle', rec: null, t0: 0, timer: 0,
  available() { return L.state === 'ready' && !!L.dictation?.ready; },
  render() {
    const b = this.btn; if (!b) return;
    const why = L.state !== 'ready' ? 'Connect Claude first' : !L.dictation ? 'Dictation needs a newer bridge: reopen VIQCAD' : !L.dictation.ready ? 'Dictation is off: ' + L.dictation.reason : null;
    b.classList.toggle('rec', this.state === 'rec'); b.classList.toggle('work', this.state === 'work');
    b.classList.toggle('off', !!why && this.state === 'idle');
    b.title = this.state === 'rec' ? 'Stop and type it out (⌥Space) · Esc cancels' : this.state === 'work' ? 'Writing it out…' : why || 'Dictate (⌥Space)';
    b.querySelector('.cl-mic-time').textContent = this.state === 'rec' ? fmtSecs((Date.now() - this.t0) / 1000) : '';
  },
  toggle() {
    if (this.state === 'rec') return this.stop();
    if (this.state === 'work') return;
    if (!this.available()) {
      if (L.state === 'ready' && L.cfg) fetch(L.cfg.url + '/status', { headers: { 'x-bridge-token': L.cfg.token } }).then((r) => r.json()).then((j) => { L.dictation = j.dictation; this.render(); if (j.dictation?.ready) this.start(); else toast(this.btn.title, 'warn', 5000); }).catch(() => toast(this.btn.title, 'warn'));
      else toast(this.btn.title, 'warn');
      return;
    }
    this.start();
  },
  async start() {
    if (!navigator.mediaDevices?.getUserMedia) { toast('This browser can’t use the microphone here.', 'error'); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) { toast(e.name === 'NotAllowedError' ? 'Microphone access is off for VIQCAD. Allow it in System Settings › Privacy & Security › Microphone.' : 'Could not use the microphone: ' + e.message, 'error', 6000); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    if (ctx.state === 'suspended') await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const mute = ctx.createGain(); mute.gain.value = 0; // keeps the processor running without playing the mic back
    const chunks = [];
    proc.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0); chunks.push(new Float32Array(d));
      let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] * d[i];
      this.btn?.style.setProperty('--lvl', Math.min(1, Math.sqrt(sum / (d.length / 4)) * 6).toFixed(2));
    };
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    this.rec = { stream, ctx, src, proc, mute, chunks, rate: ctx.sampleRate };
    this.state = 'rec'; this.t0 = Date.now();
    this.timer = setInterval(() => { this.render(); if (Date.now() - this.t0 > MAX_SECONDS * 1000) this.stop(); }, 250);
    this.render();
  },
  release() {
    const r = this.rec; this.rec = null; clearInterval(this.timer);
    if (!r) return null;
    try { r.proc.onaudioprocess = null; r.src.disconnect(); r.proc.disconnect(); r.mute.disconnect(); } catch { /* already gone */ }
    r.stream.getTracks().forEach((t) => t.stop()); r.ctx.close().catch(() => {});
    this.btn?.style.removeProperty('--lvl');
    return r;
  },
  cancel() { if (this.state !== 'rec') return; this.release(); this.state = 'idle'; this.render(); },
  async stop() {
    const r = this.release(); if (!r) return;
    const secs = r.chunks.reduce((n, c) => n + c.length, 0) / r.rate;
    if (secs < 0.4) { this.state = 'idle'; this.render(); return; }
    this.state = 'work'; this.render();
    const ph = UI.input.placeholder; UI.input.placeholder = 'Writing it out…';
    try {
      const wav = toWav16k(r.chunks, r.rate);
      const res = await fetch(L.cfg.url + '/transcribe', { method: 'POST', headers: { 'content-type': 'audio/wav', 'x-bridge-token': L.cfg.token }, body: wav });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'bridge said ' + res.status);
      if (!j.text) toast('Didn’t catch any words. Try again a little closer to the mic.', 'warn');
      else insertText(UI.input, j.text);
    } catch (e) { toast('Dictation failed: ' + e.message, 'error', 5000); }
    finally { UI.input.placeholder = ph; this.state = 'idle'; this.render(); UI.renderComposer(); UI.input.focus(); }
  },
};
const fmtSecs = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function insertText(ta, t) {
  const a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? ta.value.length;
  const before = ta.value.slice(0, a), after = ta.value.slice(b);
  const pre = before && !/\s$/.test(before) ? ' ' : '';
  const post = after && !/^\s/.test(after) ? ' ' : '';
  ta.value = before + pre + t + post + after;
  const at = (before + pre + t).length; ta.setSelectionRange(at, at);
}
// Float32 chunks at the device rate -> 16 kHz mono 16-bit PCM WAV (averaging each output sample's span = low-pass)
function toWav16k(chunks, rate) {
  const n = chunks.reduce((k, c) => k + c.length, 0);
  const all = new Float32Array(n); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  const ratio = rate / 16000; const m = Math.floor(n / ratio);
  const pcm = new Int16Array(m);
  for (let i = 0; i < m; i++) {
    const a = Math.floor(i * ratio), b = Math.min(n, Math.max(a + 1, Math.floor((i + 1) * ratio)));
    let sum = 0; for (let j = a; j < b; j++) sum += all[j];
    const v = Math.max(-1, Math.min(1, sum / (b - a)));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const buf = new ArrayBuffer(44 + pcm.byteLength); const dv = new DataView(buf);
  const str = (off, x) => { for (let i = 0; i < x.length; i++) dv.setUint8(off + i, x.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + pcm.byteLength, true); str(8, 'WAVE'); str(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, 16000, true);
  dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, pcm.byteLength, true);
  new Int16Array(buf, 44).set(pcm);
  return new Blob([buf], { type: 'audio/wav' });
}

function reloadBridgeConfig() {
  // a browser page picks up bridge-config.js again (written by the bridge when it starts)
  const s = document.createElement('script'); s.src = 'bridge-config.js?t=' + Date.now();
  s.onload = s.onerror = () => { s.remove(); connect(); };
  document.head.append(s);
}

function buildPanel() {
  const model = el('select', { class: 'inp cl-model', title: 'Model', onchange: (e) => { L.model = e.target.value; localStorage.setItem('viqcad.claude.model', L.model); if (L.state === 'ready') post('/model', { model: L.model }).then(() => toast('Next message uses ' + e.target.selectedOptions[0].textContent, 'info')).catch((er) => toast(er.message, 'error')); } },
    ...[['sonnet', 'Sonnet — quick'], ['opus', 'Opus — best'], ['fable', 'Fable'], ['haiku', 'Haiku — fastest']].map(([v, n]) => el('option', { value: v, selected: v === L.model }, n)));
  const view = el('input', { type: 'checkbox', id: 'cl-view' });
  UI.input = el('textarea', { class: 'inp cl-input', rows: 3, onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!L.busy) go(); } }, onkeyup: (e) => e.stopPropagation() });
  const go = () => { if (L.busy) { post('/interrupt').catch(() => {}); return; } const t = UI.input.value; if (!t.trim()) return; UI.input.value = ''; sendMessage(t, { withView: view.checked }); };
  UI.sendBtn = el('button', { class: 'btn primary cl-send', onclick: go }, 'Send');
  Mic.btn = el('button', { class: 'icon-btn cl-mic', title: 'Dictate (⌥Space)', onmousedown: (e) => e.preventDefault(), onclick: () => Mic.toggle() }, el('span', { class: 'cl-mic-ic' }), el('span', { class: 'cl-mic-time' }));
  UI.log = el('div', { class: 'cl-log' });
  const more = el('button', { class: 'icon-btn', title: 'More', onclick: (e) => {
    const box = el('div', {},
      el('p', {}, 'Use these same CAD tools from Claude Desktop or Claude Code (while VIQCAD is open). In Terminal:'),
      el('code', { class: 'cl-cmd sel' }, `claude mcp add --transport http viqcad ${L.mcpUrl || 'http://127.0.0.1:5290/mcp'} --header "Authorization: Bearer ${L.token || L.cfg?.token || '…'}"`),
      el('p', { class: 'muted' }, 'That token only works on this Mac. Keep it to yourself.'));
    import('./ui-core.js').then(({ modal }) => modal('Use from Claude Desktop or Claude Code', box, { width: 620, actions: [{ label: 'Close', primary: true }] }));
  } }, '⋯');
  UI.root = el('div', { class: 'cl-panel' },
    el('div', { class: 'cl-head' }, el('span', { class: 'cl-title' }, '✦ Claude'), model,
      el('button', { class: 'icon-btn', title: 'New conversation', onclick: () => { if (L.busy) return; UI.clear(); post('/new').catch(() => {}); } }, '＋'), more,
      el('button', { class: 'icon-btn', title: 'Close', onclick: closePanel }, '✕')),
    el('div', { class: 'cl-state', hidden: true }),
    UI.log,
    el('div', { class: 'cl-compose' }, UI.input,
      el('div', { class: 'cl-row' }, el('label', { class: 'cl-viewlab', title: 'Send a picture of your current view with the message' }, view, ' Share my view'), el('span', { style: { flex: 1 } }), Mic.btn, UI.sendBtn)));
  UI.root.addEventListener('keydown', (e) => { if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') e.stopPropagation(); });
  window.addEventListener('keydown', (e) => {
    if (!UI.root?.classList.contains('open')) return;
    if (e.altKey && e.code === 'Space' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopImmediatePropagation(); Mic.toggle(); }
    else if (e.key === 'Escape' && Mic.state === 'rec') { e.preventDefault(); e.stopImmediatePropagation(); Mic.cancel(); }
  }, true);
  document.body.append(UI.root);
  UI.restore(); UI.render();
}
function openPanel() {
  if (!UI.root) buildPanel();
  UI.root.classList.add('open'); document.body.classList.add('claude-open');
  if (L.state === 'off' || L.state === 'offline' || L.state === 'nobridge') connect();
  setTimeout(() => UI.input?.focus(), 80);
}
function closePanel() { Mic.cancel(); UI.root?.classList.remove('open'); document.body.classList.remove('claude-open'); }
function togglePanel() { if (UI.root?.classList.contains('open')) closePanel(); else openPanel(); }

function injectStyles() {
  const css = `
.cl-panel { position: fixed; top: 46px; right: 0; bottom: 26px; width: 380px; z-index: 30; display: none; flex-direction: column; background: var(--panel); border-left: 1px solid var(--line2); box-shadow: -14px 0 40px #0007; }
.cl-panel.open { display: flex; }
.cl-head { display: flex; align-items: center; gap: 6px; padding: 8px 8px 8px 14px; border-bottom: 1px solid var(--line); }
.cl-title { font-weight: 700; color: var(--accent); margin-right: auto; }
.cl-model { height: 28px; padding: 2px 6px; font-size: 12px; }
.cl-state { padding: 12px 14px; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; gap: 8px; background: #1b1d22; color: var(--text); line-height: 1.45; }
.cl-state[hidden] { display: none; }
.cl-state .btn { align-self: flex-start; }
.cl-cmd { display: block; font: 12px ui-monospace, Menlo, monospace; background: #0e0f12; border: 1px solid var(--line2); border-radius: 7px; padding: 7px 9px; color: #d6dae0; user-select: text; -webkit-user-select: text; white-space: pre-wrap; word-break: break-all; }
.cl-log { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 8px; user-select: text; -webkit-user-select: text; }
.cl-msg { padding: 8px 11px; border-radius: 11px; line-height: 1.45; max-width: 94%; word-wrap: break-word; }
.cl-msg p { margin: 0 0 6px; } .cl-msg p:last-child { margin-bottom: 0; } .cl-msg ul { margin: 2px 0 6px; padding-left: 18px; }
.cl-msg code { font: 12px ui-monospace, Menlo, monospace; background: #0e0f12; padding: 1px 4px; border-radius: 4px; }
.cl-msg.user { align-self: flex-end; background: #2b2410; border: 1px solid #5a4a12; white-space: pre-wrap; }
.cl-msg.claude { align-self: flex-start; background: var(--panel2); border: 1px solid var(--line2); }
.cl-msg.err { align-self: stretch; background: #2a1416; border: 1px solid #5a2328; color: #ffb3b3; white-space: pre-wrap; }
.cl-note { align-self: center; color: var(--muted); font-size: 11.5px; }
.cl-sub { color: var(--muted); font-size: 11.5px; margin-top: 4px; }
.cl-chip { align-self: flex-start; display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--muted); padding: 3px 9px 3px 7px; border-radius: 20px; border: 1px solid var(--line); background: #16181c; max-width: 96%; }
.cl-chip .cl-ic { width: 8px; height: 8px; border-radius: 50%; background: var(--green); flex: none; }
.cl-chip.run .cl-ic { background: var(--accent); animation: clp 1s infinite ease-in-out; }
.cl-chip.bad { color: #ffb3b3; } .cl-chip.bad .cl-ic { background: var(--red); }
.cl-chip.link { cursor: pointer; } .cl-chip.link:hover { color: var(--text); border-color: var(--line2); }
@keyframes clp { 50% { opacity: .3; } }
.cl-dots { display: flex; gap: 4px; padding: 6px 10px; } .cl-dots i { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); animation: clp 1.2s infinite; } .cl-dots i:nth-child(2) { animation-delay: .2s; } .cl-dots i:nth-child(3) { animation-delay: .4s; }
.cl-ask { border: 1px solid #5a4a12; background: #201c10; border-radius: 11px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.cl-ask.answered { opacity: .75; }
.cl-q { font-weight: 600; line-height: 1.4; }
.cl-opts { display: flex; flex-wrap: wrap; gap: 6px; }
.cl-row { display: flex; gap: 6px; align-items: center; }
.cl-row .inp { flex: 1; min-width: 0; }
.cl-compose { border-top: 1px solid var(--line); padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.cl-input { resize: none; width: 100%; box-sizing: border-box; font: inherit; line-height: 1.4; user-select: text; -webkit-user-select: text; }
.cl-send.stop { background: #3a1d20; color: #ffb3b3; border-color: #6a2a30; }
.cl-mic { position: relative; width: auto; min-width: 30px; padding: 0 6px; gap: 5px; display: inline-flex; align-items: center; }
.cl-mic-ic { width: 16px; height: 16px; background: currentColor; -webkit-mask: var(--mic) center/contain no-repeat; mask: var(--mic) center/contain no-repeat; }
.cl-mic { --mic: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round'%3E%3Crect x='9' y='3' width='6' height='12' rx='3'/%3E%3Cpath d='M5 11a7 7 0 0 0 14 0M12 18v3'/%3E%3C/svg%3E"); }
.cl-mic-time { font: 11px ui-monospace, Menlo, monospace; }
.cl-mic-time:empty { display: none; }
.cl-mic.off { opacity: .45; }
.cl-mic.rec { color: #fff; background: #c8323a; border-color: #e0525a; box-shadow: 0 0 0 calc(var(--lvl, 0) * 6px) #c8323a55; transition: box-shadow .08s; }
.cl-mic.work { color: var(--accent); }
.cl-mic.work .cl-mic-ic { animation: clp 1s infinite ease-in-out; }
.cl-viewlab { color: var(--muted); font-size: 12px; display: flex; align-items: center; gap: 5px; cursor: pointer; }
.cl-empty { margin: auto 0; display: flex; flex-direction: column; gap: 8px; padding: 8px 4px; }
.cl-hello { font-size: 17px; font-weight: 700; }
.cl-ex { text-align: left; background: var(--panel2); border: 1px solid var(--line2); color: var(--text); border-radius: 9px; padding: 8px 10px; cursor: pointer; font: inherit; }
.cl-ex:hover { border-color: var(--accent); }
.cmd.sel, .cl-cmd.sel { cursor: text; }
`;
  document.head.append(el('style', {}, css));
}

export function init() {
  injectStyles();
  features.ai = togglePanel;
  // link up with the bridge right away (when there is one), so the tools also work from Claude Desktop / Claude Code
  if (window.CLAUDE_BRIDGE) setTimeout(connect, 300);
  window.cadClaude = { open: openPanel, close: closePanel, tools, state: () => ({ ...L, es: undefined, cfg: undefined }), connect };
}
