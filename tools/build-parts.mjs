// Convert VEX's own VEX IQ STEP CAD into the part files the app loads, on this computer. VEX's models aren't ours to
// share, so the part files aren't in the repository: each person makes them from their own VEX download, either with
// this script or with the app's Get Parts screen (both use src/partconv.js, so the results are the same).
//
//   node tools/build-parts.mjs <folder-with-STEP-files> [<folder> ...] [--only=regex] [--out=dir]
//
// For each STEP part this writes <out>/<id>.js (window.CAD_PART(id, base64) with the deflate-raw compressed blob),
// rebuilds <out>/catalog.js and tools/meta/catalog.json, and writes <out>/bundled.js, which tells the app these part
// files sit beside it. <out> defaults to parts/.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { STEP_OPTIONS, partInfo, category, processPart, encodePart, catalogEntry } from '../src/partconv.js';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : null; };
const LIBS = args.filter((a) => !a.startsWith('--')).map((a) => path.resolve(a));
if (!LIBS.length) { console.error('usage: node tools/build-parts.mjs <folder-with-VEX-IQ-STEP-files> [...] [--only=regex] [--out=dir]'); process.exit(1); }
const OUT = path.resolve(opt('out') || path.join(ROOT, 'parts'));
const META = path.join(ROOT, 'tools', 'meta');
const only = opt('only') ? new RegExp(opt('only'), 'i') : null;
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(META, { recursive: true });

const occt = await require('occt-import-js')();

const files = [];
for (const lib of LIBS) for (const f of fs.readdirSync(lib, { recursive: true })) {
  if (!/\.(step|stp)$/i.test(f)) continue;
  if (/Simulated Cable/i.test(f)) continue;
  files.push({ abs: path.join(lib, f), rel: path.join(path.basename(lib), f) });
}
files.sort((a, b) => (a.abs < b.abs ? -1 : a.abs > b.abs ? 1 : 0));

const usedIds = new Set();
const catalog = [];
const prev = fs.existsSync(path.join(META, 'catalog.json')) ? JSON.parse(fs.readFileSync(path.join(META, 'catalog.json'), 'utf8')) : [];
const prevById = Object.fromEntries(prev.map((p) => [p.id, p]));

let done = 0;
for (const { abs, rel } of files) {
  const { partNo, name } = partInfo(path.basename(abs), path.basename(path.dirname(abs)));
  let id = partNo;
  for (let k = 2; usedIds.has(id); k++) id = partNo + 'v' + k;
  usedIds.add(id);
  if (only && !only.test(rel)) {
    if (prevById[id]) catalog.push(prevById[id]);
    continue;
  }
  const t0 = Date.now();
  const res = occt.ReadStepFile(new Uint8Array(fs.readFileSync(abs)), STEP_OPTIONS);
  if (!res.success || !res.meshes.length) { console.warn('skip', rel); continue; }
  const cat = category(name);
  const meta = { id, name, partNo, cat, file: rel };
  const out = processPart(res.meshes, name, cat);
  const z = zlib.deflateRawSync(encodePart(meta, out), { level: 9 });
  fs.writeFileSync(path.join(OUT, id + '.js'), `CAD_PART(${JSON.stringify(id)},"${z.toString('base64')}");\n`);
  const entry = catalogEntry(meta, out, Math.round(z.length * 4 / 3 / 1024));
  catalog.push(entry);
  done++;
  console.log(`${id.padEnd(18)} ${name.slice(0, 50).padEnd(50)} ${cat.padEnd(13)} tris ${String(out.ni / 3).padStart(6)} conn ${String(out.conn.length).padStart(3)} ${entry.kb}KB ${Date.now() - t0}ms`);
}
catalog.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
fs.writeFileSync(path.join(META, 'catalog.json'), JSON.stringify(catalog, null, 1));
fs.writeFileSync(path.join(OUT, 'catalog.js'), `window.CAD_CATALOG=${JSON.stringify(catalog)};\n`);
fs.writeFileSync(path.join(OUT, 'bundled.js'), 'window.CAD_PARTS_BUNDLED=true;\n');
console.log('parts written', done, 'catalog', catalog.length);
