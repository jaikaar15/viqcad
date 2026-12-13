// Bake part thumbnails: serves the app on :5199 and accepts POST /thumbs (JSON {id: dataURL}) -> assets/thumbs.js.
// Usage: node tools/thumb-bake.mjs, open http://127.0.0.1:5199/, run cad.bakeThumbs() in the console.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/thumbs') {
    const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(root, 'assets', 'thumbs.js'), 'window.CAD_THUMBS=' + JSON.stringify(data) + ';\n');
      res.writeHead(200); res.end('saved ' + Object.keys(data).length); console.log('saved', Object.keys(data).length);
    });
    return;
  }
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p); if (!f.startsWith(root)) { res.writeHead(403); return res.end(); }
  if (p === '/assets/thumbs.js') { res.writeHead(404); return res.end(); } // bake fresh
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); return res.end('not found'); } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(d); });
}).listen(5199, '127.0.0.1', () => console.log('thumb bake server on http://127.0.0.1:5199'));
