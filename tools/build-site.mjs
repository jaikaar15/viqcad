// Build the website version of VIQCAD: dist/viqcad-site/ and dist/viqcad-site.zip, ready to upload to Cloudflare.
//   node tools/build-site.mjs                  the public site: no VEX models, people add their own VEX download
//   node tools/build-site.mjs --vex-parts      also puts this computer's converted VEX parts in. Only with VEX's
//                                              written permission: everyone who opens the site gets those models.
//   … --out=/some/folder                       only the files, somewhere else and without a zip (for tests)
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { execFileSync } from 'node:child_process';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const withParts = process.argv.includes('--vex-parts');
const domain = 'viqcad.com';
const name = withParts ? 'viqcad-site-WITH-VEX-PARTS' : 'viqcad-site';
const elsewhere = process.argv.find((a) => a.startsWith('--out='))?.slice(6);
const out = elsewhere ? path.resolve(elsewhere) : path.join(root, 'dist', name), zip = out + '.zip';
const R = (...p) => path.join(root, ...p), O = (...p) => path.join(out, ...p);
const fail = (m) => { console.error('STOPPED: ' + m); process.exit(1); };

if (elsewhere && fs.existsSync(out) && !fs.existsSync(O('build.html')) && fs.readdirSync(out).length) fail(out + ' has other files in it');
fs.rmSync(out, { recursive: true, force: true }); if (!elsewhere) fs.rmSync(zip, { force: true });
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
const card = (t, d, where, color) => `<meta name="description" content="${d}">
<link rel="canonical" href="https://${domain}/${where}">
<link rel="icon" type="image/png" href="/icon.png">
<link rel="apple-touch-icon" href="/icon.png">
<meta name="theme-color" content="${color}">
<meta property="og:type" content="website">
<meta property="og:title" content="${t}">
<meta property="og:description" content="${d}">
<meta property="og:url" content="https://${domain}/${where}">
<meta property="og:image" content="https://${domain}/img/poster.jpg">
<meta name="twitter:card" content="summary_large_image">`;
const swap = (a, b) => { if (!html.includes(a)) fail('index.html changed: could not find ' + a); html = html.replace(a, b); };
html = html.replace(/<link rel="icon"[^\n]*\n/, '');
swap('<title>VIQCAD — VEX IQ</title>', `<title>Builder · VIQCAD</title>
<meta name="viqcad-site" content="1">
${card('Builder · VIQCAD', about, 'build', '#0e0f11')}`);
fs.writeFileSync(O('build.html'), html);

