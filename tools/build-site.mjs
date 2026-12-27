// Build the website version of VIQCAD: dist/viqcad-site/ and dist/viqcad-site.zip, ready to drop into Cloudflare Pages.
//   node tools/build-site.mjs                  the public site: no VEX models, people add their own VEX download
//   node tools/build-site.mjs --vex-parts      also puts this computer's converted VEX parts in. Only with VEX's
//                                              written permission: everyone who opens the site gets those models.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { execFileSync } from 'node:child_process';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const withParts = process.argv.includes('--vex-parts');
const domain = 'viqcad.com';
const name = withParts ? 'viqcad-site-WITH-VEX-PARTS' : 'viqcad-site';
const out = path.join(root, 'dist', name), zip = out + '.zip';
const R = (...p) => path.join(root, ...p), O = (...p) => path.join(out, ...p);
const fail = (m) => { console.error('STOPPED: ' + m); process.exit(1); };

fs.rmSync(out, { recursive: true, force: true }); fs.rmSync(zip, { force: true });
for (const d of ['parts', 'lib/occt']) fs.mkdirSync(O(d), { recursive: true });
execFileSync(process.execPath, [R('tools/build.mjs'), '--out=' + O('app.js')], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
fs.copyFileSync(R('app.css'), O('app.css'));
fs.copyFileSync(R('parts/catalog.js'), O('parts/catalog.js'));
for (const f of fs.readdirSync(R('lib/occt'))) fs.copyFileSync(R('lib/occt', f), O('lib/occt', f));

// ---- the page: the app's own index.html, marked as the website and without the files only a local copy has
const local = ['bridge-config.js', ...(withParts ? [] : ['parts/bundled.js', 'assets/thumbs.js', 'assets/field-data.js'])];
let html = fs.readFileSync(R('index.html'), 'utf8');
for (const f of local) { const re = new RegExp(`<script src="${f.replace(/[.]/g, '\\.')}"[^>]*></script>\\n?`); if (!re.test(html)) fail(`index.html has no ${f} line to leave out`); html = html.replace(re, ''); }
html = html.replaceAll(' onerror="this.remove()"', '');   // the site's security rules (below) allow no code inside the page itself
if (/\son[a-z]+="|<script>/.test(html)) fail('index.html has code inside the page; the website would block it');
const title = 'VIQCAD: build and program VEX IQ robots in 3D';
const about = 'A free 3D builder for VEX IQ robots. Put a robot together, run its motors, then program it with blocks or Python and watch it drive the field.';
const swap = (a, b) => { if (!html.includes(a)) fail('index.html changed: could not find ' + a); html = html.replace(a, b); };
swap('<title>VIQCAD — VEX IQ</title>', `<title>${title}</title>
<meta name="viqcad-site" content="1">
<meta name="description" content="${about}">
<link rel="canonical" href="https://${domain}/">
<link rel="apple-touch-icon" href="icon.png">
<meta name="theme-color" content="#0e0f11">
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${about}">
<meta property="og:url" content="https://${domain}/">
<meta property="og:image" content="https://${domain}/icon.png">`);
fs.writeFileSync(O('index.html'), html);
execFileSync('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '512', R('native/AppIcon.icns'), '--out', O('icon.png')], { stdio: 'ignore' });

if (withParts) {
  for (const f of fs.readdirSync(R('parts'))) if (f.endsWith('.js')) fs.copyFileSync(R('parts', f), O('parts', f));
  fs.cpSync(R('assets'), O('assets'), { recursive: true });
}

// ---- without this, Cloudflare answers a missing file with the home page
fs.writeFileSync(O('404.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not found · VIQCAD</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0f11;color:#e6e8ec;font:16px/1.5 system-ui,sans-serif;text-align:center}a{color:#ffc21a}</style></head>
<body><main><h1>There's nothing here</h1><p><a href="/">Open VIQCAD</a></p></main></body></html>
`);
fs.writeFileSync(O('robots.txt'), 'User-agent: *\nAllow: /\n');
// 'unsafe-eval' is for the STEP reader (Emscripten makes small functions with the Function constructor); every script
// still has to come from this site
fs.writeFileSync(O('_headers'), `/*
  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
`);

// ---- check what is about to go public
const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : files.push(p); } }; walk(out);
const rel = (f) => path.relative(out, f);
for (const f of files) {
  if (fs.statSync(f).size > 25 * 1024 * 1024) fail(rel(f) + ' is over Cloudflare’s 25 MiB limit for one file');
  if (/bridge-config|\.log$|\.DS_Store/.test(f)) fail('private or stray file: ' + rel(f));
  const t = /\.(js|html|css|txt)$|_headers$/.test(f) ? fs.readFileSync(f, 'utf8') : '';
  if (/\/Users\/|CODEX_BRIDGE\s*=\s*\{/.test(t)) fail('private path or key in ' + rel(f));
  if (!withParts && /^\s*CAD_PART\("/m.test(t)) fail('a VEX model is in ' + rel(f));
}
if (files.length > 1000) fail(`${files.length} files: Cloudflare's drag and drop takes 1,000`);
if (!withParts && fs.readdirSync(O('parts')).join() !== 'catalog.js') fail('parts/ should hold only catalog.js');
execFileSync('/usr/bin/zip', ['-q', '-r', '-X', zip, '.'], { cwd: out });
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
console.log(`Website: dist/${name}/ (${files.length} files, ${mb(files.reduce((n, f) => n + fs.statSync(f).size, 0))}) and dist/${name}.zip (${mb(fs.statSync(zip).size)})`);
console.log(withParts ? 'It CONTAINS VEX\'s models. Put it online only with VEX\'s written permission.' : 'No VEX models in it.');
