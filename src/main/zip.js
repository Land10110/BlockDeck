'use strict';
// A small zip writer for files other programs open. Sizes go in each header, which some launchers insist on.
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
module.exports = { zip };
