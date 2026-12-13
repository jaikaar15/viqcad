// Chains & tank treads: click sprockets, the loop around them (tangent lines + arcs) is computed and real Chain Link /
// Tank Tread parts are laid link by link at the real pitch, in a new "Chain" module. One undo step.
import * as THREE from 'three';
import { doc, emit, checkpoint, addPart, addFolder } from './doc.js';
import { vp, syncScene } from './viewport.js';
import { byId, getDefSync, loadDef } from './library.js';
import { features } from './features.js';
import { toast } from './ui-core.js';
import { startTool, endTool, refreshHint, segs, ringMarker, lineLoop, injectStyles } from './feat-mech-tool.js';
import { basisFor, circleLoop, sampleLoop, chordCount, closingChord, walkChords, disposeGroup, spanLinks, polySlice } from './feat-mech-geom.js';

const CHAIN = '228-2500-230', TREAD = '228-2500-231', PAD = '228-2500-239';
const NOMINAL_PITCH = 6.35; // 1/4 in - checked against the link geometry at run time
// Traction Link pose on a Tank Tread link: its two clips go into the link's two attachment holes (measured from the parts)
const PAD_ON_TREAD = new THREE.Matrix4().makeTranslation(-6.73, 4.09, -18.2);
const TYPES = [['chain', 'Chain'], ['tread', 'Tank tread'], ['pads', 'Tread + pads']];

let picks = [];        // sprocket part uids
let kind = 'chain';
let plan = null;       // last computed plan
const preview = new THREE.Group(); preview.name = 'mech-chain-preview';

// Link pitch from the part itself: the cross bar (radius r, on the X axis at the origin) and the hook that holds the next
// link's bar reach down to z = -(pitch + r).
function linkPitch(id) {
  const def = getDefSync(id); if (!def) return NOMINAL_PITCH;
  const r = -def.box.min.y; const p = -def.box.min.z - r;
  return Math.abs(p - NOMINAL_PITCH) < 0.5 ? p : NOMINAL_PITCH;
}

// Angle phase of the tooth tips of a sprocket model, in its local plane (basis from its local axis). Cached per type.
const phaseCache = new Map();
function toothPhase(def, axisL, centerL, teeth, tip) {
  const k = def.id + '|' + teeth; if (phaseCache.has(k)) return phaseCache.get(k);
  const { e1, e2 } = basisFor(axisL); const pos = def.geom.attributes.position.array; const v = new THREE.Vector3();
  let sx = 0, sy = 0;
  for (let i = 0; i < pos.length; i += 3) {
    v.set(pos[i] - centerL.x, pos[i + 1] - centerL.y, pos[i + 2] - centerL.z);
    const x = v.dot(e1), y = v.dot(e2); if (Math.hypot(x, y) < tip - 0.4) continue;
    const t = Math.atan2(y, x) * teeth; sx += Math.cos(t); sy += Math.sin(t);
  }
  const ph = sx || sy ? Math.atan2(sy, sx) / teeth : null; phaseCache.set(k, { ph, e1, e2 }); return phaseCache.get(k);
}

export function sprocketInfo(uidOrPart) {
  const p = typeof uidOrPart === 'string' ? doc.parts.get(uidOrPart) : uidOrPart; if (!p) return null;
  const m = /(\d+)\s*Tooth Sprocket/i.exec(byId.get(p.type)?.name || ''); if (!m) return null;
  const def = getDefSync(p.type); if (!def) return null;
  const teeth = +m[1];
  const M = new THREE.Matrix4().fromArray(p.m); const n3 = new THREE.Matrix3().setFromMatrix4(M);
  const c = def.conn.find((x) => x.t === 'A') || def.conn.find((x) => x.t === 'H');
  const axisL = c ? c.av.clone() : new THREE.Vector3(0, 0, 1);
  const centerL = c && c.t === 'A' ? c.pv.clone() : def.center.clone();
  // tooth tip radius from the real geometry, across the axis
  const s = def.box.getSize(new THREE.Vector3()); const k = Math.abs(axisL.x) > 0.9 ? 0 : Math.abs(axisL.y) > 0.9 ? 1 : 2;
  const tip = Math.max(...[0, 1, 2].filter((i) => i !== k).map((i) => s.getComponent(i) / 2));
  const tp = toothPhase(def, axisL, centerL, teeth, tip);
  // world directions of the gaps between teeth (where the chain's bars sit)
  const gaps = tp.ph == null ? null : [...Array(teeth)].map((_, i) => { const t = tp.ph + (Math.PI * (2 * i + 1)) / teeth; return tp.e1.clone().multiplyScalar(Math.cos(t)).addScaledVector(tp.e2, Math.sin(t)).applyMatrix3(n3).normalize(); });
  return { uid: p.uid, teeth, center: centerL.applyMatrix4(M), axis: axisL.applyMatrix3(n3).normalize(), tip, gaps };
}

