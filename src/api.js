// A small scripting API on window.cad — used for testing now and by the Codex co-designer later.
import * as THREE from 'three';
import { doc, serialize, load, checkpoint, addPart, removeParts, emit } from './doc.js';
import { vp, syncScene, fitView, viewFrom, setOrtho } from './viewport.js';
import { catalog, byId, loadDef, getDefSync, searchParts } from './library.js';
import { select, selectedParts, placementState, startPlacement, cancelPlacement } from './interact.js';
import { connectionGraph, partConn, findOverlaps, worldConn, solveSnap, nearestConn, overlapCount, shaftBore, stuckPins } from './snap.js';
import { project } from './viewport.js';
import { preload } from './files.js';
import { renderThumb } from './thumbs.js';
import { aoUniforms, volumeInfo } from './ao.js';
import { features } from './features.js';
import { checkData } from './feat-check.js';
import * as codeRobot from './code/robot.js';
import * as codeSim from './code/sim.js';
import * as codeApi from './code/vexapi.js';
import * as codePy from './code/python.js';

export function installAPI() {
  window.cad = {
    THREE, doc, vp, features, check: checkData, ao: aoUniforms, aoInfo: volumeInfo, code: { ...codeRobot, ...codeSim, ...codeApi, ...codePy }, catalog, byId, loadDef, getDefSync, searchParts, serialize, syncScene,
    load(data) { load(data); syncScene(); emit('load'); }, fitView, viewFrom, setOrtho, select, selectedParts, connectionGraph, partConn, findOverlaps, overlapCount, shaftBore, stuckPins, worldConn, preload, placementState, startPlacement, cancelPlacement,
    async add(type, matrix, opts = {}) { await loadDef(type); checkpoint('Add'); const p = addPart(type, matrix || new THREE.Matrix4(), opts); syncScene(); emit('edit'); return p.uid; },
    remove(uids) { checkpoint('Delete'); removeParts(uids); syncScene(); emit('edit'); },
    // Where would a part of `type` snap if hovered at world `point` on part `hitUid`? (testing and the AI co-designer)
    async snapAt(type, hitUid, point, normal = [0, 0, 1], grab = null) {
      const def = await loadDef(type); const pt = new THREE.Vector3(...point);
      const grabConn = grab ?? nearestConn(def, def.center);
      const r = solveSnap({ anchor: { def, q0: new THREE.Quaternion(), grabConn }, hit: { uid: hitUid, point: pt, normal: new THREE.Vector3(...normal) }, screen: project, cursor: project(pt), exclude: new Set() });
      if (!r) return null;
      const pos = new THREE.Vector3(), q = new THREE.Quaternion(); r.M.decompose(pos, q, new THREE.Vector3());
      return { valid: r.valid, pos: pos.toArray().map((v) => +v.toFixed(3)), quat: q.toArray().map((v) => +v.toFixed(3)), via: r.mc.t + '→' + r.tc.t, M: r.M.toArray() };
    },
    // Developer tool: render every catalogue thumbnail and post them to tools/thumb-bake.mjs.
    async bakeThumbs(size = 128) {
      const out = {}; const cv = document.createElement('canvas'); cv.width = cv.height = size; const g = cv.getContext('2d');
      for (const p of catalog) {
        if (p.procedural) continue;
        const url = await renderThumb(p.id); if (!url) continue;
        const img = new Image(); img.src = url; await img.decode();
        g.clearRect(0, 0, size, size); g.drawImage(img, 0, 0, size, size); out[p.id] = cv.toDataURL('image/webp', 0.82);
      }
      const r = await fetch('/thumbs', { method: 'POST', body: JSON.stringify(out) }); return r.text();
    },
    find(q) { return searchParts(q).map((p) => ({ id: p.id, name: p.name })); },
  };
}
