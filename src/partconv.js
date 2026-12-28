// VEX IQ STEP -> VIQCAD part conversion, shared by tools/build-parts.mjs (Node) and the app's Get Parts screen
// (browser), so a part built from someone's own VEX download is the same as one built here.
//
// A part blob is: uint32 header length, header JSON (padded to 4 bytes), then positions (uint16, quantised over the
// bounding box), normals (int8), indices (uint16 or uint32) and collision voxels (bits), each padded to 4 bytes. The
// app stores it deflate-raw compressed and base64 encoded. Units: millimetres, VEX's own CAD axes.
//
// Connectors are found from the B-rep faces:
//   H  round pin hole (concave cylinder, r ~2.1 mm)     -> accepts pins, standoff ends, shafts (free spin)
//   A  square axle hole (4 planes, ~3.24 mm square)      -> accepts shafts (keyed)
//   P  pin slot (male, round)                            -> goes into H
//   S  shaft slot (male, square)                         -> goes into H or A
// Each connector: {t:type, p:[x,y,z] centre, a:[x,y,z] axis, n:slot count, g:group id}
import { classifyFaces, dot, sub, add, scale, cross, norm, len } from './faces.js';

const T = 6.35;          // half pitch: thickness of a beam slot
const HALF = T / 2;

/** STEP tessellation settings: the same everywhere, so parts come out identical. */
export const STEP_OPTIONS = { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.06, angularDeflection: 0.4 };

/** Part number and name from a STEP file's name (and its folder's name, for VEX's electronics downloads). */
export function partInfo(base, dir = '') {
  let m = /\((228-[\d-]+)\)/.exec(base);
  let partNo, name;
  if (m) {
    partNo = m[1];
    name = base.replace(/\s*\(228-[\d-]+\)\s*/, ' ').replace(/\.(step|stp)$/i, '').trim();
  } else if ((m = /^(228-2500-196[01]).*\((\d+) Hub\)/.exec(base))) {
    // "228-2500-1960 (1950 Hub).STEP": tire+hub assemblies
    partNo = m[1];
    const hub = m[2];
    name = (partNo.endsWith('1960') ? 'Tire 200mm Travel' : 'Tire 250mm Travel') + ` on ${hub} Hub`;
    partNo = partNo + '-' + hub;
  } else {
    // electronics: "<folder: 228-xxxx Name>/228-xxxx.STEP"
    partNo = dir.replace(/^(228)[ -](\d+).*/, '$1-$2');
    name = dir.replace(/^228[ -]\d+\s*/, '').trim();
  }
  return { partNo, name };
}