// Work out the loop and the links for the picked sprockets.
export function planChain(uids, type = 'chain') {
  const infos = uids.map(sprocketInfo);
  if (infos.some((x) => !x)) return { error: 'Some of those are not sprockets' };
  if (infos.length < 2) return { error: 'Pick at least two sprockets' };
  if (new Set(uids).size !== uids.length) return { error: 'A sprocket is picked twice' };
  const a = infos[0].axis.clone();
  for (const s of infos) if (Math.abs(s.axis.dot(a)) < 0.999) return { error: 'The sprockets must turn on parallel shafts' };
  for (const s of infos) { const off = s.center.clone().sub(infos[0].center).dot(a); if (Math.abs(off) > 0.6) return { error: `The sprockets must line up in one plane (one is ${Math.abs(off).toFixed(1)} mm out of line)` }; }
  const linkId = type === 'chain' ? CHAIN : TREAD; const pitch = linkPitch(linkId);
  const { e1, e2 } = basisFor(a); const O = infos[0].center.clone();
  const circles = infos.map((s) => { const d = s.center.clone().sub(O); return { x: d.dot(e1), y: d.dot(e2), h: 0, r: pitch / (2 * Math.sin(Math.PI / s.teeth)) }; });
  for (let i = 0; i < circles.length; i++) for (let j = i + 1; j < circles.length; j++) {
    const d = Math.hypot(circles[i].x - circles[j].x, circles[i].y - circles[j].y);
    if (d < infos[i].tip + infos[j].tip - 0.5) return { error: `${byId.get(doc.parts.get(uids[i]).type).name} and ${byId.get(doc.parts.get(uids[j]).type).name} overlap — move them apart` };
  }
  const loop = circleLoop(circles); if (loop.error) return { error: loop.error };
  const frame = { O, e1, e2, a };
  const poly = sampleLoop(loop, circles, frame, 0.25);
  // Bars sit in the tooth gaps all the way round each sprocket's wrapped arc (gap-to-gap is exactly one pitch on the
  // pitch circle); the free spans between sprockets get a whole number of links, spread evenly.
  const fixed = []; let S = 0;
  for (const sg of loop.segs) {
    if (sg.type === 'arc' && infos[sg.c].gaps) {
      const sp = infos[sg.c], R = circles[sg.c].r;
      for (const g of sp.gaps) {
        let rel = Math.atan2(g.dot(e2), g.dot(e1)) - sg.t0; rel = ((rel % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        if (rel <= sg.sweep + 1e-9) fixed.push({ t: S + R * rel, pos: sp.center.clone().addScaledVector(g, R) });
      }
    }
    S += sg.len;
  }
  fixed.sort((x, y) => x.t - y.t);
  let pos, exact, n;
  if (fixed.length) {
    pos = []; exact = 0; n = 0;
    for (let k = 0; k < fixed.length; k++) {
      const A = fixed[k], B = fixed[(k + 1) % fixed.length];
      const t1 = k + 1 < fixed.length ? B.t : B.t + poly.length;
      const span = spanLinks([A.pos, ...polySlice(poly, A.t, t1).slice(1, -1), B.pos], pitch);
      pos.push(...span.pos.slice(0, -1)); exact += span.exact; n += span.m;
    }
  } else {
    exact = chordCount(poly, pitch); n = Math.max(4, Math.round(exact));
    pos = walkChords(poly, closingChord(poly, pitch, n), n).pos.slice(0, n);
  }
  const mats = [];
  const X = a.clone().negate();
  for (let i = 0; i < n; i++) {
    const P = pos[i], Q = pos[(i + 1) % n];
    const Z = P.clone().sub(Q).normalize(); const Y = new THREE.Vector3().crossVectors(Z, X).normalize();
    mats.push(new THREE.Matrix4().makeBasis(X, Y, Z).setPosition(P));
  }
  return { type, linkId, pitch, n, exact, slack: (n - exact) * pitch, loopLength: poly.length, mats, poly, infos, circles, frame, inside: loop.inside.map((i) => uids[i]) };
}

function slackText(pl) {
  const d = pl.slack;
  if (Math.abs(d) < 0.3) return 'fits exactly';
  if (d > 0) return `${d.toFixed(1)} mm of slack`;
  const two = pl.infos.length === 2 ? ` — move the sprockets ${(-d / 2).toFixed(1)} mm closer` : '';
  return `${(-d).toFixed(1)} mm too short, so it is tight${two}`;
}

function redraw() {
  disposeGroup(preview);
  for (const u of picks) {
    const s = sprocketInfo(u); if (!s) continue;
    preview.add(ringMarker(s.center, s.axis, NOMINAL_PITCH / (2 * Math.sin(Math.PI / s.teeth)), 0xffc21a));
  }
  if (plan && !plan.error) preview.add(lineLoop(plan.mats.map((m) => new THREE.Vector3().setFromMatrixPosition(m)), 0xffc21a));
  vp.needsRender = true;
}
function recompute() { plan = picks.length >= 2 ? planChain(picks, kind) : null; redraw(); refreshHint(); }

async function create() {
  if (!plan || plan.error) { toast(plan ? plan.error : 'Click at least two sprockets', 'warn'); return; }
  const pl = plan;
  await Promise.all([loadDef(pl.linkId), kind === 'pads' ? loadDef(PAD) : null]);
  const label = kind === 'chain' ? 'Chain' : 'Tank tread';
  checkpoint('Add ' + label.toLowerCase());
  const names = new Set([...doc.folders.values()].map((f) => f.name));
  let name = label; for (let k = 2; names.has(name); k++) name = `${label} ${k}`;
  const f = addFolder(name);
  for (const M of pl.mats) {
    addPart(pl.linkId, M, { folder: f.uid });
    if (kind === 'pads') addPart(PAD, M.clone().multiply(PAD_ON_TREAD), { folder: f.uid });
  }
  syncScene(); emit('edit');
  endTool();
  toast(`${label}: ${pl.n} links (${(pl.n * pl.pitch).toFixed(0)} mm) — ${slackText(pl)}. Added as module “${name}”.`, Math.abs(pl.slack) > pl.pitch * 0.4 ? 'warn' : 'info', 6000);
}

function chainTool() {
  injectStyles();
  picks = []; plan = null;
  // prefer already selected sprockets
  for (const u of vp.selected) if (sprocketInfo(u)) picks.push(u);
  Promise.all([loadDef(CHAIN), loadDef(TREAD)]).then(() => { if (picks.length >= 2) recompute(); }).catch(() => {});
  startTool({
    name: 'chain',
    test(hit) {
      if (!hit) return null;
      const p = doc.parts.get(hit.uid);
      return /Sprocket/i.test(byId.get(p?.type)?.name || '') ? 'ok' : 'That is not a sprocket — click the sprockets the chain goes around';
    },
    pick(hit) {
      const i = picks.indexOf(hit.uid);
      if (i >= 0) picks.splice(i, 1); else picks.push(hit.uid);
      recompute();
    },
    undoPick() { picks.pop(); recompute(); },
    hint() {
      const what = kind === 'chain' ? 'Chain' : 'Tank tread';
      let html = `<b>${what}</b> — click the sprockets it goes around (${picks.length} picked; click again to remove)`;
      if (plan && plan.error) html += ` · <span class="mech-warn">${plan.error}</span>`;
      else if (plan) {
        html += ` · <b>${plan.n} links</b>, ${slackText(plan)}`;
        if (plan.inside.length) html += ` · <span class="mech-warn">${plan.inside.length} sprocket${plan.inside.length > 1 ? 's are' : ' is'} inside the loop and won't touch the chain</span>`;
      }
      return { html, extra: segs(TYPES, kind, (v) => { kind = v; recompute(); }),
        actions: [{ label: 'Add ' + what.toLowerCase(), primary: true, run: create }, { label: 'Cancel', run: () => endTool() }] };
    },
    done: create,
    cleanup() { picks = []; plan = null; disposeGroup(preview); vp.needsRender = true; },
  });
  if (picks.length >= 2) recompute(); else redraw();
}

export function init() {
  vp.extraGroup.add(preview);
  features.chain = chainTool;
  window.cadMech = Object.assign(window.cadMech || {}, { planChain, sprocketInfo });
}
