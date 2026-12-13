// Tiny static server for testing (the app itself also runs straight from file://).
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.svg': 'image/svg+xml' };
const port = +(process.argv.find((x) => x.startsWith('--port='))?.slice(7) || process.env.PORT || 5191);
// --no-bridge: for test pages. Never serve the browser-mode bridge config, so a test page can't link to (and take tool
// calls or settings from) the Claude bridge that the user's open VIQCAD is using.
const noBridge = process.argv.includes('--no-bridge');
http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  if (noBridge && p === '/bridge-config.js') { res.writeHead(404); return res.end(); }
  const f = path.join(root, p); if (!f.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); return res.end('not found'); } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(d); });
}).listen(port, '127.0.0.1', () => console.log('serving on http://127.0.0.1:' + port));
