import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const occt = await require('occt-import-js')();
const LIB = process.argv[2] || process.env.VIQCAD_STEP_DIR; // a folder of VEX IQ STEP files
if (!LIB) { console.error('usage: node tools/probe.mjs <folder-with-VEX-IQ-STEP-files>'); process.exit(1); }
const files = fs.readdirSync(LIB,{recursive:true});
for (const pat of process.argv.slice(2)) {
  const f = files.find(x=>x.includes(pat)); if(!f){console.log('nofile',pat);continue}
  const r = occt.ReadStepFile(new Uint8Array(fs.readFileSync(path.join(LIB,f))), {linearUnit:'millimeter',linearDeflectionType:'absolute_value',linearDeflection:0.08,angularDeflection:0.35});
  console.log('==',f,'meshes',r.meshes.length, Object.keys(r.meshes[0]));
  for (const m of r.meshes){ const P=m.attributes.position.array; let lo=[1e9,1e9,1e9],hi=[-1e9,-1e9,-1e9];
    for(let i=0;i<P.length;i+=3)for(let k=0;k<3;k++){lo[k]=Math.min(lo[k],P[i+k]);hi[k]=Math.max(hi[k],P[i+k]);}
    console.log(' mesh',m.name,'color',m.color,'faces',m.brep_faces.length,'tris',m.index.array.length/3,'lo',lo.map(v=>v.toFixed(2)),'hi',hi.map(v=>v.toFixed(2)), 'f0',JSON.stringify(m.brep_faces[0]));
  }
}
