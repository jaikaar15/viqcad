// Geometry helpers shared by chains, rubber bands and tubing: the closed loop around a set of circles (convex hull of
// circles = tangent lines + arcs), dense sampling of that loop, walking fixed-length chords along it (chain links), and a
// swept ribbon for bands.
import * as THREE from 'three';

const TAU = Math.PI * 2;

// Two unit vectors e1, e2 spanning the plane normal to a, with e1 x e2 = a (so CCW in (e1,e2) is CCW about a).
export function basisFor(a) {
  const t = Math.abs(a.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const e1 = new THREE.Vector3().crossVectors(t, a).normalize();
  const e2 = new THREE.Vector3().crossVectors(a, e1).normalize();
  return { e1, e2 };
}

// Order (CCW) in which the circles appear on their convex hull. circles: [{x, y, r}]. Returns indices; a circle that
// lies inside the loop is left out.
function hullSequence(circles) {
  const pts = [];
  circles.forEach((c, i) => {
    const n = Math.max(90, Math.min(1440, Math.round(c.r * 24)));
    for (let k = 0; k < n; k++) { const t = (k / n) * TAU; pts.push({ x: c.x + c.r * Math.cos(t), y: c.y + c.r * Math.sin(t), i }); }
  });
  pts.sort((p, q) => p.x - q.x || p.y - q.y);
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [], upper = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  for (let k = pts.length - 1; k >= 0; k--) { const p = pts[k]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  const seq = [];
  for (const p of hull) if (seq[seq.length - 1] !== p.i) seq.push(p.i);
  while (seq.length > 1 && seq[0] === seq[seq.length - 1]) seq.pop();
  return seq;
}

// Outward normal of the common tangent going from circle A to circle B with both circles on the left (CCW loop).
function tangentNormal(A, B) {
  const dx = B.x - A.x, dy = B.y - A.y; const d = Math.hypot(dx, dy);
  if (d < 1e-6) return null;
  const al = (A.r - B.r) / d; if (Math.abs(al) >= 1) return null;
  const be = Math.sqrt(1 - al * al);
  const ux = dx / d, uy = dy / d, wx = uy, wy = -ux; // w: right of travel = outward
  return { x: al * ux + be * wx, y: al * uy + be * wy };
}

/**
 * Closed loop around circles [{x, y, r, h}] in a plane (x, y in the plane, h = height along the plane normal).
 * Returns { seq, segs, length, inside:[indices not touched] } or { error }.
 * segs: {type:'line', a:{x,y,h}, b:{x,y,h}, len} | {type:'arc', c (index), t0, sweep, len}
 */
export function circleLoop(circles) {
  if (circles.length < 2) return { error: 'Pick at least two' };
  const seq = hullSequence(circles);
  if (seq.length < 2) return { error: 'One circle hides the others — pick ones that are further apart' };
  const normals = [];
  for (let k = 0; k < seq.length; k++) {
    const n = tangentNormal(circles[seq[k]], circles[seq[(k + 1) % seq.length]]);
    if (!n) return { error: 'Two of them overlap too much to wrap around' };
    normals.push(n);
  }
  const segs = []; let length = 0;
  for (let k = 0; k < seq.length; k++) {
    const A = circles[seq[k]], B = circles[seq[(k + 1) % seq.length]], n = normals[k];
    const a = { x: A.x + A.r * n.x, y: A.y + A.r * n.y, h: A.h || 0 }, b = { x: B.x + B.r * n.x, y: B.y + B.r * n.y, h: B.h || 0 };
    const len = Math.hypot(b.x - a.x, b.y - a.y, b.h - a.h);
    segs.push({ type: 'line', a, b, len }); length += len;
    const n2 = normals[(k + 1) % seq.length];
    const t0 = Math.atan2(n.y, n.x); let sweep = Math.atan2(n2.y, n2.x) - t0;
    while (sweep < 0) sweep += TAU; while (sweep >= TAU) sweep -= TAU;
    if (sweep > TAU - 1e-7) sweep = 0;
    const alen = B.r * sweep;
    segs.push({ type: 'arc', c: seq[(k + 1) % seq.length], t0, sweep, len: alen }); length += alen;
  }
  const on = new Set(seq);
  return { seq, segs, length, inside: circles.map((_, i) => i).filter((i) => !on.has(i)) };
}

// Dense closed polyline (3D) of a loop. frame: {O, e1, e2, a}. step: max spacing in mm. Returns {pts:[Vector3], s:[arc length]}
export function sampleLoop(loop, circles, frame, step = 0.5) {
  const { O, e1, e2, a } = frame;
  const to3 = (x, y, h) => O.clone().addScaledVector(e1, x).addScaledVector(e2, y).addScaledVector(a, h);
  const pts = [], owner = [];
  for (const sg of loop.segs) {
    if (sg.type === 'line') {
      const n = Math.max(1, Math.ceil(sg.len / step));
      for (let i = 0; i < n; i++) { const u = i / n; owner.push(-1); pts.push(to3(sg.a.x + (sg.b.x - sg.a.x) * u, sg.a.y + (sg.b.y - sg.a.y) * u, sg.a.h + (sg.b.h - sg.a.h) * u)); }
    } else {
      const C = circles[sg.c]; const n = Math.ceil(sg.len / step);
      for (let i = 0; i < n; i++) { const t = sg.t0 + (sg.sweep * i) / n; owner.push(sg.c); pts.push(to3(C.x + C.r * Math.cos(t), C.y + C.r * Math.sin(t), C.h || 0)); }
    }
  }
  return polyFrom(pts, owner);
}
export function polyFrom(pts, owner) {
  const s = [0];
  for (let i = 1; i <= pts.length; i++) s.push(s[i - 1] + pts[i - 1].distanceTo(pts[i % pts.length]));
  return { pts, s, owner, length: s[pts.length] };
}
// Same loop starting at point index k.
export function rotatePoly(poly, k) {
  return polyFrom([...poly.pts.slice(k), ...poly.pts.slice(0, k)], [...poly.owner.slice(k), ...poly.owner.slice(0, k)]);
}

// Walk n chords of Euclidean length p along a closed polyline, starting at its first point.
// Returns {pos:[Vector3] (n+1 points), end: arc-length parameter reached (may exceed the loop length)}.
export function walkChords(poly, p, n) {
  const { pts, s } = poly; const N = pts.length, L = poly.length;
  const P = (i) => pts[((i % N) + N) % N];
  const S = (i) => s[((i % N) + N) % N] + Math.floor(i / N) * L;
  let idx = 0, u = 0; const cur = pts[0].clone(); const out = [cur.clone()]; let end = 0; const ends = [0];
  const d = new THREE.Vector3(), f = new THREE.Vector3();
  for (let k = 0; k < n; k++) {
    let found = false;
    for (let guard = 0; guard < N * 2; guard++) {
      const A = P(idx), B = P(idx + 1);
      if (B.distanceTo(cur) >= p) {
        // solve |A + t(B-A) - cur| = p for t in [u, 1], larger root
        d.subVectors(B, A); f.subVectors(A, cur);
        const qa = d.lengthSq(), qb = 2 * f.dot(d), qc = f.lengthSq() - p * p;
        const disc = Math.max(0, qb * qb - 4 * qa * qc);
        let t = (-qb + Math.sqrt(disc)) / (2 * qa); t = Math.max(u, Math.min(1, t));
        cur.copy(A).addScaledVector(d, t); u = t;
        end = S(idx) + (S(idx + 1) - S(idx)) * t;
        found = true; break;
      }
      idx++; u = 0;
    }
    if (!found) break;
    out.push(cur.clone()); ends.push(end);
  }
  return { pos: out, end, ends };
}

// How many chords of length p fit around the loop (fractional), e.g. 47.3 links.
export function chordCount(poly, p) {
  const L = poly.length;
  const { ends } = walkChords(poly, p, Math.ceil(L / p) * 2 + 4);
  for (let k = 1; k < ends.length; k++) if (ends[k] >= L) return k - 1 + (L - ends[k - 1]) / Math.max(1e-6, ends[k] - ends[k - 1]);
  return ends.length - 1;
}

// Chord length p' so that exactly n chords close the loop (bisection).
export function closingChord(poly, p, n) {
  let lo = p * 0.7, hi = p * 1.3;
  for (let it = 0; it < 48; it++) {
    const mid = (lo + hi) / 2; const { end } = walkChords(poly, mid, n);
    if (end > poly.length) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

// Ribbon (flattened tube) swept along a closed polyline. axisAt(i) gives the band's width direction at point i.
export function ribbonGeometry(pts, axisAt, width, thick, seg = 10) {
  const n = pts.length; const pos = new Float32Array(n * seg * 3), nrm = new Float32Array(n * seg * 3);
  const t = new THREE.Vector3(), out = new THREE.Vector3(), w = new THREE.Vector3(), v = new THREE.Vector3(), nn = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    t.subVectors(pts[(i + 1) % n], pts[(i - 1 + n) % n]).normalize();
    const a = axisAt(i);
    out.crossVectors(t, a); if (out.lengthSq() < 1e-9) out.set(1, 0, 0); out.normalize();
    w.crossVectors(out, t).normalize(); // width direction, perpendicular to the path
    for (let k = 0; k < seg; k++) {
      const ph = (k / seg) * TAU; const c = Math.cos(ph), s = Math.sin(ph);
      v.copy(pts[i]).addScaledVector(out, (c * thick) / 2).addScaledVector(w, (s * width) / 2);
      // normal of an ellipse: (c/rx, s/ry)
      nn.copy(out).multiplyScalar(c / (thick / 2)).addScaledVector(w, s / (width / 2)).normalize();
      const j = (i * seg + k) * 3; pos[j] = v.x; pos[j + 1] = v.y; pos[j + 2] = v.z; nrm[j] = nn.x; nrm[j + 1] = nn.y; nrm[j + 2] = nn.z;
    }
  }
  const idx = [];
  for (let i = 0; i < n; i++) for (let k = 0; k < seg; k++) {
    const a = i * seg + k, b = i * seg + ((k + 1) % seg), c = ((i + 1) % n) * seg + k, d = ((i + 1) % n) * seg + ((k + 1) % seg);
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setIndex(idx); g.computeBoundingSphere();
  return g;
}

export function disposeGroup(g) {
  for (const c of [...g.children]) { g.remove(c); c.traverse((o) => { if (o.geometry && !o.userData.keepGeom) o.geometry.dispose(); }); }
}

// ---------- open polylines (a chain span between two fixed bars) ----------
function walkOpen(pts, p, n) {
  let idx = 0, u = 0; const cur = pts[0].clone(); const out = [cur.clone()];
  const d = new THREE.Vector3(), f = new THREE.Vector3();
  for (let k = 0; k < n; k++) {
    let found = false;
    while (idx < pts.length - 1) {
      const A = pts[idx], B = pts[idx + 1];
      if (B.distanceTo(cur) >= p) {
        d.subVectors(B, A); f.subVectors(A, cur);
        const qa = d.lengthSq(), qb = 2 * f.dot(d), qc = f.lengthSq() - p * p;
        let t = (-qb + Math.sqrt(Math.max(0, qb * qb - 4 * qa * qc))) / (2 * qa); t = Math.max(u, Math.min(1, t));
        cur.copy(A).addScaledVector(d, t); u = t; found = true; break;
      }
      idx++; u = 0;
    }
    if (!found) return { pos: out, done: false, idx, u };
    out.push(cur.clone());
  }
  return { pos: out, done: true, idx, u };
}
// progress along an open polyline as a number: segment index + fraction
const prog = (r) => r.idx + r.u;
/**
 * Lay links of pitch p from pts[0] to pts[last] (both fixed). Returns {pos (incl. both ends), m, exact}.
 * exact = how many links the span really needs (fractional); m = the whole number used.
 */
export function spanLinks(pts, p) {
  const last = pts.length - 1;
  // exact count: walk with p until we run off the end
  let m0 = 0; let r = walkOpen(pts, p, 1);
  while (r.done) { m0++; r = walkOpen(pts, p, m0 + 1); if (m0 > 2000) break; }
  const prev = walkOpen(pts, p, m0).pos[m0]; const rest = prev.distanceTo(pts[last]);
  const exact = m0 + rest / p;
  const m = Math.max(1, Math.round(exact));
  // chord length so that exactly m chords end at the last point
  let lo = p * 0.5, hi = p * 1.6;
  for (let it = 0; it < 50; it++) {
    const mid = (lo + hi) / 2; const w = walkOpen(pts, mid, m);
    if (!w.done) { hi = mid; continue; }
    // compare the end of the walk with the end of the polyline: still short of it -> chord too small
    const endD = w.pos[m].distanceTo(pts[last]);
    if (endD < 1e-6 || prog(w) >= last) hi = mid; else lo = mid;
  }
  const pos = walkOpen(pts, (lo + hi) / 2, m).pos.slice(0, m);
  pos.push(pts[last].clone());
  return { pos, m, exact };
}
// point at arc-length t along a closed dense polyline (t wraps)
export function pointAt(poly, t) {
  const L = poly.length; t = ((t % L) + L) % L;
  let lo = 0, hi = poly.pts.length; // s[lo] <= t < s[hi]
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (poly.s[mid] <= t) lo = mid; else hi = mid; }
  const A = poly.pts[lo], B = poly.pts[(lo + 1) % poly.pts.length]; const seg = poly.s[lo + 1] - poly.s[lo];
  return A.clone().lerp(B, seg > 0 ? (t - poly.s[lo]) / seg : 0);
}
// dense points of a closed polyline between arc-lengths t0 < t1 (t1 may exceed the loop length)
export function polySlice(poly, t0, t1) {
  const L = poly.length; const out = [pointAt(poly, t0)];
  const n = poly.pts.length;
  for (let lap = 0; lap <= 1; lap++) for (let i = 0; i < n; i++) { const s = poly.s[i] + lap * L; if (s > t0 + 1e-6 && s < t1 - 1e-6) out.push(poly.pts[i].clone()); }
  out.push(pointAt(poly, t1));
  return out;
}
