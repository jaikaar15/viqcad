// Bundle src/ into app.js (classic IIFE script, so index.html works from file://).
import * as esbuild from 'esbuild';
const watch = process.argv.includes('--watch');
const opts = { entryPoints: ['src/main.js'], bundle: true, format: 'iife', outfile: (process.argv.find((a) => a.startsWith('--out=')) || '--out=app.js').slice(6), target: 'es2022', minify: !watch && !process.argv.includes('--dev'), sourcemap: false, logLevel: 'info', legalComments: 'none' };
if (watch) { const ctx = await esbuild.context(opts); await ctx.watch(); } else await esbuild.build(opts);