export function category(name) {
  const n = name.toLowerCase();
  if (/pneumatic|air tank/.test(n)) return 'Pneumatics';
  if (/brain|motor\b|smart motor|sensor|battery|radio|controller|bumper switch/.test(n) && !/shaft|support cap/.test(n)) return 'Electronics';
  if (/pin\b|pin with|pin \(|sheet pin|idler pin/.test(n) && !/beam|pinion/.test(n)) return 'Pins';
  if (/standoff/.test(n) && !/connector/.test(n)) return 'Standoffs';
  if (/shaft|collar|bushing|spacer|washer/.test(n)) return 'Shafts';
  if (/propeller/.test(n)) return 'Special';
  if (/gear|\brack|linear motion bracket|ratchet|pawl|worm|differential|turntable/.test(n) && !/landing gear/.test(n)) return 'Gears';
  if (/\btire\b|wheel|hub\b|puck|\bomni-/.test(n) && !/tank tread|traction link/.test(n)) return 'Wheels';
  if (/sprocket|chain|tread|traction link|pulley|belt|rubber band|\brope|tiebar/.test(n)) return 'Chain & Belts';
  if (/connector/.test(n)) return 'Connectors';
  if (/plate|panel|sheet/.test(n)) return 'Plates';
  if (/beam/.test(n)) return 'Beams';
  return 'Special';
}

// Default VEX IQ plastic colour names (the app maps names to RGB).
export function defaultColor(name, cat) {
  const n = name.toLowerCase();
  if (cat === 'Electronics' || cat === 'Pneumatics') return null; // keep native colours
  if (/rubber|tire|tread|belt|band|traction/.test(n)) return 'rubber';
  if (/^\d+(\.\d+)?x pitch (capped )?shaft|^\d+x pitch motor shaft/.test(n) && !/plastic/.test(n)) return 'steel';
  if (cat === 'Pins') {
    if (/idler/.test(n)) return 'teal';
    if (/0x2 connector pin/.test(n)) return 'green';
    if (/1x1 connector pin/.test(n)) return 'lightgrey';
    if (/1x2 connector pin/.test(n)) return 'orange';
    if (/2x2|3x3/.test(n)) return 'purple';
    return 'green';
  }
  if (cat === 'Standoffs') return 'blue';
  if (cat === 'Shafts') return /plastic/.test(n) ? 'black' : (/collar|bushing|washer|spacer/.test(n) ? 'darkgrey' : 'steel');
  if (cat === 'Gears') return /hybrid|high strength/.test(n) ? 'darkgrey' : 'yellow';
  if (cat === 'Chain & Belts') return /sprocket|pulley/.test(n) ? 'orange' : 'darkgrey';
  if (cat === 'Wheels') return 'lightgrey';
  if (cat === 'Connectors') return 'darkgrey';
  if (cat === 'Plates') return 'white';
  if (cat === 'Beams') return 'lightgrey';
  return 'lightgrey';
}

// ------------------------------------------------------------------------------------------------------------
export function processPart(meshes, name, cat) {
  // ---- merge geometry, group triangles by colour ----
  const byColor = new Map(); // key -> {color, tris:[[a,b,c] global]}
  const P = [], N = [];
  let base = 0;
  const faceInfos = [];
  for (const m of meshes) {
    const pos = m.attributes.position.array, nor = m.attributes.normal?.array.length === pos.length ? m.attributes.normal.array : null, I = m.index.array;
    for (let i = 0; i < pos.length; i++) P.push(pos[i]);
    if (nor) for (let i = 0; i < nor.length; i++) N.push(nor[i]); else for (let i = 0; i < pos.length; i++) N.push(0);
    const faces = m.brep_faces && m.brep_faces.length ? m.brep_faces : [{ first: 0, last: I.length / 3 - 1, color: null }];
    for (const bf of faces) {
      const c = bf.color || m.color || null;
      const key = c ? c.map((v) => v.toFixed(3)).join(',') : 'none';
      if (!byColor.has(key)) byColor.set(key, { color: c, idx: [] });
      const g = byColor.get(key);
      for (let t = bf.first; t <= bf.last; t++) g.idx.push(base + I[t * 3], base + I[t * 3 + 1], base + I[t * 3 + 2]);
    }
    if (nor && m.brep_faces) faceInfos.push(...classifyFaces(m));   // without normals the shape is fine, only its holes can't be found
    base += pos.length / 3;
  }
  const nv = P.length / 3;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[i * 3 + k]); hi[k] = Math.max(hi[k], P[i * 3 + k]); }
  // positions quantised to uint16 over the bounding box
  const pos = new Uint16Array(nv * 3);
  for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) {
    const s = hi[k] - lo[k] || 1;
    pos[i * 3 + k] = Math.round(((P[i * 3 + k] - lo[k]) / s) * 65535);
  }
  const nrm = new Int8Array(nv * 3);
  for (let i = 0; i < nv; i++) {
    let x = N[i * 3], y = N[i * 3 + 1], z = N[i * 3 + 2]; const l = Math.hypot(x, y, z) || 1;
    nrm[i * 3] = Math.round((x / l) * 127); nrm[i * 3 + 1] = Math.round((y / l) * 127); nrm[i * 3 + 2] = Math.round((z / l) * 127);
  }
  // colour groups: biggest uncoloured group first
  const groups = []; const all = [];
  const entries = [...byColor.values()].sort((a, b) => (a.color ? 1 : 0) - (b.color ? 1 : 0) || b.idx.length - a.idx.length);
  for (const g of entries) { groups.push({ s: all.length, c: g.idx.length, col: g.color ? g.color.map((v) => +v.toFixed(3)) : null }); for (const v of g.idx) all.push(v); }
  const bigIndex = nv > 65535;
  const idx = bigIndex ? Uint32Array.from(all) : Uint16Array.from(all);

  // ---- collision voxels (1 mm), ray parity along Z ----
  const vox = voxelize(P, all, lo, hi);
  const sym = symmetry(vox);

  // ---- connectors ----
  vox.at = (p) => { const [nx, ny, nz] = vox.d; const x = Math.floor((p[0] - vox.o[0]) / vox.r), y = Math.floor((p[1] - vox.o[1]) / vox.r), z = Math.floor((p[2] - vox.o[2]) / vox.r); if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return 0; const v = (x * ny + y) * nz + z; return (vox.bits[v >> 3] >> (v & 7)) & 1; };
  const conn = findConnectors(faceInfos, name, cat, lo, hi, vox, P, all);

  return {
    box: [lo.map((v) => +v.toFixed(3)), hi.map((v) => +v.toFixed(3))], groups, pos, nrm, idx, nv, ni: all.length, bigIndex,
    vox: vox.bits, voxHeader: { o: vox.o, d: vox.d, r: vox.r, n: vox.count }, sym, volume: +(vox.count * vox.r ** 3).toFixed(0), conn,
  };
}

