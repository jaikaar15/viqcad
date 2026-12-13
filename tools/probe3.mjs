import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import { classifyFaces } from './faces.mjs';
const require = createRequire(import.meta.url);
const occt = await require('occt-import-js')();
const LIB = process.argv[2] || process.env.VIQCAD_STEP_DIR; // a folder of VEX IQ STEP files
if (!LIB) { console.error('usage: node tools/probe3.mjs <folder-with-VEX-IQ-STEP-files>'); process.exit(1); }
const files = fs.readdirSync(LIB,{recursive:true}).filter(f=>/\.step$/i.test(f));
for (const pat of process.argv.slice(2)) {
  const f = files.find(x=>x.includes(pat)); console.log('==',f);
  const r = occt.ReadStepFile(new Uint8Array(fs.readFileSync(path.join(LIB,f))), {linearUnit:'millimeter',linearDeflectionType:'absolute_value',linearDeflection:0.1,angularDeflection:0.5});
  for (const c of r.meshes.flatMap(m=>classifyFaces(m))) if (c.type==='plane') {
    // inward-ish small planes whose plane passes within 2.2mm of z axis and normal perpendicular to z
    if (Math.abs(c.n[2])<0.01 && Math.abs(c.d) < 2.2) { const zs=c.pts.map(p=>p[2]); const rs=c.pts.map(p=>Math.hypot(p[0],p[1])); console.log(' plane n',c.n.map(v=>v.toFixed(2)),'d',c.d.toFixed(2),'z',Math.min(...zs).toFixed(2),Math.max(...zs).toFixed(2),'rmax',Math.max(...rs).toFixed(2),'area',c.area.toFixed(1)); }
  }
}