// ---- the homepage, the library and the owner's review page (site/)
const mark = /<a class="mark"[\s\S]*?<\/a>/.exec(fs.readFileSync(R('site/home.html'), 'utf8'))[0];
const page = (from, to, head) => { let h = fs.readFileSync(R('site', from), 'utf8').replace('<!--mark-->', mark).replace(/(<title>[^<]*<\/title>)/, (t) => t + '\n' + head); if (/\son[a-z]+="|<script>|<style|\sstyle="/.test(h)) fail(from + ' has code or styles inside the page'); fs.writeFileSync(O(to), h); };
page('home.html', 'index.html', card(title, about, '', '#a86f73'));
page('library.html', 'library.html', card('Community library · VIQCAD', 'Lifts, claws, gearboxes and drivetrains for VEX IQ that you can open, take apart and change in your browser.', 'library', '#f4ead8'));
page('review.html', 'review.html', '<link rel="icon" type="image/png" href="/icon.png">');
const esbuild = await import('esbuild');
await esbuild.build({ entryPoints: ['home', 'library-page', 'review-page'].map((n) => R('site', n + '.js')), bundle: true, minify: true, format: 'iife', target: 'es2022', outdir: out, legalComments: 'none', logLevel: 'warning' });
await esbuild.build({ entryPoints: [R('site/home.css')], minify: true, outdir: out, logLevel: 'warning' });
if (fs.existsSync(R('site/img'))) fs.cpSync(R('site/img'), O('img'), { recursive: true });
if (fs.existsSync(R('library'))) fs.cpSync(R('library'), O('library'), { recursive: true });
// pictures drawn from VEX's models aren't in the repository, so a fresh copy of it has none
const noPicture = [...['poster', 'build', 'run', 'code'].map((n) => `site/img/${n}.jpg`), ...JSON.parse(fs.readFileSync(R('library/index.json'), 'utf8')).map((m) => `library/${m.id}.webp`)].filter((f) => !fs.existsSync(R(f)));
if (noPicture.length) console.warn('Missing pictures (take your own and save them under these names): ' + noPicture.join(', '));
execFileSync('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '512', R('native/AppIcon.icns'), '--out', O('icon.png')], { stdio: 'ignore' });

if (withParts) {
  for (const f of fs.readdirSync(R('parts'))) if (f.endsWith('.js')) fs.copyFileSync(R('parts', f), O('parts', f));
  fs.cpSync(R('assets'), O('assets'), { recursive: true });
  await (await import('./film-robot.mjs')).filmRobot(O('robot.bin'));   // the robot in the homepage's film
}

// ---- without this, Cloudflare answers a missing file with the home page
fs.writeFileSync(O('404.html'), `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not found · VIQCAD</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4ead8;color:#1d2440;font:18px/1.5 system-ui,sans-serif;text-align:center}h1{font:500 44px/1.1 ui-serif,Georgia,serif}a{color:#1d2440}</style></head>
<body><main><h1>There's nothing here</h1><p><a href="/">VIQCAD home</a> · <a href="/build">Open the builder</a></p></main></body></html>
`);
fs.writeFileSync(O('robots.txt'), 'User-agent: *\nDisallow: /review\nDisallow: /api/\nAllow: /\n');
// 'unsafe-eval' is for the STEP reader (Emscripten makes small functions with the Function constructor); every script
// still has to come from this site
// Cloudflare adds its visitor counter (Web Analytics, no cookies) to every page; the review page, where the library's key
// is typed, runs no script from anywhere else
const rules = (counter = '') => `default-src 'self'; script-src 'self'${counter} 'unsafe-eval' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;
fs.writeFileSync(O('_headers'), `/*
  Content-Security-Policy: ${rules(' https://static.cloudflareinsights.com')}
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()

/review
  ! Content-Security-Policy
  Content-Security-Policy: ${rules()}
`);

// ---- check what is about to go public
const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : files.push(p); } }; walk(out);
const rel = (f) => path.relative(out, f);
for (const f of files) {
  if (fs.statSync(f).size > 25 * 1024 * 1024) fail(rel(f) + ' is over Cloudflare’s 25 MiB limit for one file');
  if (/bridge-config|\.log$|\.DS_Store/.test(f)) fail('private or stray file: ' + rel(f));
  const t = /\.(js|html|css|txt)$|_headers$/.test(f) ? fs.readFileSync(f, 'utf8') : '';
  if (/\/Users\/|CODEX_BRIDGE\s*=\s*\{/.test(t)) fail('private path or key in ' + rel(f));
  if (/local-test-key/.test(t)) fail('a test key is in ' + rel(f));
  if (!withParts && /^\s*CAD_PART\("/m.test(t)) fail('a VEX model is in ' + rel(f));
}
if (files.length > 1000) fail(`${files.length} files: Cloudflare's drag and drop takes 1,000`);
if (!withParts && fs.existsSync(O('robot.bin'))) fail('robot.bin holds VEX models');
if (!withParts && fs.readdirSync(O('parts')).join() !== 'catalog.js') fail('parts/ should hold only catalog.js');
if (elsewhere) { console.log(`Website: ${out} (${files.length} files)`); process.exit(0); }
execFileSync('/usr/bin/zip', ['-q', '-r', '-X', zip, '.'], { cwd: out });
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
console.log(`Website: dist/${name}/ (${files.length} files, ${mb(files.reduce((n, f) => n + fs.statSync(f).size, 0))}) and dist/${name}.zip (${mb(fs.statSync(zip).size)})`);
console.log(withParts ? 'It CONTAINS VEX\'s models. Put it online only with VEX\'s written permission.' : 'No VEX models in it.');