function voxelize(P, I, lo, hi) {
  const r = 1.0;
  const o = lo.map((v) => Math.floor(v / r) * r - r);
  const d = [0, 1, 2].map((k) => Math.ceil((hi[k] - o[k]) / r) + 2);
  const [nx, ny, nz] = d; let work = 0;
  const tooBig = () => new Error('it is too big to be a VEX IQ part');   // VEX's longest is 1.5 m, and its biggest a million cubes
  if (!(Math.max(...d) <= 3000 && nx * ny * nz <= 4e7)) throw tooBig();
  const cols = new Array(nx * ny);
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ax = P[a], ay = P[a + 1], az = P[a + 2], bx = P[b], by = P[b + 1], bz = P[b + 2], cx = P[c], cy = P[c + 1], cz = P[c + 2];
    const x0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - o[0]) / r - 0.5)), x1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - o[0]) / r - 0.5));
    const y0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - o[1]) / r - 0.5)), y1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - o[1]) / r - 0.5));
    const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(den) < 1e-12) continue;
    work += (x1 - x0 + 1) * (y1 - y0 + 1); if (work > 1e9) throw tooBig();
    for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) {
      // tiny jitter avoids rays hitting shared edges exactly
      const px = o[0] + (ix + 0.5) * r + 1.3e-4, py = o[1] + (iy + 0.5) * r + 1.7e-4;
      const l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / den;
      const l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / den;
      const l3 = 1 - l1 - l2;
      if (l1 < 0 || l2 < 0 || l3 < 0) continue;
      const z = l1 * az + l2 * bz + l3 * cz;
      const k = ix * ny + iy; (cols[k] ||= []).push(z);
    }
  }
  const bits = new Uint8Array(Math.ceil((nx * ny * nz) / 8));
  let count = 0;
  for (let ix = 0; ix < nx; ix++) for (let iy = 0; iy < ny; iy++) {
    const zs = cols[ix * ny + iy]; if (!zs || zs.length < 2) continue;
    zs.sort((p, q) => p - q);
    // dedupe near-identical hits (ray through a shared vertex)
    const u = [zs[0]]; for (let i = 1; i < zs.length; i++) if (zs[i] - u[u.length - 1] > 1e-6) u.push(zs[i]);
    if (u.length % 2) continue; // non-manifold column: skip rather than fill garbage
    for (let i = 0; i + 1 < u.length; i += 2) {
      const z0 = Math.max(0, Math.ceil((u[i] - o[2]) / r - 0.5)), z1 = Math.min(nz - 1, Math.floor((u[i + 1] - o[2]) / r - 0.5));
      for (let iz = z0; iz <= z1; iz++) { const v = (ix * ny + iy) * nz + iz; bits[v >> 3] |= 1 << (v & 7); count++; }
    }
  }
  return { o: o.map((v) => +v.toFixed(3)), d, r, bits, count };
}

function symmetry(vox) {
  // IoU of the voxel set with its mirror across each axis-aligned plane through the grid's occupied centre.
  const [nx, ny, nz] = vox.d; const get = (x, y, z) => { const v = (x * ny + y) * nz + z; return (vox.bits[v >> 3] >> (v & 7)) & 1; };
  const lo = [1e9, 1e9, 1e9], hi = [-1, -1, -1];
  for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) if (get(x, y, z)) {
    lo[0] = Math.min(lo[0], x); lo[1] = Math.min(lo[1], y); lo[2] = Math.min(lo[2], z); hi[0] = Math.max(hi[0], x); hi[1] = Math.max(hi[1], y); hi[2] = Math.max(hi[2], z);
  }
  if (hi[0] < 0) return [0, 0, 0, 0, 0, 0];
  const res = [];
  for (let k = 0; k < 3; k++) {
    let inter = 0, tot = 0;
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      if (!get(x, y, z)) continue; tot++;
      const q = [x, y, z]; q[k] = lo[k] + hi[k] - q[k];
      if (get(q[0], q[1], q[2])) inter++;
    }
    res.push(+(inter / tot).toFixed(3));
  }
  // mirror plane centres (mm, in grid coords -> world)
  const c = [0, 1, 2].map((k) => +(vox.o[k] + ((lo[k] + hi[k]) / 2 + 0.5) * vox.r).toFixed(3));
  return [...res, ...c];
}

// ------------------------------------------------------------------------------------------------------------
function axisKey(a) {
  // canonical direction sign
  const s = Math.abs(a[0]) > 0.01 ? Math.sign(a[0]) : Math.abs(a[1]) > 0.01 ? Math.sign(a[1]) : Math.sign(a[2]);
  let r = scale(a, s);
  for (let k = 0; k < 3; k++) if (Math.abs(r[k]) > 0.9995) { r = [0, 0, 0]; r[k] = 1; }
  return r;
}
function lineDist(p, c, a) { const d = sub(p, c); const t = dot(d, a); return len(sub(d, scale(a, t))); }
function perp(a) { const h = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]; const e1 = norm(cross(a, h)); return [e1, cross(a, e1)]; }
function snapGrid(v, step = HALF, tol = 0.6) { const s = Math.round(v / step) * step; return Math.abs(s - v) < tol ? s : v; }

