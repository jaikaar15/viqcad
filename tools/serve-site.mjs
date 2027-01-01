// Try the website on this computer the way Cloudflare serves it: clean addresses (/build is build.html), the 404 page,
// the _headers file, and the community library's Worker with a real SQLite database.
//   node tools/serve-site.mjs [--port=5240] [--dir=dist/viqcad-site] [--db=:memory:] [--key=…] [--no-library]
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { DatabaseSync } from 'node:sqlite';
import worker from '../cloud/library-worker.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const dir = path.resolve(root, arg('dir', 'dist/viqcad-site')), port = +arg('port', 5240), key = arg('key', 'local-test-key-only-0123456789');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8' };

/** The part of Cloudflare D1 that the Worker uses, on node:sqlite. */
export function d1(file = ':memory:') {
  const db = new DatabaseSync(file);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
  });
  return { prepare: (sql) => stmt(sql), batch: async (list) => { const out = []; for (const s of list) out.push(await s.run()); return out; } };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = { DB: d1(arg('db', ':memory:')), ADMIN_KEY: key };
  // every rule whose address fits adds its headers; "! Name" takes one away first
  const rules = []; for (const l of fs.readFileSync(path.join(dir, '_headers'), 'utf8').split('\n')) { if (/^\S/.test(l)) rules.push({ at: l.trim(), off: [], set: [] }); else if (/^\s+!/.test(l)) rules.at(-1).off.push(l.replace('!', '').trim()); else if (l.includes(':')) { const i = l.indexOf(':'); rules.at(-1).set.push([l.slice(0, i).trim(), l.slice(i + 1).trim()]); } }
  const headersFor = (p) => { const h = {}; for (const r of rules) if (r.at.endsWith('*') ? p.startsWith(r.at.slice(0, -1)) : p === r.at) { for (const n of r.off) delete h[n]; for (const [n, v] of r.set) h[n] = h[n] ? h[n] + ', ' + v : v; } return h; };
  http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`); let p = decodeURIComponent(url.pathname);
    if (p.startsWith('/api/') && !process.argv.includes('--no-library')) {
      const bits = []; for await (const b of req) bits.push(b);
      const r = await worker.fetch(new Request(url, { method: req.method, headers: { ...req.headers, 'cf-connecting-ip': '127.0.0.1' }, body: bits.length ? Buffer.concat(bits) : undefined }), env, {});
      res.writeHead(r.status, Object.fromEntries(r.headers)); return res.end(Buffer.from(await r.arrayBuffer()));
    }
    if (/\.html$/.test(p) && p !== '/404.html') { res.writeHead(307, { location: p.replace(/(index)?\.html$/, '') + url.search || '/' }); return res.end(); }
    if (p === '/') p = '/index.html'; else if (!path.extname(p)) p += '.html';
    const f = path.join(dir, p), ok = f.startsWith(dir + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile(), file = ok ? f : path.join(dir, '404.html');
    res.writeHead(ok ? 200 : 404, { ...headersFor(url.pathname), 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }); fs.createReadStream(file).pipe(res);
  }).listen(port, '127.0.0.1', () => console.log(`the website is on http://127.0.0.1:${port} from ${path.relative(root, dir)}`));
}
