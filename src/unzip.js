// A small zip reader for the Get Parts screen: lists a zip's files and inflates one at a time, so VEX's download can be
// dropped in as it is. Handles stored and deflated files and zip64; nothing is written to disk.
import { inflateRaw } from './util.js';

export async function readZip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u16 = (o) => dv.getUint16(o, true), u32 = (o) => dv.getUint32(o, true), u64 = (o) => u32(o) + u32(o + 4) * 2 ** 32;
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (u32(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error("this isn't a zip file");
  let count = u16(e + 10), cdOff = u32(e + 16);
  if ((count === 0xffff || cdOff === 0xffffffff) && e >= 20 && u32(e - 20) === 0x07064b50) {
    const z = u64(e - 20 + 8);
    if (u32(z) === 0x06064b50) { count = u64(z + 32); cdOff = u64(z + 48); }
  }
  const utf8 = new TextDecoder('utf-8');
  const files = [];
  let p = cdOff;
  for (let k = 0; k < count; k++) {
    if (u32(p) !== 0x02014b50) throw new Error('the zip file is damaged');
    const method = u16(p + 10);
    let csize = u32(p + 20), lho = u32(p + 42);
    const nlen = u16(p + 28), xlen = u16(p + 30), clen = u16(p + 32);
    const name = utf8.decode(buf.subarray(p + 46, p + 46 + nlen));
    // zip64 sizes and offsets live in the extra field
    for (let x = p + 46 + nlen; x < p + 46 + nlen + xlen;) {
      const id = u16(x), sz = u16(x + 2);
      if (id === 0x0001) {
        let q = x + 4;
        if (u32(p + 24) === 0xffffffff) q += 8;                  // uncompressed size
        if (csize === 0xffffffff) { csize = u64(q); q += 8; }
        if (lho === 0xffffffff) { lho = u64(q); }
      }
      x += 4 + sz;
    }
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    files.push({
      name,
      async bytes() {
        if (u32(lho) !== 0x04034b50) throw new Error('the zip file is damaged');
        const start = lho + 30 + u16(lho + 26) + u16(lho + 28);
        const data = buf.subarray(start, start + csize);
        if (method === 0) return data;
        if (method === 8) return inflateRaw(data);
        throw new Error(`${name} is packed in a way VIQCAD can't read (method ${method})`);
      },
    });
  }
  return files;
}
