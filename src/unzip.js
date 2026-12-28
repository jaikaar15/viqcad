// A small zip reader for the Get Parts screen: lists a zip's files and inflates one at a time, so VEX's download can be
// dropped in as it is. Handles stored and deflated files and zip64; nothing is written to disk.

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
function crc32(b) { let c = ~0; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }
const damaged = () => new Error('the zip file is damaged');
/** Unpacks to exactly `size` bytes; more or fewer than the zip promised means it is damaged. */
async function unpack(data, size) {
  const out = new Uint8Array(size); let n = 0;
  for (const r = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(); ;) {
    const { done, value } = await r.read(); if (done) break;
    if (n + value.length > size) { r.cancel().catch(() => {}); throw damaged(); }
    out.set(value, n); n += value.length;
  }
  if (n !== size) throw damaged();
  return out;
}

export async function readZip(buf) {
  try { return list(buf); } catch (e) { throw e instanceof RangeError ? damaged() : e; }   // it points outside itself
}
function list(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u16 = (o) => dv.getUint16(o, true), u32 = (o) => dv.getUint32(o, true), u64 = (o) => u32(o) + u32(o + 4) * 2 ** 32;
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (u32(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error(buf.length > 4 && u32(0) === 0x04034b50 ? 'only part of this zip file is here, so download it again' : "this isn't a zip file");
  let count = u16(e + 10), cdOff = u32(e + 16);
  if ((count === 0xffff || cdOff === 0xffffffff) && e >= 20 && u32(e - 20) === 0x07064b50) {
    const z = u64(e - 20 + 8);
    if (u32(z) === 0x06064b50) { count = u64(z + 32); cdOff = u64(z + 48); }
  }
  const utf8 = new TextDecoder('utf-8');
  const files = [];
  let p = cdOff;
  for (let k = 0; k < count; k++) {
    if (u32(p) !== 0x02014b50) throw damaged();
    const locked = u16(p + 8) & 1, method = u16(p + 10), crc = u32(p + 16);
    let csize = u32(p + 20), size = u32(p + 24), lho = u32(p + 42);
    const nlen = u16(p + 28), xlen = u16(p + 30), clen = u16(p + 32);
    const name = utf8.decode(buf.subarray(p + 46, p + 46 + nlen));
    // zip64 sizes and offsets live in the extra field
    for (let x = p + 46 + nlen; x < p + 46 + nlen + xlen;) {
      const id = u16(x), sz = u16(x + 2);
      if (id === 0x0001) {
        let q = x + 4;
        if (size === 0xffffffff) { size = u64(q); q += 8; }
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
        if (locked) throw new Error('it is locked with a password');
        if (method !== 0 && method !== 8) throw new Error(`it is packed in a way VIQCAD can't read (method ${method})`);
        if (size > 1 << 30) throw new Error('it is too big to open');
        let data;
        try {
          if (u32(lho) !== 0x04034b50) throw damaged();
          const start = lho + 30 + u16(lho + 26) + u16(lho + 28); data = buf.subarray(start, start + csize);
          if (method === 8) data = await unpack(data, size);
        } catch (e) { throw damaged(); }
        if (data.length !== size || crc32(data) !== crc) throw damaged();
        return data;
      },
    });
  }
  return files;
}
