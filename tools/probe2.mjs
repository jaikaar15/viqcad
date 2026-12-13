import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import { classifyFaces, dot, add, scale } from './faces.mjs';
const require = createRequire(import.meta.url);
const occt = await require('occt-import-js')();
const LIB = process.argv[2] || process.env.VIQCAD_STEP_DIR; // a folder of VEX IQ STEP files
if (!LIB) { console.error('usage: node tools/probe2.mjs <folder-with-VEX-IQ-STEP-files>'); process.exit(1); }
const files = fs.readdirSync(LIB,{recursive:true}).filter(f=>/\.step$/i.test(f));
for (const pat of process.argv.slice(2)) {
  const f = files.find(x=>x.includes(pat)); if(!f){console.log('nofile',pat);continue}
  const r = occt.ReadStepFile(new Uint8Array(fs.readFileSync(path.join(LIB,f))), {linearUnit:'millimeter',linearDeflectionType:'absolute_value',linearDeflection:0.08,angularDeflection:0.35});
  console.log('==',f);
  const cyl = r.meshes.flatMap(m=>classifyFaces(m)).filter(c=>c.type==='cyl' && c.r < 8);
  // group by axis line + radius
  const groups=[];
  for(const c of cyl){
    const ax=c.axis.map(v=>Math.abs(v)<1e-3?0:v); const s = (ax[0]+ax[1]+ax[2]) < 0 ? -1 : 1; const a=ax.map(v=>v*s);
    let g=groups.find(g=>Math.abs(dot(g.a,a))>0.999 && Math.abs(g.r-c.r)<0.05 && Math.hypot(...[0,1,2].map(i=>{const d=c.centre[i]-g.c[i]; return d - a[i]*dot(a,c.centre.map((v,j)=>v-g.c[j]))}))<0.05);
    if(!g){g={a,r:c.r,c:c.centre,cc:c.concave,cov:0,tmin:1e9,tmax:-1e9,n:0};groups.push(g);}
    g.cov+=c.cover; const tm=s>0?c.tmin:-c.tmax, tx=s>0?c.tmax:-c.tmin; g.tmin=Math.min(g.tmin,tm); g.tmax=Math.max(g.tmax,tx); g.n++;
  }
  groups.sort((x,y)=>x.r-y.r);
  for(const g of groups) console.log(` ${g.cc?'HOLE':'BOSS'} r=${g.r.toFixed(2)} axis=${g.a.map(v=>v.toFixed(2))} c=${g.c.map(v=>v.toFixed(2))} t=[${g.tmin.toFixed(2)},${g.tmax.toFixed(2)}] cov=${(g.cov/Math.PI*180).toFixed(0)} n=${g.n}`);
}
