'use strict';
// A small zip writer for files other programs open. Sizes go in each header, which some launchers insist on.
const fs = require('fs');
const zlib = require('zlib');
function zip(entries) {
  const parts = [], dir = []; let at = 0;
  for (const [name, data] of entries) {
    const n = Buffer.from(name.replace(/\\/g, '/'), 'utf8'), raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'), small = /\.(jar|png|zip)$/i.test(name), body = small ? raw : zlib.deflateRawSync(raw), crc = zlib.crc32(raw);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(small ? 0 : 8, 8); h.writeUInt16LE(0x5a21, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE(at, 42);
    parts.push(h, n, body); dir.push(c, n); at += 30 + n.length + body.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}
/** Look inside a zip or jar without unpacking it. Returns name -> a function that gives the file. From a path, only the list and the files asked for are read. */
function unzip(src) {
  const whole = Buffer.isBuffer(src), end = whole ? src.length : fs.statSync(src).size;
  const read = (at, n) => { if (whole) return src.subarray(at, at + n); const fd = fs.openSync(src, 'r'); try { const b = Buffer.alloc(Math.max(0, Math.min(n, end - at))); fs.readSync(fd, b, 0, b.length, at); return b; } finally { fs.closeSync(fd); } };
  const tail = read(Math.max(0, end - 65557), 65557); let e = tail.length - 22; while (e >= 0 && tail.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0) throw new Error('not a zip file');
  const b = read(tail.readUInt32LE(e + 16), tail.readUInt32LE(e + 12)), out = new Map();
  for (let p = 0; p + 46 <= b.length && b.readUInt32LE(p) === 0x02014b50;) {
    const how = b.readUInt16LE(p + 10), packed = b.readUInt32LE(p + 20), size = b.readUInt32LE(p + 24), nl = b.readUInt16LE(p + 28), at = b.readUInt32LE(p + 42), name = b.toString('utf8', p + 46, p + 46 + nl); p += 46 + nl + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    if (name.endsWith('/')) continue;
    out.set(name, () => { const h = read(at, 30), raw = read(at + 30 + h.readUInt16LE(26) + h.readUInt16LE(28), packed); if (how === 0) return raw; if (how !== 8) throw new Error('unknown compression'); return zlib.inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) }); });
  }
  return out;
}
module.exports = { zip, unzip };
