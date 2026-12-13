// Classify B-rep faces of a tessellated STEP part into planes and cylinders.
export function classifyFaces(mesh) {
  const P = mesh.attributes.position.array, N = mesh.attributes.normal.array, I = mesh.index.array;
  const out = [];
  for (const bf of mesh.brep_faces) {
    const vs = new Set();
    for (let t = bf.first; t <= bf.last; t++) for (let k = 0; k < 3; k++) vs.add(I[t * 3 + k]);
    const ids = [...vs]; if (ids.length < 3) continue;
    const pts = ids.map(i => [P[i*3], P[i*3+1], P[i*3+2]]);
    const nrm = ids.map(i => [N[i*3], N[i*3+1], N[i*3+2]]);
    // area
    let area = 0;
    for (let t = bf.first; t <= bf.last; t++) {
      const a = I[t*3], b = I[t*3+1], c = I[t*3+2];
      const u = sub(pt(P,b), pt(P,a)), v = sub(pt(P,c), pt(P,a)); area += len(cross(u, v)) / 2;
    }
    const n0 = nrm[0]; const planar = nrm.every(n => dot(n, n0) > 0.999);
    if (planar) { out.push({ type: 'plane', n: n0, d: dot(n0, pts[0]), area, pts }); continue; }
    // cylinder: axis = direction most perpendicular to all normals (smallest eigvec of normal covariance)
    const C = [[0,0,0],[0,0,0],[0,0,0]];
    for (const n of nrm) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += n[i]*n[j];
    const ax = smallestEig(C);
    const maxDot = Math.max(...nrm.map(n => Math.abs(dot(n, ax))));
    // up to ~7° of draft (moulded pins and bores are slightly tapered) still counts as a cylinder
    if (maxDot > 0.125) { out.push({ type: 'other', area, pts }); continue; }
    const draft = maxDot > 0.02;
    // project points to plane perpendicular to axis; fit circle via normals: centre = p - r*n (outward) for convex
    const [e1, e2] = basis(ax);
    const q = pts.map(p => [dot(p, e1), dot(p, e2)]);
    const fit = circleFit(q); if (!fit) { out.push({ type: 'other', area, pts }); continue; }
    const err = Math.max(...q.map(p => Math.abs(Math.hypot(p[0]-fit[0], p[1]-fit[1]) - fit[2])));
    if (err > (draft ? 0.3 : 0.05) * Math.max(1, fit[2])) { out.push({ type: 'other', area, pts }); continue; }
    // concave (hole) if normals point toward axis
    let inward = 0;
    for (let i = 0; i < pts.length; i++) { const r = [q[i][0]-fit[0], q[i][1]-fit[1]]; const nn = [dot(nrm[i], e1), dot(nrm[i], e2)]; inward += (r[0]*nn[0]+r[1]*nn[1]) < 0 ? 1 : -1; }
    const t = pts.map(p => dot(p, ax));
    // angular coverage
    const angs = q.map(p => Math.atan2(p[1]-fit[1], p[0]-fit[0])).sort((a,b)=>a-b);
    let gap = angs[0] + 2*Math.PI - angs[angs.length-1]; for (let i=1;i<angs.length;i++) gap = Math.max(gap, angs[i]-angs[i-1]);
    if (draft && 2*Math.PI - gap < 2.0) { out.push({ type: 'other', area, pts }); continue; }
    const centre = add(add(scale(e1, fit[0]), scale(e2, fit[1])), [0,0,0]);
    out.push({ type: 'cyl', axis: ax, centre, e1, e2, r: fit[2], concave: inward > 0, tmin: Math.min(...t), tmax: Math.max(...t), cover: 2*Math.PI - gap, area, pts, draft });
  }
  return out;
}
const pt = (P, i) => [P[i*3], P[i*3+1], P[i*3+2]];
export const sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
export const add = (a, b) => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
export const scale = (a, s) => [a[0]*s, a[1]*s, a[2]*s];
export const dot = (a, b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
export const len = a => Math.hypot(a[0], a[1], a[2]);
export const norm = a => scale(a, 1/len(a));
export function basis(ax) { const h = Math.abs(ax[0]) < 0.9 ? [1,0,0] : [0,1,0]; const e1 = norm(cross(ax, h)); return [e1, cross(ax, e1)]; }
function smallestEig(C) {
  // inverse power iteration on C + eps I via solving; fallback: try power iteration on (tr*I - C)
  const tr = C[0][0]+C[1][1]+C[2][2] + 1e-9;
  const M = C.map((row,i)=>row.map((v,j)=>(i===j?tr:0)-v));
  let v = [0.577,0.577,0.577];
  for (let k=0;k<200;k++){ const w=[0,1,2].map(i=>M[i][0]*v[0]+M[i][1]*v[1]+M[i][2]*v[2]); v=norm(w); }
  return v;
}
function circleFit(q) {
  // Kasa fit
  let sx=0,sy=0,sxx=0,syy=0,sxy=0,sxz=0,syz=0,sz=0; const n=q.length;
  for (const [x,y] of q){ const z=x*x+y*y; sx+=x;sy+=y;sxx+=x*x;syy+=y*y;sxy+=x*y;sxz+=x*z;syz+=y*z;sz+=z; }
  const A=[[sxx,sxy,sx],[sxy,syy,sy],[sx,sy,n]], b=[sxz,syz,sz];
  const s = solve3(A,b); if(!s) return null;
  const cx=s[0]/2, cy=s[1]/2, r=Math.sqrt(s[2]+cx*cx+cy*cy); return [cx,cy,r];
}
function solve3(A,b){ const d=det(A); if(Math.abs(d)<1e-12) return null; return [0,1,2].map(c=>det(A.map((r,i)=>r.map((v,j)=>j===c?b[i]:v)))/d); }
function det(m){return m[0][0]*(m[1][1]*m[2][2]-m[1][2]*m[2][1])-m[0][1]*(m[1][0]*m[2][2]-m[1][2]*m[2][0])+m[0][2]*(m[1][0]*m[2][1]-m[1][1]*m[2][0]);}