function findConnectors(faces, name, cat, lo, hi, vox, P, I) {
  const cyl = faces.filter((f) => f.type === 'cyl');
  const planes = faces.filter((f) => f.type === 'plane');
  const conn = [];
  // Face radial/axial extents about an axis line (for clearance tests)
  const faceExt = (f, c, a) => {
    let rmin = Infinity, rmax = 0, tmin = Infinity, tmax = -Infinity;
    const pts = f.pts || [];
    for (const p of pts) {
      const d = sub(p, c); const t = dot(d, a); const r = len(sub(d, scale(a, t)));
      rmin = Math.min(rmin, r); rmax = Math.max(rmax, r); tmin = Math.min(tmin, t); tmax = Math.max(tmax, t);
    }
    return { rmin, rmax, tmin, tmax };
  };

  // ---- H: round pin holes ----
  const holeGroups = [];
  for (const f of cyl) {
    if (!f.concave || f.r < 1.95 || f.r > 2.35 || f.cover < 2.0) continue;
    const a = axisKey(f.axis);
    let g = holeGroups.find((g) => Math.abs(dot(g.a, a)) > 0.999 && lineDist(f.centre, g.c, g.a) < 0.2);
    const c0 = f.centre; const t0 = dot(c0, a);
    const fmin = f.tmin * (dot(f.axis, a) > 0 ? 1 : -1), fmax = f.tmax * (dot(f.axis, a) > 0 ? 1 : -1);
    const tlo = Math.min(fmin, fmax), thi = Math.max(fmin, fmax);
    if (!g) { g = { a, c: sub(c0, scale(a, t0)), ranges: [] }; holeGroups.push(g); }
    g.ranges.push([tlo, thi]);
  }
  for (const g of holeGroups) {
    // split into contiguous runs along the axis (a long axle line may pass through two separate walls)
    const rs = g.ranges.sort((p, q) => p[0] - q[0]); const runs = [];
    for (const r of rs) { const last = runs[runs.length - 1]; if (last && r[0] <= last[1] + 0.4) last[1] = Math.max(last[1], r[1]); else runs.push([...r]); }
    for (const [t0, t1] of runs) {
      const L = t1 - t0; if (L < 1.2) continue;
      const n = Math.max(1, Math.round((L + 1.6) / T));
      const mid = snapGrid((t0 + t1) / 2);
      for (let i = 0; i < n; i++) {
        const t = mid + (i - (n - 1) / 2) * T;
        conn.push({ t: 'H', p: add(g.c, scale(g.a, t)), a: g.a, len: +L.toFixed(2), th: T });
      }
    }
  }
  // round bores that grip a square shaft (rubber shaft collars)
  if (/collar/i.test(name)) for (const f of cyl) {
    if (!f.concave || f.r < 1.45 || f.r > 1.75 || f.cover < 3.0) continue;
    const L = f.tmax - f.tmin; if (L < 1.2) continue;
    const a = axisKey(f.axis); const sgn = dot(f.axis, a) > 0 ? 1 : -1;
    const c = sub(f.centre, scale(a, dot(f.centre, a)));
    const p = add(c, scale(a, sgn * (f.tmin + f.tmax) / 2));
    if (!conn.some((q) => q.t === 'A' && lineDist(p, q.p, q.a) < 0.3)) conn.push({ t: 'A', p, a, len: +L.toFixed(2), th: T });
  }
  // tires (T: bore) mount on hub rims (W: rim) of the same radius
  const isTire = /tire/i.test(name) && !/ on \d+ hub/i.test(name), isHub = /hub/i.test(name) && !/ on \d+ hub/i.test(name);
  if (isTire || isHub) {
    const lines = [];
    for (const f of cyl) {
      if (f.r < 8 || f.cover < 3.0 || f.concave !== isTire) continue;
      const a = axisKey(f.axis.map((v) => (Math.abs(v) > 0.99 ? Math.sign(v) : Math.abs(v) < 0.1 ? 0 : v))); const sgn = dot(f.axis, a) > 0 ? 1 : -1; const c = sub(f.centre, scale(a, dot(f.centre, a)));
      let l = lines.find((l) => Math.abs(dot(l.a, a)) > 0.99 && lineDist(c, l.c, l.a) < 1.0);
      if (!l) lines.push(l = { a, c, faces: [] });
      l.faces.push({ r: f.r, t0: sgn > 0 ? f.tmin : -f.tmax, t1: sgn > 0 ? f.tmax : -f.tmin });
    }
    for (const l of lines) {
      // the radius that covers the most axial length is the mounting surface; the rim's full width sets the centre
      const byR = new Map(); for (const f of l.faces) { const k = Math.round(f.r * 2) / 2; byR.set(k, (byR.get(k) || 0) + (f.t1 - f.t0)); }
      const rk = [...byR.entries()].sort((x, y) => y[1] - x[1])[0][0];
      const near = l.faces.filter((f) => Math.abs(f.r - rk) < 0.6);
      const r = near.reduce((s, f) => s + f.r * (f.t1 - f.t0), 0) / near.reduce((s, f) => s + (f.t1 - f.t0), 0);
      const t0 = Math.min(...l.faces.map((f) => f.t0)), t1 = Math.max(...l.faces.map((f) => f.t1));
      if (t1 - t0 < 6) continue;
      conn.push({ t: isTire ? 'T' : 'W', p: add(l.c, scale(l.a, (t0 + t1) / 2)), a: l.a, r: +r.toFixed(2), th: +(t1 - t0).toFixed(2) });
    }
  }

  // ---- A: square axle holes (and S: square shafts), from pairs of parallel planes ~3.2 mm apart ----
  // (the sides of a shaft: small faces, or narrow ones when it's a long shaft)
  const narrow = (f) => { let far = 0; for (const q of f.pts) far = Math.max(far, len(sub(q, f.pts[0]))); return f.area < 3.6 * far; };
  const small = planes.filter((p) => p.area < 400 || narrow(p));
  const pairs = [];
  for (let i = 0; i < small.length; i++) for (let j = i + 1; j < small.length; j++) {
    const A = small[i], B = small[j];
    if (dot(A.n, B.n) > -0.999) continue;
    // A: n.x = dA ; B: -n.x = dB  ->  B plane at n.x = -dB
    const sep = -B.d - A.d; // >0 : B lies in +n direction from A
    const inward = sep > 0;  // normals face each other -> hole ; else shaft (normals face away)
    const s = Math.abs(sep);
    if (s < 3.0 || s > 3.5) continue;
    pairs.push({ A, B, n: A.n, mid: (A.d + -B.d) / 2, s, inward });
  }
  const squares = [];
  for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
    const p = pairs[i], q = pairs[j];
    if (p.inward !== q.inward || Math.abs(dot(p.n, q.n)) > 0.01) continue;
    const a = axisKey(norm(cross(p.n, q.n)));
    // centre line: point where n_p.x = mid_p and n_q.x = mid_q (with a.x = 0)
    const c = add(scale(p.n, p.mid), scale(q.n, q.mid));
    // axial extent: overlap of the four faces' extents
    const ext = [p.A, p.B, q.A, q.B].map((f) => faceExt(f, c, a));
    const t0 = Math.max(...ext.map((e) => e.tmin)), t1 = Math.min(...ext.map((e) => e.tmax));
    if (t1 - t0 < 1.0) continue;
    // faces must actually bound the square: radial extent close to the axis
    if (ext.some((e) => e.rmin > 2.6)) continue;
    if (!squares.some((s) => s.inward === p.inward && Math.abs(dot(s.a, a)) > 0.999 && lineDist(c, s.c, s.a) < 0.3 && t0 < s.t1 + 0.3 && t1 > s.t0 - 0.3)) squares.push({ a, c, t0, t1, inward: p.inward });
    else { const s = squares.find((s) => s.inward === p.inward && Math.abs(dot(s.a, a)) > 0.999 && lineDist(c, s.c, s.a) < 0.3); s.t0 = Math.min(s.t0, t0); s.t1 = Math.max(s.t1, t1); }
  }
  for (const s of squares) {
    const L = s.t1 - s.t0;
    if (s.inward) {
      const n = Math.max(1, Math.round((L + 1.6) / T)); const mid = snapGrid((s.t0 + s.t1) / 2);
      for (let i = 0; i < n; i++) conn.push({ t: 'A', p: add(s.c, scale(s.a, mid + (i - (n - 1) / 2) * T)), a: s.a, len: +L.toFixed(2) });
    } else {
      // shaft: a slot every half pitch where a whole beam fits on the square section
      const first = Math.ceil((s.t0 + HALF - 0.35) / HALF) * HALF, last = Math.floor((s.t1 - HALF + 0.35) / HALF) * HALF;
      const [e1, e2] = perp(s.a);
      for (let t = first; t <= last + 1e-6; t += HALF) {
        let ring = 0, n = 0;
        for (const dt of [-2.1, 0, 2.1]) for (let i = 0; i < 12; i++) { const ang = (i / 12) * Math.PI * 2 + 0.1; ring += vox.at(add(add(s.c, scale(s.a, t + dt)), add(scale(e1, Math.cos(ang) * 3.6), scale(e2, Math.sin(ang) * 3.6)))); n++; }
        if (ring / n > 0.04) continue;
        conn.push({ t: 'S', p: add(s.c, scale(s.a, t)), a: s.a });
      }
    }
  }

  // ---- P: male pin slots: solid core on the axis, empty ring around it where a beam would sit ----
  const cand = [];
  if (/pin|standoff|shoulder/i.test(name)) {
    // fallback axis for oddly modelled pins: the long axis of the bounding box through its centre
    const ext = [0, 1, 2].map((k) => hi[k] - lo[k]); const k = ext.indexOf(Math.max(...ext));
    const a = [0, 0, 0]; a[k] = 1; const c = [0, 1, 2].map((j) => (j === k ? 0 : snapGrid((lo[j] + hi[j]) / 2, HALF / 2, 0.3)));
    cand.push({ a, c });
  }
  for (const f of cyl) {
    if (f.concave) continue;
    if (!((f.r > 1.85 && f.r < 2.6) || (f.r > 2.95 && f.r < 3.35))) continue;
    const a = axisKey(f.axis); const c = sub(f.centre, scale(a, dot(f.centre, a)));
    if (!cand.some((k) => Math.abs(dot(k.a, a)) > 0.999 && lineDist(c, k.c, k.a) < 0.25)) cand.push({ a, c });
  }
  for (const k of cand) {
    const [e1, e2] = perp(k.a);
    // triangles in the axis frame (t along axis, u/v across), keep those that come within 6.5 mm of the axis
    const tris = [];
    for (let i = 0; i < I.length; i += 3) {
      const q = [I[i], I[i + 1], I[i + 2]].map((j) => { const d = sub([P[j * 3], P[j * 3 + 1], P[j * 3 + 2]], k.c); return [dot(d, k.a), dot(d, e1), dot(d, e2)]; });
      const rmin = Math.min(...q.map((v) => Math.hypot(v[1], v[2])));
      const edge = Math.max(...q.map((v, m) => Math.hypot(v[1] - q[(m + 1) % 3][1], v[2] - q[(m + 1) % 3][2])));
      if (rmin - edge > 6.5) continue;
      const ux = sub(q[1], q[0]), vx = sub(q[2], q[0]); const n = cross(ux, vx);
      tris.push({ q, n, t0: Math.min(q[0][0], q[1][0], q[2][0]), t1: Math.max(q[0][0], q[1][0], q[2][0]) });
    }
    // slice at axial position t: return {pin: convex surface r in [1.2,2.75], hit(rlo,rhi): any surface in radial band}
    const slice = (t) => {
      const segs = [];
      for (const tr of tris) {
        if (t <= tr.t0 || t >= tr.t1) continue;
        const pts = [];
        for (let m = 0; m < 3; m++) { const A = tr.q[m], B = tr.q[(m + 1) % 3]; if ((A[0] - t) * (B[0] - t) < 0) { const f = (t - A[0]) / (B[0] - A[0]); pts.push([A[1] + f * (B[1] - A[1]), A[2] + f * (B[2] - A[2])]); } }
        if (pts.length < 2) continue;
        const r0 = Math.hypot(...pts[0]), r1 = Math.hypot(...pts[1]);
        // closest distance of the segment to the axis
        const dx = pts[1][0] - pts[0][0], dy = pts[1][1] - pts[0][1]; const L2 = dx * dx + dy * dy || 1e-12;
        const f = Math.max(0, Math.min(1, -(pts[0][0] * dx + pts[0][1] * dy) / L2));
        const rc = Math.hypot(pts[0][0] + f * dx, pts[0][1] + f * dy);
        const mx = (pts[0][0] + pts[1][0]) / 2, my = (pts[0][1] + pts[1][1]) / 2; const mr = Math.hypot(mx, my) || 1e-9;
        const convex = (tr.n[1] * mx + tr.n[2] * my) / mr > 0;
        segs.push({ rlo: rc, rhi: Math.max(r0, r1), convex });
      }
      return segs;
    };
    const ts = []; for (const tr of tris) { ts.push(tr.t0, tr.t1); }
    if (!ts.length) continue;
    const tmin = Math.min(...ts), tmax = Math.max(...ts);
    for (let t = Math.ceil((tmin - HALF) / T) * T + HALF; t <= tmax + T; t += T) {
      let ok = true;
      for (let dt = -2.15; dt <= 2.151 && ok; dt += 0.43) {
        const segs = slice(t + dt + 1e-4);
        if (!segs.some((g) => g.convex && g.rhi > 1.2 && g.rlo < 2.75)) ok = false;
        else if (segs.some((g) => g.rhi > 2.8 && g.rlo < 6.0)) ok = false;
      }
      for (const dt of [-2.85, -2.5, 2.5, 2.85]) if (ok) { const segs = slice(t + dt + 1e-4); if (segs.some((g) => g.rhi > 3.4 && g.rlo < 6.0)) ok = false; }
      if (!ok) continue;
      const p = add(k.c, scale(k.a, t));
      if (conn.some((q) => (q.t === 'S' || q.t === 'P') && lineDist(p, q.p, q.a) < 0.5 && Math.abs(dot(sub(p, q.p), q.a)) < T - 0.5)) continue;
      conn.push({ t: 'P', p, a: k.a });
    }
  }
  // thin holes (washers, plastic sheets): one slot as thick as the part, so it stacks flush against a beam
  for (const f of cyl) {
    if (!f.concave || f.r < 1.95 || f.r > 3.35 || f.cover < 3.0) continue;
    const L = f.tmax - f.tmin; if (L < 0.15 || L >= 1.2) continue;
    const a = axisKey(f.axis); const sgn = dot(f.axis, a) > 0 ? 1 : -1;
    const tm = sgn * (f.tmin + f.tmax) / 2; const c = sub(f.centre, scale(a, dot(f.centre, a)));
    const p = add(c, scale(a, tm));
    if (conn.some((q) => Math.abs(dot(q.a, a)) > 0.999 && lineDist(p, q.p, q.a) < 0.3 && Math.abs(dot(sub(p, q.p), q.a)) < T)) continue;
    conn.push({ t: 'H', p, a, len: +L.toFixed(2), th: +L.toFixed(2) });
  }
  // ---- Q: air ports on pneumatic parts: barbed nozzles (shank r ~1.4-1.7 mm); point at the tip, axis pointing out ----
  if (cat === 'Pneumatics') {
    const mid = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2);
    const barbs = [];
    for (const f of cyl) {
      if (f.concave || f.r < 1.35 || f.r > 1.7 || f.cover < 3.0 || f.tmax - f.tmin < 3) continue;
      const a0 = f.axis.map((v) => (Math.abs(v) > 0.99 ? Math.sign(v) : Math.abs(v) < 0.05 ? 0 : v));
      const a = axisKey(norm(a0)); const sgn = dot(f.axis, a) > 0 ? 1 : -1;
      const c = sub(f.centre, scale(a, dot(f.centre, a)));
      const t0 = sgn > 0 ? f.tmin : -f.tmax, t1 = sgn > 0 ? f.tmax : -f.tmin;
      // split faces of one barb can be fitted a little off-centre: merge coaxial pieces within 2 mm
      let b = barbs.find((b) => Math.abs(dot(b.a, a)) > 0.99 && lineDist(c, b.c, b.a) < 2.0 && t0 < b.t1 + 1 && t1 > b.t0 - 1);
      if (!b) barbs.push(b = { a, c, t0, t1, cs: [c] }); else { b.t0 = Math.min(b.t0, t0); b.t1 = Math.max(b.t1, t1); b.cs.push(c); }
    }
    for (const b of barbs) {
      b.c = scale(b.cs.reduce((s, c) => add(s, c), [0, 0, 0]), 1 / b.cs.length);
      const tm = dot(sub(mid, b.c), b.a);
      const ends = [];
      if (b.t0 < tm - 1 && b.t1 > tm + 1) ends.push(1, -1); // a through-barb (straight/tee fitting): both ends are ports
      else ends.push(Math.abs(b.t1 - tm) >= Math.abs(b.t0 - tm) ? 1 : -1);
      for (const e of ends) {
        const tip = add(b.c, scale(b.a, e > 0 ? b.t1 + 1.6 : b.t0 - 1.6));
        conn.push({ t: 'Q', p: tip, a: scale(b.a, e), r: 1.6 });
      }
      // a barb is not a pin: drop pin slots detected on it
      for (let i = conn.length - 1; i >= 0; i--) if (conn[i].t === 'P' && Math.abs(dot(conn[i].a, b.a)) > 0.99 && lineDist(conn[i].p, b.c, b.a) < 2.0) conn.splice(i, 1);
    }
    // mirror pass: some barbs don't come out of the STEP as clean cylinders (the control unit's side-1 pair). Where a
    // found port's mirror image (across the part's middle plane on another axis) is a thin solid stub sticking out into
    // open air, exactly like the original, it is a barb too.
    const stub = (tip, a) => {
      const perp = [0, 1, 2].filter((k) => Math.abs(a[k]) < 0.5).map((k) => { const v = [0, 0, 0]; v[k] = 1; return v; });
      for (const d of [2.6, 4.2]) { // along the shank, back from the tip
        const c = add(tip, scale(a, -d));
        if (!vox.at(c)) return false;
        if (d < 3) for (const u of perp) for (const sg of [1, -1]) if (vox.at(add(c, scale(u, sg * 3.2)))) return false; // open air around the tip
      }
      return true;
    };
    for (const q of conn.filter((c) => c.t === 'Q')) {
      if (!stub(q.p, q.a)) continue;
      for (let k = 0; k < 3; k++) {
        if (Math.abs(q.a[k]) > 0.5) continue;
        const m = q.p.slice(); m[k] = 2 * mid[k] - m[k];
        if (Math.abs(m[k] - q.p[k]) < 2) continue;
        if (conn.some((c) => c.t === 'Q' && len(sub(c.p, m)) < 1.5)) continue;
        if (stub(m, q.a)) conn.push({ t: 'Q', p: m, a: q.a.slice(), r: q.r });
      }
    }
    // short mounting pegs (pin-sized) push into a beam hole; the beam sits flush against the peg's shoulder
    const pegs = [];
    for (const f of cyl) {
      if (f.concave || f.r < 1.95 || f.r > 2.25 || f.cover < 3.0) continue;
      const a = axisKey(f.axis); const sgn = dot(f.axis, a) > 0 ? 1 : -1; const c = sub(f.centre, scale(a, dot(f.centre, a)));
      const t0 = sgn > 0 ? f.tmin : -f.tmax, t1 = sgn > 0 ? f.tmax : -f.tmin;
      let g = pegs.find((g) => Math.abs(dot(g.a, a)) > 0.999 && lineDist(c, g.c, g.a) < 0.6 && t0 < g.t1 + 0.5 && t1 > g.t0 - 0.5);
      if (!g) pegs.push({ a, c, t0, t1 }); else { g.t0 = Math.min(g.t0, t0); g.t1 = Math.max(g.t1, t1); }
    }
    for (const g of pegs) {
      // shoulder: a coaxial wider convex surface touching one end of the peg
      let base = null, out = 0;
      for (const f of cyl) {
        if (f.concave || f.r < 2.8 || f.r > 6 || Math.abs(dot(f.axis, g.a)) < 0.999 || lineDist(f.centre, g.c, g.a) > 0.6) continue;
        const sgn = dot(f.axis, g.a) > 0 ? 1 : -1; const s0 = sgn > 0 ? f.tmin : -f.tmax, s1 = sgn > 0 ? f.tmax : -f.tmin;
        const tm = dot(sub(mid, g.c), g.a); const inner = Math.abs(g.t0 - tm) < Math.abs(g.t1 - tm) ? 0 : 1; // the peg grows out of the body
        if (inner === 0 && Math.abs(s1 - g.t0) < 0.6) { base = g.t0; out = 1; } else if (inner === 1 && Math.abs(s0 - g.t1) < 0.6) { base = g.t1; out = -1; }
      }
      if (base === null) continue;
      const L = out > 0 ? g.t1 - base : base - g.t0; if (L < 3.5 || L > 6.6) continue;
      const p = add(g.c, scale(g.a, base + out * HALF)); // HALF here = half a slot (3.175)
      for (let i = conn.length - 1; i >= 0; i--) if (conn[i].t === 'P' && Math.abs(dot(conn[i].a, g.a)) > 0.99 && lineDist(conn[i].p, g.c, g.a) < 0.6) conn.splice(i, 1);
      conn.push({ t: 'P', p, a: g.a });
    }
  }
  // round numbers
  const q = HALF / 4;
  for (const c of conn) { c.p = c.p.map((v) => { const g = Math.round(v / q) * q; return +(Math.abs(g - v) < 0.08 ? g : v).toFixed(3); }); c.a = c.a.map((v) => +(Math.abs(v) < 1e-5 ? 0 : v).toFixed(5)); }
  return conn;
}


