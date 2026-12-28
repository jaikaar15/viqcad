// The motion solver: works out how a mechanism moves when its motors turn. Only maths, no parts or screen here;
// feat-motion-kin.js reads the robot and hands over bodies, axles, gears and motors.
//
// The mechanism
//  - bodies: groups of parts that move as one, 0..nb-1, all standing still in the pose the robot was drawn in;
//  - axles: a line several bodies turn about (or, with slide, a straight rail they slide along);
//  - motors: turn body `out` against body `base` about direction d;
//  - relations: kx * rel(x, cx) + ky * rel(y, cy) = 0. rel(x, c) is how far x has turned about dx as seen from its
//    carrier c, so a gear pair on a moving arm, a chain, a bevel pair in a differential or a rack are all one line.
//
// How it is solved
//  1. A tree over the bodies: each axle hangs its bodies on the first one reached, each with one joint angle q.
//     A body reached a second way closes a loop (a linkage): its axle has to stay in line with where it already is.
//  2. Motors and relations are linear in q. Elimination writes every q as P * theta + N * z: theta are the motor angles,
//     z what is left over. A relation left with only motors in it is a rule between motors (geared together, or jammed).
//  3. What is still free: heavy things that hang off their axle stay where they are, and the rest shares the turning
//     evenly (the two sides of a differential).
//  4. Loops are solved for z at every step, starting from where the linkage was heading, so it goes through its dead
//     points the right way. When a loop can't be closed any more, the motor has reached the end of the travel.

const GAP_OK = 0.3;      // mm a pin may sit off its hole: real models are often drawn a little off
const STEP = 0.06;       // rad (or 3 mm) a linkage joint may move per solver step
const LOAD_MIN = 60;     // g * mm: from here a body hangs off its axle rather than spinning on it
const SLIDE_SCALE = 50;  // mm of sliding that count like one radian of turning

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mulT = (T, p) => [T[0] * p[0] + T[1] * p[1] + T[2] * p[2] + T[3], T[4] * p[0] + T[5] * p[1] + T[6] * p[2] + T[7], T[8] * p[0] + T[9] * p[1] + T[10] * p[2] + T[11]];
const rotT = (T, p) => [T[0] * p[0] + T[1] * p[1] + T[2] * p[2], T[4] * p[0] + T[5] * p[1] + T[6] * p[2], T[8] * p[0] + T[9] * p[1] + T[10] * p[2]];
const IDENT = Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0);

/** T * (turning by q about the joint's line, or sliding by q along it). 3x4 matrices, row by row. */
export function turn(T, J, q) {
  const o = new Float64Array(12); const d = J.d, p = J.p;
  if (J.slide) { o.set(T); const v = rotT(T, d); o[3] += v[0] * q; o[7] += v[1] * q; o[11] += v[2] * q; return o; }
  const c = Math.cos(q), s = Math.sin(q), t = 1 - c; const [x, y, z] = d;
  const R = [c + x * x * t, x * y * t - z * s, x * z * t + y * s, y * x * t + z * s, c + y * y * t, y * z * t - x * s, z * x * t - y * s, z * y * t + x * s, c + z * z * t];
  const e = [p[0] - R[0] * p[0] - R[1] * p[1] - R[2] * p[2], p[1] - R[3] * p[0] - R[4] * p[1] - R[5] * p[2], p[2] - R[6] * p[0] - R[7] * p[1] - R[8] * p[2]];
  for (let r = 0; r < 3; r++) {
    const a = T[r * 4], b = T[r * 4 + 1], g = T[r * 4 + 2];
    for (let k = 0; k < 3; k++) o[r * 4 + k] = a * R[k] + b * R[3 + k] + g * R[6 + k];
    o[r * 4 + 3] = a * e[0] + b * e[1] + g * e[2] + T[r * 4 + 3];
  }
  return o;
}

/** Eigenvalues and vectors (columns of V) of a symmetric n*n matrix, Jacobi's way. */
export function eigen(A0, n) {
  const A = Float64Array.from(A0), V = new Float64Array(n * n); for (let i = 0; i < n; i++) V[i * n + i] = 1;
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0, dia = 0; for (let i = 0; i < n; i++) { dia += A[i * n + i] ** 2; for (let j = i + 1; j < n; j++) off += A[i * n + j] ** 2; }
    if (off <= 1e-24 * (dia + 1e-300)) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      const g = A[p * n + q]; if (Math.abs(g) < 1e-300) continue;
      const h = (A[q * n + q] - A[p * n + p]) / (2 * g); const t = (h >= 0 ? 1 : -1) / (Math.abs(h) + Math.sqrt(h * h + 1)); const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { const a = A[k * n + p], b = A[k * n + q]; A[k * n + p] = c * a - s * b; A[k * n + q] = s * a + c * b; }
      for (let k = 0; k < n; k++) { const a = A[p * n + k], b = A[q * n + k]; A[p * n + k] = c * a - s * b; A[q * n + k] = s * a + c * b; }
      for (let k = 0; k < n; k++) { const a = V[k * n + p], b = V[k * n + q]; V[k * n + p] = c * a - s * b; V[k * n + q] = s * a + c * b; }
    }
  }
  return { w: Float64Array.from({ length: n }, (_, i) => A[i * n + i]), V };
}
/** Solve A x = b for a symmetric positive A (n*n). null when it isn't positive. */
function cholSolve(A, b, n) {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = A[i * n + j]; for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
    if (i === j) { if (!(s > 0)) return null; L[i * n + i] = Math.sqrt(s); } else L[i * n + j] = s / L[j * n + j];
  }
  const x = Float64Array.from(b);
  for (let i = 0; i < n; i++) { for (let k = 0; k < i; k++) x[i] -= L[i * n + k] * x[k]; x[i] /= L[i * n + i]; }
  for (let i = n - 1; i >= 0; i--) { for (let k = i + 1; k < n; k++) x[i] -= L[k * n + i] * x[k]; x[i] /= L[i * n + i]; }
  return x;
}

