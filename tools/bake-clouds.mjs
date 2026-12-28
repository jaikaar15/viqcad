// Bake the homepage's clouds: real 3D clouds, with sunlight worked out through them, flattened into two pictures of the
// sky (site/img/sky-evening.webp and sky-morning.webp). The film only has to look them up, so it costs almost nothing.
// Usage: node tools/bake-clouds.mjs [--out=folder], open http://127.0.0.1:5198/ and wait for "Saved".
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), out = path.resolve(process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(here, '..', 'site', 'img'));
http.createServer((req, res) => {
  const save = /^\/(sky-(?:evening|morning)\.webp)$/.exec(req.url);
  if (req.method === 'POST' && save) { const got = []; req.on('data', (c) => got.push(c)); req.on('end', () => { const b = Buffer.concat(got); fs.writeFileSync(path.join(out, save[1]), b); console.log(`saved ${save[1]}, ${(b.length / 1024).toFixed(0)} KB`); res.end('ok'); }); return; }
  if (req.url.split('?')[0] !== '/') { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); res.end(fs.readFileSync(path.join(here, 'bake-clouds.html')));
}).listen(5198, '127.0.0.1', () => console.log('open http://127.0.0.1:5198/'));
