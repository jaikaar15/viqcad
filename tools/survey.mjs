import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import { classifyFaces } from './faces.mjs';
const require = createRequire(import.meta.url);
const occt = await require('occt-import-js')();
const LIB = process.argv[2] || process.env.VIQCAD_STEP_DIR; // a folder of VEX IQ STEP files
if (!LIB) { console.error('usage: node tools/survey.mjs <folder-with-VEX-IQ-STEP-files>'); process.exit(1); }
const files = fs.readdirSync(LIB,{recursive:true}).filter(f=>/\.step$/i.test(f));
const hc={}, bc={}; let tris=0, colors={};
for (const f of files) {
  const r = occt.ReadStepFile(new Uint8Array(fs.readFileSync(path.join(LIB,f))), {linearUnit:'millimeter',linearDeflectionType:'absolute_value',linearDeflection:0.1,angularDeflection:0.5});
  for (const m of r.meshes){ tris+=m.index.array.length/3; const c=JSON.stringify(m.color||null); colors[c]=(colors[c]||0)+1; for(const bf of m.brep_faces){ if(bf.color){const k=JSON.stringify(bf.color); colors['f'+k]=(colors['f'+k]||0)+1;} } }
  const seen=new Set();
  for (const c of r.meshes.flatMap(m=>classifyFaces(m))) if (c.type==='cyl' && c.r<6) { const k=c.r.toFixed(2); const key=f+k+c.concave; if(seen.has(key))continue; seen.add(key); const t=c.concave?hc:bc; t[k]=(t[k]||0)+1; }
}
const show=t=>Object.entries(t).sort((a,b)=>b[1]-a[1]).slice(0,25).map(([k,v])=>k+':'+v).join('  ');
console.log('files',files.length,'tris',tris); console.log('HOLE radii (#parts)',show(hc)); console.log('BOSS radii',show(bc)); console.log('colors',Object.entries(colors).sort((a,b)=>b[1]-a[1]).slice(0,30));