/**
 * input: { nb, score:[per body: the highest is the one that stands still], mass:[g], com:[[x,y,z]],
 *          axles:[{p, d, m:[bodies], slide}], motors:[{out, base, d}],
 *          rels:[{x, cx, dx, kx, y, cy, dy, ky, slideY, tag}] }
 */
export function buildMechanism(input) {
  const { nb, axles, motors } = input; const nm = motors.length;

  // ---------------- 1. the tree ----------------
  const axOf = Array.from({ length: nb }, () => []);
  axles.forEach((a, i) => { for (const b of a.m) axOf[b].push(i); });
  const joints = [], closures = [], order = [], root = new Int32Array(nb).fill(-1), up = new Int32Array(nb).fill(-1), path = Array.from({ length: nb }, () => []);
  {
    const done = new Uint8Array(axles.length); const byScore = [...Array(nb).keys()].sort((a, b) => input.score[b] - input.score[a]);
    for (const r of byScore) {
      if (root[r] >= 0) continue; root[r] = r; const q = [r];
      for (let h = 0; h < q.length; h++) {
        const b = q[h]; order.push(b); const next = [];
        for (const ai of axOf[b]) {
          if (done[ai]) continue; done[ai] = 1; const a = axles[ai];
          for (const m of a.m) {
            if (m === b) continue;
            if (root[m] >= 0) { closures.push({ ax: ai, a: b, b: m, p: a.p, d: a.d, slide: !!a.slide }); continue; }
            root[m] = r; up[m] = joints.length; path[m] = [...path[b], joints.length]; joints.push({ i: joints.length, ax: ai, hub: b, child: m, p: a.p, d: a.d, slide: !!a.slide }); next.push(m);
          }
        }
        next.sort((x, y) => input.score[y] - input.score[x]); q.push(...next);
      }
    }
  }
  const nj = joints.length;
  // how much of a load hangs on each joint: weight times how far its middle is off the axle (nothing for a wheel)
  const load = new Float64Array(nj);
  {
    const M = Float64Array.from(input.mass), C = input.com.map((c, b) => [c[0] * M[b], c[1] * M[b], c[2] * M[b]]);
    for (let i = order.length - 1; i >= 0; i--) {
      const b = order[i]; if (up[b] < 0) continue; const J = joints[up[b]];
      if (J.slide) load[J.i] = M[b] * SLIDE_SCALE; else { const v = [C[b][0] - J.p[0] * M[b], C[b][1] - J.p[1] * M[b], C[b][2] - J.p[2] * M[b]]; const c = cross(v, J.d); load[J.i] = Math.hypot(c[0], c[1], c[2]); }
      M[J.hub] += M[b]; for (let k = 0; k < 3; k++) C[J.hub][k] += C[b][k];
    }
  }
  // how far x turned about d as seen from c, as a sum of joints: [[joint, sign]], or null when that isn't a plain sum
  const rel = (x, c, d, slide) => {
    if (root[x] !== root[c]) return null; const A = path[x], B = path[c]; let k = 0; while (k < A.length && k < B.length && A[k] === B[k]) k++;
    const out = [];
    for (const [L, s] of [[A, 1], [B, -1]]) for (let i = k; i < L.length; i++) {
      const J = joints[L[i]]; const w = dot(J.d, d);
      if (slide) { if (!J.slide) return null; if (Math.abs(w) > 1e-6) out.push([J.i, s * w]); continue; }
      if (J.slide) continue; if (Math.abs(w) < 0.99) return null; out.push([J.i, s * Math.sign(w)]);
    }
    return out;
  };

  // ---------------- 2. motors, gears and chains ----------------
  // expr[j]: q_j = N[j] . z + P[j] . theta. Joints nothing refers to stay at rest and are left out.
  const N = Array.from({ length: nj }, () => null), P = Array.from({ length: nj }, () => new Float64Array(nm));
  const rows = []; const skipped = [];
  motors.forEach((mo, m) => {
    if (mo.out == null || mo.out === mo.base) return; const r = rel(mo.out, mo.base, mo.d); if (!r || !r.length) { skipped.push({ motor: m }); return; }
    const t = new Float64Array(nm); t[m] = -1; rows.push({ q: r, t, motor: m, tag: null });
  });
  for (const g of input.rels) {
    const a = rel(g.x, g.cx, g.dx, false), b = rel(g.y, g.cy, g.dy, !!g.slideY); if (!a || !b) { skipped.push({ rel: g }); continue; }
    rows.push({ q: [...a.map(([j, s]) => [j, s * g.kx]), ...b.map(([j, s]) => [j, s * g.ky])], t: new Float64Array(nm), motor: -1, tag: g.tag, rel: g });
  }
  const active = new Set(); for (const r of rows) for (const [j] of r.q) active.add(j);
  for (const c of closures) { c.k = 0; const A = path[c.a], B = path[c.b]; while (c.k < A.length && c.k < B.length && A[c.k] === B[c.k]) c.k++; c.A = A.slice(c.k); c.B = B.slice(c.k); for (const j of c.A) active.add(j); for (const j of c.B) active.add(j); }
  const act = [...active].sort((a, b) => a - b); const nz = act.length; const idx = new Map(act.map((j, i) => [j, i]));
  for (const j of act) { N[j] = new Float64Array(nz); N[j][idx.get(j)] = 1; }
  const pivoted = new Uint8Array(nz); const depth = new Float64Array(nz).fill(Infinity);
  const compat = []; // rules between motors: {t: Float64Array(nm), tag, why}
  const reduce = (r) => { const q = new Float64Array(nz), t = Float64Array.from(r.t); for (const [j, c] of r.q) { const n = N[j], p = P[j]; for (let i = 0; i < nz; i++) q[i] += c * n[i]; for (let m = 0; m < nm; m++) t[m] += c * p[m]; } return { q, t }; };
  const free = (q) => { const o = []; for (let i = 0; i < nz; i++) if (Math.abs(q[i]) > 1e-9) o.push(i); return o; };
  const insert = (q, t, d, want) => { // solve the row for its lightest free joint and put that everywhere
    const f = free(q); if (!f.length) return false;
    const v = want != null && Math.abs(q[want]) > 1e-9 ? want : f.reduce((a, b) => (load[act[b]] < load[act[a]] - 1e-9 ? b : a)); const c = q[v];
    const eq = new Float64Array(nz), et = new Float64Array(nm); for (const i of f) if (i !== v) eq[i] = -q[i] / c; for (let m = 0; m < nm; m++) et[m] = -t[m] / c;
    for (const j of act) { const n = N[j], k = n[v]; if (!k) continue; n[v] = 0; for (let i = 0; i < nz; i++) if (eq[i]) n[i] += k * eq[i]; for (let m = 0; m < nm; m++) P[j][m] += k * et[m]; }
    pivoted[v] = 1; depth[v] = d; return true;
  };
  {
    // in the order the power flows, so a jam is found where the trains meet, and a wheel belongs to its nearest motor
    const left = rows.slice();
    while (left.length) {
      let best = -1, bk = null, br = null;
      for (let i = 0; i < left.length; i++) {
        const r = left[i], red = reduce(r), f = free(red.q); const drives = red.t.some((x) => Math.abs(x) > 1e-9); let d = 0;
        for (const [j] of r.q) { const k = idx.get(j); if (pivoted[k] && Number.isFinite(depth[k])) d = Math.max(d, depth[k]); }
        const key = [r.motor >= 0 && f.length ? 0 : f.length === 0 ? 1 : f.length === 1 && drives ? 2 : drives ? 3 : 4, d, r.motor >= 0 ? load[r.q[0][0]] * 0 + r.motor : 0];
        if (!bk || key[0] < bk[0] || (key[0] === bk[0] && (key[1] < bk[1] || (key[1] === bk[1] && key[2] < bk[2])))) { best = i; bk = key; br = { ...red, d }; }
      }
      const r = left.splice(best, 1)[0];
      if (!insert(br.q, br.t, br.d + 1)) { const top = Math.max(...br.t.map(Math.abs)); const size = Math.max(...r.q.map(([, c]) => Math.abs(c)), 1e-9); if (top > 1e-6 * size) compat.push({ t: br.t, tag: r.tag, motor: r.motor }); }
    }
  }

  // ---------------- closing loops ----------------
  // the points that have to stay together, and how each joint moves them
  for (const c of closures) {
    const e = Math.abs(c.d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]; const e1 = unit(cross(c.d, e)); const at = (k, v) => [c.p[0] + k * v[0], c.p[1] + k * v[1], c.p[2] + k * v[2]];
    c.pts = c.slide ? [at(0, c.d), at(30, c.d), at(30, e1)] : [at(-15, c.d), at(15, c.d)]; c.rows = 3 * c.pts.length;
  }
  const walk = (list, q) => { let T = IDENT; const w = []; for (const j of list) { const J = joints[j]; w.push({ j, p: mulT(T, J.p), d: rotT(T, J.d), slide: J.slide }); T = turn(T, J, q[j]); } return { T, w }; };
  // r: gaps (3 per point); J: d(gap)/d(q_j) as [{j, v:[x,y,z] per point}]
  const loopGap = (c, q, jac) => {
    const A = walk(c.A, q), B = walk(c.B, q); const r = new Float64Array(c.rows); const cols = jac ? new Map() : null; const ax = c.slide ? rotT(A.T, c.d) : null;
    const flat = (v) => { if (!ax) return v; const k = dot(v, ax); return [v[0] - k * ax[0], v[1] - k * ax[1], v[2] - k * ax[2]]; };
    c.pts.forEach((p, i) => {
      const a = mulT(A.T, p), b = mulT(B.T, p); const g = flat([a[0] - b[0], a[1] - b[1], a[2] - b[2]]); r.set(g, 3 * i);
      if (jac) for (const [side, x, s] of [[A, a, 1], [B, b, -1]]) for (const w of side.w) { const v = flat(w.slide ? w.d : cross(w.d, [x[0] - w.p[0], x[1] - w.p[1], x[2] - w.p[2]])); let col = cols.get(w.j); if (!col) cols.set(w.j, (col = new Float64Array(c.rows))); for (let k = 0; k < 3; k++) col[3 * i + k] += s * v[k]; }
    });
    return { r, cols };
  };
  const gapOf = (r) => { let g = 0; for (let i = 0; i < r.length; i += 3) g = Math.max(g, Math.hypot(r[i], r[i + 1], r[i + 2])); return g; };
  const zero = new Float64Array(nj);
  const metric = (j) => (joints[j].slide ? 1 / (SLIDE_SCALE * SLIDE_SCALE) : 1);
  for (const c of closures) c.J0 = loopGap(c, zero, true).cols;

  // free variables that belong together: they share a loop or a gear train
  const split = () => {
    const f = []; for (let i = 0; i < nz; i++) if (!pivoted[i]) f.push(i);
    const g = new Map(f.map((i) => [i, i])); const find = (x) => { while (g.get(x) !== x) { g.set(x, g.get(g.get(x))); x = g.get(x); } return x; }; const join = (l) => { for (let i = 1; i < l.length; i++) { const a = find(l[0]), b = find(l[i]); if (a !== b) g.set(b, a); } };
    for (const j of act) { const l = free(N[j]); if (l.length > 1) join(l); }
    const vars = closures.map((c) => { const s = new Set(); for (const j of c.J0.keys()) for (const i of free(N[j])) s.add(i); return [...s]; }); for (const l of vars) join(l);
    const out = new Map(); const add = (k) => { let b = out.get(k); if (!b) out.set(k, (b = { V: [], loops: [] })); return b; };
    for (const i of f) add(find(i)).V.push(i); closures.forEach((c, i) => add(vars[i].length ? find(vars[i][0]) : 'c' + i).loops.push(c));
    return [...out.values()];
  };
  // normal matrix of a block's loops at joint angles q: J^T J over its free variables, J^T J_theta, J^T r
  const normal = (b, q, withTheta) => {
    const k = b.V.length; const A = new Float64Array(k * k), g = new Float64Array(k), B = withTheta ? new Float64Array(k * nm) : null, Tt = withTheta ? new Float64Array(nm * nm) : null; let sum = 0, gap = 0;
    for (const c of b.loops) {
      const { r, cols } = loopGap(c, q, true); const Jz = new Float64Array(c.rows * k), Jt = withTheta ? new Float64Array(c.rows * nm) : null;
      for (const [j, col] of cols) { const n = N[j]; for (let v = 0; v < k; v++) { const w = n[b.V[v]]; if (w) for (let i = 0; i < c.rows; i++) Jz[i * k + v] += col[i] * w; } if (Jt) for (let m = 0; m < nm; m++) { const w = P[j][m]; if (w) for (let i = 0; i < c.rows; i++) Jt[i * nm + m] += col[i] * w; } }
      for (let i = 0; i < c.rows; i++) { sum += r[i] * r[i]; for (let v = 0; v < k; v++) { const a = Jz[i * k + v]; if (!a) continue; g[v] += a * r[i]; for (let w = 0; w <= v; w++) A[v * k + w] += a * Jz[i * k + w]; if (B) for (let m = 0; m < nm; m++) B[v * nm + m] += a * Jt[i * nm + m]; } if (Tt) for (let m = 0; m < nm; m++) for (let n2 = 0; n2 < nm; n2++) Tt[m * nm + n2] += Jt[i * nm + m] * Jt[i * nm + n2]; }
      gap = Math.max(gap, gapOf(r));
    }
    for (let v = 0; v < k; v++) for (let w = 0; w < v; w++) A[w * k + v] = A[v * k + w];
    return { A, g, B, Tt, sum, gap };
  };
  // how much each free variable turns things: joints it moves, with sliding scaled to turning
  const weigh = (b) => { const k = b.V.length, D = new Float64Array(k * k), H = new Float64Array(k * nm); for (const j of act) { const n = N[j], w = metric(j); for (let v = 0; v < k; v++) { const a = n[b.V[v]] * w; if (!a) continue; for (let u = 0; u < k; u++) D[v * k + u] += a * n[b.V[u]]; for (let m = 0; m < nm; m++) H[v * nm + m] += a * P[j][m]; } } return { D, H }; };
  // directions the loops of a block leave free (columns), from how stiff each direction is in mm per radian
  const loose = (A, D, k) => { const s = Float64Array.from({ length: k }, (_, i) => 1 / Math.sqrt(D[i * k + i] || 1)); const S = Float64Array.from(A, (x, i) => x * s[Math.floor(i / k)] * s[i % k]); const { w, V } = eigen(S, k); const out = []; for (let e = 0; e < k; e++) if (w[e] < 1.5 * 1.5) { const v = new Float64Array(k); for (let i = 0; i < k; i++) v[i] = V[i * k + e] * s[i]; out.push(v); } return out; };

  // ---------------- 3. what is free: hanging things stay, spinning things share ----------------
  const held = [];
  const hold = (skip) => {
    for (const b of split()) {
      const k = b.V.length; if (!k) continue;
      let F = b.loops.length ? loose(normal(b, zero).A, weigh(b).D, k) : b.V.map((_, i) => { const v = new Float64Array(k); v[i] = 1; return v; });
      if (!F.length) continue;
      const cand = act.filter((j) => load[j] > LOAD_MIN && !skip.has(j) && b.V.some((v) => Math.abs(N[j][v]) > 1e-9)).sort((x, y) => load[y] - load[x]);
      for (const j of cand) {
        if (!F.length) break; const c = F.map((v) => { let s = 0; for (let i = 0; i < k; i++) s += N[j][b.V[i]] * v[i]; return s; }); const big = c.reduce((a, x, i) => (Math.abs(x) > Math.abs(c[a]) ? i : a), 0); if (Math.abs(c[big]) < 1e-3) continue;
        held.push({ j, loop: b.loops.length > 0 }); const piv = F[big]; F = F.filter((_, i) => i !== big).map((v, i) => { const w = c[i < big ? i : i + 1] / c[big]; return v.map((x, q) => x - w * piv[q]); });
      }
    }
    for (const h of held) { const r = reduce({ q: [[h.j, 1]], t: new Float64Array(nm) }); h.ok = insert(r.q, r.t, Infinity); }
  };
  const saved = { N: act.map((j) => Float64Array.from(N[j])), P: act.map((j) => Float64Array.from(P[j])), piv: Uint8Array.from(pivoted) };
  const unhold = () => { act.forEach((j, i) => { N[j].set(saved.N[i]); P[j].set(saved.P[i]); }); pivoted.set(saved.piv); held.length = 0; };

  // ---------------- 4. loops, step by step ----------------
  let blocks = []; const theta = new Float64Array(nm), q = new Float64Array(nj);
  const prepare = (skip) => {
    hold(skip); blocks = [];
    for (const b of split()) {
      const k = b.V.length; const { D, H } = weigh(b);
      if (!b.loops.length) { // no loop: share evenly, once and for all
        const G = share(D, H, k); for (const j of act) { const n = N[j]; for (let v = 0; v < k; v++) { const w = n[b.V[v]]; if (!w) continue; for (let m = 0; m < nm; m++) P[j][m] += w * G[v * nm + m]; n[b.V[v]] = 0; } } continue;
      }
      b.k = k; b.D = D; b.H = H; b.js = [...new Set(b.loops.flatMap((c) => [...c.J0.keys()]))]; b.all = act.filter((j) => b.V.some((v) => N[j][v])); b.driven = b.js.some((j) => P[j].some((x) => Math.abs(x) > 1e-9));
      b.z = new Float64Array(k); b.was = null; b.dth = new Float64Array(nm); b.free = k ? loose(normal(b, zero).A, D, k).length : 0; if (b.driven) blocks.push(b);
    }
    // tidy what elimination left behind, so 1e-17 never counts as moving
    for (const j of act) for (let m = 0; m < nm; m++) if (Math.abs(P[j][m]) < 1e-10) P[j][m] = 0;
  };
  function share(D, H, k) { // z = G theta with the least turning in all
    const G = new Float64Array(k * nm); if (!H.some((x) => Math.abs(x) > 1e-12)) return G; const A = Float64Array.from(D); for (let i = 0; i < k; i++) A[i * k + i] += 1e-12;
    for (let m = 0; m < nm; m++) { const x = cholSolve(A, Float64Array.from({ length: k }, (_, v) => -H[v * nm + m]), k); if (x) for (let v = 0; v < k; v++) G[v * nm + m] = x[v]; } return G;
  }
  const jointAngle = (j, th, b, z) => { let s = 0; const p = P[j]; for (let m = 0; m < nm; m++) if (p[m]) s += p[m] * th[m]; if (b) { const n = N[j]; for (let v = 0; v < b.k; v++) s += n[b.V[v]] * z[v]; } return s; };
  const tmp = new Float64Array(nj);
  /** Close a block's loops at motor angles th, starting from z. Returns { z, gap }. */
  const close = (b, th, z0) => {
    const k = b.k; let z = Float64Array.from(z0); const at = (x) => { for (const j of b.js) tmp[j] = jointAngle(j, th, b, x); return normal(b, tmp); };
    let s = at(z), lam = 1e-7;
    for (let it = 0; it < 40 && k && s.sum > 1e-14; it++) {
      let tr = 0; for (let i = 0; i < k; i++) tr = Math.max(tr, s.A[i * k + i] / (b.D[i * k + i] || 1)); let ok = false;
      for (let tries = 0; tries < 9 && !ok; tries++) {
        const A = Float64Array.from(s.A); for (let i = 0; i < k * k; i++) A[i] += lam * tr * b.D[i]; for (let i = 0; i < k; i++) A[i * k + i] += 1e-12 * tr;
        const dz = cholSolve(A, s.g.map((x) => -x), k); if (!dz) { lam = Math.max(lam * 10, 1e-9); continue; }
        const big = Math.max(...dz.map(Math.abs)); const c = big > 0.5 ? 0.5 / big : 1; const zn = z.map((x, i) => x + c * dz[i]); const sn = at(zn);
        if (sn.sum < s.sum) { const slow = sn.sum > s.sum * 0.9999; z = zn; s = sn; lam = Math.max(1e-10, lam * 0.2); ok = !slow; if (slow) return { z, gap: s.gap }; } else lam *= 10;
      }
      if (!ok) break;
    }
    return { z, gap: s.gap };
  };
  const moveOf = (b, th0, z0, th1, z1) => { let w = 0; for (const j of b.js) w = Math.max(w, Math.abs(jointAngle(j, th1, b, z1) - jointAngle(j, th0, b, z0)) * Math.sqrt(metric(j))); return w; };
  let lastGap = 0;
  /** One small step of every loop to motor angles th; false (and nothing changed) when one can't be closed. */
  const stepBlocks = (th) => {
    const next = []; let gap = 0;
    for (const b of blocks) {
      const d = th.map((x, m) => x - theta[m]); if (!b.js.some((j) => P[j].some((p, m) => p && d[m]))) { next.push(null); continue; }
      const starts = []; let dd = 0, dl = 0; for (let m = 0; m < nm; m++) { dd += d[m] * b.dth[m]; dl += b.dth[m] * b.dth[m]; }
      const drift = b.free ? share(b.D, b.H, b.k) : null; const plain = b.z.map((x, v) => { let s = x; if (drift) for (let m = 0; m < nm; m++) s += drift[v * nm + m] * d[m]; return s; });
      if (!b.free && b.was && dl > 1e-18 && Math.abs(dd / dl) < 4) starts.push(b.z.map((x, i) => x + (x - b.was[i]) * (dd / dl))); starts.push(plain);
      let got = null; for (const z0 of starts) { const r = close(b, th, z0); if (r.gap > GAP_OK || moveOf(b, theta, b.z, th, r.z) > 0.7) continue; got = r; break; }
      if (!got) return false; next.push(got); gap = Math.max(gap, got.gap);
    }
    blocks.forEach((b, i) => { const r = next[i]; if (!r) return; b.was = b.z; b.z = r.z; b.dth = Float64Array.from(th, (x, m) => x - theta[m]); }); theta.set(th); lastGap = gap; return true;
  };
  const state = () => ({ th: Float64Array.from(theta), bs: blocks.map((b) => [b.z, b.was, b.dth]) });
  const restore = (s) => { theta.set(s.th); blocks.forEach((b, i) => { [b.z, b.was, b.dth] = s.bs[i]; }); };
  const moveTo = (target) => {
    const from = Float64Array.from(theta); const d = Float64Array.from(target, (x, m) => (x || 0) - from[m]); let far = 0;
    for (const b of blocks) for (const j of b.js) { let s = 0; for (let m = 0; m < nm; m++) s += P[j][m] * d[m]; far = Math.max(far, Math.abs(s) * Math.sqrt(metric(j))); }
    const n = Math.min(2000, Math.max(1, Math.ceil(far / STEP))); const begin = state();
    for (let i = 1; i <= n; i++) {
      // a step that won't close is tried again in smaller ones: the linkage may just be moving fast there
      const a = (i - 1) / n, e = i / n; let at = a, h = (e - a), deep = 0;
      while (at < e - 1e-12) { const to = Math.min(e, at + h); if (stepBlocks(from.map((x, m) => x + d[m] * to))) { at = to; continue; } if (++deep > 5) { restore(begin); return false; } h /= 2; }
    }
    return true;
  };
  const reset = () => { theta.fill(0); lastGap = 0; for (const b of blocks) { b.z = new Float64Array(b.k); b.was = null; b.dth = new Float64Array(nm); } };
  const angles = () => { for (const j of act) q[j] = jointAngle(j, theta, null, null); for (const b of blocks) for (const j of b.all) q[j] = jointAngle(j, theta, b, b.z); return q; };

  // ---------------- motors tied together or locked by a linkage ----------------
  // Worked out where the robot stands, then tried for real: at a dead point a linkage only looks locked.
  const tryMove = (b, u) => { let far = 0; for (const j of b.js) { let s = 0; for (let m = 0; m < nm; m++) s += P[j][m] * u[m]; far = Math.max(far, Math.abs(s) * Math.sqrt(metric(j))); } if (far < 1e-9) return true; for (const s of [1, -1]) { reset(); if (moveTo(u.map((x) => (s * x * 0.08) / far))) { reset(); return true; } } reset(); return false; };
  const tie = () => {
    const out = [];
    for (const b of blocks) {
      const ms = []; for (let m = 0; m < nm; m++) if (b.js.some((j) => Math.abs(P[j][m]) > 1e-9)) ms.push(m);
      const e = (m) => { const u = new Float64Array(nm); u[m] = 1; return u; }; const stuck = ms.filter((m) => !tryMove(b, e(m))); if (!stuck.length) continue;
      // what is left of each motor's push after the linkage gave way as far as it can
      const { A, B, Tt } = normal(b, zero, true); const k = b.k; const M = Float64Array.from(Tt);
      if (k) { const s = Float64Array.from({ length: k }, (_, i) => 1 / Math.sqrt(b.D[i * k + i] || 1)); const { w, V } = eigen(Float64Array.from(A, (x, i) => x * s[Math.floor(i / k)] * s[i % k]), k); for (let x = 0; x < k; x++) { if (w[x] < 1.5 * 1.5) continue; const c = new Float64Array(nm); for (let m = 0; m < nm; m++) for (let i = 0; i < k; i++) c[m] += V[i * k + x] * s[i] * B[i * nm + m]; for (let m = 0; m < nm; m++) for (let n = 0; n < nm; n++) M[m * nm + n] -= (c[m] * c[n]) / w[x]; } }
      const sc = Float64Array.from({ length: nm }, (_, m) => 1 / Math.sqrt(Tt[m * nm + m] || 1)); const { w, V } = eigen(Float64Array.from(M, (x, i) => x * sc[Math.floor(i / nm)] * sc[i % nm]), nm);
      let rules = []; for (let x = 0; x < nm; x++) if (w[x] > 1e-3) rules.push(Float64Array.from({ length: nm }, (_, m) => V[m * nm + x] / sc[m]));
      rules = echelon(rules, nm).filter((r) => r.some((x, m) => x && stuck.includes(m)));
      const why = b.loops[0]; const good = [];
      for (const m of stuck) { // moving together the way the rules say has to work, or the motor is simply locked
        const u = project(e(m), rules, nm); if (u.some((x) => Math.abs(x) > 1e-6) && tryMove(b, u)) { for (const r of rules) if (r[m] && !good.includes(r)) good.push(r); } else { const l = e(m); good.push(l); }
      }
      for (const r of good) out.push({ t: r, tag: null, loop: why });
    }
    return out;
  };

  prepare(new Set());
  let ties = tie();
  if (held.some((h) => h.loop) && ties.length) { // something held still inside a linkage may be what locks it
    const keep = held.filter((h) => !h.loop).map((h) => h.j); const first = held.map((h) => h.j); unhold(); prepare(new Set(first.filter((j) => !keep.includes(j)))); const t2 = tie();
    if (t2.length < ties.length) ties = t2; else { unhold(); prepare(new Set()); ties = tie(); }
  }
  compat.push(...ties);
  // rules between motors in their simplest form, each with the place it comes from
  const rules = []; { const R = []; for (const c of compat) { let t = Float64Array.from(c.t); const top = Math.max(...t.map(Math.abs)); t = t.map((x) => (Math.abs(x) < 1e-7 * top ? 0 : x)); const before = echelon(R, nm).length; const all = echelon([...R, t], nm); if (all.length > before) { R.push(t); rules.push({ ...c, t }); } } }
  const simple = echelon(rules.map((r) => r.t), nm);

  // ---------------- what moves ----------------
  const moves = new Uint8Array(nj), looped = new Uint8Array(nj); const rate = Array.from({ length: nj }, (_, j) => Float64Array.from(P[j]));
  for (const j of act) if (P[j].some((x) => Math.abs(x) > 1e-9)) moves[j] = 1;
  for (const b of blocks) {
    for (let m = 0; m < nm; m++) {
      if (!b.js.some((j) => Math.abs(P[j][m]) > 1e-9)) continue; const u = project(Float64Array.from({ length: nm }, (_, i) => (i === m ? 1 : 0)), simple, nm); let far = 0; for (const j of b.js) { let s = 0; for (let i = 0; i < nm; i++) s += P[j][i] * u[i]; far = Math.max(far, Math.abs(s) * Math.sqrt(metric(j))); } if (far < 1e-9) continue;
      for (const s of [1, -1]) for (const a of [0.01, 0.3]) { reset(); const h = (s * a) / far; if (!moveTo(u.map((x) => x * h))) continue; const qq = angles(); for (const j of b.all) { if (Math.abs(qq[j]) > 1e-5) { moves[j] = 1; looped[j] = 1; } if (a < 0.1) rate[j][m] = qq[j] / h; } }
    }
    reset();
  }
  const T = Array.from({ length: nb }, () => null);
  const bodyMoves = new Uint8Array(nb), bodyLoops = new Uint8Array(nb); for (const b of order) { if (up[b] < 0) continue; const J = joints[up[b]]; bodyMoves[b] = bodyMoves[J.hub] || moves[J.i]; bodyLoops[b] = bodyLoops[J.hub] || looped[J.i]; }
  /** Placement of every moving body (3x4 matrices) at the current motor angles; the others are null. */
  const place = () => { const a = angles(); for (const b of order) { T[b] = null; if (!bodyMoves[b]) continue; const J = joints[up[b]]; T[b] = turn(T[J.hub] || IDENT, J, a[J.i]); } return T; };
  /** Turning speed of a body per motor (rad per rad), as vectors, where the robot stands now. */
  const omega = (b) => { const o = Array.from({ length: nm }, () => [0, 0, 0]); for (const j of path[b]) { const J = joints[j]; if (J.slide) continue; for (let m = 0; m < nm; m++) if (rate[j][m]) for (let k = 0; k < 3; k++) o[m][k] += rate[j][m] * J.d[k]; } return o; };
  const relTurn = (x, c, d) => rel(x, c, d, false);

  return {
    input, nm, joints, closures, blocks, held, skipped, rules, simple, path, up, order, root, load, bodyMoves, bodyLoops, rate, P, N, act,
    place, omega, relTurn, angles, reset, theta,
    /** Turn the motors to these angles. false = a linkage can't get there; nothing moved then. */
    moveTo: (th) => moveTo(th), gap: () => lastGap,
    /** The nearest speeds the gearing allows: motors tied together share, weight 0 = just goes along. */
    settle: (speeds, weight) => project(speeds, simple, nm, weight),
  };
}

