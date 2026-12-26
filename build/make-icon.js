// Draws the app icon (a copper block weathering to teal) and writes icon.png and icon.ico.
const zlib = require('zlib'), fs = require('fs'), path = require('path');
const P = { a: [224, 137, 90], b: [201, 112, 68], c: [240, 165, 120], t: [95, 194, 160], u: [69, 160, 131], d: [44, 47, 56], e: [122, 66, 40] };
const ART = ['eeeeeeeeeeeeeeee', 'ecccccccccccctte', 'ecaaaaaaaaaaatte', 'ecabbbbbbbbbttue', 'ecabddddddddtube', 'ecabdttddddddabe', 'ecabdtttdddddabe', 'ecabddtttddddabe', 'ecabdtttdddddabe', 'ecabdttdcccddabe', 'ecabddddddddtabe', 'ecabbbbbbbbttube', 'ecaaaaaaaattttue', 'ettaaaaaattuuuue', 'etuubbbbtuuuuuue', 'eeeeeeeeeeeeeeee'];
function png(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size), k = size / 16;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const c = P[ART[Math.floor(y / k)][Math.floor(x / k)]], o = y * (size * 4 + 1) + 1 + x * 4; raw.set([...c, 255], o); }
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(d.length); c.writeUInt32BE(zlib.crc32(b)); return Buffer.concat([n, b, c]); };
  const h = Buffer.alloc(13); h.writeUInt32BE(size, 0); h.writeUInt32BE(size, 4); h.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', h), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const sizes = [16, 32, 48, 64, 128, 256], imgs = sizes.map(png), head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let off = head.length;
sizes.forEach((s, i) => { const o = 6 + 16 * i; head[o] = head[o + 1] = s % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(imgs[i].length, o + 8); head.writeUInt32LE(off, o + 12); off += imgs[i].length; });
fs.writeFileSync(path.join(__dirname, 'icon.ico'), Buffer.concat([head, ...imgs]));
fs.writeFileSync(path.join(__dirname, 'icon.png'), png(256));
