import fs from 'node:fs'; import zlib from 'node:zlib';
for (const id of process.argv.slice(2)) {
  const s = fs.readFileSync('parts/' + id + '.js', 'utf8'); const b = zlib.inflateRawSync(Buffer.from(s.split('"')[3], 'base64'));
  const hl = b.readUInt32LE(0); const h = JSON.parse(b.slice(4, 4 + hl));
  const by = {}; for (const c of h.conn) (by[c.t] ||= []).push(c.p.map((v) => v.toFixed(2)).join(',') + ' a' + c.a.map((v) => v.toFixed(0)).join(''));
  console.log(id, h.name, 'box', JSON.stringify(h.box)); for (const k in by) console.log('  ', k, by[k].length, by[k].slice(0, 10).join(' | '));
}