/** The uncompressed part blob for a converted part (see the top of this file). */
export function encodePart(meta, out) {
  const header = {
    id: meta.id, name: meta.name, partNo: meta.partNo, cat: meta.cat,
    box: out.box, groups: out.groups, conn: out.conn, vox: out.voxHeader, sym: out.sym, vol: out.volume,
    nv: out.nv, ni: out.ni, big: out.bigIndex,
  };
  const hj = new TextEncoder().encode(JSON.stringify(header));
  const parts = [hj, new Uint8Array(out.pos.buffer), new Uint8Array(out.nrm.buffer), new Uint8Array(out.idx.buffer), new Uint8Array(out.vox.buffer)];
  const padded = (n) => n + ((4 - (n % 4)) % 4);
  const blob = new Uint8Array(4 + parts.reduce((s, p) => s + padded(p.length), 0));
  new DataView(blob.buffer).setUint32(0, hj.length, true);
  let at = 4;
  for (const p of parts) { blob.set(p, at); at += padded(p.length); }
  return blob;
}

/** The catalogue entry for a converted part. */
export function catalogEntry(meta, out, kb) {
  return {
    id: meta.id, name: meta.name, partNo: meta.partNo, cat: meta.cat, file: meta.file, color: defaultColor(meta.name, meta.cat),
    size: out.box[1].map((v, i) => +(v - out.box[0][i]).toFixed(2)), tris: out.ni / 3, kb, nconn: out.conn.length,
  };
}