/** Rows in reduced echelon form (each scaled so its largest entry is 1), dropping what repeats. */
export function echelon(rows, n) {
  const R = rows.map((r) => Float64Array.from(r)); const out = [];
  for (const r of R) { const t = Math.max(...r.map(Math.abs)); if (t > 0) for (let i = 0; i < n; i++) r[i] /= t; }
  for (let c = 0; c < n && R.length; c++) {
    let b = -1; R.forEach((r, i) => { if (Math.abs(r[c]) > 1e-6 && (b < 0 || Math.abs(r[c]) > Math.abs(R[b][c]))) b = i; }); if (b < 0) continue;
    const p = R.splice(b, 1)[0]; const k = p[c]; for (let i = 0; i < n; i++) p[i] /= k;
    for (const r of [...R, ...out]) { const f = r[c]; if (f) for (let i = 0; i < n; i++) { r[i] -= f * p[i]; if (Math.abs(r[i]) < 1e-9) r[i] = 0; } }
    out.push(p);
  }
  for (const r of out) { const t = Math.max(...r.map(Math.abs)); for (let i = 0; i < n; i++) r[i] /= t; }
  return out;
}
/** The closest vector to s (by weight per entry; tiny = moves freely) that keeps every rule r . s = 0. */
export function project(s, rules, n, weight) {
  const x = Float64Array.from(s); const k = rules.length; if (!k) return x; const iw = Float64Array.from({ length: n }, (_, i) => 1 / Math.max(1e-6, weight ? weight[i] : 1));
  const A = new Float64Array(k * k), b = new Float64Array(k); for (let i = 0; i < k; i++) { for (let j = 0; j < k; j++) for (let m = 0; m < n; m++) A[i * k + j] += rules[i][m] * iw[m] * rules[j][m]; for (let m = 0; m < n; m++) b[i] += rules[i][m] * x[m]; }
  const l = cholSolve(A, b, k); if (!l) return x.fill(0); for (let m = 0; m < n; m++) { for (let i = 0; i < k; i++) x[m] -= iw[m] * rules[i][m] * l[i]; if (Math.abs(x[m]) < 1e-9) x[m] = 0; } return x;
}
